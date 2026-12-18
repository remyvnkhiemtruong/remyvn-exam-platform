'use client';
import { Fragment, useEffect, useMemo, useState } from 'react';
import katex from 'katex';
import type { RichContent as Content } from '@/lib/types';
import { HSCAListeningPlayer } from '@/exam-clients/hsca/HSCAMedia';

type Segment = { type: 'text'; value: string } | { type: 'math'; value: string; display: boolean };

export type AudioPlaybackContext = {
  storageKeyPrefix?: string;
  userId?: string;
  simulation?: boolean;
};

export function stripLeadingPrefix(content: Content, pattern: RegExp): Content {
  if (content && typeof content.text === 'string' && pattern.test(content.text)) {
    return { ...content, text: content.text.replace(pattern, '') };
  }
  return content;
}

function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function isLikelyCurrencyBetweenDollars(expr: string): boolean {
  // Reject spans like "5 đến " or "50 và " caused by two dollar currency signs on one line
  const trimmed = expr.trim();
  if (!trimmed) return true;
  return /^\d[\d.,]*\s+[a-zA-ZÀ-ỹ]{2,}/.test(trimmed) && !/[\\^_=+*/<>()[\]{}]/.test(trimmed);
}

function parseMathSegments(input: unknown): Segment[] {
  if (typeof input !== 'string' || !input) return [];
  const segments: Segment[] = [];
  let textBuf = '';
  let i = 0;
  const n = input.length;

  const flushText = () => {
    if (textBuf) {
      segments.push({ type: 'text', value: textBuf });
      textBuf = '';
    }
  };

  while (i < n) {
    // Escaped dollar sign: \$ -> literal $
    if (input[i] === '\\' && input[i + 1] === '$') {
      textBuf += '$';
      i += 2;
      continue;
    }

    // Display math: $$...$$
    if (input[i] === '$' && input[i + 1] === '$') {
      let end = i + 2;
      while (end < n - 1) {
        if (input[end] === '\\' && input[end + 1] === '$') {
          end += 2;
          continue;
        }
        if (input[end] === '$' && input[end + 1] === '$') break;
        end++;
      }
      if (end < n - 1 && input[end] === '$' && input[end + 1] === '$') {
        const expr = input.slice(i + 2, end).trim();
        if (expr) {
          flushText();
          segments.push({ type: 'math', value: expr, display: true });
          i = end + 2;
          continue;
        }
      }
      textBuf += '$$';
      i += 2;
      continue;
    }

    // Display math: \[...\]
    if (input[i] === '\\' && input[i + 1] === '[') {
      const end = input.indexOf('\\]', i + 2);
      if (end !== -1) {
        const expr = input.slice(i + 2, end).trim();
        if (expr) {
          flushText();
          segments.push({ type: 'math', value: expr, display: true });
          i = end + 2;
          continue;
        }
      }
    }

    // Inline math: \(...\)
    if (input[i] === '\\' && input[i + 1] === '(') {
      const end = input.indexOf('\\)', i + 2);
      if (end !== -1) {
        const expr = input.slice(i + 2, end).trim();
        if (expr) {
          flushText();
          segments.push({ type: 'math', value: expr, display: false });
          i = end + 2;
          continue;
        }
      }
    }

    // Inline math: $...$ (single line, respects \$ inside)
    if (input[i] === '$') {
      let end = i + 1;
      let found = false;
      while (end < n) {
        if (input[end] === '\n') break;
        if (input[end] === '\\' && input[end + 1] === '$') {
          end += 2;
          continue;
        }
        if (input[end] === '$') {
          found = true;
          break;
        }
        end++;
      }
      if (found) {
        const rawExpr = input.slice(i + 1, end);
        const expr = rawExpr.trim();
        if (expr && !isLikelyCurrencyBetweenDollars(rawExpr)) {
          flushText();
          segments.push({ type: 'math', value: expr, display: false });
          i = end + 1;
          continue;
        }
      }
      textBuf += '$';
      i += 1;
      continue;
    }

    textBuf += input[i];
    i += 1;
  }

  flushText();
  return segments;
}

