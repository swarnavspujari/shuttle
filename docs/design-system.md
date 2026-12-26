# Notions: the Thimble and Shuttle design system

Notions is the design system Thimble and Shuttle share with the family of Spool. Code: `src/ui/tokens.css`, `src/ui/base.css`, plus `thimble.css` or `shuttle.css`. Every class starts with `n-`. Specimen: `design/specimen.html`.

## Family story

A sewing box: Spool winds the thread, Thimble protects the hand that works it, Shuttle carries it across the loom. Each mark sits on the same graphite tile (22% corners, a 12% white hairline). Each object is drawn in its product's thread color with light-metal parts. One thread of that color leaves the object on the right and turns down into the bottom-right corner, with the same stroke, curve and end point in all three. Neutrals, type, spacing, radii, motion and icons are shared; only the thread color changes. Shuttle's mark is the exception to the right-hand thread: a heavy light play triangle with a coral record dot, whose stroke runs on into a cornflower thread tail curling out at the bottom left.

| Product | Thread | Fill | Text on light / dark |
|---|---|---|---|
| Spool | amber | `#ffb224` | `#8a5300` / `#ffc453` |
| Thimble | verdigris | `#34d1a5` | `#0a6f56` / `#4fe0b6` |
| Shuttle | cornflower | `#6fa3ff` | `#2357c4` / `#8fb8ff` |

## Principles

1. **Quiet until needed.** Neutral surfaces; the accent marks the one thing to do next.
2. **Plain words.** Name what the person sees, never how it works.
3. **Private by default, and say so.** Show where things stay: on this computer, or on your server.
4. **Same hand, every product.** A new screen reuses tokens and components before it adds any.
5. **Works for everyone.** AA contrast, visible focus, 24 px targets, reduced motion, high contrast themes.

## Tokens

Light and dark follow `prefers-color-scheme`. Tokens sit on `:root, :host` so in-page UI inside a shadow root gets them.

| Group | Tokens |
|---|---|
| Neutrals | `bg` `surface` `raised` `sunken` `text` `muted` `line` (decorative) `outline` (controls) `hover` `press` `skeleton` `ink`/`on-ink` (tooltip, toast) |
| Accent | `accent` (fill) `accent-hover` `accent-press` `on-accent` (dark ink) `accent-text` `accent-edge` `accent-tint` `accent-tint-soft` `focus` |
| Status | `success` `warn` `danger` + `-bg`; `on-danger` |
| Shuttle only | `rec` (dot) `rec-strong` (Record button) `on-rec` `rec-text` `rec-tint` |
| Type | caption 12/16, body 14/20, body-lg 16/24, subtitle 20/28, title 28/36, display 40/48; 400 and 600; system UI and mono stacks |
| Space | 2, 4, 8, 12, 16, 20, 24, 32, 40, 48, 64 |
| Radius | 4 keycap, 6 chip, 8 control, 12 card, 16 sheet, pill |
| Elevation | `shadow-1` raised, `shadow-2` popover, `shadow-3` dialog and in-page bars |
| Layers | 10 to 1300 in pages; `z-page-overlay` and `z-page-controls` near the top of any web page |

### Contrast (light / dark; every pair is in the specimen)

| Pair | Thimble | Shuttle | Needs |
|---|---|---|---|
| text on bg | 15.8 / 16.0 | same | 4.5 |
| muted on bg / sunken | 5.9 / 7.7, 5.5 / 8.0 | same | 4.5 |
| accent-text on bg | 5.6 / 11.3 | 6.0 / 9.3 | 4.5 |
| accent-text on accent-tint | 5.5 / 8.5 | 5.6 / 7.6 | 4.5 |
| on-accent on accent (hover, press) | 9.6 (10.8, 7.9) | 7.4 (8.7, 6.1) | 4.5 |
| text on success-bg | 15.1 / 13.1 | same | 4.5 |
| success / warn / danger on their bg | 4.7 / 8.2, 5.4 / 8.9, 5.2 / 6.8 | same | 4.5 |
| on-danger on danger | 5.9 / 8.2 | same | 4.5 |
| on-ink on ink | 15.2 / 12.6 | same | 4.5 |
| on-rec on rec-strong | | 5.3 / 5.3 | 4.5 |
| outline on bg / surface | 3.3 / 4.2, 3.6 / 3.9 | same | 3 |
| focus on bg | 5.6 / 11.3 | 6.0 / 9.3 | 3 |
| rec dot on bg | | 3.6 / 6.1 | 3 |

