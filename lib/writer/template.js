// The offline writer: builds a complete, valid script from the rundown with
// phrase templates — no API key needed. Used for tests, the demo, and as the
// fallback when Claude isn't configured. It is deliberately plainer than the
// Claude writer, but every line is grounded in the same facts.
'use strict';
const { seededRandom, pick } = require('../util');

function writeTemplateScript({ rundown, storiesById, personas, league = null, context = {}, seed = rundown.title, fanPoll: withPoll = false }) {
  const rand = seededRandom(`${seed}`);
  const anchors = Object.fromEntries(personas.anchors.map(a => [a.id, a]));
  // Say "the Bills", not "B U F": cards carry abbreviations.
  const nickByAbbr = Object.fromEntries(Object.values(league?.teams || {}).map(t => [t.abbr, t.nickname]));
  const nick = abbr => nickByAbbr[abbr] || abbr;
  const net = personas.network;
  const segments = [];
  const predictions = [];
  const storylines = [];
  const moods = [];
  const relationships = [];
  const debates = [];
  const caseFile = [];
  const abbrOf = id => league?.teams?.[id]?.abbr || '';
  // A storyline beat in the arc shape (lib/memory.js), keyed by the story.
  const arc = (s, champion = '', skeptic = '') => {
    if (!s || storylines.some(x => x.key === s.id)) return;
    storylines.push({ key: s.id, title: s.headline, beat: s.headline, status: 'building', teams: (s.teams || []).map(abbrOf).filter(Boolean).slice(0, 4), stakes: '', nextBeat: '', champion, skeptic });
  };
  const usedCatch = new Set();
  let fanPoll = null;

  // A persona's catchphrase, at most once per episode.
  const catchphrase = id => {
    const a = anchors[id];
    if (!a || usedCatch.has(id) || !a.catchphrases?.length) return '';
    usedCatch.add(id);
    return ' ' + pick(rand, a.catchphrases);
  };

  for (const seg of rundown.segments) {
    const [lead, second = lead, third = second] = seg.cast;
    const lines = [];
    const say = (speaker, text, emotion = 'neutral', gesture = 'none', card = '', shot = 'auto') =>
      lines.push({ speaker, text: text.replace(/\s+/g, ' ').trim(), emotion, gesture, shot, card });
    const stories = seg.storyIds.map(id => storiesById[id]).filter(Boolean);
    const cardFor = id => seg.cards.find(c => c.storyId === id)?.id || '';
    const firstCard = type => seg.cards.find(c => c.type === type)?.id || '';

    switch (seg.kind) {
      case 'cold_open': {
        if (rundown.name === 'premiere') {
          say(lead, `Good evening, and welcome to the very first broadcast of ${net.name}, the ${net.longName || net.name}. I'm ${anchors[lead].name}.`, 'happy', 'none', '', 'wide');
          say(lead, `A new season of the ${net.league || 'league'} starts now, and we will be covering every week of it.`, 'excited');
        } else if (rundown.name === 'kickoff') {
          say(lead, `Good evening, and welcome to the ${rundown.season ? `${rundown.season.label} ` : ''}kickoff special on ${net.name}. I'm ${anchors[lead].name}.`, 'happy', 'none', '', 'wide');
          say(lead, `The preseason is over, the rosters are set, and the regular season starts now.`, 'excited');
        } else {
          say(lead, `Good evening, and welcome to ${net.name} Tonight. I'm ${anchors[lead].name}.`, 'happy', 'none', '', 'wide');
        }
        stories.forEach((s, i) => {
          const who = i === stories.length - 1 && stories.length > 1 ? second : lead;
          const intro = i === 0 ? 'Tonight: ' : i === stories.length - 1 ? 'And ' : '';
          say(who, `${intro}${s.headline}.`, i === 0 ? 'excited' : 'neutral', 'none', seg.cards[i]?.id || '');
        });
        say(lead, rundown.name === 'premiere' ? `But first, let's meet the team.` : rundown.name === 'kickoff' ? `Let's get you ready for kickoff.` : rundown.weekLabel ? `${rundown.weekLabel} is in the books. Let's get to it.` : `Plenty to get to. Let's go.`, 'happy');
        break;
      }
      case 'meet_the_desk': {
        seg.cast.forEach((id, i) => {
          const a = anchors[id];
          const next = anchors[seg.cast[i + 1]];
          const intro = i === 0 ? `I'm ${a.name}, your ${a.role.toLowerCase()}.` : `I'm ${a.name}, ${a.role.toLowerCase()}.`;
          say(id, `${intro} ${firstSentence(a.bio)}${catchphrase(id)}`, i === 0 ? 'happy' : 'smug', i === 0 ? 'none' : 'thumbs_up', seg.cards[i]?.id || '', 'single');
          if (next) say(id, `${next.short}, take it away.`, 'happy');
        });
        break;
      }
      case 'talent_report': {
        const s = stories[0];
        if (!s) break;
        const f = s.facts;
        say(lead, `${s.headline}.`, 'excited', 'none', '', 'single');
        f.topPlayers.slice(0, 3).forEach((p, i) => say(i === 0 ? lead : second, `${p.name}, ${spokenPos(p.position)} for the ${teamNick(p.team)}, ${p.overall} overall.`, 'neutral', 'none', seg.cards.find(c => c.type === 'player' && c.data.name === p.name)?.id || ''));
        say(second, `By position group, here is where the elite talent sits.`, 'neutral', 'none', cardFor(s.id), 'full_graphic');
        const qb = f.bestByPositionGroup.qb?.[0];
        if (qb) say(third, `Under center, nobody rates higher than ${qb.name} of the ${teamNick(qb.team)}, at ${qb.overall}.${catchphrase(third)}`, 'excited', 'desk_slam');
        break;
      }
      case 'division_preview': {
        for (const s of stories) {
          say(lead, `Around the ${s.facts.conference}.`, 'neutral', 'none', cardFor(s.id), 'full_graphic');
          s.facts.divisions.forEach((d, i) => {
            const t = d.teams[0];
            if (!t) return;
            const star = t.bestPlayers[0];
            say(i % 2 ? third : second, `In the ${d.division}, the ${teamNick(t.team)} rate highest at ${t.overall}${star ? `, with ${star.name} leading the way` : ''}.`);
          });
        }
        if (stories.length) say(lead, `Ratings are one thing. The games start soon.`, 'smug');
        break;
      }
      case 'preseason_recap': {
        const s = stories[0];
        if (!s) break;
        const f = s.facts;
        say(lead, `First, a look back at the preseason: ${f.gamesPlayed} exhibition games, and none of them count.`, 'neutral', 'none', '', 'single');
        if (f.unbeaten.length) say(lead, `Unbeaten in the preseason: ${listText(f.unbeaten.map(t => `the ${teamNick(t.team)}`))}.`, 'happy');
        if (f.winless.length) say(lead, `Still looking for a win: ${listText(f.winless.map(t => `the ${teamNick(t.team)}`))}.`, 'sad');
        const big = f.biggestWins[0];
        if (big) say(second, `Biggest win of the preseason: the ${teamNick(big.winner)} over the ${teamNick(big.loser)}, ${big.score.replace('-', ' to ')}, in ${big.week}.`, 'excited', 'none', cardFor(s.id), 'graphic');
        const passer = f.statLeaders.passingYards?.[0];
        if (passer) say(second, `Top passer: ${passer.replace(/ \([A-Z0-9]+\) (\d+)$/, ' with $1 yards')}.`);
        say(third, `${pick(rand, ['Exhibition football. I will believe it when they do it in Week 1.', 'You can learn plenty from the preseason. Mostly who has depth.', 'Preseason records mean nothing. Ask anyone who went unbeaten last year.'])}${catchphrase(third)}`, 'smug', 'shrug');
        break;
      }
      case 'final_cuts': {
        const s = stories[0];
        if (!s) break;
        const f = s.facts;
        say(lead, `${anchors[lead].kind === 'insider' ? 'My sources tell me cut day is done.' : 'Cut day is done.'} Every team has set its roster for the regular season.`, 'serious', 'none', cardFor(s.id), 'graphic');
        const cut = f.releasedStillUnsigned;
        if (cut[0]) say(lead, `The biggest name released and still unsigned: ${spokenPos(cut[0].position)} ${cut[0].name}, a ${cut[0].overall} overall, let go by the ${teamNick(cut[0].releasedBy)}.`, 'serious', 'none', seg.cards.find(c => c.type === 'signing')?.id || '');
        if (cut.length > 1) say(lead, `Also on the market after being released: ${listText(cut.slice(1, 3).map(p => p.name))}.`);
        const fa = f.bestAvailableFreeAgents[0];
        if (fa && fa.name !== cut[0]?.name) say(second, `The best free agent left is ${spokenPos(fa.position)} ${fa.name} at ${fa.overall} overall. Somebody pick up the phone.`, 'excited', 'point');
        const rookie = f.topRookies[0];
        if (rookie) say(third, `${f.rookiesOnActiveRosters} rookies made an active roster, led by ${rookie.name} of the ${teamNick(rookie.team)} at ${rookie.overall} overall.`, 'happy');
        if (f.youngestRoster) say(second, `Youngest roster in the league: the ${teamNick(f.youngestRoster.team)}. Oldest: the ${teamNick(f.oldestRoster.team)}.${catchphrase(second)}`, 'smug');
        break;
      }
      case 'pregame_rant':
        say(lead, `Ladies and gentlemen, football is back, and I have not slept.`, 'excited', 'none', seg.cards[0]?.id || '', 'single');
        say(second, `${anchors[lead].short}, we do have a show to do.`, 'serious');
        say(lead, `This is the show! Everybody is undefeated, everybody has a plan, and I believe in every single one of you!`, 'excited', 'point', '', 'single');
        say(second, `And we're back to the news.`, 'smug');
        break;
      case 'kickoff_slate': {
        const s = stories[0];
        if (!s) break;
        const f = s.facts;
        const m = seg.cards.find(c => c.type === 'matchups');
        say(lead, `Here is the full ${f.week} slate.`, 'excited', 'none', cardFor(s.id), 'full_graphic');
        const top = f.gameOfTheWeek || f.spotlight;
        say(lead, `${f.gameOfTheWeek ? 'The Game of the Week' : 'Our Spotlight Game'}: the ${teamNick(top.away.team)}${top.away.overall ? `, ${top.away.overall} overall,` : ''} at the ${teamNick(top.home.team)}${top.home.overall ? `, ${top.home.overall} overall` : ''}.`, 'excited', 'none', m?.id || '', 'graphic');
        // Once the week has started, only games still to come get a pick.
        const open = seg.openGames && f.games.filter(g => seg.openGames.some(o => o.awayAbbr === g.away.abbr && o.homeAbbr === g.home.abbr));
        const picks = open?.length ? [[second, open[0]], [third, open[1] || open[0]]] : [[second, top], [third, f.games[1] || top]];
        for (const [who, g] of picks) {
          const choice = pick(rand, [g.away, g.home]);
          say(who, `${g === top && who === second ? 'In that one' : `The ${teamNick(g.away.team)} at the ${teamNick(g.home.team)}`}, I'm taking the ${teamNick(choice.team)}. Write it down.${catchphrase(who)}`, 'smug', 'point');
          const other = choice === g.away ? g.home : g.away;
          predictions.push({ persona: who, text: `${teamNick(choice.team)} win (${g.away.abbr} at ${g.home.abbr}, ${f.week})`, check: { kind: 'game', team: choice.abbr, opponent: other.abbr, week: 0, wins: 0 } });
        }
        say(lead, `Nothing settled yet. Kickoff is coming.`, 'happy');
        break;
      }
      case 'scoreboard': {
        const games = stories.slice().sort((a, b) => b.score - a.score);
        say(lead, pick(rand, ["Let's go around the league.", "Let's run through the board.", "Here's how it all shook out."]), 'neutral', 'none', firstCard('scoreboard'), 'full_graphic');
        // The host reads the board two games at a time; the analyst only
        // jumps in on upsets and blowouts.
        let reactions = 0;
        for (let i = 0; i < games.length; i += 2) {
          const pair = games.slice(i, i + 2);
          say(lead, pair.map(gameSentence).join(' '), 'neutral', 'none', '', 'full_graphic');
          const flagged = pair.find(g => g.facts.flags.includes('upset') || g.facts.flags.includes('blowout'));
          if (flagged && reactions < 3) {
            reactions++;
            const upset = flagged.facts.flags.includes('upset');
            say(second, upset ? pick(rand, [`Upset alert on that ${flagged.facts.winner} win. Nobody saw that coming.`, `The ${flagged.facts.winner}? Really? I did not have that one.`])
              : pick(rand, ['That one was over early. Ugly.', 'Somebody check on that defense.']), upset ? 'shocked' : 'laughing', upset ? 'none' : 'facepalm');
          }
        }
        break;
      }
      case 'game_of_week': {
        const g = stories[0];
        if (!g) break;
        const f = g.facts;
        say(lead, `${seg.title === 'The Title Game' ? 'The title game' : `Our ${seg.title}`}: the ${f.away.team} at the ${f.home.team}.`, 'excited', 'none', cardFor(g.id), 'graphic');
        const winAbbr = f.winner ? (f.home.score > f.away.score ? f.home.abbr : f.away.abbr) : null;
        const perfs = f.topPerformers.slice().sort((a, b) => (b.includes(`(${winAbbr})`) ? 1 : 0) - (a.includes(`(${winAbbr})`) ? 1 : 0));
        say(lead, f.winner ? `Final score: ${scoreText(f)}.${f.flags.includes('upset') ? ' And yes, that is an upset.' : ''}` : `It ended in a ${f.home.score}-${f.away.score} tie.`);
        if (perfs[0]) say(third, `Look at ${performer(perfs[0])}. That's the story of this game.`, 'smug', 'point');
        say(second, f.flags.includes('nail-biter') ? `This came down to who wanted it more in the fourth quarter.${catchphrase(second)}` : `It was won in the trenches, plain and simple.${catchphrase(second)}`, 'excited', 'desk_slam', '', 'single');
        if (perfs[1]) say(third, `And don't sleep on ${performer(perfs[1])}.`);
        say(lead, `A statement win for the ${f.winner || 'both teams'}. We'll see if it carries over.`);
        break;
      }
      case 'top_performers': {
        // Players of the week are the cards with no story behind them.
        for (const c of seg.cards.filter(c => c.type === 'player' && !c.storyId)) {
          const d = c.data;
          say(lead, `${titleCase(d.tag)}: ${d.name} of the ${nick(d.team)}. ${capitalize(spokenLine(d.line))}.`, 'excited', 'point', c.id, 'graphic');
        }
        for (const s of stories) {
          say(second, `${s.headline}${s.facts.seasonTotal ? `, now at ${s.facts.seasonTotal} on the season` : ''}.`, 'happy', 'none', cardFor(s.id), 'graphic');
        }
        if (!lines.length) say(lead, 'A quiet week for individual numbers. Somebody step up next week.');
        if (firstCard('leaders')) say(lead, 'Here are your weekly leaders.', 'neutral', 'none', firstCard('leaders'), 'full_graphic');
        break;
      }
      case 'standings': case 'playoff_race': {
        const tableCards = seg.cards.filter(c => c.type === 'standings' || c.type === 'playoff_picture');
        say(lead, seg.kind === 'playoff_race' ? `Let's look at the playoff picture.` : `Let's check the standings.`, 'neutral', 'none', tableCards[0]?.id || '', 'full_graphic');
        for (const s of stories) say(second, `${s.headline}${s.facts.record ? `, sitting at ${s.facts.record}` : ''}.`, s.type === 'streak' && /lose|winless/.test(s.headline) ? 'sad' : 'neutral', 'none', cardFor(s.id));
        if (tableCards[1]) say(lead, `And on the other side of the bracket.`, 'neutral', 'none', tableCards[1].id, 'full_graphic');
        say(second, `${pick(rand, ['It is still early, but the table is starting to tell a story.', 'Somebody on this board is due for regression.', 'Some of these teams are not as good as their record.'])}${catchphrase(second)}`, 'smug');
        break;
      }
      case 'transactions': case 'free_agency': {
        say(lead, `${pick(rand, ['Busy day on the wire.', 'The phones have been ringing.', 'Plenty of movement around the league.'])}${catchphrase(lead)}`, 'excited', 'none', '', 'single');
        for (const s of stories) {
          say(lead, transactionSentence(s), 'serious', 'none', cardFor(s.id), 'graphic');
          if (s.type === 'trade' || (s.facts.player?.overall || 0) >= 85) {
            say(second, pick(rand, ['I love this move. That is how you build a contender.', 'I hate it. They just got fleeced.', 'Bold. Very bold. We will find out soon if it was smart.']), pick(rand, ['excited', 'angry', 'smug']), pick(rand, ['desk_slam', 'shrug', 'point']));
          }
        }
        break;
      }
      case 'injuries': {
        if (!stories.length && seg.cards[0]) say(lead, `Here is the current injury report.`, 'serious', 'none', seg.cards[0].id, 'full_graphic');
        for (const s of stories) {
          const p = s.facts.player;
          say(lead, s.type === 'return'
            ? `Good news for the ${teamNick(s.facts.team)}: ${p.name} is back.`
            : `${p.name} of the ${teamNick(s.facts.team)} is ${s.facts.injuredReserve ? 'headed to injured reserve' : `out ${s.facts.weeksOut} week${s.facts.weeksOut === 1 ? '' : 's'}`}.`,
          s.type === 'return' ? 'happy' : 'serious', 'none', cardFor(s.id), 'graphic');
        }
        say(second, pick(rand, ['Tough break. Next man up.', 'Depth gets tested now.', 'That changes the outlook for that whole roster.']), 'sad');
        break;
      }
      case 'press_review': {
        for (const s of stories) {
          const f = s.facts;
          say(lead, `Over at ${f.outlet}${f.author ? `, ${f.author} writes` : ''}: "${f.title}".`, 'neutral', 'none', cardFor(s.id), 'graphic');
          const first = firstSentence(f.excerpt);
          if (first) say(lead, `The gist: ${first}`);
          say(second, pick(rand, ['Strong take. I am with them on that one.', 'Respectfully, I could not disagree more.', 'Required reading this week. Go check it out.']), pick(rand, ['smug', 'angry', 'happy']));
        }
        break;
      }
      case 'desk_report': {
        stories.forEach((s, i) => {
          say(lead, `${i === 0 ? (anchors[lead].kind === 'insider' ? 'My sources tell me: ' : 'Also making news: ') : 'And '}${s.headline}.`, s.facts.breaking ? 'excited' : 'serious', 'none', cardFor(s.id), 'graphic');
          const first = firstSentence(s.facts.details);
          if (first) say(lead, first);
          say(second, pick(rand, ['That is a big one.', 'I did not see that coming.', 'We will be watching that.']), s.facts.breaking ? 'shocked' : 'neutral', 'none', '', 'two_shot');
        });
        break;
      }
      case 'league_office': {
        for (const s of stories) {
          say(lead, `From the league office: ${s.facts.title}.`, 'serious', 'none', cardFor(s.id), 'graphic');
          const first = firstSentence(s.facts.body);
          if (first) say(second, first);
        }
        break;
      }
      case 'debate': {
        const s = stories[0];
        if (!s) break;
        // A crossover seats two a side, with the moderator last.
        const third = seg.cast.length > 3 ? seg.cast.at(-1) : seg.cast[2] || second;
        say(third, `Time for the Hot Take Hotline. Tonight: ${s.headline}.`, 'excited', 'none', cardFor(s.id), 'graphic');
        say(lead, `${pick(rand, ['This is a big deal and I will die on this hill.', 'I have seen this movie before, and I know how it ends.', 'Everybody is overreacting except me.'])}${catchphrase(lead)}`, 'angry', 'desk_slam', '', 'single');
        const num = firstFactNumber(s.facts);
        say(second, num ? `Hold on. The number that matters here is ${num}. Context, people.${catchphrase(second)}` : `The numbers tell a very different story.${catchphrase(second)}`, 'smug', 'point', '', 'single');
        say(lead, `The numbers didn't play the game!`, 'angry', 'arms_crossed', '', 'two_shot');
        if (seg.cast.length > 3) {
          say(seg.cast[2], `I never thought I'd say this, but ${anchors[lead].short} is right. Calmly.`, 'smug', 'none', '', 'single');
          say(seg.cast[3], `And for once, so is ${anchors[second].short}. I checked twice.`, 'serious', 'none', '', 'single');
        }
        // One cameo from the basement, if the rundown allows any.
        const gus = personas.anchors.find(a => a.kind === 'wildcard' && !seg.cast.includes(a.id));
        if (gus && rundown.cameos) say(gus.id, `Sorry, sorry. Is nobody going to ask who made the schedule?`, 'suspicious', 'lean_in', '', 'single');
        if (withPoll && rundown.type !== 'breaking') {
          say(third, `${anchors[lead].short} or ${anchors[second].short}? You decide. Vote in the poll on our Discord.`, 'laughing', 'point', '', 'wide');
          fanPoll = { question: `Hot Take Hotline: ${s.headline}. Who's right?`, answers: [lead, second].map(id => ({ text: `${anchors[id].short} is right`, persona: id })) };
          debates.push({ topic: s.headline, winner: '', loser: '', decidedBy: 'viewers' });
        } else {
          const winner = pick(rand, [lead, second]);
          say(third, `I'm giving this one to ${anchors[winner].short}. ${winner === lead ? 'The eye test wins tonight.' : 'The numbers win tonight.'}`, 'laughing', 'point', '', 'wide');
          debates.push({ topic: s.headline, winner, loser: winner === lead ? second : lead, decidedBy: 'host' });
        }
        relationships.push({ a: lead, b: second, change: 'heated', flashpoint: `They went at it over ${s.headline}.` });
        arc(s, lead, second);
        moods.push({ persona: lead, mood: 'fired up' }, { persona: second, mood: 'smug' });
        break;
      }
      case 'receipts': {
        if (!seg.receipts?.length) break;
        say(lead, `Time to check the receipts.`, 'smug', 'none', '', 'wide');
        seg.receipts.forEach((r, i) => {
          const who = anchors[r.persona] ? r.persona : lead;
          say(lead, `${anchors[who].short} said: ${r.text}.${r.result ? ` ${r.result}` : ''}`, 'neutral', 'none', seg.cards[i]?.id || '', 'graphic');
          if (r.status === 'right') say(who, pick(rand, ['Write it down. I told you.', 'Called it. Frame it.', 'Some of us just know football.']), 'smug', 'point', '', 'single');
          else say(who, pick(rand, ['I stand by the process.', 'That one was a coin flip and you know it.', 'Small sample size. Moving on.']), 'sad', 'shrug', '', 'single');
        });
        break;
      }
      case 'hot_takes': {
        if (!stories.length) break;
        const takers = seg.cast.slice(1).length ? seg.cast.slice(1) : [lead];
        say(lead, `Time for Hot Takes. Buy or sell. Let's go.`, 'excited', 'none', '', 'wide');
        stories.forEach((s, i) => {
          const taker = takers[i % takers.length];
          const answer = takers[(i + 1) % takers.length] === taker ? lead : takers[(i + 1) % takers.length];
          say(lead, `${s.headline}.`, 'neutral', 'none', cardFor(s.id), 'graphic');
          say(taker, pick(rand, ['This is for real, and everybody is sleeping on it.', 'Mark my words, this is just the beginning.', 'Enjoy it now, because it will not last.']), 'smug', 'point', '', 'single');
          const buy = rand() < 0.5;
          say(answer, buy ? pick(rand, [`Buy. I hate it, but I'm buying.`, `Buy. For once, we agree.`]) : pick(rand, [`Sell. Not even close.`, `Sell. Hard sell.`]), buy ? 'happy' : 'smug', buy ? 'thumbs_up' : 'arms_crossed', '', 'two_shot');
          if (!buy) say(taker, pick(rand, ['Bookmark this one.', 'We will see who is laughing in a month.', 'Agree to be wrong, then.']), 'smug', 'none', '', 'two_shot');
        });
        moods.push({ persona: takers[0], mood: 'feisty' });
        break;
      }
      case 'conspiracy_corner': {
        const s = stories[0];
        if (!s) break;
        say(lead, `Welcome back to Conspiracy Corner. I've been looking into something.`, 'suspicious', 'lean_in', cardFor(s.id), 'single');
        say(lead, `${s.headline}. ${pick(rand, ['The sim engine wanted this.', 'Check the schedule makers. Check them.', 'Someone rolled those dice twice.'])}${catchphrase(lead)}`, 'suspicious', 'point', '', 'graphic');
        say(second, pick(rand, ['Gus, it is a football game.', 'Thank you, Gus. I think.', 'We have talked about the red string, Gus.']), 'laughing', 'facepalm', '', 'two_shot');
        say(lead, pick(rand, ['Wake up, HFL.', 'Follow the red string.', 'Just asking questions.']), 'suspicious', 'none', '', 'single');
        // One running case per team, so the same team's weirdness piles up.
        const abbr = abbrOf(s.teams?.[0]);
        caseFile.push({ key: `case-${(abbr || 'the-sim').toLowerCase()}`, title: abbr ? `Something is off about the ${nick(abbr)}` : 'The sim is up to something', evidence: s.headline, status: 'growing', believer: '' });
        break;
      }
      case 'preview': case 'slate': {
        const m = seg.cards.find(c => c.type === 'matchups');
        if (!m) break;
        say(lead, context.nextWeek?.stillToPlay
          ? `Still to play this week, here are the games to watch.`
          : `Looking ahead to ${context.nextWeek?.label || 'next week'}, here are the matchups to watch.`, 'excited', 'none', m.id, 'full_graphic');
        m.data.games.slice(0, 3).forEach((g, i) => {
          const picker = i % 2 === 0 ? second : third;
          const choice = pick(rand, [g.away, g.home]);
          say(lead, `The ${g.away.nick || nick(g.away.abbr)} at the ${g.home.nick || nick(g.home.abbr)}.`);
          say(picker, `I'm taking the ${choice.nick || choice.abbr}. Write it down.`, 'smug', 'point');
          const other = choice === g.away ? g.home : g.away;
          predictions.push({ persona: picker, text: `${choice.nick || choice.abbr} win (${g.away.abbr} at ${g.home.abbr}, ${context.nextWeek?.label || 'next week'})`, check: { kind: 'game', team: choice.abbr, opponent: other.abbr, week: context.nextWeek?.week || 0, wins: 0 } });
        });
        break;
      }
      case 'power_rankings': case 'predictions': {
        const pr = seg.cards.find(c => c.type === 'power_rankings');
        const rows = pr?.data.rows || [];
        if (seg.kind === 'predictions') {
          // The rankings card stays up for reference; the countdown was its own segment.
          if (pr) say(lead, `Bold predictions time. Everybody gets one.`, 'excited', 'none', pr.id, 'full_graphic');
          for (const id of rundown.crossover ? seg.cast : seg.cast.slice(0, 4)) {
            const team = pick(rand, rows.length ? rows : [{ abbr: 'the champs' }]);
            const text = `The ${nick(team.abbr)} make a deep playoff run.`;
            say(id, `Bold prediction: ${text}${catchphrase(id)}`, 'excited', 'point');
            predictions.push({ persona: id, text });
          }
          break;
        }
        if (pr) say(lead, `Let's run the power rankings.`, 'neutral', 'none', pr.id, 'full_graphic');
        // Before a game is played every record is 0-0, which isn't worth saying.
        rows.slice(0, 5).reverse().forEach(r => say(lead, `Number ${r.rank}: the ${nick(r.abbr)}${r.rec && !/^0-0(-0)?$/.test(r.rec) ? `, at ${r.rec}` : ''}.`));
        if (rows[0]) say(second, `The ${nick(rows[0].abbr)} at the top? I have questions.`, 'angry', 'shrug');
        break;
      }
      case 'draft_desk': {
        for (const s of stories) {
          say(lead, `${s.headline}.`, 'excited', 'none', cardFor(s.id), 'graphic');
          if (s.facts.picks?.[0]) say(second, `Top pick: ${s.facts.picks[0]}. ${pick(rand, ['Grade: A.', 'Grade: B plus.', 'Grade: incomplete.'])}`, 'smug');
        }
        break;
      }
      case 'bracket': {
        say(lead, `Here is the road to ${net.championshipName}.`, 'excited', 'none', firstCard('bracket'), 'full_graphic');
        say(second, `Every game from here is win or go home.`, 'serious');
        break;
      }
      case 'season_review': {
        say(lead, `What a season it has been.`, 'happy', 'none', firstCard('leaders'), 'full_graphic');
        for (const s of stories) say(second, `${s.headline}.`, 'neutral', 'none', cardFor(s.id));
        say(third, `We will be talking about this one for a long time.`, 'happy');
        break;
      }
      case 'breaking': {
        const s = stories[0];
        if (!s) break;
        const bc = seg.cards.find(c => c.type === 'breaking');
        say(lead, `We interrupt this program with breaking news.`, 'serious', 'none', bc?.id || '', 'single');
        say(second, `${anchors[second].kind === 'insider' ? 'My sources tell me: ' : ''}${transactionSentence(s)}`, 'excited', 'none', seg.cards.find(c => c.storyId === s.id && c.type !== 'breaking')?.id || '', 'graphic');
        if (stories[1]) say(second, `Also developing: ${stories[1].headline}.`, 'serious');
        say(third, pick(rand, ['This changes everything.', 'I did not see that coming.', 'Big, big move.']), 'shocked', 'desk_slam', '', 'single');
        say(lead, `We'll have more on this story as it develops. ${net.tagline}`, 'serious', 'none', '', 'wide');
        arc(s);
        break;
      }
      case 'signoff': {
        const others = personas.anchors.filter(a => a.id !== lead).map(a => a.short);
        if (rundown.name === 'kickoff') say(lead, `We'll be back once ${rundown.asOf?.label || 'the week'} is in the books.`, 'happy');
        say(lead, `That's all for tonight. For ${listText(others)}, I'm ${anchors[lead].name}. ${net.tagline}`, 'happy', 'none', '', 'wide');
        break;
      }
      case 'game_recap': {
        const s = stories[0];
        if (!s) break;
        say(lead, `Around the league: ${s.headline}.`, 'excited', 'none', cardFor(s.id), 'graphic');
        const top = s.facts?.topPerformers || [];
        if (top[0]) say(second, `The standout: ${top[0]}.`, 'neutral');
        if (top[1]) say(third, `And don't forget ${top[1]}.`, 'neutral');
        say(lead, pick(rand, ['That one will be on the highlight reel.', 'One more for the standings.', 'The league keeps moving.']), 'happy');
        break;
      }
      case 'best_lines': case 'season_leaders': {
        const lc = firstCard('leaders');
        say(lead, seg.kind === 'season_leaders' ? `Let's check the league leaders.` : `The best individual stat lines from the games played.`, 'excited', 'none', lc, lc ? 'full_graphic' : 'auto');
        for (const s of stories.slice(0, 4)) say(second, `${s.headline}.`, 'neutral', 'none', cardFor(s.id), 'graphic');
        say(third, pick(rand, ['Numbers do not lie.', 'Somebody frame that stat line.', 'Put it on the fridge.']), 'smug');
        break;
      }
      case 'chat_check': {
        // The template can't judge what a viewer wrote, so it never reads a
        // message out; it names who is talking and reads the poll numbers.
        const quotes = seg.cards.filter(c => c.type === 'quote');
        const named = [...new Set(quotes.map(c => c.data.title).filter(t => t !== 'A VIEWER'))].slice(0, 3)
          .map(t => t.charAt(0) + t.slice(1).toLowerCase());
        if (quotes.length) say(lead, `Time for a Chat Check. The HFL Hub chat has been busy${named.length ? `: ${listText(named)} among them` : ''}.`, 'happy', 'none', quotes[0].id, 'graphic');
        const pc = seg.cards.find(c => c.type === 'headline');
        if (pc) say(second, `And the chat poll is in: ${pc.data.text.toLowerCase()}.`, 'excited', 'none', pc.id, 'graphic');
        say(lead, `Join the conversation in the chat on the HFL Hub.`, 'happy');
        break;
      }
      case 'ask_the_desk': {
        // Questions were approved on the Hub, so the template reads them, but
        // it can't answer one: it promises the desk will dig in.
        const qc = seg.cards.filter(x => x.type === 'quote');
        for (const [i, q] of (seg.questions || []).entries()) {
          say(lead, `A question from ${q.who}: ${q.text}`, 'happy', 'none', qc[i]?.id || '', qc[i] ? 'graphic' : 'auto');
          say(second, pick(rand, ['Great question. We are digging into that one.', 'Love it. The desk has thoughts, and we will get to them.', 'That is the debate. Stick around.']), 'smug');
        }
        say(lead, `Got a question for the desk? Send it with Ask the desk on the HFL Hub.`, 'happy');
        break;
      }
      // ── The Draft Lab (config/draftlab.json) ──
      case 'open_the_board': {
        const s = stories[0];
        say(lead, rundown.notes ? `On the board tonight: ${firstSentence(rundown.notes) || rundown.notes.slice(0, 200)}` : s ? `On the board tonight: ${s.headline}.` : 'Tonight we open the board.', 'happy', 'none', seg.cards[0]?.id || '');
        say(lead, 'Give us the pick you would spend and the first job you would give him.', 'serious');
        if (second !== lead) say(second, 'Before anyone falls in love, put a pick number next to it.', 'smug');
        break;
      }
      case 'split_card': {
        const lenses = { mara: 'I want to know if a coach can trust the assignment in week one.', dez: 'I want to know what the other side has to change because of him.', nora: 'I want the first three calls I would install for him.', gid: 'I want to know what it costs, and what is still on the board after.' };
        for (const id of seg.cast.filter(x => lenses[x])) say(id, lenses[id], 'serious');
        for (const s of stories.slice(0, 2)) say(lead, `For the record: ${s.headline}.`, 'neutral', 'none', cardFor(s.id));
        break;
      }
      case 'first_job':
        for (const s of stories.slice(0, 2)) say(second, `${s.headline}.`, 'neutral', 'none', cardFor(s.id));
        say(third, 'The first job tells you more than the pick number does.', 'serious');
        break;
      case 'open_the_file':
        say(lead, 'Time to open the file on an old call.', 'smug');
        if (second !== lead) say(second, 'I said it, and I will stand by what the league shows.', 'serious');
        break;
      case 'the_receipt':
        for (const id of seg.cast.filter(x => x !== 'ronnie')) {
          if (rundown.prospect) {
            say(id, `My card: ${rundown.prospect} is gone by the end of Round 2.`, 'serious', 'none', '', 'single');
            predictions.push({ persona: id, text: `${rundown.prospect} goes by the end of Round 2`, check: { kind: 'draft', player: rundown.prospect, round: 2 } });
            continue;
          }
          say(id, 'My card: I would wait a round, and I want to see the role before I move.', 'serious', 'none', '', 'single');
          predictions.push({ persona: id, text: 'Waits a round on tonight\'s board pick; wants to see the role first' });
        }
        if (seg.cast.includes('ronnie')) say('ronnie', 'Keep your card. I am keeping theirs.', 'smug');
        break;
      case 'on_the_clock': {
        const lp = rundown.live?.picks || [];
        say(lead, rundown.live?.final ? 'That is the draft. The last picks are in.' : 'We are live with the Draft Lab. The picks are coming in.', 'excited', 'none', seg.cards[0]?.id || '', 'graphic');
        lp.slice(-4).forEach((p, i) => say(lead, `Pick ${p.overall}: ${p.team} take ${p.player}${p.position ? `, ${p.position}` : ''}.`, 'neutral', 'none', seg.cards[i]?.id || ''));
        if (second !== lead) say(second, 'I want to see the first job before I love it.', 'serious');
        if (third !== second && third !== lead) say(third, 'Put a price on it and we will see.', 'smug');
        break;
      }
      case 'back_to_the_board':
        say(lead, rundown.live?.final ? 'Draft Night is coming once the draft is on the HFL Hub. Keep your card.' : 'Back to the board. We will be right here when the next run of picks comes in.', 'happy');
        break;
      case 'round_one': {
        const r1 = stories.find(s => s.type === 'draft_round');
        for (const line of (r1?.facts?.firstRound || []).slice(0, 5)) say(lead, `Pick ${line}.`, 'neutral', 'none', cardFor(r1.id));
        if (second !== lead) say(second, 'Every one of those picks is a job somebody has to win now.', 'serious');
        break;
      }
      case 'steals_and_reaches': {
        const g = stories.find(s => s.type === 'draft_grades');
        if (g) say(lead, `The Hub's grades are in: ${g.headline}.`, 'happy', 'none', cardFor(g.id), 'graphic');
        if (g?.facts?.valueSteals?.[0]) say(second, `Best value on the board, by the model: ${g.facts.valueSteals[0]}.`, 'smug');
        if (third !== second) say(third, 'A grade is the model talking. The roster gets the last word.', 'serious');
        break;
      }
      case 'the_receipts':
        for (const c of seg.calls || []) {
          say('ronnie', `${anchors[c.persona]?.short || c.persona} said ${c.text}.`, 'neutral');
          say(c.persona, c.status === 'right' ? 'I will take that receipt.' : c.status === 'wrong' ? 'That one is mine. I missed it.' : 'Call it a push.', c.status === 'right' ? 'smug' : 'serious', 'none', '', 'single');
        }
        say('ronnie', 'Keep your card. I am keeping theirs.', 'smug');
        break;
      case 'press_row':
        say(lead, 'Press Row: what would you pay for this pick on your own team? Tell us on the HFL Hub.', 'happy');
        say(lead, net.tagline, 'happy');
        break;
      default:
        // A commissioner's own segment reads their notes; anything else
        // just its stories (a live show's notes are instructions, not lines).
        say(lead, seg.kind === 'custom' && rundown.notes ? rundown.notes : `${seg.title}.`, 'serious');
        for (const s of stories) say(second, `${s.headline}.`, 'neutral', 'none', cardFor(s.id));
    }
    if (!lines.length) say(lead, `${seg.title}. More on this next time.`);
    segments.push({ id: seg.id, lines });
  }

  const top = rundown.storyIds.map(id => storiesById[id]).filter(Boolean).sort((a, b) => b.score - a.score);
  if (top[0] && !storylines.length) arc(top[0]);
  return {
    title: rundown.title,
    summary: top.slice(0, 2).map(s => s.headline).join('. ') + (top.length ? '.' : `${rundown.title}.`),
    tickerItems: top.slice(0, 8).map(s => s.headline.toUpperCase()),
    segments,
    fanPoll: fanPoll || { question: '', answers: [] },
    memoryUpdates: { storylines, predictions, moods, relationships, arguments: debates, caseFile },
  };
}

