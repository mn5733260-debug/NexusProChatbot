import { ProviderError } from '../lib/http.js';

export const IMAGE_STYLES = {
  photo: 'photorealistic, natural lighting, 50mm lens, high detail',
  portrait: 'professional portrait photography, soft studio light, shallow depth of field',
  illustration: 'vibrant digital illustration, clean linework, rich colour',
  logo: 'minimal vector logo, flat design, strong silhouette, plain background',
  poster: 'bold graphic poster design, strong typography space, high contrast',
  graphic: 'modern graphic design, geometric composition, balanced layout',
  cinematic: 'cinematic film still, dramatic lighting, wide aspect, atmospheric',
  '3d': 'polished 3D render, soft shadows, studio background',
};

export const ASPECT_RATIOS = {
  '1:1': { width: 1024, height: 1024 },
  '3:2': { width: 1216, height: 832 },
  '2:3': { width: 832, height: 1216 },
  '16:9': { width: 1280, height: 720 },
  '9:16': { width: 720, height: 1280 },
};

const MOCK_PNG =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg==';

export function createImageProvider(config) {
  const keyed = Boolean(config.images.apiKey);

  async function generate({ prompt, style = 'photo', aspect = '1:1', seed = Math.floor(Math.random() * 1e9) }) {
    const styleHint = IMAGE_STYLES[style] || '';
    const finalPrompt = styleHint ? `${prompt}. Style: ${styleHint}` : prompt;
    const size = ASPECT_RATIOS[aspect] || ASPECT_RATIOS['1:1'];

    if (config.devMock) {
      return {
        dataUrl: `data:image/png;base64,${MOCK_PNG}`,
        provider: 'mock',
        model: 'mock-image',
        aspect,
      };
    }

    if (keyed) {
      return generateKeyed({ prompt: finalPrompt, size, aspect });
    }
    return generateKeyless({ prompt: finalPrompt, size, seed, aspect });
  }

  async function generateKeyed({ prompt, size, aspect }) {
    let res;
    try {
      res = await fetch(`${config.images.baseUrl}/images/generations`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${config.images.apiKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          model: config.images.model,
          prompt,
          n: 1,
          size: `${size.width}x${size.height}`,
          response_format: 'b64_json',
        }),
        signal: AbortSignal.timeout(120000),
      });
    } catch (error) {
      throw new ProviderError('image', `Image provider unreachable: ${error.message}`, {
        status: 502,
        code: 'unreachable',
        hint: 'Check IMAGE_BASE_URL and outbound network access.',
      });
    }
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      throw new ProviderError('image', `Image provider error ${res.status}: ${text.slice(0, 200)}`, {
        status: res.status === 429 ? 429 : 502,
        code: res.status === 401 ? 'unauthorized' : 'error',
        hint: res.status === 401 ? 'Check IMAGE_PROVIDER_API_KEY.' : '',
      });
    }
    const payload = await res.json();
    const item = payload.data?.[0] || {};
    if (item.b64_json) {
      return {
        dataUrl: `data:image/png;base64,${item.b64_json}`,
        provider: 'openai-compatible',
        model: config.images.model,
        aspect,
      };
    }
    if (item.url) {
      const img = await fetch(item.url, { signal: AbortSignal.timeout(60000) });
      if (!img.ok) throw new ProviderError('image', 'Generated image could not be downloaded.');
      const buffer = Buffer.from(await img.arrayBuffer());
      return {
        dataUrl: `data:image/png;base64,${buffer.toString('base64')}`,
        provider: 'openai-compatible',
        model: config.images.model,
        aspect,
      };
    }
    throw new ProviderError('image', 'The image provider returned no image data.');
  }

  async function generateKeyless({ prompt, size, seed, aspect }) {
    const url = `${config.images.pollinationsBase}/prompt/${encodeURIComponent(prompt)}?width=${size.width}&height=${size.height}&seed=${seed}&nologo=true&model=flux&referrer=nexuspro-chatbot`;
    let res;
    try {
      res = await fetch(url, { signal: AbortSignal.timeout(120000), headers: { Accept: 'image/*' } });
    } catch (error) {
      throw new ProviderError('image', `Image service unreachable: ${error.message}`, {
        status: 502,
        code: 'unreachable',
        hint: 'The keyless image service may be blocked from this network. Add IMAGE_PROVIDER_API_KEY for a keyed provider.',
      });
    }
    const contentType = res.headers.get('content-type') || '';
    if (!res.ok || !contentType.startsWith('image/')) {
      const text = await res.text().catch(() => '');
      throw new ProviderError(
        'image',
        `Image generation failed (${res.status}). ${text.slice(0, 160)}`,
        {
          status: 502,
          code: 'generation_failed',
          hint: 'Add IMAGE_PROVIDER_API_KEY (any OpenAI-compatible image API) to use a keyed provider.',
        },
      );
    }
    const buffer = Buffer.from(await res.arrayBuffer());
    if (buffer.length < 1024) throw new ProviderError('image', 'Image generation returned an empty image.');
    return {
      dataUrl: `data:${contentType.split(';')[0]};base64,${buffer.toString('base64')}`,
      provider: 'pollinations',
      model: 'flux',
      aspect,
    };
  }

  async function verify() {
    if (config.devMock) {
      return { status: 'ok', detail: 'Deterministic mock image provider (DEV_MOCK_PROVIDERS).', cause: '', action: '' };
    }
    if (!keyed) {
      return {
        status: 'ok',
        detail: 'Using the keyless Pollinations (Flux) image service; no image key configured.',
        cause: '',
        action: 'Optional: add OPENAI_API_KEY or IMAGE_PROVIDER_API_KEY for a dedicated image provider.',
      };
    }
    try {
      const res = await fetch(`${config.images.baseUrl}/models`, {
        headers: { Authorization: `Bearer ${config.images.apiKey}` },
        signal: AbortSignal.timeout(15000),
      });
      if (res.status === 401 || res.status === 403) {
        return {
          status: 'error',
          detail: `Image provider rejected the key (${res.status}).`,
          cause: 'The image API key is not valid for this endpoint.',
          action: 'Check OPENAI_API_KEY / IMAGE_PROVIDER_API_KEY.',
        };
      }
      if (!res.ok) {
        return {
          status: 'error',
          detail: `Image provider model list failed (${res.status}).`,
          cause: 'The provider could not be reached.',
          action: 'Retry the check.',
        };
      }
      const payload = await res.json().catch(() => ({}));
      const ids = Array.isArray(payload.data) ? payload.data.map((m) => m.id) : [];
      const listed = ids.includes(config.images.model);
      return {
        status: listed ? 'ok' : 'degraded',
        detail: listed
          ? `Key verified; ${config.images.model} is available (${ids.length} models on this key).`
          : `Key verified, but ${config.images.model} is not listed on it.`,
        cause: listed ? '' : 'The configured image model is not enabled for this key.',
        action: listed ? '' : `Set IMAGE_MODEL to one of: ${ids.slice(0, 5).join(', ') || 'n/a'}.`,
      };
    } catch (error) {
      return {
        status: 'error',
        detail: `Image provider unreachable: ${error.message}`,
        cause: 'Outbound network access failed.',
        action: 'Retry the check.',
      };
    }
  }

  return {
    generate,
    verify,
    keyed,
    name: config.devMock ? 'mock' : keyed ? 'openai-compatible' : 'pollinations',
  };
}
