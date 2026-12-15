# Shuttle 0.3.0 recording and step-picture benchmark

Result: **no tested lever met the targets, so none was kept.** `src/` is unchanged. This file is the
evidence, and `bench/run.mjs` re-measures it (for example on a newer Chromium).

## 1. How to run

```powershell
$env:SHUTTLE_CHROMIUM_PATH = "$env:LOCALAPPDATA\ms-playwright\chromium-1254\chrome-win64\chrome.exe"
node bench/run.mjs --reps=2          # everything: reference + 8 video configs + step pictures
node bench/run.mjs --pictures-only   # about 10 s
node bench/run.mjs --video-only --configs=v0-baseline,v4-fps20 --reps=2
node bench/run.mjs --force-ref       # re-record the 8 Mbps reference (otherwise bench/out/ref-8m-high.mp4 is reused)
```

It drives the real extension (built into a temporary copy, patched there; `src/` is never touched)
against `bench/sop-fixture.html`: a 60 s, 1920x1080 SOP page (dense 12-14 px tables, a form typed
character by character, two page changes, a smooth scroll, a 5 s modal animation, 20 s of still
screen). One 60 s recording takes about 3.5 minutes. Final and original file sizes come from OPFS.
Quality is mean and 5th-percentile luma SSIM (`bench/ssim.js`) of the decoded final MP4 against a
reference recorded at 8 Mbps with 1 s key frames, at 66 matched timestamps found with a colour sync
marker. Three small-text crops per run are in `bench/out/crops/` (git-ignored). CPU is Chrome's
process CPU over the 60 s run (CDP `SystemInfo.getProcessInfo`), in a headless Chromium with the
software H.264 encoder. `bench/` is dev-only: `scripts/package.mjs` packages only `icons/`, `src/`,
`vendor/` and the manifest files.

## 2. Targets

| Track | Size | Quality |
|---|---|---|
| Video, `high` | at least 25% fewer MiB/min of `final.mp4` | mean SSIM at least baseline - 0.003; p5 SSIM at least baseline - 0.01; crops no worse |
| Step pictures | at least 20% fewer bytes per step | mean SSIM at least baseline - 0.005 (vs a PNG of the same processed capture) |

## 3. Configurations

Video (each recorded twice, `high`; `v0` and `v5` also at `standard`): `v0` baseline (30 fps, no
hint, default bitrate mode); `v1`/`v2` `contentHint` `detail`/`text` on the source and the
compositor track; `v3` `videoBitrateMode: 'variable'`; `v4`/`v6` `maxFrameRate` 20/15; `v5` detail +
variable + 20 fps; `v7` `high` bitrate cap 600 kbps instead of 1.2 Mbps. Pictures: WebP lossy 0.82
(baseline), 0.72, 0.77 and lossless; an `image/avif` canvas probe.

## 4. Results

### 4.1 Video (MiB/min = 2^20 bytes per minute; spread = max - min of the repetitions)

<!-- BENCH:VIDEO_TABLE_START -->
| Config | Quality | n | Final MiB/min (spread) | Orig MiB/min | Delta vs Base | Mean SSIM | p5 SSIM | Settled Text SSIM | Chrome CPU % | Verdict |
|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---|
| `ref-8m` (Reference (8 Mbps, 1 s KF, 30 fps)) | high | 1 | 11.15 (0.00) | 10.91 | — | 1.0000 (ref) | 1.0000 (ref) | — | 64.1 | REFERENCE |
| `v0-baseline` (Baseline (30 fps, hint=none, mode=default)) | high | 2 | 2.97 (0.20) | 2.73 | — | 0.9608 | 0.9359 | 0.9627 | 67.2 | BASELINE |
| `v0-baseline` (Baseline (30 fps, hint=none, mode=default)) | standard | 2 | 2.00 (0.04) | 1.76 | — | 0.9372 | 0.9049 | 0.9391 | 44.3 | BASELINE |
| `v1-hint-detail` (contentHint=detail (30 fps)) | high | 2 | 3.12 (0.00) | 2.88 | 5.3% | 0.9588 | 0.9228 | 0.9644 | 62.8 | FAIL (-5.3% smaller (need 25%), p5SSIM -0.0131) |
| `v2-hint-text` (contentHint=text (30 fps)) | high | 2 | 3.10 (0.02) | 2.86 | 4.6% | 0.9598 | 0.9333 | 0.9643 | 63.7 | FAIL (-4.6% smaller (need 25%)) |
| `v3-vbr` (videoBitrateMode=variable (30 fps)) | high | 2 | 3.06 (0.01) | 2.82 | 3.1% | 0.9597 | 0.9348 | 0.9641 | 68.6 | FAIL (-3.1% smaller (need 25%)) |
| `v4-fps20` (maxFrameRate=20 only) | high | 2 | 3.02 (0.04) | 2.78 | 2.0% | 0.9550 | 0.9136 | 0.9610 | 57.0 | FAIL (-2.0% smaller (need 25%), meanSSIM -0.0058, p5SSIM -0.0222) |
| `v5-all` (detail + variable + 20 fps) | high | 2 | 3.00 (0.01) | 2.76 | 1.1% | 0.9568 | 0.9207 | 0.9622 | 54.7 | FAIL (-1.1% smaller (need 25%), meanSSIM -0.0040, p5SSIM -0.0152) |
| `v5-all` (detail + variable + 20 fps) | standard | 2 | 1.96 (0.01) | 1.72 | -1.8% | 0.9337 | 0.8952 | 0.9394 | 35.7 | FAIL (1.8% smaller (need 25%), meanSSIM -0.0035) |
| `v6-fps15` (maxFrameRate=15 only) | high | 2 | 2.97 (0.06) | 2.73 | 0.1% | 0.9540 | 0.8991 | 0.9637 | 58.5 | FAIL (-0.1% smaller (need 25%), meanSSIM -0.0068, p5SSIM -0.0368) |
| `v7-bps600k` (high bitrate cap 600 kbps (30 fps)) | high | 2 | 2.21 (0.02) | 1.98 | -25.3% | 0.9449 | 0.8951 | 0.9563 | 76.3 | FAIL (meanSSIM -0.0159, p5SSIM -0.0408) |
<!-- BENCH:VIDEO_TABLE_END -->

