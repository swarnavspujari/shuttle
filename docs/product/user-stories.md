# Shuttle user stories

Who: a founder who uses Loom and Komodo Decks today. They want a free, self-hosted, open-source
replacement on their own Cloudflare account that is better than Loom: record screen + camera + mic,
trim, get a transcript, send a secure link. Signature need: film an SOP once so an AI agent (Claude)
can follow it: every click with what was clicked (role, name, ranked selectors), the page address and
a screenshot.

Copy in quotes is verbatim from [screens.md](screens.md); if the two ever differ, screens.md wins.
Acceptance criteria (AC) are written to become Playwright e2e tests (extension) or `node:test` tests
(server, `src/lib`). "Fake server" = the e2e fixture server that implements the API in
[../contracts.md](../contracts.md) section 10 in memory.

Story index:
S-01 First run · S-02 Record this tab with camera and mic · S-03 Record a screen, a window, or just the
camera · S-04 Pause, resume, start over, delete · S-05 Stop, review, link already copied · S-06 Trim,
cut, undo, title · S-07 Save a file without a server · S-08 Set up your server · S-09 Link settings ·
S-10 Transcript · S-11 Capture steps while recording · S-12 Hide private values automatically ·
S-13 Capture steps only · S-14 Edit steps · S-15 Copy for AI · S-16 Library · S-17 A viewer watches a
link · S-18 Keyboard-only and screen-reader use. Recovery cases (crash, offline, tab closed, low disk,
long video) are edge states inside S-02, S-04 and S-05.

---

## S-01 First run

As a new user, I want Shuttle to get my microphone and camera working and tell me what is optional,
so that my first video has sound and I know I can start without a server.

Trigger: installing the extension (`runtime.onInstalled` reason `install`).

Happy path:
1. The welcome tab opens: "Record. Trim. Send."
2. Step 1 "Allow your microphone and camera": the user clicks "Allow". Chrome asks once; the user
   allows. The step shows "✓ Allowed", a live mic meter and a camera preview.
3. Step 2 tells them to pin Shuttle: "Click the puzzle piece, then the pin next to Shuttle."
4. Step 3 "Set up your server (optional)" with "Set up"; the user skips it for now.
5. The user clicks the toolbar icon. The popup shows "This tab", the preview of the tab, camera and
   mic pills, and "Record". Footer: "Saving to this computer only." + "Set up your server".

Edge and error states:
- Mic and camera refused: `Notice warn` "Chrome blocked the microphone for Shuttle." with the 3 fix
  steps. The popup later shows "The microphone is blocked for Shuttle." and a "Record without sound"
  button.
- Camera refused, mic allowed: "Microphone allowed. Camera not allowed, so videos won't show your
  face. You can change this in Chrome's site settings." The camera pill starts off.
- No microphone hardware: "We didn't find a microphone. Plug one in and click Allow again."
- User opens the popup before visiting welcome: popup state 1.4, "Allow" opens `welcome.html#devices`.
- Update (not install): the welcome tab does not open.

Acceptance criteria:
- AC1 On install, exactly one tab opens with URL `src/welcome/welcome.html`.
- AC2 With fake media (`--use-fake-ui-for-media-stream`), clicking "Allow" shows "✓ Allowed" and the
  `role="meter"` value changes within 1 s.
- AC3 With media denied (`--deny-permission-prompts`), the welcome page shows "Chrome blocked the
  microphone for Shuttle." and the popup Record button reads "Record without sound".
- AC4 With no server configured, the popup footer reads "Saving to this computer only." and contains a
  button "Set up your server" that opens `src/setup/setup.html`.
- AC5 Updating the extension (`reason: 'update'`) opens no tab.

Screens: welcome (11), popup (1.1, 1.4).

---

## S-02 Record this tab with camera and mic

As a founder explaining something in a web app, I want to record the current tab with my face and
voice in one click, so that I can start talking at once without setup.

Trigger: toolbar icon → popup with "This tab" selected (remembered) → "Record", or Alt+Shift+R.

Happy path:
1. The popup shows the tab screenshot with a camera circle in the bubble's corner, so the user sees
   what will be recorded. The mic meter moves as they speak.
2. They click "Record" (accessible name "Record this tab"). The first time only, the popup asks "Keep
   your camera and controls with you"; they click "Allow and record" and allow in Chrome's prompt.
   The popup closes.
3. A 3-2-1 countdown covers the tab: "Recording starts in 3" with "Cancel" (Esc).
4. After "1", the overlay disappears; recording starts. The camera bubble (M, 180 px) sits bottom-left
   above the pill; the pill shows "02:14", Pause, Start over, Delete, Mute, Hide camera, Stop.
5. The user drags the bubble to the right corner, presses "Change size" to make it L, and later
   hides it with "Hide camera" and shows it again from the pill.
6. After 3 s without hover the pill shrinks to a dot with the timer.
7. Tab audio stays audible to the user while being recorded.
8. With a server connected, the server video is created at start and 8 MiB parts are sent during
   recording (popup footer stays quiet; the pill shows nothing unless offline).

Edge and error states:
- Countdown cancelled (Esc or "Cancel"): no video is kept; the server video created at start is
  deleted; the popup returns to ready.
- Mic permission missing: Record reads "Record without sound"; recording runs with tab audio only.
- Camera unplugged mid-recording: bubble shows "Camera not available." then hides; the pill camera
  button shows `camera-off.svg`; recording continues.
- Restricted page (`chrome://settings`): "This tab" is disabled with "Chrome doesn't let extensions
  record this page. Pick Screen or window, or go to another tab."
- The user navigates to another site in the same tab: the video keeps recording, and the pill and
  bubble are re-injected on every page load (all-pages access granted).
