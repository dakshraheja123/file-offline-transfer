import { AudioFrameScanner, encodeAudioFrame } from "./audio-link.js?v=10ms-best-preamble";
import {
  CHUNK_BYTES,
  MAX_TRANSFER_BYTES,
  encodeFrame,
  formatBytes,
  formatDuration,
} from "./protocol.js";

const $ = (selector) => document.querySelector(selector);
const elements = {
  sendMode: $("#sendMode"),
  receiveMode: $("#receiveMode"),
  sendPanel: $("#sendPanel"),
  receivePanel: $("#receivePanel"),
  fileInput: $("#fileInput"),
  dropzone: $("#dropzone"),
  fileListWrap: $("#fileListWrap"),
  fileList: $("#fileList"),
  fileCount: $("#fileCount"),
  totalSize: $("#totalSize"),
  clearFiles: $("#clearFiles"),
  sendStatus: $("#sendStatus"),
  startSend: $("#startSend"),
  sendProgress: $("#sendProgress"),
  transmitName: $("#transmitName"),
  transmitDetail: $("#transmitDetail"),
  sendProgressText: $("#sendProgressText"),
  sendPercent: $("#sendPercent"),
  sendProgressBar: $("#sendProgressBar"),
  sendStats: $("#sendStats"),
  sendEta: $("#sendEta"),
  pauseSend: $("#pauseSend"),
  retrySend: $("#retrySend"),
  cancelSend: $("#cancelSend"),
  volumeRange: $("#volumeRange"),
  volumeValue: $("#volumeValue"),
  micStatus: $("#micStatus"),
  micButton: $("#micButton"),
  receiveProgress: $("#receiveProgress"),
  receiveProgressText: $("#receiveProgressText"),
  receivePercent: $("#receivePercent"),
  receiveProgressBar: $("#receiveProgressBar"),
  receiveStats: $("#receiveStats"),
  receiveEta: $("#receiveEta"),
  receiveResult: $("#receiveResult"),
  globalStatus: $("#globalStatus"),
};

let files = [];
let preparedTransfer = null;
let sendActive = false;
let sendPaused = false;
let sendRestart = false;
let senderContext = null;
let currentSource = null;
let microphoneStream = null;
let receiverContext = null;
let microphoneSource = null;
let microphoneProcessor = null;
let frameScanner = null;
let receiveSession = null;
let listeningStartedAt = 0;
let objectUrls = [];

function showStatus(message, isError = false) {
  elements.globalStatus.textContent = isError ? `Error: ${message}` : message;
  elements.globalStatus.classList.toggle("hidden", !message);
  elements.globalStatus.classList.toggle("error", isError);
}

function setMode(mode) {
  const sending = mode === "send";
  elements.sendPanel.classList.toggle("hidden", !sending);
  elements.receivePanel.classList.toggle("hidden", sending);
  elements.sendMode.classList.toggle("active", sending);
  elements.receiveMode.classList.toggle("active", !sending);
  elements.sendMode.setAttribute("aria-pressed", String(sending));
  elements.receiveMode.setAttribute("aria-pressed", String(!sending));
  if (sending && microphoneStream) stopListening();
  showStatus("");
}

function readableFileName(name) {
  const safe = name.replace(/[\\/\u0000-\u001f\u007f]/g, "_").trim();
  return safe && safe !== "." && safe !== ".." ? safe : "received-file";
}

function addFiles(incoming) {
  const known = new Set(files.map((file) => `${file.name}\0${file.size}\0${file.lastModified}`));
  for (const file of incoming) {
    const key = `${file.name}\0${file.size}\0${file.lastModified}`;
    if (!known.has(key)) {
      files.push(file);
      known.add(key);
    }
  }
  renderFiles();
}

