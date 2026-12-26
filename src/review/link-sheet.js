// @ts-check
/**
 * The "Link settings" sheet (screens.md 6.6, S-09): copy the link, password, when the link stops
 * working, download, views, turn off, new link. Every change is saved at once.
 *
 * Passwords: made here from 23456789abcdefghjkmnpqrstuvwxyz with crypto.getRandomValues; only the
 * PBKDF2-SHA256 key (600 000 iterations, a new 16-byte salt per password) goes to the server
 * (contracts 13.2). The password itself is shown only while this sheet stays open.
 */

import { serverLinkOrNull } from '../lib/urls.js';
import { PASSWORD_ITERATIONS, PASSWORD_SALT_BYTES } from '../shared/constants.js';
import { ERR, MSG, TARGET } from '../shared/protocol.js';
import { send } from '../shared/messaging.js';
import { db, net, passwords, time, ui } from './deps.js';
import { presetFor } from './pure.js';
import { REMOVE_LABEL } from './remove-remote.js';
import { button, emptyState, notice, switchRow, withTooltip } from './widgets.js';

/** @typedef {import('../shared/types.js').VideoRecord} VideoRecord */
/** @typedef {import('../shared/types.js').VideoInfo} VideoInfo */
/** @typedef {import('./pure.js').ExpiryPreset} ExpiryPreset */

const { h, icon, announce } = ui;

/** @type {{ value: ExpiryPreset, label: string }[]} */
const PRESETS = [
  { value: 'never', label: 'Never' },
  { value: '1d', label: '1 day' },
  { value: '7d', label: '7 days' },
  { value: '30d', label: '30 days' },
];

/** @param {number} n @returns {Uint8Array} */
const randomBytes = (n) => crypto.getRandomValues(new Uint8Array(n));

/** @param {unknown} e @returns {boolean} */
const isUnreachable = (e) =>
  e instanceof Error && 'code' in e && /** @type {any} */ (e).code === ERR.E_SERVER_UNREACHABLE;

/**
 * Applies the server's view of a video to the local record. A new link, a password set or
 * removed, or a link turned off changes what the Pattern's text says (its link, and whether an
 * agent can open the files behind it): the Pattern is bumped and sent again.
 * @param {string} videoId
 * @param {VideoInfo} info
 * @returns {Promise<VideoRecord|null>}
 */
export async function storeRemote(videoId, info) {
  try {
    let textChanged = false;
    const rec = await db.updateVideo(videoId, (rec) => {
      const was = rec.remote;
      textChanged = !!was && (was.link !== info.link || was.hasPassword !== info.hasPassword || was.revoked !== info.revoked);
      return {
        ...rec,
        patternVersion: textChanged ? rec.patternVersion + 1 : rec.patternVersion,
        remote: was
          ? {
              ...was,
              slug: info.slug,
              link: info.link,
              hasPassword: info.hasPassword,
              expiresAt: info.expiresAt,
              allowDownload: info.allowDownload,
              revoked: info.revoked,
              viewCount: info.viewCount,
            }
          : was,
      };
    });
    if (textChanged) void send(TARGET.SW, MSG.JOB_KICK, { videoId }).catch(() => undefined);
    return rec;
  } catch {
    return null;
  }
}

/**
 * Opens the sheet.
 * @param {{ video: VideoRecord|null, info?: VideoInfo|null, origin?: string, returnFocus: HTMLElement,
 *   onChange?: (info: VideoInfo) => void, onSetup: () => void, onRemove?: () => void }} o `onRemove`: "Remove from
 *   server, keep here" was chosen (the sheet closes first). `video` is null for a video that is only on
 *   the server (then `info` describes it, and `origin` is the server it came from).
 */
