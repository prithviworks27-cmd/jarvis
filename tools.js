const { execFile } = require('child_process');
const { EventEmitter } = require('events');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { closest } = require('./fuzzy');

const run = (cmd, args) =>
  new Promise((resolve, reject) =>
    execFile(cmd, args, { timeout: 30000 }, (err, out, errout) =>
      err ? reject(new Error((errout.trim() || (err.killed ? `${cmd} timed out` : `${cmd} failed (exit ${err.code})`)))) : resolve(out.trim()))); // never err.message: it holds the whole script

// Script args go through AppleScript's `argv`, never string-spliced into the script.
const osa = (script, ...args) => run('osascript', ['-e', script, ...args]);

const getJSON = async (url) => {
  const res = await fetch(url, { signal: AbortSignal.timeout(10000), headers: { 'User-Agent': 'jarvis-assistant/1.0' } });
  if (!res.ok) throw new Error(`${new URL(url).hostname} returned ${res.status}`);
  return res;
};

// WMO weather codes (Open-Meteo), grouped.
const WEATHER = { 0: 'clear', 1: 'mostly clear', 2: 'partly cloudy', 3: 'overcast', 45: 'fog', 48: 'fog', 51: 'light drizzle', 53: 'drizzle', 55: 'heavy drizzle',
  61: 'light rain', 63: 'rain', 65: 'heavy rain', 71: 'light snow', 73: 'snow', 75: 'heavy snow', 80: 'rain showers', 81: 'rain showers', 82: 'violent rain showers',
  95: 'thunderstorm', 96: 'thunderstorm with hail', 99: 'thunderstorm with hail' };

const decode = (s) => s.replace(/<!\[CDATA\[|\]\]>/g, '').replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>');

