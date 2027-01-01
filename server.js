// HFL-NN server: the public channel, the Madden export receiver, the HFL Hub
// and Crimson Chronicle readers, and the commissioner's control room.
//
//   npm start            → http://localhost:3000        (channel)
//                          http://localhost:3000/control (control room)
//
// See README.md for setup and DEPLOYMENT.md for Railway.
'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const express = require('express');
const helmet = require('helmet');
const rateLimit = require('express-rate-limit');

const { resolveDataDir, createStore } = require('./lib/store');
const secrets = require('./lib/secrets');
const net = require('./lib/net');
const L = require('./lib/league');
const { createMaddenIngest, detectPayload } = require('./lib/ingest/madden');
const { createHubSource } = require('./lib/ingest/hub');
const { createDraftLive } = require('./lib/ingest/draftLive');
const { createChronicleSource } = require('./lib/ingest/chronicle');
const { createStreamsSource, streamsUrlFrom } = require('./lib/ingest/streams');
const { createAudience, hubOriginFrom } = require('./lib/ingest/audience');
const { createChatDigest } = require('./lib/ingest/chatDigest');
const { createTTS, voiceLabel, KOKORO_VOICES, isElevenVoice, ELEVEN_PREFIX } = require('./lib/tts');
const { createElevenLabsProvider, VOICE_ID: ELEVEN_VOICE_ID } = require('./lib/tts/elevenlabs');
const { encodeWav } = require('./lib/audio/wav');
const { findFfmpeg } = require('./lib/audio/encode');
const { createClaudeWriter } = require('./lib/writer/claude');
const { createOpenAIWriter } = require('./lib/writer/openai');
const { createProducer } = require('./lib/producer');
const { createChannel } = require('./lib/channel/plan');
const { validateConfig } = require('./lib/channel/programme');
const { createScheduler } = require('./lib/channel/scheduler');
const { guideDay } = require('./lib/channel/guide');
const { dayKey, nextDay } = require('./lib/channel/clock');
const { todayReport, replaysReport } = require('./lib/today');
const { mentionsReport } = require('./lib/mentions');
const { showsReport, castReport } = require('./lib/cast');
const { standingsReport } = require('./lib/standings');
const { createAuth } = require('./lib/auth');
const { createSettings } = require('./lib/settings');
const { postWebhook } = require('./lib/discord');
const M = require('./lib/memory');
const S = require('./lib/stories');

const PUBLIC = path.join(__dirname, 'public');
const VERSION = require('./package.json').version;

