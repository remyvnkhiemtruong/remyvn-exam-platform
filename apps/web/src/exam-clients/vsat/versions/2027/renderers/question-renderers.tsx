'use client';
import type { AnswerValue, Passage, Question } from '@/lib/types';
import { wordCount } from '../../../../../../../../packages/exam-core/src/index.ts';
import { RichContent, stripLeadingPrefix } from './rich-content';

const STATEMENT_PREFIX_RE =
  /^\s*(?:(?:\d+|[a-zA-Z])[.):]|\((?:\d+|[a-zA-Z])\)(?:[.:]|(?!\s+(?:(?:và|hoặc|or|and)(?:\s|$)|[+=*/\-<>])))|ý\s*\d+\s*[:.)])\s+(?=\S)/i;
const OPTION_PREFIX_RE =
  /^\s*(?:[A-Ha-h][.):]|\([A-Ha-h]\)(?:[.:]|(?!\s+(?:(?:và|hoặc|or|and)(?:\s|$)|[+=*/\-<>]))))\s+(?=\S)/i;

function cleanSelectLabel(id: string, rawText?: string): string {
  const stripped = (rawText ?? '').replace(OPTION_PREFIX_RE, '').trim();
  if (!stripped || /[$\\]/.test(stripped)) {
    return `${id}. Phương án ${id}`;
  }
  const concise = stripped.length > 56 ? `${stripped.slice(0, 53)}...` : stripped;
  return `${id}. ${concise}`;
}

export interface RendererProps {
  question: Question;
  value: AnswerValue;
  onChange: (value: AnswerValue) => void;
  disabled: boolean;
}

export function VSATTrueFalseTable({ question: q, value, onChange, disabled }: RendererProps) {
  const statements = q.statements ?? [];
  const values: (boolean | null)[] = Array.from({ length: statements.length }, (_, idx) =>
    Array.isArray(value) && typeof value[idx] === 'boolean' ? value[idx] : null,
  );
  return (
    <div className="table-scroll">
      <table className="tf-table">
        <thead>
          <tr>
            <th scope="col">Đúng</th>
            <th scope="col">Sai</th>
            <th scope="col">Mệnh đề</th>
          </tr>
        </thead>
        <tbody>
          {statements.map((statement, i) => (
            <tr key={i}>
              {[true, false].map((choice) => (
                <td key={String(choice)} className="tf-radio-td">
                  <label className="tf-radio-cell">
                    <input
                      type="radio"
                      name={`${q.id}-${i}`}
                      aria-label={`Câu ${q.number}, ý ${i + 1}: ${choice ? 'Đúng' : 'Sai'}`}
                      checked={values[i] === choice}
                      disabled={disabled}
                      onChange={() => {
                        const next = [...values];
                        next[i] = choice;
                        onChange(next);
                      }}
                    />
                  </label>
                </td>
              ))}
              <td>
                <strong>{i + 1}. </strong>
                <RichContent content={stripLeadingPrefix(statement, STATEMENT_PREFIX_RE)} />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function VSATSingleChoice({ question: q, value, onChange, disabled }: RendererProps) {
  const options = q.options ?? [];
  return (
    <fieldset className="single-choice" disabled={disabled}>
      <legend className="sr-only">Đáp án câu {q.number}</legend>
      {options.map((o) => (
        <label key={o.id}>
          <input
            type="radio"
            name={q.id}
            value={o.id}
            checked={value === o.id}
            onChange={() => onChange(o.id)}
          />
          <span>
            <strong>{o.id}. </strong>
            <RichContent content={stripLeadingPrefix(o.content, OPTION_PREFIX_RE)} />
          </span>
        </label>
      ))}
    </fieldset>
  );
}

export function VSATMatchingDropdown({ question: q, value, onChange, disabled }: RendererProps) {
  const items = q.items ?? [];
  const options = q.options ?? [];
  const values: (string | null)[] = Array.from({ length: items.length }, (_, idx) =>
    Array.isArray(value) && typeof value[idx] === 'string' ? value[idx] : null,
  );
  return (
    <>
      <div className="table-scroll">
        <table className="matching-table">
          <thead className="sr-only">
            <tr>
              <th>Ý cần ghép</th>
              <th>Phương án</th>
            </tr>
          </thead>
          <tbody>
            {Array.from({ length: Math.max(items.length, options.length) }, (_, i) => (
              <tr key={i}>
                <td>
                  {items[i] && (
                    <>
                      <strong>{i + 1}. </strong>
                      <RichContent content={stripLeadingPrefix(items[i]!, STATEMENT_PREFIX_RE)} />
                    </>
                  )}
                </td>
                <td>
                  {options[i] && (
                    <>
                      <strong>{options[i]!.id}. </strong>
                      <RichContent
                        content={stripLeadingPrefix(options[i]!.content, OPTION_PREFIX_RE)}
                      />
                    </>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <strong className="answer-label">Đáp án:</strong>
      <div className="matching-inputs">
        {items.map((_, i) => (
          <label key={i}>
            Ý {i + 1}:
            <select
              disabled={disabled}
              aria-label={`Câu ${q.number}, ý ${i + 1}`}
              value={typeof values[i] === 'string' ? (values[i] as string) : ''}
              onChange={(e) => {
                const next = [...values];
                next[i] = e.target.value || null;
                onChange(next);
              }}
            >
              <option value="">Chọn đáp án</option>
              {options.map((o) => (
                <option value={o.id} key={o.id}>
                  {cleanSelectLabel(o.id, o.content.text)}
                </option>
              ))}
            </select>
          </label>
        ))}
      </div>
    </>
  );
}

export function VSATShortAnswer({ question: q, value, onChange, disabled }: RendererProps) {
  return (
    <div className="short-answer-wrap">
      <label className="short-answer">
        Câu trả lời:
        <input
          disabled={disabled}
          aria-label={`Trả lời ngắn câu ${q.number}`}
          type="text"
          inputMode={q.input?.kind === 'NUMBER' ? 'decimal' : 'text'}
          placeholder={q.input?.kind === 'NUMBER' ? 'VD: -2,5 hoặc 3/4' : 'Nhập đáp án ngắn...'}
          value={typeof value === 'string' ? value : ''}
          maxLength={q.input?.maxLength ?? 200}
          onChange={(e) => onChange(e.target.value)}
          autoComplete="off"
        />
      </label>
      {q.input?.kind === 'NUMBER' && (
        <p className="short-answer-hint">Nhập số nguyên, số thập phân hoặc phân số (VD: 12, -0.5, 3/4).</p>
      )}
    </div>
  );
}

export function VSATEssayEditor({ question: q, value, onChange, disabled }: RendererProps) {
  const text = typeof value === 'string' ? value : '';
  const maxLength = q.input?.maxLength ?? 20000;
  return (
    <div className="essay-editor">
      <textarea
        disabled={disabled}
        aria-label={`Bài tự luận câu ${q.number}`}
        placeholder="Viết bài làm tự luận của bạn tại đây..."
        value={text}
        maxLength={maxLength}
        onChange={(e) => onChange(e.target.value)}
      />
      <div className="word-count" aria-live="off">
        {wordCount(text)} từ · {text.length}/{maxLength} ký tự
      </div>
    </div>
  );
}

export function VSATReadingPassage({ passage }: { passage: Passage }) {
  return (
    <div className="reading-passage">
      <strong>
        <em>{passage.instruction}</em>
      </strong>
      <blockquote>
        <RichContent content={passage.content} />
      </blockquote>
      {passage.citation && <p className="passage-citation">{passage.citation}</p>}
    </div>
  );
}

export const VSATQuestionGroup = VSATReadingPassage;
