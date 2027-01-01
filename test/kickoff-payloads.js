// Madden exports around a season's kickoff, for the kickoff and crossover tests.
'use strict';
const { fixture, clone } = require('./helpers');

const ok = (key, list) => ({ success: true, message: 'test', [key]: list });

// Standings rows for `games` (played ones only), the way Madden exports them.
function standingsFor(teams, games, weekIndex) {
  const div = Object.fromEntries(teams.map(t => [t.teamId, t.divName]));
  const rec = Object.fromEntries(teams.map(t => [t.teamId, { w: 0, l: 0, pf: 0, pa: 0, dw: 0, dl: 0, cw: 0, cl: 0, last: 0 }]));
  for (const g of games.filter(x => x.status > 1)) {
    const sides = [[g.homeTeamId, g.homeScore, g.awayTeamId, g.awayScore], [g.awayTeamId, g.awayScore, g.homeTeamId, g.homeScore]];
    for (const [id, us, opp, them] of sides) {
      const r = rec[id];
      const won = us > them;
      r.pf += us; r.pa += them; r[won ? 'w' : 'l']++; r.last = won ? 1 : -1;
      if (div[id] === div[opp]) r[won ? 'dw' : 'dl']++;
      if (div[id].split(' ')[0] === div[opp].split(' ')[0]) r[won ? 'cw' : 'cl']++;
    }
  }
  return teams.map((t, i) => {
    const r = rec[t.teamId];
    const gp = r.w + r.l;
    return {
      teamId: t.teamId, totalWins: r.w, totalLosses: r.l, totalTies: 0, winPct: gp ? r.w / gp : 0, rank: i + 1, prevRank: i + 1,
      seed: 0, playoffStatus: 0, winLossStreak: r.last < 0 ? 255 : r.last, divisionName: t.divName, conferenceName: t.divName.split(' ')[0],
      netPts: r.pf - r.pa, ptsFor: gp ? r.pf / gp : 0, ptsAgainst: gp ? r.pa / gp : 0, divWins: r.dw, divLosses: r.dl, confWins: r.cw, confLosses: r.cl,
      teamOvr: t.ovrRating, seasonIndex: 1, stageIndex: 1, weekIndex, calendarYear: 2026,
    };
  });
}

// Two exports: the morning after the advance to Week 1 (preseason finished,
// nothing played yet) and two days later, with half of Week 1 played, a star
// hurt in one of those games and a veteran cut.
function kickoffPayloads() {
  const teams = fixture('leagueteams').leagueTeamInfoList;
  const week1 = fixture('week-reg-1-schedules').gameScheduleInfoList;
  const rosters = fixture('rosters');
  const fa = fixture('freeagents');
  const unplayed = week1.map(g => ({ ...g, homeScore: 0, awayScore: 0, status: 1 }));
  const preseason = [1, 2, 3].flatMap(w => week1.map((g, i) => {
    const home = 10 + ((i * 7 + w * 5) % 24), away = 10 + ((i * 11 + w * 3) % 21);
    const [hs, as] = home === away ? [home + 3, away] : [home, away];
    return { ...g, scheduleId: 900000 + w * 100 + i, stageIndex: 0, weekIndex: w - 1, homeScore: hs, awayScore: as, status: hs > as ? 3 : 2 };
  }));
  const prePassing = clone(fixture('week-reg-1-passing'));
  for (const r of prePassing.playerPassingStatInfoList) Object.assign(r, { stageIndex: 0, weekIndex: 2, scheduleId: 900300 });

  const tag = p => ({ platform: 'pc', leagueId: '2890093', source: 'test', ...p });
  const batchA = [
    { kind: 'teams', body: fixture('leagueteams') },
    { kind: 'standings', body: ok('teamStandingInfoList', standingsFor(teams, [], 0)) },
    ...[1, 2, 3].map(w => ({ kind: 'week', stage: 'pre', week: w, statKind: 'schedules', body: ok('gameScheduleInfoList', preseason.filter(g => g.weekIndex === w - 1)) })),
    { kind: 'week', stage: 'pre', week: 3, statKind: 'passing', body: prePassing },
    { kind: 'week', stage: 'reg', week: 1, statKind: 'schedules', body: ok('gameScheduleInfoList', unplayed) },
    ...Object.entries(rosters).map(([teamId, body]) => ({ kind: 'roster', teamId: Number(teamId), body })),
    { kind: 'freeagents', body: fa },
  ].map(tag);

  // Half of Week 1 is final.
  const midweek = week1.map((g, i) => (i < 8 ? g : unplayed[i]));
  const playedTeams = new Set(midweek.filter(g => g.status > 1).flatMap(g => [g.homeTeamId, g.awayTeamId]));
  const ids = Object.keys(rosters).map(Number);
  const hurtTeam = ids.find(id => playedTeams.has(id));
  const cutTeam = ids.find(id => id !== hurtTeam);
  const hurtRoster = clone(rosters[hurtTeam]);
  const star = hurtRoster.rosterInfoList.filter(p => !p.injuryLength).sort((a, b) => b.playerBestOvr - a.playerBestOvr)[0];
  star.injuryLength = 5;
  const cutRoster = clone(rosters[cutTeam]);
  const vet = cutRoster.rosterInfoList.filter(p => p.playerBestOvr >= 75).sort((a, b) => b.playerBestOvr - a.playerBestOvr)[0];
  cutRoster.rosterInfoList = cutRoster.rosterInfoList.filter(p => p !== vet);
  const fa2 = clone(fa);
  fa2.rosterInfoList.unshift({ ...vet, teamId: 0, isFreeAgent: true });
  const batchB = [
    { kind: 'standings', body: ok('teamStandingInfoList', standingsFor(teams, midweek, 0)) },
    { kind: 'week', stage: 'reg', week: 1, statKind: 'schedules', body: ok('gameScheduleInfoList', midweek) },
    { kind: 'week', stage: 'reg', week: 1, statKind: 'passing', body: fixture('week-reg-1-passing') },
    { kind: 'roster', teamId: hurtTeam, body: hurtRoster },
    { kind: 'roster', teamId: cutTeam, body: cutRoster },
    { kind: 'freeagents', body: fa2 },
  ].map(tag);
  const playedGame = midweek[0];
  return { batchA, batchB, star, vet, playedGame };
}

module.exports = { kickoffPayloads };
