// 관리 기능 (처음 관리자 만들기, 담당자 계정 관리). Edge Function 안에서 service role 로 실행된다.
// ctx = { admin: service-role 클라이언트, userId: 요청한 사람의 auth user id 또는 null }

export class FnError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

function must({ data, error }) {
  if (error) throw new FnError(500, error.message);
  return data;
}

async function hasAdmin(sb) {
  return must(await sb.from('members').select('id').eq('role', 'admin').eq('active', true).limit(1)).length > 0;
}

async function requireAdmin(sb, userId) {
  if (!userId) throw new FnError(401, '로그인이 필요합니다.');
  const me = must(await sb.from('members').select('*').eq('auth_user_id', userId).eq('active', true).maybeSingle());
  if (!me || me.role !== 'admin') throw new FnError(403, '관리자만 사용할 수 있습니다.');
  return me;
}

async function audit(sb, actorId, action, target = '') {
  await sb.from('audit_log').insert({ actor_id: actorId, action, target });
}

const ROLES = ['admin', 'host', 'member'];

export async function handle(body, { admin: sb, userId }) {
  const action = body.action;

  if (action === 'setup-status') return { needsSetup: !(await hasAdmin(sb)) };

  if (action === 'setup') {
    if (await hasAdmin(sb)) throw new FnError(409, '이미 관리자가 있습니다. 로그인하세요.');
    const name = String(body.name || '').trim();
    const email = String(body.email || '').trim().toLowerCase();
    const password = String(body.password || '');
    if (!name || !email.includes('@') || password.length < 8) throw new FnError(400, '이름, 이메일, 8자 이상 비밀번호를 입력하세요.');
    const { data, error } = await sb.auth.admin.createUser({ email, password, email_confirm: true });
    if (error) throw new FnError(400, `계정을 만들지 못했습니다: ${error.message}`);
    const ex = must(await sb.from('members').select('id').eq('email', email).maybeSingle());
    if (ex) must(await sb.from('members').update({ name, role: 'admin', active: true, auth_user_id: data.user.id }).eq('id', ex.id));
    else must(await sb.from('members').insert({ name, email, role: 'admin', auth_user_id: data.user.id }));
    if (body.org_name) must(await sb.from('settings').upsert({ key: 'org_name', value: String(body.org_name).trim() }, { onConflict: 'key' }));
    return { ok: true };
  }

  const me = await requireAdmin(sb, userId);

  if (action === 'member-toggle') {
    if (body.id === me.id) throw new FnError(400, '자기 자신은 비활성화할 수 없습니다.');
    const m = must(await sb.from('members').select('*').eq('id', body.id).single());
    must(await sb.from('members').update({ active: !m.active }).eq('id', m.id));
    if (m.auth_user_id) await sb.auth.admin.updateUserById(m.auth_user_id, { ban_duration: m.active ? '876000h' : 'none' });
    await audit(sb, me.id, m.active ? '담당자 비활성' : '담당자 복구', m.email);
    return { ok: true };
  }

  if (action === 'member-import') {
    const rows = Array.isArray(body.rows) ? body.rows : [];
    const header = (rows[0] || []).map((h) => String(h).replace(/\s/g, '').toLowerCase());
    const find = (...names) => header.findIndex((h) => names.includes(h));
    const col = { name: find('이름', '성명', 'name'), email: find('이메일', '메일', 'email', 'e-mail'), dept: find('부서', 'dept'), title: find('직책', '직급', 'title') };
    if (col.name < 0 || col.email < 0) throw new FnError(400, "첫 줄에 '이름', '이메일' 열 제목이 있어야 합니다 (부서, 직책은 선택).");
    let added = 0, updated = 0, skipped = 0;
    for (const r of rows.slice(1)) {
      const get = (k) => (col[k] >= 0 ? String(r[col[k]] ?? '').trim() : '');
      const name = get('name'), email = get('email').toLowerCase();
      if (!name || !email.includes('@')) { skipped++; continue; }
      const ex = must(await sb.from('members').select('id').eq('email', email).maybeSingle());
      if (ex) { must(await sb.from('members').update({ name, dept: get('dept'), title: get('title') }).eq('id', ex.id)); updated++; }
      else { must(await sb.from('members').insert({ name, email, dept: get('dept'), title: get('title'), role: 'member' })); added++; }
    }
    await audit(sb, me.id, '담당자 일괄 등록', `추가 ${added}, 갱신 ${updated}`);
    return { added, updated, skipped };
  }

  if (action === 'member-save') {
    const name = String(body.name || '').trim();
    const email = String(body.email || '').trim().toLowerCase();
    const role = ROLES.includes(body.role) ? body.role : 'member';
    const password = String(body.password || '');
    if (!name || !email.includes('@')) throw new FnError(400, '이름과 올바른 이메일을 입력하세요.');
    if (password && password.length < 8) throw new FnError(400, '비밀번호는 8자 이상이어야 합니다.');
    const dup = must(await sb.from('members').select('id').eq('email', email).maybeSingle());
    if (dup && dup.id !== body.id) throw new FnError(400, '이미 등록된 이메일입니다.');
    const current = body.id ? must(await sb.from('members').select('*').eq('id', body.id).single()) : null;
    if (current && current.id === me.id && role !== 'admin') throw new FnError(400, '자기 자신의 관리자 권한은 해제할 수 없습니다.');
    const needsLogin = role === 'admin' || role === 'host';
    let authId = current?.auth_user_id || null;
    if (needsLogin && !authId && !password) throw new FnError(400, '관리자·주관자는 처음에 8자 이상 비밀번호가 필요합니다.');
    if (needsLogin && !authId) {
      const { data, error } = await sb.auth.admin.createUser({ email, password, email_confirm: true });
      if (error) throw new FnError(400, `로그인 계정을 만들지 못했습니다: ${error.message}`);
      authId = data.user.id;
    } else if (authId) {
      const upd = { email };
      if (password) upd.password = password;
      const { error } = await sb.auth.admin.updateUserById(authId, upd);
      if (error) throw new FnError(400, `로그인 계정을 바꾸지 못했습니다: ${error.message}`);
    }
    const row = { name, email, dept: String(body.dept || '').trim(), title: String(body.title || '').trim(), role, auth_user_id: authId };
    if (current) {
      must(await sb.from('members').update(row).eq('id', current.id));
      must(await sb.from('attendees').update({ name, email }).eq('member_id', current.id));
    } else {
      must(await sb.from('members').insert(row));
    }
    await audit(sb, me.id, '담당자 저장', email);
    return { ok: true };
  }

  throw new FnError(400, `알 수 없는 요청: ${action}`);
}
