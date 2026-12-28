import {
  CHUNK_BYTES,
  GRID_SIZE,
  MAX_TRANSFER_BYTES,
  bitsToBytes,
  bytesToBits,
  decodeFrame,
  encodeFrame,
  formatBytes,
  formatDuration,
} from "./protocol.js";

const PILOT_GROUP_SIZE = 16;
const PILOT_PAIR_SIZE = 2;
const PILOT_GROUP_WIDTH = PILOT_GROUP_SIZE + PILOT_PAIR_SIZE;
const DATA_ROW_OFFSET = 4;
const OPTICAL_GRID_SIZE = GRID_SIZE + 8;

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
  transmitScreen: $("#transmitScreen"),
  signalCanvas: $("#signalCanvas"),
  transmitName: $("#transmitName"),
  transmitDetail: $("#transmitDetail"),
  sendProgressText: $("#sendProgressText"),
  sendPercent: $("#sendPercent"),
  sendProgressBar: $("#sendProgressBar"),
  sendStats: $("#sendStats"),
  sendEta: $("#sendEta"),
  pauseSend: $("#pauseSend"),
  retrySend: $("#retrySend"),
  closeTransmit: $("#closeTransmit"),
  camera: $("#camera"),
  cameraPlaceholder: $("#cameraPlaceholder"),
  cameraTag: $("#cameraTag"),
  cameraButton: $("#cameraButton"),
  sampleCanvas: $("#sampleCanvas"),
  zoomRange: $("#zoomRange"),
  zoomValue: $("#zoomValue"),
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
let cameraStream = null;
let receiveFrame = 0;
let receiveSession = null;
let lastFrameAt = 0;
let cameraStartedAt = 0;
let objectUrls = [];

function showStatus(message, isError = false) {
  elements.globalStatus.textContent = message;
  elements.globalStatus.classList.toggle("hidden", !message);
  elements.globalStatus.style.color = isError ? "#9b493a" : "";
  elements.globalStatus.style.background = isError ? "#faf0ed" : "";
}

function setMode(mode) {
  const sending = mode === "send";
  elements.sendPanel.classList.toggle("hidden", !sending);
  elements.receivePanel.classList.toggle("hidden", sending);
  elements.sendMode.classList.toggle("active", sending);
  elements.receiveMode.classList.toggle("active", !sending);
  elements.sendMode.setAttribute("aria-pressed", String(sending));
  elements.receiveMode.setAttribute("aria-pressed", String(!sending));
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
    const glyph = document.createElement("span");
    glyph.className = "file-glyph";
    glyph.textContent = "▤";
    glyph.setAttribute("aria-hidden", "true");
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
    remove.textContent = "×";
    remove.setAttribute("aria-label", `Remove ${file.name}`);
    remove.addEventListener("click", () => {
      files.splice(index, 1);
      renderFiles();
    });
    row.append(glyph, meta, remove);
    elements.fileList.append(row);
  }
  elements.fileCount.textContent = `${files.length} ${files.length === 1 ? "file" : "files"}`;
  elements.totalSize.textContent = formatBytes(totalSize);
  elements.fileListWrap.classList.toggle("hidden", files.length === 0);
  elements.dropzone.classList.toggle("hidden", files.length > 0);
  elements.startSend.disabled = files.length === 0;
  elements.sendStatus.textContent = files.length ? "Your files stay on this device until beamed." : "Pick a file to begin.";
}

function drawSignal(frame) {
  const canvas = elements.signalCanvas;
  const context = canvas.getContext("2d", { alpha: false });
  const bits = bytesToBits(frame);
  const cell = canvas.width / OPTICAL_GRID_SIZE;
  context.fillStyle = "#fff";
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.fillStyle = "#101410";
  for (let row = 0; row < OPTICAL_GRID_SIZE; row += 1) {
    for (let column = 0; column < OPTICAL_GRID_SIZE; column += 1) {
      const isBorder = row < DATA_ROW_OFFSET || row >= DATA_ROW_OFFSET + GRID_SIZE;
      const isBlack = isBorder
        ? (row + column) % 2 === 0
        : drawDataCell(bits, row - DATA_ROW_OFFSET, column);
      if (isBlack) context.fillRect(column * cell, row * cell, cell, cell);
    }
  }
}

