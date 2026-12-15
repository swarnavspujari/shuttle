# Changelog

All notable changes to Shuttle are in this file. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and the project follows
[Semantic Versioning](https://semver.org/).

## [Unreleased]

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
