// The Draft Lab (config/draftlab.json): a Crimson Chronicle roundtable on
// HFL-NN. Ronnie Ruckus and four scouts argue one draft decision, put a pick
// on the record, and pull the old card when the league shows the answer.
//
// It is desk-approved like The Fifth Quarter: the commissioner writes an
// episode from the control room (with notes that set the topic), and nothing
// is written or voiced until then. Voices are Kokoro, so voicing is free.
//
// The facts are the draft stories on the wire (the Hub's rookie and fantasy
// drafts and their grades, the prospect board, who holds whose picks,
// rookie classes from the exports, pick trades), the Hub's prospect class
// itself, and the commissioner's notes. A prospect the notes name brings
// his public board line with him; a call on where he goes is a receipt the
// show grades once the Hub has the draft (lib/receipts.js, kind 'draft').
//
// Draft Night (config.draftNight) is the special the control room offers once
// a rookie draft is on the Hub: the first round, the Hub's grades with its
// steals and reaches, and the scouts' draft cards read back with the grades
// the league gave them. Still desk-approved: offered, never written on its own.
'use strict';
const C = require('./cards');

const S = require('./stories');

const DRAFT_TYPES = new Set(['draft_pick', 'draft_round', 'draft_steal', 'draft_grades', 'rookies', 'prospect_watch', 'pick_trade', 'mock_draft']);
// A trade that moved picks belongs on the board too.
const movesPicks = s => s.type === 'trade' && /\bpick\b|round/i.test(JSON.stringify(s.facts || {}));
const isDraftStory = s => DRAFT_TYPES.has(s.type) || movesPicks(s);

// Draft stories still worth talking about: newest first, at most `limit`.
function draftLabStories(wireStories, limit = 12) {
  return (wireStories || []).filter(s => !s.excluded && !s.retired && isDraftStory(s))
    .sort((a, b) => (!!b.pinned - !!a.pinned) || String(b.createdAt).localeCompare(String(a.createdAt)) || b.score - a.score)
    .slice(0, limit);
}

// The class's prospects the notes name (whole names, any case), else none.
function namedProspects(prospects, notes) {
  const text = ` ${String(notes || '').toLowerCase().replace(/[^a-z0-9' -]+/g, ' ')} `;
  return (prospects?.players || []).filter(p => p.name && text.includes(` ${p.name.toLowerCase()} `)).slice(0, 3);
}

const estChars = (segs, cps) => segs.reduce((n, s) => n + s.targetSeconds * cps, 0);

