# Voice mode

Talk to a session's agent by voice, or dictate to it. Two buttons beside Send in every session's composer, and on the
start page: the **waveform** is voice mode (your speech is sent as messages, and the answers are read aloud sentence by
sentence), the **microphone with lines of text** is dictation (your speech is sent, nothing is read aloud). Everything runs on
the Pi's machine.

## For people

- **Voice mode:** tap the waveform. The first time, the browser asks for the microphone. Talking over an answer stops it; "stop"
  (or "be quiet", "never mind") stops the agent, too. While it is on, the agent is asked for short spoken answers.
- **Dictation:** tap the microphone with the lines of text. What you say is sent the same way, and the agent answers in writing.
  A message stops what the agent is doing; "stop" does, too.
- **While either is on** there is an orb and a plain microphone. The orb shows what goes on: listening (breathing), hearing you
  (green), the agent working (spinning amber), preparing speech (faint violet), speaking (violet). Tap it to end the mode;
  while an answer is read, the first tap only stops the reading. The microphone mutes (crossed out, red) and unmutes.
- **On the start page** your first words make the session, and it goes on there.
- **When is it sent?** After a pause, or, with **Smart** (Global's Settings → Speech service → End of speech), when you sound
  finished. What you break off in the middle ("No, I think um") waits for up to 10 seconds of silence and goes with what you
  say next. You can speak for as long as you like. With Smart a long talk is still sent in several messages, at the ends of its
  sentences; Fixed pause keeps it together better.
- **Your settings → Voice:** the language it speaks, the speed (Supertonic) and the pause before what you said is sent (with
  Smart: the longest one): yours, in every conversation and on every browser. The model and the voice are
  [the whole Pi's](#the-model-and-the-voice).
- **On a phone:** the tap that turns it on also unlocks the audio (iOS Safari plays audio only after a tap). The screen stays
  on meanwhile, where the browser can keep it on. If the browser holds the audio back (after a locked screen, or a page loaded
  again), the line under the composer says so and the next tap anywhere lets it play.
- Leaving a conversation suspends it; coming back starts it again until you turn it off, also after the page was loaded
  again or the plugin was updated. Closing the tab ends it.
- Nothing shows under the composer while it works; an error shows there in plain words until it is fixed.

## Install

Needs Pi Roam 1.13 or newer. On the Plugins page: **Add plugin**, with this repository's address:

```text
https://github.com/badlogic/pi-roam-voice
```

Or from a terminal on the Pi's machine:

```sh
pi-roam plugin install https://github.com/badlogic/pi-roam-voice
```

On Pi Roam 1.12 install version 0.4.3, the last one for it: `git:github.com/badlogic/pi-roam-voice@v0.4.3`. It stays at that
version; once your Pi is on 1.13, remove it and install the address above. Settings and voices stay.

That's all. Tap the waveform or the microphone in a session, tick what to download, and the Pi fetches it and starts listening.

The speech server's executable for the Pi's system (some 10 MB) is part of that download: a file CI built from `speech/` and
tried on a machine of its kind. It comes from this repository at a commit written in the source (`executables.ts`), and
it runs only when its length and sha256 are the ones written there.

The plugin has no runtime dependencies: Pi Roam, React and Elanor are the running Pi's.

## The speech server

Voice mode works with one speech server, `pi-speech`: speech to text with Silero VAD and Parakeet TDT 0.6B v3, text to
speech with Supertonic 3 or Qwen3-TTS 1.7B, on the CPU. The plugin runs its own (one executable per system), on the Pi's
machine or on another one. The **Speech service** (`badlogic.voice.speech`) says where: Global's Settings (Settings →
What is here, under Configuration).

### On this machine

The default. **On a fresh install nothing runs and nothing is downloaded** until an Admin of Global taps **Download**: at the
first tap on the microphone in any session, or in Global's Settings → Speech service. Both show the same list:

| | | |
| --- | --- | --- |
| Speech recognition | Parakeet, and what hears that you have finished; always needed | 0.8 GB |
| Supertonic | answers fastest | 0.4 GB |
| Qwen | warmer, from a recording | 2.0 GB |

- Everything ticked comes in one go, with its progress in the rows. Closing the list doesn't stop it. Voice mode starts
  listening by itself where the microphone was tapped, as soon as it can hear and speak.
- With the download the licences are accepted, Supertonic's use restrictions included, once for the Pi. Who and when is
  kept in the plugin's `setups` table, what was ticked in `wants`. An agent can choose this machine
  (`badlogic__voice__speech__configure`, `own: true`), but not download. Where speech recognition of an earlier version is
  there, the 21 MB that hear the end of speech come by themselves.
- Who isn't an Admin of Global reads that an admin does it.
- Later the Speech service's page downloads or removes a model in its row (people who may manage it, not agents). Removing
  the last one deletes everything, and the next tap on a microphone shows the list again.
- Its models go into the Pi's cache folder (`badlogic.voice/models`), each file checked; a download that broke goes on
  where it stopped. The Settings show how far it is, then the server's version and voices.
- It listens on 127.0.0.1 only, on a free port, with a token made at each start. It starts and ends with the Pi, and is
  started again should it die.
- It holds the models in memory (0.9 GB, with Qwen 2.1 GB) only while voice mode is in use, and 10 minutes after.
- What you say never leaves the machine the Pi runs on.
- Systems: Linux (any), macOS and Windows, x64 and arm64. Elsewhere the Settings offer another machine only.

### The model and the voice

They are the whole Pi's: who manages the Speech service in Global chooses them on its page, for everyone (`speakers` table; each
model keeps its voice). A voice somebody chose for themselves before 0.3 counts no more, but an admin's becomes the Pi's.

