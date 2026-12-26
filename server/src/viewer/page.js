// @ts-check
/**
 * The viewer page (screens.md 12.1 video, 12.2 steps-only). Server-rendered so it works without
 * JavaScript; viewer.js adds tabs, seek, search, step sync, speed and Copy for AI. Every value
 * from the video (title, transcript, steps, page addresses) is escaped by `html`. Page addresses
 * are text, never links; the one link out is the start address in the summary (http and https only). The video id never appears here, only the slug.
 */
import { html, raw } from '../html.js';
import { chaptersFrom } from './chapters.js';
import { documentHtml, formatDate, formatDuration, icon } from './layout.js';
import { playerHtml } from './player.js';
import { reportHtml } from './report.js';
import { ALMOST_READY, stateCard } from './states.js';
import { summaryHtml } from './summary.js';
import { cleanText } from './text.js';

/**
 * @typedef {{ startMs: number, endMs: number, text: string }} Cue
 * @typedef {{ language: string, cues: Cue[] }} TranscriptDoc
 * @typedef {{ index: number, instruction: string, videoMs: number|null, screenshot: string|null, pageUrl: string, section: string|null, note: string|null, said: string|null, box?: string|null }} StepView `box`: "x y width height" of the element, CSS px of the window
 * @typedef {{ width: number, height: number }|null} ShotSize
 */

/**
 * Steps from a parsed pattern.json, defensively (the file was checked on the way in, but only for
 * size and shape).
 * @param {any} pattern
 * @returns {StepView[]}
 */
export function stepsFromPattern(pattern) {
  if (!pattern || !Array.isArray(pattern.steps)) return [];
  return pattern.steps.slice(0, 300).map((/** @type {any} */ s, /** @type {number} */ i) => ({
    index: i + 1,
    instruction: cleanText(s && s.instruction, 300) || `Step ${i + 1}`,
    videoMs: s && Number.isSafeInteger(s.videoMs) && s.videoMs >= 0 ? s.videoMs : null,
    screenshot: s && typeof s.screenshot === 'string' && /^steps\/step-\d{2,3}\.webp$/.test(s.screenshot) ? s.screenshot : null,
    pageUrl: cleanText(s && s.page && s.page.url, 2048),
    // Optional author text (pattern-format.md): missing on Patterns from before sections and notes.
    section: optionalText(s && s.section, 80, true),
    note: optionalText(s && s.note, 500, false),
    said: optionalText(s && s.said, 600, false),
    box: boxText(s && s.target && s.target.bbox),
  }));
}

/**
 * The acted element's place in the picture, for the printout's zoomed crop (viewer.js).
 * @param {any} b `target.bbox`
 * @returns {string|null}
 */
function boxText(b) {
  if (!b || typeof b !== 'object') return null;
  const n = [b.x, b.y, b.width, b.height];
  return n.every((v) => Number.isSafeInteger(v) && Math.abs(v) < 100000) && b.width > 0 && b.height > 0 ? n.join(' ') : null;
}

/**
 * The width of the recorded window in CSS px, for the crop; null when unknown.
 * @param {any} pattern
 * @returns {string|null}
 */
export function windowText(pattern) {
  return shotSize(pattern) ? String(pattern.viewport.width) : null;
}

/**
 * An optional text field: cleaned, trimmed, null when missing or empty.
 * @param {unknown} s @param {number} max @param {boolean} oneLine a heading: line breaks become spaces
 * @returns {string|null}
 */
function optionalText(s, max, oneLine) {
  let t = cleanText(s, max);
  if (oneLine) t = t.replace(/\s+/g, ' ');
  t = t.trim();
  return t === '' ? null : t;
}

/**
 * Screenshot size from pattern.viewport (CSS px), so the page reserves the right space before the
 * lazy images load. Screenshots are at most 1600 px wide (STEP_SHOT_MAX_WIDTH).
 * @param {any} pattern
 * @returns {ShotSize}
 */
