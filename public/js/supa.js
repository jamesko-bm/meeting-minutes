// Supabase 연결과 서버(API) 호출
import { createClient } from 'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.120.0/+esm';

let client = null;
let config = null;

export async function getConfig() {
  if (!config) {
    const r = await fetch('/api/config');
    config = await r.json();
  }
  return config;
}

export async function sb() {
  if (client) return client;
  const c = await getConfig();
  if (!c.supabaseUrl || !c.supabaseAnonKey) throw new Error('CONFIG_MISSING');
  client = createClient(c.supabaseUrl, c.supabaseAnonKey, { auth: { persistSession: true } });
  return client;
}

export async function api(path, { method = 'GET', body, raw = false } = {}) {
  const s = await sb();
  const { data } = await s.auth.getSession();
  const token = data?.session?.access_token;
  const r = await fetch(path, {
    method,
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (raw) {
    if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || `서버 오류 ${r.status}`);
    return r;
  }
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || `서버 오류 ${r.status}`);
  return j;
}

// supabase 결과에서 오류를 던지고 data 만 돌려준다
export function must({ data, error }) {
  if (error) throw new Error(error.message || String(error));
  return data;
}

// Supabase Edge Function "admin" 호출 (처음 설정, 담당자 계정 관리)
export async function fn(action, body = {}) {
  const c = await getConfig();
  const s = await sb();
  const { data } = await s.auth.getSession();
  const token = data?.session?.access_token || c.supabaseAnonKey;
  const r = await fetch(`${c.supabaseUrl}/functions/v1/admin`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', apikey: c.supabaseAnonKey, Authorization: `Bearer ${token}` },
    body: JSON.stringify({ action, ...body }),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || j.message || `서버 오류 ${r.status}`);
  return j;
}
