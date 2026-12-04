'use strict';
// W3: the Draft Lab's Draft Night special. Once a rookie draft is on the Hub
// the control room offers it (never writes it on its own): the first round,
// the Hub's grades with steals and reaches, and the scouts' draft cards read
// back as the league graded them.
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');
const { createApp } = require('../server');
const { createTTS } = require('../lib/tts');
const { createStore } = require('../lib/store');
const { normalizeHubFeed } = require('../lib/ingest/hub');
const S = require('../lib/stories');
const D = require('../lib/draftlab');
const T = require('../lib/talk');
const { tmpDir, fixturePayloads } = require('./helpers');

const config = require('../config/draftlab.json');
const personas = T.talkPersonas(require('../config/personas.json'), config);
const quiet = { log() {}, warn() {}, error() {} };

const league = {
  seasonIndex: 8,
  teams: { 1: { id: 1, abbr: 'BAL', nickname: 'Ravens' }, 2: { id: 2, abbr: 'PIT', nickname: 'Steelers' }, 3: { id: 3, abbr: 'CLE', nickname: 'Browns' } },
  games: {},
};
const noCredit = () => ({ team: null });
const pick = (overall, team, player, position, extra = {}) => ({ overall, round: 1, pick: overall, team, player, position, ovr: 70 - overall, ...extra });
const rawDraft = {
  id: 40, kind: 'rookie', name: 'Season IX Rookie Draft', picks: 224, rounds: 7,
  firstRound: [pick(1, 'CLE', 'Jerry Hines', 'HB'), pick(2, 'PIT', 'J.D. Jennings', 'LT', { via: 'BAL' }), pick(3, 'BAL', 'Shonn Harris', 'CB')],
  steals: [pick(30, 'PIT', 'Late Gem', 'WR', { round: 2, ovr: 74 })],
  grades: { teams: [{ team: 'PIT', letter: 'A', picks: 8 }, { team: 'CLE', letter: 'B+', picks: 7 }], steals: [{ overall: 30, round: 2, team: 'PIT', player: 'Late Gem', position: 'WR', spots: 20 }], reaches: [] },
};
const prospectsAfter = { season: 10, name: 'Season X', total: 3, drafted: true, players: [
  { name: 'Jerry Hines', position: 'HB', projection: 'Top 5', drafted: { overall: 1, round: 1, pick: 1, team: 'CLE' } },
] };
const calls = [
  { persona: 'gid', text: 'Jerry Hines goes first overall', status: 'right', result: 'Jerry Hines went 1st overall (round 1, pick 1) to the Browns' },
  { persona: 'mara', text: 'Jennings lasts to round 2', status: 'wrong', result: 'J.D. Jennings went 2nd overall' },
  { persona: 'dez', text: 'still open', status: 'open' },
];

