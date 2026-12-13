import { Router } from 'express';
import { AppError, rateLimiter, requireString, sanitizeDataUrl } from '../lib/http.js';
import { MODES, MEMORY_EXTRACTION_PROMPT, TITLE_PROMPT, buildSystemPrompt } from '../lib/prompts.js';
import { createId, nowIso } from '../store.js';
import { usageSummary } from '../lib/limits.js';
import { chatModels } from '../providers/groq.js';
import { deriveTitle, messagesOf, ownedConversation, publicMessage } from '../lib/data.js';

const MAX_IMAGES = 2;

export function createChatRoutes({ store, config, groq, search, auth }) {
  const router = Router();
  const limiter = rateLimiter({ windowMs: 60_000, max: 20, keyPrefix: 'chat' });

  function openStream(res) {
    res.status(200);
    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    if (typeof res.flushHeaders === 'function') res.flushHeaders();
    return (event) => {
      if (res.writableEnded) return;
      res.write(`data: ${JSON.stringify(event)}\n\n`);
    };
  }

  function toProviderMessages(rows) {
    return rows
      .filter((row) => row.role === 'user' || row.role === 'assistant')
      .map((row) => {
        const images = Array.isArray(row.images) ? row.images : [];
        if (row.role === 'user' && images.length) {
          return {
            role: 'user',
            content: [
              { type: 'text', text: row.content || 'Describe and analyse this image in detail.' },
              ...images.slice(0, MAX_IMAGES).map((url) => ({ type: 'image_url', image_url: { url } })),
            ],
          };
        }
        return { role: row.role, content: row.content || '' };
      });
  }

  async function prepareTurn({ user, body, emit }) {
    const mode = MODES[body?.mode] ? body.mode : 'chat';
    const regenerate = Boolean(body?.regenerate);
    const requestedModel = typeof body?.model === 'string' ? body.model.slice(0, 80) : '';
    const webSearch = Boolean(body?.webSearch);
    const content = String(body?.message ?? '').trim().slice(0, config.limits.maxMessageChars);
    const images = (Array.isArray(body?.images) ? body.images : [])
      .slice(0, MAX_IMAGES)
      .map((item) => sanitizeDataUrl(item, { maxBytes: config.limits.uploadMaxBytes }))
      .filter(Boolean)
      .map((item) => item.dataUrl);

    if (!regenerate && !content && !images.length) {
      throw new AppError('Type a message or attach an image first.', { code: 'empty_message' });
    }

    let conversation = body?.conversationId ? await ownedConversation(store, user, body.conversationId) : null;
    if (body?.conversationId && !conversation) {
      throw new AppError('Conversation not found.', { status: 404, code: 'not_found' });
    }

    if (!regenerate) {
      const usage = await usageSummary(store, user, config);
      if (usage.messages.remaining <= 0) {
        throw new AppError(
          `You have used today's ${usage.messages.limit} messages. The allowance resets at ${usage.messages.resetAt}.`,
          { status: 429, code: 'message_limit_reached' },
        );
      }
    }

    if (!conversation) {
      conversation = await store.insert('conversations', {
        id: createId('cnv'),
        user_id: user.id,
        title: deriveTitle(content || 'Image question'),
        mode,
        created_at: nowIso(),
        updated_at: nowIso(),
      });
    } else if (mode !== 'chat' && conversation.mode !== mode) {
      conversation = await store.update('conversations', conversation.id, { mode });
    }

    let userMessage;
    if (regenerate) {
      const rows = await messagesOf(store, conversation.id);
      const lastAssistant = [...rows].reverse().find((row) => row.role === 'assistant');
      if (lastAssistant) await store.remove('messages', lastAssistant.id);
      userMessage = [...rows].reverse().find((row) => row.role === 'user');
      if (!userMessage) throw new AppError('There is nothing to regenerate yet.', { code: 'nothing_to_regenerate' });
    } else {
      userMessage = await store.insert('messages', {
        id: createId('msg'),
        conversation_id: conversation.id,
        user_id: user.id,
        role: 'user',
        content,
        images,
        sources: [],
        model: null,
        created_at: nowIso(),
      });
    }

    const history = await messagesOf(store, conversation.id, config.limits.historyMessages);
    const memoryEnabled = user.settings?.memoryEnabled !== false;
    const memories = memoryEnabled
      ? (await store.find('memories', (m) => m.user_id === user.id && m.enabled !== false)).slice(0, 20)
      : [];

    let sources = [];
    let notice = '';
    if (webSearch || mode === 'research') {
      const query = content || userMessage.content || 'latest news';
      try {
        const result = await search.search(query, { max: 6 });
        sources = result.results;
        emit?.({ type: 'sources', sources, provider: result.provider });
      } catch (error) {
        notice = error?.message || 'Live search failed.';
        if (mode === 'research') throw error;
      }
    }

    let system = buildSystemPrompt({
      mode,
      memories,
      sources,
      userName: user.display_name || '',
      memoryEnabled,
    });
    if (notice) {
      system += `\n\nLive search failed for this turn (${notice}). Say plainly that you could not retrieve live results and answer from your existing knowledge, marking anything that may be outdated.`;
    }

    return { conversation, userMessage, history, system, sources, notice, mode, requestedModel, images };
  }

  async function streamReply({ turn, signal, onDelta }) {
    const candidates = chatModels(config, turn.requestedModel);
    const messages = [{ role: 'system', content: turn.system }, ...toProviderMessages(turn.history)];
    let text = '';
    let failure = null;
    let modelUsed = candidates[0];
    for (const model of candidates) {
      try {
        for await (const delta of groq.streamChat({ messages, model, signal })) {
          text += delta;
          onDelta(delta);
        }
        modelUsed = model;
        failure = null;
        break;
      } catch (error) {
        failure = error;
        if (text.length > 0) break;
        if (!String(error?.code || '').includes('model_unavailable')) break;
      }
    }
    if (failure) throw failure;
    return { text, modelUsed };
  }

  async function saveReply({ user, turn, text, modelUsed }) {
    const assistant = await store.insert('messages', {
      id: createId('msg'),
      conversation_id: turn.conversation.id,
      user_id: user.id,
      role: 'assistant',
      content: text,
      images: [],
      sources: turn.sources,
      model: modelUsed,
      created_at: nowIso(),
    });
    const updated = await store.update('conversations', turn.conversation.id, {
      updated_at: nowIso(),
      mode: turn.mode,
    });
    return { assistant, conversation: updated };
  }

  async function refineTitle({ user, turn, replyText }) {
    if (!groq.ready) return;
    const rows = await messagesOf(store, turn.conversation.id);
    if (rows.length > 2) return;
    try {
      const raw = await groq.chat({
        messages: [
          { role: 'system', content: TITLE_PROMPT },
          {
            role: 'user',
            content: `User: ${(turn.userMessage.content || 'Image question').slice(0, 400)}\nAssistant: ${replyText.slice(0, 400)}`,
          },
        ],
        model: config.groq.fastModel,
        maxTokens: 24,
        temperature: 0.3,
      });
      const title = String(raw || '')
        .replace(/^["'#\s]+|["'\s.]+$/g, '')
        .slice(0, 70);
      if (title) await store.update('conversations', turn.conversation.id, { title });
    } catch {
      /* title refinement is best-effort */
    }
  }

  async function maybeStoreMemories({ user, turn, replyText }) {
    if (!groq.ready || !user.settings?.autoMemory || user.settings?.memoryEnabled === false) return;
    try {
      const raw = await groq.chat({
        messages: [
          { role: 'system', content: MEMORY_EXTRACTION_PROMPT },
          {
            role: 'user',
            content: `User message: ${turn.userMessage.content}\nAssistant reply: ${replyText.slice(0, 600)}`,
          },
        ],
        model: config.groq.fastModel,
        maxTokens: 200,
        temperature: 0.1,
        jsonMode: true,
      });
      const parsed = JSON.parse(raw);
      const items = Array.isArray(parsed) ? parsed : Array.isArray(parsed?.memories) ? parsed.memories : [];
      const existing = await store.find('memories', (m) => m.user_id === user.id);
      for (const item of items.slice(0, 3)) {
        const content = String(item || '').trim().slice(0, 400);
        if (!content) continue;
        if (existing.some((m) => m.content.toLowerCase() === content.toLowerCase())) continue;
        await store.insert('memories', {
          id: createId('mem'),
          user_id: user.id,
          content,
          enabled: true,
          source: 'auto',
          created_at: nowIso(),
        });
      }
    } catch {
      /* memory extraction is best-effort */
    }
  }

  router.post('/chat/stream', auth.requireUser, limiter, async (req, res) => {
    const emit = openStream(res);
    const controller = new AbortController();
    req.on('close', () => controller.abort());
    let turn = null;
    try {
      turn = await prepareTurn({ user: req.user, body: req.body, emit });
      emit({ type: 'start', conversationId: turn.conversation.id, mode: turn.mode, notice: turn.notice || '' });
      const { text, modelUsed } = await streamReply({
        turn,
        signal: controller.signal,
        onDelta: (delta) => emit({ type: 'delta', text: delta }),
      });
      const finalText = text.trim()
        ? text
        : 'I could not produce a reply for that request. Please try rephrasing it.';
      const { assistant, conversation } = await saveReply({ user: req.user, turn, text: finalText, modelUsed });
      emit({
        type: 'done',
        conversation: { id: conversation.id, title: conversation.title, mode: conversation.mode },
        message: publicMessage(assistant),
        model: modelUsed,
        usage: await usageSummary(store, req.user, config),
      });
      res.end();
      void refineTitle({ user: req.user, turn, replyText: finalText });
      void maybeStoreMemories({ user: req.user, turn, replyText: finalText });
    } catch (error) {
      if (!res.headersSent) throw error;
      emit({
        type: 'error',
        error: {
          code: error?.code || 'error',
          message: error?.message || 'The assistant could not answer.',
          hint: error?.hint || '',
        },
        conversationId: turn?.conversation?.id || null,
      });
      res.end();
    }
  });

  router.post('/chat/complete', auth.requireUser, limiter, async (req, res) => {
    const turn = await prepareTurn({ user: req.user, body: req.body });
    const candidates = chatModels(config, turn.requestedModel);
    const messages = [{ role: 'system', content: turn.system }, ...toProviderMessages(turn.history)];
    let text = '';
    let modelUsed = candidates[0];
    let failure = null;
    for (const model of candidates) {
      try {
        text = await groq.chat({ messages, model, maxTokens: 900, temperature: 0.5 });
        modelUsed = model;
        failure = null;
        break;
      } catch (error) {
        failure = error;
        if (!String(error?.code || '').includes('model_unavailable')) break;
      }
    }
    if (failure) throw failure;
    const { assistant, conversation } = await saveReply({
      user: req.user,
      turn,
      text: text || 'I could not produce a reply for that request.',
      modelUsed,
    });
    res.json({
      conversation: { id: conversation.id, title: conversation.title, mode: conversation.mode },
      message: publicMessage(assistant),
      model: modelUsed,
      sources: turn.sources,
      usage: await usageSummary(store, req.user, config),
    });
  });

  router.post('/research', auth.requireUser, limiter, async (req, res) => {
    const query = requireString(req.body?.query, { field: 'query', max: 400 });
    const result = await search.search(query, { max: 8 });
    const answer = await groq.chat({
      messages: [
        { role: 'system', content: buildSystemPrompt({ mode: 'research', sources: result.results }) },
        { role: 'user', content: query },
      ],
      model: config.groq.chatModel,
      maxTokens: 1600,
      temperature: 0.2,
    });
    res.json({
      query,
      answer,
      sources: result.results,
      provider: result.provider,
      retrievedAt: result.retrievedAt,
    });
  });

  return router;
}
