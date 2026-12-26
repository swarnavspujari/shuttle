# Shuttle screens

Every surface and every state, with the exact copy. Builders copy strings from this file verbatim.
Stories that exercise each screen are in [user-stories.md](user-stories.md); module ownership is in
[../contracts.md](../contracts.md).

## 0. Ground rules for every screen

### 0.1 Vocabulary (UI copy)
| Thing | Say | Never say |
|---|---|---|
| a recording | video | recording file, clip, asset, media |
| the step guide | Pattern (first mention on a surface: "Pattern: step-by-step guide") | SOP, workflow, flow, scribe |
| the share URL | link, private link | share URL, slug, permalink |
| the Cloudflare backend | your server | backend, worker, cloud, instance, API |
| the 256-bit secret | owner key | token, API key, bearer, credential |
| sending bytes | sending, sent | uploading, syncing, streaming |
| hidden values | hidden | redacted, masked, sanitized |
| revoke | turn off link | revoke, invalidate, disable |
| expiry | stops working | expires, TTL |
| processing | preparing | encoding, remuxing, transcoding, rendering |
| errors | what happened + what to do | "error", "invalid", "failed to", "oops", "something went wrong" (except the generic `E_INTERNAL` text) |

Times shown to people: `m:ss` under 1 hour, `h:mm:ss` from 1 hour (`formatDuration` in `src/lib/time.js`).
Dates: `Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'short' })` ("13 Dec"), with year only
when not this year. Sizes: `formatBytes` ("1.2 GB", one decimal from 1 GB, none below).

The banned-words table in [../design-system.md](../design-system.md) applies on top of this one (for
example "Markdown" → "text", "deploy" → never in prose). Page content quoted in a Pattern ("Create
bucket") is the recorded site's words, not ours, and is exempt.

### 0.2 Components (by design-system name)
This file uses short names; they map 1:1 to the Notions components in `docs/design-system.md`
(classes `n-*` in `src/ui/base.css` and `src/ui/shuttle.css`):

| Name here | Notions component |
|---|---|
| `Button`, `IconButton`, `Kbd` | button, icon button, keycap |
| `Toggle` | switch |
| `Segmented` | segmented control |
| `Field` | text input / text area (with label, hint, error) |
| `Select`, `Card`, `Notice`, `Toast`, `Tooltip`, `Badge`, `Progress`, `EmptyState`, `Dialog`, `Sheet`, `Tabs` | same names |
| `DevicePill` | pill + switch + select composition |
| `Meter` | progress (determinate, labelled "Microphone level"); a dedicated meter style is requested from the design system |
| `Menu` | not in Notions yet: popover surface (`shadow-2`) with list rows; requested from the design system |
| `Timeline` | timeline with trim handles and playhead (shuttle.css) |
| `StepCard` | step card (shuttle.css) |
| pill (screens.md 4) | recording bar (shuttle.css) |
| bubble (screens.md 5) | camera bubble (shuttle.css) |
| countdown (screens.md 2) | countdown (shuttle.css) |
| Record button | Record button (shuttle.css, `rec-strong`) |
| transcript line | transcript line (shuttle.css) |
| `Thumb` | card media area with fixed aspect ratio |
| `VisuallyHidden`, `LiveRegion` | utilities in base.css |

Behaviour notes: `Appbar` is the page header row (title + actions); `Button` variants `primary`,
`secondary`, `quiet`, `danger` and sizes `sm`, `md`, `lg`; `IconButton` always has `aria-label` and a
`Tooltip`; `Segmented` is a radio group; `Toggle` has `role="switch"`; `Notice` tones `info`, `warn`,
`error` (Notions `danger`), `success`, optional action; `Toast` is `role="status"`; `Sheet` and
`Dialog` are `role="dialog"`; `Menu` is `role="menu"`; one polite and one assertive `LiveRegion` per
document.

### 0.3 Icons (names)
Drawn on the Notions 24 grid (design-system.md "Icons"), used at 20 px by default through
`.n-icon .n-i-<name>` masks; the source files are `icons/<name>.svg`. These names are fixed; the
design-system agent draws any that are missing.

`record.svg` `stop.svg` `pause.svg` `play.svg` `restart.svg` `trash.svg` `mic.svg` `mic-off.svg`
`camera.svg` `camera-off.svg` `source-tab.svg` `source-screen.svg` `source-camera.svg` `steps.svg`
`link.svg` `copy.svg` `check.svg` `lock.svg` `clock.svg` `download.svg` `settings.svg` `server.svg`
`library.svg` `search.svg` `edit.svg` `scissors.svg` `undo.svg` `redo.svg` `blur.svg` `eye-off.svg`
`eye.svg` `grip.svg` `close.svg` `chevron-down.svg` `arrow-up.svg` `arrow-down.svg` `more.svg` `warning.svg`
`info.svg` `error.svg` `external.svg` `ai.svg` (a speech bubble with a cursor; no sparkles)
`captions.svg` `cloud-off.svg` `key.svg` `shield.svg` `resize.svg` `keyboard.svg`
`file.svg` `folder.svg` `video.svg` `video-off.svg` `pin.svg` `print.svg` `check-steps.svg` `file-code.svg` `note.svg` `flag.svg` `logo.svg` (Shuttle mark) `logo-mono.svg`.

### 0.4 Global behaviour
- Focus ring: the design-system `:focus-visible` ring on every interactive element, never removed.
- Reduced motion: when `prefers-reduced-motion: reduce`, the countdown shows numbers without scaling,
  meters update without easing, toasts and sheets appear without sliding.
- Every icon-only control has an `aria-label` equal to its `Tooltip` text.
- Each extension page has one `LiveRegion` polite (`aria-live="polite"`) and one assertive
  (`aria-live="assertive"`), owned by `src/ui/live.js` (B4 writes it; everyone imports it).
- Hit targets at least 24 x 24 CSS px (WCAG 2.5.8); primary actions 40 px tall.
- Copy never ends a button label with a period; notices and hints are full sentences.

---

## 1. Popup (`src/popup/popup.html`, 360 px wide, height fits content, max 600 px)

### 1.1 Ready, source "This tab" (default state)

```
┌────────────────────────────────────────────┐ 360
│ [logo] Shuttle                [lib] [gear] │ Appbar 48
├────────────────────────────────────────────┤
│ ┌This tab─┬Screen or window┬Camera only─┐ │ Segmented 36
│ └─────────┴────────────────┴────────────┘ │
│ ┌────────────────────────────────────────┐ │
│ │  (screenshot of current tab, 16:9)     │ │ Preview 328x184
│ │                               ( o )    │ │ camera circle 56px bottom-left
│ └────────────────────────────────────────┘ │
│  Northwind Admin – Payments                │ caption, 1 line, ellipsis
│ [cam] FaceTime HD Camera ▾        [ on  ]  │ DevicePill
│ [mic] MacBook Pro Microphone ▾    [ on  ]  │ DevicePill
│       ▮▮▮▮▮▯▯▯▯▯▯▯                          │ Meter
│ [steps] Capture steps             [ off ]  │ Toggle row
│       Also make a Pattern: step-by-step    │ hint
│       guide of every click.                │
│ ┌────────────────────────────────────────┐ │
│ │     (●)  Record          Alt+Shift+R   │ │ Button primary lg 48
│ └────────────────────────────────────────┘ │
│          Capture steps only                │ Button quiet sm
├────────────────────────────────────────────┤
│ [server] Links go to shuttle.acme.workers.dev │ footer caption
└────────────────────────────────────────────┘
```

Components and copy:
- `Appbar`: `logo.svg` + "Shuttle". Right: `IconButton` `library.svg` "Library"; `IconButton`
  `settings.svg` "Settings" (opens options page).
- `Segmented` (label, visually hidden: "What to record"): "This tab" (`source-tab.svg`),
  "Screen or window" (`source-screen.svg`), "Camera only" (`source-camera.svg`). Remembers the last
  choice (`settings.source`).
- Preview: `Thumb` showing `chrome.tabs.captureVisibleTab` of the active tab (JPEG, quality 60) with
  the camera circle drawn over it in the bubble's saved corner when the camera is on. `alt`:
  "Preview of this tab". Caption: the tab title, one line, ellipsis.
- Camera `DevicePill`: `camera.svg`, device label from `enumerateDevices`, a `Select` opens on the
  chevron (`chevron-down.svg`, aria "Choose camera"), `Toggle` aria "Camera". Off: icon
  `camera-off.svg`, label "Camera off".
- Mic `DevicePill`: `mic.svg`, device label, `Select` aria "Choose microphone", `Toggle` aria
  "Microphone". Off: `mic-off.svg`, label "Microphone off". `Meter` under it, aria
  `role="meter"` "Microphone level", updated 20 times a second from an `AnalyserNode`.
  - Silence hint: when the mic is on and the level stays under -50 dBFS for 3 s, a hint replaces the
    meter caption: "We can't hear you. Check your microphone." (`warning.svg`, `warn` tone). It clears
    on sound.
- Capture steps `Toggle` (`steps.svg`), label "Capture steps", hint "Also make a Pattern:
  step-by-step guide of every click." The toggle itself asks for nothing; the one-time all-pages ask
  happens at Record (1.8).
- Where it goes (only with a server set up; also in the "Steps only" view): `Segmented` "Where it goes"
  with "Send to my server" (default) and "Keep on this computer", remembered (`settings.keepHere`).
  It is in the footer, so it never scrolls away. Under it, with the first one, "Links go to {host}";
  with the second one, "No link, transcript or narrated steps (steps only: "narration"): your server
  makes those. If you remove Shuttle the recording goes too: Save file keeps a copy.", no server notices, and "Narrate" is off.
- All-pages line (tab mode, camera or Capture steps on, `<all_urls>` not granted, ask already shown):
  caption under the toggles, `info.svg`: "Your camera and controls stay on this site only." with
  `Button link` "Keep them on every page" (calls `chrome.permissions.request` from this click).
- Record `Button primary lg`: `record.svg` + "Record" + `Kbd` "Alt+Shift+R" (shows the real shortcut
  from `chrome.commands.getAll()`; hidden when no shortcut is set).
- "Capture steps only" `Button quiet sm` (`steps.svg`): starts a steps-only session (section 4.6) without the microphone: only the Steps only view's Narrate switch narrates.
- Footer: connected: `server.svg` "Links go to {host}". Not connected: "Saving to this computer
  only." + link button "Set up your server" (opens `src/setup/setup.html`).

- Kind `Segmented` (label "What to capture", above the source segmented): "Video" and "Steps only"
  (`steps.svg`). Remembers the last kind used (`settings.lastKind`, first run Video). With "Steps
  only" the popup shows no source, preview, camera or Capture steps toggle: a line "Captures every
  click as a step-by-step guide. No video is saved.", a mic row named "Narrate" (aria "Narrate",
  off label "Narrate") with the hint "Narrate (audio is used for the transcript only)", the primary
  button "Capture steps" (or "Capture steps and narrate") and a quiet "Record video instead". Without
  a server the Narrate row is off and says it needs one. Both kinds start with one click.