**A place may have a Speech service of its own**: in its Settings → Speech service, tap **Override here**, and choose there what
speaks in the place and below it. The nearest one counts; until somebody chooses, it speaks as Global does. All share the one
server, its downloads and the end of speech, which stay in Global.

| | Supertonic | Qwen |
| --- | --- | --- |
| voices | 10 | Pipi in English and German, Female 1 to 5 and Male 1 to 5 in nine languages, and those you add |
| languages | 31 | 10 |
| memory of the server while used | 0.9 GB | 2.1 GB |
| first sound, i9-13900, 4 fast cores | 0.04 to 0.15 s | 0.33 to 0.5 s |
| computing for a second of speech there | 0.01 s | 0.4 to 0.5 s |
| where | everywhere | processors with AVX2, Apple chips |

- Only the one that speaks is in memory; both (2.3 GB) while rooms use both.
- Two who listen to Qwen at once take turns, by a sentence or two short ones; who hears nothing yet comes first. 4 fast
  cores just keep up with two. When both answers begin in the same moment, the second starts after about 2 s, and pauses
  of 0.3 s (long sentences) to 1.7 s (short ones) in all fall into the first sentences. Supertonic never waits for Qwen.
- **Add a voice** for Qwen: **Record**, reading a short text aloud, or **Choose a file** the browser can play (WAV, MP3,
  M4A), 5 to 30 s; about 10 s is best. What is said is filled in, to correct. Kept are the words and what the model needs of
  the sound, never the recording, in the Pi's data folder (`badlogic.voice/voices`), readable by the Pi's user only; they
  stay when Qwen is removed. Use your own voice, or one whose owner agreed.
- One voice speaks everything, with the accent of its recording. It is told the language it was recorded in, or the one a
  person set where that is neither English nor German; an answer that is surely English or German is spoken as that, from
  its first long sentence on. Qwen speaks as fast as the recording.
- After its download Qwen is tried out for some seconds. A machine that needs more than 0.8 s for a second of speech says so,
  and an admin can measure again (it may only have been busy) or use it anyway.
- Speech that comes too slowly pauses between sentences or words, not within them (`voice/reserve.ts`).

### The end of speech

In Global's Settings → Speech service, for everyone:

- **Fixed pause** (the default): what you said is sent after your pause, 0.8 s unless you set another.
- **Smart**: a small model (DuplexTurn Nano) listens to each pause and says whether you sound finished. Sure: it is sent at once.
  Unsure: after about a second. Clearly in the middle: up to your longest pause, 2 s. While it isn't there yet, or while the
  agent speaks, the fixed pause decides.

### On another machine

