'use client';

import { RichContent } from '@/exam-clients/vsat/versions/2027/renderers/rich-content';

const LATEX_SNIPPETS: Array<{ label: string; snippet: string; title: string }> = [
  { label: 'a/b', snippet: '$\\frac{a}{b}$', title: 'Phân số' },
  { label: '√x', snippet: '$\\sqrt{x}$', title: 'Căn bậc hai' },
  { label: 'x²', snippet: '$x^{2}$', title: 'Lũy thừa' },
  { label: 'H₂O', snippet: '$\\text{H}_{2}\\text{O}$', title: 'Chỉ số hóa học' },
  { label: '∫', snippet: '$\\int_{a}^{b} f(x)\\,dx$', title: 'Tích phân' },
  { label: '∑', snippet: '$\\sum_{i=1}^{n} a_i$', title: 'Tổng' },
  { label: 'lim', snippet: '$\\lim_{x \\to 0}$', title: 'Giới hạn' },
  { label: 'a⃗', snippet: '$\\vec{a}$', title: 'Vectơ' },
  { label: '→', snippet: '$\\xrightarrow{t^\\circ}$', title: 'Phản ứng hóa học' },
  { label: '≤', snippet: '$\\le$', title: 'Nhỏ hơn hoặc bằng' },
  { label: '≥', snippet: '$\\ge$', title: 'Lớn hơn hoặc bằng' },
  { label: 'π', snippet: '$\\pi$', title: 'Số pi' },
  { label: 'α', snippet: '$\\alpha$', title: 'Ký hiệu alpha' },
  { label: 'Khối $$', snippet: '\n$$\n\n$$\n', title: 'Công thức khối căn giữa' },
];

export function LatexToolbar({
  onInsert,
}: {
  onInsert: (snippet: string) => void;
}) {
  return (
    <div
      style={{
        display: 'flex',
        flexWrap: 'wrap',
        alignItems: 'center',
        gap: '6px',
        marginBottom: '6px',
      }}
    >
      <span style={{ fontSize: '0.75rem', fontWeight: 600, color: 'var(--muted)' }}>
        Chèn LaTeX:
      </span>
      {LATEX_SNIPPETS.map((s) => (
        <button
          key={s.label}
          type="button"
          title={s.title}
          className="button button-secondary button-small"
          style={{ padding: '2px 8px', minHeight: '26px', fontSize: '0.78rem' }}
          onClick={() => onInsert(s.snippet)}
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
        Xem trước hiển thị (LaTeX & Hình ảnh)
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