function renderFiles() {
  elements.fileList.replaceChildren();
  let totalSize = 0;
  for (const [index, file] of files.entries()) {
    totalSize += file.size;
    const row = document.createElement("li");
    row.className = "file-row";
    const meta = document.createElement("span");
    meta.className = "file-meta";
    const name = document.createElement("strong");
    name.textContent = file.name;
    const detail = document.createElement("small");
    detail.textContent = `${formatBytes(file.size)} · ${file.type || "unknown type"}`;
    meta.append(name, detail);
    const remove = document.createElement("button");
    remove.className = "remove-file";
    remove.type = "button";
    remove.textContent = "Remove";
    remove.setAttribute("aria-label", `Remove ${file.name}`);
    remove.addEventListener("click", () => {
      files.splice(index, 1);
      renderFiles();
    });
    row.append(meta, remove);
    elements.fileList.append(row);
  }
  elements.fileCount.textContent = `${files.length} ${files.length === 1 ? "file" : "files"}`;
  elements.totalSize.textContent = formatBytes(totalSize);
  elements.fileListWrap.classList.toggle("hidden", files.length === 0);
  elements.dropzone.classList.toggle("hidden", files.length > 0);
  elements.startSend.disabled = files.length === 0 || sendActive;
  elements.sendStatus.textContent = files.length ? "Files stay on this device until sent." : "Choose a file to begin.";
}

function getSenderContext() {
  if (!window.AudioContext) throw new Error("This browser does not support Web Audio.");
  if (!senderContext || senderContext.state === "closed") {
    senderContext = new AudioContext();
  }
  return senderContext;
}

async function prepareTransfer() {
  if (!files.length || sendActive) return;
  sendActive = true;
  elements.startSend.disabled = true;
  elements.sendStatus.textContent = "Preparing files and audio…";
  showStatus("");
  try {
    const context = getSenderContext();
    const resume = context.resume();
    const selectedBytes = files.reduce((total, file) => total + file.size, 0);
    if (selectedBytes > MAX_TRANSFER_BYTES) {
      throw new Error(`This browser session supports transfers up to ${formatBytes(MAX_TRANSFER_BYTES)}.`);
    }
    await resume;
    const entries = [];
    for (const file of files) {
      const contents = await file.arrayBuffer();
      const digest = await crypto.subtle.digest("SHA-256", contents);
      const hash = Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
      entries.push({ name: readableFileName(file.name), size: file.size, type: file.type || "", sha256: hash });
    }
    const manifestBytes = new TextEncoder().encode(JSON.stringify({ version: 1, files: entries }));
    if (manifestBytes.length > 0xffffffff) throw new Error("The file list is too large to describe.");
    const manifestLength = new Uint8Array(4);
    new DataView(manifestLength.buffer).setUint32(0, manifestBytes.length);
    const packageBlob = new Blob([manifestLength, manifestBytes, ...files], { type: "application/octet-stream" });
    if (packageBlob.size > MAX_TRANSFER_BYTES) {
      throw new Error(`This browser session supports transfers up to ${formatBytes(MAX_TRANSFER_BYTES)}.`);
    }
    const total = Math.ceil(packageBlob.size / CHUNK_BYTES);
    if (total > 0xffffffff) throw new Error("This transfer contains too many packets.");
    const random = new Uint32Array(1);
    crypto.getRandomValues(random);
    preparedTransfer = {
      packageBlob,
      total,
      transferId: random[0],
      totalBytes: packageBlob.size,
      names: entries.map((entry) => entry.name),
    };
    elements.transmitName.textContent = preparedTransfer.names.length === 1
      ? preparedTransfer.names[0]
      : `${preparedTransfer.names.length} files`;
    elements.sendProgress.classList.remove("hidden");
    elements.pauseSend.disabled = false;
    elements.retrySend.disabled = false;
    sendPaused = false;
    sendRestart = false;
    await transmit(0);
  } catch (error) {
    showStatus(error instanceof Error ? error.message : "The files could not be prepared.", true);
  } finally {
    sendActive = false;
    elements.startSend.disabled = files.length === 0;
  }
}

