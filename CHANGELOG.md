# Changelog

All notable changes to Shuttle are in this file. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and the project follows
[Semantic Versioning](https://semver.org/).

## [Unreleased]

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
