import React, { useEffect, useState } from 'react';
import { api, ApiError, downloadDataUrl } from '../api.js';
import Icon from '../components/Icons.jsx';

const ASPECTS = ['1:1', '16:9', '9:16', '4:3', '3:4'];

export default function ImagesView({ usage, providers, onUsage, onToast, onRefreshUsage }) {
  const [options, setOptions] = useState({ styles: [], aspects: ASPECTS, provider: '', keyed: false });
  const [prompt, setPrompt] = useState('');
  const [style, setStyle] = useState('photo');
  const [aspect, setAspect] = useState('1:1');
  const [enhance, setEnhance] = useState(true);
  const [images, setImages] = useState([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    api
      .imageOptions()
      .then((data) => {
        setOptions(data);
        if (data.styles?.length) setStyle((current) => (data.styles.some((s) => s.id === current) ? current : data.styles[0].id));
      })
      .catch(() => {});
    api
      .images()
      .then((data) => setImages(data.images || []))
      .catch((err) => setError(err))
      .finally(() => setLoading(false));
  }, []);

  async function generate() {
    if (!prompt.trim() || busy) return;
    setBusy(true);
    setError(null);
    try {
      const data = await api.generateImage({ prompt: prompt.trim(), style, aspect, enhance });
      setImages((prev) => [data.image, ...prev]);
      onUsage?.(data.usage);
      onToast?.('Image generated.');
    } catch (err) {
      setError(err instanceof ApiError ? err : new ApiError(err.message || 'Image generation failed.'));
      onRefreshUsage?.();
    } finally {
      setBusy(false);
    }
  }

  async function remove(image) {
    if (!window.confirm('Delete this image from your history?')) return;
    try {
      await api.deleteImage(image.id);
      setImages((prev) => prev.filter((item) => item.id !== image.id));
    } catch (err) {
      onToast?.(err.message);
    }
  }

  const remaining = usage?.images?.remaining ?? 0;

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <h2>Image studio</h2>
          <p>
            Generate real images with AI from a text prompt, then download or refine them. Provider:{' '}
            <strong>{options.provider || providers?.image || 'not configured'}</strong>.
          </p>
        </div>
        <div className="usage-pills">
          <span className="pill">
            <Icon name="image" size={13} /> {usage ? `${usage.images.used}/${usage.images.limit} today` : 'quota loading'}
          </span>
        </div>
      </div>

      {error && (
        <div className="notice bad">
          {error.message}
          {error.hint ? ` ${error.hint}` : ''}
        </div>
      )}
      {usage && remaining === 0 && (
        <div className="notice">
          You have used all {usage.images.limit} images for today. The allowance resets at{' '}
          {new Date(usage.images.resetAt).toLocaleString()}.
        </div>
      )}

      <div className="card">
        <label className="field">
          <span>Describe the image</span>
          <textarea
            rows={3}
            value={prompt}
            onChange={(event) => setPrompt(event.target.value)}
            placeholder="A cinematic portrait of an astronaut standing in a rain-soaked neon market, shallow depth of field"
          />
        </label>
        <div className="grid-3">
          <label className="field">
            <span>Style</span>
            <select value={style} onChange={(event) => setStyle(event.target.value)}>
              {(options.styles.length ? options.styles : [{ id: 'photo', label: 'Photo' }]).map((item) => (
                <option key={item.id} value={item.id}>
                  {item.label}
                </option>
              ))}
            </select>
          </label>
          <label className="field">
            <span>Aspect ratio</span>
            <select value={aspect} onChange={(event) => setAspect(event.target.value)}>
              {(options.aspects || ASPECTS).map((item) => (
                <option key={item} value={item}>
                  {item}
                </option>
              ))}
            </select>
          </label>
          <label className="field">
            <span>Prompt helper</span>
            <button type="button" className={`toggle ${enhance ? 'on' : ''}`} onClick={() => setEnhance((v) => !v)}>
              {enhance ? 'Auto-improve prompt' : 'Use my prompt as written'}
            </button>
          </label>
        </div>
        <div className="row-end">
          <button type="button" className="btn primary" onClick={generate} disabled={busy || !prompt.trim() || remaining === 0}>
            {busy ? 'Generating…' : 'Generate image'}
          </button>
        </div>
      </div>

      <div className="card">
        <h3>Your images</h3>
        {loading && <p className="muted">Loading your gallery…</p>}
        {!loading && images.length === 0 && <p className="muted">No images yet. Generate one above.</p>}
        <div className="gallery">
          {images.map((image) => (
            <figure key={image.id} className="gallery-item">
              <img src={image.dataUrl} alt={image.prompt} loading="lazy" />
              <figcaption>
                <span title={image.prompt}>{image.prompt}</span>
                <span className="row-actions">
                  <button
                    type="button"
                    className="icon-btn"
                    title="Download"
                    onClick={() => downloadDataUrl(image.dataUrl, `nexuspro-${image.id}.png`)}
                  >
                    <Icon name="download" size={14} />
                  </button>
                  <button
                    type="button"
                    className="icon-btn"
                    title="Use as prompt"
                    onClick={() => setPrompt(image.prompt)}
                  >
                    <Icon name="pencil" size={14} />
                  </button>
                  <button type="button" className="icon-btn" title="Delete" onClick={() => remove(image)}>
                    <Icon name="trash" size={14} />
                  </button>
                </span>
              </figcaption>
            </figure>
          ))}
        </div>
      </div>

      <div className="card">
        <h3>Image analysis</h3>
        <p className="muted">
          To analyse a screenshot, chart, diagram or photo, open <strong>Chat</strong>, attach the image with the image
          button and ask your question. Vision runs on {providers?.groq ? 'the configured Groq vision model' : 'Groq once its key is added'}.
        </p>
      </div>
    </div>
  );
}