export function shotSize(pattern) {
  const vp = pattern && pattern.viewport;
  if (!vp || !Number.isSafeInteger(vp.width) || !Number.isSafeInteger(vp.height) || vp.width < 100 || vp.height < 100) return null;
  const w = Math.min(1600, vp.width);
  return { width: w, height: Math.round((vp.height * w) / vp.width) };
}

/**
 * @param {any} transcript parsed transcript.json
 * @returns {TranscriptDoc|null}
 */
export function transcriptFrom(transcript) {
  if (!transcript || !Array.isArray(transcript.cues)) return null;
  return {
    language: typeof transcript.language === 'string' && /^[A-Za-z]{2,3}(-[A-Za-z0-9]{2,8})*$/.test(transcript.language)
      ? transcript.language
      : 'en',
    cues: transcript.cues
      .filter((/** @type {any} */ c) => c && Number.isSafeInteger(c.startMs) && typeof c.text === 'string')
      .slice(0, 20000)
      .map((/** @type {any} */ c) => ({ startMs: c.startMs, endMs: c.endMs, text: cleanText(c.text, 2000) })),
  };
}

/**
 * The name the browser saves the steps file under: the title as plain file-name characters, then
 * "-steps.json" ("Create-an-R2-bucket-steps.json").
 * @param {string} title
 */
export function stepsFileName(title) {
  const base = title
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^A-Za-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60)
    .replace(/-+$/, '');
  return `${base || 'shuttle'}-steps.json`;
}

/**
 * "Copy for AI" (JS), the main button, with its no-JS link "Open text for AI" (screens.md 12.1).
 * @param {string} slug
 * @param {boolean} hasAi
 * @param {string} [size] extra button class
 */
function copyForAi(slug, hasAi, size = '') {
  if (!hasAi) return '';
  const cls = size ? `n-btn n-btn-primary ${size}` : 'n-btn n-btn-primary';
  return html`<button class="${cls}" type="button" data-copy-ai data-js hidden>${icon('agent')}<span>Copy for AI</span></button><a class="${cls}" href="/v/${slug}/ai.md" data-nojs>${icon('agent')}<span>Open text for AI</span></a>`;
}

/**
 * @param {TranscriptDoc|null} transcript
 * @param {boolean} [seekable] false on a page with no video: the times are text and nothing seeks
 */
function transcriptPanel(transcript, seekable = true) {
  let content;
  if (!transcript) {
    content = html`<p class="v-empty n-muted">The transcript isn't ready yet.</p>`;
  } else if (transcript.cues.length === 0) {
    content = html`<p class="v-empty n-muted">No speech found in this video.</p>`;
  } else {
    content = html`<div class="v-search" data-js hidden>
      <div class="v-search-row">
        <div class="n-input-wrap v-search-field">${icon('search')}<input class="n-input" type="search" placeholder="Search transcript" aria-label="Search transcript" aria-keyshortcuts="/" autocomplete="off" data-search></div>
        <button class="n-btn v-search-copy" type="button" data-copy-transcript>${icon('copy')}<span>Copy</span></button>
      </div>
      <div class="v-search-nav" data-search-nav hidden>
        <span class="v-search-count n-caption n-muted" aria-live="polite" data-search-count></span>
        <button class="n-iconbtn n-iconbtn-sm v-prev" type="button" aria-label="Previous match" title="Previous match" data-prev>${icon('chevron-down')}</button>
        <button class="n-iconbtn n-iconbtn-sm" type="button" aria-label="Next match" title="Next match" data-next>${icon('chevron-down')}</button>
      </div>
    </div>
    <ol class="n-transcript v-lines${seekable ? '' : ' v-lines-static'}" data-lines>${transcript.cues.map((c) =>
      seekable
        ? html`<li><button class="n-tline" type="button" data-ms="${c.startMs}"><span class="n-tline-time">${formatDuration(c.startMs)}</span><span class="n-tline-text">${c.text}</span></button></li>`
        : html`<li><div class="n-tline" data-ms="${c.startMs}"><span class="n-tline-time">${formatDuration(c.startMs)}</span><span class="n-tline-text">${c.text}</span></div></li>`,
    )}</ol>`;
  }
  return html`<section class="v-panel" id="panel-transcript" data-panel="transcript" aria-labelledby="h-transcript">
    <h2 class="n-subtitle v-panel-title" id="h-transcript" data-panel-title>Transcript</h2>
    ${content}
  </section>`;
}

