// HFL Hub feed. The Hub is the league's own app, so HFL-NN defines a small
// JSON contract (docs/hub-feed.md) that the Hub can serve at a URL HFL-NN
// polls, or POST to /api/hub/push. Every section is optional and unknown
// fields are ignored, so the Hub can grow without breaking the show.
'use strict';
const { coachFor } = require('../coaches');

const MAX_BYTES = 2 * 1024 * 1024;

const str = (v, n = 400) => (v == null ? '' : String(v).slice(0, n));
const arr = v => (Array.isArray(v) ? v : []);

const fromMember = m => ({
  id: str(m?.id, 40), name: str(m?.name, 60) || 'A member', team: str(m?.team, 5).toUpperCase(),
  text: str(m?.text, 280).replace(/\s+/g, ' ').trim(), week: Number(m?.week) || null,
});

const num = (v, d = null) => (v == null || v === '' || !Number.isFinite(Number(v)) ? d : Number(v));
const ab = v => str(v, 5).toUpperCase();
function normalizeSportsbook(sb) {
  if (!sb || typeof sb !== 'object' || !num(sb.week)) return null;
  return {
    week: num(sb.week),
    lastWeek: num(sb.lastWeek),
    lines: arr(sb.lines).slice(0, 20).map(l => ({ away: ab(l?.away), home: ab(l?.home), favorite: ab(l?.favorite), spread: num(l?.spread), total: num(l?.total), favoriteWinPct: num(l?.favoriteWinPct, 50) }))
      .filter(l => l.away && l.home && l.favorite),
    upsets: arr(sb.upsets).slice(0, 5).map(u => ({ winner: ab(u?.winner), loser: ab(u?.loser), winnerScore: num(u?.winnerScore, 0), loserScore: num(u?.loserScore, 0), spread: num(u?.spread, 0) }))
      .filter(u => u.winner && u.loser && u.spread > 0),
    bigWins: arr(sb.bigWins).slice(0, 3).map(w => ({ team: ab(w?.team), profit: num(w?.profit, 0), kind: w?.kind === 'parlay' ? 'parlay' : 'single', legs: num(w?.legs, 1) }))
      .filter(w => w.profit > 0),
    leaders: arr(sb.leaders).slice(0, 3).map(r => ({ team: ab(r?.team), profit: num(r?.profit, 0), won: num(r?.won, 0), lost: num(r?.lost, 0) })),
  };
}

// The Hub's pick'em (feed `pickem`): members by team only. A game's
// `picks` split is sent only once the game is locked, so nobody follows
// the crowd; `gotwVote` only once the GOTW vote has closed.
function pickemGame(g) {
  const p = g?.picks && typeof g.picks === 'object' ? { away: num(g.picks.away, 0), home: num(g.picks.home, 0) } : null;
  return {
    away: ab(g?.away), home: ab(g?.home), gotw: !!g?.gotw, locked: !!g?.locked, final: !!g?.final,
    awayScore: num(g?.awayScore), homeScore: num(g?.homeScore), winner: ab(g?.winner) || null,
    picks: g?.locked && p ? p : null,
  };
}
function normalizePickem(pk) {
  if (!pk || typeof pk !== 'object' || !num(pk.week)) return null;
  const games = list => arr(list).slice(0, 20).map(pickemGame).filter(g => g.away && g.home);
  const v = pk.gotwVote;
  return {
    season: num(pk.season), week: num(pk.week), games: games(pk.games),
    lastWeek: num(pk.lastWeek), lastWeekGames: games(pk.lastWeekGames),
    standings: arr(pk.standings).slice(0, 10).map(r => ({ team: ab(r?.team), correct: num(r?.correct, 0), graded: num(r?.graded, 0), streak: num(r?.streak, 0) })).filter(r => r.team && r.graded > 0),
    weekLeaders: arr(pk.weekLeaders).slice(0, 5).map(r => ({ team: ab(r?.team), correct: num(r?.correct, 0), graded: num(r?.graded, 0) })).filter(r => r.team && r.graded > 0),
    gotwVote: v && typeof v === 'object' && ab(v.away) && ab(v.home) && num(v.week)
      ? { week: num(v.week), away: ab(v.away), home: ab(v.home), votes: { away: num(v.votes?.away, 0), home: num(v.votes?.home, 0) }, final: !!v.final, winner: ab(v.winner) || null }
      : null,
    beatJenna: pk.beatJenna && typeof pk.beatJenna === 'object'
      ? {
        jenna: { correct: num(pk.beatJenna.jenna?.correct, 0), wrong: num(pk.beatJenna.jenna?.wrong, 0) },
        leaders: arr(pk.beatJenna.leaders).slice(0, 5).map(m => ({ team: ab(m?.team), correct: num(m?.correct, 0), wrong: num(m?.wrong, 0), beatJenna: num(m?.beatJenna, 0) })).filter(m => m.team),
      }
      : null,
  };
}

