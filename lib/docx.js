// 회의록 Word(.docx) 만들기
import {
  AlignmentType, BorderStyle, Document, HeadingLevel, Packer, Paragraph, ShadingType, Table, TableCell, TableRow, TextRun, WidthType,
} from 'docx';

const FONT = '맑은 고딕';
const run = (text, opts = {}) => new TextRun({ text, font: { name: FONT, eastAsia: FONT }, size: 21, ...opts });
const border = { style: BorderStyle.SINGLE, size: 4, color: 'BFBFBF' };
const borders = { top: border, bottom: border, left: border, right: border };

function cell(text, { head = false, width } = {}) {
  return new TableCell({
    borders,
    width: width ? { size: width, type: WidthType.DXA } : undefined,
    shading: head ? { type: ShadingType.CLEAR, fill: 'EDEDED', color: 'auto' } : undefined,
    margins: { top: 60, bottom: 60, left: 100, right: 100 },
    children: [new Paragraph({ children: [run(text || '', { bold: head, size: 20 })] })],
  });
}

function table(rows, widths, headRow = false) {
  return new Table({
    width: { size: widths.reduce((a, b) => a + b, 0), type: WidthType.DXA },
    columnWidths: widths,
    rows: rows.map((r, i) => new TableRow({
      children: r.map((t, j) => cell(t, { head: (headRow && i === 0) || (!headRow && j === 0), width: widths[j] })),
    })),
  });
}

function heading(text) {
  return new Paragraph({
    heading: HeadingLevel.HEADING_2,
    spacing: { before: 280, after: 100 },
    children: [run(text, { bold: true, size: 26, color: '1F3864' })],
  });
}

function bodyParagraphs(text) {
  const lines = String(text || '').trim() ? String(text).split('\n').filter((l) => l.trim()) : ['없음'];
  return lines.map((line) => {
    const m = line.match(/^\s*(?:[-*•]|\d+[.)])\s+(.*)/);
    return m
      ? new Paragraph({ bullet: { level: 0 }, children: [run(m[1])] })
      : new Paragraph({ children: [run(line.trim())] });
  });
}

export function fmtKst(v) {
  if (!v) return '';
  const d = new Date(new Date(v).getTime() + 9 * 3600000);
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getUTCFullYear()}-${p(d.getUTCMonth() + 1)}-${p(d.getUTCDate())} ${p(d.getUTCHours())}:${p(d.getUTCMinutes())}`;
}

export function docName(meeting) {
  const date = fmtKst(meeting.held_at).slice(0, 10).replace(/-/g, '');
  const safe = String(meeting.title).replace(/[^0-9A-Za-z가-힣 _-]/g, '').trim() || '회의록';
  return `${date ? `${date}_` : ''}${safe}_회의록.docx`;
}

export async function buildDocx({ meeting, attendees, hostName, content, version, org }) {
  const children = [
    new Paragraph({ alignment: AlignmentType.CENTER, spacing: { after: 60 }, children: [run('회 의 록', { bold: true, size: 40 })] }),
  ];
  if (org) children.push(new Paragraph({ alignment: AlignmentType.CENTER, spacing: { after: 200 }, children: [run(org, { size: 20, color: '666666' })] }));
  children.push(table([
    ['회의명', meeting.title],
    ['일시', fmtKst(meeting.held_at)],
    ['장소', meeting.place || ''],
    ['주관자', hostName],
    ['참석자', attendees.map((a) => a.name).join(', ')],
  ], [1800, 7200]));
  for (const sec of content.sections || []) {
    children.push(heading(sec.name), ...bodyParagraphs(sec.text));
  }
  children.push(heading('할 일'));
  const items = content.action_items || [];
  if (items.length) children.push(table([['담당자', '할 일', '기한'], ...items.map((i) => [i.owner, i.task, i.due])], [1800, 5400, 1800], true));
  else children.push(new Paragraph({ children: [run('없음')] }));
  children.push(new Paragraph({
    spacing: { before: 360 },
    children: [run(`이 회의록은 녹음을 바탕으로 자동 작성되었습니다. (버전 ${version})`, { size: 17, color: '888888' })],
  }));
  const doc = new Document({
    styles: { default: { document: { run: { font: FONT, size: 21 } } } },
    sections: [{
      properties: { page: { size: { width: 11906, height: 16838 }, margin: { top: 1440, bottom: 1440, left: 1440, right: 1440 } } },
      children,
    }],
  });
  return Packer.toBuffer(doc);
}
