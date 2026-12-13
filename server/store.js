import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

export const TABLES = [
  'users',
  'sessions',
  'conversations',
  'messages',
  'memories',
  'images',
  'videos',
  'shares',
  'tokens',
  'errors',
];

export function createId(prefix) {
  return `${prefix}_${crypto.randomBytes(9).toString('hex')}`;
}

export function nowIso() {
  return new Date().toISOString();
}

function localStore(config) {
  fs.mkdirSync(config.dataDir, { recursive: true });
  const file = path.join(config.dataDir, 'nexuspro.json');
  let state = {};
  try {
    state = JSON.parse(fs.readFileSync(file, 'utf8')) || {};
  } catch {
    state = {};
  }
  for (const table of TABLES) if (!Array.isArray(state[table])) state[table] = [];

  const flush = () => {
    const tmp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(state));
    fs.renameSync(tmp, file);
  };
  flush();

  const rows = (table) => {
    if (!Array.isArray(state[table])) state[table] = [];
    return state[table];
  };

  return {
    kind: 'local-json',
    async health() {
      return true;
    },
    async all(table) {
      return rows(table).slice();
    },
    async find(table, predicate) {
      return rows(table).filter(predicate);
    },
    async findOne(table, predicate) {
      return rows(table).find(predicate) || null;
    },
    async get(table, id) {
      return rows(table).find((row) => row.id === id) || null;
    },
    async insert(table, row) {
      rows(table).push(row);
      flush();
      return row;
    },
    async update(table, id, patch) {
      const row = rows(table).find((r) => r.id === id);
      if (!row) return null;
      Object.assign(row, patch);
      flush();
      return row;
    },
    async remove(table, id) {
      const before = rows(table).length;
      state[table] = rows(table).filter((r) => r.id !== id);
      const changed = state[table].length !== before;
      if (changed) flush();
      return changed;
    },
    async removeWhere(table, predicate) {
      const before = rows(table).length;
      state[table] = rows(table).filter((r) => !predicate(r));
      const removed = before - state[table].length;
      if (removed) flush();
      return removed;
    },
  };
}

function supabaseStore(config) {
  const base = `${config.supabase.url}/rest/v1`;
  const key = config.supabase.serviceKey;
  const headers = {
    apikey: key,
    Authorization: `Bearer ${key}`,
    'Content-Type': 'application/json',
    Prefer: 'return=representation',
  };

  async function rest(pathAndQuery, init = {}) {
    const res = await fetch(`${base}${pathAndQuery}`, {
      ...init,
      headers: { ...headers, ...(init.headers || {}) },
      signal: AbortSignal.timeout(15000),
    });
    const text = await res.text();
    if (!res.ok) {
      throw new Error(`Supabase ${res.status}: ${text.slice(0, 300)}`);
    }
    return text ? JSON.parse(text) : null;
  }

  const q = (id) => `id=eq.${encodeURIComponent(id)}`;

  return {
    kind: 'supabase',
    async health() {
      try {
        await rest('/users?select=id&limit=1');
        return true;
      } catch (error) {
        console.warn('[store] supabase health check failed:', error.message);
        return false;
      }
    },
    async all(table) {
      return (await rest(`/${table}?select=*&limit=5000`)) || [];
    },
    async find(table, predicate) {
      return (await this.all(table)).filter(predicate);
    },
    async findOne(table, predicate) {
      return (await this.all(table)).find(predicate) || null;
    },
    async get(table, id) {
      const rows = await rest(`/${table}?select=*&${q(id)}&limit=1`);
      return (rows && rows[0]) || null;
    },
    async insert(table, row) {
      const rows = await rest(`/${table}`, { method: 'POST', body: JSON.stringify(row) });
      return (rows && rows[0]) || row;
    },
    async update(table, id, patch) {
      const rows = await rest(`/${table}?${q(id)}`, { method: 'PATCH', body: JSON.stringify(patch) });
      return (rows && rows[0]) || null;
    },
    async remove(table, id) {
      await rest(`/${table}?${q(id)}`, { method: 'DELETE', headers: { Prefer: 'return=minimal' } });
      return true;
    },
    async removeWhere(table, predicate) {
      const matches = await this.find(table, predicate);
      for (const row of matches) await this.remove(table, row.id);
      return matches.length;
    },
  };
}

export async function createStore(config) {
  if (config.supabase.url && config.supabase.serviceKey) {
    const remote = supabaseStore(config);
    if (await remote.health()) {
      console.log('[store] using Supabase Postgres');
      return remote;
    }
    console.warn('[store] falling back to local durable store');
  }
  console.log('[store] using local durable store at', config.dataDir);
  return localStore(config);
}
