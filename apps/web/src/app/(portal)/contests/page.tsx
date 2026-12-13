'use client';

import { useState } from 'react';
import Link from 'next/link';
import { useQuery } from '@tanstack/react-query';
import { ArrowRight, Calendar, Clock3, KeyRound, Lock, Trophy, X } from 'lucide-react';
import { useUser } from '@/components/providers';
import { api } from '@/lib/api';
import { Empty, Failure, PageHeading } from '@/components/common';

type PublicContest = {
  id: string;
  code: string;
  title: string;
  description: string;
  examId: string | null;
  startsAt: string;
  endsAt: string;
  timeLimitMinutes: number | null;
  isPrivate: boolean;
  requiresAccessCode: boolean;
  status: 'UPCOMING' | 'RUNNING' | 'ENDED';
  virtualAvailable: boolean;
  scoreboardAvailable?: boolean;
};

type ScoreboardResponse = {
  contestId: string;
  title: string;
  status: string;
  scoreboardPublished: boolean;
  entries: Array<{
    rank: number;
    username: string;
    fullName: string;
    className: string;
    score: number;
    maxPoints: number;
    elapsedSeconds: number;
    submittedAt: string | null;
  }>;
};

function formatDuration(sec: number): string {
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return `${m}p ${String(s).padStart(2, '0')}s`;
}

