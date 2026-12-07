// 회의록 자동화 — 화면
import { api, fn as adminFn, getConfig, must, sb } from './supa.js';
import { badge, download, esc, flash, fmtDate, fmtTime, formData, ROLE, showError, STATUS, takeFlash, toLocalInput } from './ui.js';
import { parseExternal, cleanSegments } from './ai/format.js';
import { gpuInfo, isMobile, pickSttModel, stt, STT_MODELS } from './ai/stt.js';
import { LLM_MODELS, llmSupported, loadLlm, pickLlmModel } from './ai/llm.js';
import { LiveRecorder } from './ai/live.js';
import { isSilent } from './ai/audio.js';
import {
  audit, keepAwake, loadStt, MAX_STORE_BYTES, saveTranscript, setStatus, storeRecording, summarizeMeeting, transcribeFile,
} from './pipeline.js';

const $app = document.getElementById('app');
const $nav = document.getElementById('nav');
let me = null;        // 로그인한 담당자 (members 행)
let settings = {};    // settings 표
let busy = false;     // 이 기기에서 처리 중이면 페이지 이동 경고

$app.addEventListener('click', (e) => { if (e.target.classList.contains('ai-del')) e.target.closest('.ai-row')?.remove(); });
window.addEventListener('beforeunload', (e) => { if (busy) { e.preventDefault(); e.returnValue = ''; } });

