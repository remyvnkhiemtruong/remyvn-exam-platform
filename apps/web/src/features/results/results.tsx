'use client';

import Link from 'next/link';
import { useQuery } from '@tanstack/react-query';
import { api } from '@/lib/api';
import { useUser } from '@/components/providers';
import { Failure } from '@/components/common';
import type { Result } from '@/lib/types';
import '@/design-system/tokens.css';
import '@/design-system/portal.css';

export function Results({ attemptId }: { attemptId: string }) {
  const user = useUser();
  const result = useQuery({
    queryKey: ['result', attemptId],
    queryFn: () => api<Result>(`/attempts/${attemptId}/result`),
    enabled: !!user.data,
    retry: false,
  });

  if (user.isPending || (user.data && result.isPending)) {
    return (
      <div
        className="portal-shell"
        role="status"
        style={{
          minHeight: '100vh',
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
          minHeight: '100vh',
          display: 'grid',
          placeItems: 'center',
          padding: '24px',
          background: 'var(--background)',
          color: 'var(--text)',
        }}
      >
        <div style={{ textAlign: 'center' }}>
          <h1>Kết quả cá nhân</h1>
          <Link className="button button-primary" href="/login">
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
          minHeight: '100vh',
          display: 'grid',
          placeItems: 'center',
          padding: '24px',
          background: 'var(--background)',
          color: 'var(--text)',
        }}
      >
        <Failure message={result.error?.message ?? 'Chưa có kết quả.'} />
      </div>
    );
  }

  const r = result.data;
  const displayScore = r.grade.pendingManual ? r.grade.autoPoints : r.grade.totalPoints;

  return (
    <div
      className="portal-shell"
      style={{
        minHeight: '100vh',
        display: 'grid',
        placeItems: 'center',
        padding: '24px',
        background: 'var(--background)',
        color: 'var(--text)',
      }}
    >
      <div style={{ width: '100%', maxWidth: '480px' }}>
        <section className="vsat-result-card" aria-label="Thông tin thí sinh và điểm thi">
          <h2>Thông tin thí sinh</h2>
          <p className="vsat-result-meta">Tên đăng nhập: {user.data.username}</p>
          <p className="vsat-result-meta">Họ và tên: {user.data.fullName}</p>
          <div className="vsat-result-score">Điểm thi: {displayScore} điểm</div>
          {r.grade.pendingManual && <p className="vsat-result-note">Chờ chấm bài tự luận</p>}
        </section>
        <div className="vsat-result-exit-row" style={{ textAlign: 'center', marginTop: '20px' }}>
          <Link className="button vsat-exit-button" href="/contests">
            Thoát
          </Link>
        </div>
      </div>
    </div>
  );
}
