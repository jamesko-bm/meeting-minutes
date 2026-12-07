// SMTP 메일 발송 (서버 환경 변수로 설정)
import nodemailer from 'nodemailer';
import { fmtKst } from './docx.js';

export function smtpConfigured() {
  return !!process.env.SMTP_HOST;
}

export function transport() {
  if (!smtpConfigured()) throw Object.assign(new Error('메일 서버(SMTP)가 설정되지 않았습니다. Vercel 환경 변수를 확인하세요.'), { status: 400 });
  const port = Number(process.env.SMTP_PORT || 587);
  const mode = process.env.SMTP_SECURE || (port === 465 ? 'ssl' : 'starttls'); // ssl | starttls | none
  return nodemailer.createTransport({
    host: process.env.SMTP_HOST,
    port,
    secure: mode === 'ssl',
    requireTLS: mode === 'starttls',
    ignoreTLS: mode === 'none',
    auth: process.env.SMTP_USER ? { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS || '' } : undefined,
  });
}

const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

export function mailBody({ meeting, content, link, attached, org }) {
  const decisions = (content.sections || []).find((s) => s.name.includes('결정'))?.text || '';
  const td = 'padding:6px;border:1px solid #ddd';
  const rows = (content.action_items || []).map((i) => `<tr><td style="${td}">${esc(i.owner)}</td><td style="${td}">${esc(i.task)}</td><td style="${td}">${esc(i.due)}</td></tr>`).join('');
  const todo = rows
    ? `<table style="border-collapse:collapse;font-size:14px"><tr style="background:#f2f2f2"><th style="${td}">담당자</th><th style="${td}">할 일</th><th style="${td}">기한</th></tr>${rows}</table>`
    : '<p>없음</p>';
  return `<div style="font-family:'Malgun Gothic',sans-serif;font-size:14px;color:#222;line-height:1.6">
<p>안녕하세요. <b>${esc(meeting.title)}</b> (${esc(fmtKst(meeting.held_at))}) 회의록을 보내 드립니다.
전체 내용은 ${attached ? '첨부한 문서' : '아래 링크'}에서 확인해 주세요.</p>
<h3 style="margin:18px 0 6px">결정 사항</h3><div style="white-space:pre-wrap">${esc(decisions || '없음')}</div>
<h3 style="margin:18px 0 6px">할 일</h3>${todo}
<p style="margin-top:18px"><a href="${esc(link)}">회의록 전체 보기</a></p>
<p style="color:#888;font-size:12px">${esc(org)} · 녹음을 바탕으로 자동 작성된 회의록입니다. 잘못된 내용은 회의 주관자에게 알려 주세요.</p></div>`;
}

export function fromAddress(org) {
  const addr = process.env.SMTP_FROM || process.env.SMTP_USER;
  return { name: org || '회의록', address: addr };
}
