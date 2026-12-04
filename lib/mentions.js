// "You were mentioned": for each published segment of the last week, the
// explicit ids it already carries, so the HFL Hub can tell a member "the desk
// talked about your team" and link straight to that segment.
//
// Only ids that were attached to the source material count, never names
// matched in the script:
//   team       a story in the segment is about the team (story.teams)
//   question   the segment answers a member's Hub question (rundown questionIds, "nn<id>")
//   prediction the segment grades a prediction whose check names the team
// Teams go out as the Hub's abbreviations (L.canonAbbr: AZ → ARI).
'use strict';
const L = require('./league');
const { dayKey } = require('./channel/clock');
const { recentDays } = require('./today');

const MAX_ITEMS = 400;

// The teams a graded prediction is about: its check's team and opponent.
function receiptTeams(r, predictions) {
  if (Array.isArray(r?.teams)) return r.teams.map(L.canonAbbr).filter(Boolean);
  const p = (predictions || []).find(x => x && x.id === r?.id);
  const c = p?.check || {};
  return [c.team, c.opponent].map(L.canonAbbr).filter(Boolean);
}

// One rundown segment's mentions. `abbrOf(teamId)` turns a story's EA team id
// into an abbreviation.
function segmentMentions(seg, stories, abbrOf, memoryPredictions = []) {
  const teams = new Set();
  for (const id of seg?.storyIds || []) {
    for (const t of stories?.[id]?.teams || []) {
      const a = L.canonAbbr(abbrOf(t));
      if (a) teams.add(a);
    }
  }
  const questions = [...new Set((seg?.questionIds || []).map(String).filter(q => /^[\w-]{1,40}$/.test(q)))];
  const predictions = [];
  for (const r of seg?.receipts || []) {
    if (r?.status !== 'right' && r?.status !== 'wrong') continue;
    const ts = [...new Set(receiptTeams(r, memoryPredictions))];
    if (ts.length) predictions.push({ teams: ts, status: r.status });
  }
  return { teams: [...teams].sort(), questions, predictions };
}

const isEmpty = m => !m.teams.length && !m.questions.length && !m.predictions.length;

// Every segment of every episode first aired in the last week that mentions
// someone, newest first, each with the second it starts at.
//   episodes   published episode summaries (producer.published())
//   episode    id → the full episode (producer.get): rundown + stories
//   manifest   id → the published manifest (segment ids and t0)
//   league     the current league model, for team id → abbreviation
//   predictions the desk's predictions (memory), for receipts aired before
//              segments carried their teams
function mentionsReport({ episodes, episode, manifest, league, predictions = [], now = Date.now(), timeZone, showTitles = {} }) {
  const days = recentDays(now, timeZone);
  const oldest = days.at(-1);
  const teamsById = league?.teams || {};
  const abbrOf = id => teamsById[id]?.abbr || '';
  const items = [];
  for (const e of [...(episodes || [])].sort((a, b) => String(b.publishedAt).localeCompare(String(a.publishedAt)))) {
    if (!e.publishedAt) continue;
    const day = dayKey(Date.parse(e.publishedAt), timeZone);
    if (day < oldest || day > days[0]) continue;
    const m = manifest(e.id);
    const ep = episode(e.id);
    if (!m?.segments?.length || !ep?.rundown?.segments) continue;
    const rsegs = new Map(ep.rundown.segments.map(s => [s.id, s]));
    const show = e.channelShow || e.show || null;
    const showTitle = (show && showTitles[show]) || m.brand?.name || 'HFL-NN';
    m.segments.forEach((s, i) => {
      const mentions = segmentMentions(rsegs.get(s.id), ep.stories || {}, abbrOf, predictions);
      if (isEmpty(mentions)) return;
      // Rounded up to a tenth, like /api/replays, so it never lands in the segment before.
      const t0 = Math.max(0, Math.ceil((Number(s.t0) || 0) * 10) / 10);
      items.push({
        episodeId: e.id, episodeTitle: m.title || e.title, showTitle, publishedAt: e.publishedAt,
        segment: i + 1, title: s.title || `Segment ${i + 1}`, t0,
        url: `/watch/${encodeURIComponent(e.id)}?at=${t0}`,
        ...mentions,
      });
    });
    if (items.length >= MAX_ITEMS) break;
  }
  return { days, timeZone, items: items.slice(0, MAX_ITEMS) };
}

module.exports = { mentionsReport, segmentMentions, receiptTeams };