// ───────────────────────────────────────── 라우터
const routes = [
  [/^#\/login$/, pageLogin, false],
  [/^#\/setup$/, pageSetup, false],
  [/^#\/$/, pageDashboard, true],
  [/^#\/meetings\/new$/, pageMeetingForm, true],
  [/^#\/meetings\/(\d+)\/edit$/, pageMeetingForm, true],
  [/^#\/meetings\/(\d+)\/record$/, pageRecord, true],
  [/^#\/meetings\/(\d+)$/, pageMeeting, true],
  [/^#\/admin\/templates$/, pageTemplates, true],
  [/^#\/admin\/templates\/(\w+)$/, pageTemplateForm, true],
  [/^#\/admin\/members$/, pageMembers, true],
  [/^#\/admin\/settings$/, pageSettings, true],
];

async function route() {
  const hash = location.hash || '#/';
  if (busy && !confirm('이 기기에서 녹음이나 처리가 진행 중입니다. 다른 화면으로 가면 중단될 수 있습니다. 이동할까요?')) {
    history.back();
    return;
  }
  busy = false;
  keepAwake(false);
  try {
    const cfg = await getConfig();
    if (!cfg.supabaseUrl) return pageConfigMissing(cfg);
    const found = routes.find(([re]) => re.test(hash));
    if (!found) { location.hash = '#/'; return; }
    const [re, fn, needLogin] = found;
    if (needLogin && !(await ensureLogin())) return;
    renderNav(hash);
    await fn(...(hash.match(re) || []).slice(1).map((x) => (/^\d+$/.test(x) ? Number(x) : x)));
  } catch (e) {
    if (e.message === 'CONFIG_MISSING') return pageConfigMissing(await getConfig());
    $app.innerHTML = `<div class="flash err">${esc(e.message || e)}</div>`;
    console.error(e);
  }
}
window.addEventListener('hashchange', route);

async function ensureLogin() {
  const s = await sb();
  const { data } = await s.auth.getSession();
  if (!data.session) {
    const st = await adminFn('setup-status');
    location.hash = st.needsSetup ? '#/setup' : '#/login';
    return false;
  }
  if (!me || me.auth_user_id !== data.session.user.id) {
    me = must(await s.from('members').select('*').eq('auth_user_id', data.session.user.id).eq('active', true).maybeSingle());
    if (!me || !['admin', 'host'].includes(me.role)) {
      await s.auth.signOut();
      me = null;
      flash('이 계정은 사용 권한이 없습니다. 관리자에게 문의하세요.', 'err');
      location.hash = '#/login';
      return false;
    }
    const rows = must(await s.from('settings').select('*'));
    settings = Object.fromEntries(rows.map((r) => [r.key, r.value]));
    document.title = `회의록 · ${settings.org_name || ''}`;
  }
  return true;
}

function renderNav(hash) {
  if (!me) { $nav.innerHTML = ''; return; }
  const link = (href, label) => `<a href="${href}" class="${hash === href || (href !== '#/' && hash.startsWith(href)) ? 'on' : ''}">${label}</a>`;
  $nav.innerHTML = `<div class="top-in">
    <a class="brand" href="#/">회의록 자동화</a>
    <nav class="nav">${link('#/', '회의록')}${link('#/meetings/new', '+ 새 회의')}
      ${me.role === 'admin' ? link('#/admin/templates', '양식') + link('#/admin/members', '담당자') + link('#/admin/settings', '설정') : link('#/admin/settings', '이 기기')}</nav>
    <span class="who">${esc(me.name)} · ${ROLE[me.role]}</span>
    <a class="small" href="#" id="logout">로그아웃</a></div>`;
  document.getElementById('logout').onclick = async (e) => {
    e.preventDefault();
    await (await sb()).auth.signOut();
    me = null;
    location.hash = '#/login';
  };
}

function view(html) {
  $app.innerHTML = takeFlash() + '<div id="err"></div>' + html;
  window.scrollTo(0, 0);
}

function on(sel, ev, fn) {
  const el = typeof sel === 'string' ? $app.querySelector(sel) : sel;
  if (el) el.addEventListener(ev, async (e) => { try { await fn(e); } catch (err) { console.error(err); showError(err); } });
}

// ───────────────────────────────────────── 설정 안 됨
function pageConfigMissing(cfg) {
  $nav.innerHTML = '';
  $app.innerHTML = `<div class="card" style="max-width:640px;margin:40px auto">
    <h1>서버 설정이 필요합니다</h1>
    <p>Vercel 프로젝트의 환경 변수에 아래 값이 없습니다. README의 "배포" 순서를 따라 입력한 뒤 다시 배포하세요.</p>
    <ul>${(cfg.missing || []).map((m) => `<li><code>${esc(m)}</code></li>`).join('')}</ul></div>`;
}

// ───────────────────────────────────────── 로그인·처음 설정
async function pageSetup() {
  $nav.innerHTML = '';
  const st = await adminFn('setup-status');
  if (!st.needsSetup) { location.hash = '#/login'; return; }
  view(`<div class="card narrow">
    <h1>처음 설정</h1><p class="sub">관리자 계정을 만듭니다. 이 계정으로 양식·담당자·설정을 관리합니다.</p>
    <form id="f">
      <label>조직 이름</label><input name="org_name" placeholder="예: 경영지원본부">
      <label>이름</label><input name="name" required>
      <label>이메일 (로그인 아이디)</label><input type="email" name="email" required>
      <label>비밀번호 (8자 이상)</label><input type="password" name="password" minlength="8" required autocomplete="new-password">
      <p><button class="btn primary big">관리자 계정 만들기</button></p>
    </form></div>`);
  on('#f', 'submit', async (e) => {
    e.preventDefault();
    const f = formData(e.target);
    await adminFn('setup', f);
    const s = await sb();
    must(await s.auth.signInWithPassword({ email: f.email, password: f.password }));
    flash('관리자 계정을 만들었습니다. 이어서 담당자와 설정을 확인하세요.');
    location.hash = '#/admin/settings';
  });
}

async function pageLogin() {
  $nav.innerHTML = '';
  view(`<div class="card narrow">
    <h1>회의록 자동화</h1><p class="sub">관리자 또는 회의 주관자 계정으로 로그인하세요.</p>
    <form id="f">
      <label>이메일</label><input type="email" name="email" required autocomplete="username" autofocus>
      <label>비밀번호</label><input type="password" name="password" required autocomplete="current-password">
      <p><button class="btn primary big">로그인</button></p>
    </form></div>`);
  on('#f', 'submit', async (e) => {
    e.preventDefault();
    const f = formData(e.target);
    const s = await sb();
    const { error } = await s.auth.signInWithPassword({ email: f.email.trim(), password: f.password });
    if (error) throw new Error('이메일 또는 비밀번호가 맞지 않습니다.');
    me = null;
    location.hash = '#/';
  });
}

// ───────────────────────────────────────── 공통 조회
async function membersMap() {
  const s = await sb();
  const rows = must(await s.from('members').select('*').order('name'));
  return { rows, byId: Object.fromEntries(rows.map((m) => [m.id, m])) };
}

async function getMeeting(id) {
  const s = await sb();
  const m = must(await s.from('meetings').select('*').eq('id', id).maybeSingle());
  if (!m) throw new Error('회의를 찾을 수 없거나 볼 권한이 없습니다.');
  return m;
}

// ───────────────────────────────────────── 회의록 목록
async function purgeExpiredRecordings() {
  // 보관 기간이 지난 녹음 원본 삭제 (관리자가 목록을 열 때 조용히 실행)
  const s = await sb();
  const rows = must(await s.from('recordings').select('*').eq('deleted', false).lt('delete_after', new Date().toISOString()));
  for (const r of rows) {
    if (r.storage_path) {
      const { error } = await s.storage.from('recordings').remove([r.storage_path]);
      if (error) continue;
    }
    await s.from('recordings').update({ deleted: true }).eq('id', r.id);
  }
}

async function pageDashboard() {
  const s = await sb();
  if (me.role === 'admin') purgeExpiredRecordings().catch((e) => console.warn('녹음 정리 실패', e));
  const { byId, rows: members } = await membersMap();
  let meetings = must(await s.from('meetings').select('*').order('held_at', { ascending: false }).limit(500));
  const counts = {};
  for (const m of meetings) counts[m.status] = (counts[m.status] || 0) + 1;
  const f = JSON.parse(sessionStorage.getItem('mm_filter') || '{}');
  const minutes = f.q ? must(await s.from('minutes').select('meeting_id,content')) : [];
  const text = Object.fromEntries(minutes.map((x) => [x.meeting_id, JSON.stringify(x.content)]));
  meetings = meetings.filter((m) => (!f.status || m.status === f.status)
    && (!f.host || m.host_id === f.host)
    && (!f.from || (m.held_at && fmtDate(m.held_at, false) >= f.from))
    && (!f.to || (m.held_at && fmtDate(m.held_at, false) <= f.to))
    && (!f.q || m.title.includes(f.q) || (text[m.id] || '').includes(f.q)));
  const hosts = members.filter((m) => ['admin', 'host'].includes(m.role));
  view(`<div class="row spread head">
      <div><h1>회의록</h1><p class="sub">${me.role === 'admin' ? '전체 회의' : '내가 주관한 회의'}</p></div>
      <a class="btn primary" href="#/meetings/new">+ 새 회의 녹음</a></div>
    <div class="stats">
      <div class="stat"><b>${(counts.transcribing || 0) + (counts.summarizing || 0) + (counts.recording || 0)}</b><span>처리 중</span></div>
      <div class="stat"><b>${counts.draft || 0}</b><span>초안 (발송 전)</span></div>
      <div class="stat"><b>${counts.sent || 0}</b><span>발송 완료</span></div>
      <div class="stat ${counts.error ? 'alert' : ''}"><b>${counts.error || 0}</b><span>오류</span></div></div>
    <form class="card row filters" id="flt">
      <input name="q" value="${esc(f.q)}" placeholder="회의명·내용 검색" style="flex:2;min-width:160px">
      <select name="status" style="flex:1;min-width:110px"><option value="">상태 전체</option>
        ${Object.entries(STATUS).map(([k, v]) => `<option value="${k}" ${f.status === k ? 'selected' : ''}>${v}</option>`).join('')}</select>
      ${me.role === 'admin' ? `<select name="host" style="flex:1;min-width:110px"><option value="">주관자 전체</option>
        ${hosts.map((h) => `<option value="${h.id}" ${f.host === h.id ? 'selected' : ''}>${esc(h.name)}</option>`).join('')}</select>` : ''}
      <input type="date" name="from" value="${esc(f.from)}" style="flex:1;min-width:130px">
      <input type="date" name="to" value="${esc(f.to)}" style="flex:1;min-width:130px">
      <button class="btn">검색</button></form>
    <div class="card list-card"><table class="list">
      <thead><tr><th>일시</th><th>회의명</th><th class="hide-m">주관자</th><th>상태</th></tr></thead><tbody>
      ${meetings.map((m) => `<tr><td class="small nowrap">${fmtDate(m.held_at)}</td>
        <td><a href="#/meetings/${m.id}">${esc(m.title)}</a>${m.stage ? ` <span class="muted small">· ${esc(m.stage)}</span>` : ''}</td>
        <td class="hide-m">${esc(byId[m.host_id]?.name || '')}</td><td>${badge(m.status)}</td></tr>`).join('')
        || '<tr><td colspan="4" class="empty">회의가 없습니다. ‘+ 새 회의 녹음’으로 시작하세요.</td></tr>'}
      </tbody></table></div>`);
  on('#flt', 'submit', (e) => {
    e.preventDefault();
    sessionStorage.setItem('mm_filter', JSON.stringify(formData(e.target)));
    route();
  });
}

// ───────────────────────────────────────── 회의 만들기·수정
async function pageMeetingForm(id) {
  const s = await sb();
  const meeting = id ? await getMeeting(id) : null;
  const { rows: members } = await membersMap();
  const active = members.filter((m) => m.active);
  const hosts = active.filter((m) => ['admin', 'host'].includes(m.role));
  const tpls = must(await s.from('templates').select('*').order('is_default', { ascending: false }));
  const atts = id ? must(await s.from('attendees').select('*').eq('meeting_id', id)) : [];
  const selected = new Set(atts.map((a) => a.member_id).filter(Boolean));
  const external = atts.filter((a) => !a.member_id).map((a) => `${a.name} <${a.email}>`).join('\n');
  const sendMode = meeting ? meeting.send_mode : (settings.default_send_mode || 'approve');
  let dept = null;
  const checks = active.map((m) => {
    const head = m.dept !== dept ? `<div class="dept">${esc(m.dept || '부서 없음')}</div>` : '';
    dept = m.dept;
    return `${head}<label class="inline" data-k="${esc(`${m.name} ${m.dept} ${m.email}`)}"><input type="checkbox" name="member_ids" value="${m.id}" ${selected.has(m.id) ? 'checked' : ''}> ${esc(m.name)} <span class="muted small">${esc(m.title)}</span></label>`;
  }).join('');
  view(`<h1>${meeting ? '회의 정보 수정' : '새 회의'}</h1>
    <p class="sub">회의 정보와 참석자를 정하면 다음 화면에서 바로 녹음할 수 있습니다.</p>
    <form class="card" id="f">
      <div class="form-grid">
        <div><label>회의명</label><input name="title" required value="${esc(meeting?.title)}" placeholder="예: 주간 팀장 회의"></div>
        <div><label>일시</label><input type="datetime-local" name="held_at" value="${toLocalInput(meeting?.held_at || new Date())}"></div>
        <div><label>장소</label><input name="place" value="${esc(meeting?.place)}" placeholder="예: 3층 대회의실"></div>
        <div><label>회의록 양식</label><select name="template_id">
          ${tpls.map((t) => `<option value="${t.id}" ${meeting?.template_id === t.id ? 'selected' : ''}>${esc(t.name)}${t.is_default ? ' (기본)' : ''}</option>`).join('')}</select></div>
        ${me.role === 'admin' ? `<div><label>주관자</label><select name="host_id">
          ${hosts.map((h) => `<option value="${h.id}" ${(meeting ? meeting.host_id : me.id) === h.id ? 'selected' : ''}>${esc(h.name)}</option>`).join('')}</select></div>` : ''}
      </div>
      <label>참석자 <span class="muted small">(주관자는 자동 포함)</span></label>
      <input id="mfilter" placeholder="이름·부서로 찾기" style="margin-bottom:6px">
      <div class="checks" id="mlist">${checks || '<p class="muted small">등록된 담당자가 없습니다. 아래에 직접 입력하세요.</p>'}</div>
      <label>외부 참석자 <span class="muted small">(한 줄에 한 명: 홍길동 &lt;hong@example.com&gt;)</span></label>
      <textarea name="external" rows="2">${esc(external)}</textarea>
      <label>발송 방식</label>
      <label class="inline"><input type="radio" name="send_mode" value="approve" ${sendMode !== 'auto' ? 'checked' : ''}> 확인 후 발송</label>
      <label class="inline"><input type="radio" name="send_mode" value="auto" ${sendMode === 'auto' ? 'checked' : ''}> 완성되면 자동 발송</label>
      <p class="row" style="margin-top:20px"><button class="btn primary">${meeting ? '저장' : '회의 만들기'}</button>
        <a class="btn" href="${meeting ? `#/meetings/${meeting.id}` : '#/'}">취소</a></p>
    </form>`);
  on('#mfilter', 'input', (e) => {
    const q = e.target.value.trim();
    $app.querySelectorAll('#mlist label[data-k]').forEach((l) => { l.style.display = !q || l.dataset.k.includes(q) ? '' : 'none'; });
  });
  on('#f', 'submit', async (e) => {
    e.preventDefault();
    const f = formData(e.target);
    const hostId = me.role === 'admin' ? (f.host_id || me.id) : (meeting?.host_id || me.id);
    const row = {
      title: f.title.trim(), held_at: f.held_at ? new Date(f.held_at).toISOString() : new Date().toISOString(),
      place: (f.place || '').trim(), host_id: hostId, template_id: Number(f.template_id) || null,
      send_mode: f.send_mode === 'auto' ? 'auto' : 'approve',
    };
    let mid = meeting?.id;
    if (mid) must(await s.from('meetings').update(row).eq('id', mid));
    else {
      mid = must(await s.from('meetings').insert({ ...row, created_by: me.id }).select().single()).id;
      await audit(me.id, '회의 생성', `meeting:${mid}`);
    }
    // 참석자 다시 저장
    const ids = new Set([].concat(f.member_ids || []));
    ids.add(hostId);
    const byId = Object.fromEntries(members.map((m) => [m.id, m]));
    const list = [];
    const seen = new Set();
    for (const id2 of ids) {
      const m = byId[id2];
      if (m && !seen.has(m.email.toLowerCase())) { seen.add(m.email.toLowerCase()); list.push({ meeting_id: mid, member_id: m.id, name: m.name, email: m.email }); }
    }
    for (const x of parseExternal(f.external)) {
      if (!seen.has(x.email.toLowerCase())) { seen.add(x.email.toLowerCase()); list.push({ meeting_id: mid, member_id: null, ...x }); }
    }
    must(await s.from('attendees').delete().eq('meeting_id', mid));
    if (list.length) must(await s.from('attendees').insert(list));
    flash(meeting ? '회의 정보를 저장했습니다.' : '회의를 만들었습니다. 녹음을 시작하세요.');
    location.hash = meeting ? `#/meetings/${mid}` : `#/meetings/${mid}/record`;
  });
}

// ───────────────────────────────────────── 진행 표시 (이 기기 처리)
function progressUI(box) {
  const steps = { stt: '① 받아쓰기', llm: '② 회의록 정리', mail: '③ 메일 발송' };
  let cur = '';
  box.innerHTML = `<h2>이 기기에서 처리하는 중</h2>
    <div class="steps">${Object.entries(steps).map(([k, v]) => `<span data-s="${k}">${v}</span>`).join('')}</div>
    <p id="pg-step" class="small"></p><div class="progress"><i id="pg-bar"></i></div><p id="pg-msg" class="small muted"></p>
    <p class="help">화면을 켜 둔 채 이 화면에 머물러 주세요. 다른 앱으로 넘어가거나 화면이 꺼지면 처리가 멈춥니다.
    멈췄다면 회의 화면에서 이어서 처리할 수 있습니다.</p>`;
  box.hidden = false;
  return {
    step(k, text) {
      if (k !== cur) {
        cur = k;
        const order = Object.keys(steps);
        box.querySelectorAll('.steps span').forEach((el) => {
          const i = order.indexOf(el.dataset.s), j = order.indexOf(k);
          el.className = i < j ? 'done' : i === j ? 'on' : '';
        });
      }
      box.querySelector('#pg-step').textContent = text;
      box.querySelector('#pg-bar').style.width = '0';
      box.querySelector('#pg-msg').textContent = '';
    },
    progress(p, text) {
      box.querySelector('#pg-bar').style.width = `${Math.round(Math.min(1, p) * 100)}%`;
      if (text) box.querySelector('#pg-msg').textContent = text;
    },
  };
}

async function runOnDevice(meetingId, task) {
  busy = true;
  await keepAwake(true);
  try {
    await task();
  } catch (e) {
    console.error(e);
    await setStatus(meetingId, 'error', '', `이 기기에서 처리 중 오류: ${e.message}`).catch(() => {});
    throw e;
  } finally {
    busy = false;
    keepAwake(false);
  }
}

// ───────────────────────────────────────── 녹음하기
async function pageRecord(id) {
  const meeting = await getMeeting(id);
  const s = await sb();
  const atts = must(await s.from('attendees').select('*').eq('meeting_id', id));
  const canLive = window.isSecureContext && navigator.mediaDevices && window.MediaRecorder && window.AudioWorkletNode;
  const gpu = await gpuInfo();
  const sttKey = pickSttModel(settings.stt_model);
  view(`<div class="rec-wrap">
    <p class="small"><a href="#/meetings/${id}">← 회의로 돌아가기</a></p>
    <h1>${esc(meeting.title)}</h1>
    <p class="sub">${fmtDate(meeting.held_at)} · 참석 ${atts.length}명</p>
    <div class="card"><label class="inline strong"><input type="checkbox" id="consent"> 참석자 전원에게 녹음 사실을 알렸습니다</label>
      <p class="help">녹음에는 참석자의 음성이 담깁니다. 녹음 전에 반드시 알려 주세요.</p></div>

    <div class="card" id="liveCard">
      <h2>녹음하면서 받아쓰기</h2>
      ${canLive ? `
      <div class="rec-time" id="time">00:00</div>
      <div class="rec-level"><i id="level"></i></div>
      <div id="recState" class="muted small center">시작을 누르면 녹음과 받아쓰기가 함께 진행됩니다.</div>
      <div id="modelState" class="help center"></div>
      <button class="btn primary big" id="btnStart">● 녹음 시작</button>
      <div class="rec-btns" id="recBtns" hidden><button class="btn big" id="btnPause">일시정지</button><button class="btn primary big" id="btnStop">종료</button></div>
      <div class="live" id="live" hidden></div>
      <p class="help">음성 인식 모델: ${esc(sttKey)} (${gpu.webgpu ? 'GPU 사용' : 'GPU 미지원 — 느릴 수 있음'}). 녹음 중에는 화면을 켜 두세요.</p>`
      : '<div class="notice">이 브라우저에서는 바로 녹음할 수 없습니다. 휴대폰 녹음 앱으로 녹음한 뒤 아래에서 파일을 올려 주세요.</div>'}
    </div>

    <div class="divider">또는</div>
    <form class="card" id="fileForm"><h2>녹음 파일 올리기</h2>
      <input type="file" id="fileInput" accept="audio/*,.m4a,.mp3,.wav,.webm,.ogg,.aac,.mp4,.flac">
      <p class="help">이 기기에서 받아쓰기와 정리를 합니다. ${isMobile() ? '휴대폰에서는 30분 넘는 파일이 오래 걸리거나 멈출 수 있어 PC를 권장합니다.' : '1시간 녹음은 PC 성능에 따라 수십 분 걸릴 수 있습니다.'}</p>
      <button class="btn big">파일 올리고 처리 시작</button></form>

    <div class="card" id="pg" hidden></div>
  </div>`);

  const needConsent = () => {
    if ($app.querySelector('#consent').checked) return false;
    alert('참석자에게 녹음을 알렸는지 먼저 체크해 주세요.');
    return true;
  };
  const markConsent = async () => must(await s.from('meetings').update({ consent_at: new Date().toISOString() }).eq('id', id));

  // 파일 올리기
  on('#fileForm', 'submit', async (e) => {
    e.preventDefault();
    if (needConsent()) return;
    const file = $app.querySelector('#fileInput').files[0];
    if (!file) { alert('파일을 선택하세요.'); return; }
    const ui = progressUI($app.querySelector('#pg'));
    $app.querySelector('#liveCard').hidden = true;
    e.target.hidden = true;
    await runOnDevice(id, async () => {
      await markConsent();
      await setStatus(id, 'transcribing', '받아쓰는 중');
      ui.step('stt', '녹음 파일 저장 중');
      const note = await storeRecording(id, file, file.name, settings.retention_days);
      await audit(me.id, '녹음 업로드', `meeting:${id} ${file.size} bytes`);
      await transcribeFile(id, file, settings, ui);
      await summarizeMeeting(id, settings, me.id, ui);
      if (note) await s.from('meetings').update({ error: note }).eq('id', id);
    });
    flash('회의록 초안을 만들었습니다. 확인 후 참석자에게 보내세요.');
    location.hash = `#/meetings/${id}`;
  });

  if (!canLive) return;

  // 실시간 녹음 + 받아쓰기
  const $live = $app.querySelector('#live');
  const segments = [];
  const queue = [];
  let working = false;
  let rec = null;
  let engine = '';
  let timer = null;
  let sttReady = false;
  let failed = '';

  const renderLive = () => {
    $live.hidden = false;
    $live.innerHTML = cleanSegments(segments).slice(-12).map((x) => `<p><span class="t">${fmtTime(x.start)}</span>${esc(x.text)}</p>`).join('')
      + (queue.length || working ? `<p class="muted small">받아쓰는 중… (대기 ${queue.length}구간)</p>` : '');
    $live.scrollTop = $live.scrollHeight;
  };
  const pump = async () => {
    if (working || !sttReady) return;
    working = true;
    while (queue.length) {
      const c = queue.shift();
      renderLive();
      try {
        if (!isSilent(c.data)) segments.push(...await stt.transcribe(c.data, c.offset));
        await saveTranscript(id, cleanSegments(segments), engine, false);
      } catch (err) {
        failed = err.message;
        console.error(err);
      }
      renderLive();
    }
    working = false;
  };

  on('#btnStart', 'click', async () => {
    if (needConsent()) return;
    const $model = $app.querySelector('#modelState');
    busy = true;
    await keepAwake(true);
    rec = new LiveRecorder({
      onChunk: (c) => { queue.push(c); pump(); },
      onLevel: (v) => { $app.querySelector('#level').style.width = `${Math.round(v * 100)}%`; },
    });
    await rec.start();
    await markConsent();
    await setStatus(id, 'recording', '녹음 중');
    $app.querySelector('#btnStart').hidden = true;
    $app.querySelector('#recBtns').hidden = false;
    $app.querySelector('#recState').innerHTML = '<span class="rec-dot"></span>녹음 중';
    timer = setInterval(() => { $app.querySelector('#time').textContent = fmtTime(rec.seconds); }, 500);
    // 모델은 녹음과 동시에 준비 (내려받는 동안 쌓인 구간은 준비되면 처리)
    $model.textContent = '음성 인식 모델 준비 중…';
    loadStt(settings, (p) => { $model.textContent = `음성 인식 모델 내려받는 중 ${Math.round(p * 100)}% (처음 한 번만)`; })
      .then((r) => { engine = r.engine; sttReady = true; $model.textContent = ''; pump(); })
      .catch((err) => { $model.textContent = `받아쓰기 엔진을 준비하지 못했습니다: ${err.message}. 녹음은 계속됩니다.`; failed = err.message; });
  });

  on('#btnPause', 'click', () => {
    if (rec.state === 'recording') {
      rec.pause();
      $app.querySelector('#btnPause').textContent = '계속 녹음';
      $app.querySelector('#recState').textContent = '일시정지됨';
    } else {
      rec.resume();
      $app.querySelector('#btnPause').textContent = '일시정지';
      $app.querySelector('#recState').innerHTML = '<span class="rec-dot"></span>녹음 중';
    }
  });

  on('#btnStop', 'click', async () => {
    if (!confirm('녹음을 끝내고 회의록 만들기를 시작할까요?')) return;
    clearInterval(timer);
    $app.querySelector('#recBtns').hidden = true;
    $app.querySelector('#recState').textContent = `녹음 완료 · ${fmtTime(rec.seconds)}`;
    const blob = await rec.stop();
    const ui = progressUI($app.querySelector('#pg'));
    await runOnDevice(id, async () => {
      ui.step('stt', '녹음 파일 저장 중');
      const name = `녹음_${fmtDate(new Date()).replace(/[: ]/g, '')}.${blob.type.includes('mp4') ? 'm4a' : 'webm'}`;
      const note = await storeRecording(id, blob, name, settings.retention_days);
      await audit(me.id, '녹음 저장', `meeting:${id} ${blob.size} bytes`);
      if (!sttReady && !failed) {
        ui.step('stt', '음성 인식 모델 준비 기다리는 중');
        while (!sttReady && !failed) await new Promise((r) => setTimeout(r, 500));
      }
      if (failed && !segments.length) {
        // 실시간 받아쓰기가 안 됐으면 저장한 파일로 처음부터 받아쓰기
        await transcribeFile(id, new File([blob], name, { type: blob.type }), settings, ui);
      } else {
        ui.step('stt', '남은 구간 받아쓰는 중');
        const total = queue.length || 1;
        while (queue.length || working) {
          ui.progress(1 - queue.length / total, `남은 구간 ${queue.length}개`);
          await new Promise((r) => setTimeout(r, 500));
        }
        await saveTranscript(id, cleanSegments(segments), engine, true);
      }
      await summarizeMeeting(id, settings, me.id, ui);
      if (note) await s.from('meetings').update({ error: note }).eq('id', id);
    });
    flash('회의록 초안을 만들었습니다. 확인 후 참석자에게 보내세요.');
    location.hash = `#/meetings/${id}`;
  });
}

// ───────────────────────────────────────── 회의 상세
async function pageMeeting(id) {
  const s = await sb();
  const meeting = await getMeeting(id);
  const [atts, minutes, tr, recs, mailLog, history, { byId }] = await Promise.all([
    s.from('attendees').select('*').eq('meeting_id', id).order('id').then(must),
    s.from('minutes').select('*').eq('meeting_id', id).maybeSingle().then(must),
    s.from('transcripts').select('*').eq('meeting_id', id).maybeSingle().then(must),
    s.from('recordings').select('*').eq('meeting_id', id).eq('deleted', false).order('id', { ascending: false }).then(must),
    s.from('mail_log').select('*').eq('meeting_id', id).order('id', { ascending: false }).limit(100).then(must),
    s.from('minutes_history').select('version,edited_at').eq('meeting_id', id).order('version', { ascending: false }).then(must),
    membersMap(),
  ]);
  const rec = recs[0];
  const tpl = meeting.template_id ? must(await s.from('templates').select('name').eq('id', meeting.template_id).maybeSingle()) : null;
  const content = minutes?.content;
  const segments = tr?.segments || [];
  const external = atts.filter((a) => !a.member_id);
  const inProgress = ['recording', 'transcribing', 'summarizing'].includes(meeting.status);
  let audioUrl = '';
  if (rec?.storage_path) {
    const r = await s.storage.from('recordings').createSignedUrl(rec.storage_path, 3600);
    audioUrl = r.data?.signedUrl || '';
  }
  const canStt = !!rec?.storage_path && !(tr?.complete);
  const canLlm = segments.length > 0;

  view(`<div class="row spread">
      <div><p class="small"><a href="#/">← 회의록 목록</a></p>
        <h1>${esc(meeting.title)} ${badge(meeting.status)}</h1></div>
      <div class="row">
        <a class="btn ${meeting.status === 'scheduled' ? 'primary' : ''}" href="#/meetings/${id}/record">${meeting.status === 'scheduled' ? '녹음하기' : '다시 녹음·파일 올리기'}</a>
        <a class="btn" href="#/meetings/${id}/edit">회의 정보 수정</a>
        ${me.role === 'admin' ? '<button class="btn danger" id="del">삭제</button>' : ''}
      </div></div>
    <p class="sub">${fmtDate(meeting.held_at)}${meeting.place ? ` · ${esc(meeting.place)}` : ''} · 주관 ${esc(byId[meeting.host_id]?.name || '')}
      · 양식 ${esc(tpl?.name || '기본')} · ${meeting.send_mode === 'auto' ? '자동 발송' : '확인 후 발송'}</p>
    ${meeting.error ? `<div class="${meeting.status === 'error' ? 'flash err' : 'notice'}">${esc(meeting.error)}</div>` : ''}

    ${meeting.status === 'scheduled' ? `<div class="card"><h2>아직 녹음이 없습니다</h2>
      <p class="muted">휴대폰으로 이 화면을 열고 ‘녹음하기’를 누르세요. 녹음하면서 받아쓰기가 진행되고, 끝나면 회의록이 자동으로 정리됩니다.</p>
      <p class="small muted">참석자 (${atts.length}명): ${esc(atts.map((a) => a.name).join(', ') || '없음')}</p>
      <a class="btn primary" href="#/meetings/${id}/record">녹음하기</a></div>` : ''}

    ${(inProgress || meeting.status === 'error' || (canLlm && !content)) ? `<div class="card" id="resume">
      <h2>${inProgress ? '처리가 진행 중이거나 중간에 멈췄습니다' : '이어서 처리하기'}</h2>
      <p class="muted small">처리는 녹음한 기기의 브라우저에서 진행됩니다. 그 기기에서 진행 중이 아니라면 아래 버튼으로 이 기기에서 이어서 처리할 수 있습니다.</p>
      <div class="row">
        ${canStt ? '<button class="btn" id="doStt">저장된 녹음으로 받아쓰기부터</button>' : ''}
        ${canLlm ? '<button class="btn primary" id="doLlm">받아쓰기 원문으로 회의록 정리</button>' : ''}
        ${!canStt && !canLlm ? '<span class="muted small">이어서 처리할 녹음이나 원문이 없습니다. 다시 녹음하거나 파일을 올려 주세요.</span>' : ''}
      </div></div>` : ''}
    <div class="card" id="pg" hidden></div>

    ${content ? `<div class="grid2"><div>
      <form class="card" id="minForm">
        <div class="row spread"><h2 style="margin:0">회의록 <span class="muted small">v${minutes.version} · ${fmtDate(minutes.updated_at)} · ${esc(minutes.engine || '')}</span></h2>
          <button type="button" class="btn sm" id="dl">Word 받기</button></div>
        <p class="small muted">참석자: ${esc(atts.map((a) => a.name).join(', '))}</p>
        ${content.sections.map((sec) => `<div class="sec-edit"><label>${esc(sec.name)}</label>
          <input type="hidden" name="sec_name" value="${esc(sec.name)}"><textarea name="sec_text" class="auto">${esc(sec.text)}</textarea></div>`).join('')}
        <label>할 일 <span class="muted small">(담당자 · 할 일 · 기한)</span></label>
        <div id="aiRows">${(content.action_items || []).map(aiRow).join('')}</div>
        <button type="button" class="btn sm" id="addAi">+ 할 일 추가</button>
        <div class="row" style="margin-top:18px"><button class="btn">수정 저장</button>
          ${canLlm ? '<button type="button" class="btn" id="redo">AI로 다시 정리 (이 기기)</button>' : ''}</div>
      </form>
      <div class="card"><h2>참석자에게 보내기</h2>
        <p class="small muted">받는 사람: ${esc(atts.map((a) => `${a.name} <${a.email}>`).join(', '))}</p>
        ${external.length ? `<label class="inline"><input type="checkbox" id="extOk"> 외부 참석자 포함 확인 (${esc(external.map((a) => a.email).join(', '))})</label><br>` : ''}
        <button class="btn primary" id="send">${meeting.status === 'sent' ? '다시 보내기' : '회의록 보내기'}</button>
        <p class="small muted" style="margin-top:12px">공유 링크 (로그인 없이 읽기):
          <a href="/share.html?t=${esc(minutes.share_token)}" target="_blank">${location.origin}/share.html?t=${esc(minutes.share_token.slice(0, 8))}…</a></p>
        ${mailLog.length ? `<h3>발송 이력</h3><table class="list small">${mailLog.map((l) => `<tr><td>${fmtDate(l.sent_at)}</td><td>${esc(l.recipient)}</td>
          <td>${l.result === 'ok' ? '<span class="badge sent">성공</span>' : `<span class="badge error" title="${esc(l.error)}">실패</span>`}</td></tr>`).join('')}</table>` : ''}
        ${history.length ? `<h3>이전 버전</h3><p class="small muted">${history.map((h) => `v${h.version} (${fmtDate(h.edited_at)})`).join(', ')}</p>` : ''}
      </div></div>` : '<div>'}

    <div>${segments.length || audioUrl ? `<div class="card"><h2>받아쓰기 원문 ${tr && !tr.complete ? '<span class="badge processing">일부</span>' : ''}</h2>
      ${audioUrl ? `<audio id="player" controls preload="metadata" src="${esc(audioUrl)}"></audio>` : rec ? '<p class="small muted">녹음 원본은 저장되지 않았거나 보관 기간이 지나 삭제되었습니다.</p>' : ''}
      <p class="small muted">${esc(tr?.engine || '')} · 문장을 누르면 그 위치부터 재생됩니다.</p>
      <div class="transcript">${segments.map((x) => `<div class="seg" data-t="${x.start}"><span class="t">${fmtTime(x.start)}</span><span>${esc(x.text)}</span></div>`).join('')}</div>
    </div>` : ''}</div>${content ? '</div>' : '</div>'}`);

  // 자동 높이 텍스트 상자
  $app.querySelectorAll('textarea.auto').forEach((t) => {
    const fit = () => { t.style.height = 'auto'; t.style.height = `${Math.max(90, t.scrollHeight + 4)}px`; };
    t.addEventListener('input', fit);
    fit();
  });
  const player = $app.querySelector('#player');
  $app.querySelectorAll('.seg').forEach((el) => {
    el.onclick = () => { if (player) { player.currentTime = Number(el.dataset.t); player.play(); } };
  });
  on('#addAi', 'click', () => { $app.querySelector('#aiRows').insertAdjacentHTML('beforeend', aiRow({})); });

  on('#del', 'click', async () => {
    if (!confirm('회의, 녹음, 회의록을 모두 삭제합니다. 되돌릴 수 없습니다. 계속할까요?')) return;
    for (const r of recs) if (r.storage_path) await s.storage.from('recordings').remove([r.storage_path]);
    must(await s.from('meetings').delete().eq('id', id));
    await audit(me.id, '회의 삭제', `meeting:${id} ${meeting.title}`);
    flash('회의를 삭제했습니다.');
    location.hash = '#/';
  });

  on('#minForm', 'submit', async (e) => {
    e.preventDefault();
    const f = e.target;
    const names = [...f.querySelectorAll('[name=sec_name]')].map((x) => x.value);
    const texts = [...f.querySelectorAll('[name=sec_text]')].map((x) => x.value.trim());
    const rows = [...f.querySelectorAll('.ai-row')].map((r) => {
      const [o, t, d] = r.querySelectorAll('input');
      return { owner: o.value.trim(), task: t.value.trim(), due: d.value.trim() };
    }).filter((x) => x.task);
    const { saveMinutes } = await import('./pipeline.js');
    await saveMinutes(id, { sections: names.map((n, i) => ({ name: n, text: texts[i] })), action_items: rows }, minutes.engine, me.id);
    await audit(me.id, '회의록 수정', `meeting:${id}`);
    flash('회의록을 저장했습니다. 이미 보낸 회의록이면 ‘다시 보내기’로 참석자에게 알려 주세요.');
    route();
  });

  on('#dl', 'click', async () => {
    const r = await api(`/api/docx?meeting=${id}`, { raw: true });
    const name = decodeURIComponent((r.headers.get('content-disposition') || '').match(/filename\*=UTF-8''([^;]+)/)?.[1] || '회의록.docx');
    download(await r.blob(), name);
  });

  on('#send', 'click', async () => {
    const extOk = $app.querySelector('#extOk');
    if (extOk && !extOk.checked) { alert('외부 참석자에게도 보냅니다. ‘외부 참석자 포함 확인’에 체크해 주세요.'); return; }
    if (!confirm(`참석자 ${atts.length}명에게 회의록을 보낼까요?`)) return;
    const btn = $app.querySelector('#send');
    btn.disabled = true;
    btn.textContent = '보내는 중…';
    try {
      const r = await api('/api/send', { method: 'POST', body: { meeting_id: Number(id), confirm_external: true } });
      flash(`참석자 ${r.ok}명에게 보냈습니다.${r.fail ? ` ${r.fail}명은 실패했습니다.` : ''}`, r.fail ? 'err' : 'ok');
      route();
    } finally {
      btn.disabled = false;
    }
  });

  const doLlm = async () => {
    const ui = progressUI($app.querySelector('#pg'));
    await runOnDevice(id, () => summarizeMeeting(id, settings, me.id, ui));
    flash('회의록을 다시 정리했습니다. 이전 내용은 이전 버전으로 보관됩니다.');
    route();
  };
  on('#doLlm', 'click', doLlm);
  on('#redo', 'click', async () => {
    if (confirm('받아쓰기 원문으로 이 기기에서 회의록을 다시 만듭니다. 직접 고친 내용은 이전 버전으로 보관됩니다. 계속할까요?')) await doLlm();
  });
  on('#doStt', 'click', async () => {
    const ui = progressUI($app.querySelector('#pg'));
    await runOnDevice(id, async () => {
      await setStatus(id, 'transcribing', '받아쓰는 중');
      ui.step('stt', '저장된 녹음 내려받는 중');
      const dl = must(await s.storage.from('recordings').download(rec.storage_path));
      await transcribeFile(id, new File([dl], rec.original_name || 'audio.webm', { type: dl.type }), settings, ui);
      await summarizeMeeting(id, settings, me.id, ui);
    });
    flash('회의록 초안을 만들었습니다.');
    route();
  });
}

function aiRow(it) {
  return `<div class="ai-row"><input value="${esc(it.owner)}" placeholder="담당자"><input value="${esc(it.task)}" placeholder="할 일"><input value="${esc(it.due)}" placeholder="기한"><button type="button" class="btn sm ai-del">✕</button></div>`;
}

// ───────────────────────────────────────── 양식
async function pageTemplates() {
  if (me.role !== 'admin') { location.hash = '#/'; return; }
  const s = await sb();
  const tpls = must(await s.from('templates').select('*').order('is_default', { ascending: false }).order('name'));
  view(`<div class="row spread head"><div><h1>회의록 양식</h1>
      <p class="sub">AI가 이 항목과 작성 지침에 맞춰 정리합니다. ‘할 일’ 표는 모든 양식에 자동으로 붙습니다.</p></div>
      <a class="btn primary" href="#/admin/templates/new">+ 새 양식</a></div>
    ${tpls.map((t) => `<div class="card"><div class="row spread">
      <h2 style="margin:0">${esc(t.name)} ${t.is_default ? '<span class="badge draft">기본 양식</span>' : ''}</h2>
      <div class="row"><a class="btn sm" href="#/admin/templates/${t.id}">수정</a><button class="btn sm danger" data-del="${t.id}">삭제</button></div></div>
      <ol class="small">${t.sections.map((x) => `<li><b>${esc(x.name)}</b> <span class="muted">— ${esc(x.guide)}</span></li>`).join('')}</ol></div>`).join('')}`);
  $app.querySelectorAll('[data-del]').forEach((b) => on(b, 'click', async () => {
    if (tpls.length <= 1) throw new Error('양식은 하나 이상 있어야 합니다.');
    if (!confirm('이 양식을 삭제할까요? 이 양식을 쓰던 회의는 기본 양식을 씁니다.')) return;
    must(await s.from('templates').delete().eq('id', b.dataset.del));
    if (!must(await s.from('templates').select('id').eq('is_default', true)).length) {
      const first = must(await s.from('templates').select('id').order('id').limit(1))[0];
      if (first) must(await s.from('templates').update({ is_default: true }).eq('id', first.id));
    }
    flash('양식을 삭제했습니다.');
    route();
  }));
}

async function pageTemplateForm(tid) {
  if (me.role !== 'admin') { location.hash = '#/'; return; }
  const s = await sb();
  const tpl = tid === 'new' ? null : must(await s.from('templates').select('*').eq('id', tid).single());
  const sections = tpl?.sections || [{ name: '안건', guide: '' }, { name: '논의 내용', guide: '' }, { name: '결정 사항', guide: '' }];
  const secBox = (x) => `<div class="card sec"><div class="row nowrap"><input name="name" value="${esc(x.name)}" placeholder="항목 이름" class="strong">
    <button type="button" class="btn sm up">↑</button><button type="button" class="btn sm down">↓</button><button type="button" class="btn sm danger rm">✕</button></div>
    <textarea name="guide" rows="2" placeholder="작성 지침 (예: 확정된 내용만 번호 목록으로)">${esc(x.guide)}</textarea></div>`;
  view(`<h1>${tpl ? '양식 수정' : '새 양식'}</h1>
    <p class="sub">항목 이름은 회의록의 제목이 되고, 작성 지침은 AI에게 그 항목을 어떻게 쓸지 알려 줍니다.</p>
    <form class="card" id="f"><label>양식 이름</label><input name="tpl_name" required value="${esc(tpl?.name)}">
      <label class="inline"><input type="checkbox" name="is_default" ${tpl?.is_default ? 'checked' : ''}> 기본 양식으로 사용</label>
      <label>항목</label><div id="secs">${sections.map(secBox).join('')}</div>
      <button type="button" class="btn sm" id="add">+ 항목 추가</button>
      <p class="row" style="margin-top:20px"><button class="btn primary">저장</button><a class="btn" href="#/admin/templates">취소</a></p></form>`);
  const secs = $app.querySelector('#secs');
  secs.addEventListener('click', (e) => {
    const box = e.target.closest('.sec');
    if (!box) return;
    if (e.target.classList.contains('up') && box.previousElementSibling) secs.insertBefore(box, box.previousElementSibling);
    if (e.target.classList.contains('down') && box.nextElementSibling) secs.insertBefore(box.nextElementSibling, box);
    if (e.target.classList.contains('rm') && secs.children.length > 1) box.remove();
  });
  on('#add', 'click', () => secs.insertAdjacentHTML('beforeend', secBox({ name: '', guide: '' })));
  on('#f', 'submit', async (e) => {
    e.preventDefault();
    const names = [...secs.querySelectorAll('[name=name]')].map((x) => x.value.trim());
    const guides = [...secs.querySelectorAll('[name=guide]')].map((x) => x.value.trim());
    const list = names.map((n, i) => ({ name: n, guide: guides[i] })).filter((x) => x.name);
    if (!list.length) throw new Error('항목을 하나 이상 입력하세요.');
    const f = formData(e.target);
    const row = { name: f.tpl_name.trim(), sections: list };
    if (f.is_default) {
      must(await s.from('templates').update({ is_default: false }).eq('is_default', true));
      row.is_default = true;
    }
    if (tpl) must(await s.from('templates').update(row).eq('id', tpl.id));
    else must(await s.from('templates').insert(row));
    flash('양식을 저장했습니다.');
    location.hash = '#/admin/templates';
  });
}

// ───────────────────────────────────────── 담당자
async function pageMembers() {
  if (me.role !== 'admin') { location.hash = '#/'; return; }
  const { rows } = await membersMap();
  const editId = sessionStorage.getItem('mm_edit_member');
  sessionStorage.removeItem('mm_edit_member');
  const edit = rows.find((m) => m.id === editId);
  rows.sort((a, b) => (b.active - a.active) || (a.dept || '').localeCompare(b.dept || '') || a.name.localeCompare(b.name));
  view(`<h1>담당자</h1><p class="sub">회의 참석자로 고를 사람과 메일 주소입니다. 회의 주관자는 로그인해서 녹음할 수 있고, 관리자는 모든 기능을 씁니다.</p>
    <div class="grid2"><div class="card list-card">
      <input id="mq" placeholder="이름·이메일·부서 검색" style="margin:10px 0">
      <table class="list"><thead><tr><th>이름</th><th class="hide-m">부서·직책</th><th>이메일</th><th>권한</th><th></th></tr></thead><tbody>
      ${rows.map((m) => `<tr data-k="${esc(`${m.name} ${m.email} ${m.dept}`)}" style="${m.active ? '' : 'opacity:.45'}">
        <td><a href="#" data-edit="${m.id}">${esc(m.name)}</a></td><td class="hide-m small">${esc(m.dept)} ${esc(m.title)}</td>
        <td class="small">${esc(m.email)}</td><td class="small">${ROLE[m.role]}</td>
        <td><button class="btn sm" data-toggle="${m.id}">${m.active ? '비활성' : '복구'}</button></td></tr>`).join('') || '<tr><td colspan="5" class="empty">등록된 담당자가 없습니다.</td></tr>'}
      </tbody></table></div>
    <div><form class="card" id="f"><h2>${edit ? `${esc(edit.name)} 수정` : '담당자 추가'}</h2>
      <div class="form-grid">
        <div><label>이름</label><input name="name" required value="${esc(edit?.name)}"></div>
        <div><label>이메일</label><input type="email" name="email" required value="${esc(edit?.email)}"></div>
        <div><label>부서</label><input name="dept" value="${esc(edit?.dept)}"></div>
        <div><label>직책</label><input name="title" value="${esc(edit?.title)}"></div></div>
      <label>권한</label><select name="role">${Object.entries(ROLE).map(([k, v]) => `<option value="${k}" ${(edit ? edit.role : 'member') === k ? 'selected' : ''}>${v}</option>`).join('')}</select>
      <label>비밀번호 <span class="muted small">(관리자·주관자만, 8자 이상${edit ? ', 바꿀 때만 입력' : ''})</span></label>
      <input type="password" name="password" autocomplete="new-password">
      <p class="row" style="margin-top:16px"><button class="btn primary">저장</button>${edit ? '<a class="btn" href="#/admin/members" id="cancel">취소</a>' : ''}</p></form>
    <form class="card" id="imp"><h2>엑셀로 한꺼번에 등록</h2>
      <p class="small muted">첫 줄에 <b>이름, 이메일</b> 열 제목(부서, 직책은 선택)이 있는 .xlsx 또는 .csv 파일. 이미 있는 이메일은 정보만 갱신합니다.</p>
      <input type="file" name="file" accept=".xlsx,.csv" required><p><button class="btn">올리기</button></p></form></div></div>`);
  on('#mq', 'input', (e) => {
    const q = e.target.value.trim();
    $app.querySelectorAll('tr[data-k]').forEach((r) => { r.style.display = !q || r.dataset.k.includes(q) ? '' : 'none'; });
  });
  $app.querySelectorAll('[data-edit]').forEach((a) => on(a, 'click', (e) => {
    e.preventDefault();
    sessionStorage.setItem('mm_edit_member', a.dataset.edit);
    route();
  }));
  $app.querySelectorAll('[data-toggle]').forEach((b) => on(b, 'click', async () => {
    await adminFn('member-toggle', { id: b.dataset.toggle });
    route();
  }));
  on('#f', 'submit', async (e) => {
    e.preventDefault();
    const f = formData(e.target);
    await adminFn('member-save', { ...f, id: edit?.id });
    flash(`${f.name} 님을 저장했습니다.`);
    route();
  });
  on('#imp', 'submit', async (e) => {
    e.preventDefault();
    const file = e.target.file.files[0];
    let rows2;
    if (file.name.toLowerCase().endsWith('.xlsx')) {
      const XLSX = await import('https://cdn.jsdelivr.net/npm/xlsx@0.18.5/+esm');
      const wb = XLSX.read(await file.arrayBuffer());
      rows2 = XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], { header: 1, defval: '' });
    } else {
      const buf = await file.arrayBuffer();
      let text = new TextDecoder('utf-8').decode(buf);
      if (text.includes('�')) text = new TextDecoder('euc-kr').decode(buf);
      rows2 = text.replace(/^﻿/, '').split(/\r?\n/).filter(Boolean).map((l) => l.split(',').map((c) => c.replace(/^"|"$/g, '').trim()));
    }
    const r = await adminFn('member-import', { rows: rows2.map((r3) => r3.map((c) => String(c ?? '').trim())) });
    flash(`추가 ${r.added}명, 갱신 ${r.updated}명, 건너뜀 ${r.skipped}줄`);
    route();
  });
}

// ───────────────────────────────────────── 설정 (관리자) + 이 기기 설정 (모두)
async function pageSettings() {
  const s = await sb();
  const cfg = await getConfig();
  const gpu = await gpuInfo();
  const sttKey = pickSttModel(settings.stt_model);
  const llmKey = pickLlmModel(settings.llm_model);
  const opt = (obj, cur, withAuto = true) => (withAuto ? [['auto', '자동 (휴대폰·PC에 맞게)']] : [])
    .concat(Object.entries(obj).map(([k, v]) => [k, v.label])).map(([k, v]) => `<option value="${k}" ${cur === k ? 'selected' : ''}>${esc(v)}</option>`).join('');
  const admin = me.role === 'admin';
  view(`<h1>${admin ? '설정' : '이 기기 설정'}</h1>
    <div class="grid2"><div>
    ${admin ? `<form class="card" id="f"><h2>기본값</h2>
      <label>조직 이름</label><input name="org_name" value="${esc(settings.org_name)}">
      <label>새 회의 발송 방식</label><select name="default_send_mode">
        <option value="approve" ${settings.default_send_mode !== 'auto' ? 'selected' : ''}>주관자가 확인 후 발송</option>
        <option value="auto" ${settings.default_send_mode === 'auto' ? 'selected' : ''}>완성되면 자동 발송</option></select>
      <label>녹음 원본 보관 기간 (일)</label><input type="number" min="1" name="retention_days" value="${esc(settings.retention_days || 90)}">
      <p class="help">지나면 녹음 파일만 지우고 회의록과 받아쓰기 원문은 남깁니다.</p>
      <label>메일에 회의록 넣는 방식</label><select name="mail_mode">
        <option value="attach" ${settings.mail_mode !== 'link' ? 'selected' : ''}>요약 + Word 파일 첨부</option>
        <option value="link" ${settings.mail_mode === 'link' ? 'selected' : ''}>요약 + 링크만</option></select>
      <h2 style="margin-top:22px">AI 기본 모델 (모든 기기)</h2>
      <label>음성 인식</label><select name="stt_model">${opt(STT_MODELS, settings.stt_model || 'auto')}</select>
      <label>회의록 정리</label><select name="llm_model">${opt(LLM_MODELS, settings.llm_model || 'auto')}</select>
      <label>사내 용어·고유명사</label><textarea name="glossary" rows="3" placeholder="예: 온보딩, OKR, 그로스팀, 김민수">${esc(settings.glossary)}</textarea>
      <p class="help">회의록 정리 때 AI에게 힌트로 줍니다.</p>
      <p><button class="btn primary">설정 저장</button></p></form>
    <div class="card"><h2>메일</h2>
      <p>${cfg.smtp ? '메일 서버가 설정되어 있습니다.' : '<b>메일 서버가 설정되지 않았습니다.</b> Vercel 환경 변수 SMTP_HOST 등을 입력하세요 (README 참고).'}</p>
      <button class="btn sm" id="testMail" ${cfg.smtp ? '' : 'disabled'}>나에게 테스트 메일</button></div>` : ''}
    </div><div>
    <div class="card"><h2>이 기기</h2>
      <table class="kv"><tr><td>기기</td><td>${isMobile() ? '휴대폰·태블릿' : 'PC'}</td></tr>
        <tr><td>GPU 가속(WebGPU)</td><td>${gpu.webgpu ? '사용 가능' : '<b>지원 안 함</b> — 받아쓰기는 느리게 되고, AI 정리는 안 됩니다'}</td></tr>
        <tr><td>지금 쓰는 음성 인식</td><td>${esc(sttKey)}</td></tr><tr><td>지금 쓰는 회의록 정리</td><td>${esc(llmKey)}</td></tr></table>
      <label>이 기기에서만 음성 인식 모델 바꾸기</label><select id="devStt"><option value="">관리자 기본값 따르기</option>${opt(STT_MODELS, localStorage.getItem('mm_stt_model') || '', false)}</select>
      <label>이 기기에서만 정리 모델 바꾸기</label><select id="devLlm"><option value="">관리자 기본값 따르기</option>${opt(LLM_MODELS, localStorage.getItem('mm_llm_model') || '', false)}</select>
      <p class="help">처음 쓸 때 모델을 내려받습니다 (수백 MB~수 GB). Wi-Fi에서 미리 받아 두면 회의 때 바로 시작됩니다.</p>
      <div class="row"><button class="btn sm" id="preStt">음성 인식 모델 미리 받기</button><button class="btn sm" id="preLlm" ${gpu.webgpu ? '' : 'disabled'}>정리 모델 미리 받기</button></div>
      <div class="progress" style="margin-top:10px"><i id="preBar"></i></div><p class="small muted" id="preMsg"></p></div>
    </div></div>`);
  on('#f', 'submit', async (e) => {
    e.preventDefault();
    const f = formData(e.target);
    const rows = Object.entries(f).map(([key, value]) => ({ key, value: String(value) }));
    must(await s.from('settings').upsert(rows, { onConflict: 'key' }));
    settings = { ...settings, ...f };
    await audit(me.id, '설정 변경');
    flash('설정을 저장했습니다.');
    route();
  });
  on('#testMail', 'click', async () => {
    await api('/api/send', { method: 'POST', body: { test: true } });
    alert(`${me.email} 로 테스트 메일을 보냈습니다.`);
  });
  on('#devStt', 'change', (e) => { e.target.value ? localStorage.setItem('mm_stt_model', e.target.value) : localStorage.removeItem('mm_stt_model'); route(); });
  on('#devLlm', 'change', (e) => { e.target.value ? localStorage.setItem('mm_llm_model', e.target.value) : localStorage.removeItem('mm_llm_model'); route(); });
  const bar = (p, msg) => { $app.querySelector('#preBar').style.width = `${Math.round(p * 100)}%`; $app.querySelector('#preMsg').textContent = msg; };
  on('#preStt', 'click', async () => {
    bar(0, '음성 인식 모델 내려받는 중…');
    const r = await stt.load(sttKey, (p) => bar(p, `음성 인식 모델 내려받는 중 ${Math.round(p * 100)}%`));
    bar(1, `준비 완료 (${r.device === 'webgpu' ? 'GPU' : 'CPU'})`);
  });
  on('#preLlm', 'click', async () => {
    if (!(await llmSupported())) throw new Error('이 기기는 WebGPU를 지원하지 않습니다.');
    bar(0, '정리 모델 내려받는 중…');
    await loadLlm(llmKey, (p) => bar(p, `정리 모델 준비 중 ${Math.round(p * 100)}%`));
    bar(1, '준비 완료');
  });
}

route();
