import { FRAME_BYTES, decodeFrame } from "./protocol.js";

export const SYMBOL_DURATION_SECONDS = 0.002;

const TONES = [1200, 2000, 2800, 3600, 4400, 5200, 6000, 6800];
const PREAMBLE = Uint8Array.from({ length: 24 }, (_, index) => index % 2 === 0 ? 0 : TONES.length - 1);
const SYNC = Uint8Array.from([0, 1, 3, 7, 6, 4, 2, 5, 7, 2, 4, 1, 5, 0, 6, 3]);
const DATA_SYMBOL_COUNT = Math.ceil(FRAME_BYTES * 8 / 3);
const PREAMBLE_SYMBOL_COUNT = PREAMBLE.length + SYNC.length;
const MIN_TONE_POWER = 0.00001;

function frameSymbols(frame) {
  const symbols = new Uint8Array(DATA_SYMBOL_COUNT);
  for (let symbol = 0; symbol < symbols.length; symbol += 1) {
    let value = 0;
    for (let bit = 0; bit < 3; bit += 1) {
      const bitIndex = symbol * 3 + bit;
      value <<= 1;
      if (bitIndex < frame.length * 8) {
        value |= (frame[bitIndex >> 3] >> (7 - (bitIndex & 7))) & 1;
      }
    }
    symbols[symbol] = value ^ (value >> 1);
  }
  return symbols;
}

function grayToBinary(value) {
  let binary = value;
  for (let shift = 1; shift < 3; shift *= 2) binary ^= binary >> shift;
  return binary;
}

export function encodeAudioFrame(frame, sampleRate, amplitude = 0.72) {
  if (!(frame instanceof Uint8Array) || frame.length !== FRAME_BYTES) {
    throw new RangeError(`Audio frames must contain exactly ${FRAME_BYTES} bytes.`);
  }
  if (!Number.isFinite(sampleRate) || sampleRate < 32000) {
    throw new RangeError("Audio sample rate must be at least 32000 Hz.");
  }
  if (!Number.isFinite(amplitude) || amplitude <= 0 || amplitude > 1) {
    throw new RangeError("Audio amplitude must be greater than zero and at most one.");
  }

  const symbols = new Uint8Array(PREAMBLE_SYMBOL_COUNT + DATA_SYMBOL_COUNT);
  symbols.set(PREAMBLE);
  symbols.set(SYNC, PREAMBLE.length);
  symbols.set(frameSymbols(frame), PREAMBLE_SYMBOL_COUNT);

  const symbolPeriod = sampleRate * SYMBOL_DURATION_SECONDS;
  const leadSamples = Math.round(sampleRate * 0.08);
  const tailSamples = Math.round(sampleRate * 0.08);
  const signal = new Float32Array(
    leadSamples + Math.round(symbols.length * symbolPeriod) + tailSamples,
  );
  const rampSamples = Math.max(2, Math.floor(symbolPeriod * 0.08));
  let phase = 0;

  for (let index = 0; index < symbols.length; index += 1) {
    const start = leadSamples + Math.round(index * symbolPeriod);
    const end = leadSamples + Math.round((index + 1) * symbolPeriod);
    const frequency = TONES[symbols[index]];
    const phaseStep = 2 * Math.PI * frequency / sampleRate;
    for (let sample = start; sample < end; sample += 1) {
      const position = sample - start;
      const edgeDistance = Math.min(position, end - sample - 1);
      const envelope = Math.min(1, edgeDistance / rampSamples);
      signal[sample] = amplitude * envelope * Math.sin(phase);
      phase += phaseStep;
      if (phase >= 2 * Math.PI) phase -= 2 * Math.PI;
    }
  }
  return signal;
}

function tonePower(samples, start, length, sampleRate, frequency) {
  const coefficient = 2 * Math.cos(2 * Math.PI * frequency / sampleRate);
  let previous = 0;
  let previousPrevious = 0;
  for (let index = start; index < start + length; index += 1) {
    const current = samples[index] + coefficient * previous - previousPrevious;
    previousPrevious = previous;
    previous = current;
  }
  return previous * previous + previousPrevious * previousPrevious -
    coefficient * previous * previousPrevious;
}

function symbolWindow(samples, start, symbolPeriod) {
  const symbolStart = Math.round(start);
  const margin = Math.floor(symbolPeriod * 0.08);
  const length = Math.max(16, Math.floor(symbolPeriod) - margin * 2);
  return { start: symbolStart + margin, length };
}

