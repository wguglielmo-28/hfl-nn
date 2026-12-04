'use strict';
// W3: the Draft Lab cuts in live while a draft runs on the HFL Draft
// Simulator. The simulator posts each pick to <ingest URL>/draft-pick
// (lib/ingest/draftLive.js); the scheduler cuts in on the first pick, then
// every few picks in the early rounds, and once after the last pick.
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');
const { createApp } = require('../server');
const { createTTS } = require('../lib/tts');
const { createStore } = require('../lib/store');
const { createDraftLive } = require('../lib/ingest/draftLive');
const D = require('../lib/draftlab');
const T = require('../lib/talk');
const { tmpDir, fixturePayloads } = require('./helpers');

const config = require('../config/draftlab.json');
const personas = T.talkPersonas(require('../config/personas.json'), config);
const quiet = { log() {}, warn() {}, error() {} };
const draft = { id: 'd-1', name: 'Season IX Rookie Draft', kind: 'rookie', rounds: 7, totalPicks: 224 };
const pick = (overall, team, player, extra = {}) => ({ overall, round: Math.ceil(overall / 32), pick: ((overall - 1) % 32) + 1, team, player, position: 'HB', ovr: 72, ...extra });

test('ingest: picks are kept in order, a re-sent pick replaces the old one, a new draft starts over, a quiet one goes stale', () => {
  let t = Date.parse('2027-04-01T20:00:00Z');
  const live = createDraftLive({ store: createStore(tmpDir()), now: () => t });
  assert.throws(() => live.accept({ pick: pick(1, 'X', 'Y') }), /draft.id/);
  assert.throws(() => live.accept({ draft, pick: { overall: 1 } }), /pick needs/);
  live.accept({ draft, pick: pick(2, 'Pittsburgh Steelers', 'Bo') });
  live.accept({ draft, pick: pick(1, 'Cleveland Browns', 'Al'), next: { overall: 2, round: 1, pick: 2, team: 'Pittsburgh Steelers' } });
  live.accept({ draft, pick: pick(1, 'Cleveland Browns', 'Al Fixed') });
  assert.deepEqual(live.current().picks.map(p => p.player), ['Al Fixed', 'Bo']);
  live.accept({ draft: { ...draft, id: 'd-2' }, pick: pick(1, 'Cleveland Browns', 'New') });
  assert.equal(live.current().picks.length, 1);
  t += 7 * 3600e3;
  assert.equal(live.current(), null);
});

