/**
 * NexusPro end-to-end regression test.
 *
 * Runs the real Express app on an ephemeral port against a temporary data
 * directory with DEV_MOCK_PROVIDERS enabled, so the whole request/response
 * surface (auth, chat streaming, memory, media, research, sharing,
 * diagnostics) is exercised deterministically and without network access.
 *
 * Usage: npm test
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nexuspro-test-'));
process.env.DATA_DIR = dataDir;
process.env.DEV_MOCK_PROVIDERS = 'true';
process.env.NODE_ENV = 'test';

const { createApp } = await import('../server/index.js');

let passed = 0;
const failures = [];

async function check(name, fn) {
  try {
    await fn();
    passed += 1;
    console.log(`  ok   ${name}`);
  } catch (error) {
    failures.push({ name, error });
    console.error(`  FAIL ${name}\n       ${error.message}`);
  }
}

const { app } = await createApp();
// Bind like the production server (0.0.0.0) so container/proxy preflight checks
// see a consistent listener; the ephemeral port keeps the test isolated.
const server = app.listen(0, '0.0.0.0');
await new Promise((resolve) => server.once('listening', resolve));
const base = `http://127.0.0.1:${server.address().port}`;

let cookie = '';

async function call(pathname, { method = 'GET', body, useCookie = true, headers = {} } = {}) {
  const res = await fetch(`${base}/api${pathname}`, {
    method,
    headers: {
      ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
      ...(useCookie && cookie ? { Cookie: cookie } : {}),
      ...headers,
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const setCookie = res.headers.get('set-cookie');
  if (setCookie) cookie = setCookie.split(';')[0];
  const text = await res.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    json = null;
  }
  return { res, status: res.status, json, text };
}

function parseSse(text) {
  const events = [];
  for (const block of text.split('\n\n')) {
    for (const line of block.split('\n')) {
      const trimmed = line.trim();
      if (!trimmed.startsWith('data:')) continue;
      try {
        events.push(JSON.parse(trimmed.slice(5).trim()));
      } catch {
        /* ignore keep-alive fragments */
      }
    }
  }
  return events;
}

