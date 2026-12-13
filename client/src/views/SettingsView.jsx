import React, { useEffect, useState } from 'react';
import { api, ApiError } from '../api.js';
import Icon from '../components/Icons.jsx';

const PROVIDER_ROWS = [
  { key: 'groq', label: 'Language model (Groq)', env: 'GROQ_API_KEY', needed: 'Chat, voice, vision, memory, builder' },
  { key: 'database', label: 'Database', env: 'SUPABASE_URL + SUPABASE_SERVICE_ROLE_KEY', needed: 'Multi-user Postgres storage' },
  { key: 'image', label: 'Image generation', env: 'IMAGE_PROVIDER_API_KEY (optional)', needed: 'Keyless fallback is built in' },
  { key: 'video', label: 'Video generation (fal.ai)', env: 'VIDEO_PROVIDER_API_KEY', needed: 'Text-to-video and image-to-video' },
  { key: 'search', label: 'Live web search', env: 'TAVILY_API_KEY / BRAVE_SEARCH_API_KEY (optional)', needed: 'Keyless DuckDuckGo + Wikipedia fallback' },
  { key: 'email', label: 'Email delivery (Resend)', env: 'RESEND_API_KEY + EMAIL_FROM', needed: 'Verification and password-reset emails' },
];

export default function SettingsView({ user, providers, usage, theme, onTheme, onSettings, onSignOut, onToast, onRefreshUsage }) {
  const [displayName, setDisplayName] = useState(user.displayName || '');
  const [savingName, setSavingName] = useState(false);
  const [passwords, setPasswords] = useState({ current: '', next: '', confirm: '' });
  const [passwordBusy, setPasswordBusy] = useState(false);
  const [error, setError] = useState(null);
  const [info, setInfo] = useState('');

  useEffect(() => {
    setDisplayName(user.displayName || '');
  }, [user.displayName]);

  useEffect(() => {
    onRefreshUsage?.();
  }, [onRefreshUsage]);

  const settings = user.settings || {};

  async function saveName(event) {
    event.preventDefault();
    setSavingName(true);
    setError(null);
    try {
      await onSettings({ displayName: displayName.trim() });
      setInfo('Display name updated.');
    } catch (err) {
      setError(err instanceof ApiError ? err : new ApiError(err.message));
    } finally {
      setSavingName(false);
    }
  }

  async function changePassword(event) {
    event.preventDefault();
    setError(null);
    setInfo('');
    if (passwords.next.length < 8) {
      setError(new ApiError('Choose a password with at least 8 characters.'));
      return;
    }
    if (passwords.next !== passwords.confirm) {
      setError(new ApiError('The new passwords do not match.'));
      return;
    }
    setPasswordBusy(true);
    try {
      await api.changePassword({ currentPassword: passwords.current, newPassword: passwords.next });
      setPasswords({ current: '', next: '', confirm: '' });
      setInfo('Password changed. Other sessions were signed out.');
    } catch (err) {
      setError(err instanceof ApiError ? err : new ApiError(err.message));
    } finally {
      setPasswordBusy(false);
    }
  }

  async function sendVerification() {
    setError(null);
    try {
      await api.requestVerification();
      setInfo(
        providers?.email
          ? 'Verification link sent. Check your inbox.'
          : 'Email delivery is not configured, so the verification link was written to the server log instead.',
      );
    } catch (err) {
      setError(err instanceof ApiError ? err : new ApiError(err.message));
    }
  }

  async function deleteAccount() {
    if (!window.confirm('Delete your account, conversations, images and videos? This cannot be undone.')) return;
    try {
      await api.deleteAccount();
      onToast?.('Account deleted.');
      onSignOut();
    } catch (err) {
      setError(err instanceof ApiError ? err : new ApiError(err.message));
    }
  }

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <h2>Settings</h2>
          <p>Profile, security, appearance, privacy and integration status for your NexusPro account.</p>
        </div>
        <span className="pill">{user.role === 'admin' ? 'Administrator' : 'Member'}</span>
      </div>

      {error && (
        <div className="notice bad">
          {error.message}
          {error.hint ? ` ${error.hint}` : ''}
        </div>
      )}
      {info && <div className="notice">{info}</div>}

      <div className="card">
        <h3>Profile</h3>
        <form onSubmit={saveName} className="settings-form">
          <label className="field">
            <span>Display name</span>
            <input value={displayName} onChange={(event) => setDisplayName(event.target.value)} maxLength={60} />
          </label>
          <label className="field">
            <span>Email</span>
            <input value={user.isGuest ? 'Guest session — no email' : user.email} readOnly />
          </label>
          <div className="row-end">
            <button type="submit" className="btn primary" disabled={savingName}>
              {savingName ? 'Saving…' : 'Save profile'}
            </button>
          </div>
        </form>
        {!user.isGuest && !user.emailVerified && (
          <div className="setting-row">
            <div>
              <strong>Email not verified</strong>
              <p className="muted small">Verify your address to secure password recovery.</p>
            </div>
            <button type="button" className="btn ghost" onClick={sendVerification}>
              Send verification link
            </button>
          </div>
        )}
        {user.emailVerified && <p className="muted small">Email verified · member since {new Date(user.createdAt).toLocaleDateString()}</p>}
      </div>

      {!user.isGuest && (
        <div className="card">
          <h3>Change password</h3>
          <form onSubmit={changePassword} className="settings-form">
            <label className="field">
              <span>Current password</span>
              <input
                type="password"
                value={passwords.current}
                onChange={(event) => setPasswords((prev) => ({ ...prev, current: event.target.value }))}
                autoComplete="current-password"
              />
            </label>
            <div className="grid-2">
              <label className="field">
                <span>New password</span>
                <input
                  type="password"
                  value={passwords.next}
                  onChange={(event) => setPasswords((prev) => ({ ...prev, next: event.target.value }))}
                  autoComplete="new-password"
                />
              </label>
              <label className="field">
                <span>Confirm new password</span>
                <input
                  type="password"
                  value={passwords.confirm}
                  onChange={(event) => setPasswords((prev) => ({ ...prev, confirm: event.target.value }))}
                  autoComplete="new-password"
                />
              </label>
            </div>
            <div className="row-end">
              <button type="submit" className="btn primary" disabled={passwordBusy}>
                {passwordBusy ? 'Updating…' : 'Update password'}
              </button>
            </div>
          </form>
        </div>
      )}

      <div className="card">
        <h3>Preferences</h3>
        <div className="setting-row">
          <div>
            <strong>Appearance</strong>
            <p className="muted small">Switch between the dark and light NexusPro themes.</p>
          </div>
          <div className="segmented">
            <button
              type="button"
              className={theme === 'dark' ? 'active' : ''}
              onClick={() => {
                onTheme('dark');
                onSettings({ settings: { theme: 'dark' } }).catch(() => {});
              }}
            >
              <Icon name="moon" size={14} /> Dark
            </button>
            <button
              type="button"
              className={theme === 'light' ? 'active' : ''}
              onClick={() => {
                onTheme('light');
                onSettings({ settings: { theme: 'light' } }).catch(() => {});
              }}
            >
              <Icon name="sun" size={14} /> Light
            </button>
          </div>
        </div>
        <div className="setting-row">
          <div>
            <strong>Read assistant replies aloud</strong>
            <p className="muted small">Speak answers in chat and voice mode using your selected voice.</p>
          </div>
          <button
            type="button"
            className={`toggle ${settings.speakReplies ? 'on' : ''}`}
            onClick={() => onSettings({ settings: { speakReplies: !settings.speakReplies } }).catch((err) => onToast?.(err.message))}
          >
            {settings.speakReplies ? 'On' : 'Off'}
          </button>
        </div>
        <div className="setting-row">
          <div>
            <strong>Search the web automatically</strong>
            <p className="muted small">Look up current information when a question needs fresh sources.</p>
          </div>
          <button
            type="button"
            className={`toggle ${settings.webSearch ? 'on' : ''}`}
            onClick={() => onSettings({ settings: { webSearch: !settings.webSearch } }).catch((err) => onToast?.(err.message))}
          >
            {settings.webSearch ? 'On' : 'Off'}
          </button>
        </div>
        <div className="setting-row">
          <div>
            <strong>Memory</strong>
            <p className="muted small">Manage what the assistant remembers on the Memory page.</p>
          </div>
          <button
            type="button"
            className={`toggle ${settings.memoryEnabled !== false ? 'on' : ''}`}
            onClick={() => onSettings({ settings: { memoryEnabled: settings.memoryEnabled === false } }).catch((err) => onToast?.(err.message))}
          >
            {settings.memoryEnabled !== false ? 'On' : 'Off'}
          </button>
        </div>
      </div>

      {usage && (
        <div className="card">
          <h3>Usage</h3>
          <div className="usage-grid">
            <div className="usage-card">
              <span>AI messages today</span>
              <strong>
                {usage.messages.used}/{usage.messages.limit}
              </strong>
              <small>resets {new Date(usage.messages.resetAt).toLocaleString()}</small>
            </div>
            <div className="usage-card">
              <span>Images today</span>
              <strong>
                {usage.images.used}/{usage.images.limit}
              </strong>
              <small>resets {new Date(usage.images.resetAt).toLocaleString()}</small>
            </div>
            <div className="usage-card">
              <span>Video seconds this week</span>
              <strong>
                {Math.round(usage.video.secondsUsed)}/{usage.video.secondsLimit}s
              </strong>
              <small>resets {new Date(usage.video.resetAt).toLocaleString()}</small>
            </div>
          </div>
        </div>
      )}

      <div className="card">
        <h3>Integrations</h3>
        <table className="table">
          <thead>
            <tr>
              <th>Service</th>
              <th>Environment variable</th>
              <th>Status</th>
            </tr>
          </thead>
          <tbody>
            {PROVIDER_ROWS.map((row) => {
              const value = providers?.[row.key];
              const ok = row.key === 'groq' || row.key === 'video' || row.key === 'email' ? value === true : Boolean(value);
              return (
                <tr key={row.key}>
                  <td>
                    <strong>{row.label}</strong>
                    <div className="muted small">{row.needed}</div>
                  </td>
                  <td>
                    <code>{row.env}</code>
                  </td>
                  <td>
                    <span className={ok ? 'badge ok' : 'badge warn'}>
                      {row.key === 'database' || row.key === 'search' || row.key === 'image' ? String(value) : ok ? 'configured' : 'missing'}
                    </span>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
        <p className="muted small">
          Secrets live only in server-side environment variables. Add them in Settings → Environment variables; they are
          never sent to the browser.
        </p>
      </div>

      <div className="card">
        <h3>Privacy & account</h3>
        <div className="setting-row">
          <div>
            <strong>Export my data</strong>
            <p className="muted small">Download conversations, memories and profile as JSON.</p>
          </div>
          <a className="btn ghost" href="/api/auth/export" target="_blank" rel="noreferrer">
            <Icon name="download" size={14} /> Export
          </a>
        </div>
        <div className="setting-row">
          <div>
            <strong>Sign out</strong>
            <p className="muted small">End this session on this device.</p>
          </div>
          <button type="button" className="btn ghost" onClick={onSignOut}>
            Sign out
          </button>
        </div>
        <div className="setting-row danger-zone">
          <div>
            <strong>Delete account</strong>
            <p className="muted small">Permanently removes your account and all stored content.</p>
          </div>
          <button type="button" className="btn danger" onClick={deleteAccount}>
            Delete account
          </button>
        </div>
      </div>
    </div>
  );
}
