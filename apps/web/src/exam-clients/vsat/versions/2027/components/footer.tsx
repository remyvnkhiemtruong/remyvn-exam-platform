'use client';
import { useEffect, useRef } from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { useExamStore } from '@/stores/exam-store';
import { answerState, progress } from '../../../../../../../../packages/exam-core/src/index.ts';
export function goToQuestion(number: number) {
  useExamStore.getState().setCurrent(number);
  document.getElementById(`question-${number}`)?.scrollIntoView({
    behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth',
    block: 'start',
  });
}
export function VSATFooter({ sync }: { sync: string }) {
  const attempt = useExamStore((s) => s.attempt),
    answers = useExamStore((s) => s.answers),
    current = useExamStore((s) => s.current);
  const navRef = useRef<HTMLElement>(null);
  useEffect(() => {
    const active = navRef.current?.querySelector<HTMLElement>('.nav-question.current');
    active?.scrollIntoView({ inline: 'nearest', block: 'nearest', behavior: 'smooth' });
  }, [current]);
  if (!attempt) return null;
  const stats = progress(attempt.paper, answers);
  return (
    <footer className="vsat-footer">
      <button
        className="nav-arrow"
        aria-label="Câu trước"
        onClick={() => goToQuestion(Math.max(1, current - 1))}
      >
        <ChevronLeft size={19} />
      </button>
      <nav ref={navRef} className="question-navigator" aria-label="Điều hướng câu hỏi">
        {attempt.paper.questions.map((q) => {
          const answer = answers[q.id],
            state = answerState(q, answer);
          return (
            <button
              key={q.id}
              onClick={() => goToQuestion(q.number)}
              className={`nav-question ${state.toLowerCase()} ${answer?.flagged ? 'flagged' : ''} ${current === q.number ? 'current' : ''}`}
              aria-current={current === q.number ? 'true' : undefined}
              aria-label={`Câu ${q.number}, ${state === 'COMPLETE' ? 'đã hoàn thành' : state === 'PARTIAL' ? 'đã trả lời một phần' : 'chưa trả lời'}${answer?.flagged ? ', đánh dấu xem lại' : ''}`}
            >
              {q.number}
            </button>
          );
        })}
      </nav>
      <button
        className="nav-arrow"
        aria-label="Câu tiếp"
        onClick={() => goToQuestion(Math.min(stats.total, current + 1))}
      >
        <ChevronRight size={19} />
      </button>
      <div className="room-progress">
        <strong>
          Đã làm: {stats.completed}/{stats.total}
        </strong>
        <span className="sync-status" role="status" title={sync}>
          {sync}
        </span>
      </div>
    </footer>
  );
}
