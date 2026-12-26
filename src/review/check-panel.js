// @ts-check
/**
 * "Replay" tools of the review page (docs/product/pattern-format.md 6, docs/contracts.md 5.5):
 *
 *  - "Check steps": does the live site still match the recorded steps, and which step broke? The
 *    owner opens the start page in a tab and picks it; for each step, in order, the service worker
 *    looks for the step's element in that tab and this panel shows what it found. Find only: the
 *    owner does every click and every typing themselves, and Shuttle never does. The result lives
 *    in this panel (and in "Copy report"); nothing is saved to the Pattern or sent to a server.
 *  - "Export": the steps as a Playwright test or a Chrome DevTools Recorder file.
 */

import { checkStepOf, describeResult, originsToCheck, reportText, urlMatches } from '../lib/replay-check.js';
import { send } from '../shared/messaging.js';
import { ERR, MSG, TARGET } from '../shared/protocol.js';
import { ui } from './deps.js';
import { currentPattern, savePlaywrightSpec, saveRecorderJson } from './files.js';
import { button, notice } from './widgets.js';

/** @typedef {import('../shared/types.js').VideoRecord} VideoRecord */
/** @typedef {import('../lib/replay-check.js').StepReport} StepReport */

const { h, announce } = ui;

/** How often the panel looks again while it waits for the right page. */
const POLL_MS = 1200;
/** How often the list of tabs is refreshed. */
const TABS_MS = 2000;

/** Loads the panel's own styles once (the review page's HTML is not ours to change). */
function loadStyles() {
  if (document.querySelector('link[data-rvc]')) return;
  document.head.append(h('link', { rel: 'stylesheet', href: new URL('./check-panel.css', import.meta.url).href, 'data-rvc': '' }));
}

/**
 * @param {string[]} origins Match patterns (scheme, host and "/*").
 * @returns {string} "this site: host" or "these sites: a, b" for the access notice.
 */
function siteNames(origins) {
  const hosts = origins.map((o) => o.slice(o.indexOf('//') + 2, -2));
  return `${hosts.length === 1 ? 'this site' : 'these sites'}: ${hosts.join(', ')}`;
}

/**
 * @param {string} url
 * @returns {string} The host of an address, or ''.
 */
function hostOf(url) {
  try {
    return new URL(url).host;
  } catch {
    return '';
  }
}

/**
 * @param {string} url
 * @returns {string|null} The address when it is a plain web address without hidden parts.
 */
function webAddress(url) {
  if (/\[hidden\]/i.test(url)) return null;
  try {
    const u = new URL(url);
    return u.protocol === 'https:' || u.protocol === 'http:' ? u.href : null;
  } catch {
    return null;
  }
}

/**
 * Adds the Replay strip (Check steps, Export) under the steps panel.
 * @param {{ parent: HTMLElement, video: () => VideoRecord, countEl: HTMLElement }} o `countEl`
 *   shows how many steps there are; the strip is hidden while it reads 0.
 * @returns {{ el: HTMLElement }}
 */
export function mountReplayTools({ parent, video, countEl }) {
  loadStyles();
  const checkBtn = button({ label: 'Check steps', icon: 'check-steps', size: 'sm', onClick: () => void openCheck(checkBtn, video) });
  const exportBtn = button({
    label: 'Export',
    icon: 'file-code',
    iconAfter: 'chevron-down',
    size: 'sm',
    onClick: () =>
      ui.openMenu(exportBtn, [
        { label: 'Playwright test (.spec.js)', icon: 'download', onSelect: () => void savePlaywrightSpec(video()) },
        { label: 'Chrome Recorder (.json)', icon: 'download', onSelect: () => void saveRecorderJson(video()) },
      ]),
  });
  const strip = h(
    'div',
    { class: 'rvc-strip', role: 'group', 'aria-label': 'Replay' },
    h('span', { class: 'rvc-strip-label' }, 'Replay'),
    checkBtn,
    exportBtn,
  );
  parent.append(strip);
  const sync = () => {
    strip.hidden = !(Number(countEl.textContent) > 0);
  };
  new MutationObserver(sync).observe(countEl, { childList: true, characterData: true, subtree: true });
  sync();
  return { el: strip };
}

/**
 * Opens the "Check steps" panel.
 * @param {HTMLElement} returnFocus
 * @param {() => VideoRecord} video
 */
