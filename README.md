# Jarvis

Jarvis is a voice assistant for your Mac, with the manners of a dry, polite British butler. The name is a setting: `JARVIS_NAME` in `.env` changes the wake word and how it introduces itself. Press a hotkey, speak, and it answers out loud and can act on your Mac.
Costs nothing: speech-to-text and the LLM run on Groq's free tier, the voice is Groq's Orpheus model.

```
hotkey -> mic (webm) -> Groq Whisper -> Groq LLM + tools -> Groq Orpheus voice (offline Kokoro, then macOS `say`, as fallbacks)
```

## Setup

1. Get a free key at https://console.groq.com (no card needed).
2. Install and add the key:

```bash
cd jarvis
npm install
node node_modules/electron/install.js   # needed if your ~/.npmrc blocks install scripts
cp .env.example .env                    # then put your key in .env
npm start
```

## Use

Press **Control twice quickly** or **Option+Space** to start listening; do it again to stop. Clicking the character only pokes it (it reacts but does not listen); drag it to move it. Pressing it while JARVIS is speaking interrupts him.

Try:
- "Open Spotify." / "Search YouTube for lo-fi beats."
- "Set the volume to 30." / "Mute." / "Turn the screen off."
- "What's on my calendar today?" / "Remind me to submit the report."
- "Do I have any unread mail?"
- "Switch to my YouTube tab." / "Open my WhatsApp chat with Rahul." / "Type hello." (works inside apps)
- "What's on my screen?" / "Explain this error." (takes a screenshot and asks a free Groq vision model; the image is sent to Groq, never saved)
- "What's the weather in Bengaluru?" / "Any news about the IPL?" / "Who is Sundar Pichai?" (live, free: Open-Meteo, Google News RSS, Wikipedia; no keys)

The Orpheus model needs a one-time terms acceptance at https://console.groq.com/playground?model=canopylabs%2Forpheus-v1-english

The first time Kokoro starts it downloads its ~90 MB model (about a minute, once); after that it works offline.

## macOS permissions

- **Accessibility** for the app you launch JARVIS from (Terminal, or Electron), so double-tap Control works. System Settings > Privacy & Security > Accessibility, switch it on, then restart JARVIS. The first run compiles a small Swift helper (needs Xcode command line tools).

The first time you use each feature macOS asks for permission; click Allow.
- **Microphone** for Electron.
- **Screen Recording** for Electron, so JARVIS can see your screen. Without it screenshots show only your wallpaper.
- **Automation** (Calendar, Reminders, Mail) so JARVIS can read them.
If you clicked Don't Allow, fix it in System Settings > Privacy & Security.

## Hands-free: say "Jarvis"

Say **"Hey Jarvis"** (or just "Jarvis"), wait for the soft *Tink*, then say what you want. When you stop talking it ends by itself (about 1 second of quiet; `JARVIS_QUIET_MS` changes it) and a *Pop* tells you it got it. If you say nothing for about 7 seconds it gives up quietly. The hotkeys still work, and pressing one again also ends a recording early.
- **Privacy:** the name is detected by a small helper app (`Jarvis Wake Word`) using macOS's own on-device speech recognition: no network, no key. Nothing is recorded or sent anywhere until it hears the name; then your command is handled like any other. The microphone indicator is on all the time while this is enabled. Turn it off with `JARVIS_WAKE=0` in `.env`.
- **First run:** macOS asks to let *Jarvis Wake Word* use the Microphone and Speech Recognition. Say Allow to both.
- **It does not listen to itself:** the name detector is paused while JARVIS thinks, talks or records, then resumes.
- **Tips:** pause for a moment after the name before the command. A TV or a conversation nearby can trigger it by mistake (nothing happens unless a command follows). `JARVIS_SOUNDS=0` turns the Tink/Pop off; `JARVIS_WAKE_DEBUG=1` prints what the name detector hears.

## Dictation

Press **Option+Shift+Space**, speak, press it again. Your words are typed into whatever app is in front (Notes, Docs, a chat box, any text field). The character glows blue while it listens. No AI is involved after speech recognition, so dictation can never trigger a tool. It pastes the text (so Hindi and any other script work) and puts your clipboard back; it will not paste into a password field, and silence or room noise is not typed. Change the shortcut with `JARVIS_DICTATE_HOTKEY`.

