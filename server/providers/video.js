import { ProviderError } from '../lib/http.js';

/**
 * Video generation via fal.ai's queue API (text-to-video and image-to-video).
 * Requires VIDEO_PROVIDER_API_KEY (or FAL_KEY). Without it the feature reports
 * itself as unavailable instead of returning placeholder media.
 */
export function createVideoProvider(config) {
  const mock = Boolean(config.devMock);
  const ready = Boolean(config.video.apiKey) || mock;

  function ensureReady() {
    if (!ready) {
      throw new ProviderError(
        'video',
        'Video generation is not configured. No video provider API key is present.',
        {
          status: 503,
          code: 'missing_api_key',
          hint: 'Add VIDEO_PROVIDER_API_KEY (fal.ai key) in Settings → Environment variables to enable real video generation.',
        },
      );
    }
  }

  function authHeaders() {
    return { Authorization: `Key ${config.video.apiKey}`, 'Content-Type': 'application/json' };
  }

  async function submit({ prompt, durationSeconds, imageUrl = null, aspect = '16:9' }) {
    ensureReady();
    if (mock) {
      return { requestId: 'mock-job', statusUrl: 'mock://status', responseUrl: 'mock://result' };
    }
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
        headers: authHeaders(),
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

  async function poll({ statusUrl, responseUrl }) {
    ensureReady();
    if (mock) return { status: 'COMPLETED', videoUrl: 'https://example.com/nexuspro-mock-video.mp4' };
    if (!statusUrl || !responseUrl) {
      throw new ProviderError('video', 'Video job is missing its provider status URLs.');
    }
    const statusRes = await fetch(statusUrl, { headers: authHeaders(), signal: AbortSignal.timeout(20000) });
    if (!statusRes.ok) {
      throw new ProviderError('video', `Video status check failed (${statusRes.status}).`, { status: 502 });
    }
    const statusPayload = await statusRes.json();
    const status = statusPayload.status || 'UNKNOWN';
    if (status !== 'COMPLETED') {
      return { status, videoUrl: null };
    }
    const resultRes = await fetch(responseUrl, { headers: authHeaders(), signal: AbortSignal.timeout(30000) });
    if (!resultRes.ok) {
      throw new ProviderError('video', `Video result fetch failed (${resultRes.status}).`, { status: 502 });
    }
    const result = await resultRes.json();
    const videoUrl = result.video?.url || result.videos?.[0]?.url || result.output?.video?.url || null;
    if (!videoUrl) throw new ProviderError('video', 'The video provider completed without returning a video URL.');
    return { status, videoUrl };
  }

  return { ready, submit, poll, name: mock ? 'mock' : 'fal.ai', model: config.video.model };
}
