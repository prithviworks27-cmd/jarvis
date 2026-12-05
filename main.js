const { app, BrowserWindow, Menu, globalShortcut, ipcMain, screen, session, systemPreferences } = require('electron');
const path = require('path');
const fs = require('fs');
const net = require('net');
const { execFile, execFileSync, spawn } = require('child_process');
const os = require('os');
const { ensure, ensureApp } = require('./helpers');
const { transcribe, setLocal, lastEngine } = require('./stt');
const measure = require('./measure');
const offline = require('./localstt')({ send: (line) => wakeSend(line) });
const { ask, cancel } = require('./brain');
const { events, browser, runTool, startMeetingNotices } = require('./tools');
const speech = require('./speak');
const audioctx = require('./audioctx');
const { cleanDictation, pasteText } = require('./dictate');
const { queueFile } = require('./scripts/claude-done');

try { process.loadEnvFile(path.join(__dirname, '.env')); } catch { /* no .env yet; handled in handleAudio */ }

const HOTKEY = process.env.JARVIS_HOTKEY || 'Alt+Space';
const DICTATE_HOTKEY = process.env.JARVIS_DICTATE_HOTKEY || 'Alt+Shift+Space';
let win;
// One transparent, click-through window covers the screen so the character can roam anywhere in it.
const screenBounds = () => screen.getPrimaryDisplay().workArea;
// A second copy (e.g. autostart plus a manual `npm start`) would answer every question twice.
const gotLock = app.requestSingleInstanceLock();
if (!gotLock) app.quit();

let helper;
let toldAccessibility = false;
// Double-tap Control: a tiny Swift helper watches the modifier key (Electron's globalShortcut can't do modifier-only keys).
function startDoubleTap() {
  ensure('doubletap').then((bin) => {
    helper = spawn(bin);
    helper.stdout.on('data', (d) => d.toString().includes('double') && win.webContents.send('toggle'));
    helper.stderr.on('data', (d) => { console.error(d.toString()); if (!toldAccessibility) { toldAccessibility = true; speech.speak(PROBLEMS.accessibility); } });
  }).catch((e) => console.error(`${e.message} Double-tap Control is off; Option+Space still works.`));
}

// The Mac's OCR needs a long first start (about a minute, once per restart of the Mac). Do it now, quietly, so it is ready when needed.
function warmOcr() {
  ensure('ocr').then((bin) => {
    const file = path.join(os.tmpdir(), `jarvis-warm-${process.pid}.png`);
    execFile('screencapture', ['-x', '-R', '0,0,200,60', '-t', 'png', file], (err) => {
      if (err) return;
      execFile(bin, [file], () => fs.unlink(file, () => {}));
    });
  }).catch(() => {});
}


