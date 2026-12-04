// Release P: play-along storylines from the Hub's pick'em (feed `pickem`).
// The members' split on a game exists only once it is locked; members are
// named by HFL coach name only. The desk's own game calls are set against
// the members' pick'em record.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');
const { createApp } = require('../server');
const { createTTS } = require('../lib/tts');
const { createStore } = require('../lib/store');
const { normalizeHubFeed } = require('../lib/ingest/hub');
const { creditFor } = require('../lib/coaches');
const S = require('../lib/stories');
const { fixturePayloads, tmpDir } = require('./helpers');

const quiet = { log() {}, warn() {}, error() {} };
const cur = {
  seasonIndex: 8,
  teams: {
    1: { id: 1, abbr: 'GB', nickname: 'Packers' }, 2: { id: 2, abbr: 'HOU', nickname: 'Texans' },
    3: { id: 3, abbr: 'NE', nickname: 'Patriots' }, 4: { id: 4, abbr: 'DAL', nickname: 'Cowboys' },
    5: { id: 5, abbr: 'DET', nickname: 'Lions' }, 6: { id: 6, abbr: 'ARI', nickname: 'Cardinals' },
  },
};
const game = (away, home, extra = {}) => ({ away, home, gotw: false, locked: false, final: false, awayScore: null, homeScore: null, winner: null, picks: null, ...extra });
const PK = {
  season: 9, week: 14,
  games: [
    game('HOU', 'GB', { locked: true, picks: { away: 5, home: 2 } }),          // 71% on the 7.5-point dog
    game('DAL', 'NE', { locked: true, picks: { away: 1, home: 7 } }),          // 88% on the Patriots
    game('AZ', 'DET', { picks: { away: 9, home: 0 } }),                        // not locked: never counted
  ],
  lastWeek: 13,
  lastWeekGames: [
    game('NE', 'DAL', { locked: true, final: true, awayScore: 20, homeScore: 24, winner: 'DAL', picks: { away: 6, home: 2 } }),
    game('GB', 'DET', { locked: true, final: true, awayScore: 30, homeScore: 10, winner: 'GB', picks: { away: 5, home: 3 } }),
  ],
  standings: [{ team: 'DAL', correct: 120, graded: 180, streak: 4 }, { team: 'GB', correct: 100, graded: 180, streak: 0 }],
  weekLeaders: [{ team: 'GB', correct: 14, graded: 16 }, { team: 'DET', correct: 14, graded: 16 }, { team: 'DAL', correct: 12, graded: 16 }],
  gotwVote: { week: 13, away: 'NE', home: 'DAL', votes: { away: 6, home: 3 }, final: true, winner: 'DAL' },
  beatJenna: { jenna: { correct: 110, wrong: 70 }, leaders: [{ team: 'DAL', correct: 120, wrong: 60, beatJenna: 7 }] },
};
const SB = { week: 14, lastWeek: 13, lines: [{ away: 'HOU', home: 'GB', favorite: 'GB', spread: 7.5, total: 47.5, favoriteWinPct: 74 }, { away: 'DAL', home: 'NE', favorite: 'NE', spread: 3, total: 44, favoriteWinPct: 60 }], upsets: [], bigWins: [], leaders: [] };

test('ingest: a split only on a locked game; AZ is kept as sent; junk rows drop', () => {
  assert.equal(normalizeHubFeed({}).pickem, null);
  const pk = normalizeHubFeed({ pickem: { ...PK, standings: [...PK.standings, { team: '', graded: 3 }], gotwVote: { week: 13 } } }).pickem;
  assert.deepEqual(pk.games.map(g => g.picks), [{ away: 5, home: 2 }, { away: 1, home: 7 }, null]);
  assert.equal(pk.standings.length, 2);
  assert.equal(pk.gotwVote, null, 'a vote without teams is dropped');
  assert.equal(pk.beatJenna.leaders[0].beatJenna, 7);
});