// The rundown, in the shape lib/rundown.js and lib/talk.js produce.
// `receipts` are the Draft Lab's open predictions from the show memory,
// oldest first, for Open the File. `draftNight` is the Hub's rookie draft
// (feed `draft`) for the Draft Night special, and `draftCalls` the scouts'
// graded draft predictions ({ persona, text, status, result }).
function buildDraftLabRundown({
  config, personas, league, context = {}, stories = [], notes = '', title = null, receipts = [], include = [], charBudget = 9000, prospects = null, draftNight = null, draftCalls = [],
}) {
  const night = draftNight?.id ? draftNight : null;
  const plan = night ? config.draftNight : config;
  const cps = config.charsPerSecond || 15;
  const net = personas.network;
  const short = id => personas.anchors.find(a => a.id === id)?.short || id;
  let cardSeq = 0;
  const card = (c, storyId = null) => (c ? { id: `c${++cardSeq}`, type: c.type, data: c.data, storyId } : null);
  const topic = String(notes || '').trim();
  const NO_PLAYS = 'There is no film or play-by-play in the facts: a scout can say what they would want to see or which call they would install, but never describe a real snap, drive or game moment that is not in the facts.';

  // Draft Night covers its own draft only, plus any rookie classes.
  if (night) stories = stories.filter(s => String(s.id).startsWith(`draftfeed:${night.id}:`) || s.type === 'rookies');
  const ofType = t => stories.find(s => s.type === t) || null;
  const drafted = stories.filter(s => ['draft_pick', 'draft_round', 'draft_steal'].includes(s.type));
  const rookies = stories.filter(s => s.type === 'rookies');
  const trades = stories.filter(movesPicks);
  const lead = stories[0] || null;
  // The Hub's class, while its draft is still to come: what the notes name,
  // else the top of the board when there are no notes at all.
  const open = !night && prospects?.players?.length && !prospects.drafted ? prospects : null;
  const named = open ? namedProspects(open, topic) : [];
  const onBoard = named.length ? named : !topic && open ? open.players.slice(0, 3) : [];
  const boardFacts = onBoard.length
    ? ` From the HFL Hub prospect board (${open.name}; public fields and scouting ranges, not ratings): ${onBoard.map(p => S.prospectLine(p)).join(' | ')}.`
    : '';

  const built = {};
  let reopened = null;   // the receipt Open the File pulls, marked as called out on publish
  for (const kind of plan.rundown) {
    const def = config.segments[kind];
    if (!def) continue;
    const seg = { kind, title: def.title, lowerThird: def.lowerThird, set: def.set || 'booth', crosstalk: def.crosstalk || 'none', cast: def.cast.filter(id => personas.anchors.some(a => a.id === id)), targetSeconds: def.seconds, storyIds: [], cards: [], brief: '', core: !!def.core };
    const add = list => { for (const s of list.filter(Boolean)) { if (!seg.storyIds.includes(s.id)) { seg.storyIds.push(s.id); const c = card(s.card, s.id); if (c) seg.cards.push(c); } } };
    switch (kind) {
      case 'open_the_board':
        if (night) {
          add([ofType('draft_pick') || lead]);
          seg.brief = `Draft Night: the ${night.name} is in, ${night.picks} picks over ${night.rounds} round${night.rounds === 1 ? '' : 's'}. Open on the first pick and what tonight will settle: the first round, the grades, and the cards the scouts put on the record.${topic ? ` The commissioner's notes (facts): ${topic}` : ''}`;
          break;
        }
        if (topic) seg.cards.push(card(C.headline('ON THE BOARD', topic.split(/[.!?\n]/)[0].slice(0, 80).toUpperCase(), [], league)));
        else add([lead]);
        seg.brief = topic
          ? `Tonight's board comes from the commissioner's notes (they are the facts for this topic): ${topic}${boardFacts}`
          : lead ? `Tonight's board: "${lead.headline}".${boardFacts}` : boardFacts ? `Tonight's board is the top of the class.${boardFacts}` : '';
        break;
      case 'split_card':
        add([lead, ...drafted.filter(s => s !== lead).slice(0, 2), ...trades.slice(0, 1)]);
        seg.brief = `Argue the decision on the board. ${NO_PLAYS} Prices are picks ("Round 2, Pick 20"); a scout's price is opinion and must say so. A scouting range ("Elite - Great") is a range, never a rating number.`;
        if (!topic && !seg.storyIds.length && !onBoard.length) seg.brief = '';
        break;
      case 'first_job': {
        const list = rookies.slice(0, 2);
        add(list);
        seg.brief = list.length ? 'Which rookie on these lists gets a real job first, and what is it? Only the players, picks and ratings in the facts.' : '';
        if (!list.length && night && ofType('draft_round')) {
          add([ofType('draft_round')]);
          seg.brief = 'Pick two first-rounders from the facts and give each the first job his new team can hand him, from his position, the pick and the facts only.';
        }
        break;
      }
      case 'round_one': {
        const r1 = ofType('draft_round');
        add([r1, ofType('draft_pick')]);
        seg.brief = r1 ? 'Walk Round 1 in order from the facts (the "firstRound" lines), stopping on the picks the scouts would argue about.' : '';
        break;
      }
      case 'steals_and_reaches': {
        const grades = ofType('draft_grades');
        const steal = ofType('draft_steal');
        add([grades, steal]);
        seg.brief = grades || steal ? 'The grades by team, then the value steals and reaches, from the facts.' : '';
        break;
      }
      case 'the_receipts': {
        const calls = (draftCalls || []).filter(c => c?.text && ['right', 'wrong', 'push'].includes(c.status)).slice(0, 6);
        if (calls.length) {
          seg.brief = `The scouts' draft cards, as graded by the league: ${calls.map(c => `${short(c.persona)} said «${c.text}»: ${c.status.toUpperCase()}${c.result ? ` (${c.result})` : ''}`).join(' | ')}.`;
          seg.cast = [...new Set(['ronnie', ...calls.map(c => c.persona)])].filter(id => personas.anchors.some(a => a.id === id));
          seg.calls = calls.map(c => ({ persona: c.persona, text: c.text, status: c.status, result: c.result || '' }));
        }
        break;
      }
      case 'open_the_file': {
        const old = receipts[0];
        if (old) {
          reopened = old.id || null;
          seg.brief = `Open the file on ${short(old.persona)}'s call from ${old.date || 'an earlier episode'}: «${old.text}». ${old.outcome ? `The league since: ${old.outcome}.` : 'The league has not settled it yet: say what evidence would.'} ${short(old.persona)} claims the receipt or owns the miss.`;
          seg.cast = [...new Set(['ronnie', old.persona, ...seg.cast])].filter(id => personas.anchors.some(a => a.id === id)).slice(0, 3);
        }
        break;
      }
      case 'the_receipt':
        seg.brief = onBoard.length
          ? `Each scout on the record in one or two sentences: where ${onBoard[0].name} goes (a round, a top-N, or a team), the job they expect, and what would change their mind. Log each as a prediction in memoryUpdates; a call on where a board prospect goes gets a "draft" check, graded when the Hub has the draft.`
          : 'Each scout on the record in one or two sentences: the pick they would spend, the job they expect, and what would change their mind. Log each as a prediction in memoryUpdates (check kind "none": the commissioner grades these).';
        if (!topic && !stories.length && !onBoard.length) seg.brief = '';
        break;
      case 'press_row':
        seg.brief = `Ronnie asks listeners one question they can answer for their own HFL team, then signs off with "${net.tagline}"`;
        break;
      default:
    }
    seg.cards = seg.cards.filter(Boolean);
    if (!seg.brief) continue;
    seg.brief = `${def.format} ${seg.brief}`;
    built[kind] = seg;
  }

  const forced = new Set((include || []).filter(k => built[k]));
  const chosen = new Set();
  let used = 0;
  for (const k of plan.priority.filter(k => built[k]?.core || forced.has(k))) { chosen.add(k); used += built[k].targetSeconds * cps; }
  charBudget = Math.max(charBudget, Math.ceil(used / 0.9 / 100) * 100);
  const room = charBudget * 0.9;
  for (const k of plan.priority.filter(k => built[k] && !chosen.has(k))) {
    const c = built[k].targetSeconds * cps;
    if (used + c > room) continue;
    chosen.add(k);
    used += c;
  }
  const segments = plan.rundown.filter(k => chosen.has(k)).map(k => built[k]);
  segments.forEach((s, i) => {
    s.id = `s${i + 1}`;
    s.targetWords = Math.round(s.targetSeconds * 2.5);
    delete s.core;
  });

  return {
    type: 'draftlab', phase: context.phase || 'offseason', name: 'draftlab',
    series: 'draftlab',
    title: title || (night ? `${net.name}: Draft Night, the ${night.name}` : null) || `${net.name}: ${topic ? topic.split(/[.!?\n]/)[0].slice(0, 50) : lead ? 'On the Board' : 'Open the Board'}`,
    weekLabel: context.season?.label || '',
    focusWeek: null,
    asOf: null,
    season: context.season || null,
    notes: topic,
    // The board prospect tonight's calls are about, for the template writer's check.
    prospect: onBoard[0]?.name || null,
    // The Hub draft a Draft Night special covers (one special per draft).
    draftNight: night ? night.id : null,
    aStory: null,
    receipts: reopened && segments.some(s => s.kind === 'open_the_file') ? [reopened] : [],
    cameos: 0,
    segments,
    storyIds: [...new Set(segments.flatMap(s => s.storyIds))],
    targetWords: segments.reduce((n, s) => n + s.targetWords, 0),
    charBudget,
    estimatedChars: Math.round(estChars(segments, cps)),
    createdAt: new Date().toISOString(),
  };
}

