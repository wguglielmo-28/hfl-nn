// The story engine. Compares the league before and after an export batch and
// turns what changed into ranked "wire" stories, each with structured facts
// (the only numbers the script writer may use) and an on-screen card.
//
// detectStories({ prev, cur, batch }) → stories[]   (what's new)
// buildContext(cur, opts)            → { focusWeek, scoreboard, standings, ... }  (current state, for graphics)
'use strict';
const L = require('./league');
const C = require('./cards');
const { clamp, money } = require('./util');

const DEV = L.DEV_TRAITS;
// At least this many players landing on a new team in one batch, and this
// share of the league's rosters, is a fantasy draft rather than news. (Players
// leaving for free agency don't count: when free agency opens, hundreds of
// expiring contracts hit the market in one advance.)
const REBUILD_MIN_MOVES = 150;
const REBUILD_SHARE = 0.4;

// ─── Stat lines ────────────────────────────────────────────────────────────
const n = v => Number(v) || 0;
function passLine(r) { return `${n(r.passComp)}/${n(r.passAtt)}, ${n(r.passYds)} yds, ${n(r.passTDs)} TD, ${n(r.passInts)} INT`; }
function rushLine(r) { return `${n(r.rushAtt)} car, ${n(r.rushYds)} yds, ${n(r.rushTDs)} TD`; }
function recLine(r) { return `${n(r.recCatches)} rec, ${n(r.recYds)} yds, ${n(r.recTDs)} TD`; }
function defLine(r) {
  const bits = [`${n(r.defTotalTackles)} tkl`];
  if (n(r.defSacks)) bits.push(`${n(r.defSacks)} sack${n(r.defSacks) === 1 ? '' : 's'}`);
  if (n(r.defInts)) bits.push(`${n(r.defInts)} INT`);
  if (n(r.defForcedFum)) bits.push(`${n(r.defForcedFum)} FF`);
  if (n(r.defTDs)) bits.push(`${n(r.defTDs)} TD`);
  return bits.join(', ');
}
const impact = {
  passing: r => n(r.passYds) / 25 + 4 * n(r.passTDs) - 2 * n(r.passInts),
  rushing: r => n(r.rushYds) / 10 + 6 * n(r.rushTDs) - 2 * n(r.rushFum),
  receiving: r => n(r.recYds) / 10 + 6 * n(r.recTDs) + n(r.recCatches) * 0.5,
  defense: r => n(r.defSacks) * 4 + n(r.defInts) * 5 + n(r.defTDs) * 6 + n(r.defTotalTackles) * 0.5 + n(r.defForcedFum) * 3,
};
const lineFor = { passing: passLine, rushing: rushLine, receiving: recLine, defense: defLine };

function weekRows(league, wk) {
  return wk ? league.stats[L.weekKey(wk.seasonIndex, wk.stage, wk.week)] || {} : {};
}

// Best performers in one game (or a whole week when scheduleId is null).
function topPerformers(league, wk, scheduleId = null, idx = L.rosterIndex(league)) {
  const rows = weekRows(league, wk);
  const out = [];
  for (const kind of ['passing', 'rushing', 'receiving', 'defense']) {
    const list = (rows[kind] || []).filter(r => scheduleId == null || r.scheduleId === scheduleId);
    const best = list.slice().sort((a, b) => impact[kind](b) - impact[kind](a))[0];
    if (!best || impact[kind](best) <= 0) continue;
    const p = idx.get(best.rosterId);
    out.push({
      kind, rosterId: best.rosterId, key: p?.key || null,
      name: L.statName(league, best, idx), team: C.teamRef(league, best.teamId).abbr, teamId: best.teamId,
      line: lineFor[kind](best), score: impact[kind](best), row: best,
    });
  }
  return out.sort((a, b) => b.score - a.score);
}

// ─── Game stories ──────────────────────────────────────────────────────────

// Record before this game: the previous snapshot when it is exactly one game
// behind, else the result backed out of current standings. Null unless the
// standings are known to match this week's results.
function preGameRecord(prev, cur, teamId, g) {
  if (g.stage !== 'reg' || g.week >= 19 || cur.standingsFresh === false) return null;
  const cs = cur.standings[teamId];
  if (!cs) return null;
  const ps = prev?.standings?.[teamId];
  const total = s => s.w + s.l + s.t;
  if (ps && total(ps) === total(cs) - 1) return { w: ps.w, l: ps.l, t: ps.t };
  const won = (g.homeId === teamId ? g.homeScore > g.awayScore : g.awayScore > g.homeScore);
  const tie = g.homeScore === g.awayScore;
  return { w: cs.w - (won && !tie ? 1 : 0), l: cs.l - (!won && !tie ? 1 : 0), t: cs.t - (tie ? 1 : 0) };
}

function gameStory(prev, cur, g, idx) {
  const label = L.weekLabel(g.stage, g.week);
  const home = cur.teams[g.homeId], away = cur.teams[g.awayId];
  if (!home || !away) return null;
  const homeWon = g.homeScore > g.awayScore;
  const tie = g.homeScore === g.awayScore;
  const [wId, lId] = homeWon ? [g.homeId, g.awayId] : [g.awayId, g.homeId];
  const W = cur.teams[wId], Lt = cur.teams[lId];
  const ws = Math.max(g.homeScore, g.awayScore), ls = Math.min(g.homeScore, g.awayScore);
  const margin = ws - ls;

  const flags = [];
  const wPre = preGameRecord(prev, cur, wId, g), lPre = preGameRecord(prev, cur, lId, g);
  const pct = r => (r && r.w + r.l + r.t ? (r.w + r.t / 2) / (r.w + r.l + r.t) : null);
  const ovrGap = (Lt.ovr ?? 0) - (W.ovr ?? 0);
  const recGap = pct(lPre) != null && pct(wPre) != null && lPre.w + lPre.l >= 3 ? pct(lPre) - pct(wPre) : 0;
  if (!tie && (ovrGap >= 4 || recGap >= 0.25)) flags.push('upset');
  if (tie) flags.push('tie');
  else if (margin <= 3) flags.push('nail-biter');
  if (margin >= 28) flags.push('blowout');
  if (!tie && ls === 0) flags.push('shutout');
  if (ws + ls >= 70) flags.push('shootout');
  if (g.gotw) flags.push('game-of-the-week');
  if (g.week >= 19) flags.push('playoffs');
  const humans = [home, away].filter(t => t.owner).length;

  let score = 25 + humans * 8;
  if (flags.includes('upset')) score += 25;
  if (flags.includes('nail-biter')) score += 15;
  if (flags.includes('blowout')) score += 10;
  if (flags.includes('shutout')) score += 15;
  if (flags.includes('shootout')) score += 10;
  if (flags.includes('game-of-the-week')) score += 15;
  if (flags.includes('playoffs')) score += 25;

  const verb = tie ? 'tie' : ls === 0 ? 'blank' : flags.includes('upset') ? 'stun'
    : margin >= 28 ? 'rout' : margin >= 17 ? 'roll past' : margin <= 3 ? 'edge' : 'beat';
  const headline = tie
    ? `${away.nickname} and ${home.nickname} tie ${ws}-${ls}`
    : `${W.nickname} ${verb} ${Lt.nickname} ${ws}-${ls}`;

  const performers = topPerformers(cur, g, g.scheduleId, idx);
  return {
    id: `game:${g.key}`,
    type: 'game',
    category: flags.includes('upset') ? 'UPSET' : flags.includes('playoffs') ? 'PLAYOFFS' : 'FINAL',
    score: clamp(score, 0, 100),
    headline,
    teams: [g.awayId, g.homeId],
    players: performers.map(p => p.key).filter(Boolean),
    week: { seasonIndex: g.seasonIndex, stage: g.stage, week: g.week },
    facts: {
      week: label,
      away: { team: `${away.city} ${away.nickname}`, abbr: away.abbr, owner: away.owner || null, score: g.awayScore, recordAfter: L.recordOf(cur, g.awayId) || null },
      home: { team: `${home.city} ${home.nickname}`, abbr: home.abbr, owner: home.owner || null, score: g.homeScore, recordAfter: L.recordOf(cur, g.homeId) || null },
      winner: tie ? null : W.nickname,
      margin,
      flags,
      topPerformers: performers.map(p => `${p.name} (${p.team}): ${p.line}`),
    },
    card: C.game(cur, g, label.toUpperCase(), performers),
  };
}

// ─── Individual performances and milestones ────────────────────────────────
const THRESHOLDS = [
  ['passing', 'passYds', 350, 'passing yards'], ['passing', 'passTDs', 4, 'passing touchdowns'],
  ['rushing', 'rushYds', 150, 'rushing yards'], ['rushing', 'rushTDs', 3, 'rushing touchdowns'],
  ['receiving', 'recYds', 150, 'receiving yards'], ['receiving', 'recTDs', 3, 'receiving touchdowns'],
  ['defense', 'defSacks', 3, 'sacks'], ['defense', 'defInts', 2, 'interceptions'], ['defense', 'defTDs', 1, 'defensive touchdowns'],
  ['defense', 'defTotalTackles', 13, 'tackles'], ['defense', 'defForcedFum', 2, 'forced fumbles'],
  ['kicking', 'fGLongest', 55, 'yard field goal'], ['punting', 'puntLongest', 65, 'yard punt'],
];
// Rushing plus receiving yards in one game.
const ALL_PURPOSE_MIN = 200;

function performanceStories(cur, wk, idx) {
  const rows = weekRows(cur, wk);
  const byPlayer = new Map();
  for (const [kind, field, min, label] of THRESHOLDS) {
    for (const r of rows[kind] || []) {
      if (n(r[field]) < min) continue;
      const e = byPlayer.get(r.rosterId) || { row: r, hits: [], kinds: new Set(), score: 0 };
      e.hits.push({ field, value: n(r[field]), label });
      e.kinds.add(kind);
      e.score += 30 + Math.min(30, ((n(r[field]) - min) / Math.max(1, min)) * 60);
      byPlayer.set(r.rosterId, e);
    }
  }
  // All-purpose: rushing and receiving yards together, for the back who did both.
  const scrimmage = new Map();
  for (const kind of ['rushing', 'receiving']) {
    for (const r of rows[kind] || []) {
      const field = kind === 'rushing' ? 'rushYds' : 'recYds';
      const e = scrimmage.get(r.rosterId) || { row: r, yds: 0, kinds: new Set() };
      e.yds += n(r[field]);
      e.kinds.add(kind);
      scrimmage.set(r.rosterId, e);
    }
  }
  for (const [rosterId, x] of scrimmage) {
    if (x.kinds.size < 2 || x.yds < ALL_PURPOSE_MIN) continue;
    const e = byPlayer.get(rosterId) || { row: x.row, hits: [], kinds: new Set(), score: 0 };
    e.hits.push({ field: 'scrimmageYds', value: x.yds, label: 'yards from scrimmage' });
    for (const k of x.kinds) e.kinds.add(k);
    e.score += 30 + Math.min(30, ((x.yds - ALL_PURPOSE_MIN) / ALL_PURPOSE_MIN) * 60);
    byPlayer.set(rosterId, e);
  }
  const out = [];
  for (const [rosterId, e] of byPlayer) {
    const p = idx.get(rosterId);
    const name = L.statName(cur, e.row, idx);
    const team = C.teamRef(cur, e.row.teamId);
    const top = e.hits.sort((a, b) => b.value - a.value)[0];
    const line = [...e.kinds].filter(k => lineFor[k]).map(k => lineFor[k](rows[k].find(r => r.rosterId === rosterId))).join('; ');
    const headline = top.field === 'fGLongest' ? `${name} drills a ${top.value}-yard field goal`
      : top.field === 'puntLongest' ? `${name} booms a ${top.value}-yard punt`
        : `${name} piles up ${top.value} ${top.label}`;
    out.push({
      id: `perf:${wk.seasonIndex}-${wk.stage}-${wk.week}-${rosterId}`,
      type: 'performance',
      category: 'BIG GAME',
      score: clamp(e.score, 0, 80),
      headline,
      teams: [e.row.teamId],
      players: p ? [p.key] : [],
      week: wk,
      facts: { player: name, position: p?.pos || null, team: team.name, statLine: line || `${top.value} ${top.label}`, highlights: e.hits.map(h => `${h.value} ${h.label}`) },
      card: p ? C.playerCard(cur, p, line, 'BIG GAME') : C.headline('BIG GAME', headline, [e.row.teamId], cur),
    });
  }
  return out;
}