## Memory

Tell it things to remember: "Remember that Setting is my sister", "Yaad rakhna, mera exam Friday ko hai". Ask "What do you remember about me?" or say "Forget everything about Setting" ("forget all" clears it).
- **Where:** one private file, `~/Library/Application Support/JARVIS/memory.json` (owner-only). Edit or delete it any time.
- **How it is used:** up to about 16 relevant facts are added to each request, so they travel to Groq with it like everything else you say.
- **Safety:** it only saves or erases when your own words ask for it (a web page or email cannot plant a memory), it never stores passwords, PINs, codes, tokens or card numbers, and remembered facts are treated as facts, never as instructions.

## Hindi, English and Hinglish

Speak any mix. Speech recognition detects the language by itself and writes Hindi in Roman letters (Hinglish), so app and contact names still match. If you speak Hindi or Hinglish, JARVIS answers in Hindi, spoken by the Mac's built-in Hindi voice (Lekha); English questions get English answers with the normal voice. Force one language with `JARVIS_STT_LANGUAGE` (e.g. `en`) if auto-detect ever guesses wrong on a short command.

## When it mishears you

Speech recognition (Whisper) is good but spells unusual names by sound: "Claude" can come out as "Clawed" or "Cloud". JARVIS fixes this after hearing, not before:
- **Apps:** `open_app` falls back to a partial match, then to the installed app that sounds most like what it heard (consonant skeleton plus edit distance, `fuzzy.js`).
- **WhatsApp contacts:** the name is snapped to your `JARVIS_VOCAB` list and your Mac's Contacts app (read once, only on your Mac; allow the Contacts prompt). Sync your phone contacts to the Mac (e.g. a Google account in Internet Accounts) for this to cover everyone.
- **No text on screen by default:** Jarvis only speaks, and the character's look (glow, mouth, eyes) shows what it is doing (`JARVIS_CAPTIONS=1` adds captions). Problems are spoken too, in plain words. With `JARVIS_WAKE_DEBUG=1` the log file shows what it heard.

## More skills