// Release R: a Game of the Week's series and the two coaches' head-to-head
// (meetings before that game), or null. Teams by abbreviation only.
function meetingNote(m) {
  return m && typeof m === 'object' && ab(m.away) && ab(m.home)
    ? { season: num(m.season), label: str(m.label, 30), playoff: !!m.playoff, away: ab(m.away), home: ab(m.home), awayScore: num(m.awayScore, 0), homeScore: num(m.homeScore, 0) }
    : null;
}
function normalizeRivalry(r) {
  if (!r || typeof r !== 'object' || !ab(r.home) || !ab(r.away)) return null;
  const c = r.coaches && typeof r.coaches === 'object' && num(r.coaches.games, 0) > 0 ? r.coaches : null;
  return {
    home: ab(r.home), away: ab(r.away), games: num(r.games, 0), homeWins: num(r.homeWins, 0), awayWins: num(r.awayWins, 0), ties: num(r.ties, 0),
    series: str(r.series, 80), streak: r.streak && ab(r.streak.team) ? { team: ab(r.streak.team), length: num(r.streak.length, 0) } : null,
    last: meetingNote(r.last), playoffMeetings: arr(r.playoffMeetings).slice(0, 3).map(meetingNote).filter(Boolean), notable: !!r.notable,
    coaches: c ? { games: num(c.games, 0), homeWins: num(c.homeWins, 0), awayWins: num(c.awayWins, 0), ties: num(c.ties, 0), playoffGames: num(c.playoffGames, 0), last: meetingNote(c.last) } : null,
  };
}

function draftPick(p) {
  return {
    overall: num(p?.overall, 0), round: num(p?.round, 0), pick: num(p?.pick, 0), team: ab(p?.team), via: ab(p?.via) || null,
    player: str(p?.player, 60), position: str(p?.position, 6) || null, ovr: num(p?.ovr), age: num(p?.age), dev: str(p?.dev, 20) || null,
  };
}
function normalizeDraft(d) {
  if (!d || typeof d !== 'object' || !num(d.id)) return null;
  const firstRound = arr(d.firstRound).slice(0, 40).map(draftPick).filter(p => p.overall && p.player && p.team);
  if (!firstRound.length) return null;
  return {
    id: num(d.id), kind: d.kind === 'fantasy' ? 'fantasy' : 'rookie', name: str(d.name, 80) || 'the draft',
    importedAt: str(d.importedAt, 40) || null, picks: num(d.picks, 0), rounds: num(d.rounds, 0),
    firstRound, steals: arr(d.steals).slice(0, 5).map(draftPick).filter(p => p.overall && p.player && p.team),
    grades: normalizeGrades(d.grades),
  };
}

// The Hub's /draft grades: a letter per team and the biggest value steals
// and reaches (`spots` picks away from the player's value rank).
const LETTER = /^[A-DF][+\u2212-]?$/;
function gradePick(p) {
  return { overall: num(p?.overall, 0), round: num(p?.round, 0), team: ab(p?.team), player: str(p?.player, 60), position: str(p?.position, 6) || null, spots: num(p?.spots, 0) };
}
function normalizeGrades(g) {
  if (!g || typeof g !== 'object') return null;
  const teams = arr(g.teams).slice(0, 40).map(t => ({ team: ab(t?.team), letter: str(t?.letter, 3), picks: num(t?.picks, 0) })).filter(t => t.team && LETTER.test(t.letter));
  if (!teams.length) return null;
  return {
    teams,
    steals: arr(g.steals).slice(0, 5).map(gradePick).filter(p => p.overall && p.player && p.team && p.spots > 0),
    reaches: arr(g.reaches).slice(0, 5).map(gradePick).filter(p => p.overall && p.player && p.team && p.spots < 0),
  };
}