// Wake word (the assistant's name, Jarvis by default): a helper app listens on this Mac only (macOS on-device speech recognition, no network) and reports "wake".
// It is its own app so macOS asks for microphone/speech access in its name; we talk to it through two pipes.
let wakeDir, wakeCmd, wakeEvents, wakeOn = true;
const wakeEnabled = () => process.env.JARVIS_WAKE !== '0';
const assistantName = () => process.env.JARVIS_NAME || 'Jarvis';
const stamp = () => new Date().toLocaleTimeString('en-GB');
let wakeFailsafe;
function wakeListening(on) {
  if (!wakeCmd) return;
  clearTimeout(wakeFailsafe);
  // Whatever goes wrong while busy, the name detector comes back by itself after a minute.
  if (!on) wakeFailsafe = setTimeout(() => { console.log(`${stamp()} [wake] failsafe: resuming after a minute of being busy`); wakeListening(true); }, 60000);
  // While you talk to the Claude or ChatGPT app, saying "Jarvis" to them must not wake Jarvis.
  const want = on && !audio.state.dictating;
  if (want === wakeOn) return;
  wakeOn = want;
  console.log(`${stamp()} [wake] ${want ? 'listening again' : on ? 'paused: another assistant is listening to you' : 'paused (busy)'}`);
  try { fs.writeSync(wakeCmd, want ? 'resume\n' : 'pause\n'); } catch { /* helper gone */ }
}
// The helper also hears recorded commands offline (localstt.js), so it runs even with the wake word off, unless speech is cloud-only.
const sttMode = () => process.env.JARVIS_STT || 'auto';
function startWake() {
  if (!wakeEnabled() && sttMode() === 'cloud') return;
  if (sttMode() !== 'cloud' && offline.available()) setLocal(offline.transcribe);
  ensureApp('wake', 'JarvisWake').then((app) => {
    wakeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-wake-'));
    const [cmd, ev, err] = ['cmd', 'ev', 'err'].map((n) => path.join(wakeDir, n));
    execFileSync('mkfifo', [cmd, ev]);
    fs.writeFileSync(err, '');
    // Open both pipes ourselves (read+write) first so neither end can block. When this process dies the helper sees the pipe close and quits.
    wakeCmd = fs.openSync(cmd, 'r+');
    let pending = '';
    // A socket on the pipe is non-blocking; a plain file stream would park a thread in read() and keep JARVIS from quitting.
    wakeEvents = new net.Socket({ fd: fs.openSync(ev, 'r+'), readable: true, writable: false });
    wakeEvents.on('data', (d) => {
      pending += d.toString();
      const lines = pending.split('\n');
      pending = lines.pop();
      for (const line of lines) {
        if (offline.onLine(line)) continue; // an offline transcript coming back
        if (line === 'wake') { console.log(`${stamp()} [wake] name heard`); win.webContents.send('wake'); }
        else if (line.startsWith('note:')) console.log(`${stamp()} [wake] ${line.slice(5).trim()}`);
        else if (line.startsWith('heard:')) { if (process.env.JARVIS_WAKE_DEBUG === '1') console.log(`${stamp()} wake word heard: ${line.slice(6).trim()}`); }
        else if (line.startsWith('error:')) { console.error(line); speech.speak(PROBLEMS.wake); }
      }
    });
    execFile('open', ['-n', '-g', app, '--stdin', cmd, '--stdout', ev, '--stderr', err, '--args', assistantName().toLowerCase(), ...(wakeEnabled() ? [] : ['--stt-only'])]);
    // Names the offline recogniser should expect: only your own JARVIS_VOCAB list. (Hinting it with every installed app made it
    // double words in testing: "WhatsApp WhatsApp chat", and did not help with names.)
    setTimeout(() => offline.setVocab((process.env.JARVIS_VOCAB || '').split(',')), 3000);
    if (aecMode() === 'always' || (aecMode() === 'auto' && audio.aec())) setTimeout(() => wakeSend('aec on'), 4000);
  }).catch((e) => console.error(`${e.message} The wake word is off; hotkeys still work.`));
}

