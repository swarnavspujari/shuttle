# Shuttle build contracts

Source of truth for the interfaces between modules and between the extension and the server. Change
it only together with every affected module. Product behaviour and copy: [product/screens.md](product/screens.md)
and [product/user-stories.md](product/user-stories.md). Pattern files: [product/pattern-format.md](product/pattern-format.md).
Threats and the tests that cover them: [threat-model.md](threat-model.md).

Units: plain numbers are CSS px; names ending in `Ms` are milliseconds (integers); dates on the wire
are ISO 8601 UTC strings; sizes are bytes. Words in code: a recording is a `video`, the guide is a
`pattern`, the share URL is a `link`, its random path part is a `slug`.

Engineering rules (from the project rules, enforced by `npm run check`): vanilla JS ES modules with
`// @ts-check` + JSDoc, no bundler, no build step, zero runtime npm dependencies (one vendored file
allowed: `vendor/mediabunny.js`, sections 9.2 and 9.4); no `eval`, no `innerHTML`/`outerHTML`/`insertAdjacentHTML`, no inline script/style,
no remote code, no web fonts; `fetch` only in `src/net/**`; WCAG 2.2 AA.

---

## 1. Module map

### 1.1 Extension (repo root is the extension)
| Path | Kind | Owner | Purpose |
|---|---|---|---|
| `manifest.json` | config | B2 | section 15 |
| `src/sw/service-worker.js` | ES module SW | B2 | entry; registers every listener at top level |
| `src/sw/record.js` | SW | B2 | `sw/rec-start`, stream ids, recorder window, commands |
| `src/sw/ui.js` | SW | B2 | inject/remove page UI, badge |
| `src/sw/steps.js` | SW | B2 | `sw/step-event`: sender checks, `captureVisibleTab`, throttle |
| `src/sw/offscreen.js` | SW | B2 | `ensureOffscreen()`, close when idle, startup recovery |
| `src/offscreen/offscreen.html`, `offscreen.js` | offscreen doc | B2 | message router |
| `src/offscreen/session.js` | offscreen | B2 | recording state machine (section 3), owner of live state |
| `src/offscreen/media.js` | offscreen | B2 | streams, AudioContext mix, MediaRecorder |
| `src/offscreen/compositor.js`, `compositor.worker.js` | offscreen + dedicated worker | B2 | screen mode: draws the camera bubble into the video (4.1) |
| `src/offscreen/pcm-tap.worklet.js`, `segments.js` | AudioWorklet + offscreen | B2 | 16 kHz mono WAV transcript segments (4.2) |
| `src/offscreen/live-upload.js` | offscreen | B2 | 8 MiB part buffer, live multipart upload |
| `src/offscreen/jobs.js` | offscreen | B2 | persistent job queue (section 9.6) |
| `src/offscreen/prepare.js` | offscreen | B2 | tidy pass and edit rendering with `vendor/mediabunny.js` |
| `src/offscreen/poster.js` | offscreen | B2 | poster and waveform |
| `src/offscreen/step-store.js` | offscreen | B2 | step intake, merge, numbering |
| `src/offscreen/step-images.js` | offscreen | B2 | ring + blur + WebP encode |
| `src/store/db.js` | module (IndexedDB) | B2 | section 8.3 |
| `src/store/opfs.js` | module (OPFS) | B2 | section 8.4 |
| `src/store/opfs-writer.worker.js` | dedicated worker | B2 | `createSyncAccessHandle` appends |
| `src/shared/protocol.js` | module | B2 | section 5 (fully specified here) |
| `src/shared/types.js` | typedefs only | B2 | section 16 |
| `src/shared/constants.js` | module | B2 | section 16.3 |
| `src/shared/settings.js` | module | B2 | section 16.4 |
| `src/shared/messaging.js` | module | B2 | `send()`, `ensureOffscreen()` |
| `src/shared/state.js` | module | B2 | read/subscribe `rec` and progress |
| `src/page/host.js` | content script (classic, isolated world, top frame) | B3 | closed shadow root host for frames, drag/resize |
| `src/page/steps.js` | content script (classic loader + dynamic `import()`, all frames) | B3 | click/type/navigate capture |
| `src/page/steps-core.js` | ES module (web-accessible) | B3 | DOM side of step capture (target info, candidates, match counts) |
| `src/page/check.js` | content script (classic, isolated world, injected on demand into every frame of the checked tab) | replay | page side of "Check steps": counts what each selector matches, outlines the found element; never acts on the page (5.5) |
| `src/page/frames/countdown.html/.js` | extension iframe | B3 | countdown |
| `src/page/frames/pill.html/.js` | extension iframe | B3 | control pill |
| `src/page/frames/bubble.html/.js` | extension iframe | B3 | camera bubble |
| `src/page/components/pill.js`, `bubble.js`, `countdown.js` | ES modules | B3 | shared by frames and the recorder window |
| `src/recorder/recorder.html/.js` | extension window | B3 | screen and camera-only control window (picker, camera preview, bubble corner/size, controls) |
| `src/popup/**` | extension page | B4 | popup |
| `src/setup/**` | extension page | B4 | set up your server |
| `src/options/**` | extension page | B4 | options |
| `src/welcome/**` | extension page | B4 | first run |
| `src/ui/*.js` | DOM helpers | B4 | section 16.5 (`h`, `icon`, `announce`, `showToast`, `confirmDialog`, `openSheet`, `openMenu`) |
| `src/ui/*.css`, `icons/*.svg` | design system | design-system agent | tokens and components named in screens.md 0.2/0.3 |
| `src/review/**` | extension page | B5 | review page (player, trim, transcript, steps editor, link sheet) |
| `src/library/**` | extension page | B5 | library |
| `src/lib/replay-export.js`, `src/lib/replay-check.js` | pure ES modules | replay | Playwright and Recorder exports; address matching, the step check's request, result and report (pattern-format 6) |
| `src/review/check-panel.js`, `check-panel.css` | review page | replay | the Replay strip (Check steps, Export) and the check panel |
| `src/lib/**` | pure ES modules | B6 | section 16.6; no `chrome.*`, no DOM, no `Date.now()` without injection |
| `src/net/api.js`, `src/net/server-config.js` | module | B6 | the only `fetch` (section 16.7) |
| `vendor/mediabunny.js` | vendored ESM | B2 | pinned version, SHA-256 in `vendor/CHECKSUMS`; NOTICE.md entry (MPL-2.0) |
| `scripts/**`, `package.json`, `tsconfig*.json`, `types/**` | tooling | B2 | policy updates (section 17, B2) |
| `test/unit/lib/*.test.js` | node:test | B6 | |
| `test/unit/store/*.test.js`, `test/unit/protocol.test.js`, `test/unit/policy*.test.js` | node:test | B2 | |
| `e2e/fixtures.js`, `e2e/util.js`, `e2e/build-extension.mjs` | Playwright | B2 | extension copy with test hooks, fake server start |
| `e2e/record-*.spec.js` | Playwright | B2 + B3 (B2 writes recorder-core specs, B3 writes `e2e/page-*.spec.js`) | |
| `e2e/popup-*.spec.js`, `e2e/setup-*.spec.js` | Playwright | B4 | |
| `e2e/review-*.spec.js`, `e2e/library-*.spec.js` | Playwright | B5 | |
| `e2e/fixtures/pages/**` | static fixture pages | B3 (bucket app, login page) | |

### 1.2 Server (`server/`)
| Path | Owner | Purpose |
|---|---|---|
| `server/wrangler.toml` | B1 | template config (section 10.1); setup writes `wrangler.local.toml` (gitignored) |
| `server/package.json` | B1 | scripts `setup`, `deploy`, `dev`, `test`; devDependency `wrangler` only |
| `server/migrations/0001_init.sql` | B1 | section 11 |
| `server/src/index.js` | B1 | `export default { fetch, scheduled }` |
| `server/src/router.js` | B1 | hand-written router: `match(method, path) → { handler, params }` |
| `server/src/handlers/api-*.js` | B1 | owner API |
| `server/src/handlers/viewer-*.js` | B1 | public routes |
| `server/src/auth.js` | B1 | owner key check, cookies (section 13) |
| `server/src/password.js` | B1 | link-password verifier: SHA-256(derived key ‖ pepper), constant-time compare (13.2) |
| `server/src/views.js` | B1 | private view counting |
| `server/src/headers.js` | B1 | security headers (section 14) |
| `server/src/html.js` | B1 | `html` tagged template with auto-escaping and `raw()` |
| `server/src/viewer/*.js` | B1 | page templates (screens.md 12) |
| `server/src/validate.js` | B1 | request and file validation |
| `server/public/assets/v1/viewer.js`, `player.js`, `viewer.css` | B1 | progressive enhancement for the viewer; the folder is named `v1` on disk, but the files are served at `/assets/{hash}/` (10.7) |
| `server/scripts/setup.mjs`, `setup-lib.mjs`, `setup-problems.mjs`, `sync-ui.mjs`, `dev.mjs` | B1 | setup, update and local server (section 10.9) |
| `server/test/*.test.js` | B1 | `node --experimental-sqlite --test test/` |
| `server/test/fakes/{r2,d1,ai,ratelimit}.js` | B1 | in-memory bindings (D1 on `node:sqlite`) |
| `server/test/node-host.js` | B1 | runs `handle()` on `node:http` with fakes, for extension e2e (section 17.4) |

---

## 2. Contexts and who owns what

| Context | Lives | Owns | Never does |
|---|---|---|---|
| Service worker | wakes on events, dies any time | stream id minting (`tabCapture`, opening the recorder window), page injection, `captureVisibleTab`, badge, opening tabs/windows, writing `chrome.storage.session` on behalf of the offscreen document | keeps state in variables across events |
| Offscreen document (`reasons: ['USER_MEDIA', 'DISPLAY_MEDIA', 'AUDIO_PLAYBACK', 'BLOBS']`) | from first recording or pending job until idle 60 s | **the authoritative recording state**, media streams, MediaRecorder, OPFS appends, live upload, job queue, step store and images | calls `chrome.*` other than `chrome.runtime` (it has no other API) |
| Page host (content script, top frame) | per page load while recording | closed shadow root, iframe placement, drag/resize | reads recording state (it only gets `page/*` messages) |
| Steps script (content script, all frames) | per frame while capturing steps | DOM observation, target description, private-field detection, value hiding | sends raw private values |
| Frames (pill, bubble, countdown; extension origin) | inside the page | rendering controls; reading `rec` from `chrome.storage.session` | trust `postMessage` from the page |
| Recorder (control) window | screen and camera modes | calling `chooseDesktopMedia`, camera preview, bubble corner/size choice, controls, countdown; **in screen mode it is also the recorder**: it runs the same modules as the offscreen document (`recordScreenHere` in `src/offscreen/window-host.js`), because a desktop stream id works only in the page that opened the picker. It answers the session's `off/*` messages, writes jobs to IndexedDB and kicks the offscreen document. Closing it stops the recording (the SW finishes it with `off/recover { closedVideoId }`). | record in camera-only mode (the offscreen document does) |
| Popup, setup, options, welcome, review, library | while open | their UI; edits written to IndexedDB, then `off/kick` | write media files other than step screenshot blur (through `src/store/opfs.js`) |

`chrome.storage.session` access level stays `TRUSTED_CONTEXTS` (extension pages and frames only, never
content scripts).

---

## 3. Recording state machine

### 3.1 States
`RecState.state` ∈ `starting`, `countdown`, `recording`, `paused`, `stopping`, `stopped`. "Idle" is
`rec === null` in `chrome.storage.session`. Steps-only sessions use the same states without
`countdown` (kind `steps`; `recording` = capturing).

| From | Event | To | Side effects (owner) |
|---|---|---|---|
| idle | `sw/rec-start` accepted | starting | SW: new `sessionId` (UUID v4) and `videoId` (`newVideoId()`), `ensureOffscreen()`, `off/rec-begin`. |
| starting | offscreen got all streams | countdown (or recording when countdown off, or kind `steps`) | Offscreen: create server video + live upload (section 9.3), report state. SW: mount UI (`page/ui-mount`) for tab mode; recorder window shows its own countdown. |
| starting | stream error | idle | Offscreen: release streams, report error; SW writes `lastError` (shown by the popup next time), badge "!" for 4 s. |
| countdown | `off/countdown-done` | recording | Offscreen starts MediaRecorders and the active clock. |
| countdown | `off/countdown-cancel` | idle | Offscreen: stop streams, `DELETE /api/videos/{id}` (job), delete local record. SW unmounts UI. |
| recording | `pause` | paused | MediaRecorder `pause()`, transcript segment closed, clock stops. |
| paused | `resume` | recording | `resume()`, new transcript segment. |
| recording, paused | `restart` | countdown | Offscreen: stop recorders, truncate `original.*`, abort live upload, delete local audio segments and steps, start a new live upload on the same server video; SW remounts countdown. |
| recording, paused | `stop`, `tab-closed`, `source-ended`, `limit`, `disk-low` | stopping | Offscreen: stop recorders, take in the steps made before Stop (`sw/rec-state`), flush OPFS, send last part, complete live upload, queue jobs (section 9.6). |
| stopping | files flushed | stopped | Offscreen reports `{ state: 'stopped', stopReason }`. SW: unmount page UI, open `src/review/review.html?id={videoId}&from=stop` in a new active tab (next to the recorded tab), clear badge, then write `rec = null`. |
| recording, paused, countdown | `discard` | idle | Offscreen: stop everything (a Stop under way ends first, early, and what it queued is removed), abort upload, `DELETE /api/videos/{id}`, delete OPFS folder and DB records. SW unmounts UI. |
| any | offscreen document gone (crash) | idle | SW on next wake (`runtime.onStartup`, popup open, `sw/ensure-offscreen`) finds a `videos` record with `state: 'recording'` and no offscreen document → `off/recover`. |

### 3.2 `RecState` (in `chrome.storage.session` key `rec`)
```js
/** @typedef {Object} RecState
 * @property {string} sessionId         UUID v4
 * @property {string} videoId           'v_' + 22 base64url
 * @property {'video'|'steps'} kind
 * @property {'tab'|'screen'|'camera'|null} source   null for kind 'steps'
 * @property {'starting'|'countdown'|'recording'|'paused'|'stopping'|'stopped'} state
 * @property {number|null} tabId        recorded tab (tab mode, steps-only) or null
 * @property {number|null} windowId     recorder window id (screen, camera) or the tab's window
 * @property {number} startedAt         epoch ms when 'recording' was first entered (0 before)
 * @property {number} activeMs          recorded time up to clockAt (paused time excluded)
 * @property {number} clockAt           epoch ms of the last activeMs update
 * @property {number} limitMs           7_200_000 (test hook may lower it)
 * @property {boolean} micOn
 * @property {boolean} micMuted
 * @property {boolean} cameraOn
 * @property {boolean} cameraHidden
 * @property {boolean} captureSteps
 * @property {number} stepCount
 * @property {'none'|'connecting'|'sending'|'offline'|'full'|'auth'} server
 * @property {string|null} link
 * @property {'stopped'|'tab-closed'|'source-ended'|'limit'|'disk-low'|null} stopReason
 * @property {'disk-low'|'last-5-min'|null} warning
 */
```
Elapsed time for display: `elapsedMs(rec, now) = rec.activeMs + (rec.state === 'recording' ? now - rec.clockAt : 0)`
(`src/shared/state.js`). Frames tick locally with `requestAnimationFrame` throttled to 4 Hz.

Single writer rule: only the offscreen document decides state; it sends the full `RecState` in
`sw/rec-state` after every change (and every 10 s while recording, to refresh `activeMs`); the SW
writes it verbatim. Nobody else writes `rec`.

### 3.3 Badge (SW, from every `sw/rec-state`)
| Condition | Text | Background |
|---|---|---|
| video recording, no steps | `REC` | `rec-strong` |
| video recording with steps | step count | `rec-strong` |
| steps-only | step count (`0` too: never empty while capturing, 5.3) | `accent-text` |
| paused | same text | `muted` |
| start failed | `!` for 4 s | `danger` |
Colors are the light-theme hex values of those Notions tokens, copied from `src/ui/tokens.css` into
`BADGE_COLORS` in `src/shared/constants.js` (the badge API needs literal colors).
Badge title (`setTitle`): "Shuttle: recording", "Shuttle: paused", "Shuttle: capturing steps".

### 3.4 Commands (manifest `commands`)
- `toggle-recording` (Alt+Shift+R): idle → start with saved settings (tab mode on the active tab;
  screen/camera → open recorder window); recording/paused/countdown → `stop` (countdown → cancel).
- `toggle-pause` (Alt+Shift+P): recording ⇄ paused; ignored otherwise.

### 3.5 Starting per source
| Source | Gesture | Stream id | Countdown shown in | Controls |
|---|---|---|---|---|
| tab | popup Record or command | SW: `chrome.tabCapture.getMediaStreamId({ targetTabId })` | page frame | page pill + bubble |
| screen | popup Record (opens the control window `recorder.html?source=screen`, which calls the picker on load: no extra click) | recorder window: `chrome.desktopCapture.chooseDesktopMedia(['screen','window','tab','audio'])`; it then calls `recordScreenHere({ options, streamId })`, which sends `sw/rec-start` (`streamId: null`; the SW only mints the ids and sends no `off/rec-begin`) and records in the window | control window | control window; camera drawn into the video by the compositor (4.1), in the window |
| camera | popup Record | none (offscreen `getUserMedia` camera) | control window | control window |
| steps-only | popup "Capture steps only" (or Record, when the popup is on Steps only) | none | none | page pill (steps variant; with a microphone, also its mute button) |

Steps-only with narration (`options.mic` true): the offscreen document opens the microphone (`acquireNarration` in `media.js`) for the transcript only. No video, no `MediaRecorder` and no audio file are made. Narration needs a server (without one `getApi()` is null, the mic is not opened and `RecState.micOn` stays false); a mic that cannot be opened leaves the capture without narration, and one that is unplugged mid-capture ends the narration cleanly (the parts so far are kept, `warnings` gets `mic-lost`). Only the popup's Steps only view (its Narrate switch) asks for `mic: true`; the quick "Capture steps only" button of the video view sends `mic: false`. A Cancel or Discard while the streams are still opening closes them again (no mic indicator left on).

### 3.6 All-pages access in tab mode (optional `<all_urls>`)
`activeTab` access ends when the recorded tab navigates to another origin, and with it the in-page
camera bubble, the pill and step capture. Rule:
1. **When it is asked.** Once: at the first Record (or "Capture steps only") in tab mode where the
   camera or Capture steps is on, `<all_urls>` is not granted and `settings.allSitesAsked` is false.
   The popup shows the ask panel (screens.md 1.8) instead of starting; "Allow" calls
   `chrome.permissions.request({ origins: ['<all_urls>'] })` from that click, then starts; "Not now"
   starts without it. Either way `allSitesAsked` becomes true and the popup never asks again. Options
   has a switch "Keep camera and controls on every page" that requests or removes it later
   (`chrome.permissions.remove`). Turning it off also removes the per-site optional host grants
   Shuttle holds (the ones "Check steps" was given for a Pattern's own sites; `siteGrantsToRemove` in
   `src/options/options-model.js`), never the connected server's address.
2. **Granted.** The SW listens to `tabs.onUpdated` (`status: 'complete'`) for the recorded tab and, on
   every navigation, injects `host.js` (top frame) and, when capturing steps, `steps.js` (all frames),
   then sends `page/ui-mount` and `page/steps-start` again. Same-document navigations need nothing.
   Restricted pages (`isRestrictedUrl`) are skipped; a `navigate` step is still recorded by the SW
   from `tabs.onUpdated` (url and title only).
