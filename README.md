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

## Algorithm overview

1. **Prepare the transfer:** The sender builds a JSON manifest with each file's name, size, type, and SHA-256 hash. A four-byte length prefix and the manifest are followed by the file contents.
2. **Frame the data:** The byte stream is split into chunks of up to 480 bytes. Each chunk is placed in a 512-byte frame containing a magic value, protocol version, transfer ID, packet sequence and total, payload length, and CRC-32. Invalid frames are discarded.
3. **Encode as sound:** Each frame is preceded by a preamble and synchronization pattern. Frame bits are grouped into three-bit symbols; each symbol is represented by a short 4 kHz pulse in one of eight positions during a 10 ms symbol period. A four-symbol timing marker is inserted every 16 data symbols, and each frame is played twice.
4. **Decode at the receiver:** A microphone AudioWorklet forwards samples to a scanner. The scanner scores candidate preamble alignments over a search window, then decodes the strongest match by comparing sample energy across the eight pulse positions. Periodic markers re-align symbol timing without a phase-locked loop; CRC validation rejects corrupted frames.
5. **Reassemble and verify:** The receiver ignores duplicate packet sequences, orders the remaining packets, reconstructs the stream, and checks the manifest and each file's SHA-256 hash before offering downloads.

There is no acknowledgement channel or automatic missing-packet repair. If packets are missing, restart the transfer from the sender; the receiver only reports success after every file passes verification.

## Tests

Run `npm test` to check framing, checksums, audio modulation/demodulation, and progress formatting.
