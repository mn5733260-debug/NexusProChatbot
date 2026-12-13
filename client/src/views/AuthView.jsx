import React, { useEffect, useState } from 'react';
import { api, ApiError } from '../api.js';
import Icon from '../components/Icons.jsx';

export default function AuthView({ providers, onAuthenticated }) {
  const [tab, setTab] = useState('signin');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const [notice, setNotice] = useState('');
  const [resetToken, setResetToken] = useState('');
  const [newPassword, setNewPassword] = useState('');

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const reset = params.get('reset');
    const verify = params.get('verify');
    if (reset) {
      setResetToken(reset);
      setTab('reset');
    }
    if (verify) {
      api
        .verifyEmail(verify)
        .then(() => {
          setNotice('Email verified. You can sign in now.');
          setTab('signin');
        })
        .catch((err) => setError(err))
        .finally(() => {
          window.history.replaceState({}, '', window.location.pathname);
        });
    }
  }, []);

  async function run(action) {
    setBusy(true);
    setError(null);
    setNotice('');
    try {
      await action();
    } catch (err) {
      setError(err instanceof ApiError ? err : new ApiError(err.message || 'Something went wrong.'));
    } finally {
      setBusy(false);
    }
  }

  const submit = (event) => {
    event.preventDefault();
    if (tab === 'signin') {
      run(async () => {
        const data = await api.login({ email, password });
        onAuthenticated(data.user);
      });
    } else if (tab === 'signup') {
      run(async () => {
        const data = await api.signup({ email, password, displayName });
        onAuthenticated(data.user);
        if (!providers?.email) {
          setNotice('Account created. Add an email provider key to enable verification emails.');
        }
      });
    } else if (tab === 'reset') {
      run(async () => {
        await api.confirmReset({ token: resetToken, password: newPassword });
        setNotice('Password updated. Sign in with your new password.');
        setTab('signin');
        window.history.replaceState({}, '', window.location.pathname);
      });
    } else if (tab === 'forgot') {
      run(async () => {
        const data = await api.requestReset({ email });
        setNotice(data.message || 'If that email exists, a reset link has been sent.');
        if (!providers?.email) {
          setNotice(
            'Email delivery is not configured on this deployment, so reset links cannot be sent. Add RESEND_API_KEY to enable it.',
          );
        }
      });
    }
  };

  return (
    <div className="auth-shell">
      <section className="auth-hero">
        <span className="brand-mark">NP</span>
        <h1>
          NexusPro
          <br />
          <span className="gradient-text">Chatbot</span>
        </h1>
        <p>
          One assistant for conversation, study, code, live research, images, video and app building — with persistent
          memory across your devices.
        </p>
        <ul>
          <li>Streaming answers from a real language model</li>
          <li>Voice in and voice out with Groq speech</li>
          <li>Image generation, image analysis and video generation</li>
          <li>Live web research with clickable sources</li>
        </ul>
        <p className="muted small">
          {providers?.groq
            ? `Language model: ${providers.groq}`
            : 'Language model provider not configured yet — add GROQ_API_KEY to activate chat.'}
        </p>
      </section>

      <section className="auth-card">
        <div className="tabs">
          <button type="button" className={tab === 'signin' ? 'active' : ''} onClick={() => setTab('signin')}>
            Sign in
          </button>
          <button type="button" className={tab === 'signup' ? 'active' : ''} onClick={() => setTab('signup')}>
            Create account
          </button>
        </div>

        {error && (
          <div className="notice bad">
            {error.message}
            {error.hint ? ` ${error.hint}` : ''}
          </div>
        )}
        {notice && <div className="notice">{notice}</div>}

        <form onSubmit={submit} className="stack">
          {tab === 'signup' && (
            <label className="field">
              <span>Display name</span>
              <input
                value={displayName}
                onChange={(event) => setDisplayName(event.target.value)}
                placeholder="Your name"
                autoComplete="name"
                maxLength={60}
              />
            </label>
          )}

          {tab !== 'reset' && (
            <label className="field">
              <span>Email</span>
              <input
                type="email"
                required
                value={email}
                onChange={(event) => setEmail(event.target.value)}
                placeholder="you@example.com"
                autoComplete="email"
              />
            </label>
          )}

          {tab === 'reset' ? (
            <label className="field">
              <span>New password</span>
              <input
                type="password"
                required
                minLength={8}
                value={newPassword}
                onChange={(event) => setNewPassword(event.target.value)}
                autoComplete="new-password"
              />
            </label>
          ) : (
            tab !== 'forgot' && (
              <label className="field">
                <span>Password</span>
                <input
                  type="password"
                  required
                  minLength={8}
                  value={password}
                  onChange={(event) => setPassword(event.target.value)}
                  placeholder="At least 8 characters"
                  autoComplete={tab === 'signup' ? 'new-password' : 'current-password'}
                />
              </label>
            )
          )}

          <button type="submit" className="btn primary block" disabled={busy}>
            {busy
              ? 'Working…'
              : tab === 'signin'
                ? 'Sign in'
                : tab === 'signup'
                  ? 'Create account'
                  : tab === 'forgot'
                    ? 'Send reset link'
                    : 'Update password'}
          </button>
        </form>

        <div className="auth-links">
          {tab === 'signin' && (
            <button type="button" className="link" onClick={() => setTab('forgot')}>
              Forgot your password?
            </button>
          )}
          {(tab === 'forgot' || tab === 'reset') && (
            <button type="button" className="link" onClick={() => setTab('signin')}>
              Back to sign in
            </button>
          )}
        </div>

        <div className="divider">
          <span>or</span>
        </div>

        <button
          type="button"
          className="btn block"
          disabled={busy}
          onClick={() =>
            run(async () => {
              const data = await api.guest();
              onAuthenticated(data.user);
            })
          }
        >
          <Icon name="chat" size={15} /> Continue as guest
        </button>
        <p className="muted small" style={{ marginTop: 10 }}>
          Guest sessions are saved on this server. Create an account to keep your history when you return on another
          device.
        </p>
      </section>
    </div>
  );
}
