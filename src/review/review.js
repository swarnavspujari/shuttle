// @ts-check
/**
 * Review page (`review.html?id={videoId}`, screens.md 6): opens at Stop with the link already
 * copied; one editor for everything: player, trim and cuts, title, transcript, Pattern steps,
 * link settings and saving files.
 *
 * Writes only metadata (title, edits, step edits, a blurred step screenshot) and then sends
 * `off/kick`; the offscreen document renders, sends and publishes (contracts 8.1, 9.4).
 */

import { serverLinkOrNull } from '../lib/urls.js';
import { EDIT_SAVE_DELAY_MS, PATHS, UNDO_LIMIT } from '../shared/constants.js';
import { send } from '../shared/messaging.js';
import { ERR, MSG, TARGET } from '../shared/protocol.js';
import { loadSettings } from '../shared/settings.js';
import { getProgress, onProgress } from '../shared/state.js';
import { db, edits, net, opfs, sending, time, transcripts, ui } from './deps.js';
import { finalIsCurrent, saveCaptions, savePatternFolder, saveVideoFile, videoExtension } from './files.js';
import { mountReplayTools } from './check-panel.js';
import { followCopies } from './folder-ui.js';
import { openLinkSheet, storeRemote } from './link-sheet.js';
import { removeFromServer, retryRemoval } from './remove-remote.js';
import { createPlayer } from './player.js';
import { historyPush, historyRedo, historyStart, historyUndo } from './pure.js';
import { createServedCopy } from './served-copy.js';
import { createStepsTab } from './steps-tab.js';
import { createTimeline } from './timeline.js';
import { filmFrames } from './thumbs.js';
import { createTranscriptTab } from './transcript-tab.js';
import { button, emptyState, hideTooltip, isTypingTarget, notice, setButtonLabel, setTooltip, withTooltip } from './widgets.js';

/** @typedef {import('../shared/types.js').VideoRecord} VideoRecord */
/** @typedef {import('../shared/types.js').VideoInfo} VideoInfo */
/** @typedef {import('../shared/types.js').Edits} Edits */
/** @typedef {import('../shared/types.js').JobProgress} JobProgress */
/** @typedef {import('../shared/types.js').Transcript} Transcript */
/** @typedef {import('./transcript-tab.js').TranscriptView} TranscriptView */

const { h, icon, announce } = ui;

const params = new URLSearchParams(location.search);
const videoId = params.get('id') ?? '';
const root = h('div', { class: 'rv-page' });
document.body.append(root);

/**
 * Asks for this video's jobs (render, send, publish). The service worker opens the offscreen
 * document when it is closed. Resolves false when the request could not be delivered.
 * @returns {Promise<boolean>}
 */
const requestJobs = () => send(TARGET.SW, MSG.JOB_KICK, { videoId }).then(() => true, () => false);
const kick = () => void requestJobs();
/** No sign of the render this long after the request: say so, with "Try again". */
const SAVE_WATCH_MS = 20_000;
const openLibrary = () => location.assign(chrome.runtime.getURL(PATHS.library));
/** The configured server's origin ('' when none): a link is only opened or copied on this origin. */
let serverOrigin = '';
/** @param {string|null|undefined} link @returns {string|null} The link when it is safe to use. */
const safeLink = (link) => serverLinkOrNull(link, serverOrigin);
const openSetup = () => void chrome.tabs.create({ url: chrome.runtime.getURL(PATHS.setup) });

void main().catch((error) => {
  console.error(error);
  ui.showToast('Something went wrong. Try again.');
});

async function main() {
  const [video, api, settings] = await Promise.all([db.getVideo(videoId), net.getApi(), loadSettings()]);
  serverOrigin = api?.origin ?? '';
  if (!video) {
    /** @type {VideoInfo|null} */
    let info = null;
    if (api) info = await api.getVideo(videoId).catch(() => null);
    if (info) renderServerOnly(info);
    else renderNotFound();
    return;
  }
  document.title = `${video.title || 'Review'} - Shuttle`;
  await renderReview(video, !!api, settings.copyLinkOnStop);
}

function renderNotFound() {
  document.title = 'Review - Shuttle';
  root.replaceChildren(
    appbarShell(null),
    h(
      'main',
      { class: 'rv-main rv-main-single' },
      emptyState({
        icon: 'warning',
        title: "This video isn't on this computer.",
        action: button({ label: 'Open library', variant: 'primary', onClick: openLibrary }),
      }),
    ),
  );
}

/** @param {VideoInfo} info */
function renderServerOnly(info) {
  document.title = `${info.title} - Shuttle`;
  const titleEl = h('h1', { class: 'rv-title-static n-subtitle' }, info.title);
  const settingsBtn = button({ label: 'Link settings', icon: 'settings' });
  settingsBtn.addEventListener('click', () => void openLinkSheet({
    video: null, info, origin: serverOrigin, returnFocus: settingsBtn, onSetup: openSetup,
    // The link can be a new one now, or off.
    onChange: (fresh) => {
      info = fresh;
      copy.disabled = !link();
    },
  }));
  const link = () => (info.revoked ? null : safeLink(info.link));
  const copy = button({ label: 'Copy link', icon: 'link', variant: 'primary', onClick: () => void copyLink(link(), copy) });
  copy.disabled = !link();
  root.replaceChildren(
    appbarShell(h('div', { class: 'rv-appbar-title' }, titleEl), copy, settingsBtn),
    h(
      'main',
      { class: 'rv-main rv-main-single' },
      notice({ tone: 'info', text: 'Trimming needs the original file, which isn\'t on this computer.' }),
      h(
        'div',
        { class: 'n-card n-card-pad rv-server-only' },
        h('p', {}, `${time.formatDuration(info.durationMs)} · On your server only`),
        button({
          label: 'Watch on your server',
          icon: 'external',
          onClick: () => {
            const url = safeLink(info.link);
            if (url) void chrome.tabs.create({ url });
          },
        }),
      ),
    ),
  );
}

