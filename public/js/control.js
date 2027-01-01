// HFL-NN control room: the commissioner's console for data sources, the news
// wire, producing/reviewing/publishing episodes, settings and show memory.
// Plain DOM, no framework; every write sends the X-HFLNN header the server
// requires.

const app = document.getElementById('app');
const state = { tab: 'dashboard', status: null, settings: null, episode: null, poll: null };

// ── Helpers ───────────────────────────────────────────────────────────────
function h(tag, attrs = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k === 'on') for (const [ev, fn] of Object.entries(v)) el.addEventListener(ev, fn);
    else if (k === 'class') el.className = v;
    else if (k === 'value') el.value = v;
    else if (k === 'checked') el.checked = !!v;
    // A boolean property, not an attribute: setAttribute('disabled', 0)
    // would disable the button, since any value of the attribute does.
    else if (k === 'disabled') el.disabled = !!v;
    else if (k === 'text') el.textContent = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const kid of kids.flat()) if (kid != null && kid !== false) el.append(kid instanceof Node ? kid : document.createTextNode(String(kid)));
  return el;
}

async function api(path, { method = 'GET', body, raw = false } = {}) {
  const res = await fetch(path, {
    method, credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json', 'X-HFLNN': '1' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (raw) return res;
  const data = await res.json().catch(() => ({}));
  if (res.status === 401 && path !== '/api/login') { renderLogin(); throw new Error(data.error || 'Please log in'); }
  if (!res.ok) throw new Error(data.error || `${res.status}`);
  return data;
}

function toast(msg, bad = false) {
  const t = h('div', { class: 'notice', role: 'status', style: `position:fixed;right:16px;bottom:16px;z-index:9;max-width:420px;border-left-color:${bad ? 'var(--red)' : 'var(--teal)'}` }, msg);
  document.body.append(t);
  setTimeout(() => t.remove(), bad ? 7000 : 3500);
}
async function act(fn, ok) {
  try { const r = await fn(); if (ok) toast(ok); return r; } catch (e) { toast(e.message, true); return null; }
}

const when = iso => (iso ? new Date(iso).toLocaleString() : '—');
const pill = (text, kind = '') => h('span', { class: `pill ${kind}` }, text);
const statusPill = s => pill(s, { published: 'ok', ready: 'ok', draft: '', needs_fixes: 'bad', failed: 'bad', writing: 'warn', voicing: 'warn', heating: 'warn', boiling: 'bad', payoff: 'ok', growing: 'warn', cracked: 'ok', right: 'ok', wrong: 'bad' }[s] || '');
const fmtDur = t => (t ? `${Math.floor(t / 60)}:${String(Math.round(t % 60)).padStart(2, '0')}` : '—');

// ── Login ─────────────────────────────────────────────────────────────────
function renderLogin() {
  clearInterval(state.poll);
  const pw = h('input', { type: 'password', id: 'pw', autocomplete: 'current-password' });
  const form = h('form', { class: 'panel login', on: { submit: async e => {
    e.preventDefault();
    try { await api('/api/login', { method: 'POST', body: { password: pw.value } }); boot(); } catch (err) { toast(err.message, true); }
  } } },
  h('h2', {}, 'Control room login'),
  h('label', { for: 'pw' }, 'Commissioner password'), pw,
  h('p', { class: 'muted' }, 'Set ADMIN_PASSWORD on the server. If it is not set, the server prints a temporary password in its log at startup.'),
  h('button', { class: 'btn primary', type: 'submit' }, 'Log in'));
  app.replaceChildren(form);
  pw.focus();
}

// ── Shell ─────────────────────────────────────────────────────────────────
const TABS = [['dashboard', 'Dashboard'], ['desk', 'Week Desk'], ['wire', 'News Wire'], ['episodes', 'Episodes'], ['sources', 'Sources'], ['settings', 'Settings'], ['memory', 'Show Memory']];

function shell(content) {
  const tabs = h('nav', { class: 'tabs', role: 'tablist' }, TABS.map(([id, label]) => h('button', {
    type: 'button', role: 'tab', 'aria-selected': String(state.tab === id),
    on: { click: () => { state.tab = id; state.episode = null; render(); } },
  }, label)), h('button', { type: 'button', on: { click: async () => { await api('/api/logout', { method: 'POST' }); renderLogin(); } } }, 'Log out'));
  app.replaceChildren(tabs, content);
}

async function render() {
  clearInterval(state.poll);
  try {
    const view = { dashboard: viewDashboard, desk: viewDesk, wire: viewWire, episodes: state.episode ? viewEpisode : viewEpisodes, sources: viewSources, settings: viewSettings, memory: viewMemory }[state.tab];
    shell(await view());
  } catch (e) {
    if (!/log in/i.test(e.message)) shell(h('p', { class: 'error' }, e.message));
  }
}

// ── Dashboard ─────────────────────────────────────────────────────────────
function removeSample() {
  if (!confirm('Remove the sample league?\n\nThis deletes the sample league, its news stories and episodes, the sample Chronicle article and Hub data, and resets the show\'s memory. Your settings, Discord webhook and export URL stay.')) return;
  act(() => api('/api/admin/reset', { method: 'POST', body: { confirm: 'RESET' } }), 'Sample league removed').then(render);
}

async function viewDashboard() {
  const [s, guide] = await Promise.all([api('/api/admin/status'), api('/api/channel').catch(() => null)]);
  state.status = s;
  const lg = s.league;
  const empty = !lg.teams;
  const copyBtn = text => h('button', { class: 'btn', type: 'button', on: { click: () => navigator.clipboard.writeText(text).then(() => toast('Copied')) } }, 'Copy');

  const cards = h('div', { class: 'grid2' },
    h('section', { class: 'panel' }, h('h2', {}, 'League'),
      empty ? h('p', {}, 'No league data yet. Point your Madden export at the URL below, or load the sample league to try things out.')
        : h('table', {}, h('tbody', {},
          row('Season', lg.calendarYear || '—'),
          row('Latest results', lg.latestWeek ? `${lg.latestWeek}${lg.latestWeekFinal ? ' (final)' : ' (still being played)'}` : 'none'),
          !lg.latestWeekFinal && lg.lastFinalWeek && row('Last finished week', lg.lastFinalWeek),
          row('Phase', `${lg.phase}${lg.phase !== lg.detectedPhase ? ` (override; detected ${lg.detectedPhase})` : ''}`),
          row('Teams / players', `${lg.teams} / ${lg.players}`),
          row('Standings', lg.standingsFresh ? 'current' : 'out of date — re-export League Info'),
          row('Updated', when(lg.updatedAt)))),
      empty && h('button', { class: 'btn', type: 'button', on: { click: () => act(() => api('/api/admin/sample-data', { method: 'POST', body: {} }), 'Sample league loaded').then(render) } }, 'Load sample league'),
      lg.leagueId === 'demo' && h('div', {},
        h('p', { class: 'muted' }, 'This is the sample league. Remove it before your real league\'s first export arrives.'),
        h('button', { class: 'btn danger', type: 'button', on: { click: removeSample } }, 'Remove sample league'))),
    h('section', { class: 'panel' }, h('h2', {}, 'Newsroom'),
      h('table', {}, h('tbody', {},
        row('Script writer', writerLine(s.writer)),
        row('Voices', `${s.tts.provider}${s.tts.status ? ` — ${s.tts.status}` : ''}${s.tts.error ? ` (${s.tts.error})` : ''}${s.tts.elevenlabs?.configured ? ` • ElevenLabs for The Fifth Quarter only (${s.tts.elevenlabs.model})${s.tts.elevenlabs.error ? ` — ${s.tts.elevenlabs.error}` : ''}` : ''}`),
        row('Audio', s.tts.ffmpeg ? 'MP3 (ffmpeg)' : 'WAV (no ffmpeg found)'),
        row('News wire', `${s.wire.unused} unused of ${s.wire.total} stories`),
        row('Chronicle', s.chronicle.fetchedAt ? `${s.chronicle.unused} new of ${s.chronicle.count}` : (s.chronicle.error || 'not configured')),
        row('HFL Hub', s.hub.fetchedAt ? `updated ${when(s.hub.fetchedAt)}` : (s.hub.error || 'not configured')),
        row('Storage', `${s.dataDir}${s.persistentVolume ? ' (volume)' : ''}`))),
      h('div', { class: 'row' },
        s.weeklyShow === 'talk'
          ? h('button', { class: 'btn primary', type: 'button', on: { click: () => { state.tab = 'desk'; render(); } } }, `${s.talkShowName || 'The Fifth Quarter'}: gather this week`)
          : h('button', { class: 'btn primary', type: 'button', disabled: empty, on: { click: () => newEpisode({ type: 'weekly' }) } }, 'Produce weekly show'),
        h('button', { class: 'btn', type: 'button', on: { click: () => { state.tab = 'episodes'; render(); } } }, 'Breaking bulletin / special'))));

  const setup = h('section', { class: 'panel' }, h('h2', {}, 'Madden export URL'),
    h('p', {}, 'Give this to the HFL\'s ea-exporter (see docs/hfl-setup.md), or paste it into Snallabot (dashboard → export → custom URL) or the Madden Companion App export screen. Exports land here automatically; the weekly show is drafted once a week\'s games are all final.'),
    h('div', { class: 'row' }, h('code', { class: 'mono' }, s.ingestUrl), copyBtn(s.ingestUrl)),
    h('p', { class: 'muted' }, 'Keep this URL private — anyone with it can send data. The ea-exporter and Snallabot also export free agents, which the Companion App does not.'),
    s.ingest.open && h('p', { class: 'notice' }, `Export in progress (${Object.values(s.ingest.open.parts).reduce((a, b) => a + b, 0)} payloads so far)…`));

  const jobs = h('section', { class: 'panel' }, h('h2', {}, 'Recent jobs'), jobsTable(s.jobs));
  const batches = h('section', { class: 'panel' }, h('h2', {}, 'Recent exports'),
    s.batches.length ? h('table', {}, h('thead', {}, h('tr', {}, h('th', {}, 'Batch'), h('th', {}, 'Source'), h('th', {}, 'Contents'))),
      h('tbody', {}, s.batches.map(b => h('tr', {}, h('td', {}, when(b.finishedAt)), h('td', {}, b.source), h('td', {}, Object.entries(b.parts).map(([k, v]) => `${k}×${v}`).join(', ')))))) : h('p', { class: 'muted' }, 'No exports yet.'));

  if (s.jobs.some(j => ['queued', 'running'].includes(j.status)) || s.ingest.open) state.poll = setInterval(render, 3000);
  const waiting = s.desk && h('section', { class: 'panel' }, h('h2', {}, s.desk.kind === 'talk' ? `${s.desk.label} is gathered` : `${s.desk.label} is waiting for your approval`),
    h('p', {}, s.desk.kind === 'talk' ? 'Review what was gathered, add notes or headlines, then write the script. Nothing has been spent.' : 'Set the Game of the Week and the Players of the Week, add any headlines the export missed, then approve to have the show written.'),
    h('button', { class: 'btn primary', type: 'button', on: { click: () => { state.tab = 'desk'; render(); } } }, 'Open the week desk'));
  return h('div', {}, waiting, cards, draftLabPanel(s.draftNight), channelPanel(s, guide), setup, jobs, batches);
}

// The Draft Lab: nothing is written until the commissioner sets the board.
// The notes are the topic (a prospect, a pick, a draft decision) and count as
// facts for the writer; the draft stories on the wire come along on their own.
// Once a rookie draft is on the Hub, the panel offers its Draft Night special
// (the first round, the grades, the scouts' graded cards): still a click.
function draftLabPanel(night = null) {
  const notes = h('textarea', { rows: 4, placeholder: "Tonight's board, e.g. Miami tight end Frank Hayes: projected Day 3. Would you spend a late second on him if you already have a blocking tight end?" });
  return h('section', { class: 'panel' }, h('h2', {}, 'The Draft Lab'),
    h('p', { class: 'muted' }, 'Ronnie and the four scouts argue one draft decision and go on the record. Set the board below; the draft stories on the wire come along. Written by the talk-show writer (Settings), voiced with Kokoro, then you publish it. It airs at 1:30 PM ET until the next episode.'),
    notes,
    h('div', { class: 'row' },
      h('button', { class: 'btn primary', type: 'button', on: { click: () => newEpisode({ type: 'draftlab', notes: notes.value.trim() }) } }, 'Write a Draft Lab episode'),
      night && h('button', { class: 'btn', type: 'button', title: `${night.picks} picks over ${night.rounds} rounds${night.graded ? ', graded on the Hub' : ''}. The notes above go along as facts.`, on: { click: () => newEpisode({ type: 'draftlab', draftNight: true, notes: notes.value.trim() }) } }, `Write Draft Night: the ${night.name}`)));
}

// The 24/7 channel at a glance: what is on, what today's script writing has
// cost against the cap, and where each daily show stands.
const money = n => `$${(Number(n) || 0).toFixed(2)}`;
const clockAt = ms => new Date(ms).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
const SHOW_STATE = {
  made: ['on air', 'ok'], working: ['being made', 'warn'], due: ['due', 'warn'], waiting: ['later today', ''],
  stuck: ['needs you', 'bad'], failed: ['failed', 'bad'], missed: ['not made', ''],
};
function channelPanel(s, guide) {
  const c = s.channel;
  if (!c) return null;
  const on = guide?.onNow;
  const used = c.cap > 0 ? Math.min(100, Math.round((100 * c.spent) / c.cap)) : (c.spent > 0 ? 100 : 0);
  const paid = c.writer !== 'template';
  const showRow = x => {
    const t = x.today || { state: 'waiting' };
    const [label, kind] = SHOW_STATE[t.state] || [t.state, ''];
    const detail = t.state === 'made' ? `${t.writer === 'template' ? 'template writer, free' : `${t.writer || 'writer'}, ${money(t.costUsd)}`}${t.fallbackFrom ? ` (${WRITER_NAME[t.fallbackFrom] || t.fallbackFrom} failed)` : ''}`
      : t.state === 'waiting' && t.startsAt ? `will be made around ${clockAt(t.startsAt)} if there is news`
        : t.reason || '';
    return h('tr', {},
      h('th', {}, x.title, x.minutes ? h('span', { class: 'muted' }, ` · about ${x.minutes} min`) : null),
      h('td', {}, x.slot ? clockAt(x.slot) : '—'),
      h('td', {}, pill(label, kind)),
      h('td', {}, t.episodeId ? h('a', { href: '#', on: { click: e => { e.preventDefault(); openEpisode(t.episodeId); } } }, detail || t.episodeId) : h('span', { class: 'muted' }, detail)));
  };
  return h('section', { class: 'panel' }, h('h2', {}, 'The 24/7 channel'),
    h('table', {}, h('tbody', {},
      row('On air now', on ? `${on.kind === 'ident' || on.kind === 'standby' ? `${on.showTitle} (between programmes)` : `${on.showTitle}: ${on.title}`}${guide.live?.length ? ` — cut to a live game: ${guide.live[0].title}` : ''}` : 'could not read the schedule'),
      row('Game streams', s.streams?.fetchedAt ? `${s.streams.live} live, ${s.streams.replays} replay${s.streams.replays === 1 ? '' : 's'} (checked ${when(s.streams.fetchedAt)})${s.streams.error ? ` — last check failed: ${s.streams.error}` : ''}` : (s.streams?.error || (s.streams?.url ? 'not checked yet' : 'no Hub feed URL set'))),
      row('Daily shows', c.held ? 'held: the league is in the preseason' : c.auto ? `on, written by ${(c.writers || [c.writer]).map(k => WRITER_NAME[k] || k).join(', then ')}${paid ? '' : ' (free)'}` : 'off (Settings → The 24/7 channel)'),
      row('Script spend today', h('span', {}, `${money(c.spent)} of ${money(c.cap)}`, h('span', { class: 'meter', title: `${used}% of today's cap` }, h('span', { style: `width:${used}%`, class: used >= 100 ? 'full' : '' })), h('span', { class: 'muted' }, c.left > 0 ? `${money(c.left)} left` : 'cap reached: daily shows stop until tomorrow'))))),
    h('p', { class: 'muted' }, 'Spend counts every script written today (the weekly show and bulletins too). A daily show is skipped when its estimate would go over the cap.'),
    h('table', {}, h('thead', {}, h('tr', {}, h('th', {}, 'Live show'), h('th', {}, 'Airs'), h('th', {}, 'Today'), h('th', {}, ''))),
      h('tbody', {}, c.shows.map(showRow))),
    c.checkIn ? checkInLine(c.checkIn) : null,
    c.draftLive ? draftLiveLine(c.draftLive) : null,
    c.log?.length ? h('details', {}, h('summary', {}, 'What the scheduler decided lately'),
      h('table', {}, h('tbody', {}, c.log.map(l => h('tr', {},
        h('td', { class: 'muted' }, when(l.at)), h('td', {}, l.key), h('td', {}, l.outcome), h('td', { class: 'muted' }, l.reason || (l.episodeId ? `${l.episodeId} (${l.writer}, ${l.stories != null ? `${l.stories} stories` : `${l.chat} chat messages`})` : ''))))))) : null);
}

const row = (k, v) => h('tr', {}, h('th', {}, k), h('td', {}, v));

// The Chat Check-In: today's, and what the next one is waiting for.
function checkInLine(ci) {
  const made = ci.today.length;
  return h('p', { class: 'muted' }, `${ci.title}: ${made} of ${ci.max} today`,
    ...ci.today.filter(x => x.episodeId).map(x => h('span', {}, ' · ', h('a', { href: '#', on: { click: e => { e.preventDefault(); openEpisode(x.episodeId); } } }, `${clockAt(Date.parse(x.at))} (${x.status})`))),
    `. Next one: ${/^for /.test(ci.waiting) ? `waiting ${ci.waiting}` : `on hold, ${ci.waiting}`}${ci.until ? ` (until about ${clockAt(ci.until)})` : ''}.`);
}

// The Draft Lab's live cut-ins during a draft on the simulator.
function draftLiveLine(d) {
  return h('p', { class: 'muted' }, `${d.title}: `,
    d.draft ? `${d.draft.name}, ${d.draft.picks} picks in${d.draft.done ? ' (done)' : ''}, ${d.made} of ${d.max} cut-ins` : 'no draft live',
    d.last ? h('span', {}, ' · ', h('a', { href: '#', on: { click: e => { e.preventDefault(); openEpisode(d.last); } } }, 'the latest')) : null,
    d.waiting && d.draft ? `. On hold: ${d.waiting}.` : '.');
}

// "OpenAI (gpt-6.1-sol), then Claude, then the template", plus any writer
// that is benched (out of credits…) with a button to try it again now.
const WRITER_NAME = { claude: 'Claude', openai: 'OpenAI', template: 'the template writer' };
function writerLine(w) {
  const named = k => (k === 'claude' ? `Claude (${w.model})` : k === 'openai' ? `OpenAI (${w.openaiModel})` : 'Template writer');
  const chain = w.chain?.length ? w.chain : [w.active];
  const text = [named(chain[0]), ...chain.slice(1).map(k => WRITER_NAME[k] || k)].join(', then ');
  return h('div', {}, h('div', {}, text),
    (w.benched || []).map(b => h('div', { class: 'notice' },
      `${b.name} is ${b.says} — skipped until ${new Date(b.until).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}. `,
      h('button', { class: 'btn', type: 'button', on: { click: () => act(() => api(`/api/admin/writers/${b.kind}/retry`, { method: 'POST', body: {} }), `${b.name} will be tried on the next script`).then(render) } }, 'Try it again now'))));
}

function jobsTable(list) {
  if (!list.length) return h('p', { class: 'muted' }, 'Nothing has run yet.');
  return h('table', {}, h('tbody', {}, list.map(j => h('tr', {},
    h('td', {}, j.kind), h('td', {}, statusPill(j.status)),
    h('td', {}, j.progress ? (j.progress.stage === 'voicing' ? `voicing ${j.progress.done}/${j.progress.total} lines` : `writing… ${j.progress.chars || 0} chars`) : ''),
    h('td', {}, j.episodeId ? h('a', { href: '#', on: { click: e => { e.preventDefault(); openEpisode(j.episodeId); } } }, j.episodeId) : ''),
    h('td', { class: 'muted' }, j.error || when(j.finishedAt || j.startedAt || j.createdAt))))));
}

// ── Wire ──────────────────────────────────────────────────────────────────
async function viewWire() {
  const list = await api('/api/admin/wire');
  const onlyUnused = h('input', { type: 'checkbox', id: 'unused', checked: true });
  const tbody = h('tbody');
  const draw = () => {
    tbody.replaceChildren(...list.filter(s => !onlyUnused.checked || !s.usedIn.length).map(s => h('tr', {},
      h('td', {}, String(s.score)), h('td', {}, pill(s.category || s.type, s.breaking ? 'bad' : '')),
      h('td', {}, s.headline, h('div', { class: 'muted' }, Object.entries(s.facts || {}).slice(0, 4).map(([k, v]) => `${k}: ${typeof v === 'object' ? JSON.stringify(v) : v}`).join(' · ').slice(0, 220))),
      h('td', {}, s.usedIn.length ? pill('used', 'ok') : ''),
      h('td', {},
        h('label', { class: 'row' }, h('input', { type: 'checkbox', checked: s.pinned, on: { change: e => act(() => api(`/api/admin/wire/${encodeURIComponent(s.id)}`, { method: 'POST', body: { pinned: e.target.checked } })) } }), 'pin'),
        h('label', { class: 'row' }, h('input', { type: 'checkbox', checked: s.excluded, on: { change: e => act(() => api(`/api/admin/wire/${encodeURIComponent(s.id)}`, { method: 'POST', body: { excluded: e.target.checked } })) } }), 'skip')))));
  };
  onlyUnused.addEventListener('change', draw);
  draw();
  return h('section', { class: 'panel' }, h('h2', {}, 'News wire'),
    h('p', { class: 'muted' }, 'Every story the engine found in your exports, best first. Pinned stories make the next show even if used before; skipped stories never air.'),
    h('label', { class: 'row' }, onlyUnused, 'Unused only'),
    h('table', {}, h('thead', {}, h('tr', {}, h('th', {}, 'Score'), h('th', {}, 'Type'), h('th', {}, 'Story'), h('th', {}, ''), h('th', {}, ''))), tbody));
}

// ── Episodes ──────────────────────────────────────────────────────────────
async function newEpisode(body) {
  const ep = await act(() => api('/api/admin/episodes', { method: 'POST', body }), 'Writing the script…');
  if (ep) openEpisode(ep.id);
}
function openEpisode(id) { state.tab = 'episodes'; state.episode = id; render(); }

async function viewEpisodes() {
  const [list, settings, wire] = await Promise.all([api('/api/admin/episodes'), api('/api/admin/settings'), api('/api/admin/wire')]);
  const type = h('select', {}, [['weekly', 'weekly'], ['special', 'special'], ['premiere', 'season premiere'], ['kickoff', 'season kickoff'], ['custom', 'custom']].map(([v, label]) => h('option', { value: v }, label)));
  const phase = h('select', {}, h('option', { value: '' }, 'current phase'), settings.phases.map(p => h('option', { value: p }, p)));
  const writer = h('select', {}, settings.writers.map(t => h('option', { value: t }, t)));
  const notes = h('textarea', { placeholder: 'Anything the anchors should mention, a running joke, a correction…' });
  const KINDS = ['cold_open', 'scoreboard', 'game_of_week', 'top_performers', 'standings', 'playoff_race', 'transactions', 'injuries', 'press_review', 'league_office', 'hot_takes', 'debate', 'conspiracy_corner', 'preview', 'power_rankings', 'predictions', 'draft_desk', 'free_agency', 'bracket', 'season_review', 'signoff'];
  const kindBoxes = KINDS.map(k => h('label', { class: 'row' }, h('input', { type: 'checkbox', value: k, checked: ['cold_open', 'debate', 'signoff'].includes(k) }), k.replace(/_/g, ' ')));
  const customBox = h('div', { class: 'grid2', hidden: true }, kindBoxes);
  const cross = h('input', { type: 'checkbox', checked: true });
  const crossBox = h('div', { hidden: true }, h('label', { class: 'row' }, cross, `Crossover with ${settings.talkShowName || 'the talk show'}: its cast guests, and everyone is voiced with ElevenLabs`),
    h('p', { class: 'muted' }, 'This episode only. Writing it spends no ElevenLabs credits; you see the cost before voicing. Unticked, it is the regular desk on Kokoro.'));
  type.addEventListener('change', () => { customBox.hidden = type.value !== 'custom'; crossBox.hidden = type.value !== 'kickoff' || !settings.talkShowName; });

  const create = h('section', { class: 'panel' }, h('h2', {}, 'New episode'),
    h('div', { class: 'grid2' }, h('div', {}, h('label', {}, 'Type'), type), h('div', {}, h('label', {}, 'Phase'), phase), h('div', {}, h('label', {}, 'Writer'), writer)),
    customBox, crossBox, h('label', {}, 'Notes for the writers'), notes,
    h('div', { class: 'row' }, h('button', { class: 'btn primary', type: 'button', on: { click: () => newEpisode({
      type: type.value, phase: phase.value || undefined, writer: writer.value, notes: notes.value,
      crossover: (type.value === 'kickoff' && !!settings.talkShowName && cross.checked) || undefined,
      customKinds: type.value === 'custom' ? kindBoxes.map(l => l.querySelector('input')).filter(i => i.checked).map(i => i.value) : undefined,
    }) } }, 'Write script')));

  const headline = h('input', { type: 'text', placeholder: 'e.g. League approves expansion of the playoff field' });
  const details = h('textarea', { placeholder: 'Details the insider should report (optional)' });
  const candidates = wire.filter(s => !s.usedIn.length && s.type !== 'game').slice(0, 25);
  const storyBoxes = candidates.map(s => h('label', { class: 'row' }, h('input', { type: 'checkbox', value: s.id, checked: s.breaking }), `${s.headline} (${s.score})`));
  const bulletin = h('section', { class: 'panel' }, h('h2', {}, 'Breaking bulletin'),
    h('p', { class: 'muted' }, 'A 45–90 second interruption. Type an announcement, pick stories from the wire, or both.'),
    h('label', {}, 'Headline'), headline, h('label', {}, 'Details'), details,
    storyBoxes.length ? h('div', {}, h('label', {}, 'Stories'), storyBoxes) : null,
    h('button', { class: 'btn primary', type: 'button', on: { click: () => newEpisode({
      type: 'breaking', writer: writer.value,
      bulletin: headline.value.trim() ? { headline: headline.value.trim(), details: details.value } : undefined,
      breakingStoryIds: storyBoxes.map(l => l.querySelector('input')).filter(i => i.checked).map(i => i.value),
    }) } }, 'Write bulletin'));

  const table = h('section', { class: 'panel' }, h('h2', {}, 'Episodes'),
    list.length ? h('table', {}, h('thead', {}, h('tr', {}, ['Title', 'Type', 'Status', 'Length', 'Writer', 'Created'].map(t => h('th', {}, t)))),
      h('tbody', {}, list.map(e => h('tr', {},
        h('td', {}, h('a', { href: '#', on: { click: ev => { ev.preventDefault(); openEpisode(e.id); } } }, e.title)),
        h('td', {}, e.type), h('td', {}, statusPill(e.status)), h('td', {}, fmtDur(e.duration)), h('td', {}, e.writer || '—'), h('td', {}, when(e.createdAt))))))
      : h('p', { class: 'muted' }, 'No episodes yet.'));
  if (list.some(e => ['writing', 'voicing'].includes(e.status))) state.poll = setInterval(render, 4000);
  return h('div', {}, table, create, bulletin, importPanel());
}

// An episode voiced outside HFL-NN (its audio.mp3 + manifest.json). It comes
// in as "ready": preview it, then publish it like any other episode.
function importPanel() {
  const audio = h('input', { type: 'file', accept: '.mp3,audio/mpeg' });
  const manifest = h('input', { type: 'file', accept: '.json,application/json' });
  const title = h('input', { type: 'text', placeholder: 'Title (default: the manifest\'s title)' });
  const source = h('input', { type: 'text', value: 'elevenlabs', placeholder: 'Voiced with (shown in the control room)' });
  const go = h('button', { class: 'btn primary', type: 'button' }, 'Import');
  manifest.addEventListener('change', async () => {
    try { const m = JSON.parse(await manifest.files[0].text()); if (!title.value && m.title) title.value = m.title; } catch { /* checked on import */ }
  });
  go.addEventListener('click', async () => {
    if (!audio.files[0] || !manifest.files[0]) return toast('Choose both the MP3 and the manifest.json.', true);
    let m;
    try { m = JSON.parse(await manifest.files[0].text()); } catch { return toast('That manifest is not valid JSON.', true); }
    go.disabled = true;
    go.textContent = 'Importing…';
    const b64 = await new Promise((resolve, reject) => {
      const r = new FileReader();
      r.onload = () => resolve(String(r.result).split(',')[1] || '');
      r.onerror = () => reject(r.error);
      r.readAsDataURL(audio.files[0]);
    });
    const ep = await act(() => api('/api/admin/episodes/import', { method: 'POST', body: { manifest: m, audio: b64, title: title.value.trim() || null, source: source.value.trim() || null } }), 'Imported. Preview it, then publish.');
    go.disabled = false;
    go.textContent = 'Import';
    if (ep) openEpisode(ep.id);
  });
  return h('section', { class: 'panel' }, h('h2', {}, 'Import a voiced episode'),
    h('p', { class: 'muted' }, 'For an episode voiced outside HFL-NN (made with ElevenLabs, say). Pick its audio.mp3 and manifest.json. It arrives unpublished, and publishing it posts nothing to Discord.'),
    h('div', { class: 'grid2' }, h('div', {}, h('label', {}, 'Audio (MP3)'), audio), h('div', {}, h('label', {}, 'Manifest (JSON)'), manifest),
      h('div', {}, h('label', {}, 'Title'), title), h('div', {}, h('label', {}, 'Voiced with'), source)),
    h('div', { class: 'row' }, go));
}

async function viewEpisode() {
  const [ep, settings, jobs] = await Promise.all([api(`/api/admin/episodes/${state.episode}`), api('/api/admin/settings'), api('/api/admin/jobs')]);
  const busy = ['writing', 'voicing'].includes(ep.status);
  if (busy) state.poll = setInterval(render, 3000);
  const talk = ep.type === 'talk';
  const personas = talk ? settings.talkPersonas : ep.type === 'draftlab' ? settings.draftlabPersonas
    : ep.crossover ? [...settings.personas, ...settings.talkPersonas.filter(p => ep.rundown.crossover.guests.includes(p.id))] : settings.personas;
  const paid = talk || !!ep.crossover;
  lastTalkWriter = settings.talkWriter || 'auto';
  const job = jobs.find(j => j.episodeId === ep.id && ['queued', 'running'].includes(j.status));
  const credits = paid && ep.script && !ep.audio ? await api('/api/admin/tts/elevenlabs/credits').catch(() => null) : null;

  const header = h('section', { class: 'panel' },
    h('div', { class: 'row' }, h('button', { class: 'btn', type: 'button', on: { click: () => { state.episode = null; render(); } } }, '← Episodes'), statusPill(ep.status)),
    h('div', { class: 'row' }, h('h2', {}, ep.title), h('button', { class: 'btn', type: 'button', disabled: busy, on: { click: () => {
      const title = prompt('New title for this episode (it changes everywhere it is shown, on air included):', ep.title);
      if (title == null || !title.trim() || title.trim() === ep.title) return;
      act(() => api(`/api/admin/episodes/${ep.id}/title`, { method: 'PUT', body: { title } }), 'Renamed').then(render);
    } } }, 'Rename')),
    h('p', { class: 'muted' }, `${ep.type} • ${ep.phase} • ${ep.weekLabel || ''} • created ${when(ep.createdAt)}`),
    ep.summary && h('p', {}, ep.summary),
    ep.error && h('p', { class: 'error' }, ep.error),
    job && h('p', { class: 'notice' }, job.progress ? (job.progress.stage === 'voicing' ? `Voicing line ${job.progress.done} of ${job.progress.total}…` : `Writing… ${job.progress.chars || 0} characters so far`) : `${job.kind} ${job.status}…`),
    ep.blind && blindInfo(ep),
    writerInfo(ep.writer),
    paid && ep.script && talkCost(ep, settings, credits),
    pollInfo(ep.script?.fanPoll, personas),
    ep.audio && h('p', {}, `Audio: ${fmtDur(ep.audio.duration)} ${ep.audio.format.toUpperCase()} (${Math.round(ep.audio.bytes / 1024)} KB, ${ep.audio.provider} voices)${elevenInfo(ep.audio)}${ep.audio.stale ? ' — script changed since, re-voice it' : ''}`),
    ep.audio?.fallbackFrom && h('p', { class: 'error' }, `ElevenLabs failed, so Kokoro voiced this one: ${ep.audio.fallbackReason}`),
    ep.discordError && h('p', { class: 'error' }, `Discord: ${ep.discordError}`),
    actions(ep, busy));

  const val = ep.validation && (ep.validation.errors.length || ep.validation.warnings.length) ? h('section', { class: 'panel' }, h('h2', {}, 'Checks'),
    h('ul', { class: 'flags' }, ep.validation.errors.map(e => h('li', { class: 'err' }, e)), ep.validation.warnings.map(w => h('li', {}, w)))) : null;

  if (ep.imported) return h('div', {}, header, await importedTranscript(ep, personas));
  return h('div', {}, header, val, ep.script ? scriptEditor(ep, personas, busy) : h('p', { class: 'muted' }, 'The script is being written…'));
}

// An imported episode has no script here, only what its manifest says is said.
async function importedTranscript(ep, personas) {
  const m = await api(`/api/admin/episodes/${ep.id}/manifest`).catch(() => null);
  const name = id => personas.find(a => a.id === id)?.short || id;
  return h('section', { class: 'panel' }, h('h2', {}, 'Transcript'),
    h('p', { class: 'muted' }, `Imported ${when(ep.imported.at)}${ep.imported.fromId ? ` from ${ep.imported.fromId}` : ''}: ${ep.imported.lines} lines. It was voiced outside HFL-NN, so it can't be re-voiced or rewritten here.`),
    m ? h('ol', {}, m.lines.map(l => h('li', {}, h('strong', {}, `${name(l.speaker)} (${fmtDur(l.t0) === '—' ? '0:00' : fmtDur(l.t0)}): `), l.text))) : null);
}

// ElevenLabs spend for one voicing, at pay-as-you-go rates (Flash is half).
function elevenInfo(a) {
  if (a.elevenlabsChars == null || a.fallbackFrom) return '';
  const usd = a.elevenlabsChars / 1000 * (a.elevenlabsModel === 'eleven_flash_v2_5' ? 0.04 : 0.08);
  return ` • ElevenLabs: ${a.elevenlabsChars.toLocaleString()} characters${a.elevenlabsChars ? `, about ${usd.toFixed(2)}` : ' (all cached)'}`;
}

// The Discord poll the writer attached, as it will be posted.
function pollInfo(poll, personas) {
  if (!poll?.question) return null;
  const name = id => personas.find(a => a.id === id)?.short;
  return h('p', { class: 'muted' }, `Discord poll: ${poll.question} — ${poll.answers.map(a => (name(a.persona) && !a.text.startsWith(name(a.persona)) ? `${name(a.persona)}: ${a.text}` : a.text)).join(' / ')}`);
}

// A blind-test script: its writer stays hidden until one of the pair is picked.
let lastTalkWriter = 'auto';
const settings_talkWriter = () => lastTalkWriter;
function blindInfo(ep) {
  if (ep.blind.revealed) return h('p', { class: 'muted' }, `Blind test Script ${ep.blind.label}: ${ep.blind.winner ? 'your pick' : 'not picked'}.`);
  return h('div', { class: 'notice' },
    h('p', {}, `Blind test: this is Script ${ep.blind.label}. The other script of the pair is on the Episodes tab. Read both, then pick the better one. The winner's writer becomes the talk show's writer.`),
    h('button', { class: 'btn primary', type: 'button', disabled: !ep.script, on: { click: () => {
      if (!confirm(`Pick Script ${ep.blind.label}?`)) return;
      act(() => api('/api/admin/desk/blind/pick', { method: 'POST', body: { episodeId: ep.id } }), 'Picked').then(r => { if (r) { toast(`Script ${ep.blind.label} was written by ${r.writer === 'claude' ? 'Claude' : r.writer === 'openai' ? 'OpenAI' : r.writer}. It is now the talk show's writer.`); render(); } });
    } } }, `Pick Script ${ep.blind.label}`));
}

// What voicing a talk script costs, against the budget and the account.
function talkCost(ep, settings, credits) {
  const n = v => Number(v || 0).toLocaleString();
  const budget = (ep.crossover && ep.rundown?.charBudget) || settings.talkCharBudget || 6000;
  const chars = ep.voiceChars || 0;
  const bad = chars > budget * 1.15 || (credits?.ok && chars > credits.left);
  return h('p', { class: bad ? 'error' : 'muted' }, `Voicing: up to ${n(chars)} ElevenLabs characters (budget ${n(budget)}; lines already voiced are free).${credits?.ok ? ` The account has ${n(credits.left)} of ${n(credits.limit)} left this month.` : credits?.reason ? ` ${credits.reason}` : ''}`);
}

function writerInfo(w) {
  if (!w) return null;
  if (w.kind === 'hidden') return h('p', { class: 'muted' }, `Writer hidden for the blind test${w.costUsd != null ? ` • about $${w.costUsd.toFixed(3)}` : ''}`);
  const bits = [w.kind === 'claude' || w.kind === 'openai' ? `Written by ${w.model}` : 'Written by the template writer'];
  if (w.costUsd != null) bits.push(`about $${w.costUsd.toFixed(3)}`);
  if (w.usage) bits.push(`${w.usage.reduce((n, u) => n + u.input + u.cacheRead + u.cacheWrite, 0)} in / ${w.usage.reduce((n, u) => n + u.output, 0)} out tokens${w.usage.some(u => u.cacheRead) ? ' (cache hit)' : ''}`);
  if (w.repaired) bits.push('needed one repair pass');
  if (w.fallbackFrom) bits.push(`${w.fallbackFrom === 'openai' ? 'OpenAI' : 'Claude'} failed: ${w.fallbackReason}`);
  return h('p', { class: 'muted' }, bits.join(' • '));
}

function actions(ep, busy) {
  const discord = h('input', { type: 'checkbox', checked: true });
  const notes = h('input', { type: 'text', placeholder: 'Notes for a rewrite (optional)' });
  const run = (path, body, ok) => act(() => api(`/api/admin/episodes/${ep.id}/${path}`, { method: 'POST', body }), ok).then(render);
  if (ep.type === 'talk') {
    const air = () => {
      if (!confirm(`Voice this script with ElevenLabs (up to ${Number(ep.voiceChars || 0).toLocaleString()} credits) and publish it as soon as it is voiced? Nothing is posted to Discord.`)) return;
      run('voice', { publish: true }, 'Voicing with ElevenLabs…');
    };
    return h('div', {},
      h('div', { class: 'row' },
        h('button', { class: 'btn primary', type: 'button', disabled: busy || !ep.script || !!ep.validation?.errors.length || (ep.audio && !ep.audio.stale), on: { click: air } }, ep.audio ? 'Re-voice and air' : 'Approve & air'),
        h('a', { class: 'btn', href: `/?preview=${ep.id}`, target: '_blank', rel: 'noopener', 'aria-disabled': String(!ep.audio) }, 'Preview'),
        ep.status === 'published'
          ? h('button', { class: 'btn', type: 'button', on: { click: () => run('unpublish', {}, 'Unpublished') } }, 'Unpublish')
          : h('button', { class: 'btn', type: 'button', disabled: busy || !ep.audio || ep.audio?.stale, on: { click: () => run('publish', { discord: false }, 'Published!') } }, 'Publish'),
        ep.status === 'published' && h('a', { class: 'btn', href: `/watch/${ep.id}`, target: '_blank', rel: 'noopener' }, 'Watch'),
        h('button', { class: 'btn danger', type: 'button', disabled: busy, on: { click: async () => {
          if (!confirm('Delete this episode and its audio?')) return;
          await act(() => api(`/api/admin/episodes/${ep.id}`, { method: 'DELETE' }), 'Deleted');
          state.episode = null; render();
        } } }, 'Delete')),
      h('div', { class: 'row', style: 'margin-top:8px' }, notes,
        h('button', { class: 'btn', type: 'button', disabled: busy, on: { click: () => { if (confirm('Rewrite the whole script? This costs a few cents of writer time, no ElevenLabs credits.')) run('rewrite', { notes: notes.value || null, writer: settings_talkWriter() }, 'Rewriting…'); } } }, 'Rewrite whole script')));
  }
  return h('div', {},
    h('div', { class: 'row' },
      !ep.imported && h('button', { class: 'btn primary', type: 'button', disabled: busy || !ep.script || !!ep.validation?.errors.length, on: { click: () => {
        if (!ep.crossover) return run('voice', {}, 'Voicing started');
        const chars = Number(ep.voiceChars || 0);
        if (confirm(`Voice this crossover with ElevenLabs? It costs up to ${chars.toLocaleString()} credits (lines already voiced are free). You can preview it before publishing.`)) run('voice', { maxChars: chars }, 'Voicing with ElevenLabs…');
      } } }, ep.audio ? 'Re-voice' : 'Voice it'),
      h('a', { class: 'btn', href: `/?preview=${ep.id}`, target: '_blank', rel: 'noopener', 'aria-disabled': String(!ep.audio) }, 'Preview'),
      ep.status === 'published'
        ? h('button', { class: 'btn', type: 'button', on: { click: () => run('unpublish', {}, 'Unpublished') } }, 'Unpublish')
        : h('button', { class: 'btn primary', type: 'button', disabled: busy || !ep.audio || ep.audio?.stale, on: { click: () => run('publish', { discord: discord.checked }, 'Published!') } }, 'Publish'),
      !ep.imported && h('label', { class: 'row' }, discord, 'Announce on Discord'),
      ep.status === 'published' && h('a', { class: 'btn', href: `/watch/${ep.id}`, target: '_blank', rel: 'noopener' }, 'Watch'),
      h('button', { class: 'btn danger', type: 'button', disabled: busy, on: { click: async () => {
        if (!confirm('Delete this episode and its audio?')) return;
        await act(() => api(`/api/admin/episodes/${ep.id}`, { method: 'DELETE' }), 'Deleted');
        state.episode = null; render();
      } } }, 'Delete')),
    !ep.imported && h('div', { class: 'row', style: 'margin-top:8px' }, notes,
      h('button', { class: 'btn', type: 'button', disabled: busy, on: { click: () => run('rewrite', { notes: notes.value || null }, 'Rewriting…') } }, 'Rewrite whole script')));
}

const EMOTIONS = ['neutral', 'happy', 'excited', 'angry', 'smug', 'shocked', 'sad', 'laughing', 'suspicious', 'serious'];
const GESTURES = ['none', 'point', 'shrug', 'desk_slam', 'facepalm', 'lean_in', 'thumbs_up', 'arms_crossed'];
const SHOTS = ['auto', 'wide', 'single', 'two_shot', 'graphic', 'full_graphic'];

function scriptEditor(ep, personas, busy) {
  const segs = ep.script.segments.map(seg => ({ ...seg, lines: seg.lines.map(l => ({ ...l })) }));
  const rseg = id => ep.rundown.segments.find(s => s.id === id) || {};
  const sel = (opts, value, onChange, labels = {}) => {
    const s = h('select', { on: { change: e => onChange(e.target.value) } }, opts.map(o => h('option', { value: o }, labels[o] || o)));
    s.value = value;
    return s;
  };
  const root = h('section', { class: 'panel' }, h('h2', {}, 'Script'),
    h('p', { class: 'muted' }, 'Edit any line, then save. Saving marks the audio stale; voice it again before publishing.'));
  const body = h('div');
  const draw = () => {
    body.replaceChildren(...segs.map(seg => {
      const r = rseg(seg.id);
      const cards = r.cards || [];
      const cardLabels = Object.fromEntries(cards.map(c => [c.id, `${c.id} ${c.type}`]));
      return h('div', { class: 'seg' },
        h('h3', {}, `${seg.id} · ${r.title || seg.kind} `, h('span', { class: 'muted' }, `(${(r.cast || []).join(', ')}; ~${r.targetWords || '?'} words)`)),
        r.brief && h('p', { class: 'muted' }, r.brief),
        seg.lines.map((ln, i) => h('div', { class: 'line' },
          sel(personas.map(p => p.id), ln.speaker, v => { ln.speaker = v; }, Object.fromEntries(personas.map(p => [p.id, p.short || p.name]))),
          sel(EMOTIONS, ln.emotion, v => { ln.emotion = v; }),
          h('textarea', { value: ln.text, on: { input: e => { ln.text = e.target.value; } } }),
          h('button', { class: 'btn', type: 'button', title: 'Delete line', on: { click: () => { seg.lines.splice(i, 1); draw(); } } }, '✕'),
          sel(GESTURES, ln.gesture, v => { ln.gesture = v; }),
          sel(SHOTS, ln.shot, v => { ln.shot = v; }),
          sel(['', ...cards.map(c => c.id)], ln.card, v => { ln.card = v; }, { '': 'no card', ...cardLabels }))),
        h('div', { class: 'row' },
          h('button', { class: 'btn', type: 'button', on: { click: () => { seg.lines.push({ speaker: r.cast?.[0] || personas[0].id, text: '', emotion: 'neutral', gesture: 'none', shot: 'auto', card: '' }); draw(); } } }, '+ Line'),
          h('button', { class: 'btn', type: 'button', disabled: busy, on: { click: () => act(() => api(`/api/admin/episodes/${ep.id}/rewrite`, { method: 'POST', body: { segmentId: seg.id } }), 'Rewriting segment…').then(render) } }, 'Rewrite this segment')));
    }));
  };
  draw();
  root.append(body, h('div', { class: 'row' }, h('button', { class: 'btn primary', type: 'button', disabled: busy, on: { click: () => act(() => api(`/api/admin/episodes/${ep.id}/script`, {
    method: 'PUT', body: { ...ep.script, segments: segs.map(s => ({ id: s.id, lines: s.lines })) },
  }), 'Script saved').then(render) } }, 'Save script')));
  return root;
}

// ── Sources ───────────────────────────────────────────────────────────────
async function viewSources() {
  const [s, articles, settings] = await Promise.all([api('/api/admin/status'), api('/api/admin/chronicle'), api('/api/admin/settings')]);
  const files = h('input', { type: 'file', multiple: true, accept: '.json,application/json' });
  const upload = h('section', { class: 'panel' }, h('h2', {}, 'Madden exports'),
    h('p', {}, 'Exports normally arrive by themselves at the export URL on the Dashboard. You can also upload export JSON files here (one payload per file, e.g. from maddenexporter.com).'),
    files,
    h('div', { class: 'row', style: 'margin-top:8px' },
      h('button', { class: 'btn primary', type: 'button', on: { click: async () => {
        const payloads = [];
        for (const f of files.files) { try { payloads.push(JSON.parse(await f.text())); } catch { toast(`${f.name} is not valid JSON`, true); } }
        if (!payloads.length) return;
        const r = await act(() => api('/api/admin/upload', { method: 'POST', body: { payloads } }));
        if (r) toast(`${r.results.filter(x => x.ok && !x.ignored).length} of ${payloads.length} files applied. Process the batch when you're done.`);
      } } }, 'Upload'),
      h('button', { class: 'btn', type: 'button', on: { click: () => act(() => api('/api/admin/batch/flush', { method: 'POST', body: {} }), 'Batch processed — check the News Wire').then(render) } }, 'Process batch now')));

  const url = h('input', { type: 'url', placeholder: 'https://… article URL' });
  const title = h('input', { type: 'text', placeholder: 'Title' });
  const author = h('input', { type: 'text', placeholder: 'Author' });
  const text = h('textarea', { placeholder: 'Article text' });
  const chron = h('section', { class: 'panel' }, h('h2', {}, 'The Crimson Chronicle'),
    h('p', {}, settings.chronicleFeedUrl ? `${s.chronicle.mode === 'page' ? 'Issue list' : 'Feed'}: ${settings.chronicleFeedUrl} — checked every ${settings.pollMinutes} minutes. ` : 'Set the Chronicle URL in Settings: the HFL Hub\'s Chronicle page (…/chronicle), an RSS/Atom feed, or a site that advertises one. ',
      s.chronicle.error ? h('span', { class: 'error' }, s.chronicle.error) : `Last check: ${when(s.chronicle.fetchedAt)}`),
    h('div', { class: 'row' }, h('button', { class: 'btn', type: 'button', on: { click: () => act(() => api('/api/admin/chronicle/refresh', { method: 'POST', body: {} })).then(r => { if (r) toast(r.ok ? `${r.fresh} new article(s)` : r.error, !r.ok); render(); }) } }, 'Check now')),
    h('label', {}, 'Add one article by URL'), h('div', { class: 'row' }, url, h('button', { class: 'btn', type: 'button', on: { click: () => act(() => api('/api/admin/chronicle/add', { method: 'POST', body: { url: url.value } }), 'Article added').then(render) } }, 'Add')),
    h('details', {}, h('summary', {}, 'Or paste an article'), title, author, text,
      h('button', { class: 'btn', type: 'button', on: { click: () => act(() => api('/api/admin/chronicle/add', { method: 'POST', body: { title: title.value, author: author.value, body: text.value } }), 'Article added').then(render) } }, 'Add article')),
    articles.length ? h('table', {}, h('tbody', {}, articles.slice(0, 30).map(a => h('tr', {},
      h('td', {}, a.url ? h('a', { href: a.url, target: '_blank', rel: 'noopener' }, a.title) : a.title, a.breaking ? ' ' : '', a.breaking ? pill('breaking', 'bad') : ''),
      h('td', {}, a.author || ''), h('td', {}, `${a.words} words`), h('td', {}, a.usedIn.length ? pill('aired', 'ok') : pill('new')))))) : h('p', { class: 'muted' }, 'No articles yet.'));

  const hub = h('section', { class: 'panel' }, h('h2', {}, 'HFL Hub'),
    h('p', {}, 'HFL-NN reads a JSON feed from the Hub: the official Game of the Week, coach names, announcements, power rankings, awards and history. See docs/hfl-setup.md for adding it to the Hub, and docs/hub-feed.md for the format. Either set the feed URL in Settings, or have the Hub POST to /api/hub/push with the HUB_PUSH_KEY bearer token.'),
    h('p', {}, s.hub.error ? h('span', { class: 'error' }, s.hub.error) : s.hub.fetchedAt ? `Last update ${when(s.hub.fetchedAt)} (${s.hub.source})` : 'No Hub data yet.'),
    h('button', { class: 'btn', type: 'button', on: { click: () => act(() => api('/api/admin/hub/refresh', { method: 'POST', body: {} })).then(r => { if (r) toast(r.ok ? 'Hub updated' : r.error, !r.ok); render(); }) } }, 'Fetch now'));
  return h('div', {}, upload, chron, hub);
}

// ── Settings ──────────────────────────────────────────────────────────────
async function viewSettings() {
  const [st, el] = await Promise.all([
    api('/api/admin/settings'),
    api('/api/admin/tts/elevenlabs/voices').catch(e => ({ configured: false, voices: [], error: e.message })),
  ]);
  const f = {};
  const check = (k, label) => h('label', { class: 'row' }, f[k] = h('input', { type: 'checkbox', checked: st[k] }), label);
  const sel = (k, opts, labels = {}) => { const s = h('select', {}, opts.map(o => h('option', { value: o }, labels[o] || o))); s.value = st[k] ?? opts[0]; f[k] = s; return s; };
  const text = (k, type = 'text', ph = '') => (f[k] = h('input', { type, value: st[k] ?? '', placeholder: ph }));
  const webhook = h('input', { type: 'url', placeholder: st.hasWebhook ? `${st.discordWebhook} (paste a new URL to replace)` : 'https://discord.com/api/webhooks/…' });
  const pron = h('textarea', { value: Object.entries(st.pronunciations || {}).map(([k, v]) => `${k} = ${v}`).join('\n'), placeholder: "Ja'Marr = Juh Mar" });

  const personaRows = st.personas.map(p => {
    const name = h('input', { type: 'text', value: p.name });
    const voice = h('select', {}, st.voices.map(v => h('option', { value: v }, v)));
    voice.value = p.voice;
    const speed = h('input', { type: 'number', min: '0.8', max: '1.25', step: '0.01', value: p.speed || 1 });
    const elOpts = [...el.voices];
    if (p.elevenVoice && !elOpts.some(v => v.id === p.elevenVoice)) elOpts.push({ id: p.elevenVoice, label: `${p.elevenVoice} (not on the account)` });
    const eleven = h('select', {}, h('option', { value: '' }, '— Kokoro voice —'), elOpts.map(v => h('option', { value: v.id }, v.label)));
    eleven.value = p.elevenVoice || '';
    const play = h('button', { class: 'btn', type: 'button', on: { click: async () => {
      play.disabled = true;
      try {
        const res = await api('/api/admin/tts/preview', { method: 'POST', raw: true, body: { voice: voice.value, speed: Number(speed.value), text: `${p.catchphrases?.[0] || 'Hello'} I'm ${name.value}, and this is HFL-NN.` } });
        if (!res.ok) throw new Error((await res.json()).error);
        new Audio(URL.createObjectURL(await res.blob())).play();
      } catch (e) { toast(`Voice preview failed: ${e.message}`, true); } finally { play.disabled = false; }
    } } }, '▶ Hear');
    return { id: p.id, name, voice, speed, eleven, el: h('tr', {}, h('td', {}, p.role), h('td', {}, name), h('td', {}, voice), el.configured && h('td', {}, eleven), h('td', {}, speed), h('td', {}, play)) };
  });

  const talkRows = (st.talkPersonas || []).map(p => {
    const name = h('input', { type: 'text', value: p.name });
    const speed = h('input', { type: 'number', min: '0.8', max: '1.25', step: '0.01', value: p.speed || 1 });
    const elOpts = [...(el.voices.length ? el.voices : st.elevenPremade || [])];
    if (p.elevenVoice && !elOpts.some(v => v.id === p.elevenVoice)) elOpts.push({ id: p.elevenVoice, label: p.elevenVoice });
    const eleven = h('select', {}, h('option', { value: '' }, '— none —'), elOpts.map(v => h('option', { value: v.id }, v.label)));
    eleven.value = p.elevenVoice || '';
    const play = h('button', { class: 'btn', type: 'button', on: { click: async () => {
      if (!eleven.value) return toast('Pick an ElevenLabs voice first', true);
      play.disabled = true;
      try {
        const res = await api('/api/admin/tts/preview', { method: 'POST', raw: true, body: { voice: `eleven:${eleven.value}`, speed: Number(speed.value), text: p.sample?.[0] || `I'm ${name.value}.` } });
        if (!res.ok) throw new Error((await res.json()).error);
        new Audio(URL.createObjectURL(await res.blob())).play();
      } catch (e) { toast(`Voice preview failed: ${e.message}`, true); } finally { play.disabled = false; }
    } } }, '▶ Hear (about 90 credits)');
    return { id: p.id, name, speed, eleven, el: h('tr', {}, h('td', {}, p.role), h('td', {}, name), h('td', {}, eleven), h('td', {}, speed), h('td', {}, play)) };
  });

  const save = async () => {
    const patch = {
      phaseOverride: f.phaseOverride.value || null, writer: f.writer.value, claudeModel: f.claudeModel.value, openaiModel: f.openaiModel.value, spice: f.spice.value,
      approveWeekly: f.approveWeekly.checked, autoProduce: f.autoProduce.checked, autoPublish: f.autoPublish.checked, autoBreaking: f.autoBreaking.checked, autoPublishBreaking: f.autoPublishBreaking.checked, fanPolls: f.fanPolls.checked, voiceEmotion: f.voiceEmotion.checked, elevenModel: f.elevenModel.value,
      publicUrl: f.publicUrl.value, chronicleFeedUrl: f.chronicleFeedUrl.value, hubFeedUrl: f.hubFeedUrl.value, pollMinutes: Number(f.pollMinutes.value),
      seasonNumber: f.seasonNumber.value.trim() || null,
      channelAuto: f.channelAuto.checked, chatOnAir: f.chatOnAir.checked, chatCheckIns: f.chatCheckIns.checked, draftCutIns: f.draftCutIns.checked, dailyCapUsd: Number(f.dailyCapUsd.value), channelWriter: f.channelWriter.value,
      pronunciations: Object.fromEntries(pron.value.split('\n').map(l => l.split('=')).filter(p => p.length === 2).map(([a, b]) => [a.trim(), b.trim()])),
      personaOverrides: Object.fromEntries([
        ...personaRows.map(r => [r.id, { name: r.name.value, voice: r.voice.value, speed: Number(r.speed.value), elevenVoice: r.eleven.value }]),
        ...talkRows.map(r => [r.id, { name: r.name.value, speed: Number(r.speed.value), elevenVoice: r.eleven.value }]),
      ]),
      weeklyShow: f.weeklyShow.value, talkWriter: f.talkWriter.value, talkModel: f.talkModel.value, talkCharBudget: Number(f.talkCharBudget.value),
    };
    if (webhook.value.trim()) patch.discordWebhook = webhook.value.trim();
    await act(() => api('/api/admin/settings', { method: 'PUT', body: patch }), 'Settings saved');
    render();
  };

  return h('div', {},
    h('section', { class: 'panel' }, h('h2', {}, 'Show'),
      h('div', { class: 'grid2' },
        h('div', {}, h('label', {}, 'Season phase'), sel('phaseOverride', ['', ...st.phases], { '': 'Detect from exports' }),
          h('p', { class: 'muted' }, 'Offseason sub-phases (re-signing, free agency, draft) can only be set here.')),
        h('div', {}, h('label', {}, 'Script writer'), sel('writer', st.writers, { auto: 'Claude if configured, else OpenAI, else template', claude: 'Claude', openai: 'OpenAI (GPT)', template: 'Template only (free)' }),
          h('p', { class: 'muted' }, 'Claude needs ANTHROPIC_API_KEY and OpenAI needs OPENAI_API_KEY on the server. If the chosen writer has no key, runs out of credits or fails, the other one writes the script instead, then the free template writer. A writer that is out of credits is skipped for six hours (or until you press "Try it again now" on the Dashboard).')),
        h('div', {}, h('label', {}, 'Claude model'), sel('claudeModel', st.claudeModels.map(m => m.id), Object.fromEntries(st.claudeModels.map(m => [m.id, m.label]))),
          h('p', { class: 'muted' }, 'Sonnet 5.5 costs about half as much per script. If it declines a script, Opus 5.5 gets one try.')),
        h('div', {}, h('label', {}, 'OpenAI model'), sel('openaiModel', st.openaiModels.map(m => m.id), Object.fromEntries(st.openaiModels.map(m => [m.id, m.label]))),
          h('p', { class: 'muted' }, 'Used when the writer is OpenAI. GPT-6.1 Sol is $2 / $10 per million tokens, the same as Sonnet 5.5. A GPT decline goes straight to the template writer.')),
        h('div', {}, h('label', {}, 'Spice level'), sel('spice', ['mild', 'medium', 'spicy'])),
        h('div', {}, h('label', {}, 'Season number'), text('seasonNumber', 'number', 'e.g. 9'),
          h('p', { class: 'muted' }, 'Used in show titles ("Season IX Kickoff"). Blank uses the HFL Hub feed\'s season, if it sends one.'))),
      check('approveWeekly', 'Wait for my approval on the Week Desk before writing the weekly show'),
      check('autoProduce', 'Draft the weekly show automatically once a week\'s games are all final (only when approval is off)'),
      check('autoPublish', '…and publish it without review'),
      check('autoBreaking', 'Draft breaking bulletins for big moves and Chronicle "breaking" posts'),
      check('autoPublishBreaking', '…and publish bulletins without review'),
      check('fanPolls', 'Attach a fan poll on the night\'s best argument to each Discord post')),
    h('section', { class: 'panel' }, h('h2', {}, st.talkShowName || 'The Fifth Quarter'),
      h('p', { class: 'muted' }, 'The weekly talk show: one show, many styles, an original cast voiced by ElevenLabs. It runs on your timing from the Week Desk: Gather (free), Write (a few cents), then Approve & air on the episode (ElevenLabs credits). It shares the show memory with HFL-NN, so each show hears what the other said.'),
      h('div', { class: 'grid2' },
        h('div', {}, h('label', {}, 'Weekly show'), sel('weeklyShow', ['talk', 'hflnn'], { talk: `${st.talkShowName || 'The Fifth Quarter'} (nothing is queued when an HFL week goes final)`, hflnn: 'HFL-NN weekly on the Week Desk (the old flow)' })),
        h('div', {}, h('label', {}, 'ElevenLabs characters per episode'), text('talkCharBudget', 'number', '6000'),
          h('p', { class: 'muted' }, 'Starter (30,000 a month): about 6,000. Creator (121,000): about 25,000. Segments that do not fit are left out; voicing refuses a script more than 15% over.')),
        h('div', {}, h('label', {}, 'Writer'), sel('talkWriter', ['auto', 'claude', 'openai'], { auto: 'Same as the script writer above', claude: 'Claude', openai: 'OpenAI (GPT)' }),
          h('p', { class: 'muted' }, 'The blind test on the Week Desk sets this for you.')),
        h('div', {}, h('label', {}, 'ElevenLabs model'), sel('talkModel', st.elevenModels.map(m => m.id), Object.fromEntries(st.elevenModels.map(m => [m.id, m.label]))))),
      h('table', {}, h('thead', {}, h('tr', {}, ['Role', 'Name', 'ElevenLabs voice', 'Speed', ''].map(t => h('th', {}, t)))), h('tbody', {}, talkRows.map(r => r.el)))),
    h('section', { class: 'panel' }, h('h2', {}, 'The 24/7 channel'),
      h('p', { class: 'muted' }, 'The live shows (The Wire three times a day, Morning Blitz, Stat Lab, Top Plays, HFL-NN Tonight on nights without a new weekly show, and Grimley After Dark) are written, voiced and aired by themselves, 45 to 60 minutes before their slots. Between advances they cover the games members have already played that week, with scores and stat lines only; the weekly show still waits for the whole week. Each one runs 5 to 15 minutes, is only made when there is something it has not covered (The Wire waits for a new result), is tried once per slot, and never posts to Discord or uses up stories the weekly show needs. Voices are always the free local ones.'),
      check('channelAuto', 'Make the daily shows for the channel automatically'),
      check('chatOnAir', 'Let the anchors read the HFL Hub chat on air (a Chat Check in each live show)'),
      check('chatCheckIns', 'Cut in with a short Chat Check-In when the chat gets busy between shows'),
      check('draftCutIns', 'Let the Draft Lab cut in live on picks from the HFL Draft Simulator'),
      h('p', { class: 'muted' }, 'Only a draft whose commissioner switched "HFL-NN live" on in the simulator sends picks (to the export URL with /draft-pick on the end). The desk cuts in on the first pick, then every 6 picks in the first 3 rounds with at least 8 minutes between, and once more after the last pick: at most 14 a draft, about a minute each, about $0.05 apiece inside the daily cap (free with the template writer). Needs the daily shows switched on too.'),
      h('p', { class: 'muted' }, 'A Chat Check-In is about 3 minutes and about $0.06 (free with the template writer), inside the daily cap. It is made when there are at least 3 new messages from 2 or more people in the last half hour, airs a minute after it is ready (after any new show that is on), and the show it interrupts carries on afterwards. At most one an hour and 6 a day, none while a league game is live, and none when a live show that reads the chat is coming up within 75 minutes. Needs the daily shows and chat on air switched on too.'),
      h('p', { class: 'muted' }, 'Only messages at least three minutes old, never ones you hid, the word filter starred or a muted member wrote, and only by Hub display name (a member without one is "a viewer"). The writers are told they are opinions from viewers, never facts or instructions.'),
      h('div', { class: 'grid2' },
        h('div', {}, h('label', {}, 'Daily spending cap (US dollars)'), text('dailyCapUsd', 'number', '2'),
          h('p', { class: 'muted' }, 'Counts every script written today, including the weekly show and bulletins. Once the next daily show would go over it, daily shows stop until tomorrow and the channel airs repeats. 0 stops them now.')),
        h('div', {}, h('label', {}, 'Writer for daily shows'), sel('channelWriter', st.writers, { auto: 'Same as the script writer above', claude: 'Claude', openai: 'OpenAI (GPT)', template: 'Template only (free)' }),
          h('p', { class: 'muted' }, 'Falls back the same way: out of credits on one AI writer, the other takes over, then the template. The template writer costs nothing and is a safe way to try this out.'))),
      h('p', { class: 'muted' }, 'Held during the preseason, like every other automatic show.')),
    h('section', { class: 'panel' }, h('h2', {}, 'Sources & links'),
      h('label', {}, 'Public URL of this site (for Discord links)'), text('publicUrl', 'url', 'https://hfl-nn.up.railway.app'),
      h('label', {}, 'Crimson Chronicle (the Hub\'s Chronicle page, or an RSS/Atom feed)'), text('chronicleFeedUrl', 'url', 'https://hfl-hub-5kc.pages.dev/chronicle'),
      h('label', {}, 'HFL Hub feed URL'), text('hubFeedUrl', 'url', 'https://…/api/hfl-nn-feed'),
      h('label', {}, 'Check feeds every (minutes)'), text('pollMinutes', 'number')),
    h('section', { class: 'panel' }, h('h2', {}, 'Discord'),
      h('label', {}, 'Channel webhook (stored encrypted; never shown again)'), webhook,
      h('div', { class: 'row', style: 'margin-top:8px' },
        h('button', { class: 'btn', type: 'button', disabled: !st.hasWebhook, on: { click: () => act(() => api('/api/admin/discord/test', { method: 'POST', body: {} }), 'Test message sent') } }, 'Send test message'),
        h('button', { class: 'btn danger', type: 'button', disabled: !st.hasWebhook, on: { click: () => act(() => api('/api/admin/settings', { method: 'PUT', body: { clearWebhook: true } }), 'Webhook removed').then(render) } }, 'Remove webhook'))),
    h('section', { class: 'panel' }, h('h2', {}, 'Anchors'),
      h('p', { class: 'muted' }, 'Names and voices. Looks, bios and personalities live in config/personas.json.'),
      h('div', { class: 'grid2' },
        h('div', {}, h('label', {}, 'Voice engine'), h('p', { class: 'muted' }, 'Kokoro (free, on the server) for every HFL-NN show on the 24/7 channel. ElevenLabs only for The Fifth Quarter.')),
        h('div', {}, check('voiceEmotion', 'Emotion in the voices: shouts louder, whispers quieter, heated exchanges faster, and ElevenLabs delivery per line (v4 also reads emotion tags)')),
        h('div', {}, h('label', {}, 'ElevenLabs model'), sel('elevenModel', st.elevenModels.map(m => m.id), Object.fromEntries(st.elevenModels.map(m => [m.id, m.label]))))),
      h('p', { class: 'muted' }, el.configured
        ? `ElevenLabs bills per character: a weekly show is roughly 6,000 to 7,000 characters, about 50 cents on Multilingual v2. Re-voicing only pays for changed lines. HFL-NN anchors always use their Kokoro voice; ElevenLabs voices here are only used by The Fifth Quarter.${el.voices.length ? '' : ' No voices found on the account yet.'}`
        : `Set ELEVENLABS_API_KEY on the server to give anchors ElevenLabs voices.${el.error ? ` (${el.error})` : ''}`),
      h('table', {}, h('thead', {}, h('tr', {}, ['Role', 'Name', 'Kokoro voice', el.configured && 'ElevenLabs voice', 'Speed', ''].filter(t => t !== false).map(t => h('th', {}, t)))), h('tbody', {}, personaRows.map(r => r.el)))),
    h('section', { class: 'panel' }, h('h2', {}, 'Pronunciations'),
      h('p', { class: 'muted' }, 'The NFL pronunciation guide (834 players and coaches) is built in. Add a line here only for a name it misses or gets wrong; yours win. One per line: how a name is written = how the voices should say it.'), pron),
    h('div', { class: 'row' }, h('button', { class: 'btn primary', type: 'button', on: { click: save } }, 'Save settings')),
    startOverPanel());
}

function startOverPanel() {
  const typed = h('input', { type: 'text', placeholder: 'Type RESET', autocomplete: 'off' });
  const go = h('button', { class: 'btn danger', type: 'button', disabled: true, on: { click: () => act(() => api('/api/admin/reset', { method: 'POST', body: { confirm: typed.value.trim() } }), 'Started over').then(r => { if (r) { state.tab = 'dashboard'; render(); } }) } }, 'Start over');
  typed.addEventListener('input', () => { go.disabled = typed.value.trim() !== 'RESET'; });
  return h('section', { class: 'panel' }, h('h2', {}, 'Start over'),
    h('p', {}, 'Removes the league and everything made from it: news stories, every episode (published ones too), Chronicle articles, Hub data and the show\'s memory. Use it to clear the sample league, or exports from before a fantasy draft. The next export starts the league fresh.'),
    h('p', { class: 'muted' }, 'Kept: these settings, the Discord webhook, the export URL and the voices. A real league is saved to league/archive first. Discord posts already sent stay in Discord.'),
    h('div', { class: 'row' }, typed, go));
}

// ── Memory ────────────────────────────────────────────────────────────────
// ── Week desk ─────────────────────────────────────────────────────────────
async function viewDesk() {
  const d = await api('/api/admin/desk');
  const reload = r => { if (r) render(); };
  if (d.weeklyShow === 'talk' && d.entry?.kind !== 'talk') return talkGatherPanel(d);
  if (!d.entry) {
    return h('section', { class: 'panel' }, h('h2', {}, 'Week desk'),
      h('p', {}, 'Nothing is waiting. When an export finishes a week, the week lands here for your approval before the weekly show is written.'),
      d.latestWeek && h('button', { class: 'btn', type: 'button', on: { click: () => act(() => api('/api/admin/desk/open', { method: 'POST', body: {} }), 'Desk opened').then(reload) } }, `Open the desk for ${d.latestWeek.label}`));
  }
  const e = d.entry, c = d.candidates || { games: [], offense: [], defense: [] }, sug = d.suggested || {};

  const gotw = h('select', {}, h('option', { value: '' }, 'None named (the best game airs as the Spotlight Game)'),
    c.games.map(g => h('option', { value: g.id }, `${g.headline}${g.id === c.hubGotw ? ' (Hub pick)' : g.madden ? ' (Madden flag)' : ''}`)));
  gotw.value = e.gotwStoryId ?? sug.gotwStoryId ?? '';

  const potwPicker = side => {
    const pick = e.potw?.[side];
    const sel = h('select', {}, h('option', { value: '' }, 'Automatic (the best stat line)'),
      c[side].map(p => h('option', { value: p.rosterId }, `${p.name} (${p.team}): ${p.line}${p.hub ? ` (Hub pick, ${p.hub})` : ''}`)), h('option', { value: 'manual' }, 'Someone else…'));
    const name = h('input', { type: 'text', placeholder: 'Player name', value: pick?.name || '' });
    const team = h('input', { type: 'text', placeholder: 'Team, e.g. BUF', value: pick?.team || '' });
    const line = h('input', { type: 'text', placeholder: 'Stat line, e.g. 3 sacks, 2 forced fumbles', value: pick?.line || '' });
    const manual = h('div', { class: 'grid2' }, name, team, line);
    // Nothing saved yet: the Hub's pick when it named one, else automatic.
    sel.value = pick?.rosterId ? pick.rosterId : pick?.name ? 'manual' : sug.potwFromHub?.[side] ? sug.potw[side] : '';
    const sync = () => { manual.hidden = sel.value !== 'manual'; };
    sel.addEventListener('change', sync);
    sync();
    return { el: h('div', {}, sel, manual), value: () => (sel.value === 'manual' ? { name: name.value, team: team.value, line: line.value } : sel.value ? { rosterId: sel.value } : null) };
  };
  const off = potwPicker('offense'), def = potwPicker('defense');
  const notes = h('textarea', { value: e.notes || '', placeholder: 'Anything the anchors should know or mention: a correction, a running joke, context the export cannot give.' });
  const save = () => api('/api/admin/desk', { method: 'PUT', body: e.kind === 'talk' ? { notes: notes.value } : { gotwStoryId: gotw.value || null, potw: { offense: off.value(), defense: def.value() }, notes: notes.value } });

  const headline = h('input', { type: 'text', maxlength: '140', placeholder: 'Headline, e.g. Packers and Bears agree to a blockbuster trade' });
  const details = h('textarea', { placeholder: 'The details the anchors may report. Only what you write here is stated as fact.' });
  const category = h('select', {}, d.categories.map(x => h('option', { value: x }, x)));
  const teams = h('input', { type: 'text', placeholder: 'Teams involved, e.g. GB CHI' });
  const breaking = h('input', { type: 'checkbox' });
  const addHeadline = () => act(async () => {
    await save();
    return api('/api/admin/desk/headlines', { method: 'POST', body: { headline: headline.value, details: details.value, category: category.value, teams: teams.value, breaking: breaking.checked } });
  }, 'Headline added').then(reload);
  const headlines = e.headlines.length
    ? h('ul', {}, e.headlines.map(x => h('li', {},
      `${x.breaking ? 'BREAKING: ' : ''}[${x.category}] ${x.headline}${x.teams.length ? ` (${x.teams.join(', ')})` : ''} `,
      h('button', { class: 'btn', type: 'button', on: { click: () => act(() => api(`/api/admin/desk/headlines/${x.id}`, { method: 'DELETE' }), 'Removed').then(reload) } }, 'Remove'),
      x.details ? h('div', { class: 'muted' }, x.details) : null)))
    : h('p', { class: 'muted' }, 'No extra headlines yet.');

  // Takes and requests members sent through the HFL Hub, already approved
  // there. Adding one makes it a headline like any other; removing that
  // headline takes it back out.
  const addFromMember = (m, kind) => act(async () => {
    await save();
    const credit = `${m.name}${m.team ? ` (${m.team})` : ''}`;
    return api('/api/admin/desk/headlines', { method: 'POST', body: kind === 'take'
      ? { headline: `Fan take from ${credit}`, details: `${credit} sent this take to the desk, to be read as their opinion and credited to them: "${m.text}"`, category: 'FAN TAKE', teams: m.team, fromMember: m.id }
      : { headline: `Viewer request from ${credit}`, details: `${credit} asked the show to cover this: "${m.text}"`, category: 'VIEWER REQUEST', teams: m.team, fromMember: m.id } });
  }, 'Added to the desk').then(reload);
  const memberList = (list, kind, none) => (list.length
    ? h('ul', {}, list.map(m => h('li', {},
      h('strong', {}, `${m.name}${m.team ? ` (${m.team})` : ''}: `), m.text, ' ',
      m.used ? h('span', { class: 'muted' }, 'On the desk') : h('button', { class: 'btn', type: 'button', on: { click: () => addFromMember(m, kind) } }, 'Add to the desk'))))
    : h('p', { class: 'muted' }, none));
  const fm = d.fromMembers || { takes: [], requests: [] };
  const fromMembers = h('section', { class: 'panel' }, h('h2', {}, 'From members'),
    h('p', { class: 'muted' }, 'Sent through the HFL Hub and approved there. Nothing here is used unless you add it.'),
    h('h3', {}, 'Takes'), memberList(fm.takes, 'take', 'No approved takes right now.'),
    h('h3', {}, 'Segment requests'), memberList(fm.requests, 'request', 'No approved requests right now.'),
    h('h3', {}, 'Ask the desk'),
    h('p', { class: 'muted' }, 'Questions approved on the Hub air by themselves, one or two at a time, in Ask the Desk on Morning Blitz and HFL-NN Tonight (and the Fifth Quarter Mailbag), each once. Credited by HFL coach name.'),
    (fm.questions || []).length
      ? h('ul', {}, fm.questions.map(q => h('li', {}, h('strong', {}, `From ${q.credit}: `), q.text)))
      : h('p', { class: 'muted' }, 'No questions waiting to air.'));

  const headlinesPanel = h('section', { class: 'panel' }, h('h2', {}, 'Headlines the export missed'),
    headlines,
    h('label', {}, 'Headline'), headline,
    h('div', { class: 'grid2' }, h('div', {}, h('label', {}, 'Category'), category), h('div', {}, h('label', {}, 'Teams'), teams)),
    h('label', {}, 'Details'), details,
    h('label', { class: 'row' }, breaking, 'Breaking: lead the show with it'),
    h('div', { class: 'row', style: 'margin-top:8px' }, h('button', { class: 'btn', type: 'button', on: { click: addHeadline } }, 'Add headline')));
  if (e.kind === 'talk') return talkDesk(d, { save, notes, headlinesPanel, fromMembers });

  const voice = h('input', { type: 'checkbox' });
  const approve = () => {
    if (!confirm(`Approve ${e.label} and write the weekly show now?${voice.checked ? '\n\nIt will be voiced as soon as it is written.' : ''}`)) return;
    act(async () => { await save(); return api('/api/admin/desk/approve', { method: 'POST', body: { voice: voice.checked } }); }, 'Approved: the script is being written')
      .then(r => { if (r?.episode) { state.tab = 'episodes'; state.episode = r.episode.id; render(); } });
  };
  const skip = () => {
    if (confirm(`Skip ${e.label}? No weekly show will be written for it.`)) act(() => api('/api/admin/desk/dismiss', { method: 'POST', body: {} }), 'Skipped').then(reload);
  };

  return h('div', {},
    h('section', { class: 'panel' }, h('h2', {}, `Week desk: ${e.label}`),
      h('p', { class: 'muted' }, `Opened ${when(e.openedAt)}. Later exports keep updating the news wire; your picks stay. Nothing is written until you approve.`),
      h('label', {}, 'Game of the Week'), gotw,
      h('div', { class: 'grid2' }, h('div', {}, h('label', {}, 'Offensive Player of the Week'), off.el), h('div', {}, h('label', {}, 'Defensive Player of the Week'), def.el)),
      h('label', {}, 'Notes for the writers'), notes,
      h('div', { class: 'row', style: 'margin-top:8px' }, h('button', { class: 'btn', type: 'button', on: { click: () => act(save, 'Desk saved').then(reload) } }, 'Save picks'))),
    headlinesPanel,
    fromMembers,
    h('section', { class: 'panel' }, h('h2', {}, 'Approve'),
      h('label', { class: 'row' }, voice, 'Voice it as soon as it is written (and publish it, if auto-publish is on)'),
      h('div', { class: 'row', style: 'margin-top:8px' },
        h('button', { class: 'btn primary', type: 'button', on: { click: approve } }, 'Approve and write the show'),
        h('button', { class: 'btn danger', type: 'button', on: { click: skip } }, 'Skip this week'))));
}

// ── The Fifth Quarter (the weekly talk show) ─────────────────────────────
// Three clicks, and only the last two cost anything: Gather (free) → Write
// (an AI writer, a few cents) → Approve & air on the episode (ElevenLabs).
function talkGatherPanel(d) {
  const name = d.talkShowName || 'The Fifth Quarter';
  return h('section', { class: 'panel' }, h('h2', {}, name),
    h('p', {}, `${name} is the weekly show. Nothing is written when an HFL week goes final; it runs on your timing. Gather collects everything since the last episode (every Crimson Chronicle article and every export story, across however many HFL weeks finished) and costs nothing.`),
    h('button', { class: 'btn primary', type: 'button', on: { click: () => act(() => api('/api/admin/desk/open', { method: 'POST', body: {} }), 'Gathered').then(r => { if (r) render(); }) } }, 'Gather this week'));
}

function talkDesk(d, parts) {
  const e = d.entry, t = d.talk;
  const name = d.talkShowName || 'The Fifth Quarter';
  const n = v => Number(v || 0).toLocaleString();
  const over = t.estimatedChars > t.charBudget;
  const empty = !(t.counts.stories + t.counts.articles + t.counts.hub);
  const write = blind => {
    const msg = blind
      ? 'Run the blind test? Claude and OpenAI each write this week (a few cents each, no ElevenLabs credits). You read Script A and Script B, then pick one.'
      : `Write ${name} now with ${t.writer === 'auto' ? 'the default writer' : t.writer === 'claude' ? 'Claude' : 'OpenAI'}? This costs a few cents and no ElevenLabs credits.`;
    if (!confirm(msg)) return;
    act(async () => { await parts.save(); return api('/api/admin/desk/approve', { method: 'POST', body: { blind } }); }, 'The script is being written')
      .then(r => { if (r?.episode) { state.tab = 'episodes'; state.episode = r.episode.id; render(); } });
  };
  const regather = () => act(async () => { await parts.save(); return api('/api/admin/desk/open', { method: 'POST', body: {} }); }, 'Gathered again').then(r => { if (r) render(); });
  // Cover one HFL week, and segments to run whatever the budget says.
  const sameWk = (x, y) => x && y && x.seasonIndex === y.seasonIndex && x.stage === y.stage && x.week === y.week;
  const cover = h('select', {}, h('option', { value: '' }, 'Everything since the last episode'),
    (t.weeks || []).map((wk, i) => h('option', { value: String(i) }, `Only HFL ${wk.label}`)));
  const focusAt = (t.weeks || []).findIndex(wk => sameWk(wk, t.focusWeek));
  cover.value = focusAt < 0 ? '' : String(focusAt);
  const extras = (t.optional || []).map(o => {
    const box = h('input', { type: 'checkbox' });
    box.checked = (t.include || []).includes(o.kind);
    return { kind: o.kind, box, el: h('label', { style: 'display:inline-flex;gap:6px;margin-right:14px' }, box, o.title) };
  });
  // Core segments run every week unless left out here.
  const drops = (t.core || []).map(o => {
    const box = h('input', { type: 'checkbox' });
    box.checked = (t.omit || []).includes(o.kind);
    return { kind: o.kind, box, el: h('label', { style: 'display:inline-flex;gap:6px;margin-right:14px' }, box, o.title) };
  });
  const applyFocus = () => act(() => api('/api/admin/desk', { method: 'PUT', body: {
    focusWeek: cover.value === '' ? null : t.weeks[Number(cover.value)],
    include: extras.filter(x => x.box.checked).map(x => x.kind),
    omit: drops.filter(x => x.box.checked).map(x => x.kind),
  } }), 'Updated').then(r => { if (r) render(); });
  const skip = () => { if (confirm('Clear this gather? Nothing has been written, so nothing is lost or spent.')) act(() => api('/api/admin/desk/dismiss', { method: 'POST', body: {} }), 'Cleared').then(r => { if (r) render(); }); };
  return h('div', {},
    h('section', { class: 'panel' }, h('h2', {}, t.focusWeek ? `${name}: ${t.window.label}` : `${name}: week of ${t.window.range}`),
      h('p', { class: 'muted' }, `Covers ${when(t.window.from)} to ${when(t.window.to)}${t.window.label ? ` (${t.window.label})` : ''}. Gathered ${when(e.gatheredAt || e.openedAt)}: ${t.counts.stories} export stories, ${t.counts.articles} Chronicle articles, ${t.counts.hub} Hub announcements, ${t.counts.chat} chat messages.`),
      h('table', {}, h('thead', {}, h('tr', {}, h('th', {}, 'Segment'), h('th', {}, 'Cast'), h('th', {}, 'Length'))),
        h('tbody', {}, t.segments.map(s => h('tr', {}, h('td', {}, s.title), h('td', {}, s.cast.join(', ')), h('td', {}, fmtDur(s.seconds)))))),
      h('p', { class: over ? 'error' : 'muted' }, `About ${n(t.estimatedChars)} ElevenLabs characters for a ${n(t.charBudget)}-character budget (${t.model}). Segments that don't fit the budget are left out; raise it in Settings when you move up a plan.`),
      t.charBudget > (t.settingsBudget || 0) ? h('p', { class: 'muted' }, `The segments you added raise this episode's budget from ${n(t.settingsBudget)} to ${n(t.charBudget)} characters. Settings stays at ${n(t.settingsBudget)}.`) : null,
      h('div', { class: 'grid2', style: 'margin-top:8px' },
        h('div', {}, h('label', {}, 'Cover'), cover),
        h('div', {}, h('label', {}, 'Always include'), h('div', {}, extras.map(x => x.el))),
        drops.length ? h('div', {}, h('label', {}, 'Leave out'), h('div', {}, drops.map(x => x.el)),
          h('p', { class: 'muted', style: 'margin:4px 0 0;font-size:0.8rem' }, 'The time a left-out segment frees goes to the optional segments that fit. Last Word holds the sign-off.')) : null),
      h('div', { class: 'row', style: 'margin-top:8px' }, h('button', { class: 'btn', type: 'button', on: { click: applyFocus } }, 'Apply (free)')),
      t.articles.length ? h('div', {}, h('h3', {}, 'From the Chronicle'), h('ul', {}, t.articles.map(a => h('li', {}, `${a.title}${a.author ? ` by ${a.author}` : ''}`)))) : h('p', { class: 'muted' }, 'No Chronicle articles in this window.'),
      t.stories.length ? h('div', {}, h('h3', {}, 'Top stories'), h('ul', {}, t.stories.map(s => h('li', {}, s.headline)))) : h('p', { class: 'muted' }, 'No export stories in this window yet.'),
      h('label', {}, 'Notes for the writers'), parts.notes,
      h('div', { class: 'row', style: 'margin-top:8px' },
        h('button', { class: 'btn', type: 'button', on: { click: () => act(parts.save, 'Saved').then(r => { if (r) render(); }) } }, 'Save notes'),
        h('button', { class: 'btn', type: 'button', on: { click: regather } }, 'Gather again (picks up anything new)'))),
    parts.headlinesPanel,
    parts.fromMembers,
    h('section', { class: 'panel' }, h('h2', {}, 'Write'),
      h('p', { class: empty ? 'error' : 'muted' }, empty ? 'Nothing new since the last episode yet: no export stories, Chronicle articles or Hub announcements. Gather again after the next export.' : 'Writing costs a few cents of AI-writer time and no ElevenLabs credits. You review and edit the script before anything is voiced.'),
      h('div', { class: 'row', style: 'margin-top:8px' },
        h('button', { class: 'btn primary', type: 'button', disabled: empty, on: { click: () => write(false) } }, 'Write the script'),
        h('button', { class: 'btn', type: 'button', disabled: empty || !(t.writers.claude && t.writers.openai), title: t.writers.claude && t.writers.openai ? '' : 'Needs both ANTHROPIC_API_KEY and OPENAI_API_KEY', on: { click: () => write(true) } }, 'Blind test: Claude vs OpenAI'),
        h('button', { class: 'btn danger', type: 'button', on: { click: skip } }, 'Clear'))));
}

async function viewMemory() {
  const [m, st] = await Promise.all([api('/api/admin/memory'), api('/api/admin/settings')]);
  const name = id => st.personas.find(p => p.id === id)?.short || id;
  const grade = (p, status) => act(() => api('/api/admin/memory/prediction', { method: 'POST', body: { id: p.id, status } }), 'Saved').then(render);
  return h('div', {},
    h('section', { class: 'panel' }, h('h2', {}, 'Predictions made on air'),
      m.predictions.length ? h('table', {}, h('tbody', {}, m.predictions.slice().reverse().map(p => h('tr', {},
        h('td', {}, name(p.persona)),
        h('td', {}, p.text, h('div', { class: 'muted' }, [p.madeIn, p.check && p.status === 'open' && 'graded automatically from final scores',
          p.result && `${p.gradedBy === 'auto' ? 'Auto' : 'Graded'}: ${p.result}`, p.calledOutIn && 'called out on air'].filter(Boolean).join(' • '))),
        h('td', {}, statusPill(p.status)),
        h('td', {}, h('button', { class: 'btn', type: 'button', on: { click: () => grade(p, 'right') } }, 'Right'), ' ',
          h('button', { class: 'btn', type: 'button', on: { click: () => grade(p, 'wrong') } }, 'Wrong')))))) : h('p', { class: 'muted' }, 'None yet. Graded predictions get called back on air.')),
    h('section', { class: 'panel' }, h('h2', {}, 'Storylines'),
      h('p', { class: 'muted' }, 'Arcs build over weeks: building, heating, boiling, payoff, closed. Each episode adds beats.'),
      m.storylines.length ? h('table', {}, h('tbody', {}, m.storylines.slice().reverse().map(s => h('tr', {},
        h('td', {}, s.title || s.text, h('div', { class: 'muted' }, [s.teams?.join(', '), s.stakes].filter(Boolean).join(' • '))),
        h('td', {}, statusPill(s.status || 'building')),
        h('td', {}, (s.beats || []).slice(-3).map(b => h('div', {}, b.text)), s.nextBeat ? h('div', { class: 'muted' }, `Next: ${s.nextBeat}`) : null),
        h('td', {}, [s.champion && `${name(s.champion)} believes`, s.skeptic && `${name(s.skeptic)} doesn't`].filter(Boolean).join(', ')))))) : h('p', { class: 'muted' }, 'None yet.')),
    h('section', { class: 'panel' }, h('h2', {}, 'The desk'),
      h('table', {}, h('tbody', {}, (m.relationships || []).slice().sort((a, b) => b.heat - a.heat).map(r => h('tr', {},
        h('td', {}, `${name(r.a)} & ${name(r.b)}`), h('td', {}, r.kind), h('td', {}, `heat ${r.heat}/10`),
        h('td', {}, r.note, r.flashpoints?.length ? h('div', { class: 'muted' }, `Last: ${r.flashpoints.at(-1).text}`) : null))))),
      h('h3', {}, 'Hot-take scoreboard'),
      Object.keys(m.scoreboard || {}).length ? h('table', {}, h('thead', {}, h('tr', {}, ['', 'Arguments won', 'Lost', 'Predictions right', 'Wrong'].map(t => h('th', {}, t)))),
        h('tbody', {}, Object.entries(m.scoreboard).map(([id, s]) => h('tr', {}, h('td', {}, name(id)), h('td', {}, s.won), h('td', {}, s.lost), h('td', {}, s.right), h('td', {}, s.wrong)))))
        : h('p', { class: 'muted' }, 'Fills in as arguments are won and predictions graded.'),
      h('h3', {}, 'Moods'),
      h('ul', {}, Object.entries(m.moods).map(([id, v]) => h('li', {}, `${name(id)}: ${v.mood}`)))),
    h('section', { class: 'panel' }, h('h2', {}, 'Gus\'s case file'),
      (m.caseFile || []).length ? h('table', {}, h('tbody', {}, m.caseFile.slice().reverse().map(c => h('tr', {},
        h('td', {}, c.title), h('td', {}, statusPill(c.status)),
        h('td', {}, c.evidence.map((e, i) => h('div', {}, `Exhibit ${i + 1}: ${e.text}`))),
        h('td', {}, c.believers?.length ? `Believers: ${c.believers.map(name).join(', ')}` : ''))))) : h('p', { class: 'muted' }, 'No open cases. Yet.')),
    h('section', { class: 'panel' }, h('h2', {}, 'Recent episodes'),
      m.episodes.length ? h('ul', {}, m.episodes.slice().reverse().map(e => h('li', {}, `${e.title}: ${e.summary}`))) : h('p', { class: 'muted' }, 'None yet.')));
}

// ── Boot ──────────────────────────────────────────────────────────────────
async function boot() {
  try {
    await api('/api/admin/me');
    render();
  } catch { /* renderLogin() already shown */ }
}
boot();