test('rundown: Draft Night walks the first round, the grades and the graded cards; the board is not on it', () => {
  const d = normalizeHubFeed({ draft: rawDraft }).draft;
  const stories = [
    ...S.draftStories(d, league, noCredit),
    { id: 'draftfeed:39:first', type: 'draft_pick', headline: 'An older draft', facts: {}, score: 60 },
    { id: 'prospects:10:board', type: 'prospect_watch', headline: 'The board', facts: {}, score: 38 },
  ].map((s, i) => ({ ...s, createdAt: `2026-12-0${9 - i}` }));
  const r = D.buildDraftLabRundown({ config, personas, league, stories: D.draftLabStories(stories), draftNight: d, draftCalls: calls, prospects: prospectsAfter, charBudget: 20000 });
  assert.equal(r.draftNight, 40);
  assert.equal(r.title, 'The Draft Lab: Draft Night, the Season IX Rookie Draft');
  assert.equal(r.prospect, null);
  assert.deepEqual(r.segments.map(s => s.kind), ['open_the_board', 'round_one', 'steals_and_reaches', 'the_receipts', 'first_job', 'press_row']);
  assert.ok(!r.storyIds.some(id => id.startsWith('draftfeed:39') || id.startsWith('prospects:')), r.storyIds.join());
  const receipts = r.segments.find(s => s.kind === 'the_receipts');
  assert.match(receipts.brief, /Gid said «Jerry Hines goes first overall»: RIGHT \(Jerry Hines went 1st overall/);
  assert.match(receipts.brief, /Mara said «Jennings lasts to round 2»: WRONG/);
  assert.doesNotMatch(receipts.brief, /still open/);
  assert.deepEqual(receipts.cast, ['ronnie', 'gid', 'mara']);
  assert.match(r.segments.find(s => s.kind === 'open_the_board').brief, /224 picks over 7 rounds/);

  // No graded cards: the segment is left out, the rest still airs.
  const bare = D.buildDraftLabRundown({ config, personas, league, stories: D.draftLabStories(stories), draftNight: d, charBudget: 20000 });
  assert.ok(!bare.segments.some(s => s.kind === 'the_receipts'));
  assert.ok(bare.segments.some(s => s.kind === 'round_one'));
});

async function boot(feed) {
  const dataDir = tmpDir();
  createStore(dataDir).writeJSON('settings.json', { talkWriter: 'template', hubFeedUrl: 'https://hub.test/feed' });
  const none = { available: () => false, model: 'none', write: async () => { throw new Error('no'); } };
  const page = { body: JSON.stringify(feed) };
  const fetchImpl = async url => ({ ok: url === 'https://hub.test/feed', status: url === 'https://hub.test/feed' ? 200 : 404, text: async () => page.body, json: async () => JSON.parse(page.body) });
  const ctx = createApp({
    dataDir, env: { ADMIN_PASSWORD: 'letmein', INGEST_KEY: 'k', NODE_ENV: 'test' },
    tts: createTTS({ provider: 'silent', cacheDir: tmpDir() }), claude: none, openai: none, debounceMs: 60 * 60 * 1000, logger: quiet, fetchImpl,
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
  return { ctx, req, page, close: async () => { server.close(); await ctx.close(); } };
}

test('control room: Draft Night is offered once a rookie draft is on the Hub, written on the click, offered once', async () => {
  const s = await boot({ announcements: [] });
  try {
    assert.equal((await s.ctx.hub.refresh()).ok, true);
    assert.equal((await s.req('GET', '/api/admin/status')).json.draftNight, null, 'no draft, no offer');
    assert.equal((await s.req('POST', '/api/admin/episodes', { type: 'draftlab', draftNight: true })).status, 400);

    s.page.body = JSON.stringify({ draft: rawDraft, prospects: prospectsAfter });
    assert.equal((await s.ctx.hub.refresh()).ok, true);
    await s.ctx.producer.idle();
    const offer = (await s.req('GET', '/api/admin/status')).json.draftNight;
    assert.deepEqual(offer, { id: 40, name: 'Season IX Rookie Draft', picks: 224, rounds: 7, graded: true });
    assert.ok(!s.ctx.producer.list().some(e => e.type === 'draftlab'), 'offered, not written');

    const made = await s.req('POST', '/api/admin/episodes', { type: 'draftlab', draftNight: true });
    assert.equal(made.status, 200, JSON.stringify(made.json));
    await s.ctx.producer.idle();
    const ep = (await s.req('GET', `/api/admin/episodes/${made.json.id}`)).json;
    assert.ok(ep.script, ep.error || 'script written');
    assert.equal(ep.rundown.draftNight, 40);
    assert.ok(ep.rundown.segments.some(x => x.kind === 'round_one'));
    const said = ep.script.segments.flatMap(x => x.lines.map(l => l.text)).join(' ');
    assert.match(said, /Jerry Hines/);
    assert.equal((await s.req('GET', '/api/admin/status')).json.draftNight, null, 'one special per draft');

    // A fantasy draft is not a Draft Night.
    s.page.body = JSON.stringify({ draft: { ...rawDraft, id: 41, kind: 'fantasy' } });
    await s.ctx.hub.refresh();
    assert.equal((await s.req('GET', '/api/admin/status')).json.draftNight, null);
  } finally { await s.close(); }
});
