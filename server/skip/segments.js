// The skippable parts of a recording: [{ type: 'ad' | 'pregame' | 'halftime', startMs, endMs }],
// in milliseconds from the start of the file.

/** Comskip's EDL ("start end action", seconds) as ad segments. */
function parseEdl(text) {
  const out = [];
  for (const line of String(text).split('\n')) {
    const [a, b] = line.trim().split(/\s+/).map(Number);
    if (Number.isFinite(a) && Number.isFinite(b) && b > a) out.push({ type: 'ad', startMs: Math.round(a * 1000), endMs: Math.round(b * 1000) });
  }
  return out;
}

const MIN_AD_MS = 15000;

/** Sport breaks win where they overlap ads: the ad is cut back to what lies outside them. */
function merge(breaks, ads) {
  let rest = ads;
  for (const b of breaks) {
    rest = rest.flatMap((a) => {
      if (a.endMs <= b.startMs || a.startMs >= b.endMs) return [a];
      return [{ ...a, endMs: b.startMs }, { ...a, startMs: b.endMs }];
    });
  }
  return [...breaks, ...rest.filter((a) => a.endMs - a.startMs >= MIN_AD_MS)].sort((x, y) => x.startMs - y.startMs);
}

module.exports = { parseEdl, merge };
