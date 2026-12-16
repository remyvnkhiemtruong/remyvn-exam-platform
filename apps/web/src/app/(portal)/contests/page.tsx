'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useQuery } from '@tanstack/react-query';
import { ArrowRight, Calendar, Lock, Search, X } from 'lucide-react';
import { useUser } from '@/components/providers';
import { api } from '@/lib/api';
import { Empty, Failure, PageHeading } from '@/components/common';
import { formatDateTimeShort, formatSessionRange, isAlwaysOpenIso } from '@/lib/format';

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
  return `${m} phút ${String(s).padStart(2, '0')} giây`;
}

export default function ContestsPage() {
  const user = useUser();
  const router = useRouter();
  const [search, setSearch] = useState('');
  const [hidePrivate, setHidePrivate] = useState(false);
  const [scoreboardContest, setScoreboardContest] = useState<PublicContest | null>(null);

  const isStaff = Boolean(
    user.data?.roles.includes('ADMIN') || user.data?.roles.includes('TEACHER'),
  );
  useEffect(() => {
    if (isStaff) router.replace('/admin');
  }, [isStaff, router]);

  useEffect(() => {
    if (!scoreboardContest) return;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setScoreboardContest(null);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => {
      document.body.style.overflow = prevOverflow;
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [scoreboardContest]);

  const contests = useQuery({
    queryKey: ['public-contests'],
    queryFn: () => api<{ items: PublicContest[] }>('/contests'),
    enabled: !!user.data && !isStaff && !user.data.mustChangePassword && !user.data.mustLinkGoogle,
    refetchInterval: 30000,
  });

  const scoreboardQuery = useQuery({
    queryKey: ['contest-scoreboard', scoreboardContest?.id],
    queryFn: () => api<ScoreboardResponse>(`/contests/${scoreboardContest!.id}/scoreboard`),
    enabled: Boolean(scoreboardContest?.id),
  });

  const rawItems = contests.data?.items ?? [];
  const hasPrivateContests = rawItems.some((c) => c.isPrivate);
  const allItems = rawItems.filter((c) => {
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
  const hasFilter = Boolean(search.trim() || hidePrivate);

  if (isStaff) return null;

  function renderContestMeta(c: PublicContest) {
    const parts = [`Mã: ${c.code}`];
    if (c.isPrivate) parts.push('Riêng tư');
    if (c.requiresAccessCode) parts.push('Cần mã');
    return parts.join(' · ');
  }

  return (
    <div className="container section">
      <div className="portal-page-bar">
        <PageHeading title="Kỳ thi" />
        {user.data && rawItems.length > 0 && (
          <div className="portal-filter-bar">
            {hasPrivateContests && (
              <label className="portal-check-inline">
                <input
                  type="checkbox"
                  checked={hidePrivate}
                  onChange={(e) => setHidePrivate(e.target.checked)}
                />
                Ẩn kỳ thi riêng tư
              </label>
            )}
            <div style={{ position: 'relative', flex: '1 1 220px', maxWidth: '100%' }}>
              <Search
                size={15}
                aria-hidden="true"
                style={{
                  position: 'absolute',
                  left: '10px',
                  top: '50%',
                  transform: 'translateY(-50%)',
                  color: 'var(--muted)',
                }}
              />
              <input
                className="portal-search-input"
                aria-label="Tìm tên hoặc mã kỳ thi"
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
      ) : user.isError ? (
        <Failure
          message="Không thể kiểm tra tài khoản. Vui lòng kiểm tra kết nối mạng và thử lại."
          onRetry={() => void user.refetch()}
        />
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
          title={
            (user.data.accessScope ? user.data.accessScope === 'NONE' : user.data.examAccess === false)
              ? 'Tài khoản chưa được cấp quyền tham gia kỳ thi'
              : 'Chưa có kỳ thi nào'
          }
          description={
            (user.data.accessScope ? user.data.accessScope === 'NONE' : user.data.examAccess === false)
              ? 'Liên hệ giáo viên hoặc quản trị viên để được cấp quyền làm đề.'
              : 'Kỳ thi sẽ hiển thị tại đây khi có lịch mới.'
          }
        />
      ) : hasFilter && !allItems.length ? (
        <Empty
          icon={<Search size={32} aria-hidden="true" />}
          title="Không tìm thấy kỳ thi phù hợp"
          description="Thử từ khóa khác hoặc xóa bộ lọc đang chọn."
          action={
            <button
              type="button"
              className="button button-secondary"
              onClick={() => {
                setSearch('');
                setHidePrivate(false);
              }}
            >
              Xóa bộ lọc
            </button>
          }
        />
      ) : (
        <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr)', gap: '28px' }}>
          {running.length > 0 && (
            <section>
              <h2 style={{ marginBottom: '10px', fontSize: '1.05rem' }}>
                Đang diễn ra ({running.length})
              </h2>
              <div className="portal-table-wrap">
                <table className="portal-table portal-table-cards">
                  <thead>
                    <tr>
                      <th>Kỳ thi</th>
                      <th>Thời gian</th>
                      <th style={{ textAlign: 'right' }}>Thao tác</th>
                    </tr>
                  </thead>
                  <tbody>
                    {running.map((c) => (
                      <tr key={c.id}>
                        <td>
                          <strong>{c.title}</strong>
                          <div className="portal-table-sub">{renderContestMeta(c)}</div>
                          {c.description && <div className="portal-table-sub">{c.description}</div>}
                        </td>
                        <td>
                          <div>
                            {isAlwaysOpenIso(c.endsAt)
                              ? 'Mở tự do'
                              : `Đến ${formatDateTimeShort(c.endsAt)}`}
                          </div>
                          {c.timeLimitMinutes && (
                            <div className="portal-table-sub">{c.timeLimitMinutes} phút</div>
                          )}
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
                            <span className="portal-table-sub">Chưa gắn đề</span>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>
          )}

          {upcoming.length > 0 && (
            <section>
              <h2 style={{ marginBottom: '10px', fontSize: '1.05rem' }}>
                Sắp diễn ra ({upcoming.length})
              </h2>
              <div className="portal-table-wrap">
                <table className="portal-table portal-table-cards">
                  <thead>
                    <tr>
                      <th>Kỳ thi</th>
                      <th>Thời gian</th>
                      <th style={{ textAlign: 'right' }}>Trạng thái</th>
                    </tr>
                  </thead>
                  <tbody>
                    {upcoming.map((c) => (
                      <tr key={c.id}>
                        <td>
                          <strong>{c.title}</strong>
                          <div className="portal-table-sub">{renderContestMeta(c)}</div>
                          {c.description && <div className="portal-table-sub">{c.description}</div>}
                        </td>
                        <td>
                          <div>{formatSessionRange(c.startsAt, c.endsAt)}</div>
                          {c.timeLimitMinutes && (
                            <div className="portal-table-sub">{c.timeLimitMinutes} phút</div>
                          )}
                        </td>
                        <td style={{ textAlign: 'right' }}>
                          {c.examId ? (
                            <Link
                              className="button button-secondary button-small"
                              href={`/exams/${c.examId}`}
                            >
                              Phòng chờ
                            </Link>
                          ) : (
                            <span className="portal-table-sub">Chờ giờ mở</span>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>
          )}

          {ended.length > 0 && (
            <section>
              <h2 style={{ marginBottom: '10px', fontSize: '1.05rem' }}>
                Đã kết thúc ({ended.length})
              </h2>
              <div className="portal-table-wrap">
                <table className="portal-table portal-table-cards">
                  <thead>
                    <tr>
                      <th>Kỳ thi</th>
                      <th>Thời gian</th>
                      <th style={{ textAlign: 'right' }}>Thao tác</th>
                    </tr>
                  </thead>
                  <tbody>
                    {ended.map((c) => (
                      <tr key={c.id}>
                        <td>
                          <strong>{c.title}</strong>
                          <div className="portal-table-sub">{renderContestMeta(c)}</div>
                          {c.description && <div className="portal-table-sub">{c.description}</div>}
                        </td>
                        <td>
                          <div>{formatSessionRange(c.startsAt, c.endsAt)}</div>
                        </td>
                        <td style={{ textAlign: 'right' }}>
                          <div
                            className="portal-table-badges"
                            style={{ justifyContent: 'flex-end' }}
                          >
                            {c.virtualAvailable && c.examId && (
                              <Link
                                className="button button-secondary button-small"
                                href={`/exams/${c.examId}`}
                              >
                                Luyện tập
                              </Link>
                            )}
                            {c.scoreboardAvailable && (
                              <button
                                type="button"
                                className="button button-secondary button-small"
                                onClick={() => setScoreboardContest(c)}
                              >
                                Bảng xếp hạng
                              </button>
                            )}
                            {!c.scoreboardAvailable && !(c.virtualAvailable && c.examId) && (
                              <span className="portal-table-sub">—</span>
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
          className="portal-modal-overlay"
          onClick={() => setScoreboardContest(null)}
        >
          <div className="portal-modal-card" onClick={(e) => e.stopPropagation()}>
            <div
              style={{
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
                gap: '12px',
                marginBottom: '16px',
              }}
            >
              <div>
                <h2 style={{ margin: 0, fontSize: '1.15rem' }}>{scoreboardContest.title}</h2>
                <div className="portal-table-sub">Bảng xếp hạng</div>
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
              <div className="portal-table-wrap">
                <table className="portal-table portal-table-cards">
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
                          <div className="portal-table-sub">{row.username}</div>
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
