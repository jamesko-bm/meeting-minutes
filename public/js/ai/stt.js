// 기기 안 음성 인식 엔진 관리
export const STT_MODELS = {
  tiny: { id: 'onnx-community/whisper-tiny', label: 'tiny — 가장 작고 빠름, 정확도 낮음' },
  base: { id: 'onnx-community/whisper-base', label: 'base — 작고 빠름 (휴대폰 기본)' },
  small: { id: 'onnx-community/whisper-small', label: 'small — 중간 크기, 한국어 권장 (PC 기본)' },
  'large-v3-turbo': { id: 'onnx-community/whisper-large-v3-turbo', label: 'large-v3-turbo — 큼(1GB 이상), PC 전용, 가장 정확' },
};

export function isMobile() {
  return /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent);
}

let gpuCache;
export async function gpuInfo() {
  if (gpuCache !== undefined) return gpuCache;
  try {
    const adapter = navigator.gpu ? await navigator.gpu.requestAdapter() : null;
    gpuCache = adapter ? { webgpu: true, f16: adapter.features.has('shader-f16') } : { webgpu: false, f16: false };
  } catch {
    gpuCache = { webgpu: false, f16: false };
  }
  return gpuCache;
}

export function pickSttModel(setting) {
  const s = localStorage.getItem('mm_stt_model') || setting || 'auto';
  if (s !== 'auto' && STT_MODELS[s]) return s;
  return isMobile() ? 'base' : 'small';
}

class SttEngine {
  constructor() {
    this.worker = null;
    this.seq = 0;
    this.pending = new Map();
    this.onProgress = null;
    this.files = {};
    this.loadedKey = '';
  }

  _ensureWorker() {
    if (this.worker) return;
    this.worker = new Worker(new URL('./whisper-worker.js', import.meta.url), { type: 'module' });
    this.worker.onmessage = (e) => {
      const m = e.data;
      if (m.type === 'progress') {
        const p = m.p || {};
        if (p.file && p.total) this.files[p.file] = { loaded: p.loaded || 0, total: p.total };
        const vals = Object.values(this.files);
        const total = vals.reduce((a, v) => a + v.total, 0);
        const loaded = vals.reduce((a, v) => a + v.loaded, 0);
        if (this.onProgress && total) this.onProgress(loaded / total, total);
        return;
      }
      const job = this.pending.get(m.id);
      if (!job) return;
      this.pending.delete(m.id);
      if (m.type === 'error') job.reject(new Error(m.error));
      else job.resolve(m);
    };
    this.worker.onerror = (e) => {
      for (const job of this.pending.values()) job.reject(new Error(e.message || '음성 인식 엔진 오류'));
      this.pending.clear();
    };
  }

  _call(msg, transfer) {
    this._ensureWorker();
    const id = ++this.seq;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.worker.postMessage({ ...msg, id }, transfer || []);
    });
  }

  async load(modelKey, onProgress) {
    const { webgpu, f16 } = await gpuInfo();
    const device = webgpu ? 'webgpu' : 'wasm';
    const dtype = !webgpu ? 'q8'
      : { encoder_model: modelKey === 'large-v3-turbo' && f16 ? 'fp16' : 'fp32', decoder_model_merged: 'q4' };
    const key = `${modelKey}|${device}`;
    if (this.loadedKey === key) return { device };
    this.onProgress = onProgress;
    this.files = {};
    await this._call({ type: 'load', model: STT_MODELS[modelKey].id, device, dtype });
    this.loadedKey = key;
    this.device = device;
    return { device };
  }

  async transcribe(audio16k, offset) {
    const copy = new Float32Array(audio16k);
    const r = await this._call({ type: 'transcribe', audio: copy, offset }, [copy.buffer]);
    return r.segments;
  }
}

export const stt = new SttEngine();
