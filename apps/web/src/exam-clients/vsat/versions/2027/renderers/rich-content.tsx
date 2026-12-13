import { Fragment, useMemo } from 'react';
import katex from 'katex';
import type { RichContent as Content } from '@/lib/types';

type Segment =
  | { type: 'text'; value: string }
  | { type: 'math'; value: string; display: boolean };

const MATH_REGEX = /(\$\$[\s\S]+?\$\$|\\\[[\s\S]+?\\\]|\\\([\s\S]+?\\\)|\$(?!\s)([^$\n]+?)(?<!\s)\$)/g;

function parseMathSegments(input: string): Segment[] {
  const segments: Segment[] = [];
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  MATH_REGEX.lastIndex = 0;
  while ((match = MATH_REGEX.exec(input)) !== null) {
    if (match.index > lastIndex) {
      segments.push({ type: 'text', value: input.slice(lastIndex, match.index) });
    }
    const token = match[0];
    if (token.startsWith('$$') && token.endsWith('$$')) {
      segments.push({ type: 'math', value: token.slice(2, -2).trim(), display: true });
    } else if (token.startsWith('\\[') && token.endsWith('\\]')) {
      segments.push({ type: 'math', value: token.slice(2, -2).trim(), display: true });
    } else if (token.startsWith('\\(') && token.endsWith('\\)')) {
      segments.push({ type: 'math', value: token.slice(2, -2).trim(), display: false });
    } else if (token.startsWith('$') && token.endsWith('$')) {
      segments.push({ type: 'math', value: token.slice(1, -1).trim(), display: false });
    }
    lastIndex = MATH_REGEX.lastIndex;
  }
  if (lastIndex < input.length) {
    segments.push({ type: 'text', value: input.slice(lastIndex) });
  }
  return segments;
}

function renderLatex(expr: string, displayMode: boolean): string {
  return katex.renderToString(expr, {
    displayMode,
    throwOnError: false,
    trust: false,
    strict: 'ignore',
    output: 'htmlAndMathml',
  });
}

function MathText({ text }: { text: string }) {
  const rendered = useMemo(() => {
    const segments = parseMathSegments(text);
    return segments.map((seg, idx) =>
      seg.type === 'text' ? (
        <Fragment key={idx}>{seg.value}</Fragment>
      ) : (
        <span
          key={idx}
          className={seg.display ? 'formula formula-block' : 'formula-inline'}
          dangerouslySetInnerHTML={{ __html: renderLatex(seg.value, seg.display) }}
        />
      ),
    );
  }, [text]);
  return <>{rendered}</>;
}

function isSafeImageSrc(src?: string): boolean {
  if (!src || src.includes('..')) return false;
  return (
    /^\/images\/[a-zA-Z0-9._/-]+$/.test(src) ||
    /^\/api\/v1\/uploads\/[0-9a-f-]{36}\.(?:png|jpg|jpeg|webp|gif)$/.test(src)
  );
}

export function RichContent({ content }: { content: Content }) {
  const formulaHtml = useMemo(
    () => (content.formula ? renderLatex(content.formula, true) : null),
    [content.formula],
  );
  return (
    <>
      <span className="rich-text" style={{ whiteSpace: 'pre-line' }}>
        <MathText text={content.text ?? ''} />
      </span>
      {formulaHtml && (
        <span
          className="formula"
          style={{ display: 'block', overflowX: 'auto', maxWidth: '100%' }}
          dangerouslySetInnerHTML={{ __html: formulaHtml }}
        />
      )}
      {isSafeImageSrc(content.image?.src) && (
        <img
          src={content.image!.src}
          alt={content.image!.alt || 'Hình minh họa câu hỏi'}
          loading="lazy"
          style={{ maxWidth: '100%', height: 'auto', borderRadius: '8px', marginTop: '8px' }}
        />
      )}
      {content.table && (
        <div className="table-scroll">
          <table>
            <tbody>
              {content.table.map((row, i) => (
                <tr key={i}>
                  {row.map((cell, j) => (
                    <td key={j}>
                      <MathText text={cell} />
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}
