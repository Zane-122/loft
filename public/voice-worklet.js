// Hands over the microphone's sound in pieces of a tenth of a second (16 kHz, 16 bit) for the speech recognition on this computer.
registerProcessor('loft-voice', class extends AudioWorkletProcessor {
  constructor() { super(); this.buf = new Int16Array(sampleRate / 10); this.n = 0; this.peak = 0; this.port.onmessage = () => this.send(); }
  send() {
    if (!this.n) return;
    const pcm = this.buf.slice(0, this.n).buffer;
    this.port.postMessage({ pcm, level: this.peak }, [pcm]); this.n = 0; this.peak = 0;
  }
  process([input]) {
    const sound = input[0]; if (!sound) return true;
    for (let i = 0; i < sound.length; i++) {
      const v = Math.max(-1, Math.min(1, sound[i])); this.peak = Math.max(this.peak, Math.abs(v));
      this.buf[this.n++] = v * 32767; if (this.n === this.buf.length) this.send();
    }
    return true;
  }
});
