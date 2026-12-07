// 오디오 디코딩·리샘플링·구간 나누기
export const SR = 16000;

export async function toMono16k(audioBuffer) {
  const len = Math.max(1, Math.ceil(audioBuffer.duration * SR));
  const off = new OfflineAudioContext(1, len, SR);
  const src = off.createBufferSource();
  src.buffer = audioBuffer;
  src.connect(off.destination);
  src.start();
  const out = await off.startRendering();
  return out.getChannelData(0);
}

export async function decodeFile(file) {
  const buf = await file.arrayBuffer();
  const Ctx = window.AudioContext || window.webkitAudioContext;
  const ctx = new Ctx();
  try {
    const decoded = await ctx.decodeAudioData(buf);
    return await toMono16k(decoded);
  } finally {
    ctx.close();
  }
}

export async function resampleTo16k(samples, fromRate) {
  if (fromRate === SR) return samples;
  const ab = new AudioBuffer({ length: samples.length, numberOfChannels: 1, sampleRate: fromRate });
  ab.copyToChannel(samples, 0);
  return toMono16k(ab);
}

export function rms(samples, from = 0, to = samples.length) {
  let sum = 0;
  const n = Math.max(1, to - from);
  for (let i = from; i < to; i++) sum += samples[i] * samples[i];
  return Math.sqrt(sum / n);
}

// minSec~maxSec 사이에서 가장 조용한 0.1초 지점에서 자른다 (말 중간에서 잘리는 것을 줄임)
export function quietCut(samples, rate, minSec, maxSec) {
  const from = Math.floor(minSec * rate);
  const to = Math.min(samples.length, Math.floor(maxSec * rate));
  const win = Math.floor(rate / 10);
  let best = to, bestE = Infinity;
  for (let i = from; i + win <= to; i += win) {
    const e = rms(samples, i, i + win);
    if (e < bestE) { bestE = e; best = i + Math.floor(win / 2); }
  }
  return best;
}

export function splitChunks(samples, rate = SR, minSec = 20, maxSec = 28) {
  const chunks = [];
  let pos = 0;
  while (pos < samples.length) {
    const remain = (samples.length - pos) / rate;
    let end;
    if (remain <= maxSec) end = samples.length;
    else end = pos + quietCut(samples.subarray(pos), rate, minSec, maxSec);
    chunks.push({ offset: pos / rate, data: samples.subarray(pos, end) });
    pos = end;
  }
  return chunks;
}

export function isSilent(samples) {
  return rms(samples) < 0.004;
}
