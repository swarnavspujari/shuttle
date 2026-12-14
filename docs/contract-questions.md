# Contract questions

Gaps found while building against [contracts.md](contracts.md). Append-only, one section per
builder (contracts section 17). Each entry: what the contract says, what was found, what was done,
what is needed.

## B2 (recorder core)

1. **Screen mode: a desktop stream id cannot be used by the offscreen document (blocking for
   real screen recording).** Contracts 3.5 and 4: the control window calls
   `chrome.desktopCapture.chooseDesktopMedia` and passes the stream id to the offscreen document,
   which opens it with `getUserMedia({ chromeMediaSource: 'desktop' })`. Measured in Chromium
   (Playwright build): the id works in the page that called the picker and fails in the offscreen
   document ("AbortError: Error starting tab capture"). Chrome binds desktop stream ids to the
   requesting frame. `getDisplayMedia()` called in the offscreen document works (reason
   `DISPLAY_MEDIA` exists for that), but policy rule 18.13 forbids it. Built: the contract path
   (`captureById('desktop', …)` in `src/offscreen/media.js`) plus a source seam the e2e build uses
   to feed a generated screen; everything after the source (camera compositing, mix, recorder,
   upload) is tested for real. Needed, a decision: (a) allow `getDisplayMedia` only in
   `src/offscreen/media.js` (recorder window sends `sw/rec-start` with `streamId: null` and the
   offscreen document opens the picker; needs a manual check that the picker shows for an
   offscreen document), or (b) run the screen-mode recorder in the control window.
2. **The offscreen document has no `chrome.storage`.** Contract 16.7: `loadServer()` reads the
   origin from `chrome.storage.local.server`. The offscreen document (which does the live upload
   and all jobs) only has `chrome.runtime`. Needed from B6: `getApi()` must work there, e.g. setup
   also stores the origin in the IndexedDB `secrets` store (`{ name: 'serverOrigin' }`), which
   the e2e client already reads.
3. **Link settings at create time.** `POST /api/videos` takes `link` (password, expiry, download)
   but the offscreen document cannot read `settings` (same reason as 2) and `off/rec-begin` does
   not carry them. Built: videos are created with no password, no expiry, no download; the review
   page (B5) can `PATCH` them. Option: add `link` fields to `RecOptions`.
4. **`VideoRecord.remote.partSize` (added).** Finishing a live upload after Stop or a crash must
   use the part size the server gave at create. Added an optional `partSize` to `remote`
   (`src/shared/types.js`).
5. **Every source goes through the frame worker, and its timestamps come from the worker clock.**
   Contract 4.1 puts only screen mode through `compositor.worker.js` and stamps frames with
   `max(last + 1, trigger.timestamp)`. Measured: MediaRecorder starts the video at the first frame
   it gets and ends at the last, so a still tab (frames only on change) gave a 0.03 s file for 3 s
   of recording, with the picture ahead of the sound; mixing screen and camera timestamps gave
   files shorter than the recorded time. Built: all modes pass through the worker, which redraws
   the latest frame when nothing came for 100 ms and once at start, resume and stop; output
   timestamps use the worker clock. A camera frame makes an output frame when no screen frame did
   in the last 33 ms (not "no output"), otherwise camera jitter skipped a third of them.
6. **Tidy pass without mediabunny.** `vendor/mediabunny.js` moved to B5. `src/offscreen/prepare.js`
   has `remuxer.run` (null until it lands). Measured: Chromium's MP4 MediaRecorder output already
   has its duration in the header and seeks, so the review page can play `original.mp4` until then.
   WebM output (fallback) has no duration and needs the remux.
7. **Not built in this pass:** step capture (`sw/step-event` answers `accepted: false`,
   `off/step-add` answers `index: -1`), `render`, `stitch`, `publish` and `patch` jobs (they need
   `src/lib` and mediabunny), poster and waveform.

### B2 integration pass (after the merge of B1–B6)

- Item 1 resolved with option (b): the control window records screen mode itself
  (`recordScreenHere` in `src/offscreen/window-host.js`). `getDisplayMedia` stays forbidden.
- Item 2 resolved: `src/net/server-config.js` also keeps the server address in IndexedDB
  (`secrets` row `serverOrigin`); `getApi()` works in the offscreen document.
- Item 3 resolved: `off/rec-begin` carries `extras` (hide-emails, hide words, link expiry, download
  switch). A link password is not set at create; the link sheet sets it (`PATCH`).
- 409 has its own code, `E_SERVER_CONFLICT`.
- `off/recover` carries `closedVideoId`; `sw/rec-state` and `off/kick` are allowed from the
  recorder window. Review opens with `&from=stop` (what the review page reads).
- Key frames every 1 s (was 2 s), so a crash or a closed window loses about 2 s, not 4.
- Not covered: private fields in the top page are not blurred in screenshots of events that come
  from inside a cross-origin iframe (the frame's own private fields are; a cross-origin iframe seen
  from the top page is blurred whole).
