# Tone

Tone transfers files using audible audio tones: one device plays the signal through its speaker and the other receives it through a microphone. File contents stay on the devices; the transfer uses no Wi-Fi, Bluetooth, mobile data, or cable.

## Live app

Open [Tone on GitHub Pages](https://dakshraheja123.github.io/file-offline-transfer/) on both devices. The receiver needs microphone permission. Keep the sender speaker and receiver microphone about 10–30 cm apart in a quiet room, use a clear speaker volume, and keep both tabs open.

## Use

1. Open Tone on both devices.
2. On the receiving device, choose **Receive** and start listening.
3. On the sending device, select files and choose **Start sending**.
4. Keep the devices close while the audible tones play. Wait for packet and SHA-256 verification, then download the received files.

Tone supports multiple files, packet-level CRC-32 validation, duplicate suppression, transfer progress/speed/ETA, restart-from-beginning retries, and final per-file SHA-256 verification. Missed or corrupted packets do not count as complete. Audio transfers are intentionally slow; small files may take minutes and large files can take hours. The tones can be heard by people nearby.

## Tests

Run `npm test` to check framing, checksums, audio modulation/demodulation, and progress formatting.
