import React, { useEffect, useRef, useState } from 'react';
import { api, ApiError, fileToDataUrl } from '../api.js';
import Icon from '../components/Icons.jsx';

const DURATIONS = [5, 10, 15, 20, 25, 30];
const ASPECTS = ['16:9', '9:16', '1:1'];

export default function VideoView({ usage, providers, onUsage, onToast }) {
  const [prompt, setPrompt] = useState('');
  const [duration, setDuration] = useState(5);
  const [aspect, setAspect] = useState('16:9');
  const [reference, setReference] = useState(null);
  const [videos, setVideos] = useState([]);
  const [configured, setConfigured] = useState(true);
  const [providerName, setProviderName] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const pollRef = useRef(null);

  async function load() {
    try {
      const data = await api.videos();
      setVideos(data.videos || []);
      setConfigured(Boolean(data.configured));
      setProviderName(data.provider || '');
    } catch (err) {
      setError(err);
    }
  }

  useEffect(() => {
    load();
    return () => clearInterval(pollRef.current);
  }, []);

  useEffect(() => {
    clearInterval(pollRef.current);
    const pending = videos.filter((video) => video.status === 'processing');
    if (pending.length === 0) return undefined;
    pollRef.current = setInterval(async () => {
      for (const video of pending) {
        try {
          const data = await api.video(video.id);
          setVideos((prev) => prev.map((item) => (item.id === data.video.id ? data.video : item)));
          if (data.video.status === 'completed') onToast?.('Your video is ready.');
        } catch (err) {
          if (err?.code === 'missing_api_key' || err?.code === 'video_unauthorized') {
            setError(err);
            clearInterval(pollRef.current);
            return;
          }
        }
      }
    }, 5000);
    return () => clearInterval(pollRef.current);
  }, [videos, onToast]);

  async function pickReference(event) {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    if (file.size > 3.5 * 1024 * 1024) {
      onToast?.('Reference images must be smaller than 3.5 MB.');
      return;
    }
    try {
      setReference(await fileToDataUrl(file));
    } catch (err) {
      onToast?.(err.message);
    }
  }

  async function create() {
    if (!prompt.trim() || busy) return;
    setBusy(true);
    setError(null);
    try {
      const data = await api.createVideo({
        prompt: prompt.trim(),
        durationSeconds: duration,
        aspect,
        image: reference || undefined,
      });
      setVideos((prev) => [data.video, ...prev]);
      onUsage?.(data.usage);
      setReference(null);
      onToast?.('Video queued with the provider.');
    } catch (err) {
      setError(err instanceof ApiError ? err : new ApiError(err.message || 'Video generation failed.'));
    } finally {
      setBusy(false);
    }
  }

  async function remove(video) {
    if (!window.confirm('Remove this video from your history?')) return;
    try {
      await api.deleteVideo(video.id);
      setVideos((prev) => prev.filter((item) => item.id !== video.id));
    } catch (err) {
      onToast?.(err.message);
    }
  }

  const remaining = usage?.video?.secondsRemaining ?? 0;
  const options = DURATIONS.filter((seconds) => seconds <= Math.max(5, remaining));

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <h2>Video studio</h2>
          <p>
            Real AI video generation through {providerName || 'fal.ai'} with text-to-video and optional image-to-video.
            Weekly allowance: {usage ? `${Math.round(usage.video.secondsUsed)}/${usage.video.secondsLimit}s used` : 'loading'}.
          </p>
        </div>
        <span className="pill">
          <Icon name="video" size={13} /> {Math.round(remaining)}s left this week
        </span>
      </div>

      {!configured && (
        <div className="notice bad">
          Video generation is not configured yet. Add <code>VIDEO_PROVIDER_API_KEY</code> (fal.ai) in Settings →
          Environment variables. The module is fully implemented and will work as soon as the key is present.
        </div>
      )}
      {error && (
        <div className="notice bad">
          {error.message}
          {error.hint ? ` ${error.hint}` : ''}
        </div>
      )}

      <div className="card">
        <label className="field">
          <span>Describe the video</span>
          <textarea
            rows={3}
            value={prompt}
            onChange={(event) => setPrompt(event.target.value)}
            placeholder="Slow dolly shot through a misty pine forest at sunrise, volumetric light, cinematic 35mm"
          />
        </label>
        <div className="grid-3">
          <label className="field">
            <span>Duration</span>
            <select value={duration} onChange={(event) => setDuration(Number(event.target.value))}>
              {(options.length ? options : [5]).map((seconds) => (
                <option key={seconds} value={seconds}>
                  {seconds} seconds
                </option>
              ))}
            </select>
          </label>
          <label className="field">
            <span>Aspect ratio</span>
            <select value={aspect} onChange={(event) => setAspect(event.target.value)}>
              {ASPECTS.map((item) => (
                <option key={item} value={item}>
                  {item}
                </option>
              ))}
            </select>
          </label>
          <label className="field">
            <span>Reference image (optional)</span>
            <input type="file" accept="image/*" onChange={pickReference} />
          </label>
        </div>
        {reference && (
          <div className="reference-preview">
            <img src={reference} alt="Reference for image-to-video" />
            <button type="button" className="btn ghost tiny" onClick={() => setReference(null)}>
              Remove reference
            </button>
          </div>
        )}
        <div className="row-end">
          <button
            type="button"
            className="btn primary"
            onClick={create}
            disabled={busy || !prompt.trim() || !configured || remaining < 5}
          >
            {busy ? 'Submitting…' : 'Generate video'}
          </button>
        </div>
        <p className="muted small">
          Minimum clip length 5s, maximum 30s per clip, 4 minutes total per week. Rendering usually takes one to three
          minutes; the preview updates automatically.
        </p>
      </div>

      <div className="card">
        <h3>Your videos</h3>
        {videos.length === 0 && <p className="muted">No videos yet.</p>}
        <div className="video-grid">
          {videos.map((video) => (
            <div key={video.id} className="video-item">
              {video.status === 'completed' && video.videoUrl ? (
                <video src={video.videoUrl} controls playsInline preload="metadata" />
              ) : (
                <div className={`video-placeholder ${video.status}`}>
                  <Icon name="video" size={26} />
                  <span>
                    {video.status === 'processing' ? 'Rendering…' : video.status === 'failed' ? 'Failed' : 'Queued'}
                  </span>
                  {video.error && <small>{video.error}</small>}
                </div>
              )}
              <div className="video-meta">
                <span title={video.prompt}>{video.prompt}</span>
                <small>
                  {video.durationSeconds}s · {video.aspect} · {video.provider}
                </small>
              </div>
              <div className="row-actions">
                {video.videoUrl && (
                  <a className="btn ghost tiny" href={video.videoUrl} target="_blank" rel="noreferrer" download>
                    Download
                  </a>
                )}
                <button type="button" className="icon-btn" title="Remove" onClick={() => remove(video)}>
                  <Icon name="trash" size={14} />
                </button>
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
