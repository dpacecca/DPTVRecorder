const test = require('node:test');
const assert = require('node:assert');
const { parseEdl, merge } = require('../server/skip/segments');
const { findEvent, playsOf, breaksFrom } = require('../server/skip/espn');
const { analyzeFrames, breaksFromPresence, W, H, SAMPLE_S } = require('../server/skip/scoreboard');

const MIN = 60000;

test('Comskip EDL becomes ad segments', () => {
  assert.deepStrictEqual(parseEdl('12.5\t92.00\t0\n\nbad line\n'), [{ type: 'ad', startMs: 12500, endMs: 92000 }]);
});

test('sport breaks win over ads that overlap them', () => {
  const out = merge(
    [{ type: 'halftime', startMs: 100000, endMs: 200000 }],
    [{ type: 'ad', startMs: 50000, endMs: 110000 }, { type: 'ad', startMs: 120000, endMs: 150000 }, { type: 'ad', startMs: 195000, endMs: 300000 }],
  );
  assert.deepStrictEqual(out.map((s) => [s.type, s.startMs, s.endMs]), [
    ['ad', 50000, 100000], ['halftime', 100000, 200000], ['ad', 200000, 300000],
  ]);
});

test('the fixture both teams are named in, at the time of the recording', () => {
  const event = (date, ...names) => ({ date, competitions: [{ competitors: names.map((displayName) => ({ team: { displayName } })) }] });
  const events = [event('2025-12-20T12:30Z', 'Newcastle United', 'Chelsea'), event('2025-12-20T12:30Z', 'Arsenal', 'Everton')];
  const at = Date.parse('2025-12-20T12:15Z');
  assert.strictEqual(findEvent(events, 'EPL: Newcastle United v Chelsea', at, at + 150 * MIN), events[0]);
  assert.strictEqual(findEvent(events, 'Chelsea TV', at, at + 150 * MIN), null);
  assert.strictEqual(findEvent(events, 'Newcastle United v Chelsea', at + 86400000, at + 90000000), null);
});

test('pre-game and half time from play clock times', () => {
  const start = Date.parse('2025-12-20T12:15:00Z');
  const play = (min, period) => ({ wallclock: new Date(start + min * MIN).toISOString(), period: { number: period } });
  const plays = playsOf({ keyEvents: [play(16, 1), play(65, 1), play(81, 2), play(134, 2)] });
  assert.deepStrictEqual(breaksFrom(plays, start), [
    { type: 'pregame', startMs: 0, endMs: 15.5 * MIN },
    { type: 'halftime', startMs: 66.5 * MIN, endMs: 80.75 * MIN },
  ]);
  // A quarter break is not half time.
  assert.strictEqual(breaksFrom(playsOf({ plays: [play(1, 1), play(30, 1), play(33, 2), play(60, 2)] }), start).length, 0);
});

// Noisy "crowd and pitch" frames, with a fixed scoreboard drawn on those where play is on.
function frame(n, scoreboard) {
  const f = Buffer.alloc(W * H);
  let seed = n * 7919 + 1;
  for (let y = 0; y < H; y += 6) {
    for (let x = 0; x < W; x += 6) {
      seed = (seed * 48271) % 2147483647;
      for (let j = y; j < Math.min(y + 6, H); j++) f.fill(60 + (seed % 80), j * W + x, j * W + Math.min(x + 6, W));
    }
  }
  if (scoreboard) {
    for (let y = 8; y < 24; y++) for (let x = 12; x < 112; x++) f[y * W + x] = (x % 8 < 4) === (y % 8 < 4) ? 250 : 5;
  }
  return f;
}

test('the scoreboard marks where play is', () => {
  const per = 60 / SAMPLE_S; // samples a minute
  // 10 min pre-game, 40 min half, 12 min break, 40 min half, 5 min after.
  const plan = [[10, false], [40, true], [12, false], [40, true], [5, false]];
  const frames = plan.flatMap(([min, on]) => Array(min * per).fill(on)).map((on, i) => frame(i, on));
  assert.deepStrictEqual(analyzeFrames(frames), [
    { type: 'pregame', startMs: 0, endMs: 9 * MIN },
    { type: 'halftime', startMs: 50 * MIN + 50000, endMs: 62 * MIN - 45000 },
  ]);
});

test('no halves, no breaks', () => {
  assert.strictEqual(breaksFromPresence(Array(700).fill(true)), null);
  assert.strictEqual(breaksFromPresence(Array(700).fill(false)), null);
});

test('rugby and NRL titles are recognised as games', () => {
  process.env.DB_PATH = require('path').join(require('os').tmpdir(), `skip-test-${process.pid}.db`);
  const { looksLikeSport, noClockTimes } = require('../server/skip/analyzer');
  for (const title of ['Broncos – Storm Fox League', 'NRL: Broncos v Storm', 'Super Rugby Pacific', 'State of Origin']) {
    assert.ok(looksLikeSport(title), title);
  }
  assert.ok(noClockTimes('NRL: Broncos v Storm'));
  assert.ok(!looksLikeSport('Evening News'));
});

test('an NRL broadcast: a channel logo throughout, and the scoreboard hidden for replays', () => {
  const per = 60 / SAMPLE_S;
  // Pre-game, 40 min half with a 2 min replay/ad hole, 12 min break, 40 min half.
  const plan = [[8, false], [18, true], [2, false], [20, true], [12, false], [40, true], [4, false]];
  const frames = plan.flatMap(([min, on]) => Array(min * per).fill(on)).map((on, i) => {
    const f = frame(i, on);
    for (let y = 8; y < 20; y++) for (let x = 280; x < 310; x++) f[y * W + x] = (x + y) % 6 < 3 ? 240 : 10;
    return f;
  });
  assert.deepStrictEqual(analyzeFrames(frames), [
    { type: 'pregame', startMs: 0, endMs: 7 * MIN },
    { type: 'halftime', startMs: 48 * MIN + 50000, endMs: 60 * MIN - 45000 },
  ]);
});
