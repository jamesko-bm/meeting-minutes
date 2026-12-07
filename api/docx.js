// 회의록 Word 내려받기: 로그인 사용자(?meeting=ID) 또는 공유 링크(?token=...)
import { client, handler, HttpError, loadMeeting, must, query, requireStaff } from '../lib/server.js';
import { buildDocx, docName } from '../lib/docx.js';

export default handler(async (req, res) => {
  const q = query(req);
  let doc;
  if (q.token) {
    const shared = must(await client(null).rpc('get_shared_minutes', { p_token: String(q.token) }));
    if (!shared) throw new HttpError(404, '회의록을 찾을 수 없습니다.');
    const meeting = { title: shared.title, held_at: shared.held_at, place: shared.place };
    const org = must(await client(null).rpc('get_org_name')) || '';
    doc = {
      meeting, hostName: shared.host_name, attendees: (shared.attendees || []).map((name) => ({ name })),
      content: shared.content, version: shared.version, org,
    };
  } else {
    const { sb } = await requireStaff(req);
    const { meeting, attendees, minutes, hostName, settings } = await loadMeeting(sb, Number(q.meeting));
    if (!minutes) throw new HttpError(404, '회의록이 아직 없습니다.');
    doc = { meeting, attendees, hostName, content: minutes.content, version: minutes.version, org: settings.org_name };
  }
  const buf = await buildDocx(doc);
  res.statusCode = 200;
  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document');
  res.setHeader('Content-Disposition', `attachment; filename="minutes.docx"; filename*=UTF-8''${encodeURIComponent(docName(doc.meeting))}`);
  res.setHeader('Cache-Control', 'no-store');
  res.end(buf);
});
