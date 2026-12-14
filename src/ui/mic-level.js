// @ts-check
/**
 * Reads the level of a microphone stream 20 times a second (an AnalyserNode on an AudioContext).
 * The stream is not recorded or sent anywhere, and the caller stops it.
 */

import { rmsToDb } from './level.js';

const INTERVAL_MS = 50;

/**
 * @param {MediaStream} stream
 * @param {(db: number) => void} onLevel dBFS, about every 50 ms.
 * @returns {() => void} Stops reading and closes the audio context (not the stream).
 */
export function watchMicLevel(stream, onLevel) {
  const context = new AudioContext();
  const source = context.createMediaStreamSource(stream);
  const analyser = context.createAnalyser();
  analyser.fftSize = 1024;
  source.connect(analyser);
  const samples = new Float32Array(analyser.fftSize);
  const timer = setInterval(() => {
    if (context.state === 'suspended') void context.resume();
    analyser.getFloatTimeDomainData(samples);
    let sum = 0;
    for (const sample of samples) sum += sample * sample;
    onLevel(rmsToDb(Math.sqrt(sum / samples.length)));
  }, INTERVAL_MS);
  return () => {
    clearInterval(timer);
    source.disconnect();
    void context.close();
  };
}
