import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { api, ApiError } from './api.js';
import Icon from './components/Icons.jsx';
import AuthView from './views/AuthView.jsx';
import ChatView from './views/ChatView.jsx';
import VoiceView from './views/VoiceView.jsx';
import ImagesView from './views/ImagesView.jsx';
import VideoView from './views/VideoView.jsx';
import ResearchView from './views/ResearchView.jsx';
import MemoryView from './views/MemoryView.jsx';
import SettingsView from './views/SettingsView.jsx';
import DiagnosticsView from './views/DiagnosticsView.jsx';
import ShareView from './views/ShareView.jsx';

const NAV = [
  { id: 'chat', label: 'Chat', icon: 'chat' },
  { id: 'voice', label: 'Voice', icon: 'mic' },
  { id: 'images', label: 'Images', icon: 'image' },
  { id: 'video', label: 'Video', icon: 'video' },
  { id: 'research', label: 'Research', icon: 'globe' },
  { id: 'builder', label: 'App builder', icon: 'code' },
  { id: 'memory', label: 'Memory', icon: 'brain' },
  { id: 'settings', label: 'Settings', icon: 'gear' },
  { id: 'diagnostics', label: 'Diagnostics', icon: 'pulse' },
];

const TITLES = {
  chat: 'Chat',
  voice: 'Voice assistant',
  images: 'Image studio',
  video: 'Video studio',
  research: 'Live research',
  builder: 'App & website builder',
  memory: 'AI memory',
  settings: 'Settings',
  diagnostics: 'Diagnostics',
};

function themeFrom(user) {
  const stored = localStorage.getItem('nexuspro-theme');
  if (stored === 'light' || stored === 'dark') return stored;
  return user?.settings?.theme === 'light' ? 'light' : 'dark';
}

