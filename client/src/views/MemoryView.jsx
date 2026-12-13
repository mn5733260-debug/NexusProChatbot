import React, { useEffect, useState } from 'react';
import { api, ApiError } from '../api.js';
import Icon from '../components/Icons.jsx';

export default function MemoryView({ user, onSettings, onToast }) {
  const [memories, setMemories] = useState([]);
  const [memoryEnabled, setMemoryEnabled] = useState(user?.settings?.memoryEnabled !== false);
  const [autoMemory, setAutoMemory] = useState(Boolean(user?.settings?.autoMemory));
  const [draft, setDraft] = useState('');
  const [editing, setEditing] = useState(null);
  const [error, setError] = useState(null);
  const [loading, setLoading] = useState(true);

  async function load() {
    try {
      const data = await api.memories();
      setMemories(data.memories || []);
      setMemoryEnabled(data.memoryEnabled !== false);
      setAutoMemory(Boolean(data.autoMemory));
    } catch (err) {
      setError(err);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    load();
  }, []);

  async function toggle(key, value) {
    try {
      if (key === 'memoryEnabled') setMemoryEnabled(value);
      if (key === 'autoMemory') setAutoMemory(value);
      await onSettings({ settings: { [key]: value } });
    } catch (err) {
      onToast?.(err.message);
    }
  }

  async function add() {
    const content = draft.trim();
    if (!content) return;
    try {
      const data = await api.addMemory(content);
      setMemories((prev) => [data.memory, ...prev]);
      setDraft('');
    } catch (err) {
      setError(err instanceof ApiError ? err : new ApiError(err.message));
    }
  }

  async function saveEdit(memory) {
    try {
      const data = await api.updateMemory(memory.id, { content: memory.content });
      setMemories((prev) => prev.map((item) => (item.id === data.memory.id ? data.memory : item)));
      setEditing(null);
    } catch (err) {
      onToast?.(err.message);
    }
  }

  async function toggleMemory(memory) {
    try {
      const data = await api.updateMemory(memory.id, { enabled: !memory.enabled });
      setMemories((prev) => prev.map((item) => (item.id === data.memory.id ? data.memory : item)));
    } catch (err) {
      onToast?.(err.message);
    }
  }

  async function remove(memory) {
    try {
      await api.deleteMemory(memory.id);
      setMemories((prev) => prev.filter((item) => item.id !== memory.id));
    } catch (err) {
      onToast?.(err.message);
    }
  }

  async function clearAll() {
    if (!window.confirm('Delete every stored memory? This cannot be undone.')) return;
    try {
      await api.clearMemories();
      setMemories([]);
      onToast?.('All memories deleted.');
    } catch (err) {
      onToast?.(err.message);
    }
  }

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <h2>AI memory</h2>
          <p>Control what NexusPro remembers about you between conversations. Memory is private to your account.</p>
        </div>
        {memories.length > 0 && (
          <button type="button" className="btn ghost danger-text" onClick={clearAll}>
            Delete all memories
          </button>
        )}
      </div>

      {error && <div className="notice bad">{error.message}</div>}

      <div className="card">
        <div className="setting-row">
          <div>
            <strong>Use memory in conversations</strong>
            <p className="muted small">When off, stored memories are ignored in every reply.</p>
          </div>
          <button type="button" className={`toggle ${memoryEnabled ? 'on' : ''}`} onClick={() => toggle('memoryEnabled', !memoryEnabled)}>
            {memoryEnabled ? 'On' : 'Off'}
          </button>
        </div>
        <div className="setting-row">
          <div>
            <strong>Let NexusPro suggest memories</strong>
            <p className="muted small">Adds relevant facts you share (name, goals, preferences) to this list.</p>
          </div>
          <button type="button" className={`toggle ${autoMemory ? 'on' : ''}`} onClick={() => toggle('autoMemory', !autoMemory)}>
            {autoMemory ? 'On' : 'Off'}
          </button>
        </div>
      </div>

      <div className="card">
        <h3>Add a memory</h3>
        <div className="search-row">
          <input
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter') add();
            }}
            placeholder="I am learning full-stack development and prefer TypeScript examples."
            maxLength={500}
          />
          <button type="button" className="btn primary" onClick={add} disabled={!draft.trim()}>
            Save memory
          </button>
        </div>
      </div>

      <div className="card">
        <h3>Stored memories</h3>
        {loading && <p className="muted">Loading…</p>}
        {!loading && memories.length === 0 && <p className="muted">No memories stored yet.</p>}
        <ul className="memory-list">
          {memories.map((memory) => (
            <li key={memory.id} className={memory.enabled ? '' : 'disabled'}>
              {editing === memory.id ? (
                <div className="search-row">
                  <input
                    value={memory.content}
                    maxLength={500}
                    onChange={(event) =>
                      setMemories((prev) =>
                        prev.map((item) => (item.id === memory.id ? { ...item, content: event.target.value } : item)),
                      )
                    }
                  />
                  <button type="button" className="btn primary tiny" onClick={() => saveEdit(memory)}>
                    Save
                  </button>
                  <button type="button" className="btn ghost tiny" onClick={() => setEditing(null)}>
                    Cancel
                  </button>
                </div>
              ) : (
                <>
                  <p>{memory.content}</p>
                  <span className="row-actions">
                    <button type="button" className={`toggle small ${memory.enabled ? 'on' : ''}`} onClick={() => toggleMemory(memory)}>
                      {memory.enabled ? 'Active' : 'Paused'}
                    </button>
                    <button type="button" className="icon-btn" title="Edit" onClick={() => setEditing(memory.id)}>
                      <Icon name="pencil" size={14} />
                    </button>
                    <button type="button" className="icon-btn" title="Delete" onClick={() => remove(memory)}>
                      <Icon name="trash" size={14} />
                    </button>
                  </span>
                </>
              )}
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}
