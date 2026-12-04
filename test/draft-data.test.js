'use strict';
// W2: the Hub's prospect class, next draft's order and draft grades reach
// HFL-NN (lib/ingest/hub.js), become draft stories (lib/stories.js), feed
// The Draft Lab's board (lib/draftlab.js), and grade draft receipts
// (lib/receipts.js, kind 'draft') once the class's rookie draft is imported.
const test = require('node:test');
const assert = require('node:assert/strict');
const { normalizeHubFeed } = require('../lib/ingest/hub');
const S = require('../lib/stories');
const R = require('../lib/receipts');
const D = require('../lib/draftlab');
const T = require('../lib/talk');
const { normalizeCheck } = require('../lib/writer/validate');

const league = {
  seasonIndex: 8,
  teams: {
    1: { id: 1, abbr: 'MIA', nickname: 'Dolphins' },
    2: { id: 2, abbr: 'ARI', nickname: 'Cardinals' },
    3: { id: 3, abbr: 'PHI', nickname: 'Eagles' },
  },
  games: {},
};
const noCredit = () => ({ team: null });

const prospect = (name, extra = {}) => ({
  name, position: 'TE', group: 'TE', age: 21, height: '6′4″', weight: 250, college: 'Miami', projection: 'Top 5',
  archetype: 'Vertical Threat', development: 'Star', talentRange: 'Elite – Great', physicals: { SPD: 'Elite – Great' }, drafted: null, ...extra,
});
const rawFeed = (over = {}) => ({
  prospects: { season: 9, name: 'Season IX Class', total: 3, drafted: false, players: [prospect('Frank Hayes'), prospect('Bo Gamma', { projection: 'Round 1', position: 'QB' }), { name: '', position: 'WR' }] },
  draftOrder: { season: 9, projected: true, picks: [{ round: 1, slot: 1, team: 'PHI', via: 'ARI' }, { round: 1, slot: 2, team: 'PHI', via: null }, { round: 9, slot: 1, team: 'MIA' }] },
  draft: {
    id: 40, kind: 'rookie', name: 'Season IX Rookie Draft', picks: 2, rounds: 1,
    firstRound: [{ overall: 1, round: 1, pick: 1, team: 'PHI', player: 'Bo Gamma', position: 'QB', ovr: 70 }],
    grades: { teams: [{ team: 'PHI', letter: 'A−', picks: 1 }, { team: 'ARI', letter: 'Z', picks: 1 }], steals: [{ overall: 30, round: 1, team: 'PHI', player: 'Late Gem', spots: 20 }], reaches: [{ overall: 3, round: 1, team: 'ARI', player: 'Early', spots: -18 }] },
  },
  ...over,
});

test('ingest: prospects, draft order and grades are normalized; junk is dropped', () => {
  const f = normalizeHubFeed(rawFeed());
  assert.equal(f.prospects.season, 9);
  assert.deepEqual(f.prospects.players.map(p => p.name), ['Frank Hayes', 'Bo Gamma'], 'a nameless prospect is dropped');
  assert.deepEqual(f.prospects.players[0].physicals, { SPD: 'Elite – Great' });
  assert.deepEqual(f.draftOrder.picks, [{ round: 1, slot: 1, team: 'PHI', via: 'ARI' }, { round: 1, slot: 2, team: 'PHI', via: null }], 'round 9 is no round');
  assert.deepEqual(f.draft.grades.teams, [{ team: 'PHI', letter: 'A−', picks: 1 }], 'an unknown letter is dropped');
  assert.equal(f.draft.grades.steals[0].player, 'Late Gem');
  assert.equal(f.draft.grades.reaches[0].spots, -18);
  const empty = normalizeHubFeed({});
  assert.equal(empty.prospects, null);
  assert.equal(empty.draftOrder, null);
});

test('stories: the prospect board and Top 5 watches before the draft, nothing after it', () => {
  const f = normalizeHubFeed(rawFeed());
  const got = S.prospectStories(f.prospects, league);
  assert.deepEqual(got.map(s => s.id), ['prospects:9:board', 'prospects:9:frank-hayes']);
  assert.ok(got.every(s => s.type === 'prospect_watch'));
  assert.match(got[0].facts.board[0], /Frank Hayes, TE, Miami: projected Top 5.*SPD Elite – Great/);
  assert.match(got[0].facts.source, /no consensus rank/);
  assert.deepEqual(S.prospectStories({ ...f.prospects, drafted: true }, league), []);
});

test('stories: who holds whose picks, a new story only when the holdings change', () => {
  const f = normalizeHubFeed(rawFeed());
  const [s] = S.pickOrderStories(f.draftOrder, league, noCredit);
  assert.equal(s.type, 'pick_trade');
  assert.equal(s.headline, 'The Eagles hold 2 first-round picks in the Season 9 draft');
  assert.deepEqual(s.facts.holds, ['Round 1, projected pick 1 (the Cardinals\' pick)', 'Round 1, projected pick 2 (own)']);
  const [again] = S.pickOrderStories(f.draftOrder, league, noCredit);
  assert.equal(again.id, s.id);
  const [moved] = S.pickOrderStories({ ...f.draftOrder, picks: [...f.draftOrder.picks, { round: 2, slot: 5, team: 'PHI', via: 'MIA' }] }, league, noCredit);
  assert.notEqual(moved.id, s.id);
});