// ── Live cut-ins (config.live) ─────────────────────────────────────────
// While a draft runs on the HFL Draft Simulator (lib/ingest/draftLive.js),
// the scheduler cuts in with a minute or two from the desk on the picks
// since the last cut-in (lib/channel/scheduler.js draftCutIn). The facts are
// the picks as the simulator sent them, the prospect board's public line
// for a pick who is on it, and any scout's open draft card on him.

// The league team a simulator team name means ("Arizona Cardinals"), or null.
function teamForName(name, league) {
  const n = String(name || '').toLowerCase().trim();
  if (!n) return null;
  const teams = Object.values(league?.teams || {});
  return teams.find(t => String(t.abbr || '').toLowerCase() === n)
    || teams.find(t => t.nickname && (n === t.nickname.toLowerCase() || n.endsWith(` ${t.nickname.toLowerCase()}`)))
    || null;
}

function buildDraftLiveRundown({
  config, personas, league, live, picks, final = false, prospects = null, openCalls = [], cutInNumber = 1,
}) {
  const plan = config.live;
  const net = personas.network;
  const has = id => personas.anchors.some(a => a.id === id);
  const short = id => personas.anchors.find(a => a.id === id)?.short || id;
  const scouts = ['mara', 'dez', 'nora', 'gid'].filter(has);
  // Two scouts a cut-in, taking turns, so every one of them gets the mic.
  const pair = scouts.length ? [scouts[(2 * (cutInNumber - 1)) % scouts.length], scouts[(2 * (cutInNumber - 1) + 1) % scouts.length]] : [];
  const board = new Map((prospects?.players || []).map(p => [S.prospectKey(p.name), p]));
  let cardSeq = 0;
  const pickLine = p => {
    const t = teamForName(p.team, league);
    const who = t ? `the ${t.nickname}` : p.team;
    const b = board.get(S.prospectKey(p.player));
    return `Pick ${p.overall} (round ${p.round}, pick ${p.pick}): ${who} take ${p.player}${p.position ? `, ${p.position}` : ''}${p.ovr != null ? `, ${p.ovr} OVR` : ''}${p.college ? `, ${p.college}` : ''}${p.isAuto ? ' (an auto-pick: the clock ran out)' : ''}${b ? `. Board: projected ${b.projection || 'unprojected'}${b.archetype ? `, ${b.archetype}` : ''}` : ''}`;
  };
  const named = new Set(picks.map(p => S.prospectKey(p.player)));
  const cards = (openCalls || []).filter(c => c?.check?.player && named.has(S.prospectKey(c.check.player))).slice(0, 4);
  const nextTeam = live.next ? teamForName(live.next.team, league) : null;
  const last = picks[picks.length - 1];

  const segments = [];
  for (const kind of plan.rundown) {
    const def = config.segments[kind];
    if (!def) continue;
    const seg = { kind, title: def.title, lowerThird: def.lowerThird, set: def.set || 'booth', crosstalk: def.crosstalk || 'none', cast: [], targetSeconds: def.seconds, storyIds: [], cards: [], brief: '' };
    if (kind === 'on_the_clock') {
      seg.cast = ['ronnie', ...pair, ...cards.map(c => c.persona)].filter((id, i, a) => has(id) && a.indexOf(id) === i).slice(0, 4);
      for (const p of picks.slice(-3)) {
        const t = teamForName(p.team, league);
        seg.cards.push({ id: `c${++cardSeq}`, type: 'headline', data: C.headline(`PICK ${p.overall}`, `${(t?.nickname || p.team).toUpperCase()}: ${p.player.toUpperCase()}${p.position ? `, ${p.position}` : ''}`, t ? [t.id] : [], league).data, storyId: null });
      }
      seg.brief = `${def.format} Live from the ${live.draft.name}${final ? `: that's the draft, all ${live.picks.length} picks are in. The last picks` : picks.length === 1 ? ': the pick is in' : `: ${picks.length} picks since the desk last cut in`}: ${picks.map(pickLine).join(' | ')}.`
        + (cards.length ? ` Open draft cards on these players (graded later, when the Hub has the draft; say so): ${cards.map(c => `${short(c.persona)}: «${c.text}»`).join(' | ')}.` : '')
        + (!final && live.next ? ` On the clock now: ${nextTeam ? `the ${nextTeam.nickname}` : live.next.team}, pick ${live.next.overall}.` : '');
    } else if (kind === 'back_to_the_board') {
      seg.cast = ['ronnie'].filter(has);
      seg.brief = `${def.format} ${final ? 'The draft is over: tell viewers the full Draft Night special comes once the draft is on the HFL Hub.' : 'Send viewers back to the draft and say the desk will be back.'}`;
    }
    if (seg.cast.length) segments.push(seg);
  }
  segments.forEach((s, i) => { s.id = `s${i + 1}`; s.targetWords = Math.round(s.targetSeconds * 2.5); });
  const cps = config.charsPerSecond || 15;
  return {
    type: 'draftlab', phase: 'offseason', name: 'draftlab', series: 'draftlab',
    title: `${net.name} Live: ${live.draft.name}${final ? ', the last pick' : `, pick ${last.overall}`}`,
    weekLabel: '', focusWeek: null, asOf: null, season: null, notes: '',
    prospect: null, draftNight: null,
    live: { draftId: live.draft.id, through: last.overall, final: !!final, picks: picks.map(p => ({ overall: p.overall, team: p.team, player: p.player, position: p.position })) },
    aStory: null, receipts: [], cameos: 0,
    segments,
    storyIds: [],
    targetWords: segments.reduce((n, s) => n + s.targetWords, 0),
    charBudget: 3000,
    estimatedChars: Math.round(segments.reduce((n, s) => n + s.targetSeconds * cps, 0)),
    createdAt: new Date().toISOString(),
  };
}

module.exports = { buildDraftLabRundown, buildDraftLiveRundown, draftLabStories, isDraftStory, namedProspects, teamForName };
