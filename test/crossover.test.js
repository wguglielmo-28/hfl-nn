// The Season Kickoff crossover with The Fifth Quarter (lib/crossover.js):
// guests in their segments, every voice on ElevenLabs, a budget, and nothing
// else on HFL-NN changed.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const show = require('../config/show.json');
const base = require('../config/personas.json');
const talk = require('../config/talk.json');
const X = require('../lib/crossover');
const P = require('../lib/writer/prompt');
const TALK = require('../lib/talk');
const { voiceFor } = require('../lib/audio/mixer');
const { createApp } = require('../server');
const { createTTS } = require('../lib/tts');
const { kickoffPayloads } = require('./kickoff-payloads');

const cfg = show.crossover.kickoff;
const personas = X.crossoverPersonas(base, TALK.talkPersonas(base, talk), cfg);
const ids = personas.anchors.map(a => a.id);
const quiet = { log() {}, warn() {}, error() {}, info() {} };

test('crossover cast: the desk plus six guests, all with different ElevenLabs voices', () => {
  assert.deepEqual(ids, ['hal', 'sasha', 'ray', 'nate', 'gus', 'dana', 'boomer', 'reggie', 'calvin', 'teddy', 'mack']);
  const voices = personas.anchors.map(a => voiceFor(a, { voiceEngine: 'elevenlabs' }));
  assert.ok(voices.every(v => v.startsWith('eleven:')), voices.join(' '));
  assert.equal(new Set(voices).size, voices.length, 'no two voices alike');
  assert.ok(base.anchors.every(a => !a.elevenVoice), 'the regular desk is untouched');
  const own = X.crossoverPersonas({ ...base, anchors: base.anchors.map(a => (a.id === 'gus' ? { ...a, elevenVoice: 'mine' } : a)) }, talk, cfg);
  assert.equal(own.anchors.find(a => a.id === 'gus').elevenVoice, 'mine', 'a voice picked in Settings wins');
  for (const [kind, s] of Object.entries(cfg.segments)) for (const id of s.cast) assert.ok(ids.includes(id), `${kind}: ${id}`);
  for (const k of [...cfg.rundown, ...cfg.drop]) assert.ok(show.segments[k], k);
});

test('the show bible changes only for a crossover', () => {
  assert.doesNotMatch(P.showBible(base, {}), /crossover|Boomer/);
  const bible = P.showBible(personas, {});
  assert.match(bible, /Tonight is a crossover/);
  assert.match(bible, /How Boomer sounds/);
  assert.doesNotMatch(bible, /undefined|Catchphrases[^\n]*: \n/);
});

test('budget: optional segments go first, then everything is shortened', () => {
  const seg = (kind, targetSeconds) => ({ kind, targetSeconds });
  const c = { charBudget: 1000, charsPerSecond: 10, drop: ['b', 'c'] };
  assert.deepEqual(X.fitBudget([seg('a', 50), seg('b', 40), seg('c', 30)], c).segments.map(s => s.kind), ['a', 'c']);
  const tight = X.fitBudget([seg('a', 100)], c);
  assert.equal(tight.segments[0].targetSeconds, 90);
  assert.equal(tight.estimatedChars, 900);
});

async function app(elevenlabs) {
  const ctx = createApp({
    dataDir: fs.mkdtempSync(path.join(os.tmpdir(), 'hflnn-x-')),
    env: { ADMIN_PASSWORD: 'letmein', INGEST_KEY: 'secret-key-123', NODE_ENV: 'test' },
    tts: createTTS({ provider: 'silent', elevenlabs }),
    claude: { available: () => false, model: 'none', write: async () => { throw new Error('no'); } },
    debounceMs: 60 * 60 * 1000, logger: quiet,
  });
  ctx.settings.update({ autoProduce: false, autoBreaking: false, seasonNumber: 10 });
  const p = kickoffPayloads();
  for (const b of [p.batchA, p.batchB]) { for (const x of b) ctx.ingest.ingest(x); await ctx.ingest.flush(); }
  return ctx;
}
// An ElevenLabs that records the voices asked for and returns a short tone.
function fakeEleven() {
  const asked = [];
  return {
    asked, name: 'elevenlabs', configured: () => true, model: m => m || 'eleven_v3', status: () => ({}),
    subscription: async () => ({ ok: false, reason: 'restricted key' }),
    async synth(text, voice) { asked.push(voice); return { samples: new Float32Array(2400).fill(0.1), sampleRate: 24000, chars: text.length }; },
  };
}