/**
 * The Appbar row: logo, "Library", then the given parts.
 * @param {HTMLElement|null} middle
 * @param {...HTMLElement} actions
 * @returns {HTMLElement}
 */
function appbarShell(middle, ...actions) {
  const back = button({ label: 'Library', icon: 'chevron-down', variant: 'quiet', className: 'rv-back', onClick: openLibrary });
  back.setAttribute('aria-label', 'Back to library');
  return h(
    'header',
    { class: 'n-appbar rv-appbar' },
    h(
      'div',
      { class: 'n-appbar-inner rv-appbar-inner' },
      h('img', { class: 'n-glyph', src: '../../icons/logo.svg', alt: 'Shuttle' }),
      back,
      middle ?? h('span', { class: 'n-spacer' }),
      ...actions,
    ),
  );
}

/**
 * The file the player plays, on the original's timeline: the tidied copy while it has no edits,
 * else the kept seekable copy (`preview.mp4`, for H.264 recorded in WebM, which Chrome cannot
 * seek in), else the original. `final.*` and the original can be in different containers.
 * @param {VideoRecord} video
 * @returns {Promise<File|null>}
 */
async function seekableFile(video) {
  const final = video.finalEditsVersion === 0 ? await opfs.getFile(video.id, `final.${videoExtension(video)}`) : null;
  return final ?? (await opfs.getFile(video.id, 'preview.mp4')) ?? (await opfs.getFile(video.id, 'original'));
}

/**
 * @param {string|null} link
 * @param {HTMLElement} btn
 */
async function copyLink(link, btn) {
  const safe = safeLink(link);
  if (!safe) return;
  const ok = await ui.copyText(safe);
  if (!ok) {
    ui.showToast("Couldn't copy. Click the page, then try again.");
    return;
  }
  announce('Link copied');
  setButtonLabel(btn, 'Copied', 'check');
  btn.setAttribute('data-done', '');
  setTimeout(() => {
    setButtonLabel(btn, 'Copy link', 'link');
    btn.removeAttribute('data-done');
  }, 2000);
}

/**
 * @param {VideoRecord} initial
 * @param {boolean} hasServer
 * @param {boolean} copyOnStop
 */
