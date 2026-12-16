'use client';
import { Hourglass } from 'lucide-react';
import type { Attempt } from '@/lib/types';
import { formatExamCode, MODE_LABELS } from '../../../../../../../../packages/exam-config/src/index.ts';
import { formatTime } from '../../../../../../../../packages/exam-core/src/index.ts';
export function VSATHeader({
  attempt,
  seconds,
  onSubmit,
  onBack,
  disabled,
}: {
  attempt: Attempt;
  seconds: number;
  onSubmit: () => void;
  onBack: () => void;
  disabled: boolean;
}) {
  return (
    <header className="vsat-header">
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
        <span>{attempt.candidate.fullName}</span>
      </div>
      <div className="room-header-actions">
        <button type="button" className="room-back" onClick={onBack}>
          ← Quay lại
        </button>
        <div className="room-subject">
          <small>MÔN THI</small>
          <strong>{attempt.exam.subjectName}</strong>
        </div>
        <div
          role="timer"
          aria-label={`Thời gian còn lại ${formatTime(seconds)}`}
          className={seconds < 300 ? 'room-timer urgent' : 'room-timer'}
        >
          <Hourglass size={18} aria-hidden="true" />
          {formatTime(seconds)}
        </div>
        <button type="button" className="room-submit" disabled={disabled} onClick={onSubmit}>
          NỘP BÀI
        </button>
      </div>
    </header>
  );
}
