// Pre-game and half time from ESPN's play-by-play, whose plays carry the real clock time they happened
// at (soccer, American football, basketball, ice hockey - not rugby, NRL or AFL). The recording knows
// the clock time its file starts at, so the two line up without looking at the picture.

const BASE = 'https://site.api.espn.com/apis/site/v2/sports';
const LEAGUES = [
  'soccer/all', 'football/nfl', 'football/college-football', 'basketball/nba', 'basketball/wnba', 'hockey/nhl',
];

// A broadcast reaches the file some seconds after it happened (provider delay, HLS segments). A skip
// that ENDS at a play's clock time therefore lands before it in the file, which is the safe side; a
// skip that STARTS at one (half time) has to wait this long so the end of the half isn't cut off.
const DELAY_ALLOWANCE_MS = 90000;
const LEAD_PREGAME_MS = 30000;
const LEAD_RESTART_MS = 15000;
const MIN_BREAK_GAP_MS = 7 * 60000; // longer than any quarter break, shorter than any half time
const MIN_SEGMENT_MS = 2 * 60000;

const normalize = (s) => ` ${String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()} `;

function teamNamed(text, team) {
  return [team.displayName, team.shortDisplayName, team.name, team.location]
    .filter((n) => n && n.length >= 4)
    .some((n) => text.includes(normalize(n)));
}

/** The event both of whose teams [text] names and that was on while the recording ran. */
function findEvent(events, text, fromMs, toMs) {
  const hay = normalize(text);
  return (events || []).find((e) => {
    const at = Date.parse(e.date);
    if (!(at >= fromMs - 3 * 3600000 && at <= toMs)) return false;
    const teams = (e.competitions?.[0]?.competitors || []).map((c) => c.team).filter(Boolean);
    return teams.length === 2 && teams.every((t) => teamNamed(hay, t));
  }) || null;
}

/** Every play with a clock time and a period, from whichever lists this sport's summary uses. */
function playsOf(summary) {
  const drives = [...(summary.drives?.previous || []), summary.drives?.current].filter(Boolean);
  return [
    ...(summary.keyEvents || []),
    ...(summary.commentary || []).map((c) => c.play || c),
    ...(summary.plays || []),
    ...drives.flatMap((d) => d.plays || []),
  ]
    .map((p) => ({ at: Date.parse(p.wallclock), period: Number(p.period?.number) }))
    .filter((p) => Number.isFinite(p.at) && p.period > 0)
    .sort((a, b) => a.at - b.at);
}

/** Skippable segments from those plays, for a file starting at clock time [mediaStartMs]. */
function breaksFrom(plays, mediaStartMs, extraMarginMs = 0) {
  const out = [];
  const add = (type, from, to) => {
    const startMs = Math.max(0, from - mediaStartMs);
    const endMs = to - mediaStartMs - extraMarginMs;
    if (endMs - startMs >= MIN_SEGMENT_MS) out.push({ type, startMs, endMs });
  };
  const periods = new Map();
  for (const p of plays) {
    const span = periods.get(p.period);
    if (!span) periods.set(p.period, { first: p.at, last: p.at });
    else span.last = p.at;
  }
  const first = periods.get(1);
  if (first) add('pregame', mediaStartMs, first.first - LEAD_PREGAME_MS);
  for (const [n, span] of periods) {
    const next = periods.get(n + 1);
    if (next && next.first - span.last >= MIN_BREAK_GAP_MS) {
      add('halftime', span.last + DELAY_ALLOWANCE_MS + extraMarginMs, next.first - LEAD_RESTART_MS);
    }
  }
  return out;
}

async function getJson(url) {
  const res = await fetch(url, { signal: AbortSignal.timeout(20000) });
  if (!res.ok) throw new Error(`ESPN answered ${res.status}`);
  return res.json();
}

const day = (ms) => new Date(ms).toISOString().slice(0, 10).replace(/-/g, '');

/** The breaks for this recording, or null when ESPN has no such game or no clock times for it. */
async function espnBreaks({ text, mediaStartMs, mediaEndMs, extraMarginMs }, fetchJson = getJson) {
  // ESPN files an evening game in the Americas under the day before its UTC date.
  const days = [...new Set([day(mediaStartMs), day(mediaStartMs - 86400000)])];
  for (const league of LEAGUES) {
    for (const date of days) {
      let board;
      try {
        board = await fetchJson(`${BASE}/${league}/scoreboard?dates=${date}&limit=900`);
      } catch (err) {
        console.warn(`[skip] ${league} scoreboard: ${err.message}`);
        continue;
      }
      const event = findEvent(board.events, text, mediaStartMs, mediaEndMs);
      if (!event) continue;
      const summary = await fetchJson(`${BASE}/${league}/summary?event=${encodeURIComponent(event.id)}`);
      const plays = playsOf(summary);
      return plays.length ? breaksFrom(plays, mediaStartMs, extraMarginMs) : null;
    }
  }
  return null;
}

module.exports = { espnBreaks, findEvent, playsOf, breaksFrom };