function comparePreamble(samples, start, sampleRate, symbolPeriod) {
  let matches = 0;
  const { length } = symbolWindow(samples, start, symbolPeriod);
  for (let index = 0; index < PREAMBLE.length; index += 1) {
    const symbolStart = start + Math.round(index * symbolPeriod);
    const { start: windowStart } = symbolWindow(samples, symbolStart, symbolPeriod);
    const expected = PREAMBLE[index];
    const alternative = expected === 0 ? TONES.length - 1 : 0;
    const expectedPower = tonePower(samples, windowStart, length, sampleRate, TONES[expected]);
    const alternativePower = tonePower(samples, windowStart, length, sampleRate, TONES[alternative]);
    if (expectedPower > MIN_TONE_POWER && expectedPower > alternativePower * 1.35) {
      matches += 1;
    } else if (index >= 5) {
      return false;
    }
  }
  if (matches < PREAMBLE.length - 3) return false;

  let syncMatches = 0;
  for (let index = 0; index < SYNC.length; index += 1) {
    const symbolStart = start + Math.round((PREAMBLE.length + index) * symbolPeriod);
    const { start: windowStart } = symbolWindow(samples, symbolStart, symbolPeriod);
    let bestTone = -1;
    let bestPower = 0;
    let secondPower = 0;
    for (let tone = 0; tone < TONES.length; tone += 1) {
      const power = tonePower(samples, windowStart, length, sampleRate, TONES[tone]);
      if (power > bestPower) {
        secondPower = bestPower;
        bestPower = power;
        bestTone = tone;
      } else if (power > secondPower) {
        secondPower = power;
      }
    }
    if (bestTone === SYNC[index] && bestPower > MIN_TONE_POWER && bestPower > secondPower * 1.12) {
      syncMatches += 1;
    }
  }
  return syncMatches >= SYNC.length - 2;
}

function strongestTone(samples, start, sampleRate, symbolPeriod) {
  const { start: windowStart, length } = symbolWindow(samples, start, symbolPeriod);
  let bestTone = 0;
  let bestPower = -Infinity;
  for (let tone = 0; tone < TONES.length; tone += 1) {
    const power = tonePower(samples, windowStart, length, sampleRate, TONES[tone]);
    if (power > bestPower) {
      bestPower = power;
      bestTone = tone;
    }
  }
  return bestTone;
}

export class AudioFrameScanner {
  constructor(sampleRate, onFrame) {
    if (!Number.isFinite(sampleRate) || sampleRate < 32000) {
      throw new RangeError("Audio sample rate must be at least 32000 Hz.");
    }
    if (typeof onFrame !== "function") {
      throw new TypeError("An audio frame callback is required.");
    }
    this.sampleRate = sampleRate;
    this.symbolPeriod = sampleRate * SYMBOL_DURATION_SECONDS;
    this.onFrame = onFrame;
    this.samples = new Float32Array(0);
    this.searchOffset = 0;
    this.pendingStart = null;
    this.maxSamples = Math.ceil(sampleRate * 8);
    this.searchStep = Math.max(1, Math.floor(this.symbolPeriod / 8));
  }

  push(chunk) {
    if (!(chunk instanceof Float32Array)) {
      throw new TypeError("Audio input must be a Float32Array.");
    }
    if (!chunk.length) return;

    const appended = new Float32Array(this.samples.length + chunk.length);
    appended.set(this.samples);
    appended.set(chunk, this.samples.length);
    if (appended.length > this.maxSamples) {
      const drop = appended.length - this.maxSamples;
      this.samples = appended.slice(drop);
      this.searchOffset = Math.max(0, this.searchOffset - drop);
      if (this.pendingStart !== null) {
        this.pendingStart -= drop;
        if (this.pendingStart < 0) this.pendingStart = null;
      }
    } else {
      this.samples = appended;
    }
    this.scan();
  }

  scan() {
    const packetSamples = Math.round(
      (PREAMBLE_SYMBOL_COUNT + DATA_SYMBOL_COUNT) * this.symbolPeriod,
    );
    const step = this.searchStep;

    while (true) {
      if (this.pendingStart !== null) {
        if (this.samples.length < this.pendingStart + packetSamples) return;
        const packet = this.decodePendingFrame();
        const nextOffset = this.pendingStart + packetSamples;
        this.pendingStart = null;
        this.searchOffset = nextOffset;
        if (packet) this.onFrame(packet);
        continue;
      }

      const lastStart = this.samples.length - Math.round(PREAMBLE_SYMBOL_COUNT * this.symbolPeriod);
      if (this.searchOffset > lastStart) return;
      let found = -1;
      for (let start = this.searchOffset; start <= lastStart; start += step) {
        if (comparePreamble(this.samples, start, this.sampleRate, this.symbolPeriod)) {
          found = start;
          break;
        }
      }
      if (found >= 0) {
        this.pendingStart = found;
        continue;
      }
      this.searchOffset = Math.max(this.searchOffset, lastStart - step + 1);
      return;
    }
  }

  decodePendingFrame() {
    const frame = new Uint8Array(FRAME_BYTES);
    const dataStart = this.pendingStart + Math.round(PREAMBLE_SYMBOL_COUNT * this.symbolPeriod);
    for (let symbol = 0; symbol < DATA_SYMBOL_COUNT; symbol += 1) {
      const symbolStart = dataStart + Math.round(symbol * this.symbolPeriod);
      const value = grayToBinary(strongestTone(this.samples, symbolStart, this.sampleRate, this.symbolPeriod));
      for (let bit = 0; bit < 3; bit += 1) {
        const bitIndex = symbol * 3 + bit;
        if (bitIndex >= FRAME_BYTES * 8) continue;
        if ((value >> (2 - bit)) & 1) {
          frame[bitIndex >> 3] |= 1 << (7 - (bitIndex & 7));
        }
      }
    }
    return decodeFrame(frame);
  }
}