/**
 * The steps in runs: a new run starts at each step that opens a section (and the first run starts
 * at step 1). A heading is not a list item, so each run is its own list that continues the numbering.
 * @param {StepView[]} steps
 * @returns {StepView[][]}
 */
function stepGroups(steps) {
  /** @type {StepView[][]} */
  const groups = [];
  for (const s of steps) {
    if (groups.length === 0 || s.section) groups.push([s]);
    else groups[groups.length - 1].push(s);
  }
  return groups;
}

/**
 * @param {string} slug
 * @param {StepView[]} steps
 * @param {{ hasAi: boolean, hasPatternMd: boolean, hasPatternJson: boolean, withVideo: boolean, titleVisible: boolean, shot: ShotSize, window: string|null, title: string }} o
 */
function stepsPanel(slug, steps, o) {
  return html`<section class="v-panel" id="panel-steps" data-panel="steps" aria-labelledby="h-steps"${o.window ? html` data-window="${o.window}"` : ''}>
    <h2 class="n-subtitle v-panel-title${o.titleVisible ? '' : ' n-vh'}" id="h-steps" data-panel-title>Steps</h2>
    <div class="v-steps-actions">
      ${o.withVideo ? copyForAi(slug, o.hasAi, 'n-btn-sm') : ''}
      ${o.hasPatternMd ? html`<a class="n-btn n-btn-sm" href="/v/${slug}/pattern.md">${icon('external')}<span>Open as text</span></a>` : ''}
      ${o.hasPatternJson ? html`<a class="n-btn n-btn-sm" href="/v/${slug}/pattern.json" download="${stepsFileName(o.title)}">${icon('download')}<span>Download steps file</span></a>` : ''}
    </div>
    ${stepGroups(steps).map((group, g) => html`${group[0].section ? html`<h3 class="v-section-title" id="section-${group[0].index}">${group[0].section}</h3>` : ''}<ol class="n-steps v-steps${g > 0 ? ' v-steps-cont' : ''}"${g > 0 ? html` start="${group[0].index}"` : ''} data-steps>${group.map(
      (s) => html`<li class="n-step" id="step-${s.index}"${s.videoMs !== null ? html` data-ms="${s.videoMs}"` : ''}>
        <div class="n-step-body">
          <p class="n-step-title">${s.instruction}</p>
          ${s.screenshot
            ? html`<a class="n-step-shot v-shot" href="/v/${slug}/${s.screenshot}" data-shot data-step="${s.index}"${s.box ? html` data-box="${s.box}"` : ''}><img src="/v/${slug}/${s.screenshot}" alt="${s.instruction}"${o.shot ? html` width="${o.shot.width}" height="${o.shot.height}"` : ''} loading="lazy" decoding="async"></a>`
            : html`<p class="v-step-nopic n-caption n-muted">No picture</p>`}${s.note ? html`
          <p class="v-step-note" role="note"><span class="v-note-label">Note: </span>${s.note}</p>` : ''}${s.said ? html`
          <p class="v-step-said"><span class="v-said-label">Said: </span>${s.said}</p>` : ''}
          ${s.pageUrl ? html`<p class="v-step-page n-caption"><span class="n-muted">Page: </span><span class="n-mono">${s.pageUrl}</span></p>` : ''}
          ${s.videoMs !== null && o.withVideo
            ? html`<div class="n-step-meta"><button class="n-tline-time v-step-time" type="button" data-ms="${s.videoMs}" aria-label="Play from ${formatDuration(s.videoMs)}">${formatDuration(s.videoMs)}</button></div>`
            : ''}
        </div>
      </li>`,
    )}</ol>`)}
  </section>`;
}

