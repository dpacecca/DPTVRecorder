// Finds the skippable parts of finished recordings, one recording at a time, at low priority.

const fs = require('fs');
const path = require('path');
const { db, getSetting } = require('../db');
const { findAds } = require('./comskip');
const { espnBreaks } = require('./espn');
const { scoreboardBreaks } = require('./scoreboard');
const { merge } = require('./segments');

const BASE = process.env.RECORDINGS_PATH || '/recordings';
const queue = [];
let running = null; // { id, child }

const enabled = (userId) => process.env.SKIP_DETECTION !== 'off' && getSetting(userId, 'detect_breaks', '1') === '1';
const rowById = (id) => db.prepare('SELECT * FROM recordings WHERE id = ?').get(id);
const setStatus = (id, status, segments = null, error = null) =>
  db.prepare('UPDATE recordings SET skip_status = ?, skip_segments = ?, skip_error = ? WHERE id = ?')
    .run(status, segments && JSON.stringify(segments), error, id);

/** Worth the scoreboard pass: a title or channel that reads like a game. */
function looksLikeSport(text) {
  // DPTVPlayer's Sport section titles a game "Broncos – Storm".
  return /\s(v|vs\.?|@|x|–)\s|\b(rugby|nrlw?|afl|football|soccer|league|cup|test match|state of origin|six nations)\b/i.test(text);
}

/** Sports ESPN has no clock times for: straight to the picture. */
const noClockTimes = (text) => /\b(rugby|nrlw?|afl|state of origin)\b/i.test(text);

function enqueue(id) {
  if (running?.id === id || queue.includes(id)) return;
  setStatus(id, 'pending');
  queue.push(id);
  next();
}

/** A recording that just finished: analysed unless its user turned that off. */
function onCompleted(id) {
  const row = rowById(id);
  if (row && row.status === 'completed' && enabled(row.user_id)) enqueue(id);
}

async function next() {
  if (running || !queue.length) return;
  const id = queue.shift();
  running = { id, child: null };
  try {
    await analyze(id);
  } catch (err) {
    console.warn(`[skip] #${id} failed: ${err.message}`);
    setStatus(id, 'failed', null, err.message);
  }
  running = null;
  next();
}

async function analyze(id) {
  const row = rowById(id);
  if (!row || row.status !== 'completed' || !row.filename) return;
  const file = path.join(BASE, String(row.user_id), row.filename);
  if (!fs.existsSync(file)) return setStatus(id, 'failed', null, 'The file is gone.');
  setStatus(id, 'processing');
  const track = (child) => { running.child = child; };
  const errors = [];

  const text = `${row.program_title} ${row.channel_name || ''}`;
  const mediaStartMs = row.media_start || row.rec_start;
  let breaks = null;
  try {
    breaks = noClockTimes(text) ? null : await espnBreaks({
      text,
      mediaStartMs,
      mediaEndMs: Math.max(row.program_stop, mediaStartMs),
      // A reconnect leaves a gap in the file, so later clock times sit a little earlier in it.
      extraMarginMs: /reconnect/i.test(row.error || '') ? 60000 : 0,
    });
  } catch (err) {
    errors.push(`sport data: ${err.message}`);
  }
  if (breaks === null && looksLikeSport(text)) {
    try {
      breaks = await scoreboardBreaks(file, track);
    } catch (err) {
      errors.push(`scoreboard: ${err.message}`);
    }
  }
  let ads = [];
  try {
    ads = await findAds(file, track);
  } catch (err) {
    errors.push(`ads: ${err.message}`);
  }

  if (!rowById(id)) return; // deleted meanwhile
  const segments = merge(breaks || [], ads);
  const failed = errors.length && !segments.length;
  setStatus(id, failed ? 'failed' : 'done', segments, errors.join('; ') || null);
  console.log(`[skip] #${id} ${segments.length} skippable part(s)${errors.length ? ` (${errors.join('; ')})` : ''}`);
}

/** Stops work on a recording that is being deleted. */
function forget(id) {
  const i = queue.indexOf(id);
  if (i >= 0) queue.splice(i, 1);
  if (running?.id === id) running.child?.kill('SIGKILL');
}

/** What the API answers. A finished recording never looked at (made before this existed) is queued. */
function segmentsFor(row) {
  if (row.status === 'completed' && !row.skip_status && enabled(row.user_id)) {
    enqueue(row.id);
    row = rowById(row.id);
  }
  return {
    status: row.skip_status || 'none',
    segments: row.skip_segments ? JSON.parse(row.skip_segments) : [],
    error: row.skip_error || null,
  };
}

/** Picks up what a restart interrupted. */
function init() {
  for (const { id } of db.prepare(`SELECT id FROM recordings WHERE skip_status IN ('pending', 'processing')`).all()) enqueue(id);
}

module.exports = { init, enqueue, onCompleted, forget, segmentsFor, looksLikeSport, noClockTimes };
