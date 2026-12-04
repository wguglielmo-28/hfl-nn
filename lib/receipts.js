// Receipts: on-air predictions graded automatically from final scores.
//
// A prediction can carry a `check` the writer fills in when the facts can
// settle it later:
//   { kind: 'game', team: 'BUF', opponent: 'MIA', week: 7 }  BUF beats MIA in week 7
//   { kind: 'wins', team: 'BUF', wins: 11 }                    BUF wins at least 11 regular-season games
//   { kind: 'draft', player: 'Frank Hayes', round: 3 }         goes in round 3 or earlier
//   { kind: 'draft', player: 'Frank Hayes', team: 'MIA' }      goes to Miami
//   { kind: 'draft', player: 'Frank Hayes', top: 10 }          goes in the top 10 picks
//   { kind: 'none' }                                           graded by the commissioner, as before
// A draft call (The Draft Lab's) names a prospect in the HFL Hub's current
// class and is graded once the Hub has that class's rookie draft; a
// prospect the draft passed over makes it wrong.
// Grading reads games only, never the standings export (its snapshots can be
// mid-week). Each export batch grades what it can; a graded prediction is a
// receipt until an episode calls it out.
'use strict';
const L = require('./league');
const { resolvePrediction } = require('./memory');

const REG_WEEKS = 18;
const isReg = g => g.stage === 'reg' && g.week >= 1 && g.week <= REG_WEEKS;

function teamByAbbr(league, abbr) {
  const a = L.canonAbbr(abbr);
  return a ? Object.values(league.teams || {}).find(t => L.canonAbbr(t.abbr) === a) || null : null;
}

