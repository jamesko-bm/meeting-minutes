// Vercel 서버 함수 공용 코드. 요청한 사람의 로그인 토큰으로 Supabase 에 접속하므로
// 행 단위 보안(RLS)이 그대로 적용되고, 비밀 키(service role)는 필요 없다.
import { createClient } from '@supabase/supabase-js';

export class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

function env() {
  if (!process.env.SUPABASE_URL || !process.env.SUPABASE_ANON_KEY) {
    throw new HttpError(500, '서버 환경 변수 SUPABASE_URL / SUPABASE_ANON_KEY 가 없습니다.');
  }
  return [process.env.SUPABASE_URL, process.env.SUPABASE_ANON_KEY];
}

/** token 이 있으면 그 사람 권한으로, 없으면 익명 권한으로 접속 */
export function client(token) {
  if (globalThis.__mmClient) return globalThis.__mmClient(token); // 테스트용
  const [url, key] = env();
  return createClient(url, key, {
    auth: { persistSession: false, autoRefreshToken: false },
    global: token ? { headers: { Authorization: `Bearer ${token}` } } : {},
  });
}

export function must({ data, error }) {
  if (error) throw new HttpError(500, error.message);
  return data;
}

export function json(res, status, body) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.end(JSON.stringify(body));
}

export function handler(fn) {
  return async (req, res) => {
    try {
      await fn(req, res);
    } catch (e) {
      const status = e.status || 500;
      if (status >= 500) console.error(e);
      json(res, status, { error: e.message || '서버 오류' });
    }
  };
}

export async function readBody(req) {
  if (req.body && typeof req.body === 'object') return req.body;
  if (typeof req.body === 'string') return req.body ? JSON.parse(req.body) : {};
  const chunks = [];
  for await (const c of req) chunks.push(c);
  const text = Buffer.concat(chunks).toString('utf8');
  return text ? JSON.parse(text) : {};
}

export function query(req) {
  return Object.fromEntries(new URL(req.url, 'http://x').searchParams);
}

/** 로그인 토큰 확인 → { me: 담당자 행, sb: 그 사람 권한의 클라이언트 } */
export async function requireStaff(req) {
  const token = (req.headers.authorization || '').replace(/^Bearer\s+/i, '');
  if (!token) throw new HttpError(401, '로그인이 필요합니다.');
  const sb = client(token);
  const { data, error } = await sb.auth.getUser(token);
  if (error || !data?.user) throw new HttpError(401, '로그인이 만료되었습니다. 다시 로그인하세요.');
  const me = must(await sb.from('members').select('*').eq('auth_user_id', data.user.id).eq('active', true).maybeSingle());
  if (!me || !['admin', 'host'].includes(me.role)) throw new HttpError(403, '사용 권한이 없습니다.');
  return { me, sb };
}

/** RLS 때문에 권한이 없으면 회의가 보이지 않는다 → 404 */
export async function loadMeeting(sb, meetingId) {
  const meeting = must(await sb.from('meetings').select('*').eq('id', meetingId).maybeSingle());
  if (!meeting) throw new HttpError(404, '회의를 찾을 수 없거나 권한이 없습니다.');
  const attendees = must(await sb.from('attendees').select('*').eq('meeting_id', meetingId).order('id'));
  const minutes = must(await sb.from('minutes').select('*').eq('meeting_id', meetingId).maybeSingle());
  const host = meeting.host_id ? must(await sb.from('members').select('name').eq('id', meeting.host_id).maybeSingle()) : null;
  const settings = Object.fromEntries(must(await sb.from('settings').select('*')).map((r) => [r.key, r.value]));
  return { meeting, attendees, minutes, hostName: host?.name || '', settings };
}

export function siteUrl(req) {
  if (process.env.SITE_URL) return process.env.SITE_URL.replace(/\/$/, '');
  const host = req.headers['x-forwarded-host'] || req.headers.host;
  const proto = req.headers['x-forwarded-proto'] || 'https';
  return `${proto}://${host}`;
}
