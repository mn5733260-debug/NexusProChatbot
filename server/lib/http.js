export class AppError extends Error {
  constructor(message, { status = 400, code = 'bad_request', hint = '', details = null } = {}) {
    super(message);
    this.status = status;
    this.code = code;
    this.hint = hint;
    this.details = details;
  }
}

export class ProviderError extends AppError {
  constructor(provider, message, { status = 502, code = 'provider_error', hint = '' } = {}) {
    super(message, { status, code: `${provider}_${code}`, hint });
    this.provider = provider;
  }
}

export function fail(res, status, code, message, hint = '') {
  return res.status(status).json({ error: { code, message, hint } });
}

export function clientIp(req) {
  const forwarded = req.headers['x-forwarded-for'];
  if (typeof forwarded === 'string' && forwarded.length > 0) return forwarded.split(',')[0].trim();
  return req.socket?.remoteAddress || 'unknown';
}

/** Simple in-memory sliding-window limiter (per process). */
export function rateLimiter({ windowMs, max, keyPrefix = 'rl' }) {
  const hits = new Map();
  return (req, res, next) => {
    const identity = req.user?.id || clientIp(req);
    const key = `${keyPrefix}:${identity}`;
    const now = Date.now();
    const entry = hits.get(key);
    if (!entry || entry.resetAt <= now) {
      hits.set(key, { count: 1, resetAt: now + windowMs });
      return next();
    }
    entry.count += 1;
    if (entry.count > max) {
      res.setHeader('Retry-After', String(Math.ceil((entry.resetAt - now) / 1000)));
      return fail(res, 429, 'rate_limited', 'Too many requests. Please slow down and try again shortly.');
    }
    return next();
  };
}

export function requireString(value, { field, min = 1, max = 4000 }) {
  if (typeof value !== 'string' || value.trim().length < min) {
    throw new AppError(`${field} is required`, { code: 'invalid_input', hint: `Provide ${field}.` });
  }
  if (value.length > max) {
    throw new AppError(`${field} is too long (max ${max} characters)`, { code: 'invalid_input' });
  }
  return value.trim();
}

export function optionalString(value, { max = 200 } = {}) {
  if (typeof value !== 'string') return '';
  return value.trim().slice(0, max);
}

export function isEmail(value) {
  return typeof value === 'string' && /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(value) && value.length <= 254;
}

export function sanitizeDataUrl(dataUrl, { maxBytes = 8 * 1024 * 1024 } = {}) {
  if (typeof dataUrl !== 'string') return null;
  const match = /^data:(image\/(png|jpe?g|webp|gif));base64,([A-Za-z0-9+/=]+)$/.exec(dataUrl);
  if (!match) return null;
  const bytes = Math.floor((match[3].length * 3) / 4);
  if (bytes > maxBytes) return null;
  return { mime: match[1], base64: match[3], dataUrl };
}

export function escapeHtml(value) {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function logError(store, scope, error, meta = {}) {
  const entry = {
    id: `err_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`,
    scope,
    message: String(error?.message || error).slice(0, 800),
    code: error?.code || 'error',
    meta: JSON.stringify(meta).slice(0, 1200),
    created_at: new Date().toISOString(),
  };
  console.error(`[${scope}]`, entry.message, meta);
  store.insert('errors', entry).catch(() => {});
}
