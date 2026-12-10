# HFL Hub → HFL-NN feed

HFL-NN reads league context from the HFL Hub through one small JSON document.
The Hub can either **serve it at a URL** that HFL-NN polls (set *Settings → HFL
Hub feed URL* in the control room), or **push it** to HFL-NN whenever something
changes:

```
POST https://<your-hfl-nn>/api/hub/push
Authorization: Bearer <HUB_PUSH_KEY>
Content-Type: application/json
```

`HUB_PUSH_KEY` is an environment variable you set on the HFL-NN server and give
to the Hub. Polling happens every *Check feeds every (minutes)* (default 20).

Every section is optional, unknown fields are ignored, and the whole document
must be under 2 MB. Send the full current state each time (not just changes).

## Format

```json
{
  "league": { "name": "Hypnotic Football League", "season": 2027, "phase": "regular", "week": 7 },

  "owners": [
    { "teamAbbr": "BUF", "displayName": "HypnoKing", "discord": "hypnoking", "coach": "Bob Skeeter",
      "since": 2024, "titles": 2, "note": "Biggest risk-taker in the league; trusts his offense completely" }
  ],

  "gamesOfTheWeek": [
    { "season": 9, "stage": "reg", "week": 7, "away": "PHI", "home": "GB" }
  ],

  "playersOfTheWeek": [
    { "season": 9, "stage": "reg", "week": 7, "side": "offense", "conference": "NFC", "rosterId": 555220998,
      "name": "De'Von Achane", "team": "ATL", "position": "HB", "line": "16 car · 206 yds · 3 TD", "manual": true }
  ],

  "announcements": [
    { "id": "trade-deadline-2027", "title": "Trade deadline set for the Week 9 advance",
      "body": "All trades must be approved before the Week 9 advance.", "date": "2027-10-01", "breaking": false }
  ],

  "powerRankings": [
    { "rank": 1, "teamAbbr": "BUF", "move": 2, "note": "Allen is cooking" }
  ],

  "awards":    [ { "name": "MVP", "winner": "Josh Allen", "team": "BUF", "season": 2026 } ],
  "rivalries": [ { "teams": ["BUF", "KC"], "note": "Three straight playoff meetings" } ],
  "records":   [ "Most passing yards in a season: 5,102 by Josh Allen (2026)" ],
  "history":   [ "2026 champion: Buffalo Bills (HypnoKing)" ]
}
```

