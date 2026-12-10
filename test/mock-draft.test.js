'use strict';
// M2: the Hub's members' mock draft (feed `mockDraft`) becomes `mock_draft`
// stories on HFL-NN: an entry count while open, the members' board at lock,
// the results by team and HFL coach name once graded.
const test = require('node:test');
const assert = require('node:assert/strict');
const { normalizeHubFeed } = require('../lib/ingest/hub');
const S = require('../lib/stories');
const D = require('../lib/draftlab');

const league = { seasonIndex: 8, teams: { 1: { id: 1, abbr: 'MIA', nickname: 'Dolphins' }, 2: { id: 2, abbr: 'PHI', nickname: 'Eagles' } }, games: {} };
const credit = a => (a === 'PHI' ? { who: 'Coach Pat of the Eagles', short: 'Coach Pat', team: 'Eagles' } : { who: 'a viewer', short: 'A viewer', team: null });
const consensus = [
  { overall: 1, round: 1, team: 'MIA', player: 'Ann Arbor', position: 'QB', votes: 4, of: 6, extra: 'x' },
  { overall: 2, round: 1, team: 'PHI', player: 'Bea Banks', position: 'CB', votes: 3, of: 5 },
  { overall: 3, round: 2, team: 'MIA', player: 'Cy Cole', position: 'WR', votes: 2, of: 2 },
];
const feed = mockDraft => normalizeHubFeed({ mockDraft }).mockDraft;

test('ingest: a mock is kept by stage; leaders and the AI only once graded', () => {
  assert.equal(feed(null), null);
  assert.equal(feed({ className: 'Season X', stage: 'drafting' }), null);
  const locked = feed({ className: 'Season X', stage: 'locked', entries: 6, consensus, leaders: [{ team: 'PHI', points: 9 }], hubAi: { points: 3, rank: 2 } });
  assert.deepEqual(locked.leaders, [], 'no leaders before grading');
  assert.equal(locked.hubAi, null);
  assert.equal(locked.consensus[0].extra, undefined);
});

test('open: a count story only at milestones, with no member in it', () => {
  assert.deepEqual(S.mockDraftStories(feed({ className: 'Season X', stage: 'open', entries: 2 }), league, credit), []);
  const [s] = S.mockDraftStories(feed({ className: 'Season X', stage: 'open', entries: 7, locksAt: '2027-04-02T00:00:00Z' }), league, credit);
  assert.equal(s.id, 'mock:season-x:open:5');
  assert.equal(s.type, 'mock_draft');
  assert.equal(s.headline, '7 members have filed mock drafts for the Season X');
});

test('locked: the members\' board leads with pick 1', () => {
  const [s] = S.mockDraftStories(feed({ className: 'Season X', stage: 'locked', entries: 6, consensus, mostMocked: [{ player: 'Ann Arbor', position: 'QB', votes: 5 }] }), league, credit);
  assert.equal(s.id, 'mock:season-x:consensus');
  assert.equal(s.headline, "The members' board: Ann Arbor goes 1st to the Dolphins in 4 of 6 mocks");
  assert.deepEqual(s.facts.firstRound, ['Pick 1 (Dolphins): Ann Arbor, QB, in 4 of 6 mocks that called the pick', 'Pick 2 (Eagles): Bea Banks, CB, in 3 of 5 mocks that called the pick']);
  assert.deepEqual(s.teams, [1, 2]);
});

test('graded: results by HFL coach name, the AI, and the members\' board against the rookie draft', () => {
  const m = feed({ className: 'Season X', stage: 'graded', entries: 6, consensus, leaders: [{ team: 'PHI', points: 21, exact: 3, picks: 8 }, { team: null, points: 14, exact: 1, picks: 6 }], hubAi: { points: 12, exact: 1, rank: 3 } });
  const draft = { kind: 'rookie', firstRound: [{ overall: 1, player: 'Ann Arbor' }, { overall: 2, player: 'Someone Else' }] };
  const [s] = S.mockDraftStories(m, league, credit, draft);
  assert.equal(s.headline, 'Mock draft results: Coach Pat of the Eagles called the Season X best, 21 points and 3 picks exactly right');
  assert.deepEqual(s.facts.leaders, ['1. Coach Pat of the Eagles: 21 points, 3 exact, 8 picks scored', '2. a member without a team: 14 points, 1 exact, 6 picks scored']);
  assert.match(s.facts.hubAi, /would have ranked 3rd/);
  assert.equal(s.facts.membersBoard, "The members' consensus board got 1 of 2 first-round picks exactly right");
  const fantasy = S.mockDraftStories(m, league, credit, { ...draft, kind: 'fantasy' })[0];
  assert.equal(fantasy.facts.membersBoard, null, 'a fantasy draft is no answer key');
  const aiFirst = S.mockDraftStories({ ...m, hubAi: { points: 30, exact: 4, rank: 1 } }, league, credit)[0];
  assert.match(aiFirst.headline, /^Mock draft results: the Hub's draft AI set the mark with 30 points, and Coach Pat of the Eagles led the members with 21$/);
});

test('The Draft Lab picks mock-draft stories up', () => {
  const [s] = S.mockDraftStories(feed({ className: 'Season X', stage: 'locked', entries: 6, consensus }), league, credit);
  assert.deepEqual(D.draftLabStories([{ ...s, createdAt: '2027-04-02' }]).map(x => x.id), ['mock:season-x:consensus']);
});
