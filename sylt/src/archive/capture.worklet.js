class PracticeCapture extends AudioWorkletProcessor {
  constructor() {
    super();
    this.buffer = new Int16Array(sampleRate);
    this.offset = 0;
    this.frames = 0;
    this.levels = [];
    this.energy = 0;
    this.windowFrames = 0;
    this.stopped = false;
    this.port.onmessage = ({ data }) => {
      if (data === 'stop') { this.send(); this.stopped = true; this.port.postMessage({ stopped: true }); }
    };
  }
  send() {
    if (!this.offset) return;
    const pcm = this.buffer.slice(0, this.offset);
    this.port.postMessage({ pcm, levels: this.levels }, [pcm.buffer]);
    this.offset = 0;
    this.levels = [];
  }
  process(inputs) {
    if (this.stopped) return false;
    const channels = inputs[0];
    if (!channels?.length) return true;
    for (let i = 0; i < channels[0].length && this.frames < sampleRate * 3600; i++) {
      let value = 0;
      for (const channel of channels) value += channel[i] / channels.length;
      value = Math.max(-1, Math.min(1, value));
      this.buffer[this.offset++] = Math.round(value * (value < 0 ? 32768 : 32767));
      this.energy += value * value;
      this.windowFrames++;
      this.frames++;
      if (this.windowFrames >= sampleRate / 20) {
        this.levels.push(Math.sqrt(this.energy / this.windowFrames));
        this.energy = 0; this.windowFrames = 0;
      }
      if (this.offset === this.buffer.length) this.send();
    }
    if (this.frames >= sampleRate * 3600) {
      this.send(); this.stopped = true; this.port.postMessage({ stopped: true, limit: true });
    }
    return !this.stopped;
  }
}
registerProcessor('practice-capture', PracticeCapture);
