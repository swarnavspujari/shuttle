// @ts-check
/**
 * Library page (screens.md 7, S-16): every video on this computer and on your server, newest
 * first; search titles, transcripts and steps; rename, copy link, link settings, save, delete.
 */

import { serverLinkOrNull } from '../lib/urls.js';
import { PATHS } from '../shared/constants.js';
import { send } from '../shared/messaging.js';
import { ERR, MSG, TARGET } from '../shared/protocol.js';
import { onProgress } from '../shared/state.js';
import { db, edits, net, opfs, sending, time, ui } from '../review/deps.js';
import { isBugReport } from '../lib/pattern.js';
import { copiedForAiText, finalIsCurrent, savePatternFolder, saveVideoFile, storedTextForAi } from '../review/files.js';
import { followCopies } from '../review/folder-ui.js';
import { openLinkSheet } from '../review/link-sheet.js';
import { REMOVE_LABEL, removeFromServer } from '../review/remove-remote.js';
import { filterByQuery } from '../review/pure.js';
import { button, iconButton, isTypingTarget, notice, withTooltip } from '../review/widgets.js';

/** @typedef {import('../shared/types.js').VideoRecord} VideoRecord */
/** @typedef {import('../shared/types.js').VideoInfo} VideoInfo */
/** @typedef {import('../shared/types.js').ServerStatus} ServerStatus */
/** @typedef {import('../shared/types.js').Job} Job */
/** @typedef {import('../shared/types.js').JobProgress} JobProgress */

/**
 * @typedef {Object} Item One card.
 * @property {string} id
 * @property {VideoRecord|null} local
 * @property {VideoInfo|null} info Server view (server-only videos, or fresh data for local ones with
 *   a link; a copy that is being removed from the server is not shown).
 * @property {string} title
 * @property {number} createdAt
 * @property {string} text Searchable text.
 * @property {number} stepCount
 * @property {string|null} firstShot The picture file of the first step that has one (a steps-only
 *   card shows it, as it has no video poster).
 * @property {Job[]} jobs This video's jobs: whether "Send link" runs. A video that is only on the
 *   server: the removals of that copy.
 * @property {JobProgress|null} progress
 * @property {string} [copyDetail] What the card says about the copy in the owner's folder.
 */

const { h, icon, announce } = ui;

const reviewUrl = (/** @type {string} */ id) => `${chrome.runtime.getURL(PATHS.review)}?id=${encodeURIComponent(id)}`;
const openSetup = () => void chrome.tabs.create({ url: chrome.runtime.getURL(PATHS.setup) });

const search = /** @type {HTMLInputElement} */ (
  h('input', { class: 'n-input', type: 'search', placeholder: 'Search videos', 'aria-label': 'Search videos', 'aria-keyshortcuts': '/' })
);
const howBtn = button({ label: 'How to record', icon: 'record' });
const howNotice = notice({ tone: 'info', text: 'Click the Shuttle icon in the toolbar, or press Alt+Shift+R.' });
howNotice.hidden = true;
howBtn.setAttribute('aria-expanded', 'false');
howBtn.addEventListener('click', () => {
  howNotice.hidden = !howNotice.hidden;
  howBtn.setAttribute('aria-expanded', String(!howNotice.hidden));
});

/**
 * The removals of a video's copy on the connected server.
 * @param {Job[]} jobs @param {string} id
 */
const removalsOf = (jobs, id) => jobs.filter((j) => j.videoId === id && j.type === 'delete-remote' && (!j.origin || j.origin === serverOrigin));

/** @param {Item} item Whether a recording that is only on the server is being deleted there. */
const deletionOf = (item) => (item.local ? 'none' : sending.removalState(item.jobs));

const usage = h('p', { class: 'lb-usage n-caption n-muted' });
const notices = h('div', { class: 'lb-notices' });
const grid = h('ul', { class: 'lb-grid', role: 'list', 'aria-label': 'Videos' });
const empty = h('div', { class: 'lb-empty' });

