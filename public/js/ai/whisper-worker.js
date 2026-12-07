// Whisper 음성 인식 (별도 스레드에서 실행해 화면이 멈추지 않게 한다)
import { pipeline, env } from 'https://cdn.jsdelivr.net/npm/@huggingface/transformers@4.3.2';

env.allowLocalModels = false; // 모델은 Hugging Face 에서 받아 브라우저에 저장(캐시)한다

let asr = null;
let loadedKey = '';

self.onmessage = async (e) => {
  const m = e.data;
  try {
    if (m.type === 'load') {
      const key = `${m.model}|${m.device}|${JSON.stringify(m.dtype)}`;
      if (!asr || loadedKey !== key) {
        asr = null;
        asr = await pipeline('automatic-speech-recognition', m.model, {
          device: m.device,
          dtype: m.dtype,
          progress_callback: (p) => self.postMessage({ type: 'progress', p }),
        });
        loadedKey = key;
      }
      self.postMessage({ type: 'loaded', id: m.id });
    } else if (m.type === 'transcribe') {
      const out = await asr(m.audio, {
        language: 'korean',
        task: 'transcribe',
        return_timestamps: true,
        chunk_length_s: 30,
        stride_length_s: 5,
      });
      const dur = m.audio.length / 16000;
      const chunks = out.chunks && out.chunks.length ? out.chunks : [{ timestamp: [0, dur], text: out.text || '' }];
      const segments = chunks.map((c) => {
        const a = c.timestamp?.[0] ?? 0;
        const b = c.timestamp?.[1] ?? Math.min(dur, a + 5);
        return { start: +(m.offset + a).toFixed(2), end: +(m.offset + b).toFixed(2), text: String(c.text || '').trim() };
      }).filter((s) => s.text);
      self.postMessage({ type: 'result', id: m.id, segments });
    }
  } catch (err) {
    self.postMessage({ type: 'error', id: m.id, error: String(err?.message || err) });
  }
};
