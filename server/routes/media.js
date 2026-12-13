import { Router } from 'express';
import { AppError, ProviderError, optionalString, rateLimiter, requireString, sanitizeDataUrl } from '../lib/http.js';
import { createId, nowIso } from '../store.js';
import { dayKey, usageSummary, weekKey } from '../lib/limits.js';
import { ASPECT_RATIOS, IMAGE_STYLES } from '../providers/images.js';

const VOICES = [
  { id: 'Fritz-PlayAI', label: 'Fritz — warm male' },
  { id: 'Arista-PlayAI', label: 'Arista — clear female' },
  { id: 'Celeste-PlayAI', label: 'Celeste — calm female' },
  { id: 'Atlas-PlayAI', label: 'Atlas — deep male' },
  { id: 'Deedee-PlayAI', label: 'Deedee — bright female' },
  { id: 'Mason-PlayAI', label: 'Mason — narration male' },
];

export function createMediaRoutes({ store, config, auth, groq, images, video }) {
  const router = Router();
  const limiter = rateLimiter({ windowMs: 60_000, max: 12, keyPrefix: 'media' });

  router.get('/images/options', auth.requireUser, (req, res) => {
    res.json({
      styles: Object.keys(IMAGE_STYLES).map((id) => ({ id, label: id[0].toUpperCase() + id.slice(1) })),
      aspects: Object.keys(ASPECT_RATIOS),
      provider: images.name,
      keyed: images.keyed,
    });
  });

  router.get('/images', auth.requireUser, async (req, res) => {
    const rows = (await store.find('images', (i) => i.user_id === req.user.id)).sort((a, b) =>
      String(b.created_at).localeCompare(String(a.created_at)),
    );
    res.json({
      images: rows.slice(0, 60).map((i) => ({
        id: i.id,
        prompt: i.prompt,
        style: i.style,
        aspect: i.aspect,
        dataUrl: i.data_url,
        provider: i.provider,
        model: i.model,
        createdAt: i.created_at,
      })),
    });
  });

  router.post('/images/generate', auth.requireUser, limiter, async (req, res) => {
    const prompt = requireString(req.body?.prompt, { field: 'prompt', max: 1500 });
    const style = Object.prototype.hasOwnProperty.call(IMAGE_STYLES, req.body?.style) ? req.body.style : 'photo';
    const aspect = Object.prototype.hasOwnProperty.call(ASPECT_RATIOS, req.body?.aspect) ? req.body.aspect : '1:1';

    const usage = await usageSummary(store, req.user, config);
    if (usage.images.remaining <= 0) {
      throw new AppError(
        `You have used all ${usage.images.limit} AI images for today. The allowance resets at ${usage.images.resetAt}.`,
        { status: 429, code: 'image_limit_reached', hint: 'Images per day are limited on the free plan.' },
      );
    }

    let finalPrompt = prompt;
    if (req.body?.enhance && groq.ready) {
      try {
        const improved = await groq.chat({
          messages: [
            {
              role: 'system',
              content:
                'Rewrite the user prompt into one vivid, specific image-generation prompt under 70 words. Return only the prompt.',
            },
            { role: 'user', content: prompt },
          ],
          model: config.groq.fastModel,
          maxTokens: 120,
          temperature: 0.7,
        });
        if (improved && improved.trim().length > 12) finalPrompt = improved.trim().slice(0, 800);
      } catch {
        /* prompt enhancement is optional */
      }
    }

    const result = await images.generate({ prompt: finalPrompt, style, aspect });
    const image = await store.insert('images', {
      id: createId('img'),
      user_id: req.user.id,
      prompt: finalPrompt,
      original_prompt: prompt,
      style,
      aspect,
      data_url: result.dataUrl,
      provider: result.provider,
      model: result.model,
      day_key: dayKey(),
      created_at: nowIso(),
    });

    res.status(201).json({
      image: {
        id: image.id,
        prompt: image.prompt,
        style: image.style,
        aspect: image.aspect,
        dataUrl: image.data_url,
        provider: image.provider,
        model: image.model,
        createdAt: image.created_at,
      },
      usage: await usageSummary(store, req.user, config),
    });
  });

  router.delete('/images/:id', auth.requireUser, async (req, res) => {
    const image = await store.get('images', req.params.id);
    if (!image || image.user_id !== req.user.id) throw new AppError('Image not found.', { status: 404, code: 'not_found' });
    await store.remove('images', image.id);
    res.json({ ok: true });
  });

  router.get('/videos', auth.requireUser, async (req, res) => {
    const rows = (await store.find('videos', (v) => v.user_id === req.user.id)).sort((a, b) =>
      String(b.created_at).localeCompare(String(a.created_at)),
    );
    res.json({
      videos: rows.slice(0, 40).map((v) => ({
        id: v.id,
        prompt: v.prompt,
        durationSeconds: v.duration_seconds,
        aspect: v.aspect,
        status: v.status,
        videoUrl: v.video_url || null,
        error: v.error || null,
        provider: v.provider,
        model: v.model,
        createdAt: v.created_at,
      })),
      configured: video.ready,
      provider: video.name,
      model: video.model,
    });
  });

  router.post('/videos', auth.requireUser, limiter, async (req, res) => {
    const prompt = requireString(req.body?.prompt, { field: 'prompt', max: 1200 });
    const duration = Number(req.body?.durationSeconds ?? 5);
    if (!Number.isFinite(duration) || duration < config.limits.videoMinSeconds || duration > config.limits.videoMaxSeconds) {
      throw new AppError(
        `Choose a duration between ${config.limits.videoMinSeconds} and ${config.limits.videoMaxSeconds} seconds.`,
        { code: 'invalid_duration' },
      );
    }
    if (!video.ready) {
      throw new ProviderError(
        'video',
        'Video generation is not available yet because no video provider key is configured.',
        {
          status: 503,
          code: 'missing_api_key',
          hint: 'Add VIDEO_PROVIDER_API_KEY (fal.ai) in Settings → Environment variables, then retry.',
        },
      );
    }

    const usage = await usageSummary(store, req.user, config);
    if (duration > usage.video.secondsRemaining) {
      throw new AppError(
        `That would exceed your weekly video allowance. You have ${usage.video.secondsRemaining} seconds left this week (resets ${usage.video.resetAt}).`,
        { status: 429, code: 'video_limit_reached' },
      );
    }

    const aspect = ['16:9', '9:16', '1:1'].includes(req.body?.aspect) ? req.body.aspect : '16:9';
    const referenceImage = sanitizeDataUrl(req.body?.image, { maxBytes: config.limits.uploadMaxBytes });
    const submitted = await video.submit({
      prompt,
      durationSeconds: duration,
      aspect,
      imageUrl: referenceImage?.dataUrl || null,
    });

    const record = await store.insert('videos', {
      id: createId('vid'),
      user_id: req.user.id,
      prompt,
      duration_seconds: duration,
      aspect,
      status: 'processing',
      provider: video.name,
      model: video.model,
      request_id: submitted.requestId || null,
      status_url: submitted.statusUrl || null,
      response_url: submitted.responseUrl || null,
      video_url: null,
      week_key: weekKey(),
      created_at: nowIso(),
    });

    res.status(202).json({
      video: {
        id: record.id,
        prompt: record.prompt,
        durationSeconds: record.duration_seconds,
        aspect: record.aspect,
        status: record.status,
        videoUrl: null,
        provider: record.provider,
        model: record.model,
        createdAt: record.created_at,
      },
      usage: await usageSummary(store, req.user, config),
    });
  });

  router.get('/videos/:id', auth.requireUser, async (req, res) => {
    const record = await store.get('videos', req.params.id);
    if (!record || record.user_id !== req.user.id) throw new AppError('Video not found.', { status: 404, code: 'not_found' });
    if (record.status === 'processing' && record.status_url) {
      try {
        const poll = await video.poll({ statusUrl: record.status_url, responseUrl: record.response_url });
        if (poll.status === 'COMPLETED' && poll.videoUrl) {
          await store.update('videos', record.id, { status: 'completed', video_url: poll.videoUrl });
          record.status = 'completed';
          record.video_url = poll.videoUrl;
        } else if (poll.status === 'FAILED') {
          await store.update('videos', record.id, { status: 'failed', error: 'The video provider reported that this job failed.' });
          record.status = 'failed';
          record.error = 'The video provider reported that this job failed.';
        }
      } catch (error) {
        if (error?.code?.endsWith('unauthorized') || error?.code?.endsWith('missing_api_key')) throw error;
      }
    }
    res.json({
      video: {
        id: record.id,
        prompt: record.prompt,
        durationSeconds: record.duration_seconds,
        aspect: record.aspect,
        status: record.status,
        videoUrl: record.video_url || null,
        error: record.error || null,
        provider: record.provider,
        model: record.model,
        createdAt: record.created_at,
      },
    });
  });

  router.delete('/videos/:id', auth.requireUser, async (req, res) => {
    const record = await store.get('videos', req.params.id);
    if (!record || record.user_id !== req.user.id) throw new AppError('Video not found.', { status: 404, code: 'not_found' });
    await store.remove('videos', record.id);
    res.json({ ok: true });
  });

  router.get('/voice/voices', auth.requireUser, (req, res) => {
    res.json({
      voices: VOICES,
      defaultVoice: config.groq.ttsVoice,
      ttsAvailable: groq.ready,
      sttAvailable: groq.ready,
      sttModel: config.groq.sttModel,
      ttsModel: config.groq.ttsModel,
      browserFallback: true,
    });
  });

  router.post('/voice/transcribe', auth.requireUser, limiter, async (req, res) => {
    const audio = String(req.body?.audio || '');
    const match = /^data:(audio\/[a-z0-9.+-]+);base64,([A-Za-z0-9+/=]+)$/i.exec(audio);
    if (!match) throw new AppError('Send recorded audio as a base64 data URL.', { code: 'invalid_audio' });
    const bytes = Math.floor((match[2].length * 3) / 4);
    if (bytes > 20 * 1024 * 1024) throw new AppError('That recording is too large.', { status: 413, code: 'audio_too_large' });
    const language = optionalString(req.body?.language, { max: 8 });
    const result = await groq.transcribe({
      base64: match[2],
      mime: match[1],
      filename: `speech.${match[1].includes('wav') ? 'wav' : match[1].includes('mp4') ? 'm4a' : 'webm'}`,
      language: language || undefined,
    });
    res.json({ text: result.text, model: result.model });
  });

  router.post('/voice/speak', auth.requireUser, limiter, async (req, res) => {
    const text = requireString(req.body?.text, { field: 'text', max: 4000 });
    const voice = optionalString(req.body?.voice, { max: 40 }) || config.groq.ttsVoice;
    const result = await groq.speak({ text, voice });
    res.json({
      audio: `data:${result.contentType};base64,${result.buffer.toString('base64')}`,
      model: result.model,
      voice,
    });
  });

  return router;
}
