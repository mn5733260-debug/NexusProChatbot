const BASE = '';

export class ApiError extends Error {
  constructor(message, { code = 'error', hint = '', status = 0 } = {}) {
    super(message);
    this.code = code;
    this.hint = hint;
    this.status = status;
  }
}

async function request(path, { method = 'GET', body, signal } = {}) {
  const res = await fetch(`${BASE}/api${path}`, {
    method,
    credentials: 'same-origin',
    headers: body === undefined ? undefined : { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal,
  });
  const text = await res.text();
  let payload = null;
  try {
    payload = text ? JSON.parse(text) : null;
  } catch {
    payload = null;
  }
  if (!res.ok) {
    const error = payload?.error || {};
    throw new ApiError(error.message || `Request failed (${res.status}).`, {
      code: error.code || 'request_failed',
      hint: error.hint || '',
      status: res.status,
    });
  }
  return payload;
}

export const api = {
  me: () => request('/auth/me'),
  signup: (body) => request('/auth/signup', { method: 'POST', body }),
  login: (body) => request('/auth/login', { method: 'POST', body }),
  guest: () => request('/auth/guest', { method: 'POST', body: {} }),
  logout: () => request('/auth/logout', { method: 'POST', body: {} }),
  updateProfile: (body) => request('/auth/profile', { method: 'PATCH', body }),
  changePassword: (body) => request('/auth/password', { method: 'POST', body }),
  requestReset: (body) => request('/auth/password-reset/request', { method: 'POST', body }),
  confirmReset: (body) => request('/auth/password-reset/confirm', { method: 'POST', body }),
  requestVerification: () => request('/auth/email/verify-request', { method: 'POST', body: {} }),
  verifyEmail: (token) => request('/auth/email/verify', { method: 'POST', body: { token } }),
  deleteAccount: () => request('/auth/account', { method: 'DELETE' }),

  conversations: (q = '') => request(`/conversations${q ? `?q=${encodeURIComponent(q)}` : ''}`),
  conversation: (id) => request(`/conversations/${id}`),
  createConversation: (body = {}) => request('/conversations', { method: 'POST', body }),
  updateConversation: (id, body) => request(`/conversations/${id}`, { method: 'PATCH', body }),
  deleteConversation: (id) => request(`/conversations/${id}`, { method: 'DELETE' }),
  shareConversation: (id) => request(`/conversations/${id}/share`, { method: 'POST', body: {} }),
  unshareConversation: (id) => request(`/conversations/${id}/share`, { method: 'DELETE' }),
  sharedConversation: (shareId) => request(`/share/${shareId}`),

  memories: () => request('/memories'),
  addMemory: (content) => request('/memories', { method: 'POST', body: { content } }),
  updateMemory: (id, body) => request(`/memories/${id}`, { method: 'PATCH', body }),
  deleteMemory: (id) => request(`/memories/${id}`, { method: 'DELETE' }),
  clearMemories: () => request('/memories', { method: 'DELETE' }),
  usage: () => request('/usage').then((data) => data.usage),

  complete: (body) => request('/chat/complete', { method: 'POST', body }),
  research: (query) => request('/research', { method: 'POST', body: { query } }),

  imageOptions: () => request('/images/options'),
  images: () => request('/images'),
  generateImage: (body) => request('/images/generate', { method: 'POST', body }),
  deleteImage: (id) => request(`/images/${id}`, { method: 'DELETE' }),

  videos: () => request('/videos'),
  createVideo: (body) => request('/videos', { method: 'POST', body }),
  video: (id) => request(`/videos/${id}`),
  deleteVideo: (id) => request(`/videos/${id}`, { method: 'DELETE' }),

  voices: () => request('/voice/voices'),
  transcribe: (audio, language) => request('/voice/transcribe', { method: 'POST', body: { audio, language } }),
  speak: (text, voice) => request('/voice/speak', { method: 'POST', body: { text, voice } }),

  diagnostics: () => request('/diagnostics'),
  health: () => request('/health'),
};

/**
 * Streams a chat turn over SSE (POST + ReadableStream), calling onEvent for
 * each server event: start | sources | delta | done | error.
 */
export async function streamChat(body, { onEvent, signal } = {}) {
  const res = await fetch(`${BASE}/api/chat/stream`, {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json', Accept: 'text/event-stream' },
    body: JSON.stringify(body),
    signal,
  });

  if (!res.ok || !res.body) {
    let payload = null;
    try {
      payload = JSON.parse(await res.text());
    } catch {
      payload = null;
    }
    const error = payload?.error || {};
    throw new ApiError(error.message || `The assistant request failed (${res.status}).`, {
      code: error.code || 'stream_failed',
      hint: error.hint || '',
      status: res.status,
    });
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let finished = false;

  while (!finished) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    let boundary = buffer.indexOf('\n\n');
    while (boundary !== -1) {
      const chunk = buffer.slice(0, boundary).trim();
      buffer = buffer.slice(boundary + 2);
      if (chunk.startsWith('data:')) {
        const raw = chunk.slice(5).trim();
        if (raw) {
          try {
            const event = JSON.parse(raw);
            onEvent?.(event);
            if (event.type === 'done' || event.type === 'error') finished = true;
          } catch {
            /* ignore malformed frame */
          }
        }
      }
      boundary = buffer.indexOf('\n\n');
    }
  }
}

export function fileToDataUrl(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(new Error('That file could not be read.'));
    reader.readAsDataURL(file);
  });
}

export function downloadDataUrl(dataUrl, filename) {
  const link = document.createElement('a');
  link.href = dataUrl;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
}
