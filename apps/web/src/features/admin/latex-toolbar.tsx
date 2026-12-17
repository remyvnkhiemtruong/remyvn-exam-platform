'use client';

import type { RefObject } from 'react';
import { RichContent } from '@/exam-clients/vsat/versions/2027/renderers/rich-content';

type LatexSnippet = {
  label: string;
  snippet: string;
  title: string;
  /** Offset range [start, end] inside snippet to select after insertion */
  selectRange?: [number, number];
  /** Caret offset inside snippet when no placeholder range is selected */
  caretOffset?: number;
};

const LATEX_SNIPPETS: LatexSnippet[] = [
  { label: 'a/b', snippet: '$\\frac{a}{b}$', title: 'Phân số', selectRange: [7, 8] },
  { label: '√x', snippet: '$\\sqrt{x}$', title: 'Căn bậc hai', selectRange: [7, 8] },
  { label: 'x²', snippet: '$x^{2}$', title: 'Lũy thừa', selectRange: [4, 5] },
  { label: 'H₂O', snippet: '$\\text{H}_{2}\\text{O}$', title: 'Chỉ số hóa học' },
  { label: '∫', snippet: '$\\int_{a}^{b} f(x)\\,dx$', title: 'Tích phân', selectRange: [7, 8] },
  { label: '∑', snippet: '$\\sum_{i=1}^{n} a_i$', title: 'Tổng', selectRange: [13, 14] },
  { label: 'lim', snippet: '$\\lim_{x \\to 0}$', title: 'Giới hạn', selectRange: [13, 14] },
  { label: 'a⃗', snippet: '$\\vec{a}$', title: 'Vectơ', selectRange: [6, 7] },
  { label: '→', snippet: '$\\xrightarrow{t^\\circ}$', title: 'Phản ứng hóa học', selectRange: [14, 21] },
  { label: '≤', snippet: '$\\le$', title: 'Nhỏ hơn hoặc bằng' },
  { label: '≥', snippet: '$\\ge$', title: 'Lớn hơn hoặc bằng' },
  { label: 'π', snippet: '$\\pi$', title: 'Số pi' },
  { label: 'α', snippet: '$\\alpha$', title: 'Ký hiệu alpha' },
  { label: 'Khối $$', snippet: '\n$$\n\n$$\n', title: 'Công thức khối căn giữa', caretOffset: 4 },
];

export function LatexToolbar({
  onInsert,
  inputRef,
  value,
  onChange,
  targetLabel,
}: {
  onInsert?: (snippet: string) => void;
  inputRef?: RefObject<HTMLTextAreaElement | HTMLInputElement | null>;
  value?: string;
  onChange?: (nextValue: string) => void;
  targetLabel?: string;
}) {
  function handleClick(item: LatexSnippet) {
    const el = inputRef?.current ?? null;
    if (el && onChange) {
      const current = value ?? el.value;
      const start = el.selectionStart ?? current.length;
      const end = el.selectionEnd ?? current.length;
      const next = `${current.slice(0, start)}${item.snippet}${current.slice(end)}`;
      onChange(next);

      const selStart = item.selectRange
        ? start + item.selectRange[0]
        : item.caretOffset !== undefined
          ? start + item.caretOffset
          : start + item.snippet.length;
      const selEnd = item.selectRange
        ? start + item.selectRange[1]
        : selStart;

      requestAnimationFrame(() => {
        el.focus();
        try {
          el.setSelectionRange(selStart, selEnd);
        } catch {
          // Ignore selection errors on unsupported input types
        }
      });
      return;
    }

    onInsert?.(item.snippet);
    if (el) {
      requestAnimationFrame(() => el.focus());
    }
  }

  return (
    <div className="latex-toolbar-strip">
      <span className="latex-toolbar-label">
        {targetLabel ? `LaTeX (${targetLabel}):` : 'LaTeX:'}
      </span>
      {LATEX_SNIPPETS.map((s) => (
        <button
          key={s.label}
          type="button"
          title={s.title}
          className="latex-toolbar-btn"
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => handleClick(s)}
        >
          {s.label}
        </button>
      ))}
    </div>
  );
}

export function LatexLivePreview({
  text,
  imageSrc,
}: {
  text: string;
  imageSrc?: string;
}) {
  if (!text.trim() && !imageSrc) return null;
  return (
    <div
      style={{
        marginTop: '8px',
        padding: '10px 14px',
        borderRadius: '8px',
        border: '1px dashed var(--border)',
        background: 'var(--surface-muted)',
        fontSize: '0.92rem',
        lineHeight: 1.6,
      }}
    >
      <div
        style={{
          fontSize: '0.72rem',
          fontWeight: 600,
          color: 'var(--muted)',
          marginBottom: '4px',
          textTransform: 'uppercase',
          letterSpacing: '0.03em',
        }}
      >
        Xem trước hiển thị (LaTeX &amp; Hình ảnh)
      </div>
      <RichContent
        content={{
          text,
          ...(imageSrc ? { image: { src: imageSrc, alt: 'Hình minh họa câu hỏi' } } : {}),
        }}
      />
    </div>
  );
}
