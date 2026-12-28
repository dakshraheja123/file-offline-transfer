import { FRAME_BYTES, decodeFrame } from "./protocol.js";

export const SYMBOL_DURATION_SECONDS = 0.01;

const PULSE_FREQUENCY = 4000;
const PULSE_DURATION_SECONDS = 0.0009;
const PULSE_MEASURE_SECONDS = 0.0005;
const SLOT_COUNT = 8;
const PREAMBLE = Uint8Array.from({ length: 16 }, (_, index) => index % 2 === 0 ? 0 : SLOT_COUNT - 1);
const SYNC = Uint8Array.from([0, 1, 3, 7, 6, 4, 2, 5, 7, 2, 4, 1]);
const RESYNC_MARKER = Uint8Array.from([0, 3, 5, 2]);
const RESYNC_INTERVAL = 16;
const DATA_SYMBOL_COUNT = Math.ceil(FRAME_BYTES * 8 / 3);
const RESYNC_MARKER_COUNT = Math.floor((DATA_SYMBOL_COUNT - 1) / RESYNC_INTERVAL);
const PACKET_SYMBOL_COUNT =
  PREAMBLE.length + SYNC.length + DATA_SYMBOL_COUNT + RESYNC_MARKER_COUNT * RESYNC_MARKER.length;
const PREAMBLE_SYMBOL_COUNT = PREAMBLE.length + SYNC.length;
const PREAMBLE_SEARCH_SYMBOLS = PREAMBLE_SYMBOL_COUNT * 2;
const MIN_PULSE_POWER = 0.00001;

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
    symbols[symbol] = value;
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

  const symbols = new Uint8Array(PACKET_SYMBOL_COUNT);
  const dataSymbols = frameSymbols(frame);
  symbols.set(PREAMBLE);
  symbols.set(SYNC, PREAMBLE.length);
  let writeIndex = PREAMBLE_SYMBOL_COUNT;
  for (let index = 0; index < dataSymbols.length; index += 1) {
    symbols[writeIndex] = dataSymbols[index];
    writeIndex += 1;
    if ((index + 1) % RESYNC_INTERVAL === 0 && index + 1 < dataSymbols.length) {
      symbols.set(RESYNC_MARKER, writeIndex);
      writeIndex += RESYNC_MARKER.length;
    }
  }

  const symbolPeriod = sampleRate * SYMBOL_DURATION_SECONDS;
  const slotPeriod = symbolPeriod / SLOT_COUNT;
  const pulseSamples = Math.max(1, Math.round(sampleRate * PULSE_DURATION_SECONDS));
  const leadSamples = Math.round(sampleRate * 0.08);
  const tailSamples = Math.round(sampleRate * 0.08);
  const signal = new Float32Array(
    leadSamples + Math.round(symbols.length * symbolPeriod) + tailSamples,
  );
  const rampSamples = Math.max(1, Math.floor(pulseSamples * 0.1));

  for (let index = 0; index < symbols.length; index += 1) {
    const symbolStart = leadSamples + Math.round(index * symbolPeriod);
    const slotStart = symbolStart + Math.round(symbols[index] * slotPeriod);
    const pulseStart = slotStart + Math.round((slotPeriod - pulseSamples) / 2);
    let phase = 0;
    for (let sample = pulseStart; sample < pulseStart + pulseSamples; sample += 1) {
      const position = sample - pulseStart;
      const edgeDistance = Math.min(position, pulseSamples - position - 1);
      const envelope = Math.min(1, edgeDistance / rampSamples);
      signal[sample] = amplitude * envelope * Math.sin(phase);
      phase += 2 * Math.PI * PULSE_FREQUENCY / sampleRate;
      if (phase >= 2 * Math.PI) phase -= 2 * Math.PI;
    }
  }
  return signal;
}

