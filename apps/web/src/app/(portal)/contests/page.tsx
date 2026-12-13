'use client';

import { useState } from 'react';
import Link from 'next/link';
import { useQuery } from '@tanstack/react-query';
import { ArrowRight, Calendar, Clock3, KeyRound, Lock, Search, Trophy, X } from 'lucide-react';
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
  const [search, setSearch] = useState('');
  const [hidePrivate, setHidePrivate] = useState(false);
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

  const allItems = (contests.data?.items ?? []).filter((c) => {
    if (hidePrivate && c.isPrivate) return false;
    if (search.trim()) {
      const q = search.trim().toLowerCase();
      return c.title.toLowerCase().includes(q) || c.code.toLowerCase().includes(q);
    }
    return true;
  });

  const running = allItems.filter((c) => c.status === 'RUNNING');
  const upcoming = allItems.filter((c) => c.status === 'UPCOMING');
  const ended = allItems.filter((c) => c.status === 'ENDED');

  return (
    <div className="container section">
      <div
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'flex-end',
          flexWrap: 'wrap',
          gap: '16px',
          marginBottom: '24px',
        }}
      >
        <PageHeading
          eyebrow="LỊCH THI & PHÒNG THI"
          title="Kỳ thi"
          description="Danh sách các kỳ thi đang diễn ra, sắp diễn ra và đã kết thúc theo chuẩn VNOJ."
        />
        {user.data && (
          <div style={{ display: 'flex', alignItems: 'center', gap: '12px', flexWrap: 'wrap' }}>
            <label
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: '6px',
                fontSize: '0.875rem',
                color: 'var(--text-muted)',
                cursor: 'pointer',
              }}
            >
              <input
                type="checkbox"
                checked={hidePrivate}
                onChange={(e) => setHidePrivate(e.target.checked)}
              />
              Ẩn kỳ thi riêng tư
            </label>
            <div style={{ position: 'relative' }}>
              <Search
                size={15}
                aria-hidden="true"
                style={{
                  position: 'absolute',
                  left: '10px',
                  top: '50%',
                  transform: 'translateY(-50%)',
                  color: 'var(--text-muted)',
                }}
              />
              <input
                className="admin-input"
                style={{ paddingLeft: '32px', width: '240px' }}
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Tìm tên hoặc mã kỳ thi..."
              />
            </div>
          </div>
        )}
      </div>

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
        <div style={{ display: 'grid', gap: '32px' }}>
          {/* ĐANG DIỄN RA */}
          <section>
            <h2 style={{ marginBottom: '12px', fontSize: '1.15rem' }}>
              Đang diễn ra ({running.length})
            </h2>
            {running.length ? (
              <div className="admin-table-wrap">
                <table className="admin-table">
                  <thead>
                    <tr>
                      <th>Kỳ thi</th>
                      <th>Thời gian & Thời lượng</th>
                      <th>Phân loại</th>
                      <th style={{ textAlign: 'right' }}>Thao tác</th>
                    </tr>
                  </thead>
                  <tbody>
                    {running.map((c) => (
                      <tr key={c.id}>
                        <td>
                          <strong>{c.title}</strong>
                          <div className="admin-sub">Mã: {c.code}</div>
                        </td>
                        <td>
                          <div>
                            <Clock3 size={13} aria-hidden="true" /> Kết thúc:{' '}
                            {new Date(c.endsAt).toLocaleString('vi-VN')}
                          </div>
                          {c.timeLimitMinutes && (
                            <div className="admin-sub">{c.timeLimitMinutes} phút làm bài</div>
                          )}
                        </td>
                        <td>
                          <div className="admin-actions-inline">
                            <span className="status-badge status-badge-progress">Đang diễn ra</span>
                            {c.isPrivate && <span className="status-badge">Riêng tư</span>}
                            {c.requiresAccessCode && (
                              <span className="status-badge">
                                <KeyRound size={12} aria-hidden="true" /> Cần mã
                              </span>
                            )}
                          </div>
                        </td>
                        <td style={{ textAlign: 'right' }}>
                          {c.examId ? (
                            <Link
                              className="button button-primary button-small"
                              href={`/exams/${c.examId}`}
                            >
                              Vào thi <ArrowRight size={14} aria-hidden="true" />
                            </Link>
                          ) : (
                            <span className="admin-sub">Chưa gắn đề</span>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <p className="detail-mode-note">Hiện chưa có kỳ thi nào đang diễn ra.</p>
            )}
          </section>

          {/* SẮP DIỄN RA */}
          <section>
            <h2 style={{ marginBottom: '12px', fontSize: '1.15rem' }}>
              Sắp diễn ra ({upcoming.length})
            </h2>
            {upcoming.length ? (
              <div className="admin-table-wrap">
                <table className="admin-table">
                  <thead>
                    <tr>
                      <th>Kỳ thi</th>
                      <th>Thời gian mở</th>
                      <th>Phân loại</th>
                      <th style={{ textAlign: 'right' }}>Trạng thái</th>
                    </tr>
                  </thead>
                  <tbody>
                    {upcoming.map((c) => (
                      <tr key={c.id}>
                        <td>
                          <strong>{c.title}</strong>
                          <div className="admin-sub">Mã: {c.code}</div>
                        </td>
                        <td>
                          <div>
                            <Calendar size={13} aria-hidden="true" />{' '}
                            {new Date(c.startsAt).toLocaleString('vi-VN')}
                          </div>
                          {c.timeLimitMinutes && (
                            <div className="admin-sub">{c.timeLimitMinutes} phút làm bài</div>
                          )}
                        </td>
                        <td>
                          <div className="admin-actions-inline">
                            {c.isPrivate && <span className="status-badge">Riêng tư</span>}
                            {c.requiresAccessCode && (
                              <span className="status-badge">
                                <KeyRound size={12} aria-hidden="true" /> Cần mã
                              </span>
                            )}
                          </div>
                        </td>
                        <td style={{ textAlign: 'right' }}>
                          <span className="status-badge">Chờ đến giờ mở</span>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <p className="detail-mode-note">Hiện chưa có lịch kỳ thi sắp diễn ra.</p>
            )}
          </section>

          {/* ĐÃ KẾT THÚC */}
          {ended.length > 0 && (
            <section>
              <h2 style={{ marginBottom: '12px', fontSize: '1.15rem' }}>
                Đã kết thúc ({ended.length})
              </h2>
              <div className="admin-table-wrap">
                <table className="admin-table">
                  <thead>
                    <tr>
                      <th>Kỳ thi</th>
                      <th>Thời gian</th>
                      <th>Trạng thái</th>
                      <th style={{ textAlign: 'right' }}>Thao tác</th>
                    </tr>
                  </thead>
                  <tbody>
                    {ended.map((c) => (
                      <tr key={c.id}>
                        <td>
                          <strong>{c.title}</strong>
                          <div className="admin-sub">Mã: {c.code}</div>
                        </td>
                        <td>
                          <div>{new Date(c.startsAt).toLocaleString('vi-VN')}</div>
                          <div className="admin-sub">
                            Kết thúc: {new Date(c.endsAt).toLocaleString('vi-VN')}
                          </div>
                        </td>
                        <td>
                          <span className="status-badge status-badge-done">Đã kết thúc</span>
                        </td>
                        <td style={{ textAlign: 'right' }}>
                          <div
                            className="admin-actions-inline"
                            style={{ justifyContent: 'flex-end' }}
                          >
                            {c.virtualAvailable && c.examId && (
                              <Link
                                className="button button-secondary button-small"
                                href={`/exams/${c.examId}`}
                              >
                                Thi ảo / Luyện tập
                              </Link>
                            )}
                            {c.scoreboardAvailable && (
                              <button
                                type="button"
                                className="button button-primary button-small"
                                onClick={() => setScoreboardContest(c)}
                              >
                                <Trophy size={14} aria-hidden="true" /> Bảng xếp hạng
                              </button>
                            )}
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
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