document.body.append(
  h(
    'header',
    { class: 'n-appbar' },
    h(
      'div',
      { class: 'n-appbar-inner lb-appbar' },
      h('img', { class: 'n-glyph', src: '../../icons/logo.svg', alt: '' }),
      h('span', { class: 'n-appname' }, 'Shuttle'),
      h('h1', { class: 'lb-h1' }, 'Library'),
      h('span', { class: 'n-spacer' }),
      h('div', { class: 'n-input-wrap lb-search' }, icon('search'), search),
      howBtn,
    ),
  ),
  h('main', { class: 'lb-main' }, howNotice, usage, notices, grid, empty),
);

/** @type {Item[]} */
let items = [];
/** @type {Map<string, string>} */
const posters = new Map();
let hasServer = false;
/** The copies in the owner's folder. @type {Awaited<ReturnType<typeof followCopies>>|null} */
let copies = null;
/** The notice with "Allow saving to …". */
const copyNotices = h('div', { class: 'lb-notices' });
notices.after(copyNotices);
/** The configured server's origin ('' when none): a link is only copied when it is on this origin. */
let serverOrigin = '';
/** The card whose menu was opened last. */
let menuOf = '';
/** Videos this page asked to send: their link is copied when it is ready. */
/** @type {Set<string>} */
const asked = new Set();
/** @type {Map<string, () => void>} */
const watching = new Map();

search.addEventListener('input', () => render());
document.addEventListener('keydown', (e) => {
  if (e.key === '/' && !isTypingTarget(e.target) && !document.querySelector('dialog[open]')) {
    e.preventDefault();
    search.focus();
  }
});

void load().catch((error) => {
  console.error(error);
  ui.showToast('Something went wrong. Try again.');
});

/** A copy changed: its card and the notice are drawn again. */
async function showCopies() {
  copyNotices.replaceChildren(...(copies?.notices(null) ?? []));
  for (const item of items) if (item.local && copies?.statusOf(item.id)?.detail !== item.copyDetail) await refreshCard(item);
}

async function load() {
  copies ??= await followCopies(() => void showCopies());
  copyNotices.replaceChildren(...copies.notices(null));
  // The jobs before the server's list: a copy that is gone by then is not in the list.
  const [allJobs, locals, api, stored] = await Promise.all([
    db.listJobs(),
    db.listVideos(),
    net.getApi(),
    chrome.storage.local.get('serverStatus'),
  ]);
  hasServer = !!api;
  serverOrigin = api?.origin ?? '';
  // Changes whose request was lost (the review page was closed at once) go out now.
  if (hasServer && (locals.some(sending.hasUnsent) || allJobs.some((j) => j.type === 'delete-remote' && j.state !== 'done'))) void send(TARGET.SW, MSG.JOB_KICK, { videoId: null }).catch(() => undefined);
  /** @type {VideoInfo[]} */
  let remote = [];
  let unreachable = false;
  if (api) {
    try {
      let cursor = /** @type {string|null} */ (null);
      do {
        const page = await api.listVideos(cursor);
        remote.push(...page.videos);
        cursor = page.nextCursor;
      } while (cursor && remote.length < 1000);
    } catch {
      // Unreachable, or the key was refused: either way only local videos can be shown.
      unreachable = true;
      remote = [];
    }
  }
  const byId = new Map(remote.map((v) => [v.id, v]));
  /** @type {Item[]} */
  const list = [];
  for (const v of locals) {
    const [steps, segs, jobs] = await Promise.all([db.getSteps(v.id), db.getSegments(v.id), db.listJobs(v.id)]);
    const cues = segs.flatMap((s) => s.result?.cues ?? []);
    const text = [
      v.title,
      ...(isBugReport(v) ? [v.bugReport?.expected ?? '', v.bugReport?.actual ?? ''] : []),
      ...cues.map((c) => c.text),
      ...steps.map((s) => /** @type {any} */ (s).instruction ?? ''),
    ].join('\n');
    const firstShot = steps.find((s) => s.shotFile)?.shotFile ?? null;
    list.push({ id: v.id, local: v, info: v.remote ? (byId.get(v.id) ?? null) : null, title: v.title, createdAt: v.createdAt, text, stepCount: steps.length, firstShot, jobs, progress: null });
    byId.delete(v.id);
  }
  for (const info of byId.values()) {
    list.push({ id: info.id, local: null, info, title: info.title, createdAt: Date.parse(info.createdAt), text: info.title, stepCount: info.stepCount, firstShot: null, jobs: removalsOf(allJobs, info.id), progress: null });
  }
  items = list.sort((a, b) => b.createdAt - a.createdAt);

  const status = /** @type {ServerStatus|undefined} */ (stored['serverStatus']);
  if (hasServer && status?.usage) {
    const u = status.usage;
    usage.textContent = `Your server: ${time.formatBytes(u.bytes)} of ${time.formatBytes(u.capBytes)} used · ${u.videos} ${u.videos === 1 ? 'video' : 'videos'}`;
  } else if (!hasServer) {
    usage.textContent = `Videos on this computer: ${time.formatBytes(locals.reduce((n, v) => n + (v.bytes || 0), 0))}`;
  }
  usage.hidden = !usage.textContent;
  notices.replaceChildren(
    ...(unreachable ? [notice({ tone: 'info', text: "Can't reach your server. Showing videos on this computer." })] : []),
  );
  await Promise.all(items.map(loadPoster));
  for (const item of items) if (item.local && (hasServer || item.jobs.length > 0)) watch(item);
  const deleting = items.filter((item) => deletionOf(item) !== 'none');
  for (const item of deleting) watch(item);
  render();
  // It may have ended before this page listened.
  for (const item of deleting) void refreshCard(item);
  document.documentElement.dataset['ready'] = 'true';
}

