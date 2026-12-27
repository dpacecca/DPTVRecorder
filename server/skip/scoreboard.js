// Pre-game and half time from the picture, for sports ESPN has no clock times for (rugby, NRL, AFL…):
// the on-screen scoreboard is there during play and gone in the studio. One small grey frame is taken
// every few seconds; a scoreboard is a patch near the top or bottom whose outlines stay put across many
// of them, and whose coming and going looks like a match - two long stretches with a long gap between.

const { spawn } = require('child_process');

const W = 320;
const H = 180;
const SAMPLE_S = 10;
const EDGE = 40;                 // brightness step that counts as an outline
const CELL_W = 20;
const CELL_H = 12;
const BANDS = [[0, 48], [132, H]]; // rows scoreboards live in

const FILL_GAP_S = 5 * 60;       // replays and stoppages that hide the scoreboard
const MIN_HALF_S = 25 * 60;
const MIN_BREAK_S = 7 * 60;
const MAX_BREAK_S = 35 * 60;

function edgesOf(frame) {
  const e = new Uint8Array(W * H);
  for (let y = 0; y < H - 1; y++) {
    for (let x = 0; x < W - 1; x++) {
      const i = y * W + x;
      if (Math.abs(frame[i] - frame[i + 1]) > EDGE || Math.abs(frame[i] - frame[i + W]) > EDGE) e[i] = 1;
    }
  }
  return e;
}

/** Patches of neighbouring cells holding outlines seen in many, but not all, of the samples. */
function candidates(edges) {
  const n = edges.length;
  const count = new Uint32Array(W * H);
  for (const e of edges) for (let i = 0; i < e.length; i++) count[i] += e[i];
  const cells = new Map();
  for (const [top, bottom] of BANDS) {
    for (let y = top; y < bottom; y++) {
      for (let x = 0; x < W; x++) {
        const f = count[y * W + x] / n;
        if (f < 0.35 || f > 0.97) continue;
        const key = `${Math.floor(x / CELL_W)},${Math.floor(y / CELL_H)}`;
        if (!cells.has(key)) cells.set(key, []);
        cells.get(key).push(y * W + x);
      }
    }
  }
  for (const [key, px] of cells) if (px.length < 8) cells.delete(key);
  const out = [];
  while (cells.size) {
    const stack = [cells.keys().next().value];
    let pixels = cells.get(stack[0]);
    cells.delete(stack[0]);
    while (stack.length) {
      const [cx, cy] = stack.pop().split(',').map(Number);
      for (const next of [`${cx + 1},${cy}`, `${cx - 1},${cy}`, `${cx},${cy + 1}`, `${cx},${cy - 1}`]) {
        if (!cells.has(next)) continue;
        pixels = pixels.concat(cells.get(next));
        cells.delete(next);
        stack.push(next);
      }
    }
    if (pixels.length >= 30) out.push(pixels);
  }
  return out.sort((a, b) => b.length - a.length).slice(0, 8);
}

/** [first, last] sample stretches where [on] holds, gaps up to FILL_GAP_S filled. */
function blocksOf(on) {
  const blocks = [];
  on.forEach((v, i) => {
    if (!v) return;
    const b = blocks[blocks.length - 1];
    if (b && (i - b[1] - 1) * SAMPLE_S <= FILL_GAP_S) b[1] = i;
    else blocks.push([i, i]);
  });
  return blocks;
}

/** Skippable segments from per-sample "scoreboard shown" flags, or null when it doesn't look like a match. */
function breaksFromPresence(on) {
  const halves = blocksOf(on).filter(([a, b]) => (b - a + 1) * SAMPLE_S >= MIN_HALF_S);
  if (halves.length < 2) return null;
  const [first, second] = halves;
  const gap = (second[0] - first[1]) * SAMPLE_S;
  if (gap < MIN_BREAK_S || gap > MAX_BREAK_S) return null;
  const out = [];
  const add = (type, from, to) => { if (to - from >= 120) out.push({ type, startMs: from * 1000, endMs: to * 1000 }); };
  // The scoreboard comes up a little after play starts and goes a little before or after it stops.
  add('pregame', 0, first[0] * SAMPLE_S - 60);
  add('halftime', first[1] * SAMPLE_S + 60, second[0] * SAMPLE_S - 45);
  return out;
}

/** The scoreboard detection over a list of grey W×H frames taken SAMPLE_S apart. */
function analyzeFrames(frames) {
  const edges = frames.map(edgesOf);
  for (const pixels of candidates(edges)) {
    const on = edges.map((e) => pixels.reduce((s, i) => s + e[i], 0) / pixels.length > 0.6);
    const found = breaksFromPresence(on);
    if (found) return found;
  }
  return null;
}

function readFrames(file, onChild) {
  return new Promise((resolve, reject) => {
    const proc = spawn('nice', ['-n', '15', 'ffmpeg', '-v', 'error', '-skip_frame', 'nokey', '-i', file, '-an', '-sn',
      '-vf', `fps=1/${SAMPLE_S},scale=${W}:${H},format=gray`, '-f', 'rawvideo', 'pipe:1'], { stdio: ['ignore', 'pipe', 'pipe'] });
    onChild?.(proc);
    const chunks = [];
    let err = '';
    proc.stdout.on('data', (c) => chunks.push(c));
    proc.stderr.on('data', (c) => { err = (err + c).slice(-500); });
    proc.on('error', reject);
    proc.on('close', (code) => {
      const data = Buffer.concat(chunks);
      if (code !== 0 && !data.length) return reject(new Error(`ffmpeg could not read the file: ${err.trim()}`));
      const frames = [];
      for (let o = 0; o + W * H <= data.length; o += W * H) frames.push(data.subarray(o, o + W * H));
      resolve(frames);
    });
  });
}

async function scoreboardBreaks(file, onChild) {
  return analyzeFrames(await readFrames(file, onChild));
}

module.exports = { scoreboardBreaks, analyzeFrames, breaksFromPresence, W, H, SAMPLE_S };