// ─── Phrasing helpers ──────────────────────────────────────────────────────
function scoreText(f) {
  const [w, l] = f.home.score >= f.away.score ? [f.home, f.away] : [f.away, f.home];
  return `${teamNick(w.team)} ${w.score}, ${teamNick(l.team)} ${l.score}`;
}

function gameSentence(s) {
  const f = s.facts;
  if (!f.winner) return `The ${teamNick(f.away.team)} and ${teamNick(f.home.team)} played to a ${f.home.score}-${f.away.score} tie.`;
  const [w, l] = f.home.score > f.away.score ? [f.home, f.away] : [f.away, f.home];
  const verb = f.flags.includes('upset') ? 'stunned' : f.flags.includes('shutout') ? 'shut out' : f.flags.includes('blowout') ? 'blew out'
    : f.margin <= 3 ? 'edged' : f.margin >= 17 ? 'rolled past' : 'beat';
  return `The ${teamNick(w.team)} ${verb} the ${teamNick(l.team)}, ${w.score} to ${l.score}.`;
}

function transactionSentence(s) {
  const f = s.facts;
  const p = f.player;
  switch (s.type) {
    case 'trade': {
      const recv = Object.entries(f).filter(([k]) => k.endsWith(' receive'));
      const parts = recv.filter(([, list]) => list.length).map(([k, list]) => `the ${k.replace(' receive', '')} get ${listText(list.map(x => x.replace(/ \(.*\)$/, '')))}`);
      return `Trade alert: ${listText(f.teams.map(teamNick))} have made a deal. ${capitalize(parts.join(', and '))}.`;
    }
    case 'signing': return `The ${teamNick(f.team)} have signed ${p.position} ${p.name}, a ${p.overall} overall${p.devTrait !== 'Normal' ? ` ${p.devTrait}` : ''}${f.years ? ` on a ${f.years}-year deal${f.contractTotal ? ` worth ${spokenMoney(f.contractTotal)}` : ''}` : ''}.`;
    case 'release': return `The ${teamNick(f.team)} have released ${p.position} ${p.name}, a ${p.overall} overall.`;
    case 'extension': return `The ${teamNick(f.team)} have locked up ${p.position} ${p.name}${f.years ? ` for ${f.years} more years` : ''}${f.contractTotal ? `, ${spokenMoney(f.contractTotal)} in total` : ''}.`;
    case 'retirement': return `${p.name} is hanging it up. The ${p.position} retires from the ${teamNick(f.team)}${f.yearsPro ? ` after ${f.yearsPro} seasons` : ''}.`;
    case 'departure': return `${p.name} is no longer on the ${teamNick(f.team)} roster.`;
    case 'dev_change': return `${p.name} of the ${teamNick(f.team)} has gone from ${f.from} to ${f.to}.`;
    case 'rating_change': return `${p.name} of the ${teamNick(f.team)} moves from ${f.from} to ${f.to} overall.`;
    case 'owner_change': return `${s.headline}. The ${teamNick(f.team)} have new leadership.`;
    case 'roster_rebuild': return `The rosters have been rebuilt: ${f.playersMoved} players are on new teams.${f.headliners?.length ? ` The biggest names: ${listText(f.headliners.slice(0, 3).map(x => x.replace(/ \(.*?\)/, '')))}.` : ''}`;
    case 'injury': return `${p.name} of the ${teamNick(f.team)} is ${f.injuredReserve ? 'headed to injured reserve' : `out ${f.weeksOut} weeks`}.`;
    default: return `${s.headline}.`;
  }
}