function createApp(opts = {}) {
  const env = opts.env || process.env;
  const logger = opts.logger || console;
  const dataDir = opts.dataDir || resolveDataDir(env);
  const store = createStore(dataDir);

  // ── At-rest encryption key (protects the Discord webhook) ────────────────
  const keyFile = path.join(dataDir, '.instance-key');
  let seed = null;
  try {
    if (fs.existsSync(keyFile)) seed = fs.readFileSync(keyFile, 'utf8').trim();
    else { seed = crypto.randomBytes(32).toString('hex'); fs.writeFileSync(keyFile, seed, { mode: 0o600 }); }
  } catch { seed = 'hfl-nn-ephemeral'; }
  secrets.configureKey({ secret: env.SECRET_KEY, fallbackSeed: seed });

  // ── The export URL secret ────────────────────────────────────────────────
  // INGEST_KEY if set, else a generated one kept in DATA_DIR so the URL the
  // commissioner pasted into Snallabot keeps working across restarts.
  let ingestKey = env.INGEST_KEY;
  if (!ingestKey) {
    ingestKey = store.readJSON('ingest-key.json', null)?.key;
    if (!ingestKey) { ingestKey = crypto.randomBytes(12).toString('base64url'); store.writeJSON('ingest-key.json', { key: ingestKey }); }
  }
  const ingestKeyDigest = secrets.sha256(ingestKey);

  const basePersonas = opts.personas || JSON.parse(fs.readFileSync(path.join(__dirname, 'config', 'personas.json'), 'utf8'));
  const show = opts.show || JSON.parse(fs.readFileSync(path.join(__dirname, 'config', 'show.json'), 'utf8'));
  // The Fifth Quarter, the weekly talk show (config/talk.json); opts.talk = false leaves it out.
  const talk = opts.talk === false ? null : opts.talk || JSON.parse(fs.readFileSync(path.join(__dirname, 'config', 'talk.json'), 'utf8'));
  // The Draft Lab, a third cast (config/draftlab.json); opts.draftlab = false leaves it out.
  const draftlab = opts.draftlab === false ? null : opts.draftlab || JSON.parse(fs.readFileSync(path.join(__dirname, 'config', 'draftlab.json'), 'utf8'));
  const settings = createSettings({ store, basePersonas, talk, draftlab, env });

  // ── League state ─────────────────────────────────────────────────────────
  let league = L.officialTeamNames(store.readJSON('league/current.json', null) || L.emptyLeague());
  let saveTimer = null;
  const saveLeague = (now = false) => {
    clearTimeout(saveTimer);
    if (now) return store.writeJSON('league/current.json', league);
    saveTimer = setTimeout(() => store.writeJSON('league/current.json', league), 2000);
    saveTimer.unref?.();
  };

  // ── Services ─────────────────────────────────────────────────────────────
  const elevenlabs = createElevenLabsProvider({ apiKey: env.ELEVENLABS_API_KEY, getModel: () => settings.get().elevenModel, logger });
  const tts = opts.tts || createTTS({ provider: env.TTS_PROVIDER || 'auto', cacheDir: path.join(dataDir, 'tts-cache'), modelDir: path.join(dataDir, 'models'), elevenlabs, logger });
  const claude = opts.claude || createClaudeWriter({ apiKey: env.ANTHROPIC_API_KEY, model: env.HFLNN_MODEL || undefined, logger });
  const openai = opts.openai || createOpenAIWriter({ apiKey: env.OPENAI_API_KEY, model: env.HFLNN_OPENAI_MODEL || undefined, logger });
  let producer = null;
  const chronicle = createChronicleSource({
    store, getUrl: () => settings.get().chronicleFeedUrl, outlet: basePersonas.network.chronicleName || 'The Crimson Chronicle',
    onNew: fresh => producer?.onChronicle(fresh), fetchImpl: opts.fetchImpl, logger,
  });
  const hub = createHubSource({ store, getUrl: () => settings.get().hubFeedUrl, onUpdate: u => producer?.onHub(u), fetchImpl: opts.fetchImpl, logger });
  // Members' game streams for the channel: live cut-ins, replays and clips.
  // The URL sits beside the Hub feed unless HUB_STREAMS_URL says otherwise.
  const streamsUrl = () => streamsUrlFrom(settings.get().hubFeedUrl, env.HUB_STREAMS_URL);
  const streams = createStreamsSource({ store, getUrl: streamsUrl, fetchImpl: opts.fetchImpl, logger });
  // The Hub's channel chat, shown read-only on the channel page (lib/ingest/audience.js).
  const audience = createAudience({ getHubOrigin: () => hubOriginFrom(settings.get().hubFeedUrl, env.HUB_URL), fetchImpl: opts.fetchImpl, logger });
  // What the live shows' Chat Check may read on air, refreshed every minute.
  const chatDigest = createChatDigest({ getHubOrigin: () => hubOriginFrom(settings.get().hubFeedUrl, env.HUB_URL), fetchImpl: opts.fetchImpl, now: opts.now || Date.now, logger });
  const publicUrl = () => settings.get().publicUrl || (env.RAILWAY_PUBLIC_DOMAIN ? `https://${env.RAILWAY_PUBLIC_DOMAIN}` : '');
  producer = createProducer({
    store, show, getPersonas: settings.personas, getLeague: () => league, getSettings: settings.get,
    tts, claude, openai, chronicle, hub, publicUrl, logger,
    talk, getTalkPersonas: settings.talkPersonas, getNetworkPersonas: settings.networkPersonas,
    draftlab, getDraftlabPersonas: settings.draftlabPersonas,
    getChat: (since, anchors) => chatDigest.forShow(since, anchors),
    baselineBefore: wk => ingest.baselineBefore(wk),
    // TTS_PROVIDER=silent says silence is wanted; otherwise production needs real voices.
    requireRealVoices: env.NODE_ENV === 'production' && (env.TTS_PROVIDER || 'auto') !== 'silent',
  });
  const channelConfig = validateConfig(opts.channel || JSON.parse(fs.readFileSync(path.join(__dirname, 'config', 'channel.json'), 'utf8')));
  // Writes the channel's daily shows, inside the daily spending cap.
  // Live picks from the HFL Draft Simulator, for the Draft Lab's cut-ins.
  const draftLive = createDraftLive({ store, now: opts.now || Date.now });
  const scheduler = createScheduler({
    store, config: channelConfig, producer, getSettings: settings.get, now: opts.now || Date.now, logger,
    getChat: since => chatDigest.forShow(since, settings.personas().anchors),
    isLive: () => streams.live((opts.now || Date.now)()).length > 0,
    getDraftLive: t => draftLive.current(t),
  });
  const channel = createChannel({
    store, logger, now: opts.now || Date.now,
    config: channelConfig,
    getEpisodes: () => producer.published(),
    getReplays: () => streams.replays(),
    getLive: t => streams.live(t),
  });
  let quietBatches = false;   // set while loading the sample league's first batch
  const ingest = createMaddenIngest({
    store, getLeague: () => league, saveLeague, logger,
    debounceMs: opts.debounceMs ?? (Number(env.EXPORT_DEBOUNCE_SECONDS) || 90) * 1000,
    onBatchComplete: x => producer.onBatch(x, { automate: !quietBatches }),
    onLeagueChange: ({ from, to }) => logger.log(`[producer] league ${from} → ${to}: retired ${producer.retireWire()} unused stories`),
  });

  const httpsOnly = env.FORCE_HTTPS === '1' || (env.NODE_ENV === 'production' && env.FORCE_HTTPS !== '0');
  const auth = createAuth({ store, password: env.ADMIN_PASSWORD, ssoSecret: env.HFL_NN_SSO_SECRET, secure: httpsOnly, logger });
  const extraOrigins = net.parseExtraOrigins(env);

  // ── Express ──────────────────────────────────────────────────────────────
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 1);   // Railway terminates TLS one hop in front

  // Pages refuse to be framed, except /embed/*, which the HFL Hub frames
  // (EMBED_ORIGINS, comma-separated). See docs/embed.md.
  const embedOrigins = String(env.EMBED_ORIGINS ?? 'https://hfl-hub-5kc.pages.dev,https://*.hfl-hub-5kc.pages.dev')
    .split(',').map(s => s.trim()).filter(Boolean);
  const helmetFor = ({ frameAncestors, frameguard }) => helmet({
    contentSecurityPolicy: {
      useDefaults: false,
      directives: {
        defaultSrc: ["'self'"],
        scriptSrc: ["'self'"],
        scriptSrcAttr: ["'none'"],
        styleSrc: ["'self'", 'https://fonts.googleapis.com', "'unsafe-inline'"],
        styleSrcElem: ["'self'", 'https://fonts.googleapis.com'],
        styleSrcAttr: ["'unsafe-inline'"],
        fontSrc: ["'self'", 'https://fonts.gstatic.com', 'data:'],
        imgSrc: ["'self'", 'data:'],
        mediaSrc: ["'self'", 'blob:'],
        connectSrc: ["'self'"],
        // Game footage plays in Twitch's and YouTube's own players (public/js/studio/footage.js).
        frameSrc: ["'self'", 'https://player.twitch.tv', 'https://clips.twitch.tv', 'https://www.youtube-nocookie.com'],
        objectSrc: ["'none'"],
        baseUri: ["'self'"],
        formAction: ["'self'"],
        frameAncestors,
        upgradeInsecureRequests: httpsOnly ? [] : null,
      },
    },
    crossOriginEmbedderPolicy: false,
    frameguard,
    referrerPolicy: { policy: 'strict-origin-when-cross-origin' },
    hsts: { maxAge: 31536000, includeSubDomains: true, preload: false },
  });
  const pageHelmet = helmetFor({ frameAncestors: ["'none'"], frameguard: { action: 'deny' } });
  const embedHelmet = helmetFor({ frameAncestors: ["'self'", ...embedOrigins], frameguard: false });
  const isEmbed = p => p === '/embed' || p.startsWith('/embed/');
  app.use((req, res, next) => (isEmbed(req.path) ? embedHelmet : pageHelmet)(req, res, next));
  app.use((req, res, next) => {
    res.setHeader('Permissions-Policy', 'geolocation=(), microphone=(), camera=(), payment=(), usb=(), interest-cohort=()');
    next();
  });
  // Cross-origin browser requests are refused outright. Exporters and the Hub
  // are servers, not browsers, so they send no Origin header.
  app.use((req, res, next) => {
    const origin = req.get('origin');
    if (origin && !net.originAllowed(origin, req.headers.host, extraOrigins)) return res.status(403).send('Origin not allowed');
    next();
  });
  app.use((req, res, next) => {
    if (!httpsOnly) return next();
    const proto = req.get('x-forwarded-proto') || req.protocol;
    if (proto === 'https') return next();
    if (req.method !== 'GET' && req.method !== 'HEAD') return res.status(403).send('HTTPS required');
    return res.redirect(308, `https://${req.get('host')}${req.originalUrl}`);
  });

  // ── Madden export receiver ───────────────────────────────────────────────
  const ingestLimiter = rateLimit({ windowMs: 60 * 1000, limit: 600, standardHeaders: 'draft-7', legacyHeaders: false });
  // A live pick from the HFL Draft Simulator: the same secret URL as the
  // export, plus /draft-pick (lib/ingest/draftLive.js). The scheduler looks
  // at once, so a cut-in can start within the minute.
  app.post('/ingest/:key/draft-pick', ingestLimiter, express.json({ limit: '64kb' }), (req, res) => {
    if (!secrets.hashEq(secrets.sha256(req.params.key), ingestKeyDigest)) return res.status(404).json({ error: 'Not found' });
    let out;
    try { out = draftLive.accept(req.body); } catch (e) { return res.status(400).json({ error: e.message }); }
    res.json(out);
    setImmediate(() => { try { scheduler.tick(); } catch (e) { logger.warn(`[draft-live] ${e.message}`); } });
  });
  app.use('/ingest/:key', ingestLimiter, (req, res, next) => {
    if (!secrets.hashEq(secrets.sha256(req.params.key), ingestKeyDigest)) return res.status(404).json({ error: 'Not found' });
    next();
  }, ingest.router);

  app.use(rateLimit({ windowMs: 60 * 1000, limit: 600, standardHeaders: 'draft-7', legacyHeaders: false, message: { error: 'Too many requests — slow down.' } }));

  // ── HFL Hub push ─────────────────────────────────────────────────────────
  app.post('/api/hub/push', express.json({ limit: '2mb' }), (req, res) => {
    const key = env.HUB_PUSH_KEY;
    const given = String(req.get('authorization') || '').replace(/^Bearer\s+/i, '');
    if (!key || !secrets.hashEq(secrets.sha256(given), secrets.sha256(key))) return res.status(401).json({ error: 'Bad or missing HUB_PUSH_KEY' });
    try { res.json(hub.push(req.body)); } catch (e) { res.status(400).json({ error: e.message }); }
  });

  // ── Public API ───────────────────────────────────────────────────────────
  const pickEpisode = e => ({
    id: e.id, type: e.type, phase: e.phase, title: e.title, summary: e.summary, weekLabel: e.weekLabel,
    publishedAt: e.publishedAt, duration: e.duration,
    // Set on the channel's daily shows ("blitz", "statlab", …); null for everything else.
    show: e.channelShow || null,
    // Indexes written before audioFile was summarised fall back to the episode file.
    audioFile: e.audioFile ?? producer.get(e.id)?.audio?.file ?? null,
  });
  app.get('/api/health', (req, res) => res.json({ ok: true, version: VERSION }));
  app.get('/api/episodes', (req, res) => res.json(producer.published().map(pickEpisode)));
  app.get('/api/episodes/:id', (req, res) => {
    const sum = producer.list().find(e => e.id === req.params.id);
    const m = sum?.status === 'published' && producer.manifest(req.params.id);
    if (!m) return res.status(404).json({ error: 'Episode not found' });
    res.set('Cache-Control', 'public, max-age=60').json(m);
  });
  app.get('/api/ticker', (req, res) => res.json(producer.ticker()));
  // Today on HFL-NN (lib/today.js): what aired on a day and where each story came from.
  const showTitles = Object.fromEntries(Object.entries(channelConfig.shows || {}).map(([k, v]) => [k, v.title]));
  // Every segment from the last week, each opening the episode at its start.
  app.get('/api/replays', (req, res) => {
    res.set('Cache-Control', 'public, max-age=60').json(replaysReport({
      episodes: producer.published(), manifest: producer.manifest, now: (opts.now || Date.now)(), timeZone: channelConfig.timeZone, showTitles,
    }));
  });
  // "You were mentioned" (lib/mentions.js): last week's segments that cover a
  // team, answer a member's question or grade a prediction, by explicit ids.
  // Read by the HFL Hub's My HFL; recomputed at most once a minute.
  let mentionsCache = { at: 0, body: null };
  app.get('/api/mentions', (req, res) => {
    const t = (opts.now || Date.now)();
    if (!mentionsCache.body || t - mentionsCache.at > 60000) {
      let predictions = [];
      try { predictions = M.loadMemory(store, settings.networkPersonas()).predictions || []; } catch { /* no memory yet */ }
      mentionsCache = { at: t, body: mentionsReport({
        episodes: producer.published(), episode: producer.get, manifest: producer.manifest, league, predictions,
        now: t, timeZone: channelConfig.timeZone, showTitles,
      }) };
    }
    res.set('Cache-Control', 'public, max-age=60').json(mentionsCache.body);
  });
  app.get('/api/today', (req, res) => {
    res.set('Cache-Control', 'public, max-age=60').json(todayReport({
      episodes: producer.published(), manifest: producer.manifest, day: String(req.query.day || ''),
      now: (opts.now || Date.now)(), timeZone: channelConfig.timeZone, showTitles,
    }));
  });

  // The program guide and the anchor pages (lib/cast.js): config plus what already aired.
  const showsNow = () => showsReport({ config: channelConfig, segments: show.segments || {}, network: settings.personas(), talk: settings.talkPersonas(), draftlab: settings.draftlabPersonas(), timeZone: channelConfig.timeZone });
  app.get('/api/shows', (req, res) => res.set('Cache-Control', 'public, max-age=300').json(showsNow()));
  app.get('/api/anchors', (req, res) => {
    res.set('Cache-Control', 'public, max-age=120').json(castReport({
      network: settings.personas(), talk: settings.talkPersonas(), draftlab: settings.draftlabPersonas(), memory: M.loadMemory(store, settings.networkPersonas()), shows: showsNow().shows,
    }));
  });

  // The Standings Center (lib/standings.js): the playoff race as of the latest export.
  app.get('/api/standings', (req, res) => res.set('Cache-Control', 'public, max-age=60').json(standingsReport(league)));

  // The 24/7 channel: what is on now and next (lib/channel). ?at=<epoch ms>
  // looks at another instant, for checking the schedule.
  const atOf = req => {
    const at = Number(req.query.at);
    return req.query.at !== undefined && Number.isFinite(at) && Math.abs(at - Date.now()) < 400 * 86400000 ? at : undefined;
  };
  app.get('/api/channel', (req, res) => res.set('Cache-Control', 'no-store').json(channel.guide(atOf(req))));
  // The Hub's chat, reactions and poll, read-only. ?m / ?r: the last ids this viewer has.
  app.get('/api/audience', async (req, res) => {
    const n = v => (v === undefined ? null : Number.isInteger(Number(v)) && Number(v) >= 0 ? Number(v) : null);
    res.set('Cache-Control', 'no-store').json(await audience.view({ m: n(req.query.m), r: n(req.query.r) }));
  });
  // The Hub chat messages read on air in the last three days, for the Hub's
  // "Read on HFL-NN" marks. Public: it holds only what was already broadcast.
  app.get('/api/chat/aired', (req, res) => {
    const since = (opts.now || Date.now)() - 3 * 86400e3;
    res.set('Cache-Control', 'public, max-age=60').json({ episodes: producer.chatAired(since) });
  });
  app.get('/api/channel/listings',(req, res) => res.set('Cache-Control', 'no-store').json(channel.listings(atOf(req))));
  // The TV guide: today and tomorrow, slot by slot, new or repeats (lib/channel/guide.js).
  app.get('/api/channel/guide', (req, res) => {
    const t = atOf(req) ?? (opts.now || Date.now)();
    const tz = channelConfig.timeZone;
    const days = [dayKey(t, tz), nextDay(dayKey(t, tz))];
    res.set('Cache-Control', 'public, max-age=60').json({
      now: t, timeZone: tz, auto: !!settings.get().channelAuto,
      days: days.map(day => ({ day, slots: guideDay({ config: channelConfig, day, blocks: channel.blocksFor(day), editions: scheduler.plannedEditions(day, t), auto: !!settings.get().channelAuto, now: t }) })),
    });
  });

  const sendMedia = (req, res, id) => {
    const ep = producer.get(id);
    const file = ep?.audio?.file;
    if (!file || req.params.file !== file) return res.status(404).end();
    // The Hub plays episodes in its own <audio> (docs/embed.md).
    res.set({ 'Cache-Control': 'public, max-age=3600', 'Cross-Origin-Resource-Policy': 'cross-origin' });
    res.sendFile(store.path(`episodes/${id}/${file}`));
  };
  app.get('/media/:id/:file', (req, res) => {
    const sum = producer.list().find(e => e.id === req.params.id);
    if (sum?.status !== 'published') return res.status(404).end();
    sendMedia(req, res, req.params.id);
  });

  // ── Control room auth ────────────────────────────────────────────────────
  const loginLimiter = rateLimit({ windowMs: 15 * 60 * 1000, limit: 10, standardHeaders: 'draft-7', legacyHeaders: false, message: { error: 'Too many login attempts. Try again in a few minutes.' } });
  app.post('/api/login', loginLimiter, express.json({ limit: '4kb' }), (req, res) => {
    const token = auth.login(req.body?.password);
    if (!token) return res.status(401).json({ error: 'Wrong password' });
    res.set('Set-Cookie', auth.cookie(token)).json({ ok: true });
  });
  // Arriving from the HFL Hub's "Open the control room" (lib/auth.js). The
  // cookie is SameSite=Strict, so it is not sent on this redirect itself --
  // /control is a static page, and its own requests carry it.
  app.get('/sso', loginLimiter, (req, res) => {
    const token = auth.loginWithToken(req.query.t);
    res.set('Cache-Control', 'no-store');
    if (!token) return res.status(401).type('text').send('That sign-in link is not valid or has expired. Open the control room from the HFL Hub again, or sign in with the password at /control.');
    res.set('Set-Cookie', auth.cookie(token)).redirect(303, '/control');
  });
  app.post('/api/logout', (req, res) => {
    auth.logout(req);
    res.set('Set-Cookie', auth.cookie('', 0)).json({ ok: true });
  });

  // ── Control room API ─────────────────────────────────────────────────────
  const admin = express.Router();
  admin.use(auth.requireAdmin);
  admin.use(express.json({ limit: '100mb' }));
  const wrap = fn => async (req, res) => {
    try {
      const out = await fn(req, res);
      if (!res.headersSent) res.json(out ?? { ok: true });
    } catch (e) {
      logger.warn(`[admin] ${req.method} ${req.path}: ${e.message}`);
      if (!res.headersSent) res.status(e.status || 400).json({ error: e.message });
    }
  };
  const need = (cond, msg, status = 404) => { if (!cond) { const e = new Error(msg); e.status = status; throw e; } };
  const baseUrlOf = req => publicUrl() || `${req.protocol}://${req.get('host')}`;

  admin.get('/me', wrap(() => ({ ok: true })));
  admin.get('/status', wrap(req => {
    const wk = L.lastPlayedWeek(league);
    const done = L.lastCompleteWeek(league);
    return {
      version: VERSION,
      dataDir: store.dir,
      persistentVolume: store.dir.startsWith('/data'),
      ingestUrl: `${baseUrlOf(req)}/ingest/${ingestKey}`,
      league: {
        leagueId: league.leagueId, platform: league.platform, updatedAt: league.updatedAt, calendarYear: league.calendarYear,
        teams: Object.keys(league.teams).length, players: Object.keys(league.players).length,
        games: Object.keys(league.games).length, standingsFresh: league.standingsFresh !== false,
        latestWeek: wk ? L.weekLabel(wk.stage, wk.week) : null,
        latestWeekFinal: !!wk && L.weekComplete(league, wk),
        lastFinalWeek: done ? L.weekLabel(done.stage, done.week) : null,
        detectedPhase: L.detectPhase(league), phase: settings.get().phaseOverride || L.detectPhase(league),
      },
      ingest: ingest.status(),
      batches: store.readJSON('league/batches.json', []).slice(-10).reverse(),
      chronicle: chronicle.status(),
      hub: hub.status(),
      streams: { ...streams.status(), url: streamsUrl() },
      audience: audience.status(),
      chatDigest: chatDigest.status(),
      channel: scheduler.status(),
      desk: (d => (d ? { key: d.key, kind: d.kind || 'weekly', label: d.label, openedAt: d.openedAt } : null))(producer.desk.current()),
      // A rookie draft on the Hub with no Draft Lab: Draft Night special yet.
      draftNight: producer.draftNightOffer(),
      draftLive: draftLive.status(),
      weeklyShow: settings.get().weeklyShow || 'talk', talkShowName: talk?.network?.name || null,
      writer: {
        claude: claude.available(), openai: openai.available(), mode: settings.get().writer, active: producer.pickWriter(),
        chain: producer.writerChain(), benched: producer.benchedWriters(),
        model: settings.get().claudeModel || claude.model, openaiModel: settings.get().openaiModel || openai.model,
      },
      tts: { ...tts.status(), ffmpeg: !!findFfmpeg(), voiceEngine: settings.get().voiceEngine },
      wire: { total: producer.wireStories().length, unused: producer.wireStories().filter(s => !s.usedIn.length && !s.excluded).length },
      jobs: producer.jobs().slice(0, 5),
      generatedPassword: !!auth.generatedPassword,
    };
  }));

  admin.post('/upload', wrap(req => {
    const payloads = Array.isArray(req.body?.payloads) ? req.body.payloads : [req.body];
    const results = [];
    for (const body of payloads) {
      const kind = detectPayload(body);
      if (!kind) { results.push({ ok: false, error: 'Not a recognised Madden export payload' }); continue; }
      results.push(ingest.ingest({ ...kind, body, source: 'upload', platform: league.platform || 'upload', leagueId: league.leagueId || 'upload' }));
    }
    return { results };
  }));
  admin.post('/batch/flush', wrap(async () => ({ batch: await ingest.flush() })));
  admin.post('/sample-data', wrap(async req => {
    need(!Object.keys(league.teams).length || req.body?.force, 'League data already exists. Sample data is only for an empty install.', 409);
    return loadSampleLeague();
  }));
  admin.post('/reset', wrap(req => {
    need(req.body?.confirm === 'RESET', 'Type RESET to confirm.', 400);
    return startOver();
  }));

  admin.get('/wire', wrap(() => producer.wireStories().slice(0, 200).map(s => ({
    id: s.id, type: s.type, category: s.category, score: s.score, headline: s.headline, createdAt: s.createdAt,
    usedIn: s.usedIn, pinned: s.pinned, excluded: s.excluded, breaking: S.isBreaking(s), facts: s.facts,
  }))));
  admin.post('/wire/:id', wrap(req => {
    const s = producer.flagStory(req.params.id, req.body || {});
    need(s, 'Story not found');
    return { ok: true };
  }));

  admin.get('/chronicle', wrap(() => chronicle.list().map(({ text, ...a }) => ({ ...a, words: text.split(/\s+/).length }))));
  admin.post('/chronicle/refresh', wrap(() => chronicle.refresh()));
  admin.post('/chronicle/add', wrap(async req => {
    if (req.body?.url) return chronicle.addUrl(req.body.url);
    return chronicle.addText(req.body || {});
  }));
  admin.post('/hub/refresh', wrap(() => hub.refresh()));
  admin.get('/hub', wrap(() => hub.data() || {}));

  admin.get('/episodes', wrap(() => producer.list()));
  // The desk object only ever comes from the week desk, never a request body.
  admin.post('/episodes', wrap(req => { const { desk: _ignored, ...opts } = req.body || {}; return producer.createEpisode(opts); }));

  // ── The week desk (lib/desk.js) ──────────────────────────────────────────
  admin.get('/desk', wrap(() => producer.deskView()));
  admin.post('/desk/open', wrap(() => { producer.openDesk(); return producer.deskView(); }));
  admin.put('/desk', wrap(req => { producer.desk.update(req.body || {}); return producer.deskView(); }));
  admin.post('/desk/headlines', wrap(req => { producer.desk.addHeadline(req.body || {}); return producer.deskView(); }));
  admin.delete('/desk/headlines/:id', wrap(req => { producer.desk.removeHeadline(req.params.id); return producer.deskView(); }));
  // A benched writer (out of credits, refused key…) is tried again on the next script.
  admin.post('/writers/:kind/retry', wrap(req => ({ ok: producer.unbenchWriter(req.params.kind) })));
  admin.post('/desk/approve', wrap(req => ({ episode: producer.view(producer.approveDesk({ voice: !!req.body?.voice, blind: !!req.body?.blind })) })));
  // The talk show's blind test: the commissioner picks Script A or B; the
  // winner's writer becomes Settings → talk show writer.
  admin.post('/desk/blind/pick', wrap(req => {
    const out = producer.pickBlind(String(req.body?.episodeId || ''));
    if (out.writer === 'claude' || out.writer === 'openai') settings.update({ talkWriter: out.writer });
    return { writer: out.writer, episode: out.episode, others: out.others };
  }));
  admin.post('/desk/dismiss', wrap(() => { producer.desk.dismiss(); return producer.deskView(); }));
  admin.get('/episodes/:id', wrap(req => {
    const ep = producer.get(req.params.id);
    need(ep, 'Episode not found');
    // A talk script shows what voicing it would cost at most.
    return producer.view((ep.type === 'talk' || ep.crossover) && ep.script ? { ...ep, voiceChars: producer.talkChars(ep.id) } : ep);
  }));
  admin.put('/episodes/:id/script', wrap(req => producer.saveScript(req.params.id, req.body)));
  // An episode voiced elsewhere: { manifest, audio (MP3 as base64), title?, source? }.
  admin.post('/episodes/import', wrap(req => producer.importEpisode(req.body || {})));
  admin.post('/episodes/:id/rewrite', wrap(req => {
    need(producer.get(req.params.id), 'Episode not found');
    need(!producer.get(req.params.id).imported, 'An imported episode has no script to rewrite.', 400);
    const { segmentId = null, notes = null, writer = 'auto' } = req.body || {};
    return { job: producer.rewrite(req.params.id, { segmentId, notes, writer }) };
  }));
  admin.post('/episodes/:id/voice', wrap(req => {
    const ep = producer.get(req.params.id);
    need(ep, 'Episode not found');
    need(!ep.imported, 'An imported episode was voiced elsewhere and has no script to voice.', 400);
    need(!ep.validation?.errors?.length, 'Fix the script errors before voicing.', 400);
    return { job: producer.voice(req.params.id, { publish: !!req.body?.publish, maxChars: ep.crossover ? Number(req.body?.maxChars) || 0 : 0 }) };
  }));
  admin.post('/episodes/:id/publish', wrap(req => producer.publish(req.params.id, { discord: req.body?.discord !== false, baseUrl: baseUrlOf(req) })));
  admin.put('/episodes/:id/title', wrap(req => producer.rename(req.params.id, req.body?.title)));
  admin.post('/episodes/:id/unpublish', wrap(req => producer.unpublish(req.params.id)));
  admin.delete('/episodes/:id', wrap(req => { producer.remove(req.params.id); return { ok: true }; }));
  admin.get('/episodes/:id/manifest', wrap(req => {
    const m = producer.manifest(req.params.id);
    need(m, 'This episode has not been voiced yet.');
    return m;
  }));
  admin.get('/media/:id/:file', (req, res) => sendMedia(req, res, req.params.id));
  admin.get('/jobs', wrap(() => producer.jobs()));

  admin.get('/settings', wrap(() => settings.publicView()));
  admin.put('/settings', wrap(req => settings.update(req.body || {})));
  admin.post('/discord/test', wrap(async () => {
    const hook = secrets.decryptSecret(settings.get().discordWebhook);
    need(hook, 'Add a Discord webhook first.', 400);
    await postWebhook(hook, { content: '📺 HFL-NN is connected. New episodes will be announced here.' });
    return { ok: true };
  }));
  admin.post('/tts/preview', wrap(async (req, res) => {
    const asked = String(req.body?.voice || '');
    const eleven = isElevenVoice(asked) && ELEVEN_VOICE_ID.test(asked.slice(ELEVEN_PREFIX.length));
    const voice = eleven || KOKORO_VOICES.includes(asked) ? asked : 'am_michael';
    const text = String(req.body?.text || `This is ${eleven ? 'your ElevenLabs voice' : voiceLabel(voice)} on HFL-NN.`).slice(0, 240);
    const out = await tts.speak(text, { voice, speed: Number(req.body?.speed) || 1, elevenModel: settings.get().elevenModel });
    res.set('Content-Type', 'audio/wav').send(encodeWav(out.samples, out.sampleRate));
  }));
  // Credits left on the ElevenLabs account (needs the key's "User: read" permission).
  admin.get('/tts/elevenlabs/credits', wrap(async () => (tts.elevenlabs?.subscription ? tts.elevenlabs.subscription() : { ok: false, reason: 'ElevenLabs is not configured.' })));
  // The ElevenLabs account's voices, for the anchor voice pickers.
  admin.get('/tts/elevenlabs/voices', wrap(async req => {
    const el = tts.elevenlabs;
    if (!el?.configured()) return { configured: false, voices: [] };
    return { configured: true, voices: await el.listVoices({ fresh: req.query.fresh === '1' }) };
  }));
  admin.get('/memory', wrap(() => M.loadMemory(store, settings.networkPersonas())));
  admin.post('/memory/prediction', wrap(req => {
    const mem = M.loadMemory(store, settings.networkPersonas());
    const p = M.resolvePrediction(mem, req.body?.id, req.body?.status);
    need(p, 'Prediction not found');
    store.writeJSON('memory.json', mem);
    return p;
  }));

  app.use('/api/admin', admin);

  // ── Pages ────────────────────────────────────────────────────────────────
  const indexHtml = fs.readFileSync(path.join(PUBLIC, 'index.html'), 'utf8');
  const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  function channelPage(req, ep) {
    const base = baseUrlOf(req);
    const title = ep ? `${ep.title} — HFL-NN` : 'HFL-NN — HFL News Network';
    const desc = ep?.summary || 'Pixel-art AI anchors report on the Hypnotic Football League.';
    const tags = [
      ['og:site_name', 'HFL-NN'], ['og:title', title], ['og:description', desc],
      ['og:type', ep ? 'video.episode' : 'website'], ['og:url', `${base}${req.originalUrl.split('?')[0]}`],
      ['og:image', `${base}/img/og.png`],
    ].map(([p, c]) => `<meta property="${p}" content="${esc(c)}">`).join('\n  ') + '\n  <meta name="twitter:card" content="summary_large_image">';
    return indexHtml.replace('<!--OG-->', tags).replace(/<title>[^<]*<\/title>/, `<title>${esc(title)}</title>`);
  }
  app.get('/', (req, res) => res.type('html').send(channelPage(req, null)));
  app.get('/watch/:id', (req, res) => {
    const sum = producer.list().find(e => e.id === req.params.id && e.status === 'published');
    res.type('html').status(sum ? 200 : 404).send(channelPage(req, sum));
  });
  // The bare player the HFL Hub frames. /embed/latest always answers 200 (the
  // page shows off-air when nothing is published) so the Hub can probe it.
  const embedFile = path.join(PUBLIC, 'embed.html');
  app.get('/embed/latest', (req, res) => res.sendFile(embedFile));
  // The live channel, framed: whatever is on air right now.
  app.get('/embed/channel', (req, res) => res.sendFile(path.join(PUBLIC, 'embed-channel.html')));
  app.get('/embed/:id', (req, res) => {
    const sum = producer.list().find(e => e.id === req.params.id && e.status === 'published');
    if (!sum) return res.status(404).type('text').send('Episode not found');
    res.sendFile(embedFile);
  });
  app.get('/today', (req, res) => res.sendFile(path.join(PUBLIC, 'today.html')));
  app.get('/replays', (req, res) => res.sendFile(path.join(PUBLIC, 'replays.html')));
  app.get('/shows', (req, res) => res.sendFile(path.join(PUBLIC, 'shows.html')));
  app.get('/anchors', (req, res) => res.sendFile(path.join(PUBLIC, 'anchors.html')));
  app.get('/standings', (req, res) => res.sendFile(path.join(PUBLIC, 'standings.html')));
  app.get('/control', (req, res) => res.sendFile(path.join(PUBLIC, 'control.html')));
  // Scripts and styles import each other by plain path, so a browser holding
  // an hour-old copy of one beside a new copy of another breaks the page
  // after a deploy. They are revalidated every time (a 304 when unchanged);
  // images and fonts keep the hour.
  app.use(express.static(PUBLIC, {
    index: false, maxAge: '1h',
    setHeaders: (res, file) => { if (/\.(js|css|html)$/.test(file)) res.setHeader('Cache-Control', 'no-cache'); },
  }));
  app.use((req, res) => res.status(404).json({ error: 'Not found' }));

  // ── Background polling of the Hub and the Chronicle ─────────────────────
  let pollTimer = null;
  let streamTimer = null;
  let dailyTimer = null;
  let sweepTimer = null;
  function startPolling() {
    const tick = async () => {
      if (settings.get().chronicleFeedUrl) await chronicle.refresh().catch(() => {});
      if (settings.get().hubFeedUrl) await hub.refresh().catch(() => {});
      pollTimer = setTimeout(tick, settings.get().pollMinutes * 60 * 1000);
      pollTimer.unref?.();
    };
    pollTimer = setTimeout(tick, 10 * 1000);
    pollTimer.unref?.();
    // Streams are asked about every minute: a live game should cut in promptly.
    const streamTick = async () => {
      if (streamsUrl()) await streams.refresh().catch(() => {});
      await chatDigest.refresh().catch(() => {});
      streamTimer = setTimeout(streamTick, 60 * 1000);
      streamTimer.unref?.();
    };
    streamTimer = setTimeout(streamTick, 5 * 1000);
    streamTimer.unref?.();
    // The daily shows are checked every minute; each is made at most once a day.
    dailyTimer = setInterval(() => { try { scheduler.tick(); } catch (e) { logger.warn(`[channel] scheduler: ${e.message}`); } }, 60 * 1000);
    dailyTimer.unref?.();
    // The voice cache: clips unused for 3 days (ElevenLabs: 30) are deleted
    // once a day, so the volume does not fill up (lib/tts sweepCache).
    const sweep = () => {
      try {
        const r = tts.sweepCache?.();
        if (r?.files) logger.log(`[tts] cache sweep: deleted ${r.files} clips, ${(r.bytes / 1e6).toFixed(0)} MB`);
      } catch (e) { logger.warn(`[tts] cache sweep: ${e.message}`); }
    };
    sweepTimer = setTimeout(function again() { sweep(); sweepTimer = setTimeout(again, 24 * 3600e3); sweepTimer.unref?.(); }, 60 * 1000);
    sweepTimer.unref?.();
  }

  // Remove the league and everything made from it — the sample league, or
  // exports from before a fantasy draft. Settings, the Discord webhook, the
  // export URL and the voice cache stay. The Chronicle and Hub refill from
  // their URLs (the Chronicle from its newest issue only).
  function startOver() {
    need(!ingest.status().open, 'An export is arriving right now. Try again in a couple of minutes.', 409);
    need(!producer.busy(), 'An episode is still being written or voiced. Try again when it finishes.', 409);
    const removed = { leagueId: league.leagueId, episodes: producer.list().length, stories: producer.wireStories().length };
    ingest.reset();
    producer.reset();
    chronicle.reset();
    hub.reset();
    streams.reset();
    scheduler.reset();
    logger.log(`[control] started over: removed league ${removed.leagueId}, ${removed.episodes} episodes, ${removed.stories} stories`);
    for (const src of [chronicle, hub]) src.refresh().catch(e => logger.warn(`[control] refresh after start-over failed: ${e.message}`));
    return { ok: true, removed };
  }

  // The demo league: two consistent export batches, a Chronicle article and
  // a Hub feed (see lib/demo.js). Only offered on an empty install.
  async function loadSampleLeague() {
    const { demoBatches, SAMPLE_ARTICLE, SAMPLE_HUB } = require('./lib/demo');
    // Article and Hub feed first, so the show drafted after the last batch can use them.
    chronicle.addText(SAMPLE_ARTICLE);
    hub.push(SAMPLE_HUB);
    const batches = [];
    const all = demoBatches();
    for (const [i, payloads] of all.entries()) {
      for (const p of payloads) ingest.ingest(p);
      quietBatches = i < all.length - 1;   // only the latest week triggers the newsroom
      try { batches.push(await ingest.flush()); } finally { quietBatches = false; }
    }
    return { batches: batches.map(b => b?.id) };
  }

  return {
    app, store, producer, ingest, settings, tts, auth, chronicle, hub, channel,
    ingestKey, startPolling, loadSampleLeague, startOver,
    getLeague: () => league,
    streams, scheduler, chatDigest,
    close: async () => { clearTimeout(pollTimer); clearTimeout(streamTimer); clearInterval(dailyTimer); clearTimeout(sweepTimer); clearTimeout(saveTimer); await tts.close?.(); },
  };
}

if (require.main === module) {
  const port = Number(process.env.PORT) || 3000;
  const ctx = createApp();
  ctx.startPolling();
  ctx.app.listen(port, () => {
    const persistent = ctx.store.dir.startsWith('/data');
    console.log(`\n  📺 HFL-NN v${VERSION} on http://localhost:${port}`);
    console.log(`     Control room:   http://localhost:${port}/control`);
    console.log(`     Data directory: ${ctx.store.dir}${persistent ? ' (persistent volume)' : ''}`);
    console.log(`     Voices:         ${ctx.tts.provider}${ctx.tts.provider === 'silent' ? ' (install optional dependency kokoro-js for real voices)' : ''}${process.env.ELEVENLABS_API_KEY ? ' + ElevenLabs' : ''}`);
    console.log(`     Writer:         ${[process.env.ANTHROPIC_API_KEY && 'Claude', process.env.OPENAI_API_KEY && 'OpenAI'].filter(Boolean).join(' + ') || 'template (set ANTHROPIC_API_KEY or OPENAI_API_KEY)'}\n`);
  });
}

module.exports = { createApp };
