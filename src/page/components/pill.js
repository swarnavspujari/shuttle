// @ts-check
/**
 * The recording controls (docs/product/screens.md 4; the control window row in 3.2 and 3.3).
 * One component for the in-page pill frame (`variant: 'page'`) and the control window
 * (`variant: 'window'`). It renders from `RecState` only and sends commands through `send`.
 */

import { attachTooltip, createLive, formatClock, h, icon } from './ui.js';

/** @typedef {import('../../shared/types.js').RecState} RecState */
/** @typedef {import('../../shared/types.js').Command} Command */
/** @typedef {import('../../shared/types.js').StopReason} StopReason */
/** @typedef {import('./ui.js').Live} Live */

/**
 * @typedef {Object} PillOptions
 * @property {'video'|'steps'} kind
 * @property {'page'|'window'} [variant]
 * @property {(command: Command, reason: StopReason|null) => Promise<void>} send
 * @property {() => number} [now] Epoch ms (injected for tests).
 * @property {boolean} [shrink] Collapse after 3 s without hover or focus (page only).
 * @property {(dx: number, dy: number) => void} [onMove] Drag handle and arrow keys (page only).
 * @property {() => void} [onLayout] Called after the pill changed size.
 * @property {(tip: HTMLElement|null, target: HTMLElement) => void} [placeTip] Where tooltips go.
 * @property {(n: number) => Promise<string|null>} [stepText] The instruction of step n, if known.
 * @property {Live} [live]
 * @property {{ watch: (el: Element) => void, allows: (e: Event) => boolean }} [guard] Clicks on
 *   Stop, Finish, Start over, Delete recording and the confirm button count only when this allows
 *   them (the page variant passes `visibilityGuard()`, contracts.md 5.3).
 */

/**
 * @typedef {Object} PillHandle
 * @property {(rec: RecState|null) => void} update
 * @property {(on: boolean) => void} setShrink
 * @property {() => void} destroy
 * @property {HTMLElement} element
 */

const COLLAPSE_MS = 3000;
const ANNOUNCE_GAP_MS = 2000;
const LAST_MINUTES_MS = 300_000;
const MOVE_PX = 16;
const MOVE_BIG_PX = 64;

/**
 * @param {HTMLElement} root
 * @param {PillOptions} o
 * @returns {PillHandle}
 */
