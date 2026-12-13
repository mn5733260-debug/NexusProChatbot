import { Router } from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { config, providerStatus } from '../config.js';

const cache = { groq: { at: 0, ok: null, detail: '' } };

export function createSystemRoutes({ store, auth, groq, search, images, video }) {
  const router = Router();

  router.get('/health', async (req, res) => {
    res.json({
      status: 'ok',
      uptime: Math.round(process.uptime()),
      store: store.kind,
      providers: providerStatus(),
    });
  });

  async function checkGroq() {
    if (!groq.ready) {
      return {
        status: 'missing_key',
        detail: 'GROQ_API_KEY is not set, so chat, voice and image analysis are unavailable.',
        cause: 'No language-model provider credential.',
        action: 'Add GROQ_API_KEY in Settings → Environment variables (free key at console.groq.com/keys).',
      };
    }
    if (Date.now() - cache.groq.at < 60_000 && cache.groq.ok !== null) return cache.groq.value;
    try {
      const models = await groq.models();
      const hasChat = models.includes(config.groq.chatModel);
      const value = {
        status: hasChat ? 'ok' : 'degraded',
        detail: hasChat
          ? `Connected. ${models.length} models available; using ${config.groq.chatModel}.`
          : `Connected, but ${config.groq.chatModel} is not in the model list. A fallback model will be tried.`,
        cause: hasChat ? '' : 'The configured model identifier may have been retired.',
        action: hasChat ? '' : `Set GROQ_CHAT_MODEL to one of: ${models.slice(0, 6).join(', ')}.`,
      };
      cache.groq = { at: Date.now(), ok: true, value };
      return value;
    } catch (error) {
      const value = {
        status: 'error',
        detail: error.message,
        cause: error.code === 'groq_unauthorized' ? 'The API key was rejected.' : 'The provider could not be reached.',
        action: error.code === 'groq_unauthorized'
          ? 'Replace GROQ_API_KEY with a valid key from console.groq.com/keys.'
          : 'Check outbound network access and retry.',
      };
      cache.groq = { at: Date.now(), ok: false, value };
      return value;
    }
  }

  router.get('/diagnostics', auth.requireUser, async (req, res) => {
    const groqCheck = await checkGroq();
    const storeHealthy = await store.health();
    const clientBuilt = fs.existsSync(path.join(config.clientDir, 'index.html'));
    const searchConfigured = providerStatus().search;

    const items = [
      {
        feature: 'AI chat (Groq)',
        status: groqCheck.status,
        detail: groqCheck.detail,
        cause: groqCheck.cause,
        action: groqCheck.action,
        autoRepairable: false,
      },
      {
        feature: 'Database',
        status: storeHealthy ? 'ok' : 'error',
        detail: store.kind === 'supabase'
          ? 'Connected to Supabase Postgres.'
          : 'Using the local durable store. Data persists on this instance but is not shared across replicas.',
        cause: store.kind === 'supabase' ? '' : 'SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are not configured.',
        action: store.kind === 'supabase'
          ? ''
          : 'Add SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY to store users and chats in Postgres.',
        autoRepairable: false,
      },
      {
        feature: 'Authentication',
        status: 'ok',
        detail: 'Email/password accounts and guest sessions are enabled with httpOnly cookie sessions.',
        cause: '',
        action: '',
        autoRepairable: false,
      },
      {
        feature: 'Transactional email',
        status: config.email.resendKey ? 'ok' : 'missing_key',
        detail: config.email.resendKey
          ? 'Verification and password-reset emails will be delivered.'
          : 'Email verification and password reset links cannot be delivered.',
        cause: config.email.resendKey ? '' : 'RESEND_API_KEY is not configured.',
        action: config.email.resendKey ? '' : 'Add RESEND_API_KEY and EMAIL_FROM to enable email delivery.',
        autoRepairable: false,
      },
      {
        feature: 'Image generation',
        status: 'ok',
        detail: images.keyed
          ? `Using the configured keyed provider (${images.name}, ${config.images.model}).`
          : 'Using the keyless Pollinations (Flux) image service — no API key required.',
        cause: '',
        action: images.keyed ? '' : 'Optional: add IMAGE_PROVIDER_API_KEY for a dedicated image provider.',
        autoRepairable: false,
      },
      {
        feature: 'Image analysis (vision)',
        status: groq.ready ? 'ok' : 'missing_key',
        detail: groq.ready
          ? `Images are analysed with ${config.groq.visionModel}.`
          : 'Vision needs the Groq provider.',
        cause: groq.ready ? '' : 'GROQ_API_KEY is not configured.',
        action: groq.ready ? '' : 'Add GROQ_API_KEY.',
        autoRepairable: false,
      },
      {
        feature: 'Voice (speech-to-text + speech)',
        status: groq.ready ? 'ok' : 'missing_key',
        detail: groq.ready
          ? `Groq Whisper (${config.groq.sttModel}) for listening and PlayAI TTS (${config.groq.ttsModel}) for speaking.`
          : 'Voice needs the Groq provider; the browser can still dictate and read replies locally.',
        cause: groq.ready ? '' : 'GROQ_API_KEY is not configured.',
        action: groq.ready ? '' : 'Add GROQ_API_KEY.',
        autoRepairable: false,
      },
      {
        feature: 'Video generation',
        status: video.ready ? 'ok' : 'missing_key',
        detail: video.ready
          ? `fal.ai queue API ready with ${video.model}.`
          : 'Video generation is unavailable until a video provider key is added.',
        cause: video.ready ? '' : 'VIDEO_PROVIDER_API_KEY is not configured.',
        action: video.ready ? '' : 'Add VIDEO_PROVIDER_API_KEY (fal.ai) to enable real video generation.',
        autoRepairable: false,
      },
      {
        feature: 'Live research',
        status: 'ok',
        detail: `Search provider: ${searchConfigured}.`,
        cause: '',
        action: searchConfigured.startsWith('duckduckgo')
          ? 'Optional: add TAVILY_API_KEY or BRAVE_SEARCH_API_KEY for more reliable, higher-volume search.'
          : '',
        autoRepairable: false,
      },
      {
        feature: 'Web client build',
        status: clientBuilt ? 'ok' : 'error',
        detail: clientBuilt ? 'The built client is present and served by the API server.' : 'client/dist is missing.',
        cause: clientBuilt ? '' : 'The production build has not been generated.',
        action: clientBuilt ? '' : 'Run npm run build.',
        autoRepairable: false,
      },
    ];

    let recentErrors = [];
    if (req.user.role === 'admin') {
      const rows = await store.find('errors', () => true);
      recentErrors = rows
        .sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)))
        .slice(0, 15)
        .map((e) => ({ scope: e.scope, message: e.message, code: e.code, createdAt: e.created_at }));
    }

    res.json({
      generatedAt: new Date().toISOString(),
      store: store.kind,
      providers: providerStatus(),
      items,
      recentErrors,
      summary: {
        ok: items.filter((i) => i.status === 'ok').length,
        total: items.length,
      },
    });
  });

  return router;
}