For a Pi on a small machine: start the same `pi-speech` on a stronger one, as [speech/README.md](speech/README.md#on-another-machine)
says, choose **On another machine**, and give:

1. **Its address:** `https://voice.example.com`, or `http://` within a network you trust.
2. **Its token:** the `VOICE_TOKEN` it was started with, in New token. It is kept in Pi's Secrets; no page and no worker
   ever gets it back, and the field clears once it is stored.

The Pi asks what answers there before it uses it (`GET /health`: the name, the version, the API's number). Settings and
everyone's Voice section say when it doesn't answer, refuses the token, is still downloading its models, is too old, or is
no pi-speech at all: other speech services don't work.

The token can also be set from a shell on the Pi's machine without it appearing anywhere else (not in a form, a tool call
or a transcript): the Speech service makes a single-use address valid for 5 minutes (its `tokenDrop`; for an agent that
is Admin of Global, `badlogic__voice__speech__drop`), which takes the token as a POST's body:

```sh
sed -n 's/^VOICE_TOKEN=//p' .env | curl -fsS --data-binary @- "https://<your pi><path>"
```

### More

- A choice made before stays: an address set by an earlier version keeps being used, if a pi-speech answers there.
- A voice saved by a version that had other engines falls back to the default voice; speed and language stay.
- **The voices' licence binds who uses them.** Supertonic 3 is free, also commercially, under OpenRAIL-M: among its use
  restrictions are no medical advice, no imitating people without consent, and saying that a machine speaks where its
  speech is published. [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md) has it whole, with Parakeet's (CC BY 4.0, NVIDIA).
- Agents get `badlogic__voice__speech__read` (where it runs, what it is doing), and `__configure` and `__drop` with Admin
  of Global. They have these three tools from a set, **Speech service tools** (`badlogic.voice.tools`): one at Global with
  every tool on. Settings → Things → Agent tools → Speech service tools switches single ones off for a place and everything
  below it (Override here), or takes them out (Disable here). A closed place (Inherit things off) has none until somebody
  lets the set in or makes one there. Voice mode doesn't depend on it.

## For other plugins

A plugin's server code speaks and listens through the Speech service of a place by the registry `badlogic.voice.door`,
version 1. Name this plugin in your `plugin.json`, so that it comes along with yours, and its contract in your
`package.json`, both at the version you build against:

```json
"requires": ["badlogic.voice"],
"requiresFrom": { "badlogic.voice": { "source": "git:github.com/badlogic/pi-roam-voice", "atLeast": "0.5.0" } }
```

```json
"dependencies": { "badlogic-voice": "github:badlogic/pi-roam-voice#v0.5.0" }
```

```ts
import { SpeechDoors } from "badlogic-voice/contract.server";

const door = (await ctx.registry(SpeechDoors)).value; // undefined while nobody serves it: look it up at each use
const speech = await door?.at(workspace, ctx);
```

`at` finds the service that counts at a place, `look` says whether it can be used, `give` makes a place one of its own,
`room` opens a voice room that speaks as the service says, also after somebody chose again. The door hands out no address
and no token. It checks no caller: whoever holds it admits their own.

`watching({ session, conversation? }, ctx)` (since 0.4.1) answers a watchable `true` or `false`: whether voice mode or
dictation is on there, in the session or in one conversation of it, for anybody, live. Muted is still on. It is false at
once when the last one turns it off, within some 5 seconds after the page was closed or left the conversation, and within
half a minute after its connection was lost; a page loaded again and an update of this plugin don't show. Rooms that
plugins open through the door don't count. It tells whoever holds the door that somebody has the microphone on there, not
who.

`speaking({ session, conversation, person, language? }, ctx)` (since 0.4.2) has the agent of a conversation know that
`person` talks with it by voice and hears its answers, with the same instructions as in voice mode. It answers a function
that ends it; it also ends with `ctx`, so give it the ctx of the part that lasts as long as the talk. Each holder and the
page's voice mode stand for themselves: it ends with the last. It refuses a person who may not send to the session's
agent; that it is this person who talks, and that it ends when they stop or may no longer send, is the caller's to see to.
`watching` doesn't count it.

`talk(start, ctx)` (since 0.4.3) runs a whole conversation between a person and a session's agent, by the same rules as
voice mode on the page (they are the same files): the room, the end of speech, sentences broken off, interruptions, the
echo of the answer, "stop", messages in order and once, and answers read aloud as they are written. The agent knows that
it is talked with for as long. You give it what the microphone hears, play what it hands you, and show its phase and
words. It answers the talk, or why it can't begin: `page`, somebody talks in Pi's page there; `missing`, speech can't be
used; `taken`, another talk has this conversation; `mayNot`, the person may not send there. `ended` says so when it ends
by itself; after `replaced`, this plugin was updated: look the door up again and start anew.

```ts
const talk = await door?.talk(
  {
    session, conversation, person,
    send: (text, requestId) => place(text, requestId), // as a message of yours; the same id again is the same message
    play: (rate, samples) => speaker.play(rate, samples), // mono, 16 bits
    hush: () => speaker.drop(),
    phase: (now) => face.show(now),
    words: ({ mine, answer, thinks, done }) => bubble.show(mine, answer, thinks, done),
    ended: (why) => over(why),
  },
  ctx,
);
if (typeof talk === "object") microphone.on("data", (samples) => talk.hear(samples)); // mono, 16 bits, 16 kHz
```

`say({ session, person, markdown, most?, language?, play, hush }, ctx)` (since 0.4.3) says a text once without a talk, and
answers what stops it; `undefined` while somebody talks in the page or speech can't be used.

`setUp({ person, language? }, ctx)` (since 0.5.0) offers the downloads of voice mode on your own surface: `now`, live,
whether this person may, how far it is, and the parts with our name, line, size and licence, as the page's list has them;
and `download(engines, ctx)`, the page's own download as this person, which accepts the licences in their name. Call it
only for what the person asked for.

## Design

- **Its own speech server is a process of the Pi's server** (`own-process.ts`), never of a session's worker, held from the
  server's start. It runs a copy of its file from the cache folder, so an update of the plugin can replace the file while
  it runs (Windows refuses that), and gets only what a system needs of the Pi's environment. Its standard input ties it
  to the Pi: it ends when that closes, however the Pi ended.
- **The speech service is a thing in Global**, seeded, token in Secrets. One made in another place only chooses what
  speaks there: its other settings refuse.
  Admins of Global (the owner) manage it; everyone may read its address and whether a token is set.
- **Who may use voice in a session:** whoever may send to its agent (Send on the session's agent thing, as
  `SessionAccess` answers it). The room's address is refused to anyone else, and an open room closes the moment Send
  is taken back.
- **One voice for a place**, the language, speed and pauses each person's preferences (`badlogic.voice.speaking`,
  `badlogic.voice.pause`, `badlogic.voice.longest`). Each person has a voice room of their own per conversation on the
  speech service (`p2-roam-<hash of session, conversation and person>`), where they are its owner: the room says the
  agent's answers in their language and at their speed, and their other tabs and devices join the same room, so a sentence is said once.