- One-time hint, a caption line under the bar: "Steps + narration use
  about a tenth of the storage of a video" with a close button. Gone for good after closing it or the first steps capture
  (`settings.stepsHintSeen`).

Focus order: Library, Settings, kind segmented, source segmented (one tab stop, arrows move), camera
select, camera toggle, mic select, mic toggle, Capture steps toggle, Record, Capture steps only,
footer link.
Initial focus: Record.

Keyboard: Enter on Record starts. Arrow keys inside `Segmented`. Alt+Shift+R anywhere in the popup
starts too (handled by the command, the popup closes).

Screen reader: on open, the polite region says nothing (no noise). Record's accessible name is
"Record this tab" / "Record screen or window" / "Record camera only", so the source is spoken.

### 1.2 Source "Screen or window"
Same layout. Preview: a static illustration (`source-screen.svg` at 64 px on the surface color) and
caption "You'll pick a screen or window next." When the camera is on, a second caption line:
"Your camera is added to the video. You can pick its corner next."
With Capture steps on, the steps hint becomes "Also make a Pattern: step-by-step guide of every click.
Steps are captured in Chrome tabs only."
Record's accessible name: "Record screen or window". Record opens the control window, which shows
Chrome's screen picker at once (section 3.1).

### 1.3 Source "Camera only"
Preview shows the live camera (`<video muted playsinline>`, mirrored), `alt` equivalent
`aria-label="Camera preview"`. The camera toggle is forced on and disabled with hint "Camera only
needs the camera." Capture steps toggle is hidden. "Capture steps only" is hidden.

### 1.4 Setup state: no microphone or camera permission yet
Shown when `navigator.permissions.query({ name: 'microphone' })` is `prompt`.

```
┌────────────────────────────────────────────┐
│ [logo] Shuttle                [lib] [gear] │
├────────────────────────────────────────────┤
│ ┌ Notice info ───────────────────────────┐ │
│ │ (i) Let Shuttle use your microphone    │ │
│ │     and camera. Chrome will ask once.  │ │
│ │                     [ Allow ]          │ │
│ └────────────────────────────────────────┘ │
│ (segmented, preview, pills disabled)       │
│ [ Record without sound ]   (secondary)     │
```
- `Notice info`, title "Let Shuttle use your microphone and camera. Chrome will ask once.",
  action `Button primary sm` "Allow" → opens `src/welcome/welcome.html#devices` in a new tab (popups
  cannot keep a permission prompt open).
- The Record button becomes `secondary` with label "Record without sound" (mic and camera off).
- The camera and microphone rows are off here, and the notice is tall, so the Capture steps row goes
  first in the card (the one switch that works stays in view without scrolling at the popup's
  tallest size, 600 px; also at 560 px). The same holds for the blocked state below.
- If the state is `denied`: `Notice warn` "The microphone is blocked for Shuttle." action "How to
  fix" → `welcome.html#blocked`. Record button: "Record without sound".

### 1.5 Restricted page
When the active tab URL is restricted (`isRestrictedUrl` in `src/lib/urls.js`: `chrome:`, `edge:`,
`about:`, `chrome-extension:`, `view-source:`, `devtools:`, the Chrome Web Store hosts, `file:` when
file access is off):
- "This tab" segment is `aria-disabled="true"`, and the popup preselects "Screen or window".
- `Notice info` above the segmented control: "Chrome doesn't let extensions record this page. Pick
  Screen or window, or go to another tab."
- Capture steps toggle is still available (steps start on the next normal page).

### 1.6 Recording in progress

```
┌────────────────────────────────────────────┐
│ [logo] Shuttle                [lib] [gear] │
├────────────────────────────────────────────┤
│  (●) Recording            02:14            │ red dot + timer, large
│      This tab · Northwind Admin            │
│      6 steps                               │ only when capturing steps
│ ┌──────────────┐ ┌───────────────────────┐ │
│ │ (❚❚) Pause   │ │  (■) Stop   Alt+Shift+R│ │
│ └──────────────┘ └───────────────────────┘ │
│  Go to the recording tab                   │ Button quiet
│ [cloud-off] Saving on this computer. ...   │ only when offline
└────────────────────────────────────────────┘
```
- Timer is `role="timer"` with `aria-live="off"` (no announcements every second); its accessible
  name is "Recording time".
- Paused: dot becomes `pause.svg`, heading "Paused", Pause button becomes "Resume" (`play.svg`).
- Stop is `Button primary` (initial focus). Pause is `Button secondary`.
- "Go to the recording tab" focuses the recorded tab (tab mode) or the recorder window (screen and
  camera modes).
- Opening the popup during a tab-mode recording re-injects the pill and bubble when they are missing
  (the popup open grants `activeTab` for the current tab if it is the recorded tab). When they were
  missing and all-pages access is off, a `Notice info` says "Your camera and controls weren't on this
  page, because Shuttle can only work on sites you allow. They're back now." with action "Keep them
  on every page" (`chrome.permissions.request`).
- Offline line: `cloud-off.svg` "Saving on this computer. We'll send it when your server is back."
- Steps-only session: heading "Capturing steps", no timer, line "6 steps", buttons "Pause" and
  "Finish" (`check.svg`, primary).

### 1.7 Notices that can stack above the source picker (max two, most severe first)
| Condition | Tone | Text | Action |
|---|---|---|---|
| A recording was cut short (crash) | warn | "A recording was cut short on {date} at {time} ({duration}). It's saved." | "Open" (review page), "Delete" (`Dialog`, see 8.3) |
| Server unreachable (last check failed) | info | "Can't reach your server. You can still record; we'll send it later." | none |
| Owner key rejected (401) | error | "Your server didn't accept the owner key." | "Fix it" → setup page |
| Server at or above 90% of its cap | warn | "Your server is almost full: {used} of {cap} used." | "Open library" |
| Server full | error | "Your server is full ({used} of {cap}). New videos stay on this computer until you free up space." | "Open library" |
| Local disk under 2 GB free | warn | "This computer has {free} free. Long videos may stop early." | none |
| Server too old or too new (`apiVersion` mismatch) | warn | "Your server needs an update to work with this version of Shuttle." | "How to update" → setup page `#update` |
### 1.8 One-time ask: keep camera and controls on every page
Shown instead of starting, once, at the first Record (or "Capture steps only") in "This tab" mode when
the camera or Capture steps is on and Shuttle may not yet work on all sites (contracts 3.6).
```
┌────────────────────────────────────────────┐
│ [logo] Shuttle                [lib] [gear] │
├────────────────────────────────────────────┤
│  Keep your camera and controls with you    │ subtitle
│  When you move to another site while       │
│  recording, Shuttle can keep your camera,  │
│  controls and step capture with you.       │
│  Chrome will ask to let Shuttle read and   │
│  change sites. Shuttle only uses this      │
│  while you record.                         │
│ ┌────────────────────────────────────────┐ │
│ │ Allow and record                       │ │ Button primary lg
│ └────────────────────────────────────────┘ │
│        Record without it                   │ Button quiet
└────────────────────────────────────────────┘
```
- Heading `h2` "Keep your camera and controls with you"; body (verbatim): "When you move to another
  site while recording, Shuttle can keep your camera, controls and step capture with you. Chrome will
  ask to let Shuttle read and change sites. Shuttle only uses this while you record."
- "Allow and record" (initial focus) calls `chrome.permissions.request({ origins: ['<all_urls>'] })`
  from the click, then starts recording whatever the answer. "Record without it" starts at once.
- Either choice sets `allSitesAsked`; the panel never shows again. Later changes: the popup line in
  1.1 or Options "Keep camera and controls on every page".
- Screen reader: focus moves to the heading region on show; the polite region says "Shuttle asks one
  question before recording".

---

## 2. Countdown (tab mode: `src/page/frames/countdown.html` in the page; screen and camera modes: inside the control window)

```
┌──────────────────────── tab (dimmed 40%) ────────────────────────┐
│                                                                  │
│                         ┌──────────┐                             │
│                         │    3     │  96px numeral in a 160px     │
│                         └──────────┘  circle                     │
│                   Recording starts in 3                          │
│                [ Start now  Enter ] [ Cancel  Esc ]              │
│                 [ ] Skip the countdown next time                 │
└──────────────────────────────────────────────────────────────────┘
```
- Full-viewport overlay iframe, background scrim at 40% black, numeral 3 → 2 → 1, one per second.
- `LiveRegion` assertive in the frame announces "Recording starts in 3", then "2", "1".
- The countdown adds seconds between the click and the recording, so it can be skipped: `Button
  primary` "Start now" with `Kbd` "Enter" (initial focus), Enter anywhere (except on Cancel) and a
  click on the number or the empty part all start the recording at once (same path as after "1").