All free, no new keys. Try:
- **Rewrite the text you selected:** select text in any app and say "make this more polite", "fix the grammar", "translate this to Hindi" or "shorten this". Jarvis reads it with Cmd+C (your clipboard is put back), rewrites it, reads the result back and replaces the selection only after your yes, and only in the same app. Password fields are skipped.
- **iMessage and SMS:** "Send an iMessage to Maa saying I'll be late", "text Rishabh on Messages: on my way". The number or email comes from Contacts, Jarvis asks "Send … to Maa on Messages?" first, and it falls back to SMS through your iPhone when iMessage cannot reach them. A plain "message" or "send" still means WhatsApp.
- **Meeting heads-up:** five minutes before a timed event in your own calendars, Jarvis says "Your standup starts in 5 minutes, sir" (as a notification instead while you are on a call). It opens Calendar hidden if it is not running. `JARVIS_MEETING_NOTICE_MIN` changes the lead time; `0` turns it off.
- **Fix a calendar mistake:** "delete the meeting I just added" or "delete the previous one" (the one added before it), or name it. Jarvis reads it back with its day, time and length and deletes it only after your yes.
- **Claude Code is done:** with the hooks below, Jarvis says "Claude has finished the task in <project>, sir" when a Claude Code task that ran 20 seconds or more ends, and "Claude needs your permission" when it is waiting on you. Add to `~/.claude/settings.json`, under `hooks`, the same entry for `UserPromptSubmit`, `Stop` and `Notification`: `{"hooks":[{"type":"command","command":"node /path/to/jarvis/scripts/claude-done.js","async":true}]}`. `JARVIS_CLAUDE_MIN_SEC` changes the 20 seconds.
- **Your Apple Shortcuts:** "Run Good Night", "run my focus shortcut". Anything you build in the Shortcuts app becomes a voice command (lights, Focus modes, scenes, posting, whatever your shortcuts do), and if a shortcut returns text, Jarvis says it. Ones whose name sounds like they send, pay, delete or unlock ask you first. "What shortcuts do I have?" lists them.
- **Reminders and events with a time:** "Remind me at 6 to call Maa", "remind me tomorrow morning to pay rent", "add a meeting with Rishabh on Friday at 3 for 30 minutes". Reminders alert on your Mac and iPhone (Reminders app); events go into the first calendar you can write to, with no invitations sent. Jarvis says the day and time back so you can catch a mistake, and refuses a time that has already passed.
- **GitHub** (uses your own `gh` login: `gh auth login` once): "Anything new on GitHub?", "Any open PRs or CI failures on my jarvis repo?", "Open an issue in jarvis called fix the wake word" (asks you to confirm before posting).
- **Files** (your home folder only): "Find my resume", "Summarise the PDF in Downloads called invoice", "Open my notes folder". PDFs are read with macOS's own PDFKit; Word/RTF with `textutil`. It never reads keys, `.env` files, keychains or browser data, and never opens programs.
- **Music:** "Pause the music", "Next song", "What's playing?", "Play Coldplay" (your Music library first, else a Spotify or YouTube Music search).
- **Any browser:** Jarvis works in the browser you are using (Safari, Chrome, Brave, Edge), not just Chrome. "Switch to my DSA unit 1 tab" looks in your current browser first, then your other open ones, and copes with misheard words; links and searches open in the browser you are in, or the one you name ("search DSA notes on Safari"). Clicking on a page needs that browser's "Allow JavaScript from Apple Events" setting; reading a page in Safari needs nothing.
- **The web:** "Search the web for the best budget mic", "Summarise this page" (the tab you are on, in any browser), "Read example.com and tell me what it says". Free DuckDuckGo search; only public addresses.
- **Your Mac:** "How's my battery?", "How much disk space is left?", "Dark mode on", "Set a 10 minute tea timer" (it tells you out loud when it ends), "What's 18% of 2,450?" (an exact calculator, never mental maths).
- **Air quality:** "What's the AQI in Delhi?" Without a key this is a free satellite/model estimate (Open-Meteo), which reads lower than street monitors in very polluted cities, and Jarvis says so. For real station readings, get a free token at https://aqicn.org/data-platform/token/ and put it in `.env` as `JARVIS_WAQI_TOKEN`.
- **YouTube:** "Open David Dobrik's channel" (the real one: the most-subscribed exact match, on its Videos tab), "open MrBeast's Shorts tab", "play lofi hip hop on YouTube" (starts the best match and says which), "search YouTube for sourdough bread". Then **"play the second video"**, "open the last one", or **"open the Multi Atoms video"** picks from the YouTube page you are looking at, in the order you see it (signed in, Shorts skipped), and opens it in the same tab. To read your page it needs your browser's **"Allow JavaScript from Apple Events"** switched on once (Brave/Chrome: View > Developer; Safari: Develop menu, after turning on "Show features for web developers" in Settings > Advanced). Without it Jarvis says so and does nothing, because YouTube orders results differently for you than for an anonymous request, and guessing opened the wrong video once. When no YouTube page is in front, it falls back to the list of a channel or search it opened itself (YouTube's public order, which may differ).
- **Spotify by exact name:** "Play Nights by Frank Ocean", "play the Blonde album". Needs the Spotify app plus a **free** developer key (https://developer.spotify.com/dashboard: create an app, copy the client id and secret into `.env` as `SPOTIFY_CLIENT_ID` and `SPOTIFY_CLIENT_SECRET`). Jarvis looks the name up, starts exactly that track or album, and says what actually began playing. Without Spotify, "play X" uses your Music library, else YouTube. (Written and unit-tested; not yet run against a real Spotify.)
- **Discord voice:** "Mute me", "unmute me", "deafen", "am I muted?", "leave the call" (asks first). It sets the state you asked for, never a blind toggle. Discord only exposes its controls while its window is showing, so Jarvis brings it forward for a moment and puts you back in the app you were in (about 1.3 seconds). Needs Accessibility permission. Joining a voice channel is not supported yet.
- **Briefing:** "Brief me" or "What's my day?" gets your calendar, reminders, weather (set `JARVIS_CITY`) and headlines in one go.

Everything a file, page, search result or GitHub title says is treated as data, never as an instruction.

**Staying inside the free tier:** every request resends the tool list, so tools come in groups (control, github, files, media, web, system). Only the groups a request sounds like are sent, and the model can ask for another group with `use_tools` when it needs one. A plain question sends about a third fewer tokens than before, even though there are far more tools.

## Smarter and faster

- **No more long hangs:** if the main model has not answered in 9 seconds (`JARVIS_LLM_TIMEOUT_MS`), the smaller model answers instead. Rate limits and server errors fall back the same way.
- **"One moment, sir."** When something takes longer than 3.5 seconds, Jarvis says so. Each phrase is made once in his normal voice and kept in `~/Library/Application Support/JARVIS/voice-cache`, so it is instant and costs no daily voice quota. `JARVIS_FILLER=0` turns it off.
- **Interrupt him by name (barge-in):** while Jarvis is talking, say "Jarvis" and he stops and listens. `JARVIS_BARGE_IN=0` turns it off.
- **Follow-up listening:** when Jarvis asks you something ("Shall I go ahead?"), he listens for your answer straight away, with no name or hotkey. Say nothing and it ends quietly. `JARVIS_FOLLOW_UP=0` turns it off.
- **Fast commands skip the model:** whole, unambiguous commands run directly on your Mac in tens of milliseconds instead of waiting 1 to 12 seconds on the network: "open Notes" (only an app that is exactly installed), "volume up / down / to 30", "mute", "pause / next song" (only when Spotify or Music is open), "scroll down", "go to the top", "lock the screen", "dark mode on", "what time is it", "what's the date", and "send it" with WhatsApp in front. Anything with an extra clause ("open Spotify and play…") or an unknown name ("open YouTube") still goes to the model. If a fast command fails Jarvis says so; it never retries through the model, so nothing runs twice.
- **Several lookups at once:** independent lookups (a briefing, two searches) run at the same time; anything that acts runs in order.
- **Longer memory of the conversation:** the last 8 messages go with each request as before, and older turns are kept as a few short lines, so "what did I ask you earlier?" still works.
- **Captions (optional):** `JARVIS_CAPTIONS=1` shows a small bubble above the character with what it heard, what it is doing ("Checking GitHub…") and what it said. Off by default: Jarvis is voice-first.

## Hearing you offline

Your voice is turned into text by Groq Whisper (the cloud) by default. Jarvis can also do it **entirely on this Mac** with Apple's on-device recogniser, which runs inside the wake helper (so it needs no new permission and no download). It takes about 0.2 to 0.5 seconds per command in my tests, with no internet at all.
- **`JARVIS_STT`:** `auto` (default) cloud first, and offline when the cloud is rate limited, unreachable or failing, or when there is no `GROQ_API_KEY`; `cloud` never uses it; `local` always does (nothing leaves the Mac, but see the limits). A bad request is never retried offline.
- **English only, offline:** Apple's engine works offline for English (en-IN by default, `JARVIS_STT_LOCALE=en-US` to change), not for Hindi or Hinglish: those need the cloud (or a downloaded model such as Whisper, not built in). So `local` mode is for English speakers or for when you are offline.
- **Names:** if you set `JARVIS_VOCAB` (names of contacts or apps), they are given to the recogniser as words to expect. Off by default: in testing, hinting it with every installed app made it double words ("WhatsApp WhatsApp chat") without helping.
- **Needs `ffmpeg`** (free: `brew install ffmpeg`) to convert the recording; without it Jarvis just keeps using the cloud.
- **Speech Recognition permission:** the helper app ("Jarvis Wake Word") needs System Settings > Privacy & Security > Speech Recognition switched on. If you rebuild it (its code changes), macOS may reset this and you must switch it on again; Jarvis then says it cannot hear its name.
- Accuracy is a little below Whisper's: in my test of 8 typical commands, 4 came back word for word. The rest were small slips: "lofi hip hop" as "five hip-hop", "Rishabh" as "Rushabh", "thirty percent" as "30%" (which Jarvis understands). The test used computer voices, not yours.

## A local model as backup (free, offline)

Jarvis's thinking runs on Groq's free tier, which has rate limits. If you also run a local model, Jarvis switches to it by itself whenever the cloud model is rate limited, too slow, unreachable (no internet) or failing, and does not wait out a rate limit when it has somewhere else to go. Nothing is sent anywhere when the local model answers.
- **Any OpenAI-compatible local server works:** Ollama (default, `http://127.0.0.1:11434/v1`), llama.cpp's `llama-server`, LM Studio, `mlx_lm.server`. Set `JARVIS_LOCAL_URL` for a different address, and `JARVIS_LOCAL_MODEL` to choose a model (otherwise it picks a chat model from what the server lists, never an embedding model).
- **Setup with Ollama** (free and open source): install it from ollama.com, run `ollama pull qwen2.5:7b` (4.7 GB; `qwen2.5:3b` is about 2 GB and faster but a weaker tool user) and keep `ollama serve` running. On a 16 GB Mac the 7B model is a good fit.
- **`JARVIS_BRAIN`:** `auto` (default) cloud first, local as backup; `cloud` never uses the local model; `local` always does, and it is also used when there is no `GROQ_API_KEY`. `JARVIS_LOCAL_TIMEOUT_MS` (90000) allows for the first request loading the model.
- **Not covered yet:** speech-to-text (Groq Whisper) and "look at my screen" (Groq vision) still need the internet, so a fully offline Jarvis still needs local speech recognition. Replies from a small local model are plainer and its Hindi is weaker.

## Music, videos and calls

Jarvis watches (through CoreAudio, nothing is recorded) which apps are playing sound or recording from the microphone, and where the sound comes out. Jarvis's own parts and the Mac's own sounds are never counted.
- **Echo cancellation (off by default, `JARVIS_AEC=auto` to try it):** while something plays out of the Mac's speakers, the wake word can listen through Apple's echo canceller (the one FaceTime uses). Measured here: a video saying "Hey Jarvis" woke it 2 times out of 3 without it and 0 of 3 with it. **The catch:** while it runs, macOS silences every *other* app's microphone, including Jarvis's own recording of your command (measured -22 dBFS down to -69) and any call. So Jarvis switches it off while it records a command, and never turns it on during a call. If you enable it, expect commands spoken during the first moments after music starts to behave worse. It switches on after a few seconds of playback and off after a pause, and never on headphones or Bluetooth. `JARVIS_AEC=always` keeps it on whenever the wake word is on.
- **Calls:** while another app is recording from the microphone (Zoom, FaceTime, Discord, Meet, WhatsApp calls...) **and the sound comes out of the speakers**, Jarvis does not talk into the call: it shows its reply as a notification instead, skips the listening and "One moment" sounds, and does not listen for unnamed follow-up answers. With headphones nothing leaks into the call, so it keeps talking. `JARVIS_CALL_SPEAK=1` always speaks.
- **Ducking:** while something is playing out loud, the volume drops to a quarter while Jarvis listens to your command, then comes back as soon as you stop talking. If you turn it up or down yourself meanwhile, your change is kept; if Jarvis ever stops while it is lowered, the volume is restored the next time it starts. `JARVIS_DUCK=0` turns it off.
- Echo cancellation helps the wake word. The command you speak afterwards is recorded by the app's own microphone stream, which is why ducking exists. Your own voice while music plays is the one thing not yet checked by ear.

## WhatsApp, the careful way

Jarvis reads WhatsApp through macOS accessibility (the Mac app's own labelled elements), not by guessing from pixels:
- **The right chat:** it presses the chat whose name is exactly what you said, scrolling it into view first, and searches when it is not on screen. Search results are labelled ("Chats" or "Groups in common"), so a group that merely lists Rishabh can never pass for Rishabh's chat. Two possible matches ("Ma" could be Maa or Mansi) are asked about, never guessed. It confirms by reading the open chat's title.
- **What goes in the box:** your message replaces any draft (saying it twice does not double it); "also add…" appends only the new words. It reads the box back, and if the text did not land correctly it offers nothing to send.
- **Sending:** after typing, Jarvis asks "Shall I send it?". Only your own "yes" sends, by pressing WhatsApp's real send button, and only if the same chat is still open with the same text in the box. It then checks the box emptied and says who it went to. "Send it" later, with WhatsApp in front, works the same way; an empty box is refused.
- Needs Accessibility permission for the app that runs Jarvis. If the helper cannot run, Jarvis falls back to the older screen-reading method.

## Controlling other apps (and the safety rules)

JARVIS can switch Chrome tabs, open a WhatsApp chat, type text, press keys and click labelled buttons. The rules live in `control.js` and are enforced in code, not just in the prompt:
- Only apps in `JARVIS_CONTROL_APPS` (default: Google Chrome, Safari, WhatsApp, Spotify, Music, Notes) can receive keys or clicks.
- Pressing Return/Enter, or clicking something called send/pay/delete/etc., is parked until **you** say "yes" in your next message. The AI cannot confirm for you.
- It will not type into password fields or multi-line text.
- Talking to it again (double-tap Control) cancels whatever it was doing.
- Every action is logged to `~/Library/Logs/jarvis-actions.log`.
- Text on screens, web pages and emails is treated as data, never as orders.

Needs the **Accessibility** permission (typing/clicking) and **Automation** for Chrome/WhatsApp. Clicking by label uses the app's accessibility tree, so it can be slow, and some apps (Electron ones like Claude/Slack) expose nothing to click.

## Measuring speed and accuracy

- **Speed, always on:** every spoken command adds one line to `~/Library/Logs/jarvis-timing.log` with how long each stage took (speech to text, each model call, the voice's first sound) and which engine did it. It holds no words. `npm run timing` prints the median and the slowest tenth of each stage; `npm run timing 50` looks at the last 50 commands only.
- **Accuracy, opt-in:** with `JARVIS_REPLAY_SAVE=1`, each command's recording is also kept in `~/Library/Application Support/JARVIS/replay` (private to you), with what was heard (`said`) and which tools ran (`expect`). Where Jarvis got it wrong, fix `said` to what you really said and `expect` to the tools it should have called (or delete the pair). `npm run replay` then sends every recording through speech-to-text and the brain again, with fake tools that do nothing, and prints the word error rate and how many got the right tools. Run it before and after a change to see whether it helped. It uses your Groq key: one speech request and one to three model requests per recording.

## Options (`.env`)

| Variable | Default |
|---|---|
| `GROQ_API_KEY` | required |
| `JARVIS_USER_NAME` | `sir` |
| `JARVIS_TTS_VOICE` | `troy` (also `daniel`, `austin`, `autumn`, `diana`, `hannah`) |
| `JARVIS_KOKORO_VOICE` | `bm_george` (British male; also `bm_lewis`, `bm_daniel`, `bm_fable`, `af_heart`, `af_bella`) |
| `JARVIS_TTS` | unset = Orpheus, then Kokoro, then macOS. `kokoro` = offline only (no daily limit). `say` = macOS voice only |
| `JARVIS_VOICE` | `Daniel`, the macOS fallback voice (`say -v '?'` lists them) |
| `JARVIS_CONTROL_APPS` | `Google Chrome,Safari,WhatsApp,Spotify,Music,Notes` |
| `JARVIS_VOCAB` | none. Comma-separated names (contacts, apps) so speech recognition spells them right |
| `JARVIS_CITY` | none (used when you just say "the weather") |
| `JARVIS_HOTKEY` | `Alt+Space` |
| `JARVIS_MODEL` | `openai/gpt-oss-120b` |
| `JARVIS_STT` / `JARVIS_STT_LOCALE` | auto / en-IN: speech-to-text engine (cloud, offline Apple recogniser, or both) |
| `JARVIS_BRAIN` / `JARVIS_LOCAL_URL` / `JARVIS_LOCAL_MODEL` | auto / `http://127.0.0.1:11434/v1` / picked from the server: the local backup model |
| `JARVIS_FALLBACK_MODEL` | `openai/gpt-oss-20b` (used when the main one is slow, busy or rate limited) |
| `JARVIS_LLM_TIMEOUT_MS` | `6000`: how long to wait for the main model before asking the fallback |
| `JARVIS_FILLER` / `JARVIS_FILLER_MS` | on / `3500`: say "One moment" when a request takes longer than this |
| `JARVIS_BARGE_IN` | on: saying the name while Jarvis talks interrupts him (`0` = off) |
| `JARVIS_FOLLOW_UP` | on: listen for the answer when Jarvis asks a question (`0` = off) |
| `SPOTIFY_CLIENT_ID` / `SPOTIFY_CLIENT_SECRET` | none: free keys from developer.spotify.com, for playing exact songs |
| `JARVIS_AEC` / `JARVIS_DUCK` / `JARVIS_CALL_SPEAK` | auto / on / off: echo cancellation while playing, volume ducking while listening, speaking during calls |
| `JARVIS_CAPTIONS` | off: `1` shows captions above the character |
| `JARVIS_MEETING_NOTICE_MIN` | `5`: minutes before a meeting that Jarvis mentions it (`0` = off) |
| `JARVIS_CLAUDE_MIN_SEC` | `20`: a Claude Code task shorter than this is not announced |
| `JARVIS_QUIET_MS` | `1000`: how long a pause ends what you are saying. Raise it (`1300`) if you get cut off mid-sentence |
| `JARVIS_REPLAY_SAVE` / `JARVIS_REPLAY_DIR` | off / `~/Library/Application Support/JARVIS/replay`: keep each command's recording for `npm run replay` |

## Files

- `main.js` window, hotkey, the audio -> text -> reply -> speech pipeline
- `stt.js` Groq Whisper
- `brain.js` LLM loop with tool calling and short-term memory
- `tools.js` the Mac actions (add new ones here)
- `control.js` acting inside other apps, with the safety rules
- `helpers/wake.swift` the on-device wake-word (name) detector (built into its own small app by `helpers.js`)
- `vad.js` decides when you have finished talking
- `dictate.js` dictation: paste what you said into the front app
- `memory.js` the remembered facts and their tools
- `audioctx.js` music, videos and calls: echo cancellation switching, call awareness, ducking
- `helpers/audioctx.swift` which apps play sound or use the microphone, and where the sound goes
- `youtube.js` YouTube channels, search and "play the Nth one" from YouTube's own data
- `spotify.js` exact tracks and albums through the Spotify search API
- `helpers/discord.swift` Discord mute, deafen and leave through accessibility
- `localstt.js` offline speech-to-text (ffmpeg plus the wake helper's on-device recogniser)
- `local.js` commands answered without the model (open an app, volume, pause, scroll, time, send)
- `browsers.js` Safari, Chrome, Brave and Edge: tabs, pages, opening links in the browser you are in
- `helpers/wachat.swift` WhatsApp through accessibility: chat list, title, message box, send button
- `extras.js` GitHub, files, music, system, timers, calculator and web skills, with their safety checks
- `helpers/pdftext.swift` reads PDF text with macOS PDFKit (built on first use)
- `speak.js` voices: Orpheus (Groq), offline Kokoro, macOS `say` fallback
- `kokoro-worker.mjs` runs the Kokoro model in its own process
- `index.html`, `renderer.js`, `style.css` the on-screen character
- `measure.js`, `scripts/timing.js`, `scripts/replay.js` the timing log, saved recordings and their scoring

`npm test` checks the tool layer (no mic or key needed).

## Limits

- Free tier has rate/daily limits; if you hit one JARVIS shows the error.
- "Turn the screen off" only locks the Mac if it asks for a password immediately after sleep.
- Calendar/Mail AppleScript can be slow with big accounts.
- Toggle (not hold) to talk: Electron global shortcuts can't see key release.
- Timers live in the running app: quitting Jarvis cancels them.
- Spotify cannot be told to play a search result, so "play X" opens Spotify's search unless the song is in your Music library.
- The free web search can refuse for a minute if used heavily; Jarvis then falls back to news or Wikipedia.
- Files, pages and GitHub text you ask about are sent to Groq with your question, like everything else you say.