test('stories: upset watch, the lock, the crowd upset, the leaders and the GOTW vote, by coach name', () => {
  const got = Object.fromEntries(S.pickemStories(PK, SB, cur, creditFor).map(s => [s.type, s]));
  assert.deepEqual(Object.keys(got).sort(), ['crowd_upset', 'gotw_vote', 'lock_of_the_week', 'pickem_leaders', 'upset_watch']);
  assert.equal(got.upset_watch.headline, "5 of 7 pick'em players take the Texans over the Packers, 7.5-point favorites");
  assert.equal(got.upset_watch.id, 'upsetwatch:9-14-HOU-GB');
  assert.equal(got.lock_of_the_week.headline, "The league's lock of Week 14: 7 of 8 pick'em players take the Patriots over the Cowboys");
  assert.equal(got.crowd_upset.headline, "The Cowboys beat the Patriots 24-20; 6 of 8 pick'em players had the Patriots");
  assert.equal(got.pickem_leaders.headline, "Hank Nottick and Joshua Press share Week 13's best pick'em card at 14 of 16");
  assert.equal(got.pickem_leaders.facts.seasonLeader.who, 'Mike Bugatti of the Cowboys');
  assert.equal(got.pickem_leaders.facts.beatJenna.jenna, '110-70');
  assert.equal(got.gotw_vote.headline, '6 of 9 members voted for the Patriots in the Game of the Week, and the Cowboys won');
  assert.equal(got.gotw_vote.facts.crowdRight, false);
  assert.ok(!JSON.stringify(got).includes('Cardinals'), 'an unlocked game never shows up');
});

test('stories: no sportsbook line, no upset watch; too few pickers, nothing', () => {
  const types = S.pickemStories(PK, null, cur, creditFor).map(s => s.type);
  assert.ok(!types.includes('upset_watch'));
  assert.ok(types.includes('lock_of_the_week'));
  const thin = { ...PK, games: [game('HOU', 'GB', { locked: true, picks: { away: 2, home: 1 } })], lastWeekGames: [], weekLeaders: [], gotwVote: null };
  assert.deepEqual(S.pickemStories(thin, SB, cur, creditFor), []);
  assert.deepEqual(S.pickemStories(null, SB, cur, creditFor), []);
});

test('anchors vs members: the desk\'s graded game calls against the pick\'em average and leader', () => {
  const calls = [...Array(4)].map(() => ({ name: 'Hal', status: 'right' })).concat([{ name: 'Hal', status: 'wrong' }, { name: 'Vee', status: 'wrong' }, { name: 'Vee', status: 'open' }]);
  const [s] = S.anchorsVsMembersStory(PK, calls, cur);
  assert.equal(s.headline, "The HFL-NN desk is 4-2 on its game calls, ahead of the league's pick'em players at 61%");
  assert.equal(s.facts.desk.pct, '67%');
  assert.deepEqual(s.facts.desk.byAnchor, ['Hal 4-1', 'Vee 0-1']);
  assert.equal(s.facts.members.leaderPct, '67%');
  assert.equal(s.id, 'anchorsvsmembers:9-13');
  assert.deepEqual(S.anchorsVsMembersStory(PK, calls.slice(0, 4), cur), [], 'fewer than five graded calls');
});

test('a Hub push puts the play-along stories on the wire once', async () => {
  const dataDir = tmpDir();
  createStore(dataDir).writeJSON('settings.json', { weeklyShow: 'hflnn', approveWeekly: false });
  const ctx = createApp({
    dataDir, env: { ADMIN_PASSWORD: 'letmein', INGEST_KEY: 'k', HUB_PUSH_KEY: 'hub-key', NODE_ENV: 'test' },
    tts: createTTS({ provider: 'silent' }), claude: { available: () => false, model: 'none', write: async () => { throw new Error('no'); } },
    debounceMs: 60 * 60 * 1000, logger: quiet,
  });
  const server = http.createServer(ctx.app);
  await new Promise(r => server.listen(0, r));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    for (const p of fixturePayloads()) ctx.ingest.ingest(p);
    await ctx.ingest.flush();
    await ctx.producer.idle();
    const push = () => fetch(`${base}/api/hub/push`, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer hub-key' }, body: JSON.stringify({ sportsbook: SB, pickem: PK }) });
    assert.equal((await push()).status, 200);
    assert.equal((await push()).status, 200);
    const types = ctx.producer.wireStories().map(s => s.type).filter(t => ['upset_watch', 'lock_of_the_week', 'crowd_upset', 'pickem_leaders', 'gotw_vote'].includes(t));
    assert.deepEqual(types.sort(), ['crowd_upset', 'gotw_vote', 'lock_of_the_week', 'pickem_leaders', 'upset_watch']);
  } finally { server.close(); await ctx.close(); }
});