function slotPowers(samples, symbolStart, sampleRate, symbolPeriod) {
  const slotPeriod = symbolPeriod / SLOT_COUNT;
  const measurementSamples = Math.max(8, Math.round(sampleRate * PULSE_MEASURE_SECONDS));
  const powers = new Float64Array(SLOT_COUNT);
  for (let slot = 0; slot < SLOT_COUNT; slot += 1) {
    const start = Math.round(
      symbolStart + slot * slotPeriod + (slotPeriod - measurementSamples) / 2,
    );
    let energy = 0;
    for (let sample = start; sample < start + measurementSamples; sample += 1) {
      energy += samples[sample] * samples[sample];
    }
    powers[slot] = energy / measurementSamples;
  }
  return powers;
}

function scorePattern(samples, start, pattern, sampleRate, symbolPeriod, requiredMatches, ratioThreshold) {
  let matches = 0;
  let energy = 0;
  let confidence = 0;
  for (let index = 0; index < pattern.length; index += 1) {
    const powers = slotPowers(
      samples,
      start + Math.round(index * symbolPeriod),
      sampleRate,
      symbolPeriod,
    );
    const expected = pattern[index];
    let strongestAlternative = 0;
    for (let slot = 0; slot < SLOT_COUNT; slot += 1) {
      if (slot !== expected && powers[slot] > strongestAlternative) {
        strongestAlternative = powers[slot];
      }
    }
    const expectedPower = powers[expected];
    if (expectedPower > MIN_PULSE_POWER && expectedPower > strongestAlternative * ratioThreshold) {
      matches += 1;
      energy += expectedPower;
      confidence += Math.min(expectedPower / Math.max(strongestAlternative, MIN_PULSE_POWER), 4);
    }
    if (matches + pattern.length - index - 1 < requiredMatches) return null;
  }
  return { matches, energy, confidence };
}

function scorePreamble(samples, start, sampleRate, symbolPeriod) {
  const preamble = scorePattern(
    samples, start, PREAMBLE, sampleRate, symbolPeriod, PREAMBLE.length - 3, 1.25,
  );
  if (!preamble) return null;
  const syncStart = start + Math.round(PREAMBLE.length * symbolPeriod);
  const sync = scorePattern(
    samples, syncStart, SYNC, sampleRate, symbolPeriod, SYNC.length - 2, 1.12,
  );
  if (!sync) return null;
  return (preamble.matches + sync.matches) * 1000 +
    (preamble.energy + sync.energy) * 100 + preamble.confidence + sync.confidence;
}

function strongestSlot(samples, start, sampleRate, symbolPeriod) {
  const powers = slotPowers(samples, start, sampleRate, symbolPeriod);
  let bestSlot = 0;
  for (let slot = 1; slot < powers.length; slot += 1) {
    if (powers[slot] > powers[bestSlot]) bestSlot = slot;
  }
  return bestSlot;
}