/**
 * The chapter list under the player: one row per chapter, a link to its section in the steps (so
 * it works without JavaScript); viewer.js turns a click into a seek.
 * @param {import('./chapters.js').Chapter[]} chapters
 */
function chapterList(chapters) {
  return html`<nav class="v-chapters" aria-labelledby="h-chapters">
        <h2 class="n-strong v-chapters-title" id="h-chapters">Chapters</h2>
        <ol class="v-chapter-list" data-chapters>${chapters.map(
          (c) => html`<li><a class="n-tline v-chapter" href="#section-${c.stepIndex}" data-chapter data-ms="${c.startMs}"><span class="n-tline-time">${formatDuration(c.startMs)}</span><span class="n-tline-text">${c.title}</span></a></li>`,
        )}</ol>
      </nav>`;
}

/**
 * @param {{
 *   slug: string, title: string, kind: 'video'|'steps', createdAt: number, durationMs: number,
 *   mediaType: string|null, mediaFinal?: boolean, hasPoster: boolean, files: Set<string>, allowDownload: boolean,
 *   transcript: TranscriptDoc|null, steps: StepView[], shot?: ShotSize,
 *   mediaRemoved?: boolean, window?: string|null, summary?: import('./summary.js').Summary|null, link?: string,
 *   report?: import('./report.js').Report|null
 * }} v `report`: a bug report's texts, above the summary (a bug report can be without steps). `mediaRemoved`: the server took the video away (retention) and kept the steps, so the page
 *   is the steps page with a notice. `summary` is the block under the title (summary.js), `window` the recorded
 *   window (`windowText`), and `link` the page's own address, which only shows on the printout.
 */