// The newest prospect class: public Draft Board fields only (the Hub sends
// no ids, ranks or scouting). `drafted` is the pick that took a prospect,
// once the class's rookie draft is on the Hub.
function normalizeProspects(c) {
  if (!c || typeof c !== 'object' || !num(c.season)) return null;
  const players = arr(c.players).slice(0, 400).map(p => {
    const physicals = {};
    for (const [k, v] of Object.entries(p?.physicals && typeof p.physicals === 'object' ? p.physicals : {}).slice(0, 6)) if (/^[A-Z]{3}$/.test(k) && v) physicals[k] = str(v, 30);
    const d = p?.drafted && typeof p.drafted === 'object' && num(p.drafted.overall) ? { overall: num(p.drafted.overall), round: num(p.drafted.round, 0), pick: num(p.drafted.pick, 0), team: ab(p.drafted.team) } : null;
    return {
      name: str(p?.name, 60), position: str(p?.position, 6), group: str(p?.group, 4), age: num(p?.age), height: str(p?.height, 8) || null, weight: num(p?.weight),
      college: str(p?.college, 60) || null, projection: str(p?.projection, 20) || null, archetype: str(p?.archetype, 40) || null,
      development: str(p?.development, 20) || null, talentRange: str(p?.talentRange, 40) || null, physicals, drafted: d,
    };
  }).filter(p => p.name && p.position);
  if (!players.length) return null;
  return { season: num(c.season), name: str(c.name, 80) || `Season ${num(c.season)} class`, total: num(c.total, players.length), drafted: !!c.drafted, players };
}

// The next draft's open picks by round and projected slot; `via` is the
// team whose slot it is when another team holds it.
function normalizeDraftOrder(o) {
  if (!o || typeof o !== 'object' || !num(o.season)) return null;
  const picks = arr(o.picks).slice(0, 300).map(p => ({ round: num(p?.round, 0), slot: num(p?.slot), team: ab(p?.team), via: ab(p?.via) || null }))
    .filter(p => p.round >= 1 && p.round <= 7 && p.team);
  return picks.length ? { season: num(o.season), projected: !!o.projected, picks } : null;
}

// The Hub's members' mock draft (feed `mockDraft`). Before the rookie draft
// it carries no member at all: the entry count, then (from lock) the
// anonymous consensus. Leaders come by team only, once the draft is graded.
function normalizeMockDraft(m) {
  if (!m || typeof m !== 'object' || !['open', 'locked', 'graded'].includes(m.stage)) return null;
  const className = str(m.className, 80);
  if (!className) return null;
  return {
    className, stage: m.stage, entries: num(m.entries, 0), locksAt: str(m.locksAt, 40) || null,
    consensus: arr(m.consensus).slice(0, 224).map(c => ({
      overall: num(c?.overall, 0), round: num(c?.round, 0), team: ab(c?.team), player: str(c?.player, 80), position: str(c?.position, 6),
      votes: num(c?.votes, 0), of: num(c?.of, 0),
    })).filter(c => c.overall > 0 && c.player && c.votes > 0),
    mostMocked: arr(m.mostMocked).slice(0, 10).map(x => ({ player: str(x?.player, 80), position: str(x?.position, 6), votes: num(x?.votes, 0) })).filter(x => x.player && x.votes > 0),
    leaders: m.stage === 'graded' ? arr(m.leaders).slice(0, 5).map(l => ({ team: ab(l?.team) || null, points: num(l?.points, 0), exact: num(l?.exact, 0), picks: num(l?.picks, 0) })) : [],
    hubAi: m.stage === 'graded' && m.hubAi && typeof m.hubAi === 'object' ? { points: num(m.hubAi.points, 0), exact: num(m.hubAi.exact, 0), rank: num(m.hubAi.rank, 0) } : null,
  };
}

