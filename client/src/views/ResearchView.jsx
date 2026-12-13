import React, { useState } from 'react';
import { api, ApiError } from '../api.js';
import Icon from '../components/Icons.jsx';
import Markdown from '../components/Markdown.jsx';

const EXAMPLES = [
  'What is the latest development in AI today?',
  'Find the latest news about Nigeria.',
  'Research the newest programming technologies in 2026.',
  'Explain the current state of solid-state batteries using reliable sources.',
];

export default function ResearchView({ providers, onToast }) {
  const [query, setQuery] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const [result, setResult] = useState(null);
  const [history, setHistory] = useState([]);

  async function run(text) {
    const q = (text ?? query).trim();
    if (!q || busy) return;
    setBusy(true);
    setError(null);
    setResult(null);
    try {
      const data = await api.research(q);
      setResult(data);
      setHistory((prev) => [q, ...prev.filter((item) => item !== q)].slice(0, 6));
      setQuery(q);
    } catch (err) {
      setError(err instanceof ApiError ? err : new ApiError(err.message || 'Research failed.'));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <h2>Live internet research</h2>
          <p>
            NexusPro searches the live web, reads multiple sources and answers with citations. Search provider:{' '}
            <strong>{providers?.search || 'duckduckgo + wikipedia'}</strong>.
          </p>
        </div>
      </div>

      <div className="card">
        <label className="field">
          <span>What should NexusPro research?</span>
          <div className="search-row">
            <input
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter') run();
              }}
              placeholder="Latest AI model releases, Nigerian economy news, new JavaScript frameworks…"
            />
            <button type="button" className="btn primary" onClick={() => run()} disabled={busy || !query.trim()}>
              <Icon name="globe" size={15} /> {busy ? 'Researching…' : 'Research'}
            </button>
          </div>
        </label>
        <div className="chips">
          {EXAMPLES.map((example) => (
            <button key={example} type="button" className="chip" onClick={() => run(example)}>
              {example}
            </button>
          ))}
        </div>
      </div>

      {error && (
        <div className="notice bad">
          {error.message}
          {error.hint ? ` ${error.hint}` : ''}
        </div>
      )}

      {busy && (
        <div className="card">
          <p className="muted">Searching the web and reading sources…</p>
          <div className="skeleton-line" />
          <div className="skeleton-line short" />
        </div>
      )}

      {result && (
        <div className="card research-result">
          <div className="research-head">
            <h3>{result.query}</h3>
            <span className="pill">
              {result.sources.length} sources · {result.provider}
            </span>
          </div>
          <Markdown content={result.answer} />
          <h4>Sources</h4>
          <ol className="sources">
            {result.sources.map((source, index) => (
              <li key={`${source.url}-${index}`}>
                <a href={source.url} target="_blank" rel="noreferrer noopener">
                  {source.title || source.url}
                </a>
                <p className="muted small">{source.snippet}</p>
              </li>
            ))}
          </ol>
          <p className="muted small">
            Retrieved {new Date(result.retrievedAt).toLocaleString()} · live results can change and should be verified
            on the source sites.
          </p>
          <button
            type="button"
            className="btn ghost tiny"
            onClick={() => {
              navigator.clipboard?.writeText(
                `${result.query}\n\n${result.answer}\n\n${result.sources.map((s) => s.url).join('\n')}`,
              );
              onToast?.('Research summary copied.');
            }}
          >
            Copy summary
          </button>
        </div>
      )}

      {history.length > 0 && (
        <div className="card">
          <h3>Recent research</h3>
          <div className="chips">
            {history.map((item) => (
              <button key={item} type="button" className="chip" onClick={() => run(item)}>
                {item}
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
