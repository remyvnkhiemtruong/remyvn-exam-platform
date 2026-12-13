'use client';
import type { AnswerValue, Passage, Question, RichContent as RichContentData } from '@/lib/types';
import { wordCount } from '../../../../../../../../packages/exam-core/src/index.ts';
import { RichContent } from './rich-content';

function stripLeadingPrefix(content: RichContentData, pattern: RegExp): RichContentData {
  if (content.text && pattern.test(content.text)) {
    return { ...content, text: content.text.replace(pattern, '') };
  }
  return content;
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
                <td key={String(choice)}>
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
                </td>
              ))}
              <td>
                <strong>{i + 1}. </strong>
                <RichContent content={stripLeadingPrefix(statement, /^\s*(?:\d+|[a-dA-D])[.)]\s+/)} />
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
            <RichContent content={stripLeadingPrefix(o.content, /^\s*[A-Da-d][.)]\s+/)} />
          </span>
        </label>
      ))}
    </fieldset>
  );
}
export function VSATMatchingDropdown({ question: q, value, onChange, disabled }: RendererProps) {
  const items = q.items ?? [];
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
            {Array.from({ length: Math.max(q.items!.length, q.options!.length) }, (_, i) => (
              <tr key={i}>
                <td>
                  {q.items![i] && (
                    <>
                      <strong>{i + 1}. </strong>
                      <RichContent content={q.items![i]!} />
                    </>
                  )}
                </td>
                <td>
                  {q.options![i] && (
                    <>
                      <strong>{q.options![i]!.id}. </strong>
                      <RichContent content={q.options![i]!.content} />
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
        {q.items!.map((_, i) => (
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
              {q.options!.map((o) => (
                <option value={o.id} key={o.id}>
                  {o.id}. {o.content.text}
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
    <label className="short-answer">
      Câu trả lời:
      <input
        disabled={disabled}
        aria-label={`Trả lời ngắn câu ${q.number}`}
        type="text"
        inputMode={q.input?.kind === 'NUMBER' ? 'decimal' : 'text'}
        value={typeof value === 'string' ? value : ''}
        maxLength={q.input?.maxLength ?? 200}
        onChange={(e) => onChange(e.target.value)}
        autoComplete="off"
      />
    </label>
  );
}
export function VSATEssayEditor({ question: q, value, onChange, disabled }: RendererProps) {
  const text = typeof value === 'string' ? value : '';
  return (
    <div className="essay-editor">
      <textarea
        disabled={disabled}
        aria-label={`Bài tự luận câu ${q.number}`}
        placeholder="Viết đoạn văn của bạn tại đây..."
        value={text}
        maxLength={q.input?.maxLength ?? 20000}
        onChange={(e) => onChange(e.target.value)}
      />
      <div className="word-count" aria-live="off">
        {wordCount(text)} chữ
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
