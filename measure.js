// Measuring speed and accuracy on real use.
// - Every spoken command adds one line to ~/Library/Logs/jarvis-timing.log: how long each stage took and which engine did it.
//   No words: neither what you said nor what Jarvis answered. `npm run timing` summarises it.
// - With JARVIS_REPLAY_SAVE=1 each command's recording is also kept, with what was heard and which tools ran, in
//   ~/Library/Application Support/JARVIS/replay (private to you). Correct "said" and "expect" where they were wrong, then
//   `npm run replay` runs every recording through speech-to-text and the brain again, with fake tools (nothing is done),
//   and scores both. That turns "it feels better" into a number.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { distance } = require('./fuzzy');

const TIMING_LOG = path.join(os.homedir(), 'Library/Logs/jarvis-timing.log');
const REPLAY_DIR = process.env.JARVIS_REPLAY_DIR || path.join(os.homedir(), 'Library/Application Support/JARVIS/replay');

const logTiming = (entry) => fs.appendFile(TIMING_LOG, JSON.stringify({ at: new Date().toISOString(), ...entry }) + '\n', { mode: 0o600 }, () => {});

// Keeps one recording: <stamp>.webm and <stamp>.json. "said" and "expect" start as what happened; you fix them when it was wrong.
function saveReplay(audio, heard, tools) {
  fs.mkdirSync(REPLAY_DIR, { recursive: true, mode: 0o700 });
  const base = path.join(REPLAY_DIR, new Date().toISOString().replace(/[:.]/g, '-'));
  fs.writeFileSync(`${base}.webm`, audio, { mode: 0o600 });
  fs.writeFileSync(`${base}.json`, JSON.stringify({ heard, said: heard, expect: tools, tools }, null, 2), { mode: 0o600 });
}

// Word error rate: word edits needed to turn what was heard into what was said, per word said. 0 = perfect.
// "five" and "5" are the same word to a listener, so small numbers are compared as digits.
const NUM = Object.fromEntries('zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen twenty'.split(' ').map((w, i) => [w, String(i)]));
const words = (t) => (String(t || '').toLowerCase().match(/[\p{L}\p{N}]+/gu) || []).map((w) => NUM[w] || w);
const wer = (said, heard) => { const a = words(said); return a.length ? distance(a, words(heard)) / a.length : words(heard).length ? 1 : 0; };

// The same tools in the same order, and every argument written in "expect" matching (spelling and case do not count).
const squash = (v) => String(v).toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
function matchTools(expect, got) {
  const want = expect || [];
  if (want.map((t) => t.name).join() !== got.map((t) => t.name).join()) return { ok: false, why: `called ${got.map((t) => t.name).join(', ') || 'nothing'}, expected ${want.map((t) => t.name).join(', ') || 'nothing'}` };
  for (const [i, t] of want.entries()) {
    for (const [k, v] of Object.entries(t.args || {})) {
      if (squash(v) !== squash(got[i].args?.[k])) return { ok: false, why: `${t.name} ${k} was ${JSON.stringify(got[i].args?.[k])}, expected ${JSON.stringify(v)}` };
    }
  }
  return { ok: true, why: '' };
}

// Median and slowest-tenth of each stage, plus how often each engine was used.
function summarise(entries) {
  const pct = (xs, p) => { const s = xs.filter(Number.isFinite).sort((a, b) => a - b); return s.length ? s[Math.min(s.length - 1, Math.floor(s.length * p))] : null; };
  const row = (label, xs) => { const m = pct(xs, 0.5); return m === null ? null : `${label.padEnd(22)} median ${String(m).padStart(5)} ms   slowest 10% ${String(pct(xs, 0.9)).padStart(5)} ms`; };
  const count = (xs) => Object.entries(xs.reduce((m, x) => ({ ...m, [x]: (m[x] || 0) + 1 }), {})).map(([k, n]) => `${k} ${n}`).join(', ');
  const e = entries;
  return [
    `${e.length} commands. Before all of this, the recording waits for about 1 s of silence (quietMs in vad.js, JARVIS_QUIET_MS).`,
    row('speech to text', e.map((x) => x.sttMs)),
    row('brain (all)', e.map((x) => x.brainMs)),
    row('one model call', e.flatMap((x) => (x.llm || []).map((c) => c.ms))),
    row('voice to first sound', e.map((x) => x.voiceMs)),
    row('heard -> first sound', e.map((x) => x.firstSoundMs)),
    `answered without a model: ${e.filter((x) => x.fast).length} of ${e.length}`,
    `model calls per command: ${count(e.map((x) => (x.llm || []).length))}`,
    `models: ${count(e.flatMap((x) => (x.llm || []).map((c) => c.model)))}`,
    `speech to text by: ${count(e.map((x) => x.stt).filter(Boolean))}   voice by: ${count(e.map((x) => x.voice).filter(Boolean))}`,
    `errors: ${e.filter((x) => x.error).length}${e.some((x) => typeof x.error === 'string') ? ` (${[...new Set(e.map((x) => x.error).filter((x) => typeof x === 'string'))].slice(-3).join(' | ')})` : ''}`,
  ].filter(Boolean).join('\n');
}

module.exports = { TIMING_LOG, REPLAY_DIR, logTiming, saveReplay, wer, matchTools, summarise };
