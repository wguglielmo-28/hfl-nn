// Release R: rivalry memory. The Hub's Game of the Week carries the
// all-time series and the two coaches' head-to-head (meetings before that
// game); HFL-NN makes one story of it while the game is still to be played.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { normalizeHubFeed } = require('../lib/ingest/hub');
const { creditFor } = require('../lib/coaches');
const S = require('../lib/stories');

const league = {
  seasonIndex: 8,
  teams: { 1: { id: 1, abbr: 'GB', nickname: 'Packers' }, 2: { id: 2, abbr: 'DAL', nickname: 'Cowboys' }, 3: { id: 3, abbr: 'NE', nickname: 'Patriots' } },
  games: {
    a: { key: 'a', seasonIndex: 8, stage: 'reg', week: 14, awayId: 2, homeId: 1, played: false },
    b: { key: 'b', seasonIndex: 8, stage: 'reg', week: 13, awayId: 3, homeId: 1, played: true },
  },
};
const rivalry = {
  home: 'GB', away: 'DAL', games: 5, homeWins: 3, awayWins: 2, ties: 0, series: 'GB leads the series 3-2',
  streak: { team: 'GB', length: 2 }, notable: true,
  last: { season: 9, label: 'Week 3', playoff: false, away: 'GB', home: 'DAL', awayScore: 24, homeScore: 21 },
  playoffMeetings: [{ season: 8, label: 'Divisional', playoff: true, away: 'DAL', home: 'GB', awayScore: 17, homeScore: 27 }],
  coaches: { games: 7, homeWins: 3, awayWins: 4, ties: 0, playoffGames: 1, last: null },
};
const feed = (extra = {}) => normalizeHubFeed({ gamesOfTheWeek: [
  { season: 9, stage: 'reg', week: 14, away: 'DAL', home: 'GB', rivalry, ...extra },
  { season: 9, stage: 'reg', week: 13, away: 'NE', home: 'GB', rivalry: { ...rivalry, away: 'NE' } },
] });

test('ingest: the rivalry block is kept, teams by abbreviation; junk is null', () => {
  const g = feed().gamesOfTheWeek[0];
  assert.equal(g.rivalry.series, 'GB leads the series 3-2');
  assert.equal(g.rivalry.playoffMeetings[0].label, 'Divisional');
  assert.equal(g.rivalry.coaches.games, 7);
  assert.equal(normalizeHubFeed({ gamesOfTheWeek: [{ season: 9, week: 1, away: 'A', home: 'B', rivalry: { games: 3 } }] }).gamesOfTheWeek[0].rivalry, null);
});

test('story: the unplayed Game of the Week with its series, playoff history and the coaches by HFL name', () => {
  const stories = S.rivalryStories(feed(), league, creditFor);
  assert.equal(stories.length, 1, 'the played Week 13 pick is history, not a story');
  const [s] = stories;
  assert.equal(s.id, 'rivalry:9-reg14-DAL-GB');
  assert.equal(s.headline, 'Game of the Week: the Cowboys at the Packers, and the Packers lead the all-time series 3-2');
  assert.equal(s.facts.streak, 'the Packers have won 2 straight');
  assert.deepEqual(s.facts.playoffMeetings, ['Season 8, Divisional: Cowboys 17, Packers 27']);
  assert.equal(s.facts.coaches.line, 'Mike Bugatti is 4-3 against Hank Nottick with any team');
  assert.deepEqual(s.teams, [2, 1]);
});

test('story: no notable series and no coaches, nothing; coaches alone carry it', () => {
  const thin = { ...rivalry, games: 1, homeWins: 1, awayWins: 0, notable: false, playoffMeetings: [] };
  assert.deepEqual(S.rivalryStories(feed({ rivalry: { ...thin, coaches: null } }), league, creditFor), []);
  const [s] = S.rivalryStories(feed({ rivalry: thin }), league, creditFor);
  assert.equal(s.headline, 'Game of the Week: the Cowboys at the Packers, and Mike Bugatti is 4-3 against Hank Nottick with any team');
});
