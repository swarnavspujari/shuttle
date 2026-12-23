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
import { copiedForAiText, finalIsCurrent, savePatternFolder, saveVideoFile, storedTextForAi } from '../review/files.js';
import { openLinkSheet } from '../review/link-sheet.js';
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
 * @property {VideoInfo|null} info Server view (server-only videos, or fresh data for local ones).
 * @property {string} title
 * @property {number} createdAt
 * @property {string} text Searchable text.
 * @property {number} stepCount
 * @property {string|null} firstShot The picture file of the first step that has one (a steps-only
 *   card shows it, as it has no video poster).
 * @property {Job[]} jobs This video's jobs (local videos): whether "Send link" runs.
 * @property {JobProgress|null} progress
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
/** The configured server's origin ('' when none): a link is only copied when it is on this origin. */
let serverOrigin = '';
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

async function load() {
  const [locals, api, stored] = await Promise.all([
    db.listVideos(),
    net.getApi(),
    chrome.storage.local.get('serverStatus'),
  ]);
  hasServer = !!api;
  serverOrigin = api?.origin ?? '';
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
      ...cues.map((c) => c.text),
      ...steps.map((s) => /** @type {any} */ (s).instruction ?? ''),
    ].join('\n');
    const firstShot = steps.find((s) => s.shotFile)?.shotFile ?? null;
    list.push({ id: v.id, local: v, info: byId.get(v.id) ?? null, title: v.title, createdAt: v.createdAt, text, stepCount: steps.length, firstShot, jobs, progress: null });
    byId.delete(v.id);
  }
  for (const info of byId.values()) {
    list.push({ id: info.id, local: null, info, title: info.title, createdAt: Date.parse(info.createdAt), text: info.title, stepCount: info.stepCount, firstShot: null, jobs: [], progress: null });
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
  if (hasServer) for (const item of items) if (item.local) watch(item);
  render();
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
  const r = item.local?.remote;
  if (r) return r.revoked ? null : serverLinkOrNull(r.link, serverOrigin);
  if (item.info && !item.info.revoked) return serverLinkOrNull(item.info.link, serverOrigin);
  return null;
}

/** @param {Item} item */
function sendInfo(item) {
  const v = item.local;
  return sending.sendState({ hasServer, recording: v?.state === 'recording', failed: v?.state === 'failed', hasRemote: !!v?.remote, ready: !!v && sending.linkReady(v, item.jobs), jobs: item.jobs });
}

