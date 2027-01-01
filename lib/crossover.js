// A crossover: an HFL-NN episode with guests from The Fifth Quarter, every
// voice on ElevenLabs (config/show.json "crossover"). Only the Season Kickoff
// has one, and only when the commissioner asks for it on that episode; the
// same anchors stay on Kokoro everywhere else.
'use strict';

const configFor = (show, type) => show?.crossover?.[type] || null;

// HFL-NN's desk plus the guests, as one personas object. An ElevenLabs voice
// picked in Settings wins over the crossover's own pick for an HFL-NN anchor.
function crossoverPersonas(base, talk, config) {
  const guests = (config.guests || []).map(id => talk.anchors.find(a => a.id === id)).filter(Boolean);
  const ids = new Set([...base.anchors, ...guests].map(a => a.id));
  return {
    ...base,
    anchors: [
      ...base.anchors.map(a => ({ ...a, elevenVoice: a.elevenVoice || config.voices?.[a.id] || null })),
      ...guests.map(a => ({ ...a, guest: true })),
    ],
    relationships: [...(base.relationships || []), ...(talk.relationships || []).filter(r => ids.has(r.a) && ids.has(r.b))],
    crossover: { show: talk.network.name, guests: guests.map(a => a.id) },
  };
}

// Fits a crossover's segments to its ElevenLabs budget, with 10% headroom:
// first the segments in `drop` go, in order, then everything left is
// shortened evenly (never below 80%).
function fitBudget(segments, config, wordsPerSecond = 2.5) {
  const cps = config.charsPerSecond || 14;
  const room = (config.charBudget || 12000) * 0.9;
  const chars = list => list.reduce((n, s) => n + s.targetSeconds * cps, 0);
  let out = segments.slice();
  for (const kind of config.drop || []) {
    if (chars(out) <= room) break;
    out = out.filter(s => s.kind !== kind);
  }
  const f = Math.max(0.8, Math.min(1, room / Math.max(1, chars(out))));
  for (const s of out) {
    s.targetSeconds = Math.round(s.targetSeconds * f);
    s.targetWords = Math.round(s.targetSeconds * wordsPerSecond);
  }
  return { segments: out, estimatedChars: Math.round(chars(out)) };
}

module.exports = { configFor, crossoverPersonas, fitBudget };