- `Checkbox` "Skip the countdown next time" (not checked): switching it saves `countdown: false`
  (Options, "Count down before recording": "Off") and switching it off saves `true`. It does not
  start the recording. Polite region: "No countdown next time" / "Countdown next time".
- `Button secondary` "Cancel" with `Kbd` "Esc". Esc or click cancels and returns to idle with no
  video created (the server video created at start is deleted).
- On 1 → removed from the DOM, then the frame sends `off/countdown-done` after two animation frames,
  so the overlay is never in the video.
- Options can turn the countdown off ("Count down before recording": "3 seconds" / "Off").

---

## 3. Control window (screen and camera-only modes, `src/recorder/recorder.html`)

A small Chrome popup window opened by the service worker when Record is pressed with "Screen or
window" or "Camera only". It holds the live camera preview, the bubble corner and size, the countdown
and the controls. No Picture-in-Picture window is used: in screen mode the offscreen document draws
the camera into the video itself (contracts 4.1), so the bubble shows in the video whatever is shared.

### 3.1 Screen mode: choosing what to share (same click count as tab mode)
```
┌ Shuttle – Ready to record ──────────────────────┐ 400x420
│ ┌ Chrome's "Choose what to share" dialog opens ─┐ │ (Chrome UI, on top, at once)
│ └───────────────────────────────────────────────┘ │
│  Where your camera goes                          │
│  ┌──────────── mini screen 16:9 ─────────────┐   │
│  │ (o)                                        │   │ live camera circle in the chosen corner
│  └────────────────────────────────────────────┘   │
│  Corner ( Top left | Top right | Bottom left | Bottom right ) │ Segmented
│  Size   ( S | M | L )                            │ Segmented
│  [ Cancel ]                                      │ Button quiet
└──────────────────────────────────────────────────┘
```
- Window: `chrome.windows.create({ type: 'popup', width: 400, height: 420 })`, title "Shuttle – Ready
  to record". On load it calls `chrome.desktopCapture.chooseDesktopMedia(['screen', 'window', 'tab',
  'audio'])` at once, so Popup Record → Chrome's picker → Share is the whole flow (no extra Shuttle
  click). Chrome's picker shows on top of this window.
- While the picker is open, the window behind it shows the camera layout (only when the camera is
  on): heading "Where your camera goes", a 16:9 mini screen (`Thumb`, `aria-hidden`) with the live
  camera circle (`<video muted>` mirrored) in the chosen corner, `Segmented` "Corner": "Top left",
  "Top right", "Bottom left" (default), "Bottom right"; `Segmented` "Size": "S", "M" (default), "L"
  (accessible names "Small", "Medium", "Large"). Changes save to `settings.screenBubble` at once.
  Camera off: the area says "Camera off. Your screen and voice are recorded."
- Picker cancelled: `Notice info` "Nothing was shared." with `Button primary` "Choose again"
  (`source-screen.svg`, initial focus; calls the picker again) and `Button quiet` "Cancel" (closes the
  window, nothing is kept).
- After a source is chosen: the window shrinks to the recording layout (3.3) and the countdown runs
  in it (section 2 visuals at 64 px, same copy and keys).
- Shared a single window or tab: no warning needed; the camera is drawn into the video.

### 3.2 Camera-only mode
```
┌ Shuttle – Camera ──────────────────────────────┐ 720x520
│ ┌────────────────────────────────────────────┐ │
│ │           live camera, 16:9, mirrored       │ │
│ │                    3                        │ │ countdown over preview
│ └────────────────────────────────────────────┘ │
│ (●) 00:42   [❚❚] [restart] [trash] [mic] [■ Stop] │ control row
└────────────────────────────────────────────────┘
```
- Opens at 720 x 520, preview shows live camera; recording starts after the countdown; controls are
  the same set as the pill (section 4) in a row under the preview. The window stays visible.
- Closing the window stops the recording (same as Stop).

### 3.3 Screen mode while recording
```
┌ Shuttle – Recording ─────────────────────────────┐ 400x244 (400x200 without the camera)
│ (●) 02:14   [❚❚] [⟲] [🗑] [mic] [cam]   [■ Stop]   │ control row (pill set, section 4.1)
│ Camera                                             │ moves/resizes the bubble in the video live
│ ( Top left | Top right | Bottom left | Bottom right )│
│ ( Small | Medium | Large )                         │
│ This window shows in the video if it is on the     │ caption
│ screen you share. Minimize it; stop with           │
│ Alt+Shift+R or the Shuttle icon.                   │
└────────────────────────────────────────────────────┘
```
- Title "Shuttle – Recording". Same controls and confirms as the pill (4.1, 4.3, 4.4, 4.5); the
  camera button ("Hide camera" / "Show camera") removes or restores the bubble in the video.
- Corner and size `Segmented` controls (labels in words: "Top left", "Top right", "Bottom left",
  "Bottom right" and "Small", "Medium", "Large"; the visible word is the accessible name) send
  `off/bubble-layout`; the change is in the video within one frame. Polite region: "Camera moved to bottom right".
- Caption (verbatim): "This window shows in the video if it is on the screen you share. Minimize it;
  stop with Alt+Shift+R or the Shuttle icon."
- Minimizing does not stop recording. Closing the window asks nothing and stops (same as Stop).
- Keyboard: Tab through the row; Space/Enter activate; arrows inside each `Segmented`; Esc closes an
  open confirm.
## 4. Floating control pill (tab mode: `src/page/frames/pill.html`)

Injected by `src/page/host.js` into a closed shadow root as an extension iframe, bottom-left, 16 px
from the edges, `z-index` max. Width fits content, height 48.

### 4.1 Expanded
```
┌────────────────────────────────────────────────────────────┐
│ ⠿ (●) 02:14 │ [❚❚] [⟲] [🗑] │ [mic] [cam] │ 6 steps │ [■ Stop] │
└────────────────────────────────────────────────────────────┘
```
| Control | Icon | aria-label / tooltip | Action |
|---|---|---|---|
| Drag handle | `grip.svg` | "Move controls" | drag; arrow keys move 16 px (Shift 64 px) |
| Timer | red dot | "Recording time" (`role="timer"`) | none |
| Pause / Resume | `pause.svg` / `play.svg` | "Pause (Alt+Shift+P)" / "Resume (Alt+Shift+P)" | toggles |
| Restart | `restart.svg` | "Start over" | inline confirm 4.3 |
| Delete | `trash.svg` | "Delete recording" | inline confirm 4.3 |
| Mic | `mic.svg` / `mic-off.svg` | "Mute microphone" / "Unmute microphone" | toggles mute (`aria-pressed`) |
| Camera | `camera.svg` / `camera-off.svg` | "Hide camera" / "Show camera" | hides/shows bubble (the camera track keeps running so it comes back at once) |
| Steps counter | `steps.svg` | text "6 steps" | only when capturing steps |
| Offline | `cloud-off.svg` | "Saving on this computer. We'll send it when your server is back." | only when offline |
| Stop | `stop.svg` + "Stop" | "Stop recording (Alt+Shift+R)" | stops |

### 4.2 Collapsed (auto)
After 3 s without the pointer over it (and no focus inside), the pill shrinks to a 40 px dot with the
timer ("02:14") to keep it small in the video. Hover or focus expands it. Options: "Shrink the
controls while recording" (default on). Never collapses while a confirm is open.

### 4.3 Inline confirms (replace the button row, no modal)
- Start over: "Start over? This deletes what you've recorded." `Button danger sm` "Start over",
  `Button secondary sm` "Keep recording" (initial focus). Recording keeps running while the confirm
  is shown.
- Delete: "Delete this recording?" `Button danger sm` "Delete", `Button secondary sm` "Keep
  recording" (initial focus).
- Esc = keep recording.

### 4.4 Paused
Dot turns to `pause.svg` in the warning color, timer blinks off/on every 1 s (static under reduced
motion), text "Paused" appended for screen readers. LiveRegion polite: "Paused" / "Recording again".

### 4.5 Last five minutes
At 1:55:00, the timer turns warning-colored and the polite region says "5 minutes left. The video
stops at 2 hours." At 2:00:00 the recording stops (reason `limit`).

### 4.6 Steps-only variant
```
┌───────────────────────────────────────────┐
│ ⠿ [steps] Capturing steps · 4 │ [❚❚] │ [✓ Finish] │
└───────────────────────────────────────────┘
```
"Pause" stops capturing clicks (label "Pause capturing", resumed with "Resume capturing"); "Finish"
(`check.svg`, primary) ends the session and opens the review page. No timer, no mic, no camera.

### 4.7 Step-captured feedback (decision)
Nothing flashes in the page. When a step is captured:
1. The steps counter in the pill changes ("6 steps" → "7 steps") with no animation.
2. The toolbar badge shows the step count (blue badge, e.g. "7"); while recording a video without
   steps the badge is "REC" (red).
3. The polite LiveRegion in the pill frame says "Step 7: Click 'Create bucket'", throttled to one
   announcement per 2 s (later ones in the window are dropped, the count still updates).

Why: tab capture records everything drawn in the page, so a flash, ring or toast would end up in the
video and in every step screenshot. The toolbar badge is outside the tab (never in a tab-mode video),
and the counter is already on screen. The highlight ring people expect appears only in the step
screenshot, drawn later by the offscreen document. In screen mode the badge is visible in the video
but it is only a number in the toolbar.

---

## 5. Camera bubble (tab mode: `src/page/frames/bubble.html`; screen mode: drawn into the video, see 3.1 and 3.3)

```
     ╭──────────╮
    │  (camera)  │   circle; sizes S 120, M 180 (default), L 260 px
     ╰──────────╯
       [⤡] [⨯]       hover/focus controls under the circle: Resize, Hide
