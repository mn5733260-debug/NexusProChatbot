import React, { useEffect, useState } from 'react';
import { api } from '../api.js';
import Icon from '../components/Icons.jsx';
import Markdown from '../components/Markdown.jsx';

export default function ShareView({ shareId }) {
  const [state, setState] = useState({ loading: true, error: '', data: null });

  useEffect(() => {
    api
      .sharedConversation(shareId)
      .then((data) => setState({ loading: false, error: '', data }))
      .catch((err) => setState({ loading: false, error: err.message, data: null }));
  }, [shareId]);

  return (
    <div className="share-page">
      <header className="share-head">
        <div className="brand">
          <span className="brand-mark">NP</span>
          <span>
            NexusPro
            <small>shared conversation</small>
          </span>
        </div>
        <a className="btn ghost" href="/">
          Open NexusPro <Icon name="arrow" size={14} />
        </a>
      </header>

      {state.loading && <p className="muted">Loading shared conversation…</p>}
      {state.error && <div className="notice bad">{state.error}</div>}

      {state.data && (
        <main className="share-body">
          <h1>{state.data.conversation.title}</h1>
          <p className="muted small">
            Read-only snapshot shared {new Date(state.data.conversation.sharedAt).toLocaleString()} · {state.data.messages.length}{' '}
            messages
          </p>
          <div className="messages">
            {state.data.messages.map((message, index) => (
              <article key={`${message.role}-${index}`} className={`bubble ${message.role}`}>
                <div className="bubble-head">
                  <span>{message.role === 'user' ? 'User' : 'NexusPro'}</span>
                  <small>{new Date(message.createdAt).toLocaleString()}</small>
                </div>
                {message.images?.length > 0 && (
                  <div className="bubble-images">
                    {message.images.map((image, imageIndex) => (
                      <img key={imageIndex} src={image.dataUrl || image} alt="attachment" />
                    ))}
                  </div>
                )}
                {message.role === 'assistant' ? (
                  <Markdown content={message.content} />
                ) : (
                  <p className="plain">{message.content}</p>
                )}
              </article>
            ))}
          </div>
        </main>
      )}
    </div>
  );
}
