export const GRID_SIZE = 64;
export const FRAME_BYTES = GRID_SIZE * GRID_SIZE / 8;
export const HEADER_BYTES = 17;
export const CHUNK_BYTES = 480;
export const MAX_TRANSFER_BYTES = 1_000_000_000;

const MAGIC_A = 0x4c;
const MAGIC_B = 0x55;
const VERSION = 1;
const CRC_OFFSET = FRAME_BYTES - 4;

const crcTable = new Uint32Array(256);
for (let index = 0; index < crcTable.length; index += 1) {
  let value = index;
  for (let bit = 0; bit < 8; bit += 1) {
    value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
  }
  crcTable[index] = value >>> 0;
}

export function crc32(bytes) {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc = crcTable[(crc ^ byte) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

export function encodeFrame({ transferId, sequence, total, payload }) {
  if (!Number.isInteger(transferId) || transferId < 0 || transferId > 0xffffffff) {
    throw new RangeError("Transfer ID must be an unsigned 32-bit integer.");
  }
  if (!Number.isInteger(sequence) || !Number.isInteger(total) || total < 1 || sequence < 0 || sequence >= total || total > 0xffffffff) {
    throw new RangeError("Packet sequence and total are invalid.");
  }
  if (!(payload instanceof Uint8Array) || payload.length > CHUNK_BYTES) {
    throw new RangeError(`Packet payload must be a Uint8Array of at most ${CHUNK_BYTES} bytes.`);
  }

  const frame = new Uint8Array(FRAME_BYTES);
  const view = new DataView(frame.buffer);
  frame[0] = MAGIC_A;
  frame[1] = MAGIC_B;
  frame[2] = VERSION;
  view.setUint32(3, transferId);
  view.setUint32(7, sequence);
  view.setUint32(11, total);
  view.setUint16(15, payload.length);
  frame.set(payload, HEADER_BYTES);
  view.setUint32(CRC_OFFSET, crc32(frame.subarray(0, CRC_OFFSET)));
  return frame;
}

export function decodeFrame(frame) {
  if (!(frame instanceof Uint8Array) || frame.length !== FRAME_BYTES) return null;
  const view = new DataView(frame.buffer, frame.byteOffset, frame.byteLength);
  if (frame[0] !== MAGIC_A || frame[1] !== MAGIC_B || frame[2] !== VERSION) return null;
  if (view.getUint32(CRC_OFFSET) !== crc32(frame.subarray(0, CRC_OFFSET))) return null;

  const sequence = view.getUint32(7);
  const total = view.getUint32(11);
  const length = view.getUint16(15);
  if (total < 1 || sequence >= total || length > CHUNK_BYTES) return null;
  return {
    transferId: view.getUint32(3),
    sequence,
    total,
    payload: frame.slice(HEADER_BYTES, HEADER_BYTES + length),
  };
}

export function bytesToBits(bytes) {
  const bits = new Uint8Array(bytes.length * 8);
  for (let index = 0; index < bytes.length; index += 1) {
    for (let bit = 0; bit < 8; bit += 1) {
      bits[index * 8 + bit] = (bytes[index] >>> (7 - bit)) & 1;
    }
  }
  return bits;
}

export function bitsToBytes(bits) {
  if (bits.length % 8 !== 0) throw new RangeError("Bit count must be a multiple of eight.");
  const bytes = new Uint8Array(bits.length / 8);
  for (let index = 0; index < bytes.length; index += 1) {
    let value = 0;
    for (let bit = 0; bit < 8; bit += 1) {
      const current = bits[index * 8 + bit];
      if (current !== 0 && current !== 1) throw new RangeError("Bits must contain only zero or one.");
      value = (value << 1) | current;
    }
    bytes[index] = value;
  }
  return bytes;
}

export function formatBytes(value) {
  if (!Number.isFinite(value) || value < 0) return "—";
  if (value < 1000) return `${Math.round(value)} B`;
  const units = ["kB", "MB", "GB", "TB"];
  let size = value / 1000;
  let unit = 0;
  while (size >= 1000 && unit < units.length - 1) {
    size /= 1000;
    unit += 1;
  }
  return `${size.toFixed(size < 10 ? 1 : 0)} ${units[unit]}`;
}

export function formatDuration(seconds) {
  if (!Number.isFinite(seconds) || seconds < 0) return "—";
  if (seconds < 60) return `${Math.ceil(seconds)} sec left`;
  const minutes = Math.ceil(seconds / 60);
  if (minutes < 60) return `${minutes} min left`;
  const hours = Math.floor(minutes / 60);
  return `${hours} hr ${minutes % 60} min left`;
}

