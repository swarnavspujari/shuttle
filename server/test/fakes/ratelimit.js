// @ts-check
/** FakeRateLimit: the Workers Rate Limiting binding with a fixed window on a manual clock. */

export class FakeClock {
  constructor(start = Date.UTC(2026, 11, 13, 12, 0, 0)) {
    this.ms = start;
  }
  now() {
    return this.ms;
  }
  /** @param {number} ms */
  advance(ms) {
    this.ms += ms;
  }
}

export class FakeRateLimit {
  /** @param {{ limit: number, period: number, clock?: FakeClock }} o period in seconds */
  constructor({ limit, period, clock = new FakeClock() }) {
    this.max = limit;
    this.periodMs = period * 1000;
    this.clock = clock;
    /** @type {Map<string, { start: number, count: number }>} */
    this.windows = new Map();
    /** @type {string[]} keys of every call, for assertions */
    this.calls = [];
  }

  /** @param {{ key: string }} o */
  async limit({ key }) {
    this.calls.push(key);
    const now = this.clock.now();
    let w = this.windows.get(key);
    if (!w || now - w.start >= this.periodMs) {
      w = { start: now, count: 0 };
      this.windows.set(key, w);
    }
    w.count++;
    return { success: w.count <= this.max };
  }

  reset() {
    this.windows.clear();
    this.calls = [];
  }
}