test('stories: a graded draft gets a grades story that leads with the best classes', () => {
  const f = normalizeHubFeed(rawFeed());
  const grades = S.draftStories(f.draft, league, noCredit).find(s => s.type === 'draft_grades');
  assert.ok(grades);
  assert.equal(grades.headline, 'Season IX Rookie Draft grades: the Eagles A−');
  assert.match(grades.facts.valueSteals[0], /Late Gem, pick 30 to the Eagles: 20 picks later/);
  assert.match(grades.facts.valueReaches[0], /Early, pick 3 by the Cardinals: 18 picks earlier/);
  assert.deepEqual(D.draftLabStories([{ ...grades, createdAt: 'x' }]).map(x => x.id), [grades.id], 'grades are on the Draft Lab board');
});

test('writer: a draft check needs a prospect and something to check; anything else is "none"', () => {
  assert.deepEqual(normalizeCheck({ kind: 'draft', player: ' Frank  Hayes ', round: 2, top: 0, team: 'mia' }), { kind: 'draft', team: 'MIA', opponent: '', week: 0, wins: 0, player: 'Frank Hayes', round: 2, top: 0 });
  assert.equal(normalizeCheck({ kind: 'draft', player: 'Frank Hayes', round: 0, top: 0, team: '' }).kind, 'none');
  assert.equal(normalizeCheck({ kind: 'draft', player: '', round: 2 }).kind, 'none');
});

test('receipts: a draft call is anchored to the class and graded once the Hub has the draft', () => {
  const before = normalizeHubFeed(rawFeed());
  const preds = [
    { id: 'a', persona: 'gid', text: 'Hayes by round 2', status: 'open', check: { kind: 'draft', player: 'frank hayes', round: 2, top: 0, team: '' } },
    { id: 'b', persona: 'mara', text: 'Hayes to Miami', status: 'open', check: { kind: 'draft', player: 'Frank Hayes', round: 0, top: 0, team: 'MIA' } },
    { id: 'c', persona: 'dez', text: 'Bo Gamma top 1', status: 'open', check: { kind: 'draft', player: 'Bo Gamma', top: 1 } },
    { id: 'd', persona: 'nora', text: 'Nobody goes', status: 'open', check: { kind: 'draft', player: 'Not On Board', round: 1 } },
  ];
  R.anchorChecks(preds, league, { hub: before });
  assert.deepEqual(preds[0].check, { kind: 'draft', player: 'Frank Hayes', round: 2 }, 'the board spelling, only what is checked');
  assert.equal(preds[0].draftSeason, 9);
  assert.equal(preds[3].check, undefined, 'a name not on the board is the commissioner\'s to grade');

  const memory = { predictions: preds, scoreboard: {} };
  assert.deepEqual(R.gradeOpenPredictions(memory, league, { hub: before }), [], 'nothing settles before the draft');

  const after = normalizeHubFeed(rawFeed({
    prospects: { season: 9, name: 'Season IX Class', total: 2, drafted: true, players: [
      prospect('Frank Hayes', { drafted: { overall: 40, round: 2, pick: 8, team: 'AZ' } }),
      prospect('Bo Gamma', { drafted: null }),
    ] },
  }));
  const graded = R.gradeOpenPredictions(memory, league, { hub: after });
  assert.deepEqual(graded.map(p => [p.id, p.status]), [['a', 'right'], ['b', 'wrong'], ['c', 'wrong']]);
  assert.match(preds[0].result, /Frank Hayes went 40th overall \(round 2, pick 8\) to the Cardinals; the call was by round 2/);
  assert.match(preds[2].result, /Bo Gamma went undrafted/);

  // A newer class on the Hub never grades an older class's calls.
  const old = { id: 'e', persona: 'gid', text: 'x', status: 'open', draftSeason: 8, check: { kind: 'draft', player: 'Frank Hayes', round: 2 } };
  assert.deepEqual(R.gradeOpenPredictions({ predictions: [old], scoreboard: {} }, league, { hub: after }), []);
});

test('Draft Lab: a prospect the notes name brings his board line, and the receipt gets a draft check', () => {
  const config = require('../config/draftlab.json');
  const personas = T.talkPersonas(require('../config/personas.json'), config);
  const prospects = normalizeHubFeed(rawFeed()).prospects;
  const r = D.buildDraftLabRundown({ config, personas, league, notes: 'Would you spend a late first on Frank Hayes?', prospects, charBudget: 20000 });
  assert.equal(r.prospect, 'Frank Hayes');
  assert.match(r.segments.find(s => s.kind === 'open_the_board').brief, /HFL Hub prospect board \(Season IX Class.*Frank Hayes, TE, Miami: projected Top 5/);
  assert.match(r.segments.find(s => s.kind === 'the_receipt').brief, /where Frank Hayes goes.*"draft" check/);
  // No notes, no stories: the top of the class is the board.
  const bare = D.buildDraftLabRundown({ config, personas, league, prospects });
  assert.equal(bare.prospect, 'Frank Hayes');
  assert.ok(bare.segments.some(s => s.kind === 'split_card'));
  // After the draft the class is history, not a board.
  assert.equal(D.buildDraftLabRundown({ config, personas, league, prospects: { ...prospects, drafted: true } }).prospect, null);
});