/** @param {Item} item */
async function loadPoster(item) {
  if (!item.local || posters.has(item.id)) return;
  // A steps-only video has no poster: its first step's picture stands in for it.
  const file =
    (await opfs.getFile(item.id, 'poster.webp')) ??
    (item.firstShot ? await opfs.getFile(item.id, `steps/${item.firstShot}`) : null);
  if (file) posters.set(item.id, URL.createObjectURL(file));
}

function render() {
  const shown = filterByQuery(items, search.value);
  grid.replaceChildren(...shown.map(card));
  if (items.length === 0) {
    empty.replaceChildren(
      h(
        'div',
        { class: 'n-empty' },
        h('div', { class: 'n-empty-art' }, h('img', { class: 'n-glyph', src: '../../icons/logo.svg', alt: '' })),
        h('h2', { class: 'n-subtitle lb-empty-title', tabindex: '-1' }, 'No videos yet.'),
        h('p', { class: 'n-empty-body' }, 'Click the Shuttle icon in the toolbar, then Record. Your videos will show up here.'),
      ),
    );
  } else if (shown.length === 0) {
    empty.replaceChildren(h('p', { class: 'lb-no-match n-muted', role: 'status' }, `No videos match "${search.value.trim()}".`));
  } else {
    empty.replaceChildren();
  }
}

/** @param {Item} item @returns {string|null} */
function linkOf(item) {
  if (deletionOf(item) !== 'none') return null;
  const r = item.local?.remote;
  if (r) return r.revoked ? null : serverLinkOrNull(r.link, serverOrigin);
  if (item.info && !item.info.revoked) return serverLinkOrNull(item.info.link, serverOrigin);
  return null;
}

/** @param {Item} item */
function sendInfo(item) {
  const v = item.local;
  // Only on the server: there is nothing here to send.
  if (!v) return /** @type {const} */ ({ state: 'none', code: null, cancellable: false });
  return sending.sendState({ hasServer, recording: v.state === 'recording', failed: v.state === 'failed', hasRemote: !!v.remote, ready: sending.linkReady(v, item.jobs), jobs: item.jobs });
}