3. **Declined.** Recording works. Bubble, pill and steps exist only on pages where `activeTab` access
   exists (the page where Record was pressed and same-origin pages after it). When the recorded tab
   lands on a page without access, the tab video keeps recording without the bubble; the popup, when
   opened, re-injects (`sw/inject-ui`, opening the popup grants `activeTab`) and shows the notice in
   screens.md 1.6.
4. **Screen mode** never needs it for the camera (drawn into the video, 4.1); steps in screen mode
   follow rules 2 and 3 for the active tab.

---

## 4. Media and capture parameters (offscreen, `src/offscreen/media.js`)

- Constraints: tab `{ audio: { mandatory: { chromeMediaSource: 'tab', chromeMediaSourceId } }, video:
  { mandatory: { chromeMediaSource: 'tab', chromeMediaSourceId, maxWidth, maxHeight, maxFrameRate: 30 } } }`;
  screen: same with `'desktop'` (audio only when the picker returned `canRequestAudioTrack`);
  camera: `getUserMedia({ video: { deviceId, width: 1280, height: 720, frameRate: 30 }, audio: … })`.
  `maxWidth/maxHeight` by quality: standard 1280x720, high 1920x1080, highest 3840x2160.
- Mic: `getUserMedia({ audio: { deviceId, echoCancellation: true, noiseSuppression: true, autoGainControl: true } })`.
- Mix: one `AudioContext`; tab/system audio → `MediaStreamAudioDestinationNode`; in tab mode also →
  `ctx.destination` so the user still hears the tab (never for desktop audio: echo); mic → `GainNode`
  (mute = gain 0) → destination node.
- Recorder: `MediaRecorder(new MediaStream([videoTrack, mixedAudioTrack]), { mimeType, videoBitsPerSecond, audioBitsPerSecond: AUDIO_BPS })`,
  `mimeType` = first supported of `MIME_PREFERENCE` (16.3): H.264 in WebM first. Bitrate standard
  700 kbps, high 1.2 Mbps, highest 4 Mbps (16.3), audio 64 kbps, `start(1000)` (1 s chunks). Set
  `videoKeyFrameIntervalDuration` when the option exists: 10 s for WebM (WebM is written frame by
  frame, so a crash or a closed window loses only the last 1 s chunk whatever the interval, and long
  intervals halve the size of mostly still screens), 1 s for the MP4 fallback (Chrome's MP4 recorder
  writes one fragment per key-frame interval and only whole fragments reach the disk, so a crash
  loses about 2 s; with 10 s nothing is on disk for the first 10 s). Measured in Chrome 158 on a
  scripted 1080p30 screen: 7.1 to 7.4 MB per minute (was 15.2 with MP4, 5 Mbps, 1 s key frames).
- Levers measured and rejected for 0.3.0 (`bench/REPORT.md`, pinned Chromium 158, a 60 s 1080p SOP
  fixture with 20 s of still screen, 2 runs each; baseline high 2.97 MiB/min, mean luma SSIM 0.961
  and p5 0.936 against an 8 Mbps reference, standard 2.00 MiB/min): `contentHint` `detail` or
  `text`, `videoBitrateMode: 'variable'` and `maxFrameRate` 20 or 15 change the size by less than
  the 3% run-to-run spread, because the encoder spends only about 0.4 Mbps on mostly still screens
  (far under the cap). A 20 or 15 fps cap lowers Chrome CPU by about 15% but costs 0.004 to 0.007
  mean SSIM and 0.015 to 0.037 p5. A 600 kbps cap saves 25% of the size but costs 0.016 mean and 0.04
  p5 SSIM. So the parameters above stand. Not measured: a Windows hardware encoder.
- Transcript segments: 16 kHz mono 16-bit PCM WAV files of about 30 s (4.2). Not made when there is
  no audio track or no server. A steps-only capture with the mic on ("Narrate") makes them too, from
  the mic alone (`acquireNarration`: `getUserMedia` as above → mic gain → level meter and tap; no
  `MediaRecorder`, no video constraints, nothing recorded to a file).
- Silence watch: an `AnalyserNode` on the mic; if the mic RMS stays under -50 dBFS for the whole
  recording, the video record gets `warnings: ['mic-silent']` (review notice). The same for narrated steps.
- Track `ended` on the video track → stop with reason `source-ended` (screen) or `tab-closed` (tab,
  confirmed by `tabs.onRemoved` via SW `off/command { command: 'stop', reason }`).
- Disk: `navigator.storage.estimate()` every 30 s; free = quota - usage; < 300 MB → stop `disk-low`.
- Limit: at `limitMs - 300_000` set `warning: 'last-5-min'`; at `limitMs` stop `limit`.

### 4.1 Screen mode: camera drawn into the video (`compositor.js` + `compositor.worker.js`)
No Picture-in-Picture window: the bubble is part of the recorded frames, so it shows whether the user
shares a screen, a window or a tab, and it never depends on `requestAnimationFrame` (the offscreen
document is never visible).
- Main thread: `new MediaStreamTrackProcessor({ track: screenVideoTrack })`, the same for the camera
  track (offscreen `getUserMedia`, 1280x720), and `new MediaStreamTrackGenerator({ kind: 'video' })`.
  The two `readable` streams and the generator's `writable` are transferred to the worker. The
  MediaRecorder records `[generator, mixedAudioTrack]`.
- Worker loop, frame-driven: reading either stream wakes it. The latest camera `VideoFrame` is kept
  (the previous one is closed at once). An output frame is made on every screen frame, and on a
  camera frame when no output was made in the last 33 ms (a still screen sends few frames, the
  bubble must still move). Output: draw the latest screen frame to an `OffscreenCanvas` the size of
  the screen frame (capped to the quality size), then the camera frame mirrored, `object-fit: cover`,
  clipped to a circle with a 2 px white ring, at `bubbleRect()` (16.6 `layout.js`); `new VideoFrame(canvas,
  { timestamp })` with `timestamp = max(lastTimestamp + 1, now)` on the worker's clock (screen and camera timestamps count from different starts and cannot be mixed); write; close inputs no
  longer needed. When the camera is off or hidden, screen frames are passed through unchanged.
- Backpressure: when the writer's `desiredSize <= 0`, the frame is dropped (never queued).
- Layout: `{ corner: 'top-left'|'top-right'|'bottom-left'|'bottom-right', size: 'S'|'M'|'L', hidden:
  boolean }`, default bottom-left M; diameter 14% / 20% / 28% of the output height, margin 3% of the
  height. Chosen in the control window before and during recording (`off/bubble-layout`), saved in
  `settings.screenBubble`.
- Camera lost mid-recording: pass-through from then on; `rec.cameraOn = false`.

### 4.2 Transcript segments as WAV (`pcm-tap.worklet.js` + `segments.js`)
- An `AudioWorkletNode` on the mixed audio (after the mic gain, so muted parts are silent) posts
  Float32 blocks to `segments.js`, which resamples to 16 000 Hz mono (`resampleLinear`, 16.6) and
  converts to Int16 (`floatToInt16`).
- When 30 000 ms of active time are there, a segment closes in the middle of the quietest 250 ms of its
  last 6 s (`quietCut`: at most half as loud as the louder sound there, without any constant offset), so a word is
  not split between two transcriber calls; the samples after the cut start the next segment. With no
  such pause it closes at 30 000 ms. So a segment is 24 to 30 s long. It also closes at pause and at stop; `encodeWav(int16, 16000)`
  writes a 44-byte RIFF header + data (about 960 KB per 30 s). It is stored as `audio/{n}.wav` with
  `startMs` (active clock at its first sample) and `durationMs`, and a `transcribe:{n}` job is queued.
- No gap and no overlap between segments: the sample stream is cut, not restarted, and `startMs` of one
  is `startMs + durationMs` of the one before. `create-remote` cuts a saved file with the same code.
- Steps-only with narration: the same tap and segments, fed by the mic alone. `startMs` is the active
  clock (paused time excluded), the clock of the steps' `timestampMs`, so cue times line up with the
  steps. A WAV part costs 32 KB per second, so for a narrated steps capture the parts are most of the
  bytes sent (the server keeps only their JSON). Without a server no segments are made.

---

## 5. Messages (`src/shared/protocol.js`)

### 5.1 Envelope and rules
- Message: `{ v: 1, target: 'sw' | 'offscreen' | 'page', type, ...fields }`, built with
  `makeMessage(target, type, fields)`.
- Reply: `{ ok: true, ...data }` or `{ ok: false, error: { code, message } }`.
- Every receiver calls `routeCheck(msg, sender, target, env)` first: returns `null` (not for me:
  return `false` from the listener) or an `ErrorResponse` (reply with it) or `{ ok: true }`.
- `routeCheck` rejects: wrong `v`; unknown `type`; a sender kind not allowed for the type
  (`E_FORBIDDEN_SENDER`); missing, extra or malformed fields (`E_BAD_MESSAGE`).
- Sender kind is derived from `sender`, never from fields: `sender.id !== chrome.runtime.id` →
  reject; `sender.url` path decides `popup` (`/src/popup/`), `recorder`, `frame` (`/src/page/frames/`),
  `review`, `library`, `setup`, `options`, `welcome`, `offscreen`, `sw` (no `sender.tab` and URL =
  service worker); a message with `sender.tab` and a non-extension `sender.url` is `content`.
- For `content` senders the SW takes `tabId`, `frameId`, `documentId` and URL from `sender`, never from
  fields. `host.js` messages are valid only from `frameId === 0`.
- `onMessageExternal` and `onConnectExternal` are never registered (policy lint).