export function viewerDocument(v) {
  const { slug } = v;
  const hasAi = v.files.has('ai.md');
  const withVideo = v.kind === 'video' && !v.mediaRemoved;
  const hasSteps = v.steps.length > 0;
  const metaParts = [formatDate(v.createdAt)];
  if (withVideo) metaParts.push(formatDuration(v.durationMs));
  if (hasSteps || (!withVideo && !v.report)) metaParts.push(`${v.steps.length} ${v.steps.length === 1 ? 'step' : 'steps'}`);
  const stepsFirst = withVideo && hasSteps && !v.transcript;
  // A page with no video still shows what was said, as text, when the link has a transcript.
  const textTranscript = !withVideo && v.transcript !== null && v.transcript.cues.length > 0 ? v.transcript : null;
  const chapters = withVideo ? chaptersFrom(v.steps, v.durationMs) : [];
  const panelOpts = {
    hasAi,
    hasPatternMd: v.files.has('pattern.md'),
    hasPatternJson: v.files.has('pattern.json'),
    withVideo,
    titleVisible: withVideo || textTranscript !== null,
    shot: v.shot || null,
    window: v.window || null,
    title: v.title,
  };

  const header = html`<header class="v-head">
    <div class="v-head-text">
      <h1 class="n-title v-title">${v.title}</h1>
      <p class="v-meta n-muted">${metaParts.join(' · ')}</p>
    </div>
    <div class="v-actions">
      ${copyForAi(slug, hasAi)}
      ${v.allowDownload && withVideo ? html`<a class="n-btn" href="/v/${slug}/download">${icon('download')}<span>Download</span></a>` : ''}
      ${hasSteps || textTranscript || v.report ? html`<button class="n-btn" type="button" data-print data-js hidden>${icon('print')}<span>Print or save as PDF</span></button>` : ''}
    </div>
  </header>`;

  let main;
  if (withVideo) {
    const tabs = [
      html`<button class="v-tab" role="tab" type="button" id="tab-transcript" aria-controls="panel-transcript" data-tab="transcript">Transcript</button>`,
      hasSteps
        ? html`<button class="v-tab" role="tab" type="button" id="tab-steps" aria-controls="panel-steps" data-tab="steps">Steps <span class="n-pill">${v.steps.length}</span></button>`
        : '',
    ];
    const panels = [transcriptPanel(v.transcript), hasSteps ? stepsPanel(slug, v.steps, panelOpts) : ''];
    const lang = v.transcript ? v.transcript.language : 'en';
    main = html`<main class="v-main v-main-video">
    <section class="v-player-col" aria-label="Video">
      ${playerHtml({
        slug,
        durationMs: v.durationMs,
        hasPoster: v.hasPoster,
        captionsLanguage: v.files.has('captions.vtt') ? lang : null,
        chaptersLanguage: chapters.length > 0 ? lang : null,
        mediaType: v.mediaType,
        mediaFinal: v.mediaFinal !== false,
      })}
      ${stateCard({ iconName: 'timer', heading: ALMOST_READY.heading, text: ALMOST_READY.text, extra: raw(' data-fallback="processing" hidden') })}
      ${stateCard({
        iconName: 'warning',
        heading: "This video can't be played in this browser",
        text: 'Try opening the link in another browser, such as Chrome.',
        extra: raw(' data-fallback="error" hidden'),
      })}
      ${chapters.length > 0 ? chapterList(chapters) : ''}
    </section>
    <section class="v-side" aria-label="Transcript and steps" data-first="${stepsFirst ? 'steps' : 'transcript'}">
      <div class="n-tabs v-tabs" role="tablist" aria-label="Transcript and steps" data-tabs hidden>${stepsFirst ? [tabs[1], tabs[0]] : tabs}</div>
      ${stepsFirst ? [panels[1], panels[0]] : panels}
    </section>
  </main>`;
  } else {
    main = html`<main class="v-main v-main-steps">
    ${v.mediaRemoved
      ? html`<div class="v-notice" role="note">${icon('video-off')}<p>The video was removed to save space.${hasSteps || !v.report ? ' The steps are below.' : ''}</p></div>`
      : ''}
    ${hasSteps ? stepsPanel(slug, v.steps, panelOpts) : v.report ? '' : html`<p class="v-empty n-muted">${v.mediaRemoved ? 'There are no steps for this video.' : 'This Pattern has no steps yet.'}</p>`}
    ${textTranscript ? transcriptPanel(textTranscript, false) : ''}
  </main>`;
  }

  const dialog = html`<dialog class="n-dialog v-shot-dialog" aria-labelledby="shot-title" data-shot-dialog>
    <div class="v-shot-dialog-head">
      <h2 class="n-strong" id="shot-title" data-shot-title>Step screenshot</h2>
      <button class="n-iconbtn" type="button" aria-label="Close" title="Close" data-shot-close>${icon('close')}</button>
    </div>
    <img class="v-shot-full" alt="" data-shot-img>
  </dialog>`;

  const body = html`<div class="v-page${withVideo ? '' : ' v-page-steps'}">
  ${header}${reportHtml(v.report)}${summaryHtml(v.summary)}
  ${main}
  <footer class="v-foot n-caption n-muted">Shared with Shuttle${v.link ? html`<span class="v-print-only v-foot-link"> · ${v.link}</span>` : ''}</footer>
</div>
${dialog}`;
  // For an agent that reads only the HTML: the same steps as text and as data, behind the same gate.
  const head = html`${hasAi ? html`<link rel="alternate" type="text/markdown" href="/v/${slug}/ai.md" title="Text for AI">\n` : ''}${
    panelOpts.hasPatternJson ? html`<link rel="alternate" type="application/json" href="/v/${slug}/pattern.json" title="Steps file">\n` : ''}`;
  return documentHtml({ title: v.title, body, page: 'viewer', head });
}