/** @param {Item} item @returns {string} */
function metaText(item) {
  const date = time.formatDate(item.createdAt, Date.now());
  if (!item.local) return `${date} · ${deletionOf(item) === 'none' ? 'On your server only' : 'Deleting from your server…'}`;
  const sendNow = sendInfo(item).state;
  if (sendNow === 'sending') {
    const bytes = item.progress?.sending;
    return bytes && bytes.totalBytes > 0 ? `${date} · Sending… ${Math.floor((bytes.sentBytes / bytes.totalBytes) * 100)}%` : `${date} · Sending…`;
  }
  if (sendNow === 'waiting' && !item.local.remote) return `${date} · Waiting for your server`;
  const kept = !item.local.remote && item.local.keepHere
    ? sendNow !== 'waiting' && sending.removalState(item.jobs) !== 'none' ? 'Removing from your server…' : 'Kept on this computer'
    : null;
  if (item.local.kind === 'steps') return [date, `${item.stepCount} ${item.stepCount === 1 ? 'step' : 'steps'}`, ...(kept ? [kept] : [])].join(' · ');
  const r = item.local.remote;
  if (!r) return `${date} · ${kept ?? 'Not sent'}`;
  const views = item.info?.viewCount ?? r.viewCount;
  return `${date} · ${views} ${views === 1 ? 'view' : 'views'}`;
}

/**
 * @param {Item} item
 * @returns {HTMLElement}
 */
