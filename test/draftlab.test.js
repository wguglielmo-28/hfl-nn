'use strict';
// The Draft Lab (config/draftlab.json): a third cast, written on the
// commissioner's click from their notes and the draft stories on the wire,
// voiced with Kokoro, sharing the show memory with HFL-NN and the talk show.
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');
const { createApp } = require('../server');
const { createTTS } = require('../lib/tts');
const { createStore } = require('../lib/store');
const D = require('../lib/draftlab');
const T = require('../lib/talk');
const { tmpDir, fixturePayloads } = require('./helpers');

const quiet = { log() {}, warn() {}, error() {} };
const config = require('../config/draftlab.json');
const basePersonas = require('../config/personas.json');

async function boot() {
  const dataDir = tmpDir();
  createStore(dataDir).writeJSON('settings.json', { talkWriter: 'template' });
  const none = { available: () => false, model: 'none', write: async () => { throw new Error('no'); } };
  const ctx = createApp({
    dataDir, env: { ADMIN_PASSWORD: 'letmein', INGEST_KEY: 'k', NODE_ENV: 'test' },
    tts: createTTS({ provider: 'silent', cacheDir: tmpDir() }), claude: none, openai: none, debounceMs: 60 * 60 * 1000, logger: quiet,
  });
  const server = http.createServer(ctx.app);
  await new Promise(r => server.listen(0, r));
  const port = server.address().port;
  let cookie = '';
  async function req(method, path, body) {
    const res = await fetch(`http://127.0.0.1:${port}${path}`, {
      method, headers: { 'X-HFLNN': '1', ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}), ...(cookie ? { Cookie: cookie } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const set = res.headers.get('set-cookie');
    if (set) cookie = set.split(';')[0];
    return { status: res.status, json: await res.json().catch(() => null) };
  }
  await req('POST', '/api/login', { password: 'letmein' });
  for (const p of fixturePayloads()) ctx.ingest.ingest(p);
  await ctx.ingest.flush();
  await ctx.producer.idle();
  return { ctx, req, close: async () => { server.close(); await ctx.close(); } };
}

test('config: five anchors with Kokoro voices, ids that clash with no other cast, every rundown kind defined', () => {
  const talk = require('../config/talk.json');
  const ids = config.anchors.map(a => a.id);
  assert.deepEqual(ids, ['ronnie', 'mara', 'dez', 'nora', 'gid']);
  const others = new Set([...basePersonas.anchors, ...talk.anchors].map(a => a.id));
  assert.ok(ids.every(id => !others.has(id)));
  assert.ok(config.anchors.every(a => /^(af|am|bf|bm)_/.test(a.voice)));
  for (const k of [...config.rundown, ...config.priority]) assert.ok(config.segments[k], k);
  for (const s of Object.values(config.segments)) assert.ok(s.cast.every(id => ids.includes(id)));
});

test('rundown: notes set the board; nothing on the board and no draft stories leaves nothing to write', () => {
  const personas = T.talkPersonas(basePersonas, config);
  assert.equal(personas.series, 'draftlab');
  const empty = D.buildDraftLabRundown({ config, personas, league: null });
  assert.deepEqual(empty.segments.map(s => s.kind), ['press_row'], 'only the sign-off without a topic');
  const r = D.buildDraftLabRundown({ config, personas, league: null, notes: 'Miami tight end Frank Hayes: projected Day 3.' });
  assert.equal(r.type, 'draftlab');
  assert.deepEqual(r.segments.map(s => s.kind), ['open_the_board', 'split_card', 'the_receipt', 'press_row']);
  assert.match(r.segments[0].brief, /Frank Hayes/);
  assert.match(r.title, /^The Draft Lab: Miami tight end Frank Hayes/);
  // Open the File pulls the oldest open receipt and marks it for calling out.
  const withFile = D.buildDraftLabRundown({ config, personas, league: null, notes: 'x', receipts: [{ id: 'ep:1', persona: 'gid', text: 'Hayes goes late third', date: 'December 1' }], charBudget: 20000 });
  const file = withFile.segments.find(s => s.kind === 'open_the_file');
  assert.ok(file);
  assert.match(file.brief, /Gid's call from December 1/);
  assert.deepEqual(withFile.receipts, ['ep:1']);
});

test('draft stories: draft picks, rookie classes and pick trades, nothing else', () => {
  const s = (id, type, facts = {}) => ({ id, type, facts, createdAt: `2026-12-0${id.length}T00:00:00Z`, score: 40 });
  const got = D.draftLabStories([s('a', 'draft_pick'), s('bb', 'game'), s('ccc', 'trade', { BUF: ['2027 Round 2 pick'] }), s('dddd', 'trade', { BUF: ['Josh Allen'] }), s('eeeee', 'rookies'), { ...s('ff', 'draft_round'), excluded: true }]);
  assert.deepEqual(got.map(x => x.id).sort(), ['a', 'ccc', 'eeeee']);
});

test('episode: written from the notes, voiced, published with its own brand, on /shows and /anchors, predictions in the shared memory', async () => {
  const s = await boot();
  try {
    assert.equal((await s.req('POST', '/api/admin/episodes', { type: 'draftlab', notes: '' })).status, 400, 'nothing on the board');
    const made = await s.req('POST', '/api/admin/episodes', { type: 'draftlab', notes: 'Miami tight end Frank Hayes: projected Day 3. Would you spend a late second on him?' });
    assert.equal(made.status, 200, JSON.stringify(made.json));
    await s.ctx.producer.idle();
    let ep = (await s.req('GET', `/api/admin/episodes/${made.json.id}`)).json;
    assert.equal(ep.type, 'draftlab');
    assert.ok(ep.script, ep.error || 'script written');
    const speakers = new Set(ep.script.segments.flatMap(x => x.lines.map(l => l.speaker)));
    assert.ok([...speakers].every(id => ['ronnie', 'mara', 'dez', 'nora', 'gid'].includes(id)), [...speakers].join());

    assert.equal((await s.req('POST', `/api/admin/episodes/${ep.id}/voice`, {})).status, 200);
    await s.ctx.producer.idle();
    ep = (await s.req('GET', `/api/admin/episodes/${ep.id}`)).json;
    assert.ok(ep.audio, ep.error || 'voiced');
    assert.notEqual(ep.audio.provider, 'elevenlabs');
    const pub = await s.req('POST', `/api/admin/episodes/${ep.id}/publish`, { discord: true });
    assert.equal(pub.status, 200, JSON.stringify(pub.json));
    assert.ok(!pub.json.discordPostedAt);

    const m = (await s.req('GET', `/api/episodes/${ep.id}`)).json;
    assert.equal(m.brand.name, 'The Draft Lab');
    assert.equal(m.bugLabel, 'DRAFT LAB');
    assert.deepEqual(m.lineup.map(a => a.id), ['ronnie', 'mara', 'dez', 'nora', 'gid']);

    const shows = (await s.req('GET', '/api/shows')).json;
    const lab = shows.shows.find(x => x.id === 'draftlab');
    assert.ok(lab);
    assert.deepEqual(lab.cast, ['ronnie', 'mara', 'dez', 'nora', 'gid']);
    const anchors = (await s.req('GET', '/api/anchors')).json;
    assert.ok(anchors.groups.some(g => g.id === 'draftlab' && g.anchors.length === 5));

    const memory = (await s.req('GET', '/api/admin/memory')).json;
    assert.ok(memory.predictions.some(p => p.persona === 'gid' && p.episodeId === ep.id), 'the receipt is on the record');
  } finally {
    await s.close();
  }
});
