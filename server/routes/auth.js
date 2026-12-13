import { Router } from 'express';
import crypto from 'node:crypto';
import { AppError, fail, isEmail, optionalString, rateLimiter } from '../lib/http.js';
import { publicUser, verifyPassword } from '../auth.js';
import { createId, nowIso } from '../store.js';
import { providerStatus } from '../config.js';
import { sendEmail, requestOrigin } from '../lib/email.js';

export function createAuthRoutes({ store, config, auth }) {
  const router = Router();
  const limiter = rateLimiter({ windowMs: 60_000, max: 25, keyPrefix: 'auth' });
  const resetLimiter = rateLimiter({ windowMs: 15 * 60_000, max: 6, keyPrefix: 'reset' });

  router.get('/auth/me', (req, res) => {
    res.json({ user: publicUser(req.user), providers: providerStatus() });
  });

  router.post('/auth/signup', limiter, async (req, res) => {
    const email = String(req.body?.email || '').trim().toLowerCase();
    const password = String(req.body?.password || '');
    const displayName = optionalString(req.body?.displayName, { max: 60 });
    if (!isEmail(email)) throw new AppError('Enter a valid email address.', { code: 'invalid_email' });
    if (password.length < 8) {
      throw new AppError('Password must be at least 8 characters long.', { code: 'weak_password' });
    }
    const existing = await store.findOne('users', (u) => u.email === email);
    if (existing) {
      return fail(res, 409, 'email_taken', 'An account with this email already exists.', 'Sign in instead.');
    }
    const user = await auth.createUser({ email, password, displayName: displayName || null });
    await auth.issueSession(res, user.id);
    return res.status(201).json({ user: publicUser(user) });
  });

  router.post('/auth/guest', limiter, async (req, res) => {
    if (req.user) return res.json({ user: publicUser(req.user) });
    const user = await auth.createUser({ isGuest: true, displayName: 'Guest explorer' });
    await auth.issueSession(res, user.id);
    return res.status(201).json({ user: publicUser(user) });
  });

  router.post('/auth/login', limiter, async (req, res) => {
    const email = String(req.body?.email || '').trim().toLowerCase();
    const password = String(req.body?.password || '');
    const user = await store.findOne('users', (u) => u.email === email && !u.is_guest);
    if (!user || !verifyPassword(password, user.password_hash)) {
      return fail(res, 401, 'invalid_credentials', 'Email or password is incorrect.');
    }
    await auth.issueSession(res, user.id);
    return res.json({ user: publicUser(user) });
  });

  router.post('/auth/logout', async (req, res) => {
    await auth.clearSession(res, req.sessionToken);
    res.json({ ok: true });
  });

  router.patch('/auth/profile', auth.requireUser, async (req, res) => {
    const patch = {};
    const displayName = optionalString(req.body?.displayName, { max: 60 });
    if (displayName) patch.display_name = displayName;
    const settings = req.body?.settings;
    if (settings && typeof settings === 'object') {
      const current = { ...(req.user.settings || {}) };
      for (const key of ['theme', 'voice', 'memoryEnabled', 'autoMemory', 'speakReplies', 'webSearch', 'model']) {
        if (settings[key] !== undefined) current[key] = settings[key];
      }
      patch.settings = current;
    }
    if (!Object.keys(patch).length) throw new AppError('Nothing to update.', { code: 'invalid_input' });
    const updated = await store.update('users', req.user.id, patch);
    res.json({ user: publicUser(updated) });
  });

  router.post('/auth/password', auth.requireUser, async (req, res) => {
    if (req.user.is_guest) {
      return fail(res, 400, 'guest_account', 'Guest accounts have no password.', 'Create a full account to secure it.');
    }
    const currentPassword = String(req.body?.currentPassword || '');
    const newPassword = String(req.body?.newPassword || '');
    if (!verifyPassword(currentPassword, req.user.password_hash)) {
      return fail(res, 401, 'invalid_credentials', 'Your current password is incorrect.');
    }
    if (newPassword.length < 8) throw new AppError('New password must be at least 8 characters.', { code: 'weak_password' });
    const { hashPassword } = await import('../auth.js');
    await store.update('users', req.user.id, { password_hash: hashPassword(newPassword) });
    res.json({ ok: true });
  });

  router.post('/auth/password-reset/request', resetLimiter, async (req, res) => {
    const email = String(req.body?.email || '').trim().toLowerCase();
    if (!isEmail(email)) throw new AppError('Enter a valid email address.', { code: 'invalid_email' });
    const user = await store.findOne('users', (u) => u.email === email && !u.is_guest);
    if (user) {
      const token = crypto.randomBytes(24).toString('hex');
      await store.insert('tokens', {
        id: token,
        user_id: user.id,
        kind: 'password_reset',
        created_at: nowIso(),
        expires_at: new Date(Date.now() + 60 * 60 * 1000).toISOString(),
      });
      const link = `${requestOrigin(req)}/?reset=${token}`;
      await sendEmail(config, {
        to: email,
        subject: 'Reset your NexusPro password',
        html: `<p>Use this link within one hour to reset your NexusPro password:</p><p><a href="${link}">${link}</a></p><p>If you did not request this, ignore this email.</p>`,
      });
    }
    res.json({ ok: true, message: 'If that email exists, a reset link has been sent.' });
  });

  router.post('/auth/password-reset/confirm', resetLimiter, async (req, res) => {
    const token = String(req.body?.token || '');
    const password = String(req.body?.password || '');
    if (password.length < 8) throw new AppError('Password must be at least 8 characters.', { code: 'weak_password' });
    const record = await store.get('tokens', token);
    if (!record || record.kind !== 'password_reset' || new Date(record.expires_at).getTime() < Date.now()) {
      return fail(res, 400, 'invalid_token', 'This reset link is invalid or has expired.');
    }
    const { hashPassword } = await import('../auth.js');
    await store.update('users', record.user_id, { password_hash: hashPassword(password) });
    await store.remove('tokens', token);
    await store.removeWhere('sessions', (s) => s.user_id === record.user_id);
    res.json({ ok: true });
  });

  router.post('/auth/email/verify-request', auth.requireUser, async (req, res) => {
    if (!req.user.email) return fail(res, 400, 'no_email', 'This account has no email address.');
    const token = crypto.randomBytes(24).toString('hex');
    await store.insert('tokens', {
      id: token,
      user_id: req.user.id,
      kind: 'email_verify',
      created_at: nowIso(),
      expires_at: new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString(),
    });
    const link = `${requestOrigin(req)}/?verify=${token}`;
    await sendEmail(config, {
      to: req.user.email,
      subject: 'Verify your NexusPro email',
      html: `<p>Confirm your email address for NexusPro:</p><p><a href="${link}">${link}</a></p>`,
    });
    res.json({ ok: true, message: 'Verification email sent.' });
  });

  router.post('/auth/email/verify', async (req, res) => {
    const token = String(req.body?.token || '');
    const record = await store.get('tokens', token);
    if (!record || record.kind !== 'email_verify' || new Date(record.expires_at).getTime() < Date.now()) {
      return fail(res, 400, 'invalid_token', 'This verification link is invalid or has expired.');
    }
    await store.update('users', record.user_id, { email_verified: true });
    await store.remove('tokens', token);
    res.json({ ok: true });
  });

  router.get('/auth/export', auth.requireUser, async (req, res) => {
    const conversations = await store.find('conversations', (c) => c.user_id === req.user.id);
    const messages = await store.find('messages', (m) => m.user_id === req.user.id);
    const memories = await store.find('memories', (m) => m.user_id === req.user.id);
    res.setHeader('Content-Disposition', 'attachment; filename="nexuspro-export.json"');
    res.json({
      exportedAt: nowIso(),
      user: publicUser(req.user),
      conversations,
      messages,
      memories,
    });
  });

  router.delete('/auth/account', auth.requireUser, async (req, res) => {
    const userId = req.user.id;
    const conversations = await store.find('conversations', (c) => c.user_id === userId);
    for (const conversation of conversations) {
      await store.removeWhere('messages', (m) => m.conversation_id === conversation.id);
      await store.removeWhere('shares', (s) => s.conversation_id === conversation.id);
      await store.remove('conversations', conversation.id);
    }
    await store.removeWhere('messages', (m) => m.user_id === userId);
    await store.removeWhere('memories', (m) => m.user_id === userId);
    await store.removeWhere('images', (i) => i.user_id === userId);
    await store.removeWhere('videos', (v) => v.user_id === userId);
    await store.removeWhere('tokens', (t) => t.user_id === userId);
    await store.removeWhere('sessions', (s) => s.user_id === userId);
    await store.remove('users', userId);
    await auth.clearSession(res, req.sessionToken);
    res.json({ ok: true });
  });

  return router;
}