function renderLatex(expr: unknown, displayMode: boolean): string {
  if (typeof expr !== 'string') return '';
  try {
    return katex.renderToString(expr, {
      displayMode,
      throwOnError: false,
      trust: false,
      strict: 'ignore',
      output: 'htmlAndMathml',
      maxSize: 20,
      maxExpand: 500,
    });
  } catch {
    return escapeHtml(expr);
  }
}

function MathText({ text }: { text: string }) {
  const rendered = useMemo(() => {
    try {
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
    } catch {
      return <Fragment>{typeof text === 'string' ? text : ''}</Fragment>;
    }
  }, [text]);
  return <>{rendered}</>;
}

function isSafeImageSrc(src?: string): boolean {
  if (!src || src.includes('..')) return false;
  return (
    /^\/images\/[a-zA-Z0-9._/-]+$/i.test(src) ||
    /^\/api\/v1\/uploads\/[0-9a-f-]{36}\.(?:png|jpg|jpeg|webp|gif)$/i.test(src)
  );
}

export function isSafeAudioSrc(src?: string): boolean {
  if (!src || src.includes('..')) return false;
  return /^\/(?:audio\/[a-zA-Z0-9._/-]+|api\/v1\/uploads\/[0-9a-f-]{36}\.(?:mp3|wav|ogg|webm|m4a))$/i.test(
    src,
  );
}

function RichImage({ src, alt }: { src: string; alt: string }) {
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    setFailed(false);
  }, [src]);

  if (failed) {
    return (
      <span
        className="rich-image-fallback"
        style={{
          display: 'inline-block',
          marginTop: '8px',
          padding: '6px 10px',
          borderRadius: '6px',
          fontSize: '0.85rem',
          border: '1px dashed var(--border, #cbd5e1)',
          color: 'var(--muted, #64748b)',
        }}
      >
        Không tải được hình minh họa ({alt})
      </span>
    );
  }
  return (
    <img
      className="rich-image"
      src={src}
      alt={alt}
      loading="lazy"
      onError={() => setFailed(true)}
      style={{
        display: 'block',
        maxWidth: '100%',
        height: 'auto',
        borderRadius: '8px',
        marginTop: '10px',
        background: '#ffffff',
        padding: '4px',
      }}
    />
  );
}

export function RichContent({
  content,
  audioContext,
}: {
  content: Content;
  audioContext?: AudioPlaybackContext;
}) {
  const safeText = typeof content?.text === 'string' ? content.text : '';
  const formulaHtml = useMemo(
    () =>
      typeof content?.formula === 'string' && content.formula
        ? renderLatex(content.formula, true)
        : null,
    [content?.formula],
  );

  if (!content || typeof content !== 'object') return null;

  const audioStorageKey =
    content.audio?.src && audioContext?.storageKeyPrefix
      ? `${audioContext.storageKeyPrefix}:${content.audio.src}`
      : undefined;

  return (
    <>
      <span className="rich-text" style={{ whiteSpace: 'pre-wrap', overflowWrap: 'break-word' }}>
        <MathText text={safeText} />
      </span>
      {formulaHtml && (
        <span
          className="formula formula-block"
          style={{ display: 'block', overflowX: 'auto', maxWidth: '100%' }}
          dangerouslySetInnerHTML={{ __html: formulaHtml }}
        />
      )}
      {isSafeImageSrc(content.image?.src) && (
        <RichImage
          key={content.image!.src}
          src={content.image!.src}
          alt={content.image!.alt || 'Hình minh họa câu hỏi'}
        />
      )}
      {isSafeAudioSrc(content.audio?.src) && (
        <HSCAListeningPlayer
          src={content.audio!.src}
          title={content.audio!.title}
          maxPlays={content.audio!.maxPlays}
          storageKey={audioStorageKey}
          userId={audioContext?.userId}
          simulation={audioContext?.simulation}
        />
      )}
      {Array.isArray(content.table) && (
        <div className="table-scroll">
          <table>
            <tbody>
              {content.table.map((row, i) => (
                <tr key={i}>
                  {Array.isArray(row) &&
                    row.map((cell, j) => (
                      <td key={j}>
                        <MathText text={typeof cell === 'string' ? cell : String(cell ?? '')} />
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