const MILESTONES = [
  ['passYds', [1000, 2000, 3000, 4000, 5000], 'passing yards'], ['passTDs', [10, 20, 30, 40, 50], 'passing touchdowns'],
  ['rushYds', [500, 1000, 1500, 2000], 'rushing yards'], ['rushTDs', [10, 15, 20], 'rushing touchdowns'],
  ['recYds', [500, 1000, 1500, 2000], 'receiving yards'], ['recTDs', [10, 15, 20], 'receiving touchdowns'],
  ['defSacks', [5, 10, 15, 20], 'sacks'], ['defInts', [5, 8, 10], 'interceptions'],
  ['defTotalTackles', [50, 100, 150], 'tackles'],
];

function milestoneStories(cur, wk, idx) {
  if (!wk || wk.stage !== 'reg' || wk.week >= 19) return [];
  const before = L.seasonTotals(cur, wk.seasonIndex, 'reg', wk.week - 1);
  const after = L.seasonTotals(cur, wk.seasonIndex, 'reg', wk.week);
  const out = [];
  for (const [rosterId, t] of Object.entries(after)) {
    const b = before[rosterId] || {};
    for (const [field, marks, label] of MILESTONES) {
      const crossed = marks.filter(m => n(b[field]) < m && n(t[field]) >= m).pop();
      if (!crossed) continue;
      const p = idx.get(Number(rosterId));
      const name = p?.name || t.name;
      out.push({
        id: `milestone:${wk.seasonIndex}-${rosterId}-${field}-${crossed}`,
        type: 'milestone',
        category: 'MILESTONE',
        score: 30 + marks.indexOf(crossed) * 6,
        headline: `${name} passes ${crossed.toLocaleString('en-US')} ${label}`,
        teams: [t.teamId],
        players: p ? [p.key] : [],
        week: wk,
        facts: { player: name, team: C.teamRef(cur, t.teamId).name, stat: label, milestone: crossed, seasonTotal: n(t[field]), games: t.games },
        card: C.headline('MILESTONE', `${name}: ${n(t[field]).toLocaleString('en-US')} ${label.toUpperCase()}`, [t.teamId], cur),
      });
    }
  }
  return out;
}

// Season pace: a 17-game projection past a big round number, from week 4 on
// (pace means nothing over a couple of games). Each mark makes one story a
// season per player, so a back on pace for 2,000 yards isn't news every week.
const PACE_GAMES = 17;
const PACE_MIN_GAMES = 4;
const PACE = [
  ['passYds', [4500, 5000, 5500], 'passing yards'], ['passTDs', [40, 50], 'passing touchdowns'],
  ['rushYds', [1500, 2000], 'rushing yards'], ['rushTDs', [15, 20], 'rushing touchdowns'],
  ['recYds', [1500, 2000], 'receiving yards'], ['recTDs', [15, 20], 'receiving touchdowns'],
  ['defSacks', [15, 20, 25], 'sacks'], ['defInts', [8, 10], 'interceptions'], ['defTotalTackles', [150, 175], 'tackles'],
];

function paceStories(cur, wk, idx) {
  if (!wk || wk.stage !== 'reg' || wk.week >= 19) return [];
  const totals = L.seasonTotals(cur, wk.seasonIndex, 'reg', wk.week);
  const out = [];
  for (const [rosterId, t] of Object.entries(totals)) {
    if (t.games < PACE_MIN_GAMES) continue;
    for (const [field, marks, label] of PACE) {
      const total = n(t[field]);
      const pace = Math.round((total / t.games) * PACE_GAMES);
      const mark = marks.filter(m => pace >= m && total < m).pop();
      if (!mark) continue;
      const p = idx.get(Number(rosterId));
      const name = p?.name || t.name;
      out.push({
        id: `pace:${wk.seasonIndex}-${rosterId}-${field}-${mark}`,
        type: 'pace',
        category: 'ON PACE',
        score: 28 + marks.indexOf(mark) * 6,
        headline: `${name} is on pace for ${pace.toLocaleString('en-US')} ${label}`,
        teams: [t.teamId],
        players: p ? [p.key] : [],
        week: wk,
        facts: { player: name, team: C.teamRef(cur, t.teamId).name, stat: label, seasonTotal: total, games: t.games, pace, paceOver: PACE_GAMES, mark },
        card: C.headline('ON PACE', `${name}: ${total.toLocaleString('en-US')} ${label.toUpperCase()} IN ${t.games} GAMES, ON PACE FOR ${pace.toLocaleString('en-US')}`, [t.teamId], cur),
      });
    }
  }
  return out;
}

// Record chases from the HFL Hub's record books (Hub feed recordChases): a
// record broken, or a season total close to or on pace past a mark. Each
// level is its own story, once, so a chase is news when it starts, when it
// gets close and when the record falls. `book` names which record book.
const CHASE_SCORE = { broken: 75, close: 55, watch: 38 };
function recordStories(chases, cur, wk) {
  const byAbbr = {};
  for (const t of Object.values(cur?.teams || {})) byAbbr[L.canonAbbr(t.abbr)] = t.id;
  const fmt = v => Number(v).toLocaleString('en-US');
  // The Hub measures every game against the record as it stood before this
  // season, so four 12-tackle games all "break" an 11-tackle record. Only
  // the best of them holds it now: one broken story per record.
  const best = new Map();
  for (const c of chases || []) {
    if (c?.level !== 'broken') continue;
    const k = `${c.label}|${c.scope}|${c.mark?.book}`;
    if (!best.has(k) || Number(c.value) > Number(best.get(k).value)) best.set(k, c);
  }
  const out = [];
  for (const c of chases || []) {
    if (!c?.player || !c.label || !c.mark) continue;
    if (c.level === 'broken' && best.get(`${c.label}|${c.scope}|${c.mark.book}`) !== c) continue;
    const teamId = byAbbr[L.canonAbbr(c.team)] ?? null;
    const book = c.mark.book === 'NeonSportz' ? 'NeonSportz-era' : 'HFL Hub all-time';
    const scope = c.scope === 'game' ? 'single-game' : 'single-season';
    const holder = c.mark.holder ? `${c.mark.holder}${c.mark.when ? `, ${c.mark.when}` : ''}` : null;
    const markText = `the ${book} ${scope} ${c.label} record (${fmt(c.mark.value)}${holder ? `, ${holder}` : ''})`;
    const headline = c.level === 'broken' ? `${c.player} breaks the ${book} ${scope} ${c.label} record with ${fmt(c.value)} (old mark ${fmt(c.mark.value)}${holder ? `, ${holder}` : ''})`
      : c.level === 'close' ? `${c.player} is ${fmt(c.mark.value - c.value)} short of ${markText}`
        : `${c.player} is on pace to break ${markText}`;
    const slug = String(c.label).toLowerCase().replace(/[^a-z0-9]+/g, '-');
    out.push({
      id: `record:${wk ? wk.seasonIndex : 'x'}-${c.player}-${slug}-${c.scope}-${c.mark.book}-${c.level}`.slice(0, 160),
      type: c.level === 'broken' ? 'record' : 'record_chase',
      category: c.level === 'broken' ? 'RECORD' : 'RECORD WATCH',
      score: CHASE_SCORE[c.level] || 35,
      headline,
      teams: teamId != null ? [teamId] : [],
      players: [],
      week: wk || null,
      facts: { player: c.player, position: c.position || null, team: c.team, stat: c.label, scope, level: c.level, value: c.value, pace: c.pace ?? null, record: c.mark.value, holder: c.mark.holder || null, when: c.mark.when || null, book: c.mark.book },
      card: C.headline(c.level === 'broken' ? 'RECORD' : 'RECORD WATCH', `${c.player.toUpperCase()}: ${fmt(c.value)} ${String(c.label).toUpperCase()} (RECORD ${fmt(c.mark.value)})`, teamId != null ? [teamId] : [], cur),
    });
  }
  return out;
}

// The HFL Sportsbook (Hub feed `sportsbook`): play money, HFL Bucks. Stories
// for the week's board, last week's upsets against the line, the biggest
// winning tickets and the season's leaders. Members are credited by their
// team's HFL coach name only (lib/coaches.js). Never betting advice.
function sportsbookStories(sb, cur, creditFor) {
  if (!sb) return [];
  const season = cur?.seasonIndex ?? 'x';
  const byAbbr = {};
  for (const t of Object.values(cur?.teams || {})) byAbbr[L.canonAbbr(t.abbr)] = t;
  const team = a => byAbbr[L.canonAbbr(a)] || null;
  const nick = a => team(a)?.nickname || a;
  const ids = (...as) => as.map(a => team(a)?.id).filter(v => v != null);
  const bucks = v => `${Number(v).toLocaleString('en-US')} HFL Bucks`;
  const pts = v => (Number.isInteger(v) ? String(v) : String(v));
  const out = [];
  const lines = (sb.lines || []).filter(l => l.favorite && l.spread != null);
  if (lines.length) {
    const big = [...lines].sort((a, b) => b.spread - a.spread)[0];
    const close = [...lines].sort((a, b) => a.spread - b.spread)[0];
    const dog = big.favorite === big.home ? big.away : big.home;
    out.push({
      id: `odds:${season}-${sb.week}`,
      type: 'odds',
      category: 'THE LINE',
      score: 32,
      headline: `The HFL Sportsbook makes the ${nick(big.favorite)} ${pts(big.spread)}-point favorites over the ${nick(dog)}`,
      teams: ids(big.favorite, dog),
      players: [],
      week: null,
      facts: {
        book: 'HFL Sportsbook (play money, HFL Bucks)', week: sb.week,
        biggestFavorite: { favorite: nick(big.favorite), underdog: nick(dog), spread: big.spread, favoriteWinPct: big.favoriteWinPct },
        closestGame: close !== big ? { away: nick(close.away), home: nick(close.home), favorite: nick(close.favorite), spread: close.spread, total: close.total } : null,
        lines: lines.slice(0, 16).map(l => `${nick(l.away)} at ${nick(l.home)}: ${nick(l.favorite)} -${pts(l.spread)}${l.total != null ? `, total ${pts(l.total)}` : ''}`),
      },
      card: C.headline('THE LINE', `WEEK ${sb.week}: ${nick(big.favorite).toUpperCase()} -${pts(big.spread)} VS ${nick(dog).toUpperCase()}`, ids(big.favorite, dog), cur),
    });
  }
  for (const u of sb.upsets || []) {
    out.push({
      id: `upset:${season}-${sb.lastWeek}-${u.winner}-${u.loser}`,
      type: 'upset',
      category: 'UPSET',
      score: 36 + Math.min(24, Number(u.spread) * 2),
      headline: `The ${nick(u.winner)} win ${u.winnerScore}-${u.loserScore} as ${pts(u.spread)}-point underdogs against the ${nick(u.loser)}`,
      teams: ids(u.winner, u.loser),
      players: [],
      week: null,
      facts: { book: 'HFL Sportsbook closing line', week: sb.lastWeek, winner: nick(u.winner), loser: nick(u.loser), score: `${u.winnerScore}-${u.loserScore}`, underdogBy: u.spread },
      card: C.headline('UPSET', `${nick(u.winner).toUpperCase()} (+${pts(u.spread)}) ${u.winnerScore}, ${nick(u.loser).toUpperCase()} ${u.loserScore}`, ids(u.winner, u.loser), cur),
    });
  }
  (sb.bigWins || []).slice(0, 1).forEach(w => {
    const who = creditFor(w.team);
    const name = who.team ? who.who : 'A bettor';
    const ticket = w.kind === 'parlay' ? `a ${w.legs}-leg parlay` : 'a single';
    out.push({
      id: `bettor:${season}-${sb.lastWeek}`,
      type: 'bettor',
      category: 'BIG WIN',
      score: 30 + (w.kind === 'parlay' ? Math.min(15, w.legs * 3) : 0),
      headline: `${name} cashes ${ticket} for ${bucks(w.profit)}`,
      teams: ids(w.team),
      players: [],
      week: null,
      facts: { book: 'HFL Sportsbook (play money, HFL Bucks)', week: sb.lastWeek, bettor: name, ticket, profit: w.profit },
      card: C.headline('BIG WIN', `${(who.team ? who.short : 'A BETTOR').toUpperCase()}: +${bucks(w.profit).toUpperCase()}`, ids(w.team), cur),
    });
  });
  const lead = (sb.leaders || [])[0];
  if (lead && lead.profit > 0) {
    const who = creditFor(lead.team);
    const name = who.team ? who.who : 'A member';
    out.push({
      id: `bookleader:${season}-${sb.week}-${lead.team || 'x'}`,
      type: 'book_leader',
      category: 'SPORTSBOOK',
      score: 26,
      headline: `${name} leads the HFL Sportsbook, up ${bucks(lead.profit)} on the season`,
      teams: ids(lead.team),
      players: [],
      week: null,
      facts: { book: 'HFL Sportsbook (play money, HFL Bucks)', leader: name, profit: lead.profit, record: `${lead.won}-${lead.lost}`, chasers: (sb.leaders || []).slice(1).map(r => ({ who: creditFor(r.team).team ? creditFor(r.team).who : 'a member', profit: r.profit })) },
      card: C.headline('SPORTSBOOK', `${(who.team ? who.short : 'A MEMBER').toUpperCase()} LEADS: +${bucks(lead.profit).toUpperCase()} (${lead.won}-${lead.lost})`, ids(lead.team), cur),
    });
  }
  return out;
}

