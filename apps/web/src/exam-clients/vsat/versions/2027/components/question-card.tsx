'use client';
import { memo, useMemo } from 'react';
import { Lightbulb } from 'lucide-react';
import { useExamStore } from '@/stores/exam-store';
import type { Question } from '@/lib/types';
import { RichContent, stripLeadingPrefix } from '../renderers/rich-content';
import {
  PracticeQuestionDoubt,
  type PracticeQuestionThread,
} from '@/components/practice-question-doubt';
import {
  VSATTrueFalseTable,
  VSATSingleChoice,
  VSATMatchingDropdown,
  VSATShortAnswer,
  VSATEssayEditor,
} from '../renderers/question-renderers';

const PROMPT_PREFIX_RE = /^\s*(?:(?:câu|bài)\s*(?:hỏi\s*)?\d+\s*[:.)\-–—]\s*|\d+\s*[.)]\s+)/i;

const renderers = {
  TRUE_FALSE: VSATTrueFalseTable,
  SINGLE_CHOICE: VSATSingleChoice,
  MATCHING: VSATMatchingDropdown,
  SHORT_ANSWER: VSATShortAnswer,
  ESSAY: VSATEssayEditor,
};

export const VSATQuestionCard = memo(function VSATQuestionCard({
  question: q,
  attemptId,
  userId,
  controlVersion,
  simulation,
  submitting,
  practiceAttemptId,
  existingDoubt,
  onDoubtSent,
}: {
  question: Question;
  attemptId?: string;
  userId?: string;
  controlVersion?: number;
  simulation?: boolean;
  submitting: boolean;
  practiceAttemptId?: string;
  existingDoubt?: PracticeQuestionThread | null;
  onDoubtSent?: (thread: PracticeQuestionThread) => void;
}) {
  const answer = useExamStore((s) => s.answers[q.id]);
  const locked = useExamStore((s) => s.locked);
  const change = useExamStore((s) => s.answer);
  const flag = useExamStore((s) => s.flag);
  const Renderer = renderers[q.kind];

  const audioContext = useMemo(
    () =>
      attemptId
        ? {
            storageKeyPrefix: userId ? `${userId}:${attemptId}:${q.id}` : `${attemptId}:${q.id}`,
            userId,
            simulation,
          }
        : undefined,
    [attemptId, userId, q.id, simulation],
  );

  return (
    <article
      id={`question-${q.number}`}
      data-question={q.number}
      className={`question-card ${q.kind === 'ESSAY' ? 'essay-card' : ''}`}
      aria-labelledby={`heading-${q.id}`}
    >
      <div className="question-heading">
        <h2 id={`heading-${q.id}`}>
          Câu {q.number}
          {q.kind === 'ESSAY' ? '' : '.'}
        </h2>
        <div>
          <button
            type="button"
            title="Đánh dấu xem lại"
            aria-label={`Đánh dấu câu ${q.number} xem lại`}
            aria-pressed={answer?.flagged ?? false}
            disabled={locked || submitting}
            onClick={() => flag(q.id)}
          >
            <Lightbulb size={17} fill={answer?.flagged ? '#ffc634' : 'none'} />
          </button>
          {q.kind === 'ESSAY' && (
            <span className="essay-label">{q.input?.kind === 'AUDIO' ? 'Bài nói' : 'Tự luận'}</span>
          )}
        </div>
      </div>
      <div className="question-body">
        <div className="question-prompt">
          <RichContent
            content={stripLeadingPrefix(q.prompt, PROMPT_PREFIX_RE)}
            audioContext={audioContext}
          />
        </div>
        <Renderer
          question={q}
          value={answer?.value ?? null}
          onChange={(v) => change(q.id, v)}
          disabled={locked || submitting}
          attemptId={attemptId}
          controlVersion={controlVersion}
          audioContext={audioContext}
        />
        {practiceAttemptId && onDoubtSent && (
          <PracticeQuestionDoubt
            attemptId={practiceAttemptId}
            questionId={q.id}
            questionNumber={q.number}
            existingThread={existingDoubt}
            onSent={onDoubtSent}
          />
        )}
      </div>
    </article>
  );
});