function updateSendProgress(completed, total, startTime, totalBytes) {
  const sentBytes = Math.min(completed * CHUNK_BYTES, totalBytes);
  const percent = total ? Math.floor(completed / total * 100) : 0;
  const percentLabel = completed > 0 && percent === 0 ? "<1%" : `${percent}%`;
  const elapsed = Math.max((performance.now() - startTime) / 1000, 0.1);
  const speed = sentBytes / elapsed;
  const remaining = Math.max(totalBytes - sentBytes, 0);
  elements.sendProgressText.textContent = completed >= total ? "Signal sent" : `Sending packet ${Math.min(completed + 1, total)} of ${total}`;
  elements.sendPercent.textContent = percentLabel;
  elements.sendProgressBar.style.width = `${percent}%`;
  elements.sendStats.textContent = `${formatBytes(sentBytes)} / ${formatBytes(totalBytes)}${speed ? ` · ${formatBytes(speed)}/s` : ""}`;
  elements.sendEta.textContent = completed >= total ? "Awaiting receiver verification" : formatDuration(speed ? remaining / speed : NaN);
  elements.transmitDetail.textContent = `${total} packets · ${formatBytes(totalBytes)} · audible tones`;
}

function playAudioSamples(samples) {
  if (!senderContext || senderContext.state !== "running") {
    return Promise.reject(new Error("Audio playback is not running. Tap Resume and try again."));
  }
  const buffer = senderContext.createBuffer(1, samples.length, senderContext.sampleRate);
  buffer.copyToChannel(samples, 0);
  const source = senderContext.createBufferSource();
  const gain = senderContext.createGain();
  source.buffer = buffer;
  gain.gain.value = Number(elements.volumeRange.value) / 100;
  source.connect(gain);
  gain.connect(senderContext.destination);
  currentSource = source;

  return new Promise((resolve, reject) => {
    source.onended = () => {
      source.disconnect();
      gain.disconnect();
      if (currentSource === source) currentSource = null;
      resolve();
    };
    try {
      source.start();
    } catch (error) {
      source.disconnect();
      gain.disconnect();
      currentSource = null;
      reject(error);
    }
  });
}

async function waitForResume() {
  while (sendPaused && sendActive && !sendRestart) {
    await new Promise((resolve) => setTimeout(resolve, 120));
  }
}

async function transmit(startSequence) {
  if (!preparedTransfer) return;
  const { packageBlob, total, transferId, totalBytes } = preparedTransfer;
  let sequence = startSequence;
  let startTime = performance.now();
  updateSendProgress(0, total, startTime, totalBytes);
  try {
    while (sequence < total && sendActive) {
      if (sendRestart) {
        sendRestart = false;
        sequence = 0;
        startTime = performance.now();
        updateSendProgress(0, total, startTime, totalBytes);
      }
      await waitForResume();
      if (!sendActive || sendRestart) continue;

      const start = sequence * CHUNK_BYTES;
      const payload = new Uint8Array(await packageBlob.slice(start, start + CHUNK_BYTES).arrayBuffer());
      const frame = encodeFrame({ transferId, sequence, total, payload });
      const samples = encodeAudioFrame(frame, senderContext.sampleRate);
      for (let repeat = 0; repeat < 2; repeat += 1) {
        await waitForResume();
        if (sendRestart || !sendActive) break;
        await playAudioSamples(samples);
      }
      if (sendRestart || !sendActive) continue;
      sequence += 1;
      updateSendProgress(sequence, total, startTime, totalBytes);
    }
    if (sequence === total && sendActive) {
      elements.sendProgressText.textContent = "Signal sent · waiting for verification";
    }
  } catch (error) {
    showStatus(error instanceof Error ? error.message : "Audio transmission stopped.", true);
  }
}