| Section | Used for |
|---|---|
| `owners` | The writers know who runs each team (gamer tags are used sparingly and only playfully). `coach` is the owner's in-league persona, the name the Chronicle uses, and the anchors call them by it. `teamAbbr` must match the Madden abbreviation. |
| `gamesOfTheWeek` | The league's own Game of the Week. `week` is the week number as Madden shows it, starting at 1 (Wildcard 19, Divisional 20, Conference 21, Championship 23); a database `week_index` is one less. `stage` is `reg` or `pre`; `season` is informational. Teams can be in either order. Without a pick for the week, the show's top game is called the **Spotlight Game**, never the Game of the Week. Arizona matches as `ARI` or `AZ` (Madden 27's code). The newest three carry `rivalry` (Release R): `{ home, away, games, homeWins, awayWins, ties, series, streak: { team, length } | null, last, playoffMeetings: [meeting], notable, coaches: { games, homeWins, awayWins, ties, playoffGames, last } | null }`, where a meeting is `{ season, label, playoff, away, home, awayScore, homeScore }`; all from meetings BEFORE that game, every Madden title, teams by abbreviation. `coaches` is the two sides' coaches against each other with any team they ran. HFL-NN makes one `rivalry` story per pick still to be played (lib/stories.js `rivalryStories`), coaches by HFL coach name. |
| `playersOfTheWeek` | The league's own Players of the Week: one `offense` and one `defense` pick per `conference` per week, weeks numbered as above. `rosterId` is the export's own, so the **Week Desk** preselects the Hub's pick: of the Hub's picks for a side, the one HFL-NN's stat ranking puts highest (a `manual` commissioner pick wins a tie). A pick HFL-NN doesn't rank still airs, with the Hub's `name`, `team` and `line`. |
| `announcements` | Each new `id` becomes a story for the **League Office** segment. `breaking: true` can trigger an automatic bulletin. Announcements air once. |
| `powerRankings` | Replaces the Madden power index on the **Power Rankings** card when present. |
| `awards`, `rivalries`, `records`, `history` | Background the writers can call back to. |

## Serving it from the Hub

If the Hub already stores this information, the quickest path is one read-only
route that assembles the document, for example `GET /api/hfl-nn-feed`. Keep it
public-safe (no emails or tokens) or protect it and push instead.

## Game streams for the 24/7 channel

Separate from the feed above, HFL-NN reads the Hub's `GET /api/hfl-nn-streams` once a minute
for members' game streams. The URL is the Hub feed URL with `hfl-nn-feed` replaced by
`hfl-nn-streams`; set `HUB_STREAMS_URL` to point somewhere else.

```json
{
  "version": 1,
  "live":    [{ "platform": "twitch", "member": "…", "channel": "login", "videoId": null,
                "startedAt": "…", "game": { "away": "NE", "home": "BUF", "awayName": "Patriots",
                "homeName": "Bills", "season": 9, "stage": "reg", "week": 6, "gotw": false } }],
  "replays": [{ "platform": "twitch", "member": "…", "channel": "login", "videoId": "777",
                "startedAt": "…", "endedAt": "…", "duration": 4800, "replayExpiresAt": "…",
                "game": { … }, "clips": [{ "id": "slug", "title": "…", "duration": 28.5, "views": 40 }] }]
}
```

- Only streams tied to a league game are used. Every id is checked against the shape Twitch
  or YouTube uses before it goes anywhere near a player address; anything else is dropped.
- **Live** games cut in over the schedule (Game of the Week first). If the Hub has not
  answered for five minutes, nothing is treated as live.
- **Replays** air in the `HFL Rewind` slots and **clips** in `Top Plays` (`config/channel.json`).
  A replay is not scheduled past its `replayExpiresAt`.
- Nothing is downloaded. Footage plays in Twitch's and YouTube's own embedded players, so
  HFL-NN's pages allow frames from `player.twitch.tv`, `clips.twitch.tv` and
  `www.youtube-nocookie.com`. Twitch only plays on HTTPS pages (or `localhost`).

## From members: `fanTakes` and `segmentRequests`

Optional. Each is a list of `{ "id", "name", "team", "text", "week" }`: something a member sent through the Hub's
HFL-NN page and a commissioner approved on the Hub's `/admin/hfl-nn`. `id` is the Hub's own (`nn42`), `team` an
abbreviation or empty, `text` at most 280 characters.

HFL-NN never airs these by itself. They appear on the Week Desk under **From members**; the commissioner adds the
ones worth using, and each becomes an ordinary desk headline (category `FAN TAKE` or `VIEWER REQUEST`) credited to
the member. A take is read as that member's opinion, never as fact.

## Ask the desk: `questions`

Optional, the same shape. A member's question for the anchors, approved on the Hub's `/admin/hfl-nn`. Unlike takes,
approved questions air by themselves (the Hub review is the gate): one or two at a time in the **Ask the Desk**
segment of Morning Blitz and HFL-NN Tonight, and in The Fifth Quarter's Mailbag. Each airs once; aired ids are kept
in `sources/hub-used.json` as `q:<id>`, marked when the episode publishes.

On air, members (for questions and takes alike) are credited only by their team's HFL coach name from
`config/coaches.json` ("Hank Nottick of the Packers"), or "a viewer" for a CPU team or no team. The feed's `name`
(a Hub handle) is never read out. The same file fills in `owners[].coach` when the Hub leaves it blank.


## Record chases: `recordChases`

Optional. Up to 12 `{ player, position, team, label, scope: 'season'|'game', level: 'broken'|'close'|'watch', value,
pace, mark: { book: 'HFL Hub'|'NeonSportz', value, holder, when } }`: the Hub's record-chase board (the one on its home
page), broken records first. Each becomes a wire story when the feed arrives: `record` for a record broken, and
`record_chase` for a season total close to a mark (within 10%) or on pace past it. Each level is its own story, once, so
a chase is news when it starts, when it gets close and when the record falls. The two record books are never merged:
every headline names which one ("the HFL Hub all-time single-season Rushing Yards record").