test('a crossover kickoff made mid-Week 1: written, voiced on ElevenLabs, published', async () => {
  const eleven = fakeEleven();
  const ctx = await app(eleven);
  try {
    const made = ctx.producer.createEpisode({ type: 'kickoff', writer: 'template', crossover: true });
    await ctx.producer.idle();
    let ep = ctx.producer.get(made.id);
    assert.equal(ep.status, 'draft', JSON.stringify(ep.validation));
    assert.equal(ep.type, 'kickoff');
    assert.match(ep.rundown.title, /Season X Kickoff: The Fifth Quarter Crossover/);
    const seg = k => ep.rundown.segments.find(s => s.kind === k);
    assert.equal(ep.rundown.segments[1].kind, 'pregame_rant');
    assert.deepEqual(seg('debate').cast, ['reggie', 'ray', 'calvin', 'nate', 'dana']);
    assert.match(seg('debate').brief, /show against show/);
    assert.deepEqual(ep.rundown.aStory.sides, ['reggie', 'ray']);
    assert.ok(ep.rundown.estimatedChars <= cfg.charBudget, `${ep.rundown.estimatedChars}`);

    // Half of Week 1 is final: the picks are only from the other half.
    const slate = seg('kickoff_slate');
    assert.equal(slate.openGames.length, 8);
    const open = new Set(slate.openGames.flatMap(g => [g.awayAbbr, g.homeAbbr]));
    const picks = ep.script.memoryUpdates.predictions.filter(p => p.check.kind === 'game');
    assert.ok(picks.length);
    for (const p of picks) assert.ok(open.has(p.check.team), p.text);
    assert.doesNotMatch(slate.brief, /\b\d+-\d+\b/, 'no score reaches the brief');
    const spoke = new Set(ep.script.segments.flatMap(s => s.lines.map(l => l.speaker)));
    for (const id of ids) assert.ok(spoke.has(id), id);

    ctx.producer.voice(ep.id);
    await ctx.producer.idle();
    ep = ctx.producer.get(ep.id);
    assert.equal(ep.status, 'ready', ep.error);
    assert.match(ep.audio.provider, /elevenlabs/);
    const lines = ep.script.segments.flatMap(s => s.lines);
    assert.ok(eleven.asked.length >= lines.length, 'every line went to ElevenLabs');
    assert.ok(eleven.asked.includes(cfg.voices.hal), 'Hal included');
    const m = ctx.store.readJSON(`episodes/${ep.id}/manifest.json`);
    assert.equal(m.lineup.length, 11);
    await ctx.producer.publish(ep.id, { discord: false });
    assert.equal(ctx.producer.get(ep.id).status, 'published');

    // The same desk, back on Kokoro for everything else.
    const before = eleven.asked.length;
    const plain = ctx.producer.createEpisode({ type: 'kickoff', writer: 'template' });
    await ctx.producer.idle();
    const k = ctx.producer.get(plain.id);
    assert.ok(!k.crossover && !k.rundown.crossover);
    assert.ok(k.rundown.segments.every(s => s.cast.every(id => base.anchors.some(a => a.id === id))));
    ctx.producer.voice(plain.id);
    await ctx.producer.idle();
    assert.equal(ctx.producer.get(plain.id).status, 'ready');
    assert.equal(eleven.asked.length, before, 'not one ElevenLabs line');
    assert.throws(() => ctx.producer.createEpisode({ type: 'weekly', crossover: true }), /no crossover/);
  } finally { await ctx.close(); }
});

test('over budget: refused until the commissioner agrees to the cost', async () => {
  const eleven = fakeEleven();
  const ctx = await app(eleven);
  try {
    const made = ctx.producer.createEpisode({ type: 'kickoff', writer: 'template', crossover: true });
    await ctx.producer.idle();
    const file = `episodes/${made.id}/episode.json`;
    const ep = ctx.store.readJSON(file);
    ep.rundown.charBudget = 100;
    ctx.store.writeJSON(file, ep);
    ctx.producer.voice(made.id);
    await ctx.producer.idle();
    assert.equal(eleven.asked.length, 0, 'nothing was spent');
    assert.notEqual(ctx.producer.get(made.id).status, 'ready');
    ctx.producer.voice(made.id, { maxChars: ctx.producer.talkChars(made.id) });
    await ctx.producer.idle();
    assert.equal(ctx.producer.get(made.id).status, 'ready');
  } finally { await ctx.close(); }
});