function card(item) {
  const v = item.local;
  const isSteps = (v?.kind ?? item.info?.kind) === 'steps';
  const durationMs = v ? edits.editedDuration(v.edits, v.durationMs) : (item.info?.durationMs ?? 0);
  const poster = posters.get(item.id);
  const thumb = h(
    'div',
    { class: 'lb-thumb' },
    poster ? h('img', { src: poster, alt: '' }) : h('span', { class: 'lb-thumb-empty' }, icon(isSteps ? 'steps' : 'video')),
    h('span', { class: 'n-badge lb-duration' }, isSteps ? 'Steps' : time.formatDuration(durationMs)),
  );
  const deletion = deletionOf(item);
  const titleLink = deletion === 'none'
    ? h('a', { class: 'lb-title', href: reviewUrl(item.id) }, item.title || 'Untitled video')
    : h('span', { class: 'lb-title', tabindex: '-1' }, item.title || 'Untitled video');
  const r = v?.remote ?? null;
  const hasPassword = r?.hasPassword ?? item.info?.hasPassword ?? false;
  const expiresAt = r?.expiresAt ?? item.info?.expiresAt ?? null;
  /** @type {HTMLElement[]} */
  const states = [];
  if (v?.state === 'failed') states.push(stateIcon('error', 'Nothing was recorded'));
  if (hasPassword) states.push(stateIcon('lock', 'Password'));
  if (expiresAt) states.push(stateIcon('calendar-expiry', `Stops working ${time.formatDate(Date.parse(expiresAt), Date.now())}`));
  const sendNow = sendInfo(item);
  if (sendNow.state === 'waiting' || sendNow.state === 'failed') states.push(stateIcon('cloud-off', sending.sendProblem(sendNow.code).text));
  else if ((deletion !== 'none' || (v && !v.remote)) && sending.removalState(item.jobs) === 'waiting') states.push(stateIcon('cloud-off', sending.removalText(item.jobs, serverOrigin)));
  // "Remove videos after" (server 0.3): the badges for a removed or a kept video.
  if (item.info?.mediaRemovedAt) {
    states.push(h('span', { class: 'n-badge lb-badge' }, icon('video-off'), 'Video removed'));
  } else if (item.info?.keepMedia) {
    states.push(h('span', { class: 'n-badge lb-badge' }, icon('pin'), 'Kept'));
  }
  const copy = v ? copies?.badge(item.id) : null;
  item.copyDetail = v ? copies?.statusOf(item.id)?.detail : undefined;
  if (copy) states.push(copy);
  const canPin = !!item.info && item.info.keepMedia !== undefined && item.info.kind === 'video' && !item.info.mediaRemovedAt;

  const link = linkOf(item);
  const copyBtn = link
    ? iconButton({
        icon: 'link',
        label: 'Copy link',
        onClick: async () => {
          const ok = await ui.copyText(link);
          if (ok) {
            announce('Link copied');
            ui.showToast('Link copied. Paste it anywhere.');
          } else ui.showToast("Couldn't copy. Click the page, then try again.");
        },
      })
    : null;
  const more = iconButton({ icon: 'more', label: `More actions for ${item.title}` });
  more.addEventListener('click', () => {
    menuOf = item.id;
    ui.openMenu(more, deletion !== 'none' ? [{ label: 'Try again', onSelect: () => void deleteOnServer(item) }] : [
      { label: 'Open', icon: 'external', onSelect: () => location.assign(reviewUrl(item.id)) },
      ...(['send', 'waiting', 'failed'].includes(sendNow.state) ? [{ label: 'Send link', icon: 'send', onSelect: () => void sendLink(item, more) }] : []),
      ...(sendNow.cancellable ? [{ label: 'Cancel sending', icon: 'close', onSelect: () => void cancelSending(item, more) }] : []),
      { label: 'Rename', onSelect: () => rename(item, li), disabled: !v && !item.info },
      ...(canPin ? [{ label: item.info?.keepMedia ? 'Stop keeping video' : 'Keep video', icon: 'pin', onSelect: () => void togglePin(item, more) }] : []),
      { label: 'Link settings', icon: 'link', onSelect: () => void openLinkSheet({ video: v, info: item.info, origin: serverOrigin, returnFocus: more, onSetup: openSetup, onChange: (info) => void refreshOne(item, info) }) },
      ...(v?.remote && !sendNow.cancellable && hasServer ? [{ label: REMOVE_LABEL, icon: 'cloud-off', onSelect: () => void removeCopy(item, more) }] : []),
      { label: 'Copy for AI', icon: 'ai', onSelect: () => void copyForAi(item), disabled: !v },
      { label: 'Save file', icon: 'download', onSelect: () => void saveFile(item), disabled: !v },
      ...(v && v.state !== 'failed' && copies?.folderName() ? [{ label: 'Save to your folder', icon: 'folder', onSelect: () => void copies?.save(item.id) }] : []),
      { label: 'Delete', icon: 'trash', danger: true, onSelect: () => void remove(item) },
    ]);
  });
  const li = h(
    'li',
    { class: 'n-card lb-card', 'data-id': item.id },
    thumb,
    h(
      'div',
      { class: 'lb-body' },
      h('h2', { class: 'lb-title-row' }, titleLink),
      h('p', { class: 'lb-meta n-caption n-muted' }, metaText(item)),
      h('div', { class: 'lb-foot' }, h('span', { class: 'lb-states' }, ...states), h('span', { class: 'n-spacer' }), copyBtn, deletion === 'removing' ? null : more),
    ),
  );
  li.addEventListener('keydown', (e) => {
    if (e.key === 'Delete' && deletion === 'none' && !isTypingTarget(e.target)) {
      e.preventDefault();
      void remove(item);
    }
  });
  // The whole card opens the video; the title link is the one focus stop for it.
  thumb.addEventListener('click', () => titleLink.click());
  return li;
}

/** @param {string} name @param {string} label @returns {HTMLElement} */
function stateIcon(name, label) {
  return withTooltip(h('span', { class: 'lb-state', tabindex: '0', role: 'img', 'aria-label': label }, icon(name)), label);
}

/**
 * "Keep video": the server's "remove videos after" rule leaves a pinned video alone.
 * @param {Item} item
 * @param {HTMLElement} returnFocus
 */
async function togglePin(item, returnFocus) {
  const next = !item.info?.keepMedia;
  try {
    const api = await net.getApi();
    if (api?.origin !== serverOrigin) throw new Error('not the server of this list');
    item.info = await api.updateVideo(item.id, { keepMedia: next });
  } catch {
    ui.showToast("Couldn't save. Try again.");
    return;
  }
  announce(next ? 'Video kept' : 'No longer kept');
  render();
  /** @type {HTMLElement|null} */ (grid.querySelector(`[data-id="${CSS.escape(item.id)}"] .lb-title`) ?? returnFocus)?.focus();
}

