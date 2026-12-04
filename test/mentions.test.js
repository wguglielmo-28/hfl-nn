'use strict';
// "You were mentioned" (/api/mentions): segments that cover a team, answer a
// member's question or grade a prediction, by the ids attached to them.
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');
const { createApp } = require('../server');
const { createTTS } = require('../lib/tts');
const { createStore } = require('../lib/store');
const { mentionsReport, segmentMentions } = require('../lib/mentions');
const { fixturePayloads, tmpDir } = require('./helpers');

const quiet = { log() {}, warn() {}, error() {} };
const TZ = 'America/New_York';
const league = { teams: { 1: { abbr: 'GB' }, 2: { abbr: 'CHI' }, 3: { abbr: 'AZ' } } };
const abbrOf = id => league.teams[id]?.abbr || '';

test('a segment mentions the teams of its stories, the questions it answers and the teams of graded calls', () => {
  const stories = { s1: { teams: [1, 2] }, s2: { teams: [3] }, s3: { teams: [] } };
  const m = segmentMentions({
    storyIds: ['s1', 's2', 's3', 'missing'],
    questionIds: ['nn12', 'nn12', 'bad id!'],
    receipts: [
      { id: 'p1', status: 'right', teams: ['GB', 'CHI'] },
      { id: 'p2', status: 'wrong' },                // old segment: teams from memory
      { id: 'p3', status: 'open', teams: ['GB'] },  // not graded: no mention
    ],
  }, stories, abbrOf, [{ id: 'p2', check: { kind: 'wins', team: 'AZ' } }]);
  assert.deepEqual(m.teams, ['ARI', 'CHI', 'GB'], 'AZ goes out as the Hub\'s ARI');
  assert.deepEqual(m.questions, ['nn12']);
  assert.deepEqual(m.predictions, [{ teams: ['GB', 'CHI'], status: 'right' }, { teams: ['ARI'], status: 'wrong' }]);
});

test('names in the script are never matched: no ids, no mention', () => {
  const m = segmentMentions({ storyIds: [], cards: [{ text: 'Packers win' }] }, {}, abbrOf, []);
  assert.deepEqual(m, { teams: [], questions: [], predictions: [] });
});

test('the report lists last week\'s mentioning segments, newest first, each starting at its own second', () => {
  const now = Date.parse('2026-12-04T15:00:00Z');
  const eps = [
    { id: 'old', publishedAt: '2026-11-20T12:00:00Z' },
    { id: 'a', channelShow: 'draftlab', publishedAt: '2026-12-03T18:00:00Z' },
    { id: 'b', publishedAt: '2026-12-04T12:00:00Z' },
  ];
  const full = {
    old: { rundown: { segments: [{ id: 'x', storyIds: ['s'] }] }, stories: { s: { teams: [1] } } },
    a: { rundown: { segments: [{ id: 'open', storyIds: [] }, { id: 'r1', storyIds: ['d'] }] }, stories: { d: { teams: [1] } } },
    b: { rundown: { segments: [{ id: 'q', questionIds: ['nn7'], storyIds: [] }] }, stories: {} },
  };
  const manifests = {
    old: { segments: [{ id: 'x', t0: 0 }] },
    a: { title: 'Draft Lab', segments: [{ id: 'open', t0: 0, title: 'Open' }, { id: 'r1', t0: 61.04, title: 'Round One' }] },
    b: { title: 'Blitz', segments: [{ id: 'q', t0: 12, title: 'Ask the Desk' }] },
  };
  const r = mentionsReport({ episodes: eps, episode: id => full[id], manifest: id => manifests[id], league, now, timeZone: TZ, showTitles: { draftlab: 'The Draft Lab' } });
  assert.deepEqual(r.items.map(i => `${i.episodeId}:${i.segment}`), ['b:1', 'a:2'], 'older than a week and mention-free segments drop off');
  const lab = r.items[1];
  assert.equal(lab.showTitle, 'The Draft Lab');
  assert.equal(lab.title, 'Round One');
  assert.equal(lab.t0, 61.1, 'rounded up so it never starts in the segment before');
  assert.equal(lab.url, '/watch/a?at=61.1');
  assert.deepEqual(lab.teams, ['GB']);
  assert.deepEqual(r.items[0].questions, ['nn7']);
});

test('/api/mentions serves published segments only', async () => {
  const dataDir = tmpDir();
  createStore(dataDir).writeJSON('settings.json', { weeklyShow: 'hflnn', approveWeekly: false });
  const ctx = createApp({
    dataDir, env: { ADMIN_PASSWORD: 'letmein', INGEST_KEY: 'k', NODE_ENV: 'test' },
    tts: createTTS({ provider: 'silent' }),
    claude: { available: () => false, model: 'none', write: async () => { throw new Error('no'); } },
    debounceMs: 60 * 60 * 1000, logger: quiet,
  });
  const server = http.createServer(ctx.app);
  await new Promise(r => server.listen(0, r));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    for (const p of fixturePayloads()) ctx.ingest.ingest(p);
    await ctx.ingest.flush();
    await ctx.producer.idle();
    const ep = ctx.producer.list()[0];
    assert.ok(ep, 'the export made an episode');
    let r = await (await fetch(`${base}/api/mentions`)).json();
    assert.equal(r.items.filter(i => i.episodeId === ep.id).length, 0, 'an unpublished episode mentions nobody');

    if (ctx.producer.get(ep.id).status !== 'published') await ctx.producer.publish(ep.id, { discord: false });
    await new Promise(res => setTimeout(res, 5));
    // The list is cached for a minute; a fresh app instance isn't needed, the
    // first call above cached an empty report, so look through a new server.
    const ctx2 = createApp({
      dataDir, env: { ADMIN_PASSWORD: 'letmein', INGEST_KEY: 'k', NODE_ENV: 'test' },
      tts: createTTS({ provider: 'silent' }),
      claude: { available: () => false, model: 'none', write: async () => { throw new Error('no'); } },
      debounceMs: 60 * 60 * 1000, logger: quiet,
    });
    const s2 = http.createServer(ctx2.app);
    await new Promise(res => s2.listen(0, res));
    try {
      r = await (await fetch(`http://127.0.0.1:${s2.address().port}/api/mentions`)).json();
      const mine = r.items.filter(i => i.episodeId === ep.id);
      assert.ok(mine.length > 0, 'the published weekly mentions the teams in its stories');
      for (const i of mine) {
        assert.ok(i.teams.length || i.questions.length || i.predictions.length);
        assert.ok(i.teams.every(a => /^[A-Z]{2,4}$/.test(a)), i.teams.join(','));
        assert.match(i.url, new RegExp(`^/watch/${ep.id}\\?at=\\d+(\\.\\d)?$`));
      }
    } finally { s2.close(); await ctx2.close(); }
  } finally { server.close(); await ctx.close(); }
});