export async function openLinkSheet(o) {
  const api = await net.getApi();
  const content = h('div', { class: 'rv-sheet' });
  const sheet = ui.openSheet(content, { title: 'Link settings', returnFocus: o.returnFocus });

  if (!api) {
    content.append(
      emptyState({
        icon: 'server',
        title: 'Send a link with your own server.',
        body: 'Connect your free Cloudflare account once. Your videos stay in your account.',
        action: button({ label: 'Set up your server', variant: 'primary', onClick: () => { sheet.close(); o.onSetup(); } }),
      }),
    );
    /** @type {HTMLElement|null} */ (content.querySelector('.n-btn'))?.focus();
    return;
  }

  const linkOrigin = o.video ? o.video.remote?.origin : o.origin;
  if (linkOrigin && linkOrigin !== api.origin) {
    content.append(h('p', { class: 'n-muted' }, `This link is on ${new URL(linkOrigin).host}. Connect that server to change it.`));
    return;
  }

  /** A link is shown, copied or opened only when it is on the configured server's origin. */
  const safeLink = (/** @type {string|null|undefined} */ link) => serverLinkOrNull(link, api.origin);
  const videoId = o.video?.id ?? o.info?.id ?? '';
  /** State shown in the sheet. */
  let state = o.video?.remote
    ? { ...o.video.remote }
    : o.info
      ? { link: o.info.link, slug: o.info.slug, hasPassword: o.info.hasPassword, expiresAt: o.info.expiresAt, allowDownload: o.info.allowDownload, revoked: o.info.revoked, viewCount: o.info.viewCount }
      : null;
  /** The password made while this sheet is open (never stored). */
  let password = /** @type {string|null} */ (null);
  let offline = false;
  // Changes wait on this computer only for a recording that is on it.
  const offlineText = `Can't reach your server. ${o.video ? "Your settings will be saved when it's back." : "Try again when it's back."}`;

  if (!state) {
    content.append(
      h('div', { class: 'rv-link-row' },
        h('p', { class: 'n-muted' }, o.video?.keepHere ? 'This recording is kept on this computer, so it has no link. Send link makes one.' : 'Your link appears when your server can be reached.')),
    );
    return;
  }

  // Link row ---------------------------------------------------------------------------------------
  const linkField = /** @type {HTMLInputElement} */ (
    h('input', { class: 'n-input rv-link-input', type: 'text', readonly: true, 'aria-label': 'Private link' })
  );
  const copyLinkBtn = button({ label: 'Copy', variant: 'primary', size: 'sm', onClick: () => void copyLink() });
  const summary = h('p', { class: 'rv-summary' }, '');

  // Password -----------------------------------------------------------------------------------------
  const pwSwitch = switchRow({ label: 'Require a password', icon: 'lock', checked: state.hasPassword, onChange: (on) => void setPassword(on) });
  const pwField = /** @type {HTMLInputElement} */ (
    h('input', { class: 'n-input n-mono rv-pw-input', type: 'text', readonly: true, 'aria-label': 'Password' })
  );
  const pwCopy = button({ label: 'Copy', size: 'sm', onClick: () => void copyPassword() });
  const pwNew = button({ label: 'New password', icon: 'restart', variant: 'quiet', size: 'sm', onClick: () => void newPassword() });
  const pwSet = h('span', { class: 'rv-pw-set' }, icon('check'), 'Password set');
  const pwHint = h('p', { class: 'n-hint' }, 'Send the password separately from the link, for example in a different app.');
  const pwBox = h('div', { class: 'rv-indent' }, h('div', { class: 'rv-inline' }, pwField, pwCopy, pwSet, pwNew), pwHint);

  // Expiry ----------------------------------------------------------------------------------------------
  const seg = h('div', { class: 'n-seg rv-seg', role: 'radiogroup', 'aria-labelledby': 'rv-expiry-label' });
  const segButtons = PRESETS.map((p) => {
    const b = h('button', { type: 'button', role: 'radio', 'aria-checked': 'false', tabindex: '-1', 'data-value': p.value }, p.label);
    b.addEventListener('click', () => void setExpiry(p.value));
    seg.append(b);
    return b;
  });
  seg.addEventListener('keydown', (e) => {
    const i = segButtons.findIndex((b) => b === document.activeElement);
    if (i < 0) return;
    const dir = e.key === 'ArrowRight' || e.key === 'ArrowDown' ? 1 : e.key === 'ArrowLeft' || e.key === 'ArrowUp' ? -1 : 0;
    if (!dir) return;
    e.preventDefault();
    const next = segButtons[(i + dir + segButtons.length) % segButtons.length];
    next?.focus();
    next?.click();
  });
  const expiryLine = h('p', { class: 'n-hint' }, '');

  // Download --------------------------------------------------------------------------------------------
  const dlSwitch = switchRow({ label: 'Allow download', icon: 'download', checked: state.allowDownload, onChange: (on) => void setDownload(on) });
  const dlHint = h('p', { class: 'n-hint rv-indent' }, 'Viewers can save the video file.');

  const views = h('p', { class: 'rv-views' }, '');
  const offBtn = button({ label: 'Turn off link', variant: 'danger', onClick: () => void turnOff() });
  const newBtn = button({ label: 'Make a new link', onClick: () => void makeNewLink() });
  const noticeBox = h('div', { class: 'rv-sheet-notice' });

  content.append(
    noticeBox,
    h('div', { class: 'rv-link-row' }, linkField, copyLinkBtn),
    summary,
    h('hr', { class: 'rv-rule' }),
    pwSwitch.el,
    pwBox,
    h('div', { class: 'rv-field-group' },
      h('p', { class: 'n-choice-label rv-group-label', id: 'rv-expiry-label' }, icon('calendar-expiry'), 'Link stops working'),
      h('div', { class: 'rv-indent' }, seg, expiryLine)),
    dlSwitch.el,
    dlHint,
    h('hr', { class: 'rv-rule' }),
    views,
    h('div', { class: 'rv-sheet-actions' }, offBtn, newBtn),
    // Not one of `controls()`: it works while the server cannot be reached (the removal waits).
    ...(o.onRemove && o.video?.remote ? [h('div', { class: 'rv-sheet-actions' }, button({ label: REMOVE_LABEL, icon: 'cloud-off', onClick: () => { sheet.close(); o.onRemove?.(); } }))] : []),
  );

  const controls = () => [copyLinkBtn, pwSwitch.input, pwCopy, pwNew, ...segButtons, dlSwitch.input, offBtn, newBtn];

  const render = () => {
    if (!state) return;
    linkField.value = safeLink(state.link) ?? '';
    linkField.classList.toggle('rv-struck', state.revoked);
    copyLinkBtn.disabled = state.revoked || offline || !safeLink(state.link);
    summary.textContent = state.revoked
      ? 'This link is off.'
      : state.hasPassword
        ? 'People with the link and the password can watch.'
        : 'Anyone with the link can watch.';
    pwSwitch.input.checked = state.hasPassword;
    pwBox.hidden = !state.hasPassword;
    pwField.hidden = !password;
    pwCopy.hidden = !password;
    pwSet.hidden = !!password;
    pwHint.hidden = !password;
    if (password) pwField.value = passwords.formatPassword(password);
    const preset = presetFor(state.expiresAt, Date.now());
    for (const b of segButtons) {
      const on = b.dataset['value'] === preset;
      b.setAttribute('aria-checked', String(on));
      b.tabIndex = on ? 0 : -1;
    }
    expiryLine.textContent = state.expiresAt ? stopsText(state.expiresAt) : 'Works until you turn it off.';
    dlSwitch.input.checked = state.allowDownload;
    dlHint.hidden = !state.allowDownload;
    const v = state.viewCount;
    views.textContent = v === 0 ? 'No views yet' : v === 1 ? '1 view' : `${v} views`;
    offBtn.hidden = state.revoked;
    for (const c of controls()) {
      if (c === copyLinkBtn) continue;
      /** @type {HTMLButtonElement|HTMLInputElement} */ (c).disabled = offline;
    }
    noticeBox.replaceChildren(
      ...(offline ? [notice({ tone: 'warn', text: offlineText })] : []),
    );
  };

  /** @param {VideoInfo} info */
  const applyInfo = async (info) => {
    state = { ...state, link: info.link, slug: info.slug, hasPassword: info.hasPassword, expiresAt: info.expiresAt, allowDownload: info.allowDownload, revoked: info.revoked, viewCount: info.viewCount };
    if (o.video) await storeRemote(videoId, info);
    o.onChange?.(info);
    render();
  };

  /** @param {unknown} e @param {Record<string, unknown>|null} patch */
  const failed = async (e, patch) => {
    if (isUnreachable(e)) {
      offline = true;
      if (patch && o.video) {
        await db.queuePatch(videoId, /** @type {any} */ (patch));
        void send(TARGET.SW, MSG.JOB_KICK, { videoId }).catch(() => undefined);
      }
      render();
      announce(offlineText, { assertive: true });
    } else {
      announce('Something went wrong. Try again.', { assertive: true });
      ui.showToast('Something went wrong. Try again.');
    }
  };

  /** @param {Record<string, unknown>} patch @param {string} said */
  const patchVideo = async (patch, said) => {
    try {
      await applyInfo(await api.updateVideo(videoId, patch));
      announce(said);
      return true;
    } catch (e) {
      await failed(e, patch);
      return false;
    }
  };

  const copyLink = async () => {
    const link = state && !state.revoked ? safeLink(state.link) : null;
    if (!link) return;
    const ok = await ui.copyText(link);
    announce(ok ? 'Link copied' : "Couldn't copy. Click the page, then try again.");
  };

  const makePassword = async () => {
    const pw = passwords.generatePassword(randomBytes);
    const key = await passwords.deriveLinkKey(pw, randomBytes(PASSWORD_SALT_BYTES), PASSWORD_ITERATIONS, crypto.subtle);
    return { pw, key };
  };

  /** @param {boolean} on */
  const setPassword = async (on) => {
    if (!on) {
      if (await patchVideo({ password: null }, 'Saved')) {
        password = null;
        ui.showToast('Password removed');
        render();
      }
      return;
    }
    pwSwitch.input.disabled = true;
    const { pw, key } = await makePassword();
    pwSwitch.input.disabled = false;
    password = pw;
    if (await patchVideo({ password: key }, 'Password on. Copied separately.')) {
      await ui.copyText(passwords.formatPassword(pw));
    } else {
      password = null;
    }
    render();
  };

  const newPassword = async () => {
    const { pw, key } = await makePassword();
    if (await patchVideo({ password: key }, 'Password on. Copied separately.')) {
      password = pw;
      await ui.copyText(passwords.formatPassword(pw));
      render();
      pwCopy.focus();
    }
  };

  const copyPassword = async () => {
    if (!password) return;
    const ok = await ui.copyText(passwords.formatPassword(password));
    announce(ok ? 'Password copied' : "Couldn't copy. Click the page, then try again.");
  };

  /** @param {ExpiryPreset} preset */
  const setExpiry = async (preset) => {
    const expiresAt = time.addExpiry(preset, Date.now());
    const label = PRESETS.find((p) => p.value === preset)?.label.toLowerCase() ?? '';
    await patchVideo({ expiresAt }, preset === 'never' ? 'Link works until you turn it off' : `Link stops working in ${label}`);
  };

  /** @param {boolean} on */
  const setDownload = async (on) => {
    await patchVideo({ allowDownload: on }, on ? 'Download allowed' : 'Saved');
  };

  const turnOff = async () => {
    const yes = await ui.confirmDialog({
      title: 'Turn off this link?',
      body: 'People who open it will see that it was turned off. You can make a new link later.',
      confirmLabel: 'Turn off link',
      cancelLabel: 'Cancel',
      danger: true,
    });
    if (!yes) return;
    try {
      await applyInfo(await api.revoke(videoId));
      announce('Link off');
      newBtn.focus();
    } catch (e) {
      await failed(e, null);
    }
  };

  const makeNewLink = async () => {
    const yes = await ui.confirmDialog({
      title: 'Make a new link?',
      body: 'The old link stops working. Password and other settings stay the same.',
      confirmLabel: 'Make a new link',
      cancelLabel: 'Cancel',
    });
    if (!yes) return;
    try {
      const info = await api.newLink(videoId);
      await applyInfo(info);
      const fresh = safeLink(info.link);
      if (fresh) await ui.copyText(fresh);
      ui.showToast(fresh ? 'New link copied' : "Couldn't make a link you can use. Try again.");
      copyLinkBtn.focus();
    } catch (e) {
      await failed(e, null);
    }
  };

  withTooltip(copyLinkBtn, 'Copy link');
  render();
  copyLinkBtn.focus();

  // Fresh view count and state from the server.
  try {
    await applyInfo(await api.getVideo(videoId));
  } catch (e) {
    if (isUnreachable(e)) {
      offline = true;
      render();
    }
  }
}

/**
 * "Stops working on 20 Dec at 15:04."
 * @param {string} iso
 * @returns {string}
 */
export function stopsText(iso) {
  const at = new Date(iso);
  const sameYear = at.getFullYear() === new Date().getFullYear();
  const date = new Intl.DateTimeFormat(undefined, sameYear ? { day: 'numeric', month: 'short' } : { day: 'numeric', month: 'short', year: 'numeric' }).format(at);
  const clock = new Intl.DateTimeFormat(undefined, { hour: '2-digit', minute: '2-digit' }).format(at);
  return `Stops working on ${date} at ${clock}.`;
}
