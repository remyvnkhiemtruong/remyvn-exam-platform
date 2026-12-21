export type ExamExportScope = 'both' | 'exam' | 'answers';
export type ExamExportFormat = 'word' | 'pdf';

interface ExportExamPayload {
  title: string;
  paper?: {
    sections?: Array<{ id: number; title?: string; instruction?: string; maxPoints?: number }>;
    passages?: Array<{ id: string; title?: string; content?: unknown }>;
    questions?: Array<{
      id: string;
      number: number;
      section?: number;
      groupId?: string;
      kind: string;
      maxPoints?: number;
      prompt?: unknown;
      statements?: Array<{ id?: string; content?: unknown }>;
      options?: Array<{ id: string; content?: unknown }>;
      items?: Array<{ id?: string; content?: unknown }>;
    }>;
  };
  answerKey?: Record<string, { value?: unknown; explanation?: string }>;
}

const SECTION_META: Record<number, { title: string; instruction: string }> = {
  1: {
    title: 'PHẦN I. CÂU HỎI ĐÚNG - SAI (54 điểm)',
    instruction:
      'Từ câu hỏi 01 đến 09, thí sinh đọc các văn bản đã cho và đánh dấu vào cột Đúng hoặc Sai tương ứng với mỗi phát biểu.',
  },
  2: {
    title: 'PHẦN II. CÂU HỎI TRẮC NGHIỆM 4 LỰA CHỌN (36 điểm)',
    instruction:
      'Từ câu hỏi 10 đến 15, thí sinh đọc văn bản đã cho và chọn một phương án đúng nhất trong 4 phương án A, B, C, D.',
  },
  3: {
    title: 'PHẦN III. CÂU HỎI GHÉP CẶP (30 điểm)',
    instruction:
      'Từ câu hỏi 16 đến 20, thí sinh đọc văn bản đã cho và ghép mỗi nội dung ở cột bên trái với một nội dung ở cột bên phải thành nội dung đúng.',
  },
  4: {
    title: 'PHẦN IV. CÂU HỎI TỰ LUẬN (30 điểm)',
    instruction: 'Thí sinh đọc yêu cầu và trả lời câu hỏi 21.',
  },
};

function escXml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function blocksToText(blocks: unknown): string {
  if (typeof blocks === 'string') return blocks;
  if (blocks && typeof blocks === 'object' && !Array.isArray(blocks)) {
    const o = blocks as Record<string, unknown>;
    return String(o.text ?? o.content ?? '');
  }
  if (Array.isArray(blocks)) {
    return blocks
      .map((b) => {
        if (typeof b === 'string') return b;
        if (b && typeof b === 'object') {
          const o = b as Record<string, unknown>;
          return String(o.text ?? o.content ?? '');
        }
        return '';
      })
      .filter(Boolean)
      .join('\n');
  }
  return '';
}

function formatAnswerValue(q: { kind: string }, val: unknown): string {
  if (q.kind === 'TRUE_FALSE' && Array.isArray(val)) {
    return val.map((v, i) => `${i + 1}: ${v ? 'Đúng' : 'Sai'}`).join(' | ');
  }
  if (q.kind === 'MATCHING' && Array.isArray(val)) {
    return val.map((v, i) => `${i + 1}-${String(v)}`).join(' | ');
  }
  if (q.kind === 'ESSAY') {
    return '(Chấm theo Rubric tự luận 30 điểm)';
  }
  return val !== undefined && val !== null ? String(val) : '—';
}

/* ---------- Minimal Zero-Dependency Store-ZIP Builder for Native .docx ---------- */
const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[i] = c >>> 0;
  }
  return t;
})();