/** @param {Item} item @returns {string} */
function metaText(item) {
  const date = time.formatDate(item.createdAt, Date.now());
  if (!item.local) return `${date} · On your server only`;
  const sendNow = sendInfo(item).state;
  if (sendNow === 'sending') {
    const bytes = item.progress?.sending;
    return bytes && bytes.totalBytes > 0 ? `${date} · Sending… ${Math.floor((bytes.sentBytes / bytes.totalBytes) * 100)}%` : `${date} · Sending…`;
  }
  if (sendNow === 'waiting' && !item.local.remote) return `${date} · Waiting for your server`;
  if (item.local.kind === 'steps') return `${date} · ${item.stepCount} ${item.stepCount === 1 ? 'step' : 'steps'}`;
  const r = item.local.remote;
  if (!r) return `${date} · Not sent`;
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
    poster ? h('img', { src: poster, alt: '' }) : h('span', { class: 'lb-thumb-empty' }, icon(isSteps ? 'steps' : 'play')),
    h('span', { class: 'n-badge lb-duration' }, isSteps ? 'Steps' : time.formatDuration(durationMs)),
  );
  const titleLink = h('a', { class: 'lb-title', href: reviewUrl(item.id) }, item.title || 'Untitled video');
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
  // "Remove videos after" (server 0.3): a text badge, as there is no icon for it.
  if (item.info?.mediaRemovedAt) {
    states.push(h('span', { class: 'n-badge lb-badge' }, 'Video removed'));
  } else if (item.info?.keepMedia) {
    states.push(h('span', { class: 'n-badge lb-badge' }, 'Kept'));
  }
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
  more.addEventListener('click', () =>
    ui.openMenu(more, [
      { label: 'Open', icon: 'external', onSelect: () => location.assign(reviewUrl(item.id)) },
      ...(['send', 'waiting', 'failed'].includes(sendNow.state) ? [{ label: 'Send link', icon: 'send', onSelect: () => void sendLink(item, more) }] : []),
      ...(sendNow.cancellable ? [{ label: 'Cancel sending', icon: 'close', onSelect: () => void cancelSending(item, more) }] : []),
      { label: 'Rename', onSelect: () => rename(item, li), disabled: !v && !item.info },
      ...(canPin ? [{ label: item.info?.keepMedia ? 'Stop keeping video' : 'Keep video', onSelect: () => void togglePin(item, more) }] : []),
      { label: 'Link settings', icon: 'link', onSelect: () => void openLinkSheet({ video: v, info: item.info, returnFocus: more, onSetup: openSetup, onChange: () => void refreshOne(item) }) },
      { label: 'Copy for AI', icon: 'ai', onSelect: () => void copyForAi(item), disabled: !v },
      { label: 'Save file', icon: 'download', onSelect: () => void saveFile(item), disabled: !v },
      { label: 'Delete', icon: 'trash', danger: true, onSelect: () => void remove(item, li) },
    ]),
  );
  const li = h(
    'li',
    { class: 'n-card lb-card', 'data-id': item.id },
    thumb,
    h(
      'div',
      { class: 'lb-body' },
      h('h2', { class: 'lb-title-row' }, titleLink),
      h('p', { class: 'lb-meta n-caption n-muted' }, metaText(item)),
      h('div', { class: 'lb-foot' }, h('span', { class: 'lb-states' }, ...states), h('span', { class: 'n-spacer' }), copyBtn, more),
    ),
  );
  li.addEventListener('keydown', (e) => {
    if (e.key === 'Delete' && !isTypingTarget(e.target)) {
      e.preventDefault();
      void remove(item, li);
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
    if (!api) throw new Error('no server');
    item.info = await api.updateVideo(item.id, { keepMedia: next });
  } catch {
    ui.showToast("Couldn't save. Try again.");
    return;
  }
  announce(next ? 'Video kept' : 'No longer kept');
  render();
  /** @type {HTMLElement|null} */ (grid.querySelector(`[data-id="${CSS.escape(item.id)}"] .lb-title`) ?? returnFocus)?.focus();
}

/** @param {Item} item */
async function refreshOne(item) {
  if (!item.local) return;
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
  if (!item.local) return;
  const before = sendInfo(item).state;
  const [fresh, jobs] = await Promise.all([db.getVideo(item.id), db.listJobs(item.id)]);
  if (!fresh) return;
  item.local = fresh;
  item.jobs = jobs;
  const old = grid.querySelector(`[data-id="${CSS.escape(item.id)}"]`);
  const meta = old?.querySelector('.lb-meta');
  // An open menu belongs to the card as it is: only the line under the title changes now.
  if (old && meta && document.querySelector('[role="menu"]')) meta.textContent = metaText(item);
  else if (old) {
    const focused = document.activeElement;
    const at = focused && old.contains(focused) ? [...old.querySelectorAll('a, button')].indexOf(/** @type {Element} */ (focused)) : -1;
    const next = card(item);
    old.replaceWith(next);
    if (at >= 0) /** @type {HTMLElement|undefined} */ (next.querySelectorAll('a, button')[at])?.focus();
  }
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
    if (save && next && next !== item.title) {
      item.title = next;
      item.text = `${next}\n${item.text}`;
      if (item.local) {
        item.local = await db.updateVideo(item.id, (rec) => ({ ...rec, title: next, titleEdited: true, patternVersion: rec.patternVersion + 1 }));
        void send(TARGET.SW, MSG.JOB_KICK, { videoId: item.id }).catch(() => undefined);
      }
      const api = await net.getApi();
      if (api && (item.info || item.local?.remote)) {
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
 * The same text as the review page's "Copy for AI", from what is stored for this video.
 * @param {Item} item
 */
async function copyForAi(item) {
  const v = item.local;
  if (!v) return;
  const { text, stepCount, hasWords } = await storedTextForAi(v);
  const message = copiedForAiText(stepCount, hasWords);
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

/** @param {Item} item @param {HTMLElement} li */
async function remove(item, li) {
  const onServer = !!(item.info || item.local?.remote);
  const yes = await ui.confirmDialog({
    title: `Delete "${item.title}"?`,
    body: onServer
      ? 'This deletes the video from this computer and from your server. The link stops working. This can\'t be undone.'
      : "This deletes the video from this computer. This can't be undone.",
    confirmLabel: 'Delete',
    cancelLabel: 'Cancel',
    danger: true,
  });
  if (!yes) return;
  const next = /** @type {HTMLElement|null} */ (li.nextElementSibling ?? li.previousElementSibling);
  const nextId = next?.dataset['id'] ?? null;
  try {
    await send(TARGET.SW, MSG.JOB_DELETE, { videoId: item.id });
  } catch {
    ui.showToast('Something went wrong. Try again.');
    return;
  }
  items = items.filter((i) => i.id !== item.id);
  const url = posters.get(item.id);
  if (url) URL.revokeObjectURL(url);
  posters.delete(item.id);
  render();
  ui.showToast(`Deleted "${item.title}"`);
  // Focus goes to the next card (or the one before the last), then to the empty state.
  const target = nextId ? grid.querySelector(`[data-id="${CSS.escape(nextId)}"] .lb-title`) : null;
  const emptyTitle = empty.querySelector('.lb-empty-title');
  /** @type {HTMLElement} */ (target ?? emptyTitle ?? search).focus();
}