async function toggleListening() {
  if (microphoneStream) {
    stopListening();
    return;
  }
  elements.micButton.disabled = true;
  showStatus("");
  try {
    if (!window.AudioContext || !navigator.mediaDevices?.getUserMedia) {
      throw new Error("This browser does not support microphone audio.");
    }
    receiverContext = new AudioContext();
    const resume = receiverContext.resume();
    microphoneStream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false },
      video: false,
    });
    await resume;
    if (!receiverContext.audioWorklet || !window.AudioWorkletNode) {
      throw new Error("This browser does not support microphone audio processing.");
    }
    await receiverContext.audioWorklet.addModule(new URL("./audio-input-worklet.js", import.meta.url));
    microphoneSource = receiverContext.createMediaStreamSource(microphoneStream);
    microphoneProcessor = new AudioWorkletNode(receiverContext, "tone-microphone", {
      numberOfInputs: 1,
      numberOfOutputs: 1,
      outputChannelCount: [1],
      channelCount: 1,
    });
    frameScanner = new AudioFrameScanner(receiverContext.sampleRate, (packet) => void handlePacket(packet));
    listeningStartedAt = performance.now();
    microphoneProcessor.port.onmessage = (event) => {
      try {
        frameScanner.push(new Float32Array(event.data));
        updateListeningStatus();
      } catch (error) {
        showStatus(error instanceof Error ? error.message : "Could not decode microphone audio.", true);
        stopListening();
      }
    };
    microphoneSource.connect(microphoneProcessor);
    microphoneProcessor.connect(receiverContext.destination);
    elements.micStatus.textContent = "Microphone listening.";
    elements.micButton.textContent = "Stop listening";
    elements.receiveProgress.classList.remove("hidden");
    elements.receiveProgressText.textContent = "Listening for packets";
    elements.receiveEta.textContent = "Waiting for first packet";
    elements.receiveResult.classList.add("hidden");
  } catch (error) {
    stopListening();
    showStatus(error instanceof Error ? `Microphone unavailable: ${error.message}` : "Microphone access was denied.", true);
  } finally {
    elements.micButton.disabled = false;
  }
}

function updateListeningStatus() {
  const now = performance.now();
  if (!receiveSession && now - listeningStartedAt > 6000) {
    elements.receiveProgressText.textContent = "No packet decoded yet";
    elements.receiveEta.textContent = "Bring the speaker closer and reduce background noise";
  }
  if (receiveSession && receiveSession.received < receiveSession.total &&
      now - receiveSession.lastPacketAt > 15000 && !receiveSession.incompleteNotice) {
    receiveSession.incompleteNotice = true;
    showReceiveError(`${receiveSession.total - receiveSession.received} packets are missing. Keep listening and restart the sender.`);
  }
}

function stopListening() {
  if (microphoneProcessor) {
    microphoneProcessor.port.onmessage = null;
    microphoneProcessor.port.close();
    microphoneProcessor.disconnect();
  }
  if (microphoneSource) microphoneSource.disconnect();
  if (microphoneStream) {
    for (const track of microphoneStream.getTracks()) track.stop();
  }
  if (receiverContext && receiverContext.state !== "closed") void receiverContext.close();
  microphoneProcessor = null;
  microphoneSource = null;
  microphoneStream = null;
  receiverContext = null;
  frameScanner = null;
  elements.micStatus.textContent = "Microphone is off.";
  elements.micButton.textContent = "Start listening";
}

function updateReceiveStats() {
  if (!receiveSession) return;
  if (receiveSession.verified) {
    elements.receiveProgressText.textContent = "Transfer verified";
    elements.receivePercent.textContent = "100%";
    elements.receiveProgressBar.style.width = "100%";
    elements.receiveEta.textContent = "Every file passed SHA-256";
    return;
  }
  const elapsed = Math.max((performance.now() - receiveSession.startedAt) / 1000, 0.1);
  const receivedBytes = receiveSession.receivedBytes;
  const speed = receivedBytes / elapsed;
  const percent = Math.floor(receiveSession.received / receiveSession.total * 100);
  elements.receivePercent.textContent = `${percent}%`;
  elements.receiveProgressBar.style.width = `${percent}%`;
  elements.receiveProgressText.textContent = `${receiveSession.received} of ${receiveSession.total} packets`;
  elements.receiveStats.textContent = `${formatBytes(receivedBytes)} received${speed ? ` · ${formatBytes(speed)}/s` : ""}`;
  const remaining = Math.max(receiveSession.total - receiveSession.received, 0) * CHUNK_BYTES;
  elements.receiveEta.textContent = receiveSession.received === receiveSession.total
    ? "Checking file fingerprints…"
    : speed ? formatDuration(remaining / speed) : "Waiting for next audio packet";
}