const teamNick = full => String(full || '').split(' ').pop();
const listText = arr => (arr.length <= 1 ? arr.join('') : `${arr.slice(0, -1).join(', ')} and ${arr[arr.length - 1]}`);
const capitalize = s => s.charAt(0).toUpperCase() + s.slice(1);
const titleCase = s => String(s).toLowerCase().replace(/\b\w/g, c => c.toUpperCase());
// Position codes as an anchor would say them (writers are told never to read codes aloud).
const POS_WORDS = {
  QB: 'quarterback', HB: 'running back', FB: 'fullback', WR: 'wide receiver', TE: 'tight end',
  LT: 'left tackle', LG: 'left guard', C: 'center', RG: 'right guard', RT: 'right tackle',
  LEDG: 'edge rusher', REDG: 'edge rusher', LEDGE: 'edge rusher', REDGE: 'edge rusher', LE: 'defensive end', RE: 'defensive end',
  DT: 'defensive tackle', MIKE: 'linebacker', WILL: 'linebacker', SAM: 'linebacker', MLB: 'linebacker', LOLB: 'linebacker', ROLB: 'linebacker',
  CB: 'cornerback', FS: 'safety', SS: 'safety', K: 'kicker', P: 'punter', LS: 'long snapper',
};
const spokenPos = code => POS_WORDS[String(code || '').toUpperCase()] || String(code || '').toLowerCase();
const firstSentence = s => (String(s || '').match(/[^.!?]+[.!?]/) || [''])[0].trim().slice(0, 220);
const spokenMoney = m => String(m).replace(/^\$([\d.]+)M$/, '$1 million dollars').replace(/^\$([\d.]+)K$/, '$1 thousand dollars');

