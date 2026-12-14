// Fixture helper (main world): records every DOM change so a test can prove that Shuttle adds
// nothing to the page but its one host element.
/** @type {any} */ (window).__mutations = [];
new MutationObserver((records) => {
  for (const r of records) {
    /** @type {any} */ (window).__mutations.push({
      type: r.type,
      target: r.target.nodeName,
      attribute: r.attributeName,
      added: [...r.addedNodes].map((n) => n.nodeName),
      removed: [...r.removedNodes].map((n) => n.nodeName),
    });
  }
}).observe(document, { subtree: true, childList: true, attributes: true, characterData: true });
