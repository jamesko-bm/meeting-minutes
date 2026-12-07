// 참석자에게 회의록 메일 발송 (테스트 메일 포함). 요청한 사람의 권한으로 처리한다.
import { handler, HttpError, json, loadMeeting, must, readBody, requireStaff, siteUrl } from '../lib/server.js';
import { buildDocx, docName, fmtKst } from '../lib/docx.js';
import { fromAddress, mailBody, transport } from '../lib/mail.js';

export default handler(async (req, res) => {
  if (req.method !== 'POST') throw new HttpError(405, '허용되지 않는 요청');
  const { me, sb } = await requireStaff(req);
  const b = await readBody(req);

  if (b.test) {
    const org = must(await sb.from('settings').select('value').eq('key', 'org_name').maybeSingle())?.value || '';
    await transport().sendMail({
      from: fromAddress(org), to: { name: me.name, address: me.email },
      subject: '[회의록] 테스트 메일',
      html: mailBody({ meeting: { title: '테스트 회의', held_at: new Date().toISOString() }, content: { sections: [{ name: '결정 사항', text: '메일 설정이 정상입니다.' }] }, link: siteUrl(req), attached: false, org }),
    });
    return json(res, 200, { ok: 1, fail: 0 });
  }

  const { meeting, attendees, minutes, hostName, settings } = await loadMeeting(sb, Number(b.meeting_id));
  if (!minutes) throw new HttpError(400, '회의록이 아직 없습니다.');
  if (!attendees.length) throw new HttpError(400, '참석자가 없습니다.');
  if (attendees.some((a) => !a.member_id) && !b.confirm_external) throw new HttpError(400, '외부 참석자 포함 여부를 확인해 주세요.');

  const org = settings.org_name || '';
  const link = `${siteUrl(req)}/share.html?t=${minutes.share_token}`;
  const attach = settings.mail_mode !== 'link';
  const attachments = attach ? [{
    filename: docName(meeting),
    content: await buildDocx({ meeting, attendees, hostName, content: minutes.content, version: minutes.version, org }),
  }] : [];
  const html = mailBody({ meeting, content: minutes.content, link, attached: attach, org });
  const subject = `[회의록] ${meeting.title} (${fmtKst(meeting.held_at).slice(0, 10)})`;
  const t = transport();
  let ok = 0, fail = 0;
  for (const a of attendees) {
    try {
      await t.sendMail({ from: fromAddress(org), to: { name: a.name, address: a.email }, subject, html, text: `회의록 전체 보기: ${link}`, attachments });
      await sb.from('mail_log').insert({ meeting_id: meeting.id, recipient: a.email, result: 'ok' });
      ok++;
    } catch (e) {
      await sb.from('mail_log').insert({ meeting_id: meeting.id, recipient: a.email, result: 'fail', error: String(e.message).slice(0, 300) });
      fail++;
    }
  }
  if (ok && !fail) must(await sb.from('meetings').update({ status: 'sent', stage: '', error: '' }).eq('id', meeting.id));
  else must(await sb.from('meetings').update({ error: `메일 ${fail}건 발송 실패. 발송 이력을 확인하세요.` }).eq('id', meeting.id));
  await sb.from('audit_log').insert({ actor_id: me.id, action: '메일 발송', target: `meeting:${meeting.id} ok=${ok} fail=${fail}` });
  json(res, 200, { ok, fail });
});