try {
  console.log('NexusPro regression test (mock providers, temp data dir)');

  await check('health endpoint reports provider wiring', async () => {
    const { status, json } = await call('/health', { useCookie: false });
    assert.equal(status, 200);
    assert.equal(json.status, 'ok');
    assert.equal(json.store, 'local-json');
  });

  await check('unauthenticated conversation list is rejected', async () => {
    const { status } = await call('/conversations', { useCookie: false });
    assert.equal(status, 401);
  });

  await check('signup creates an isolated account session', async () => {
    const { status, json } = await call('/auth/signup', {
      method: 'POST',
      body: { email: 'tester@example.com', password: 'correct-horse-battery', displayName: 'Tester' },
      useCookie: false,
    });
    assert.equal(status, 201);
    assert.equal(json.user.email, 'tester@example.com');
    assert.equal(json.user.displayName, 'Tester');
    assert.ok(cookie.startsWith('np_session='), 'session cookie should be set');
    assert.equal(json.user.password_hash, undefined);
  });

  await check('session identifies the signed-in user', async () => {
    const { status, json } = await call('/auth/me');
    assert.equal(status, 200);
    assert.equal(json.user.email, 'tester@example.com');
  });

  let conversationId = '';
  let shareId = '';

  await check('chat streams an answer and persists the conversation', async () => {
    const { status, text } = await call('/chat/stream', {
      method: 'POST',
      body: { message: 'Explain how streaming works.', mode: 'chat' },
    });
    assert.equal(status, 200);
    const events = parseSse(text);
    const deltas = events.filter((e) => e.type === 'delta').map((e) => e.text).join('');
    assert.match(deltas, /mock answer/i, 'assistant text should stream to the client');
    const done = events.find((e) => e.type === 'done');
    assert.ok(done?.conversation?.id, 'stream should finish with a conversation id');
    conversationId = done.conversation.id;

    const list = await call('/conversations');
    assert.equal(list.status, 200);
    assert.equal(list.json.conversations.length, 1);
    assert.equal(list.json.conversations[0].id, conversationId);

    const detail = await call(`/conversations/${conversationId}`);
    assert.equal(detail.status, 200);
    const roles = detail.json.messages.map((m) => m.role);
    assert.deepEqual(roles, ['user', 'assistant']);
    assert.match(detail.json.messages[1].content, /mock answer/i);
  });

  await check('conversation can be renamed and searched', async () => {
    const patch = await call(`/conversations/${conversationId}`, {
      method: 'PATCH',
      body: { title: 'Streaming explained' },
    });
    assert.equal(patch.status, 200);
    const search = await call('/conversations?q=Streaming');
    assert.equal(search.status, 200);
    assert.equal(search.json.conversations[0].title, 'Streaming explained');
  });

  await check('memory can be created, updated and listed', async () => {
    const created = await call('/memories', {
      method: 'POST',
      body: { content: 'Prefers concise answers.' },
    });
    assert.equal(created.status, 201);
    const memoryId = created.json.memory.id;
    const updated = await call(`/memories/${memoryId}`, {
      method: 'PATCH',
      body: { content: 'Prefers concise answers with code samples.' },
    });
    assert.equal(updated.status, 200);
    const list = await call('/memories');
    assert.equal(list.json.memories.length, 1);
    assert.match(list.json.memories[0].content, /code samples/);
  });

  await check('image generation enforces the daily allowance and stores the image', async () => {
    const options = await call('/images/options');
    assert.equal(options.status, 200);
    assert.ok(options.json.styles.some((s) => s.id === 'photo'));

    const gen = await call('/images/generate', {
      method: 'POST',
      body: { prompt: 'A neon skyline at night', style: 'cinematic', aspect: '16:9' },
    });
    assert.equal(gen.status, 201);
    assert.match(gen.json.image.dataUrl, /^data:image\//);
    assert.match(gen.json.image.prompt, /neon skyline/i);
    assert.equal(gen.json.usage.images.limit, 6);
    assert.equal(gen.json.usage.images.used, 1);

    const list = await call('/images');
    assert.equal(list.json.images.length, 1);

    const removed = await call(`/images/${gen.json.image.id}`, { method: 'DELETE' });
    assert.equal(removed.status, 200);
    const after = await call('/images');
    assert.equal(after.json.images.length, 0);
  });

  await check('video job is accepted, tracked and completes with a provider URL', async () => {
    const created = await call('/videos', {
      method: 'POST',
      body: { prompt: 'Waves rolling over a beach at sunrise', durationSeconds: 5, aspect: '16:9' },
    });
    assert.equal(created.status, 202);
    assert.equal(created.json.video.status, 'processing');
    assert.equal(created.json.usage.video.secondsUsed, 5);

    const polled = await call(`/videos/${created.json.video.id}`);
    assert.equal(polled.status, 200);
    assert.equal(polled.json.video.status, 'completed');
    assert.ok(polled.json.video.videoUrl, 'completed video should carry a URL');

    const tooLong = await call('/videos', {
      method: 'POST',
      body: { prompt: 'Too long', durationSeconds: 45 },
    });
    assert.equal(tooLong.status, 400);
  });

  await check('live research returns sources with clickable links', async () => {
    const { status, json } = await call('/research', {
      method: 'POST',
      body: { query: 'latest AI development' },
    });
    assert.equal(status, 200);
    assert.match(json.answer, /mock answer/i);
    assert.equal(json.sources.length, 1);
    assert.equal(json.sources[0].url, 'https://example.com/mock-source');
  });

  await check('voice transcription and speech synthesis respond', async () => {
    const voices = await call('/voice/voices');
    assert.equal(voices.status, 200);
    assert.ok(voices.json.voices.length > 0);

    const stt = await call('/voice/transcribe', {
      method: 'POST',
      body: { audio: `data:audio/webm;base64,${Buffer.from('fake-audio').toString('base64')}` },
    });
    assert.equal(stt.status, 200);
    assert.match(stt.json.text, /latest development/i);

    const tts = await call('/voice/speak', { method: 'POST', body: { text: 'Hello from NexusPro' } });
    assert.equal(tts.status, 200);
    assert.match(tts.json.audio, /^data:audio\//);
  });

  await check('sharing exposes a read-only public conversation', async () => {
    const shared = await call(`/conversations/${conversationId}/share`, { method: 'POST' });
    assert.equal(shared.status, 201);
    shareId = shared.json.shareId;
    assert.ok(shareId);

    const pub = await call(`/share/${shareId}`, { useCookie: false });
    assert.equal(pub.status, 200);
    assert.equal(pub.json.messages.length, 2);
    assert.ok(pub.json.conversation.title);

    const revoked = await call(`/conversations/${conversationId}/share`, { method: 'DELETE' });
    assert.equal(revoked.status, 200);
    const gone = await call(`/share/${shareId}`, { useCookie: false });
    assert.equal(gone.status, 404);
  });

  await check('usage summary reflects message and image consumption', async () => {
    const { status, json } = await call('/usage');
    assert.equal(status, 200);
    assert.equal(json.usage.messages.limit, 400);
    assert.ok(json.usage.messages.used >= 1);
    assert.equal(json.usage.video.secondsLimit, 240);
  });

  await check('diagnostics reports each subsystem', async () => {
    const { status, json } = await call('/diagnostics');
    assert.equal(status, 200);
    const features = json.items.map((c) => c.feature);
    assert.ok(features.some((f) => /AI chat/i.test(f)));
    assert.ok(features.some((f) => /Database/i.test(f)));
    const chat = json.items.find((c) => /AI chat/i.test(c.feature));
    assert.equal(chat.status, 'ok');
  });

  await check('profile preferences persist', async () => {
    const patch = await call('/auth/profile', {
      method: 'PATCH',
      body: { displayName: 'Nexus Tester', settings: { theme: 'light', speakReplies: false } },
    });
    assert.equal(patch.status, 200);
    assert.equal(patch.json.user.displayName, 'Nexus Tester');
    assert.equal(patch.json.user.settings.theme, 'light');
    assert.equal(patch.json.user.settings.speakReplies, false);
  });

  await check('another account cannot read the first account data', async () => {
    const firstCookie = cookie;
    await call('/auth/signup', {
      method: 'POST',
      body: { email: 'intruder@example.com', password: 'another-long-password' },
      useCookie: false,
    });
    const list = await call('/conversations');
    assert.equal(list.status, 200);
    assert.equal(list.json.conversations.length, 0);
    const stolen = await call(`/conversations/${conversationId}`);
    assert.equal(stolen.status, 404);
    const stolenShare = await call(`/conversations/${conversationId}/share`, { method: 'POST' });
    assert.equal(stolenShare.status, 404);
    cookie = firstCookie;
  });

  await check('account deletion removes the account and session', async () => {
    const del = await call('/auth/account', {
      method: 'DELETE',
      body: { confirm: 'DELETE' },
    });
    assert.equal(del.status, 200);
    const me = await call('/auth/me');
    assert.equal(me.json.user, null);
  });
} finally {
  await new Promise((resolve) => server.close(resolve));
  fs.rmSync(dataDir, { recursive: true, force: true });
}

console.log(`\n${passed} passed, ${failures.length} failed`);
if (failures.length) {
  process.exitCode = 1;
}
