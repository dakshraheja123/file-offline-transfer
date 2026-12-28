import test from "node:test";
import assert from "node:assert/strict";
import { AudioFrameScanner, encodeAudioFrame, SYMBOL_DURATION_SECONDS } from "../audio-link.js";
import { CHUNK_BYTES, encodeFrame } from "../protocol.js";

test("8-PPM recovers packets across audio blocks at common sample rates", () => {
  const payload = Uint8Array.from({ length: CHUNK_BYTES }, (_, index) => (index * 29) & 0xff);
  const frame = encodeFrame({ transferId: 812, sequence: 2, total: 5, payload });

  for (const sampleRate of [44100, 48000]) {
    const encoded = encodeAudioFrame(frame, sampleRate);
    const samples = new Float32Array(encoded.length + 37);
    samples.set(encoded, 37);
    const packets = [];
    const scanner = new AudioFrameScanner(sampleRate, (packet) => packets.push(packet));
    for (let offset = 0; offset < samples.length; offset += 4096) {
      const chunk = samples.slice(offset, offset + 4096);
      for (let index = 0; index < chunk.length; index += 1) {
        const noise = (((offset + index) * 17) % 101) / 50 - 1;
        chunk[index] += noise * 0.015;
      }
      scanner.push(chunk);
    }

    assert.equal(packets.length, 1);
    assert.equal(packets[0].transferId, 812);
    assert.equal(packets[0].sequence, 2);
    assert.deepEqual(packets[0].payload, payload);
  }
});

test("audio scanner ignores silence", () => {
  const packets = [];
  const scanner = new AudioFrameScanner(48000, (packet) => packets.push(packet));
  scanner.push(new Float32Array(48000));
  assert.deepEqual(packets, []);
});

test("audio scanner chooses the best preamble position before decoding", () => {
  const sampleRate = 44100;
  const payload = Uint8Array.from({ length: CHUNK_BYTES }, (_, index) => (index * 13) & 0xff);
  const frame = encodeFrame({ transferId: 91, sequence: 0, total: 1, payload });
  const encoded = encodeAudioFrame(frame, sampleRate);
  const symbolPeriod = sampleRate * SYMBOL_DURATION_SECONDS;
  const leadSamples = Math.round(sampleRate * 0.08);
  const headerSamples = Math.round(28 * symbolPeriod);
  const actualOffset = Math.round(sampleRate * 0.25);
  const samples = new Float32Array(actualOffset + encoded.length);

  samples.set(encoded.subarray(leadSamples, leadSamples + headerSamples));
  samples.fill(0, Math.round(10 * symbolPeriod), Math.round(11 * symbolPeriod));
  samples.fill(0, Math.round(20 * symbolPeriod), Math.round(21 * symbolPeriod));
  samples.set(encoded, actualOffset);

  const packets = [];
  const scanner = new AudioFrameScanner(sampleRate, (packet) => packets.push(packet));
  for (let offset = 0; offset < samples.length; offset += 4096) {
    scanner.push(samples.slice(offset, offset + 4096));
  }

  assert.equal(packets.length, 1);
  assert.deepEqual(packets[0].payload, payload);
});

test("periodic pulse markers recover timing drift without phase locking", () => {
  const sampleRate = 44100;
  const drift = 0.002;
  const payload = Uint8Array.from({ length: CHUNK_BYTES }, (_, index) => (index * 7) & 0xff);
  const frame = encodeFrame({ transferId: 372, sequence: 1, total: 3, payload });
  const encoded = encodeAudioFrame(frame, sampleRate);
  const stretchedLength = Math.ceil(encoded.length * (1 + drift));
  const stretched = new Float32Array(stretchedLength);
  for (let index = 0; index < stretched.length; index += 1) {
    const sourcePosition = index / (1 + drift);
    const left = Math.floor(sourcePosition);
    const right = Math.min(left + 1, encoded.length - 1);
    const fraction = sourcePosition - left;
    stretched[index] = encoded[left] * (1 - fraction) + encoded[right] * fraction;
  }

  const packets = [];
  const scanner = new AudioFrameScanner(sampleRate, (packet) => packets.push(packet));
  for (let offset = 0; offset < stretched.length; offset += 4096) {
    scanner.push(stretched.slice(offset, offset + 4096));
  }

  assert.equal(packets.length, 1);
  assert.equal(packets[0].transferId, 372);
  assert.equal(packets[0].sequence, 1);
  assert.deepEqual(packets[0].payload, payload);
});