export function mountPill(root, o) {
  const variant = o.variant ?? 'page';
  const now = o.now ?? (() => Date.now());
  const live = o.live ?? createLive(root);
  const placeTip =
    o.placeTip ??
    ((tip, target) => {
      tipLayer.replaceChildren();
      tipTarget = tip ? target : null;
      if (tip) {
        tipLayer.append(tip);
        const r = target.getBoundingClientRect();
        const w = wrap.getBoundingClientRect();
        tip.style.setProperty('left', `${Math.round(r.left - w.left + r.width / 2)}px`);
      }
      o.onLayout?.();
    });

  /** @type {RecState|null} */
  let rec = null;
  /** @type {'start-over'|'delete'|null} */
  let confirming = null;
  let collapsed = false;
  let shrink = variant === 'page' && o.shrink !== false;
  let hovered = false;
  let hadCamera = false;
  let warned = false;
  let lastStepCount = -1;
  let lastAnnounceAt = 0;
  /** @type {string|null} */
  let lastState = null;
  /** @type {ReturnType<typeof setTimeout>|null} */
  let collapseTimer = null;
  let rafId = 0;
  let lastTick = 0;
  /** @type {HTMLElement|null} The control whose tooltip shows. */
  let tipTarget = null;

  const tipLayer = h('div', { class: 'b3-tips', 'aria-hidden': 'true' });
  const bar = h('div', {
    class: `n-recbar b3-pill b3-pill-${variant}`,
    role: 'toolbar',
    'aria-label': o.kind === 'steps' ? 'Step capture controls' : 'Recording controls',
    'data-state': 'recording',
  });
  const wrap = h('div', { class: `b3-pill-wrap b3-pill-wrap-${variant}` }, tipLayer, bar);
  root.append(wrap);

  // --- pieces -----------------------------------------------------------------------------

  /**
   * @param {{ icon: string, label: () => string, onClick: () => void, className?: string, text?: string, guarded?: boolean }} spec
   * @returns {HTMLButtonElement}
   */
  function iconButton(spec) {
    const b = /** @type {HTMLButtonElement} */ (
      h('button', { type: 'button', class: `n-iconbtn ${spec.className ?? ''}`.trim() })
    );
    const glyph = icon(spec.icon);
    b.append(glyph);
    if (spec.text) b.append(h('span', { class: 'b3-btn-text', 'aria-hidden': 'true' }, spec.text));
    b.setAttribute('aria-label', spec.label());
    if (spec.guarded) guarded(b, spec.onClick);
    else b.addEventListener('click', spec.onClick);
    attachTooltip(b, spec.label, (tip, target) => placeTip(tip, target));
    return b;
  }

  /**
   * A click listener that runs only when `o.guard` allows the click.
   * @param {HTMLElement} el
   * @param {() => void} onClick
   */
  function guarded(el, onClick) {
    o.guard?.watch(el);
    el.addEventListener('click', (e) => {
      if (o.guard && !o.guard.allows(e)) return;
      onClick();
    });
  }

  /**
   * @param {HTMLElement} b
   * @param {string} name
   */
  function setIcon(b, name) {
    const glyph = b.querySelector('.n-icon');
    if (glyph) glyph.className = `n-icon n-i-${name}`;
  }

  /** @param {Command} command @param {StopReason|null} [reason] */
  function command(command, reason = null) {
    o.send(command, reason).catch(() => {
      live.assertive('Something went wrong. Try again.');
    });
  }

  const grip = h('button', {
    type: 'button',
    class: 'n-iconbtn b3-grip',
    'aria-label': 'Move controls',
    'aria-keyshortcuts': 'ArrowLeft ArrowRight ArrowUp ArrowDown',
  });
  grip.append(icon('grip', { size: 16 }));
  attachTooltip(grip, () => 'Move controls', (tip, target) => placeTip(tip, target));
  wireMove(grip);

  const dot = h('span', { class: 'n-recbar-dot', 'aria-hidden': 'true' });
  const pausedGlyph = icon('pause', { size: 16 });
  pausedGlyph.classList.add('b3-paused-glyph');
  const time = h('span', {
    class: 'n-recbar-time',
    role: 'timer',
    'aria-live': 'off',
    'aria-label': 'Recording time',
  });
  const timeText = h('span', {}, '00:00');
  const pausedText = h('span', { class: 'n-vh' }, '');
  time.append(timeText, pausedText);
  const status = h('span', { class: 'n-recbar-status' }, dot, pausedGlyph, time);

  const stepsLabel = h('span', { class: 'b3-steps-label' }, 'Capturing steps · 0');
  const stepsStatus = h(
    'span',
    { class: 'n-recbar-status b3-steps-status' },
    icon('steps', { size: 16 }),
    stepsLabel,
  );

  const pauseButton = iconButton({
    icon: 'pause',
    label: () => pauseLabel(),
    onClick: () => command(rec?.state === 'paused' ? 'resume' : 'pause'),
  });
  const restartButton = iconButton({
    icon: 'restart',
    label: () => 'Start over',
    onClick: () => openConfirm('start-over'),
    guarded: true,
  });
  const deleteButton = iconButton({
    icon: 'trash',
    label: () => 'Delete recording',
    onClick: () => openConfirm('delete'),
    guarded: true,
  });
  const micButton = iconButton({
    icon: 'mic',
    label: () => (rec?.micMuted ? 'Unmute microphone' : 'Mute microphone'),
    onClick: () => command(rec?.micMuted ? 'unmute' : 'mute'),
  });
  const cameraButton = iconButton({
    icon: 'camera',
    label: () => cameraLabel(),
    onClick: () => {
      if (!rec?.cameraOn) return;
      command(rec.cameraHidden ? 'camera-show' : 'camera-hide');
    },
  });
  const stepsCount = h(
    'span',
    { class: 'b3-steps-count' },
    icon('steps', { size: 16 }),
    h('span', { class: 'b3-steps-count-text' }, '0 steps'),
  );
  const offline = h('span', {
    class: 'b3-offline',
    role: 'img',
    tabindex: '0',
    'aria-label': "Saving on this computer. We'll send it when your server is back.",
  });
  offline.append(icon('cloud-off'));
  attachTooltip(
    offline,
    () => "Saving on this computer. We'll send it when your server is back.",
    (tip, target) => placeTip(tip, target),
  );
  const stopButton = iconButton({
    icon: 'stop',
    label: () => 'Stop recording (Alt+Shift+R)',
    onClick: () => command('stop', 'stopped'),
    className: 'n-recbar-stop',
    text: 'Stop',
    guarded: true,
  });
  stopButton.setAttribute('aria-keyshortcuts', 'Alt+Shift+R');
  const finishButton = /** @type {HTMLButtonElement} */ (
    h(
      'button',
      { type: 'button', class: 'n-btn n-btn-primary n-btn-sm b3-finish' },
      icon('check', { size: 16 }),
      'Finish',
    )
  );
  guarded(finishButton, () => command('stop', 'stopped'));

  const sep = () => h('span', { class: 'n-recbar-sep', 'aria-hidden': 'true' });
  const sepA = sep();
  const sepB = sep();
  const sepC = sep();

  const confirmText = h('span', { class: 'b3-confirm-text' });
  const confirmYes = /** @type {HTMLButtonElement} */ (
    h('button', { type: 'button', class: 'n-btn n-btn-danger n-btn-sm' })
  );
  const confirmNo = /** @type {HTMLButtonElement} */ (
    h('button', { type: 'button', class: 'n-btn n-btn-sm b3-keep' }, 'Keep recording')
  );
  const confirmRow = h(
    'span',
    { class: 'b3-confirm', role: 'group', 'aria-label': 'Confirm' },
    confirmText,
    confirmYes,
    confirmNo,
  );
  guarded(confirmYes, () => {
    const what = confirming;
    closeConfirm(false);
    if (what === 'start-over') command('restart');
    if (what === 'delete') command('discard');
  });
  confirmNo.addEventListener('click', () => closeConfirm(true));
  confirmRow.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      closeConfirm(true);
    }
  });

  // --- behaviour ----------------------------------------------------------------------------

  function pauseLabel() {
    const paused = rec?.state === 'paused';
    if (o.kind === 'steps') return paused ? 'Resume capturing' : 'Pause capturing';
    return paused ? 'Resume (Alt+Shift+P)' : 'Pause (Alt+Shift+P)';
  }

  function cameraLabel() {
    if (!rec?.cameraOn) return 'Camera not available';
    return rec.cameraHidden ? 'Show camera' : 'Hide camera';
  }

  /** @param {'start-over'|'delete'} what */
  function openConfirm(what) {
    confirming = what;
    expand();
    confirmText.textContent =
      what === 'start-over' ? "Start over? This deletes what you've recorded." : 'Delete this recording?';
    confirmYes.textContent = what === 'start-over' ? 'Start over' : 'Delete';
    render();
    confirmNo.focus();
  }

  /** @param {boolean} refocus */
  function closeConfirm(refocus) {
    const what = confirming;
    confirming = null;
    render();
    if (refocus) (what === 'delete' ? deleteButton : restartButton).focus();
    scheduleCollapse();
  }

  /** @param {HTMLElement} el */
  function wireMove(el) {
    if (variant !== 'page') return;
    /** @type {{ id: number, x: number, y: number }|null} */
    let drag = null;
    el.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      drag = { id: e.pointerId, x: e.screenX, y: e.screenY };
      el.setPointerCapture(e.pointerId);
      e.preventDefault();
    });
    el.addEventListener('pointermove', (e) => {
      if (!drag || e.pointerId !== drag.id) return;
      const dx = e.screenX - drag.x;
      const dy = e.screenY - drag.y;
      if (dx === 0 && dy === 0) return;
      drag.x = e.screenX;
      drag.y = e.screenY;
      o.onMove?.(dx, dy);
    });
    const end = () => {
      drag = null;
    };
    el.addEventListener('pointerup', end);
    el.addEventListener('pointercancel', end);
    el.addEventListener('keydown', (e) => {
      const step = e.shiftKey ? MOVE_BIG_PX : MOVE_PX;
      /** @type {Record<string, [number, number]>} */
      const moves = {
        ArrowLeft: [-step, 0],
        ArrowRight: [step, 0],
        ArrowUp: [0, -step],
        ArrowDown: [0, step],
      };
      const m = moves[e.key];
      if (!m) return;
      e.preventDefault();
      o.onMove?.(m[0], m[1]);
    });
  }

  function expand() {
    if (collapseTimer !== null) clearTimeout(collapseTimer);
    collapseTimer = null;
    if (!collapsed) return;
    collapsed = false;
    render();
  }

  function scheduleCollapse() {
    if (collapseTimer !== null) clearTimeout(collapseTimer);
    collapseTimer = null;
    if (!shrink || o.kind === 'steps') return;
    collapseTimer = setTimeout(() => {
      collapseTimer = null;
      const focusInside = wrap.contains(document.activeElement) && document.hasFocus();
      if (hovered || focusInside || confirming !== null) return;
      collapsed = true;
      placeTip(null, bar);
      render();
    }, COLLAPSE_MS);
  }

  /**
   * Room for tooltips above the pill, while the pointer or the focus is in it. It is never
   * changed by a tooltip itself: a frame that resizes under a still pointer makes the browser
   * test the hover again at the old spot, which would flip a tooltip on and off forever.
   */
  function setRoom() {
    if (variant !== 'page') return;
    const focusInside = wrap.contains(document.activeElement) && document.hasFocus();
    const want = hovered || focusInside;
    if (wrap.hasAttribute('data-tip') === want) return;
    wrap.toggleAttribute('data-tip', want);
    o.onLayout?.();
  }

  wrap.addEventListener('pointerenter', () => {
    hovered = true;
    setRoom();
    expand();
  });
  wrap.addEventListener('pointerleave', () => {
    hovered = false;
    setRoom();
    scheduleCollapse();
  });
  wrap.addEventListener('focusin', () => {
    setRoom();
    expand();
  });
  wrap.addEventListener('focusout', () =>
    setTimeout(() => {
      setRoom();
      scheduleCollapse();
    }, 0),
  );
  window.addEventListener('blur', () => scheduleCollapse());

  // The collapsed dot: focusable so keyboard users can open the controls.
  bar.addEventListener('keydown', (e) => {
    if (collapsed && (e.key === 'Enter' || e.key === ' ')) {
      e.preventDefault();
      expand();
    }
  });

  /** @param {number} n */
  function stepsText(n) {
    return n === 1 ? '1 step' : `${n} steps`;
  }

  /** @param {number} n */
  async function announceStep(n) {
    const t = now();
    if (t - lastAnnounceAt < ANNOUNCE_GAP_MS) return;
    lastAnnounceAt = t;
    let text = null;
    try {
      text = (await o.stepText?.(n)) ?? null;
    } catch {
      text = null;
    }
    live.polite(text ? `Step ${n}: ${text}` : `Step ${n}`);
  }

  function tick() {
    rafId = 0;
    if (!rec) return;
    const t = now();
    if (t - lastTick >= 250) {
      lastTick = t;
      const elapsed = rec.activeMs + (rec.state === 'recording' ? t - rec.clockAt : 0);
      timeText.textContent = formatClock(elapsed);
      const lastMinutes = rec.limitMs - elapsed <= LAST_MINUTES_MS;
      bar.toggleAttribute('data-warn', lastMinutes);
      if (lastMinutes && !warned && rec.state === 'recording') {
        warned = true;
        live.polite('5 minutes left. The video stops at 2 hours.');
      }
    }
    if (rec.state === 'recording' || rec.state === 'paused') rafId = requestAnimationFrame(tick);
  }

  function render() {
    const r = rec;
    const steps = o.kind === 'steps';
    const paused = r?.state === 'paused';
    bar.setAttribute('data-state', paused ? 'paused' : 'recording');
    bar.toggleAttribute('data-collapsed', collapsed);
    wrap.toggleAttribute('data-collapsed', collapsed);
    if (collapsed) {
      bar.setAttribute('tabindex', '0');
      bar.setAttribute('aria-label', 'Recording controls, recording time');
    } else {
      bar.removeAttribute('tabindex');
      bar.setAttribute('aria-label', steps ? 'Step capture controls' : 'Recording controls');
    }
    pausedText.textContent = paused ? ' Paused' : '';

    pauseButton.setAttribute('aria-label', pauseLabel());
    setIcon(pauseButton, paused ? 'play' : 'pause');

    const micMuted = Boolean(r?.micMuted);
    micButton.setAttribute('aria-label', micMuted ? 'Unmute microphone' : 'Mute microphone');
    micButton.setAttribute('aria-pressed', String(micMuted));
    micButton.toggleAttribute('data-off', micMuted);
    setIcon(micButton, micMuted ? 'mic-off' : 'mic');

    const camOn = Boolean(r?.cameraOn);
    const camHidden = Boolean(r?.cameraHidden);
    cameraButton.setAttribute('aria-label', cameraLabel());
    cameraButton.toggleAttribute('data-off', !camOn || camHidden);
    cameraButton.setAttribute('aria-pressed', String(camOn && camHidden));
    cameraButton.setAttribute('aria-disabled', String(!camOn));
    setIcon(cameraButton, camOn && !camHidden ? 'camera' : 'camera-off');

    const n = r?.stepCount ?? 0;
    const countText = stepsCount.querySelector('.b3-steps-count-text');
    if (countText) countText.textContent = stepsText(n);
    stepsLabel.textContent = `Capturing steps · ${n}`;

    /** @type {(Node|null)[]} */
    let children;
    if (collapsed) {
      children = [status];
    } else if (confirming !== null) {
      children = [variant === 'page' ? grip : null, status, sepA, confirmRow];
    } else if (steps) {
      children = [
        variant === 'page' ? grip : null,
        stepsStatus,
        sepA,
        pauseButton,
        // Narrating: a visible way to mute the microphone (its audio goes to the transcript only).
        r?.micOn ? micButton : null,
        sepB,
        finishButton,
      ];
    } else {
      const devices = [r?.micOn ? micButton : null, camOn || hadCamera ? cameraButton : null];
      const hasDevices = devices.some((d) => d !== null);
      children = [
        variant === 'page' ? grip : null,
        status,
        sepA,
        pauseButton,
        restartButton,
        deleteButton,
        hasDevices ? sepB : null,
        ...devices,
        r?.captureSteps ? sepC : null,
        r?.captureSteps ? stepsCount : null,
        r?.server === 'offline' ? offline : null,
        stopButton,
      ];
    }
    // A tooltip that shows keeps the control's current name (Pause becomes Resume).
    const tip = tipLayer.querySelector('.b3-tip');
    const tipText = tipTarget?.getAttribute('aria-label');
    if (tip && tipText) tip.textContent = tipText;
    const wanted = children.filter((c) => c !== null);
    const same =
      wanted.length === bar.childNodes.length && wanted.every((c, i) => bar.childNodes[i] === c);
    if (!same) bar.replaceChildren(...wanted);
    o.onLayout?.();
  }

  /** @param {RecState|null} next */
  function update(next) {
    const before = rec;
    rec = next;
    if (!next) {
      render();
      return;
    }
    if (next.cameraOn) hadCamera = true;
    if (before && before.state !== next.state) {
      if (next.state === 'paused') live.polite('Paused');
      if (before.state === 'paused' && next.state === 'recording') {
        live.polite(o.kind === 'steps' ? 'Capturing again' : 'Recording again');
      }
    }
    if (lastStepCount >= 0 && next.stepCount > lastStepCount) void announceStep(next.stepCount);
    lastStepCount = next.stepCount;
    if (lastState === null) scheduleCollapse();
    lastState = next.state;
    lastTick = 0;
    render();
    if (rafId !== 0) cancelAnimationFrame(rafId);
    rafId = 0;
    tick();
  }

  return {
    update,
    setShrink(on) {
      shrink = variant === 'page' && on;
      if (!shrink) expand();
      else scheduleCollapse();
    },
    destroy() {
      if (collapseTimer !== null) clearTimeout(collapseTimer);
      if (rafId !== 0) cancelAnimationFrame(rafId);
      wrap.remove();
    },
    element: wrap,
  };
}