function normalizeHubFeed(raw) {
  if (!raw || typeof raw !== 'object') throw new Error('Hub feed must be a JSON object');
  const league = raw.league && typeof raw.league === 'object' ? raw.league : {};
  return {
    league: {
      name: str(league.name, 100), season: league.season ?? null, phase: str(league.phase, 30) || null, week: league.week ?? null,
    },
    owners: arr(raw.owners).slice(0, 64).map(o => ({
      teamAbbr: str(o.teamAbbr, 5).toUpperCase(), displayName: str(o.displayName, 60), discord: str(o.discord, 60), coach: str(o.coach, 60) || coachFor(o.teamAbbr)?.coach || '',
      since: o.since ?? null, titles: Number(o.titles) || 0, note: str(o.note, 200),
    })).filter(o => o.teamAbbr),
    announcements: arr(raw.announcements).slice(0, 50).map((a, i) => ({
      id: str(a.id || a.title || i, 80), title: str(a.title, 160), body: str(a.body, 2000), date: str(a.date, 40) || null, breaking: !!a.breaking,
    })).filter(a => a.title),
    powerRankings: arr(raw.powerRankings).slice(0, 32).map(r => ({
      rank: Number(r.rank) || 0, teamAbbr: str(r.teamAbbr, 5).toUpperCase(), note: str(r.note, 160), move: Number(r.move) || 0,
    })).filter(r => r.rank && r.teamAbbr).sort((a, b) => a.rank - b.rank),
    gamesOfTheWeek: arr(raw.gamesOfTheWeek).slice(0, 60).map(g => ({
      season: g.season ?? null, stage: /^pre/i.test(String(g.stage || '')) ? 'pre' : 'reg', week: Number(g.week) || 0,
      away: str(g.away, 5).toUpperCase(), home: str(g.home, 5).toUpperCase(), rivalry: normalizeRivalry(g.rivalry),
    })).filter(g => g.week && g.away && g.home),
    // One Offensive and one Defensive pick per conference per week. rosterId
    // is the export's own, so the desk can match the week's stat lines.
    playersOfTheWeek: arr(raw.playersOfTheWeek).slice(0, 120).map(p => ({
      season: p.season ?? null, stage: /^pre/i.test(String(p.stage || '')) ? 'pre' : 'reg', week: Number(p.week) || 0,
      side: /^def/i.test(String(p.side || '')) ? 'defense' : /^off/i.test(String(p.side || '')) ? 'offense' : null,
      conference: str(p.conference, 3).toUpperCase(), rosterId: p.rosterId == null || p.rosterId === '' ? null : str(p.rosterId, 20),
      name: str(p.name, 60), team: str(p.team, 5).toUpperCase(), position: str(p.position, 6), line: str(p.line, 120), manual: !!p.manual,
    })).filter(p => p.week && p.side && p.name),
    awards: arr(raw.awards).slice(0, 30).map(a => ({ name: str(a.name, 80), winner: str(a.winner, 80), team: str(a.team, 5), season: a.season ?? null })),
    rivalries: arr(raw.rivalries).slice(0, 30).map(r => ({ teams: arr(r.teams).map(t => str(t, 5).toUpperCase()).slice(0, 2), note: str(r.note, 200) })),
    records: arr(raw.records).slice(0, 30).map(r => (typeof r === 'string' ? str(r, 200) : { text: str(r.text || r.name, 200) })),
    history: arr(raw.history).slice(0, 30).map(h => (typeof h === 'string' ? str(h, 200) : { text: str(h.text || h.summary, 200) })),
    // What members sent the desk and a commissioner approved on the Hub
    // (its /admin/hfl-nn). These are suggestions for the Week Desk and
    // nothing more: the show uses one only when the commissioner adds it
    // there as a headline. Text is clipped to what can be read in a breath.
    fanTakes: arr(raw.fanTakes).slice(0, 10).map(fromMember).filter(m => m.id && m.text),
    segmentRequests: arr(raw.segmentRequests).slice(0, 10).map(fromMember).filter(m => m.id && m.text),
    // "Ask the desk": members' questions a commissioner approved on the Hub.
    // Unlike takes these air by themselves (the Hub review is the gate), one
    // or two at a time in an Ask the Desk segment, each only once.
    questions: arr(raw.questions).slice(0, 10).map(fromMember).filter(m => m.id && m.text),
    // Record chases from the Hub's record books, become record / record_chase
    // stories on the wire (lib/stories.js recordStories).
    recordChases: arr(raw.recordChases).slice(0, 12).map(c => ({
      player: str(c?.player, 60), position: str(c?.position, 6) || null, team: str(c?.team, 5).toUpperCase(),
      label: str(c?.label, 60), scope: c?.scope === 'game' ? 'game' : 'season',
      level: ['broken', 'close', 'watch'].includes(c?.level) ? c.level : null,
      value: Number(c?.value) || 0, pace: c?.pace == null ? null : Number(c.pace) || null,
      mark: { book: c?.mark?.book === 'NeonSportz' ? 'NeonSportz' : 'HFL Hub', value: Number(c?.mark?.value) || 0, holder: str(c?.mark?.holder, 60) || null, when: str(c?.mark?.when, 30) || null },
    })).filter(c => c.player && c.label && c.level && c.mark.value > 0),
    // The play-money sportsbook, or null while it is off (lib/stories.js sportsbookStories).
    sportsbook: normalizeSportsbook(raw.sportsbook),
    // Pick'em consensus, standings, the GOTW vote and Beat Jenna (lib/stories.js pickemStories).
    pickem: normalizePickem(raw.pickem),
    // The newest rookie or fantasy draft, while it is news (lib/stories.js draftStories).
    draft: normalizeDraft(raw.draft),
    // The newest prospect class and the next draft's pick order (The Draft
    // Lab's board; lib/stories.js prospectStories / pickOrderStories), and
    // the facts draft receipts are graded from (lib/receipts.js).
    prospects: normalizeProspects(raw.prospects),
    draftOrder: normalizeDraftOrder(raw.draftOrder),
    // The members' mock draft (lib/stories.js mockDraftStories).
    mockDraft: normalizeMockDraft(raw.mockDraft),
    // Hub poll results (Chronicle issue polls, channel chat polls); only final ones air.
    polls: arr(raw.polls).slice(0, 10).map(p => ({
      id: str(p?.id, 40), source: p?.source === 'channel' ? 'channel' : 'chronicle', question: str(p?.question, 200),
      options: arr(p?.options).slice(0, 8).map(o => ({ label: str(o?.label, 80), votes: num(o?.votes, 0) })).filter(o => o.label),
      total: num(p?.total, 0), final: !!p?.final,
      issue: p?.issue && typeof p.issue === 'object' ? { slug: str(p.issue.slug, 40), volume: num(p.issue.volume, 0), number: num(p.issue.number, 0) } : null,
    })).filter(p => p.id && p.question && p.options.length >= 2),
  };
}

