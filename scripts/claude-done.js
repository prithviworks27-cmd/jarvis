#!/usr/bin/env node
// Claude Code hook: tells Jarvis when Claude finishes a task or needs you. Jarvis watches the queue file and says each new line.
// Wired in ~/.claude/settings.json on UserPromptSubmit (start the clock), Stop (finished) and Notification (needs you).
const fs = require('fs');
const os = require('os');
const path = require('path');

const queueFile = () => process.env.JARVIS_CLAUDE_QUEUE || path.join(os.homedir(), 'Library/Application Support/JARVIS/claude.queue');
const clockFile = (id) => path.join(os.tmpdir(), `jarvis-claude-${String(id || 'x').replace(/[^\w-]/g, '')}`);
const MIN_SEC = Number(process.env.JARVIS_CLAUDE_MIN_SEC) || 20; // quick answers you are watching anyway are not announced

// What Jarvis should say for one hook event, or '' for nothing. startedAt: when the prompt was sent (ms), if known.
function message(ev, startedAt, now = Date.now()) {
  const where = ev.cwd ? ` in ${path.basename(ev.cwd)}` : '';
  if (ev.hook_event_name === 'Stop') {
    if (ev.stop_hook_active || !startedAt || now - startedAt < MIN_SEC * 1000) return '';
    return `Claude has finished the task${where}, sir.`;
  }
  if (ev.hook_event_name === 'Notification') {
    const kind = ev.notification_type || '';
    if (kind === 'idle_prompt' || kind === 'auth_success') return ''; // Stop already said it finished
    if (kind === 'permission_prompt' || /permission/i.test(ev.message || '')) return `Claude needs your permission${where}, sir.`;
    return `Claude needs your input${where}, sir.`;
  }
  return '';
}

function main(raw) {
  let ev;
  try { ev = JSON.parse(raw); } catch { return; }
  const clock = clockFile(ev.session_id);
  if (ev.hook_event_name === 'UserPromptSubmit') return fs.writeFileSync(clock, String(Date.now()));
  let startedAt = 0;
  try { startedAt = Number(fs.readFileSync(clock, 'utf8')); } catch { /* no prompt seen */ }
  const text = message(ev, startedAt);
  if (!text) return;
  const q = queueFile();
  fs.mkdirSync(path.dirname(q), { recursive: true });
  fs.appendFileSync(q, `${text}\n`); // Jarvis empties it at start, so a closed Jarvis never replays old lines
}

if (require.main === module) {
  let raw = '';
  process.stdin.on('data', (d) => { raw += d; });
  process.stdin.on('end', () => { try { main(raw); } catch { /* never block Claude */ } });
}

module.exports = { message, queueFile, MIN_SEC };