function drawDataCell(bits, row, column) {
  const group = Math.floor(column / PILOT_GROUP_WIDTH);
  const position = column % PILOT_GROUP_WIDTH;
  // Each 16-bit group starts with local black and white brightness references.
  if (position < PILOT_PAIR_SIZE) return position === 0;
  const dataColumn = group * PILOT_GROUP_SIZE + position - PILOT_PAIR_SIZE;
  if (dataColumn >= GRID_SIZE) return false;
  return bits[row * GRID_SIZE + dataColumn] === 0;
}

function updateSendProgress(completed, total, startTime, totalBytes) {
  const sentBytes = Math.min(completed * CHUNK_BYTES, totalBytes);
  const percent = total ? Math.floor((completed / total) * 100) : 0;
  const percentLabel = completed > 0 && percent === 0 ? "<1%" : `${percent}%`;
  const elapsed = Math.max((performance.now() - startTime) / 1000, 0.1);
  const speed = sentBytes / elapsed;
  const remaining = Math.max(totalBytes - sentBytes, 0);
  elements.sendProgressText.textContent = completed >= total ? "Signal sent" : `Sending packet ${Math.min(completed + 1, total)} of ${total}`;
  elements.sendPercent.textContent = percentLabel;
  elements.sendProgressBar.style.width = `${percent}%`;
  elements.sendStats.textContent = `${formatBytes(sentBytes)} / ${formatBytes(totalBytes)}${speed > 0 ? ` · ${formatBytes(speed)}/s` : ""}`;
  elements.sendEta.textContent = completed >= total ? "Awaiting camera confirmation" : formatDuration(speed > 0 ? remaining / speed : NaN);
  elements.transmitDetail.textContent = `${total} packets · ${formatBytes(totalBytes)} total`;
  elements.pauseSend.disabled = completed >= total;
}

function waitForResume() {
  return new Promise((resolve) => {
    const check = () => {
      if (!sendPaused || sendRestart || !elements.transmitScreen.classList.contains("hidden")) resolve();
      else setTimeout(check, 120);
    };
    check();
  });
}

async function prepareTransfer() {
  if (!files.length) return;
  elements.startSend.disabled = true;
  elements.sendStatus.textContent = "Checking file fingerprints…";
  showStatus("");
  try {
    const selectedBytes = files.reduce((total, file) => total + file.size, 0);
    if (selectedBytes > MAX_TRANSFER_BYTES) {
      throw new Error(`This browser session supports transfers up to ${formatBytes(MAX_TRANSFER_BYTES)}.`);
    }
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
    preparedTransfer = { packageBlob, total, transferId: random[0], totalBytes: packageBlob.size, names: entries.map((entry) => entry.name) };
    elements.transmitName.textContent = preparedTransfer.names.length === 1
      ? preparedTransfer.names[0]
      : `${preparedTransfer.names.length} files`;
    elements.transmitScreen.classList.remove("hidden");
    updateSendProgress(0, total, performance.now(), packageBlob.size);
    sendPaused = false;
    sendRestart = false;
    sendActive = true;
    void transmit(0);
  } catch (error) {
    elements.sendStatus.textContent = "Could not prepare these files.";
    showStatus(error instanceof Error ? error.message : "The files could not be prepared.", true);
  } finally {
    elements.startSend.disabled = files.length === 0;
  }
}

async function transmit(startSequence) {
  if (!preparedTransfer) return;
  const { packageBlob, total, transferId, totalBytes } = preparedTransfer;
  let sequence = startSequence;
  let startTime = performance.now();
  let lastProgressUpdate = 0;
  const repeatCount = 2;
  try {
    while (sequence < total && !elements.transmitScreen.classList.contains("hidden")) {
      if (sendRestart) {
        sendRestart = false;
        sequence = 0;
        startTime = performance.now();
        updateSendProgress(0, total, startTime, totalBytes);
      }
      await waitForResume();
      if (sendRestart) continue;
      if (elements.transmitScreen.classList.contains("hidden")) break;

      const start = sequence * CHUNK_BYTES;
      const payload = new Uint8Array(await packageBlob.slice(start, start + CHUNK_BYTES).arrayBuffer());
      const frame = encodeFrame({ transferId, sequence, total, payload });
      drawSignal(frame);
      for (let repeat = 0; repeat < repeatCount; repeat += 1) {
        await new Promise((resolve) => setTimeout(resolve, 110));
        if (sendRestart || elements.transmitScreen.classList.contains("hidden")) break;
      }
      if (sendRestart) continue;
      sequence += 1;
      const now = performance.now();
      if (now - lastProgressUpdate > 120 || sequence === total) {
        updateSendProgress(sequence, total, startTime, totalBytes);
        lastProgressUpdate = now;
      }
    }
    if (sequence === total && !elements.transmitScreen.classList.contains("hidden")) {
      elements.sendProgressText.textContent = "Signal sent · waiting for verification";
    }
  } catch (error) {
    showStatus(error instanceof Error ? `Transmission stopped: ${error.message}` : "Transmission stopped unexpectedly.", true);
  } finally {
    sendActive = false;
  }
}