function spokenLine(line) {
  return String(line || '')
    .replace(/(\d+)\/(\d+)/, '$1 of $2')
    .replace(/\byds\b/g, 'yards').replace(/\bcar\b/g, 'carries').replace(/\brec\b/g, 'catches')
    .replace(/\btkl\b/g, 'tackles').replace(/\bFF\b/g, 'forced fumbles')
    .replace(/(\d+) TD\b/g, (m, n) => `${n} touchdown${n === '1' ? '' : 's'}`)
    .replace(/(\d+) INT\b/g, (m, n) => `${n} interception${n === '1' ? '' : 's'}`);
}

// "Josh Allen (BUF): 24/31, 308 yds, 5 TD, 1 INT" → "Josh Allen: 24 of 31, 308 yards, 5 touchdowns, 1 interception"
function performer(str) {
  const m = String(str).match(/^(.*) \(([A-Z0-9]+)\): (.*)$/);
  return m ? `${m[1]}: ${spokenLine(m[3])}` : spokenLine(str);
}

function firstFactNumber(facts) {
  const s = JSON.stringify(facts || {});
  const m = s.match(/\b(\d{2,4})\b/);
  return m ? m[1] : null;
}

module.exports = { writeTemplateScript, gameSentence, transactionSentence, spokenLine };