// ---- Around music, videos and calls (audioctx.js) ----
// Echo cancellation: while something plays out of speakers the microphone hears, the wake helper uses Apple's echo canceller
// (JARVIS_AEC=0 never, JARVIS_AEC=always whenever the wake word is on). Calls: while another app records from the microphone and the
// sound comes out of speakers, Jarvis shows its replies instead of speaking them (JARVIS_CALL_SPEAK=1 speaks anyway) and does not
// listen for unnamed follow-ups. Ducking: while something plays, the volume drops while Jarvis listens to a command (JARVIS_DUCK=0 off).
const audio = audioctx.monitor();
const ducker = audioctx.ducker();
const wakeSend = (line) => { try { if (wakeCmd) fs.writeSync(wakeCmd, `${line}\n`); } catch { /* helper gone */ } };
// Off by default: while it runs, Apple's echo canceller silences every OTHER app's microphone (measured: -22 dBFS down to -69), including
// Jarvis's own recording of your command. So it is also switched off while a command is recorded.
const aecMode = () => process.env.JARVIS_AEC || 'off';
audio.on('aec', (on) => { if (aecMode() === 'auto') { console.log(`${stamp()} [audio] ${on ? 'something is playing out loud: echo cancellation on' : 'quiet again: echo cancellation off'}`); wakeSend(`aec ${on ? 'on' : 'off'}`); } });
audio.on('change', (now, was) => {
  if (now.dictating !== was.dictating) wakeListening(!busy); // pauses or resumes the name detector
  if (now.call !== was.call) console.log(`${stamp()} [audio] ${now.call ? `a call is on (${now.callApps.join(', ')})${now.leaks ? `: ${assistantName()} will not speak aloud` : ''}` : 'the call ended'}`);
});
const quiet = () => !audioctx.speakNow(audio.state); // a call is using the microphone and the sound comes out of the speakers
const notify = (text) => execFile('osascript', ['-e', 'on run argv\ndisplay notification (item 1 of argv) with title (item 2 of argv)\nend run', String(text).slice(0, 240), assistantName()], () => {});
const restoreVolume = () => { clearTimeout(duckTimer); return ducker.restore().catch(() => {}); }; // a duck still waiting for its 250 ms must not fire after this
const resumeAec = () => { if (aecMode() === 'always' || (aecMode() === 'auto' && audio.aec())) wakeSend('aec on'); }; // after a recording, if it is wanted again

// Short sounds say "I am listening" / "got it" when you are not looking at the screen. JARVIS_SOUNDS=0 turns them off.
const cue = (name) => process.env.JARVIS_SOUNDS !== '0' && !quiet() && execFile('afplay', [`/System/Library/Sounds/${name}.aiff`], () => {});

// Problems are spoken, not shown. Short, plain, and never a raw error message.
const PROBLEMS = {
  microphone: 'I cannot use the microphone, sir. Please allow it in System Settings, under Privacy and Security.',
  accessibility: 'I need accessibility access for the double tap shortcut, sir. The other shortcuts still work.',
  wake: 'I could not start listening for my name, sir. The shortcuts still work.',
};
const spokenError = (message) => {
  if (/rate limit/i.test(message)) return 'I have used up my free allowance for now, sir. Please try again in a minute.';
  if (/GROQ_API_KEY missing/.test(message)) return 'My key is missing, sir. Please check the settings file.';
  if (/password field/.test(message)) return 'That is a password field, sir, so I will not type there.';
  if (/language model timed out/.test(message)) return 'My thinking is running slow right now, sir. Please try again in a moment.';
  if (/fetch failed|ENOTFOUND|ECONN|network|timed out|aborted/i.test(message)) return 'I cannot reach the internet, sir.';
  return 'Something went wrong, sir.';
};
const oops = (e) => { console.error(e); send({ state: 'idle' }); return speech.speak(spokenError(String(e && e.message || e))); };

// Barge-in: while Jarvis talks, the name detector keeps listening, so saying his name cuts him off and he listens to you.
// Not while the reply itself contains the name (he would hear himself). JARVIS_BARGE_IN=0 turns it off.
const bargeIn = () => process.env.JARVIS_BARGE_IN !== '0';
let duckFailsafe, duckTimer;
let busy = false; // between "started listening" and "idle again"
let turn = 0; // bumped whenever the user starts talking: an older turn must not touch the screen or the voice any more