/** @param {Item} item @param {VideoInfo} info What the server says now. */
async function refreshOne(item, info) {
  if (!item.local) {
    const shown = (/** @type {VideoInfo|null} */ i) => JSON.stringify([i?.link, i?.revoked, i?.hasPassword, i?.expiresAt]);
    const changed = shown(item.info) !== shown(info);
    item.info = info;
    if (!changed) return;
    // Drawn when the sheet closes, or the focus could not go back to the card.
    document.querySelector('dialog.n-sheet[open]')?.addEventListener('close', () => {
      redraw(item);
      /** @type {HTMLElement|null} */ (grid.querySelector(`[data-id="${CSS.escape(item.id)}"] .lb-foot > :last-child`))?.focus();
    }, { once: true });
    return;
  }
  item.local = (await db.getVideo(item.id)) ?? item.local;
  render();
}

/**
 * Follows a local video's progress: its card shows "Sending… N%", and the link of a send this page
 * asked for goes on the clipboard when it is ready.
 * @param {Item} item
 */
function watch(item) {
  if (watching.has(item.id)) return;
  watching.set(
    item.id,
    onProgress(item.id, (p) => {
      item.progress = p;
      void refreshCard(item);
    }),
  );
}

/**
 * Reads the video and its jobs again and redraws its card, keeping the focus where it was.
 * @param {Item} item
 */
async function refreshCard(item) {
  if (!item.local) {
    item.jobs = removalsOf(await db.listJobs(item.id), item.id);
    if (item.jobs.length > 0 && deletionOf(item) === 'none') dropDeleted(item);
    else redraw(item);
    return;
  }
  const before = sendInfo(item).state;
  const [fresh, jobs] = await Promise.all([db.getVideo(item.id), db.listJobs(item.id)]);
  if (!fresh) return;
  item.local = fresh;
  item.jobs = jobs;
  if (!fresh.remote) item.info = null;
  redraw(item);
  const now = sendInfo(item).state;
  if (now === 'sent' && before !== 'sent' && asked.has(item.id)) {
    asked.delete(item.id);
    const link = linkOf(item);
    if (!link) return;
    if (await ui.copyText(link)) {
      announce('Link copied');
      ui.showToast('Link copied. Paste it anywhere.');
    } else {
      ui.showToast('Your link is ready.', { action: { label: 'Copy link', onClick: () => void ui.copyText(link) } });
    }
  }
}

/** Draws a card again, keeping the focus where it was. @param {Item} item */
function redraw(item) {
  const old = grid.querySelector(`[data-id="${CSS.escape(item.id)}"]`);
  const meta = old?.querySelector('.lb-meta');
  // An open menu belongs to the card as it is: only the line under the title changes now.
  if (old && meta && menuOf === item.id && document.querySelector('[role="menu"]')) meta.textContent = metaText(item);
  else if (old) {
    const focused = document.activeElement;
    const at = focused && old.contains(focused) ? [...old.querySelectorAll('a, button')].indexOf(/** @type {Element} */ (focused)) : -1;
    const next = card(item);
    old.replaceWith(next);
    if (at >= 0) /** @type {HTMLElement|null|undefined} */ (next.querySelectorAll('a, button')[at] ?? next.querySelector('.lb-title'))?.focus();
  }
}

/**
 * "Send link" (or "Try again" for a send that waits): the video goes to the server, and its link
 * is copied when it is ready.
 * @param {Item} item
 * @param {HTMLElement} returnFocus
 */
async function sendLink(item, returnFocus) {
  asked.add(item.id);
  watch(item);
  try {
    await send(TARGET.SW, MSG.JOB_SEND, { videoId: item.id, cancel: false });
  } catch {
    asked.delete(item.id);
    ui.showToast("Couldn't start sending. Try again.");
    return;
  }
  announce('Sending to your server');
  await refreshCard(item);
  /** @type {HTMLElement|null} */ (grid.querySelector(`[data-id="${CSS.escape(item.id)}"] .lb-title`) ?? returnFocus)?.focus();
}

