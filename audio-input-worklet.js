class ToneMicrophoneProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.samples = new Float32Array(4096);
    this.offset = 0;
  }

  process(inputs, outputs) {
    const input = inputs[0] && inputs[0][0];
    if (input) {
      for (let index = 0; index < input.length; index += 1) {
        this.samples[this.offset] = input[index];
        this.offset += 1;
        if (this.offset === this.samples.length) {
          this.port.postMessage(this.samples.buffer, [this.samples.buffer]);
          this.samples = new Float32Array(4096);
          this.offset = 0;
        }
      }
    }
    for (const channel of outputs[0] || []) channel.fill(0);
    return true;
  }
}

registerProcessor("tone-microphone", ToneMicrophoneProcessor);