// Screenshot -> free Groq vision model -> text answer.
async function describeScreen(question) {
  const file = path.join(os.tmpdir(), `jarvis-screen-${process.pid}.jpg`);
  try {
    await run('screencapture', ['-x', '-t', 'jpg', file]);
    await run('sips', ['-Z', '1280', file]); // keeps the upload small and fast
    const res = await fetch('https://api.groq.com/openai/v1/chat/completions', {
      method: 'POST',
      headers: { Authorization: `Bearer ${process.env.GROQ_API_KEY}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: process.env.JARVIS_VISION_MODEL || 'qwen/qwen3.8-27b',
        messages: [{ role: 'user', content: [
          { type: 'text', text: `${question || 'Describe the screen.'} Answer in at most three sentences.` },
          { type: 'image_url', image_url: { url: 'data:image/jpeg;base64,' + fs.readFileSync(file).toString('base64') } },
        ] }],
        max_completion_tokens: 400,
      }),
      signal: AbortSignal.timeout(30000),
    });
    if (!res.ok) throw new Error(`vision request failed (${res.status})`);
    return (await res.json()).choices[0].message.content;
  } finally {
    fs.unlink(file, () => {});
  }
}

// "2026-12-03T18:00" (the user's local time) -> the Date, and the pieces AppleScript needs: [year, month, day, seconds after midnight].
// A time that has passed is refused, so "at 6" said at 7 pm cannot quietly land in the past.
function localTime(at, now = new Date()) {
  const m = String(at || '').trim().match(/^(\d{4})-(\d{2})-(\d{2})[T ](\d{1,2}):(\d{2})/);
  if (!m) throw new Error('Give the time as YYYY-MM-DDTHH:MM in local time.');
  const date = new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5]);
  if (date.getMonth() !== +m[2] - 1 || date.getDate() !== +m[3] || +m[4] > 23 || +m[5] > 59) throw new Error(`${at} is not a real date and time.`);
  if (date.getTime() < now.getTime() - 60000) throw new Error(`${spokenTime(date)} has already passed. Ask the user for a later time.`);
  return { date, args: [m[1], String(+m[2]), String(+m[3]), String(+m[4] * 3600 + +m[5] * 60)] };
}
const spokenTime = (d) => d.toLocaleString('en-IN', { weekday: 'long', day: 'numeric', month: 'long', hour: 'numeric', minute: '2-digit', hour12: true });
// Builds the AppleScript date `d` from items 2 to 5 of argv (day 1 first, so moving to a shorter month cannot overflow).
const AS_DATE = 'set d to current date\nset day of d to 1\nset year of d to (item 2 of argv as integer)\nset month of d to (item 3 of argv as integer)\nset day of d to (item 4 of argv as integer)\nset time of d to (item 5 of argv as integer)';

// Calendar events from the start of today for N days. Calendars you cannot write to (holidays, birthdays, subscriptions) change rarely
// and one of them can take seconds to search (India Holidays: 4.3 s, the rest about 0.15 s each), so they are read once per day and
// number of days and kept for six hours; your own calendars are always read fresh.
// "Scheduled Reminders" cannot be written to either, but it changes with every timed reminder, so it is read fresh too.
const calendarScript = (live) => `on run argv
set d to current date
set time of d to 0
set e to d + ((item 1 of argv as integer) * days)
set out to ""
tell application "Calendar"
  repeat with c in calendars
    if ((writable of c) or (name of c is "Scheduled Reminders")) is ${live} then
      repeat with ev in (every event of c whose start date ≥ d and start date < e)
        set out to out & (summary of ev) & " at " & (start date of ev as string) & linefeed
      end repeat
    end if
  end repeat
end tell
return out
end run`;
const fixedCalendars = new Map(); // "Thu Dec 03 2026|1" -> { at, text: Promise }
async function calendarEvents(days) {
  const n = String(Math.max(1, Math.round(Number(days) || 1)));
  const today = new Date().toDateString();
  for (const k of fixedCalendars.keys()) if (!k.startsWith(today)) fixedCalendars.delete(k);
  const key = `${today}|${n}`;
  // Calendar answers one question at a time, and India Holidays alone has taken 17 s: your own calendars are asked first, and the
  // subscribed ones only once that answer is in, so they can never hold it up.
  const ownRead = osa(calendarScript(true), n);
  // shortcut: subscribed calendars are read only for today and tomorrow (30 days of India Holidays took 89 s); an EventKit helper would lift it.
  let fixed = Number(n) <= 2 ? fixedCalendars.get(key) : null;
  if (Number(n) <= 2 && (!fixed || Date.now() - fixed.at > 6 * 3600000)) {
    fixed = { at: Date.now(), text: ownRead.catch(() => '').then(() => osa(calendarScript(false), n)) };
    fixedCalendars.set(key, fixed);
    fixed.text.catch(() => fixedCalendars.delete(key)); // a failed read is tried again next time
  }
  const own = await ownRead;
  // The subscribed ones get at most 2.5 s more; they keep loading in the background (and were read at start-up) for the next question.
  const other = fixed ? await Promise.race([fixed.text.catch(() => ''), new Promise((r) => setTimeout(() => r(null), 2500).unref?.())]) : '';
  const text = [own, other || ''].map((p) => p.trim()).filter(Boolean).join('\n') || 'No events.';
  if (!fixed) return `${text}\n(Holiday, birthday and other subscribed calendars are only checked for today and tomorrow: a longer range takes over a minute.)`;
  return other === null ? `${text}\n(Holiday and birthday calendars are still loading; ask again in a minute to include them.)` : text;
}

// iCloud once removed a reminder a few seconds after Reminders had accepted it. So look for it again a little later; if it is gone,
// add it once more, and if that does not stay either, say so out loud instead of leaving a reminder the user thinks exists.
const reminderExists = (id) => osa('on run argv\ntell application "Reminders" to return exists reminder id (item 1 of argv)\nend run', id).then((r) => r !== 'false', () => true);
function keepReminder(name, id, make, { wait = 4000, check = reminderExists } = {}) {
  const later = (fn) => setTimeout(fn, wait).unref?.();
  later(async () => {
    if (await check(id)) return;
    console.log(`[reminders] "${name}" disappeared after it was added (iCloud sync); adding it again`);
    const again = await make().catch(() => '');
    later(async () => { if (!again || !(await check(again))) events.emit('announce', `Sorry, ${process.env.JARVIS_USER_NAME || 'sir'}: your reminder "${name}" did not stay in Reminders. Please add it in the Reminders app.`); });
  });
}

// ---- Events Jarvis added, newest last, kept across restarts (so "delete the one I just added" still works after a restart). ----
const addedFile = () => process.env.JARVIS_ADDED_EVENTS_FILE || path.join(os.homedir(), 'Library/Application Support/JARVIS/added-events.json');
const loadAdded = () => { try { const a = JSON.parse(fs.readFileSync(addedFile(), 'utf8')); return Array.isArray(a) ? a : []; } catch { return []; } };
const saveAdded = (list) => { try { fs.mkdirSync(path.dirname(addedFile()), { recursive: true, mode: 0o700 }); fs.writeFileSync(addedFile(), JSON.stringify(list.slice(-20)), { mode: 0o600 }); } catch { /* best effort */ } };
// 1 = the last event added, 2 = the one before it ("the previous one").
const pickAdded = (list, recent) => (recent >= 1 ? list[list.length - Math.round(recent)] : undefined);
const durationWords = (m) => { const h = Math.floor(m / 60), r = m % 60; return [h ? `${h} hour${h === 1 ? '' : 's'}` : '', r ? `${r} minute${r === 1 ? '' : 's'}` : ''].filter(Boolean).join(' '); };
const describeEvent = (e) => `“${e.title}”, ${spokenTime(new Date(e.start))}, ${durationWords(e.minutes)}`;
// Events in your own calendars whose title contains `name`, on `day` (YYYY-MM-DD) or from today for 30 days: [{ uid, title, start, minutes, cal }]
async function findEventsNamed(name, day) {
  const from = day && /^\d{4}-\d{2}-\d{2}$/.test(day) ? new Date(`${day}T00:00`) : new Date(new Date().setHours(0, 0, 0, 0));
  const days = day ? 1 : 30, now = Date.now();
  const out = await osa(`on run argv
set n to current date
set s to n + (item 2 of argv as integer)
set e to s + (item 3 of argv as integer) * days
set sep to ASCII character 9
set out to ""
tell application "Calendar"
  repeat with c in calendars
    if writable of c then
      repeat with ev in (every event of c whose summary contains (item 1 of argv) and start date ≥ s and start date < e)
        set out to out & (summary of ev) & sep & (uid of ev) & sep & ((start date of ev) - n) & sep & (((end date of ev) - (start date of ev)) div 60) & sep & (name of c) & linefeed
      end repeat
    end if
  end repeat
end tell
return out
end run`, name, String(Math.round((from.getTime() - now) / 1000)), String(days));
  return out.split('\n').filter((l) => l.includes('\t')).map((l) => { const [title, uid, secs, minutes, cal] = l.split('\t'); return { title, uid, start: now + Number(secs) * 1000, minutes: Number(minutes), cal }; });
}
const findEventByUid = async (uid) => (await osa(`on run argv\ntell application "Calendar"
  repeat with c in calendars
    if (count of (every event of c whose uid is (item 1 of argv))) > 0 then return "yes"
  end repeat
end tell
return "no"\nend run`, uid).catch(() => 'yes')) === 'yes';

// ---- Meeting heads-up: a few minutes before an event in your own calendars, Jarvis says so (as a notification during a call). ----
// Timed events (not all-day ones) starting within `minutes`, in calendars you can write to: [{ title, start }] with start in ms.
async function eventsStartingSoon(minutes, now = Date.now()) {
  const out = await osa(`on run argv
set n to current date
set e to n + (item 1 of argv as integer) * minutes
set sep to ASCII character 9
set out to ""
tell application "Calendar"
  repeat with c in calendars
    if writable of c then
      repeat with ev in (every event of c whose start date > n and start date ≤ e and allday event is false)
        set out to out & (summary of ev) & sep & ((start date of ev) - n) & linefeed
      end repeat
    end if
  end repeat
end tell
return out
end run`, String(minutes));
  return out.split('\n').filter((l) => l.includes('\t')).map((l) => { const [title, secs] = l.split('\t'); return { title: title.trim(), start: now + Number(secs) * 1000 }; })
    .filter((e) => e.title && Number.isFinite(e.start));
}
// What to say now: each event once, when it is `lead` minutes or less away. `said` remembers what was already said.
function dueNotices(events, now, lead, said, who = 'sir') {
  const out = [];
  for (const e of events) {
    const key = `${e.title}|${Math.round(e.start / 60000)}`;
    const mins = Math.round((e.start - now) / 60000);
    if (said.has(key) || e.start <= now || mins > lead) continue;
    said.add(key);
    out.push(mins <= 0 ? `${e.title} is starting now, ${who}.` : `Your ${e.title} starts in ${mins} minute${mins === 1 ? '' : 's'}, ${who}.`);
  }
  return out;
}
// Checks once a minute (JARVIS_MEETING_NOTICE_MIN, default 5; 0 turns it off). Calendar is opened hidden once if it is not running,
// because asking it about events otherwise opens it in front.
function startMeetingNotices() {
  const lead = Number(process.env.JARVIS_MEETING_NOTICE_MIN ?? 5);
  if (!(lead > 0)) return;
  const said = new Set();
  let opened = false;
  const tick = async () => {
    try {
      if (!opened && !(await run('pgrep', ['-x', 'Calendar']).then(() => true, () => false))) { await run('open', ['-g', '-j', '-a', 'Calendar']); opened = true; return; }
      opened = true;
      for (const text of dueNotices(await eventsStartingSoon(lead + 1), Date.now(), lead, said, process.env.JARVIS_USER_NAME || 'sir')) events.emit('announce', text);
    } catch (e) { console.error(`[meetings] ${e.message}`); }
  };
  setTimeout(tick, 15000).unref?.();
  setInterval(tick, 60000).unref?.();
}

// ---- Apple Shortcuts: anything the user builds in the Shortcuts app becomes a voice command ("run Good Night"). ----
const execOut = (cmd, args, ms) => new Promise((resolve, reject) => execFile(cmd, args, { timeout: ms }, (err, out, errout) => {
  // `shortcuts run` exits 0 even when it fails, so its error text decides.
  const problem = String(errout || '').trim();
  if (err || /^Error:/m.test(problem)) reject(new Error((problem || err.message).replace(/^Error:\s*/, '').split('\n')[0]));
  else resolve(String(out));
}));
let shortcutCache = { at: 0, names: [] };
const shortcutNames = async () => {
  if (Date.now() - shortcutCache.at > 60000) shortcutCache = { at: Date.now(), names: (await execOut('shortcuts', ['list'], 15000)).split('\n').map((s) => s.trim()).filter(Boolean) };
  return shortcutCache.names;
};
// Which shortcut was meant: the exact name (spaces and case aside), else the only one whose name contains what was said, else the closest sounding.
function pickShortcut(said, names) {
  const sq = (t) => String(t).toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
  const q = sq(String(said).replace(/\bshortcut\b/gi, ''));
  if (!q) return { none: true };
  const exact = names.find((n) => sq(n) === q);
  if (exact) return { name: exact };
  const part = names.filter((n) => sq(n).includes(q) || q.includes(sq(n)));
  if (part.length === 1) return { name: part[0] };
  if (part.length > 1) return { ambiguous: part };
  const near = closest(said, names);
  return near ? { name: near } : { none: true };
}
// The name is all Jarvis can see of what a shortcut does: these ones wait for the user's yes.
const RISKY_SHORTCUT = /\b(send|message|text|mail|email|call|delete|remove|erase|clear|post|publish|tweet|share|pay|buy|order|transfer|upload|unlock|open (the )?(door|garage|gate))/i;

const fn = (name, description, properties = {}, required = []) => ({
  type: 'function',
  function: { name, description, parameters: { type: 'object', properties, required } },
});

const tools = {
  open_app: {
    def: fn('open_app', 'Open a Mac application by name, e.g. "Spotify".', { name: { type: 'string' } }, ['name']),
    run: async ({ name }) => {
      if (/[\/\\]/.test(name)) throw new Error('Say the name of the app, not a path: I do not start programs by location.'); // `open -a` would run any .app on disk
      // `open -a` needs the exact app name ("Google Chrome"), but people say "Chrome", and speech recognition says "Clawed" for
      // "Claude": fall back to a partial match, then to the app that sounds most like it.
      try { await run('open', ['-a', name]); return `Opened ${name}.`; } catch (e) {
        const q = name.toLowerCase().replace(/\.app$/, '');
        const dirs = ['/Applications', '/System/Applications', '/System/Applications/Utilities', '/Applications/Utilities', path.join(os.homedir(), 'Applications')];
        const apps = dirs.flatMap((d) => { try { return fs.readdirSync(d).filter((f) => f.endsWith('.app')).map((f) => f.slice(0, -4)); } catch { return []; } });
        const match = apps.filter((a) => a.toLowerCase().includes(q)).sort((a, b) => a.length - b.length)[0] || closest(name, apps);
        if (!match) throw e;
        await run('open', ['-a', match]);
        return `Opened ${match}.`;
      }
    },
  },
  open_url: {
    def: fn('open_url', 'Open an http(s) URL in the browser the user is working in, or in the browser they name.', { url: { type: 'string' }, browser: { type: 'string', description: 'only if the user named a browser, e.g. "Safari"' } }, ['url']),
    run: async ({ url, browser: said }) => {
      if (!/^https?:\/\//i.test(url)) throw new Error('Only http(s) URLs are allowed.');
      const b = await browser.current(said);
      await browser.openIn(url, b);
      return `Opened ${url}${b ? ` in ${b}` : ''}.`;
    },
  },
  weather: {
    def: fn('weather', 'Get current weather and today/tomorrow forecast for a city. Omit city to use the user\'s default city.', { city: { type: 'string' } }),
    run: async ({ city }) => {
      const name = city || process.env.JARVIS_CITY;
      if (!name) throw new Error('No city given and JARVIS_CITY is not set in .env.');
      const geo = (await (await getJSON(`https://geocoding-api.open-meteo.com/v1/search?count=1&name=${encodeURIComponent(name)}`)).json()).results?.[0];
      if (!geo) throw new Error(`Could not find a place called ${name}.`);
      const f = await (await getJSON(`https://api.open-meteo.com/v1/forecast?latitude=${geo.latitude}&longitude=${geo.longitude}&timezone=auto&forecast_days=2` +
        '&current=temperature_2m,apparent_temperature,relative_humidity_2m,weather_code,wind_speed_10m' +
        '&daily=temperature_2m_max,temperature_2m_min,precipitation_probability_max,weather_code')).json();
      const c = f.current, d = f.daily;
      const day = (i) => `${WEATHER[d.weather_code[i]] || 'unknown'}, ${d.temperature_2m_min[i]} to ${d.temperature_2m_max[i]}°C, ${d.precipitation_probability_max[i]}% chance of rain`;
      return `${geo.name}, ${geo.country}: now ${c.temperature_2m}°C (feels ${c.apparent_temperature}°C), ${WEATHER[c.weather_code] || 'unknown'}, humidity ${c.relative_humidity_2m}%, wind ${c.wind_speed_10m} km/h. Today: ${day(0)}. Tomorrow: ${day(1)}.`;
    },
  },
  news: {
    def: fn('news', 'Get the latest news headlines, optionally about a topic. Use for any question about recent events, sports results, or "what is happening".',
      { topic: { type: 'string' } }),
    run: async ({ topic }) => {
      const base = topic ? `https://news.google.com/rss/search?q=${encodeURIComponent(topic)}&` : 'https://news.google.com/rss?';
      const xml = await (await getJSON(base + 'hl=en-IN&gl=IN&ceid=IN:en')).text();
      const items = [...xml.matchAll(/<item>[\s\S]*?<title>([\s\S]*?)<\/title>[\s\S]*?<pubDate>([\s\S]*?)<\/pubDate>/g)].slice(0, 6);
      if (!items.length) return 'No headlines found.';
      return items.map((m) => `${decode(m[1])} (${m[2].slice(0, 16)})`).join('\n');
    },
  },
  wikipedia: {
    def: fn('wikipedia', 'Look up facts about a person, place, thing or concept on Wikipedia. Use for general knowledge you are unsure of.', { query: { type: 'string' } }, ['query']),
    run: async ({ query }) => {
      const hit = (await (await getJSON(`https://en.wikipedia.org/w/api.php?action=query&list=search&srlimit=1&format=json&srsearch=${encodeURIComponent(query)}`)).json()).query.search[0];
      if (!hit) return 'Nothing found on Wikipedia.';
      const sum = await (await getJSON(`https://en.wikipedia.org/api/rest_v1/page/summary/${encodeURIComponent(hit.title)}`)).json();
      return `${sum.title}: ${sum.extract}`.slice(0, 1500);
    },
  },
  look_at_screen: {
    def: fn('look_at_screen', 'Take a screenshot of the user\'s screen and answer a question about it. Use whenever they say "this", "what am I looking at", "read my screen", "help with this error", etc.',
      { question: { type: 'string', description: 'What to find out about the screen' } }, ['question']),
    run: ({ question }) => describeScreen(question),
  },
  set_volume: {
    def: fn('set_volume', 'Set the system output volume to a level 0-100, or change it by an amount (+12 = a bit louder, -12 = a bit quieter). Give level OR change.', { level: { type: 'number' }, change: { type: 'number' } }),
    run: async ({ level, change }) => {
      if (!Number.isFinite(Number(level))) {
        if (!Number.isFinite(Number(change))) throw new Error('Say what level, or how much louder or quieter.');
        // One script: read, adjust and set (two separate scripts cost twice the start-up time).
        return `Volume set to ${await osa('on run argv\nset v to (output volume of (get volume settings)) + (item 1 of argv as integer) - 1000\nif v > 100 then set v to 100\nif v < 0 then set v to 0\nset volume output volume v\nreturn v\nend run', String(Math.round(Number(change)) + 1000))}.`; // +1000: osascript reads a leading minus as an option
      }
      const n = Math.max(0, Math.min(100, Math.round(Number(level))));
      await osa('on run argv\nset volume output volume (item 1 of argv as integer)\nend run', String(n));
      return `Volume set to ${n}.`;
    },
  },
  set_mute: {
    def: fn('set_mute', 'Mute or unmute system audio.', { muted: { type: 'boolean' } }, ['muted']),
    run: async ({ muted }) => {
      await osa(`set volume ${muted ? 'with' : 'without'} output muted`);
      return muted ? 'Muted.' : 'Unmuted.';
    },
  },
  lock_screen: {
    def: fn('lock_screen', 'Turn the display off (locks the Mac if it requires a password immediately after sleep).'),
    run: async () => { await run('pmset', ['displaysleepnow']); return 'Display off.'; },
  },
  get_clipboard: {
    def: fn('get_clipboard', 'Read the current clipboard text.'),
    run: async () => (await run('pbpaste', [])).slice(0, 2000) || 'The clipboard is empty.',
  },
  set_clipboard: {
    def: fn('set_clipboard', 'Put text on the clipboard.', { text: { type: 'string' } }, ['text']),
    run: async ({ text }) => {
      await osa('on run argv\nset the clipboard to (item 1 of argv)\nend run', text);
      return 'Copied.';
    },
  },
  calendar_events: {
    def: fn('calendar_events', 'List calendar events from the start of today through the next N days (1 = today only).',
      { days: { type: 'number' } }, ['days']),
    run: async ({ days }) => calendarEvents(days),
  },
  list_reminders: {
    def: fn('list_reminders', 'List incomplete reminders, with their time when they have one.'),
    run: async () => (await osa(`tell application "Reminders"
set out to ""
repeat with r in (reminders whose completed is false)
  set itemText to name of r
  try
    set d to due date of r
    if d is not missing value then set itemText to itemText & " (due " & (d as string) & ")"
  end try
  set out to out & itemText & linefeed
end repeat
return out
end tell`)) || 'No open reminders.',
  },
  add_reminder: {
    def: fn('add_reminder', 'Add a reminder to the Reminders app (it syncs to the iPhone). With `at`, it alerts at that local time: "remind me at 6 to call Maa", "remind me tomorrow morning to pay rent".',
      { title: { type: 'string', description: 'what to remember, e.g. "Call Maa"' }, at: { type: 'string', description: 'local time YYYY-MM-DDTHH:MM, only when the user gave a time or day' } }, ['title']),
    run: async ({ title, at }) => {
      const name = String(title || '').trim().slice(0, 200);
      if (!name) throw new Error('What should the reminder say?');
      const when = at ? localTime(at) : null;
      const make = () => (when
        ? osa(`on run argv\n${AS_DATE}\ntell application "Reminders"\nset r to make new reminder with properties {name:(item 1 of argv), due date:d, remind me date:d}\nreturn id of r\nend tell\nend run`, name, ...when.args)
        : osa('on run argv\ntell application "Reminders"\nset r to make new reminder with properties {name:(item 1 of argv)}\nreturn id of r\nend tell\nend run', name));
      keepReminder(name, await make(), make);
      return when ? `Reminder added: ${name}, alerting ${spokenTime(when.date)}.` : `Reminder added: ${name} (no time).`;
    },
  },
  add_calendar_event: {
    def: fn('add_calendar_event', 'Add an event to the Calendar app at a local time: "add a meeting with Rishabh tomorrow at 3", "block 2 hours on Friday at 10 for the launch video". No invitations are sent.',
      { title: { type: 'string' }, start: { type: 'string', description: 'local time YYYY-MM-DDTHH:MM' }, minutes: { type: 'number', description: 'length, default 60' } }, ['title', 'start']),
    run: async ({ title, start, minutes }) => {
      const name = String(title || '').trim().slice(0, 200);
      if (!name) throw new Error('What is the event called?');
      const when = localTime(start);
      const length = Math.round(Number(minutes) || 60);
      if (!(length >= 5 && length <= 24 * 60)) throw new Error('An event can last from 5 minutes to a day.');
      const [cal, uid] = (await osa(`on run argv\n${AS_DATE}\nset e to d + (item 6 of argv as integer) * minutes
tell application "Calendar"
  set cal to first calendar whose writable is true
  set ev to make new event at end of events of cal with properties {summary:(item 1 of argv), start date:d, end date:e}
  return (name of cal) & (ASCII character 9) & (uid of ev)
end tell\nend run`, name, ...when.args, String(length))).split('\t');
      if (uid) saveAdded([...loadAdded(), { uid, title: name, start: when.date.getTime(), minutes: length, cal }]);
      return `Event added to the ${cal} calendar: ${name}, ${spokenTime(when.date)}, ${durationWords(length)}.`;
    },
  },
  delete_calendar_event: {
    def: fn('delete_calendar_event', 'Delete an event from the Calendar app. It always asks the user first, naming the event, its day, time and length. For an event Jarvis added: "delete the one I just added" / "the last one" -> recent 1, "delete the previous one" / "the one before" -> recent 2. Otherwise give its title, and its day when the user says one.',
      { recent: { type: 'number', description: '1 = the event Jarvis added last, 2 = the one before it' }, title: { type: 'string' }, day: { type: 'string', description: 'YYYY-MM-DD, only if the user gave a day' } }),
    run: async ({ recent, title, day }) => {
      let target;
      if (Number(recent) >= 1) {
        const list = loadAdded();
        target = pickAdded(list, Number(recent));
        if (!target) throw new Error(list.length ? `I have only added ${list.length} event${list.length === 1 ? '' : 's'}, so there is no number ${Math.round(Number(recent))} to delete.` : 'I have not added any events I could delete. Ask the user which event, by name.');
        if (!(await findEventByUid(target.uid))) { saveAdded(loadAdded().filter((e) => e.uid !== target.uid)); throw new Error(`"${target.title}" is no longer in your calendar, so there is nothing to delete.`); }
      } else {
        const name = String(title || '').trim();
        if (!name) throw new Error('Which event? Ask the user for its name, or whether they mean the one Jarvis added last.');
        const hits = await findEventsNamed(name, day);
        if (!hits.length) throw new Error(`I found no event called "${name}"${day ? ` on ${day}` : ' in the next 30 days'}.`);
        const same = hits.every((h) => h.title === hits[0].title && h.start === hits[0].start && h.minutes === hits[0].minutes);
        if (hits.length > 1 && !same) throw new Error(`Several events match: ${hits.slice(0, 5).map(describeEvent).join('; ')}. Ask the user which one.`);
        const added = loadAdded();
        target = [...hits].sort((a, b) => added.findIndex((e) => e.uid === b.uid) - added.findIndex((e) => e.uid === a.uid))[0]; // identical copies: the one added last
      }
      return control.confirm(`Delete ${describeEvent(target)}.`, async () => {
        const gone = await osa(`on run argv\ntell application "Calendar"
  repeat with c in calendars
    if writable of c then
      set hits to (every event of c whose uid is (item 1 of argv))
      if (count of hits) > 0 then
        delete item 1 of hits
        return "deleted"
      end if
    end if
  end repeat
end tell
return "missing"\nend run`, target.uid);
        saveAdded(loadAdded().filter((e) => e.uid !== target.uid));
        return gone === 'deleted' ? `Deleted ${target.title}.` : `${target.title} was already gone.`;
      }, async () => `calendar|${target.uid}`, `Delete “${target.title}”, ${spokenTime(new Date(target.start))}, ${durationWords(target.minutes)}${target.cal ? `, from your ${target.cal} calendar` : ''}?`);
    },
  },
  gmail_unread: {
    def: fn('gmail_unread', 'Check the unread emails of Gmail as shown in Google Chrome (the browser Gmail the user sees). Use whenever the user says Gmail, Chrome or the browser. It opens Gmail if needed.'),
    run: async () => {
      // One script: find the Gmail tab, make sure it is on the inbox, read its title ("Inbox (3) - you@gmail.com" carries the unread count)
      // and try to read the unread rows from the page itself (needs Chrome's "Allow JavaScript from Apple Events").
      const rowsJs = "(() => [...document.querySelectorAll('tr.zE')].slice(0, 8).map((r) => { const s = r.querySelector('.yW span, .zF'); const sub = r.querySelector('.bog'); return (s ? (s.getAttribute('name') || s.textContent) : '?') + ': ' + (sub ? sub.textContent : ''); }).join('\\n'))()";
      const find = () => osa(`on run argv
tell application "Google Chrome"
  repeat with w in windows
    repeat with t in tabs of w
      if URL of t contains "mail.google.com" then
        if URL of t does not contain "#inbox" then
          set URL of t to "https://mail.google.com/mail/u/0/#inbox"
          delay 2
        end if
        set found to ""
        try
          set found to execute t javascript (item 1 of argv)
        on error
          set found to "JSERR"
        end try
        return (title of t) & linefeed & "###" & linefeed & found
      end if
    end repeat
  end repeat
end tell
return "NOTAB"
end run`, rowsJs);
      let out = await find();
      if (out === 'NOTAB') { // not open yet: open it and wait for the page
        await run('open', ['https://mail.google.com/mail/u/0/#inbox']);
        for (let i = 0; i < 12 && out === 'NOTAB'; i++) { await new Promise((r) => setTimeout(r, 1000)); out = await find(); }
        if (out === 'NOTAB') throw new Error('I could not open Gmail in Chrome.');
      }
      const [title, , rows = ''] = out.split('\n');
      const count = Number((title.match(/\((\d+)\)/) || [])[1] || 0);
      if (count === 0) return 'Gmail shows no unread emails in the inbox.';
      if (rows && rows !== 'JSERR') return `Gmail has ${count} unread in the inbox:\n${rows}`;
      // Cannot read the page: look at it instead.
      await run('osascript', ['-e', 'tell application "Google Chrome" to activate']);
      await new Promise((r) => setTimeout(r, 800));
      const seen = await describeScreen(`This is a Gmail inbox. Exactly ${Math.min(count, 5)} emails are unread: their rows are in bold, normally at the top. List only those, as "sender: subject".`);
      return `Gmail shows ${count} unread in the inbox (the count is exact). The senders and subjects below were read off the screen and may be slightly wrong; to read them exactly, the user can turn on View > Developer > Allow JavaScript from Apple Events in Chrome. On screen: ${seen}`;
    },
  },
  unread_mail: {
    def: fn('unread_mail', 'Count unread emails in the macOS Mail app and list the 5 most recent senders and subjects. Only the Mail app: for Gmail in the browser use gmail_unread.'),
    run: async () => osa(`tell application "Mail"
set out to (unread count of inbox as string) & " unread" & linefeed
set msgs to (messages of inbox whose read status is false)
repeat with i from 1 to (count of msgs)
  if i > 5 then exit repeat
  set m to item i of msgs
  set out to out & (sender of m) & ": " & (subject of m) & linefeed
end repeat
return out
end tell`),
  },
};

// Timers and other things that happen later reach the voice through these events (main.js listens for 'announce').
const events = new EventEmitter();
const browser = require('./browsers')({ run, osa });
const control = require('./control')({ run, osa, fn, browser });
for (const t of Object.values(control.tools)) t.group = 'control';
Object.assign(tools, control.tools, require('./memory').tools(fn), require('./extras')({ run, osa, fn, confirm: control.confirm, events, browser, getTool: (name) => tools[name] }));
Object.assign(tools, require('./youtube')({ fn, browser }));

// Air quality. With a free WAQI token (https://aqicn.org/data-platform/token/, JARVIS_WAQI_TOKEN in .env) it reads real
// monitoring stations, which is what people quote for Delhi. Without one it uses Open-Meteo's free satellite/model estimate,
// which usually reads LOWER than the stations in heavily polluted cities, and says so.
const AQI_BAND = (n) => (n <= 50 ? 'good' : n <= 100 ? 'moderate' : n <= 150 ? 'unhealthy for sensitive groups' : n <= 200 ? 'unhealthy' : n <= 300 ? 'very unhealthy' : 'hazardous');
tools.air_quality = {
  readOnly: true,
  def: fn('air_quality', 'Get the real air quality (AQI, PM2.5) of a city. ALWAYS use this for any AQI, pollution or air question: never guess a number. Omit city for the default city.', { city: { type: 'string' } }),
  run: async ({ city }) => {
    const name = city || process.env.JARVIS_CITY;
    if (!name) throw new Error('No city given and JARVIS_CITY is not set in .env.');
    const token = process.env.JARVIS_WAQI_TOKEN;
    if (token) {
      try {
        const j = await (await getJSON(`https://api.waqi.info/feed/${encodeURIComponent(name)}/?token=${encodeURIComponent(token)}`)).json();
        if (j.status === 'ok' && Number.isFinite(Number(j.data?.aqi))) {
          const d = j.data, n = Number(d.aqi);
          return `${name} air quality from the monitoring station "${d.city?.name || name}": AQI ${n} (${AQI_BAND(n)}), main pollutant ${d.dominentpol || 'unknown'}${d.iaqi?.pm25 ? `, PM2.5 index ${d.iaqi.pm25.v}` : ''}. Reading time: ${d.time?.s || 'unknown'}. Scale: US EPA, up to 500.`;
        }
      } catch { /* fall through to the model estimate */ }
    }
    const geo = (await (await getJSON(`https://geocoding-api.open-meteo.com/v1/search?count=1&name=${encodeURIComponent(name)}`)).json()).results?.[0];
    if (!geo) throw new Error(`Could not find a place called ${name}.`);
    const c = (await (await getJSON(`https://air-quality-api.open-meteo.com/v1/air-quality?latitude=${geo.latitude}&longitude=${geo.longitude}&timezone=auto&current=us_aqi,pm2_5,pm10`)).json()).current;
    if (!Number.isFinite(c?.us_aqi)) throw new Error('No air quality data came back.');
    return `${geo.name} air quality (a satellite and model ESTIMATE, not a ground station): US AQI ${c.us_aqi} (${AQI_BAND(c.us_aqi)}), PM2.5 ${c.pm2_5} µg/m³, PM10 ${c.pm10} µg/m³. Tell the user this is an estimate and that street-level monitors in polluted cities, Delhi especially, often read considerably higher${token ? '' : '; a free station-based source needs JARVIS_WAQI_TOKEN in .env'}.`;
  },
};
tools.web_search = {
  def: fn('web_search', 'ONLY to put a Google results page on the user\'s screen when they ask to see it (in the browser they are working in, or the one they name). It returns no results to you. To answer a question yourself use search_web, air_quality, weather, news or wikipedia.',
    { query: { type: 'string' }, browser: { type: 'string', description: 'only if the user named a browser, e.g. "Safari"' } }, ['query']),
  run: async ({ query, browser: said }) => {
    const b = await browser.current(said);
    await browser.openIn('https://www.google.com/search?q=' + encodeURIComponent(query), b);
    return `Opened a Google results page for "${query}"${b ? ` in ${b}` : ''} on the user's screen. I have NOT read it, so I know nothing from it: never answer a question from this. For an answer use search_web, weather, air_quality, news or wikipedia.`;
  },
};

tools.list_shortcuts = {
  readOnly: true,
  def: fn('list_shortcuts', "List the user's Apple Shortcuts by name."),
  run: async () => { const n = await shortcutNames(); return n.length ? n.join('\n') : 'There are no shortcuts yet. The user can make them in the Shortcuts app.'; },
};
tools.run_shortcut = {
  def: fn('run_shortcut', 'Run one of the user\'s Apple Shortcuts by name ("run Good Night", "turn on focus mode" when a shortcut does that). Pass input only if the shortcut needs text. If unsure of the name, call list_shortcuts first. Ones that sound like they send, pay or delete ask the user first.',
    { name: { type: 'string' }, input: { type: 'string', description: 'text to hand to the shortcut, only if needed' } }, ['name']),
  run: async ({ name, input }) => {
    const names = await shortcutNames();
    const pick = pickShortcut(name, names);
    if (pick.ambiguous) throw new Error(`Several shortcuts match "${name}": ${pick.ambiguous.slice(0, 5).join(', ')}. Ask the user which one.`);
    if (pick.none) throw new Error(`There is no shortcut called "${name}". The user's shortcuts: ${names.slice(0, 15).join(', ') || 'none yet'}.`);
    const go = async () => {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-shortcut-'));
      try {
        const args = ['run', pick.name, '--output-path', path.join(dir, 'out.txt'), '--output-type', 'public.plain-text'];
        if (input) { fs.writeFileSync(path.join(dir, 'in.txt'), String(input)); args.push('--input-path', path.join(dir, 'in.txt')); }
        await execOut('shortcuts', args, 60000);
        let said = '';
        try { said = fs.readFileSync(path.join(dir, 'out.txt'), 'utf8').trim().slice(0, 1000); } catch { /* the shortcut returned nothing */ }
        return said ? `The shortcut "${pick.name}" returned: ${said}` : `Ran the shortcut "${pick.name}".`;
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    };
    return RISKY_SHORTCUT.test(pick.name) ? control.confirm(`Run the shortcut "${pick.name}".`, go, async () => 'shortcuts') : go();
  },
};

// Internal checks for the fast paths (local.js). Never sent to the model.
tools.__front_app = { hidden: true, def: fn('__front_app', 'internal'), run: () => osa('tell application "System Events" to get name of first application process whose frontmost is true') };
tools.__discord_running = { hidden: true, def: fn('__discord_running', 'internal'), run: () => run('pgrep', ['-x', 'Discord']).then(() => 'yes', () => 'no') };
tools.__shortcut_named = { hidden: true, def: fn('__shortcut_named', 'internal'), run: async ({ name }) => { const n = (await shortcutNames()).find((s) => s.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '') === String(name).toLowerCase().replace(/[^\p{L}\p{N}]/gu, '')); return n || ''; } };
tools.__music_open = { hidden: true, def: fn('__music_open', 'internal'), run: async () => ((await Promise.all(['Spotify', 'Music'].map((a) => run('pgrep', ['-x', a]).then(() => true, () => false)))).some(Boolean) ? 'yes' : 'no') };

// One call for "what's my day": every part is fetched at once, and a part that fails is just left out.
tools.daily_briefing = {
  readOnly: true,
  def: fn('daily_briefing', 'A briefing for the day in one call: today\'s calendar, open reminders, the weather and top headlines. Use for "brief me", "what\'s my day", "good morning".'),
  run: async () => {
    const parts = [['Calendar today', () => tools.calendar_events.run({ days: 1 })], ['Reminders', () => tools.list_reminders.run()],
      ['Weather', () => (process.env.JARVIS_CITY ? tools.weather.run({}) : Promise.reject(new Error('unknown: no home city is set (JARVIS_CITY in .env), so do not mention the weather')))],
      ['Headlines', async () => (await tools.news.run({})).split('\n').slice(0, 3).join('\n')]];
    const limit = (p) => Promise.race([p, new Promise((_, no) => setTimeout(() => no(new Error('unavailable: it took too long')), 12000).unref())]);
    const got = await Promise.allSettled(parts.map(([, f]) => limit(f())));
    // A missing part is said to be missing: left out, the model tends to invent it (it once made up the weather).
    return got.map((r, i) => `${parts[i][0]}: ${r.status === 'fulfilled' ? r.value : r.reason.message}`).join('\n\n');
  },
};
for (const name of ['weather', 'news', 'wikipedia', 'look_at_screen', 'get_clipboard', 'calendar_events', 'list_reminders', 'gmail_unread', 'unread_mail', 'list_memories']) tools[name].readOnly = true;

// Tool groups the brain can leave out of a request. Core tools (no group) are always sent. A group is sent when the request
// (or the one before it, for follow-ups such as "and the second one?") sounds like it, or when the model calls use_tools.
const GROUPS = {
  control: /rewrite|rephrase|polite|grammar|spelling|translate|shorten|formal|selected|selection|imessage|\bsms\b|discord|\bmute me\b|deafen|\bvoice (call|channel)\b|whats ?app|chat|message|\btype\b|\bwrite\b|\btext\b|press|click|\btabs?\b|chrome|safari|brave|browser|\bkeys?\b|send|reply|button|scroll|bhej|likh|dabao|khol/i,
  github: /git ?hub|\brepos?\b|repositor|pull request|\bprs?\b|\bissues?\b|commit|\bci\b|\bbuild\b|workflow|pipeline|notification/i,
  files: /\bfiles?\b|folder|document|\bpdf\b|resume|\bcv\b|\bdocs?\b|download|desktop|finder|spreadsheet|notes? file|\.(txt|md|pdf|docx?)\b/i,
  media: /music|song|\bplay|pause|resume|\bskip|next track|previous|\btrack|spotify|playing|album|artist|playlist|gaana|gana|youtube|channel|\bvideos?\b|\bwatch|shorts|\b(first|second|third|fourth|fifth)\b/i,
  web: /\bpage\b|article|website|\bsite\b|\blink\b|summar|search|look up|google|price|cost|latest|internet|online|review|how (do|to|can)|\bvs\b|compare/i,
  system: /battery|charge|disk|storage|space|uptime|dark mode|light mode|timer|alarm|remind me in|minutes?\b|seconds?\b|calculat|percent|\bplus\b|\bminus\b|\btimes\b|divided|\d\s*[-+*/x%^]\s*\d|\d\s*%|how much is|square root|memory|ram\b/i,
};
const groupsFor = (text) => new Set(Object.keys(GROUPS).filter((g) => GROUPS[g].test(text)));
const definitionsFor = (groups) => Object.values(tools).filter((t) => !t.hidden && (!t.group || groups.has(t.group))).map((t) => t.def);
const isReadOnly = (name) => !!tools[name]?.readOnly;

const definitions = Object.values(tools).filter((t) => !t.hidden).map((t) => t.def);

// Never throws: a failure becomes text the model can tell the user about.
async function runTool(name, args) {
  try {
    if (!tools[name]) throw new Error(`Unknown tool ${name}`);
    return await tools[name].run(args || {});
  } catch (e) {
    return `Error: ${e.message}`;
  }
}

module.exports = { pickAdded, durationWords, startMeetingNotices, dueNotices, eventsStartingSoon, keepReminder, localTime, pickShortcut, RISKY_SHORTCUT, browser, definitions, definitionsFor, groupsFor, GROUPS, isReadOnly, runTool, takePending: control.takePending, events };
