// 녹음 → 받아쓰기 → 회의록 정리 → 저장 → (자동) 발송
import { api, must, sb } from './supa.js';
import { cleanSegments, fallbackContent } from './ai/format.js';
import { decodeFile, isSilent, splitChunks } from './ai/audio.js';
import { pickSttModel, stt, STT_MODELS } from './ai/stt.js';
import { llmSupported, loadLlm, LLM_MODELS, pickLlmModel, summarize } from './ai/llm.js';

export const MAX_STORE_BYTES = 45 * 1024 * 1024; // Supabase 무료 요금제 파일당 한도(50MB) 아래로

let wakeLock = null;
export async function keepAwake(on) {
  try {
    if (on && !wakeLock && navigator.wakeLock) wakeLock = await navigator.wakeLock.request('screen');
    if (!on && wakeLock) { await wakeLock.release(); wakeLock = null; }
  } catch { /* 지원 안 하면 무시 */ }
}

export async function setStatus(meetingId, status, stage = '', error = '') {
  const s = await sb();
  must(await s.from('meetings').update({ status, stage, error }).eq('id', meetingId));
}

export async function audit(memberId, action, target = '') {
  const s = await sb();
  await s.from('audit_log').insert({ actor_id: memberId, action, target });
}

export async function saveTranscript(meetingId, segments, engine, complete) {
  const s = await sb();
  must(await s.from('transcripts').upsert({
    meeting_id: meetingId, segments, engine, complete, updated_at: new Date().toISOString(),
  }, { onConflict: 'meeting_id' }));
}

export async function saveMinutes(meetingId, content, engine, memberId) {
  const s = await sb();
  const existing = must(await s.from('minutes').select('*').eq('meeting_id', meetingId).maybeSingle());
  if (existing) {
    must(await s.from('minutes_history').insert({
      meeting_id: meetingId, version: existing.version, content: existing.content,
      edited_by: existing.updated_by, edited_at: existing.updated_at,
    }));
    must(await s.from('minutes').update({
      content, engine, version: existing.version + 1, updated_at: new Date().toISOString(), updated_by: memberId,
    }).eq('id', existing.id));
  } else {
    must(await s.from('minutes').insert({ meeting_id: meetingId, content, engine, updated_by: memberId }));
  }
}

export async function storeRecording(meetingId, blob, name, retentionDays) {
  const s = await sb();
  const deleteAfter = new Date(Date.now() + (Number(retentionDays) || 90) * 86400000).toISOString();
  let path = null;
  let note = '';
  if (blob.size <= MAX_STORE_BYTES) {
    const ext = (name.split('.').pop() || 'webm').toLowerCase().replace(/[^a-z0-9]/g, '') || 'webm';
    path = `${meetingId}/${Date.now()}.${ext}`;
    const up = await s.storage.from('recordings').upload(path, blob, { contentType: blob.type || 'audio/webm', upsert: false });
    if (up.error) { note = `녹음 원본을 저장하지 못했습니다: ${up.error.message}`; path = null; }
  } else {
    note = '녹음 파일이 45MB를 넘어 원본은 저장하지 않았습니다 (받아쓰기 원문은 저장됨).';
  }
  // 이전 녹음은 지운다
  const old = must(await s.from('recordings').select('*').eq('meeting_id', meetingId).eq('deleted', false));
  for (const r of old) {
    if (r.storage_path) await s.storage.from('recordings').remove([r.storage_path]);
    await s.from('recordings').update({ deleted: true }).eq('id', r.id);
  }
  must(await s.from('recordings').insert({
    meeting_id: meetingId, storage_path: path, original_name: name, size_bytes: blob.size, delete_after: deleteAfter,
  }));
  return note;
}

export async function loadStt(settings, onProgress) {
  const key = pickSttModel(settings.stt_model);
  const { device } = await stt.load(key, onProgress);
  return { key, engine: `whisper-${key}/${device}` };
}