function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) {
    crc = (CRC_TABLE[(crc ^ (bytes[i] ?? 0)) & 0xff] ?? 0) ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function buildZip(files: Array<{ name: string; content: string }>): Blob {
  const enc = new TextEncoder();
  const localParts: Uint8Array[] = [];
  const centralParts: Uint8Array[] = [];
  let offset = 0;

  for (const file of files) {
    const nameBytes = enc.encode(file.name);
    const dataBytes = enc.encode(file.content);
    const crc = crc32(dataBytes);

    const local = new Uint8Array(30 + nameBytes.length);
    const lv = new DataView(local.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 20, true);
    lv.setUint16(6, 0x0800, true); // UTF-8
    lv.setUint16(8, 0, true); // STORE
    lv.setUint32(14, crc, true);
    lv.setUint32(18, dataBytes.length, true);
    lv.setUint32(22, dataBytes.length, true);
    lv.setUint16(26, nameBytes.length, true);
    local.set(nameBytes, 30);
    localParts.push(local, dataBytes);

    const central = new Uint8Array(46 + nameBytes.length);
    const cv = new DataView(central.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(4, 20, true);
    cv.setUint16(6, 20, true);
    cv.setUint16(8, 0x0800, true);
    cv.setUint16(10, 0, true);
    cv.setUint32(16, crc, true);
    cv.setUint32(20, dataBytes.length, true);
    cv.setUint32(24, dataBytes.length, true);
    cv.setUint16(28, nameBytes.length, true);
    cv.setUint32(42, offset, true);
    central.set(nameBytes, 46);
    centralParts.push(central);

    offset += local.length + dataBytes.length;
  }

  const centralSize = centralParts.reduce((s, p) => s + p.length, 0);
  const eocd = new Uint8Array(22);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(8, files.length, true);
  ev.setUint16(10, files.length, true);
  ev.setUint32(12, centralSize, true);
  ev.setUint32(16, offset, true);

  return new Blob([...localParts, ...centralParts, eocd] as BlobPart[], {
    type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  });
}

/* ---------- Native OOXML (.docx) Document Builder ---------- */
function wRun(text: string, opts?: { bold?: boolean; italic?: boolean; sizeHalfPt?: number }): string {
  const sz = opts?.sizeHalfPt ?? 24; // 12pt
  const rPr = [
    '<w:rFonts w:ascii="Times New Roman" w:hAnsi="Times New Roman" w:cs="Times New Roman"/>',
    `<w:sz w:val="${sz}"/><w:szCs w:val="${sz}"/>`,
    opts?.bold ? '<w:b/>' : '',
    opts?.italic ? '<w:i/>' : '',
  ].join('');
  return `<w:r><w:rPr>${rPr}</w:rPr><w:t xml:space="preserve">${escXml(text)}</w:t></w:r>`;
}

function wPara(
  runsXml: string,
  opts?: { align?: 'both' | 'center' | 'left'; spaceBefore?: number; spaceAfter?: number; indentLeft?: number },
): string {
  const jc = opts?.align ?? 'both';
  const before = opts?.spaceBefore ?? 0;
  const after = opts?.spaceAfter ?? 100;
  const ind = opts?.indentLeft ? `<w:ind w:left="${opts.indentLeft}"/>` : '';
  return `<w:p><w:pPr><w:jc w:val="${jc}"/><w:spacing w:before="${before}" w:after="${after}" w:line="276" w:lineRule="auto"/>${ind}</w:pPr>${runsXml}</w:p>`;
}

function wTfTable(statements: Array<{ id?: string; content?: unknown }>): string {
  const borders =
    '<w:tblBorders>' +
    '<w:top w:val="single" w:sz="4" w:space="0" w:color="334155"/>' +
    '<w:left w:val="single" w:sz="4" w:space="0" w:color="334155"/>' +
    '<w:bottom w:val="single" w:sz="4" w:space="0" w:color="334155"/>' +
    '<w:right w:val="single" w:sz="4" w:space="0" w:color="334155"/>' +
    '<w:insideH w:val="single" w:sz="4" w:space="0" w:color="334155"/>' +
    '<w:insideV w:val="single" w:sz="4" w:space="0" w:color="334155"/>' +
    '</w:tblBorders>';

  const cell = (text: string, width: number, center: boolean, bold: boolean, fill?: string) => {
    const shd = fill ? `<w:shd w:val="clear" w:color="auto" w:fill="${fill}"/>` : '';
    return (
      `<w:tc><w:tcPr><w:tcW w:w="${width}" w:type="dxa"/>${shd}<w:vAlign w:val="center"/></w:tcPr>` +
      wPara(wRun(text, { bold, sizeHalfPt: 23 }), { align: center ? 'center' : 'both', spaceAfter: 40 }) +
      `</w:tc>`
    );
  };

  const headerRow = `<w:tr>${cell('Phát biểu', 7600, true, true, 'F1F5F9')}${cell('Đúng', 1100, true, true, 'F1F5F9')}${cell('Sai', 1100, true, true, 'F1F5F9')}</w:tr>`;
  const bodyRows = statements
    .map((st, idx) => {
      const txt = `${idx + 1}. ${blocksToText(st.content).trim()}`;
      return `<w:tr>${cell(txt, 7600, false, false)}${cell('☐', 1100, true, false)}${cell('☐', 1100, true, false)}</w:tr>`;
    })
    .join('');

  return `<w:tbl><w:tblPr><w:tblW w:w="9800" w:type="dxa"/>${borders}<w:tblCellMar><w:top w:w="60" w:type="dxa"/><w:bottom w:w="60" w:type="dxa"/><w:left w:w="100" w:type="dxa"/><w:right w:w="100" w:type="dxa"/></w:tblCellMar></w:tblPr>${headerRow}${bodyRows}</w:tbl>`;
}

function buildDocxBlob(data: ExportExamPayload, scope: ExamExportScope): Blob {
  const paper = data.paper ?? {};
  const answerKey = data.answerKey ?? {};
  const qs = paper.questions ?? [];
  const passagesById = new Map((paper.passages ?? []).map((p) => [p.id, p]));
  const renderedPassages = new Set<string>();
  const bodyXml: string[] = [];

  if (scope === 'exam' || scope === 'both') {
    const sections =
      paper.sections && paper.sections.length > 0
        ? paper.sections.map((s) => s.id)
        : Array.from(new Set(qs.map((q) => q.section ?? 1))).sort((a, b) => a - b);

    sections.forEach((secId, sIdx) => {
      const secQs = qs.filter((q) => (q.section ?? 1) === secId);
      if (secQs.length === 0) return;
      const meta = SECTION_META[secId];
      const secDef = paper.sections?.find((s) => s.id === secId);
      const secTitle = meta?.title ?? secDef?.title ?? `PHẦN ${secId}`;
      const secInstr = meta?.instruction ?? secDef?.instruction ?? '';

      bodyXml.push(wPara(wRun(secTitle, { bold: true }), { spaceBefore: sIdx === 0 ? 0 : 160, spaceAfter: 40 }));
      if (secInstr) {
        bodyXml.push(wPara(wRun(secInstr, { italic: true, sizeHalfPt: 23 }), { spaceAfter: 80 }));
      }

      for (const q of secQs) {
        if (q.groupId && passagesById.has(q.groupId) && !renderedPassages.has(q.groupId)) {
          renderedPassages.add(q.groupId);
          const ps = passagesById.get(q.groupId)!;
          if (ps.title) {
            bodyXml.push(wPara(wRun(ps.title.trim(), { bold: true }), { spaceBefore: 80, spaceAfter: 60 }));
          }
          for (const para of blocksToText(ps.content).split('\n')) {
            if (para.trim()) bodyXml.push(wPara(wRun(para.trim())));
          }
        }

        const pts = q.maxPoints ?? 6;
        const ptsStr = Number.isInteger(pts) ? String(pts) : String(pts);
        const promptText = blocksToText(q.prompt).trim();
        bodyXml.push(
          wPara(wRun(`Câu ${q.number}. (${ptsStr} điểm) `, { bold: true }) + wRun(promptText), {
            spaceBefore: 120,
            spaceAfter: 60,
          }),
        );

        if (q.kind === 'TRUE_FALSE' && q.statements && q.statements.length > 0) {
          bodyXml.push(wTfTable(q.statements));
        } else if (q.kind === 'SINGLE_CHOICE' && q.options) {
          for (const opt of q.options) {
            bodyXml.push(
              wPara(wRun(`${opt.id}. `, { bold: true }) + wRun(blocksToText(opt.content).trim()), {
                indentLeft: 360,
                spaceAfter: 50,
              }),
            );
          }
        } else if (q.kind === 'MATCHING' && q.items && q.options) {
          q.items.forEach((it, idx) => {
            bodyXml.push(
              wPara(wRun(`${idx + 1}. `, { bold: true }) + wRun(blocksToText(it.content).trim()), {
                indentLeft: 360,
                spaceAfter: 50,
              }),
            );
          });
          for (const opt of q.options) {
            bodyXml.push(
              wPara(wRun(`${opt.id}. `, { bold: true }) + wRun(blocksToText(opt.content).trim()), {
                indentLeft: 360,
                spaceAfter: 50,
              }),
            );
          }
        }
      }
    });
  }

  if (scope === 'answers' || scope === 'both') {
    if (scope === 'both') {
      bodyXml.push('<w:p><w:r><w:br w:type="page"/></w:r></w:p>');
    }
    bodyXml.push(wPara(wRun('ĐÁP ÁN & HƯỚNG DẪN CHẤM', { bold: true, sizeHalfPt: 26 }), { align: 'center', spaceAfter: 160 }));
    for (const q of qs) {
      const ak = answerKey[q.id] ?? {};
      const valStr = formatAnswerValue(q, ak.value);
      const expl = ak.explanation ?? '';
      bodyXml.push(
        wPara(
          wRun(`Câu ${q.number}: ${valStr}`, { bold: true, sizeHalfPt: 23 }) +
            (expl ? wRun(` — ${expl}`, { sizeHalfPt: 23 }) : ''),
          { spaceAfter: 80 },
        ),
      );
    }
  }

  const documentXml =
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">` +
    `<w:body>${bodyXml.join('')}` +
    `<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1080" w:right="1152" w:bottom="1080" w:left="1152"/></w:sectPr>` +
    `</w:body></w:document>`;

  const contentTypesXml =
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">` +
    `<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>` +
    `<Default Extension="xml" ContentType="application/xml"/>` +
    `<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>` +
    `</Types>`;

  const relsXml =
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
    `<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>` +
    `</Relationships>`;

  return buildZip([
    { name: '[Content_Types].xml', content: contentTypesXml },
    { name: '_rels/.rels', content: relsXml },
    { name: 'word/document.xml', content: documentXml },
  ]);
}

/* ---------- Print-ready HTML for PDF Export ---------- */
function buildPdfHtml(data: ExportExamPayload, scope: ExamExportScope): string {
  const paper = data.paper ?? {};
  const answerKey = data.answerKey ?? {};
  const qs = paper.questions ?? [];
  const passagesById = new Map((paper.passages ?? []).map((p) => [p.id, p]));
  const renderedPassages = new Set<string>();
  const parts: string[] = [];

  if (scope === 'exam' || scope === 'both') {
    const sections =
      paper.sections && paper.sections.length > 0
        ? paper.sections.map((s) => s.id)
        : Array.from(new Set(qs.map((q) => q.section ?? 1))).sort((a, b) => a - b);

    sections.forEach((secId, sIdx) => {
      const secQs = qs.filter((q) => (q.section ?? 1) === secId);
      if (secQs.length === 0) return;
      const meta = SECTION_META[secId];
      const secDef = paper.sections?.find((s) => s.id === secId);
      parts.push(`<p class="sec-title"${sIdx === 0 ? ' style="margin-top:0"' : ''}>${escXml(meta?.title ?? secDef?.title ?? `PHẦN ${secId}`)}</p>`);
      const secInstr = meta?.instruction ?? secDef?.instruction ?? '';
      if (secInstr) parts.push(`<p class="sec-instr">${escXml(secInstr)}</p>`);

      for (const q of secQs) {
        if (q.groupId && passagesById.has(q.groupId) && !renderedPassages.has(q.groupId)) {
          renderedPassages.add(q.groupId);
          const ps = passagesById.get(q.groupId)!;
          if (ps.title) parts.push(`<p class="passage-title">${escXml(ps.title.trim())}</p>`);
          for (const para of blocksToText(ps.content).split('\n')) {
            if (para.trim()) parts.push(`<p>${escXml(para.trim())}</p>`);
          }
        }
        const pts = q.maxPoints ?? 6;
        parts.push(`<p class="q-prompt"><strong>Câu ${q.number}. (${pts} điểm)</strong> ${escXml(blocksToText(q.prompt).trim())}</p>`);
        if (q.kind === 'TRUE_FALSE' && q.statements?.length) {
          const rows = q.statements
            .map((st, idx) => `<tr><td>${idx + 1}. ${escXml(blocksToText(st.content).trim())}</td><td class="center">&#9744;</td><td class="center">&#9744;</td></tr>`)
            .join('');
          parts.push(`<table class="tf-table"><thead><tr><th>Phát biểu</th><th class="center" style="width:64px">Đúng</th><th class="center" style="width:64px">Sai</th></tr></thead><tbody>${rows}</tbody></table>`);
        } else if (q.kind === 'SINGLE_CHOICE' && q.options) {
          for (const opt of q.options) {
            parts.push(`<p class="opt-p"><strong>${escXml(opt.id)}.</strong> ${escXml(blocksToText(opt.content).trim())}</p>`);
          }
        } else if (q.kind === 'MATCHING' && q.items && q.options) {
          q.items.forEach((it, idx) => parts.push(`<p class="opt-p"><strong>${idx + 1}.</strong> ${escXml(blocksToText(it.content).trim())}</p>`));
          for (const opt of q.options) parts.push(`<p class="opt-p"><strong>${escXml(opt.id)}.</strong> ${escXml(blocksToText(opt.content).trim())}</p>`);
        }
      }
    });
  }

  if (scope === 'answers' || scope === 'both') {
    if (scope === 'both') parts.push('<div class="page-break"></div>');
    parts.push('<p class="ans-heading">ĐÁP ÁN &amp; HƯỚNG DẪN CHẤM</p>');
    for (const q of qs) {
      const ak = answerKey[q.id] ?? {};
      const valStr = formatAnswerValue(q, ak.value);
      const expl = ak.explanation ?? '';
      parts.push(`<p class="ans-p"><strong>Câu ${q.number}: ${escXml(valStr)}</strong>${expl ? ` — ${escXml(expl)}` : ''}</p>`);
    }
  }

  return `<!DOCTYPE html><html lang="vi"><head><meta charset="utf-8" /><title>${escXml(data.title)}</title><style>
@page { size: A4; margin: 18mm 20mm; }
body { font-family: "Times New Roman", Times, serif; font-size: 12pt; line-height: 1.45; color: #0f172a; margin: 0; }
p { margin: 0 0 6pt 0; text-align: justify; }
.sec-title { font-weight: bold; margin-top: 12pt; margin-bottom: 3pt; }
.sec-instr { font-style: italic; font-size: 11.5pt; margin-bottom: 6pt; }
.passage-title { font-weight: bold; margin-top: 6pt; }
.q-prompt { margin-top: 8pt; margin-bottom: 4pt; }
.opt-p { margin-left: 18pt; margin-bottom: 3pt; }
.tf-table { width: 100%; border-collapse: collapse; margin: 4pt 0 8pt 0; font-size: 11.5pt; }
.tf-table th, .tf-table td { border: 1px solid #334155; padding: 5pt 7pt; text-align: justify; vertical-align: middle; }
.tf-table th { background: #f1f5f9; font-weight: bold; text-align: center; }
.tf-table .center { text-align: center; }
.page-break { page-break-before: always; break-before: page; }
.ans-heading { text-align: center; font-weight: bold; font-size: 13pt; margin-bottom: 10pt; }
.ans-p { font-size: 11.5pt; margin-bottom: 5pt; }
</style></head><body>${parts.join('\n')}</body></html>`;
}

function sanitizeFileName(name: string): string {
  return name.replace(/[\\/:*?"<>|]+/g, '-').trim();
}

export function exportExamDocument(
  data: ExportExamPayload,
  format: ExamExportFormat,
  scope: ExamExportScope,
) {
  const scopeTag =
    scope === 'exam' ? ' - Đề thi' : scope === 'answers' ? ' - Đáp án' : ' - Đề và Đáp án';
  const baseName = sanitizeFileName(`${data.title}${scopeTag}`);

  if (format === 'word') {
    const blob = buildDocxBlob(data, scope);
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${baseName}.docx`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    return;
  }

  const printWin = window.open('', '_blank', 'width=900,height=720');
  if (!printWin) return;
  printWin.document.open();
  printWin.document.write(buildPdfHtml(data, scope));
  printWin.document.close();
  printWin.focus();
  window.setTimeout(() => {
    printWin.print();
  }, 300);
}