- **Browsers never reach the speech service.** `WS /x/badlogic.voice/room/<session>/<conversation>` (a single-use
  address from `VoiceService.roomUrl`; the start page's from `startUrl`) is bridged on the server to the service's `/room`. The server signs in with the
  token and sets the identity headers from the request's person, never from the page. Only the room's commands pass
  (`reset`, `vad`, `config`, `speak`, `cancel`), and audio passes both ways.
- **The prompt section** (`voice`): on while anyone's voice mode is on in a conversation. Each person's switch
  (`VoiceMode` on the session's worker, for those with Send) lives with their page's hold of it, so a page closed or a
  lost Send turns it off. It asks for short plain spoken sentences, an announcement before tools, and long work
  handed to a subagent (talking over the agent stops its run). It also asks for answers in the voice's language when
  that isn't English.
- **The pipeline** is p2's voice plugin (`voice/`: the engine, pibot's barge-in detector, playback, interruption by
  words, transcripts waiting for the link, Markdown to speech), ported by way of the game lab's copy. Added here: the
  audio unlocked in the starting tap, the wake lock taken again when the page comes back, and microphone errors in
  words.
- **Diagnostics:** the page's voice log goes to the server's log (over the voice connection, else `POST /x/badlogic.voice/log`; lines
  `[badlogic.voice <person> <client>] …`), since a phone's console is out of reach.

## Files

| File | What |
| --- | --- |
| `contract.ts` | what other plugins may use in every facet: the Speech service kind and the speech service tools |
| `own.ts` | what only this plugin's facets share: `VoiceService`, `VoiceMode`, the preferences, the routes |
| `contract.server.ts`, `door.ts` | speech for other plugins' server code: `at`, `look`, `give`, `room`, `watching`, `speaking`, `talk`, `say`, `setUp` |
| `list.ts`, `setting-up.ts` | the list of downloads in words, for the page and for another plugin's surface |
| `store.ts` | the speech service's address and token handle, whether it runs on this machine, what is downloaded, what speaks, and what ends an utterance |
| `server-check.ts` | whether a pi-speech, new enough, answers at an address |
| `own-process.ts`, `own-speech.ts` | the plugin's own speech server: kept running, its download followed |
| `speech/` | the source of the plugin's own speech server, in Rust |
| `bin/` | that server for each system (`pi-speech-<system>-<arch>`), built from it: not in git, but on the `release` branch |
| `executables.ts`, `scripts/pin-executables.mjs` | which of those files a plugin without `bin/` fetches; run the script after each release that changed `speech/` |
| `scripts/package.mjs` | the package people install: the plugin, `bin/` and the notices |
| `THIRD-PARTY-NOTICES.md`, `licenses/` | the models' and libraries' licences |
| `speech.ts` | the kind's server, the service's voices, the token drop, `VoiceService` |
| `bridge.ts` | the voice room's socket, bridged to the service's `/room` |
| `listening.ts` | where voice mode or dictation is on now, for other plugins |
| `talk.ts`, `talking.ts`, `talk-times.ts` | a talk for another plugin: what it needs around it, the talk itself, and where its time goes |
| `spoken.ts` | whom other plugins talk with by voice, told to the session's worker |
| `routes.ts` | a voice's sample, the voice log, the token drop's address |
| `page-log.ts` | the page's voice log in the server's log |
| `worker.ts` | `VoiceMode` on the session's worker, the `voice` prompt section and the agents' tools |
| `web.tsx` | the page's registrations |
| `voice-button.tsx` | the composer's two buttons, the orb and the mute, and the setup's state or an error under the composer |
| `kept.ts` | what is on in this tab, kept over a reload of the page or the plugin |
| `start.ts` | voice mode begun on the start page: how it goes over to the session the first words make |
| `voice-setup.tsx` | what a tap on the microphone does before voice mode is set up |
| `downloads.tsx`, `parts.ts` | the list of downloads |
| `models.tsx` | the Speech service's page: the model, its voices, the end of speech |
| `add-voice.tsx`, `capture.ts`, `recording.ts`, `read-aloud.ts` | adding a voice for Qwen |
| `voice-settings.tsx` | the Voice section of the person's settings |
| `licences.ts` | where the licences are read |
| `trouble.tsx` | why a setup failed, in a sentence, the system's words folded |
| `speech-settings.tsx`, `speech-failure.tsx`, `autosave-row.tsx` | the Speech service's Settings part, and why it can't be used |
| `choice.ts`, `speaking.ts`, `page-fetch.ts` | what a person hears; samples, recordings and the voice log from the page |
| `voice/` | p2's voice pipeline, ported; what is read, what interrupts and how messages wait is the same for the page and a talk |

## Develop

```sh
npm install --ignore-scripts
npm run format
npm run check
npm test
npm run test:page         # the page's parts, in a Chromium
speech/scripts/cross.sh   # the speech server for every system into bin/ (needs Rust and zig)
npm run package -- /tmp/voice   # the plugin as it is installed
# the round trip through the bridge against a real pi-speech (the token read from the file, never printed):
BADLOGIC_VOICE_REAL_URL=http://127.0.0.1:8000 BADLOGIC_VOICE_REAL=<file with VOICE_TOKEN=...> node --import @earendil-works/pi-roam/v1/testing/register --test test/e2e.test.ts
```

## License

[MIT](LICENSE). The voices, the recognizer and the libraries of its own speech server keep their licences:
[THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md).
