// 회의록 내용 형식 정리 (브라우저·테스트 공용, 의존성 없음)

export function transcriptText(segments) {
  return segments.map((s) => {
    const t = Math.floor(s.start || 0);
    const mm = String(Math.floor(t / 60)).padStart(2, '0');
    const ss = String(t % 60).padStart(2, '0');
    return `[${mm}:${ss}] ${s.text}`;
  }).join('\n');
}

export function splitText(text, limit) {
  const chunks = [];
  let cur = '';
  for (const line of text.split('\n')) {
    if (cur && cur.length + line.length + 1 > limit) {
      chunks.push(cur);
      cur = '';
    }
    // 한 줄이 limit 보다 길면 잘라서 넣는다
    let rest = line;
    while (rest.length > limit) {
      if (cur) { chunks.push(cur); cur = ''; }
      chunks.push(rest.slice(0, limit));
      rest = rest.slice(limit);
    }
    cur += (cur ? '\n' : '') + rest;
  }
  if (cur) chunks.push(cur);
  return chunks;
}

export function parseJson(raw) {
  let s = String(raw || '').trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '');
  try { return JSON.parse(s); } catch { /* 아래에서 다시 시도 */ }
  const m = s.match(/\{[\s\S]*\}/);
  if (m) {
    try { return JSON.parse(m[0]); } catch { /* 실패 */ }
  }
  return null;
}

export function normalize(data, names) {
  let secs = (data && data.sections) || {};
  if (Array.isArray(secs)) {
    const obj = {};
    for (const s of secs) if (s && typeof s === 'object') obj[s.name || ''] = s.text || '';
    secs = obj;
  }
  const sections = names.map((name) => {
    let val = secs[name] ?? '';
    if (Array.isArray(val)) val = val.map((v) => `- ${typeof v === 'string' ? v : JSON.stringify(v)}`).join('\n');
    else if (val && typeof val === 'object') val = Object.values(val).join('\n');
    return { name, text: String(val).trim() };
  });
  const items = [];
  for (const it of (data && data.action_items) || []) {
    if (it && typeof it === 'object' && String(it.task || '').trim()) {
      items.push({ owner: String(it.owner || '').trim(), task: String(it.task).trim(), due: String(it.due || '').trim() });
    }
  }
  return { sections, action_items: items };
}

export function fallbackContent(names, text) {
  const idx = Math.max(0, names.findIndex((n) => n.includes('논의')));
  return {
    sections: names.map((name, i) => ({ name, text: i === idx ? text : '' })),
    action_items: [],
  };
}

// Whisper 가 무음 구간에서 지어내는 대표 문장들
const HALLUCINATIONS = [/시청해\s*주셔서\s*감사/, /구독과\s*좋아요/, /^감사합니다\.?$/, /다음\s*영상에서\s*만나/, /MBC\s*뉴스/, /^\.+$/];

export function cleanSegments(segments) {
  const out = [];
  for (const s of segments) {
    const text = String(s.text || '').trim();
    if (!text || HALLUCINATIONS.some((re) => re.test(text))) continue;
    const prev = out[out.length - 1];
    if (prev && prev.text === text) continue; // 같은 문장 반복 제거
    out.push({ start: s.start, end: s.end, text });
  }
  return out;
}

export function parseExternal(text) {
  const out = [];
  for (let line of String(text || '').split(/[\n,;]+/)) {
    line = line.trim();
    if (!line) continue;
    const m = line.match(/^(.*?)\s*<([^>]+@[^>]+)>$/);
    if (m) out.push({ name: m[1].trim() || m[2].trim(), email: m[2].trim() });
    else if (/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(line)) out.push({ name: line.split('@')[0], email: line });
  }
  return out;
}