function decodeOpticalFrame() {
  const video = elements.camera;
  if (video.readyState < HTMLMediaElement.HAVE_CURRENT_DATA || !video.videoWidth || !video.videoHeight) return null;
  const canvas = elements.sampleCanvas;
  const context = canvas.getContext("2d", { willReadFrequently: true });
  const minimumSide = Math.min(video.videoWidth, video.videoHeight);
  const targetSide = minimumSide * Number(elements.zoomRange.value) / 100;
  const scanSide = Math.min(minimumSide, targetSide * 1.28);
  const left = (video.videoWidth - scanSide) / 2;
  const top = (video.videoHeight - scanSide) / 2;
  context.drawImage(video, left, top, scanSide, scanSide, 0, 0, canvas.width, canvas.height);
  const pixels = context.getImageData(0, 0, canvas.width, canvas.height).data;
  const pixelScale = canvas.width / scanSide;
  const scales = [1, 0.95, 1.05, 0.9, 1.1, 0.8, 1.2, 0.75];
  const offsets = [0, -0.04, 0.04, -0.08, 0.08];
  const luminances = new Float32Array(OPTICAL_GRID_SIZE * OPTICAL_GRID_SIZE);
  const bits = new Uint8Array(GRID_SIZE * GRID_SIZE);

  for (const scale of scales) {
    const side = targetSide * scale * pixelScale;
    const cellSide = side / OPTICAL_GRID_SIZE;
    const sampleWidth = cellSide >= 3 ? 2 : 1;
    for (const offsetY of offsets) {
      for (const offsetX of offsets) {
        const startX = (canvas.width - side) / 2 + offsetX * targetSide * pixelScale;
        const startY = (canvas.height - side) / 2 + offsetY * targetSide * pixelScale;
        if (startX < 0 || startY < 0 || startX + side > canvas.width || startY + side > canvas.height) continue;

        for (let row = 0; row < OPTICAL_GRID_SIZE; row += 1) {
          for (let column = 0; column < OPTICAL_GRID_SIZE; column += 1) {
            const centerX = startX + (column + 0.5) * cellSide;
            const centerY = startY + (row + 0.5) * cellSide;
            const sampleX = Math.floor(centerX - (sampleWidth - 1) / 2);
            const sampleY = Math.floor(centerY - (sampleWidth - 1) / 2);
            let total = 0;
            for (let dy = 0; dy < sampleWidth; dy += 1) {
              for (let dx = 0; dx < sampleWidth; dx += 1) {
                const pixel = ((sampleY + dy) * canvas.width + sampleX + dx) * 4;
                total += pixels[pixel] * 0.2126 + pixels[pixel + 1] * 0.7152 + pixels[pixel + 2] * 0.0722;
              }
            }
            const index = row * OPTICAL_GRID_SIZE + column;
            const luminance = total / (sampleWidth * sampleWidth);
            luminances[index] = luminance;
          }
        }

        let validContrast = true;
        for (let row = 0; row < GRID_SIZE && validContrast; row += 1) {
          const opticalRow = row + DATA_ROW_OFFSET;
          const rowOffset = opticalRow * OPTICAL_GRID_SIZE;
          for (let group = 0; group < GRID_SIZE / PILOT_GROUP_SIZE; group += 1) {
            const pilotOffset = rowOffset + group * PILOT_GROUP_WIDTH;
            const black = luminances[pilotOffset];
            const white = luminances[pilotOffset + 1];
            if (white - black < 30) {
              validContrast = false;
              break;
            }
            const threshold = (black + white) / 2;
            const dataStart = pilotOffset + PILOT_PAIR_SIZE;
            const bitStart = row * GRID_SIZE + group * PILOT_GROUP_SIZE;
            for (let column = 0; column < PILOT_GROUP_SIZE; column += 1) {
              bits[bitStart + column] = luminances[dataStart + column] > threshold ? 1 : 0;
            }
          }
        }
        if (!validContrast) continue;
        const packet = decodeFrame(bitsToBytes(bits));
        if (packet) return packet;
      }
    }
  }
  return null;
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
    : speed > 0 ? formatDuration(remaining / speed) : "Align the square with the signal";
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
    elements.receiveResult.classList.add("hidden");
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
      if (!chunk) throw new Error(`${session.total - session.received} packets are missing. Point the camera at the sender and retry the transfer.`);
      chunks.push(chunk);
    }
    const packageBlob = new Blob(chunks);
    if (packageBlob.size < 4) throw new Error("The transfer ended before its file list arrived.");
    const prefix = new Uint8Array(await packageBlob.slice(0, 4).arrayBuffer());
    const manifestLength = new DataView(prefix.buffer).getUint32(0);
    if (manifestLength === 0 || manifestLength > packageBlob.size - 4) throw new Error("The file list is incomplete or corrupted.");
    const manifestText = await packageBlob.slice(4, 4 + manifestLength).text();
    const manifest = JSON.parse(manifestText);
    if (manifest.version !== 1 || !Array.isArray(manifest.files) || manifest.files.length === 0) {
      throw new Error("This transfer has an invalid file list.");
    }
    const dataStart = 4 + manifestLength;
    const expectedSize = manifest.files.reduce((sum, entry) => {
      if (!Number.isSafeInteger(entry.size) || entry.size < 0 || typeof entry.name !== "string" || !/^[0-9a-f]{64}$/.test(entry.sha256)) {
        throw new Error("The file list contains invalid metadata.");
      }
      return sum + entry.size;
    }, dataStart);
    if (expectedSize !== packageBlob.size) throw new Error("The reconstructed transfer is incomplete or has extra data.");

    const receivedFiles = [];
    let offset = dataStart;
    for (const entry of manifest.files) {
      const blob = packageBlob.slice(offset, offset + entry.size, entry.type || "application/octet-stream");
      const digest = await crypto.subtle.digest("SHA-256", await blob.arrayBuffer());
      const actualHash = Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
      if (actualHash !== entry.sha256) throw new Error(`Integrity check failed for “${readableFileName(entry.name)}”. Please retry the transfer.`);
      receivedFiles.push({ name: readableFileName(entry.name), size: entry.size, blob });
      offset += entry.size;
    }
    session.verified = true;
    showReceiveSuccess(receivedFiles);
    elements.receiveProgressText.textContent = "Transfer verified";
    elements.receiveEta.textContent = "Every file passed SHA-256";
    elements.receivePercent.textContent = "100%";
    elements.receiveProgressBar.style.width = "100%";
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
  copy.textContent = "All file fingerprints match. Save each file to this device.";
  const list = document.createElement("div");
  list.className = "download-list";
  for (const file of receivedFiles) {
    const url = URL.createObjectURL(file.blob);
    objectUrls.push(url);
    const link = document.createElement("a");
    link.className = "download-link";
    link.href = url;
    link.download = file.name;
    link.textContent = `↓ ${file.name} · ${formatBytes(file.size)}`;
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
  title.textContent = "Transfer needs another pass";
  const copy = document.createElement("div");
  copy.className = "result-copy";
  copy.textContent = message;
  elements.receiveResult.append(title, copy);
}

