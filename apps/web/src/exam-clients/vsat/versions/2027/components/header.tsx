'use client';
import { memo, useEffect, useState, type RefObject } from 'react';
import { Hourglass } from 'lucide-react';
import type { Attempt } from '@/lib/types';
import { formatExamCode, MODE_LABELS } from '../../../../../../../../packages/exam-config/src/index.ts';
import { formatTime } from '../../../../../../../../packages/exam-core/src/index.ts';

function VSATTimer({ getRemaining }: { getRemaining: () => number }) {
  const [seconds, setSeconds] = useState<number>(() => getRemaining());

  useEffect(() => {
    setSeconds(getRemaining());
    const id = setInterval(() => {
      const next = getRemaining();
      setSeconds((prev) => (prev === next ? prev : next));
    }, 500);
    return () => clearInterval(id);
  }, [getRemaining]);

  return (
    <div
      role="timer"
      aria-label={`Thời gian còn lại ${formatTime(seconds)}`}
      className={seconds < 300 ? 'room-timer urgent' : 'room-timer'}
    >
      <Hourglass size={18} aria-hidden="true" />
      {formatTime(seconds)}
    </div>
  );
}

export const VSATHeader = memo(function VSATHeader({
  attempt,
  getRemaining,
  onSubmit,
  onBack,
  disabled,
  headerRef,
}: {
  attempt: Attempt;
  getRemaining: () => number;
  onSubmit: () => void;
  onBack: () => void;
  disabled: boolean;
  headerRef?: RefObject<HTMLElement | null>;
}) {
  return (
    <header ref={headerRef} className="vsat-header">
      <div className="candidate-fields">
        <div>
          <strong>Ca thi:</strong>
          <span>
            {MODE_LABELS[attempt.mode] ?? 'Luyện tập'} ·{' '}
            {new Date(attempt.startedAt).toLocaleDateString('vi-VN')}
          </span>
        </div>
        <div>
          <strong>Tên bài thi:</strong>
          <span>
            {formatExamCode(attempt.exam.typeCode)} · {attempt.exam.year}
          </span>
        </div>
      </div>
      <div className="candidate-name">
        <strong>Họ và tên:</strong>
        <span title={attempt.candidate.fullName}>{attempt.candidate.fullName}</span>
      </div>
      <div className="room-header-actions">
        <button type="button" className="room-back" onClick={onBack}>
          ← Quay lại
        </button>
        <div className="room-subject" title={attempt.exam.subjectName}>
          <small>MÔN THI</small>
          <strong>{attempt.exam.subjectName}</strong>
        </div>
        <VSATTimer getRemaining={getRemaining} />
        <button type="button" className="room-submit" disabled={disabled} onClick={onSubmit}>
          NỘP BÀI
        </button>
      </div>
    </header>
  );
});
