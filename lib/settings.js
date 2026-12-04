// Control-room settings, persisted in DATA_DIR/settings.json, plus the anchor
// lineup (config/personas.json with the commissioner's overrides applied).
'use strict';
const secrets = require('./secrets');
const { isDiscordWebhook } = require('./discord');
const { KOKORO_VOICES } = require('./tts');
const { MODELS, DEFAULT_MODEL } = require('./writer/claude');
const OPENAI = require('./writer/openai');
const ELEVEN = require('./tts/elevenlabs');
const TALK = require('./talk');

const WRITERS = ['auto', 'claude', 'openai', 'template'];

const PHASES = ['regular', 'playoffs', 'preseason', 'offseason', 'draft', 'free_agency'];

function defaults(env = process.env) {
  return {
    phaseOverride: null,          // null = detect from the exports
    approveWeekly: true,          // a finished week waits on the week desk for the commissioner's approval
    autoProduce: true,            // draft the weekly show after each game-week export (when approval is off)
    autoPublish: false,           // …and publish it without review
    autoBreaking: true,           // draft bulletins for big roster moves / Chronicle "breaking" posts
    autoPublishBreaking: false,
    fanPolls: true,               // attach a Discord poll on the night's best argument to each posted episode
    writer: 'auto',               // auto | claude | openai | template
    openaiModel: env.HFLNN_OPENAI_MODEL || OPENAI.DEFAULT_MODEL,
    claudeModel: env.HFLNN_MODEL || DEFAULT_MODEL,   // Sonnet 5.5 is half Opus 5.5's price
    voiceEmotion: true,           // line emotions shape delivery: ElevenLabs tags/settings, loudness, pacing
    voiceEngine: 'kokoro',        // kokoro | elevenlabs (anchors with an ElevenLabs voice use it)
    elevenModel: env.HFLNN_ELEVENLABS_MODEL || ELEVEN.DEFAULT_MODEL,
    spice: 'medium',              // mild | medium | spicy
    pronunciations: {},           // "Ja'Marr" → "Juh Mar"
    discordWebhook: null,         // encrypted at rest
    hubFeedUrl: env.HUB_FEED_URL || '',
    chronicleFeedUrl: env.CHRONICLE_FEED_URL || '',
    publicUrl: env.PUBLIC_URL || '',
    pollMinutes: 20,
    personaOverrides: {},         // id → { name, short, voice, speed }
    seasonNumber: null,           // the HFL's season (9 = "Season IX"); null = the Hub's, if it sends one
    channelAuto: false,           // write, voice and air the channel's daily shows without asking (lib/channel/scheduler.js)
    dailyCapUsd: 2,               // …until this much has been spent on script writing today, all shows counted
    chatOnAir: true,              // live shows' Chat Check reads the HFL Hub chat on air (lib/ingest/chatDigest.js)
    chatCheckIns: true,           // …and a short Chat Check-In cuts in when the chat gets busy (lib/channel/scheduler.js)
    draftCutIns: true,            // the Draft Lab cuts in on live picks from the HFL Draft Simulator (lib/channel/scheduler.js)
    channelWriter: 'auto',        // auto | claude | openai | template (template costs nothing)
    // The weekly show. 'talk' = The Fifth Quarter (config/talk.json): nothing is
    // queued when an HFL week goes final; the commissioner gathers, writes and
    // voices it with a click each. 'hflnn' = the old HFL-NN weekly on the week desk.
    weeklyShow: 'talk',
    talkCharBudget: 6000,         // ElevenLabs characters per episode (Starter ≈ 6000, Creator ≈ 25000)
    talkModel: 'eleven_v3',       // the ElevenLabs model the talk show is voiced with
    talkWriter: 'auto',           // auto | claude | openai (auto = Settings → Script writer)
  };
}