test('rundown: the picks with team, board line and open cards; two scouts a cut-in, taking turns', () => {
  const league = { teams: { 1: { id: 1, abbr: 'CLE', nickname: 'Browns' }, 2: { id: 2, abbr: 'PIT', nickname: 'Steelers' } } };
  const prospects = { season: 10, name: 'Season X', players: [{ name: 'Jerry Hines', position: 'HB', projection: 'Top 5', archetype: 'Elusive Back' }] };
  const live = { draft, picks: [pick(1, 'Cleveland Browns', 'Jerry Hines')], next: { overall: 2, team: 'Pittsburgh Steelers' }, done: false };
  const openCalls = [{ persona: 'gid', text: 'Hines goes first', check: { kind: 'draft', player: 'Jerry Hines', top: 1 } }, { persona: 'nora', text: 'other', check: { kind: 'draft', player: 'Someone Else', round: 2 } }];
  const r = D.buildDraftLiveRundown({ config, personas, league, live, picks: live.picks, prospects, openCalls, cutInNumber: 1 });
  assert.deepEqual(r.segments.map(s => s.kind), ['on_the_clock', 'back_to_the_board']);
  const clock = r.segments[0];
  assert.match(clock.brief, /Pick 1 \(round 1, pick 1\): the Browns take Jerry Hines, HB, 72 OVR\. Board: projected Top 5, Elusive Back/);
  assert.match(clock.brief, /Gid: «Hines goes first»/);
  assert.doesNotMatch(clock.brief, /other/);
  assert.match(clock.brief, /On the clock now: the Steelers, pick 2/);
  assert.deepEqual(clock.cast, ['ronnie', 'mara', 'dez', 'gid']);
  assert.equal(r.live.through, 1);
  const next = D.buildDraftLiveRundown({ config, personas, league, live, picks: live.picks, cutInNumber: 2 });
  assert.deepEqual(next.segments[0].cast, ['ronnie', 'nora', 'gid']);
  const fin = D.buildDraftLiveRundown({ config, personas, league, live: { ...live, done: true }, picks: live.picks, final: true });
  assert.match(fin.segments[0].brief, /that's the draft/);
  assert.match(fin.segments[1].brief, /Draft Night special/);
  assert.equal(D.teamForName('Arizona Cardinals', { teams: { 9: { id: 9, abbr: 'ARI', nickname: 'Cardinals' } } }).abbr, 'ARI');
});

async function boot(settings = {}) {
  const dataDir = tmpDir();
  createStore(dataDir).writeJSON('settings.json', { talkWriter: 'template', channelWriter: 'template', channelAuto: true, ...settings });
  const none = { available: () => false, model: 'none', write: async () => { throw new Error('no'); } };
  const clock = { t: Date.parse('2027-04-01T20:00:00Z') };
  const ctx = createApp({
    dataDir, env: { ADMIN_PASSWORD: 'letmein', INGEST_KEY: 'k', NODE_ENV: 'test' }, now: () => clock.t,
    tts: createTTS({ provider: 'silent', cacheDir: tmpDir() }), claude: none, openai: none, debounceMs: 60 * 60 * 1000, logger: quiet,
  });
  const server = http.createServer(ctx.app);
  await new Promise(r => server.listen(0, r));
  const port = server.address().port;
  const post = async (path, body) => {
    const res = await fetch(`http://127.0.0.1:${port}${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    return { status: res.status, json: await res.json().catch(() => null) };
  };
  for (const p of fixturePayloads()) ctx.ingest.ingest(p);
  await ctx.ingest.flush();
  await ctx.producer.idle();
  const cutIns = () => ctx.producer.list().filter(e => e.channelShow === 'draftlive');
  return { ctx, post, clock, cutIns, close: async () => { server.close(); await ctx.close(); } };
}

const settle = async s => { await new Promise(r => setImmediate(r)); await s.ctx.producer.idle(); await s.ctx.producer.idle(); };

test('channel: first pick cuts in at once, then every 6 early picks after the cooldown, once more at the end', async () => {
  const s = await boot();
  try {
    assert.equal((await s.post('/ingest/wrong/draft-pick', { draft, pick: pick(1, 'Baltimore Ravens', 'Al') })).status, 404);
    assert.equal((await s.post('/ingest/k/draft-pick', { draft, pick: { overall: 1 } })).status, 400);

    const r = await s.post('/ingest/k/draft-pick', { draft, pick: pick(1, 'Baltimore Ravens', 'Al One'), next: { overall: 2, round: 1, pick: 2, team: 'Pittsburgh Steelers' } });
    assert.equal(r.status, 200, JSON.stringify(r.json));
    await settle(s);
    let made = s.cutIns();
    assert.equal(made.length, 1, 'the first pick cuts in');
    const ep = s.ctx.producer.get(made[0].id);
    assert.equal(ep.status, 'published', ep.error || ep.status);
    assert.equal(ep.type, 'draftlab');
    assert.match(ep.script.segments.flatMap(x => x.lines.map(l => l.text)).join(' '), /Al One/);

    // Six more picks inside the cooldown: nothing yet.
    for (let n = 2; n <= 7; n++) await s.post('/ingest/k/draft-pick', { draft, pick: pick(n, 'Cleveland Browns', `Player ${n}`) });
    await settle(s);
    assert.equal(s.cutIns().length, 1, 'cooldown');
    s.clock.t += 9 * 60000;
    s.ctx.scheduler.tick();
    await settle(s);
    made = s.cutIns();
    assert.equal(made.length, 2, 'six picks and the cooldown passed');
    assert.equal(s.ctx.producer.get(made[0].id).rundown.live.through, 7);

    // Later rounds are quiet; the last pick closes the draft.
    s.clock.t += 9 * 60000;
    for (let n = 100; n <= 106; n++) await s.post('/ingest/k/draft-pick', { draft, pick: pick(n, 'Cleveland Browns', `Late ${n}`) });
    await settle(s);
    assert.equal(s.cutIns().length, 2, 'round 4 does not cut in');
    await s.post('/ingest/k/draft-pick', { draft, pick: pick(107, 'Cleveland Browns', 'Mr. Irrelevant'), done: true });
    await settle(s);
    made = s.cutIns();
    assert.equal(made.length, 3);
    assert.equal(s.ctx.producer.get(made[0].id).rundown.live.final, true);
    s.clock.t += 60 * 60000;
    s.ctx.scheduler.tick();
    await settle(s);
    assert.equal(s.cutIns().length, 3, 'nothing after the closing cut-in');
    assert.equal(s.ctx.scheduler.status().draftLive.made, 3);
  } finally { await s.close(); }
});

test('channel: switched off in Settings, or daily shows off, no cut-ins', async () => {
  for (const settings of [{ draftCutIns: false }, { channelAuto: false }]) {
    const s = await boot(settings);
    try {
      await s.post('/ingest/k/draft-pick', { draft, pick: pick(1, 'Baltimore Ravens', 'Al One') });
      await settle(s);
      assert.equal(s.cutIns().length, 0, JSON.stringify(settings));
    } finally { await s.close(); }
  }
});