export default function App() {
  const [session, setSession] = useState({ loaded: false, user: null, providers: null });
  const [view, setView] = useState('chat');
  const [conversations, setConversations] = useState([]);
  const [conversationId, setConversationId] = useState(null);
  const [conversationMode, setConversationMode] = useState('chat');
  const [search, setSearch] = useState('');
  const [usage, setUsage] = useState(null);
  const [theme, setTheme] = useState('dark');
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [toast, setToast] = useState('');
  const [shareId, setShareId] = useState('');

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const shared = params.get('share');
    if (shared) setShareId(shared);
  }, []);

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    localStorage.setItem('nexuspro-theme', theme);
  }, [theme]);

  useEffect(() => {
    if (!toast) return undefined;
    const timer = setTimeout(() => setToast(''), 4200);
    return () => clearTimeout(timer);
  }, [toast]);

  const refreshUsage = useCallback(() => {
    api
      .usage()
      .then(setUsage)
      .catch(() => {});
  }, []);

  const refreshConversations = useCallback(async (query = search) => {
    try {
      const data = await api.conversations(query);
      setConversations(data.conversations || []);
    } catch {
      /* listing is best-effort */
    }
  }, [search]);

  useEffect(() => {
    api
      .me()
      .then((data) => {
        setSession({ loaded: true, user: data.user, providers: data.providers });
        setTheme(themeFrom(data.user));
        if (data.user) {
          refreshConversations('');
          refreshUsage();
        }
      })
      .catch(() => setSession({ loaded: true, user: null, providers: null }));
  }, [refreshConversations, refreshUsage]);

  useEffect(() => {
    if (!session.user) return undefined;
    const timer = setTimeout(() => refreshConversations(search), 260);
    return () => clearTimeout(timer);
  }, [search, session.user, refreshConversations]);

  function onAuthenticated(user) {
    setSession((prev) => ({ ...prev, user, loaded: true }));
    setTheme(themeFrom(user));
    refreshConversations('');
    refreshUsage();
  }

  async function newChat(mode = 'chat') {
    setConversationId(null);
    setConversationMode(mode);
    setView(mode === 'builder' ? 'builder' : 'chat');
    setSidebarOpen(false);
  }

  async function openConversation(conversation) {
    setConversationId(conversation.id);
    setConversationMode(conversation.mode || 'chat');
    setView(conversation.mode === 'builder' ? 'builder' : 'chat');
    setSidebarOpen(false);
  }

  async function renameConversation(conversation) {
    const title = window.prompt('Rename conversation', conversation.title || '');
    if (!title || title.trim() === conversation.title) return;
    try {
      await api.updateConversation(conversation.id, { title: title.trim() });
      refreshConversations();
    } catch (error) {
      setToast(error.message);
    }
  }

  async function deleteConversation(conversation) {
    if (!window.confirm(`Delete “${conversation.title || 'this conversation'}”? This cannot be undone.`)) return;
    try {
      await api.deleteConversation(conversation.id);
      if (conversationId === conversation.id) setConversationId(null);
      refreshConversations();
      refreshUsage();
      setToast('Conversation deleted.');
    } catch (error) {
      setToast(error.message);
    }
  }

  async function shareConversation(conversation) {
    try {
      const data = await api.shareConversation(conversation.id);
      const url = `${window.location.origin}/?share=${data.shareId}`;
      await navigator.clipboard?.writeText(url);
      setToast('Public read-only link copied to your clipboard.');
      refreshConversations();
    } catch (error) {
      setToast(error.message);
    }
  }

  async function signOut() {
    await api.logout().catch(() => {});
    setSession({ loaded: true, user: null, providers: session.providers });
    setConversations([]);
    setConversationId(null);
    setView('chat');
  }

  async function saveSettings(patch) {
    const data = await api.updateProfile(patch);
    setSession((prev) => ({ ...prev, user: data.user }));
    if (patch.settings?.theme) setTheme(patch.settings.theme);
    return data.user;
  }

  const grouped = useMemo(() => {
    const groups = { Today: [], Yesterday: [], Earlier: [] };
    const today = new Date().toISOString().slice(0, 10);
    const yesterday = new Date(Date.now() - 86400000).toISOString().slice(0, 10);
    for (const conversation of conversations) {
      const day = String(conversation.updatedAt || '').slice(0, 10);
      if (day === today) groups.Today.push(conversation);
      else if (day === yesterday) groups.Yesterday.push(conversation);
      else groups.Earlier.push(conversation);
    }
    return groups;
  }, [conversations]);

  if (shareId) return <ShareView shareId={shareId} />;

  if (!session.loaded) {
    return (
      <div className="boot">
        <div className="brand-mark">NP</div>
        <p className="muted">Starting NexusPro…</p>
      </div>
    );
  }

  if (!session.user) {
    return <AuthView providers={session.providers} onAuthenticated={onAuthenticated} />;
  }

  const user = session.user;
  const providers = session.providers;
  const activeConversation = conversations.find((c) => c.id === conversationId);

  const sharedChatProps = {
    onConversation: (conversation) => {
      if (conversation) {
        setConversationId(conversation.id);
        setConversationMode(conversation.mode || 'chat');
      }
      refreshConversations();
    },
    onUsage: setUsage,
    providers,
  };

  return (
    <div className="app">
      {sidebarOpen && <div className="scrim" onClick={() => setSidebarOpen(false)} />}
      <aside className={`sidebar ${sidebarOpen ? 'open' : ''}`}>
        <div className="brand">
          <span className="brand-mark">NP</span>
          <span>
            NexusPro
            <small>AI platform</small>
          </span>
        </div>

        <button type="button" className="btn primary block" onClick={() => newChat('chat')}>
          <Icon name="plus" size={15} /> New chat
        </button>

        <div className="search-box">
          <Icon name="search" size={14} />
          <input
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            placeholder="Search conversations"
            aria-label="Search conversations"
          />
        </div>

        <nav className="nav">
          {NAV.map((item) => (
            <button
              key={item.id}
              type="button"
              className={`nav-item ${view === item.id ? 'active' : ''}`}
              onClick={() => {
                setView(item.id);
                setSidebarOpen(false);
              }}
            >
              <Icon name={item.icon} />
              <span>{item.label}</span>
            </button>
          ))}
        </nav>

        <div className="history">
          {conversations.length === 0 && <p className="muted small" style={{ padding: '0 8px' }}>No conversations yet.</p>}
          {Object.entries(grouped).map(([label, items]) =>
            items.length === 0 ? null : (
              <div key={label}>
                <div className="history-label">{label}</div>
                {items.map((conversation) => (
                  <div
                    key={conversation.id}
                    className={`history-item ${conversationId === conversation.id ? 'active' : ''}`}
                    onClick={() => openConversation(conversation)}
                    role="button"
                    tabIndex={0}
                    onKeyDown={(event) => {
                      if (event.key === 'Enter') openConversation(conversation);
                    }}
                  >
                    <span className="title">{conversation.title || 'Untitled conversation'}</span>
                    <span className="row-actions">
                      <button
                        type="button"
                        className="icon-btn"
                        title="Rename"
                        onClick={(event) => {
                          event.stopPropagation();
                          renameConversation(conversation);
                        }}
                      >
                        <Icon name="pencil" size={13} />
                      </button>
                      <button
                        type="button"
                        className="icon-btn"
                        title={conversation.shareId ? 'Copy public link' : 'Create public link'}
                        onClick={(event) => {
                          event.stopPropagation();
                          shareConversation(conversation);
                        }}
                      >
                        <Icon name="share" size={13} />
                      </button>
                      <button
                        type="button"
                        className="icon-btn"
                        title="Delete"
                        onClick={(event) => {
                          event.stopPropagation();
                          deleteConversation(conversation);
                        }}
                      >
                        <Icon name="trash" size={13} />
                      </button>
                    </span>
                  </div>
                ))}
              </div>
            ),
          )}
        </div>

        <div className="sidebar-footer">
          <button type="button" className="account" onClick={() => setView('settings')}>
            <span className="avatar">{(user.displayName || user.email || 'G').slice(0, 1).toUpperCase()}</span>
            <span className="account-text">
              <strong>{user.displayName || 'Guest explorer'}</strong>
              <small>{user.isGuest ? 'Guest session' : user.email}</small>
            </span>
          </button>
          <button type="button" className="icon-btn" title="Sign out" onClick={signOut}>
            <Icon name="logout" size={15} />
          </button>
        </div>
      </aside>

      <main className="main">
        <header className="topbar">
          <button type="button" className="icon-btn mobile-only" onClick={() => setSidebarOpen(true)} aria-label="Open menu">
            <Icon name="menu" />
          </button>
          <div className="topbar-title">
            <h1>
              {view === 'chat' && activeConversation ? activeConversation.title : TITLES[view]}
            </h1>
            <p>
              {providers?.groq ? 'Groq · ' : ''}
              {providers?.groq || 'provider not configured'}
            </p>
          </div>
          <div className="topbar-actions">
            {usage?.images && usage?.video && (
              <div className="usage-pills">
                <span className="pill" title="AI images today">
                  <Icon name="image" size={13} /> {usage.images.used}/{usage.images.limit}
                </span>
                <span className="pill" title="Video seconds this week">
                  <Icon name="video" size={13} /> {Math.max(0, usage.video.secondsRemaining)}s left
                </span>
              </div>
            )}
            <button
              type="button"
              className="icon-btn"
              title="Toggle theme"
              onClick={() => {
                const next = theme === 'dark' ? 'light' : 'dark';
                setTheme(next);
                saveSettings({ settings: { theme: next } }).catch(() => {});
              }}
            >
              <Icon name={theme === 'dark' ? 'sun' : 'moon'} />
            </button>
          </div>
        </header>

        <div className="view">
          {view === 'chat' && (
            <ChatView
              key={conversationId || `new-${conversationMode}`}
              conversationId={conversationId}
              mode={conversationMode}
              onModeChange={setConversationMode}
              {...sharedChatProps}
              starterPrompts={[
                'Explain quantum entanglement like I am 15.',
                'Solve 3x² − 12x + 9 = 0 step by step.',
                'Write a professional project proposal outline.',
                'What is the latest news in AI today?',
              ]}
            />
          )}
          {view === 'builder' && (
            <ChatView
              key={`builder-${conversationId || 'new'}`}
              conversationId={conversationId}
              mode="builder"
              showModeSelect={false}
              {...sharedChatProps}
              starterPrompts={[
                'Build a React + Express task manager with auth.',
                'Create a responsive portfolio site in HTML/CSS.',
                'Design a Postgres schema for a booking system.',
                'Debug this error: "Cannot read properties of undefined (reading map)".',
              ]}
            />
          )}
          {view === 'voice' && (
            <VoiceView
              providers={providers}
              user={user}
              usage={usage}
              onUsage={setUsage}
              onRefreshUsage={refreshUsage}
              onToast={setToast}
              onSettings={saveSettings}
            />
          )}
          {view === 'images' && (
            <ImagesView
              usage={usage}
              providers={providers}
              onUsage={setUsage}
              onToast={setToast}
              onRefreshUsage={refreshUsage}
            />
          )}
          {view === 'video' && (
            <VideoView usage={usage} providers={providers} onUsage={setUsage} onToast={setToast} />
          )}
          {view === 'research' && <ResearchView providers={providers} onToast={setToast} />}
          {view === 'memory' && (
            <MemoryView user={user} onSettings={saveSettings} onToast={setToast} />
          )}
          {view === 'settings' && (
            <SettingsView
              user={user}
              providers={providers}
              usage={usage}
              theme={theme}
              onTheme={setTheme}
              onSettings={saveSettings}
              onSignOut={signOut}
              onToast={setToast}
              onRefreshUsage={refreshUsage}
            />
          )}
          {view === 'diagnostics' && <DiagnosticsView providers={providers} />}
        </div>
      </main>

      {toast && <div className="toast">{toast}</div>}
    </div>
  );
}
