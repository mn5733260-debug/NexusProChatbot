import path from 'node:path';
import process from 'node:process';

const env = process.env;
const str = (value, fallback = '') => {
  const v = value === undefined || value === null ? '' : String(value).trim();
  return v === '' ? fallback : v;
};
const secret = (value, fallback = '') => {
  // Dashboard pastes often carry wrapping quotes or a stray "Bearer " prefix,
  // which providers reject as an invalid key. Strip them before use.
  let v = str(value, fallback);
  const quoted = /^(['"`])([\s\S]*)\1$/.exec(v);
  if (quoted) v = quoted[2].trim();
  v = v.replace(/^Bearer\s+/i, '').trim();
  return v;
};
const num = (value, fallback) => {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : fallback;
};
const bool = (value) => /^(1|true|yes|on)$/i.test(String(value ?? ''));
const list = (value) => str(value).split(',').map((s) => s.trim()).filter(Boolean);

// A video provider is chosen from whichever credential is present so that a
// Replicate token or a fal key both work without extra configuration.
function videoProvider() {
  const explicit = str(env.VIDEO_PROVIDER).toLowerCase();
  if (explicit) return explicit;
  if (secret(env.VIDEO_PROVIDER_API_KEY) || secret(env.FAL_KEY)) return 'fal';
  if (secret(env.REPLICATE_API_TOKEN)) return 'replicate';
  return 'none';
}

export const config = {
  port: num(env.PORT, 3000),
  nodeEnv: str(env.NODE_ENV, 'development'),
  dataDir: str(env.DATA_DIR) || path.join(process.cwd(), 'data'),
  clientDir: path.join(process.cwd(), 'client', 'dist'),
  session: {
    cookie: 'np_session',
    ttlMs: 30 * 24 * 60 * 60 * 1000,
    secure: str(env.NODE_ENV) === 'production',
  },
  limits: {
    messagesPerDay: num(env.MESSAGE_DAILY_LIMIT, 400),
    maxMessageChars: 24000,
    imagesPerDay: num(env.IMAGE_DAILY_LIMIT, 6),
    videoWeeklySeconds: num(env.VIDEO_WEEKLY_SECONDS, 240),
    videoMinSeconds: 3,
    videoMaxSeconds: 30,
    uploadMaxBytes: 8 * 1024 * 1024,
    historyMessages: 24,
  },
  groq: {
    apiKey: secret(env.GROQ_API_KEY),
    baseUrl: str(env.GROQ_BASE_URL, 'https://api.groq.com/openai/v1').replace(/\/+$/, ''),
    chatModel: str(env.GROQ_CHAT_MODEL, 'llama-3.3-70b-versatile'),
    fastModel: str(env.GROQ_FAST_MODEL, 'llama-3.1-8b-instant'),
    visionModel: str(env.GROQ_VISION_MODEL, 'meta-llama/llama-4-scout-17b-16e-instruct'),
    sttModel: str(env.GROQ_STT_MODEL, 'whisper-large-v3-turbo'),
    ttsModel: str(env.GROQ_TTS_MODEL, 'playai-tts'),
    ttsVoice: str(env.GROQ_TTS_VOICE, 'Fritz-PlayAI'),
  },
  images: {
    apiKey: secret(env.IMAGE_PROVIDER_API_KEY) || secret(env.OPENAI_API_KEY),
    baseUrl: str(env.IMAGE_BASE_URL, 'https://api.openai.com/v1').replace(/\/+$/, ''),
    model: str(env.IMAGE_MODEL, 'gpt-image-1'),
    pollinationsBase: str(env.POLLINATIONS_BASE_URL, 'https://image.pollinations.ai').replace(/\/+$/, ''),
  },
  video: {
    provider: videoProvider(),
    apiKey:
      secret(env.VIDEO_PROVIDER_API_KEY) ||
      secret(env.FAL_KEY) ||
      secret(env.REPLICATE_API_TOKEN),
    queueBase: str(env.VIDEO_QUEUE_BASE_URL, 'https://queue.fal.run').replace(/\/+$/, ''),
    model: str(env.VIDEO_MODEL, 'fal-ai/ltx-video'),
    replicateBase: str(env.REPLICATE_BASE_URL, 'https://api.replicate.com/v1').replace(/\/+$/, ''),
    replicateModel: str(env.REPLICATE_VIDEO_MODEL),
  },
  search: {
    tavilyKey: str(env.TAVILY_API_KEY),
    braveKey: str(env.BRAVE_SEARCH_API_KEY),
    serpapiKey: str(env.SERPAPI_API_KEY),
    ddgBase: str(env.DDG_BASE_URL, 'https://html.duckduckgo.com').replace(/\/+$/, ''),
    wikiBase: str(env.WIKI_BASE_URL, 'https://en.wikipedia.org').replace(/\/+$/, ''),
  },
  supabase: {
    url: str(env.SUPABASE_URL).replace(/\/+$/, ''),
    anonKey: secret(env.SUPABASE_ANON_KEY),
    serviceKey: secret(env.SUPABASE_SERVICE_ROLE_KEY),
  },
  email: {
    resendKey: str(env.RESEND_API_KEY),
    from: str(env.EMAIL_FROM, 'NexusPro <no-reply@nexuspro.local>'),
  },
  adminEmails: list(env.ADMIN_EMAILS).map((e) => e.toLowerCase()),
  devMock: bool(env.DEV_MOCK_PROVIDERS),
};

export function providerStatus() {
  const imageMode = config.images.apiKey ? `keyed:${config.images.model}` : 'pollinations (keyless)';
  return {
    groq: Boolean(config.groq.apiKey),
    database: config.supabase.url && config.supabase.serviceKey ? 'supabase' : 'local',
    image: imageMode,
    video: config.video.provider === 'none' ? false : config.video.provider,
    search: config.search.tavilyKey
      ? 'tavily'
      : config.search.braveKey
        ? 'brave'
        : config.search.serpapiKey
          ? 'serpapi'
          : 'duckduckgo+wikipedia (keyless)',
    email: Boolean(config.email.resendKey),
  };
}
