// npm run timing [N]: how long each stage of the last N commands took (all of them by default). Reads ~/Library/Logs/jarvis-timing.log.
const fs = require('fs');
const { TIMING_LOG, summarise } = require('../measure');

const lines = fs.existsSync(TIMING_LOG) ? fs.readFileSync(TIMING_LOG, 'utf8').split('\n').filter(Boolean) : [];
const entries = lines.slice(-(Number(process.argv[2]) || lines.length)).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
console.log(entries.length ? summarise(entries) : `Nothing timed yet: talk to Jarvis a few times, then run this again (${TIMING_LOG}).`);
