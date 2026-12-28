# Lumen

Lumen transfers files optically: the sender displays a high-contrast packet grid and the receiver reads it with a camera. File contents stay on the two devices; transfer data is never sent over a network.

## Live app

Open [Lumen on GitHub Pages](https://dakshraheja123.github.io/file-offline-transfer/) on both devices. The app is served over HTTPS; after it has loaded, the actual file transfer uses only the screen-to-camera optical link.

## Use

1. Put this folder on both devices ahead of time. During a transfer, Wi-Fi, Bluetooth, mobile data, and cables are not used.
2. Open the app in a modern browser. Camera access requires a secure context; run `python -m http.server 8000` in this folder and open `http://localhost:8000` on the receiving device, or install/serve the static app locally.
3. On the receiving device, choose **Receive** and open the camera.
4. On the sending device, choose files and start the signal. Point the receiver camera at the sender's square, keep it in focus, and adjust **Frame size** until the square sits within the corner guides.
5. Wait for all packets and SHA-256 checks to finish. Use the per-file links to save the received files.

Lumen supports multiple files (up to 1 GB per transfer, subject to available browser memory), packet-level CRC-32 validation, duplicate packet suppression, progress/speed/ETA, restart-from-beginning retries, and final per-file SHA-256 verification. Corrupt or missed packets do not count toward completion; the receiver reports missing packets or failed checks rather than claiming success.

The optical channel is intentionally low bandwidth. Both displays should be bright and steady, the sender grid should fill the receiver's guide, and large transfers may take several minutes. The grid includes local black/white reference cells so the receiver can compensate for uneven brightness and glare; a fully glare-free image is not required. Camera access depends on browser permissions and secure-context support.

If the receiver camera is live but remains at 0%, adjust **Frame size** until the guide closely fits the sender grid and point the camera roughly straight at the screen. The receiver searches a wider range of frame sizes and positions and calibrates brightness locally, but severe blur, glare that erases all contrast, or strong perspective distortion can still prevent packet decoding. On the sender, watch the packet count as well as the percentage; transfers under 1% show `<1%` once packet transmission advances.

## Tests

Run `npm test` to check packet framing, checksums, bit order, and progress formatters.
