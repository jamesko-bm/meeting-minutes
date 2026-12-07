// 녹음하면서 약 25초 단위로 잘라 받아쓰기 엔진에 넘긴다
import { quietCut, resampleTo16k, rms } from './audio.js';

export class LiveRecorder {
  constructor({ onChunk, onLevel }) {
    this.onChunk = onChunk;
    this.onLevel = onLevel;
    this.parts = [];
    this.partLen = 0;
    this.consumed = 0; // 받아쓰기로 넘긴 샘플 수 (녹음 시간 기준 위치)
    this.blobParts = [];
    this.state = 'idle';
  }

  async start() {
    this.stream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 },
    });
    const Ctx = window.AudioContext || window.webkitAudioContext;
    this.ctx = new Ctx();
    this.rate = this.ctx.sampleRate;
    await this.ctx.audioWorklet.addModule(new URL('./pcm-worklet.js', import.meta.url));
    const src = this.ctx.createMediaStreamSource(this.stream);
    this.node = new AudioWorkletNode(this.ctx, 'pcm-capture');
    const mute = this.ctx.createGain();
    mute.gain.value = 0;
    src.connect(this.node).connect(mute).connect(this.ctx.destination);
    this.node.port.onmessage = (e) => this._onPcm(e.data);

    this.mime = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg'].find((t) => window.MediaRecorder?.isTypeSupported?.(t)) || '';
    this.recorder = new MediaRecorder(this.stream, this.mime ? { mimeType: this.mime, audioBitsPerSecond: 48000 } : {});
    this.recorder.ondataavailable = (e) => { if (e.data.size) this.blobParts.push(e.data); };
    this.recorder.start(10000);
    this.state = 'recording';
  }

  _onPcm(frame) {
    if (this.state !== 'recording') return;
    this.parts.push(frame);
    this.partLen += frame.length;
    if (this.onLevel) this.onLevel(Math.min(1, rms(frame) * 8));
    if (this.partLen >= this.rate * 28) this._emit(false);
  }

  _take() {
    const all = new Float32Array(this.partLen);
    let p = 0;
    for (const f of this.parts) { all.set(f, p); p += f.length; }
    return all;
  }

  async _emit(final) {
    const all = this._take();
    const cut = final ? all.length : quietCut(all, this.rate, 20, 28);
    const piece = all.slice(0, cut);
    const rest = all.slice(cut);
    this.parts = rest.length ? [rest] : [];
    this.partLen = rest.length;
    const offset = this.consumed / this.rate;
    this.consumed += piece.length;
    if (piece.length < this.rate * 0.5) return;
    const data = await resampleTo16k(piece, this.rate);
    this.onChunk({ offset, data });
  }

  pause() {
    if (this.state !== 'recording') return;
    this.recorder.pause();
    this.state = 'paused';
  }

  resume() {
    if (this.state !== 'paused') return;
    this.recorder.resume();
    this.state = 'recording';
  }

  get seconds() {
    return (this.consumed + this.partLen) / (this.rate || 1);
  }

  async stop() {
    this.state = 'stopping';
    await this._emit(true);
    const blob = await new Promise((resolve) => {
      this.recorder.onstop = () => resolve(new Blob(this.blobParts, { type: (this.mime || 'audio/webm').split(';')[0] }));
      this.recorder.stop();
    });
    this.stream.getTracks().forEach((t) => t.stop());
    try { await this.ctx.close(); } catch { /* 무시 */ }
    this.state = 'stopped';
    return blob;
  }
}