function readCameraFrames() {
  if (!cameraStream?.active) return;
  const now = performance.now();
  if (receiveSession && receiveSession.received < receiveSession.total &&
      now - receiveSession.lastPacketAt > 5000 && !receiveSession.incompleteNotice) {
    receiveSession.incompleteNotice = true;
    showReceiveError(`${receiveSession.total - receiveSession.received} packets are missing. Keep this camera open and retry the sender.`);
  }
  if (now - lastFrameAt >= 80) {
    lastFrameAt = now;
    try {
      const packet = decodeOpticalFrame();
      if (packet) void handlePacket(packet);
      else if (!receiveSession && now - cameraStartedAt > 4000) {
        elements.receiveProgressText.textContent = "No packet decoded yet";
        elements.receiveEta.textContent = "Fit the grid in the frame; local calibration handles glare";
      }
    } catch (error) {
      showStatus(error instanceof Error ? error.message : "Could not read the camera frame.", true);
    }
  }
  receiveFrame = requestAnimationFrame(readCameraFrames);
}

async function toggleCamera() {
  if (cameraStream) {
    stopCamera();
    return;
  }
  elements.cameraButton.disabled = true;
  try {
    cameraStream = await navigator.mediaDevices.getUserMedia({
      audio: false,
      video: { facingMode: { ideal: "environment" }, width: { ideal: 1280 }, height: { ideal: 720 } },
    });
    elements.camera.srcObject = cameraStream;
    await elements.camera.play();
    updateAimFrame();
    cameraStartedAt = performance.now();
    elements.cameraPlaceholder.classList.add("hidden");
    elements.cameraTag.textContent = "CAMERA LIVE";
    elements.cameraButton.innerHTML = "<span>Close camera</span><span class=\"button-arrow\" aria-hidden=\"true\">×</span>";
    elements.receiveProgress.classList.remove("hidden");
    elements.receiveResult.classList.add("hidden");
    lastFrameAt = 0;
    receiveFrame = requestAnimationFrame(readCameraFrames);
    showStatus("");
  } catch (error) {
    cameraStream = null;
    showStatus(error instanceof Error ? `Camera unavailable: ${error.message}` : "Camera access was denied.", true);
  } finally {
    elements.cameraButton.disabled = false;
  }
}