const send = (msg) => {
  if (msg.state) {
    busy = msg.state !== 'idle';
    wakeListening(msg.state === 'idle' || (msg.state === 'speaking' && !!msg.bargeIn)); // not while JARVIS thinks: it must not hear itself
  }
  return win && !win.isDestroyed() && win.webContents.send('state', msg);
};
// Optional captions (JARVIS_CAPTIONS=1): what was heard, what is being done, what was said. Off by default: voice only.
const captionsOn = () => process.env.JARVIS_CAPTIONS === '1';
const caption = (c) => captionsOn() && win && !win.isDestroyed() && win.webContents.send('caption', c);
const TOOL_WORDS = { github_overview: 'Checking GitHub', github_repo_status: 'Checking the repository', github_create_issue: 'Preparing the issue', find_files: 'Looking for files',
  read_file: 'Reading the file', read_page: 'Reading the page', search_web: 'Searching the web', daily_briefing: 'Preparing your briefing', weather: 'Checking the weather',
  news: 'Reading the news', wikipedia: 'Looking it up', look_at_screen: 'Looking at your screen', gmail_unread: 'Checking Gmail', calendar_events: 'Checking your calendar' };

async function handleAudio(buf) {
  const mine = turn;
  let fillerTimer;
  // One line per command for `npm run timing` (no words), and the recording itself only with JARVIS_REPLAY_SAVE=1.
  const t0 = Date.now();
  let you = '', t1 = 0, t2 = 0, spokeAt = 0, heardAt = 0, voice = '', jarvis = '', failed = '';
  const stats = {}, tools = [];
  try {
    if (!process.env.GROQ_API_KEY) throw new Error('GROQ_API_KEY missing. Copy .env.example to .env and add your key.');
    if (buf.byteLength < 2000) return send({ state: 'idle' }); // too short to be speech
    send({ state: 'thinking' });
    you = (await transcribe(Buffer.from(buf))).trim();
    t1 = Date.now();
    if (mine !== turn) return; // the user started talking again
    if (process.env.JARVIS_WAKE_DEBUG === '1') console.log(`${stamp()} [stt] ${(buf.byteLength / 1024).toFixed(0)} KB of audio -> ${JSON.stringify(you)}`);
    if (!you) return send({ state: 'idle' });
    caption({ you });
    // Slow request (research, a briefing, WhatsApp): say "One moment" so silence does not feel like a hang. JARVIS_FILLER=0 turns it off.
    let filling = null;
    if (process.env.JARVIS_FILLER !== '0') fillerTimer = setTimeout(() => { if (mine === turn) filling = quiet() ? null : speech.filler(); }, Number(process.env.JARVIS_FILLER_MS) || 3500); // a reply must wait for a filler to finish: 2.5 s held up replies ready at 3 s
    jarvis = await ask(you, { stats, onTool: (name, args) => { tools.push({ name, args }); if (mine === turn && TOOL_WORDS[name]) caption({ doing: TOOL_WORDS[name] }); } });
    t2 = Date.now();
    clearTimeout(fillerTimer);
    console.log(`timing: speech-to-text ${t1 - t0}ms, brain ${Date.now() - t1}ms`);
    if (mine !== turn) return;
    await filling; // let "One moment, sir." finish rather than cutting it mid-word
    if (mine !== turn) return;
    if (!jarvis) return send({ state: 'idle' }); // an action that needs no words
    caption({ reply: jarvis });
    if (quiet()) { notify(jarvis); send({ state: 'idle' }); return; } // a call is using the microphone: do not talk into it
    send({ state: 'speaking', bargeIn: bargeIn() && !new RegExp(`\\b${assistantName()}\\b`, 'i').test(jarvis) });
    spokeAt = Date.now();
    await speech.speak(jarvis, { onStart: (engine) => { heardAt = Date.now(); voice = engine; } });
    if (mine !== turn) return; // cut off by the user: they are already talking
    // Jarvis asked something ("Shall I go ahead?"): listen for the answer straight away, no name or hotkey needed. JARVIS_FOLLOW_UP=0 turns it off.
    send({ state: 'idle', followUp: process.env.JARVIS_FOLLOW_UP !== '0' && !audio.state.call && /\?\s*$/.test(jarvis) });
  } catch (e) {
    failed = String((e && e.message) || e).replace(/\s+/g, ' ').slice(0, 160); // the reason, for `npm run timing` (no words you said)
    clearTimeout(fillerTimer);
    if (mine === turn) await oops(e);
  } finally {
    if (you) {
      measure.logTiming({ audioKB: Math.round(buf.byteLength / 1024), sttMs: t1 - t0, stt: lastEngine(), brainMs: t2 ? t2 - t1 : null, llm: stats.llm, fast: !!stats.fast,
        tools: tools.map((t) => t.name), silent: !jarvis, voice, voiceMs: heardAt ? heardAt - spokeAt : null, firstSoundMs: heardAt ? heardAt - t0 : null, cut: mine !== turn, error: failed });
      if (process.env.JARVIS_REPLAY_SAVE === '1') { try { measure.saveReplay(Buffer.from(buf), you, tools); } catch (e) { console.error(`[replay] could not save: ${e.message}`); } }
    }
  }
}

