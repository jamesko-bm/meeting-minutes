// 기기 안 소형 AI(WebLLM)로 회의록 정리
import { fallbackContent, normalize, parseJson, splitText, transcriptText } from './format.js';
import { gpuInfo, isMobile } from './stt.js';

export const LLM_MODELS = {
  '0.5b': { base: 'Qwen2.5-0.5B-Instruct', label: '0.5B — 가장 가벼움, 품질 낮음' },
  '1.5b': { base: 'Qwen2.5-1.5B-Instruct', label: '1.5B — 휴대폰 기본 (약 1.6GB 메모리)' },
  '3b': { base: 'Qwen2.5-3B-Instruct', label: '3B — PC 기본 (약 2.5GB 메모리)' },
  '7b': { base: 'Qwen2.5-7B-Instruct', label: '7B — 가장 정확, 그래픽 메모리 5GB 이상 PC' },
};

const NOTE_CHARS = 1800; // 소형 모델의 문맥 길이(4096 토큰)에 맞춘 한 번에 읽을 글자 수

let webllm = null;
let engine = null;
let engineId = '';

export function pickLlmModel(setting) {
  const s = localStorage.getItem('mm_llm_model') || setting || 'auto';
  if (s !== 'auto' && LLM_MODELS[s]) return s;
  return isMobile() ? '1.5b' : '3b';
}

export async function llmSupported() {
  return (await gpuInfo()).webgpu;
}

export async function loadLlm(key, onProgress) {
  const { webgpu, f16 } = await gpuInfo();
  if (!webgpu) throw new Error('이 기기 브라우저는 WebGPU를 지원하지 않아 AI 정리를 할 수 없습니다.');
  const id = `${LLM_MODELS[key].base}-${f16 ? 'q4f16_1' : 'q4f32_1'}-MLC`;
  if (engine && engineId === id) return engine;
  if (!webllm) webllm = await import('https://cdn.jsdelivr.net/npm/@mlc-ai/web-llm@0.2.89/+esm');
  if (engine) { try { await engine.unload(); } catch { /* 무시 */ } }
  engine = await webllm.CreateMLCEngine(id, {
    initProgressCallback: (r) => onProgress && onProgress(r.progress || 0, r.text || ''),
  });
  engineId = id;
  return engine;
}

async function chat(system, user, { json = false, max_tokens = 700 } = {}) {
  const req = {
    messages: [{ role: 'system', content: system }, { role: 'user', content: user }],
    temperature: 0.2,
    max_tokens,
  };
  if (json) req.response_format = { type: 'json_object' };
  const r = await engine.chat.completions.create(req);
  return r.choices?.[0]?.message?.content || '';
}

const NOTES_SYSTEM = '당신은 회의 기록 보조입니다. 주어진 회의 원문 구간에서 안건, 주요 의견, 결정 사항, '
  + '할 일(담당자·기한), 미결 사항을 개조식 메모로 정리합니다. 원문에 없는 내용은 쓰지 않습니다. 한국어로 답합니다.';
const FINAL_SYSTEM = '당신은 한국 기업의 회의록 작성 담당자입니다. 주어진 자료만 근거로 회의록을 씁니다. '
  + '없는 내용은 지어내지 않습니다. 문체는 "~함", "~하기로 함" 같은 개조식입니다. 반드시 JSON 하나만 출력합니다.';

function finalPrompt({ meeting, attendees, sections, glossary, source, label }) {
  const spec = sections.map((s) => `- "${s.name}": ${s.guide || ''}`).join('\n');
  const example = {
    sections: Object.fromEntries(sections.map((s) => [s.name, '...'])),
    action_items: [{ owner: '담당자', task: '할 일', due: '기한(없으면 빈 문자열)' }],
  };
  return `[회의 정보]\n회의명: ${meeting.title}\n참석자: ${attendees.map((a) => a.name).join(', ') || '(미지정)'}\n`
    + (glossary ? `[사내 용어]\n${glossary}\n` : '')
    + `\n[양식 항목과 작성 지침]\n${spec}\n\n`
    + '[출력 형식] 아래 JSON 하나만 출력하세요. sections 의 키는 위 항목 이름과 똑같아야 합니다. '
    + '값은 줄바꿈과 "- " 글머리표를 쓸 수 있는 문자열입니다. 할 일이 없으면 action_items 는 빈 배열입니다.\n'
    + `${JSON.stringify(example)}\n\n[${label}]\n${source}`;
}

/**
 * 받아쓰기 원문 → 회의록. 긴 회의는 구간별 메모를 먼저 만들고(map) 합쳐서(reduce) 최종본을 만든다.
 * onProgress(0~1, 설명)
 */
export async function summarize({ meeting, attendees, sections, segments, glossary = '', onProgress = () => {} }) {
  const names = sections.map((s) => s.name);
  const text = transcriptText(segments);
  if (!text.trim()) return fallbackContent(names, '');

  let source = text;
  let label = '받아쓰기 원문';
  let round = 0;
  while (source.length > NOTE_CHARS && round < 4) {
    const chunks = splitText(source, NOTE_CHARS);
    const notes = [];
    for (let i = 0; i < chunks.length; i++) {
      onProgress((i / chunks.length) * 0.85, `구간 메모 ${i + 1}/${chunks.length}${round ? ` (${round + 1}차 요약)` : ''}`);
      notes.push(await chat(NOTES_SYSTEM, `회의 ${label} ${i + 1}/${chunks.length} 구간:\n\n${chunks[i]}`, { max_tokens: 450 }));
    }
    source = notes.map((n, i) => `[구간 ${i + 1}]\n${n.trim()}`).join('\n\n');
    label = '구간별 메모';
    round++;
  }

  onProgress(0.9, '회의록 양식에 맞춰 정리');
  const prompt = finalPrompt({ meeting, attendees, sections, glossary, source, label });
  let data = null;
  try {
    data = parseJson(await chat(FINAL_SYSTEM, prompt, { json: true, max_tokens: 1200 }));
  } catch { /* JSON 모드 실패 시 아래에서 한 번 더 */ }
  if (!data) {
    try { data = parseJson(await chat(FINAL_SYSTEM, prompt, { max_tokens: 1200 })); } catch { /* 실패 */ }
  }
  onProgress(1, '완료');
  if (!data) return { ...fallbackContent(names, source), note: 'AI가 양식에 맞추지 못해 메모를 그대로 넣었습니다.' };
  const out = normalize(data, names);
  if (out.sections.every((s) => !s.text)) return { ...fallbackContent(names, source), note: 'AI 결과가 비어 있어 메모를 그대로 넣었습니다.' };
  return out;
}
