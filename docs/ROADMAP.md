# HFL-NN roadmap

The goal: a league news network that follows every HFL update, in the spirit of
[PNN](https://pnn.watch/) (a 24/7 AI channel with a schedule, recurring shows,
anchors with memories, viewer questions on air, and a public record of every
story and its source).

This file is the spec book. The scoreboard (vision, goals, quests, decisions,
history) is the Realm charter: `C:\Claude\realm\data\charters\hfl-nn.md`.

## How we work

- **Brainstorm.** Any idea goes in the [Backlog](#backlog) with a one-line why.
  Nothing in the backlog is built until a review moves it into a pillar.
- **Plan.** Each release gets a short spec here (scope, cost, tests) before any
  code. A release is about one PR and 1–3 sessions.
- **Build.** One release per approval: branch → PR (the owner merges) →
  Railway deploys → confirmed on production (boot log + the new route or
  segment).
- **Oversee.** Each session starts by reading the charter and this file and
  names the next release. Each finished release ticks its charter quest, adds a
  chronicle line, and updates the status table below. Monthly: compare the
  control room's writer $ and ElevenLabs characters with the budget.

### Budget rule

About **$60 a month**: the `dailyCapUsd` $2/day writing cap, ElevenLabs
Starter (30k characters) for The Fifth Quarter only, Kokoro for everything
else. Every release states what it adds. Raising the cap or the ElevenLabs
plan is a charter decree the owner decides, never a side effect of a release.

## Where HFL-NN stands against PNN

| PNN has | HFL-NN today | Plan |
|---|---|---|
| 24/7 channel, program guide, recurring shows | Yes: `config/channel.json`, guide, 9 shows | — |
| Anchors with moods, feuds, memory | Yes: `lib/memory.js`, receipts, storylines | — |
| Talk/sports show | Yes: The Fifth Quarter | — |
| Live chat on the stream | Yes: Hub chat, Chat Check-Ins | — |
| Replays of every segment, 7 days | Whole episodes only | **B2** |
| "Every story we covered today" with sources | Sources panel under the player only | **B1** |
| Ask the desk (questions read on air) | Fan takes via the Week Desk only | **A1–A2** |
| Reacts to everything within minutes | Scheduled shows + breaking bulletins | Parked (**D**) |
| Many data feeds | Exports, Hub feed, Chronicle, chat, streams | **C1–C5** |
| Shows and cast pages | Yes: `/shows`, `/anchors` | **E1** |
| Weather Center | Standings Center: `/standings` | **E2** |
| Fire TV, socials, 3D world | — | Backlog |

## Status

| Release | Pillar | Status | Cost added |
|---|---|---|---|
| N0 Roadmap | — | done | $0 |
| B1 Today on HFL-NN | Sources & replays | done (PR #41, 2026-11-26) | $0 |
| B2 Segment replays | Sources & replays | done (PR #42, 2026-11-26) | $0 |
| A1 Ask the desk (Hub) | Ask the desk | done (Hub 05d743b, 2026-11-26) | $0 |
| A2 Ask the desk (on air) | Ask the desk | done (PR #43, 2026-11-26) | within the $2/day cap |
| C1 Records and pace | More sources in | done (PR #44 + Hub 58c9c69, 2026-11-26) | $0 |
| C2 Sportsbook | More sources in | done (PR #45 + Hub, 2026-11-26) | $0 |
| C3 Drafts | More sources in | done (PR #46 + Hub, 2026-11-26) | $0 (special: within cap) |
| C4 Hub polls | More sources in | done (PR #47 + Hub, 2026-11-26) | $0 |
| C5 Discord | More sources in | not for now (decided 2026-11-26) | $0 |
| E1 Shows + anchors pages | Browse the channel | done (PR #48, 2026-11-26) | $0 |
| E2 Standings Center | Browse the channel | done (PR #49, 2026-11-26) | $0 |
| M1 You were mentioned | Sources & replays | built (branch claude/mentions, 2026-12-04) | $0 |
| D Live wire | — | parked | needs a bigger budget |

## Pillar B: Sources & replays

### B1. Today on HFL-NN (`/today`)
Every story that aired today, grouped by episode and segment, each credited to
its source: the Madden export (game, team), a Crimson Chronicle article (with
its link), a Hub announcement, or the commissioner's desk.
- Data: published episodes from `producer.list()`, their `stories` and
  manifest `segments`. Reuse the source labels from the sources panel in
  `public/js/channel.js`.
- Files: `server.js` (route + `GET /api/today`), `public/today.html`,
  `public/js/today.js`.
- Tests: an aired story shows with its source; a draft or unpublished episode
  shows nothing; a day boundary in league time (America/New_York).

### B2. Segment replays (`/replays`)
Every segment from the last 7 days as its own entry that starts the episode
audio at the segment's start (`t0` from the manifest). No new audio.
- Files: `server.js` (`GET /api/replays`), `public/replays.html`,
  `public/js/replays.js`, `/watch/:id?t=` deep link in `public/js/channel.js`.
- Link it from the Hub's `/hfl-nn` page (hfl-hub, separate deploy).
- Tests: segments older than 7 days drop off; `t` lands on the segment.

### M1. You were mentioned (`/api/mentions`)
Last week's segments that cover a team, answer a member's Hub question or grade
a prediction about a team, by the ids already attached to them (story `teams`,
rundown `questionIds`, the receipt's check team/opponent), never names matched
in a script. Teams go out as Hub abbreviations (`L.canonAbbr`). The Hub turns
them into a My HFL card with links that start at the segment, a
`/hfl-nn/mentions` page and an opt-in Monday inbox digest.
- Files: `lib/mentions.js`, `server.js`, `lib/rundown.js` (receipts keep `teams`).

## Pillar A: Ask the desk

### A1. Hub side (hfl-hub)
Built as a third kind of desk submission (`question`) on the Hub's existing
take/request system: the chat box's "Ask the desk" mode and the desk form.
The longer "letter" was left out (backlog). Signed-in members send a question. A moderation
queue in Hub admin approves or rejects. Approved questions go out on
`/api/hfl-nn-feed` as `questions: [{ id, coach, team, text, letter, at }]`, the
same pattern as `fanTakes`.
- Coaches are named by their HFL names only, never Discord/Twitch/Hub handles.
- Deploy: `npm run deploy` after `git status` (other sessions edit hfl-hub).

### A2. On air (hfl-nn)
- `lib/ingest/hub.js` reads `questions`; the Week Desk and the channel desk list
  them. Credit by the team's HFL coach name (hfl-data/ledger/coaches.json), never
  the feed's `name` (a Hub handle).
- New "Ask the Desk" segment (1–2 questions) in Morning Blitz and HFL-NN
  Tonight; The Fifth Quarter's Mailbag uses them too (`lib/talk.js`).
- Each question airs once (the `hubUsed()` tracking). The answer is opinion;
  any number comes from the facts, never from the question.
- Files: `lib/ingest/hub.js`, `lib/desk.js`, `lib/rundown.js`,
  `config/show.json`, `config/channel.json`, `lib/writer/prompt.js`.

## Pillar C: More sources in

New story types in `lib/stories.js`, each with tests.

- **C1. Records and pace.** Player stats were already in (every export brings passing, rushing, receiving,
  defense, kicking and punting lines → `performance` / `milestone` stories). C1 added what was missing: the Hub's
  record-chase board in the feed (`recordChases`) → `record` / `record_chase` stories naming the record book;
  `pace` stories (a 17-game projection past a round number, from week 4, once per mark); and big-game stories for
  tackles (13+), forced fumbles (2+), long punts (65+) and yards from scrimmage (200+). Files: hfl-hub
  `db/hflNnFeed.ts`; hfl-nn `lib/stories.js`, `lib/ingest/hub.js`, `lib/producer.js` (onHub), `lib/rundown.js`.
- **C2. Sportsbook.** Hub feed `sportsbook`: the week's lines, upsets against
  the spread, biggest play-money wins → `odds`, `upset`, `bettor` stories.
  Upbeat, play-money only, never advice.
- **C3. Drafts.** Rookie and fantasy draft picks from the Hub drafts →
  `draft_pick` stories and a "Draft Desk" special.
- **C4. Hub polls.** Poll results → `poll_result` stories. Tone stays
  positive and fun.
- **C5. Discord.** Reading the league Discord needs a bot and a privacy
  decision (which channels, opt-in or not). Decree before any spec.

## Parked

- **D. Live wire.** Every update airs within minutes as a short live hit, not
  only in scheduled shows. Needs more than $2/day of writing; revisit with a
  budget decree.

## Pillar E: Browse the channel

From the backlog review of 2026-11-26.

### E1. Program guide (`/shows`) and anchor pages (`/anchors`)
- `/shows`: the day's grid in Eastern time, then every show with its blurb, kind
  (new episodes, talk, replays, clips, cut-in, reruns), when it airs, when a new
  edition comes, its length, its segments and who is on the desk (linked).
- `/anchors`: both casts (HFL-NN and The Fifth Quarter) with the pixel portrait,
  role, bio, catchphrases or sample lines, the shows they are on, and from the
  show memory: mood, receipts (arguments won/lost, predictions right/wrong),
  relationships with the rest of the desk, and their last three aired takes.
  Writer directions (`style`) stay private.
- Data: `lib/cast.js` from `config/channel.json`, `show.json`, the personas
  (with control-room overrides) and `memory.json`. APIs `/api/shows`,
  `/api/anchors`. The channel's lineup names link to the anchor pages.
- Tests: `test/cast.test.js`. Cost: $0.

### E2. Standings Center (`/standings`)
PNN's Weather Center, for the playoff race. From HFL-NN's own league state
(the Madden standings and schedule exports); no Hub change.
- Each conference: the seven seeds (record, streak, games left), the teams in
  the hunt (games behind the 7th seed), and the teams that are out. Clinches
  are EA's playoff status (x / y / z).
- "Out" is only shown when it is certain without tiebreakers: even winning
  out, seven conference teams and the division leader already have a better
  record (seven teams ahead hold at most four division titles, so three wild
  cards are gone too). Once no games are left, everyone outside the seeds is out.
- Every division table: record, games behind, division record, point
  differential, next opponent when the schedule has it. Coaches by HFL name.
- Live, not the channel's spoiler-safe view: it shows the latest export, like
  the Hub. A note warns when the standings export is behind the scores, and
  in the preseason that seeds are a projection.
- Files: `lib/standings.js`, `server.js` (`/api/standings`, `/standings`),
  `public/standings.html`, `public/js/standings.js`. Tests:
  `test/standings.test.js`. Cost: $0. Not done: an on-air race-update segment
  (it would sit inside the $2/day cap).

## Backlog

Ideas waiting for a review. Format: `- idea — why`.

- Fire TV / TV app — watch on the couch.
- Clips to socials (TikTok, YouTube Shorts) — growth outside the league.
- Letters to the desk — PNN takes long letters as well as questions; A1 shipped questions only (280 characters).
