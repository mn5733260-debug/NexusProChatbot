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
    const res = await send('/chat/completions', {
      body: { model, messages, temperature, max_tokens: maxTokens, stream: true },
      raw: true,
      timeoutMs: 120000,
      signal,
    });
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
    const payload = await send('/chat/completions', {
      body: {
        model,
        messages,
        temperature,
        max_tokens: maxTokens,
        ...(jsonMode ? { response_format: { type: 'json_object' } } : {}),
      },
      signal,
    });
    return payload.choices?.[0]?.message?.content ?? '';
  }

  async function transcribe({ base64, mime = 'audio/webm', filename = 'speech.webm', language }) {
    if (mock) return { text: 'What is the latest development in AI today?', model: 'mock-whisper' };
    const form = new FormData();
    form.append('model', config.groq.sttModel);
    form.append('response_format', 'json');
    if (language) form.append('language', language);
    form.append('file', new Blob([Buffer.from(base64, 'base64')], { type: mime }), filename);
    const payload = await send('/audio/transcriptions', { body: form, timeoutMs: 60000, headers: {} });
    return { text: payload.text || '', model: config.groq.sttModel };
  }

  async function speak({ text, voice, format = 'mp3' }) {
    if (mock) {
      return { buffer: Buffer.from('mock-audio'), contentType: 'audio/mpeg', model: 'mock-tts' };
    }
    const res = await send('/audio/speech', {
      body: {
        model: config.groq.ttsModel,
        input: text.slice(0, 4000),
        voice: voice || config.groq.ttsVoice,
        response_format: format,
      },
      raw: true,
      timeoutMs: 60000,
    });
    const buffer = Buffer.from(await res.arrayBuffer());
    return { buffer, contentType: format === 'wav' ? 'audio/wav' : 'audio/mpeg', model: config.groq.ttsModel };
  }

  async function models() {
    if (mock) return [config.groq.chatModel, config.groq.fastModel];
    const payload = await send('/models', { method: 'GET', timeoutMs: 15000 });
    return (payload.data || []).map((m) => m.id);
  }

  return { ready, streamChat, chat, transcribe, speak, models, name: 'groq' };
}

/** Try the requested model, then the configured fast model if the identifier is unavailable. */
export function chatModels(config, requested) {
  const primary = requested || config.groq.chatModel;
  const list = [primary];
  if (config.groq.fastModel && !list.includes(config.groq.fastModel)) list.push(config.groq.fastModel);
  return list;
}
