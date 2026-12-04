// The program guide (/shows): every show, when it airs and who is on it.
const $ = id => document.getElementById(id);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

// "20:00" in the league's time zone (tz) today, as the instant it falls on.
const partsIn = (t, tz) => Object.fromEntries(new Intl.DateTimeFormat('en-US', {
  timeZone: tz, year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', hourCycle: 'h23',
}).formatToParts(t).filter(p => p.type !== 'literal').map(p => [p.type, Number(p.value)]));
function slotTime(hm, tz, now = Date.now()) {
  const [h, m] = hm.split(':').map(Number);
  const d = partsIn(now, tz);
  const wall = Date.UTC(d.year, d.month - 1, d.day, h, m);
  // The zone's offset at that wall time, applied twice to settle DST edges.
  let t = wall;
  for (let i = 0; i < 2; i++) { const p = partsIn(t, tz); t = wall - (Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute) - t); }
  return t;
}
// A grid slot as a clock in the viewer's own time zone.
const localClock = tz => hm => new Date(slotTime(hm, tz)).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
const minuteOfDay = t => { const d = new Date(t); return d.getHours() * 60 + d.getMinutes(); };
const list = xs => (xs.length < 3 ? xs.join(' and ') : `${xs.slice(0, -1).join(', ')} and ${xs[xs.length - 1]}`);

function render(r, names) {
  const title = Object.fromEntries(r.shows.map(s => [s.id, s.title]));
  const tz = r.timeZone || 'America/New_York';
  const clock = localClock(tz);
  const inLocalOrder = hms => [...hms].sort((a, b) => minuteOfDay(slotTime(a, tz)) - minuteOfDay(slotTime(b, tz)));
  const mine = Intl.DateTimeFormat().resolvedOptions().timeZone;
  $('tz').textContent = `Every day, in your time zone${mine ? ` (${mine.replace(/_/g, ' ')})` : ''}. The Vault fills the gaps with past broadcasts.`;
  const grid = r.grid.map(g => ({ ...g, t: slotTime(g.at, tz) })).sort((a, b) => minuteOfDay(a.t) - minuteOfDay(b.t));
  $('grid').innerHTML = grid.map(g => `<li><span class="when">${esc(clock(g.at))}</span> <a href="#${esc(g.show)}">${esc(title[g.show] || g.show)}</a></li>`).join('');
  $('shows').innerHTML = r.shows.map(s => {
    const airs = s.airs.length ? `Airs at ${list(inLocalOrder(s.airs).map(clock))}` : s.kind === 'cutin' ? 'Cuts in when the HFL Hub chat gets busy' : '';
    const fresh = s.newAt.length ? ` · new edition at ${list(inLocalOrder(s.newAt).map(clock))}` : '';
    const cast = s.cast.filter(id => names[id]).map(id => `<a href="/anchors#${esc(id)}">${esc(names[id])}</a>`);
    return `
    <section class="panel show-card" id="${esc(s.id)}">
      <h2>${esc(s.title)} <span class="tag">${esc(s.kindLabel)}</span></h2>
      <p>${esc(s.blurb)}</p>
      <p class="muted">${esc(airs)}${esc(fresh)}${s.minutes ? ` · about ${s.minutes} minutes` : ''}</p>
      ${cast.length ? `<p><span class="muted">On the desk:</span> ${list(cast)}</p>` : ''}
      ${s.segments.length ? `<p class="muted">Segments: ${esc(s.segments.join(' · '))}</p>` : ''}
    </section>`;
  }).join('');
  if (location.hash) document.getElementById(location.hash.slice(1))?.scrollIntoView();
}

(async () => {
  try {
    const [shows, cast] = await Promise.all(['/api/shows', '/api/anchors'].map(u => fetch(u).then(r => { if (!r.ok) throw new Error(r.statusText); return r.json(); })));
    const names = Object.fromEntries(cast.groups.flatMap(g => g.anchors.map(a => [a.id, a.name])));
    render(shows, names);
  } catch {
    $('tz').textContent = 'The guide could not be loaded. Try again in a minute.';
  }
})();
