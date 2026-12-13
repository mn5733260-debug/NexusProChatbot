import crypto from 'node:crypto';
import { createId, nowIso } from './store.js';
import { fail } from './lib/http.js';

export function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(password, salt, 64).toString('hex');
  return `scrypt:${salt}:${hash}`;
}

export function verifyPassword(password, stored) {
  if (typeof stored !== 'string') return false;
  const [scheme, salt, hash] = stored.split(':');
  if (scheme !== 'scrypt' || !salt || !hash) return false;
  const candidate = crypto.scryptSync(password, salt, 64);
  const known = Buffer.from(hash, 'hex');
  return known.length === candidate.length && crypto.timingSafeEqual(known, candidate);
}

export function parseCookies(header) {
  const out = {};
  if (typeof header !== 'string') return out;
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx < 0) continue;
    const key = part.slice(0, idx).trim();
    const value = part.slice(idx + 1).trim();
    if (key) out[key] = decodeURIComponent(value);
  }
  return out;
}

export function defaultSettings() {
  return {
    theme: 'dark',
    voice: 'Fritz-PlayAI',
    memoryEnabled: true,
    autoMemory: false,
    speakReplies: true,
    webSearch: false,
    model: '',
  };
}

export function publicUser(user) {
  if (!user) return null;
  return {
    id: user.id,
    email: user.email,
    displayName: user.display_name,
    isGuest: Boolean(user.is_guest),
    emailVerified: Boolean(user.email_verified),
    role: user.role || 'user',
    createdAt: user.created_at,
    settings: { ...defaultSettings(), ...(user.settings || {}) },
  };
}

export function createAuth(store, config) {
  const cookieName = config.session.cookie;

  async function loadUser(req) {
    const cookies = parseCookies(req.headers.cookie);
    const token = cookies[cookieName];
    if (!token) return null;
    const session = await store.get('sessions', token);
    if (!session) return null;
    if (new Date(session.expires_at).getTime() < Date.now()) {
      await store.remove('sessions', token);
      return null;
    }
    const user = await store.get('users', session.user_id);
    if (!user) return null;
    req.sessionToken = token;
    return user;
  }

  async function issueSession(res, userId) {
    const token = crypto.randomBytes(32).toString('hex');
    await store.insert('sessions', {
      id: token,
      user_id: userId,
      created_at: nowIso(),
      expires_at: new Date(Date.now() + config.session.ttlMs).toISOString(),
    });
    res.cookie(cookieName, token, {
      httpOnly: true,
      sameSite: 'lax',
      secure: config.session.secure,
      path: '/',
      maxAge: config.session.ttlMs,
    });
    return token;
  }

  async function clearSession(res, token) {
    if (token) await store.remove('sessions', token);
    res.clearCookie(cookieName, { path: '/' });
  }

  async function attach(req, res, next) {
    try {
      req.user = await loadUser(req);
      next();
    } catch (error) {
      next(error);
    }
  }

  function requireUser(req, res, next) {
    if (!req.user) {
      return fail(res, 401, 'auth_required', 'Please sign in to continue.', 'Create a free account or continue as a guest.');
    }
    return next();
  }

  function requireAdmin(req, res, next) {
    if (!req.user) return fail(res, 401, 'auth_required', 'Please sign in to continue.');
    const email = (req.user.email || '').toLowerCase();
    const isAdmin = req.user.role === 'admin' || (email && config.adminEmails.includes(email));
    if (!isAdmin) return fail(res, 403, 'admin_only', 'This action requires an administrator account.');
    return next();
  }

  async function createUser({ email = null, password = null, displayName = null, isGuest = false }) {
    const normalizedEmail = email ? String(email).trim().toLowerCase() : null;
    const user = {
      id: createId('usr'),
      email: normalizedEmail,
      password_hash: password ? hashPassword(password) : null,
      display_name: displayName || (isGuest ? 'Guest explorer' : normalizedEmail.split('@')[0]),
      is_guest: isGuest,
      email_verified: false,
      role: config.adminEmails.includes(normalizedEmail || '') ? 'admin' : 'user',
      settings: defaultSettings(),
      created_at: nowIso(),
    };
    return store.insert('users', user);
  }

  return { loadUser, issueSession, clearSession, attach, requireUser, requireAdmin, createUser };
}