async function handlePacket(packet) {
  if (!receiveSession || packet.transferId !== receiveSession.transferId) {
    receiveSession = {
      transferId: packet.transferId,
      total: packet.total,
      packets: new Map(),
      received: 0,
      receivedBytes: 0,
      startedAt: performance.now(),
      finishing: false,
      verified: false,
      lastPacketAt: performance.now(),
      incompleteNotice: false,
    };
    elements.receiveResult.classList.add("hidden");
    elements.receiveProgress.classList.remove("hidden");
  }
  if (packet.total !== receiveSession.total) return;
  if (!receiveSession.packets.has(packet.sequence)) {
    receiveSession.packets.set(packet.sequence, packet.payload);
    receiveSession.received += 1;
    receiveSession.receivedBytes += packet.payload.length;
    receiveSession.lastPacketAt = performance.now();
    receiveSession.incompleteNotice = false;
  }
  updateReceiveStats();
  if (receiveSession.received === receiveSession.total && !receiveSession.finishing) {
    receiveSession.finishing = true;
    await finishReceive(receiveSession);
  }
}

async function finishReceive(session) {
  elements.receiveEta.textContent = "Verifying checksums…";
  try {
    const chunks = [];
    for (let index = 0; index < session.total; index += 1) {
      const chunk = session.packets.get(index);
      if (!chunk) throw new Error(`${session.total - session.received} packets are missing. Restart the sender to retry.`);
      chunks.push(chunk);
    }
    const packageBlob = new Blob(chunks);
    if (packageBlob.size < 4) throw new Error("The transfer ended before its file list arrived.");
    const prefix = new Uint8Array(await packageBlob.slice(0, 4).arrayBuffer());
    const manifestLength = new DataView(prefix.buffer).getUint32(0);
    if (manifestLength === 0 || manifestLength > packageBlob.size - 4) {
      throw new Error("The file list is incomplete or corrupted.");
    }
    const manifestText = await packageBlob.slice(4, 4 + manifestLength).text();
    const manifest = JSON.parse(manifestText);
    if (manifest.version !== 1 || !Array.isArray(manifest.files) || manifest.files.length === 0) {
      throw new Error("This transfer has an invalid file list.");
    }
    const dataStart = 4 + manifestLength;
    const expectedSize = manifest.files.reduce((sum, entry) => {
      if (!Number.isSafeInteger(entry.size) || entry.size < 0 ||
          typeof entry.name !== "string" || !/^[0-9a-f]{64}$/.test(entry.sha256)) {
        throw new Error("The file list contains invalid metadata.");
      }
      return sum + entry.size;
    }, dataStart);
    if (expectedSize !== packageBlob.size) {
      throw new Error("The reconstructed transfer is incomplete or has extra data.");
    }

    const receivedFiles = [];
    let offset = dataStart;
    for (const entry of manifest.files) {
      const blob = packageBlob.slice(offset, offset + entry.size, entry.type || "application/octet-stream");
      const digest = await crypto.subtle.digest("SHA-256", await blob.arrayBuffer());
      const actualHash = Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
      if (actualHash !== entry.sha256) {
        throw new Error(`Integrity check failed for ${readableFileName(entry.name)}. Restart the transfer.`);
      }
      receivedFiles.push({ name: readableFileName(entry.name), size: entry.size, blob });
      offset += entry.size;
    }
    session.verified = true;
    showReceiveSuccess(receivedFiles);
    updateReceiveStats();
  } catch (error) {
    showReceiveError(error instanceof Error ? error.message : "The transfer could not be verified.");
    session.finishing = false;
    if (session.received === session.total) {
      session.packets.clear();
      session.received = 0;
      session.receivedBytes = 0;
      session.startedAt = performance.now();
      updateReceiveStats();
    }
  }
}