const nameOf = t => t.nickname || t.abbr;
const nameKey = n => String(n || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[.'\u2019]/g, '').replace(/[^a-z0-9]+/g, ' ').replace(/\s(jr|sr|ii|iii|iv|v)$/, '').trim();
const findProspect = (hub, name) => (hub?.prospects?.players || []).find(p => nameKey(p.name) === nameKey(name)) || null;
const ordinal = n => `${n}${['th', 'st', 'nd', 'rd'][(n % 100 - 20) % 10] || ['th', 'st', 'nd', 'rd'][n % 100] || 'th'}`;

// A draft call against the Hub's class. Every condition given must hold.
function gradeDraft(check, league, hub) {
  if (!hub?.prospects?.drafted) return null;
  const p = findProspect(hub, check.player);
  if (!p) return null;
  const conds = [];
  if (Number.isInteger(check.round)) conds.push(d => d.round <= check.round);
  if (Number.isInteger(check.top)) conds.push(d => d.overall <= check.top);
  if (check.team) conds.push(d => L.canonAbbr(d.team) === L.canonAbbr(check.team));
  if (!conds.length) return null;
  const want = [check.team ? `to the ${(teamByAbbr(league, check.team) && nameOf(teamByAbbr(league, check.team))) || check.team}` : null, Number.isInteger(check.top) ? `in the top ${check.top}` : null, Number.isInteger(check.round) ? `by round ${check.round}` : null].filter(Boolean).join(', ');
  const d = p.drafted;
  if (!d) return { status: 'wrong', result: `${p.name} went undrafted in the ${hub.prospects.name}'s draft; the call was ${want}.` };
  const t = teamByAbbr(league, d.team);
  const went = `${p.name} went ${ordinal(d.overall)} overall (round ${d.round}, pick ${d.pick}) to the ${t ? nameOf(t) : d.team}`;
  return conds.every(c => c(d)) ? { status: 'right', result: `${went}; the call was ${want}.` } : { status: 'wrong', result: `${went}; the call was ${want}.` };
}
const score = (g, id) => (g.homeId === id ? [g.homeScore, g.awayScore] : [g.awayScore, g.homeScore]);

// → { status: 'right' | 'wrong', result } once the facts settle it, else null.
function gradePrediction(p, league, { hub = null } = {}) {
  const check = p?.check;
  if (!check || !check.kind || check.kind === 'none') return null;
  if (check.kind === 'draft') return gradeDraft(check, league, hub);
  const season = p.seasonIndex ?? league.seasonIndex;
  const team = teamByAbbr(league, check.team);
  if (!team) return null;
  const games = Object.values(league.games || {}).filter(g => g.seasonIndex === season);

  if (check.kind === 'game') {
    const opp = teamByAbbr(league, check.opponent);
    if (!opp) return null;
    const g = games.find(x => Number(x.week) === Number(check.week)
      && ((x.homeId === team.id && x.awayId === opp.id) || (x.homeId === opp.id && x.awayId === team.id)));
    if (!g || !g.played) return null;
    const [us, them] = score(g, team.id);
    const label = L.weekLabel(g.stage, g.week);
    if (us > them) return { status: 'right', result: `The ${nameOf(team)} beat the ${nameOf(opp)} ${us} to ${them} in ${label}.` };
    if (us < them) return { status: 'wrong', result: `The ${nameOf(team)} lost to the ${nameOf(opp)} ${them} to ${us} in ${label}.` };
    return { status: 'wrong', result: `The ${nameOf(team)} and the ${nameOf(opp)} tied ${us} to ${them} in ${label}.` };
  }

  if (check.kind === 'wins') {
    const target = Number(check.wins);
    if (!Number.isInteger(target) || target < 1 || target > REG_WEEKS) return null;
    const mine = games.filter(g => isReg(g) && (g.homeId === team.id || g.awayId === team.id));
    if (!mine.length) return null;
    const wins = mine.filter(g => g.played && (([us, them]) => us > them)(score(g, team.id))).length;
    const left = mine.filter(g => !g.played).length;
    if (wins >= target) return { status: 'right', result: `The ${nameOf(team)} have ${wins} wins, so they got to ${target}.` };
    if (wins + left < target) return { status: 'wrong', result: `The ${nameOf(team)} have ${wins} wins with ${left} game${left === 1 ? '' : 's'} left, so ${target} is out of reach.` };
    return null;
  }
  return null;
}

// Ties each new prediction's check to something still to be played, against
// the league as the episode saw it (L.beforeWeek's view for a show that airs
// before its week):
// - a game pick to that unplayed meeting (the week the writer named, else the
//   teams' next meeting); no such game, no automatic grading;
// - a wins total to the season still being played, or to next season when
//   this one's regular season is over, so an offseason "12 wins next year"
//   isn't graded against the season that just ended.
// - a draft call to a prospect in the Hub's class whose draft is still to
//   come, with a round, top-N or team to check; anything else is the
//   commissioner's to grade.
function anchorChecks(predictions, league, { hub = null } = {}) {
  const games = Object.values(league.games || {});
  for (const p of predictions) {
    const check = p.check;
    if (!check) continue;
    if (check.kind === 'draft') {
      const pr = hub?.prospects && !hub.prospects.drafted ? findProspect(hub, check.player) : null;
      const round = Number(check.round), top = Number(check.top);
      const tidy = {
        kind: 'draft', player: pr?.name,
        ...(Number.isInteger(round) && round >= 1 && round <= 7 ? { round } : {}),
        ...(Number.isInteger(top) && top >= 1 && top <= 300 ? { top } : {}),
        ...(check.team && teamByAbbr(league, check.team) ? { team: L.canonAbbr(check.team) } : {}),
      };
      if (!pr || Object.keys(tidy).length < 3) { delete p.check; continue; }
      p.check = tidy;
      p.draftSeason = hub.prospects.season;
      continue;
    }
    const team = teamByAbbr(league, check.team);
    if (!team) { delete p.check; continue; }
    if (check.kind === 'game') {
      const opp = teamByAbbr(league, check.opponent);
      const meetings = opp ? games.filter(g => !g.played && ((g.homeId === team.id && g.awayId === opp.id) || (g.homeId === opp.id && g.awayId === team.id)))
        .sort((a, b) => L.weekOrd(a.seasonIndex, a.stage, a.week) - L.weekOrd(b.seasonIndex, b.stage, b.week)) : [];
      const g = meetings.find(x => Number(x.week) === Number(check.week)) || (check.week ? null : meetings[0]);
      if (!g) { delete p.check; continue; }
      p.check = { ...check, week: g.week };
      p.seasonIndex = g.seasonIndex;
    } else if (check.kind === 'wins') {
      const season = league.seasonIndex ?? 0;
      const left = games.some(g => g.seasonIndex === season && isReg(g) && !g.played && (g.homeId === team.id || g.awayId === team.id));
      p.seasonIndex = left ? season : season + 1;
    } else {
      delete p.check;
    }
  }
  return predictions;
}

// Grades every open prediction the league can now settle. Mutates `memory`
// (status, result, scoreboard) and returns the ones it graded.
function gradeOpenPredictions(memory, league, { now = new Date(), hub = null } = {}) {
  const graded = [];
  for (const p of memory.predictions || []) {
    if (p.status !== 'open') continue;
    // A draft call belongs to its class: a newer class on the Hub can't grade it.
    if (p.check?.kind === 'draft' && p.draftSeason && hub?.prospects?.season !== p.draftSeason) continue;
    const r = gradePrediction(p, league, { hub });
    if (!r) continue;
    resolvePrediction(memory, p.id, r.status, { by: 'auto', result: r.result, at: now.toISOString() });
    graded.push(p);
  }
  return graded;
}

// Graded predictions no episode has called out yet, newest first.
function freshReceipts(memory, max = 4) {
  return (memory.predictions || [])
    .filter(p => (p.status === 'right' || p.status === 'wrong') && !p.calledOutIn)
    .sort((a, b) => String(b.gradedAt || b.at).localeCompare(String(a.gradedAt || a.at)))
    .slice(0, max);
}

module.exports = { gradePrediction, gradeOpenPredictions, anchorChecks, freshReceipts, teamByAbbr };
