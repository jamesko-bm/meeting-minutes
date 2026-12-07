// 공유 링크: 로그인 없이 회의록 읽기
import { sb } from './supa.js';
import { esc, fmtDate } from './ui.js';

const $app = document.getElementById('app');
const token = new URLSearchParams(location.search).get('t') || '';
try {
  const s = await sb();
  const { data, error } = await s.rpc('get_shared_minutes', { p_token: token });
  if (error || !data) throw new Error('회의록을 찾을 수 없습니다. 링크를 다시 확인해 주세요.');
  const c = data.content || { sections: [], action_items: [] };
  document.title = `회의록 · ${data.title}`;
  $app.innerHTML = `<div class="card doc">
    <div class="row spread"><h1>${esc(data.title)}</h1><a class="btn sm" href="/api/docx?token=${encodeURIComponent(token)}">Word 받기</a></div>
    <table class="kv"><tr><td>일시</td><td>${fmtDate(data.held_at)}</td></tr>
      ${data.place ? `<tr><td>장소</td><td>${esc(data.place)}</td></tr>` : ''}
      <tr><td>주관자</td><td>${esc(data.host_name)}</td></tr><tr><td>참석자</td><td>${esc((data.attendees || []).join(', '))}</td></tr></table>
    ${c.sections.map((x) => `<h3>${esc(x.name)}</h3><div class="body">${esc(x.text || '없음')}</div>`).join('')}
    <h3>할 일</h3>${c.action_items?.length ? `<table class="list"><tr><th>담당자</th><th>할 일</th><th>기한</th></tr>
      ${c.action_items.map((i) => `<tr><td>${esc(i.owner)}</td><td>${esc(i.task)}</td><td>${esc(i.due)}</td></tr>`).join('')}</table>` : '<p>없음</p>'}
    <p class="small muted" style="margin-top:24px">녹음을 바탕으로 자동 작성된 회의록입니다 (버전 ${data.version}, ${fmtDate(data.updated_at)}).</p></div>`;
} catch (e) {
  $app.innerHTML = `<div class="card narrow"><p>${esc(e.message === 'CONFIG_MISSING' ? '서버 설정이 되지 않았습니다.' : e.message)}</p></div>`;
}
