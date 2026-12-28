import test from "node:test";
import assert from "node:assert/strict";
import { AudioFrameScanner, encodeAudioFrame } from "../audio-link.js";
import { CHUNK_BYTES, encodeFrame } from "../protocol.js";

test("audio FSK recovers packets across audio blocks at common sample rates", () => {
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
