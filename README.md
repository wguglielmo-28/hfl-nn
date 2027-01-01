# 📺 HFL-NN — the HFL News Network

**Pixel-art AI anchors who report on the Hypnotic Football League.**

HFL-NN turns the league's Madden 27 exports, the HFL Hub and the Crimson Chronicle into short,
animated, fully voiced news broadcasts. A weekly show goes up after each advance; breaking-news
bulletins and offseason, draft, preseason and playoff specials go up as news happens. Five
anchors with their own personalities (and one running feud) read every line aloud while their
pixel mouths flap in sync, with on-screen scoreboards, trade cards, standings and a ticker.
Each new episode can be announced in Discord.

It's the idea behind [PNN](https://pnn.watch/), but built for one league and run on episodes
instead of a 24/7 stream.

---

## ⚡ Quick start

You need **Node.js 22 or newer** ([nodejs.org](https://nodejs.org), LTS).

```bash
npm install
npm run demo        # builds a sample league and produces two voiced episodes
npm start           # http://localhost:3000  ·  control room: http://localhost:3000/control
```

On Windows, double-click **`start.bat`**.

`npm run demo` uses the sample league in `test/fixtures/madden`. The first voiced run downloads
the Kokoro voice model (~90 MB) once. Options:

- `-- --writer template` skips Claude.
- `-- --tts silent` skips voices, which makes it quick.
- `-- --data ./somewhere` writes somewhere other than `./data`.

Done with the sample? Press **Remove sample league** on the control room Dashboard before your
real league's first export. It clears the sample's league data, stories, episodes and show memory,
and keeps your settings and export URL. **Settings → Start over** does the same for any league.

The control room password comes from `ADMIN_PASSWORD`. If that's not set, the server prints a
temporary password when it starts.

---

## 🔌 Connecting the HFL

**HFL setup:** [`docs/hfl-setup.md`](docs/hfl-setup.md) connects HFL-NN to the league's own tools:
the daily `ea-exporter`, the Hub's Chronicle pages and the Hub feed. It includes copy-paste
instructions for the changes on the exporter and Hub side.

### Madden 27 exports
Open the control room. The **Dashboard** shows your private export URL:

```
https://<your-hfl-nn>/ingest/<secret>
```

Anything that speaks the Madden Companion App export protocol can send to it:
- **The HFL's `ea-exporter`** (recommended). It pulls straight from EA every day and includes
  free agents. It needs one small change to send HFL-NN a copy (see the setup guide).
- **Snallabot**: dashboard → export → add a custom export URL.
- **The Madden Companion App's** export screen. It leaves out free agents.

Each export arrives as a burst of requests. HFL-NN applies them as they land, waits 90 seconds
after the last one, and treats the burst as one **batch**. It compares each batch with the previous
one and writes up what changed:
- **A week whose games are all final** (after the advance) gets the weekly show. With automation
  on, it is drafted then, once per week.
- **A mid-week export** (the daily exporter sends plenty) can produce a Breaking News bulletin when
  something big changed since the day before.
- **An export for a different league** (a new Madden year, or real data replacing the sample)
  starts a fresh league. The old one is archived.

You can also upload export JSON files by hand (**Sources → Madden exports**).

### The Crimson Chronicle
In **Settings**, enter the Hub's Chronicle page, `https://hfl-hub-5kc.pages.dev/chronicle`. HFL-NN
reads each new issue as it is posted. It takes the headline from the Feature Story, the author
from the byline, and a short summary of every section for the writers. An RSS or Atom feed (or
a site that advertises one) works too. New issues are picked up every 20 minutes.

On air, the anchors credit the Chronicle and the author by name, and the **Sources** panel under
the player links to the issue. Posts tagged "Breaking" can trigger a bulletin. You can also add a
single article by URL or paste one in (**Sources**).

### The HFL Hub
The Hub provides the official Game of the Week, coach names, announcements, power rankings, awards
and league history through one small JSON document. HFL-NN either polls it at a URL or receives it
as a push. The format is in [`docs/hub-feed.md`](docs/hub-feed.md).

The HFL never self-selects a Game of the Week. Until the Hub names one for the week, the show's
top game is called the **Spotlight Game**.

### Discord
**Settings → Discord**: paste a channel webhook and send a test message. Every published episode
then posts with a link to watch. The webhook is stored encrypted and is never shown again.

With a webhook set, each show also carries a native **Discord poll** on its best argument
("Ray: the Bills win the conference" vs. "Nate: regression is coming"), open for 48 hours, and
the host tells viewers to vote. Breaking-news bulletins never carry one. Switch it off with
**Settings → Attach a fan poll**. The episode page shows the poll before you publish.

---

## 🎬 How an episode gets made

```
export batch ──▶ story engine ──▶ week desk ──▶ rundown ──▶ script ──▶ voices + mix ──▶ review ──▶ publish
```

**The week desk** (`lib/desk.js`, the control room's **Week Desk** tab). When an export
finishes a week, the weekly show isn't written yet. The week waits on the desk, the dashboard
says so, and you:

- pick the **Game of the Week** from the week's games. The Hub's pick or Madden's flag is
  preselected when there is one; with none named, the best game airs as the Spotlight Game.
- pick the **Offensive and Defensive Players of the Week** from the week's top five each, or
  type in someone else with their stat line. Picked players are announced as the official
  choices; a side left on "Automatic" gets the best stat line.
- add **headlines the export missed** (a trade agreed in Discord, an owner change, a rivalry
  flaring up), with a category, the teams and the details the anchors may report. Only what you
  write is stated as fact. Breaking ones lead the show; the rest air in **Also Making News**.
- leave **notes for the writers**.

Then **Approve** writes the show (tick "voice it" to voice it straight away, and publish it if
auto-publish is on). **Skip this week** writes nothing. Exports that arrive while a week waits
keep the news wire fresh, and your picks stay. Turn the desk off with **Settings → Wait for my
approval**; then the weekly is drafted as soon as a week is final, as before.

1. **Story engine** (`lib/stories.js`) compares this batch with the last one. It finds:
   - upsets, blowouts and nail-biters
   - big games and milestones
   - streaks, division-lead changes, clinches and power-index moves
   - trades, signings, releases, retirements and injuries
   - dev-trait upgrades, rating jumps, rookie classes and owner changes

   Every number is computed here, and each story gets a score and an on-screen card.
2. **Rundown** (`lib/rundown.js`) picks the segments for the episode type and season phase and
   decides who's in each one. Segments with nothing to say are dropped.
3. **Script**: **Claude**, **OpenAI** (GPT) or the free **template writer** writes the lines. Claude
   (Sonnet 5.5 by default, or Opus 5.5) or GPT (GPT-6.1 Sol by default) is constrained to a JSON script format, told to use only
   the supplied facts, and kept in character by the show bible. A validator then:
   - checks speakers, cards and length
   - flags any number that isn't in the facts
   - blocks profanity

   A failed check gets one automatic repair attempt.
4. **Voices and mix**: **Kokoro** voices each line in a background thread. Chiptune stings go
   between segments. Out comes one MP3 plus a timeline of who speaks when, which cards come up,
   and how open each mouth is in every frame.
5. **Review**: in the control room you can read every line and:
   - edit a line, or change its speaker, emotion, gesture, camera shot or card
   - rewrite one segment
   - preview the episode, then publish it

The browser player uses the audio as its clock, so lips never drift from the voice.

---

## 🎙 The show

| Anchor | Role | Schtick | Voice |
|---|---|---|---|
| **Hal Huxley** | Lead anchor | Smooth veteran host; signs off with "Stay Hypnotic." | `am_michael` |
| **Sasha Sterling** | League insider | "My sources tell me…": trades, signings, injuries | `af_bella` |
| **Big Ray Mobley** | Ex-lineman analyst | Old-school hot takes and desk slams | `am_onyx` |
| **Nate "The Numbers" Okafor** | Analytics desk | Precise, dry, feuds with Ray | `bm_george` |
| **Gus Grimley** | Conspiracy Corner | "The sim is rigged" (for laughs) | `am_puck` |

Names, voices and speed are editable in **Settings**. Looks, bios, styles and catchphrases live
in `config/personas.json`.

| Episode | When | Length |
|---|---|---|
| **HFL-NN Tonight** (weekly) | After each preseason or regular-season advance | 5–9 min |
| **Breaking News** | Big trades or signings, an X-Factor upgrade, owner changes, a Chronicle "breaking" post, or a commissioner announcement | under 1.5 min |
| **Season Premiere** | The first show of a new season or Madden year: the anchors introduce themselves, then where the stars landed, every division by team overall, power rankings, a debate and bold predictions. Built from the rosters, so it works straight after a fantasy draft | 8–10 min |
| **Season Kickoff** | When the preseason is over and rosters are cut to 53: the preseason in review, cut day (the best players released and still unsigned, the best free agents left, the rookies who made it), the injury report, expectations division by division, power rankings, the whole Week 1 slate with the Spotlight Game (or the Hub's Game of the Week) and picks, a debate and bold predictions. Titled with the season number from **Settings → Season number** ("Season IX Kickoff") | 8–10 min |
| **Playoff / Championship** | Wild Card through the title game (weeks 19–23) | 5–9 min |
| **Offseason / Draft / Free Agency / Preseason specials** | Set the phase in Settings, then produce a special | 4–8 min |
| **Custom** | Pick any segments and add notes | any |

**Season Kickoff crossover.** Ticking *Crossover with The Fifth Quarter* on a new Season Kickoff (**Episodes → New episode**) brings Dana, Boomer, Reggie, Calvin, Teddy and Mack onto it: a Pregame Rant, the Week 1 picks from the Brothers Brennan, a show-against-show Hot Take Hotline and guest predictions. Every voice on that episode, the HFL-NN desk included, is ElevenLabs; the desk is back on Kokoro everywhere else. It aims for 12,000 characters at most, and the control room shows the real cost before voicing. Guests, casts, voices and the budget are in `config/show.json` under `crossover`; an ElevenLabs voice chosen in **Settings** wins. Any kickoff made after Week 1 has started picks winners only from the games still to be played.

**No episode knows how the current week is going.** The daily export catches games while a week
is being played. Like the Crimson Chronicle, every episode airs as if none of the current week's
games had been played: their scores, box scores and standings changes are left out, and so are
injuries from those games (taken from the last export before the first of them was final). A
Season Kickoff always airs as of the start of Week 1.

Segments: Cold Open, Around the League, Game of the Week (the Spotlight Game until the Hub names
one), Players of the Week, Standings and Playoff Race, The Wire (transactions), Injury Report,
From the Chronicle, League Office, Also Making News, Receipts, Hot Takes: Buy or Sell, Hot Take Hotline, Conspiracy Corner, Up Next, Power Rankings,
Bold Predictions, Preseason in Review, Setting the 53, The Week 1 Slate, Draft Desk, Free Agency
Frenzy, The Bracket, Season in Review, and the sign-off.
They're defined in `config/show.json`.

**The desk argues.** The show bible requires a real exchange (take, push-back, answer) in every
segment past the scores, with specific takes backed by a fact and pushed past it, and no
both-sides endings. **Hot Takes: Buy or Sell** (weekly, playoff, preseason and offseason shows)
fires one take per topic around the desk, up to three topics of different kinds, each answered
"Buy" or "Sell". The **Hot Take Hotline** debate is opening takes, rebuttals and a receipt from
show memory, and the host names a winner or throws it to the Discord poll.

**Show memory** (`memory.json`, `lib/memory.js`) is what makes it a running show. It is updated
only when an episode is published, so a draft can't rewrite history, and the **Show Memory** tab
shows all of it:

- **Storylines** are arcs that build over weeks: building, heating, boiling, payoff, closed.
  Each has beats (one per episode that touched it), stakes, teams, an anchor who believes in it
  and one who doesn't. When a segment's teams touch a live arc, the writer is told to add a beat
  there. Old `{ key, text }` storylines upgrade in place.
- **The desk:** every pair of anchors has a relationship (rivalry, alliance, grudge...) and a
  heat from 0 to 10 that moves each episode, with its recent flashpoints. Seeded from
  `relationships` in `config/personas.json`.
- **Hot-take scoreboard:** arguments won and lost, predictions right and wrong, per anchor. The
  anchors quote it at each other.
- **Gus's case file:** running theories with numbered exhibits, added in Conspiracy Corner from
  real facts. A case grows, cracks (Gus says so) or is debunked (Nate says so).
- **Moods**, the last few **arguments**, and recent **episodes**.

Each episode has an **A-story**, its main argument (the debate topic). The cold open teases it,
two segments where its sides sit let it simmer, the Hot Take Hotline pays it off and the
sign-off calls back to it. Up to three **cameos** let an anchor outside a segment's cast break
in with a line or two.

**Receipts.** Predictions carry a check the show can grade itself: a game pick (team beats
opponent in a given week) or a win total (at least N regular-season wins). At publish each check
is tied to a game still to be played, or to the season still ahead (so an offseason call isn't
graded against the season that just ended). Every export grades what the final scores settle,
straight from the games, never the standings. Graded calls open the next show's **Receipts**
segment, right after the scores, with whoever made them at the desk. Anything else (an award, a
trade) you still grade by hand in **Show Memory**, and a re-grade there makes a fresh receipt.

---

## 🧠 Claude, OpenAI or the template writer

| | Claude | OpenAI | Template writer |
|---|---|---|---|
| Setup | `ANTHROPIC_API_KEY` from [console.anthropic.com](https://console.anthropic.com), billed per use, separate from a Claude subscription | `OPENAI_API_KEY` from [platform.openai.com](https://platform.openai.com), billed per use, separate from a ChatGPT subscription | Nothing |
| Quality | Real banter, callbacks, arguments and jokes | Same prompts, schema and validator | Plain but accurate |
| Cost | Sonnet 5.5: roughly $0.10–0.20 per weekly show and a cent or two per bulletin. Opus 5.5: about twice that (prompt cached either way) | GPT-6.1 Sol: same per-token price as Sonnet 5.5 | Free |

**Settings → Script writer** picks who writes first: `auto` (Claude), `claude`, `openai` or
`template`. If that writer has no key, runs out of credits, has its key refused, is rate-limited
or down, the script goes to the other AI writer, then the template, so a show always gets
written. A writer that failed for one of those reasons is skipped for a while (six hours for
credits or a refused key, 15 minutes for a rate limit, 10 for an outage); the Dashboard says
so and has **Try it again now** for after a top-up. `template` never moves up to a paid
writer, and a writer picked by hand for one episode is used as is. Failed attempts that were
billed still count toward the channel's daily cap. Each episode's page shows which model
wrote it, what it cost, and any writer that failed first.

**Settings → Claude model** picks the model:
- **Claude Sonnet 5.5** (the default): $2 / $10 per million input/output tokens. Full shows run at
  effort `medium`, bulletins at `low`.
- **Claude Opus 5.5**: $4 / $20, for the strongest writing. Full shows run at `high`, bulletins at
  `medium`.

With `writer: auto` (the default), Claude is used when a key is set. If Sonnet 5.5 declines a
script, Opus 5.5 gets one try; if Claude still fails or declines, the template writer takes over
so the show still goes out. Requests also use server-side refusal fallback
(`fallbacks: "default"`). The control room shows the token count and cost of each script.

**Settings → OpenAI model** (used when the writer is OpenAI), through the Responses API with
strict JSON-schema output:
- **GPT-6.1 Sol** (the default): $2 / $10 per million input/output tokens, $0.10 cached input.
  Full shows run at reasoning effort `medium`, bulletins at `low`.
- **GPT-6 Astra**: $10 / $50, OpenAI's flagship. Full shows at `high`, bulletins at `medium`.
- **GPT-6 Luna**: $0.10 / $0.50, the cheapest.

OpenAI caches the repeated prompt prefix by itself. A GPT decline or failure goes straight to
the template writer (there's no rescue model).

## 🔊 Voices

[Kokoro](https://huggingface.co/hexgrad/Kokoro-82M) (Apache-2.0) runs on the server, free:
28 American and British English voices, about real time on a modern CPU. Voiced lines are
cached, so editing one line and re-voicing only re-synthesizes that line.

**The NFL pronunciation guide** is built in: 834 players and coaches from the commissioner's
guide, kept in `config/pronunciation-guide.tsv` (team, name, respelling as the guide writes it).
`node tools/import-pronunciations.js` turns it into `config/pronunciations.json`, which
`lib/tts/lexicon.js` applies to every line before it is voiced:

- **Kokoro** gets exact phonemes for each name. The guide's respellings can't go in as text,
  because espeak-ng (Kokoro's reader) spells capitalised chunks out as letters ("KEY" → "K E Y")
  and stresses every syllable. So each syllable is phonemized in lowercase, and primary stress
  goes only where the guide capitalises. The worker feeds those phonemes to the model
  (`lib/tts/phonemes.js`); lines without guide names voice exactly as before.
- **ElevenLabs** reads the respelling as the guide writes it.
- Full names always match. A last (or first) name said on its own matches only when the guide
  says it one way and it isn't an everyday word or common name, case-sensitively. So
  "Allgeier" alone is fixed, "Xavier" alone (seven different Xaviers) and "pole position" are
  not.
- A handful of entries aren't respellings ("rhymes with broker", "like South") or can't be read
  by espeak. They're listed with their reasons in `OVERRIDES` at the top of the importer.

To change one: edit the guide file, rerun the importer, commit both. Captions always show the
script's own spelling.

**Settings → Pronunciations** fixes names the guide misses or gets wrong (`Ja'Marr = Juh Mar`).
Your entries are applied first, so they win over the guide.

**ElevenLabs** (optional, paid) runs alongside Kokoro. Set `ELEVENLABS_API_KEY`, then in
**Settings → Anchors** give any anchor an ElevenLabs voice from your account (premade, cloned or
library voices) and set **Voice engine** to ElevenLabs. Anchors without one keep their Kokoro
voice, so you can upgrade just Big Ray, say. Switch the engine back to Kokoro to go free again
without losing the picks.

| ElevenLabs model | Cost | |
|---|---|---|
| Multilingual v2 (default) | $0.08 per 1,000 characters | Stable on long scripts |
| v4 | $0.08 per 1,000 characters | Most expressive |
| Flash v2.5 | $0.04 per 1,000 characters | Half price |

A weekly show is roughly 6,000–7,000 characters, so about 50 cents on Multilingual v2 if every
anchor uses ElevenLabs. Lines are cached per voice and model, so re-voicing an edited script
only pays for the changed lines. The episode page shows the characters and cost of each voicing.
If ElevenLabs fails (out of characters, bad key), the episode is voiced with Kokoro and the
episode page says why. With the engine on, automatic shows are voiced with ElevenLabs too.

**Emotion in the voices** (Settings → Anchors, on by default). Each line's emotion from the script
shapes how it sounds:
- Every engine: angry, excited and shocked lines sit a little louder in the mix, Gus's
  suspicious whispers and sad lines quieter, and when two heated lines from different anchors
  meet, the second comes in almost on top of the first. Kokoro also speeds up or slows down by
  emotion, as before.
- ElevenLabs: per-emotion delivery settings on every model (looser for a shout, steadier for
  serious news). On **v4** the line also gets an audio tag: `[excited]`, `[laughs]`,
  `[sarcastic]` for smug, `[whispers]` for suspicious, `[sighs]` for sad. The tag's characters
  are billed, and v4 tag handling is still imperfect by ElevenLabs' own account.
  Neutral lines go out exactly as before, so they reuse their cached audio. An emotional line is
  voiced once more the first time after this change.

Another provider can be added in `lib/tts/index.js`. All it needs is a
`synth(text, voice, speed)` function.

---

## ⚙️ Configuration

| Variable | Default | |
|---|---|---|
| `ADMIN_PASSWORD` | random per run | Control room password. **Set it.** |
| `ANTHROPIC_API_KEY` | — | Enables the Claude writer |
| `HFLNN_MODEL` | `claude-sonnet-5-5` | Starting value for **Settings → Claude model** |
| `OPENAI_API_KEY` | — | Enables the OpenAI writer |
| `HFLNN_OPENAI_MODEL` | `gpt-6.1-sol` | Starting value for **Settings → OpenAI model** |
| `ELEVENLABS_API_KEY` | — | Enables ElevenLabs voices |
| `HFLNN_ELEVENLABS_MODEL` | `eleven_multilingual_v2` | Starting value for **Settings → ElevenLabs model** |
| `INGEST_KEY` | generated, saved in `DATA_DIR` | The secret in the export URL |
| `HUB_PUSH_KEY` | — | Bearer token the Hub uses for `POST /api/hub/push` |
| `HUB_FEED_URL`, `CHRONICLE_FEED_URL`, `PUBLIC_URL` | — | Starting values for the same Settings fields |
| `DATA_DIR` | `/data` if writable, else `./data` | Where everything is stored |
| `SECRET_KEY` | derived per install | Encrypts the Discord webhook at rest |
| `TTS_PROVIDER` | `auto` | `kokoro`, `silent` or `auto` |
| `EXPORT_DEBOUNCE_SECONDS` | `90` | How long after the last export request a batch closes |
| `FFMPEG_PATH` | auto | ffmpeg for MP3 output. Falls back to `ffmpeg-static`, then WAV |
| `PORT` | `3000` | |

See [`DEPLOYMENT.md`](DEPLOYMENT.md) for hosting on Railway.

## 🗂 Project layout

```
server.js               Express app: channel, export receiver, control room API
config/                 personas.json (the anchors), show.json (segments and rundowns)
lib/league.js           normalized league model built from Madden exports
lib/ingest/             madden.js (export receiver), hub.js, chronicle.js
lib/stories.js          story engine (diffs → ranked stories with facts and cards)
lib/crossover.js                 guests from The Fifth Quarter on a Season Kickoff, and its ElevenLabs budget
lib/preview.js, lib/kickoff.js   roster-built material for the Season Premiere and Season Kickoff
lib/rundown.js          segment selection per episode type and season phase
lib/writer/             schema, validator, template writer, Claude and OpenAI writers, prompts
lib/tts/, lib/audio/    Kokoro worker, text prep, jingles, mixer, MP3 encoding
lib/producer.js         news wire, episodes, jobs and automation
public/                 channel page, control room, js/studio/ (pixel-art renderer)
tools/                  demo.js, snap.js (screenshots), record.js (MP4 clips), make-fixtures.js
test/                   node --test suites + trimmed sample exports
```

```bash
npm test                 # all suites (no network, no API key needed)
node tools/snap.js       # screenshots of the latest episode (needs Playwright and a running server)
node tools/record.js --id <episode> --from 0 --to 60 --out clip.mp4   # MP4 clip for Discord/YouTube (Playwright + ffmpeg)
```

## 📜 Credits

- Kokoro TTS model and `kokoro-js`: Apache-2.0.
- Sample Madden export payloads used in tests and the demo are trimmed from
  [snallabot-service](https://github.com/snallabot/snallabot-service) (MIT). See
  `test/fixtures/madden/README.md`.
- Fonts: Silkscreen and Atkinson Hyperlegible (SIL Open Font License), via Google Fonts.
- HFL-NN is a parody desk for a private league. It isn't affiliated with EA, the NFL or any news
  outlet, and team badges are drawn from the export's colors rather than real logos.
