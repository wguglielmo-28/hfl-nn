'use strict';
// Live picks from the HFL Draft Simulator (crimson-chronicle/hfl-draft), for
// the Draft Lab's live cut-ins (lib/channel/scheduler.js draftCutIn).
//
// The simulator posts each pick to <ingest URL>/draft-pick as it lands, only
// for a draft whose commissioner switched "HFL-NN live" on:
//
//   { draft: { id, name, kind: 'rookie'|'fantasy', rounds, totalPicks },
//     pick:  { overall, round, pick, team, player, position, ovr, college, isAuto },
//     next:  { overall, round, pick, team } | null,
//     done:  false }
//
// `team` is the simulator's team name ("Arizona Cardinals"). One draft is
// live at a time: a new draft id starts over. A pick re-sent for the same
// overall number (a commissioner's correction) replaces the old one.
const str = (v, n = 80) => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, n) : '');
const num = (v, d = null) => (Number.isFinite(Number(v)) && v !== null && v !== '' ? Number(v) : d);

const MAX_PICKS = 2000;
const STALE_MS = 6 * 3600e3;   // a draft that has said nothing for six hours is over

function normalizePick(p) {
  const out = {
    overall: num(p?.overall, 0), round: num(p?.round, 0), pick: num(p?.pick, 0),
    team: str(p?.team, 60), player: str(p?.player, 60), position: str(p?.position, 8) || null,
    ovr: num(p?.ovr), college: str(p?.college, 60) || null, isAuto: !!p?.isAuto,
  };
  return out.overall > 0 && out.round > 0 && out.team && out.player ? out : null;
}

function createDraftLive({ store, now = Date.now }) {
  let state = store.readJSON('sources/draft-live.json', null);
  const save = () => store.writeJSON('sources/draft-live.json', state);

  function accept(body) {
    const d = body?.draft;
    const id = str(d?.id, 80);
    if (!id) throw new Error('draft.id is required');
    const pick = normalizePick(body?.pick);
    if (!pick && !body?.done) throw new Error('pick needs overall, round, team and player');
    const at = new Date(now()).toISOString();
    if (!state || state.draft.id !== id) state = { draft: null, picks: [], startedAt: at };
    state.draft = {
      id, name: str(d?.name, 80) || 'the draft', kind: d?.kind === 'fantasy' ? 'fantasy' : 'rookie',
      rounds: num(d?.rounds, 0), totalPicks: num(d?.totalPicks, 0),
    };
    if (pick) {
      pick.at = at;
      state.picks = [...state.picks.filter(p => p.overall !== pick.overall), pick].sort((a, b) => a.overall - b.overall).slice(-MAX_PICKS);
    }
    const n = body?.next && normalizePick({ ...body.next, player: '-' });
    state.next = n ? { overall: n.overall, round: n.round, pick: n.pick, team: n.team } : null;
    state.done = !!body?.done;
    state.updatedAt = at;
    save();
    return { ok: true, draft: state.draft.name, picks: state.picks.length, done: state.done };
  }

  // The draft on the air right now, or null.
  function current(t = now()) {
    if (!state?.draft || !state.updatedAt) return null;
    if (t - Date.parse(state.updatedAt) > STALE_MS) return null;
    return state;
  }

  function status(t = now()) {
    const c = current(t);
    return c ? { draft: c.draft, picks: c.picks.length, last: c.picks[c.picks.length - 1] || null, done: !!c.done, updatedAt: c.updatedAt } : null;
  }

  return { accept, current, status, reset: () => { state = null; save(); } };
}

module.exports = { createDraftLive, normalizePick };
