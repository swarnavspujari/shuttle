# Changelog

All notable changes to Shuttle are in this file. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and the project follows
[Semantic Versioning](https://semver.org/).

## [Unreleased]

## [0.4.0] - 2026-12-26

You choose where a recording goes: your server, only this computer, or also a folder of yours. A recording
can be a bug report. Text you type while paused is no longer kept.

### Added

- **Keep a recording on this computer.** With a server connected, the popup asks **Send to my server** (as
  before, and still the default) or **Keep on this computer**. Nothing of a kept recording is sent, so it has no
  link, no transcript and no narrated steps. **Send link** can send it later.
- **Remove from server, keep here**, in the library's menu and in **Link settings**: deletes the server copy and
  its link, and keeps the recording, edits, notes and steps on this computer. When the server cannot be reached,
  Shuttle says that the link still works and keeps trying. It refuses when files are missing on this computer.
- **Also save a copy to a folder** (Settings, off by default): each new recording is also written to a folder you
  pick, for example one that Google Drive syncs: the video, captions and the Pattern. Later changes update those
  files. Shuttle never changes a file it did not write and never deletes the copies. **Save file** has **Save to
  your folder** too.
- **Bug reports.** On the review page, choose **Bug report** and fill in **What I expected** and **What happened
  instead**. The share page, the printout and the Pattern text show them first, and the AI text says that this is a
  bug to reproduce and fix. Works for a video without steps too.
- **Edit "Done when"** next to the goal. It follows the steps until you change it; **Use automatic text** goes back.
- New icons for video, print, keep, removed video, check steps, export, note and section.

### Fixed

- Text you were still typing when you stopped with the keyboard shortcut or from the popup is now a step.
- **Text typed while a recording was paused** was stored as a step when you left the field after resuming. It is
  now hidden, and its field is blurred in pictures. If you paused to type something private, look through those guides.
  (In a rich text editor, such as a document or mail body, no text is stored, but a later picture shows what is on the page.)
- Transcripts no longer garble a word every 30 seconds: the sound is now cut in a pause, not in the middle of a word.
- Private words, codes and emails that a line break splits are now hidden in notes too.
- A note or goal typed just before the page closed could reach the link only much later.
- Deleting a recording while its server copy still waited to be deleted no longer leaves that copy behind.
- What waits for the server goes on right after you connect it again.
- With another server connected, nothing of a recording whose link is on the first one is sent to it.
- **Delete** in the library now really deletes a recording that is only on your server. Before, the card went away but
  the video and its link stayed. The card says "Deleting from your server…" until it is done. For such a recording,
  **Rename** says when your server did not take the new name, and **Copy link** copies the new link after you made one.
- One click on **Finish**, **Stop**, **Start over** or **Delete** right after typing is enough. It could be ignored.
- A page's title no longer brings an email or a word you hide onto the link as the recording's automatic title. A
  title you type is not changed. (Links made with an older version keep theirs until you rename the recording or
  change what is hidden in Settings.)
- **Save file** works again after you undo a trim (it stayed on "Preparing your video…").

### Upgrading

- Extension: install the new zip as before; your recordings, links and settings are kept. Nothing changes for your
  recordings until you choose otherwise.
- Server: run `npm run update` in `server/`. There is no database change. With an older server everything works, but its
  share page does not show the bug report texts (the AI text and the Pattern text do).
- Copies to a folder: when Chrome asks, choose **Allow on every visit**, or it asks again each time.

## [0.3.1] - 2026-12-23

Important fixes for steps-only captures and for privacy, found by running Shuttle on a real Cloudflare
account, and a share page that says what the guide is for.

### Fixed

- **Steps-only captures are sent when you press Stop.** In 0.3.0 the link could stay on "almost ready"
  while the review page said "Sent"; with narration, sending waited for the transcript. Steps now go out
  at once and the transcript follows, and "Sent" shows only when the link works. After you update, captures
  0.3.0 left unsent go out by themselves. A capture made while your server could not be reached still needs
  **Send link**, and nothing you kept on your computer is sent.
- **Step pictures are never kept with the blur of another view.** On sites that change views without
  loading a page, a picture taken right at a click or key press could show the next view with private fields
  not blurred. Such a picture is now dropped. If you shared a guide of a site like that, look through
  its pictures.
- **Private fields are blurred in more places:** while a page is zoomed in with a pinch (no picture is kept
  then), in a frame that is scaled or turned, in frames nested very deep, and on pages with more than 500
  private fields.
- The picture of a step you delete no longer stays reachable at its own address when an earlier send was
  interrupted. Links made with 0.3.0 are cleaned the next time their steps are sent.
- Typing twice in the same field no longer loses the step's picture, and the last step before Stop is kept.
- A step right after a page change could show the picture of the page before.
- **Trims and cuts are stricter.** A picture taken inside a part you cut is no longer published, even when
  its step stays. Typing that ended inside a cut is not published either. When typing in a field went on
  after the cut, the step stays with the whole text of the field, including what was typed inside the cut.
- After a crash, a recording made without a server is no longer sent by itself once you connect one.
- What you say lands on the right step: a typed step now has the time you started typing, and the server
  splits long transcript lines at pauses and sentence ends.
- Hiding in the narration of a step now covers spoken email addresses ("jane at example.com") and codes said
  with a pause in the middle. The full transcript, the captions and the transcript part of the AI text are
  still your words as spoken.
- Pressing Enter on a link, or Enter or Space on a submit button, now takes the step's picture as early as
  a mouse click does, so keyboard users lose fewer pictures.
- Hiding or showing the camera bubble while the camera is still starting is no longer lost.
- `npm run setup` and `npm run update` wait until the new version answers before they say they are done.

### Added

- **A summary at the top of the share page:** the goal, what done looks like, what to have ready, where to
  start, and the date, browser, window size and Shuttle version it was recorded with. The AI text has the
  same facts. The page also points AI agents to `ai.md` and `pattern.json`, after the password if there is one.
- **Printouts you can read.** Each step's picture gets a close-up of the part that was clicked or typed in.
  Small interface text (12 px) prints at about 8 pt instead of 1 to 4 pt. Pictures without a sure match get
  no close-up.

### Measured, not changed

- Step pictures stay at WebP quality 0.82. 0.77 was 12.6% smaller over 16 captures, but an AI reader made
  57 mistakes in 1,424 small characters instead of 56, and the smallest light grey text looked fainter.

### Upgrading

- Extension: install the new zip as before; your recordings, links and settings are kept.
- Server: run `npm run update` in `server/`. There is no new database change since 0.3.0. The extension works
  with a 0.2.0 or 0.3.0 server, but the summary, the readable printouts and the better narration timing need
  the update.

## [0.3.0] - 2026-12-15

Record an SOP once and get a guide people can follow and print, and steps an AI agent can check and replay.

### Added

- **Steps with narration.** "Steps only" capture can now record your voice for the transcript only. No
  video and no sound file are kept. On a scripted one-minute SOP, steps + narration stored 0.13 MB a minute
  on the server, against 1.20 MB for the same SOP as video (about a tenth). The popup remembers whether you
  last chose video or steps; video stays the default for new users. Narration needs your server, and the
  quick "Capture steps only" button never turns the mic on.
- **Notes, sections and what you said, per step.** On the review page, each step can have a note, and
  "Add section above" starts a new section. The narration spoken at each step is attached to it
  automatically. Hidden values are removed from narration, notes and section names the same way as from typed values. All of these show in
  `pattern.md`, in "Copy for AI" and on the share page. About 100 bytes per step.
- **Check steps.** The review page can check, in a live tab, that every step's page and element can
  still be found. It reports "page didn't match", "element missing" or "more than one match" per step. It
  never clicks, types or fills anything, and it asks only for access to the SOP's own sites.
- **Export to Playwright and Chrome Recorder.** Save a Pattern as a Playwright test (`.spec.js`) or a
  Chrome DevTools Recorder file (`.recorder.json`). Hidden values become "ask the user" inputs, never the
  value.
- **Remove old videos, keep the steps (optional, off by default).** Options › Server storage: "Remove
  videos after Never / 30 days / 90 days / 1 year". It removes only the video. The steps, pictures,
  notes and transcript stay, and the link keeps working as a steps page. It shows what it would free
  before you turn it on, and a "Keep video" pin in the library exempts a video. On a test set it cut
  server storage from 7.44 to 0.44 MB per SOP-minute. The daily clean-up does at most 28 videos per run,
  to stay within the free D1 limits.
- **The share page is a document.** Sections, notes and "Said:" lines show under each step. A video
  with sections gets a chapter list and chapters in the player (`/v/{slug}/chapters.vtt`, made on request,
  nothing stored). "Print or save as PDF" gives a clean, light printout. A link whose video was removed
  shows its steps and says so.

### Fixed

- A transcript that arrived after the guide was published never reached `pattern.json` and
  `pattern.md`. It does now. They are also sent again when you change what is hidden (emails, custom
  words).
- Stopping while paused, or a crash just as a transcript part was saved, could leave a recording
  without its transcript.
- A mic opened for a capture that was cancelled while starting stayed open.

### Measured, not changed

- An extra-high Gemini Neon study, then a benchmark (`node bench/run.mjs`, SSIM against an 8 Mbps
  reference), tested screen-content hints, variable bitrate and 15/20 fps. None made SOP videos smaller:
  the encoder already uses about 0.4 Mbps on a still screen, far under its cap. 20 fps saved about 15% CPU
  but blurred motion more than allowed, and lower WebP quality for step pictures saved 11–17% at a
  visible cost to sharpness. The settings stay as they were. Numbers are in `bench/REPORT.md` and
  `docs/roadmap/0.3.0.md`.

### Upgrading

- Extension: install the new zip as before; your recordings, links and settings are kept.
- Server: run `npm run update` in `server/`. It applies migration `0005_retention.sql` and then deploys.
  Until you do, the 0.3.0 extension works with your 0.2.0 server but hides the retention rule, and the
  share page stays as it was. Deploying with plain `wrangler deploy` without the migration is not
  supported.

## [0.2.0] - 2026-12-15

Smaller videos, no more empty or lost recordings, a safer setup, and a new icon.

### Changed

- A new icon: a play triangle with a coral record dot, whose line runs on into a blue thread
  tail, on the dark tile. The toolbar, the extensions page and the viewer page use it, with
  simpler drawings at 16 and 32 pixels so it stays clear in the toolbar.
- Videos are about half the size, and look as good or better. Shuttle now records H.264 in WebM
  with a key frame every 10 seconds and lower bitrates (1.2 Mbps at the default quality, 64 kbps
  sound), then copies the video into an MP4 file without re-encoding it. On a mostly still screen
  this measured about 7 MB a minute instead of 15. The MP4 that your link serves and that
  **Save file** saves has AAC sound where Chrome can make it, the sound format Safari and iPhone
  play best.
- Setup and update say which Cloudflare account they will use before they change anything. If your
  login has several accounts, setup asks you to pick one, or you can name it with the
  `CLOUDFLARE_ACCOUNT_ID` setting. The account you pick is used for every step.

### Fixed

- A very short recording of a still, silent tab could be saved with nothing in it and shown as
  ready. Now the review page says "Nothing was recorded" and offers Delete, and the library marks
  it.
- A share link opened in Safari or on an iPhone right after you stop recording no longer shows a
  player that never starts. While the finished MP4 is still on its way, those browsers see "This
  video is almost ready" and the page refreshes by itself (for about 10 minutes) until it can
  play. If a video cannot be played even once finished, the page now says so instead of showing a
  dead player. To get this on your server, run `npm run update` in `server/`.
- A crash or a closed control window in the first seconds of a recording could lose all of it.
  Now at most the last second is lost with the default WebM recording. Browsers that cannot
  record H.264 in WebM fall back to MP4, which can lose about 2 seconds.
- Setup and update now take other storage buckets into account. Cloudflare's free 10 GB of storage is
  for your whole account, not for each bucket, so Shuttle used to be able to pass it without a
  warning when you had other buckets. They now read the size of your other buckets, lower Shuttle's
  storage cap to leave room (keeping 1 GB spare), and print what they decided. If they cannot read
  the sizes, they say so and keep the cap they had. The README no longer says you are not charged
  within "the free 10 GB" without saying it is shared.
- `npm run setup` no longer prints Node's `DEP0190` warning on Windows. It runs the wrangler that
  came with the server instead of going through a command shell.
- Your server no longer gets an extra public `workers.dev` address for each uploaded version (turned
  off in `wrangler.toml`, which also removes Cloudflare's "Preview URLs" warning when you deploy).

### Documentation

- The server README now lists what has been checked on a real Cloudflare account (setup, uploads,
  downloads, range requests, the password gate, turned-off links, delete and transcription), and says
  that only `npm run update` has not been tried there yet.
- The server README explains that Cloudflare's rate limiter is counted per location and is only
  roughly exact: 10 wrong passwords got through before the first "too many tries" answer. The
  database lockout (50 wrong passwords in 15 minutes from one network) is the real limit.
- Not changed: setup still reads wrangler's text output. Cloudflare's newer `cf` command-line tool
  may replace wrangler later; nothing is broken today.

## [0.1.0] - 2026-12-14

The first public release. Record. Trim. Send.

### Added

- Record this tab, a screen or window, or your camera only, with your microphone and a camera
  bubble. A 3-second countdown you can skip, pause and resume, and the shortcuts Alt+Shift+R
  (start or stop) and Alt+Shift+P (pause).
- Capture steps: every click, typed field and page change becomes a step with a picture, and
  together they make a Pattern, a step-by-step guide that people and AI agents can follow.
  **Capture steps only** makes a Pattern without a video.
- Review: trim the start and end, cut parts out of the middle, undo and redo, rename, set a goal,
  edit, reorder or delete steps, and hide more of a step picture.
- Save to your computer, no server needed: the video (`.mp4` or `.webm`), the Pattern as a folder,
  and the captions. **Copy for AI** puts the steps on your clipboard as text an agent can follow.
- Your own server, in your free Cloudflare account, set up with `npm run setup`: a private link
  that works as soon as you stop, a transcript and captions, and a viewer page with a video player,
  the transcript, the steps, **Copy for AI** and **Download steps file**.
- Link settings: a password, an expiry (1, 7 or 30 days), allow download, turn the link off, or
  make a new link. View counts without cookies or stored IP addresses.
- A library of your videos, with search, rename, link settings, Copy for AI, Save file and Delete.
- **Send link** for a video you recorded before you connected a server: Shuttle sends the saved
  file, your server makes the transcript from it, and the link is copied when it is ready.
  **Cancel** stops it and deletes the half-sent copy from your server.

### Security

- Passwords, card numbers, one-time codes, keys and tokens are hidden in steps, in the Pattern and
  in addresses, and blurred in step pictures. Email addresses too, unless you turn that off.
- A trim or cut hides the shared link until the trimmed video is in place, then the server deletes
  the parts you cut. People who opened the link before the trim may have seen the whole video.
- Shuttle talks only to your own server. It has no analytics and sends nothing to anyone else.

### Known limits

- Transcripts need your server and Cloudflare Workers AI. There is no transcription on your
  computer yet.
- In a tab video, Shuttle's control bar and camera bubble are part of the video.
- Transcription on real Workers AI, the real rate limits and `npm run setup` on a real Cloudflare
  account have only been tested against local stand-ins.