Bright accent fills always carry dark ink; where a boundary must read (switch, checkbox, trim frame) the edge uses `accent-edge` or `accent-text`. Progress bars always have a text label.

## Components

Shared (`base.css`): button (primary, secondary, quiet, danger, link; sm, md, lg; done, busy), icon button (sm, md, lg; pressed), keycap, switch, segmented control, text input, select, text area, checkbox, card, list row, notice (info, success, warn, danger), toast, tooltip, badge, pill, dot, progress, empty state, dialog, sheet, tabs, skeleton. State classes `is-hover`, `is-active` and `is-focus` mirror the pseudo-classes.

Thimble (`thimble.css`): picker outline and label chip, picker hint bar, result preview, kit checklist row.

Shuttle (`shuttle.css`): Record button, recording bar, countdown, camera bubble, timeline with trim handles and playhead, transcript line, step card, video player chrome.

## Icons

- 24 grid, 2 px padding, 1.75 stroke, round caps and joins, `currentColor`.
- Corners: 2.5 radius on containers, 1.5 to 2 on small parts.
- No fills, except deliberate dots (radius 1.1; 1.4 for "more").
- "Off" means a slash from top left to bottom right, cut 1.5 units clear of the shape.
- The pointer family: the pointer alone is a cursor; with a node it means agent, with rays a click, with corners pick.
- Use at 16, 20 (default) or 24 px, through `.n-icon .n-i-<name>` masks.

Set (classes in `base.css` for shared icons, product CSS for the rest):
- Shared (32): copy, check, close, chevron-down, chevron-right, arrow-up, arrow-down, arrow-left, arrow-right, settings, download, folder, link, lock, unlock, eye, eye-off, trash, info, warning, error, external, keyboard, search, more, grip, plus, undo, redo, clock, edit, agent.
- Thimble (11): page, pointer-pick, part, kit, image, table, list, code, network, bug, shield.
- Shuttle (40): record, stop, pause, play, replay, restart, camera, camera-off, mic, mic-off, screen, tab, window, trim (scissors), blur, transcript, steps, pattern, ai, library, send, timer, speed, captions, fullscreen, volume, volume-off, server, cloud-off, key, calendar-expiry, cursor-click, video, video-off, pin, print, check-steps, file-code, note, flag. Marks: logo, logo-16, logo-32, glyph; Shuttle also logo-mono.

## Motion

80, 120, 180, 240 ms. Arrivals use `ease-out` and departures `ease-in`; moves use `ease-move`. Nothing goes over 240 ms. The only loops are the busy spinner, the indeterminate bar, the skeleton and the breathing record dot. Reduced motion stops all of them and makes every change instant.

## Voice

Thimble: quick, quiet, trustworthy. Shuttle: warm, confident, a little cheeky about Loom. Short sentences, verbs first, numbers over adjectives.

| Do | Don't |
|---|---|
| Copied 1,284 words. Paste anywhere. | Content successfully extracted to clipboard. |
| Click the part you want. Esc to stop. | Select a DOM element. |
| Preparing your video. You can close this tab. | Transcoding upload… |
| Your first recording takes ten seconds. Loom would charge you for it. | Unlock premium recording features! |
| That address does not answer. Check the spelling. | Error 502: R2 bucket unreachable. |

### Banned words

| Never say | Say |
|---|---|
| DOM, HTML, scrape | page, text |
| accessibility tree, ARIA, selector | how the page is built, what you clicked |
| HAR, network log, console | what the page loaded, page errors |
| Markdown | clean text |
| R2, Worker, bucket, deploy | your server, your storage |
| upload, transcode | sending, preparing your video |
| SOP | Pattern, steps |
| signed URL, token | private link |