async function fetchJson(url, { fetchImpl = fetch, timeoutMs = 15000 } = {}) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetchImpl(url, { signal: ctrl.signal, headers: { Accept: 'application/json', 'User-Agent': 'HFL-NN' } });
    if (!res.ok) throw new Error(`Hub answered ${res.status}`);
    const text = await res.text();
    if (text.length > MAX_BYTES) throw new Error('Hub feed is larger than 2 MB');
    return JSON.parse(text);
  } finally {
    clearTimeout(timer);
  }
}

function createHubSource({ store, getUrl, onUpdate = () => {}, fetchImpl, logger = console }) {
  let state = store.readJSON('sources/hub.json', { data: null, fetchedAt: null, error: null, source: null });

  function accept(raw, source) {
    const data = normalizeHubFeed(raw);
    const prevIds = new Set((state.data?.announcements || []).map(a => a.id));
    state = { data, fetchedAt: new Date().toISOString(), error: null, source };
    store.writeJSON('sources/hub.json', state);
    const fresh = data.announcements.filter(a => !prevIds.has(a.id));
    try { onUpdate({ data, freshAnnouncements: fresh }); } catch (e) { logger.warn(`[hub] update hook failed: ${e.message}`); }
    return { ok: true, announcements: data.announcements.length, fresh: fresh.length };
  }

  async function refresh() {
    const url = getUrl();
    if (!url) return { ok: false, error: 'No Hub feed URL configured' };
    try {
      return accept(await fetchJson(url, { fetchImpl }), url);
    } catch (e) {
      state = { ...state, error: e.message, errorAt: new Date().toISOString() };
      store.writeJSON('sources/hub.json', state);
      logger.warn(`[hub] ${e.message}`);
      return { ok: false, error: e.message };
    }
  }

  function reset() {
    state = { data: null, fetchedAt: null, error: null, source: null };
    store.writeJSON('sources/hub.json', state);
    store.remove('sources/hub.json.bak');
  }

  return { refresh, push: raw => accept(raw, 'push'), reset, status: () => ({ ...state, data: undefined, hasData: !!state.data }), data: () => state.data };
}

module.exports = { createHubSource, normalizeHubFeed };
