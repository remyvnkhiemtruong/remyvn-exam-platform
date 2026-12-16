'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useQuery } from '@tanstack/react-query';
import { api } from '@/lib/api';
import { useUser } from '@/components/providers';
import { Failure } from '@/components/common';
import { FirstLoginPasswordModal } from '@/components/first-login-password-modal';
import { GoogleLinkModal } from '@/components/google-link-modal';
import { AttemptReview } from './attempt-review';
import { ESSAY_PARAGRAPH_RUBRIC } from '../../../../../packages/exam-config/src/index';
import type { Result } from '@/lib/types';

function getRubricDescriptor(criterionId: string, level: number): string {
  const crit = ESSAY_PARAGRAPH_RUBRIC.criteria.find((c) => c.id === criterionId);
  return crit?.levels.find((l) => l.level === level)?.description ?? '';
}
import '@/design-system/tokens.css';
import '@/design-system/portal.css';

export function Results({ attemptId }: { attemptId: string }) {
  const user = useUser();
  const pathname = usePathname();
  const [showReview, setShowReview] = useState(false);

  useEffect(() => {
    if (typeof document !== 'undefined' && document.fullscreenElement) {
      void document.exitFullscreen().catch(() => undefined);
    }
  }, []);

  const isStaff = Boolean(
    user.data?.roles.includes('ADMIN') || user.data?.roles.includes('TEACHER'),
  );
  const exitHref = isStaff ? '/admin' : '/contests';

  const result = useQuery({
    queryKey: ['result', attemptId],
    queryFn: () => api<Result>(`/attempts/${attemptId}/result`),
    enabled: !!user.data && !user.data.mustChangePassword && !user.data.mustLinkGoogle,
    retry: false,
  });

  if (user.data?.mustChangePassword || user.data?.mustLinkGoogle) {
    return (
      <div className="portal-shell results-viewport">
        <FirstLoginPasswordModal user={user.data} />
        <GoogleLinkModal user={user.data} />
      </div>
    );
  }

  if (user.isPending || (user.data && result.isPending)) {
    return (
      <div className="portal-shell results-viewport" role="status">
        Đang tải kết quả...
      </div>
    );
  }

  if (!user.data) {
    return (
      <div className="portal-shell results-viewport">
        <div style={{ textAlign: 'center', display: 'grid', gap: '14px' }}>
          <h1>Kết quả cá nhân</h1>
          <Link
            className="button button-primary"
            href={`/login?next=${encodeURIComponent(pathname || '/contests')}`}
          >
            Đăng nhập để xem kết quả
          </Link>
        </div>
      </div>
    );
  }

  if (result.error || !result.data) {
    return (
      <div className="portal-shell results-viewport">
        <div style={{ width: '100%', maxWidth: '480px', display: 'grid', gap: '16px' }}>
          <Failure
            message={result.error?.message ?? 'Chưa có kết quả.'}
            onRetry={() => void result.refetch()}
          />
          <div style={{ textAlign: 'center' }}>
            <Link className="button button-secondary" href={exitHref}>
              Thoát
            </Link>
          </div>
        </div>
      </div>
    );
  }

  const r = result.data;
  if (showReview && r.canReview) {
    return (
      <AttemptReview
        attemptId={attemptId}
        result={r}
        onBack={() => setShowReview(false)}
        exitHref={exitHref}
      />
    );
  }
  const finalScore = r.grade.totalPoints ?? r.grade.autoPoints ?? 0;
  const gradedEssays = (r.essayFeedback ?? []).filter(
    (item) => item.points !== null || item.comment.trim().length > 0,
  );
  const essayPointsTotal =
    Math.round(gradedEssays.reduce((sum, item) => sum + (item.points ?? 0), 0) * 100) / 100;
  const essayMaxTotal =
    Math.round((r.essayFeedback ?? []).reduce((sum, item) => sum + item.maxPoints, 0) * 100) / 100;
  const hasAnyEssayFeedback = gradedEssays.length > 0;
  const hasObjectivePart =
    r.grade.autoPoints > 0 || r.grade.maxPoints > essayMaxTotal;

  return (
    <div className="portal-shell results-viewport">
      <div style={{ width: '100%', maxWidth: hasAnyEssayFeedback ? '560px' : '460px' }}>
        <section
          className="vsat-result-card"
          style={hasAnyEssayFeedback ? { maxWidth: '560px' } : undefined}
          aria-label="Thông tin thí sinh và điểm thi"
        >
          <h2>Thông tin thí sinh</h2>
          <p className="vsat-result-meta">Tên đăng nhập: {user.data.username}</p>
          <p className="vsat-result-meta">Họ và tên: {user.data.fullName}</p>
          {r.grade.pendingManual ? (
            <>
              <div className="vsat-result-score">Chờ chấm bài tự luận</div>
              {r.grade.autoPoints > 0 && (
                <p className="vsat-result-note">
                  Điểm phần trắc nghiệm: {r.grade.autoPoints} điểm
                </p>
              )}
            </>
          ) : (
            <>
              <div className="vsat-result-score">Điểm thi: {finalScore} điểm</div>
              {hasAnyEssayFeedback && (
                <p className="vsat-result-note">
                  {hasObjectivePart
                    ? `Trắc nghiệm: ${r.grade.autoPoints} điểm · Tự luận: ${essayPointsTotal}/${essayMaxTotal} điểm`
                    : `Điểm tự luận: ${essayPointsTotal}/${essayMaxTotal} điểm`}
                </p>
              )}
            </>
          )}

          {hasAnyEssayFeedback && (
            <div className="vsat-essay-feedback-list" aria-label="Kết quả và nhận xét bài tự luận">
              <div className="vsat-essay-feedback-title">Chấm điểm & Nhận xét bài tự luận</div>
              {gradedEssays.map((item) => (
                <div key={item.questionId} className="vsat-essay-feedback-item">
                  <div className="vsat-essay-feedback-head">
                    <span>Câu {item.number}</span>
                    <strong>
                      {item.points !== null
                        ? `${item.points} / ${item.maxPoints} điểm`
                        : 'Chờ chấm'}
                    </strong>
                  </div>
                  {item.rubric && item.rubric.items.length > 0 && (
                    <div className="student-rubric-breakdown">
                      <div className="student-rubric-band">
                        <span>Chi tiết chấm Rubric</span>
                        <strong>{item.rubric.bandLabel}</strong>
                      </div>
                      <ul className="student-rubric-rows">
                        {item.rubric.items.map((ri) => {
                          const desc = getRubricDescriptor(ri.criterionId, ri.level);
                          return (
                            <li key={ri.criterionId} className="student-rubric-row-item">
                              <div className="student-rubric-row-top">
                                <span>{ri.criterionTitle}</span>
                                <span>
                                  {ri.levelLabel} · <strong>{ri.points}/{ri.maxPoints}đ</strong>
                                </span>
                              </div>
                              {desc && <div className="student-rubric-row-desc">{desc}</div>}
                            </li>
                          );
                        })}
                      </ul>
                    </div>
                  )}
                  {item.comment.trim() && (
                    <div className="vsat-essay-feedback-comment">{item.comment}</div>
                  )}
                  {item.studentAnswer && item.studentAnswer.trim().length > 0 && (
                    <details className="student-rubric-answer-toggle">
                      <summary>Xem lại bài viết của bạn</summary>
                      <div className="student-rubric-answer-body">{item.studentAnswer}</div>
                    </details>
                  )}
                </div>
              ))}
            </div>
          )}
        </section>
        <div
          className="vsat-result-exit-row"
          style={{
            display: 'flex',
            justifyContent: 'center',
            alignItems: 'center',
            gap: '10px',
            flexWrap: 'wrap',
            marginTop: '20px',
          }}
        >
          {r.canReview && (
            <button
              type="button"
              className="button button-primary"
              onClick={() => setShowReview(true)}
            >
              Xem lại bài làm
            </button>
          )}
          <Link className="button button-secondary" href={exitHref}>
            Thoát
          </Link>
        </div>
        {!r.canReview && (
          <p
            className="vsat-result-note"
            style={{ textAlign: 'center', marginTop: '8px' }}
          >
            Đáp án và lời giải chi tiết sẽ hiển thị sau khi giáo viên hoặc quản trị viên công bố.
          </p>
        )}
      </div>
    </div>
  );
}
