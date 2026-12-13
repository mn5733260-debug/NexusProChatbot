import { ProviderError } from '../lib/http.js';

/**
 * Video generation.
 *
 * - fal.ai queue API when VIDEO_PROVIDER_API_KEY / FAL_KEY is present.
 * - Replicate predictions API when REPLICATE_API_TOKEN is present (the model is
 *   resolved against a short list of known text-to-video models so an account
 *   without a specific model still works).
 *
 * Without a credential the feature reports itself as unavailable instead of
 * returning placeholder media.
 */
const REPLICATE_MODEL_CANDIDATES = [
  'wan-video/wan-2.5-t2v-fast',
  'minimax/video-01',
  'luma/ray',
  'tencent/hunyuan-video',
];

export function createVideoProvider(config) {
  const mock = Boolean(config.devMock);
  const provider = mock ? 'mock' : config.video.provider || 'none';
  const ready = mock || provider === 'fal' || provider === 'replicate';
  let resolvedModel = '';

  function ensureReady() {
    if (ready) return;
    throw new ProviderError(
      'video',
      'Video generation is not configured. No video provider API key is present.',
      {
        status: 503,
        code: 'missing_api_key',
        hint: 'Add REPLICATE_API_TOKEN or VIDEO_PROVIDER_API_KEY in Settings → Environment variables to enable real video generation.',
      },
    );
  }

  function falHeaders() {
    return { Authorization: `Key ${config.video.apiKey}`, 'Content-Type': 'application/json' };
  }

  function replicateHeaders() {
    return { Authorization: `Bearer ${config.video.apiKey}`, 'Content-Type': 'application/json' };
  }

  async function submitFal({ prompt, durationSeconds, imageUrl = null, aspect = '16:9' }) {
    const body = {
      prompt,
      ...(durationSeconds ? { duration: durationSeconds } : {}),
      ...(aspect ? { aspect_ratio: aspect } : {}),
      ...(imageUrl ? { image_url: imageUrl } : {}),
    };
    let res;
    try {
      res = await fetch(`${config.video.queueBase}/${config.video.model}`, {
        method: 'POST',
        headers: falHeaders(),
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(30000),
      });
    } catch (error) {
      throw new ProviderError('video', `Video provider unreachable: ${error.message}`, {
        status: 502,
        code: 'unreachable',
      });
    }
    const text = await res.text();
    if (!res.ok) {
      throw new ProviderError('video', `Video provider error ${res.status}: ${text.slice(0, 200)}`, {
        status: res.status === 429 ? 429 : 502,
        code: res.status === 401 ? 'unauthorized' : 'error',
        hint: res.status === 401 ? 'Check VIDEO_PROVIDER_API_KEY.' : '',
      });
    }
    let payload;
    try {
      payload = JSON.parse(text);
    } catch {
      throw new ProviderError('video', 'Video provider returned an unexpected response.');
    }
    return {
      requestId: payload.request_id,
      statusUrl: payload.status_url,
      responseUrl: payload.response_url,
    };
  }

  async function submitReplicate({ prompt, durationSeconds, imageUrl = null, aspect = null }) {
    const models = config.video.replicateModel
      ? [config.video.replicateModel]
      : resolvedModel
        ? [resolvedModel]
        : REPLICATE_MODEL_CANDIDATES;

    let lastStatus = 0;
    for (const model of models) {
      // First attempt sends the richer input; some models only accept a prompt,
      // so a 422 is retried with the minimal input before moving on.
      const rich = { prompt };
      if (imageUrl) rich.image = imageUrl;
      if (durationSeconds) rich.duration = durationSeconds;
      if (aspect) rich.aspect_ratio = aspect;
      const minimal = { prompt, ...(imageUrl ? { image: imageUrl } : {}) };

      for (const input of [rich, minimal]) {
        let res;
        try {
          res = await fetch(`${config.video.replicateBase}/models/${model}/predictions`, {
            method: 'POST',
            headers: replicateHeaders(),
            body: JSON.stringify({ input }),
            signal: AbortSignal.timeout(30000),
          });
        } catch (error) {
          throw new ProviderError('video', `Video provider unreachable: ${error.message}`, {
            status: 502,
            code: 'unreachable',
          });
        }
        if (res.status === 404) {
          lastStatus = 404;
          break;
        }
        if (res.status === 422) {
          lastStatus = 422;
          continue;
        }
        if (!res.ok) {
          const text = await res.text().catch(() => '');
          throw new ProviderError('video', `Video provider error ${res.status}: ${text.slice(0, 200)}`, {
            status: res.status === 429 ? 429 : 502,
            code: res.status === 401 ? 'unauthorized' : 'error',
            hint: res.status === 401 ? 'Check REPLICATE_API_TOKEN.' : '',
          });
        }
        const payload = await res.json();
        resolvedModel = model;
        const statusUrl = payload.urls?.get || '';
        return { requestId: payload.id, statusUrl, responseUrl: statusUrl, model };
      }
    }

    throw new ProviderError(
      'video',
      lastStatus === 404
        ? `No Replicate video model was available (tried ${models.join(', ')}).`
        : `The video provider rejected the request (${lastStatus}).`,
      {
        status: 502,
        code: 'model_unavailable',
        hint: 'Set REPLICATE_VIDEO_MODEL to a text-to-video model enabled on your Replicate account.',
      },
    );
  }

  async function submit(params) {
    ensureReady();
    if (mock) return { requestId: 'mock-job', statusUrl: 'mock://status', responseUrl: 'mock://result' };
    return provider === 'replicate' ? submitReplicate(params) : submitFal(params);
  }

  async function pollFal({ statusUrl, responseUrl }) {
    if (!statusUrl || !responseUrl) {
      throw new ProviderError('video', 'Video job is missing its provider status URLs.');
    }
    const statusRes = await fetch(statusUrl, { headers: falHeaders(), signal: AbortSignal.timeout(20000) });
    if (!statusRes.ok) {
      throw new ProviderError('video', `Video status check failed (${statusRes.status}).`, { status: 502 });
    }
    const statusPayload = await statusRes.json();
    const status = statusPayload.status || 'UNKNOWN';
    if (status !== 'COMPLETED') return { status, videoUrl: null };
    const resultRes = await fetch(responseUrl, { headers: falHeaders(), signal: AbortSignal.timeout(30000) });
    if (!resultRes.ok) {
      throw new ProviderError('video', `Video result fetch failed (${resultRes.status}).`, { status: 502 });
    }
    const result = await resultRes.json();
    const videoUrl = result.video?.url || result.videos?.[0]?.url || result.output?.video?.url || null;
    if (!videoUrl) throw new ProviderError('video', 'The video provider completed without returning a video URL.');
    return { status, videoUrl };
  }

  async function pollReplicate({ statusUrl }) {
    if (!statusUrl) throw new ProviderError('video', 'Video job is missing its provider status URL.');
    const res = await fetch(statusUrl, { headers: replicateHeaders(), signal: AbortSignal.timeout(20000) });
    if (!res.ok) {
      throw new ProviderError('video', `Video status check failed (${res.status}).`, { status: 502 });
    }
    const payload = await res.json();
    const status = String(payload.status || '').toLowerCase();
    if (status === 'succeeded') {
      const out = payload.output;
      const videoUrl =
        typeof out === 'string'
          ? out
          : Array.isArray(out)
            ? out.find((item) => typeof item === 'string') || null
            : out?.video || out?.url || null;
      if (!videoUrl) {
        throw new ProviderError('video', 'The video provider completed without returning a video URL.');
      }
      return { status: 'COMPLETED', videoUrl };
    }
    if (status === 'failed' || status === 'canceled') {
      const detail = payload.error ? String(payload.error).slice(0, 200) : 'Video generation failed.';
      throw new ProviderError('video', detail, { status: 502, code: 'generation_failed' });
    }
    return { status: 'PROCESSING', videoUrl: null };
  }

  async function poll(params) {
    ensureReady();
    if (mock) return { status: 'COMPLETED', videoUrl: 'https://example.com/nexuspro-mock-video.mp4' };
    return provider === 'replicate' ? pollReplicate(params) : pollFal(params);
  }

  async function verify() {
    if (mock) {
      return { status: 'ok', detail: 'Deterministic mock video provider (DEV_MOCK_PROVIDERS).', cause: '', action: '' };
    }
    if (!ready) {
      return {
        status: 'missing_key',
        detail: 'Video generation is unavailable until a video provider key is added.',
        cause: 'No REPLICATE_API_TOKEN, VIDEO_PROVIDER_API_KEY or FAL_KEY is configured.',
        action: 'Add REPLICATE_API_TOKEN or VIDEO_PROVIDER_API_KEY in Settings → Environment variables.',
      };
    }
    if (provider === 'replicate') {
      try {
        const res = await fetch(`${config.video.replicateBase}/account`, {
          headers: replicateHeaders(),
          signal: AbortSignal.timeout(15000),
        });
        if (res.status === 401) {
          return {
            status: 'error',
            detail: 'Replicate rejected the token (401).',
            cause: 'REPLICATE_API_TOKEN is invalid or revoked.',
            action: 'Replace REPLICATE_API_TOKEN with a token from replicate.com/account/api-tokens.',
          };
        }
        if (!res.ok) {
          return {
            status: 'error',
            detail: `Replicate account check failed (${res.status}).`,
            cause: 'The provider could not be reached.',
            action: 'Retry the check.',
          };
        }
        const account = await res.json().catch(() => ({}));
        return {
          status: 'ok',
          detail: `Replicate token verified for ${account.username || 'this account'}; jobs use ${model}.`,
          cause: '',
          action: '',
        };
      } catch (error) {
        return {
          status: 'error',
          detail: `Replicate unreachable: ${error.message}`,
          cause: 'Outbound network access failed.',
          action: 'Retry the check.',
        };
      }
    }
    return {
      status: 'ok',
      detail: `fal.ai key configured; jobs use ${config.video.model}.`,
      cause: '',
      action: '',
    };
  }

  const model =
    provider === 'replicate' ? config.video.replicateModel || REPLICATE_MODEL_CANDIDATES[0] : config.video.model;

  return { ready, submit, poll, verify, name: provider, model };
}