function showReceiveSuccess(receivedFiles) {
  for (const url of objectUrls) URL.revokeObjectURL(url);
  objectUrls = [];
  elements.receiveResult.replaceChildren();
  elements.receiveResult.classList.remove("hidden", "error");
  const title = document.createElement("div");
  title.className = "result-title";
  title.textContent = `Transfer complete · ${receivedFiles.length} ${receivedFiles.length === 1 ? "file" : "files"}`;
  const copy = document.createElement("div");
  copy.className = "result-copy";
  copy.textContent = "All file fingerprints match. Save the files to this device.";
  const list = document.createElement("div");
  list.className = "download-list";
  for (const file of receivedFiles) {
    const url = URL.createObjectURL(file.blob);
    objectUrls.push(url);
    const link = document.createElement("a");
    link.className = "download-link";
    link.href = url;
    link.download = file.name;
    link.textContent = `${file.name} · ${formatBytes(file.size)} — Download`;
    list.append(link);
  }
  elements.receiveResult.append(title, copy, list);
  elements.receiveResult.classList.remove("hidden");
}

function showReceiveError(message) {
  elements.receiveResult.replaceChildren();
  elements.receiveResult.classList.remove("hidden");
  elements.receiveResult.classList.add("error");
  const title = document.createElement("div");
  title.className = "result-title";
  title.textContent = "Transfer incomplete";
  const copy = document.createElement("div");
  copy.className = "result-copy";
  copy.textContent = message;
  elements.receiveResult.append(title, copy);
}

function cancelTransfer() {
  sendRestart = false;
  sendPaused = false;
  sendActive = false;
  if (senderContext && senderContext.state === "suspended") void senderContext.resume();
  if (currentSource) {
    try {
      currentSource.stop();
    } catch (error) {
      if (error.name !== "InvalidStateError") showStatus(error.message, true);
    }
  }
  preparedTransfer = null;
  elements.sendProgress.classList.add("hidden");
  elements.sendStatus.textContent = "Sending cancelled.";
  elements.startSend.disabled = files.length === 0;
}

function retryTransfer() {
  if (!preparedTransfer) return;
  sendRestart = true;
  sendPaused = false;
  elements.pauseSend.textContent = "Pause";
  elements.pauseSend.disabled = false;
  if (senderContext && senderContext.state === "suspended") void senderContext.resume();
  if (currentSource) {
    try {
      currentSource.stop();
    } catch (error) {
      if (error.name !== "InvalidStateError") showStatus(error.message, true);
    }
  } else if (!sendActive) {
    sendActive = true;
    void transmit(0).finally(() => {
      sendActive = false;
      elements.startSend.disabled = files.length === 0;
    });
  }
}

async function togglePause() {
  if (!sendActive || !senderContext) return;
  sendPaused = !sendPaused;
  elements.pauseSend.textContent = sendPaused ? "Resume" : "Pause";
  try {
    if (sendPaused) await senderContext.suspend();
    else await senderContext.resume();
  } catch (error) {
    showStatus(error instanceof Error ? error.message : "Could not change audio playback state.", true);
  }
}

function cleanup() {
  cancelTransfer();
  if (microphoneStream) stopListening();
  for (const url of objectUrls) URL.revokeObjectURL(url);
  if (senderContext && senderContext.state !== "closed") void senderContext.close();
}

elements.sendMode.addEventListener("click", () => setMode("send"));
elements.receiveMode.addEventListener("click", () => setMode("receive"));
elements.fileInput.addEventListener("change", (event) => {
  addFiles(Array.from(event.target.files || []));
  event.target.value = "";
});
elements.clearFiles.addEventListener("click", () => {
  files = [];
  preparedTransfer = null;
  renderFiles();
});
elements.dropzone.addEventListener("dragover", (event) => {
  event.preventDefault();
});
elements.dropzone.addEventListener("drop", (event) => {
  event.preventDefault();
  addFiles(Array.from(event.dataTransfer?.files || []));
});
elements.startSend.addEventListener("click", () => void prepareTransfer());
elements.pauseSend.addEventListener("click", () => void togglePause());
elements.retrySend.addEventListener("click", retryTransfer);
elements.cancelSend.addEventListener("click", cancelTransfer);
elements.micButton.addEventListener("click", () => void toggleListening());
elements.volumeRange.addEventListener("input", () => {
  elements.volumeValue.value = `${elements.volumeRange.value}%`;
  elements.volumeValue.textContent = `${elements.volumeRange.value}%`;
});
window.addEventListener("pagehide", cleanup);

renderFiles();
