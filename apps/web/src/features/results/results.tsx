'use client';

import { useEffect } from 'react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useQuery } from '@tanstack/react-query';
import { api } from '@/lib/api';
import { useUser } from '@/components/providers';
import { Failure } from '@/components/common';
import { FirstLoginPasswordModal } from '@/components/first-login-password-modal';
import { GoogleLinkModal } from '@/components/google-link-modal';
import type { Result } from '@/lib/types';
import '@/design-system/tokens.css';
import '@/design-system/portal.css';

export function Results({ attemptId }: { attemptId: string }) {
  const user = useUser();
  const pathname = usePathname();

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
      <div
        className="portal-shell"
        style={{
          minHeight: '100dvh',
          background: 'var(--background)',
          color: 'var(--text)',
        }}
      >
        <FirstLoginPasswordModal user={user.data} />
        <GoogleLinkModal user={user.data} />
      </div>
    );
  }

  if (user.isPending || (user.data && result.isPending)) {
    return (
      <div
        className="portal-shell"
        role="status"
        style={{
          minHeight: '100dvh',
          display: 'grid',
          placeItems: 'center',
          background: 'var(--background)',
          color: 'var(--text)',
        }}
      >
        Đang tải kết quả...
      </div>
    );
  }

  if (!user.data) {
    return (
      <div
        className="portal-shell"
        style={{
          minHeight: '100dvh',
          display: 'grid',
          placeItems: 'center',
          padding: '24px',
          background: 'var(--background)',
          color: 'var(--text)',
        }}
      >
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
      <div
        className="portal-shell"
        style={{
          minHeight: '100dvh',
          display: 'grid',
          placeItems: 'center',
          padding: '24px',
          background: 'var(--background)',
          color: 'var(--text)',
        }}
      >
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
    <div
      className="portal-shell"
      style={{
        minHeight: '100dvh',
        display: 'grid',
        placeItems: 'center',
        padding: '24px',
        background: 'var(--background)',
        color: 'var(--text)',
      }}
    >
      <div style={{ width: '100%', maxWidth: hasAnyEssayFeedback ? '600px' : '480px' }}>
        <section
          className="vsat-result-card"
          style={hasAnyEssayFeedback ? { maxWidth: '600px' } : undefined}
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
                  {item.comment.trim() ? (
                    <div className="vsat-essay-feedback-comment">{item.comment}</div>
                  ) : (
                    <div className="vsat-essay-feedback-empty">Chưa có nhận xét bổ sung.</div>
                  )}
                </div>
              ))}
            </div>
          )}
        </section>
        <div className="vsat-result-exit-row" style={{ textAlign: 'center', marginTop: '20px' }}>
          <Link className="button vsat-exit-button" href={exitHref}>
            Thoát
          </Link>
        </div>
      </div>
    </div>
  );
}