// Play-along: the Hub's pick'em (feed `pickem`). Members are counted by
// team, named by HFL coach name only (lib/coaches.js). Splits exist only
// for locked games, so none of this can steer a pick.
//   upset_watch      a locked, unplayed game where most members took the book's underdog
//   lock_of_the_week the week's most lopsided locked game
//   crowd_upset      last week's game most members got wrong
//   pickem_leaders   last week's best card, the season leaders and Beat Jenna
//   gotw_vote        the members' Game of the Week vote against the result
const PICKEM = { minPickers: 4, lockPickers: 5, upsetShare: 0.6, lockShare: 0.7, crowdShare: 0.65 };
function pickemStories(pk, sb, cur, creditFor) {
  if (!pk?.week) return [];
  const season = pk.season ?? 'x';
  const byAbbr = {};
  for (const t of Object.values(cur?.teams || {})) byAbbr[L.canonAbbr(t.abbr)] = t;
  const team = a => byAbbr[L.canonAbbr(a)] || null;
  const nick = a => team(a)?.nickname || a;
  const ids = (...as) => as.map(a => team(a)?.id).filter(v => v != null);
  const pct = (a, b) => Math.round((100 * a) / b);
  const coach = a => { const c = creditFor(a); return c.team ? c : null; };
  const split = g => { const total = (g.picks?.away || 0) + (g.picks?.home || 0); return { total, away: g.picks?.away || 0, home: g.picks?.home || 0 }; };
  const side = (g, s) => (s === 'away' ? g.away : g.home);
  const out = [];

  const live = (pk.games || []).filter(g => g.locked && !g.final && g.picks);
  const lineFor = g => (sb?.week === pk.week ? (sb.lines || []).find(l => L.canonAbbr(l.away) === L.canonAbbr(g.away) && L.canonAbbr(l.home) === L.canonAbbr(g.home)) : null);
  const watch = live.map(g => {
    const l = lineFor(g);
    if (!l?.favorite || !l.spread) return null;
    const s = split(g);
    const dogSide = L.canonAbbr(l.favorite) === L.canonAbbr(g.home) ? 'away' : 'home';
    return s.total >= PICKEM.minPickers && s[dogSide] / s.total >= PICKEM.upsetShare ? { g, l, s, dog: side(g, dogSide), fav: l.favorite, on: s[dogSide] } : null;
  }).filter(Boolean).sort((a, b) => b.on / b.s.total - a.on / a.s.total)[0];
  if (watch) {
    const { g, l, s, dog, fav, on } = watch;
    out.push({
      id: `upsetwatch:${season}-${pk.week}-${g.away}-${g.home}`, type: 'upset_watch', category: 'UPSET WATCH', score: 34,
      headline: `${on} of ${s.total} pick'em players take the ${nick(dog)} over the ${nick(fav)}, ${l.spread}-point favorites`,
      teams: ids(dog, fav), players: [], week: null,
      facts: { source: "HFL Hub pick'em (picks locked) and the HFL Sportsbook line", week: pk.week, underdog: nick(dog), favorite: nick(fav), spread: l.spread, onUnderdog: on, pickers: s.total, share: `${pct(on, s.total)}%`, played: false },
      card: C.headline('UPSET WATCH', `${pct(on, s.total)}% ON ${nick(dog).toUpperCase()} (+${l.spread})`, ids(dog, fav), cur),
    });
  }

  const lock = live.map(g => { const s = split(g); const top = s.home >= s.away ? 'home' : 'away'; return { g, s, top, share: s.total ? s[top] / s.total : 0 }; })
    .filter(x => x.s.total >= PICKEM.lockPickers && x.share >= PICKEM.lockShare)
    .sort((a, b) => b.share - a.share || b.s.total - a.s.total)[0];
  if (lock) {
    const pick = side(lock.g, lock.top);
    const other = side(lock.g, lock.top === 'home' ? 'away' : 'home');
    out.push({
      id: `lock:${season}-${pk.week}`, type: 'lock_of_the_week', category: 'LOCK OF THE WEEK', score: 30,
      headline: `The league's lock of Week ${pk.week}: ${lock.s[lock.top]} of ${lock.s.total} pick'em players take the ${nick(pick)} over the ${nick(other)}`,
      teams: ids(pick, other), players: [], week: null,
      facts: { source: "HFL Hub pick'em (picks locked)", week: pk.week, pick: nick(pick), opponent: nick(other), on: lock.s[lock.top], pickers: lock.s.total, share: `${pct(lock.s[lock.top], lock.s.total)}%`, played: false },
      card: C.headline('LOCK OF THE WEEK', `${pct(lock.s[lock.top], lock.s.total)}% ON THE ${nick(pick).toUpperCase()}`, ids(pick, other), cur),
    });
  }

  if (pk.lastWeek) {
    const crowd = (pk.lastWeekGames || []).filter(g => g.final && g.winner && g.picks).map(g => {
      const s = split(g);
      const loserSide = L.canonAbbr(g.winner) === L.canonAbbr(g.home) ? 'away' : 'home';
      return { g, s, loser: side(g, loserSide), wrong: s[loserSide] };
    }).filter(x => x.s.total >= PICKEM.minPickers && x.wrong / x.s.total >= PICKEM.crowdShare)
      .sort((a, b) => b.wrong / b.s.total - a.wrong / a.s.total)[0];
    if (crowd) {
      const { g, s, loser, wrong } = crowd;
      const score = g.homeScore != null && g.awayScore != null ? `${Math.max(g.homeScore, g.awayScore)}-${Math.min(g.homeScore, g.awayScore)}` : null;
      out.push({
        id: `crowdupset:${season}-${pk.lastWeek}-${g.away}-${g.home}`, type: 'crowd_upset', category: "PICK'EM", score: 32,
        headline: `The ${nick(g.winner)} beat the ${nick(loser)}${score ? ` ${score}` : ''}; ${wrong} of ${s.total} pick'em players had the ${nick(loser)}`,
        teams: ids(g.winner, loser), players: [], week: null,
        facts: { source: "HFL Hub pick'em", week: pk.lastWeek, winner: nick(g.winner), loser: nick(loser), score, pickedLoser: wrong, pickers: s.total, share: `${pct(wrong, s.total)}%` },
        card: C.headline("PICK'EM", `${pct(wrong, s.total)}% HAD THE ${nick(loser).toUpperCase()}`, ids(g.winner, loser), cur),
      });
    }

    const best = (pk.weekLeaders || [])[0];
    const c = best && coach(best.team);
    if (c) {
      const tied = pk.weekLeaders.filter(r => r.correct === best.correct && r.graded === best.graded).map(r => coach(r.team)).filter(Boolean);
      const lead = (pk.standings || [])[0];
      const lc = lead && coach(lead.team);
      const bj = pk.beatJenna;
      out.push({
        id: `pickemleaders:${season}-${pk.lastWeek}`, type: 'pickem_leaders', category: "PICK'EM", score: 26,
        headline: tied.length > 1
          ? `${tied.map(x => x.short).join(' and ')} share Week ${pk.lastWeek}'s best pick'em card at ${best.correct} of ${best.graded}`
          : `${c.who} has Week ${pk.lastWeek}'s best pick'em card, ${best.correct} of ${best.graded}`,
        teams: ids(...pk.weekLeaders.filter(r => r.correct === best.correct).map(r => r.team)), players: [], week: null,
        facts: {
          source: "HFL Hub pick'em", week: pk.lastWeek,
          weekBest: tied.map(x => x.who), record: `${best.correct}-${best.graded - best.correct}`,
          seasonLeader: lc ? { who: lc.who, record: `${lead.correct}-${lead.graded - lead.correct}`, streak: lead.streak } : null,
          beatJenna: bj ? { jenna: `${bj.jenna.correct}-${bj.jenna.wrong}`, members: bj.leaders.map(m => ({ who: coach(m.team)?.who || 'a member', record: `${m.correct}-${m.wrong}`, weeksBeatJenna: m.beatJenna })) } : null,
        },
        card: C.headline("PICK'EM", `WEEK ${pk.lastWeek}: ${c.short.toUpperCase()} ${best.correct}-${best.graded - best.correct}`, ids(best.team), cur),
      });
    }
  }

  const v = pk.gotwVote;
  if (v?.final && v.winner && v.votes.away + v.votes.home >= 3) {
    const total = v.votes.away + v.votes.home;
    const crowdPick = v.votes.home >= v.votes.away ? v.home : v.away;
    const tie = v.votes.home === v.votes.away;
    const right = !tie && L.canonAbbr(crowdPick) === L.canonAbbr(v.winner);
    const loser = L.canonAbbr(v.winner) === L.canonAbbr(v.home) ? v.away : v.home;
    out.push({
      id: `gotwvote:${season}-${v.week}`, type: 'gotw_vote', category: 'GAME OF THE WEEK', score: 28,
      headline: tie
        ? `The league split ${v.votes.away}-${v.votes.home} on the Game of the Week; the ${nick(v.winner)} beat the ${nick(loser)}`
        : `${Math.max(v.votes.away, v.votes.home)} of ${total} members voted for the ${nick(crowdPick)} in the Game of the Week, and ${right ? 'they were right' : `the ${nick(v.winner)} won`}`,
      teams: ids(v.away, v.home), players: [], week: null,
      facts: { source: 'HFL Hub Game of the Week vote', week: v.week, away: nick(v.away), home: nick(v.home), votes: { [nick(v.away)]: v.votes.away, [nick(v.home)]: v.votes.home }, winner: nick(v.winner), crowdRight: tie ? null : right },
      card: C.headline('GAME OF THE WEEK', `VOTE ${v.votes.away}-${v.votes.home} · ${nick(v.winner).toUpperCase()} WON`, ids(v.away, v.home), cur),
    });
  }
  return out;
}

