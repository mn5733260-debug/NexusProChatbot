import { ProviderError } from '../lib/http.js';

function providerFailure(provider, res, text) {
  let payload = null;
  try {
    payload = JSON.parse(text);
  } catch {
    payload = null;
  }
  const raw = payload?.error?.message || payload?.message || text.slice(0, 300) || `HTTP ${res.status}`;
  let code = 'error';
  let hint = '';
  if (res.status === 401 || res.status === 403) {
    code = 'unauthorized';
    hint = 'The provider rejected the API key. Check that the key is valid and active.';
  } else if (res.status === 429) {
    code = 'rate_limited';
    hint = 'The provider rate limit or quota was reached. Wait a moment and retry.';
  } else if (res.status === 404) {
    code = 'model_unavailable';
    hint = 'The configured model identifier is not available on this account.';
  } else if (res.status >= 500) {
    code = 'provider_down';
    hint = 'The provider is having problems. Retry shortly.';
  }
  return new ProviderError(provider, `${provider}: ${raw}`, {
    status: res.status === 429 ? 429 : 502,
    code,
    hint,
  });
}

export function createGroqProvider(config) {
  const { apiKey, baseUrl } = config.groq;
  const mock = Boolean(config.devMock);
  const ready = Boolean(apiKey) || mock;

  const MOCK_REPLY =
    'This is a deterministic mock answer from the NexusPro test provider. It confirms the chat pipeline, streaming, persistence and memory wiring all work end to end.';

  // Preferred identifiers per task. Groq retires and re-scopes models per account,
  // so we resolve the configured value against what this key can actually use.
  const MODEL_PREFS = {
    chat: [
      'llama-3.3-70b-versatile',
      'openai/gpt-oss-120b',
      'openai/gpt-oss-20b',
      'qwen/qwen3-32b',
      'llama-3.1-8b-instant',
      'gemma2-9b-it',
      'mixtral-8x7b-32768',
    ],
    vision: [
      'meta-llama/llama-4-scout-17b-16e-instruct',
      'meta-llama/llama-4-maverick-17b-128e-instruct',
      'llama-3.2-11b-vision-preview',
    ],
    stt: ['whisper-large-v3-turbo', 'whisper-large-v3'],
    tts: ['playai-tts', 'playai-tts-arabic'],
  };

  const MODEL_PATTERNS = {
    chat: /llama|gpt|qwen|mixtral|gemma|deepseek|kimi/i,
    vision: /vision|scout|maverick|llama-4/i,
    stt: /whisper/i,
    tts: /tts|playai/i,
  };

  let modelCache = { at: 0, ids: [] };

  async function availableModels({ refresh = false } = {}) {
    if (mock) return [config.groq.chatModel, config.groq.fastModel];
    const fresh = Date.now() - modelCache.at < 10 * 60 * 1000;
    if (!refresh && modelCache.ids.length && fresh) return modelCache.ids;
    try {
      const payload = await send('/models', { method: 'GET', timeoutMs: 15000 });
      modelCache = { at: Date.now(), ids: (payload.data || []).map((m) => m.id).filter(Boolean) };
    } catch {
      modelCache = { at: Date.now(), ids: modelCache.ids };
    }
    return modelCache.ids;
  }

  async function resolveModel(preferred, kind = 'chat') {
    const ids = await availableModels();
    if (!ids.length) return preferred;
    const ordered = [preferred, ...(MODEL_PREFS[kind] || [])].filter(Boolean);
    for (const id of ordered) if (ids.includes(id)) return id;
    const fallback = ids.find((id) => MODEL_PATTERNS[kind]?.test(id));
    return fallback || preferred;
  }

  async function resolveChat(preferred) {
    return resolveModel(preferred || config.groq.chatModel, 'chat');
  }

  async function nextModel(kind, tried) {
    const ids = await availableModels({ refresh: true });
    for (const id of MODEL_PREFS[kind] || []) {
      if (!tried.includes(id) && ids.includes(id)) return id;
    }
    return ids.find((id) => !tried.includes(id) && MODEL_PATTERNS[kind]?.test(id)) || null;
  }


  function ensureReady() {
    if (!ready) {
      throw new ProviderError(
        'groq',
        'GROQ_API_KEY is not configured, so AI answers are unavailable.',
        {
          status: 503,
          code: 'missing_api_key',
          hint: 'Add GROQ_API_KEY in Settings → Environment variables. A free key is available at console.groq.com/keys.',
        },
      );
    }
    if (!mock && !/^gsk_[A-Za-z0-9_-]{10,}$/.test(apiKey)) {
      throw new ProviderError(
        'groq',
        'The saved GROQ_API_KEY is not in Groq key format (it should start with gsk_).',
        {
          status: 503,
          code: 'invalid_api_key_format',
          hint: 'Re-copy the key from console.groq.com/keys without quotes, spaces or line breaks, then save it in Settings → Environment variables.',
        },
      );
    }
  }

  async function send(pathname, { body, method = 'POST', timeoutMs = 90000, signal, raw = false, headers = {} } = {}) {
    ensureReady();
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(new Error('timeout')), timeoutMs);
    const forwardAbort = () => controller.abort();
    if (signal) signal.addEventListener('abort', forwardAbort, { once: true });
    try {
      const res = await fetch(`${baseUrl}${pathname}`, {
        method,
        headers: { Authorization: `Bearer ${apiKey}`, ...headers },
        body: body instanceof FormData ? body : body === undefined ? undefined : JSON.stringify(body),
        signal: controller.signal,
      });
      if (!res.ok) {
        const text = await res.text().catch(() => '');
        throw providerFailure('groq', res, text);
      }
      return raw ? res : await res.json();
    } catch (error) {
      if (error instanceof ProviderError) throw error;
      if (error?.name === 'AbortError') {
        throw new ProviderError('groq', 'The AI provider did not respond in time.', {
          status: 504,
          code: 'timeout',
          hint: 'Try again, or send a shorter prompt.',
        });
      }
      throw new ProviderError('groq', `Could not reach the AI provider: ${error.message}`, {
        status: 502,
        code: 'unreachable',
        hint: 'Check outbound network access from the server.',
      });
    } finally {
      clearTimeout(timer);
      if (signal) signal.removeEventListener('abort', forwardAbort);
    }
  }

  async function* streamChat({ messages, model, temperature = 0.6, maxTokens = 2048, signal }) {
    if (mock) {
      for (const word of MOCK_REPLY.split(' ')) {
        if (signal?.aborted) return;
        yield `${word} `;
      }
      return;
    }
    let res = null;
    let activeModel = await resolveModel(model, 'chat');
    const tried = [];
    for (let attempt = 0; attempt < 3; attempt += 1) {
      tried.push(activeModel);
      try {
        res = await send('/chat/completions', {
          body: { model: activeModel, messages, temperature, max_tokens: maxTokens, stream: true },
          raw: true,
          timeoutMs: 120000,
          signal,
        });
        break;
      } catch (error) {
        if (error?.code !== 'model_unavailable') throw error;
        const fallback = await nextModel('chat', tried);
        if (!fallback) throw error;
        activeModel = fallback;
      }
    }
    if (!res) {
      throw new ProviderError('groq', 'No available Groq chat model could be used for this account.', {
        status: 503,
        code: 'model_unavailable',
        hint: 'The configured model identifiers are not enabled for this API key. Set GROQ_CHAT_MODEL to a model listed in your Groq console.',
      });
    }
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    try {
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const events = buffer.split('\n\n');
        buffer = events.pop() ?? '';
        for (const event of events) {
          for (const line of event.split('\n')) {
            const trimmed = line.trim();
            if (!trimmed.startsWith('data:')) continue;
            const payload = trimmed.slice(5).trim();
            if (payload === '[DONE]') return;
            let json;
            try {
              json = JSON.parse(payload);
            } catch {
              continue;
            }
            const delta = json.choices?.[0]?.delta?.content;
            if (delta) yield delta;
          }
        }
      }
    } finally {
      reader.cancel().catch(() => {});
    }
  }

  async function chat({ messages, model, temperature = 0.4, maxTokens = 1200, signal, jsonMode = false }) {
    if (mock) {
      return jsonMode ? JSON.stringify({ memories: [] }) : MOCK_REPLY;
    }
    let activeModel = await resolveModel(model, 'chat');
    const tried = [];
    let payload = null;
    for (let attempt = 0; attempt < 3; attempt += 1) {
      tried.push(activeModel);
      try {
        payload = await send('/chat/completions', {
          body: {
            model: activeModel,
            messages,
            temperature,
            max_tokens: maxTokens,
            ...(jsonMode ? { response_format: { type: 'json_object' } } : {}),
          },
          signal,
        });
        break;
      } catch (error) {
        if (error?.code !== 'model_unavailable') throw error;
        const fallback = await nextModel('chat', tried);
        if (!fallback) throw error;
        activeModel = fallback;
      }
    }
    return payload?.choices?.[0]?.message?.content ?? '';
  }

  async function transcribe({ base64, mime = 'audio/webm', filename = 'speech.webm', language }) {
    if (mock) return { text: 'What is the latest development in AI today?', model: 'mock-whisper' };
    const model = await resolveModel(config.groq.sttModel, 'stt');
    const form = new FormData();
    form.append('model', model);
    form.append('response_format', 'json');
    if (language) form.append('language', language);
    form.append('file', new Blob([Buffer.from(base64, 'base64')], { type: mime }), filename);
    const payload = await send('/audio/transcriptions', { body: form, timeoutMs: 60000, headers: {} });
    return { text: payload.text || '', model };
  }

  async function speak({ text, voice, format = 'mp3' }) {
    if (mock) {
      return { buffer: Buffer.from('mock-audio'), contentType: 'audio/mpeg', model: 'mock-tts' };
    }
    const model = await resolveModel(config.groq.ttsModel, 'tts');
    const res = await send('/audio/speech', {
      body: {
        model,
        input: text.slice(0, 4000),
        voice: voice || config.groq.ttsVoice,
        response_format: format,
      },
      raw: true,
      timeoutMs: 60000,
    });
    const buffer = Buffer.from(await res.arrayBuffer());
    return { buffer, contentType: format === 'wav' ? 'audio/wav' : 'audio/mpeg', model };
  }

  async function models() {
    if (mock) return [config.groq.chatModel, config.groq.fastModel];
    const payload = await send('/models', { method: 'GET', timeoutMs: 15000 });
    return (payload.data || []).map((m) => m.id);
  }

  return { ready, streamChat, chat, transcribe, speak, models, resolveChat, name: 'groq' };
}

/** Try the requested model, then the configured fast model if the identifier is unavailable. */
export function chatModels(config, requested) {
  const primary = requested || config.groq.chatModel;
  const list = [primary];
  if (config.groq.fastModel && !list.includes(config.groq.fastModel)) list.push(config.groq.fastModel);
  return list;
}
