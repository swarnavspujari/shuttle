// Types for browser APIs that TypeScript's DOM library does not declare (Chrome-only or
// worker/worklet-only). Used by src/offscreen/ and src/store/.

export {};

declare global {
  /** mediacapture-transform (Chrome exposes it to windows and workers). */
  class MediaStreamTrackProcessor<T = VideoFrame> {
    constructor(init: { track: MediaStreamTrack; maxBufferSize?: number });
    readonly readable: ReadableStream<T>;
  }

  /** Chrome's MediaStreamTrackGenerator (a MediaStreamTrack fed with VideoFrames). */
  class MediaStreamTrackGenerator<T = VideoFrame> extends MediaStreamTrack {
    constructor(init: { kind: 'video' | 'audio' });
    readonly writable: WritableStream<T>;
  }

  /** AudioWorkletGlobalScope. */
  class AudioWorkletProcessor {
    constructor();
    readonly port: MessagePort;
    process(inputs: Float32Array[][], outputs: Float32Array[][], parameters: Record<string, Float32Array>): boolean;
  }
  function registerProcessor(name: string, ctor: new () => AudioWorkletProcessor): void;

  /** File System Access: sync access handle (dedicated workers only). */
  interface FileSystemSyncAccessHandle {
    read(buffer: ArrayBufferView, options?: { at?: number }): number;
    write(buffer: ArrayBufferView, options?: { at?: number }): number;
    truncate(newSize: number): void;
    getSize(): number;
    flush(): void;
    close(): void;
  }
}
