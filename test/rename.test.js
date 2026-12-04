'use strict';
// Renaming an episode: the new title reaches the public manifest and the
// episode list (the channel, its guide and the Hub read those).
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');
const { createApp } = require('../server');
const { createTTS } = require('../lib/tts');
const { tmpDir } = require('./helpers');

const quiet = { log() {}, warn() {}, error() {} };
const MP3 = Buffer.concat([Buffer.from([0xff, 0xfb, 0x90, 0x64]), Buffer.alloc(400, 1)]);
const manifest = {
  id: 'x', type: 'custom', phase: 'regular', title: 'The Wire: Test', duration: 12.5, audio: 'audio.mp3?v=1',
  segments: [{ id: 's1', kind: 'cold_open', t0: 0, t1: 12, title: 'Open', cards: [] }],
  lines: [{ seg: 's1', i: 0, t0: 1, t1: 5, speaker: 'hal', text: 'Welcome.', emotion: 'happy' }],
  mouth: { fps: 30, data: '0123'.repeat(90) },
};

test('rename: a published episode takes its new title everywhere', async () => {
  const ctx = createApp({
    dataDir: tmpDir(), env: { ADMIN_PASSWORD: 'letmein', NODE_ENV: 'test' }, tts: createTTS({ provider: 'silent' }), logger: quiet,
    claude: { available: () => false, model: 'none', write: async () => { throw new Error('no'); } }, debounceMs: 1e9,
  });
  const server = http.createServer(ctx.app);
  await new Promise(r => server.listen(0, r));
  const base = `http://127.0.0.1:${server.address().port}`;
  let cookie = '';
  const req = async (method, path, body) => {
    const res = await fetch(base + path, {
      method, headers: { 'X-HFLNN': '1', ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}), ...(cookie ? { Cookie: cookie } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const set = res.headers.get('set-cookie');
    if (set) cookie = set.split(';')[0];
    return { status: res.status, json: await res.json().catch(() => null) };
  };
  try {
    assert.equal((await req('PUT', '/api/admin/episodes/nope/title', { title: 'x' })).status, 401);
    await req('POST', '/api/login', { password: 'letmein' });
    const ep = (await req('POST', '/api/admin/episodes/import', { manifest, audio: MP3.toString('base64'), title: 'The Wire: Dallas Wins (ElevenLabs test)' })).json;
    await req('POST', `/api/admin/episodes/${ep.id}/publish`, { discord: false });

    assert.equal((await req('PUT', `/api/admin/episodes/${ep.id}/title`, { title: '   ' })).status, 400);
    const r = await req('PUT', `/api/admin/episodes/${ep.id}/title`, { title: '  The Wire:   Dallas Wins ' });
    assert.equal(r.status, 200, JSON.stringify(r.json));
    assert.equal(r.json.title, 'The Wire: Dallas Wins');
    assert.equal(r.json.status, 'published');

    assert.equal((await req('GET', `/api/episodes/${ep.id}`)).json.title, 'The Wire: Dallas Wins');
    const list = (await req('GET', '/api/episodes')).json;
    const row = (list.episodes || list).find(e => e.id === ep.id);
    assert.equal(row.title, 'The Wire: Dallas Wins');
  } finally {
    server.close();
    await ctx.close();
  }
});