// Something that happened later (a timer ended): say it as soon as Jarvis is free, without interrupting you.
async function announce(text, tries = 0) {
  if (busy) { if (tries < 120) setTimeout(() => announce(text, tries + 1), 1000); return; }
  const mine = turn;
  caption({ reply: text });
  if (quiet()) { notify(text); return; } // a call is using the microphone: show it instead
  send({ state: 'speaking', bargeIn: bargeIn() && !new RegExp(`\\b${assistantName()}\\b`, 'i').test(text) }); // "…in jarvis, sir" must not wake it
  await speech.speak(text);
  if (mine === turn) send({ state: 'idle' });
}

// Claude Code's hooks (scripts/claude-done.js) add a line when a task finishes or needs you; say each new line.
function watchClaude() {
  const file = queueFile();
  try { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, ''); } catch (e) { return console.error(`[claude] ${e.message}`); }
  let at = 0;
  fs.watchFile(file, { interval: 1000 }, (cur) => {
    if (cur.size < at) at = 0;
    if (cur.size === at) return;
    const fd = fs.openSync(file, 'r');
    const b = Buffer.alloc(cur.size - at);
    fs.readSync(fd, b, 0, b.length, at);
    fs.closeSync(fd);
    at = cur.size;
    for (const line of b.toString().split('\n').map((s) => s.trim()).filter(Boolean)) announce(line);
  });
}

// Dictation: speech to text, pasted into the app in front. The brain and its tools are not involved.
async function handleDictation(buf) {
  try {
    if (!process.env.GROQ_API_KEY) throw new Error('GROQ_API_KEY missing. Copy .env.example to .env and add your key.');
    if (buf.byteLength < 2000) return send({ state: 'idle' });
    send({ state: 'thinking' });
    const text = cleanDictation(await transcribe(Buffer.from(buf)));
    if (text) await pasteText(text);
    send({ state: 'idle' });
  } catch (e) {
    await oops(e);
  }
}

