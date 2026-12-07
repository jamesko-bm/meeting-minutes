// Supabase Edge Function: admin
// 처음 관리자 만들기와 담당자 로그인 계정 관리를 service role 권한으로 처리한다.
// service role 키는 Supabase 안에만 있고 브라우저·Vercel 로 나가지 않는다.
import { createClient } from 'npm:@supabase/supabase-js@2.120.0';
import { FnError, handle } from './logic.js';

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};

Deno.serve(async (req: Request) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
  const reply = (status: number, body: unknown) =>
    new Response(JSON.stringify(body), { status, headers: { ...cors, 'Content-Type': 'application/json; charset=utf-8' } });
  try {
    const admin = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    const token = (req.headers.get('Authorization') || '').replace(/^Bearer\s+/i, '');
    let userId: string | null = null;
    if (token) {
      const { data } = await admin.auth.getUser(token);
      userId = data?.user?.id ?? null;
    }
    const body = await req.json().catch(() => ({}));
    return reply(200, await handle(body, { admin, userId }));
  } catch (e) {
    const status = e instanceof FnError ? e.status : 500;
    if (status >= 500) console.error(e);
    return reply(status, { error: (e as Error).message || '서버 오류' });
  }
});
