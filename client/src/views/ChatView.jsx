import React, { useCallback, useEffect, useRef, useState } from 'react';
import { api, streamChat, fileToDataUrl, ApiError } from '../api.js';
import Markdown from '../components/Markdown.jsx';
import Icon from '../components/Icons.jsx';

const MODES = [
  { id: 'chat', label: 'General assistant' },
  { id: 'study', label: 'Study & tutoring' },
  { id: 'code', label: 'Coding assistant' },
  { id: 'research', label: 'Live research' },
  { id: 'builder', label: 'App & website builder' },
];

export default function ChatView({
  conversationId,
  mode,
  onModeChange,
  onConversation,
  onUsage,
  providers,
  starterPrompts = [],
  showModeSelect = true,
}) {
  const [messages, setMessages] = useState([]);
  const [loading, setLoading] = useState(false);
  const [text, setText] = useState('');
  const [attachments, setAttachments] = useState([]);
  const [webSearch, setWebSearch] = useState(false);
  const [streaming, setStreaming] = useState(false);
  const [streamText, setStreamText] = useState('');
  const [sources, setSources] = useState([]);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState(null);
  const abortRef = useRef(null);
  const scrollRef = useRef(null);
  const fileRef = useRef(null);
  const activeMode = mode || 'chat';

  useEffect(() => {
    let cancelled = false;
    setError(null);
    setSources([]);
    setNotice('');
    if (!conversationId) {
      setMessages([]);
      return () => {
        cancelled = true;
      };
    }
    setLoading(true);
    api
      .conversation(conversationId)
      .then((data) => {
        if (cancelled) return;
        setMessages(data.messages || []);
      })
      .catch((err) => {
        if (!cancelled) setError(err);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [conversationId]);

  useEffect(() => {
    const el = scrollRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [messages, streamText, loading]);

  const send = useCallback(
    async ({ regenerate = false, overrideText = null } = {}) => {
      const content = (overrideText ?? text).trim();
      if (!regenerate && !content && attachments.length === 0) return;
      if (streaming) return;

      const pendingAttachments = attachments;
      setError(null);
      setNotice('');
      setSources([]);
      setStreamText('');
      setStreaming(true);
      if (!regenerate) {
        setMessages((prev) => [
          ...prev,
          {
            id: `local-${Date.now()}`,
            role: 'user',
            content,
            images: pendingAttachments,
            createdAt: new Date().toISOString(),
          },
        ]);
        setText('');
        setAttachments([]);
      }

      const controller = new AbortController();
      abortRef.current = controller;
      let streamed = '';

      try {
        await streamChat(
          {
            conversationId: conversationId || undefined,
            message: content,
            mode: activeMode,
            images: pendingAttachments,
            webSearch,
            regenerate,
          },
          {
            signal: controller.signal,
            onEvent: (event) => {
              if (event.type === 'start') {
                if (event.notice) setNotice(event.notice);
              } else if (event.type === 'sources') {
                setSources(event.sources || []);
              } else if (event.type === 'delta') {
                streamed += event.text || '';
                setStreamText(streamed);
              } else if (event.type === 'done') {
                setMessages((prev) => [...prev, event.message]);
                setStreamText('');
                setSources([]);
                if (event.usage) onUsage?.(event.usage);
                onConversation?.(event.conversation);
              } else if (event.type === 'error') {
                setError(new ApiError(event.error?.message || 'The assistant could not answer.', event.error || {}));
              }
            },
          },
        );
      } catch (err) {
        if (err?.name !== 'AbortError') {
          setError(err instanceof ApiError ? err : new ApiError(err.message || 'Request failed.'));
        }
      } finally {
        setStreaming(false);
        setStreamText('');
        abortRef.current = null;
      }
    },
    [text, attachments, streaming, conversationId, activeMode, webSearch, onUsage, onConversation],
  );

  async function attachFiles(event) {
    const files = Array.from(event.target.files || []).slice(0, 2 - attachments.length);
    event.target.value = '';
    const next = [];
    for (const file of files) {
      if (!file.type.startsWith('image/')) continue;
      if (file.size > 4 * 1024 * 1024) {
        setError(new ApiError('Images must be 4 MB or smaller.'));
        continue;
      }
      next.push(await fileToDataUrl(file));
    }
    if (next.length) setAttachments((prev) => [...prev, ...next].slice(0, 2));
  }

  const lastAssistant = [...messages].reverse().find((m) => m.role === 'assistant');

  return (
    <div className="chat">
      <div className="messages" ref={scrollRef}>
        {!providers?.groq && (
          <div className="notice bad" style={{ maxWidth: 860, margin: '0 auto', width: '100%' }}>
            The AI provider key is not configured on this deployment, so chat replies will fail. Add{' '}
            <code>GROQ_API_KEY</code> in Settings → Environment variables, then retry.
          </div>
        )}
        {loading && (
          <div className="empty" style={{ maxWidth: 860, margin: '0 auto', width: '100%' }}>
            Loading conversation…
          </div>
        )}
        {!loading && messages.length === 0 && !streaming && (
          <div style={{ maxWidth: 860, margin: '0 auto', width: '100%' }}>
            <div className="empty" style={{ textAlign: 'left' }}>
              <strong style={{ fontSize: 16, color: 'var(--text)' }}>
                {activeMode === 'builder'
                  ? 'Describe the app or website you want to build.'
                  : activeMode === 'code'
                    ? 'Ask about code, debugging or architecture.'
                    : activeMode === 'study'
                      ? 'Ask a question and learn it step by step.'
                      : activeMode === 'research'
                        ? 'Ask about current events, news or recent research.'
                        : 'Ask anything — questions, writing, maths, code or analysis.'}
              </strong>
              <p style={{ marginBottom: 0 }}>
                {activeMode === 'builder'
                  ? 'You get a plan, a file tree and complete files with the commands to run them. NexusPro generates code; it does not deploy it for you.'
                  : 'Conversations are saved to your account. Attach an image to analyse it, or switch on live search for current information.'}
              </p>
            </div>
            {starterPrompts.length > 0 && (
              <div className="chip-row" style={{ marginTop: 14 }}>
                {starterPrompts.map((prompt) => (
                  <button key={prompt} type="button" className="chip" onClick={() => setText(prompt)}>
                    {prompt}
                  </button>
                ))}
              </div>
            )}
          </div>
        )}

        {messages.map((message) => (
          <div key={message.id} className={`msg ${message.role === 'user' ? 'user' : 'assistant'}`}>
            <div className="msg-avatar">{message.role === 'user' ? 'You' : 'NP'}</div>
            <div className="msg-body">
              {Array.isArray(message.images) && message.images.length > 0 && (
                <div className="attach-grid">
                  {message.images.map((src, index) => (
                    <img key={index} src={src} alt="Attached upload" loading="lazy" />
                  ))}
                </div>
              )}
              <div className="bubble">
                {message.role === 'assistant' ? (
                  <Markdown text={message.content} />
                ) : (
                  <span style={{ whiteSpace: 'pre-wrap' }}>{message.content}</span>
                )}
              </div>
              {Array.isArray(message.sources) && message.sources.length > 0 && (
                <div className="sources">
                  {message.sources.map((source, index) => (
                    <a
                      key={`${source.url}-${index}`}
                      className="source-chip"
                      href={source.url}
                      target="_blank"
                      rel="noreferrer noopener"
                      title={source.title}
                    >
                      [{index + 1}] {source.title}
                    </a>
                  ))}
                </div>
              )}
              <div className="msg-actions">
                <button
                  type="button"
                  className="btn ghost tiny"
                  onClick={() => navigator.clipboard?.writeText(message.content)}
                >
                  <Icon name="copy" size={13} /> Copy
                </button>
                {message.role === 'user' && (
                  <button
                    type="button"
                    className="btn ghost tiny"
                    onClick={() => {
                      setText(message.content);
                      if (Array.isArray(message.images)) setAttachments(message.images.slice(0, 2));
                    }}
                  >
                    <Icon name="pencil" size={13} /> Edit
                  </button>
                )}
                {message.role === 'assistant' && (
                  <button
                    type="button"
                    className="btn ghost tiny"
                    onClick={() => send({ regenerate: true })}
                    disabled={streaming}
                  >
                    Regenerate
                  </button>
                )}
                {message.role === 'assistant' && message === lastAssistant && (
                  <button
                    type="button"
                    className="btn ghost tiny"
                    onClick={() =>
                      send({
                        overrideText: 'Continue the previous answer from exactly where it stopped. Do not repeat what you already wrote.',
                      })
                    }
                    disabled={streaming}
                  >
                    Continue
                  </button>
                )}
                {message.model && <span className="msg-meta">{message.model}</span>}
              </div>
            </div>
          </div>
        ))}

        {streaming && (
          <div className="msg assistant">
            <div className="msg-avatar">NP</div>
            <div className="msg-body">
              {sources.length > 0 && (
                <div className="sources" style={{ marginBottom: 8 }}>
                  {sources.map((source, index) => (
                    <a
                      key={`${source.url}-${index}`}
                      className="source-chip"
                      href={source.url}
                      target="_blank"
                      rel="noreferrer noopener"
                    >
                      [{index + 1}] {source.title}
                    </a>
                  ))}
                </div>
              )}
              <div className="bubble">
                {streamText ? (
                  <Markdown text={streamText} />
                ) : (
                  <span className="typing">
                    <span />
                    <span />
                    <span />
                  </span>
                )}
              </div>
            </div>
          </div>
        )}

        {notice && (
          <div className="notice" style={{ maxWidth: 860, margin: '0 auto', width: '100%' }}>
            {notice}
          </div>
        )}
        {error && (
          <div className="notice bad" style={{ maxWidth: 860, margin: '0 auto', width: '100%' }}>
            {error.message}
            {error.hint ? ` ${error.hint}` : ''}
          </div>
        )}
      </div>

      <div className="composer-wrap">
        <div className="composer">
          {attachments.length > 0 && (
            <div className="attach-grid">
              {attachments.map((src, index) => (
                <div key={index} style={{ position: 'relative' }}>
                  <img src={src} alt="Attachment preview" />
                  <button
                    type="button"
                    className="icon-btn"
                    style={{ position: 'absolute', top: 3, right: 3, width: 22, height: 22 }}
                    onClick={() => setAttachments((prev) => prev.filter((_, i) => i !== index))}
                    aria-label="Remove attachment"
                  >
                    <Icon name="close" size={12} />
                  </button>
                </div>
              ))}
            </div>
          )}
          <textarea
            value={text}
            placeholder={activeMode === 'research' ? 'What should I research live?' : 'Message NexusPro…'}
            onChange={(event) => setText(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && !event.shiftKey) {
                event.preventDefault();
                send();
              }
            }}
            rows={1}
          />
          <div className="composer-row">
            <input ref={fileRef} type="file" accept="image/*" multiple hidden onChange={attachFiles} />
            <button
              type="button"
              className="icon-btn"
              title="Attach an image"
              onClick={() => fileRef.current?.click()}
              disabled={attachments.length >= 2}
            >
              <Icon name="image" />
            </button>
            <button
              type="button"
              className={`toggle ${webSearch ? 'on' : ''}`}
              onClick={() => setWebSearch((value) => !value)}
              title="Search the live web before answering"
            >
              <Icon name="globe" size={13} /> Live search
            </button>
            {showModeSelect && (
              <select
                className="mode-select"
                value={activeMode}
                onChange={(event) => onModeChange?.(event.target.value)}
                aria-label="Assistant mode"
              >
                {MODES.map((item) => (
                  <option key={item.id} value={item.id}>
                    {item.label}
                  </option>
                ))}
              </select>
            )}
            <span className="spacer" />
            {streaming ? (
              <button type="button" className="btn" onClick={() => abortRef.current?.abort()}>
                <Icon name="stop" size={14} /> Stop
              </button>
            ) : (
              <button type="button" className="btn primary" onClick={() => send()} disabled={!text.trim() && !attachments.length}>
                <Icon name="send" size={15} /> Send
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