/** 파일 전체를 이 기기에서 받아쓰기 */
export async function transcribeFile(meetingId, file, settings, ui) {
  ui.step('stt', '음성 인식 엔진 준비 (처음 한 번은 내려받기)');
  const { engine } = await loadStt(settings, (p) => ui.progress(p, '음성 인식 모델 내려받는 중'));
  ui.step('stt', '녹음 파일 읽는 중');
  const audio = await decodeFile(file);
  const chunks = splitChunks(audio);
  const segments = [];
  const t0 = Date.now();
  for (let i = 0; i < chunks.length; i++) {
    const c = chunks[i];
    if (!isSilent(c.data)) segments.push(...await stt.transcribe(c.data, c.offset));
    const done = (i + 1) / chunks.length;
    const left = ((Date.now() - t0) / done) * (1 - done) / 1000;
    ui.progress(done, `받아쓰기 ${i + 1}/${chunks.length} 구간 · 남은 시간 약 ${Math.ceil(left / 60)}분`);
    ui.segments?.(cleanSegments(segments));
    if ((i + 1) % 5 === 0) await saveTranscript(meetingId, cleanSegments(segments), engine, false);
  }
  const clean = cleanSegments(segments);
  await saveTranscript(meetingId, clean, engine, true);
  return clean;
}

/** 받아쓰기 원문 → 회의록 (이 기기의 소형 AI) */
export async function summarizeMeeting(meetingId, settings, memberId, ui) {
  const s = await sb();
  const meeting = must(await s.from('meetings').select('*').eq('id', meetingId).single());
  const attendees = must(await s.from('attendees').select('*').eq('meeting_id', meetingId));
  const tr = must(await s.from('transcripts').select('*').eq('meeting_id', meetingId).maybeSingle());
  let tpl = meeting.template_id ? must(await s.from('templates').select('*').eq('id', meeting.template_id).maybeSingle()) : null;
  if (!tpl) tpl = must(await s.from('templates').select('*').eq('is_default', true).limit(1).maybeSingle());
  const sections = tpl?.sections || [{ name: '논의 내용', guide: '' }];
  const segments = tr?.segments || [];

  await setStatus(meetingId, 'summarizing', '회의록 정리 중');
  let content, engine, note = '';
  if (!(await llmSupported())) {
    content = fallbackContent(sections.map((x) => x.name), segments.map((x) => x.text).join('\n'));
    engine = 'none';
    note = '이 기기는 AI 정리(WebGPU)를 지원하지 않아 받아쓰기 원문만 넣었습니다. PC의 Chrome·Edge에서 "AI로 다시 정리"를 누르세요.';
  } else {
    const key = pickLlmModel(settings.llm_model);
    ui.step('llm', `AI 모델 준비 (${LLM_MODELS[key].label.split(' —')[0]}, 처음 한 번은 내려받기)`);
    await loadLlm(key, (p, text) => ui.progress(p, text.includes('Fetching') || text.includes('Loading') ? 'AI 모델 내려받는 중' : 'AI 모델 준비 중'));
    ui.step('llm', '회의록 정리 중');
    content = await summarize({
      meeting, attendees, sections, segments, glossary: settings.glossary || '',
      onProgress: (p, t) => ui.progress(p, t),
    });
    engine = `webllm-${key}`;
    if (content.note) { note = content.note; delete content.note; }
  }
  await saveMinutes(meetingId, content, engine, memberId);
  await setStatus(meetingId, 'draft', '', note);
  await audit(memberId, 'AI 회의록 정리', `meeting:${meetingId} ${engine}`);

  if (meeting.send_mode === 'auto') {
    ui.step('mail', '참석자에게 메일 보내는 중');
    try {
      await api('/api/send', { method: 'POST', body: { meeting_id: meetingId, confirm_external: true } });
    } catch (e) {
      await setStatus(meetingId, 'draft', '', `자동 발송 실패: ${e.message}`);
    }
  }
}

export { STT_MODELS, LLM_MODELS };
