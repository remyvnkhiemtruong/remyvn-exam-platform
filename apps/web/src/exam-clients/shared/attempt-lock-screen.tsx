'use client';

import { useState } from 'react';
import Link from 'next/link';
import { resumePracticeAttempt, type AttemptControlLockState } from './attempt-lock';

export function AttemptLockScreen({
  title,
  attemptId,
  slug,
  lockState,
  onResumed,
}: {
  title: string;
  attemptId: string;
  slug: string;
  lockState: AttemptControlLockState;
  onResumed: () => void;
}) {
  const [resuming, setResuming] = useState(false);
  const [resumeError, setResumeError] = useState('');

  async function handleResume() {
    if (resuming) return;
    setResuming(true);
    setResumeError('');
    try {
      await resumePracticeAttempt(attemptId);
      onResumed();
    } catch (e) {
      setResumeError(e instanceof Error ? e.message : 'Không thể chuyển quyền tiếp tục làm bài.');
    } finally {
      setResuming(false);
    }
  }

  return (
    <div className="room-loading" role="alert">
      <h1>{title}</h1>
      <p>{lockState.message}</p>
      {!lockState.canSelfResume && (
        <p style={{ marginTop: '8px', fontSize: '13px', color: '#475569', lineHeight: 1.5 }}>
          Nếu thiết bị cũ gặp sự cố trong khi làm bài chính thức, vui lòng liên hệ giáo viên hoặc
          giám thị để duyệt yêu cầu chuyển thiết bị. Thời hạn làm bài gốc không thay đổi.
        </p>
      )}
      {resumeError && (
        <p role="alert" style={{ marginTop: '10px', color: '#b91c1c', fontSize: '13px' }}>
          {resumeError}
        </p>
      )}
      <div style={{ display: 'flex', gap: '10px', flexWrap: 'wrap', marginTop: '14px' }}>
        {lockState.canSelfResume && (
          <button
            type="button"
            className="button button-primary button-small"
            disabled={resuming}
            onClick={() => void handleResume()}
          >
            {resuming ? 'Đang chuyển phiên...' : 'Tiếp tục làm bài trên máy này'}
          </button>
        )}
        <button
          type="button"
          className={
            lockState.canSelfResume
              ? 'button button-secondary button-small'
              : 'button button-primary button-small'
          }
          onClick={() => window.location.reload()}
        >
          Thử lại
        </button>
        <Link
          className="button button-secondary button-small"
          href={`/login?next=${encodeURIComponent(`/${slug}/exam-room/${attemptId}`)}`}
        >
          Đăng nhập
        </Link>
        <Link className="button button-secondary button-small" href="/contests">
          Quay lại kỳ thi
        </Link>
      </div>
    </div>
  );
}
