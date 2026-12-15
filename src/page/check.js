// @ts-check
/**
 * The page side of "Check steps" (docs/contracts.md 5.5, docs/product/pattern-format.md 6). The
 * service worker injects this classic script into every frame of the tab the owner picked, then
 * calls `shuttleCheckRun(arg)` in each frame (an isolated-world global, no message listener).
 *
 * It only LOOKS: it never clicks, types, submits or fills anything. `find` counts the elements
 * that each ranked selector of a step matches; `highlight` draws a temporary outline around the
 * element that was found and removes it again. The page is hostile: its strings are compared as
 * data, never run, and nothing it holds is sent anywhere.
 */

(() => {
  const shared = /** @type {Record<string, any>} */ (globalThis);
  if (typeof shared['shuttleCheckRun'] === 'function') return;

  const MAX_NAME = 120;
  const MAX_TEXT = 80;
  /** How long the outline stays, in ms. */
  const HIGHLIGHT_MS = 2500;
  /** Most elements outlined for one step. */
  const MAX_OUTLINED = 5;

  // ---- copied from src/page/steps-core.js: begin (a test compares each function with the original) ----
  /** @param {string|null|undefined} s @returns {string} */
  const collapse = (s) => (s ?? '').replace(/\s+/g, ' ').trim();

  /**
   * @param {string} s
   * @param {number} max
   * @returns {string}
   */
  function cap(s, max) {
    return s.length > max ? `${s.slice(0, max - 1)}…` : s;
  }

  /** Input types whose value is typed (a change gives a `type` step). */
  const TEXT_TYPES = new Set([
    'text', 'email', 'search', 'tel', 'url', 'password', 'number', 'date', 'time',
    'datetime-local', 'month', 'week',
  ]);

  /** Roles whose name comes from their content. */
  const NAME_FROM_CONTENT = new Set([
    'button', 'link', 'heading', 'option', 'menuitem', 'menuitemcheckbox', 'menuitemradio', 'tab',
    'treeitem', 'cell', 'gridcell', 'columnheader', 'rowheader', 'checkbox', 'radio', 'switch',
    'tooltip', 'row',
  ]);

  /** @type {Readonly<Record<string, string>>} */
  const INPUT_ROLES = Object.freeze({
    button: 'button',
    submit: 'button',
    reset: 'button',
    image: 'button',
    checkbox: 'checkbox',
    radio: 'radio',
    range: 'slider',
    number: 'spinbutton',
    search: 'searchbox',
    hidden: 'generic',
    file: 'button',
    color: 'button',
  });

  /**
   * @param {Element} el
   * @returns {boolean}
   */
  function isHiddenNode(el) {
    if (el.getAttribute('aria-hidden') === 'true' || el.hasAttribute('hidden')) return true;
    const tag = el.localName;
    return tag === 'script' || tag === 'style' || tag === 'template' || tag === 'noscript';
  }

  /**
   * Text of a node's content, as the accessible-name rules read it (simplified).
   * @param {Node} node
   * @param {number} [depth]
   * @returns {string}
   */
  function contentText(node, depth = 0) {
    if (depth > 30) return '';
    if (node.nodeType === Node.TEXT_NODE) return node.nodeValue ?? '';
    if (!(node instanceof Element) && !(node instanceof DocumentFragment)) return '';
    if (node instanceof Element) {
      if (isHiddenNode(node)) return '';
      const label = node.getAttribute('aria-label');
      if (depth > 0 && label && collapse(label) !== '') return ` ${label} `;
      if (node.localName === 'img') return ` ${node.getAttribute('alt') ?? ''} `;
      if (node.localName === 'slot') {
        const assigned = /** @type {HTMLSlotElement} */ (node).assignedNodes({ flatten: true });
        if (assigned.length > 0) return assigned.map((n) => contentText(n, depth + 1)).join('');
      }
      if (node.shadowRoot) return contentText(node.shadowRoot, depth + 1);
    }
    let out = '';
    for (const child of node.childNodes) out += contentText(child, depth + 1);
    if (node instanceof Element && depth > 0) {
      const display = node.localName;
      if (/^(div|p|li|br|h[1-6]|tr|td|th|section|article|header|footer)$/.test(display)) {
        out = ` ${out} `;
      }
    }
    return out;
  }

  /**
   * @param {Element} el
   * @returns {string} Lowercase input type ('' for non-inputs).
   */
  function inputType(el) {
    if (el.localName !== 'input') return '';
    return (el.getAttribute('type') ?? 'text').toLowerCase().trim() || 'text';
  }

  /**
   * The ARIA role, explicit or implicit.
   * @param {Element} el
   * @returns {string}
   */
  function roleOf(el) {
    const explicit = collapse(el.getAttribute('role')).split(' ')[0];
    if (explicit) return explicit.toLowerCase();
    switch (el.localName) {
      case 'a':
      case 'area':
        return el.hasAttribute('href') ? 'link' : 'generic';
      case 'button':
      case 'summary':
        return 'button';
      case 'input': {
        const t = inputType(el);
        if (t === 'checkbox' && el.hasAttribute('switch')) return 'switch';
        if (el.hasAttribute('list') && TEXT_TYPES.has(t)) return 'combobox';
        return INPUT_ROLES[t] ?? 'textbox';
      }
      case 'textarea':
        return 'textbox';
      case 'select': {
        const s = /** @type {HTMLSelectElement} */ (el);
        return s.multiple || s.size > 1 ? 'listbox' : 'combobox';
      }
      case 'option':
        return 'option';
      case 'h1':
      case 'h2':
      case 'h3':
      case 'h4':
      case 'h5':
      case 'h6':
        return 'heading';
      case 'img':
        return 'img';
      case 'dialog':
        return 'dialog';
      default:
        return el instanceof HTMLElement && el.isContentEditable ? 'textbox' : 'generic';
    }
  }

  /**
   * @param {Element} el
   * @returns {boolean}
   */
  function isFormControl(el) {
    return ['input', 'select', 'textarea', 'button', 'meter', 'progress', 'output'].includes(
      el.localName,
    );
  }

  /**
   * The text of the `<label>`s of a form control, without the control's own value.
   * @param {Element} el
   * @returns {string}
   */
  function labelText(el) {
    const labels = /** @type {HTMLInputElement} */ (el).labels;
    if (!labels || labels.length === 0) return '';
    return collapse(
      [...labels]
        .map((label) => {
          let text = '';
          for (const child of label.childNodes) {
            if (child instanceof Element && isFormControl(child)) continue;
            text += contentText(child, 1);
          }
          return text;
        })
        .join(' '),
    );
  }

  /**
   * @param {Element} el
   * @returns {string}
   */
  function rawName(el) {
    const root = /** @type {Document|ShadowRoot} */ (el.getRootNode());
    const ids = collapse(el.getAttribute('aria-labelledby'));
    if (ids) {
      const text = collapse(
        ids
          .split(' ')
          .map((id) => root.getElementById?.(id) ?? el.ownerDocument.getElementById(id))
          .map((n) => (n ? contentText(n, 1) : ''))
          .join(' '),
      );
      if (text) return text;
    }
    const aria = collapse(el.getAttribute('aria-label'));
    if (aria) return aria;
    const role = roleOf(el);
    const type = inputType(el);
    if (isFormControl(el) && el.localName !== 'button') {
      const label = labelText(el);
      if (label) return label;
      if (type === 'submit' || type === 'button' || type === 'reset') {
        const value = collapse(el.getAttribute('value'));
        if (value) return value;
        if (type === 'submit') return 'Submit';
        if (type === 'reset') return 'Reset';
      }
      if (type === 'image') {
        const alt = collapse(el.getAttribute('alt'));
        if (alt) return alt;
      }
    }
    if (NAME_FROM_CONTENT.has(role) && !(el.localName === 'input')) {
      const text = collapse(contentText(el));
      if (text) return text;
    }
    const title = collapse(el.getAttribute('title'));
    if (title) return title;
    if (el.localName === 'img') return collapse(el.getAttribute('alt'));
    return collapse(el.getAttribute('placeholder'));
  }

  /**
   * Visible own text (null for fields, so typed text never leaks).
   * @param {Element} el
   * @returns {string}
   */
  function ownText(el) {
    if (isFormControl(el) && el.localName !== 'button') return '';
    if (el instanceof HTMLElement && el.isContentEditable) return '';
    return collapse(contentText(el));
  }

  /**
   * The text of every `<label>` by the control it labels, for one document (open shadow roots
   * included), in a single pass.
   * @param {Element[]} all Every element of the document (`deepElements`).
   * @returns {Map<Element, string>}
   */
  function labelMap(all) {
    /** @type {Map<Element, string[]>} */
    const parts = new Map();
    for (const el of all) {
      if (el.localName !== 'label') continue;
      const control = /** @type {HTMLLabelElement} */ (el).control;
      if (!control) continue;
      let text = '';
      for (const child of el.childNodes) {
        if (child instanceof Element && isFormControl(child)) continue;
        text += contentText(child, 1);
      }
      const list = parts.get(control) ?? [];
      list.push(text);
      parts.set(control, list);
    }
    /** @type {Map<Element, string>} */
    const out = new Map();
    for (const [control, list] of parts) out.set(control, collapse(list.join(' ')));
    return out;
  }

  /**
   * @param {Document|ShadowRoot|Element} root
   * @param {Element[]} [out]
   * @returns {Element[]} Every element in document order, entering open shadow roots.
   */
  function deepElements(root, out = []) {
    for (const el of root.querySelectorAll('*')) {
      out.push(el);
      if (el.shadowRoot) deepElements(el.shadowRoot, out);
    }
    return out;
  }

  /**
   * Runs a CSS path whose shadow boundaries are written as ` >>> `.
   * @param {Document} doc
   * @param {string} css
   * @returns {Element[]}
   */
  function deepQuery(doc, css) {
    /** @type {(Document|ShadowRoot)[]} */
    let roots = [doc];
    const parts = css.split(' >>> ');
    /** @type {Element[]} */
    let found = [];
    for (let i = 0; i < parts.length; i += 1) {
      found = [];
      for (const root of roots) {
        try {
          found.push(...root.querySelectorAll(/** @type {string} */ (parts[i])));
        } catch {
          return [];
        }
      }
      roots = found.map((el) => el.shadowRoot).filter((r) => r !== null);
    }
    return found;
  }
  // ---- copied from src/page/steps-core.js: end ----

  /**
   * The accessible name as the recorder wrote it, but with private values left as they are: a
   * recorded selector never holds a hidden value, so there is nothing to hide here.
   * @param {Element} el
   * @returns {string}
   */
  const accessibleName = (el) => cap(rawName(el), MAX_NAME);

  /**
   * @typedef {Object} Sel One ranked selector of a Pattern (pattern-format 1.4).
   * @property {string} kind
   * @property {string} [role]
   * @property {string} [name]
   * @property {string} [value]
   * @property {string} [css]
   * @property {string} [xpath]
   */

  /**
   * Every element of the document and of its open shadow roots that matches a CSS selector.
   * @param {Document} doc
   * @param {string} css
   * @returns {Element[]}
   */
  function queryEverywhere(doc, css) {
    /** @type {Element[]} */
    const found = [];
    /** @type {(Document|ShadowRoot)[]} */
    const roots = [doc];
    for (const el of doc.querySelectorAll('*')) if (el.shadowRoot) roots.push(el.shadowRoot);
    for (const root of roots) {
      try {
        found.push(...root.querySelectorAll(css));
      } catch {
        return [];
      }
    }
    return found;
  }

  /**
   * The elements that one selector matches now (the same rules as the recorder's, so a count of 1
   * means what it meant when recording).
   * @param {Sel} sel
   * @param {Document} doc
   * @param {Element[]} all `deepElements(doc)`.
   * @returns {Element[]}
   */
  function matchesOf(sel, doc, all) {
    switch (sel.kind) {
      case 'role':
        return all.filter((e) => roleOf(e) === sel.role && accessibleName(e) === sel.name);
      case 'testid':
      case 'css':
        return deepQuery(doc, sel.css ?? '');
      case 'id':
        return queryEverywhere(doc, sel.css ?? '');
      case 'label': {
        const wanted = sel.value ?? '';
        const labels = labelMap(all);
        return all.filter((e) => isFormControl(e) && labels.get(e) === wanted);
      }
      case 'text': {
        const text = sel.value ?? '';
        if (text === '' || text.length > MAX_TEXT) return [];
        return all.filter((e) => {
          if (!(e.textContent ?? '').includes(text.slice(0, 20))) return false;
          if (ownText(e) !== text) return false;
          return ![...e.children].some((c) => ownText(c) === text);
        });
      }
      case 'xpath': {
        /** @type {Element[]} */
        const out = [];
        try {
          const snap = doc.evaluate(sel.xpath ?? '', doc, null, XPathResult.ORDERED_NODE_SNAPSHOT_TYPE, null);
          for (let i = 0; i < snap.snapshotLength; i += 1) {
            const n = snap.snapshotItem(i);
            if (n instanceof Element) out.push(n);
          }
        } catch {
          return [];
        }
        return out;
      }
      default:
        return [];
    }
  }

  /**
   * The recorded name was stored with private values replaced by "[hidden]": each such part matches
   * any text, so a name that held a private value is not reported missing.
   * @param {Element} e
   * @param {string|null} name
   * @returns {boolean}
   */
  function sameName(e, name) {
    if (!name) return true;
    const live = accessibleName(e);
    if (!name.includes('[hidden]')) return live === name;
    const parts = name.split('[hidden]').map((p) => p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
    return new RegExp(`^${parts.join('.*')}$`, 's').test(live);
  }

  /**
   * A structural selector (where it sits in the page) can land on a different element after the
   * page changes: the neighbour that took its place. A hit counts only when it is still the same
   * kind of thing with the same name (when the step knows them).
   * @param {Sel} sel
   * @param {Element[]} els
   * @param {string|null} role
   * @param {string|null} name
   * @returns {Element[]}
   */
  function sameThing(sel, els, role, name) {
    if (sel.kind !== 'css' && sel.kind !== 'xpath') return els;
    return els.filter((e) => (!role || role === 'generic' || roleOf(e) === role) && sameName(e, name));
  }

  /**
   * How deep this frame is below the top page.
   * @returns {number}
   */
  function frameDepth() {
    // One origin per frame above this one (Chrome lists them even when they are other origins).
    const origins = location.ancestorOrigins;
    if (origins) return origins.length;
    return window.parent === window ? 0 : 1;
  }

  /**
   * @param {Sel[]} sels
   * @param {string|null} role
   * @param {string|null} name
   * @returns {Element[][]} The elements of each selector.
   */
  function allMatches(sels, role, name) {
    const doc = document;
    const all = deepElements(doc);
    return sels.map((sel) => sameThing(sel, matchesOf(sel, doc, all), role, name));
  }

  /**
   * Draws an outline around elements that are already in view, for a moment, then removes it. The
   * page is not scrolled. The outline is the one thing this script adds to the page: a single
   * element with a closed shadow root (so the page's own scripts and styles cannot reach into it),
   * removed after a moment, on scroll, or when the page is left. It never takes a click.
   * @param {Element[]} els
   * @returns {boolean} False when none of them is in view (nothing was drawn).
   */
  function outline(els) {
    const seen = els.slice(0, MAX_OUTLINED).filter((el) => {
      const r = el.getBoundingClientRect();
      return r.width > 0 && r.height > 0 && r.bottom > 0 && r.right > 0 && r.top < innerHeight && r.left < innerWidth;
    });
    if (seen.length === 0) return false;
    const host = document.createElement('div');
    const hostStyle = (/** @type {string} */ name, /** @type {string} */ value) => host.style.setProperty(name, value, 'important');
    hostStyle('all', 'initial');
    hostStyle('position', 'fixed');
    hostStyle('top', '0');
    hostStyle('left', '0');
    hostStyle('width', '0');
    hostStyle('height', '0');
    hostStyle('pointer-events', 'none');
    hostStyle('z-index', '2147483647');
    const root = host.attachShadow({ mode: 'closed' });
    for (const el of seen) {
      const r = el.getBoundingClientRect();
      const box = document.createElement('div');
      const set = (/** @type {string} */ name, /** @type {string} */ value) => box.style.setProperty(name, value);
      set('position', 'fixed');
      set('left', `${Math.round(r.left - 4)}px`);
      set('top', `${Math.round(r.top - 4)}px`);
      set('width', `${Math.round(r.width + 8)}px`);
      set('height', `${Math.round(r.height + 8)}px`);
      set('box-sizing', 'border-box');
      set('border', '3px solid #2357c4');
      set('border-radius', '6px');
      set('box-shadow', '0 0 0 1px #ffffff, 0 0 0 4px rgba(35, 87, 196, 0.25)');
      set('pointer-events', 'none');
      root.append(box);
    }
    const remove = () => {
      host.remove();
      removeEventListener('scroll', remove, true);
      removeEventListener('pagehide', remove);
    };
    document.documentElement.append(host);
    setTimeout(remove, HIGHLIGHT_MS);
    addEventListener('scroll', remove, { capture: true, passive: true });
    addEventListener('pagehide', remove);
    return true;
  }

  /**
   * @param {unknown} v
   * @returns {Sel[]}
   */
  function cleanSels(v) {
    if (!Array.isArray(v)) return [];
    return v
      .filter((s) => s && typeof s === 'object' && typeof s.kind === 'string')
      .slice(0, 5)
      .map((s) => ({
        kind: String(s.kind),
        role: typeof s.role === 'string' ? s.role : undefined,
        name: typeof s.name === 'string' ? s.name : undefined,
        value: typeof s.value === 'string' ? s.value : undefined,
        css: typeof s.css === 'string' ? s.css : undefined,
        xpath: typeof s.xpath === 'string' ? s.xpath : undefined,
      }));
  }

  /**
   * `find`: how many elements each selector matches in this frame. `highlight`: outline the
   * elements of one selector.
   * @param {{ op: string, selectors: unknown, role: unknown, name: unknown, depth: unknown, index?: unknown }} arg
   * @returns {{ href: string, depth: number, counts: number[] }|{ done: boolean }|null}
   */
  function run(arg) {
    if (!arg || typeof arg !== 'object') return null;
    const sels = cleanSels(arg.selectors);
    const role = typeof arg.role === 'string' ? arg.role : null;
    const name = typeof arg.name === 'string' && arg.name !== '' ? arg.name : null;
    const depth = frameDepth();
    // Only the frames at the recorded depth are searched; the others just report where they are.
    if (arg.depth !== depth) return arg.op === 'find' ? { href: location.href, depth, counts: sels.map(() => 0) } : { done: false };
    const found = allMatches(sels, role, name);
    if (arg.op === 'highlight') {
      const els = found[Number(arg.index)] ?? [];
      return { done: els.length > 0 && outline(els) };
    }
    if (arg.op !== 'find') return null;
    return { href: location.href, depth, counts: found.map((els) => els.length) };
  }
  shared['shuttleCheckRun'] = run;
})();