```
- Extension iframe inside the closed shadow root, `border-radius: 50%`, mirrored video,
  `object-fit: cover`. Default position bottom-left above the pill; position and size remembered per
  user (`settings.bubble`).
- Move: drag anywhere on the circle (the host script owns dragging on a transparent frame around
  the iframe, so drags work even when the page steals pointer events). Keyboard: the bubble frame is
  focusable (`tabindex=0`, `role="group"`, aria-label "Camera bubble. Arrow keys move it, plus and
  minus resize it, H hides it."). Arrows move 16 px, Shift+arrows 64 px.
- Resize: `IconButton` `resize.svg` "Change size" cycles S → M → L; keys `+` / `-`.
- Hide: `IconButton` `close.svg` "Hide camera" (also `H`); the pill camera button shows it again.
- Camera blocked or lost: the circle shows `camera-off.svg` and the tooltip "Camera not available."
  for 3 s, then hides itself; the pill camera button shows `camera-off.svg` with "Camera not
  available".
- Stays inside the viewport on resize of the window (clamped).

---

## 6. Review page (`src/review/review.html?id={videoId}`)

Opens in a new active tab at Stop (or from the library). Width-responsive: two columns at >= 1100 px,
one column below.

### 6.1 Layout (video with steps, server connected)
```
┌ Appbar ─────────────────────────────────────────────────────────────────────────────┐
│ [logo] ‹ Library   [ Create an R2 bucket            ✎ ]   [Copy link] [Link settings] [Save file ▾] │
│                    Private link · Anyone with the link can watch · Sent ✓           │
├─────────────────────────────────────────────────┬───────────────────────────────────┤
│ ┌─────────────────────────────────────────────┐ │ [ Transcript ] [ Steps 6 ]        │
│ │                                             │ │ ┌───────────────────────────────┐ │
│ │               player 16:9                   │ │ │ [search] Search transcript    │ │
│ │                                             │ │ └───────────────────────────────┘ │
│ └─────────────────────────────────────────────┘ │ 0:00  So today I'm going to show… │
│ ▶ 0:42 / 2:57        1x  [cc]  [⛶]              │ 0:07  First, open the R2 page…    │
│ ┌ Timeline ───────────────────────────────────┐ │ 0:15  …                           │
│ │▐▓▓▓▓▓▓░░░░░▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▌   │ │                                   │
│ │ ↑start   [cut]              playhead   end↑ │ │                                   │
│ └─────────────────────────────────────────────┘ │                                   │
│ [✂ Cut a part] [↶ Undo] [↷ Redo]   3:04 → 2:57  │ [Copy]                            │
│ Changes saved. The link shows the trimmed video.│                                   │
└─────────────────────────────────────────────────┴───────────────────────────────────┘
```

Appbar:
- `Button quiet` "‹ Library" (`chevron-down.svg` rotated, aria "Back to library").
- Title `Field` (no visible label; aria-label "Video title"; placeholder "Name this video"; max 120
  characters). `edit.svg` shows on hover. Saves on blur and on Enter (Esc reverts). Auto title:
  tab mode "{page title}", screen mode "Screen video {date}", camera mode "Camera video {date}",
  steps-only "Steps on {host} {date}". After a save the polite region says "Title saved".
- `Button primary` "Copy link" (`link.svg`). After click: label "Copied" with `check.svg` for 2 s;
  polite region "Link copied".
- `Button primary` "Send link" (`send.svg`), in place of "Copy link", when a server is connected and
  the video has no link and is not being sent (it was recorded before the server was connected, or
  a send was cancelled). It sends the video (6.8).
- `Button secondary` "Cancel" (`close.svg`, aria-label "Cancel sending", tooltip "Stop sending. The
  video stays on this computer.") in place of "Copy link" while such a send runs or waits (6.8).
- `Button secondary` "Link settings" (`settings.svg`) opens the Send link sheet (6.6).
- `Button secondary` "Save file" (`download.svg`) with `Menu` (`chevron-down.svg`): "Video (.mp4)"
  (or ".webm"), "Pattern (folder)" (only when there are steps), "Captions (.vtt)" (only when a
  transcript exists). Toasts: "Saved to Downloads/Shuttle", "Pattern saved to Downloads/Shuttle/{title}";
  interrupted download: "The file didn't finish saving. Try again." with action "Try again". While
  `final.*` is still being prepared, the video item is disabled with tooltip "Preparing your video…".
- Status line (caption under the title), parts joined with " · ":
  - privacy: "Private link" | "Password" (`lock.svg`) | "Link off" (error tone)
  - who: "Anyone with the link can watch" | "People with the password can watch"
  - expiry: "Stops working {date}" | nothing
  - sending: "Sending to your server… {pct}%" ("Sending to your server…" before the first byte) |
    "Sent" (`check.svg`) | "Not sent" (a server is connected but the video has no link) |
    "Waiting for your server…" (`cloud-off.svg`; always with a `Notice` that says what to do,
    6.8). The post-Stop re-send that fixes seeking is silent: once the live copy is
    complete the line says "Sent" and stays so (contracts 9.3). "Preparing your video…" appears only
    while a trim is being applied (6.3).

On first open after Stop (and only then), when the link exists and `settings.copyLinkOnStop` is on,
the page writes the link to the clipboard and shows `Toast` "Link copied. Paste it anywhere."
(`check.svg`, 4 s). If the write fails (no focus), the toast is "Your link is ready." with a "Copy
link" action.

### 6.2 Player
- `<video>` with native controls off; Shuttle controls row: Play/Pause `IconButton` (`play.svg` /
  `pause.svg`, "Play" / "Pause"), time "0:42 / 2:57" (edited duration), speed `Select` ("0.5x",
  "1x", "1.25x", "1.5x", "2x"), captions `IconButton` `captions.svg` "Captions" (`aria-pressed`, only
  with a transcript), fullscreen `IconButton` "Full screen".
- Plays the local original from OPFS through an object URL and skips cut ranges (edit list), so
  edits preview instantly.
- Keyboard (when focus is not in a text field): Space or K play/pause; J / L back/forward 5 s; ← / →
  back/forward 1 s; , / . frame step when paused; C captions; F full screen.

### 6.3 Trim timeline (`Timeline`)
- Full-width strip 56 px tall showing a waveform (from the audio, computed once in the offscreen
  document and cached) and thumbnails every 10% (poster frames).
- Start handle and end handle (`role="slider"`, aria-labels "Start of video" and "End of video",
  `aria-valuetext` "0:03"). Arrow keys move 0.1 s, Shift+arrow 1 s, Home/End to the limits.
- Playhead (`role="slider"`, "Playhead"). Click on the strip seeks.
- Cut a part: `Button secondary` "Cut a part" (`scissors.svg`) places a 3 s selection centered on
  the playhead with two handles ("Cut starts", "Cut ends") and a floating bar "Cut 0:03" `Button
  danger sm` "Cut" and `IconButton` `close.svg` "Cancel". Keyboard: I sets the cut start, O sets
  the cut end at the playhead, X or Delete cuts the selection.
- Cut parts render as hatched gaps with a small `IconButton` `undo.svg` "Bring back this part".
- `Button quiet` "Undo" (`undo.svg`, Ctrl+Z) and "Redo" (`redo.svg`, Ctrl+Shift+Z / Ctrl+Y); stack of
  50; disabled states announced via `aria-disabled`.
- Length readout: "3:04 → 2:57" (`aria-label` "Length 3 minutes 4 seconds, now 2 minutes 57
  seconds"); "3:04" alone with no edits.
- `Menu` under `more.svg` "More trim options": "Undo all changes".
- Save status line (polite region announces changes):
  - no server: "Changes are saved on this computer."
  - with server, 2 s after the last edit: "Saving your changes…" then "Changes saved. The link shows
    the trimmed video." While saving a cut, viewers see "This video is being updated" (viewer 11.6).
  - failure: `Notice error` "Couldn't prepare the trimmed video. Your original is safe." action "Try
    again".

### 6.4 Transcript tab
States:
| State | Content |
|---|---|
| No server | `EmptyState` `captions.svg` "Transcripts need your server." `Button secondary` "Set up your server". |
| Server connected, video not sent yet (6.8) | `EmptyState` `captions.svg` "Send the link to get a transcript." |
| Recording had no mic and no tab audio | `EmptyState` "This video has no sound, so there's no transcript." |
| Writing | `Progress` "Writing the transcript… {done} of {total} parts" (lines appear as parts arrive). |
| Daily limit | `Notice warn` "Your server reached today's free transcript limit. The rest will be done after {localTime}." (00:00 UTC in local time) |
| Part failed | `Notice error` "Part of the transcript couldn't be written." action "Try again". |
| No speech | `EmptyState` "No speech found in this video." |
| Done | Search `Field` (`search.svg`, placeholder "Search transcript", `/` focuses it), list, `Button secondary` "Copy" (`copy.svg`). |

Done list: each line is a `button` (role button, not a link) "0:07  First, open the R2 page…";
activating seeks the player and keeps focus on the line. The active line (current time) has
`aria-current="true"` and scrolls into view unless the user scrolled within the last 5 s.
Search highlights matches with `<mark>`, shows "3 of 12" and `IconButton`s `arrow-up.svg` "Previous
match" / `arrow-down.svg` "Next match" (Enter / Shift+Enter). No results: "No matches for
"{query}"." Copy puts plain text with times ("[0:07] First, open…") on the clipboard; toast
"Transcript copied".

Lines inside cut parts are hidden; times are shown in edited time.

### 6.5 Steps tab (Pattern editor)
```
│ [ Transcript ] [ Steps 6 ]                                    │
│ Pattern: step-by-step guide · 6 steps · starts at dash.cloudflare.com │
│ [ai Copy for AI]  [folder Save Pattern]                        │
│ ┌ StepCard ──────────────────────────────────────────────────┐ │
│ │ 1 ⠿ [thumb 120x68]  Click the "R2 Object Storage" link.     │ │
│ │       dash.cloudflare.com/…/home   0:04   [⋯]               │ │
│ └────────────────────────────────────────────────────────────┘ │
│ ┌ StepCard (expanded) ───────────────────────────────────────┐ │
│ │ 3 ⠿  Type "team-videos" in the "Bucket name" field.         │ │
│ │  [ screenshot 100% width, target ringed, hidden areas blurred ] │
│ │  Instruction [ Type "team-videos" in the "Bucket name" ...]  │ │
│ │  Page  dash.cloudflare.com/…/r2/new                          │ │
│ │  What was clicked  the "Bucket name" field                   │ │
│ │  [↑ Move up] [↓ Move down] [blur Hide more] [trash Delete]   │ │
│ └────────────────────────────────────────────────────────────┘ │
```
- At the top (`src/review/details.js`): `SegmentedControl` "This recording is a" with "Guide" (default) and
  "Bug report" (radio group, arrows move and choose). Then, for a bug report, two text areas "What I
  expected" and "What happened instead" (≤ 1000 characters, counter from 900, the private-text warning of
  a note). Then "Goal". Then, for a guide with steps, "Done when" (≤ 300): the automatic text, following
  the steps, until the author types; an edited one shows "Use automatic text", and emptying the field does
  the same. Saved on blur and after a pause; Escape puts the saved text back. A bug report has no "Done
  when". Back on "Guide" the two texts are hidden but kept, and nothing of them is published.
- Header line: "Pattern: step-by-step guide · {n} steps · starts at {host}" ("Bug report · {n} steps · …").
- `Button primary` "Copy for AI" (`ai.svg`): copies the AI text (pattern-format.md section 4) plus the
  transcript when present. Toast "Copied for AI: 6 steps and the transcript. Paste it into your AI."
- `Button secondary` "Save Pattern" (`folder.svg`): downloads `Shuttle/{title}/pattern.md`,
  `pattern.json`, `steps/*.webp`. Toast "Pattern saved to Downloads/Shuttle/{title}".
- `StepCard` list is a `role="list"`; each card `role="listitem"` with a heading button that expands
  it ("Step 3: Type "team-videos" in the "Bucket name" field.", `aria-expanded`). One card expanded at a time.
  Selecting a card seeks the video to `timestampMs` (when there is a video).
- Collapsed card: number, drag handle (`grip.svg`, "Drag to reorder step {n}"), the whole
  instruction (never cut to two lines), host + path (middle-truncated), time "0:04" (edited time;
  "cut" badge when the step's time falls in a cut part), `IconButton` `more.svg` "More actions for
  step {n}" (`Menu`: "Move up", "Move down", "Hide more of the screenshot", "Delete step"), and under
  them the screenshot as wide as the card (a button, accessible name "Enlarge the screenshot for step
  {n}"). Click or Enter opens the picture in a `Dialog` "Step {n}" at the largest size the window
  allows, with the instruction under it; Esc, Close or a click closes it and focus returns to the
  picture.
- Expanded card: the same screenshot button, instruction `Field` (label "Instruction",
  multiline, max 300 characters, saves on blur), "Page" (full URL, selectable text), "What was
  clicked" (`the "{name}" {kindWord}`, e.g. `the "Bucket name" field`), hidden-value badge when
  `redacted`: `eye-off.svg` "Value hidden" with tooltip
  "Shuttle hid what was typed here because the field looks private."
- Reorder: drag handle (pointer) or Alt+↑ / Alt+↓ on a focused card, or the menu. After a move the
  polite region says "Step 3 moved to position 2". Numbers renumber at once.
- Delete step: no dialog; the card collapses into a row "Step 3 deleted." `Button quiet sm` "Undo"
  for 8 s (Ctrl+Z also works while focus is in the list).
- Hide more of the screenshot: opens `Dialog` "Hide part of the screenshot" with the screenshot at
  fit size; drag to draw rectangles (each becomes a blurred area); keyboard: `Button` "Add area"
  places a 120 x 60 rectangle at the center that arrow keys move and Shift+arrows resize; list of
  areas with "Remove". Buttons: `Button primary` "Hide these areas", `Button secondary` "Cancel".
  Applying replaces the stored screenshot (the original is not kept). Toast "Areas hidden".
- Empty: `EmptyState` `steps.svg` "No steps in this video." text "Turn on Capture steps before you
  record to make a Pattern."

Steps-only review (no video): the player column shows the expanded step's screenshot large instead
of a player; no Timeline; the Transcript tab is absent; tabs become a single heading "Steps".

### 6.5a Kept on this computer
Status line "Kept on this computer" with "Send link". "Remove from server, keep here" is the last
action of the Link settings sheet (6.6) and is in the library's menu; it asks first ("Remove
"{title}" from your server?"), and refuses with "Some files of this recording are missing on this
computer, so it stays on your server." when the local copy is not complete. Until the server copy is
gone: "Kept on this computer. Removing from your server…", and after a failed try the notice "Its
copy on your server isn't deleted yet, because the server can't be reached. Until it is, the link
still works. Shuttle keeps trying." (other reasons: another server is connected, none is, the owner
key was refused, `removalText`; also shown with no server connected) with "Try again".

### 6.6 Send link sheet (`Sheet`, right side, 400 px, opened by "Link settings")
```
┌ Link settings ─────────────────────────────[x]┐
│ ┌──────────────────────────────────────┬────┐ │
│ │ https://shuttle.acme.workers.dev/v/Q2… │Copy│ │
│ └──────────────────────────────────────┴────┘ │
│ Anyone with the link can watch.               │
│ ───────────────────────────────────────────── │
│ [lock] Require a password            [ on  ]  │
│   ┌──────────────────────┬────┐               │
│   │ k7m2-x9qp-4tfa       │Copy│ [↻ New]       │
│   └──────────────────────┴────┘               │
│   Send the password separately from the link, │
│   for example in a different app.             │
│ [clock] Link stops working                    │
│   ( Never | 1 day | 7 days | 30 days )        │
│   Stops working on 20 Dec at 15:04.           │
│ [download] Allow download             [ off ] │
│ ───────────────────────────────────────────── │
│ 12 views                                      │
│ [ Turn off link ]   [ Make a new link ]       │
└───────────────────────────────────────────────┘
```
- Title "Link settings", `IconButton` `close.svg` "Close" (Esc). Focus moves to the Copy button on
  open and returns to "Link settings" on close.
- Link row: read-only `Field` (aria-label "Private link") + `Button primary sm` "Copy". Summary line:
  "Anyone with the link can watch." | "People with the link and the password can watch."
- Password `Toggle` "Require a password". Turning on generates a password client-side (12 characters
  from `23456789abcdefghjkmnpqrstuvwxyz`, shown in groups of 4 with hyphens) and saves it at once.
  Password `Field` (read-only, aria-label "Password") + `Button secondary sm` "Copy" + `Button quiet
  sm` "New password" (`restart.svg`). Hint: "Send the password separately from the link, for example
  in a different app." Turning off asks nothing; toast "Password removed". Changing the password
  signs out everyone who unlocked with the old one (the server bumps the password version).
  The password is shown only in this session of the sheet; after closing it shows "Password set"
  with "New password" (the server keeps only a hash).
- Expiry `Segmented` "Link stops working": "Never", "1 day", "7 days", "30 days". Line under it:
  "Stops working on {date} at {time}." or "Works until you turn it off." Default from options.
- `Toggle` "Allow download" (`download.svg`). Hint when on: "Viewers can save the video file."
- Views line: "{n} views" ("No views yet" at 0; "1 view").
- `Button danger` "Turn off link": `Dialog` "Turn off this link?" body "People who open it will see
  that it was turned off. You can make a new link later." buttons "Turn off link" (danger) and
  "Cancel". After: status "Link off", the link field is struck through and the Copy button is
  disabled; the summary says "This link is off."
- `Button secondary` "Make a new link": `Dialog` "Make a new link?" body "The old link stops working.
  Password and other settings stay the same." buttons "Make a new link" / "Cancel". After: new link
  in the field, copied, toast "New link copied".
- Every change saves at once (no Save button); the polite region confirms: "Password on. Copied
  separately.", "Link stops working in 7 days", "Download allowed", "Saved".
- Server unreachable while the sheet is open: controls disabled, `Notice warn` "Can't reach your
  server. Your settings will be saved when it's back." (changes queue locally and apply in order).
- No server: the sheet body is `EmptyState` `server.svg` "Send a link with your own server." text
  "Connect your free Cloudflare account once. Your videos stay in your account." `Button primary`
  "Set up your server".
- Video not on the server yet (created offline): link row shows "Your link appears when your server
  can be reached." and settings are disabled.

### 6.7 Review page states
| State | What shows |
|---|---|
| Tidy pass and silent re-send after Stop | Nothing visible: player usable at once, link already works, status "Sent" |
| Recovered after crash | `Notice warn` top: "This video was cut short when Chrome closed. Everything up to {duration} is saved." |
| Stopped because the tab closed | `Notice info`: "Recording stopped because the tab was closed. Everything up to then is saved." |
| Stopped because sharing ended in Chrome | `Notice info`: "Recording stopped because sharing was ended in Chrome." |
| Stopped at the 2-hour limit | `Notice info`: "Videos can be up to 2 hours long, so recording stopped at 2:00:00." |
| Stopped for low disk | `Notice warn`: "Recording stopped because this computer is almost out of space. Everything up to then is saved." |
| Mic produced silence the whole time | `Notice warn`: "We didn't hear any sound from your microphone in this video." |
| Video id not found | `EmptyState` `error.svg` "This video isn't on this computer." `Button` "Open library" |
| Server-only video | Player streams from the server link; Timeline hidden; `Notice info` "Trimming needs the original file, which isn't on this computer." |

### 6.8 Send link (a video with no link yet)
A video recorded while no server was connected (or whose send was cancelled) has no link. Once a
server is connected:

| State | What shows |
|---|---|
| Not sent | Status "Not sent"; `Button primary` "Send link". Transcript tab: `EmptyState` "Send the link to get a transcript." |
| Sending | Status "Sending to your server… {pct}%"; `Button secondary` "Cancel". Transcript tab: "Writing the transcript…" as parts arrive (the parts are cut from the saved file). |
| Done | The page that asked copies the link (also after a reload): `Toast` "Link copied. Paste it anywhere." (or "Your link is ready." with "Copy link" when the write fails); status "Sent". |
| Waiting | Status "Waiting for your server…"; `Notice warn` with the reason and one action (below); "Cancel" stays. |
| Refused | Status "Not sent"; `Notice error` "Your server didn't take this video." action "Try again"; "Cancel" stays. |
| Cancel | Stops sending, deletes the half-sent copy on your server, forgets the link. `Toast` "Sending stopped. The video is still on this computer."; "Send link" again. |

Reasons (`sendProblem()` in `src/lib/send-state.js`): "Can't reach your server. Shuttle keeps
trying." (Try again) · "Your server didn't accept the owner key. Set up your server again to send
this video." (Set up your server) · "That server address isn't a Shuttle server. Set up your server
again to send this video." (Set up your server) · "Your server is full. Delete videos you don't
need, then try again." (Try again) · "Your server needs an update to work with this version of
Shuttle. Update it, then try again." (Try again) · "Your server is newer than this copy of Shuttle.
Update Shuttle to keep sending links." (Try again) · "The video file isn't on this computer any
more, so it can't be sent." (no action). A video that has a link and whose later parts wait for the
server shows the same notice (without "Cancel").

---

## 7. Library page (`src/library/library.html`)

```
┌ Appbar ───────────────────────────────────────────────────────────────┐
│ [logo] Shuttle   Library                  [search Search videos   ]  [● Record] │
├────────────────────────────────────────────────────────────────────────┤
│ Your server: 6.2 GB of 9.0 GB used · 41 videos                         │
│ ┌ Card ─────────────┐ ┌ Card ─────────────┐ ┌ Card ─────────────┐       │
│ │ [poster 16:9]  2:57│ │ [poster]    steps │ │ [poster]   12:04  │       │
│ │ Create an R2 bucket│ │ Steps on pay.exa… │ │ Weekly update      │       │
│ │ 13 Dec · 12 views  │ │ 12 Dec · 6 steps  │ │ 11 Dec · Not sent  │       │
│ │ [lock] [link] [⋯]  │ │ [link] [⋯]        │ │ [⋯]               │       │
│ └────────────────────┘ └───────────────────┘ └───────────────────┘       │
```
- Appbar: `logo.svg` "Shuttle", page heading `h1` "Library", search `Field` (`search.svg`,
  placeholder "Search videos", matches title, transcript text and step text of local videos, title of
  server-only ones; `/` focuses it), `Button secondary` "How to record" (`record.svg`). A page cannot
  open the popup, so this button shows a `Notice info` under the Appbar: "Click the Shuttle icon in
  the toolbar, or press Alt+Shift+R." (The wireframe's "Record" slot is this button.)
- Usage line (server connected): "Your server: {used} of {cap} used · {n} videos". Not connected:
  "Videos on this computer: {used}".
- Grid: `Card`s, 3 columns >= 1100 px, 2 >= 720 px, 1 below; sorted newest first. `role="list"`.
- Card: `Thumb` poster (16:9, `alt` ""; a video's poster is the picture 1.5 s in, a steps-only card
  shows its first step's picture), duration `Badge` ("2:57") or "Steps" `Badge` for steps-only;
  title (link to review page, the card's main target); meta "{date} · {views} views" | "{date} · Not
  sent" | "{date} · On your server only" ("Deleting from your server…" after Delete, until the server did it) | "{date} · {n} steps"; icons for state: `lock.svg`
  ("Password"), `clock.svg` ("Stops working {date}"), `cloud-off.svg` (a send that waits or was
  refused; the tooltip is its reason, 6.8). While a video is being sent the meta is "{date} ·
  Sending… {pct}%" ("{date} · Waiting for your server" while it waits).
  Actions: `IconButton` `link.svg` "Copy link" (only when a link exists); `IconButton` `more.svg`
  "More actions for {title}" → `Menu`: "Open", "Send link" (server connected, no link, not being
  sent, or a send that waits: "Try again"), "Cancel sending" (while a send runs or waits), "Rename",
  "Link settings", "Remove from server, keep here" (a video with a link, 6.5a), "Copy for AI", "Save
  file", "Delete". The meta of a recording kept here ends with "Kept on this computer" ("Removing from
  your server…" until its server copy is gone). After "Send link" the library copies the
  link when it is ready (toast "Link copied. Paste it anywhere."); "Cancel sending" shows the toast
  "Sending stopped. The video is still on this computer."
  "Copy for AI" copies the same text as the review page's button (steps and transcript
  read from this computer; toast "Copied for AI: 6 steps and the transcript. Paste it into your
  AI."), and is off for a video that is only on the server.
- Rename: the title becomes an inline `Field`; Enter saves, Esc cancels; polite "Renamed".
- Delete: `Dialog` "Delete "{title}"?" body (server copy exists) "This deletes the video from this
  computer and from your server. The link stops working. This can't be undone." / (local only) "This
  deletes the video from this computer. This can't be undone." Buttons `Button danger` "Delete" and
  `Button secondary` "Cancel" (initial focus Cancel). After: toast "Deleted "{title}"".
- After Delete, focus goes to the next card's title (the one before it when the last card went),
  and to the "No videos yet." heading when none is left.
- Empty: `EmptyState` `logo.svg` "No videos yet." text "Click the Shuttle icon in the toolbar, then
  Record. Your videos will show up here."
- Search empty: "No videos match "{query}"."
- Server unreachable: `Notice info` "Can't reach your server. Showing videos on this computer."
- Keyboard: Tab moves between cards (title link, then the card's buttons); arrow keys are not
  used for the grid (simple, predictable). Delete key on a focused card opens the delete dialog.

---

## 8. Shared dialogs and toasts

### 8.1 Toast
`Toast` bottom-center, 4 s (8 s when it has an action), pauses on hover/focus, `role="status"`.
Never more than one; a new toast replaces the old.

### 8.2 Leave with unsaved work
Shuttle saves everything at once, so there is no "unsaved changes" prompt. Closing the review page
while the trimmed video is being prepared shows Chrome's `beforeunload` prompt only if the edit has
not been handed to the offscreen document yet (under 2 s).

### 8.3 Delete recovered recording (popup)
`Dialog` "Delete the cut-short recording?" body "It's {duration} long. This can't be undone."
buttons "Delete" (danger), "Keep it".

---

## 9. Set up your server (`src/setup/setup.html`)

```
┌ Appbar: [logo] Shuttle · Set up your server ─────────────────────────┐
│                                                                      │
│  Send links from your own Cloudflare account                         │
│  Free for most people. Your videos never leave your account.         │
│                                                                      │
│  1  Create your server (about 5 minutes)                             │
│     ┌──────────────────────────────────────────────────────────┐     │
│     │ git clone https://github.com/<owner>/shuttle             │[Copy]│
│     │ cd shuttle/server && npm run setup                       │     │
│     └──────────────────────────────────────────────────────────┘     │
│     It asks you to sign in to Cloudflare, then prints your server    │
│     address and owner key. [external Or set it up from the Cloudflare website] │
│                                                                      │
│  2  Connect it                                                       │
│     Server address  [ https://shuttle.acme.workers.dev        ]      │
│     Owner key       [ ••••••••••••••••••••••••••••  ] [eye Show]     │
│                     Keep it secret. Anyone with it can manage your videos. │
│     [ Connect ]                                                      │
│                                                                      │
│  ✓ Connected to shuttle.acme.workers.dev · 0.0 GB of 9.0 GB used     │
│     [ Disconnect ]                                                   │
└──────────────────────────────────────────────────────────────────────┘
```
- Heading `h1` "Send links from your own Cloudflare account", subtitle "Free for most people. Your
  videos never leave your account."
- Step 1 text as shown, code block (`pre`, selectable) with `Button secondary sm` "Copy" (copies
  both lines). Link "Or set it up from the Cloudflare website" (`external.svg`) to the README section
  with the one-click button. Under it a
  `details` "What it costs" with: "Cloudflare's free plan includes 10 GB of video storage and about 3
  hours of transcripts a day. Shuttle stops new videos before you go over 9 GB, so you are never
  charged by surprise."
- Step 2 form: `Field` "Server address" (`type=url`, placeholder "https://shuttle.yourname.workers.dev",
  hint "Printed at the end of setup."), `Field` "Owner key" (`type=password`, `autocomplete=off`,
  `spellcheck=false`, hint "Keep it secret. Anyone with it can manage your videos.", `IconButton`
  `eye.svg` / `eye-off.svg` "Show owner key" / "Hide owner key"), `Button primary` "Connect".
- Connect flow: (1) `chrome.permissions.request({ origins: [origin + '/*'] })` (the click is the
  gesture); (2) `GET /api/health`; (3) `GET /api/me` with the key. Button shows "Connecting…" with
  `aria-busy`.
- Errors (`Field` error under the right field, focus moves to it, assertive region reads it):
  | Cause | Field | Text |
  |---|---|---|
  | not https (except `http://localhost` / `127.0.0.1`) | address | "Use an address that starts with https://." |
  | not a URL | address | "That doesn't look like a web address." |
  | permission refused | address | "Shuttle needs permission to talk to your server. Click Connect and choose Allow." |
  | network error / timeout 10 s | address | "Can't reach that address. Check it, and check that setup finished." |
  | `/api/health` not Shuttle | address | "That address isn't a Shuttle server." |
  | apiVersion mismatch | address | "Your server needs an update to work with this version of Shuttle. In the server folder, run `npm run update`." |
  | 401 | owner key | "That owner key doesn't match your server. Check for missing characters, or run `npm run setup -- --new-key` to make a new one." |
  | 429 | owner key | "Too many tries. Wait a minute, then try again." |
- Success: `Notice success` "Connected to {host} · {used} of {cap} used", `Button secondary`
  "Disconnect". Polite region: "Connected". If the page was opened from the review page, a `Button
  primary` "Back to your video" appears.
- Disconnect: `Dialog` "Disconnect your server?" body "Videos already sent stay on your server and
  their links keep working. New videos stay on this computer." buttons "Disconnect" / "Cancel".
  Removes the key from storage and the host permission.
- `#update` anchor: a section "Update your server" with the two commands `git pull` and `cd server &&
  npm run update`.

Focus order: Copy, Cloudflare website link, What it costs, Server address, Owner key, Show, Connect, (result).

---

## 10. Options (`src/options/options.html`)

Single column, max 640 px. Heading `h1` "Shuttle settings". Every control saves at once; polite
"Saved".

| Group (`h2`) | Control | Copy | Default |
|---|---|---|---|
| Recording | `Segmented` | "Count down before recording": "3 seconds" / "Off" | 3 seconds |
| | `Toggle` | "Shrink the controls while recording" | on |
| | `Select` | "Video quality": "Standard (720p)" / "High (1080p)" / "Highest (screen size, up to 4K)" | High |
| | `Toggle` | "Record the tab's sound" (tab mode) | on |
| Sharing | `Toggle` | "Copy the link when I stop recording" | on |
| | `Segmented` | "New links stop working": "Never" / "1 day" / "7 days" / "30 days" | Never |
| | `Toggle` | "Require a password on new links" | off |
| | `Toggle` | "Allow download on new links" | off |
| Recording | `Toggle` | "Keep camera and controls on every page" (hint: "Lets Shuttle follow you to other sites while you record. Chrome asks first.") — on = `<all_urls>` granted; switching on requests it, off removes it | off |
| Steps | `Toggle` | "Hide email addresses I type" (hint: "Passwords, card numbers and codes are always hidden.") | on |
| | `Field` | "Also hide fields that match" (hint: "Comma-separated words, for example: salary, account number") | empty |
| Your server | text + `Button` | "Connected to {host}" / "Not connected" + "Set up your server" / "Manage" | |
| Shortcuts | text + `Button` | "Start or stop: {key}. Pause: {key}." + "Change shortcuts" (opens `chrome://extensions/shortcuts`) | |
| Storage | text + `Button` | "Videos on this computer use {size}." + "Open library" | |

---

## 11. Welcome (`src/welcome/welcome.html`, opened on install)

```
┌──────────────────────────────────────────────────────────────┐
│ [logo] Shuttle                                               │
│  Record. Trim. Send.                                         │
│  Record your screen, then send a link with a transcript and  │
│  a step-by-step guide that people and AI can follow.         │
│                                                              │
│  1 Allow your microphone and camera        [ Allow ]  ✓      │
│     (camera preview + mic meter after allow)                 │
│  2 Pin Shuttle to the toolbar                                │
│     Click the puzzle piece, then the pin next to Shuttle.    │
│  3 Set up your server (optional)           [ Set up ]        │
│     Needed for links and transcripts. Without it, you can    │
│     still record and save files.                             │
│                                                              │
│  Try it: click the Shuttle icon, then Record.  Alt+Shift+R   │
└──────────────────────────────────────────────────────────────┘
```
- `h1` "Record. Trim. Send.", lead text as shown.
- Step 1 (`#devices`): `Button primary` "Allow" calls `getUserMedia({ audio: true, video: true })`
  then stops the tracks. Granted: "✓ Allowed" (`check.svg`) and a live mic `Meter` + camera `Thumb`
  so people see they work; polite "Microphone and camera allowed". Camera refused but mic allowed:
  "Microphone allowed. Camera not allowed, so videos won't show your face. You can change this in
  Chrome's site settings." Both refused or blocked: `Notice warn` "Chrome blocked the microphone for
  Shuttle." with steps (`#blocked`): "1. Click the lock or tune icon left of the address. 2. Set
  Microphone and Camera to Allow. 3. Come back and click Allow again." No devices: "We didn't find a
  microphone. Plug one in and click Allow again."
- Step 2 text only.
- Step 3: `Button secondary` "Set up" → setup page.
- Footer: "Try it: click the Shuttle icon, then Record." + `Kbd` shortcut.

---

## 12. Viewer page (server: `GET /v/{slug}`, server-rendered, `server/src/viewer/`)

No account, no tracking, no third-party requests. Works without JavaScript (native controls,
server-rendered transcript and steps); `/assets/{version}/viewer.js` adds seek-on-click, search,
step sync and Copy for AI, and `/assets/{version}/player.js` the Shuttle player.

### 12.1 Video with transcript and steps (>= 1024 px)
```
┌─────────────────────────────────────────────────────────────────────────────┐
│ Create an R2 bucket                                   [ai Copy for AI] [⤓ Download] │
│ 13 Dec 2026 · 2:57 · 6 steps                                                │
├──────────────────────────────────────────────┬──────────────────────────────┤
│ ┌──────────────────────────────────────────┐ │ [ Transcript ] [ Steps ]     │
│ │                                          │ │ [search Search transcript ]  │
│ │       <video> 16:9, Shuttle player       │ │ 0:00 So today I'm going…     │
│ │ ━━━━━●━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━ │ │ 0:07 First, open the R2…     │
│ │ ▶ 🔊━━ 0:42 / 2:57        1x ▾  CC  ⛶   │ │ …                            │
│ └──────────────────────────────────────────┘ │                              │
├──────────────────────────────────────────────┴──────────────────────────────┤
│ Shared with Shuttle                                                         │
└─────────────────────────────────────────────────────────────────────────────┘
```
- `<title>`: "{title}" (escaped). `<meta name="robots" content="noindex, nofollow">`.
- `h1` title; meta line "{date} · {duration}" plus " · {n} steps" when a Pattern exists.
- Bug report (0.4, `server/src/viewer/report.js`), a card right under the header, before the summary, on
  screen and in print: `h2` "Bug report" (warning badge), "What I expected", "What happened instead" (line
  breaks kept, escaped, an empty one left out). Without steps there is no Steps tab, no step count and no
  "no steps yet" line, and "Print or save as PDF" is still offered.
- Summary (0.3.1, `server/src/viewer/summary.js`), under the header on a video and a steps-only page,
  on screen and in print, from the stored Pattern; an empty line is left out, and no Pattern means no
  block. "Goal" (unless it repeats the title), "Done when" (`expectedResult`), "Before you start" (the
  preconditions, one line for each kind, then "Have ready: the {kind} for "{field}" (step {n})" from
  `hiddenValues`, at most 6 named, never a value), "Start at" (`startUrl`, http and https only, opens in
  a new tab; shortened on screen, with `http://` when it is not https, whole in the tooltip and in print; plain text when a part is hidden),
  "Recorded" ("{date} · {browser} · {w} x {h} window · Shuttle {version}", muted; no size for 1280 x 720 at
  ratio 1, which also stands for "not recorded"). Two columns from
  1024 px on a video page; under 600 px the label and the value run on in one paragraph.
- `<link rel="alternate">` to `/v/{slug}/ai.md` (`text/markdown`) and `/v/{slug}/pattern.json`, each when
  the file is there, for an agent that reads only the HTML. Never on the password page.
- `Button primary` "Copy for AI" (`agent.svg`): fetches `/v/{slug}/ai.md` (same address, so the
  password cookie applies) and copies it; toast "Copied for AI. Paste it into your AI." Without JS
  the button is a link to `/v/{slug}/ai.md` ("Open text for AI").
- `Button secondary` "Download" (`download.svg`) only when allowed: link to `/v/{slug}/download`.
- Player: `<video controls preload="metadata" poster>` with `<track kind="captions"
  srclang="{lang}" label="Captions" src="/v/{slug}/captions.vtt">`. Without JS the native controls
  stay. With JS `player.js` turns them off and shows the Shuttle controls (the server renders them
  hidden, with no inline script or style): a scrub bar (`role="slider"` named "Seek", `aria-valuetext`
  "0:07 of 2:57", played and buffered ranges), Play / Pause (`play.svg` / `pause.svg`, "Replay" at
  the end), Mute (`aria-pressed`) with a "Volume" slider (hidden on a phone), time "0:42 / 2:57",
  "Speed" `Select` ("0.5x", "1x", "1.25x", "1.5x", "2x"), "Captions" toggle (`aria-pressed`, only
  when the video has a captions file; off at first, drawn above the bar), "Full screen" toggle
  (`aria-pressed`). A big Play button shows until the first play. While playing and untouched for
  2.5 s the bar fades out (it stays while a control has keyboard focus or the video is paused); a
  mouse click on the picture plays or pauses, and on a touch screen the first tap shows the bar. With
  reduced motion nothing fades or slides. Controls are 36 px (40 px on a phone).
- Tabs (`Tabs`, JS; without JS both panels show stacked with `h2` "Transcript" and `h2` "Steps"):
  "Transcript" first unless the video has steps and no transcript.
- Transcript panel: same behaviour as review 6.4 Done state (seek, search with "3 of 12", Copy).
- Steps panel: ordered list of step cards: number, instruction, screenshot (`loading="lazy"`, `alt` =
  instruction, click opens it full size in a `Dialog` "Step {n} screenshot"), "Page: {url}" in
  monospace, time link "0:04" that seeks the video. While the video plays, the step whose time has
  passed most recently is marked `aria-current="step"`. Buttons: "Copy for AI" (primary, same as
  header), "Open as text" (link `/v/{slug}/pattern.md`) and "Download steps file" (`download.svg`, a
  link to `/v/{slug}/pattern.json` with a `download` name such as "Create-an-R2-bucket-steps.json").
- Keyboard (when focus is on the page or in the player, not in a text field): Space or K play and
  pause (a focused button keeps its own Space); ← / → and J / L back and forward 5 s; F full screen;
  M mute; C captions; `<` and `>` slower and faster (one step of the speed menu); on the seek bar also
  ↑ / ↓ (5 s), Home, End, Page Up and Page Down. `/` focuses search. Tab order title → Copy for AI →
  Download → seek bar and controls → tabs → panel content → footer.
- Under 1024 px: one column; tabs below the player.
- Footer: "Shared with Shuttle" (plain text, no link, no logo upsell).
- Sections, notes, said (0.3, all optional; a Pattern without them looks as above): a step with a
  `section` has an `h3` heading (`v-section-title`, id `section-{n}`) before its card, numbering keeps
  running (the heading is not a list item: each run of steps is its own list, with `start`); `note` is a callout under the picture, label "Note:"; `said` is a
  quieter line, label "Said:". Order inside a step: instruction, picture, note, said, page address,
  time button. All of it is escaped text.
- Chapters (video link whose Pattern has a section on a step with a time): under the player a "Chapters"
  list (`h2`, a `nav` of links, "{time} {section}"), keyboard reachable; a click seeks and plays (without
  JavaScript the link jumps to the section in the steps); the current chapter has `aria-current="time"`. The
  `<video>` also gets `<track kind="chapters" src="/v/{slug}/chapters.vtt">`.
- "Print or save as PDF" (`data-print`, JS only, shown when there are steps), header, after Copy for AI
  and Download: calls `window.print()`. Before printing (this button or the browser's own Print:
  `beforeprint`) the step pictures that wait to be scrolled to load now and a hidden Steps tab shows;
  `afterprint` puts both back. Printout (`@media print`): light colors whatever the system theme; the
  title, meta line, the summary, every step (section heading, instruction, picture at most 95 mm
  tall and as wide as the page, note, said, page address as text), no player, chapters, tabs, buttons,
  dialog (the transcript prints only on a page with no video); a step never splits across pages and a section heading stays with its step; at
  the end "Shared with Shuttle · {link}".
- The printout's crop (JS, `zoomPlan` in viewer.js): beside each step's full picture (under it when the
  element is wide) the same picture again, moved and scaled inside a box around `target.bbox`, so 12 px
  page text prints at 7.9 pt. The full picture then shrinks to 240 to 300 px: it shows where on the page.
  The scale is checked, not guessed: a picture's width does not say how wide its window was (it is cut to
  1600 px, and Chrome keeps a zoom level for each site), so the page reads the picture on a canvas and
  looks for the target ring (pattern-format.md 3.4) around `bbox` at step 1's window width, the picture's
  own width, the zoom levels and common screen widths (`findPictureWidth`). At least two sides of the ring
  must be there, and only one place may match. No crop when no ring is found (a very wide window on a dark
  blue page can hide it), without a `bbox`, when it lies outside the picture or covers half of it, or when
  the picture is readable as it is.

### 12.2 Steps-only page
Same header ("{date} · {n} steps"), no player; the steps list is the main column at max 760 px;
screenshots full width. A link with a transcript (0.3) also has a "Transcript" section after the steps
(search and Copy work, the times are text and nothing seeks).

**Video removed** (the server took the video away to save space and kept the steps, contracts 10.8):
the same page, with a notice above the steps, "The video was removed to save space. The steps are
below." (`v-notice`, `info.svg`). No player, no Download, no time buttons; the meta line is "{date} · {n}
steps". With no steps: the notice and "There are no steps for this video."

### 12.3 Password gate (`GET /v/{slug}` when locked and no valid cookie)
```
┌────────────────────────────────────────┐
│            [lock 32px]                 │
│   This video needs a password          │
│   Ask the person who sent you the link.│
│   Password [______________________]    │
│   [ Watch video ]                      │
└────────────────────────────────────────┘
              [Shuttle logo 32px]
```
The Shuttle mark under the card (here and on the state pages 12.4 to 12.8) is the `logo-32.svg` image
(`alt="Shuttle"`), not a masked glyph: the mask drew badly at this size.
- `<title>`: "Password needed". The title of the video is NOT shown before unlock.
- `<form method="post" action="/v/{slug}/unlock" data-salt="{salt}" data-iterations="600000">`,
  `Field` "Password" (`type=password`, `autocomplete="current-password"`, `autofocus`, `required`, no
  `name`, so the plaintext is never posted), hidden `key` input, `Button primary` "Watch video".
- On submit `viewer.js` derives the key in the browser (PBKDF2, 600,000 rounds; about 0.3–1.5 s): the
  button shows "Checking…" with `aria-busy="true"` and is disabled; the polite region says "Checking
  the password". Then it posts `key` (contracts 13.2).
- Without JavaScript: `<noscript>` text "This video needs JavaScript to check the password." and the
  form is hidden.
- Wrong password: status 401, same page, error under the field (`role="alert"`): "That password
  isn't right. Check it and try again." Field keeps focus, value cleared.
- Rate limited: status 429, `Retry-After: 60`, error: "Too many tries. Wait a minute, then try
  again." Field disabled for 60 s, then enabled again.
- Locked out (50 failures in 15 minutes on this video): status 429, "This video is locked for 15
  minutes after too many wrong passwords."

### 12.4 Expired (`410`)
`h1` "This link has stopped working", text "It was set to stop working on {date}. Ask the person who
sent it for a new link." (`clock.svg`). No title, no thumbnail.

### 12.5 Turned off (`410`)
`h1` "This link was turned off", text "The person who shared it turned it off. Ask them for a new
link." Also used for old links replaced by "Make a new link".

### 12.6 Being updated / still sending (`200`, auto-refresh by JS every 15 s, no `<meta refresh>`)
`h1` "This video is almost ready", text "It's still on its way or being updated. This page will
refresh by itself." (JS) / "Try again in a minute." (no JS).

### 12.7 Not found (`404`)
`h1` "This link doesn't work", text "Check that you copied all of it. If it still doesn't work, ask
the person who sent it."

### 12.8 Server error (`500`)
`h1` "This video can't be shown right now", text "Try again in a few minutes."

All state pages share a centered 480 px card layout, the `logo-mono.svg` at the bottom, and no
links. They never reveal the title.

---

## 13. Error states index (extension)

Each `ShuttleError` code (contracts.md section 7) maps to one surface and one message.

| Code | Where | Message |
|---|---|---|
| `E_NO_MIC_PERMISSION` | popup notice | "Let Shuttle use your microphone and camera. Chrome will ask once." |
| `E_MIC_BLOCKED` | popup notice | "The microphone is blocked for Shuttle." |
| `E_NO_CAMERA` | bubble / pill tooltip | "Camera not available." |
| `E_RESTRICTED_PAGE` | popup notice | "Chrome doesn't let extensions record this page. Pick Screen or window, or go to another tab." |
| `E_PICKER_CANCELLED` | control window notice | "Nothing was shared." + "Choose again" |
| `E_CAPTURE_FAILED` | popup notice | "Shuttle couldn't start recording. Close other apps that record the screen, then try again." |
| `E_ALREADY_RECORDING` | popup (shows 1.6 instead) | none |
| `E_TAB_CLOSED` | review notice | "Recording stopped because the tab was closed. Everything up to then is saved." |
| `E_SOURCE_ENDED` | review notice | "Recording stopped because sharing was ended in Chrome." |
| `E_DISK_LOW` | popup notice / review notice | see 1.7 / 6.7 |
| `E_TOO_LONG` | review notice | "Videos can be up to 2 hours long, so recording stopped at 2:00:00." |
| `E_SERVER_UNREACHABLE` | popup notice, status line | "Can't reach your server. You can still record; we'll send it later." |
| `E_SERVER_AUTH` | popup notice, setup field | "Your server didn't accept the owner key." |
| `E_SERVER_FULL` | popup notice | "Your server is full ({used} of {cap}). New videos stay on this computer until you free up space." |
| `E_SERVER_VERSION` | popup notice | "Your server needs an update to work with this version of Shuttle." |
| `E_AI_LIMIT` | transcript tab | "Your server reached today's free transcript limit. The rest will be done after {time}." |
| `E_AI_FAILED` | transcript tab | "Part of the transcript couldn't be written." |
| `E_PREPARE_FAILED` | review notice | "Couldn't prepare the trimmed video. Your original is safe." |
| `E_NOT_FOUND` | review empty state | "This video isn't on this computer." |
| `E_PERMISSION_REFUSED` | popup hint / setup field | see 1.1 / 9 |
| `E_INTERNAL` | toast | "Something went wrong. Try again." |
