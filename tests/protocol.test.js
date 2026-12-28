import test from "node:test";
import assert from "node:assert/strict";
import {
  CHUNK_BYTES,
  FRAME_BYTES,
  bitsToBytes,
  bytesToBits,
  crc32,
  decodeFrame,
  encodeFrame,
  formatBytes,
  formatDuration,
} from "../protocol.js";

test("frame encoding preserves its header and full-size payload", () => {
  const payload = Uint8Array.from({ length: CHUNK_BYTES }, (_, index) => (index * 37) & 0xff);
  const frame = encodeFrame({ transferId: 0xfedcba98, sequence: 17, total: 29, payload });
  const packet = decodeFrame(frame);

  assert.equal(frame.length, FRAME_BYTES);
  assert.equal(packet.transferId, 0xfedcba98);
  assert.equal(packet.sequence, 17);
  assert.equal(packet.total, 29);
  assert.deepEqual(packet.payload, payload);
});

test("frame decoding rejects corrupted data and invalid headers", () => {
  const frame = encodeFrame({ transferId: 42, sequence: 0, total: 1, payload: new Uint8Array([9, 8, 7]) });
  const damaged = frame.slice();
  damaged[25] ^= 0x40;
  assert.equal(decodeFrame(damaged), null);

  frame[2] = 2;
  assert.equal(decodeFrame(frame), null);
});

test("frame encoder rejects out-of-range packet metadata and payloads", () => {
  assert.throws(() => encodeFrame({ transferId: 0, sequence: 1, total: 1, payload: new Uint8Array() }), RangeError);
  assert.throws(() => encodeFrame({ transferId: 0, sequence: 0, total: 1, payload: new Uint8Array(CHUNK_BYTES + 1) }), RangeError);
});

test("bit conversion round trips all byte values", () => {
  const bytes = Uint8Array.from({ length: 256 }, (_, value) => value);
  assert.deepEqual(bitsToBytes(bytesToBits(bytes)), bytes);
  assert.throws(() => bitsToBytes(new Uint8Array([0, 1])), RangeError);
});

test("CRC-32 uses the standard check value", () => {
  assert.equal(crc32(new TextEncoder().encode("123456789")), 0xcbf43926);
});

test("progress formatters handle sizes and remaining-time boundaries", () => {
  assert.equal(formatBytes(0), "0 B");
  assert.equal(formatBytes(1500), "1.5 kB");
  assert.equal(formatDuration(1), "1 sec left");
  assert.equal(formatDuration(3601), "1 hr 1 min left");
});
