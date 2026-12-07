// 브라우저가 쓸 공개 설정 (anon 키는 공개용 키이며, 데이터는 RLS 로 보호된다)
import { handler, json } from '../lib/server.js';
import { smtpConfigured } from '../lib/mail.js';

export default handler(async (req, res) => {
  json(res, 200, {
    supabaseUrl: process.env.SUPABASE_URL || '',
    supabaseAnonKey: process.env.SUPABASE_ANON_KEY || '',
    smtp: smtpConfigured(),
    missing: ['SUPABASE_URL', 'SUPABASE_ANON_KEY'].filter((k) => !process.env[k]),
  });
});