async function openCheck(returnFocus, video) {
  const pattern = await currentPattern(video());
  if (!pattern) {
    ui.showToast('There are no steps to check.');
    return;
  }
  const steps = pattern.steps;
  /** @type {StepReport[]} */
  let results = [];
  /** @type {'pick'|'running'|'done'} */
  let phase = 'pick';
  /** @type {number|null} */
  let tabId = null;
  /** @type {{ id: number, title: string, host: string, url: string }[]} */
  let tabs = [];
  // Only the sites the Pattern visits are asked for (they are inside the optional all-pages access).
  const wanted = { origins: originsToCheck(pattern) };
  const hasAccess = () => (wanted.origins.length === 0 ? Promise.resolve(false) : chrome.permissions.contains(wanted).catch(() => false));
  let access = await hasAccess();
  let cur = 0;
  let busy = false;
  /** @type {string|null} */
  let note = null;
  /** Bumped whenever an answer in flight stops mattering. */
  let token = 0;
  let closed = false;
  /** @type {string} */
  let checkedAt = '';

  const resetResults = () => {
    results = steps.map((s) => ({ index: s.index, instruction: s.instruction, status: 'pending', rank: null, kind: null, matches: 0 }));
  };
  resetResults();

  const body = h('div', { class: 'rvc' });
  const sheet = ui.openSheet(body, {
    title: 'Check steps',
    returnFocus,
    onClose: () => {
      closed = true;
      token += 1;
      clearInterval(pollTimer);
      clearInterval(tabsTimer);
    },
  });

  // Tabs --------------------------------------------------------------------------------------------
  const loadTabs = async () => {
    if (!access) {
      tabs = [];
      return;
    }
    const all = await chrome.tabs.query({}).catch(() => []);
    tabs = all
      .filter((t) => typeof t.id === 'number' && typeof t.url === 'string' && /^https?:/i.test(t.url))
      .map((t) => ({ id: /** @type {number} */ (t.id), title: t.title ?? '', host: hostOf(/** @type {string} */ (t.url)), url: /** @type {string} */ (t.url) }));
    if (tabId !== null && !tabs.some((t) => t.id === tabId)) tabId = null;
  };

  const tabsSignature = () => JSON.stringify([access, tabId, tabs.map((t) => [t.id, t.title, t.host])]);

  // Checking ---------------------------------------------------------------------------------------------
  /**
   * Looks at the current step in the picked tab.
   * @param {boolean} quiet True for the timer: no "Looking…" flash while the page is not there yet.
   */
  const runCheck = async (quiet) => {
    if (closed || tabId === null || busy) return;
    const step = steps[cur];
    if (!step) return;
    const mine = ++token;
    const shown = () => JSON.stringify([phase, results[cur], note]);
    const before = shown();
    busy = true;
    if (!quiet) render();
    try {
      const reply = await send(TARGET.SW, MSG.CHECK_STEP, { tabId, step: checkStepOf(step), highlight: true });
      if (mine !== token || closed) return;
      const r = /** @type {import('../lib/replay-check.js').CheckResult} */ (reply['result']);
      const before = results[cur]?.status;
      results[cur] = { index: step.index, instruction: step.instruction, ...r };
      note = null;
      if (r.status !== before) announce(`Step ${step.index}: ${describeResult(r)}`);
    } catch (e) {
      if (mine !== token || closed) return;
      const code = e instanceof Error && 'code' in e ? /** @type {any} */ (e).code : '';
      if (code === ERR.E_TAB_CLOSED) {
        note = 'That tab was closed. Pick another one.';
        phase = 'pick';
        tabId = null;
      } else if (code === ERR.E_PERMISSION_REFUSED) {
        note = 'Shuttle needs access to the page to look at it.';
        access = await hasAccess();
        phase = 'pick';
      } else if (code === ERR.E_RESTRICTED_PAGE) {
        note = "Shuttle can't look at this kind of page. Open the page for this step in a normal tab.";
      } else {
        // Passing (the page is still loading, a frame went away): the timer looks again.
        note = quiet ? null : 'The page is not ready. Shuttle will look again.';
      }
    } finally {
      if (mine === token) busy = false;
    }
    // A look from the timer that finds the same thing leaves the panel alone (no flicker, and a
    // button under the pointer stays where it is).
    if (!closed && !(quiet && shown() === before)) render();
  };

  const finish = () => {
    phase = 'done';
    token += 1;
    busy = false;
    checkedAt = `${new Date().toISOString().slice(0, 16).replace('T', ' ')} UTC`;
    render();
  };

  /** Moves on to the next step and looks at it, or ends after the last. */
  const advance = () => {
    cur += 1;
    if (cur >= steps.length) {
      finish();
      return;
    }
    render();
    void runCheck(false);
  };

  const onContinue = () => {
    const status = results[cur]?.status;
    if (status === 'pending' || status === 'page-mismatch') void runCheck(false);
    else advance();
  };
  const onSkip = () => {
    const r = results[cur];
    if (r) results[cur] = { ...r, status: 'skipped', rank: null, kind: null, matches: 0 };
    token += 1;
    busy = false;
    advance();
  };
  const onStop = () => finish();

  const start = () => {
    resetResults();
    cur = 0;
    phase = 'running';
    note = null;
    render();
    void runCheck(false);
  };

  const pollTimer = setInterval(() => {
    if (phase !== 'running' || busy) return;
    const status = results[cur]?.status;
    if (status === 'pending' || status === 'page-mismatch') void runCheck(true);
  }, POLL_MS);
  const tabsTimer = setInterval(async () => {
    if (phase !== 'pick' || closed) return;
    access = await hasAccess();
    const before = tabsSignature();
    await loadTabs();
    if (phase === 'pick' && tabsSignature() !== before) render();
  }, TABS_MS);

  // Views --------------------------------------------------------------------------------------------------
  /** @param {StepReport} r @returns {HTMLElement} */
  const statusPill = (r) => {
    const label = { ok: 'Found', missing: 'Not found', ambiguous: 'Several', 'page-mismatch': 'Other page', skipped: 'Skipped', pending: 'Not checked' }[r.status];
    return h('span', { class: 'rvc-pill', 'data-status': r.status }, label);
  };

  const stepList = () =>
    h(
      'ol',
      { class: 'rvc-list', 'aria-label': 'Steps' },
      ...results.map((r, i) =>
        h(
          'li',
          { class: 'rvc-item', 'data-current': phase === 'running' && i === cur ? 'true' : null },
          h('span', { class: 'rvc-num' }, String(r.index)),
          h('span', { class: 'rvc-text' }, r.instruction),
          statusPill(r),
        ),
      ),
    );

  const pickView = () => {
    // The one tab that already shows the first step's page is picked for the owner.
    const first = steps[0];
    const matching = first ? tabs.filter((t) => urlMatches(t.url, checkStepOf(first).urlPattern)) : [];
    if (tabId === null && matching.length === 1) tabId = /** @type {number} */ (matching[0]?.id ?? null);
    /** @type {(HTMLElement|null)[]} */
    const parts = [
      h('p', { class: 'rvc-lead' }, 'Find out which step no longer works, without recording again. Open the start page, pick its tab, then press Start. Shuttle only looks. It never clicks, types or changes anything on the page.'),
    ];
    if (note) parts.push(notice({ tone: 'warn', text: note }));
    const startUrl = webAddress(pattern.startUrl);
    if (startUrl) {
      parts.push(
        h(
          'div',
          { class: 'rvc-row' },
          h(
            'a',
            { class: 'n-btn n-btn-sm', href: startUrl, target: '_blank', rel: 'noopener noreferrer' },
            ui.icon('external'),
            h('span', { class: 'rv-btn-label' }, 'Open the start page'),
          ),
        ),
      );
    }
    if (!access) {
      parts.push(
        notice({ tone: 'info', text: `To look at a page, Shuttle needs your OK to see ${siteNames(wanted.origins)}. It only reads the page while you check, and changes nothing.` }),
      );
      parts.push(
        h(
          'div',
          { class: 'rvc-row' },
          button({
            label: 'Allow access',
            variant: 'primary',
            onClick: async () => {
              access = await chrome.permissions.request(wanted).catch(() => false);
              note = access ? null : "Without access Shuttle can't look at other pages.";
              await loadTabs();
              render();
            },
          }),
        ),
      );
    } else {
      parts.push(
        h('h3', { class: 'rvc-sub', id: 'rvc-tabs-label' }, 'Pick the tab to check'),
        tabs.length === 0
          ? h('p', { class: 'rvc-muted' }, 'No web pages are open yet. Open the start page above.')
          : h(
              'div',
              { class: 'rvc-tabs', role: 'radiogroup', 'aria-labelledby': 'rvc-tabs-label' },
              ...tabs.map((t) =>
                h(
                  'label',
                  { class: 'rvc-tab' },
                  h('input', {
                    type: 'radio',
                    name: 'rvc-tab',
                    value: String(t.id),
                    checked: t.id === tabId,
                    onchange: () => {
                      tabId = t.id;
                      render();
                    },
                  }),
                  h('span', { class: 'rvc-tab-text' }, h('span', { class: 'rvc-tab-title' }, t.title || t.host), h('span', { class: 'rvc-muted' }, t.host)),
                ),
              ),
            ),
        h(
          'div',
          { class: 'rvc-row' },
          (() => {
            const b = button({ label: 'Start', variant: 'primary', onClick: start });
            b.dataset['act'] = 'start';
            b.disabled = tabId === null;
            return b;
          })(),
        ),
      );
    }
    return h('div', { class: 'rvc-view' }, ...parts, stepList());
  };

  const runningView = () => {
    const step = steps[cur];
    const r = results[cur];
    if (!step || !r) return h('div');
    const text = busy ? 'Looking…' : describeResult(r);
    const mismatch = !busy && r.status === 'page-mismatch';
    const actions = [
      ['continue', 'Continue', 'primary', onContinue],
      ['again', 'Check again', 'secondary', () => void runCheck(false)],
      ['skip', 'Skip', 'secondary', onSkip],
      ['stop', 'Stop', 'quiet', onStop],
    ];
    return h(
      'div',
      { class: 'rvc-view' },
      h('p', { class: 'rvc-count' }, `Step ${cur + 1} of ${steps.length}`),
      h('p', { class: 'rvc-instruction' }, step.instruction),
      h('p', { class: 'rvc-status', 'data-status': busy ? 'pending' : r.status, role: 'status' }, text),
      note ? notice({ tone: 'warn', text: note }) : null,
      mismatch
        ? h('p', { class: 'rvc-muted' }, 'Shuttle keeps looking while you open that page.')
        : r.status === 'ok' || r.status === 'missing' || r.status === 'ambiguous'
          ? h('p', { class: 'rvc-muted' }, 'Do this step yourself on the page, then press Continue.')
          : null,
      h(
        'div',
        { class: 'rvc-row' },
        ...actions.map(([act, label, variant, fn]) => {
          const b = button({ label: /** @type {string} */ (label), variant: /** @type {any} */ (variant), size: 'sm', onClick: /** @type {() => void} */ (fn) });
          b.dataset['act'] = /** @type {string} */ (act);
          if (act === 'again') b.disabled = busy;
          return b;
        }),
      ),
      stepList(),
    );
  };

  const doneView = () => {
    const checked = results.filter((r) => r.status === 'ok' || r.status === 'missing' || r.status === 'ambiguous');
    const bad = results.filter((r) => r.status === 'missing' || r.status === 'ambiguous');
    const mismatch = results.filter((r) => r.status === 'page-mismatch');
    const first = bad[0] ?? mismatch[0];
    /** @type {HTMLElement} */
    let summary;
    if (bad.length === 0 && mismatch.length === 0 && checked.length === steps.length) {
      summary = notice({ tone: 'success', text: `All ${steps.length} steps still work.` });
    } else if (bad.length > 0) {
      summary = notice({ tone: 'error', text: `Step ${first?.index} no longer works. ${checked.length} of ${steps.length} steps were checked.` });
    } else {
      summary = notice({ tone: 'warn', text: `${checked.length} of ${steps.length} steps were checked.${mismatch.length ? ` Step ${mismatch[0]?.index} was not on its page.` : ''}` });
    }
    return h(
      'div',
      { class: 'rvc-view' },
      summary,
      h(
        'div',
        { class: 'rvc-row' },
        (() => {
          const b = button({
            label: 'Copy report',
            icon: 'copy',
            variant: 'primary',
            size: 'sm',
            onClick: async () => {
              const ok = await ui.copyText(reportText({ title: pattern.title, checkedAt, steps: results }));
              ui.showToast(ok ? 'Report copied.' : "Couldn't copy. Try again.");
            },
          });
          b.dataset['act'] = 'copy';
          return b;
        })(),
        button({
          label: 'Check again',
          size: 'sm',
          onClick: async () => {
            phase = 'pick';
            note = null;
            await loadTabs();
            render();
          },
        }),
        button({ label: 'Close', variant: 'quiet', size: 'sm', onClick: () => sheet.close() }),
      ),
      stepList(),
    );
  };

  function render() {
    if (closed) return;
    const active = document.activeElement instanceof HTMLElement ? document.activeElement.dataset['act'] : undefined;
    const view = phase === 'pick' ? pickView() : phase === 'running' ? runningView() : doneView();
    body.replaceChildren(view);
    if (active) /** @type {HTMLElement|null} */ (body.querySelector(`[data-act="${active}"]:not(:disabled)`))?.focus();
  }

  await loadTabs();
  render();
}