## The sportsbook: `sportsbook`

Optional; `null` while the Hub's play-money sportsbook is switched off. `{ week, lines: [{ away, home, favorite, spread,
total, favoriteWinPct }], lastWeek, upsets: [{ winner, loser, winnerScore, loserScore, spread }], bigWins: [{ team,
profit, kind, legs }], leaders: [{ team, profit, won, lost }] }`. Members appear by team only. HFL-NN makes one story of
each kind a week: `odds` (the week's biggest favorite, with every line in its facts; the Still to Play segment quotes
it), `upset` (an underdog that won outright by the closing line), `bettor` (the week's biggest winning ticket) and
`book_leader` (the season's top profit), credited by HFL coach name or "a bettor". Everything is HFL Bucks, play money;
the anchors never give betting advice.

## Pick'em: `pickem`

Optional; `null` before a season has games. `{ season, week, games: [game], lastWeek, lastWeekGames: [game], standings:
[{ team, correct, graded, streak }], weekLeaders: [{ team, correct, graded }], gotwVote: { week, away, home, votes: {
away, home }, final, winner } | null, beatJenna: { jenna: { correct, wrong }, leaders: [{ team, correct, wrong,
beatJenna }] } | null }`, where a game is `{ away, home, gotw, locked, final, awayScore, homeScore, winner, picks: {
away, home } | null }`. `season` and `week` are human numbers; `week` is the week pick'em is open on.

- **`picks` is sent only once a game locks** (its kickoff passed or it was played), so nothing on air can steer a
  pick. HFL-NN drops a split on an unlocked game even if one arrives.
- `gotwVote` is this week's members' GOTW vote once voting has closed, else last week's; never an open vote.
- `standings` are the season's qualified players (at least 10 graded picks), top 10; members by team only.

HFL-NN makes one story of each a week (lib/stories.js `pickemStories`): `upset_watch` (a locked, unplayed game
where 60%+ of 4+ pickers took the HFL Sportsbook's underdog), `lock_of_the_week` (the most lopsided locked game,
70%+ of 5+ pickers), `crowd_upset` (last week's game 65%+ got wrong), `pickem_leaders` (last week's best card, the
season leader and Beat Jenna) and `gotw_vote` (the vote against the result), plus `anchors_vs_members`: the desk's
graded `game` receipts this season against the pick'em average and leader, once five calls are graded.

## Drafts: `draft`

Optional; `null` unless a rookie or fantasy draft was imported on the Hub in the last 21 days. `{ id, kind, name,
importedAt, picks, rounds, firstRound: [pick], steals: [pick] }`, each pick `{ overall, round, pick, team, via, player,
position, ovr, age, dev }` (`via`: the team whose slot it was, when traded). HFL-NN makes three stories per draft, once:
`draft_pick` (the first overall pick), `draft_round` (round 1 pick by pick) and `draft_steal` (the best player taken
after round 1). The Draft Desk segment leads with them; GMs are named by HFL coach name.

`draft.grades` is `{ teams: [{ team, letter, picks }], steals: [g], reaches: [g] }`, each `g` `{ overall, round, team,
player, position, spots }`: the Hub's /draft grades from its trade-value model (positive `spots` is a steal, negative a
reach). It adds a `draft_grades` story, once per draft, led by the best classes.

## The prospect class and the next draft: `prospects`, `draftOrder`

`prospects` is the Hub's newest prospect class, or `null`: `{ season, name, total, drafted, players: [p] }`, each `p`
`{ name, position, group, age, height, weight, college, projection, archetype, development, talentRange, physicals,
drafted }`. Public Draft Board fields only: the Hub sends **no prospect ids, no Rank, no workbook row order and no
member scouting**, and lists players by projection bucket, then name. `physicals` are scouting ranges keyed ACC, AGI,
COD, JMP, SPD, STR. `drafted` is `{ overall, round, pick, team }` once the class's rookie draft is imported, else
`null`; `drafted: true` on the class means that draft is on the Hub.

Before the draft HFL-NN makes `prospect_watch` stories (the top of the board once per class, and each Top 5
projection). The Draft Lab puts a prospect the commissioner's notes name on its board with his public line, and its
scouts' calls on where he goes become `draft` receipts (`lib/receipts.js`), graded when `drafted` arrives; a prospect
the draft passed over makes the call wrong.

`draftOrder` is the next draft's open picks, or `null`: `{ season, projected, picks: [{ round, slot, team, via }] }`.
`slot` is projected from the standings (worst first; `null` with no standings, `projected: false`); `via` is the team
whose slot it is when another team holds it. HFL-NN makes a `pick_trade` story for each team holding another team's
pick in rounds 1 to 3, again whenever its holdings change.

## The members' mock draft: `mockDraft`

Optional, `null` when no mock is open: `{ className, stage: 'open'|'locked'|'graded', entries, locksAt, consensus,
mostMocked, leaders, hubAi }`. Nothing in it names a member before the rookie draft is imported. `consensus` (from lock)
is `[{ overall, round, team, player, position, votes, of }]`, the player most members named at each pick, counting only
picks members made themselves; `mostMocked` is `[{ player, position, votes }]`. Once `graded`, `leaders` is the top five
`[{ team, points, exact, picks }]` by **team** (`null` for a member without one; HFL-NN names the coach) and `hubAi`
`{ points, exact, rank }` is the Hub's draft AI, which can't win. HFL-NN makes one `mock_draft` story per stage: an entry
count at 3, 5, 10, 15, 20 and 30 mocks, the members' board at lock, and the results once graded.

## Poll results: `polls`

Optional. Up to 10 `{ id, source: 'chronicle'|'channel', question, options: [{ label, votes }], total, final, issue }`:
the last three published Crimson Chronicle issue polls and the last three channel chat polls. A Chronicle poll never
closes, so it is `final` once the next issue's poll replaces it; a chat poll once it closes. HFL-NN turns a final poll
with at least 3 votes into one `poll_result` story ("Crimson Chronicle readers picked Rolle, 2 of 3 votes"), always
as what the fans picked, never as who lost.

## The channel chat: Chat Check, Chat Check-Ins and "Read on HFL-NN"

HFL-NN reads the Hub's channel chat every minute from `GET <hub>/api/hfl-nn/chat-digest?since=` (messages at least
three minutes old; never hidden, word-filtered or muted ones). The live shows' **Chat Check** segment reads what
was said since any show last read it, so a message goes on air once.

When the chat gets busy between shows (at least 3 new messages from 2 or more people in the last half hour), the
scheduler makes a **Chat Check-In**: a 2–3 minute bulletin (`config/channel.json` → `shows.checkin.cutIn`). It airs
a minute after it is published, over whatever is on, and the block it interrupts carries on where it would have been
(`start` in `/api/channel` keeps that block's clock). It waits out a new episode's premiere, never airs as vault
filler, and is only made with the daily shows, **chat on air** and **Chat Check-Ins** switched on, inside the daily
cap, at most once an hour and 6 times a day, never while a league game is live and never when a live show that reads
the chat is due within 75 minutes.

`GET /api/chat/aired` (public, cached for a minute) lists the episodes of the last three days that read the chat:
`{ episodes: [{ episodeId, title, publishedAt, show, ids, quotes: [{ name, body }] }] }`. `ids` are the Hub message
ids put on screen; `quotes` are the quote cards themselves, for episodes made before ids were kept. The Hub turns this
into the "Read on HFL-NN" marks in its chat.