export default function ContestsPage() {
  const user = useUser();
  const [scoreboardContest, setScoreboardContest] = useState<PublicContest | null>(null);

  const contests = useQuery({
    queryKey: ['public-contests'],
    queryFn: () => api<{ items: PublicContest[] }>('/contests'),
    enabled: !!user.data,
    refetchInterval: 30000,
  });

  const scoreboardQuery = useQuery({
    queryKey: ['contest-scoreboard', scoreboardContest?.id],
    queryFn: () => api<ScoreboardResponse>(`/contests/${scoreboardContest!.id}/scoreboard`),
    enabled: Boolean(scoreboardContest?.id),
  });

  const running = contests.data?.items.filter((c) => c.status === 'RUNNING') ?? [];
  const upcoming = contests.data?.items.filter((c) => c.status === 'UPCOMING') ?? [];
  const ended = contests.data?.items.filter((c) => c.status === 'ENDED') ?? [];

  return (
    <div className="container section">
      <PageHeading
        eyebrow="LỊCH THI & PHÒNG THI"
        title="Kỳ thi"
        description="Theo dõi các kỳ thi đang diễn ra và sắp diễn ra. Khi đến giờ mở cửa sổ kỳ thi, nút Vào thi sẽ tự động hiển thị."
      />

      {user.isPending ? (
        <div className="skeleton-list" role="status" aria-label="Đang kiểm tra tài khoản">
          <div className="skeleton-row" />
          <div className="skeleton-row" />
        </div>
      ) : !user.data ? (
        <Empty
          icon={<Lock size={32} aria-hidden="true" />}
          title="Đăng nhập để xem lịch thi"
          description="Chỉ học sinh được cấp quyền mới có thể xem lịch thi và tham gia kỳ thi."
          action={
            <Link className="button button-primary" href="/login?next=/contests">
              Đăng nhập ngay
            </Link>
          }
        />
      ) : contests.isPending ? (
        <div className="skeleton-list" role="status" aria-label="Đang tải danh sách kỳ thi">
          <div className="skeleton-row" />
          <div className="skeleton-row" />
        </div>
      ) : contests.error ? (
        <Failure message={contests.error.message} onRetry={() => void contests.refetch()} />
      ) : !contests.data?.items.length ? (
        <Empty
          icon={<Calendar size={32} aria-hidden="true" />}
          title="Chưa có kỳ thi nào"
          description="Khi quản trị viên hoặc giáo viên tạo lịch thi mới, kỳ thi sẽ xuất hiện tại đây."
        />
      ) : (
        <div style={{ display: 'grid', gap: '36px' }}>
          <section>
            <h2 style={{ marginBottom: '16px' }}>Đang diễn ra ({running.length})</h2>
            {running.length ? (
              <div className="online-class-grid">
                {running.map((c) => (
                  <article key={c.id} className="online-class-card">
                    <div className="online-class-top">
                      <span className="eyebrow">MÃ: {c.code}</span>
                      <div style={{ display: 'flex', gap: '6px', alignItems: 'center' }}>
                        {c.isPrivate && <span className="status-badge">Riêng tư</span>}
                        <span className="status-badge status-badge-progress">Đang diễn ra</span>
                      </div>
                    </div>
                    <h3>{c.title}</h3>
                    {c.description && <p className="online-class-desc">{c.description}</p>}
                    <p className="exam-meta">
                      <Clock3 size={14} aria-hidden="true" /> Kết thúc:{' '}
                      {new Date(c.endsAt).toLocaleString('vi-VN')}
                      {c.timeLimitMinutes ? ` · ${c.timeLimitMinutes} phút` : ''}
                    </p>
                    {c.requiresAccessCode && (
                      <p className="exam-meta">
                        <KeyRound size={14} aria-hidden="true" /> Yêu cầu nhập mã kỳ thi khi vào
                        phòng
                      </p>
                    )}
                    <div className="online-class-actions">
                      {c.examId ? (
                        <Link className="button button-primary" href={`/exams/${c.examId}`}>
                          Vào thi <ArrowRight size={16} aria-hidden="true" />
                        </Link>
                      ) : (
                        <span className="detail-mode-note">
                          Kỳ thi chưa được gắn đề thi. Vui lòng liên hệ giáo viên.
                        </span>
                      )}
                    </div>
                  </article>
                ))}
              </div>
            ) : (
              <p className="detail-mode-note">Hiện chưa có kỳ thi nào đang diễn ra.</p>
            )}
          </section>

          <section>
            <h2 style={{ marginBottom: '16px' }}>Sắp diễn ra ({upcoming.length})</h2>
            {upcoming.length ? (
              <div className="online-class-grid">
                {upcoming.map((c) => (
                  <article key={c.id} className="online-class-card">
                    <div className="online-class-top">
                      <span className="eyebrow">MÃ: {c.code}</span>
                      <div style={{ display: 'flex', gap: '6px', alignItems: 'center' }}>
                        {c.isPrivate && <span className="status-badge">Riêng tư</span>}
                        <span className="status-badge">Sắp diễn ra</span>
                      </div>
                    </div>
                    <h3>{c.title}</h3>
                    {c.description && <p className="online-class-desc">{c.description}</p>}
                    <p className="exam-meta">
                      <Calendar size={14} aria-hidden="true" /> Bắt đầu:{' '}
                      {new Date(c.startsAt).toLocaleString('vi-VN')}
                      {c.timeLimitMinutes ? ` · ${c.timeLimitMinutes} phút` : ''}
                    </p>
                    <p className="detail-mode-note">
                      Nút Vào thi sẽ tự động hiển thị khi đến giờ mở kỳ thi.
                    </p>
                  </article>
                ))}
              </div>
            ) : (
              <p className="detail-mode-note">Hiện chưa có lịch kỳ thi sắp diễn ra.</p>
            )}
          </section>

          {ended.length > 0 && (
            <section>
              <h2 style={{ marginBottom: '16px' }}>Đã kết thúc ({ended.length})</h2>
              <div className="online-class-grid">
                {ended.map((c) => (
                  <article key={c.id} className="online-class-card">
                    <div className="online-class-top">
                      <span className="eyebrow">MÃ: {c.code}</span>
                      <span className="status-badge status-badge-done">Đã kết thúc</span>
                    </div>
                    <h3>{c.title}</h3>
                    <p className="exam-meta">
                      <Clock3 size={14} aria-hidden="true" /> Đã kết thúc lúc{' '}
                      {new Date(c.endsAt).toLocaleString('vi-VN')}
                    </p>
                    <div className="online-class-actions">
                      {c.virtualAvailable && c.examId && (
                        <Link
                          className="button button-secondary button-small"
                          href={`/exams/${c.examId}`}
                        >
                          Thi ảo / Luyện tập <ArrowRight size={15} aria-hidden="true" />
                        </Link>
                      )}
                      {c.scoreboardAvailable && (
                        <button
                          type="button"
                          className="button button-primary button-small"
                          onClick={() => setScoreboardContest(c)}
                        >
                          <Trophy size={14} aria-hidden="true" /> Xem bảng xếp hạng
                        </button>
                      )}
                    </div>
                  </article>
                ))}
              </div>
            </section>
          )}
        </div>
      )}

      {scoreboardContest && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label={`Bảng xếp hạng ${scoreboardContest.title}`}
          style={{
            position: 'fixed',
            inset: 0,
            background: 'rgba(15, 23, 42, 0.55)',
            display: 'grid',
            placeItems: 'center',
            padding: '16px',
            zIndex: 60,
          }}
          onClick={() => setScoreboardContest(null)}
        >
          <div
            className="admin-card"
            style={{
              width: '100%',
              maxWidth: '760px',
              maxHeight: '85vh',
              overflow: 'auto',
              padding: '24px',
            }}
            onClick={(e) => e.stopPropagation()}
          >
            <div
              style={{
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
                marginBottom: '16px',
              }}
            >
              <div>
                <span className="eyebrow">BẢNG XẾP HẠNG CHÍNH THỨC</span>
                <h2 style={{ margin: '4px 0 0' }}>{scoreboardContest.title}</h2>
              </div>
              <button
                type="button"
                className="icon-button"
                aria-label="Đóng bảng xếp hạng"
                onClick={() => setScoreboardContest(null)}
              >
                <X size={20} />
              </button>
            </div>

            {scoreboardQuery.isPending ? (
              <p className="detail-mode-note">Đang tải bảng xếp hạng...</p>
            ) : scoreboardQuery.error ? (
              <Failure
                message={scoreboardQuery.error.message}
                onRetry={() => void scoreboardQuery.refetch()}
              />
            ) : !scoreboardQuery.data?.entries.length ? (
              <p className="detail-mode-note">Chưa có thí sinh nào nộp bài trong kỳ thi này.</p>
            ) : (
              <div className="admin-table-wrap">
                <table className="admin-table">
                  <thead>
                    <tr>
                      <th>Hạng</th>
                      <th>Thí sinh</th>
                      <th>Lớp</th>
                      <th>Điểm</th>
                      <th>Thời gian</th>
                    </tr>
                  </thead>
                  <tbody>
                    {scoreboardQuery.data.entries.map((row) => (
                      <tr key={`${row.rank}-${row.username}`}>
                        <td>
                          <strong>#{row.rank}</strong>
                        </td>
                        <td>
                          <strong>{row.fullName}</strong>
                          <div className="admin-sub">{row.username}</div>
                        </td>
                        <td>{row.className || '—'}</td>
                        <td>
                          <strong>
                            {row.score} / {row.maxPoints}
                          </strong>
                        </td>
                        <td>{formatDuration(row.elapsedSeconds)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