/**
 * "Cancel sending": the half-sent copy on the server goes; the video stays here.
 * @param {Item} item
 * @param {HTMLElement} returnFocus
 */
async function cancelSending(item, returnFocus) {
  asked.delete(item.id);
  try {
    await send(TARGET.SW, MSG.JOB_SEND, { videoId: item.id, cancel: true });
  } catch {
    ui.showToast("Couldn't stop sending. Try again.");
    return;
  }
  await refreshCard(item);
  ui.showToast('Sending stopped. The video is still on this computer.');
  /** @type {HTMLElement|null} */ (grid.querySelector(`[data-id="${CSS.escape(item.id)}"] .lb-title`) ?? returnFocus)?.focus();
}

/**
 * "Remove from server, keep here".
 * @param {Item} item
 * @param {HTMLElement} returnFocus
 */
async function removeCopy(item, returnFocus) {
  if (!(await removeFromServer(item.id))) return;
  asked.delete(item.id);
  watch(item);
  await refreshCard(item);
  /** @type {HTMLElement|null} */ (grid.querySelector(`[data-id="${CSS.escape(item.id)}"] .lb-title`) ?? returnFocus)?.focus();
}

/** @param {Item} item @param {HTMLElement} li */
function rename(item, li) {
  const link = /** @type {HTMLElement} */ (li.querySelector('.lb-title'));
  const input = /** @type {HTMLInputElement} */ (
    h('input', { class: 'n-input lb-rename', type: 'text', maxlength: '120', 'aria-label': 'Video title' })
  );
  input.value = item.title;
  link.replaceWith(input);
  input.focus();
  input.select();
  let done = false;
  const finish = async (/** @type {boolean} */ save) => {
    if (done) return;
    done = true;
    const next = input.value.trim().slice(0, 120);
    if (save && next && next !== item.title && !item.local) {
      if (await renameOnServer(item, next)) announce('Renamed');
      else ui.showToast("Couldn't rename it on your server. Try again.");
    } else if (save && next && next !== item.title) {
      item.title = next;
      item.text = `${next}\n${item.text}`;
      if (item.local) {
        item.local = await db.updateVideo(item.id, (rec) => ({ ...rec, title: next, titleEdited: true, patternVersion: rec.patternVersion + 1 }));
        void send(TARGET.SW, MSG.JOB_KICK, { videoId: item.id }).catch(() => undefined);
      }
      const api = await net.getApi();
      // A video kept here (or being removed from the server) tells the server nothing.
      if (api && item.local?.remote && (item.local.remote.origin || api.origin) === api.origin) {
        await api.updateVideo(item.id, { title: next }).catch(async (e) => {
          if (e?.code === ERR.E_SERVER_UNREACHABLE && item.local) await db.queuePatch(item.id, { title: next });
        });
      }
      announce('Renamed');
    }
    render();
    /** @type {HTMLElement|null} */ (grid.querySelector(`[data-id="${CSS.escape(item.id)}"] .lb-title`))?.focus();
  };
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      void finish(true);
    } else if (e.key === 'Escape') {
      e.preventDefault();
      void finish(false);
    }
  });
  input.addEventListener('blur', () => void finish(true));
}

/**
 * A recording that is only on the server has its name only there.
 * @param {Item} item
 * @param {string} title
 * @returns {Promise<boolean>} False when the server did not take it (the old name stays).
 */
async function renameOnServer(item, title) {
  try {
    const api = await net.getApi();
    if (api?.origin !== serverOrigin) return false;
    item.info = await api.updateVideo(item.id, { title });
  } catch {
    return false;
  }
  item.title = title;
  item.text = title;
  return true;
}

/**
 * The same text as the review page's "Copy for AI", from what is stored for this video.
 * @param {Item} item
 */
async function copyForAi(item) {
  const v = item.local;
  if (!v) return;
  const { text, stepCount, hasWords } = await storedTextForAi(v);
  const message = copiedForAiText(stepCount, hasWords, isBugReport(v));
  if (!message) {
    ui.showToast('Nothing to copy yet.');
    return;
  }
  if (await ui.copyText(text)) {
    announce(message);
    ui.showToast(message);
  } else ui.showToast("Couldn't copy. Click the page, then try again.");
}