function stopCamera() {
  cancelAnimationFrame(receiveFrame);
  if (cameraStream) {
    for (const track of cameraStream.getTracks()) track.stop();
  }
  cameraStream = null;
  elements.camera.srcObject = null;
  elements.cameraPlaceholder.classList.remove("hidden");
  elements.cameraTag.textContent = "CAMERA OFF";
  elements.cameraButton.innerHTML = "<span>Open camera</span><span class=\"button-arrow\" aria-hidden=\"true\">↗</span>";
}

function updateAimFrame() {
  const stage = $("#cameraStage");
  const video = elements.camera;
  const scale = video.videoWidth && video.videoHeight
    ? Math.min(stage.clientWidth / video.videoWidth, stage.clientHeight / video.videoHeight)
    : 1;
  const videoSide = video.videoWidth && video.videoHeight
    ? Math.min(video.videoWidth, video.videoHeight)
    : Math.min(stage.clientWidth, stage.clientHeight);
  const side = videoSide * scale * Number(elements.zoomRange.value) / 100;
  $("#aimFrame").style.width = `${side}px`;
}

function closeTransmission() {
  sendPaused = false;
  elements.transmitScreen.classList.add("hidden");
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
  elements.dropzone.classList.add("drag-over");
});
elements.dropzone.addEventListener("dragleave", () => elements.dropzone.classList.remove("drag-over"));
elements.dropzone.addEventListener("drop", (event) => {
  event.preventDefault();
  elements.dropzone.classList.remove("drag-over");
  addFiles(Array.from(event.dataTransfer?.files || []));
});
elements.startSend.addEventListener("click", () => void prepareTransfer());
elements.pauseSend.addEventListener("click", () => {
  sendPaused = !sendPaused;
  elements.pauseSend.textContent = sendPaused ? "Resume" : "Pause";
  elements.sendProgressText.textContent = sendPaused ? "Transmission paused" : "Transmission resumed";
});
elements.retrySend.addEventListener("click", () => {
  if (!preparedTransfer) return;
  sendRestart = true;
  sendPaused = false;
  elements.pauseSend.textContent = "Pause";
  elements.sendProgressText.textContent = "Restarting from packet 1…";
  if (!sendActive && !elements.transmitScreen.classList.contains("hidden")) {
    sendActive = true;
    void transmit(0);
  }
});
elements.closeTransmit.addEventListener("click", closeTransmission);
elements.cameraButton.addEventListener("click", () => void toggleCamera());
elements.zoomRange.addEventListener("input", () => {
  elements.zoomValue.value = `${elements.zoomRange.value}%`;
  elements.zoomValue.textContent = `${elements.zoomRange.value}%`;
  updateAimFrame();
});
window.addEventListener("resize", updateAimFrame);
window.addEventListener("pagehide", () => {
  stopCamera();
  for (const url of objectUrls) URL.revokeObjectURL(url);
});

renderFiles();
updateAimFrame();
