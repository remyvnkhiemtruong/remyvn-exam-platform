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

function escHtml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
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

function buildExamHtml(data: ExportExamPayload, scope: ExamExportScope): string {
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
      const secTitle = meta?.title ?? secDef?.title ?? `PHẦN ${secId}`;
      const secInstr = meta?.instruction ?? secDef?.instruction ?? '';

      parts.push(
        `<p class="sec-title"${sIdx === 0 ? ' style="margin-top:0"' : ''}>${escHtml(secTitle)}</p>`,
      );
      if (secInstr) {
        parts.push(`<p class="sec-instr">${escHtml(secInstr)}</p>`);
      }

      for (const q of secQs) {
        if (q.groupId && passagesById.has(q.groupId) && !renderedPassages.has(q.groupId)) {
          renderedPassages.add(q.groupId);
          const ps = passagesById.get(q.groupId)!;
          if (ps.title) {
            parts.push(`<p class="passage-title">${escHtml(ps.title.trim())}</p>`);
          }
          const body = blocksToText(ps.content);
          for (const para of body.split('\n')) {
            if (para.trim()) {
              parts.push(`<p class="passage-p">${escHtml(para.trim())}</p>`);
            }
          }
        }

        const pts = q.maxPoints ?? 6;
        const ptsStr = Number.isInteger(pts) ? String(pts) : String(pts);
        const promptText = blocksToText(q.prompt).trim();
        parts.push(
          `<p class="q-prompt"><strong>Câu ${q.number}. (${ptsStr} điểm)</strong> ${escHtml(promptText)}</p>`,
        );

        if (q.kind === 'TRUE_FALSE' && q.statements && q.statements.length > 0) {
          const rows = q.statements
            .map((st, idx) => {
              const stTxt = blocksToText(st.content).trim();
              return `<tr><td>${idx + 1}. ${escHtml(stTxt)}</td><td class="center">&#9744;</td><td class="center">&#9744;</td></tr>`;
            })
            .join('');
          parts.push(
            `<table class="tf-table"><thead><tr><th>Phát biểu</th><th class="center" style="width:64px">Đúng</th><th class="center" style="width:64px">Sai</th></tr></thead><tbody>${rows}</tbody></table>`,
          );
        } else if (q.kind === 'SINGLE_CHOICE' && q.options) {
          for (const opt of q.options) {
            parts.push(
              `<p class="opt-p"><strong>${escHtml(opt.id)}.</strong> ${escHtml(blocksToText(opt.content).trim())}</p>`,
            );
          }
        } else if (q.kind === 'MATCHING' && q.items && q.options) {
          q.items.forEach((it, idx) => {
            parts.push(
              `<p class="opt-p"><strong>${idx + 1}.</strong> ${escHtml(blocksToText(it.content).trim())}</p>`,
            );
          });
          for (const opt of q.options) {
            parts.push(
              `<p class="opt-p"><strong>${escHtml(opt.id)}.</strong> ${escHtml(blocksToText(opt.content).trim())}</p>`,
            );
          }
        }
      }
    });
  }

  if (scope === 'answers' || scope === 'both') {
    if (scope === 'both') {
      parts.push('<div class="page-break"></div>');
    }
    parts.push('<p class="ans-heading">ĐÁP ÁN &amp; HƯỚNG DẪN CHẤM</p>');
    for (const q of qs) {
      const ak = answerKey[q.id] ?? {};
      const val = ak.value;
      const expl = ak.explanation ?? '';
      let valStr = '';
      if (q.kind === 'TRUE_FALSE' && Array.isArray(val)) {
        valStr = val.map((v, i) => `${i + 1}: ${v ? 'Đúng' : 'Sai'}`).join(' | ');
      } else if (q.kind === 'MATCHING' && Array.isArray(val)) {
        valStr = val.map((v, i) => `${i + 1}-${String(v)}`).join(' | ');
      } else if (q.kind === 'ESSAY') {
        valStr = '(Chấm theo Rubric tự luận 30 điểm)';
      } else {
        valStr = val !== undefined && val !== null ? String(val) : '—';
      }
      parts.push(
        `<p class="ans-p"><strong>Câu ${q.number}: ${escHtml(valStr)}</strong>${expl ? ` — ${escHtml(expl)}` : ''}</p>`,
      );
    }
  }

  const suffix =
    scope === 'exam' ? ' (Đề thi)' : scope === 'answers' ? ' (Đáp án)' : ' (Đề + Đáp án)';
  const docTitle = `${data.title}${suffix}`;

  return `<!DOCTYPE html>
<html xmlns:o="urn:schemas-microsoft-com:office:office" xmlns:w="urn:schemas-microsoft-com:office:word" lang="vi">
<head>
<meta charset="utf-8" />
<title>${escHtml(docTitle)}</title>
<style>
  @page { size: A4; margin: 18mm 20mm; }
  body { font-family: "Times New Roman", Times, serif; font-size: 12pt; line-height: 1.45; color: #0f172a; margin: 0; }
  p { margin: 0 0 6pt 0; text-align: justify; }
  .sec-title { font-weight: bold; margin-top: 12pt; margin-bottom: 3pt; }
  .sec-instr { font-style: italic; font-size: 11.5pt; margin-bottom: 6pt; }
  .passage-title { font-weight: bold; margin-top: 6pt; }
  .passage-p { text-align: justify; }
  .q-prompt { margin-top: 8pt; margin-bottom: 4pt; }
  .opt-p { margin-left: 18pt; margin-bottom: 3pt; }
  .tf-table { width: 100%; border-collapse: collapse; margin: 4pt 0 8pt 0; font-size: 11.5pt; }
  .tf-table th, .tf-table td { border: 1px solid #334155; padding: 5pt 7pt; text-align: justify; vertical-align: middle; }
  .tf-table th { background: #f1f5f9; font-weight: bold; text-align: center; }
  .tf-table .center { text-align: center; }
  .page-break { page-break-before: always; break-before: page; }
  .ans-heading { text-align: center; font-weight: bold; font-size: 13pt; margin-bottom: 10pt; }
  .ans-p { font-size: 11.5pt; margin-bottom: 5pt; }
</style>
</head>
<body>
${parts.join('\n')}
</body>
</html>`;
}

function sanitizeFileName(name: string): string {
  return name.replace(/[\\/:*?"<>|]+/g, '-').trim();
}

export function exportExamDocument(
  data: ExportExamPayload,
  format: ExamExportFormat,
  scope: ExamExportScope,
) {
  const html = buildExamHtml(data, scope);
  const scopeTag =
    scope === 'exam' ? ' - Đề thi' : scope === 'answers' ? ' - Đáp án' : ' - Đề và Đáp án';
  const baseName = sanitizeFileName(`${data.title}${scopeTag}`);

  if (format === 'word') {
    const blob = new Blob(['\ufeff', html], { type: 'application/msword;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${baseName}.doc`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    return;
  }

  // PDF via clean A4 print window
  const printWin = window.open('', '_blank', 'width=900,height=720');
  if (!printWin) return;
  printWin.document.open();
  printWin.document.write(html);
  printWin.document.close();
  printWin.focus();
  window.setTimeout(() => {
    printWin.print();
  }, 300);
}