if (gotLock) app.whenReady().then(async () => {
  session.defaultSession.setPermissionRequestHandler((_wc, perm, cb) => cb(perm === 'media'));
  if (process.platform === 'darwin') await systemPreferences.askForMediaAccess('microphone');

  win = new BrowserWindow({
    ...screenBounds(), frame: false, transparent: true, alwaysOnTop: true, hasShadow: false,
    resizable: false, skipTaskbar: true, focusable: false, // never steals focus from the app you're working in
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true },
  });
  win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  win.setIgnoreMouseEvents(true, { forward: true }); // the renderer turns this off while the cursor is over the character
  const fit = () => win.setBounds(screenBounds());
  screen.on('display-metrics-changed', fit);
  win.once('ready-to-show', fit); // macOS can nudge a screen-sized window off its spot; put it back
  win.on('moved', fit);
  win.webContents.on('did-finish-load', () => win.webContents.send('config', { wake: wakeEnabled(), captions: captionsOn(), quietMs: Number(process.env.JARVIS_QUIET_MS) || 0 }));
  win.loadFile('index.html');
  app.dock?.hide(); // Siri-style: no Dock icon; right-click the character to quit

  if (!globalShortcut.register(HOTKEY, () => win.webContents.send('toggle'))) {
    console.error(`Could not register ${HOTKEY}; double-tap Control still works, or set JARVIS_HOTKEY.`);
  }
  if (!globalShortcut.register(DICTATE_HOTKEY, () => win.webContents.send('dictate'))) {
    console.error(`Could not register ${DICTATE_HOTKEY}; set JARVIS_DICTATE_HOTKEY to another shortcut.`);
  }
  startDoubleTap();
  startWake();
  warmOcr();
  speech.warm();
  ducker.recover().catch(() => {}); // a crash while the volume was lowered must not leave it low
  if (wakeEnabled() || process.env.JARVIS_DUCK !== '0') audio.start();
  if (process.env.JARVIS_FILLER !== '0') speech.warmFillers();
  // Holiday and birthday calendars are slow to search: read them early, but only if Calendar is already open (never launch it unasked).
  setTimeout(() => execFile('pgrep', ['-x', 'Calendar'], (err) => { if (!err) runTool('calendar_events', { days: 1 }); }), 20000).unref?.();
  events.on('announce', (text) => announce(text));
  startMeetingNotices(); // "Your standup starts in 5 minutes, sir."
  watchClaude();
  ipcMain.on('listen-start', () => {
    browser.noteFront(); turn++; busy = true; speech.stop(); cancel(); wakeListening(false); cue('Tink');
    // Something is playing out loud: lower it while the command is spoken, so it is not part of what is heard.
    if (process.env.JARVIS_DUCK !== '0' && audio.state.media && audio.state.leaks) duckTimer = setTimeout(() => ducker.duck().catch(() => {}), 250);
    clearTimeout(duckFailsafe); duckFailsafe = setTimeout(restoreVolume, 25000);
    if (aecMode() !== 'off') wakeSend('aec off'); // the recording needs the microphone untouched
  }); // talking again also stops any action in progress
  ipcMain.on('listen-end', () => { busy = false; wakeListening(true); restoreVolume(); resumeAec(); }); // recording ended with nothing said
  ipcMain.on('problem', (_e, kind) => PROBLEMS[kind] && speech.speak(PROBLEMS[kind]));
  ipcMain.on('log', (_e, msg) => console.log(`${stamp()} [ui] ${String(msg).slice(0, 200)}`)); // the page's own notes for the log
  ipcMain.on('audio', (_e, buf, mode) => { restoreVolume(); setTimeout(resumeAec, 1500); cue('Pop'); return mode === 'dictate' ? handleDictation(buf) : handleAudio(buf); });
  ipcMain.on('interactive', (_e, on) => win.setIgnoreMouseEvents(!on, { forward: true }));
  // The menu opens under the pointer: a title sits there, so a held right-click or Control-click can't land on Quit.
  ipcMain.on('menu', () => Menu.buildFromTemplate([{ label: 'JARVIS', enabled: false }, { type: 'separator' }, { label: 'Quit JARVIS', click: () => { console.log(`${stamp()} [app] quit from the menu`); app.quit(); } }]).popup({ window: win }));
});

app.on('will-quit', () => {
  console.log(`${stamp()} [app] quitting`); // the menu line above, or a signal / closed window when it is missing
  audio.stop(); ducker.restore().catch(() => {});
  globalShortcut.unregisterAll(); speech.stop(); speech.shutdown(); helper?.kill();
  try { fs.writeSync(wakeCmd, 'quit\n'); } catch { /* not running */ }
  wakeEvents?.destroy();
  if (wakeDir) fs.rmSync(wakeDir, { recursive: true, force: true });
});
app.on('window-all-closed', () => { console.log(`${stamp()} [app] window closed`); app.quit(); });
for (const sig of ['SIGTERM', 'SIGHUP', 'SIGINT']) process.on(sig, () => { console.log(`${stamp()} [app] stopped by ${sig}`); app.quit(); });