/** @param {Item} item */
async function saveFile(item) {
  const v = item.local;
  if (!v) return;
  if (v.kind === 'steps') await savePatternFolder(v);
  else if (finalIsCurrent(v)) await saveVideoFile(v);
  else ui.showToast('Preparing your video…');
}

/** @param {Item} item */
async function remove(item) {
  if (!item.local && (await net.getApi())?.origin !== serverOrigin) {
    ui.showToast(`This recording is on ${new URL(serverOrigin).host}. Connect that server first.`);
    return;
  }
  const onServer = !!(item.info || item.local?.remote) || sending.removalState(item.jobs) !== 'none';
  const copied = copies?.statusOf(item.id)?.state === 'saved' ? ` The copy in "${copies.folderName()}" stays.` : '';
  const yes = await ui.confirmDialog({
    title: `Delete "${item.title}"?`,
    body: !item.local ? "This deletes the recording from your server. The link stops working. This can't be undone." : (onServer
      ? 'This deletes the video from this computer and from your server. The link stops working. This can\'t be undone.'
      : "This deletes the video from this computer. This can't be undone.") + copied,
    confirmLabel: 'Delete',
    cancelLabel: 'Cancel',
    danger: true,
  });
  if (!yes) return;
  if (!item.local) return void (await deleteOnServer(item));
  try {
    await send(TARGET.SW, MSG.JOB_DELETE, { videoId: item.id, origin: null });
  } catch {
    ui.showToast('Something went wrong. Try again.');
    return;
  }
  drop(item, true);
  ui.showToast(`Deleted "${item.title}"`);
}

/**
 * Deletes a recording that is only on the server, there. Its card stays, and says so, until the
 * server did it: that can take a while (`delete-remote` waits for a server that cannot be reached).
 * @param {Item} item
 */
async function deleteOnServer(item) {
  watch(item);
  try {
    await send(TARGET.SW, MSG.JOB_DELETE, { videoId: item.id, origin: serverOrigin });
  } catch {
    ui.showToast('Something went wrong. Try again.');
    return;
  }
  await refreshCard(item);
  if (!items.includes(item)) return;
  ui.showToast(`Deleting "${item.title}" from your server…`);
  /** @type {HTMLElement|null} */ (grid.querySelector(`[data-id="${CSS.escape(item.id)}"] .lb-title`))?.focus();
}

/** The server deleted it. @param {Item} item */
function dropDeleted(item) {
  if (!items.includes(item)) return;
  const old = grid.querySelector(`[data-id="${CSS.escape(item.id)}"]`);
  // Not when the person went on to something else meanwhile.
  drop(item, !!old && (old.contains(document.activeElement) || document.activeElement === document.body));
  ui.showToast(`Deleted "${item.title}"`);
}

/**
 * Takes a card away.
 * @param {Item} item
 * @param {boolean} focus Moves the focus to the next card.
 */
function drop(item, focus) {
  const li = grid.querySelector(`[data-id="${CSS.escape(item.id)}"]`);
  const next = /** @type {HTMLElement|null} */ (li?.nextElementSibling ?? li?.previousElementSibling);
  const nextId = next?.dataset['id'] ?? null;
  watching.get(item.id)?.();
  watching.delete(item.id);
  items = items.filter((i) => i.id !== item.id);
  const url = posters.get(item.id);
  if (url) URL.revokeObjectURL(url);
  posters.delete(item.id);
  if (!focus) {
    // Only this card goes: an open menu, a title being typed and the focus stay.
    li?.remove();
    if (items.length === 0) render();
    return;
  }
  render();
  // Focus goes to the next card (or the one before the last), then to the empty state.
  const target = nextId ? grid.querySelector(`[data-id="${CSS.escape(nextId)}"] .lb-title`) : null;
  const emptyTitle = empty.querySelector('.lb-empty-title');
  /** @type {HTMLElement} */ (target ?? emptyTitle ?? search).focus();
}
