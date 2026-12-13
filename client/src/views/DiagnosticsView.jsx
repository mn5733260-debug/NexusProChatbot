import React, { useCallback, useEffect, useState } from 'react';
import { api } from '../api.js';
import Icon from '../components/Icons.jsx';

const LABELS = {
  ok: 'Operational',
  degraded: 'Degraded',
  missing_key: 'Key required',
  error: 'Error',
};

function badgeClass(status) {
  if (status === 'ok') return 'badge ok';
  if (status === 'degraded') return 'badge warn';
  return 'badge bad';
}

export default function DiagnosticsView() {
  const [state, setState] = useState({ loading: true, error: '', report: null });

  const load = useCallback(() => {
    setState((prev) => ({ ...prev, loading: true }));
    api
      .diagnostics()
      .then((report) => setState({ loading: false, error: '', report }))
      .catch((err) => setState({ loading: false, error: err.message, report: null }));
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const report = state.report;

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <h2>Diagnostics</h2>
          <p>
            Live checks for the AI provider, database, authentication, voice, image, video, search and the web build.
            Each finding explains the cause and the required action.
          </p>
        </div>
        <button type="button" className="btn ghost" onClick={load} disabled={state.loading}>
          <Icon name="refresh" size={14} /> {state.loading ? 'Checking…' : 'Re-run checks'}
        </button>
      </div>

      {state.error && <div className="notice bad">{state.error}</div>}

      {report && (
        <>
          <div className="card summary-row">
            <span className="big-count">
              {report.summary.ok}/{report.summary.total}
            </span>
            <div>
              <strong>checks passing</strong>
              <p className="muted small">
                Store: {report.store} · Generated {new Date(report.generatedAt).toLocaleString()}
              </p>
            </div>
          </div>

          <div className="diag-list">
            {report.items.map((item) => (
              <div key={item.feature} className="card diag-item">
                <div className="diag-head">
                  <strong>{item.feature}</strong>
                  <span className={badgeClass(item.status)}>{LABELS[item.status] || item.status}</span>
                </div>
                <p>{item.detail}</p>
                {item.cause && (
                  <p className="muted small">
                    <strong>Cause:</strong> {item.cause}
                  </p>
                )}
                {item.action && (
                  <p className="muted small">
                    <strong>Action:</strong> {item.action}
                  </p>
                )}
                <p className="muted small">Automatic repair: {item.autoRepairable ? 'available' : 'requires configuration'}</p>
              </div>
            ))}
          </div>

          {report.recentErrors.length > 0 && (
            <div className="card">
              <h3>Recent server errors (admin)</h3>
              <ul className="error-list">
                {report.recentErrors.map((error, index) => (
                  <li key={index}>
                    <code>{error.code || error.scope}</code> {error.message}
                    <small className="muted"> · {new Date(error.createdAt).toLocaleString()}</small>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </>
      )}
    </div>
  );
}
