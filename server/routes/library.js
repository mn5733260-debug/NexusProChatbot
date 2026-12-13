import { Router } from 'express';
import { AppError, requireString, optionalString } from '../lib/http.js';
import { createId, nowIso } from '../store.js';
import { MODES } from '../lib/prompts.js';
import { usageSummary } from '../lib/limits.js';
import {
  assertConversationOwner,
  deleteConversationCascade,
  deriveTitle,
  messagesOf,
  publicConversation,
  publicMessage,
} from '../lib/data.js';

export function createLibraryRoutes({ store, config, auth }) {
  const router = Router();

  router.get('/conversations', auth.requireUser, async (req, res) => {
    const query = optionalString(req.query.q, { max: 120 }).toLowerCase();
    const conversations = (await store.find('conversations', (c) => c.user_id === req.user.id)).sort((a, b) =>
      String(b.updated_at || b.created_at).localeCompare(String(a.updated_at || a.created_at)),
    );
    const messages = await store.find('messages', (m) => m.user_id === req.user.id);
    const byConversation = new Map();
    for (const message of messages) {
      if (!byConversation.has(message.conversation_id)) byConversation.set(message.conversation_id, []);
      byConversation.get(message.conversation_id).push(message);
    }

    let list = conversations.map((conversation) => {
      const rows = (byConversation.get(conversation.id) || []).sort((a, b) =>
        String(a.created_at).localeCompare(String(b.created_at)),
      );
      const last = rows[rows.length - 1];
      return publicConversation(conversation, {
        messageCount: rows.length,
        preview: last ? String(last.content || '').slice(0, 120) : '',
        hasImages: rows.some((r) => Array.isArray(r.images) && r.images.length),
      });
    });

    if (query) {
      list = list.filter((conversation) => {
        if (conversation.title.toLowerCase().includes(query)) return true;
        const rows = byConversation.get(conversation.id) || [];
        return rows.some((row) => String(row.content || '').toLowerCase().includes(query));
      });
    }

    res.json({ conversations: list.slice(0, 200) });
  });

  router.post('/conversations', auth.requireUser, async (req, res) => {
    const mode = MODES[req.body?.mode] ? req.body.mode : 'chat';
    const conversation = await store.insert('conversations', {
      id: createId('cnv'),
      user_id: req.user.id,
      title: optionalString(req.body?.title, { max: 80 }) || 'New chat',
      mode,
      created_at: nowIso(),
      updated_at: nowIso(),
    });
    res.status(201).json({ conversation: publicConversation(conversation) });
  });

  router.get('/conversations/:id', auth.requireUser, async (req, res) => {
    const conversation = await assertConversationOwner(store, req.user, req.params.id);
    const messages = await messagesOf(store, conversation.id);
    res.json({
      conversation: publicConversation(conversation),
      messages: messages.map(publicMessage),
    });
  });

  router.patch('/conversations/:id', auth.requireUser, async (req, res) => {
    const conversation = await assertConversationOwner(store, req.user, req.params.id);
    const patch = { updated_at: nowIso() };
    if (req.body?.title !== undefined) patch.title = requireString(req.body.title, { field: 'title', max: 120 });
    if (req.body?.mode !== undefined) {
      if (!MODES[req.body.mode]) throw new AppError('Unknown assistant mode.', { code: 'invalid_mode' });
      patch.mode = req.body.mode;
    }
    const updated = await store.update('conversations', conversation.id, patch);
    res.json({ conversation: publicConversation(updated) });
  });

  router.delete('/conversations/:id', auth.requireUser, async (req, res) => {
    const conversation = await assertConversationOwner(store, req.user, req.params.id);
    await deleteConversationCascade(store, conversation.id);
    res.json({ ok: true });
  });

  router.post('/conversations/:id/share', auth.requireUser, async (req, res) => {
    const conversation = await assertConversationOwner(store, req.user, req.params.id);
    const existing = await store.findOne('shares', (s) => s.conversation_id === conversation.id);
    if (existing) return res.json({ shareId: existing.id });
    const share = await store.insert('shares', {
      id: createId('shr'),
      conversation_id: conversation.id,
      user_id: req.user.id,
      created_at: nowIso(),
    });
    return res.status(201).json({ shareId: share.id });
  });

  router.delete('/conversations/:id/share', auth.requireUser, async (req, res) => {
    const conversation = await assertConversationOwner(store, req.user, req.params.id);
    await store.removeWhere('shares', (s) => s.conversation_id === conversation.id);
    res.json({ ok: true });
  });

  router.get('/share/:shareId', async (req, res) => {
    const share = await store.get('shares', String(req.params.shareId));
    if (!share) throw new AppError('This shared conversation is unavailable.', { status: 404, code: 'not_found' });
    const conversation = await store.get('conversations', share.conversation_id);
    if (!conversation) throw new AppError('This shared conversation is unavailable.', { status: 404, code: 'not_found' });
    const messages = await messagesOf(store, conversation.id);
    res.json({
      conversation: {
        title: conversation.title,
        mode: conversation.mode,
        sharedAt: share.created_at,
      },
      messages: messages.map((m) => ({ role: m.role, content: m.content, images: m.images || [], createdAt: m.created_at })),
    });
  });

  router.get('/memories', auth.requireUser, async (req, res) => {
    const memories = (await store.find('memories', (m) => m.user_id === req.user.id)).sort((a, b) =>
      String(b.created_at).localeCompare(String(a.created_at)),
    );
    res.json({
      memories: memories.map((m) => ({ id: m.id, content: m.content, enabled: m.enabled !== false, createdAt: m.created_at })),
      memoryEnabled: req.user.settings?.memoryEnabled !== false,
      autoMemory: Boolean(req.user.settings?.autoMemory),
    });
  });

  router.post('/memories', auth.requireUser, async (req, res) => {
    const content = requireString(req.body?.content, { field: 'content', max: 500 });
    const memory = await store.insert('memories', {
      id: createId('mem'),
      user_id: req.user.id,
      content,
      enabled: true,
      source: 'manual',
      created_at: nowIso(),
    });
    res.status(201).json({ memory: { id: memory.id, content: memory.content, enabled: true, createdAt: memory.created_at } });
  });

  router.patch('/memories/:id', auth.requireUser, async (req, res) => {
    const memory = await store.get('memories', req.params.id);
    if (!memory || memory.user_id !== req.user.id) throw new AppError('Memory not found.', { status: 404, code: 'not_found' });
    const patch = {};
    if (req.body?.content !== undefined) patch.content = requireString(req.body.content, { field: 'content', max: 500 });
    if (req.body?.enabled !== undefined) patch.enabled = Boolean(req.body.enabled);
    const updated = await store.update('memories', memory.id, patch);
    res.json({ memory: { id: updated.id, content: updated.content, enabled: updated.enabled !== false, createdAt: updated.created_at } });
  });

  router.delete('/memories/:id', auth.requireUser, async (req, res) => {
    const memory = await store.get('memories', req.params.id);
    if (!memory || memory.user_id !== req.user.id) throw new AppError('Memory not found.', { status: 404, code: 'not_found' });
    await store.remove('memories', memory.id);
    res.json({ ok: true });
  });

  router.delete('/memories', auth.requireUser, async (req, res) => {
    const removed = await store.removeWhere('memories', (m) => m.user_id === req.user.id);
    res.json({ ok: true, removed });
  });

  router.get('/usage', auth.requireUser, async (req, res) => {
    res.json({ usage: await usageSummary(store, req.user, config) });
  });

  return router;
}