function findSyncStart(samples, expectedStart, sampleRate, symbolPeriod) {
  const slotPeriod = symbolPeriod / SLOT_COUNT;
  const step = Math.max(1, Math.floor(slotPeriod / 4));
  const firstStart = Math.round(expectedStart - slotPeriod);
  const lastStart = expectedStart + slotPeriod;
  let bestStart = Math.round(expectedStart);
  let bestScore = null;
  for (let start = firstStart; start <= lastStart; start += step) {
    const score = scorePattern(
      samples, start, RESYNC_MARKER, sampleRate, symbolPeriod, RESYNC_MARKER.length - 1, 1.12,
    );
    if (score && (!bestScore || score.matches > bestScore.matches ||
        (score.matches === bestScore.matches &&
          (score.energy > bestScore.energy ||
            (score.energy === bestScore.energy && score.confidence > bestScore.confidence))))) {
      bestStart = start;
      bestScore = score;
    }
  }
  return bestScore ? bestStart : expectedStart;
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
    this.bestCandidate = null;
    this.candidateSearchEnd = null;
    const bufferedSeconds =
      (PACKET_SYMBOL_COUNT + PREAMBLE_SEARCH_SYMBOLS) *
      SYMBOL_DURATION_SECONDS + 1;
    this.maxSamples = Math.ceil(sampleRate * bufferedSeconds);
    this.searchStep = Math.max(1, Math.floor(this.symbolPeriod / SLOT_COUNT / 4));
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
      if (this.bestCandidate !== null) {
        this.bestCandidate.start -= drop;
        if (this.bestCandidate.start < 0) {
          this.bestCandidate = null;
          this.candidateSearchEnd = null;
        }
      }
      if (this.candidateSearchEnd !== null) {
        this.candidateSearchEnd -= drop;
        if (this.candidateSearchEnd < 0) {
          this.bestCandidate = null;
          this.candidateSearchEnd = null;
        }
      }
    } else {
      this.samples = appended;
    }
    this.scan();
  }

  scan() {
    const packetSamples = Math.round(PACKET_SYMBOL_COUNT * this.symbolPeriod);
    const headerSamples = Math.round(PREAMBLE_SYMBOL_COUNT * this.symbolPeriod);
    const step = this.searchStep;

    while (true) {
      if (this.pendingStart !== null) {
        if (this.samples.length < this.pendingStart + packetSamples) return;
        const decodedStart = this.pendingStart;
        const packet = this.decodePendingFrame();
        this.pendingStart = null;
        this.bestCandidate = null;
        this.candidateSearchEnd = null;
        this.searchOffset = decodedStart + (packet ? packetSamples : step);
        if (packet) this.onFrame(packet);
        continue;
      }

      const lastHeaderStart = this.samples.length - headerSamples;
      if (this.searchOffset > lastHeaderStart) return;
      while (
        this.searchOffset <= lastHeaderStart &&
        (this.candidateSearchEnd === null || this.searchOffset <= this.candidateSearchEnd)
      ) {
        const start = this.searchOffset;
        const score = scorePreamble(this.samples, start, this.sampleRate, this.symbolPeriod);
        if (score !== null) {
          if (this.candidateSearchEnd === null) {
            this.candidateSearchEnd = start + PREAMBLE_SEARCH_SYMBOLS * this.symbolPeriod;
          }
          if (this.bestCandidate === null || score > this.bestCandidate.score) {
            this.bestCandidate = { start, score };
          }
        }
        this.searchOffset += step;
      }

      if (this.candidateSearchEnd !== null) {
        if (lastHeaderStart < this.candidateSearchEnd) return;
        this.pendingStart = this.bestCandidate.start;
        this.bestCandidate = null;
        this.candidateSearchEnd = null;
        continue;
      }
      return;
    }
  }

  decodePendingFrame() {
    const frame = new Uint8Array(FRAME_BYTES);
    let dataStart = this.pendingStart + Math.round(PREAMBLE_SYMBOL_COUNT * this.symbolPeriod);
    let dataSymbol = 0;
    while (dataSymbol < DATA_SYMBOL_COUNT) {
      const blockSymbols = Math.min(RESYNC_INTERVAL, DATA_SYMBOL_COUNT - dataSymbol);
      for (let blockIndex = 0; blockIndex < blockSymbols; blockIndex += 1) {
        const symbolStart = dataStart + Math.round(blockIndex * this.symbolPeriod);
        const value = strongestSlot(this.samples, symbolStart, this.sampleRate, this.symbolPeriod);
        const symbol = dataSymbol + blockIndex;
        for (let bit = 0; bit < 3; bit += 1) {
          const bitIndex = symbol * 3 + bit;
          if (bitIndex >= FRAME_BYTES * 8) continue;
          if ((value >> (2 - bit)) & 1) {
            frame[bitIndex >> 3] |= 1 << (7 - (bitIndex & 7));
          }
        }
      }
      dataSymbol += blockSymbols;
      dataStart += Math.round(blockSymbols * this.symbolPeriod);
      if (dataSymbol < DATA_SYMBOL_COUNT) {
        const markerStart = findSyncStart(
          this.samples, dataStart, this.sampleRate, this.symbolPeriod,
        );
        dataStart = markerStart + Math.round(RESYNC_MARKER.length * this.symbolPeriod);
      }
    }
    return decodeFrame(frame);
  }
}
