// @ts-check
/**
 * AudioWorklet processor `pcm-tap` (section 4.2): copies the mixed audio (after the mic gain, so
 * muted parts are silent) to the main thread as mono Float32 blocks of 4096 samples at the
 * context's rate. `port.postMessage({ on: boolean })` turns the tap on (recording) and off
 * (paused); `{ flush: true }` sends what is buffered at once and then `{ flushed: true }`.
 * It writes nothing to its output.
 */

const BLOCK = 4096;

class PcmTap extends AudioWorkletProcessor {
  constructor() {
    super();
    this.on = false;
    this.buffer = new Float32Array(BLOCK);
    this.filled = 0;
    this.port.onmessage = (event) => {
      const data = /** @type {{ on?: boolean, flush?: boolean }} */ (event.data);
      if (typeof data.on === 'boolean') {
        if (!data.on) this.send();
        this.on = data.on;
      }
      if (data.flush) {
        this.send();
        this.port.postMessage({ flushed: true });
      }
    };
  }

  send() {
    if (this.filled === 0) return;
    const block = this.buffer.slice(0, this.filled);
    this.port.postMessage(block, [block.buffer]);
    this.filled = 0;
  }

  /**
   * @override
   * @param {Float32Array[][]} inputs
   */
  process(inputs) {
    const channels = inputs[0];
    if (!this.on || !channels || channels.length === 0) return true;
    const length = channels[0]?.length ?? 0;
    for (let i = 0; i < length; i += 1) {
      let sum = 0;
      for (const channel of channels) sum += channel[i] ?? 0;
      this.buffer[this.filled] = sum / channels.length;
      this.filled += 1;
      if (this.filled === BLOCK) this.send();
    }
    return true;
  }
}

registerProcessor('pcm-tap', PcmTap);