### 5.2 Message table
| Type | From → To | Fields | Reply data |
|---|---|---|---|
| `sw/rec-start` | popup, recorder → SW | `options: RecOptions, tabId: number\|null, streamId: string\|null` | `{ sessionId, videoId }` |
| `sw/open-recorder` | popup → SW | `options: RecOptions` | `{ windowId }` |
| `sw/rec-state` | offscreen, recorder (screen mode) → SW | `state: RecState\|null` | `{}`. For `stopping` (with step capture) the answer comes once the steps made before Stop (`atMs` ≤ `clockAt`) were handed over as `off/step-add`, at most 2 s later. When the state before it was `recording`, `page/steps-flush` goes out first (at most 1 s of the 2 s). The recorder takes them in until then, and waits at most 2.5 s. |
| `sw/progress` | offscreen → SW | `videoId: string, progress: JobProgress\|null` | `{}` |
| `sw/step-event` | content (steps.js) → SW | `sessionId: string, event: StepEvent, view: string` (the page the step was made on: a random token per document and a count of its address changes, never the address), `ownPage: boolean` (a preshot was asked for under 1 s before, or Enter was pressed in a text field: only a picture of `view` will do) | `{ accepted: boolean }` |
| `sw/step-preshot` | content (steps.js, top frame) → SW | `sessionId, rects: Rect[]` (≤ 500: the top page's blur worked out now), `uiRects: Rect[]` (≤ 4: Shuttle's frames, hidden now but maybe not yet painted hidden), `viewport`, `view`, `changes: number` (fields or frames added or removed, and moves of private ones, seen so far) | `{}`. Sent at `pointerdown` and at a key that can open another page (Enter in a text field; Enter or Space on a link or submit button, Space on the button only), before the step: the SW takes the picture at once and gives it to the next step of that page within 1 s (a click or Enter that opens another page leaves no time to take it later). Kept only when `page/steps-rects` gives the same `rects`, `viewport`, `view` and `changes` after the picture, or the page is gone, its `sw/step-left` was the same, and the page that replaced it had not painted yet (pattern-format 3.4). |
| `sw/step-left` | content (steps.js, top frame) → SW | `sessionId, rects, viewport, view, changes` (as in `sw/step-preshot`) | `{}`. Sent at `pagehide` within 1 s of a preshot: the last state of the page that goes away. |
| `sw/check-step` | review → SW | `tabId: number, step: CheckStep, highlight: boolean` (5.5) | `{ result: CheckResult }`. Errors: `E_TAB_CLOSED`, `E_PERMISSION_REFUSED` (no access to the page), `E_RESTRICTED_PAGE`. |
| `sw/inject-ui` | popup → SW | `tabId: number` | `{ injected: boolean }` |
| `sw/focus-recording` | popup → SW | none | `{}` |
| `sw/ensure-offscreen` | popup, review, library, recorder → SW | none | `{}` |
| `sw/offscreen-idle` | offscreen → SW | none | `{ closed: boolean }` |
| `sw/lifecycle` | offscreen → SW | `event: 'jobs-pending'\|'jobs-done'` | `{}` |
| `sw/kick` | review, library, popup, setup, recorder, options → SW | `videoId: string\|null` | the reply of `off/kick`. `null` is sent by the review page and the library when they open and find changes that were not sent (`hasUnsent`), and by the review page as it goes away right after typing. The SW opens the offscreen document first (and again, at most twice, when nobody answered because it closed meanwhile), then sends `off/kick`. Pages never message the offscreen document for jobs. |
| `sw/hide-changed` | options → SW | none | as `sw/kick`, for `off/hide-changed` |
| `sw/retry` | review → SW | `videoId, job: JobType` | as `sw/kick`, for `off/retry` |
| `sw/delete-video` | review, library, popup → SW | `videoId, origin: string\|null` | as `sw/kick`, for `off/delete-video` |
| `sw/send` | review, library → SW | `videoId, cancel: boolean` | as `sw/kick`, for `off/send` |
| `sw/remove-from-server` | review, library → SW | `videoId` | as `sw/kick`, for `off/remove-from-server` |
| `sw/folder-save` | review, library, options → SW | `videoId: string\|null` | as `sw/kick`, for `off/folder-copy` |
| `sw/folder-state` | offscreen → SW | `videoId` (its copy in the owner's folder changed, 8.5) | `{}` |
| `sw/frame-hello` | frame → SW | none | `{ sessionId: string\|null }` (5.3) |
| `sw/frame-layout` | frame → SW | `sessionId, op: 'size'\|'move'\|'focus-page', x: number, y: number` (−4000–4000; `size` ≥ 0; `focus-page` 0, 0) | `{}` (5.3) |
| `off/rec-begin` | SW → offscreen | `sessionId, videoId, options: RecOptions, streamId: string\|null, tabId: number\|null, windowId: number\|null, extras: RecExtras` (`{ hideEmails, words, expiresAt, allowDownload }`: the settings the offscreen document cannot read; the link expiry and download switch are sent at `POST /api/videos`), `tabSize: { width, height }\|null` (tab video: the tab's viewport in device pixels at the start, integers 2–20000; the video is recorded at this size, capped at the quality size, never scaled up; null otherwise or when unknown) | `{}` |
| `off/countdown-done` | frame, recorder → offscreen | `sessionId` | `{}` |
| `off/countdown-cancel` | frame, recorder → offscreen | `sessionId` | `{}` |
| `off/command` | frame, recorder, popup, SW → offscreen | `sessionId, command: Command, reason: StopReason\|null` | `{ state: RecState }` |
| `off/bubble-layout` | recorder → offscreen | `sessionId, corner: 'top-left'\|'top-right'\|'bottom-left'\|'bottom-right', size: 'S'\|'M'\|'L', hidden: boolean` | `{}` (screen mode only; `E_NOT_RECORDING` otherwise) |
| `off/step-add` | SW → offscreen | `sessionId, event: StepEvent, screenshot: string\|null, reuseLast: boolean, shotAt: number\|null` (when the picture was taken, epoch ms; null without `screenshot`), `shotRects`, `shotViewport`, `noPicture` | `{ index: number }` (`-1` when merged/dropped) |
| `off/kick` | SW → offscreen (from `sw/kick`) | `videoId: string\|null` (null = all: only what was not sent yet, without retrying failed jobs or starting a running render over) | `{}` |
| `off/hide-changed` | SW → offscreen (from `sw/hide-changed`) | none | `{}`: hides automatic titles with the new settings (`titleToSend`), then queues `publish` for each video whose title that changed or whose Pattern was sent with other "hide" settings (`remote.sentRedaction`); touches no render and no failed job |
| `off/retry` | SW → offscreen (from `sw/retry`) | `videoId, job: JobType` | `{}` |
| `off/delete-video` | SW → offscreen (from `sw/delete-video`) | `videoId, origin: string\|null` | `{}`. `origin` null: the recording on this computer, and its server copy. An origin: a recording that the library lists from that server only; queues `delete-remote` for that server and touches nothing here (`E_BAD_MESSAGE` when the recording is on this computer after all) |
| `off/send` | SW → offscreen (from `sw/send`) | `videoId, cancel: boolean` | `{}`. "Send link" (`cancel: false`): queues `create-remote` for a video with no `remote`, and wakes the video's stuck jobs (waiting, or backing off) so they run now; it is also the review page's and library's "Try again" for a send. `cancel: true` (9.6, "Cancel"). `E_ALREADY_RECORDING` while the video is recorded. Safe to repeat. |
| `off/remove-from-server` | SW → offscreen (from `sw/remove-from-server`) | `videoId` | `{}`. "Remove from server, keep here" (9.7). `E_NOT_FOUND` when this computer does not have every file of it; `E_ALREADY_RECORDING` while it is recorded. Safe to repeat: when only the `delete-remote` job is left, it runs again now. |
| `off/folder-copy` | SW → offscreen (from `sw/folder-save`) | `videoId: string\|null` (8.5: null = go on with the copies that wait; an id = "Save to your folder", files that are gone too) | `{}` once queued |
| `off/recover` | SW → offscreen | `closedVideoId: videoId\|null` (a screen recording whose control window was closed: saved as a normal Stop) | `{ recovered: string[] }` |
| `off/ping` | SW → offscreen | none | `{ recording: boolean, pendingJobs: number }` |
| `page/ui-mount` | SW → host.js | `sessionId, kind: 'video'\|'steps', countdown: boolean, pill: boolean, bubble: boolean` | `{}` |
| `page/ui-update` | SW → host.js | `sessionId, cameraHidden: boolean, collapsed: boolean\|null` | `{}` |
| `page/ui-unmount` | SW → host.js | `sessionId` | `{}` |
| `page/steps-start` | SW → steps.js (all frames) | `sessionId, hideEmails: boolean, words: string[], pauses: { from, to }[]` (epoch ms: the pauses so far; one that is not over ends now) | `{}`. After Back, Forward or a reload any pause so far counts (the browser may put back what was typed). At the first start in a document that was open during a pause, the text already in its fields counts as typed during it (5.4) |
| `page/steps-rects` | SW → steps.js (top frame) | `sessionId, settled: boolean` (true before a picture: the answer waits, at most 300 ms, until the page has been still for 100 ms and that state is painted; false after it) | `rects: Rect[], viewport, view, changes` (as in `sw/step-preshot`), `complete: boolean` (the scan finished in time), `visible: boolean` |
| `page/steps-paused` | SW → steps.js (all frames) | `sessionId, from: number, to: number` (epoch ms) | `{}`. A pause ended; sent before the new state is stored, so before a step is taken again (waits at most 1 s). Text typed during it stays private (5.4) |
| `page/steps-flush` | SW → steps.js (all frames) | `sessionId, stoppedAt: number` (epoch ms) | `{}`, once the step was handled; only the frame with unsent typing answers. Sent at Stop while recording, never at Stop from a pause or at Delete: text still being typed (the field was not left) becomes the same `type` step that leaving it would make (5.4) |
| `page/steps-stop` | SW → steps.js | `sessionId` | `{}` |
| `page/frame-hello` | SW → host.js | `sessionId, frame: 'countdown'\|'pill'\|'bubble'` | `{ known: boolean }` (5.3) |
| `page/frame-layout` | SW → host.js | `sessionId, frame, op, x, y` (as `sw/frame-layout`) | `{}` (5.3) |
| `page/ui-shot` | SW → host.js | `sessionId, hidden: boolean` (true right before a step picture: Shuttle's frames stop painting and the reply comes after two animation frames; false right after it; the host shows them again on its own after 2 s) | `{ doc: string\|null }` (a token of the answering document; the SW keeps the picture only when the same document answers both, so a page that a link replaced in between never gets the old page's blur) |

`Command` = `'pause'|'resume'|'stop'|'restart'|'discard'|'mute'|'unmute'|'camera-hide'|'camera-show'`.
`StopReason` = `'stopped'|'tab-closed'|'source-ended'|'limit'|'disk-low'`; required (non-null) only
with `stop`, else `null`.

Field rules: `sessionId` lowercase UUID v4; `videoId` `^v_[A-Za-z0-9_-]{22}$`; `streamId` 1–512 chars;
`screenshot` a PNG data URL ≤ 40 MB; `words` ≤ 50 items of 1–40 chars; `options` exactly the keys of
`RecOptions` with valid values; `event` validated by `isStepEvent` (16.1).

### 5.3 Frame ↔ host channel
The recorded page is hostile, and the frames live in its window, so nothing between a frame and the
host goes through the page's window (`postMessage`): the page could read it, forge it (a frame's
WindowProxy, once the page holds it, can be navigated to the page's own document, which keeps the
same `contentWindow`), or hand the frame a port of its own. A frame cannot tell the host's content
script from the page's script (same window, same origin). Runtime messages carry a sender the
browser vouches for, so the frames use them:

- **Layout.** A frame sends `sw/frame-layout` `{ sessionId, op, x, y }`: `size` (x = width,
  y = height; 0 × 0 hides the frame, and removes the countdown), `move` (x = dx, y = dy, from the
  pill's grip and the bubble's drag and arrow keys) or `focus-page` (0, 0). The SW takes the frame
  kind from `sender.url` (`/src/page/frames/<kind>.html`), checks that the sender is a child frame
  (`sender.frameId > 0`) of the recorded tab (`sender.tab.id === rec.tabId`) and that `sessionId` is
  the live one, and passes it on, in order, to that tab's top frame as `page/frame-layout`. The host
  checks it like its other `page/*` messages (from the SW, exact keys, numbers in range, its own
  session) and lays out its frame of that kind. It carries no recording data.
- **Session id.** Frames are loaded as `chrome.runtime.getURL(PATHS.pill)` with nothing in the URL.
  A frame asks `sw/frame-hello`; the SW answers the live `sessionId` only to a child frame of the
  recorded tab whose host, asked with `page/frame-hello`, has mounted a frame of that kind for that
  session; anyone else gets `null` and the frame stays inert (a frame opened as a tab, in another
  tab, or embedded by a page). The frame sends that id in every command; the offscreen document
  rejects a command whose `sessionId` is not the live one (`E_NOT_RECORDING`).
- **The host listens to no window messages.** The page cannot reach the frames (they sit in a
  closed shadow root, so they are not in `window.frames`, and they never post to the page, so no
  `MessageEvent.source` hands one over). If a frame still loads a second document (its `load` event
  fires twice: something navigated it), the host removes it and adds a fresh frame in its place
  (the pill keeps its position).
- **Clicks the person can see.** The pill's Stop, Finish, Start over, Delete recording and the
  confirm button act on a pointer click only when IntersectionObserver v2 reported the control
  visible at the `pointerdown` that began it, on that same control (`trackVisibility: true`, `delay: 100`, `entry.isVisible`; false under `opacity` or a
  `filter` on `<html>`, or when page content covers the control). What is visible at the `click` does
  not count: the press ends typing in the page, whose picture hides Shuttle's frames, and a page could
  take its cover away once the press began. Only a press of over 1 s needs it at the `click` too. A press
  that begins while Shuttle's own frames are hidden for a picture is refused: the person sees the page
  there, and a page can cause pictures (by changing its address). Not covered: a page that moves a
  visible pill under the pointer just before the press. Where v2 is missing, the click must be trusted. Keyboard activation (a trusted click with `detail` 0) always counts. The tooltip
  layer is clipped so its shadow never covers the controls.
- **Badge.** While a capture runs, the toolbar badge is never empty (a steps-only session with no
  steps shows `0`), so a page that hides or covers the pill cannot hide that it is recording.

Session messages (`off/countdown-done`, `off/countdown-cancel`, `off/command`, `off/bubble-layout`,
`off/step-add`) are answered only by the document that hosts that session (offscreen document, or
the control window in screen mode); every other receiver stays silent.

Frames are web-accessible with `use_dynamic_url`; a page that embeds one by the extension's static
id gets an error page, and one that loads anyway gets no session id (above), so it is inert.

### 5.4 Steps capture (content → SW → offscreen)
`StepEvent` (built in `src/page/steps-core.js`, values already hidden in the page):
```js
/** @typedef {Object} StepEvent
 * @property {'click'|'type'|'select'|'check'|'uncheck'|'press'|'navigate'} action
 * @property {number} atMs            performance.timeOrigin + performance.now() (epoch ms); `type`: Date.now() at the first `input` in the field
 * @property {number} [doneAtMs]      `type` only: the last `input`
 * @property {{ url: string, title: string }} page
 * @property {{ url: string, selectors: SelectorCandidate[] }[]|null} frame
 * @property {TargetInfo|null} target
 * @property {string|null} value     null when hidden or not applicable
 * @property {string|null} key
 * @property {RedactedKind|null} redactedKind
 * @property {{ x: number, y: number, width: number, height: number }[]} privateRects  viewport CSS px, top frame coordinates
 * @property {{ width: number, height: number, devicePixelRatio: number }} viewport
 */
```
`TargetInfo` = `{ role, name, tag, text, label, placeholder, inputType, bbox, inShadowDom, candidates:
SelectorCandidate[] }`; `SelectorCandidate` = a pattern-format Selector before ranking (with
`matches`/`nth`). The SW: rejects events from tabs other than the session's tab (tab/steps mode) or
from a non-active tab (screen mode), drops events while `rec.state !== 'recording'`, calls
`captureVisibleTab(windowId, { format: 'png' })` unless the previous capture was < 500 ms ago and of the same page (`view`; then
`reuseLast: true`, `screenshot: null`), and forwards `off/step-add`. For `navigate`, steps.js sends
the event 1.5 s after `load`. A `type` step is sent at the field's `change` (it was left, or Enter), or
at Stop with the field still focused (`page/steps-flush`): then only when its text is not what it was
when the field was entered. That step has the text of the moment of Stop, and an unfinished end is
hidden too: a last word with `@` (with "hide emails") and six or more last digits. A field whose text
was typed in part during a pause (`page/steps-paused`) is private until it is emptied or its whole text is
replaced, also after it was left: its `type` step has `value: null`, `redactedKind: 'private-field'`, and
pictures blur it. The offscreen `step-store.js` ranks selectors, writes the instruction,
merges (pattern-format 2), renders the image, stores the step, bumps `stepCount`.

### 5.5 Check steps (review → SW → page)
Find only (pattern-format 6.3). `CheckStep` = `{ urlPattern: string, frame: string[]|null, role: string|null, name: string|null, selectors: Selector[] }` (the step's `page.urlPattern`, the address of each frame above its target, its target's role and name, and at most five ranked selectors, validated like `SelectorCandidate`). `CheckResult` = `{ status: 'ok'|'page-mismatch'|'missing'|'ambiguous', rank: number|null, kind: string|null, matches: number }` (`rank` is the 1-based position of the selector that matched).

The SW takes the tab (`E_TAB_CLOSED` if gone), needs its address (`E_PERMISSION_REFUSED` when the browser leaves it out, because the extension has no access to the site; the panel asks for the optional `<all_urls>` from a click, 3.6), answers `page-mismatch` when the address does not fit `urlPattern` (`urlMatches` in `src/lib/replay-check.js`), then injects `src/page/check.js` into every frame (`chrome.scripting.executeScript`, isolated world, `files`) and calls `shuttleCheckRun({ op: 'find', ... })` in each (`func`; no message listener in the page). Each frame answers `{ href, depth, counts[] }`; `combineFindings` picks the frame at the recorded depth (and address), then the first selector with exactly one match (`ok`), else the first with several (`ambiguous`), else `missing`. With `highlight`, an `ok` result is followed by `op: 'highlight'` in that frame: a temporary outline, drawn only when the element is already in view (otherwise `result.offscreen` is true and the panel says so; the page is never scrolled). The page script never clicks, types, focuses, scrolls or submits, writes nothing to the page's own elements and sends nothing. The one thing it adds is the outline: a single element with a closed shadow root, removed by the script after 2.5 s, on scroll or on leaving the page. A step with a target but no usable selector is `missing`; with no target it is `ok` by its address. If `executeScript` fails, the reply is `E_PERMISSION_REFUSED` only when `permissions.contains` says the step's site is not allowed; otherwise it is `E_INTERNAL` (passing: the panel stays on the step and looks again). A tab whose address is hidden while the step's site is allowed is on another site: `page-mismatch`. The panel asks for access to the Pattern's sites only (`origins` and frame addresses, as match patterns inside the optional `<all_urls>`).

---

## 6. Errors

### 6.1 `ShuttleError`
```js
export class ShuttleError extends Error {
  /** @param {string} code One of ERR. @param {string} message Plain English for people. */
  constructor(code, message) { super(message); this.name = 'ShuttleError'; this.code = code; }
}
```
`toErrorResponse(e)` maps a `ShuttleError` to `{ ok: false, error: { code, message } }` and anything
else to `E_INTERNAL` / "Something went wrong. Try again." (never leaks internals). UI shows the copy
from screens.md 13 by `code`, not `message`.

### 6.2 Extension codes (`ERR`)
| Code | Thrown by | Meaning |
|---|---|---|
| `E_BAD_MESSAGE` | `routeCheck` | malformed message |
| `E_FORBIDDEN_SENDER` | `routeCheck` | sender not allowed |
| `E_INTERNAL` | anywhere | unexpected |
| `E_NO_MIC_PERMISSION` | popup, offscreen | permission state `prompt` |
| `E_MIC_BLOCKED` | popup, offscreen | permission `denied` |
| `E_NO_CAMERA` | offscreen, bubble | camera unavailable or denied |
| `E_RESTRICTED_PAGE` | SW | tab URL restricted / injection refused |
| `E_PICKER_CANCELLED` | recorder | desktop picker closed without a choice |
| `E_CAPTURE_FAILED` | SW, offscreen | stream id or getUserMedia failed |
| `E_ALREADY_RECORDING` | SW | a session exists |
| `E_NOT_RECORDING` | offscreen | command without session / wrong `sessionId` |
| `E_TAB_CLOSED`, `E_SOURCE_ENDED`, `E_TOO_LONG`, `E_DISK_LOW` | offscreen | stop reasons surfaced to review |
| `E_PERMISSION_REFUSED` | popup, setup, SW (`sw/check-step`) | `chrome.permissions.request` returned false; or the extension has no access to the page it was asked to check |
| `E_NOT_FOUND` | store | no such video locally |
| `E_PREPARE_FAILED` | prepare.js | tidy or edit rendering failed |
| `E_SERVER_UNREACHABLE` | net | network error, timeout, 5xx after retries |
| `E_SERVER_AUTH` | net | 401 |
| `E_SERVER_FULL` | net | 507 |
| `E_SERVER_VERSION` | net | the server is older than the extension can use: `apiVersion` below `MIN_SERVER_API` (`src/lib/server-version.js`), or 404 on `/api/health` |
| `E_EXTENSION_OLD` | net | the server is newer than this extension: `apiVersion` above `API_VERSION`. Copy: "Your server is newer than this copy of Shuttle. Update Shuttle to keep sending links." |
| `E_SERVER_NOT_SHUTTLE` | net | `/api/health` answered but not `{ name: 'shuttle' }` |
| `E_SERVER_OTHER` | offscreen jobs | The video's link (or the copy to delete) is on another server than the connected one: the job waits and sends nothing |
| `E_SERVER_RATE_LIMITED` | net | 429 (has `retryAt`) |
| `E_SERVER_REJECTED` | net | other 4xx (bug: logged, not retried) |
| `E_SERVER_CONFLICT` | net | 409 (`createVideo` answers 409 with the existing video instead of throwing) |
| `E_AI_LIMIT` | net | 429 with server code `E_AI_LIMIT` (has `retryAt`) |
| `E_AI_FAILED` | net | 502 with server code `E_AI_FAILED` |

`src/net` attaches `retryAt` (epoch ms) as an extra property on rate-limit errors.

### 6.3 Server codes (HTTP body `{ "error": { "code", "message" } }`)
| Code | Status | When |
|---|---|---|
| `E_AUTH` | 401 | missing/wrong owner key |
| `E_RATE_LIMITED` | 429 | any limiter; body adds `retryAfter` seconds, header `Retry-After` |
| `E_BAD_REQUEST` | 400 | validation failure (message names the field) |
| `E_NOT_FOUND` | 404 | unknown video, upload, file |
| `E_CONFLICT` | 409 | id already exists; upload not open; part sizes inconsistent |
| `E_TOO_LARGE` | 413 | body over its limit |
| `E_UNSUPPORTED_TYPE` | 415 | wrong `Content-Type` for a file/part/segment |
| `E_STORAGE_FULL` | 507 | total cap or per-video cap reached |
| `E_AI_LIMIT` | 429 | daily transcript budget used; body adds `retryAt` |
| `E_AI_FAILED` | 502 | Workers AI error |
| `E_INTERNAL` | 500 | unexpected (details only in `console.error`, never in the body) |

---

## 7. Settings and small state (`chrome.storage`)

### 7.1 `chrome.storage.local`
| Key | Type | Writer | Notes |
|---|---|---|---|
| `settings` | `Settings` (16.4) | popup, options | validated by `normalizeSettings`. The popup also writes `lastKind` (the kind it preselects: `video` on first run, then the last one started or picked) and `stepsHintSeen` (the one-time "Steps + narration use about a tenth of the storage of a video" hint, closed with "Got it" or ended by the first steps capture) |
| `bubble` | `{ x: number, y: number, size: 'S'\|'M'\|'L' }` | host.js | position in viewport px from bottom-left |
| `server` | `{ origin: string, connectedAt: number } \| null` | setup | `origin` normalized, no trailing slash |

The owner key is NOT in `chrome.storage`: content scripts can read `chrome.storage.local`, so the key
lives in the extension-origin IndexedDB store `secrets` (8.3), which page processes cannot reach. Only
`src/net/server-config.js` reads it (through `src/store/db.js`).
| `serverStatus` | `{ ok: boolean, code: string\|null, usage: Usage\|null, checkedAt: number }` | `src/net/server-config.js` (`checkServer()`) | popup/library notices |

### 7.2 `chrome.storage.session`
| Key | Type | Writer |
|---|---|---|
| `rec` | `RecState \| null` | SW (verbatim from offscreen) |
| `progress` | `Record<videoId, JobProgress>` | SW (verbatim from offscreen) |
| `lastError` | `{ code: string, at: number } \| null` | SW; popup clears it after showing |

`JobProgress` = `{ sending: { sentBytes, totalBytes } | null, preparing: boolean, transcript: {
done, total, state: 'running'|'limit'|'failed'|'done'|'none', retryAt: number|null } | null, edit:
'idle'|'saving'|'saved'|'failed', server: RecState['server'], removal: 'none'|'removing'|'waiting', link: string|null }`. `removal`: a
server copy still to be deleted (`removalState`). `server` is `connecting`
while there is a link that does not work yet (`linkReady` in `src/lib/send-state.js`), then `sending`.

---

## 8. Local storage layout

### 8.1 Rules
- All IndexedDB and OPFS access goes through `src/store/*` (policy lint).
- The offscreen document is the only writer of media files (`original.*`, `final.*`, audio
  segments, posters, waveforms) and of `jobs`. Pages write metadata (title, edits, step edits) and the
  "hide more" screenshot, then send `off/kick`.
- `navigator.storage.persist()` is requested once (welcome page); `unlimitedStorage` is granted.

### 8.2 IDs
`videoId` = `'v_' + base64url(16 random bytes)` (`newVideoId()` in `src/lib/ids.js`, created by the
SW at start and used as the server id). `stepId` = `'s_' + base64url(8 bytes)` truncated to 10 chars.

### 8.3 IndexedDB database `shuttle`, version 1 (`src/store/db.js`)
| Store | keyPath | Indexes | Value |
|---|---|---|---|
| `videos` | `id` | `createdAt` | `VideoRecord` |
| `steps` | `id` | `videoId`, `[videoId, order]` | `StepRecord` |
| `segments` | `[videoId, n]` | `videoId` | `SegmentRecord` |
| `parts` | `[videoId, uploadId, n]` | `[videoId, uploadId]` | `{ videoId, uploadId, n, etag, size }` |
| `jobs` | `id` (`${videoId}:${type}` or `${videoId}:transcribe:${n}`) | `state`, `videoId` | `Job` |
| `pending` | auto-increment | `videoId` | `{ videoId, patch: VideoPatch, at }` (link settings changed while offline) |
| `secrets` | `name` | — | `{ name: 'ownerKey', value: string }` (v0.1); `{ name: 'hideWords', value: string[] }`; `{ name: 'hideEmails', value: boolean }` (a copy of the "hide emails" setting for the offscreen document, which has no `chrome.storage`; it hides spoken private values in `said`, 9.5; missing means hide) |

```js
/** @typedef {Object} VideoRecord
 * @property {string} id
 * @property {'video'|'steps'} kind
 * @property {'tab'|'screen'|'camera'|null} source
 * @property {string} title
 * @property {boolean} titleEdited
 * @property {number} createdAt
 * @property {boolean} [withServer]  a server was set up when the recording started (missing before 0.3.1)
 * @property {boolean} [keepHere]    the owner keeps it off the server (9.7): no job sends any of it; only "Send link" clears it
 * @property {'recording'|'recovered'|'ready'|'failed'} state  'recording' while live; 'recovered' after crash recovery;
 *                                                     'failed' when nothing could be saved (empty or unreadable file)
 * @property {StopReason|null} stopReason
 * @property {string[]} warnings                         e.g. 'mic-silent', 'mic-lost'
 * @property {string|null} mimeType                      container of original.*
 * @property {'video/mp4'|'video/webm'|null} [finalMimeType]  container of final.* (missing: as original)
 * @property {number} durationMs                         original active duration
 * @property {number} width
 * @property {number} height
 * @property {number} bytes                              original size
 * @property {Edits} edits                               see 16.6 edits.js
 * @property {number} editsVersion                       +1 per edit; render jobs carry it
 * @property {number} finalEditsVersion                  editsVersion of final.* (-1 none)
 * @property {{ width: number, height: number, devicePixelRatio: number }|null} viewport  of the first step page
 * @property {{ origin: string, slug: string, link: string, liveUploadId: string|null, finalUploadId: string|null,
 *              sentEditsVersion: number, hasPassword: boolean, expiresAt: string|null, allowDownload: boolean,
 *              revoked: boolean, viewCount: number, partSize?: number, sentTitle?: string,
 *              sentSteps?: number, triedSteps?: number, sentReport?: boolean, triedReport?: boolean,
 *              sentPoster?: boolean } | null} remote
 *              `triedSteps`: 9.3, what an unfinished publish may have left on the server
 * @property {{ wanted: boolean, done: number, total: number, state: 'none'|'running'|'limit'|'failed'|'done' }} transcript
 * @property {number} patternVersion                      +1 on any step change; publish jobs carry it
 * @property {number} sentPatternVersion
 * @property {string} [doneWhen]                         author's "Done when", one line, <= 300; empty or missing = automatic
 * @property {{ on: boolean, expected: string, actual: string }} [bugReport]  bug report (pattern-format 1.7), as typed;
 *              `on: false` keeps the texts here and publishes none. Both are additive.
 *   They and `goal` are stored with the `patternVersion` bump in one write, and only the changed field of `bugReport`.
 */
/** @typedef {Object} StepRecord  pattern-format Step fields minus `index` and `screenshot`, plus:
 * @property {string} videoId
 * @property {number} order            float for cheap reorder; renumbered to 1..n on save
 * @property {string|null} shotFile    '<stepId>.webp' in OPFS steps/
 * @property {number} [doneMs]         its real moment (typing: the last input); cuts are compared with it
 * @property {number} [leftMs]         typing: when the field was left
 * @property {number} [shotMs]         when the picture was taken
 * @property {boolean} deleted         soft delete for the 8 s undo, purged after
 * @property {string|null} [note]       author's tip or warning (pattern-format 1.2), 1-500 chars; missing = null
 * @property {string|null} [section]    heading that starts a section at this step, 1-80 chars; missing = null
 *   `note` and `section` are additive (no IndexedDB version bump). Changing either bumps `patternVersion`
 *   (the review page's `onChanged`), so `publish` sends the Pattern again.
 */
/** @typedef {Object} SegmentRecord
 * @property {string} videoId @property {number} n @property {number} startMs @property {number} durationMs
 * @property {'pending'|'sent'|'done'|'failed'} state
 * @property {TranscriptSegment|null} result
 */
```

### 8.4 OPFS (extension origin, `src/store/opfs.js`)
```
/videos/{videoId}/original.{mp4|webm}   live recording, appended through the sync access handle worker
/videos/{videoId}/final.{mp4|webm}      tidy or edited output (replaced atomically: write final.tmp, then move);
                                        H.264 is always in final.mp4, also when original.* is WebM
/videos/{videoId}/preview.mp4           H.264-in-WebM originals only: the tidy output kept when a render
                                        replaces final.mp4 (Chrome cannot seek in original.webm)
/videos/{videoId}/poster.webp           640 px wide, picture 1.5 s in (not the first frame)
/videos/{videoId}/waveform.bin          Float32Array peaks, 100 per second of original
/videos/{videoId}/audio/{n}.wav         transcript segment (16 kHz mono WAV) until its job is done (then deleted)
/videos/{videoId}/steps/{stepId}.webp   step screenshots (final processed image only)
```
`src/store/opfs.js` API: `appendOriginal(videoId, chunk: Blob): Promise<number>` (returns new size;
uses the worker), `truncateOriginal(videoId)`, `readSlice(videoId, name, start, end): Promise<Blob>`,
`getFile(videoId, name): Promise<File|null>`, `writeFile(videoId, name, blob)`, `moveFile(videoId,
from, to)`, `deleteFile(videoId, name)`, `deleteVideoFiles(videoId)`, `usage(): Promise<number>`.
Crash safety: `appendOriginal` writes with `FileSystemSyncAccessHandle.write` + `flush()` per chunk,
so everything written before a crash survives (a `createWritable` stream would lose it).

### 8.5 Copies in the owner's folder ("Also save a copy to a folder")
Off by default. The owner picks a folder with Chrome's picker (`src/ui/folder-access.js`); each
recording finished after that gets a folder of its own there: `{YYYY-MM-DD} {title}/` with
`{title}.{mp4|webm}`, `{title}.vtt` (when the transcript is complete) and the Pattern folder of
"Save file" (`src/lib/pattern-folder.js`, one builder for both, so the same values are hidden).

- **Own database** `shuttle-folder`, version 1 (`src/store/folder-db.js`), so `shuttle` keeps its
  version: store `config`, key `folder` (`CopyFolder`: `id`, `name`, `handle`, `on`, `before`: the
  recordings that were finished when it was turned on, which are copied only on request), and store
  `copies`, key `videoId` (`FolderCopy`: the row is the queue, the list of written files and the
  state the pages show).
- **Own lane** (`src/offscreen/folder-lane.js`), one copy at a time, next to the job queue and never
  in it: a slow drive holds up no send, render or Stop. It is poked when a job finishes, a session
  ends, on `off/kick` and `off/hide-changed`. `copyKey` (`src/lib/folder-copy.js`) says whether a copy
  is out of date. A recording in state `recording` or `failed` is never copied; a video waits until
  `finalIsCurrent` (`src/lib/edits.js`). A copy that exists gets its captions and Pattern files at
  once, before the new video is ready. The words are the whole transcript, or for a `keepHere`
  recording what was written before it left the server; a copy never waits for them.
- **Only Shuttle's files.** `src/store/folder-writer.js` replaces a file only when it is in the
  recording's list and still has the content that was written (SHA-256; the video by size). Any
  other file is left alone and named in `kept`. An existing folder is never used (` (2)`, ` (3)` …),
  nor the name of another recording's folder that the owner moved away.
  The folder and file names stay on a rename. Nothing finished is ever deleted, also when the
  recording is deleted in Shuttle. A file that is not part of the recording any more (the picture of
  a deleted step, captions that are gone) is emptied: a 1x1 picture, or no text.
- **Writing.** The list is stored as `done: false` first, then `createWritable` (Chrome writes
  `{name}.crswap` and swaps on close: a failed write leaves the old file whole), then the size is
  checked. `move()` is not used: it cannot replace a file without a click. Shuttle's own unfinished
  new file and a `.crswap` left by a crash are removed. Every call has a time limit.
- **Failures.** `waiting` with a problem: `permission` (until a click), `preparing` (until the video
  is ready), `missing`, `full`, `size`, `slow`, `write` (tried again after 5 s, doubling to 30 min; the
  document stays open for 10 tries, and the next start or page goes on at once). `failed`: `too-big` (4 GB or
  more and refused, not merely unanswered; `key` keeps what was refused) and `unprepared`; "Try again", a
  new version of the recording or another folder runs it again.
- **Permission** (Chromium 158). The pick allows the folder until the last Shuttle page has been
  closed for a few seconds; then `queryPermission` answers `prompt` in pages and in the offscreen
  document. `requestPermission` needs a click on a page. The next request offers "Allow on every
  visit"; after that both contexts have `granted` at every start, with no page open. So the lane
  only ever queries, and the library, the review page and the settings show "Allow saving to
  {folder}" (not the popup: it closes when Chrome's prompt takes the focus). Chrome refuses a whole drive and system
  folders such as `AppData`.
- The session key `folderCopy` (`{ videoId, at }`, written on `sw/folder-state`) tells the pages to
  read the store again.

---

## 9. Media pipeline

### 9.1 Live upload (`src/offscreen/live-upload.js`)
- Part size `PART_SIZE = 8 * 1024 * 1024`. Part `n` (1-based) = bytes `[(n-1)*PART_SIZE, n*PART_SIZE)` of
  `original.*` (`partRange()` in `src/lib/parts.js`). Every part except the last is exactly
  `PART_SIZE` (R2 rule).
- While recording, when `appendOriginal` returns a size ≥ `n*PART_SIZE`, part `n` is read back with
  `readSlice` and sent (`api.putPart`). Max 2 parts in flight. Confirmed parts go to the `parts`
  store.
- Failure: retry with `retryDelay(attempts)` = min(60 s, 1 s × 2^attempts) + up to 20% jitter;
  `rec.server = 'offline'` after the first network failure, back to `sending` on success. Nothing is
  lost: parts come from the file.
- At stop: send the remaining parts including the short last part, then `completeUpload(id,
  liveUploadId, { parts, durationMs, width, height, bytes, final: false })`. The link plays from now on.
- Restart: `abortUpload`, delete `parts` rows, `truncateOriginal`, `startUpload` again.
- No server, or server `full`/`auth`: no live upload; `create-remote` job runs later (9.6).

### 9.2 Tidy pass (after every stop, `prepare.js`)
MediaRecorder output has no duration and no seek index. `tidy(videoId)` remuxes `original.*` to
`final.*` (mediabunny `Conversion`, `fastStart: 'in-memory'` up to 1 GB, index at the end above),
then makes `poster.webp` and `waveform.bin`. The video is copied, never re-encoded. H.264 goes into
`final.mp4` also when it was recorded in WebM (`finalMimeType: 'video/mp4'`); VP8 and VP9 stay in
WebM. Opus going into MP4 is re-encoded to AAC when `canEncodeAudio('aac')` (64 kbps, else 96 kbps:
Chrome's Windows encoder takes 96 kbps and up), because Safari plays Opus in MP4 badly or not at
all; without an AAC encoder Opus is copied. On a recovered (truncated) file it reads up to the last
complete fragment/cluster. An empty original, or one with no readable video, marks the video
`failed` (never `ready`); so does a Stop with 0 bytes recorded, and crash recovery of an empty file.
The review page then says "Nothing was recorded" and offers Delete. If there are edits, `render`
runs instead (9.4).

Chrome cannot seek in H.264 recorded in WebM (no index: `PIPELINE_ERROR_DECODE`), so the review page
plays `final.*` while it has no edits, `preview.mp4` (9.4) when it has, and switches from
`original.webm` to one of them as soon as it exists.

### 9.3 Sending the final file
`send-final` job: `startUpload(id, { mimeType, hidePrevious })` → parts from `final.*` → `complete`.
`hidePrevious` is `true` when `edits` has any cut or trim (so the untrimmed version is hidden at once,
viewer 12.6), `false` for a plain tidy. The server deletes the previous media object on complete.
`remote.sentEditsVersion = finalEditsVersion` on success.

A video whose server media was removed (`VideoInfo.mediaRemovedAt` set, retention 10.8) stays
removed: `send-final` first reads `getVideo` and, when `mediaRemovedAt` is set, sends nothing (no
upload, not even a hiding one), sets `remote.sentEditsVersion = finalEditsVersion` and clears
`remote.hide`; the edit stays on this computer. The review page does the same at the first trim or
cut (no hiding upload, `remote.hide` cleared) and says once per video (`removedNoticeShown`): "The video
was removed from your server to save space. Your edits stay on this computer; steps and notes still
update the link." `publish` still runs, so step changes reach the link.

Trimming a video that already has a link (T-15): at the first change that removes anything, the
review page records `remote.hide = { uploadId, minVersion: editsVersion + 1 }` and, when the server
says `ready`, opens an upload with `hidePrevious: true` at once (the link shows "almost ready").
When the server is `recording` or `processing`, `uploadId` stays null and the offscreen document
opens it as soon as a copy is served (after `finish-live`, `create-remote` and `send-final`).
`send-final` does not send a final file older than `minVersion`, sends with `hidePrevious` while
`hide` is set, and clears it. Undoing every edit aborts the hiding upload. The page says once per
video (`cutNoticeShown`) that people who opened the link before may have seen the whole video.
`publish` leaves out steps inside trimmed or cut parts (`keptSteps`; a `type` step belongs to
the part of its last input, the local field `doneMs`; when only its beginning was cut its time is the first
moment that stays, `stepVideoMs`), leaves out (and deletes on the server) the picture of a step when the
picture was taken in a removed part or within 250 ms of one (`pictureOf`: the picture of a typed step is
taken when the field is left, long after the typing; the step stays), re-sends the Pattern when the
edits change or when the narration attached to the steps changes (`remote.sentTranscript` = cue count and
the last cue's end, so a transcript that arrives after the Pattern was sent reaches `pattern.json` and
`pattern.md` as `said`; the pictures are not sent again for that), and deletes step pictures, `pattern.*`, `ai.md` and `poster.webp` that no longer
belong. A step deleted in the review page is removed from IndexedDB and OPFS after its 8 s undo
time (or when the next review page opens).

The post-Stop tidy + re-send is invisible: the link works from Stop on (the live copy), status stays
"Sent", `JobProgress.preparing` and `sending` are NOT set for a plain tidy re-send (only for edit
renders and for first-time sends), the viewer keeps playing the live copy until `complete` swaps the
object, and a failed tidy re-send is retried silently (the live copy stays valid). Cost: one extra
copy of each video's bytes in R2 operations and upload bandwidth; no extra storage after `complete`.

### 9.4 Edits (trim and cuts)
- `Edits` = `{ trimStartMs: number, trimEndMs: number|null, cuts: { startMs: number, endMs: number }[] }`
  in original time; normalized by `normalizeEdits()` (sorted, merged, clamped, min 1 s kept).
- `editsVersion` starts at 0 (no edits); the tidy output has `finalEditsVersion = 0` and the same
  timeline as `original.*`.
- Preview: the review page plays `final.*` when `finalEditsVersion === 0` (seekable, same timeline),
  otherwise `original.*`, skipping removed ranges with `keptRanges()` (seek on `timeupdate` +
  `requestVideoFrameCallback`), and shows edited time with `toEdited()`.
- Saving: the review page writes `edits` + `editsVersion+1` to IndexedDB 2 s after the last change
  and sends `off/kick`. The offscreen `render` job (latest `editsVersion` only; an older running render
  is aborted with `AbortController`) re-encodes the kept ranges of `original.*` into `final.tmp` with
  mediabunny (decode → re-timestamp → encode H.264 in MP4 with AAC (Opus when AAC cannot be encoded),
  or VP9/Opus in WebM, at the source video bitrate and `AUDIO_BPS`; exact cuts, not keyframe-snapped),
  keeps the tidy output as `preview.mp4` when the original is H.264 in WebM (8.4), moves the render
  to `final.*`, makes a new poster, then queues `send-final`,
  `stitch` and `publish` (step `videoMs` change).
- `Undo all changes` = edits back to `{ 0, null, [] }` → `render` becomes a plain `tidy`.

### 9.5 Transcript
- During recording each closed audio segment is written to `audio/{n}.wav` (4.2) and a `transcribe:{n}`
  job is queued (runs at once when online).
- `transcribe:{n}`: `api.postSegment(id, n, blob, { startMs, durationMs })` → `SegmentRecord.result`
  (cue times already in original time) → delete the audio file.
- `stitch` (after all segments are done, and after every render): `stitchSegments()` →
  `mapTranscript(…, edits)` → `PUT files/transcript.json` and `PUT files/captions.vtt` (from `toVtt()`).
- Narration in the Pattern: `buildPattern` gets the edited transcript and attaches each cue to a step
  (`attachNarration`, pattern-format 1.2), hidden like a typed value with the user's settings
  (`db.getHideEmails()`, `db.getHideWords()` in the offscreen document); notes and section headings are
  hidden the same way. `publish` therefore sends `pattern.json` and `pattern.md` again after `stitch`
  when the transcript is new or changed, and when the hide settings changed (`remote.sentRedaction`, a
  fingerprint; `src/lib/publish-plan.js`; the options page sends `sw/hide-changed` when they are saved:
  it queues `publish` only for Patterns whose fingerprint differs, and never aborts or re-queues a
  render or retries a failed job; the update migration (`migrateSettings`, `runtime.onInstalled` with
  reason `update`) writes the `hideEmails` copy so an upgraded install uses its real setting at once); pictures are sent again only when the steps changed. `ai.md` lists in `## Transcript`
  the cues that no step holds in full.
- Steps-only: Stop queues `publish` at once with `first: true` (it runs before the transcript parts), so the
  link works whatever the transcript does; `stitch` queues it again when the transcript is there. "Sent" is
  shown only once the link works (`linkReady`). Captures 0.3.0 left unsent are queued by `catchUp` when the
  offscreen document opens; `runtime.onInstalled` (`update`) opens it. While the link is off, no new
  `publish` is queued by itself for changed steps or a changed title (after a change of the "hide" settings
  the Pattern files are). What the owner asked for before does go on, because it would be stranded otherwise
  (nothing queues it again when the link comes back): `render` of a saved edit and the jobs it queues (a trim
  must reach the server's copy before the link is on again), `patch` (link settings saved offline, such as a
  password), and after a crash `finish-live` and `transcribe` of the recording.
- What a `publish` that stops half-way leaves on the server is taken off by the next one: before the first
  file goes, `remote.triedSteps` is set to the highest step position that may have a picture (0 again when
  the publish finishes), and `sentAi`, `sentPoster` say what may be there. While it is above 0 the next
  publish sends the Pattern and the pictures again and deletes the positions above the last step up to it,
  and with no step left `pattern.json`, `pattern.md` and `ai.md`. A link made before 0.3.1 has no
  `triedSteps`: its first publish deletes up to `patternVersion` positions (every step added counted in it).
  `sentSteps` still means "of a publish that finished" (`linkReady`).
- A bug report (`bugReport.on`) sends `pattern.json`, `pattern.md` and `ai.md` also without steps, and
  the hide settings re-send it too. `remote.triedReport` (set before the first file goes) and
  `remote.sentReport` (after a publish that finished; `linkReady`) say that one may be on the server, so a
  recording without steps that is a guide again has those files deleted. The two texts and `doneWhen` are
  part of `remote.sentText`.
- Steps-only with narration (`kind: 'steps'`, mic on, server set up): the same jobs. The server accepts
  `POST segments/{n}` and the transcript files for a steps video. `durationMs` of the record (the
  active time) bounds the cues. A capture whose server could not be reached at the start queues
  `create-remote` at Stop (when it has steps or segments), which creates the video, queues the
  unfinished `transcribe` jobs and `stitch`, then `publish`. After a crash, `recover` sends only
  what was meant for a server (`remote`, or `withServer` on the record; a record without the field waits
  for "Send link"), and no steps while the link is off. It keeps the closed
  parts, sets `durationMs` to the end of the last one, queues `transcribe` for every part that is not
  done (a part stored just before the crash may not have had its job queued; the same for the parts of
  a recovered video) and queues `stitch` (or `create-remote` when there is no server video yet).
- `stop` queues `stitch` when the recording has parts and a server video (a last part can finish before the state says `ready`, for example Stop while paused); `stitch` does nothing until every part is done, and the last `transcribe` queues it again.
- `E_AI_LIMIT`: job state `waiting`, `runAfter = retryAt`; `progress.transcript.state = 'limit'`.

### 9.6 Job queue (`src/offscreen/jobs.js`)
`Job` = `{ id, videoId, type: JobType, state: 'pending'|'running'|'waiting'|'failed'|'done', attempts,
runAfter: number, version: number, error: { code, message } | null, first?: boolean }` (`first`: runs before
`transcribe`).
`JobType` = `'create-remote'|'finish-live'|'tidy'|'render'|'send-final'|'transcribe'|'stitch'|'publish'|'patch'|'delete-remote'`.

| Job | Needs server | Runs after | Does |
|---|---|---|---|
| `create-remote` | yes | `delete-remote` of the same video | For a video recorded without a reachable server (the server could not be reached at the start, or none was connected: "Send link"). First, when the video has no transcript parts (none were cut while recording), cuts them from `original.*`'s audio like a live recording's (16 kHz mono WAV, 30 s, `audio/{n}.wav` + `segments` rows, stored when all are written; no audio: none). Then `POST /api/videos` with the local id (idempotent: 409 with same id → `GET`), a new upload of `final.*` when present else `original.*` (progress in `JobProgress.sending`), `transcribe` for every part not done (`stitch` when all are), `publish`. Run again after a restart, it sends the file again in a new upload |
| `finish-live` | yes | stop | remaining parts + complete of the live upload |
| `tidy` | no | stop | 9.2 |
| `render` | no | edit saved | 9.4 |
| `send-final` | yes | `tidy`/`render`, `create-remote` | 9.3 |
| `transcribe` | yes | segment closed | 9.5 |
| `stitch` | yes | all `transcribe` done; `render` | 9.5 |
| `publish` | yes | stop (steps), step edit, title change, `stitch`, `render` | sends `pattern.json`, `pattern.md`, `ai.md`, step images (only changed), deletes removed step images, `poster.webp`; `PATCH` title |
| `patch` | yes | link setting changed offline | applies `pending` rows in order |
| `delete-remote` | yes | local delete (an unfinished one outlives the video's rows); delete of a recording that is only on the server (the library shows it as "Deleting from your server…" until it is done); "Remove from server, keep here"; "Cancel" when the server could not be reached | `DELETE /api/videos/{id}` (404 = done) |

"Cancel" (`off/send` with `cancel: true`) while `create-remote` is open or failed: the running
upload stops (the part on the wire is aborted), the video's `create-remote`, `send-final`,
`transcribe`, `stitch`, `publish` and `patch` jobs and its `pending` rows are deleted, the handler
ends at its next step, the video is deleted on the server (or `delete-remote` is queued when the
server cannot be reached; a new `create-remote` waits for it), `remote` is set to null and `keepHere`
to true. Parts
already transcribed are kept and re-sent with `stitch` on the next send. The pages read the jobs
(`listJobs`) and decide with `sendState()` (`src/lib/send-state.js`) whether to show "Send link",
the progress with "Cancel", or what a stuck send needs.

Rules: one job per `id`; queueing an existing pending job bumps its `version` instead of duplicating;
jobs with `E_SERVER_AUTH`/`E_SERVER_FULL`/`E_SERVER_VERSION`/`E_EXTENSION_OLD` go to `waiting` until `off/kick` (setup and
library send it); network errors back off with `retryDelay`; `E_SERVER_REJECTED` → `failed` (shown
with "Try again"). The offscreen document reports `sw/lifecycle jobs-pending` so the SW keeps it
alive, and `sw/offscreen-idle` 60 s after the queue is empty and no session is live. On
`runtime.onStartup` the SW opens the offscreen document when the `jobs` store has non-done jobs.

### 9.7 Recordings kept off the server (`keepHere`)

**Keep on this computer.** With a server set up, the popup asks where a recording goes; the choice
is `settings.keepHere` and travels in `RecOptions.keepHere`. The session then behaves as if no
server were set up (`serverOf` in `session.js`): no server video, no live upload, no transcript
parts, no narration mic in a steps capture. The record has `keepHere: true, withServer: false`.

**Remove from server, keep here.** Allowed only when `localCopyComplete` (`src/store/local-copy.js`)
finds the original with all its bytes, the final file when one was made, and every step picture. In
one IndexedDB transaction (`forgetRemote`): `remote: null`, `keepHere: true`, every job that sends
something and every `pending` row deleted, `delete-remote` queued. A file on its way is aborted. The
request that runs at that moment may finish; `delete-remote` always runs after it, so what it sent
goes too. While the server cannot be reached the job waits and the pages say so. The job keeps the
`origin` of the server that has the copy and never asks another one (its 404 would look like
success); a waiting one is tried again whenever the offscreen document opens and after a server is
connected. Its job id has the origin, so removals from two servers
do not replace each other. A new `create-remote` to the same server waits for it, also when it
`failed`. In the same way every job of a video whose link is on another server than the connected one
waits (`E_SERVER_OTHER`) and sends nothing there. "Cancel" uses the same steps.

**The gate.** `onlySent` in `tasks.js` stands in front of every job that sends something: for a
`keepHere` record it returns before any request, whatever queued the job (recovery, an update, a
restart, new "hide" settings, "Try again"). A request inside a job that is already running is
refused once its send was cancelled. `recover()` queues no sending job for such a record.

**Send link** clears `keepHere`, waits for an open `delete-remote`, then runs `create-remote`: a new
server video with a new slug (the old link stays dead). A video's transcript parts are made from its
file; a steps capture that was kept has no narration to send.

---

## 10. Server HTTP API (complete)

### 10.1 `server/wrangler.toml` (template)
```toml
name = "shuttle"
main = "src/index.js"
compatibility_date = "2026-11-01"
workers_dev = true
preview_urls = false             # no extra *-shuttle.….workers.dev address for each version

[assets]
directory = "./public"
binding = "ASSETS"
run_worker_first = true          # every response goes through the Worker so headers apply

[[r2_buckets]]
binding = "BUCKET"
bucket_name = "shuttle-videos"   # setup may add a suffix if taken

[[d1_databases]]
binding = "DB"
database_name = "shuttle"
database_id = "REPLACED_BY_SETUP"
migrations_dir = "migrations"

[ai]
binding = "AI"

[[ratelimits]]
name = "RL_API"
namespace_id = "1001"
simple = { limit = 600, period = 60 }

[[ratelimits]]
name = "RL_AUTH_FAIL"
namespace_id = "1002"
simple = { limit = 10, period = 60 }

[[ratelimits]]
name = "RL_UNLOCK"
namespace_id = "1003"
simple = { limit = 5, period = 60 }

[[ratelimits]]
name = "RL_UNLOCK_IP"
namespace_id = "1004"
simple = { limit = 20, period = 60 }

[[ratelimits]]
name = "RL_PUBLIC"
namespace_id = "1005"
simple = { limit = 300, period = 60 }

[triggers]
crons = ["17 3 * * *"]

[vars]
APP_VERSION = "0.4.0"
MAX_TOTAL_BYTES = "9000000000"      # the default; setup lowers it in wrangler.local.toml when other buckets share the free 10 GB
MAX_VIDEO_BYTES = "4000000000"
AI_DAILY_SECONDS = "12600"          # 210 min of the ~214 free Whisper minutes a day
PASSWORD_ITERATIONS = "600000"      # client-side PBKDF2 the gate page and the extension must use (13.2)
# secrets (wrangler secret put): OWNER_KEY, COOKIE_SECRET, PASSWORD_PEPPER
```

### 10.2 Conventions
- Owner API under `/api/`, JSON bodies `application/json; charset=utf-8` unless noted; responses
  JSON with the API headers (14.2). IDs in paths are validated by regex before any lookup (bad → 404).
- Auth: `Authorization: Bearer shk_<43 base64url chars>`. Never in URLs, cookies or bodies.
- Order of checks for `/api/*` (except `/api/health`): `RL_API` by IP → `Origin` check (a request
  with an `Origin` that starts with `http://` or `https://` gets 403 `E_AUTH`; extension requests
  carry `chrome-extension://…` or none) → owner key → handler.
- No CORS: the server never sends `Access-Control-*` headers; `OPTIONS` → 405. The extension reaches
  the server through the host permission granted at setup.
- `VideoInfo` (every video in responses):
```json
{
  "id": "v_…", "slug": "…22…", "link": "https://{host}/v/{slug}", "kind": "video",
  "title": "…", "status": "recording|processing|ready",
  "mimeType": "video/mp4", "bytes": 0, "durationMs": 0, "width": 0, "height": 0,
  "hasPoster": false, "hasTranscript": false, "hasPattern": false, "stepCount": 0,
  "hasPassword": false, "expiresAt": null, "allowDownload": false, "revoked": false,
  "keepMedia": false, "mediaRemovedAt": null,
  "viewCount": 0, "createdAt": "…", "updatedAt": "…"
}
```
  `keepMedia` and `mediaRemovedAt` (iso or null) were added with the retention rule (10.8); a 0.2 server
  does not send them, and the extension then hides the pin and the "Video removed" badge. After the rule
  removed the media: `bytes` is 0, `status` stays `ready`, `mimeType`/`durationMs`/`width`/`height` keep
  their values, and `mediaRemovedAt` is the time it was removed. `link` uses the request's own origin. `status`: `recording` = no complete media yet; `processing` = an
  open upload with `hidePrevious`, or a `steps` video without `pattern.json`; `ready` otherwise.

### 10.3 Owner endpoints
| Method, path | Request | Success | Errors |
|---|---|---|---|
| `GET /api/health` (no auth, no Origin check) | — | 200 `{ "name": "shuttle", "version": "0.4.0", "apiVersion": 1 }` | — |
| `GET /api/me` | — | 200 `{ "apiVersion": 1, "usage": { "bytes", "videos", "capBytes", "maxVideoBytes", "freeableBytes" }, "ai": { "secondsToday", "dailySeconds", "resetAt" }, "limits": { "partSize": 8388608, "maxDurationMs": 7200000 } }` | 401, 429 |
| `POST /api/videos` | `{ "id": "v_…", "title": string 1–120, "kind": "video"\|"steps", "media": { "mimeType": "video/mp4"\|"video/webm" } \| null, "link": { "password": LinkKey\|null, "expiresAt": iso\|null, "allowDownload": bool } }` (`LinkKey` in 13.2) | 201 `{ "video": VideoInfo, "upload": { "uploadId", "partSize" } \| null }` (`upload` when `media` given) | 400, 409 (id exists: body has `video`), 507 |
| `GET /api/videos?cursor={c}&limit={1–100, default 50}` | — | 200 `{ "videos": VideoInfo[], "nextCursor": string\|null }` newest first; cursor = opaque base64url of `created_at,id` | 400 |
| `GET /api/videos/{id}` | — | 200 `VideoInfo` | 404 |
| `PATCH /api/videos/{id}` | any of `{ "title", "password": LinkKey\|null, "expiresAt": iso in (now, now+10y]\|null, "allowDownload": bool, "keepMedia": bool }`; at least one key; unknown keys → 400 | 200 `VideoInfo`. Password set/removed bumps `password_version` | 400, 404 |
| `GET /api/settings` | — | 200 `{ "removeMediaAfterDays": null\|30\|90\|365 }` (null = never, the default). A 0.2 server answers 404: the extension hides the setting | 401 (404 on a 0.2 server) |
| `PATCH /api/settings` | `{ "removeMediaAfterDays": null\|30\|90\|365 }` (the key is required; any other value or key → 400) | 200 same shape | 400, 401 |
| `GET /api/settings/preview?days={30\|90\|365}` | — | 200 `{ "removeMediaAfterDays": n, "videos": n, "bytes": n }`: what that rule would remove now (10.8); changes nothing. Used for "Would remove N videos, X GB" and the confirmation | 400, 401 |
| `POST /api/videos/{id}/revoke` | — | 200 `VideoInfo` (`revoked: true`) | 404 |
| `POST /api/videos/{id}/link` | — | 200 `VideoInfo` with a new slug; old slug moved to `retired_slugs`; `revoked: false` | 404 |
| `DELETE /api/videos/{id}` | — | 204. Aborts open uploads, deletes every R2 object under `videos/{id}/`, all rows (cascade) and its `retired_slugs` | 404 |

### 10.4 Files (derived documents)
`PUT /api/videos/{id}/files/{name}` with the raw body; `DELETE /api/videos/{id}/files/{name}` → 204.
The server sets `Content-Type` from this table, never from the request (a mismatched request
`Content-Type` → 415):

| `name` | Request type | Max | Server check |
|---|---|---|---|
| `poster.webp` | `image/webp` | 512 KiB | RIFF/WEBP magic bytes |
| `captions.vtt` | `text/vtt` | 2 MiB | UTF-8, starts with `WEBVTT` |
| `transcript.json` | `application/json` | 4 MiB | `{ version: 1, language: string ≤ 16, durationMs: int, cues: [{ startMs, endMs, text ≤ 2000 }] ≤ 20 000 }` |
| `pattern.json` | `application/json` | 2 MiB | `schema === "shuttle.pattern"`, `schemaVersion === 1`, `steps` array ≤ 300, each `instruction` string ≤ 300, `screenshot` null or `^steps/step-\d{2,3}\.webp$`, and the optional `section` (≤ 80), `note` (≤ 500) and `said` (≤ 600) each null, missing or a non-empty string of at most that many characters, and the optional `report` null, missing or an object with a `type` string (≤ 40) and `expected`, `actual` (≤ 1000 each, same rule) (other keys are ignored); sets `step_count`, `has_pattern` |
| `pattern.md` | `text/markdown` | 1 MiB | UTF-8 |
| `ai.md` | `text/markdown` | 2 MiB | UTF-8 |
| `steps/step-{nn}.webp` (`^steps/step-\d{2,3}\.webp$`) | `image/webp` | 1 MiB | magic bytes |

Success: 200 `{ "name": "…", "bytes": n }`. Errors: 400 (bad name/shape), 404, 413, 415, 507. Each
PUT updates `files` and the storage total.

### 10.5 Media uploads (R2 multipart through the Worker's binding)
| Method, path | Request | Success | Errors |
|---|---|---|---|
| `POST /api/videos/{id}/uploads` | `{ "mimeType": "video/mp4"\|"video/webm", "hidePrevious": bool }` | 201 `{ "uploadId": "u_…22…", "partSize": 8388608 }`; aborts any other open upload of this video; `hidePrevious` → status `processing` | 400, 404, 507 |
| `PUT /api/videos/{id}/uploads/{uploadId}/parts/{n}` | body `application/octet-stream`, `Content-Length` required, 1 ≤ size ≤ partSize, n 1–10 000 | 200 `{ "partNumber": n, "etag": "…" }`; re-sending `n` replaces it | 400, 404, 409 (upload not open), 411, 413, 507 (would pass `MAX_VIDEO_BYTES` or `MAX_TOTAL_BYTES`) |
| `GET /api/videos/{id}/uploads/{uploadId}` | — | 200 `{ "uploadId", "state": "open"\|"complete"\|"aborted", "parts": [{ "partNumber", "etag", "size" }] }` | 404 |
| `POST /api/videos/{id}/uploads/{uploadId}/complete` | `{ "parts": [{ "partNumber", "etag" }] (all received, ascending), "durationMs": int ≤ 7 260 000, "width": int, "height": int, "bytes": int, "final": bool }` | 200 `VideoInfo`. Completes the R2 upload, sets `media_key`, deletes the previous media object, status `ready` | 400, 404, 409 (missing parts, non-uniform sizes, not open) |
| `DELETE /api/videos/{id}/uploads/{uploadId}` | — | 204; status back to `ready` if media exists, else `recording` | 404 |

Part bodies are streamed into `multipartUpload.uploadPart(n, request.body)` (no buffering in the
Worker). Received parts are recorded in `upload_parts`.

### 10.6 Transcription
| Method, path | Request | Success | Errors |
|---|---|---|---|
| `POST /api/videos/{id}/segments/{n}?startMs={int}&durationMs={int ≤ 35 000}` | body `audio/wav` only: RIFF/WAVE, PCM 16-bit, mono, 16 000 Hz (header checked, else 415), ≤ 1.2 MB, n 0–999 | 200 `TranscriptSegment` `{ "n", "startMs", "durationMs", "language", "text", "cues": [{ "startMs", "endMs", "text" }] }` with cue times absolute (`startMs` + local) | 400, 404, 413, 415, 429 `E_AI_LIMIT` (`retryAt` = next 00:00 UTC), 502 `E_AI_FAILED` |
| `GET /api/videos/{id}/segments` | — | 200 `{ "segments": TranscriptSegment[] }` from `transcript-raw/` | 404 |
| `DELETE /api/videos/{id}/segments[?ranges=startMs-endMs,…]` | up to 100 ranges, `endMs > startMs` | 204; deletes the raw transcript parts (R2 `transcript-raw/{n}.json` and the `segments` rows) that overlap a range, or all of them without `ranges`; called after a trim or cut so cut speech does not stay on the server | 400, 404 |

Handler: budget check (`ai_usage.seconds + ceil(durationMs/1000) > AI_DAILY_SECONDS` → 429) →
`env.AI.run('@cf/openai/whisper-large-v3-turbo', { audio: base64(body), task: 'transcribe',
vad_filter: true })` → split segments (`splitSegment` in `ai.js`) → map `start/end` (s) to ms → store `transcript-raw/{n}.json` → add
seconds to `ai_usage` → row in `segments`. An AI error whose message mentions the daily allocation
maps to `E_AI_LIMIT`. Empty result → `{ text: "", cues: [] }`.

The model can put several sentences, with seconds of silence between them, in one segment. Each segment has
`words: [{ word, start, end }]` (a leading space starts a new word), so the server splits it: at a silence of
1 s or more, and after the end of a sentence at 0.3 s or more or when the cue is already 5 s long. Without
usable words a segment stays one cue. The end of a sentence is known only where a space starts the next
word, so in languages without spaces (Chinese, Japanese, Thai) only the 1 s silences split. The response has the same shape as before (no words), so an older
extension gets the better cues too, and a newer extension works with an older server.

### 10.7 Public routes (no auth)
Common gate for every `/v/{slug}…` route, in order:
1. `RL_PUBLIC` by IP (429 page / 429 JSON-less text for sub-resources).
2. `slug` must match `^[A-Za-z0-9_-]{22}$` else 404.
3. Look up `videos.slug`; not found → `retired_slugs` hit → 410 "turned off" page; else 404 page.
4. `revoked_at` set → 410 "turned off"; `expires_at ≤ now` → 410 "stopped working".
5. Password set and no valid unlock cookie (13.3) → HTML route: gate page (200); sub-resource: 401
   with empty body.
6. `status !== 'ready'` → HTML route: "almost ready" page (200); sub-resource: 503 `Retry-After: 15`.
   A row with `media_removed_at` set (the server removed the video by retention; the column is missing on a
   0.2 database, read as "not removed") passes this step whatever its stored status: the page then is the
   steps page with the notice "The video was removed to save space. The steps are below." (screens.md 12.2).

| Method, path | Response |
|---|---|
| `GET /v/{slug}` | 200 viewer HTML (screens.md 12.1/12.2) or a state page |
| `POST /v/{slug}/unlock` | form `key=…` (`application/x-www-form-urlencoded`, ≤ 1 KiB; `key` = base64url of the 32-byte PBKDF2 output the gate page derived in the browser, 13.2; bad format → 400 gate page). Order: `Origin` must equal the server origin (else 403) → `RL_UNLOCK` key `ip:slug` and `RL_UNLOCK_IP` key `ip` (429 gate page with "Too many tries…", `Retry-After: 60`) → D1 lockout check (≥ 50 failures in the current 15-min window → 429 "locked" page) → verifier compare (one SHA-256, no PBKDF2 on the server). Right: 303 `Location: /v/{slug}` + cookie. Wrong: 401 gate page with error; failure counted |
| `GET /v/{slug}/media` | 404 when the media was removed (`media_removed_at`, 10.8) or there is none. Otherwise the R2 object of `media_key`; supports one `Range` (`bytes=a-b`, `a-`, `-n`) → 206 with `Content-Range`; no Range → 200; unsatisfiable → 416; multiple ranges → 200 full. Headers: `Content-Type` stored type, `Accept-Ranges: bytes`, `Content-Length`, `Content-Disposition: inline`, `Cache-Control: private, no-store` |
| `GET /v/{slug}/download` | 404 unless `allow_download` and the media was not removed (10.8); else 200 full object, `Content-Disposition: attachment; filename="{ascii safe title}.{ext}"; filename*=UTF-8''{percent-encoded title}.{ext}` |
| `GET /v/{slug}/chapters.vtt` | WebVTT `kind="chapters"`, made on request from `pattern.json` (nothing is stored; no new row in `files`): one cue per Pattern step `section` whose step has a `videoMs`, starting at `videoMs - 1000` (not before 0) and ending where the next cue starts or at `duration_ms`; same gate, `Content-Type: text/vtt; charset=utf-8`, `Content-Disposition: inline` and headers as the other text files (14.2). 404 when the link is steps-only, its video was removed (`media_removed_at`), `pattern.json` is missing or has no timed section. The viewer page links it with `<track kind="chapters">` and lists the chapters under the player only when it would answer 200 |
| `GET /v/{slug}/poster.webp`, `/captions.vtt`, `/transcript.json`, `/pattern.json`, `/pattern.md`, `/ai.md`, `/steps/step-{nn}.webp` | the file from `files/`, 404 if absent; types from 10.4; `Cache-Control: private, no-store`; text types add `Content-Security-Policy: default-src 'none'; sandbox` |
| `POST /v/{slug}/view` | 204; `Origin` must match; counts a view (13.4); no body |
| `GET /assets/{hash}/{file}` | static from `ASSETS` (`viewer.js`, `player.js`, `viewer.css`, `tokens.css`, `base.css`, `shuttle.css`, `icons/*.svg`; the files sit in `public/assets/v1/`); `{hash}` must equal `ASSET_VERSION` in `server/src/viewer/asset-version.js`, a hash of every file there written by `npm run sync-ui`; any other value, including the old `v1`, is a 404; `Cache-Control: public, max-age=31536000, immutable` |
| `GET /robots.txt` | `User-agent: *\nDisallow: /` |
| `GET /` and anything else | 404 page "This link doesn't work" |

### 10.8 Scheduled (`17 3 * * *` UTC)
Delete `views` and `view_salts` older than 1 day; abort `uploads` open for more than 24 h (and the R2
multipart); delete `unlock_failures` older than 1 day; delete `ai_usage` older than 7 days. Also an R2
lifecycle rule (set by setup) aborts incomplete multipart uploads after 1 day.

**Retention rule** (opt in; `owner_settings.remove_media_after_days`, default NULL = never, so a server
that is never configured never deletes anything). With 30, 90 or 365 set, each run selects videos
that still have `media_key`, are not pinned (`keep_media = 0`), have no open upload, and were created
more than N days ago (a link that expired or was turned off more than N days ago was created earlier,
so it is always among them; a link younger than N days is never touched), oldest first. Per video, one
guarded `UPDATE` runs first: `media_key = NULL, media_bytes = 0, media_hidden = 0, status = 'ready',
media_removed_at = now WHERE id = ? AND media_key = {the key selected} AND keep_media = 0 AND NOT EXISTS
(open upload)`. Only when it changed one row is exactly that R2 object (`media_key`) deleted, so an
upload that completes, a pin or a new upload after the SELECT wins and nothing of theirs is deleted.
`files/` (Pattern, step pictures, transcript, captions, poster) and `transcript-raw/` are never touched,
and the storage total drops by `media_bytes` because it is a sum over the rows.
**Budget:** Workers Free allows 50 D1 queries per invocation, and the rest of the clean-up uses about 6
plus a few per stale upload. The pass is capped at 30 D1 queries (`RETENTION_QUERY_BUDGET`): 1 for the
setting, 1 for the candidates, then 1 per video, so **at most 28 videos per daily run** (about 840 a
month); a backlog is worked off over several nights. Idempotent: a removed video has no `media_key` and
is not selected again. A video that fails is logged (`cron-retention`, video id only) and the rest go on;
if the R2 delete fails after the row was updated, the object is left in R2 with no row pointing at it.
A later upload that completes (re-recording, a new trim) clears `media_removed_at`; the extension
sends none for a removed video (9.3). On a database without migration 0005 (the Worker was updated, the
database was not) every read of the new table or columns is treated as "feature unavailable": the
settings routes answer 404 like a 0.2 server, `usage.freeableBytes` is left out, `VideoInfo` has no
`keepMedia` or `mediaRemovedAt` (the extension hides the pin), `PATCH keepMedia` answers 400, the
clean-up removes nothing, and uploads complete as before. The viewer row the
page reads (`videos.*`) carries `media_removed_at`; `/v/{slug}/media` and `/download` answer 404 for
it, and the viewer page shows "Video removed" with the steps and transcript (screens.md 12).

### 10.9 Setup and deploy scripts (`server/scripts/*.mjs`, node only, no deps but `wrangler`)
`npm run setup` (idempotent):
1. `npx wrangler whoami`; if not signed in, run `npx wrangler login`.
2. Find the bucket and database: the names in `wrangler.local.toml` first; else D1 `shuttle` by name
   (`wrangler d1 list --json`) and, when it exists, the one bucket named `shuttle-videos` or
   `shuttle-videos-xxxxxx` (several: stop and ask for `--bucket=NAME`). Create what is missing: R2
   bucket `shuttle-videos` (if the name is taken in the account by something else, add a random
   6-char suffix), D1 `shuttle`. Add lifecycle rule "abort incomplete multipart uploads after 1 day".
3. Write `server/wrangler.local.toml` (gitignored) = the current `wrangler.toml` with the real
   `database_id` and bucket name (rewritten on every run).
4. `wrangler d1 migrations apply shuttle --remote --force -c wrangler.local.toml` (applies only the
   migrations not applied yet; `--force` so no prompt can skip them).
5. Generate `OWNER_KEY` (`shk_` + base64url(32 random bytes)), `COOKIE_SECRET` and `PASSWORD_PEPPER`
   (base64url(32 bytes)) only if they are not set yet (or `--new-key` for `OWNER_KEY`); set each with
   `wrangler secret put NAME` via stdin, never as a command-line argument; never write them to disk.
   If `wrangler secret list` fails for any reason but "Worker not found", stop and set none.
6. `node scripts/sync-ui.mjs` copies `../src/ui/tokens.css`, `base.css`, `shuttle.css` and
   `../icons/*.svg` into `public/assets/v1/` and writes `src/viewer/asset-version.js` (both committed;
   skipped when the server folder is on its own).
7. `wrangler deploy -c wrangler.local.toml`; read the `workers.dev` URL from the output.
8. `GET {url}/api/health` until it answers with the `APP_VERSION` just published (max 60 s; Cloudflare can
   answer with the old version for some seconds). If it does not, the command says which version answers
   and ends with an error (a new owner key is still printed).
9. Print once:
```
Shuttle server is ready.
Server address: https://shuttle.acme.workers.dev
Owner key:      shk_…   (shown once; keep it secret)
Paste both into Shuttle > Set up your server.
```
`npm run update` = steps 1–4 and 6–8 (`setup.mjs --deploy-only`) but creates nothing and sets no
lifecycle rule or secret. It trusts a complete `wrangler.local.toml` without listing the account; without
one it finds D1 `shuttle` and the bucket by name as in step 2. No Shuttle database, or a bucket that is
not in the account, stops it with what to run. Migrations run before `wrangler deploy`; a failed
migration stops the update before deploy. `npm run deploy` is the same script (the word "deploy" is
banned in UI copy, so docs say `update`). `npm run dev` = `scripts/dev.mjs`: `wrangler dev` with `wrangler.local.toml` (falls back to
`wrangler.toml` with local D1/R2) and local-only secrets in `.dev.vars`. There is no "Deploy to Cloudflare"
button in 0.1.0: setup is the one way to make a server.

---

## 11. D1 schema (`server/migrations/0001_init.sql`)
```sql
PRAGMA foreign_keys = ON;

CREATE TABLE videos (
  id               TEXT PRIMARY KEY CHECK (id GLOB 'v_*' AND length(id) = 24),
  slug             TEXT NOT NULL UNIQUE CHECK (length(slug) = 22),
  kind             TEXT NOT NULL CHECK (kind IN ('video', 'steps')),
  title            TEXT NOT NULL CHECK (length(title) BETWEEN 1 AND 120),
  status           TEXT NOT NULL CHECK (status IN ('recording', 'processing', 'ready')),
  media_key        TEXT,
  media_type       TEXT CHECK (media_type IN ('video/mp4', 'video/webm')),
  media_bytes      INTEGER NOT NULL DEFAULT 0,
  files_bytes      INTEGER NOT NULL DEFAULT 0,
  duration_ms      INTEGER NOT NULL DEFAULT 0,
  width            INTEGER NOT NULL DEFAULT 0,
  height           INTEGER NOT NULL DEFAULT 0,
  has_poster       INTEGER NOT NULL DEFAULT 0,
  has_transcript   INTEGER NOT NULL DEFAULT 0,
  has_pattern      INTEGER NOT NULL DEFAULT 0,
  step_count       INTEGER NOT NULL DEFAULT 0,
  password_verifier TEXT,              -- base64url SHA-256(derived key || PASSWORD_PEPPER), 32 bytes
  password_salt    TEXT,               -- base64url, 16 bytes
  password_iter    INTEGER,
  password_version INTEGER NOT NULL DEFAULT 0,
  expires_at       INTEGER,            -- epoch ms
  revoked_at       INTEGER,            -- epoch ms
  allow_download   INTEGER NOT NULL DEFAULT 0,
  view_count       INTEGER NOT NULL DEFAULT 0,
  created_at       INTEGER NOT NULL,
  updated_at       INTEGER NOT NULL
);
CREATE INDEX videos_by_created ON videos (created_at DESC, id);

CREATE TABLE retired_slugs (
  slug       TEXT PRIMARY KEY,
  video_id   TEXT NOT NULL REFERENCES videos (id) ON DELETE CASCADE,
  retired_at INTEGER NOT NULL
);

CREATE TABLE uploads (
  id            TEXT PRIMARY KEY CHECK (id GLOB 'u_*' AND length(id) = 24),
  video_id      TEXT NOT NULL REFERENCES videos (id) ON DELETE CASCADE,
  r2_key        TEXT NOT NULL,
  r2_upload_id  TEXT NOT NULL,
  mime_type     TEXT NOT NULL,
  hide_previous INTEGER NOT NULL,
  state         TEXT NOT NULL CHECK (state IN ('open', 'complete', 'aborted')),
  created_at    INTEGER NOT NULL
);
CREATE INDEX uploads_by_video ON uploads (video_id, state);

CREATE TABLE upload_parts (
  upload_id TEXT NOT NULL REFERENCES uploads (id) ON DELETE CASCADE,
  n         INTEGER NOT NULL CHECK (n BETWEEN 1 AND 10000),
  etag      TEXT NOT NULL,
  size      INTEGER NOT NULL,
  PRIMARY KEY (upload_id, n)
);

CREATE TABLE files (
  video_id TEXT NOT NULL REFERENCES videos (id) ON DELETE CASCADE,
  name     TEXT NOT NULL,
  bytes    INTEGER NOT NULL,
  PRIMARY KEY (video_id, name)
);

CREATE TABLE segments (
  video_id    TEXT NOT NULL REFERENCES videos (id) ON DELETE CASCADE,
  n           INTEGER NOT NULL CHECK (n BETWEEN 0 AND 999),
  start_ms    INTEGER NOT NULL,
  duration_ms INTEGER NOT NULL,
  created_at  INTEGER NOT NULL,
  PRIMARY KEY (video_id, n)
);

CREATE TABLE views (
  video_id TEXT NOT NULL REFERENCES videos (id) ON DELETE CASCADE,
  day      TEXT NOT NULL,             -- 'YYYY-MM-DD' UTC
  visitor  TEXT NOT NULL,             -- hex HMAC, 32 chars
  PRIMARY KEY (video_id, day, visitor)
);

CREATE TABLE view_salts (
  day  TEXT PRIMARY KEY,
  salt TEXT NOT NULL                  -- base64url, 32 random bytes
);

CREATE TABLE unlock_failures (
  video_id     TEXT NOT NULL REFERENCES videos (id) ON DELETE CASCADE,
  window_start INTEGER NOT NULL,      -- epoch ms floored to 15 min
  count        INTEGER NOT NULL,
  PRIMARY KEY (video_id, window_start)
);

CREATE TABLE ai_usage (
  day     TEXT PRIMARY KEY,
  seconds INTEGER NOT NULL
);
```
**Migration `0005_retention.sql`** (additive; `npm run update` applies it like 0004, as it applies every file in
`migrations/` not applied yet):
```sql
ALTER TABLE videos ADD COLUMN keep_media INTEGER NOT NULL DEFAULT 0;   -- pin
ALTER TABLE videos ADD COLUMN media_removed_at INTEGER;                -- epoch ms, NULL = never removed
CREATE TABLE owner_settings (
  id INTEGER PRIMARY KEY CHECK (id = 1),                               -- one row
  remove_media_after_days INTEGER CHECK (remove_media_after_days IS NULL OR remove_media_after_days IN (30, 90, 365)),
  updated_at INTEGER NOT NULL
);
INSERT INTO owner_settings (id, remove_media_after_days, updated_at) VALUES (1, NULL, 0);
```
Storage total = `SUM(media_bytes + files_bytes)` over videos + `SUM(size)` of parts of open uploads.
All queries use bound parameters (`prepare(…).bind(…)`); no string-built SQL.

---

## 12. R2 key layout (bucket private; no `r2.dev` URL, no custom domain on the bucket)
```
videos/{videoId}/media/{uploadId}.{mp4|webm}      one complete object at a time (+ one open upload); the only
                                                  objects the retention rule (10.8) deletes, and only these
videos/{videoId}/files/poster.webp
videos/{videoId}/files/captions.vtt
videos/{videoId}/files/transcript.json
videos/{videoId}/files/pattern.json
videos/{videoId}/files/pattern.md
videos/{videoId}/files/ai.md
videos/{videoId}/files/steps/step-{nn}.webp
videos/{videoId}/transcript-raw/{n}.json
```
`httpMetadata.contentType` is set by the server from 10.4/10.5. Keys are built only from validated ids
and allowlisted names (no user text in keys).

---

## 13. Secrets, passwords, cookies, views (`server/src/auth.js`, `password.js`, `views.js`)

### 13.1 Owner key
Format `^shk_[A-Za-z0-9_-]{43}$` (checked first; bad format → 401 without hashing). Compare:
`crypto.subtle.timingSafeEqual(SHA-256(given), SHA-256(env.OWNER_KEY))`. On failure: `RL_AUTH_FAIL`
`limit({ key: ip })`; when that reports over the limit → 429 `E_RATE_LIMITED` instead of 401.

### 13.2 Link passwords
Client-side stretching: the slow PBKDF2 runs in the browser (extension or viewer), never in the Worker
(Workers Free allows 10 ms CPU per request). The plaintext password never reaches the server.
- Normalization (before deriving, both sides): `normalizePassword(p) = p.normalize('NFC').replace(/[\s-]/g, '').toLowerCase()`;
  after it 8–128 chars. The extension generates 12 chars from `23456789abcdefghjkmnpqrstuvwxyz`
  (≈ 59 bits) with `crypto.getRandomValues` (rejection sampling).
- Derivation: `key = PBKDF2-SHA256(normalizePassword(p), salt, 600 000 iterations, 32 bytes)` with
  WebCrypto `deriveBits`. `salt` = 16 random bytes per password, made by the extension.
- `LinkKey` (what the extension sends in `POST /api/videos` `link.password` and `PATCH` `password`):
  `{ "salt": base64url(16 bytes), "iterations": 600000, "key": base64url(32 bytes) }`. The server
  rejects other iterations or lengths (400). `null` removes the password.
- Storage: `password_salt`, `password_iter`, `password_verifier = base64url(SHA-256(keyBytes ‖ pepperBytes))`
  where `PASSWORD_PEPPER` is a Worker secret (32 random bytes, base64url). Set/remove bumps
  `password_version`.
- Gate page: carries the salt and iterations in `data-salt` and `data-iterations` on the form (they are
  not secret: guessing still needs the server, which rate-limits). `viewer.js` derives the key on
  submit (button "Checking…", `aria-busy`) and posts `key=`. Without JavaScript the gate shows
  "This video needs JavaScript to check the password." (`<noscript>`).
- Verify (`/unlock`): limiters and lockout first (no hashing of any kind before them), then one
  SHA-256 and `crypto.subtle.timingSafeEqual` against `password_verifier`.
- Both `src/lib/password.js` (`deriveLinkKey`) and `viewer.js` are unit-tested against Node's
  `crypto.pbkdf2Sync` with the same inputs, so the two implementations cannot drift.

### 13.3 Unlock cookie
- Name `shuttle_unlock`; attributes `Path=/v/{slug}; HttpOnly; Secure; SameSite=Lax; Max-Age={s}` where
  `s = min(43 200, (expires_at - now)/1000)`.
- Value `v1.{exp}.{pv}.{sig}`: `exp` epoch seconds, `pv` = `password_version`, `sig` =
  base64url(HMAC-SHA256(`COOKIE_SECRET`, `"v1|" + videoId + "|" + slug + "|" + pv + "|" + exp`)).
- Valid when: format matches, `exp > now`, `pv === password_version`, signature equal by
  `timingSafeEqual`. A new slug, a new password, or removal of the password invalidates it.
- `localhost` dev: `Secure` is still set (browsers accept it on `http://localhost`).

### 13.4 View counts without tracking
- On `POST /v/{slug}/view`: `day` = UTC date; `salt` = `view_salts[day]` (created with 32 random bytes
  on first use); `prefix` = IPv4 /24 or IPv6 /48 of `CF-Connecting-IP`; `visitor` =
  hex(HMAC-SHA256(salt, videoId + "|" + prefix))[0..32]. `INSERT OR IGNORE INTO views`; when a row
  was inserted, `view_count = view_count + 1`.
- Salts and view rows are deleted after 1 day (10.8), so yesterday's visitors cannot be linked to
  today's. No raw IP, user agent or cookie is stored. The owner's own extension does not call it.

---

## 14. Rate limits, headers, CSP

### 14.1 Rate limits (Workers Rate Limiting binding; per Cloudflare location, eventually consistent, so a ceiling and not an exact count: 10 wrong passwords passed `RL_UNLOCK` on a real account; the D1 lockout is the exact limit)
| Limiter | Key | Limit | Applied to |
|---|---|---|---|
| `RL_API` | IP | 600 / 60 s | every `/api/*` request except health |
| `RL_AUTH_FAIL` | IP | 10 / 60 s | each failed owner-key check |
| `RL_UNLOCK` | `ip:slug` | 5 / 60 s | each unlock attempt, before hashing |
| `RL_UNLOCK_IP` | IP | 20 / 60 s | each unlock attempt, before hashing |
| `RL_PUBLIC` | IP | 300 / 60 s | every `/v/*` request |
| D1 lockout | video | 50 failures / 15 min | unlock, before hashing |
| AI budget | server | `AI_DAILY_SECONDS` / UTC day | `/segments` |
| Storage | server | `MAX_TOTAL_BYTES`, `MAX_VIDEO_BYTES` | create, parts, files |

### 14.2 Headers (`server/src/headers.js`, applied to every response)
| Header | Value | On |
|---|---|---|
| `Strict-Transport-Security` | `max-age=31536000; includeSubDomains` | all (skipped on `http://localhost`) |
| `X-Content-Type-Options` | `nosniff` | all |
| `Referrer-Policy` | `no-referrer` | all |
| `X-Frame-Options` | `DENY` | all |
| `Cross-Origin-Opener-Policy` | `same-origin` | all |
| `Cross-Origin-Resource-Policy` | `same-origin` | all |
| `Permissions-Policy` | `camera=(), microphone=(), geolocation=(), display-capture=(), payment=(), usb=()` | all |
| `X-Robots-Tag` | `noindex, nofollow` | all |
| `Cache-Control` | `no-store` | HTML, `/api/*`, unlock |
| `Cache-Control` | `private, no-store` | media, files |
| `Vary` | `Cookie` | `/v/*` |
| `Content-Security-Policy` | `default-src 'none'; frame-ancestors 'none'` | `/api/*` |
| `Content-Security-Policy` | viewer CSP below | HTML pages |
| `Content-Security-Policy` | `default-src 'none'; sandbox` | md, json, vtt files |

Viewer page CSP (exact):
```
default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; media-src 'self';
connect-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'; object-src 'none';
manifest-src 'none'; require-trusted-types-for 'script'; trusted-types 'none'
```
HTML is built with `server/src/html.js`: every `${}` value is escaped (`& < > " '`), URLs in
attributes come only from server-built paths, and nothing user-written goes into `<script>`, `<style>`,
event handlers or `href`/`src` except as escaped text. Step page URLs are shown as text, never as links.
One exception: the summary's "Start at" links the Pattern's `startUrl` when it parses as `http:` or
`https:` and has no hidden part (`server/src/viewer/summary.js`; user name and password dropped, host
always shown whole, `rel="noopener noreferrer"`). The printout's crop sets its sizes from script
(CSSOM), which `style-src 'self'` allows; the page has no `style` attribute.

---

## 15. Manifest (`manifest.json`, final)
```json
{
  "manifest_version": 3,
  "name": "Shuttle",
  "short_name": "Shuttle",
  "version": "0.4.0",
  "description": "Record your screen, trim, and send a private link with a transcript and a step-by-step guide.",
  "minimum_chrome_version": "120",
  "incognito": "not_allowed",
  "icons": { "16": "icons/icon-16.png", "32": "icons/icon-32.png", "48": "icons/icon-48.png", "128": "icons/icon-128.png" },
  "permissions": ["activeTab", "scripting", "storage", "offscreen", "tabCapture", "desktopCapture", "downloads", "unlimitedStorage"],
  "optional_host_permissions": ["<all_urls>"],
  "background": { "service_worker": "src/sw/service-worker.js", "type": "module" },
  "action": { "default_popup": "src/popup/popup.html", "default_title": "Shuttle", "default_icon": { "16": "icons/icon-16.png", "32": "icons/icon-32.png" } },
  "options_page": "src/options/options.html",
  "commands": {
    "toggle-recording": { "suggested_key": { "default": "Alt+Shift+R" }, "description": "Start or stop recording" },
    "toggle-pause": { "suggested_key": { "default": "Alt+Shift+P" }, "description": "Pause or resume recording" }
  },
  "web_accessible_resources": [{
    "resources": ["src/page/frames/*", "src/page/components/*", "src/page/steps-core.js", "src/ui/*.css", "icons/*.svg"],
    "matches": ["<all_urls>"],
    "use_dynamic_url": true
  }],
  "content_security_policy": {
    "extension_pages": "default-src 'self'; script-src 'self'; object-src 'none'; base-uri 'none'; form-action 'none'; img-src 'self' blob: data:; media-src 'self' blob:; connect-src 'self' https: http://localhost:8787 http://127.0.0.1:8787; worker-src 'self'; style-src 'self'; font-src 'none'"
  }
}
```
- Host permission for the user's server origin is requested at setup with
  `chrome.permissions.request({ origins: [origin + '/*'] })` (covered by `optional_host_permissions`).
  `<all_urls>` is asked once, at the first tab-mode Record with the camera or Capture steps on (3.6),
  or from the options switch.
- `connect-src https:` is the widest the manifest can state for a server address chosen at run time;
  the real fence is the policy lint (fetch only in `src/net/**`) and `src/net` refusing any origin but
  the configured one (threat model T-14).
- `steps-core.js` imports nothing (Chrome refuses imports inside it under `use_dynamic_url`): it
  carries a verbatim copy of the shared rule blocks of `src/lib/redact.js` and `src/lib/selectors.js`
  (`test/unit/steps-core-parity.test.js` compares them), so those files are not web-accessible.
- `src/page/steps.js` is a classic content script that only does
  `import(chrome.runtime.getURL('src/page/steps-core.js'))`; `host.js` is a classic script with no
  imports.

---

## 16. Shared definitions (fully specified; builders code against these)

### 16.1 `src/shared/protocol.js`
Exports: `PROTOCOL_VERSION = 1`; `TARGET = { SW: 'sw', OFFSCREEN: 'offscreen', PAGE: 'page' }`;
`MSG` with one constant per type in 5.2 (`MSG.REC_START = 'sw/rec-start'`, `MSG.OPEN_RECORDER`,
`MSG.REC_STATE`, `MSG.PROGRESS`, `MSG.STEP_EVENT`, `MSG.INJECT_UI`, `MSG.FOCUS_RECORDING`,
`MSG.ENSURE_OFFSCREEN`, `MSG.OFFSCREEN_IDLE`, `MSG.LIFECYCLE`, `MSG.REC_BEGIN = 'off/rec-begin'`,
`MSG.COUNTDOWN_DONE`, `MSG.COUNTDOWN_CANCEL`, `MSG.COMMAND`, `MSG.STEP_ADD`, `MSG.KICK`, `MSG.RETRY`,
`MSG.DELETE_VIDEO`, `MSG.RECOVER`, `MSG.PING`, `MSG.UI_MOUNT = 'page/ui-mount'`, `MSG.UI_UPDATE`,
`MSG.UI_UNMOUNT`, `MSG.STEPS_START`, `MSG.STEPS_PAUSED`, `MSG.STEPS_FLUSH`, `MSG.STEPS_STOP`); `ERR` (6.2); `ShuttleError`;
`errorResponse(code, message)`; `toErrorResponse(e)`; `makeMessage(target, type, fields)`;
`senderKind(sender, env): SenderKind`; `routeCheck(msg, sender, target, env): null | ErrorResponse | { ok: true }`;
validators `isSessionId`, `isVideoId`, `isRecOptions`, `isRecState`, `isStepEvent`, `isCommand`,
`isJobType`. `env` = `{ extensionId: string, swUrl: string }`. A table `ALLOWED_SENDERS[type]` lists
sender kinds per 5.2 and `FIELDS[type]` lists exact field validators.

### 16.2 `src/shared/types.js` (JSDoc typedefs only)
`RecOptions` = `{ kind: 'video'|'steps', source: 'tab'|'screen'|'camera'|null, camera: boolean,
cameraDeviceId: string|null, mic: boolean, micDeviceId: string|null, tabAudio: boolean, captureSteps:
boolean, quality: 'standard'|'high'|'highest', countdown: boolean,
keepHere: boolean }`; `RecState` (3.2); `JobProgress`,
`Job`, `JobType` (7.2, 9.6); `StepEvent`, `TargetInfo`, `SelectorCandidate` (5.4); `Selector`, `Step`,
`Pattern`, `RedactedKind` (pattern-format 1); `Cue` = `{ startMs, endMs, text }`; `TranscriptSegment`
(10.6); `Transcript` = `{ version: 1, language: string, durationMs: number, cues: Cue[] }`; `Edits`
(9.4); `Range` = `{ startMs, endMs }`; `VideoRecord`, `StepRecord`, `SegmentRecord` (8.3);
`VideoInfo`, `Usage` (10.2/10.3); `VideoPatch` = `{ title?, password?: string|null, expiresAt?:
string|null, allowDownload?: boolean }`; `Settings` (16.4); `ServerStatus` = `{ ok: boolean, code:
string|null, usage: Usage|null, checkedAt: number }`; `ErrorInfo`, `ErrorResponse`, `SenderKind`.

### 16.3 `src/shared/constants.js`
```js
export const API_VERSION = 1;
export const PART_SIZE = 8 * 1024 * 1024;
export const MAX_DURATION_MS = 7_200_000;
export const LAST_MINUTES_WARN_MS = 300_000;
export const SEGMENT_MS = 30_000;
export const CHUNK_MS = 1000;
export const MIME_PREFERENCE = Object.freeze([
  'video/webm;codecs=avc1.640028,opus', 'video/mp4;codecs=avc1.640028,mp4a.40.2',
  'video/mp4;codecs=avc1,mp4a.40.2', 'video/webm;codecs=vp9,opus', 'video/webm;codecs=vp8,opus']);
export const SEGMENT_MIME = 'audio/wav';
export const PCM_SAMPLE_RATE = 16_000;
export const PASSWORD_ITERATIONS = 600_000;
export const PASSWORD_SALT_BYTES = 16;
export const BUBBLE_DIAMETER = Object.freeze({ S: 0.14, M: 0.20, L: 0.28 }); // of output height, screen mode
export const QUALITY = Object.freeze({
  standard: { width: 1280, height: 720, bps: 700_000 },
  high: { width: 1920, height: 1080, bps: 1_200_000 },
  highest: { width: 3840, height: 2160, bps: 4_000_000 } });
export const AUDIO_BPS = 64_000;
export const DISK_WARN_BYTES = 2_000_000_000;
export const DISK_STOP_BYTES = 300_000_000;
export const CAPTURE_MIN_GAP_MS = 500;
export const ANNOUNCE_GAP_MS = 2000;
export const NAVIGATE_SETTLE_MS = 1500;
export const MAX_STEPS = 300;
export const STEP_SHOT_MAX_WIDTH = 1600;
export const EDIT_SAVE_DELAY_MS = 2000;
export const UNDO_LIMIT = 50;
export const OFFSCREEN_IDLE_MS = 60_000;
export const PASSWORD_ALPHABET = '23456789abcdefghjkmnpqrstuvwxyz';
export const PASSWORD_LENGTH = 12;
export const RESTRICTED_SCHEMES = Object.freeze(['chrome:', 'chrome-extension:', 'chrome-untrusted:',
  'devtools:', 'edge:', 'about:', 'view-source:', 'data:', 'javascript:']);
export const RESTRICTED_HOSTS = Object.freeze(['chromewebstore.google.com', 'chrome.google.com']);
export const PATHS = Object.freeze({
  serviceWorker: 'src/sw/service-worker.js', offscreen: 'src/offscreen/offscreen.html',
  popup: 'src/popup/popup.html', review: 'src/review/review.html', library: 'src/library/library.html',
  setup: 'src/setup/setup.html', options: 'src/options/options.html', welcome: 'src/welcome/welcome.html',
  recorder: 'src/recorder/recorder.html', pill: 'src/page/frames/pill.html',
  bubble: 'src/page/frames/bubble.html', countdown: 'src/page/frames/countdown.html',
  hostScript: 'src/page/host.js', stepsScript: 'src/page/steps.js' });
```

### 16.4 `src/shared/settings.js`
```js
/** @typedef {Object} Settings
 * @property {1} version
 * @property {'tab'|'screen'|'camera'} source
 * @property {boolean} cameraOn        @property {string|null} cameraDeviceId
 * @property {boolean} micOn           @property {string|null} micDeviceId
 * @property {boolean} captureSteps    @property {boolean} countdown
 * @property {boolean} shrinkControls  @property {'standard'|'high'|'highest'} quality
 * @property {boolean} tabAudio        @property {boolean} copyLinkOnStop
 * @property {'never'|'1d'|'7d'|'30d'} linkExpiry
 * @property {boolean} linkPassword    @property {boolean} linkDownload
 * @property {boolean} hideEmails      @property {string[]} hideWords   (≤ 50, each 1–40 chars)
 * @property {boolean} allSitesAsked   true once the all-pages ask (3.6) was shown
 * @property {'video'|'steps'} lastKind  what the popup preselects (first run `video`)
 * @property {boolean} keepHere        the popup's "Keep on this computer" (9.7); remembered, default false
 * @property {boolean} stepsHintSeen   the one-time "Steps + narration" hint is done
 * @property {{ corner: 'top-left'|'top-right'|'bottom-left'|'bottom-right', size: 'S'|'M'|'L' }} screenBubble
 */
export const DEFAULT_SETTINGS = Object.freeze({ version: 1, source: 'tab', cameraOn: true,
  cameraDeviceId: null, micOn: true, micDeviceId: null, captureSteps: false, countdown: true,
  shrinkControls: true, quality: 'high', tabAudio: true, copyLinkOnStop: true, linkExpiry: 'never',
  linkPassword: false, linkDownload: false, hideEmails: true, hideWords: [], allSitesAsked: false,
  lastKind: 'video', keepHere: false, stepsHintSeen: false,
  screenBubble: { corner: 'bottom-left', size: 'M' } });
export function normalizeSettings(raw) /* → Settings (unknown keys dropped, bad values → defaults) */ {}
export async function loadSettings() /* → Settings */ {}
export async function saveSettings(patch) /* → Settings */ {}
export function toRecOptions(settings, kind) /* → RecOptions; kind 'steps': no source, camera, tab audio or countdown, but `mic`/`micDeviceId` follow the settings (the narration) */ {}
```

### 16.5 `src/ui/*.js` (B4 provides; B5 and B3's recorder window consume)
| File | Export | Signature |
|---|---|---|
| `dom.js` | `h` | `h(tag: string, attrs?: Record<string, string\|boolean\|EventListener>, ...children: (Node\|string)[]): HTMLElement` (attributes via `setAttribute`, `on*` keys become listeners, text via text nodes) |
| `icon.js` | `icon` | `icon(name: string, opts?: { label?: string }): HTMLSpanElement` (`<span class="n-icon n-i-{name}">`, the Notions mask; `aria-hidden="true"` unless `label`, then `role="img"` + `aria-label`) |
| `live.js` | `announce` | `announce(text: string, opts?: { assertive?: boolean }): void` |
| `toast.js` | `showToast` | `showToast(text: string, opts?: { action?: { label: string, onClick: () => void }, timeoutMs?: number }): void` |
| `dialog.js` | `confirmDialog` | `confirmDialog(o: { title: string, body: string, confirmLabel: string, cancelLabel: string, danger?: boolean }): Promise<boolean>` (focus trap, Esc = cancel, returns focus) |
| `sheet.js` | `openSheet` | `openSheet(content: HTMLElement, o: { title: string, returnFocus: HTMLElement, onClose?: () => void }): { close(): void }` |
| `menu.js` | `openMenu` | `openMenu(anchor: HTMLElement, items: { label: string, icon?: string, onSelect: () => void, disabled?: boolean, danger?: boolean }[]): void` (arrow keys, Esc, typeahead) |
| `clipboard.js` | `copyText` | `copyText(text: string): Promise<boolean>` |
| `format.js` | re-exports | `formatDuration`, `formatBytes`, `formatDate` from `src/lib/time.js` |

### 16.6 `src/lib/**` (B6 provides; pure, unit-tested; times and randomness injected)
| File | Exports |
|---|---|
| `time.js` | `formatDuration(ms): string` ("2:57", "1:02:03"); `formatClock(ms): string` ("02:14", "1:02:14"); `formatVttTime(ms): string` ("00:00:30.000"); `formatBytes(n): string`; `formatDate(epochMs, nowMs, locale?): string`; `nextUtcMidnight(nowMs): number`; `addExpiry(preset: 'never'\|'1d'\|'7d'\|'30d', nowMs): string\|null` |
| `ids.js` | `newVideoId(bytes16: Uint8Array): string`; `newStepId(bytes8): string`; `base64url(bytes): string`; `isVideoId(s)` |
| `edits.js` | `EMPTY_EDITS`; `normalizeEdits(e, durationMs): Edits`; `keptRanges(e, durationMs): Range[]`; `editedDuration(e, durationMs): number`; `toEdited(ms, e, durationMs): number\|null`; `toOriginal(ms, e, durationMs): number`; `hasChanges(e): boolean`; `hasCuts(e): boolean` (any trim or cut); `setTrimStart(e, ms, d)`, `setTrimEnd(e, ms, d)`, `addCut(e, range, d)`, `removeCut(e, index)`; `createHistory(e): History`; `pushHistory(h, e): History`; `undo(h)`, `redo(h)`, `canUndo(h)`, `canRedo(h)` (history immutable, cap `UNDO_LIMIT`) |
| `parts.js` | `partRange(n, partSize): { start, end }`; `partCount(bytes, partSize): number`; `fullPartsAvailable(bytes, partSize): number` |
| `backoff.js` | `retryDelay(attempts, random01): number` |
| `urls.js` | `isRestrictedUrl(url): boolean`; `normalizeServerOrigin(input): { ok: true, origin } \| { ok: false, reason: 'not-url'\|'not-https' }`; `hostOf(url): string` |
| `names.js` | `safeFileName(s): string`; `autoTitle({ source, kind, pageTitle, host, dateText, redaction }): string` (the tab's title with its private parts hidden like a step's page title); `titleToSend(rec, redaction): string` (`create-remote` hides an automatic title again before its first request, and `off/hide-changed` when the settings change; a typed one stays) |
| `password.js` | `generatePassword(randomBytes: (n) => Uint8Array): string`; `formatPassword(p): string` ("k7m2-x9qp-4tfa"); `normalizePassword(p): string`; `deriveLinkKey(password, saltBytes, iterations, subtle: SubtleCrypto): Promise<LinkKey>` (13.2; `subtle` injected) |
| `wav.js` | `resampleLinear(input: Float32Array, fromRate, toRate): Float32Array`; `floatToInt16(f: Float32Array): Int16Array`; `encodeWav(samples: Int16Array, sampleRate): Uint8Array` (44-byte header); `isWav16kMono(bytes): boolean` |
| `layout.js` | `bubbleRect(frameW, frameH, { corner, size }): { x, y, d }` (4.1); `clampBubble(pos, viewport, size)` (tab-mode bubble) |
| `redact.js` | `isPrivateField(info, words): RedactedKind\|null`; `classifyValue(value, { hideEmails, words, fieldName }): RedactedKind\|null`; `cleanUrl(url): string`; `urlPattern(url): string`; `hiddenNoun(kind): string`; `isLuhn(digits): boolean` |
| `selectors.js` | `isGeneratedToken(s): boolean`; `isStableClass(c): boolean`; `rankSelectors(cands: SelectorCandidate[]): Selector[]`; `selectorText(sel): string` |
| `instructions.js` | `kindWord(role): string`; `positionWord(bbox, viewport): string`; `writeInstruction(step): string`; `mergeSteps(steps: Step[], incoming: Step): { steps: Step[], merged: boolean }` |
| `pattern.js` | `buildPattern({ video, steps, title, createdAt, appVersion, browser, link, durationMs, goal?, transcript?, redaction? }): Pattern` (`transcript` in edited time and `redaction: { hideEmails, words }` give each step its `said`; a step's `section` moves to the next kept step when its own step is left out; `video.doneWhen` and `video.bugReport` give `expectedResult` and `report`); `isBugReport(video): boolean`; `authorTexts(video): unknown[]`; `serializePattern(p): string` (2-space JSON, key order as in pattern-format 1); `validatePattern(obj): { ok: true } \| { ok: false, errors: string[] }`; `screenshotName(index): string`; `autoPreconditions(steps): string[]`; `autoExpectedResult(steps): string` |
| `pattern-md.js` | `renderPatternMarkdown(p): string`; `escapeMarkdown(s): string` |
| `ai-text.js` | `renderAiText(p: Pattern\|null, o: { title, createdAt, durationMs, transcript: Transcript\|null, link: string\|null, filesBase: string\|null, viewport }): string` |
| `transcript.js` | `stitchSegments(segs: TranscriptSegment[], durationMs): Transcript`; `mapTranscript(t, e, durationMs): Transcript`; `toVtt(t): string`; `toPlainText(t): string`; `searchTranscript(t, q): { cueIndex, start, end }[]`; `validateTranscript(obj)`; `activeCueIndex(t, ms): number`; `attachNarration(steps, cues, redaction?): { said: (string\|null)[], at: number[] }` (pattern-format 1.2) |
| `waveform.js` | `peaksToPath(peaks: Float32Array, width, height): string` (SVG path data for the Timeline) |

### 16.7 `src/net/**` (B6 provides; the only `fetch`)
`src/net/server-config.js`: `loadServer(): Promise<{ origin, ownerKey } | null>` (origin from
`chrome.storage.local.server`, key from `getSecret('ownerKey')`); `saveServer(origin, ownerKey)`;
`clearServer()` (also `chrome.permissions.remove` for the origin); `checkServer(): Promise<ServerStatus>` (health + me, writes
`serverStatus`); `connectServer(origin, ownerKey): Promise<Usage>` (health → version check → me; throws
`E_SERVER_*`; stores nothing).
`src/net/api.js`: `createApi({ origin, ownerKey, fetchImpl = fetch, timeoutMs = 10_000 }): Api`;
`getApi(): Promise<Api|null>`. `Api` methods map 1:1 to section 10: `health()`, `me()`,
`createVideo(body)`, `listVideos(cursor?)`, `getVideo(id)`, `updateVideo(id, patch)`, `revoke(id)`,
`newLink(id)`, `deleteVideo(id)`, `startUpload(id, { mimeType, hidePrevious })`, `putPart(id,
uploadId, n, blob, { signal })` (timeout 120 s), `getUpload(id, uploadId)`, `completeUpload(id,
uploadId, body)`, `abortUpload(id, uploadId)`, `putFile(id, name, blob, type)`, `deleteFile(id, name)`,
`postSegment(id, n, blob, { startMs, durationMs })` (timeout 60 s), `listSegments(id)`.
Every request: `credentials: 'omit'`, `cache: 'no-store'`, `redirect: 'error'`, `referrerPolicy:
'no-referrer'`, `Authorization` header except `health`; URL = configured origin + fixed path with
`encodeURIComponent` on ids and names; any other origin throws before `fetch`. Status → code mapping
per 6.2/6.3; JSON parse failure → `E_SERVER_NOT_SHUTTLE`.

---

## 17. Work split: six builders, disjoint files

General rules: a builder edits only the files it owns. Consumed modules that do not exist yet are
coded against the signatures above; tests use local fakes inside the builder's own test folder. A
builder who finds a contract gap writes it in `docs/contract-questions.md` (append-only, one section
per builder) and keeps going with the most literal reading. Every file starts with `// @ts-check`.

### B1 Server (`server/**`)
- Owns: all of `server/` (1.2), including the viewer pages and `server/public/assets/v1/viewer.js|css`.
- Consumes: nothing from the extension at run time; `scripts/sync-ui.mjs` reads `icons/*.svg` and
  `src/ui/*.css`.
- Provides: the HTTP API (10), `server/test/node-host.js`:
  `startTestServer({ port = 0 }): Promise<{ origin, ownerKey, stop(): Promise<void>, setOffline(b), setAiLimit(b), requests: { method, path, headers }[], r2: FakeR2, db: FakeD1 }>`
  (offline = close all sockets and refuse connections).
- Tests: `node --experimental-sqlite --test test/` (no vitest, no `unstable_dev`): unit tests of pure
  helpers (range parsing, cookie sign/verify, password normalize/hash/verify, validators, html escape,
  router) and handler tests calling `handle(request, env, ctx)` with fakes (`FakeR2` in memory with
  multipart semantics including the uniform-part-size rule, `FakeD1` on `node:sqlite` running the real
  migration, `FakeAI`, `FakeRateLimit` with a manual clock). Optional `npm run test:live` against
  `wrangler dev` (not part of the done-check).
- Done-check: `npm test` passes and covers every row of 10.3–10.7, every server error code in 6.3, all
  of 13 and 14.1; S-08 AC5, S-09 AC4–AC7, S-10 AC5–AC6, S-16 AC5, S-17 AC1–AC9 are tests (AC9 with
  Playwright against `node-host`); `viewer.js` key derivation equals Node `pbkdf2Sync` for 3 vectors;
  `npx wrangler deploy --dry-run -c wrangler.toml` succeeds; `node test/node-host.js` serves
  `/api/health`.

### B2 Recorder core (`src/sw/**`, `src/offscreen/**`, `src/shared/**`, `src/store/**`, `manifest.json`, `vendor/**`, tooling)
- Owns: 1.1 rows marked B2, `scripts/**`, `package.json`, `tsconfig*.json`, `types/**`, `NOTICE.md`
  (mediabunny entry), `e2e/fixtures.js`, `e2e/util.js`, `e2e/build-extension.mjs`, `e2e/record-*.spec.js`,
  `test/unit/store/**`, `test/unit/protocol.test.js`, `test/unit/policy*.test.js`.
- Consumes: `src/lib/*` (edits, parts, backoff, ids, transcript, pattern, pattern-md, ai-text,
  instructions, selectors, redact, names), `src/net/api.js`, `vendor/mediabunny.js`.
- Provides: 16.1–16.4, `src/store/db.js` and `opfs.js` (8.3/8.4) with these functions:
  `openDb()`, `getVideo(id)`, `putVideo(rec)`, `updateVideo(id, fn: (rec) => rec)`, `listVideos()`,
  `deleteVideoRecords(id)`, `getSteps(videoId)` (ordered, not deleted), `putStep(rec)`,
  `updateStep(id, fn)`, `getSegments(videoId)`, `queuePatch(videoId, patch)`, `getSecret(name)`,
  `setSecret(name, value)`, `deleteSecret(name)`; `src/shared/messaging.js`
  `send(target, type, fields): Promise<reply data>` (throws `ShuttleError` on `ok: false`) and
  `ensureOffscreen()`; `src/shared/state.js` `getRecState()`, `onRecState(cb): () => void`,
  `getProgress(videoId)`, `onProgress(videoId, cb): () => void`, `elapsedMs(rec, now)`, `activeAtMs(runs, at)`.
- Policy updates: section 18 (numbered list), done in Phase 0 (17.1).
- Test hooks (only in the e2e copy made by `e2e/build-extension.mjs`): `globalThis.__shuttleTest` in
  the offscreen document with `setLimitMs(ms)`, `stubFreeBytes(n)`, `crash()` (closes without
  flushing state); the e2e copy also gets `externally_connectable` removed and the fake server origin
  granted.
- Done-check: `npm run check` passes; e2e `record-*.spec.js` cover S-02 AC1–AC3, AC7–AC8, AC10–AC11,
  AC12–AC13, S-03 AC1–AC8 (compositor), S-04 AC1–AC7, S-10 AC7 (WAV segments), S-05 AC1, AC3–AC6, S-06 AC4–AC5, S-07 AC1 against `node-host`; a 10 s
  tab recording yields a file that plays in Chromium with duration 10 ± 0.5 s and seeks to 5 s.

### B3 In-page UI and step capture (`src/page/**`, `src/recorder/**`)
- Owns: 1.1 rows marked B3, `e2e/page-*.spec.js`, `e2e/fixtures/pages/**` (bucket app, login page,
  iframe page, shadow DOM page).
- Consumes: protocol, state, settings, constants; `src/lib/redact.js`, `src/lib/selectors.js`,
  `src/lib/time.js` (frames only); `src/ui/*.css`, `icons/*.svg`; `src/ui/dom.js`, `icon.js` (frames and
  recorder are extension pages).
- Provides: `host.js` handling `page/ui-mount|update|unmount` (5.2) and the frame channel (5.3);
  `steps.js` handling `page/steps-start|paused|flush|stop` and sending `sw/step-event` with `StepEvent` (5.4);
  `steps-core.js` exports `describeTarget(el: Element): TargetInfo`, `collectCandidates(el):
  SelectorCandidate[]`, `fieldInfo(el): FieldInfo`, `privateRects(doc): Rect[]`; components
  `mountPill(root, { kind })`, `mountBubble(root, { stream? })`, `runCountdown(root, { seconds, onDone,
  onCancel })` used by frames and `src/recorder/recorder.js`; control window flow (3.5, 4.1 layout
  choice via `off/bubble-layout`, screens.md 3).
- Done-check: `npm run check` passes; `e2e/page-*.spec.js` cover S-02 AC2, AC4–AC6, AC9, S-11 AC1–AC6,
  S-12 AC3, S-13 AC1–AC2, the pill and bubble keyboard maps (screens.md 4–5) and screens.md 4.7 (no DOM
  change in the page besides the single host element).

### B4 Popup, setup, options, welcome, UI helpers (`src/popup/**`, `src/setup/**`, `src/options/**`, `src/welcome/**`, `src/ui/*.js`)
- Owns: those folders, `e2e/popup-*.spec.js`, `e2e/setup-*.spec.js`, `e2e/options-*.spec.js`,
  `e2e/welcome-*.spec.js`, `e2e/a11y.spec.js` (axe for all extension pages; vendored axe under
  `e2e/vendor/`).
- Consumes: settings, state, messaging, protocol, `src/net/server-config.js`, `src/lib/*` (time, urls,
  names), design-system CSS and icons.
- Provides: 16.5; the screens in screens.md 1, 9, 10, 11 with every listed state.
- Done-check: `npm run check`; e2e cover S-01 AC1–AC5, S-08 AC1–AC4, AC6, S-18 AC1 (all extension
  pages), AC3–AC5 for its pages; popup states 1.1–1.8 (incl. the one-time all-pages ask, S-02 AC12) and the Options all-pages switch each have a test.

### B5 Review and library (`src/review/**`, `src/library/**`)
- Owns: those folders, `e2e/review-*.spec.js`, `e2e/library-*.spec.js`.
- Consumes: store (db, opfs), state, messaging, protocol, settings, `src/net/api.js`, `src/lib/*`
  (edits, time, transcript, pattern, pattern-md, ai-text, password, names, waveform), `src/ui/*.js`,
  design-system CSS and icons.
- Provides: screens.md 6 and 7 with every state; writes `edits`/`editsVersion`, title, step edits,
  blurred screenshots, then `off/kick`; link settings through `api.updateVideo/revoke/newLink` (queue via
  `queuePatch` + `off/kick` when offline); downloads with `chrome.downloads.download` into
  `Shuttle/…`.
- Done-check: `npm run check`; e2e cover S-05 AC2, S-06 AC2–AC3, AC6–AC8, S-07 AC2, S-09 AC1–AC3, AC8,
  S-10 AC3–AC4, S-14 AC1–AC5, S-15 AC3, S-16 AC1–AC4, S-18 AC2 (with B2/B3/B4 merged).

### B6 Pure logic and network client (`src/lib/**`, `src/net/**`)
- Owns: those folders and `test/unit/lib/**`, `test/unit/net/**`.
- Consumes: `src/shared/constants.js`, `src/shared/protocol.js` (`ShuttleError`, `ERR`), types.
- Provides: 16.6, 16.7.
- Done-check: `npm test` passes with ≥ 95% line coverage on `src/lib` (`node --test
  --experimental-test-coverage`); golden tests: pattern-format 5.1 → 5.2 and 5.3 byte-for-byte, the
  ranking of step 5's candidates, S-06 AC1, S-07 AC3, S-10 AC1–AC2, S-12 AC1–AC2, S-15 AC1–AC2;
  `src/net` tests with a fake `fetch` assert headers, origin lock, timeouts, and every status → code row;
  `deriveLinkKey` equals Node `crypto.pbkdf2Sync` for 3 vectors; `encodeWav` output parses as 16 kHz mono
  PCM and `isWav16kMono` accepts it; `resampleLinear` keeps a 440 Hz tone at 440 Hz ± 1 Hz.

### 17.1 Phase 0 and merge order
**Phase 0 (B2, first, small, merged before anyone else starts):**
1. `src/shared/protocol.js`, `types.js`, `constants.js`, `settings.js` written verbatim from 5, 6, 16.1–16.4
   (complete validators included), plus `src/shared/messaging.js` and `state.js`.
2. `manifest.json` exactly as section 15, and `scripts/permissions-baseline.json` to match it.
3. The policy changes in section 18 with their unit tests.
4. Stub entry files so `npm run check` passes and every builder has a page to load: one HTML file per
   entry in `PATHS` (popup, review, library, setup, options, welcome, recorder, offscreen, the three
   frames), each with `<link rel="stylesheet">` to `src/ui/tokens.css`/`base.css`/`shuttle.css` and a
   `<script type="module">` pointing at an empty `// @ts-check` module of the owner's folder; empty
   `src/sw/service-worker.js` that registers no listeners; `src/store/db.js` with the 8.3 schema
   (`openDb()` only).
5. `vendor/mediabunny.js` pinned + `vendor/CHECKSUMS` + NOTICE.md entry.
After Phase 0 each builder works in its own worktree and touches only its files. Owners of a stub
replace it; nobody edits another builder's stub.

**Merge order after Phase 0:** B6, then B1 and B2 core, then B3, B4, B5. Each branch passes
`npm run check` alone with fakes; full e2e runs after the merge.

### 17.2 Shared test infrastructure
- Extension e2e starts the server with `startTestServer()` from `server/test/node-host.js` (requires
  `NODE_OPTIONS=--experimental-sqlite`, set by the `test:e2e` script). The e2e extension copy has the
  server origin and owner key pre-stored and the host permission granted.
- Chromium flags in `e2e/fixtures.js`: `--use-fake-ui-for-media-stream`,
  `--use-fake-device-for-media-stream`, `--auto-select-desktop-capture-source=Entire screen`,
  `--autoplay-policy=no-user-gesture-required`.
- Fixture pages are served by the Playwright fixture server from `e2e/fixtures/pages/`.

---

## 18. Policy check changes (B2, Phase 0, `scripts/lib/policy.mjs`, `scripts/permissions-baseline.json` and their tests)

The policy file came from Spool. Change it as follows and update `CONTRIBUTING.md` "Security rules"
in the same change:

1. Baseline `permissions` = `["activeTab", "desktopCapture", "downloads", "offscreen", "scripting",
   "storage", "tabCapture", "unlimitedStorage"]` (sorted compare). Baseline CSP = the
   `extension_pages` string in section 15, verbatim.
2. Remove `optional_host_permissions` from `FORBIDDEN_MANIFEST_KEYS`; allow it only when it equals
   `["<all_urls>"]` (baseline `"optionalHostPermissions": ["<all_urls>"]`). `host_permissions` and
   `optional_permissions` stay forbidden.
3. Remove `web_accessible_resources` from `FORBIDDEN_MANIFEST_KEYS`; allow exactly one entry, equal to
   the baseline: the `resources` list in section 15 (frames incl. the camera frame `bubble.html`,
   components, `steps-core.js`, `src/lib/redact.js`, `src/lib/selectors.js`,
   `src/shared/constants.js`, `src/ui/*.css`, `icons/*.svg`), `matches: ["<all_urls>"]` and
   `use_dynamic_url: true` (required; `false` or missing fails).
4. `content_scripts`, `externally_connectable`, `key`, `sandbox` and the other keys stay forbidden
   (scripts are injected with `chrome.scripting` only).
5. `fetch(` only in `src/net/` (already). XHR, WebSocket, EventSource, sendBeacon stay forbidden.
6. IndexedDB (`indexedDB`, `IDBFactory`) only in `src/store/`. Remove the Spool
   `src/ui/folder-store.js` exception.
7. OPFS (`getDirectory(`, `createSyncAccessHandle`, `createWritable`) only in `src/store/`.
8. `localStorage`, `sessionStorage`, Cache Storage stay forbidden everywhere.
9. File pickers (`showSaveFilePicker`, `showOpenFilePicker`) forbidden everywhere (saving uses
   `chrome.downloads`). `showDirectoryPicker` only in `src/ui/folder-access.js`: the owner can choose a
   folder for copies (8.5), for example one that Google Drive syncs, and `chrome.downloads` can
   only write below Downloads. One file, so review sees every way to add a destination. The writes
   are in `src/store/folder-writer.js`, so rule 7 needs no exception.
10. Dynamic `import(` stays forbidden except one exact form in `src/page/steps.js`:
    `import(chrome.runtime.getURL('src/page/steps-core.js'))`.
11. `runtime.onMessage` listeners only in `src/sw/`, `src/offscreen/`, `src/page/host.js`,
    `src/page/steps.js` (the new `NO_MESSAGE_LISTENER_DIRS` is every other folder of `src/`). Pages
    read state from `chrome.storage.session` instead.
12. `chrome.permissions.request` only in `src/popup/`, `src/options/`, `src/setup/` and
    `src/review/check-panel.js` ("Check steps" asks for the optional all-pages access, from a click);
    `chrome.permissions.remove` only in `src/options/` and `src/net/server-config.js`.
13. `chrome.tabs.captureVisibleTab` only in `src/sw/` and `src/popup/`; `tabCapture.` only in `src/sw/`;
    `desktopCapture.` only in `src/recorder/`; `getDisplayMedia` and `documentPictureInPicture`
    forbidden everywhere.
14. `MediaStreamTrackProcessor`, `MediaStreamTrackGenerator`, `AudioWorklet`/`audioWorklet` only in
    `src/offscreen/`.
15. `chrome.downloads.` only in `src/review/` and `src/library/`; the URL passed must come from
    `URL.createObjectURL(` in the same file.
16. The identifiers `ownerKey` and `getSecret(` only in `src/net/`, `src/store/` and `src/setup/`.
17. `setAccessLevel` and `chrome.storage.sync` forbidden everywhere (session stays trusted-only).
18. `clipboard.read`/`readText` forbidden; synthetic `ClipboardEvent`/`DragEvent`/`DataTransfer`
    forbidden (unchanged).
19. `vendor/**` is not scanned by the JS rules but every file there must match its SHA-256 in
    `vendor/CHECKSUMS`; any other file in `vendor/` fails.
20. Keep: no eval/Function, no `innerHTML`/`outerHTML`/`insertAdjacentHTML`/`document.write`, no
    `importScripts`, no `world: 'MAIN'`, no external messaging, no test hooks in `src/`,
    `// @ts-check` first line, `incognito: "not_allowed"`.
21. Server folder: `server/test/policy.test.js` (B1) applies rules 5 (no `fetch(` at all in
    `server/src`), 20 and "no `http(s)://` literals except in tests" to `server/src/**` and
    `server/public/**`.

---

## 19. Free-plan limits (copy into the README "Limits" section)

Shuttle is built to run on Cloudflare's free plan and never bill by surprise. What happens at each limit:

| Limit (free plan) | Shuttle's setting | When reached, the owner sees | When reached, a viewer sees |
|---|---|---|---|
| Workers: 100,000 requests a day (resets 00:00 UTC). One view uses about 10–40 requests (page, 3 assets, video range requests). | none (can't be raised on Free) | API calls fail; the extension keeps videos on the computer and retries ("Can't reach your server…") | Cloudflare's own error page (error 1027, "temporarily rate limited") instead of the video, until 00:00 UTC. Shuttle's page cannot show its own message because the Worker is not run. |
| Workers: 10 ms CPU per request | no hashing on the server (13.2), streams not buffered | rare failed request, retried | rare Cloudflare error 1102 page; reload works |
| R2: 10 GB stored | `MAX_TOTAL_BYTES` 9 GB, `MAX_VIDEO_BYTES` 4 GB | "Your server is almost full" at 90%, "Your server is full…" at 100%; new videos stay local | nothing: existing links keep working |
| R2: 1M writes, 10M reads a month | 8 MiB parts | — (a heavy month could fail writes; retried) | — |
| Workers AI: ~214 min of transcript a day | `AI_DAILY_SECONDS` 12,600 (210 min) | "Your server reached today's free transcript limit. The rest will be done after {time}." | transcript tab says the transcript isn't ready yet |
| D1: 100,000 rows written a day | about 3 rows per view, ~20 per video | — | views stop counting for the day; watching works |

Upgrading to Workers Paid ($5/month) lifts the request and CPU limits; Shuttle needs no change.