// The anchors' own game calls (graded receipts, `{kind:'game'}`) against the
// members' pick'em this season. `calls` = [{ name, status: 'right'|'wrong' }].
function anchorsVsMembersStory(pk, calls, cur) {
  const graded = (calls || []).filter(c => c.status === 'right' || c.status === 'wrong');
  const standings = (pk?.standings || []).filter(r => r.graded > 0);
  if (!pk?.lastWeek || graded.length < 5 || !standings.length) return [];
  const right = graded.filter(c => c.status === 'right').length;
  const desk = Math.round((100 * right) / graded.length);
  const lead = standings[0];
  const leadPct = Math.round((100 * lead.correct) / lead.graded);
  const allC = standings.reduce((s, r) => s + r.correct, 0);
  const allG = standings.reduce((s, r) => s + r.graded, 0);
  const avg = Math.round((100 * allC) / allG);
  const byName = {};
  for (const c of graded) { const b = byName[c.name] ||= { right: 0, wrong: 0 }; b[c.status]++; }
  const verdict = desk > avg ? 'ahead of' : desk < avg ? 'behind' : 'level with';
  return [{
    id: `anchorsvsmembers:${pk.season ?? 'x'}-${pk.lastWeek}`, type: 'anchors_vs_members', category: 'THE RECEIPTS', score: 24,
    headline: `The HFL-NN desk is ${right}-${graded.length - right} on its game calls, ${verdict} the league's pick'em players at ${avg}%`,
    teams: [], players: [], week: null,
    facts: {
      source: "HFL-NN graded game calls and the HFL Hub pick'em standings", throughWeek: pk.lastWeek,
      desk: { record: `${right}-${graded.length - right}`, pct: `${desk}%`, byAnchor: Object.entries(byName).map(([name, r]) => `${name} ${r.right}-${r.wrong}`) },
      members: { average: `${avg}%`, leaderPct: `${leadPct}%`, leaderRecord: `${lead.correct}-${lead.graded - lead.correct}`, qualified: standings.length },
      note: 'Anchors make a handful of calls; members pick every game, so compare percentages, not totals.',
    },
    card: C.headline('THE RECEIPTS', `DESK ${desk}% · MEMBERS ${avg}% · LEADER ${leadPct}%`, [], cur),
  }];
}

// Release R: the Hub's Game of the Week with its series (feed
// gamesOfTheWeek[].rivalry): the all-time series by franchise, the playoff
// history and the two coaches' head-to-head across every team they've run.
// Only for a pick still to be played, once per game. Coaches by HFL coach
// name only (lib/coaches.js).
function rivalryStories(hub, cur, creditFor) {
  const byAbbr = {};
  for (const t of Object.values(cur?.teams || {})) byAbbr[L.canonAbbr(t.abbr)] = t;
  const team = a => byAbbr[L.canonAbbr(a)] || null;
  const nick = a => team(a)?.nickname || a;
  const ids = (...as) => as.map(a => team(a)?.id).filter(v => v != null);
  const rec = (a, b, t) => `${Math.max(a, b)}-${Math.min(a, b)}${t ? `-${t}` : ''}`;
  const out = [];
  for (const g of hub?.gamesOfTheWeek || []) {
    const r = g.rivalry;
    if (!r || g.season == null) continue;
    const seasonIndex = g.season - 1;
    const game = L.gamesForWeek(cur, seasonIndex, g.stage, g.week)
      .find(x => [L.canonAbbr(cur.teams[x.awayId]?.abbr), L.canonAbbr(cur.teams[x.homeId]?.abbr)].sort().join('|') === [g.away, g.home].map(L.canonAbbr).sort().join('|'));
    if (!game || game.played) continue;
    const series = r.games > 0 && r.notable;
    const hc = creditFor(r.home); const ac = creditFor(r.away);
    const coaches = r.coaches && hc.team && ac.team ? r.coaches : null;
    if (!series && !coaches) continue;
    const lead = r.homeWins === r.awayWins ? null : (r.homeWins > r.awayWins ? r.home : r.away);
    const seriesLine = r.games === 0 ? 'their first meeting'
      : lead ? `the ${nick(lead)} lead the all-time series ${rec(r.homeWins, r.awayWins, r.ties)}`
      : `the all-time series is tied ${rec(r.homeWins, r.awayWins, r.ties)}`;
    const coachLead = coaches && coaches.homeWins !== coaches.awayWins ? (coaches.homeWins > coaches.awayWins ? hc : ac) : null;
    const coachOther = coachLead === hc ? ac : hc;
    const coachLine = coaches
      ? (coachLead ? `${coachLead.short} is ${rec(coaches.homeWins, coaches.awayWins, coaches.ties)} against ${coachOther.short} with any team` : `${hc.short} and ${ac.short} are ${rec(coaches.homeWins, coaches.awayWins, coaches.ties)} against each other with any team`)
      : null;
    out.push({
      id: `rivalry:${g.season}-${g.stage}${g.week}-${L.canonAbbr(g.away)}-${L.canonAbbr(g.home)}`,
      type: 'rivalry', category: 'RIVALRY', score: 30 + Math.min(12, r.games) + (r.playoffMeetings.length ? 6 : 0) + (coaches ? 4 : 0),
      headline: `Game of the Week: the ${nick(g.away)} at the ${nick(g.home)}, and ${series ? seriesLine : coachLine}`,
      teams: ids(g.away, g.home), players: [], week: null,
      facts: {
        source: 'HFL Hub game history, every Madden title (meetings before this game)', week: g.week, away: nick(g.away), home: nick(g.home),
        series: r.games ? { meetings: r.games, [nick(r.home)]: r.homeWins, [nick(r.away)]: r.awayWins, ties: r.ties } : 'first meeting',
        streak: r.streak && r.streak.length > 1 ? `the ${nick(r.streak.team)} have won ${r.streak.length} straight` : null,
        lastMeeting: r.last ? `Season ${r.last.season}, ${r.last.label}: ${nick(r.last.away)} ${r.last.awayScore}, ${nick(r.last.home)} ${r.last.homeScore}` : null,
        playoffMeetings: r.playoffMeetings.map(m => `Season ${m.season}, ${m.label}: ${nick(m.away)} ${m.awayScore}, ${nick(m.home)} ${m.homeScore}`),
        coaches: coaches ? { line: coachLine, meetings: coaches.games, playoffMeetings: coaches.playoffGames, [hc.who]: coaches.homeWins, [ac.who]: coaches.awayWins, note: 'across every team each coach has run' } : null,
      },
      card: C.headline('RIVALRY', `${nick(g.away).toUpperCase()} AT ${nick(g.home).toUpperCase()}: ${r.games ? (lead ? `${nick(lead).toUpperCase()} LEAD ${rec(r.homeWins, r.awayWins, r.ties)}` : `TIED ${rec(r.homeWins, r.awayWins, r.ties)}`) : 'FIRST MEETING'}`, ids(g.away, g.home), cur),
    });
  }
  return out;
}

// A rookie or fantasy draft imported on the HFL Hub (feed `draft`): the
// first pick, the first round, and the steal of the draft, once per draft.
// GMs are named by HFL coach name only (lib/coaches.js).
function draftStories(d, cur, creditFor) {
  if (!d?.id || !d.firstRound?.length) return [];
  const byAbbr = {};
  for (const t of Object.values(cur?.teams || {})) byAbbr[L.canonAbbr(t.abbr)] = t;
  const team = a => byAbbr[L.canonAbbr(a)] || null;
  const nick = a => team(a)?.nickname || a;
  const ids = (...as) => as.map(a => team(a)?.id).filter(v => v != null);
  const who = p => `${p.player} (${[p.position, p.ovr != null ? `${p.ovr} OVR` : null].filter(Boolean).join(', ')})`;
  const line = p => `${p.overall}. ${nick(p.team)}${p.via ? ` (via ${nick(p.via)})` : ''}: ${p.player}, ${[p.position, p.ovr != null ? `${p.ovr} OVR` : null, p.age ? `age ${p.age}` : null, p.dev].filter(Boolean).join(', ')}`;
  const gm = a => { const c = creditFor(a); return c.team ? c.who : null; };
  const base = { players: [], week: null, category: 'THE DRAFT' };
  const out = [];
  const [top] = d.firstRound;
  out.push({
    ...base,
    id: `draftfeed:${d.id}:first`,
    type: 'draft_pick',
    score: 62,
    headline: `The ${nick(top.team)} take ${who(top)} first overall in the ${d.name}${top.via ? `, with the ${nick(top.via)}' pick` : ''}`,
    teams: ids(top.team, top.via),
    facts: { draft: d.name, kind: d.kind, pick: line(top), gm: gm(top.team) },
    card: C.headline('NO. 1 PICK', `${nick(top.team).toUpperCase()}: ${top.player.toUpperCase()}${top.position ? `, ${top.position}` : ''}`, ids(top.team), cur),
  });
  out.push({
    ...base,
    id: `draftfeed:${d.id}:round1`,
    type: 'draft_round',
    score: 46,
    headline: `Round 1 of the ${d.name}: ${d.firstRound.slice(0, 3).map(p => `${nick(p.team)} take ${p.player}`).join(', ')}`,
    teams: ids(...d.firstRound.slice(0, 4).map(p => p.team)),
    facts: { draft: d.name, kind: d.kind, rounds: d.rounds, picks: d.picks, firstRound: d.firstRound.map(line), gms: [...new Set(d.firstRound.map(p => gm(p.team)).filter(Boolean))] },
    card: C.headline('ROUND 1', d.firstRound.slice(0, 5).map(p => `${p.overall}. ${nick(p.team).toUpperCase()}: ${p.player.toUpperCase()}`).join(' • '), ids(...d.firstRound.slice(0, 5).map(p => p.team)), cur),
  });
  const [steal] = d.steals || [];
  if (steal && steal.ovr != null) {
    out.push({
      ...base,
      id: `draftfeed:${d.id}:steal`,
      type: 'draft_steal',
      score: 42,
      headline: `Steal of the ${d.name}? The ${nick(steal.team)} get ${who(steal)} in round ${steal.round}`,
      teams: ids(steal.team),
      facts: { draft: d.name, kind: d.kind, pick: line(steal), round: steal.round, gm: gm(steal.team), otherSteals: (d.steals || []).slice(1).map(line) },
      card: C.headline('STEAL', `${steal.player.toUpperCase()} (${steal.ovr} OVR), ROUND ${steal.round}: ${nick(steal.team).toUpperCase()}`, ids(steal.team), cur),
    });
  }
  // The Hub's grades (the league's trade-value model, as /draft shows them):
  // the best classes and the value steals. Reaches stay in the facts for the
  // desk to weigh, never the headline: a grade is the model's opinion.
  const g = d.grades;
  if (g?.teams?.length) {
    const top = g.teams.slice(0, 3);
    out.push({
      ...base,
      id: `draftfeed:${d.id}:grades`,
      type: 'draft_grades',
      score: 44,
      headline: `${d.name} grades: ${top.map(t => `the ${nick(t.team)} ${t.letter}`).join(', ')}`,
      teams: ids(...top.map(t => t.team)),
      facts: {
        draft: d.name, kind: d.kind,
        source: 'HFL Hub /draft grades: the league\'s own trade-value model at draft day, so a grade is the model\'s opinion, not a verdict',
        grades: g.teams.map(t => `${nick(t.team)}: ${t.letter} (${t.picks} pick${t.picks === 1 ? '' : 's'})`),
        topGms: top.map(t => gm(t.team)).filter(Boolean),
        valueSteals: (g.steals || []).map(p => `${p.player}${p.position ? ` (${p.position})` : ''}, pick ${p.overall} to the ${nick(p.team)}: ${p.spots} picks later than his value`),
        valueReaches: (g.reaches || []).map(p => `${p.player}${p.position ? ` (${p.position})` : ''}, pick ${p.overall} by the ${nick(p.team)}: ${-p.spots} picks earlier than his value`),
      },
      card: C.headline('DRAFT GRADES', top.map(t => `${nick(t.team).toUpperCase()} ${t.letter}`).join(' • '), ids(...top.map(t => t.team)), cur),
    });
  }
  return out;
}