- The user chose "Record without it" at the one-time ask (or refused Chrome's prompt): recording
  works; the bubble and pill exist only on pages Shuttle may use (the starting site). On another site
  they are missing until the popup is opened, which brings them back and says "Your camera and
  controls weren't on this page, because Shuttle can only work on sites you allow. They're back
  now." with "Keep them on every page". The popup line "Your camera and controls stay on this site
  only." and the Options switch also turn it on later. The ask is never shown again.
- Tab closed mid-recording: recording stops; review opens with "Recording stopped because the tab was
  closed. Everything up to then is saved."
- Server unreachable mid-recording: recording continues to disk; the pill shows `cloud-off.svg`
  ("Saving on this computer. We'll send it when your server is back."); parts retry with backoff.
- Disk under 2 GB free before start: popup warns "This computer has {free} free. Long videos may stop
  early." Under 300 MB during recording: auto-stop, review says "Recording stopped because this
  computer is almost out of space. Everything up to then is saved."
- Very long recording: at 1:55:00 the polite region says "5 minutes left. The video stops at 2
  hours."; at 2:00:00 it stops; review says "Videos can be up to 2 hours long, so recording stopped at
  2:00:00."
- Second Record while recording: popup shows the recording state (1.6) instead; no second session.

Acceptance criteria:
- AC1 Clicking "Record" on a fixture page shows the countdown frame with text "Recording starts in 3"
  and the recording state becomes `recording` within 4 s (3 s countdown + 1 s).
- AC2 No frame of the countdown overlay appears in the recorded file: the first decoded video frame
  of the result has no pixel of the countdown scrim color in the center (fixture page is pure white).
- AC3 Pressing Esc during the countdown leaves `rec.state === 'idle'`, creates no local video, and the
  fake server receives `DELETE /api/videos/{id}` for the video created at start.
- AC4 Dragging the bubble 300 px right moves the iframe host by 300 ± 2 px, and its position is
  restored on the next recording.
- AC5 Focusing the bubble and pressing → moves it 16 px; Shift+→ 64 px; `+` changes size M → L;
  `H` hides it; the pill button "Show camera" brings it back.
- AC6 The pill collapses after 3 s with no hover or focus and expands on focus.
- AC7 Closing the recorded tab stops the session (`reason: 'tab-closed'`) and opens the review page
  with the tab-closed notice.
- AC8 With the fake server offline, recording continues, `rec.server === 'offline'`, the pill shows
  the `cloud-off` control, and after the server comes back all parts arrive with correct part
  numbers and the video completes.
- AC9 On a `chrome://` tab, the "This tab" radio is `aria-disabled="true"` and "Screen or window" is
  selected.
- AC10 With `estimate()` stubbed to 250 MB free during recording, the session stops with reason
  `disk-low` within 31 s.
- AC11 With the limit lowered to 10 s by a test hook, the session stops at 10 s with reason `limit`.
- AC12 With all-pages access not granted and `allSitesAsked: false`, the first "Record" with the
  camera on shows the panel "Keep your camera and controls with you" and does not start; "Record
  without it" starts and sets `allSitesAsked: true`; the next "Record" starts without the panel.
- AC13 With all-pages access granted, navigating the recorded tab from the fixture origin to a second
  origin re-mounts the bubble and pill within 2 s of `load`.

Screens: popup (1.1, 1.5, 1.6, 1.7, 1.8), countdown (2), pill (4), bubble (5), review (6.7).

---

## S-03 Record a screen, a window, or just the camera

As a founder showing a desktop app or talking to camera, I want to record my whole screen, one window,
or only my camera, so that I am not limited to browser tabs.

Trigger: popup → "Screen or window" or "Camera only" → "Record".

Happy path (screen):
1. Popup preview says "You'll pick a screen or window next." and, with the camera on, "Your camera is
   added to the video. You can pick its corner next."
2. "Record" opens the small control window, which shows Chrome's "Choose what to share" picker at
   once (no extra click). Behind the picker the window shows "Where your camera goes" with the live
   camera in the bottom-left corner; the user picks "Bottom right" and size "S".
3. The user picks "Entire screen" (or one window) and ticks "Share system audio".
4. The countdown runs in the control window, then recording starts. The camera is drawn into the
   video in the chosen corner, whatever was shared.
5. The control window shows the timer, Pause, Start over, Delete, Mute, Hide camera, Stop, and the
   corner and size choices (changes show in the video at once). It says "This window shows in the
   video if it is on the screen you share. Minimize it; stop with Alt+Shift+R or the Shuttle icon."

Happy path (camera only):
1. The popup preview shows the live camera; "Record" opens the 720 x 520 camera window.
2. Countdown over the preview, then recording; controls under the preview. Closing the window stops.

Edge and error states:
- Picker cancelled: "Nothing was shared." with "Choose again" and "Cancel".
- The user clicks Chrome's own "Stop sharing" bar: recording stops (`E_SOURCE_ENDED`), review says
  "Recording stopped because sharing was ended in Chrome."
- A still screen (nothing moving): the camera bubble keeps moving in the video (frames are made from
  camera frames too).
- Camera unplugged mid-recording: the video continues without the bubble.
- The control window is minimized: recording continues; Stop via the popup, Alt+Shift+R or the
  restored window. Closing it stops the recording.
- Camera only without camera permission: "Record" is disabled with the 1.4 notice.

Acceptance criteria:
- AC1 Choosing "Screen or window" and clicking "Record" opens one window whose URL is
  `src/recorder/recorder.html?mode=screen`, and the picker is requested on load without any further
  click (test: with `--auto-select-desktop-capture-source=Entire screen`, `rec.state` reaches
  `countdown` with no click in the window).
- AC2 Then `rec.state === 'recording'` with `rec.source === 'screen'` after the countdown.
- AC3 Stopping the captured video track from the test (simulating Chrome's stop bar) ends the session
  with reason `source-ended`.
- AC4 "Camera only" opens `recorder.html?mode=camera`; the resulting file has one video track whose
  size matches the camera (fake device 640 x 480) and one audio track.
- AC5 Closing the camera window ends the session with reason `stopped` and opens the review page.
- AC6 Screen mode with the camera on and layout bottom-right M: in a decoded frame of the result, the
  pixels at the center of `bubbleRect(w, h, { corner: 'bottom-right', size: 'M' })` match the fake
  camera's pattern, not the screen's; after `off/bubble-layout` to top-left, later frames have the
  bubble top-left.
- AC7 With a static screen for 5 s, the output still has ≥ 20 frames per second (camera-driven
  frames), and no output frame has a timestamp ≤ the previous one.
- AC8 No `documentPictureInPicture` call exists in the code (policy lint, contracts 18).
Screens: popup (1.2, 1.3), control window (3.1, 3.2, 3.3), review (6.7).

---

## S-04 Pause, resume, start over, delete (and recover after a crash)

As someone who stumbles while talking, I want to pause, start over or throw a recording away without
leaving the page, so that a mistake costs seconds, not a whole retake setup.

Trigger: pill buttons, Alt+Shift+P (pause/resume), popup buttons during recording.

Happy path:
1. "Pause" (Alt+Shift+P): timer stops, dot becomes pause icon, polite "Paused". "Resume" continues;
   polite "Recording again". The paused time is not in the video.
2. "Start over": inline "Start over? This deletes what you've recorded." → "Start over". The recorded
   data is deleted (local and server parts aborted), the countdown runs again, a new recording begins
   with the same settings and the same link (the server video is reused, a new media upload starts).
3. "Delete recording": inline "Delete this recording?" → "Delete". Everything is deleted locally and on
   the server; the pill and bubble disappear; nothing opens.
4. "Mute microphone" mutes the mic in the video (`aria-pressed="true"`); tab sound stays.

Edge and error states:
- Esc on either inline confirm = "Keep recording"; recording never stopped while it was shown.
- Chrome crashes or the computer sleeps and Chrome is killed: on next start, the popup shows "A
  recording was cut short on {date} at {time} ({duration}). It's saved." with "Open" and "Delete".
  "Open" opens the review page with "This video was cut short when Chrome closed. Everything up to
  {duration} is saved." The server upload resumes from the last confirmed part.
- Service worker restarts mid-recording (normal MV3 behaviour): nothing visible changes; the timer and
  controls keep working (state lives in the offscreen document and `chrome.storage.session`).

Acceptance criteria:
- AC1 Pause for 5 s in a 15 s session gives a file whose duration is 10 s ± 0.5 s.
- AC2 Alt+Shift+P toggles `rec.state` between `recording` and `paused`.
- AC3 "Start over" → confirm → the local OPFS file for the first take no longer exists, the fake
  server received an abort for the first media upload, and `rec.state` passes through `countdown`.
- AC4 "Delete recording" → confirm → no record for the session exists in IndexedDB, the fake server
  received `DELETE /api/videos/{id}`, and no review tab opened.
- AC5 Terminating the service worker during recording (`chrome.runtime` test hook) does not change
  `rec.state`, and Stop still works afterwards.
- AC6 Killing the browser process mid-recording and relaunching with the same profile shows the
  recovery notice in the popup; "Open" shows a playable video whose duration is at least the time
  recorded minus 2 s.
- AC7 Mute: the audio track of the output is silent (RMS under -60 dBFS) for the muted interval when
  the fake mic plays a tone and tab audio is off.

Screens: pill (4.1, 4.3, 4.4), popup (1.6, 1.7, 8.3), review (6.7).

---

## S-05 Stop, review, link already copied

As a founder sending a quick update, I want the link on my clipboard the moment I press Stop, so that
sending a video is Record → Stop → paste.

Trigger: "Stop" in the pill, popup, control window, or Alt+Shift+R.

Happy path:
1. Stop. The pill and bubble disappear. A review tab opens in front.
2. The link is already on the clipboard; toast "Link copied. Paste it anywhere."
3. The player plays the video at once. Status line: "Private link · Anyone with the link can watch ·
   Sent ✓" (usually under 10 s: the parts were sent during recording).
4. The viewer page works immediately (the streamed copy plays). A seek-friendly copy is re-sent in the
   background and swapped in on the server without changing the link; nothing about it is shown.
5. Transcript tab shows "Writing the transcript… 5 of 7 parts" and fills in.

Edge and error states:
- Clipboard write refused (page not focused): toast "Your link is ready." with "Copy link".
- Server unreachable at Stop: status "Waiting for your server…"; the link is still copied (it was
  created at start); the viewer shows "This video is almost ready" until the parts arrive.
- Server unreachable at start (no link yet): no toast; "Copy link" is disabled with tooltip "Your link
  appears when your server can be reached."; once reachable, the video is created and sent, and the
  library shows the link.
- Server full: at start the popup showed "Your server is full…"; the video stays local; "Copy link"
  is replaced by "Save file" as primary.
- Owner key rejected: same as unreachable but the notice is "Your server didn't accept the owner key."
  with "Fix it".
- "Copy the link when I stop recording" turned off in options: no automatic copy, no toast.

Acceptance criteria:
- AC1 With the fake server, Stop → within 3 s the clipboard (read via a test page with
  `clipboard-read` granted) equals the `link` returned by `POST /api/videos`.
- AC2 The toast text is "Link copied. Paste it anywhere." and has `role="status"`.
- AC3 For a 30 s recording, the fake server receives all media bytes, and
  `POST /api/videos/{id}/uploads/{uploadId}/complete` arrives within 10 s of Stop.
- AC4 `GET /v/{slug}/media` on the fake server returns 206 for `Range: bytes=0-1023` right after
  Stop (streamed copy) and again after the final file replaces it.
- AC5 With the fake server offline at start, the review page's "Copy link" is disabled; after the
  server is turned on, within 60 s a link appears and the library card shows it.
- AC6 With `copyLinkOnStop: false`, the clipboard is unchanged after Stop.

Screens: review (6.1, 6.7), viewer (12.1, 12.6).

---

## S-06 Trim the ends, cut a middle part, undo, rename

As someone who fumbled at the start and coughed in the middle, I want to trim both ends and cut a part
out, with undo, so that what I send is tight, and the cut part is really gone.

Trigger: review page Timeline.

Happy path:
1. The user drags the start handle to 0:03 and the end handle to 2:58. The readout says "3:04 →
   2:55". The player now plays from 0:03 to 2:58.
2. They place the playhead at 1:10, click "Cut a part", adjust the selection to 1:10–1:14 and click
   "Cut". The readout says "3:04 → 2:51". The cut shows as a hatched gap with "Bring back this part".
3. "Undo" brings the cut back; "Redo" removes it again.
4. They rename the title in the Appbar field: "Create an R2 bucket" → Enter → polite "Title saved".
5. Two seconds after the last edit, the status says "Saving your changes…" then "Changes saved. The
   link shows the trimmed video." The server now has only the trimmed file.

Edge and error states:
- Preparing fails (codec not supported, out of memory): "Couldn't prepare the trimmed video. Your
  original is safe." with "Try again". The link keeps serving the last good file.
- The user keeps editing while a trimmed file is being prepared: the running job is cancelled and a
  new one starts from the newest edit list.
- Trims that remove everything: the end handle cannot pass the start handle minus 1 s (minimum 1 s
  of video).
- No server: "Changes are saved on this computer." The saved file (S-07) is the trimmed one.
- Server-only video (original not on this computer): Timeline hidden, "Trimming needs the original
  file, which isn't on this computer."
- Viewer opens the link while a cut is being applied: "This video is almost ready".

Acceptance criteria:
- AC1 Edit-list math (unit, `src/lib/edits.js`): trims 3 000 / 178 000 ms and a cut 70 000–74 000
  ms on a 184 000 ms video give kept ranges `[[3000,70000],[74000,178000]]` and edited duration
  171 000 ms.
- AC2 The readout shows "3:04 → 2:51" for AC1's edits.
- AC3 Ctrl+Z after the cut restores "3:04 → 2:55"; Ctrl+Shift+Z returns to "3:04 → 2:51".
- AC4 After "Changes saved", the media served at `/v/{slug}/media` has duration 171 s ± 0.1 s, and a
  frame from inside the cut range (the fixture video shows a timestamp burn-in) does not appear in
  it.
- AC5 After a cut is applied, the previous media object no longer exists on the fake server
  (`R2 list` of `videos/{id}/media/` has exactly one object).
- AC6 Handles are `role="slider"`; → moves the start handle 0.1 s, Shift+→ 1 s.
- AC7 I at 1:10, O at 1:14, X → same result as the pointer cut.
- AC8 Renaming sends `PATCH /api/videos/{id}` with `{ "title": "Create an R2 bucket" }`.

Screens: review (6.1, 6.2, 6.3), viewer (12.6).

---

## S-07 Save a file without a server

As someone who has not set up a server, I want to save the video and its Pattern as files, so that
Shuttle is useful on day one with zero setup.

Trigger: review page "Save file" menu, or library card menu "Save file".

Happy path:
1. "Save file" → "Video (.mp4)". Chrome saves `Downloads/Shuttle/{title}.mp4` (trimmed if edited).
   Toast "Saved to Downloads/Shuttle".
2. When steps exist: "Pattern (folder)" saves `Downloads/Shuttle/{title}/pattern.md`,
   `pattern.json` and `steps/step-01.webp`… Toast "Pattern saved to Downloads/Shuttle/{title}".
3. The Transcript tab says "Transcripts need your server." with "Set up your server".

Edge and error states:
- MP4 not supported by `MediaRecorder` on this Chrome: the menu says "Video (.webm)" and saves `.webm`.
- File name characters not allowed on Windows (`<>:"/\|?*`, trailing dots): replaced by `-`
  (`safeFileName` in `src/lib/names.js`), max 100 characters.
- A download is interrupted: toast "The file didn't finish saving. Try again." with "Try again".

Acceptance criteria:
- AC1 With no server, "Save file" → "Video (.mp4)" produces one completed download whose filename
  ends in `Shuttle/{safe title}.mp4` and whose duration equals the edited duration ± 0.1 s.
- AC2 "Pattern (folder)" produces `pattern.md`, `pattern.json` and one `.webp` per step under
  `Shuttle/{safe title}/`; `pattern.json` validates against schema v1 (unit validator in
  `src/lib/pattern.js`).
- AC3 `safeFileName('a<b>:c?')` is `'a-b--c-'` (unit).

Screens: review (6.1, 6.4), library (7).

---

## S-08 Set up your server

As a founder who wants links like Loom's but in my own account, I want a short setup that gives me an
address and a key, so that links and transcripts work and nobody else can manage my videos.

Trigger: popup footer "Set up your server", welcome step 3, Send link sheet, options.

Happy path:
1. Setup page: "Send links from your own Cloudflare account". Step 1 shows two commands to copy.
2. In a terminal, `npm run setup` signs in to Cloudflare (wrangler login), creates the bucket and
   database, applies migrations, sets secrets, deploys, and prints:
   `Server address: https://shuttle.acme.workers.dev` and `Owner key: shk_…` (once).
3. Back in the page the user pastes both and clicks "Connect". Chrome asks to allow Shuttle to talk to
   that address; they allow.
4. "Connected to shuttle.acme.workers.dev · 0.0 GB of 9.0 GB used". Polite "Connected".

Edge and error states:
- Wrong owner key: "That owner key doesn't match your server. Check for missing characters, or run
  `npm run setup -- --new-key` to make a new one." Focus moves to the key field.
- 10 wrong keys in a minute: "Too many tries. Wait a minute, then try again."
- http address: "Use an address that starts with https://."
- Address of something else: "That address isn't a Shuttle server."
- Old server: "Your server needs an update to work with this version of Shuttle. In the server
  folder, run `npm run update`."
- Permission refused: "Shuttle needs permission to talk to your server. Click Connect and choose
  Allow."
- Disconnect: confirm dialog; videos stay on the server; the key and host permission are removed.
- Key rotated on the server later: every API call returns 401; popup shows "Your server didn't accept
  the owner key." with "Fix it".

Acceptance criteria:
- AC1 Connecting to the fake server with the right key stores `server.origin` in
  `chrome.storage.local` and the key in the IndexedDB `secrets` store (never in `chrome.storage`), and
  the page shows "Connected to {host}".
- AC2 A wrong key shows the wrong-key text, `aria-invalid="true"` on the key field, and stores
  nothing.
- AC3 `http://example.com` is rejected without any network request; `http://localhost:8787` is
  accepted.
- AC4 The owner key is never in any URL the extension requests (fake server asserts no request URL
  contains `shk_`), and only in the `Authorization` header.
- AC5 Server unit test: `GET /api/me` with a wrong key returns 401 `E_AUTH`; the 11th wrong attempt
  from one IP within 60 s returns 429 `E_RATE_LIMITED`.
- AC6 Disconnect removes `server` from `chrome.storage.local` and the key from `secrets`, and calls
  `chrome.permissions.remove` for the origin.

Screens: setup (9), popup (1.7), options (10).

---

## S-09 Link settings: password, expiry, download, turn off, new link

As a founder sending something sensitive to an investor, I want a password, an end date and no
download, set in the same place I copy the link, so that I don't need a separate settings trip (which
Loom hides behind a paid plan).

Trigger: review page "Link settings", library card menu "Link settings".

Happy path:
1. Sheet "Link settings" opens with the link and "Copy" focused.
2. "Require a password" on → password `k7m2-x9qp-4tfa` appears; "Copy" copies only the password.
   Hint: "Send the password separately from the link, for example in a different app."
3. "Link stops working" → "7 days" → "Stops working on 20 Dec at 15:04."
4. "Allow download" stays off.
5. Every change is saved at once (polite "Password on. Copied separately.", "Link stops working in 7
   days").
6. Later: "Turn off link" → dialog → the link shows "This link was turned off" to viewers. "Make a new
   link" gives a fresh link with the same settings; the old one shows "This link was turned off".

Edge and error states:
- Server unreachable: "Can't reach your server. Your settings will be saved when it's back." Changes
  queue and apply in order.
- Video not sent yet: "Your link appears when your server can be reached."
- Password changed: everyone who unlocked with the old password must enter the new one.
- Expiry passes: viewer sees "This link has stopped working" (S-17).
- Closing and reopening the sheet: the password is no longer shown ("Password set" + "New password").

Acceptance criteria:
- AC1 Turning on the password generates 12 chars matching `^[2-9a-hjkmnp-z]{12}$` (shown as
  `xxxx-xxxx-xxxx`) and sends `PATCH /api/videos/{id}` with `{ "password": { "salt": <16 bytes
  b64url>, "iterations": 600000, "key": <32 bytes b64url> } }`, where `key` equals Node
  `pbkdf2Sync(password, salt, 600000, 32, "sha256")`; the request body never contains the password.
- AC2 The password Copy button writes only the password (with hyphens) to the clipboard.
- AC3 "7 days" sends `expiresAt` = now + 604 800 000 ms ± 5 000 ms.
- AC4 Server unit: after `PATCH` with a `LinkKey`, the D1 row has the salt, `password_iter` 600000,
  `password_verifier` = SHA-256(key ‖ pepper), no `key` stored, `password_version` incremented; a
  `LinkKey` with other iterations gets 400.
- AC5 Server unit: an unlock cookie issued before a password change is rejected after it.
- AC6 "Turn off link" sends `POST /api/videos/{id}/revoke`; `GET /v/{slug}` then returns 410 with "This
  link was turned off".
- AC7 "Make a new link" sends `POST /api/videos/{id}/link`; the new slug works, the old slug returns
  410 "This link was turned off", and the new link is on the clipboard.
- AC8 The sheet traps focus, Esc closes it, and focus returns to "Link settings".

Screens: review (6.6), library (7), viewer (12.3-12.5).

---

## S-10 Transcript: read, seek, search, copy

As the person who recorded, I want a transcript I can click to jump, search and copy, so that I can
find a moment fast and hand the words to an AI.

Trigger: review page Transcript tab (also the viewer page).

Happy path:
1. During recording, every ~30 s of sound is sent to the server and transcribed (Workers AI Whisper).
2. By Stop, most parts are done; the rest finish within seconds. Lines show "0:07  First, open the
   R2 page…".
3. Click a line → the player seeks there; the line becomes current.
4. "/" focuses "Search transcript"; typing "bucket" shows "3 of 12"; Enter goes to the next.
5. "Copy" puts "[0:07] First, open…" lines on the clipboard; toast "Transcript copied".
6. After trimming, times shift to the edited video and lines inside cuts disappear; captions on the
   link match.

Edge and error states:
- No server: "Transcripts need your server."
- No sound in the video: "This video has no sound, so there's no transcript."
- Workers AI daily free limit reached: "Your server reached today's free transcript limit. The rest
  will be done after {time}." The extension retries after 00:00 UTC automatically (a timer in the
  offscreen document, which stays open while work is pending).
- A part fails: "Part of the transcript couldn't be written." with "Try again".
- Whisper returns nothing: "No speech found in this video."

Acceptance criteria:
- AC1 Unit (`src/lib/transcript.js`): stitching segments `[{n:0,startMs:0},{n:1,startMs:30000}]`
  offsets the second part's cue times by 30 000 ms, and the VTT output passes the WebVTT parser test
  (header `WEBVTT`, cue times `00:00:30.000 --> …`).
- AC2 Unit: mapping through edits drops cues fully inside a cut and shifts later cues by the cut
  length.
- AC3 Clicking the line "0:07…" sets `video.currentTime` to 7.0 ± 0.25 (edited time).
- AC4 Searching "bucket" marks matches with `<mark>` and shows "1 of N".
- AC5 Server unit: `POST /api/videos/{id}/segments/0` with a 16 kHz mono 16-bit WAV body and a fake AI
  binding stores `videos/{id}/transcript-raw/0.json` and returns cues with `startMs` offsets applied;
  a WebM body or a 48 kHz WAV gets 415.
- AC7 Unit (`src/lib/wav.js`): `encodeWav` of 30 s at 16 kHz is 960 044 bytes with a valid RIFF
  header; E2E: each segment file in OPFS is `audio/{n}.wav` and `isWav16kMono` accepts it.
- AC6 Server unit: when the AI binding throws a daily-limit error, the response is 429 `E_AI_LIMIT`
  with `retryAt` = next 00:00 UTC.

Screens: review (6.4), viewer (12.1).

---

## S-11 Capture steps while recording (the Pattern)

As a founder documenting how to do something, I want every click, typed value and page change captured
with what was clicked, the address and a screenshot, so that a person or an AI agent can follow the
process exactly later.

Trigger: popup "Capture steps" on → "Record". First time: the popup's one-time ask "Keep your camera
and controls with you" (screens.md 1.8), then Chrome's prompt.

Happy path:
1. The user turns on "Capture steps" and clicks "Record"; at the one-time ask they click "Allow and
   record" and allow in Chrome's prompt.
2. They record as usual. Each click, field change, choice in a list, Enter key and page change becomes
   a step. The pill counter goes "1 step", "2 steps"…; the toolbar badge shows the count. Nothing
   flashes in the page.
3. A screen reader user hears "Step 3: Type in the 'Bucket name' field" (throttled).
4. At Stop, the review page opens on the Transcript tab with "Steps 6" next to it; the Steps tab shows
   numbered cards with screenshots (target ringed), instructions like "Click the "Create bucket"
   button.", page address and element.

Rules:
- Click: `pointerdown` in the capture phase on the closest interactive element (button, link, input,
  [role], [onclick], summary, label). A drag (pointer moved > 8 px) is not a click.
- Typed value: one "type" step per field on `change` (not per key), value hidden when private.
- Choice: `<select>` change → "select"; checkbox/radio → "check" / "uncheck".
- Enter in a field → "press" with key "Enter" (only when it did not already produce a submit click).
- Page change not caused by a step (typed address, back/forward, redirect) → "navigate".
- Screenshot: `captureVisibleTab` at `pointerdown`, before the page reacts; the ring and blur are added
  afterwards in the offscreen document, never in the page.
- Steps inside same-origin and cross-origin iframes are captured (content script in all frames).

Edge and error states:
- All-pages access refused ("Record without it" or Chrome's prompt denied): steps are captured on
  the starting site only (and any page where the popup was opened during recording); a `navigate`
  step still records each new address. The popup line "Your camera and controls stay on this site
  only." offers "Keep them on every page".
- Two clicks within 500 ms: the second step reuses the first screenshot with its own ring (Chrome
  allows two captures a second).
- Clicks on Shuttle's own pill or bubble: never steps.
- Screen mode: steps come from the active Chrome tab only; clicks in other apps are not captured
  (stated in the popup hint for screen mode: "Steps are captured in Chrome tabs only.").
- Restricted pages (`chrome://`): no steps there; a "navigate" step records the address only.

Acceptance criteria:
- AC1 On the fixture "bucket" app, clicking "Create bucket", typing "team-videos" in "Bucket name"
  and pressing the submit button produces steps with actions `click`, `type`, `click`, instructions
  `Click the "Create bucket" button.`, `Type "team-videos" in the "Bucket name" field.`,
  `Click the "Create" button.`.
- AC2 Each step's `target.selectors[0]` is `{ "kind": "role", "role": "button", "name": "Create bucket" }`
  for the first step, and every selector has `matches === 1` or is ranked after all unique ones.
- AC3 Each step has a screenshot file in OPFS named `step-01.webp`… and the fixture page shows no added
  DOM nodes during capture other than Shuttle's host element (MutationObserver in the fixture).
- AC4 The toolbar badge text equals the step count after each step.
- AC5 Navigating by typing a URL adds a `navigate` step with `url` set to the new address.
- AC6 Clicks inside the pill frame produce no step.
- AC7 Unit (`src/lib/selectors.js`): ranking puts role+name first, then `data-testid`, then label/id,
  then text, then CSS, then XPath; random-looking ids (`id="r-8f3a9c2e1b"`) are skipped.

Screens: popup (1.1), pill (4.1, 4.7), review (6.5).

---

## S-12 Hide private values automatically

As someone recording in real admin dashboards, I want passwords, card numbers, codes and secrets hidden
in the Pattern and blurred in screenshots without my effort, so that I can share the Pattern safely.

Trigger: any step capture (automatic).

Happy path:
1. The user types a password: the step reads "Type the password in the "Password" field." with
   `eye-off.svg` "Value hidden"; `value` is `null`, `redacted` is `true`, `redactedKind` is
   `password`.
2. The password field in the screenshot (and every other private field visible) is blurred.
3. Emails are hidden by default ("Hide email addresses I type", on).
4. An API key pasted into a plain text field (`sk-live-…`) is hidden by the value rules.

Edge and error states:
- A field that is private but not detectable: the user adds a word in options ("Also hide fields that
  match"), or blurs afterwards (S-14).
- The video itself is not blurred in v0.1 (browsers show passwords as dots; other values are visible
  in the video). The threat model records this; the README says so.

Acceptance criteria (unit, `src/lib/redact.js`, unless noted):
- AC1 `isPrivateField` is true for `type=password`; `autocomplete` in `cc-number`, `cc-csc`, `cc-exp`,
  `one-time-code`, `current-password`, `new-password`; name/id/label/placeholder matching
  `/pass(word)?|pwd|secret|token|api[-_ ]?key|otp|cvv|cvc|ssn|iban|pin\b|card ?number/i`; elements with
  `data-private`, `data-sensitive`, `data-shuttle-hide`, class `rr-mask`, `fs-exclude`.
- AC2 `classifyValue` hides: Luhn-valid 13–19 digit numbers, JWTs (`eyJ…\.…\.…`), strings starting
  `sk-`, `sk_live_`, `pk_live_`, `AKIA`, `ghp_`, `xox`, 32+ char hex or base64url tokens, emails when
  `hideEmails` is on, and any value matching a user word field.
- AC3 E2E: on the fixture login page, the step for the password field has `value: null`,
  `redacted: true`, and the screenshot's pixels inside the field's bbox differ from the unblurred
  capture by a blur (variance below 50% of the original).
- AC4 Hidden values never reach the server in any form: the fake server's received `pattern.json`,
  `pattern.md`, `ai.md` and transcript do not contain the typed password string.

Screens: review (6.5), options (10).

---

## S-13 Capture steps only

As someone writing an SOP without narrating, I want to capture steps without a video, so that I get a
clean Pattern fast and small.

Trigger: popup "Capture steps only".

Happy path:
1. Click "Capture steps only". (The one-time all-pages ask the first time, screens.md 1.8.)
2. The pill shows "Capturing steps · 0" with "Pause capturing" and "Finish". No countdown.
3. The user does the task; the counter rises.
4. "Finish" opens the review page in steps layout: big screenshot, list, "Copy for AI", "Save
   Pattern". With a server, a link is created and copied ("Link copied. Paste it anywhere.").

Edge and error states:
- "Pause capturing": clicks are ignored until resumed (e.g. while logging in).
- Finish with 0 steps: no review page; the popup shows nothing; the session is discarded silently and
  the polite region says "No steps were captured".
- Tab closed: the session ends and the review opens with the steps so far.

Acceptance criteria:
- AC1 "Capture steps only" creates a session with `kind: 'steps'`, no MediaRecorder, and the pill
  text "Capturing steps · 0".
- AC2 With capturing paused, a click adds no step; after resume, it does.
- AC3 Finish with steps opens `review.html?id=…` in steps layout (no `<video>` element).
- AC4 With the fake server, `POST /api/videos` is sent with `kind: 'steps'` and no media upload.

Screens: popup (1.1, 1.6), pill (4.6), review (6.5).

---

## S-14 Edit steps

As the author of a Pattern, I want to fix instruction text, reorder, delete steps and blur extra areas,
so that the guide is right before I send it.

Trigger: review Steps tab.

Happy path:
1. Expand step 3; edit the instruction to "Type a name for the bucket, for example team-videos.";
   blur → saved.
2. Drag step 5 above step 4 (or Alt+↑); polite "Step 5 moved to position 4".
3. Delete step 2 (a stray click); "Step 2 deleted." with "Undo" for 8 s.
4. "Hide more of the screenshot" on step 4; draw a rectangle over a customer name; "Hide these areas".
5. With a server, changes are sent within 2 s (pattern files re-sent).

Edge and error states:
- Instruction emptied: on blur it reverts to the auto text, polite "Instruction can't be empty, so it
  was put back".
- Reordering a step before a "navigate" step it depends on: allowed; no warning (the author decides).
- Blur failed (image decode error): "Couldn't change the screenshot. Try again."

Acceptance criteria:
- AC1 Editing the instruction updates `steps[i].instruction` and sets `steps[i].edited: true`.
- AC2 Alt+↑ on step 5 swaps it with step 4; `index` values are renumbered 1..n with no gaps.
- AC3 Delete then Undo within 8 s restores the step at the same position, screenshot intact.
- AC4 After "Hide these areas", the stored `step-04.webp` differs from before inside the rectangle and
  is identical (± 2 per channel) outside it; the previous image is not retained anywhere in OPFS.
- AC5 With the fake server, `PUT /api/videos/{id}/files/pattern.json` arrives within 3 s of the last
  edit, with the new order.

Screens: review (6.5).

---

## S-15 Copy for AI

As a founder who works with Claude, I want one button that copies everything an agent needs to follow
my process, so that I can paste it and say "do this for me".

Trigger: review "Copy for AI" (Steps tab), viewer "Copy for AI", library card menu.

Happy path:
1. Click "Copy for AI". Toast "Copied for AI: 6 steps and the transcript. Paste it into your AI."
2. The clipboard holds the AI text (pattern-format.md section 4): goal, start address, rules for the
   agent, numbered steps with page, element (role + name), selectors best first, what happens next,
   hidden-value cautions, expected result, links to `pattern.json` and screenshots (when sent), and the
   transcript.

Edge and error states:
- Video with no steps: the AI text has the title, link, and transcript, and the toast says "Copied for
  AI: the transcript. Paste it into your AI."
- No steps and no transcript: the button is disabled with tooltip "Nothing to copy yet."
- Not sent to a server: screenshot references are file names (`steps/step-01.webp`) and the text says
  "Screenshots are in the Pattern folder saved with this guide."

Acceptance criteria:
- AC1 Unit (`src/lib/ai-text.js`): the worked example in pattern-format.md section 5 renders exactly
  to the expected text in section 5.3 (golden test).
- AC2 Hidden values appear as `ASK THE USER` lines and never as values.
- AC3 E2E: after "Copy for AI", the clipboard text starts with `# Pattern:` and contains
  `Start at:` and one `Step 1` heading per step.

Screens: review (6.5), viewer (12.1), library (7).

---

## S-16 Library: find, rename, delete

As someone with dozens of videos, I want to find, rename, copy links to, and delete videos from one
place, so that I can manage them without the Cloudflare dashboard.

Trigger: popup `library.svg` "Library", review "‹ Library".

Happy path:
1. Grid of cards, newest first, with poster, duration, title, date and views.
2. Search "bucket" matches titles, transcript text and step text.
3. Card menu → "Rename" → inline field → Enter → "Renamed".
4. `link.svg` "Copy link" on a card copies its link.
5. Card menu → "Delete" → "Delete "Old demo"?" → "Delete". The video is gone locally and on the
   server; its link shows "This link doesn't work".

Edge and error states:
- Server unreachable: "Can't reach your server. Showing videos on this computer."
- Server-only videos (made on another computer, or before Shuttle was reinstalled): meta "On your server only"; "Open" goes to the
  review page in server-only mode.
- Delete when the server is unreachable: the local copy is deleted, the server delete is queued; card
  shows "Deleting from your server…" until done.
- Empty: "No videos yet."

Acceptance criteria:
- AC1 With 3 local videos and 1 server-only video, the grid shows 4 cards, newest first.
- AC2 Search "bucket" filters to the cards whose title, transcript or steps contain "bucket" (case
  insensitive).
- AC3 Rename sends `PATCH` and updates IndexedDB; the card title changes without reload.
- AC4 Delete sends `DELETE /api/videos/{id}`; the local OPFS folder `videos/{id}` no longer exists;
  focus moves to the next card (or the search field when none).
- AC5 Server unit: after `DELETE`, no R2 object under `videos/{id}/` remains and `GET /v/{slug}`
  returns 404.

Screens: library (7), review (6.7).

---

## S-17 A viewer watches a link

As someone who received a Shuttle link (no account), I want to watch, read the transcript, follow the
steps and copy them for my AI, so that I get the full message fast with no sign-up or clutter.

Trigger: opening `https://{server}/v/{slug}`.

Happy path (no password):
1. The page loads with title, "13 Dec 2026 · 2:57 · 6 steps", "Copy for AI", player and tabs.
2. Play; captions available; speed 1.5x.
3. Transcript tab: click a line to seek; search.
4. Steps tab: step cards with screenshots; the current step follows the video; "0:04" seeks.
5. "Copy for AI" copies the AI text; toast "Copied for AI. Paste it into your AI."

Happy path (password):
1. "This video needs a password" (title hidden). Enter the password → "Watch video" → "Checking…"
   for about a second while the browser derives the key (the password itself is never sent).
2. The page reloads unlocked (cookie valid 12 hours or until the link stops working).

Edge and error states:
- Wrong password: "That password isn't right. Check it and try again." (401)
- Six tries in a minute: "Too many tries. Wait a minute, then try again." (429)
- 50 wrong tries on this video in 15 minutes: "This video is locked for 15 minutes after too many wrong
  passwords."
- Expired: "This link has stopped working" (410).
- Turned off or replaced: "This link was turned off" (410).
- Unknown slug: "This link doesn't work" (404).
- Still sending or being updated: "This video is almost ready" (200, refreshes itself).
- JavaScript off: player, transcript and steps still work as plain HTML; "Open text for AI" link.
  A protected video says "This video needs JavaScript to check the password."
- Download allowed: "Download" saves `{title}.mp4`; not allowed: no button, and `/download` returns
  404.

Acceptance criteria (server unit tests on `handle()` with fakes, plus one Playwright test against
`wrangler dev` when available):
- AC1 `GET /v/{slug}` for an unlocked video returns 200, `Content-Type: text/html; charset=utf-8`,
  the CSP header from contracts 12.3, and the title HTML-escaped (`<script>` in the title appears as
  `&lt;script&gt;`).
- AC2 Locked video without cookie: 200 gate page whose body does not contain the title; `/media`
  returns 401.
- AC3 Correct `key` (derived in the test with `pbkdf2Sync` from the gate page's `data-salt`): 303 to
  `/v/{slug}` with `Set-Cookie` `HttpOnly; Secure; SameSite=Lax;
  Path=/v/{slug}`; `/media` then returns 206 for a Range request.
- AC4 Wrong key: 401; the 6th attempt from the same IP in 60 s returns 429 without computing the
  verifier (spy on SHA-256) or reading D1. The server source contains no `PBKDF2`/`deriveBits` call
  (policy test).
- AC9 E2E (viewer.js against `node-host`): typing the right password posts only `key=` (request body
  inspected; no `password=`), and the gate button shows "Checking…" while deriving.
- AC5 Expired: 410 with "This link has stopped working"; revoked: 410 "This link was turned off";
  unknown: 404 "This link doesn't work"; none include the title.
- AC6 `/media` honours `Range: bytes=100-199` with 206, `Content-Range: bytes 100-199/{size}`,
  `Accept-Ranges: bytes`, `Cache-Control: private, no-store`.
- AC7 Transcript lines and step text containing `<img src=x onerror=alert(1)>` render as text.
- AC8 Viewing twice from the same IP on the same day increments `view_count` once.

Screens: viewer (12.1–12.8).

---

## S-18 Keyboard-only and screen-reader use

As a keyboard-only or screen-reader user, I want to record, edit, send and watch without a mouse, so
that Shuttle works for me as well as for anyone.

Trigger: any surface.

Happy path:
1. Alt+Shift+R starts a recording from any page (with the last settings) and stops it.
2. In the popup: Tab reaches every control; the source group uses arrows; Record has a spoken name
   "Record this tab".
3. During recording: Alt+Shift+P pauses; the pill is reachable by Tab from the page (the pill frame
   is the last focusable element in the page); the bubble moves with arrows.
4. Review: Space plays, J/L jump, Tab reaches title, Copy link, Link settings, Save file, player,
   Timeline sliders, transcript lines and step cards; Alt+↑/↓ reorders steps.
5. Changes are announced in the polite region ("Link copied", "Title saved", "Step 3 moved to
   position 2"); errors in the assertive region.
6. Viewer: all controls reachable; transcript lines are buttons; the password field is labelled; the
   error is `role="alert"`.

Edge and error states:
- Shortcut taken by another extension: options show the actual key or "Not set" and "Change
  shortcuts".
- Screen reader announcing every second: timers have `aria-live="off"`.
- Step announcements while recording: throttled to one every 2 s.

Acceptance criteria:
- AC1 axe-core (vendored in the e2e folder only) finds no serious or critical violations on popup,
  review (both tabs and the sheet open), library, setup, options, welcome and the viewer pages.
- AC2 A Playwright test completes S-02 → S-05 → S-09 → S-17 using only `keyboard.press`.
- AC3 Every `IconButton` has a non-empty accessible name equal to its tooltip.
- AC4 Focus is visible (outline width ≥ 2 px, contrast ≥ 3:1) on every focusable element (computed
  style check).
- AC5 With `prefers-reduced-motion: reduce`, no CSS animation or transition longer than 0.01 s runs
  on any page.

Screens: all.