function createSettings({ store, basePersonas, talk = null, draftlab = null, env = process.env }) {
  let settings = { ...defaults(env), ...store.readJSON('settings.json', {}) };
  const save = () => store.writeJSON('settings.json', settings);

  function personas() {
    const o = settings.personaOverrides || {};
    return {
      ...basePersonas,
      anchors: basePersonas.anchors.map(a => ({ ...a, ...(o[a.id] || {}) })),
    };
  }

  // The talk show's cast, with the same overrides (its ids never clash with HFL-NN's).
  function talkPersonas() {
    return talk ? TALK.talkPersonas(basePersonas, talk, settings.personaOverrides || {}) : null;
  }
  // The Draft Lab's cast (config/draftlab.json), the same way.
  function draftlabPersonas() {
    return draftlab ? TALK.talkPersonas(basePersonas, draftlab, settings.personaOverrides || {}) : null;
  }
  // Both casts, for the memory they share.
  function networkPersonas() {
    return talk || draftlab ? TALK.networkPersonas(personas(), talkPersonas(), draftlabPersonas()) : personas();
  }

  // What the control room sees: the webhook is masked, never returned.
  function publicView() {
    const { discordWebhook, ...rest } = settings;
    const claudeModels = Object.entries(MODELS).map(([id, m]) => ({ id, label: m.label }));
    if (!MODELS[settings.claudeModel]) claudeModels.push({ id: settings.claudeModel, label: settings.claudeModel });
    const openaiModels = Object.entries(OPENAI.MODELS).map(([id, m]) => ({ id, label: m.label }));
    if (!OPENAI.MODELS[settings.openaiModel]) openaiModels.push({ id: settings.openaiModel, label: settings.openaiModel });
    return { ...rest, discordWebhook: secrets.maskWebhook(secrets.decryptSecret(discordWebhook)), hasWebhook: !!discordWebhook, personas: personas().anchors, talkPersonas: talkPersonas()?.anchors || [], talkShowName: talk?.network?.name || null, draftlabPersonas: draftlabPersonas()?.anchors || [], draftlabName: draftlab?.network?.name || null, voices: KOKORO_VOICES, elevenModels: Object.entries(ELEVEN.MODELS).map(([id, m]) => ({ id, label: m.label })), elevenPremade: ELEVEN.PREMADE_VOICES.map(([name, id, desc]) => ({ id, name, label: `${name} (${desc})` })), phases: PHASES, writers: WRITERS, claudeModels, openaiModels };
  }

  function update(patch = {}) {
    const next = { ...settings };
    const bool = k => { if (k in patch) next[k] = !!patch[k]; };
    ['autoProduce', 'autoPublish', 'autoBreaking', 'autoPublishBreaking', 'fanPolls', 'voiceEmotion', 'approveWeekly', 'channelAuto', 'chatOnAir', 'chatCheckIns', 'draftCutIns'].forEach(bool);
    if ('dailyCapUsd' in patch) {
      const cap = Number(patch.dailyCapUsd);
      if (!Number.isFinite(cap) || cap < 0 || cap > 50) throw new Error('The daily cap must be between $0 and $50');
      next.dailyCapUsd = Math.round(cap * 100) / 100;
    }
    if ('channelWriter' in patch && WRITERS.includes(patch.channelWriter)) next.channelWriter = patch.channelWriter;
    if ('weeklyShow' in patch && ['talk', 'hflnn'].includes(patch.weeklyShow)) next.weeklyShow = patch.weeklyShow;
    if ('talkWriter' in patch && ['auto', 'claude', 'openai'].includes(patch.talkWriter)) next.talkWriter = patch.talkWriter;
    if ('talkModel' in patch && ELEVEN.MODELS[patch.talkModel]) next.talkModel = patch.talkModel;
    if ('talkCharBudget' in patch) {
      const n = Math.round(Number(patch.talkCharBudget));
      if (!Number.isFinite(n) || n < 1000 || n > 100000) throw new Error('The talk show budget must be between 1,000 and 100,000 characters');
      next.talkCharBudget = n;
    }
    if ('phaseOverride' in patch) next.phaseOverride = PHASES.includes(patch.phaseOverride) ? patch.phaseOverride : null;
    if ('writer' in patch && WRITERS.includes(patch.writer)) next.writer = patch.writer;
    if ('claudeModel' in patch) {
      const m = String(patch.claudeModel || '').trim();
      if (!/^claude-[a-z0-9.-]{2,60}$/.test(m)) throw new Error('claudeModel must be a Claude model ID, like claude-sonnet-5-5');
      next.claudeModel = m;
    }
    if ('openaiModel' in patch) {
      const m = String(patch.openaiModel || '').trim();
      if (!/^gpt-[a-z0-9.-]{1,60}$/.test(m)) throw new Error('openaiModel must be an OpenAI GPT model ID, like gpt-6.1-sol');
      next.openaiModel = m;
    }
    if ('spice' in patch && ['mild', 'medium', 'spicy'].includes(patch.spice)) next.spice = patch.spice;
    if ('voiceEngine' in patch && ['kokoro', 'elevenlabs'].includes(patch.voiceEngine)) next.voiceEngine = patch.voiceEngine;
    if ('elevenModel' in patch && ELEVEN.MODELS[patch.elevenModel]) next.elevenModel = patch.elevenModel;
    if ('seasonNumber' in patch) {
      const n = Number(patch.seasonNumber);
      next.seasonNumber = patch.seasonNumber === '' || patch.seasonNumber == null || !Number.isInteger(n) || n < 1 || n > 99 ? null : n;
    }
    if ('pollMinutes' in patch) next.pollMinutes = Math.max(5, Math.min(240, Number(patch.pollMinutes) || 20));
    for (const k of ['hubFeedUrl', 'chronicleFeedUrl', 'publicUrl']) {
      if (!(k in patch)) continue;
      const v = String(patch[k] || '').trim();
      if (v && !/^https?:\/\/[^\s]+$/i.test(v)) throw new Error(`${k} must be an http(s) URL`);
      next[k] = v.replace(/\/$/, k === 'publicUrl' ? '' : '$&');
    }
    if ('pronunciations' in patch) {
      const p = patch.pronunciations && typeof patch.pronunciations === 'object' ? patch.pronunciations : {};
      next.pronunciations = Object.fromEntries(Object.entries(p).filter(([k, v]) => k.trim() && String(v).trim()).slice(0, 200).map(([k, v]) => [k.trim().slice(0, 60), String(v).trim().slice(0, 80)]));
    }
    if ('discordWebhook' in patch && patch.discordWebhook) {
      if (!isDiscordWebhook(patch.discordWebhook)) throw new Error("That doesn't look like a Discord webhook URL (https://discord.com/api/webhooks/...).");
      next.discordWebhook = secrets.encryptSecret(patch.discordWebhook);
    }
    if (patch.clearWebhook) next.discordWebhook = null;
    if (patch.personaOverrides && typeof patch.personaOverrides === 'object') {
      const out = {};
      for (const a of [...basePersonas.anchors, ...(talk?.anchors || [])]) {
        const o = patch.personaOverrides[a.id];
        if (!o) continue;
        const clean = {};
        if (o.name) clean.name = String(o.name).slice(0, 40);
        if (o.short) clean.short = String(o.short).slice(0, 16);
        if (o.voice && KOKORO_VOICES.includes(o.voice)) clean.voice = o.voice;
        if (o.speed) clean.speed = Math.max(0.8, Math.min(1.25, Number(o.speed) || 1));
        if (o.elevenVoice && ELEVEN.VOICE_ID.test(String(o.elevenVoice))) clean.elevenVoice = String(o.elevenVoice);
        if (Object.keys(clean).length) out[a.id] = clean;
      }
      next.personaOverrides = out;
    }
    settings = next;
    save();
    return publicView();
  }

  return { get: () => settings, personas, talkPersonas, draftlabPersonas, networkPersonas, publicView, update, PHASES };
}

module.exports = { createSettings, defaults, PHASES, WRITERS };