Reading it: the baseline's size is not set by the 1.2 Mbps cap. The encoder spends about 0.4 Mbps on
this fixture (the 8 Mbps reference only about 1.5 Mbps), because most of it is still, so
`contentHint`, `videoBitrateMode` and the frame-rate cap change the size by less than the run-to-run
spread (about 3%). The one lever that does shrink the file, a lower bitrate cap, costs 0.016 mean
and 0.04 p5 SSIM (still text in the crops is only slightly softer, so the loss is in the motion). A lower frame rate lowers Chrome's CPU by about 15% (67% to 57%) but drops mean
SSIM by 0.004 to 0.007 and p5 by 0.015 to 0.037 (the reference runs at 30 fps, so part of that is
timing, not blur: the still-screen text crops at 20 fps look the same as the baseline's). `standard` is not made better or worse by any of it.

### 4.2 Step pictures

<!-- BENCH:PICTURE_TABLE_START -->
Reference PNG mean size (1600x900 processed): **421.1 KiB/step**.
Chrome `image/avif` canvas probe: **unsupported (fell back to `image/png`)**.

| Config | Mean KiB/step | Delta vs Base | Mean SSIM | Min SSIM | Delta SSIM | Encode ms | Verdict |
|---|---:|---:|---:|---:|---:|---:|---|
| `p0-baseline` (Baseline: WebP lossy q=0.82) | 92.7 | — | 0.9962 | 0.9945 | — | 103.9 | BASELINE |
| `p1-webp-q72` (WebP lossy q=0.72) | 76.9 | -17.1% | 0.9900 | 0.9817 | -0.0062 | 90.4 | FAIL (17.1% smaller, dSSIM -0.0062) |
| `p2-webp-lossless` (WebP lossless (VP8L, quality=1.0)) | 342.4 | 269.5% | 1.0000 | 1.0000 | +0.0038 | 45.6 | FAIL (-269.5% smaller, dSSIM 0.0038) |
| `p3-webp-q77` (WebP lossy q=0.77) | 82.4 | -11.0% | 0.9927 | 0.9857 | -0.0035 | 93.9 | FAIL (11.0% smaller, dSSIM -0.0035) |
<!-- BENCH:PICTURE_TABLE_END -->

Lossless WebP is 3.7x larger on this fixture (anti-aliased text on gradients and shadows), so a
"smaller of lossy and lossless" rule never picks it. Chrome 158 does not encode AVIF from a canvas.
Lowering the quality trades SSIM for size at about 0.00035 SSIM per percent of bytes; the 20% target
would need about -0.007, past the -0.005 limit.

## 5. Not verified

- Windows hardware H.264 encoder (Media Foundation): the pinned headless Chromium uses a software encoder (probably OpenH264). A
  hardware encoder may react differently to `contentHint` and `videoBitrateMode`.
- Real recordings with more motion than the fixture (the 600 kbps cap saves less there, and hurts more).

Run failures (none expected):

<!-- BENCH:FAILURES_START -->
None.
<!-- BENCH:FAILURES_END -->
