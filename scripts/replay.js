// npm run replay: every saved recording goes through speech-to-text and the brain again, and both are scored.
// Tools are fake (they answer "Done." and do nothing), so no app is touched and no message is sent. It uses your Groq key,
// one speech request and one to three model requests per recording. Offline speech is not used here (it lives in the app).
const fs = require('fs');
const path = require('path');
try { process.loadEnvFile(path.join(__dirname, '..', '.env')); } catch { /* the key may be in the environment */ }
const { REPLAY_DIR, wer, matchTools } = require('../measure');
const { transcribe } = require('../stt');

// The brain gets the real tool list but fake tools.
const toolsPath = require.resolve('../tools');
const realTools = require(toolsPath);
const FAKE = { __front_app: 'Finder', __music_open: 'no', __discord_running: 'no', __youtube_list: 'no' };
require.cache[toolsPath].exports = { ...realTools, runTool: async (name) => FAKE[name] ?? 'Done.', takePending: () => null };
const brainPath = require.resolve('../brain');

(async () => {
  const items = fs.existsSync(REPLAY_DIR) ? fs.readdirSync(REPLAY_DIR).filter((f) => f.endsWith('.json')).sort() : [];
  if (!items.length) return console.log(`No recordings in ${REPLAY_DIR}. Set JARVIS_REPLAY_SAVE=1 in .env, use Jarvis for a while, then run this again.`);
  let werSum = 0, right = 0, done = 0;
  const ms = { stt: [], brain: [] };
  for (const f of items) {
    const rec = JSON.parse(fs.readFileSync(path.join(REPLAY_DIR, f), 'utf8'));
    const audio = path.join(REPLAY_DIR, f.replace(/\.json$/, '.webm'));
    if (!fs.existsSync(audio)) continue;
    let t = Date.now();
    const heard = await transcribe(fs.readFileSync(audio)).catch((e) => `ERROR ${e.message}`);
    ms.stt.push(Date.now() - t);
    delete require.cache[brainPath]; // a fresh brain: no history from the recording before
    const calls = [];
    t = Date.now();
    await require(brainPath).ask(heard, { onTool: (name, args) => calls.push({ name, args }) }).catch((e) => calls.push({ name: `ERROR ${e.message}` }));
    ms.brain.push(Date.now() - t);
    const w = wer(rec.said, heard), m = matchTools(rec.expect, calls);
    werSum += w; right += m.ok ? 1 : 0; done++;
    console.log(`${m.ok ? 'ok  ' : 'MISS'} ${f.slice(0, 19)}  wer ${(w * 100).toFixed(0).padStart(3)}%  "${heard.slice(0, 60)}"${m.ok ? '' : `  (${m.why})`}`);
  }
  if (!done) return console.log('No recording had its .webm file next to it.');
  const med = (xs) => xs.sort((a, b) => a - b)[Math.floor(xs.length / 2)];
  console.log(`\n${done} recordings: speech-to-text word error ${(100 * werSum / done).toFixed(1)}%, right tools ${right} of ${done} (${(100 * right / done).toFixed(0)}%).`);
  console.log(`median speech-to-text ${med(ms.stt)} ms, median brain ${med(ms.brain)} ms (with fake tools).`);
})();
