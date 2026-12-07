// 화면 도우미
export const STATUS = {
  scheduled: '녹음 전', recording: '녹음 중', transcribing: '받아쓰는 중', summarizing: '정리 중',
  draft: '초안', sent: '발송 완료', error: '오류',
};
export const ROLE = { admin: '관리자', host: '회의 주관자', member: '참석자' };

export function esc(v) {
  return String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

export function fmtDate(v, withTime = true) {
  if (!v) return '';
  const d = new Date(v);
  if (isNaN(d)) return '';
  const p = (n) => String(n).padStart(2, '0');
  const s = `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
  return withTime ? `${s} ${p(d.getHours())}:${p(d.getMinutes())}` : s;
}

export function toLocalInput(v) {
  if (!v) return '';
  const d = new Date(v);
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
}

export function fmtTime(sec) {
  const t = Math.floor(sec || 0);
  const h = Math.floor(t / 3600), m = Math.floor((t % 3600) / 60), s = t % 60;
  const p = (n) => String(n).padStart(2, '0');
  return h ? `${h}:${p(m)}:${p(s)}` : `${p(m)}:${p(s)}`;
}

export function badge(status) {
  return `<span class="badge ${esc(status)}">${esc(STATUS[status] || status)}</span>`;
}

let flashMsg = null;
export function flash(msg, kind = 'ok') { flashMsg = { msg, kind }; }
export function takeFlash() {
  const f = flashMsg;
  flashMsg = null;
  return f ? `<div class="flash ${f.kind}">${esc(f.msg)}</div>` : '';
}

export function showError(e) {
  const box = document.getElementById('err');
  if (box) {
    box.innerHTML = `<div class="flash err">${esc(e.message || e)}</div>`;
    box.scrollIntoView({ block: 'nearest' });
  } else alert(e.message || e);
}

export function formData(form) {
  const fd = new FormData(form);
  const out = {};
  for (const [k, v] of fd.entries()) {
    if (k in out) out[k] = [].concat(out[k], v);
    else out[k] = v;
  }
  return out;
}

export function download(blob, name) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  document.body.appendChild(a);
  a.click();
  setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
}