async function renderReview(initial, hasServer, copyOnStop) {
  let video = initial;
  /** The connected server when it is the one this link is on: another one gets nothing of the video. */
  const linkApi = async () => {
    const api = await net.getApi();
    const origin = video.remote?.origin;
    return api && origin && origin !== api.origin ? null : api;
  };
  const isVideo = video.kind === 'video';
  // A steps capture with narration has a transcript but no video to seek in.
  const narrated = !isVideo && video.transcript.wanted;
  const d = video.durationMs;
  /** @type {JobProgress|null} */
  let progress = await getProgress(videoId);
  /** @type {Transcript|null} raw transcript in original time */
  let rawTranscript = null;
  /** This video's jobs: whether a "Send link" is running, waiting or failed. */
  let jobs = await db.listJobs(videoId);
  const sendInfo = () => sending.sendState({ hasServer, recording: video.state === 'recording', failed: video.state === 'failed', hasRemote: !!video.remote, ready: sending.linkReady(video, jobs), jobs });
  let lastSend = sendInfo().state;
  /** The copy in the owner's folder. */
  const copies = await followCopies(() => {
    renderStatus();
    renderNotices();
  });

  // Edits and their history --------------------------------------------------------------------------
  let history = historyStart(isVideo ? edits.normalizeEdits(video.edits, d) : video.edits, UNDO_LIMIT);
  let saveTimer = 0;
  let savePending = false;
  let saveState = /** @type {'idle'|'waiting'|'saving'} */ ('idle');
  // True when saved edits got no render (the request was lost or nothing answered in time).
  let saveStuck = false;
  let watchTimer = 0;
  // The link stops playing the untrimmed copy at the first trim, and says so once (T-15).
  /** @type {HTMLElement|null} */
  let cutNotice = null;
  const newServedCopy = () => createServedCopy({ videoId, db, getApi: linkApi, hasChanges: edits.hasChanges });
  let servedCopy = newServedCopy();
  const followServedCopy = (/** @type {Edits} */ e) =>
    void servedCopy.update(e).then((result) => {
      if (result === 'removed') {
        cutNotice = notice({
          tone: 'info',
          text: 'The video was removed from your server to save space. Your edits stay on this computer; steps and notes still update the link.',
        });
        renderNotices();
        return;
      }
      if (result !== 'notice') return;
      cutNotice = notice({
        tone: 'warn',
        text: 'Anyone who opened this link before your trim may have seen the whole video. From now on, the link shows only the trimmed video.',
      });
      renderNotices();
    });

  // Appbar ---------------------------------------------------------------------------------------------
  const titleInput = /** @type {HTMLInputElement} */ (
    h('input', {
      class: 'n-input rv-title',
      type: 'text',
      maxlength: '120',
      placeholder: 'Name this video',
      'aria-label': 'Video title',
      spellcheck: 'false',
    })
  );
  /** The title as last put in the field: only what the owner changed is saved. */
  let titleShown = '';
  const showTitle = () => {
    titleShown = video.title;
    titleInput.value = video.title;
    document.title = `${video.title || 'Review'} - Shuttle`;
  };
  showTitle();
  const statusLine = h('p', { class: 'rv-status n-caption' });
  const copyBtn = button({ label: 'Copy link', icon: 'link', variant: 'primary', onClick: () => void onCopyLink() });
  withTooltip(copyBtn, 'Copy link');
  const settingsBtn = button({ label: 'Link settings', icon: 'settings' });
  settingsBtn.addEventListener('click', () =>
    void openLinkSheet({
      video,
      returnFocus: settingsBtn,
      onSetup: openSetup,
      onChange: () => void reload(),
      onRemove: sendInfo().cancellable ? undefined : () => void onRemoveRemote(),
    }),
  );
  // "Send link": a video recorded before the server was connected has no link yet.
  const sendBtn = button({ label: 'Send link', icon: 'send', variant: 'primary', onClick: () => void onSend() });
  const cancelBtn = button({ label: 'Cancel', icon: 'close', onClick: () => void onCancelSend() });
  cancelBtn.setAttribute('aria-label', 'Cancel sending');
  withTooltip(cancelBtn, 'Stop sending. The video stays on this computer.');
  const saveBtn = button({ label: 'Save file', icon: 'download', iconAfter: 'chevron-down', className: 'rv-save-btn' });
  saveBtn.setAttribute('aria-haspopup', 'menu');
  saveBtn.addEventListener('click', () => openSaveMenu());

  const appbar = appbarShell(
    h('div', { class: 'rv-appbar-title' }, titleInput, statusLine),
    sendBtn,
    cancelBtn,
    copyBtn,
    settingsBtn,
    saveBtn,
  );

  const notices = h('div', { class: 'rv-notices' });
  const left = h('div', { class: 'rv-left' });
  const right = h('div', { class: 'rv-right' });
  root.replaceChildren(appbar, h('main', { class: 'rv-main' }, notices, h('div', { class: 'rv-grid' }, left, right)));

  // Title ----------------------------------------------------------------------------------------------
  const saveTitle = async () => {
    const next = titleInput.value.trim().slice(0, 120);
    // Not changed here: the stored one can be another by now (an automatic title gets hidden).
    if (!next || titleInput.value === titleShown) {
      showTitle();
      return;
    }
    if (next === video.title) return;
    video = await db.updateVideo(videoId, (rec) => ({
      ...rec,
      title: next,
      titleEdited: true,
      patternVersion: rec.patternVersion + 1,
    }));
    titleShown = next;
    document.title = `${next} - Shuttle`;
    announce('Title saved');
    kick();
    const api = await linkApi();
    if (api && video.remote) {
      await api.updateVideo(videoId, { title: next }).catch(async (e) => {
        if (e?.code === ERR.E_SERVER_UNREACHABLE) await db.queuePatch(videoId, { title: next });
      });
    }
  };
  titleInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      titleInput.blur();
    } else if (e.key === 'Escape') {
      e.preventDefault();
      showTitle();
      titleInput.blur();
    }
  });
  titleInput.addEventListener('blur', () => void saveTitle());

  // Link -----------------------------------------------------------------------------------------------
  const linkOf = () => (video.remote && !video.remote.revoked ? safeLink(video.remote.link) : null);
  const onCopyLink = async () => {
    const link = linkOf();
    if (!link) return;
    await copyLink(link, copyBtn);
  };

  // Send link ------------------------------------------------------------------------------------------
  // The page that asked copies the link when it is ready, also after a reload (the flag is kept in
  // this tab's history entry).
  const askedHere = () => !!(/** @type {any} */ (window.history.state)?.shuttleSendAsked);
  const setAsked = (/** @type {boolean} */ on) =>
    window.history.replaceState({ ...(/** @type {any} */ (window.history.state) ?? {}), shuttleSendAsked: on }, '');
  const onSend = async () => {
    setAsked(true);
    sendBtn.disabled = true;
    const ok = await send(TARGET.SW, MSG.JOB_SEND, { videoId, cancel: false }).then(() => true, () => false);
    sendBtn.disabled = false;
    if (!ok) {
      ui.showToast("Couldn't start sending. Try again.");
      return;
    }
    announce('Sending to your server');
    await reload();
  };
  const onCancelSend = async () => {
    setAsked(false);
    cancelBtn.disabled = true;
    const ok = await send(TARGET.SW, MSG.JOB_SEND, { videoId, cancel: true }).then(() => true, () => false);
    cancelBtn.disabled = false;
    await reload();
    if (!ok) {
      ui.showToast("Couldn't stop sending. Try again.");
      return;
    }
    ui.showToast('Sending stopped. The video is still on this computer.');
    sendBtn.focus();
  };
  const onRemoveRemote = async () => {
    if (!(await removeFromServer(videoId))) return;
    setAsked(false);
    // What this page knew about the served copy was about the old link.
    servedCopy = newServedCopy();
    cutNotice = null;
    await reload();
    renderSave();
    sendBtn.focus();
  };
  /** After a change: when the send this page asked for is done, the link goes on the clipboard. */
  const followSend = async () => {
    const now = sendInfo().state;
    const before = lastSend;
    lastSend = now;
    if (now !== 'sent' || before === 'sent' || !askedHere()) return;
    setAsked(false);
    const link = linkOf();
    if (!link) return;
    const ok = await ui.copyText(link);
    if (ok) {
      announce('Link copied');
      ui.showToast('Link copied. Paste it anywhere.');
    } else ui.showToast('Your link is ready.', { action: { label: 'Copy link', onClick: () => void onCopyLink() } });
  };

  // Nothing was recorded (an empty or unreadable file): the only thing to do is delete it.
  const onDeleteFailed = async () => {
    const yes = await ui.confirmDialog({
      title: 'Delete this recording?',
      body: video.remote
        ? "This deletes it from this computer and from your server. The link stops working. This can't be undone."
        : "This deletes it from this computer. This can't be undone.",
      confirmLabel: 'Delete',
      cancelLabel: 'Cancel',
      danger: true,
    });
    if (!yes) return;
    const ok = await send(TARGET.SW, MSG.JOB_DELETE, { videoId, origin: null }).then(() => true, () => false);
    if (!ok) {
      ui.showToast('Something went wrong. Try again.');
      return;
    }
    openLibrary();
  };

  // Notices (6.7) ----------------------------------------------------------------------------------------
  const renderNotices = () => {
    /** @type {HTMLElement[]} */
    const list = [];
    if (video.state === 'failed') {
      list.push(notice({
        tone: 'error',
        text: "Nothing was recorded, so there's no video to keep. Delete it and record again.",
        action: { label: 'Delete', onClick: () => void onDeleteFailed() },
      }));
    }
    if (video.state === 'recovered') {
      list.push(notice({ tone: 'warn', text: `This video was cut short when Chrome closed. Everything up to ${time.formatDuration(d)} is saved.` }));
    }
    const reasons = {
      'tab-closed': notice({ tone: 'info', text: 'Recording stopped because the tab was closed. Everything up to then is saved.' }),
      'source-ended': notice({ tone: 'info', text: 'Recording stopped because sharing was ended in Chrome.' }),
      limit: notice({ tone: 'info', text: 'Videos can be up to 2 hours long, so recording stopped at 2:00:00.' }),
      'disk-low': notice({ tone: 'warn', text: 'Recording stopped because this computer is almost out of space. Everything up to then is saved.' }),
    };
    const reason = video.stopReason && video.stopReason !== 'stopped' ? reasons[video.stopReason] : null;
    if (reason) list.push(reason);
    if (video.warnings.includes('mic-silent')) {
      list.push(notice({ tone: 'warn', text: "We didn't hear any sound from your microphone in this video." }));
    }
    if (video.warnings.includes('mic-lost')) {
      list.push(notice({ tone: 'warn', text: 'Your microphone was disconnected, so the rest of this recording has no narration.' }));
    }
    if (cutNotice) list.push(cutNotice);
    if (sending.removalState(jobs) === 'waiting' && !video.remote) {
      list.push(notice({ tone: 'warn', text: sending.removalText(jobs, serverOrigin), action: { label: 'Try again', onClick: () => void retryRemoval(videoId) } }));
    }
    list.push(...copies.notices(videoId));
    const sendNow = sendInfo();
    if (sendNow.state === 'waiting' || sendNow.state === 'failed') {
      const problem = sending.sendProblem(sendNow.code);
      const action =
        problem.action === 'setup'
          ? { label: 'Set up your server', onClick: openSetup }
          : problem.action === 'retry'
            ? { label: 'Try again', onClick: () => void onSend() }
            : undefined;
      list.push(notice({ tone: sendNow.state === 'failed' ? 'error' : 'warn', text: problem.text, action }));
    }
    notices.replaceChildren(...list);
  };

  // Status line ----------------------------------------------------------------------------------------
  const renderStatus = () => {
    const r = video.remote;
    /** @type {(Node|string)[]} */
    const parts = [];
    const sep = () => h('span', { class: 'rv-sep', 'aria-hidden': 'true' }, ' · ');
    const preparing = saveState !== 'idle' && edits.hasChanges(history.present) && video.finalEditsVersion !== video.editsVersion;
    if (r) {
      if (r.revoked) parts.push(h('span', { class: 'rv-off' }, 'Link off'));
      else if (r.hasPassword) parts.push(h('span', { class: 'rv-status-part' }, icon('lock'), 'Password'));
      else parts.push('Private link');
      if (!r.revoked) {
        parts.push(sep(), r.hasPassword ? 'People with the password can watch' : 'Anyone with the link can watch');
        if (r.expiresAt) parts.push(sep(), `Stops working ${time.formatDate(Date.parse(r.expiresAt), Date.now())}`);
      }
    }
    const bytes = progress?.sending;
    const sendNow = sendInfo();
    /** @type {Node|string|null} */
    let send = null;
    if (preparing && progress?.preparing) send = 'Preparing your video…';
    else if (bytes && bytes.totalBytes > 0) {
      send = `Sending to your server… ${Math.floor((bytes.sentBytes / bytes.totalBytes) * 100)}%`;
    } else if (sendNow.state === 'sending') send = 'Sending to your server…';
    else if (!r && !sendNow.cancellable && sending.removalState(jobs) !== 'none') send = 'Kept on this computer. Removing from your server…';
    else if (sendNow.state === 'send' && video.keepHere) send = 'Kept on this computer';
    else if (sendNow.state === 'send' || sendNow.state === 'failed') send = 'Not sent';
    else if (sendNow.state === 'waiting' || (hasServer && (progress?.server === 'offline' || progress?.server === 'auth'))) {
      send = h('span', { class: 'rv-status-part' }, icon('cloud-off'), 'Waiting for your server…');
    } else if (r && sending.linkReady(video, jobs)) send = h('span', { class: 'rv-status-part rv-sent' }, 'Sent', icon('check'));
    if (send) {
      if (parts.length) parts.push(sep());
      parts.push(send);
    }
    const copy = copies.badge(videoId);
    if (copy) parts.push(...(parts.length ? [sep()] : []), copy);
    statusLine.replaceChildren(...parts);
    statusLine.hidden = parts.length === 0;

    // Copy link: disabled without a link; "Send link" takes its place while there is none to
    // copy; "Save file" leads when there is no server.
    const link = linkOf();
    sendBtn.hidden = sendNow.state !== 'send';
    cancelBtn.hidden = !sendNow.cancellable;
    // While a send runs or waits, the link leads to a video that is not all there yet.
    copyBtn.hidden = !hasServer || sendNow.state === 'send' || sendNow.cancellable;
    copyBtn.setAttribute('aria-disabled', String(!link));
    setTooltip(copyBtn, link ? 'Copy link' : r?.revoked ? 'This link is off.' : 'Your link appears when your server can be reached.');
    saveBtn.classList.toggle('n-btn-primary', !hasServer);
  };

  // Save file menu -------------------------------------------------------------------------------------
  const openSaveMenu = () => {
    hideTooltip();
    const ext = videoExtension(video);
    /** @type {{ label: string, icon?: string, onSelect: () => void, disabled?: boolean }[]} */
    const items = [];
    if (isVideo && video.state !== 'failed') {
      const ready = finalIsCurrent(video);
      items.push({
        label: ready ? `Video (.${ext})` : `Video (.${ext}) · Preparing your video…`,
        icon: 'video',
        disabled: !ready,
        onSelect: () => void saveVideoFile(video),
      });
    }
    if (stepsTab.hasPattern()) items.push({ label: 'Pattern (folder)', icon: 'folder', onSelect: () => void savePatternFolder(video, editedTranscript()) });
    const t = editedTranscript();
    if (t && t.cues.length > 0) items.push({ label: 'Captions (.vtt)', icon: 'captions', onSelect: () => void saveCaptions(video, t) });
    if (copies.folderName() && video.state !== 'failed') items.push({ label: 'Save to your folder', icon: 'folder', onSelect: () => void copies.save(videoId) });
    ui.openMenu(saveBtn, items);
  };

  // Transcript --------------------------------------------------------------------------------------------
  const loadTranscript = async () => {
    const segs = (await db.getSegments(videoId)).map((s) => s.result).filter((r) => r !== null);
    rawTranscript = segs.length > 0 ? transcripts.stitchSegments(/** @type {any} */ (segs), d) : null;
  };
  /** @returns {Transcript|null} */
  const editedTranscript = () =>
    rawTranscript ? transcripts.mapTranscript(rawTranscript, history.present, d) : null;

  /** @returns {TranscriptView} */
  const transcriptView = () => {
    const t = editedTranscript();
    const tp = progress?.transcript;
    const st = tp?.state && tp.state !== 'none' ? tp.state : video.transcript.state;
    const base = { transcript: t, done: tp?.done ?? video.transcript.done, total: tp?.total ?? video.transcript.total, retryAt: tp?.retryAt ?? null };
    if (!hasServer && !t) return { ...base, state: 'no-server' };
    // Recorded before the server was connected: the transcript is written when it is sent.
    if (!video.transcript.wanted && !t && !video.remote) return { ...base, state: 'not-sent' };
    if (!video.transcript.wanted && !t) return { ...base, state: 'no-sound' };
    // Taken off the server before the transcript was done: the rest is written if it is sent again.
    if (video.keepHere && st !== 'done') return { ...base, state: t && t.cues.length > 0 ? 'done' : 'not-sent' };
    if (st === 'limit') return { ...base, state: 'limit', retryAt: base.retryAt ?? time.nextUtcMidnight(Date.now()) };
    if (st === 'failed') return { ...base, state: 'failed' };
    if (st === 'running') return { ...base, state: 'writing' };
    if (t && t.cues.length > 0) return { ...base, state: 'done' };
    if (st === 'done') return { ...base, state: 'no-speech' };
    return { ...base, state: 'writing' };
  };

  // Player and timeline ----------------------------------------------------------------------------------
  /** @type {ReturnType<typeof createPlayer>|null} */
  let player = null;
  /** @type {File|null} The file the player plays. */
  let playing = null;
  /** @type {ReturnType<typeof createTimeline>|null} */
  let timeline = null;
  const transcriptTab = isVideo || narrated
    ? createTranscriptTab({
        seekEdited: isVideo ? (ms) => player?.seekEdited(ms) : null,
        onSetup: openSetup,
        onRetry: () => void send(TARGET.SW, MSG.JOB_RETRY, { videoId, job: 'transcribe' }).catch(() => undefined),
      })
    : null;

  const bigShot = h('div', { class: 'rv-bigshot n-step-shot' });
  // Typed or chosen on the Steps tab and not asked for yet: the page can go away before the save is
  // done. The request goes first then; it reads the stored video after the save that has started.
  let typed = false;
  const catchUp = () => void send(TARGET.SW, MSG.JOB_KICK, { videoId: null }).catch(() => undefined);
  const stepsTab = createStepsTab({
    video: () => video,
    transcript: editedTranscript,
    seek: isVideo ? (ms) => player?.seekOriginal(ms) : null,
    onChanged: async (saved) => {
      video = saved ?? (await db.updateVideo(videoId, (rec) => ({ ...rec, patternVersion: rec.patternVersion + 1 })));
      typed = false;
      kick();
    },
    onExpandedShot: isVideo
      ? undefined
      : (shot) => bigShot.replaceChildren(...(shot ? [h('img', { src: shot.url, alt: shot.alt })] : [])),
    onCount: (n) => {
      stepsCount.textContent = String(n);
    },
  });

  for (const type of ['input', 'click']) stepsTab.el.addEventListener(type, () => (typed = true), true);
  window.addEventListener('pagehide', () => {
    if (typed) catchUp();
  });
  if (sending.hasUnsent(video)) catchUp();

  const applyEdits = (/** @type {Edits} */ e) => {
    player?.setEdits(e);
    timeline?.setEdits(e);
    timeline?.setHistory({ canUndo: history.past.length > 0, canRedo: history.future.length > 0 });
    transcriptTab?.update(transcriptView());
    player?.setCues(editedTranscript()?.cues ?? null);
    stepsTab.refresh();
  };

  /** True when the stored file shows the saved edits (or there is nothing to render). */
  const renderCurrent = () =>
    video.finalEditsVersion === video.editsVersion || (!edits.hasChanges(video.edits) && video.finalEditsVersion <= 0);
  const statusText = () => {
    if (!hasServer || video.keepHere) return 'Changes are saved on this computer.';
    if (saveState === 'waiting' || saveState === 'saving') return 'Saving your changes…';
    if (saveStuck || progress?.edit === 'failed') return '';
    const changed = edits.hasChanges(history.present);
    if (changed && progress?.edit === 'saved') return 'Changes saved. The link shows the trimmed video.';
    if (history.past.length === 0 && history.future.length === 0) return '';
    if (!changed && progress?.edit !== 'saving' && renderCurrent()) return 'Changes saved.';
    if (progress?.edit === 'saving' && renderCurrent() && (progress.server === 'offline' || progress.server === 'auth')) {
      return 'Changes saved on this computer. They go to your server when it can be reached.';
    }
    return 'Saving your changes…';
  };
  /** Asks for the render again ("Try again"). */
  const retrySave = async () => {
    saveStuck = false;
    renderSave();
    const failed = progress?.edit === 'failed';
    const ok = failed
      ? await send(TARGET.SW, MSG.JOB_RETRY, { videoId, job: 'render' }).then(() => true, () => false)
      : await requestJobs();
    watchSave(ok);
  };
  /**
   * After a render was asked for: when the request failed, or no render shows up in time, the
   * status says so and offers "Try again" instead of saving forever.
   * @param {boolean} delivered
   */
  const watchSave = (delivered) => {
    clearTimeout(watchTimer);
    if (!delivered) {
      saveStuck = true;
      renderSave();
      return;
    }
    watchTimer = window.setTimeout(async () => {
      await reload();
      const waiting = statusText() === 'Saving your changes…' && progress?.edit !== 'saving';
      if (waiting && !renderCurrent()) {
        saveStuck = true;
        renderSave();
        sayStatus();
      }
    }, SAVE_WATCH_MS);
  };
  const renderSave = () => {
    const text = statusText();
    timeline?.setStatus(text);
    /** @type {string|null} */
    let problem = null;
    if (progress?.edit === 'failed') problem = "Couldn't prepare the trimmed video. Your original is safe.";
    else if (saveStuck) problem = "Couldn't save your changes to the video yet. Your original is safe.";
    timeline?.setNotice(
      problem ? notice({ tone: 'error', text: problem, action: { label: 'Try again', onClick: () => void retrySave() } }) : null,
    );
    renderStatus();
  };
  let lastSaid = '';
  const sayStatus = () => {
    const text = statusText();
    if (text && text !== lastSaid) announce(text);
    lastSaid = text;
  };

  const scheduleSave = () => {
    followServedCopy(history.present);
    savePending = true;
    saveState = 'waiting';
    renderSave();
    clearTimeout(saveTimer);
    saveTimer = window.setTimeout(() => void saveEdits(), EDIT_SAVE_DELAY_MS);
  };
  const saveEdits = async () => {
    const e = history.present;
    saveState = 'saving';
    video = await db.updateVideo(videoId, (rec) => ({ ...rec, edits: e, editsVersion: rec.editsVersion + 1 }));
    savePending = false;
    saveState = 'idle';
    saveStuck = false;
    renderSave();
    sayStatus();
    watchSave(await requestJobs());
  };
  window.addEventListener('beforeunload', (e) => {
    if (savePending) {
      e.preventDefault();
      void saveEdits();
    }
  });

  /** @param {Edits} e */
  const commit = (e) => {
    if (JSON.stringify(e) === JSON.stringify(history.present)) {
      applyEdits(history.present);
      return;
    }
    history = historyPush(history, e);
    applyEdits(e);
    scheduleSave();
    sayStatus();
  };
  const undo = () => {
    if (history.past.length === 0) return;
    history = historyUndo(history);
    applyEdits(history.present);
    scheduleSave();
    announce(`Undone. Length now ${time.formatDuration(edits.editedDuration(history.present, d))}`);
  };
  const redo = () => {
    if (history.future.length === 0) return;
    history = historyRedo(history);
    applyEdits(history.present);
    scheduleSave();
    announce(`Redone. Length now ${time.formatDuration(edits.editedDuration(history.present, d))}`);
  };

  // Tabs --------------------------------------------------------------------------------------------------
  const stepsCount = h('span', { class: 'n-pill' }, '0');
  /** @type {HTMLElement[]} */
  const tabs = [];
  /** @type {HTMLElement[]} */
  const panels = [];
  /**
   * @param {string} id @param {string} label @param {string} iconName @param {HTMLElement} panel
   * @param {HTMLElement|null} extra
   */
  const addTab = (id, label, iconName, panel, extra) => {
    const tab = h(
      'button',
      { type: 'button', role: 'tab', id: `tab-${id}`, 'aria-controls': `panel-${id}`, 'aria-selected': 'false', tabindex: '-1' },
      icon(iconName),
      label,
      extra,
    );
    const wrap = h('div', { class: 'rv-panel', role: 'tabpanel', id: `panel-${id}`, 'aria-labelledby': `tab-${id}`, tabindex: '0', hidden: true }, panel);
    tab.addEventListener('click', () => selectTab(tabs.indexOf(tab)));
    tabs.push(tab);
    panels.push(wrap);
  };
  /** @param {number} i */
  const selectTab = (i) => {
    tabs.forEach((t, j) => {
      t.setAttribute('aria-selected', String(i === j));
      t.tabIndex = i === j ? 0 : -1;
      const p = panels[j];
      if (p) p.hidden = i !== j;
    });
  };
  if (transcriptTab) addTab('transcript', 'Transcript', 'transcript', transcriptTab.el, null);
  addTab('steps', 'Steps', 'steps', stepsTab.el, stepsCount);
  if (isVideo || narrated) {
    const tablist = h('div', { class: 'n-tabs rv-tabs', role: 'tablist', 'aria-label': 'Transcript and steps' }, ...tabs);
    tablist.addEventListener('keydown', (e) => {
      const i = tabs.indexOf(/** @type {HTMLElement} */ (document.activeElement));
      if (i < 0) return;
      let next = -1;
      if (e.key === 'ArrowRight') next = (i + 1) % tabs.length;
      else if (e.key === 'ArrowLeft') next = (i - 1 + tabs.length) % tabs.length;
      else if (e.key === 'Home') next = 0;
      else if (e.key === 'End') next = tabs.length - 1;
      if (next < 0) return;
      e.preventDefault();
      selectTab(next);
      tabs[next]?.focus();
    });
    right.append(tablist, ...panels);
  } else {
    right.append(h('h2', { class: 'rv-steps-heading n-subtitle' }, 'Steps ', stepsCount), ...panels);
  }
  selectTab(0);
  mountReplayTools({ parent: right, video: () => video, countEl: stepsCount });

  // Left column ----------------------------------------------------------------------------------------
  if (isVideo) {
    const file = await seekableFile(video);
    if (video.state === 'failed') {
      // Nothing to play: the notice above says so.
    } else if (!file) {
      left.append(notice({ tone: 'info', text: 'Trimming needs the original file, which is on another computer.' }));
    } else {
      playing = file;
      player = createPlayer({
        src: URL.createObjectURL(file),
        durationMs: d,
        edits: history.present,
        onTime: (ms) => {
          timeline?.setPlayhead(ms);
          const e = edits.toEdited(ms, history.present, d);
          if (e !== null) transcriptTab?.setTime(e);
        },
      });
      player.video.addEventListener('play', () => transcriptTab?.setPlaying(true));
      player.video.addEventListener('pause', () => transcriptTab?.setPlaying(false));
      timeline = createTimeline({
        durationMs: d,
        edits: history.present,
        commit,
        preview: (e) => {
          player?.setEdits(e);
          timeline?.setEdits(e);
        },
        seek: (ms) => player?.seekOriginal(ms),
        playheadMs: () => player?.originalMs() ?? 0,
        undo,
        redo,
        undoAll: () => commit(edits.EMPTY_EDITS),
      });
      timeline.setHistory({ canUndo: false, canRedo: false });
      left.append(player.el, timeline.el);
      void filmFrames(file, d).then((frames) => frames.length && timeline?.setFrames(frames));
      void opfs.getFile(videoId, 'waveform.bin').then(async (f) => {
        if (f && f.size >= 4) timeline?.setWaveform(new Float32Array(await f.arrayBuffer()));
      });
    }
  } else {
    left.append(bigShot);
  }

  // Data ------------------------------------------------------------------------------------------------------
  const reload = async () => {
    const [fresh, list] = await Promise.all([db.getVideo(videoId), db.listJobs(videoId)]);
    if (fresh) video = fresh;
    jobs = list;
    if (titleInput.value === titleShown && document.activeElement !== titleInput) showTitle();
    // Playing an original Chrome cannot seek in (H.264 in WebM): switch to its tidied copy once
    // there is one. Playing the tidied copy when a render replaced it: switch to the copy kept for
    // seeking (or the original).
    const stale =
      (playing?.name === 'original.webm' && video.finalMimeType === 'video/mp4') ||
      (playing?.name.startsWith('final.') && video.finalEditsVersion !== 0);
    if (player && stale) {
      const better = await seekableFile(video);
      if (better && better.name !== playing?.name) {
        playing = better;
        player.setSource(URL.createObjectURL(better));
      }
    }
    renderStatus();
    renderNotices();
    transcriptTab?.update(transcriptView());
    void followSend();
  };

  await loadTranscript();
  await stepsTab.load();
  renderNotices();
  applyEdits(history.present);
  renderSave();
  if (!isVideo || (stepsTab.count() > 0 && !(editedTranscript()?.cues.length))) selectTab(isVideo || narrated ? 1 : 0);

  let reloadTimer = 0;
  onProgress(videoId, (p) => {
    const before = progress;
    progress = p;
    clearTimeout(reloadTimer);
    reloadTimer = window.setTimeout(async () => {
      await reload();
      if (JSON.stringify(before?.transcript) !== JSON.stringify(p?.transcript)) {
        await loadTranscript();
        transcriptTab?.update(transcriptView());
        player?.setCues(editedTranscript()?.cues ?? null);
      }
      renderSave();
      sayStatus();
    }, 150);
  });

  // Keyboard (screens.md 6.2, 6.3, 6.4) ---------------------------------------------------------------
  document.addEventListener('keydown', (e) => {
    if (e.defaultPrevented) return;
    if (document.querySelector('dialog[open]')) return;
    const key = e.key;
    const mod = e.ctrlKey || e.metaKey;
    if (mod && key.toLowerCase() === 'z' && !isTypingTarget(e.target)) {
      e.preventDefault();
      if (e.shiftKey) redo();
      else undo();
      return;
    }
    if (mod && key.toLowerCase() === 'y' && !isTypingTarget(e.target)) {
      e.preventDefault();
      redo();
      return;
    }
    if (mod || e.altKey || isTypingTarget(e.target)) return;
    const onSlider = e.target instanceof HTMLElement && e.target.getAttribute('role') === 'slider';
    const onButton = e.target instanceof HTMLButtonElement || (e.target instanceof HTMLElement && e.target.getAttribute('role') === 'tab');
    if (key === '/' && transcriptTab) {
      e.preventDefault();
      selectTab(0);
      transcriptTab.searchInput.focus();
      return;
    }
    if (!player) return;
    switch (key) {
      case ' ':
        if (onButton) return;
        e.preventDefault();
        player.toggle();
        return;
      case 'k':
      case 'K':
        player.toggle();
        return;
      case 'j':
      case 'J':
        player.nudge(-5);
        return;
      case 'l':
      case 'L':
        player.nudge(5);
        return;
      case 'ArrowLeft':
      case 'ArrowRight':
        if (onSlider || (e.target instanceof HTMLElement && e.target.closest('[role="tablist"], [role="radiogroup"]'))) return;
        e.preventDefault();
        player.nudge(key === 'ArrowLeft' ? -1 : 1);
        return;
      case ',':
        player.frameStep(-1);
        return;
      case '.':
        player.frameStep(1);
        return;
      case 'c':
      case 'C':
        player.toggleCaptions();
        return;
      case 'f':
      case 'F':
        player.toggleFullscreen();
        return;
      default:
        if (timeline && ['i', 'o', 'x', 'I', 'O', 'X', 'Delete'].includes(key)) {
          if (timeline.cutKey(key)) e.preventDefault();
        }
    }
  });

  // First open after Stop: the link goes on the clipboard (screens.md 6.1).
  const fromStop = params.get('from') === 'stop';
  const firstOpen = fromStop && !history_opened();
  if (firstOpen) {
    mark_opened();
    const link = linkOf();
    // Nothing was recorded: no link to hand out.
    if (link && copyOnStop && video.state !== 'failed') {
      const ok = await ui.copyText(link);
      if (ok) ui.showToast('Link copied. Paste it anywhere.');
      else ui.showToast('Your link is ready.', { action: { label: 'Copy link', onClick: () => void onCopyLink() } });
    }
  }

  // Keep the server's view (views, link state) fresh in the status line.
  if (hasServer && video.remote) {
    void linkApi().then(async (api) => {
      const info = await api?.getVideo(videoId).catch(() => null);
      if (info) {
        const fresh = await storeRemote(videoId, info);
        if (fresh) video = fresh;
        renderStatus();
      }
    });
  }
  document.documentElement.dataset['ready'] = 'true';
}

/** @returns {boolean} true when this tab already showed the after-Stop copy. */
function history_opened() {
  return !!(/** @type {any} */ (history.state)?.shuttleOpened);
}

/** Marks this tab, so a reload does not copy again, and drops `from=stop` from the address. */
function mark_opened() {
  const url = new URL(location.href);
  url.searchParams.delete('from');
  history.replaceState({ ...(/** @type {any} */ (history.state) ?? {}), shuttleOpened: true }, '', url);
}