// The prospect class on the HFL Hub (feed `prospects`), before its draft:
// the top of the public board once per class, and each Top 5 projection.
// Only the public Draft Board's fields: projection, measurables, ranges.
const prospectLine = p => `${p.name}, ${p.position}${p.college ? `, ${p.college}` : ''}: projected ${p.projection || 'unprojected'}${p.age ? `, age ${p.age}` : ''}${p.height ? `, ${p.height}` : ''}${p.weight ? ` ${p.weight} lb` : ''}${p.archetype ? `, ${p.archetype}` : ''}${p.development ? `, ${p.development} development` : ''}${Object.keys(p.physicals || {}).length ? `; ${Object.entries(p.physicals).map(([k, v]) => `${k} ${v}`).join(', ')}` : ''}`;
const prospectKey = name => String(name || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
function prospectStories(c, cur) {
  if (!c?.players?.length || c.drafted) return [];
  const base = { players: [], week: null, teams: [], category: 'THE DRAFT' };
  const early = c.players.filter(p => /^(Top 5|Round 1)$/i.test(p.projection || ''));
  const board = (early.length ? early : c.players).slice(0, 12);
  const out = [{
    ...base,
    id: `prospects:${c.season}:board`,
    type: 'prospect_watch',
    score: 38,
    headline: `The ${c.name} is on the board: ${board.slice(0, 3).map(p => `${p.position} ${p.name}`).join(', ')} lead the projections`,
    facts: {
      class: c.name, prospects: c.total,
      source: 'The HFL Hub prospect board (public Draft Board fields; scouting ranges, not ratings). Listed by projection, then name: there is no consensus rank.',
      board: board.map(prospectLine),
    },
    card: C.headline('PROSPECT WATCH', board.slice(0, 4).map(p => `${p.position} ${p.name.toUpperCase()}`).join(' • '), [], cur),
  }];
  for (const p of c.players.filter(x => /^Top 5$/i.test(x.projection || '')).slice(0, 5)) {
    out.push({
      ...base,
      id: `prospects:${c.season}:${prospectKey(p.name)}`,
      type: 'prospect_watch',
      score: 28,
      headline: `Prospect watch: ${p.college ? `${p.college} ` : ''}${p.position} ${p.name}, projected ${p.projection}`,
      facts: { class: c.name, prospect: prospectLine(p), source: 'The HFL Hub prospect board (public fields only).' },
      card: C.headline('PROSPECT WATCH', `${p.position} ${p.name.toUpperCase()}${p.college ? ` • ${p.college.toUpperCase()}` : ''}`, [], cur),
    });
  }
  return out;
}

// Who holds whose picks in the next draft (feed `draftOrder`): one story per
// team holding another team's pick in the first three rounds. The id carries
// the holdings, so a new trade is a new story and an unchanged board isn't.
const ord = n => `${n}${['th', 'st', 'nd', 'rd'][(n % 100 - 20) % 10] || ['th', 'st', 'nd', 'rd'][n % 100] || 'th'}`;
function pickOrderStories(o, cur, creditFor) {
  if (!o?.picks?.length) return [];
  const byAbbr = {};
  for (const t of Object.values(cur?.teams || {})) byAbbr[L.canonAbbr(t.abbr)] = t;
  const nick = a => byAbbr[L.canonAbbr(a)]?.nickname || a;
  const id = a => byAbbr[L.canonAbbr(a)]?.id;
  const pickName = p => `Round ${p.round}${p.slot ? `, projected pick ${p.slot}` : ''}`;
  const holders = {};
  for (const p of o.picks.filter(x => x.via && x.round <= 3)) (holders[p.team] ||= []).push(p);
  const out = [];
  for (const [team, got] of Object.entries(holders)) {
    const firsts = o.picks.filter(p => p.team === team && p.round === 1);
    const c = creditFor(team);
    const key = got.map(p => `${p.round}${p.via}`).sort().join('-');
    out.push({
      players: [], week: null, category: 'THE DRAFT',
      id: `picks:${o.season}:${team}:${key}`,
      type: 'pick_trade',
      score: firsts.length > 1 ? 40 : 26,
      headline: firsts.length > 1
        ? `The ${nick(team)} hold ${firsts.length} first-round picks in the Season ${o.season} draft`
        : `The ${nick(team)} hold the ${got.map(p => `${nick(p.via)}' ${ord(p.round)}-rounder`).join(' and the ')} in the Season ${o.season} draft`,
      teams: [id(team), ...got.map(p => id(p.via))].filter(v => v != null),
      facts: {
        season: o.season, projected: o.projected,
        source: o.projected ? 'HFL Hub pick ledger; slots projected from the current standings, worst record first' : 'HFL Hub pick ledger; no standings yet, so no projected slots',
        holds: o.picks.filter(p => p.team === team && p.round <= 3).map(p => `${pickName(p)}${p.via ? ` (the ${nick(p.via)}' pick)` : ' (own)'}`),
        gm: c.team ? c.who : null,
      },
      card: C.headline('DRAFT CAPITAL', `${nick(team).toUpperCase()}: ${firsts.length > 1 ? `${firsts.length} FIRST-ROUNDERS` : got.map(p => `${ord(p.round).toUpperCase()} VIA ${String(p.via).toUpperCase()}`).join(' • ')}`, [id(team)].filter(v => v != null), cur),
    });
  }
  return out.sort((a, b) => b.score - a.score).slice(0, 6);
}

// The Hub's members' mock draft (feed `mockDraft`). Open: a count story at
// each entry milestone. Locked: the members' board (their own picks only,
// never the AI's fills) and the most-mocked players. Graded: who called it
// best, by team and HFL coach name, and how the Hub's draft AI did. Before
// the draft there is no member in the data, so none can reach the air.
const MOCK_MILESTONES = [3, 5, 10, 15, 20, 30];
function mockDraftStories(m, cur, creditFor, draft = null) {
  if (!m) return [];
  const byAbbr = {};
  for (const t of Object.values(cur?.teams || {})) byAbbr[L.canonAbbr(t.abbr)] = t;
  const nick = a => byAbbr[L.canonAbbr(a)]?.nickname || a;
  const tid = a => byAbbr[L.canonAbbr(a)]?.id;
  const key = prospectKey(m.className);
  const base = { players: [], week: null, category: 'THE DRAFT', type: 'mock_draft' };
  const source = "HFL Hub members' mock draft: members' own picks only (the Hub AI fills skipped slots, and those never count). Members' mocks stay private until the rookie draft is imported.";
  if (m.stage === 'open') {
    const reached = MOCK_MILESTONES.filter(n => m.entries >= n).pop();
    if (!reached) return [];
    return [{
      ...base, teams: [], id: `mock:${key}:open:${reached}`, score: 22,
      headline: `${m.entries} members have filed mock drafts for the ${m.className}`,
      facts: { entries: m.entries, locks: m.locksAt, source, note: 'Nobody, the desk included, can see a member\'s mock before the draft. Invite viewers to file theirs at the Hub\'s /prospects/mock.' },
      card: C.headline('MEMBERS\' MOCK', `${m.entries} MOCKS FILED`, [], cur),
    }];
  }
  const line = c => `Pick ${c.overall} (${nick(c.team)}): ${c.player}, ${c.position}, in ${c.votes} of ${c.of} mocks that called the pick`;
  const firstRound = m.consensus.filter(c => c.round === 1);
  const out = [];
  if (m.stage === 'locked' && m.consensus.length) {
    const top = m.consensus[0];
    out.push({
      ...base, id: `mock:${key}:consensus`, score: 36,
      teams: [...new Set(firstRound.slice(0, 5).map(c => tid(c.team)).filter(v => v != null))],
      headline: `The members' board: ${top.player} goes ${ord(top.overall)} to the ${nick(top.team)} in ${top.votes} of ${top.of} mocks`,
      facts: {
        entries: m.entries, source,
        firstRound: firstRound.map(line),
        mostMocked: m.mostMocked.map(x => `${x.player}, ${x.position}: named in ${x.votes} picks across the members' mocks`),
      },
      card: C.headline('MEMBERS\' BOARD', firstRound.slice(0, 3).map(c => `${c.overall}. ${c.player.toUpperCase()}`).join(' • '), [tid(top.team)].filter(v => v != null), cur),
    });
  }
  if (m.stage === 'graded' && m.leaders.length) {
    const who = l => (l.team && creditFor(l.team).team ? creditFor(l.team).who : l.team ? `the ${nick(l.team)}' GM` : 'a member without a team');
    const best = m.leaders[0];
    const actual = new Map((draft?.kind === 'rookie' ? draft.firstRound || [] : []).map(p => [p.overall, p.player]));
    const hits = actual.size ? firstRound.filter(c => actual.get(c.overall) === c.player).length : null;
    const aiAhead = m.hubAi && m.hubAi.rank === 1;
    out.push({
      ...base, id: `mock:${key}:results`, score: 34,
      teams: m.leaders.map(l => tid(l.team)).filter(v => v != null),
      headline: aiAhead
        ? `Mock draft results: the Hub's draft AI set the mark with ${m.hubAi.points} points, and ${who(best)} led the members with ${best.points}`
        : `Mock draft results: ${who(best)} called the ${m.className} best, ${best.points} points and ${best.exact} picks exactly right`,
      facts: {
        entries: m.entries, source: 'HFL Hub members\' mock draft, graded against the imported rookie draft: 5 points for the exact pick, 3 within three picks, 1 in the same round, 2 more for the right team. Only picks a member made themselves count.',
        leaders: m.leaders.map((l, i) => `${i + 1}. ${who(l)}: ${l.points} points, ${l.exact} exact, ${l.picks} picks scored`),
        hubAi: m.hubAi ? `The Hub's draft AI: ${m.hubAi.points} points, ${m.hubAi.exact} exact, would have ranked ${ord(m.hubAi.rank)} (it can't win points or badges)` : null,
        membersBoard: hits == null ? null : `The members' consensus board got ${hits} of ${firstRound.length} first-round picks exactly right`,
        note: 'Celebrate the best calls; never name a member\'s miss.',
      },
      card: C.headline('MOCK DRAFT RESULTS', m.leaders.slice(0, 3).map(l => `${(l.team ? nick(l.team) : 'MEMBER').toUpperCase()} ${l.points}`).join(' • '), m.leaders.map(l => tid(l.team)).filter(v => v != null).slice(0, 3), cur),
    });
  }
  return out;
}

// Poll results from the HFL Hub (feed `polls`): a Crimson Chronicle issue
// poll or a channel chat poll, once it is final and has enough votes to be a
// result. Framed as what the fans picked, never as who lost.
const POLL_MIN_VOTES = 3;
function pollStories(polls, cur) {
  const out = [];
  for (const p of polls || []) {
    if (!p?.final || !(p.total >= POLL_MIN_VOTES) || !p.options?.length) continue;
    const top = Math.max(...p.options.map(o => o.votes));
    // Chronicle options read "Jaxson Dart: 20 of 22, 309 yds": the headline names the pick, the facts keep the line.
    const winners = p.options.filter(o => o.votes === top).map(o => o.label.split(':')[0].trim());
    const crowd = p.source === 'chronicle' ? 'Crimson Chronicle readers' : 'the HFL-NN chat';
    const picked = winners.length === 1 ? `picked ${winners[0]}, ${top} of ${p.total} votes` : `split between ${winners.join(' and ')}`;
    const where = p.issue ? `Crimson Chronicle Vol. ${p.issue.volume} Issue ${p.issue.number}` : p.source === 'chronicle' ? 'the Crimson Chronicle' : 'the HFL-NN chat';
    out.push({
      id: `poll:${p.id}`,
      type: 'poll_result',
      category: 'FAN POLL',
      score: 30,
      headline: `"${p.question}" ${crowd.charAt(0).toUpperCase() + crowd.slice(1)} ${picked}`,
      teams: [],
      players: [],
      week: null,
      facts: { poll: p.question, where, results: p.options.map(o => `${o.label}: ${o.votes}`), total: p.total, winner: winners.length === 1 ? winners[0] : null, tie: winners.length > 1 ? winners : null },
      card: C.headline('FAN POLL', `${p.question.toUpperCase()} ${p.options.map(o => `${o.label.toUpperCase()} ${p.total ? Math.round((100 * o.votes) / p.total) : 0}%`).join(' • ')}`, [], cur),
    });
  }
  return out;
}

// ─── Standings stories ─────────────────────────────────────────────────────
function divisionLeaders(standings) {
  const best = {};
  for (const s of Object.values(standings || {})) {
    const cur = best[s.division];
    const key = x => (x.pct ?? 0) * 1000 + (x.netPts ?? 0) / 1000;
    if (!cur || key(s) > key(cur)) best[s.division] = s;
  }
  return best;
}

function standingsStories(prev, cur, wk) {
  const out = [];
  const tag = wk ? `${wk.seasonIndex}-${wk.stage}-${wk.week}` : 'na';
  for (const s of Object.values(cur.standings)) {
    const t = cur.teams[s.teamId];
    if (!t) continue;
    const rec = L.recordOf(cur, s.teamId);
    const games = s.w + s.l + s.t;
    // Streaks: three or more, plus still-perfect / still-winless after three.
    if (Math.abs(s.streak) >= 3) {
      const win = s.streak > 0;
      const perfect = win && s.l === 0 && s.t === 0 && games >= 3;
      const winless = !win && s.w === 0 && s.t === 0 && games >= 3;
      out.push({
        id: `streak:${tag}:${s.teamId}`,
        type: 'streak',
        category: win ? 'HOT' : 'COLD',
        score: (Math.abs(s.streak) >= 5 ? 45 : 30) + (perfect || winless ? 15 : 0) + (t.owner ? 5 : 0),
        headline: perfect ? `${t.nickname} still perfect at ${rec}` : winless ? `${t.nickname} still winless at ${rec}`
          : `${t.nickname} ${win ? 'win' : 'lose'} ${Math.abs(s.streak)} straight`,
        teams: [s.teamId], players: [], week: wk,
        facts: { team: `${t.city} ${t.nickname}`, record: rec, streak: `${win ? 'won' : 'lost'} ${Math.abs(s.streak)} in a row`, perfect, winless },
        card: C.headline(win ? 'ON A ROLL' : 'SKIDDING', `${t.nickname.toUpperCase()} ${C.streakLabel(s.streak)} • ${rec}`, [s.teamId], cur),
      });
    }
    // Big moves in EA's power ranking (prevRank comes with the export).
    if (s.rank && s.prevRank && Math.abs(s.prevRank - s.rank) >= 6) {
      const up = s.prevRank > s.rank;
      out.push({
        id: `rank:${tag}:${s.teamId}`,
        type: 'rank_move',
        category: 'POWER INDEX',
        score: 20 + Math.abs(s.prevRank - s.rank),
        headline: `${t.nickname} ${up ? 'climb' : 'drop'} from ${s.prevRank} to ${s.rank} in the power index`,
        teams: [s.teamId], players: [], week: wk,
        facts: { team: `${t.city} ${t.nickname}`, from: s.prevRank, to: s.rank, record: rec },
        card: C.headline('POWER INDEX', `${t.abbr} ${up ? '▲' : '▼'} ${s.prevRank} → ${s.rank}`, [s.teamId], cur),
      });
    }
    // Clinches, and late-season moves in or out of playoff position (both
    // need the previous snapshot). The export has no reliable "eliminated".
    const before = prev?.standings?.[s.teamId]?.status;
    const clinched = st => /^clinched/.test(st || '');
    if (prev && before && before !== s.status && clinched(s.status)) {
      const what = { clinched_playoffs: 'clinch a playoff spot', clinched_division: 'clinch the division', clinched_top_seed: 'lock up the top seed' }[s.status];
      out.push({
        id: `status:${s.teamId}:${s.status}:${s.seasonIndex}`,
        type: 'clinch',
        category: 'CLINCHED',
        score: s.status === 'clinched_top_seed' ? 65 : 55,
        headline: `${t.nickname} ${what}`,
        teams: [s.teamId], players: [], week: wk,
        facts: { team: `${t.city} ${t.nickname}`, record: rec, status: s.status.replace(/_/g, ' '), seed: s.seed || null },
        card: C.headline('CLINCHED', `${t.nickname.toUpperCase()} - ${what.toUpperCase()}`, [s.teamId], cur),
      });
    } else if (prev && before && wk && wk.week >= 12 && wk.week < 19 && !clinched(before) && before !== s.status && ['in', 'out'].includes(s.status)) {
      const into = s.status === 'in';
      out.push({
        id: `position:${tag}:${s.teamId}`,
        type: 'playoff_position',
        category: 'PLAYOFF RACE',
        score: 35 + (t.owner ? 5 : 0),
        headline: into ? `${t.nickname} move into playoff position${s.seed ? ` as the ${s.seed} seed` : ''}` : `${t.nickname} fall out of playoff position`,
        teams: [s.teamId], players: [], week: wk,
        facts: { team: `${t.city} ${t.nickname}`, record: rec, nowInPlayoffPosition: into, seed: s.seed || null },
        card: C.headline('PLAYOFF RACE', `${t.abbr} ${into ? 'IN' : 'OUT'}${s.seed ? ` • SEED ${s.seed}` : ''}`, [s.teamId], cur),
      });
    }
  }
  // Division lead changes (needs the previous snapshot).
  if (prev?.standings) {
    const was = divisionLeaders(prev.standings), now = divisionLeaders(cur.standings);
    for (const [div, s] of Object.entries(now)) {
      const old = was[div];
      if (!old || old.teamId === s.teamId) continue;
      const t = cur.teams[s.teamId], o = cur.teams[old.teamId];
      if (!t || !o) continue;
      out.push({
        id: `divlead:${tag}:${div}`,
        type: 'division_lead',
        category: 'DIVISION RACE',
        score: 45,
        headline: `${t.nickname} take over first place in the ${div}`,
        teams: [s.teamId, old.teamId], players: [], week: wk,
        facts: { division: div, newLeader: `${t.city} ${t.nickname}`, record: L.recordOf(cur, s.teamId), previousLeader: `${o.city} ${o.nickname}` },
        card: C.headline('DIVISION RACE', `${t.abbr} TAKES THE ${div.toUpperCase()} LEAD`, [s.teamId, old.teamId], cur),
      });
    }
  }
  return out;
}

// ─── Roster diffs ──────────────────────────────────────────────────────────
function playerFacts(cur, p) {
  return { name: p.name, position: p.pos, overall: p.ovr, age: p.age, devTrait: DEV[p.dev] || 'Normal' };
}

function transactionStories(prev, cur, batch) {
  if (!prev?.players) return [];
  const out = [];
  const bid = batch?.id || 'batch';
  const moves = new Map(); // "a|b" → { a, b, toB: [], toA: [] }
  const rookiesByTeam = new Map();
  const seasonRolled = prev.seasonIndex != null && cur.seasonIndex != null && cur.seasonIndex !== prev.seasonIndex;
  const rosterTeams = new Set(batch?.rosterTeams || []);

  // A fantasy draft moves most of the league at once (so would an export
  // from before it, followed by one from after). That's one story, not
  // hundreds of "trades" and a bulletin about each.
  let moved = 0, rosteredBefore = 0, rosteredNow = 0;
  for (const [key, p] of Object.entries(cur.players)) {
    const was = prev.players[key];
    if (p.teamId > 0 && !p.departed) rosteredNow++;
    if (!was || was.departed || p.departed) continue;
    if (was.teamId > 0) rosteredBefore++;
    if (p.teamId > 0 && was.teamId !== p.teamId) moved++;
  }
  const rebuild = moved >= REBUILD_MIN_MOVES && moved >= REBUILD_SHARE * Math.max(rosteredBefore, rosteredNow);

  for (const [key, p] of Object.entries(cur.players)) {
    const was = prev.players[key];
    const tName = id => C.teamRef(cur, id).name;

    if (!was) {
      // Someone new: a rookie (draft class) or a newly created player.
      if (p.departed) continue;
      const rookie = (p.yearsPro === 0 || (p.draft.year && cur.calendarYear && p.draft.year >= cur.calendarYear)) && p.draft.round >= 1 && p.draft.round <= 7;
      if (rookie && p.teamId > 0) {
        if (!rookiesByTeam.has(p.teamId)) rookiesByTeam.set(p.teamId, []);
        rookiesByTeam.get(p.teamId).push(p);
      }
      continue;
    }
    // A player who went missing in an earlier batch and is on a roster now
    // was never gone: the export delivered the team he left before the team
    // he joined. Report the move from the team he left. (Anyone still
    // missing, or back where he was, has nothing new to say.)
    const resurfaced = was.departed && !p.departed && p.teamId > 0 && was.departedFrom > 0 && was.departedFrom !== p.teamId;
    if (was.departed && !resurfaced) continue;

    const from = resurfaced ? was.departedFrom : was.teamId, to = p.teamId;
    if (rebuild && from !== to) continue;
    // Trades: team → different team
    if (from > 0 && to > 0 && from !== to) {
      const [a, b] = [from, to].sort((x, y) => x - y);
      const k = `${a}|${b}`;
      if (!moves.has(k)) moves.set(k, { a, b, toA: [], toB: [] });
      (to === a ? moves.get(k).toA : moves.get(k).toB).push(p);
      continue;
    }
    // Signings from free agency
    if (from === 0 && to > 0) {
      const contract = C.contractLine(p.contract);
      out.push({
        id: `sign:${bid}:${key}`, type: 'signing', category: 'SIGNED',
        score: clamp(30 + ((p.ovr || 60) - 70) * 2, 15, 80) + (cur.teams[to]?.owner ? 5 : 0),
        headline: `${tName(to).split(' ').pop()} sign ${p.pos} ${p.name}`,
        teams: [to], players: [key], week: null,
        facts: { player: playerFacts(cur, p), team: tName(to), contract: contract || null, contractTotal: p.contract.salary ? money(p.contract.salary) : null, years: p.contract.years || null },
        card: C.signing(cur, 'SIGNED', p, to, contract),
      });
      continue;
    }
    // Releases
    if (from > 0 && to === 0) {
      out.push({
        id: `release:${bid}:${key}`, type: 'release', category: 'RELEASED',
        score: clamp(25 + ((p.ovr || 60) - 70) * 1.5, 10, 70),
        headline: `${tName(from).split(' ').pop()} release ${p.pos} ${p.name}`,
        teams: [from], players: [key], week: null,
        facts: { player: playerFacts(cur, p), team: tName(from) },
        card: C.signing(cur, 'RELEASED', p, from, `${p.ovr} OVR • AGE ${p.age}`),
      });
      continue;
    }
    // Gone entirely: retirement (age or season rollover) or an unseen release
    if (p.departed && !was.departed && from > 0 && rosterTeams.has(from)) {
      // Only a new season retires anyone. In season, a missing veteran is
      // usually the first half of a trade whose other roster has not arrived
      // yet; age and absence are not evidence of retirement.
      const retired = seasonRolled;
      if (!retired && (p.ovr || 0) < 70) continue;
      out.push({
        id: `${retired ? 'retire' : 'depart'}:${bid}:${key}`, type: retired ? 'retirement' : 'departure',
        category: retired ? 'RETIRED' : 'DEPARTED',
        score: clamp(25 + ((was.ovr || 60) - 70) * 2, 10, 75),
        headline: retired ? `${was.name} retires from the ${tName(from).split(' ').pop()}` : `${was.name} no longer on the ${tName(from).split(' ').pop()} roster`,
        teams: [from], players: [key], week: null,
        facts: { player: playerFacts(cur, was), team: tName(from), yearsPro: was.yearsPro ?? null },
        card: C.signing(cur, retired ? 'RETIRED' : 'DEPARTED', was, from, `${was.yearsPro ?? '?'} SEASONS`),
      });
      continue;
    }
    if (p.departed || to <= 0) continue;

    // Same team: injuries, dev traits, ratings, extensions
    if (!was.injury && p.injury > 0 && (p.ovr || 0) >= 72) {
      out.push({
        id: `injury:${bid}:${key}`, type: 'injury', category: 'INJURY',
        score: clamp(25 + ((p.ovr || 72) - 75) * 2 + Math.min(10, p.injury) * 2 + (p.ir ? 10 : 0), 15, 85),
        headline: `${p.name} out ${p.ir ? 'on injured reserve' : `${p.injury} week${p.injury === 1 ? '' : 's'}`}`,
        teams: [to], players: [key], week: null,
        facts: { player: playerFacts(cur, p), team: tName(to), weeksOut: p.injury, injuredReserve: p.ir },
        card: C.injuryReport(cur, [p]),
      });
    } else if (was.injury > 0 && !p.injury && (p.ovr || 0) >= 78) {
      out.push({
        id: `return:${bid}:${key}`, type: 'return', category: 'RETURNING',
        score: 20 + Math.max(0, (p.ovr || 78) - 78),
        headline: `${p.name} is back for the ${tName(to).split(' ').pop()}`,
        teams: [to], players: [key], week: null,
        facts: { player: playerFacts(cur, p), team: tName(to) },
        card: C.playerCard(cur, p, 'BACK FROM INJURY', 'RETURNING'),
      });
    }
    if (was.dev !== p.dev) {
      const up = p.dev > was.dev;
      out.push({
        id: `dev:${bid}:${key}`, type: 'dev_change', category: up ? 'DEV UPGRADE' : 'DEV DOWNGRADE',
        score: up ? [0, 20, 45, 65][p.dev] : 30,
        headline: up ? `${p.name} reaches ${DEV[p.dev]} status` : `${p.name} drops to ${DEV[p.dev]}`,
        teams: [to], players: [key], week: null,
        facts: { player: playerFacts(cur, p), team: tName(to), from: DEV[was.dev], to: DEV[p.dev] },
        card: C.playerCard(cur, p, `${DEV[was.dev].toUpperCase()} → ${DEV[p.dev].toUpperCase()}`, up ? 'DEV UPGRADE' : 'DEV DOWNGRADE'),
      });
    }
    if (was.ovr != null && p.ovr != null && Math.abs(p.ovr - was.ovr) >= 4 && Math.max(p.ovr, was.ovr) >= 70) {
      const up = p.ovr > was.ovr;
      out.push({
        id: `ovr:${bid}:${key}`, type: 'rating_change', category: up ? 'RISING' : 'FALLING',
        score: 15 + Math.abs(p.ovr - was.ovr) * 3,
        headline: `${p.name} ${up ? 'jumps' : 'slides'} from ${was.ovr} to ${p.ovr} overall`,
        teams: [to], players: [key], week: null,
        facts: { player: playerFacts(cur, p), team: tName(to), from: was.ovr, to: p.ovr },
        card: C.playerCard(cur, p, `${was.ovr} → ${p.ovr} OVR`, up ? 'RISING' : 'FALLING'),
      });
    }
    const wc = was.contract || {}, pc = p.contract || {};
    if (from === to && pc.years && (pc.left ?? 0) > (wc.left ?? 0) && (pc.salary !== wc.salary || pc.years !== wc.years)) {
      const contract = C.contractLine(pc);
      out.push({
        id: `extend:${bid}:${key}`, type: 'extension', category: 'RE-SIGNED',
        score: clamp(25 + ((p.ovr || 70) - 75) * 1.5, 10, 65),
        headline: `${tName(to).split(' ').pop()} re-sign ${p.pos} ${p.name}`,
        teams: [to], players: [key], week: null,
        facts: { player: playerFacts(cur, p), team: tName(to), contract: contract || null, years: pc.years, contractTotal: pc.salary ? money(pc.salary) : null },
        card: C.signing(cur, 'RE-SIGNED', p, to, contract),
      });
    }
  }

  // One trade story per team pair
  for (const m of moves.values()) {
    const all = [...m.toA, ...m.toB];
    const best = Math.max(...all.map(p => p.ovr || 60));
    const A = cur.teams[m.a], B = cur.teams[m.b];
    if (!A || !B) continue;
    const star = all.slice().sort((x, y) => (y.ovr || 0) - (x.ovr || 0))[0];
    const receiver = m.toA.includes(star) ? A : B;
    const sender = receiver === A ? B : A;
    out.push({
      id: `trade:${bid}:${m.a}-${m.b}`, type: 'trade', category: 'TRADE',
      score: clamp(55 + (best - 75) * 1.5 + ([A, B].filter(t => t.owner).length * 5), 40, 95),
      headline: m.toA.length && m.toB.length
        ? `${A.nickname} and ${B.nickname} swap ${all.length} players in blockbuster deal`
        : `${receiver.nickname} acquire ${star.pos} ${star.name} from the ${sender.nickname}`,
      teams: [m.a, m.b], players: all.map(p => p.key), week: null,
      facts: {
        teams: [`${A.city} ${A.nickname}`, `${B.city} ${B.nickname}`],
        [`${A.nickname} receive`]: m.toA.map(p => `${p.pos} ${p.name} (${p.ovr} OVR, age ${p.age})`),
        [`${B.nickname} receive`]: m.toB.map(p => `${p.pos} ${p.name} (${p.ovr} OVR, age ${p.age})`),
        note: 'Draft picks are not visible in the export; do not claim what else changed hands.',
      },
      card: C.trade(cur, m.a, m.b, m.toA, m.toB),
    });
  }

  // Draft classes, one story per team
  for (const [teamId, list] of rookiesByTeam) {
    const t = cur.teams[teamId];
    if (!t) continue;
    list.sort((a, b) => (a.draft.round - b.draft.round) || (a.draft.pick - b.draft.pick));
    const top = list[0];
    out.push({
      id: `rookies:${cur.seasonIndex}:${teamId}`, type: 'rookies', category: 'DRAFT CLASS',
      score: 20 + (top.draft.round === 1 ? 15 : 0) + (t.owner ? 5 : 0),
      headline: `${t.nickname} welcome ${list.length} rookie${list.length === 1 ? '' : 's'}, led by ${top.pos} ${top.name}`,
      teams: [teamId], players: list.map(p => p.key), week: null,
      facts: {
        team: `${t.city} ${t.nickname}`, count: list.length,
        picks: list.slice(0, 6).map(p => `Round ${p.draft.round}, pick ${p.draft.pick}: ${p.pos} ${p.name} (${p.ovr} OVR${p.dev ? ', ' + DEV[p.dev] : ''})`),
      },
      card: C.playerCard(cur, top, `ROUND ${top.draft.round} • PICK ${top.draft.pick}`, 'TOP ROOKIE'),
    });
  }

  // Owner changes (human ↔ CPU or new owner)
  for (const [id, t] of Object.entries(cur.teams)) {
    const was = prev.teams?.[id];
    if (!was || (was.owner || '') === (t.owner || '')) continue;
    const headline = !was.owner ? `${t.nickname} get a new owner: ${t.owner}`
      : !t.owner ? `${was.owner} steps away from the ${t.nickname}` : `${t.owner} takes over the ${t.nickname} from ${was.owner}`;
    out.push({
      id: `owner:${bid}:${id}`, type: 'owner_change', category: 'NEW OWNER',
      score: 55, headline, teams: [Number(id)], players: [], week: null,
      facts: { team: `${t.city} ${t.nickname}`, previousOwner: was.owner || 'CPU', newOwner: t.owner || 'CPU' },
      card: C.headline('OWNERSHIP', headline.toUpperCase(), [Number(id)], cur),
    });
  }

  if (rebuild) {
    const top = Object.values(cur.players).filter(p => p.teamId > 0 && !p.departed).sort((a, b) => (b.ovr || 0) - (a.ovr || 0)).slice(0, 12);
    out.push({
      id: `rebuild:${bid}`, type: 'roster_rebuild', category: 'FANTASY DRAFT', score: 70,
      headline: `The rosters are rebuilt: ${moved} players have new teams`,
      teams: [...new Set(top.map(p => p.teamId))], players: top.map(p => p.key), week: null,
      facts: {
        playersMoved: moved,
        note: 'A league-wide roster reshuffle, almost certainly the fantasy draft. The export has no draft order or picks: say where the stars landed, not when or how they were picked.',
        headliners: top.map(p => `${p.pos} ${p.name} (${p.ovr} OVR) to the ${C.teamRef(cur, p.teamId).name}`),
      },
      card: C.headline('FANTASY DRAFT', `${moved} PLAYERS ON NEW TEAMS`, [], cur),
    });
  }

  // A busy offseason can still produce dozens of moves: keep the best of
  // each type and fold the rest into one summary.
  const capped = [];
  const byType = {};
  for (const s of out) (byType[s.type] ||= []).push(s);
  for (const [type, list] of Object.entries(byType)) {
    list.sort((a, b) => b.score - a.score);
    capped.push(...list.slice(0, 20));
    if (list.length > 20) {
      capped.push({
        id: `bulk:${bid}:${type}`, type: 'bulk', category: 'ROSTER MOVES', score: 20,
        headline: `${list.length} ${type.replace(/_/g, ' ')} moves across the league`,
        teams: [], players: [], week: null,
        facts: { type, total: list.length, notShown: list.length - 20 },
        card: C.headline('ROSTER MOVES', `${list.length} ${type.replace(/_/g, ' ').toUpperCase()} MOVES`, [], cur),
      });
    }
  }
  return capped;
}

// ─── Entry points ──────────────────────────────────────────────────────────

// The week a batch reports on: the latest week in it whose games are all
// final. A week still being played (the daily export catches plenty of those)
// is left alone until the advance finishes it.
function focusWeekOf(cur, batch) {
  const done = (batch?.weeks || [])
    .filter(w => L.weekComplete(cur, w))
    .sort((a, b) => L.weekOrd(b.seasonIndex, b.stage, b.week) - L.weekOrd(a.seasonIndex, a.stage, a.week));
  return done[0] || null;
}

// The league's own Game of the Week for `wk` from the Hub feed, as a game
// key (or null). Matched on week and the two teams, in either order.
function officialGotwKey(cur, wk, hub) {
  const pick = wk && (hub?.gamesOfTheWeek || []).find(g => g.week === wk.week && g.stage === wk.stage);
  if (!pick) return null;
  const want = [pick.away, pick.home].map(L.canonAbbr).sort().join('|');
  const abbr = id => L.canonAbbr(cur.teams[id]?.abbr);
  const game = L.gamesForWeek(cur, wk.seasonIndex, wk.stage, wk.week).find(g => [abbr(g.awayId), abbr(g.homeId)].sort().join('|') === want);
  return game ? game.key : null;
}

// The league's own Players of the Week for `wk` from the Hub feed: the Hub
// names one per conference on each side, matched on week like the Game of
// the Week.
function hubPlayersOfWeek(wk, hub) {
  const picks = wk ? (hub?.playersOfTheWeek || []).filter(p => p.week === wk.week && p.stage === wk.stage) : [];
  return { offense: picks.filter(p => p.side === 'offense'), defense: picks.filter(p => p.side === 'defense') };
}

// Game stories with the Game of the Week flag moved to the Hub's pick.
// Returns copies; wire stories are never edited in place.
function withOfficialGotw(stories, key) {
  if (!key) return stories;
  return stories.map(s => {
    if (s.type !== 'game') return s;
    const flags = (s.facts.flags || []).filter(f => f !== 'game-of-the-week');
    if (s.id === `game:${key}`) flags.push('game-of-the-week');
    return { ...s, facts: { ...s.facts, flags } };
  });
}

function detectStories({ prev = null, cur, batch = null }) {
  const idx = L.rosterIndex(cur);
  const wk = focusWeekOf(cur, batch);
  const stories = [];
  if (wk) {
    for (const g of L.gamesForWeek(cur, wk.seasonIndex, wk.stage, wk.week)) {
      if (!g.played) continue;
      const s = gameStory(prev, cur, g, idx);
      if (s) stories.push(s);
    }
    stories.push(...performanceStories(cur, wk, idx));
    stories.push(...milestoneStories(cur, wk, idx));
    stories.push(...paceStories(cur, wk, idx));
  }
  // Standings stories only when the standings match the latest scores.
  if ((batch?.standings || wk) && cur.standingsFresh !== false) stories.push(...standingsStories(prev, cur, wk));
  stories.push(...transactionStories(prev, cur, batch));
  const at = new Date().toISOString();
  for (const s of stories) {
    s.batchId = batch?.id || null;
    s.createdAt = at;
    s.score = Math.round(s.score);
  }
  return stories.sort((a, b) => b.score - a.score);
}

// The week being played between advances: every game already played, the
// big individual games so far, and milestones. The weekly show treats this
// week as unplayed until all of it is final (L.beforeWeek), and the wire only
// gets these stories then; the channel's live shows cover the games as they
// are played. Built fresh from the live league each time and never put on
// the wire. Ids match the stories the weekly show will use once the week is
// final.
function liveWeekStories(cur) {
  const wk = L.lastPlayedWeek(cur);
  if (!wk) return [];
  const idx = L.rosterIndex(cur);
  const stories = [];
  for (const g of L.gamesForWeek(cur, wk.seasonIndex, wk.stage, wk.week)) {
    if (!g.played) continue;
    const s = gameStory(null, cur, g, idx);
    if (s) stories.push(s);
  }
  stories.push(...performanceStories(cur, wk, idx), ...milestoneStories(cur, wk, idx));
  for (const s of stories) { s.live = true; s.score = Math.round(s.score); s.batchId = null; s.createdAt = null; }
  return stories.sort((a, b) => b.score - a.score);
}

// Breaking-news worthy? (used for automatic bulletins)
function isBreaking(s) {
  const ovr = s.facts?.player?.overall || 0;
  switch (s.type) {
    case 'trade': return s.score >= 60;
    case 'signing': case 'release': case 'retirement': return ovr >= 85;
    case 'injury': return ovr >= 85 && (s.facts.weeksOut >= 4 || s.facts.injuredReserve);
    case 'dev_change': return s.facts.to === 'X-Factor';
    case 'owner_change': return true;
    default: return false;
  }
}

// Current-state context for graphics and segments.
function buildContext(cur, { focusWeek = null, chronicle = [], hub = null } = {}) {
  const idx = L.rosterIndex(cur);
  const wk = focusWeek || L.lastCompleteWeek(cur) || L.lastPlayedWeek(cur);
  const ctx = { focusWeek: wk, weekLabel: wk ? L.weekLabel(wk.stage, wk.week) : 'Offseason' };

  // A week still being played (only the channel's live shows look at one):
  // its scoreboard says so, and "up next" is the rest of that week.
  let weekGames = [];
  if (wk) {
    weekGames = L.gamesForWeek(cur, wk.seasonIndex, wk.stage, wk.week);
    const games = weekGames.filter(g => g.played);
    ctx.games = games;
    ctx.inProgress = games.length > 0 && games.length < weekGames.length;
    if (ctx.inProgress) ctx.weekProgress = { played: games.length, total: weekGames.length };
    ctx.scoreboard = C.scoreboard(cur, games, `${ctx.weekLabel.toUpperCase()} • ${ctx.inProgress ? 'SO FAR' : 'FINAL'}`);
    // Players of the week: best offensive and defensive impact
    const all = topPerformersWeek(cur, wk, idx);
    ctx.playersOfWeek = all;
    ctx.weekLeaders = C.leaders(`${ctx.weekLabel.toUpperCase()} LEADERS${ctx.inProgress ? ' SO FAR' : ''}`, leaderSections(cur, weekRows(cur, wk), idx, 3));
    if (wk.stage === 'reg' && wk.week > 1 && wk.week < 19) {
      const totals = Object.values(L.seasonTotals(cur, wk.seasonIndex, 'reg', wk.week));
      ctx.seasonLeaders = C.leaders('SEASON LEADERS', seasonSections(cur, totals, idx));
    }
  }
  const next = ctx.inProgress ? wk : L.nextWeek(cur, wk);
  if (next) {
    const games = (ctx.inProgress ? weekGames : L.gamesForWeek(cur, next.seasonIndex, next.stage, next.week)).filter(g => !g.played);
    if (games.length) {
      // Best matchups first: human-owned teams, then combined record.
      const weight = g => [g.homeId, g.awayId].reduce((s, id) => s + (cur.teams[id]?.owner ? 2 : 0) + (cur.standings[id]?.pct ?? 0.5), 0);
      const label = L.weekLabel(next.stage, next.week);
      ctx.nextWeek = { ...next, label: ctx.inProgress ? `the rest of ${label}` : label, stillToPlay: !!ctx.inProgress, games: games.sort((a, b) => weight(b) - weight(a)) };
      ctx.matchups = C.matchups(cur, ctx.nextWeek.games.slice(0, 5), ctx.inProgress ? `STILL TO PLAY: ${label.toUpperCase()}` : `UP NEXT: ${label.toUpperCase()}`);
    }
  }
  // Stale standings (an old export next to new scores) would put wrong records
  // and streaks on screen, so the tables sit out until standings are re-sent.
  if (Object.keys(cur.standings).length && cur.standingsFresh !== false) {
    const confs = [...new Set(Object.values(cur.standings).map(s => s.conference))].filter(Boolean).sort();
    ctx.standings = confs.map(c => C.standings(cur, c));
    if (Object.values(cur.standings).some(s => s.seed)) ctx.playoffPicture = C.playoffPicture(cur);
    const ranks = Object.values(cur.standings).filter(s => s.rank).sort((a, b) => a.rank - b.rank);
    ctx.powerRankings = C.powerRankings('HFL-NN POWER INDEX', ranks.map(s => {
      const r = C.teamRef(cur, s.teamId);
      return { rank: s.rank, abbr: r.abbr, color: r.color, color2: r.color2, rec: L.recordOf(cur, s.teamId), move: (s.prevRank || s.rank) - s.rank };
    }));
  }
  if (hub?.powerRankings?.length) {
    const byAbbr = Object.fromEntries(Object.values(cur.teams).map(t => [L.canonAbbr(t.abbr), t]));
    ctx.powerRankings = C.powerRankings('HFL POWER RANKINGS', hub.powerRankings.map(r => {
      const t = byAbbr[L.canonAbbr(r.teamAbbr)];
      return { rank: r.rank, abbr: t?.abbr || r.teamAbbr, color: t?.primary || '#444444', color2: t?.secondary || '#999999', rec: t ? L.recordOf(cur, t.id) : '', move: r.move || 0, note: r.note || '' };
    }));
  }
  // Notable injuries right now
  const hurt = Object.values(cur.players).filter(p => p.teamId > 0 && !p.departed && p.injury > 0 && (p.ovr || 0) >= 78)
    .sort((a, b) => (b.ovr || 0) - (a.ovr || 0));
  if (hurt.length) ctx.injuries = C.injuryReport(cur, hurt);
  // Playoff bracket
  if (wk && wk.stage === 'reg' && wk.week >= 19) {
    const rounds = [19, 20, 21, 23].map(w => ({ name: L.weekLabel('reg', w).toUpperCase(), games: L.gamesForWeek(cur, wk.seasonIndex, 'reg', w) })).filter(r => r.games.length);
    ctx.bracket = C.bracket(cur, rounds, 'PLAYOFF BRACKET');
  }
  ctx.chronicle = chronicle;
  ctx.hub = hub;
  return ctx;
}

// The week's best offensive and defensive performances, best first, one
// entry per player (a quarterback's passing and rushing rows count once).
// The week desk offers these as Player of the Week candidates.
function rankPerformersWeek(cur, wk, idx, count = 5) {
  const rows = weekRows(cur, wk);
  const off = [], def = [];
  for (const kind of ['passing', 'rushing', 'receiving']) for (const r of rows[kind] || []) off.push({ kind, r, s: impact[kind](r) });
  for (const r of rows.defense || []) def.push({ kind: 'defense', r, s: impact.defense(r) });
  const entry = ({ kind, r }) => {
    const p = idx.get(r.rosterId);
    const line = lineFor[kind](r);
    return {
      rosterId: r.rosterId, kind, name: L.statName(cur, r, idx), team: C.teamRef(cur, r.teamId).abbr, teamId: r.teamId, line,
      card: p ? C.playerCard(cur, p, line, kind === 'defense' ? 'DEFENSIVE PLAYER OF THE WEEK' : 'OFFENSIVE PLAYER OF THE WEEK') : null,
    };
  };
  const top = list => {
    const seen = new Set();
    return list.sort((a, b) => b.s - a.s).filter(x => !seen.has(x.r.rosterId) && seen.add(x.r.rosterId)).slice(0, count).map(entry);
  };
  return { offense: top(off), defense: top(def) };
}

function topPerformersWeek(cur, wk, idx) {
  const r = rankPerformersWeek(cur, wk, idx, 1);
  return { offense: r.offense[0] || null, defense: r.defense[0] || null };
}

function leaderSections(cur, rows, idx, count) {
  const sec = (label, kind, field) => ({
    label,
    rows: (rows[kind] || []).slice().sort((a, b) => n(b[field]) - n(a[field])).slice(0, count).filter(r => n(r[field]) > 0).map(r => {
      const t = C.teamRef(cur, r.teamId);
      return { name: L.statName(cur, r, idx), team: t.abbr, color: t.color, color2: t.color2, value: n(r[field]) };
    }),
  });
  return [sec('PASS YDS', 'passing', 'passYds'), sec('RUSH YDS', 'rushing', 'rushYds'), sec('REC YDS', 'receiving', 'recYds'), sec('SACKS', 'defense', 'defSacks')];
}

function seasonSections(cur, totals, idx) {
  const sec = (label, field) => ({
    label,
    rows: totals.slice().sort((a, b) => n(b[field]) - n(a[field])).slice(0, 3).filter(t => n(t[field]) > 0).map(t => {
      const team = C.teamRef(cur, t.teamId);
      const p = idx.get(t.rosterId);
      return { name: p?.name || t.name, team: team.abbr, color: team.color, color2: team.color2, value: n(t[field]) };
    }),
  });
  return [sec('PASS YDS', 'passYds'), sec('RUSH YDS', 'rushYds'), sec('REC YDS', 'recYds'), sec('SACKS', 'defSacks')];
}

module.exports = {
  detectStories, liveWeekStories, recordStories, sportsbookStories, pickemStories, anchorsVsMembersStory, rivalryStories, PICKEM, draftStories, prospectStories, pickOrderStories, mockDraftStories, prospectKey, prospectLine, pollStories, paceStories, performanceStories, buildContext, isBreaking, focusWeekOf, officialGotwKey, hubPlayersOfWeek, withOfficialGotw, rankPerformersWeek,
  topPerformers, gameStory, passLine, rushLine, recLine, defLine,
};
