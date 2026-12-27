// Commercial breaks with Comskip (https://github.com/erikkaashoek/Comskip), built into the image.

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const { parseEdl } = require('./segments');

const BINARY = process.env.COMSKIP_PATH || 'comskip';
const INI = process.env.COMSKIP_INI || path.join(__dirname, 'comskip.ini');
const TIMEOUT_MS = 3 * 3600000;

/** The ad segments in [file]; throws when Comskip is missing or fails. */
async function findAds(file, onChild) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'comskip-'));
  try {
    await new Promise((resolve, reject) => {
      const proc = spawn('nice', ['-n', '15', BINARY, `--ini=${INI}`, `--output=${dir}`, '--output-filename=out', file], {
        stdio: ['ignore', 'ignore', 'pipe'],
      });
      onChild?.(proc);
      let err = '';
      proc.stderr.on('data', (c) => { err = (err + c).slice(-500); });
      const timer = setTimeout(() => proc.kill('SIGKILL'), TIMEOUT_MS);
      proc.on('error', (e) => { clearTimeout(timer); reject(e); });
      proc.on('close', (code) => {
        clearTimeout(timer);
        // 0: commercials found. 1: none found. Anything else is a failure.
        if (code === 0 || code === 1) resolve();
        else reject(new Error(code === 127 ? 'Comskip is not installed' : `Comskip failed (${code}): ${err.trim()}`));
      });
    });
    const edl = path.join(dir, 'out.edl');
    return fs.existsSync(edl) ? parseEdl(fs.readFileSync(edl, 'utf8')) : [];
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

module.exports = { findAds };
