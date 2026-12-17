'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useQuery } from '@tanstack/react-query';
import { ArrowRight, Calendar, Lock, Search, X } from 'lucide-react';
import { useUser } from '@/components/providers';
import { api } from '@/lib/api';
import { Empty, Failure, PageHeading } from '@/components/common';
import { EnrollmentStatusBanner } from '@/components/enrollment-status-banner';
import { Dialog } from '@/components/ui/dialog';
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
    pendingManual?: boolean;
    elapsedSeconds: number;
    submittedAt: string | null;
  }>;
};

function formatDuration(sec: number): string {
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return `${m} phút ${String(s).padStart(2, '0')} giây`;
}

function formatCountdown(ms: number): string {
  const totalSec = Math.max(0, Math.floor(ms / 1000));
  const days = Math.floor(totalSec / 86400);
  const hours = Math.floor((totalSec % 86400) / 3600);
  const mins = Math.floor((totalSec % 3600) / 60);
  const secs = totalSec % 60;
  const hms = [hours, mins, secs].map((n) => String(n).padStart(2, '0')).join(':');
  return days > 0 ? `${days} ngày ${hms}` : hms;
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
  const hasEnrollmentBannerOnly = Boolean(
    user.data &&
      !isStaff &&
      user.data.accessScope === 'NONE' &&
      ((user.data.enrollmentRequests ?? []).some((r) => r.status === 'PENDING') ||
        (user.data.enrolledClassCount ?? 0) === 0),
  );
  useEffect(() => {
    if (isStaff) router.replace('/admin');
  }, [isStaff, router]);

  const contests = useQuery({
    queryKey: ['public-contests'],
    queryFn: () => api<{ serverTime?: string; items: PublicContest[] }>('/contests'),
    enabled: !!user.data && !isStaff && !user.data.mustChangePassword && !user.data.mustLinkGoogle,
    refetchInterval: 30000,
  });

  const scoreboardQuery = useQuery({
    queryKey: ['contest-scoreboard', scoreboardContest?.id],
    queryFn: () => api<ScoreboardResponse>(`/contests/${scoreboardContest!.id}/scoreboard`),
    enabled: Boolean(scoreboardContest?.id),
  });

  // Server-anchored live countdown for timed UPCOMING / RUNNING contests
  const offsetRef = useRef(0);
  const transitionedRef = useRef<Set<string>>(new Set());
  const [nowMs, setNowMs] = useState<number>(() => Date.now());

  useEffect(() => {
    if (!contests.data?.serverTime) return;
    const parsed = Date.parse(contests.data.serverTime);
    if (!Number.isNaN(parsed)) {
      offsetRef.current = parsed - Date.now();
      setNowMs(parsed);
    }
  }, [contests.data?.serverTime]);

  const rawItems = useMemo(() => contests.data?.items ?? [], [contests.data?.items]);
  const hasTimedContest = useMemo(
    () =>
      rawItems.some(
        (c) =>
          c.status === 'UPCOMING' ||
          (c.status === 'RUNNING' && !isAlwaysOpenIso(c.endsAt)),
      ),
    [rawItems],
  );

  useEffect(() => {
    if (!hasTimedContest) return;
    const id = window.setInterval(() => {
      const nextNow = Date.now() + offsetRef.current;
      setNowMs(nextNow);
      let shouldRefetch = false;
      for (const c of rawItems) {
        if (c.status === 'UPCOMING' && nextNow >= Date.parse(c.startsAt)) {
          const key = `${c.id}:start`;
          if (!transitionedRef.current.has(key)) {
            transitionedRef.current.add(key);
            shouldRefetch = true;
          }
        } else if (
          c.status === 'RUNNING' &&
          !isAlwaysOpenIso(c.endsAt) &&
          nextNow > Date.parse(c.endsAt)
        ) {
          const key = `${c.id}:end`;
          if (!transitionedRef.current.has(key)) {
            transitionedRef.current.add(key);
            shouldRefetch = true;
          }
        }
      }
      if (shouldRefetch) {
        void contests.refetch();
      }
    }, 1000);
    return () => window.clearInterval(id);
  }, [hasTimedContest, rawItems, contests]);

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

      {user.data && <EnrollmentStatusBanner user={user.data} />}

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
        hasEnrollmentBannerOnly ? null : (
          <Empty
            icon={<Calendar size={32} aria-hidden="true" />}
            title={
              (user.data.accessScope
                ? user.data.accessScope === 'NONE'
                : user.data.examAccess === false)
                ? 'Tài khoản chưa được cấp quyền tham gia kỳ thi'
                : 'Chưa có kỳ thi nào'
            }
            description={
              (user.data.accessScope
                ? user.data.accessScope === 'NONE'
                : user.data.examAccess === false)
                ? 'Liên hệ giáo viên hoặc quản trị viên để được cấp quyền làm đề.'
                : 'Kỳ thi sẽ hiển thị tại đây khi có lịch mới.'
            }
          />
        )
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
                    {running.map((c) => {
                      const alwaysOpen = isAlwaysOpenIso(c.endsAt);
                      const remainingMs = !alwaysOpen ? Date.parse(c.endsAt) - nowMs : null;
                      return (
                        <tr key={c.id}>
                          <td data-label="Kỳ thi">
                            <strong>{c.title}</strong>
                            <div className="portal-table-sub">{renderContestMeta(c)}</div>
                            {c.description && <div className="portal-table-sub">{c.description}</div>}
                          </td>
                          <td data-label="Thời gian">
                            <div>
                              {alwaysOpen
                                ? 'Mở tự do'
                                : `Đến ${formatDateTimeShort(c.endsAt)}`}
                            </div>
                            {remainingMs !== null && remainingMs > 0 && (
                              <div
                                className="portal-table-sub"
                                style={{ fontVariantNumeric: 'tabular-nums', fontWeight: 600 }}
                              >
                                Còn lại: {formatCountdown(remainingMs)}
                              </div>
                            )}
                            {c.timeLimitMinutes && (
                              <div className="portal-table-sub">{c.timeLimitMinutes} phút</div>
                            )}
                          </td>
                          <td data-label="Thao tác" style={{ textAlign: 'right' }}>
                            {c.examId ? (
                              <Link
                                className="button button-primary button-small"
                                href={`/exams/${c.examId}?contestId=${encodeURIComponent(c.id)}`}
                              >
                                Vào thi <ArrowRight size={14} aria-hidden="true" />
                              </Link>
                            ) : (
                              <span className="portal-table-sub">Chưa gắn đề</span>
                            )}
                          </td>
                        </tr>
                      );
                    })}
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
                    {upcoming.map((c) => {
                      const waitMs = Date.parse(c.startsAt) - nowMs;
                      return (
                        <tr key={c.id}>
                          <td data-label="Kỳ thi">
                            <strong>{c.title}</strong>
                            <div className="portal-table-sub">{renderContestMeta(c)}</div>
                            {c.description && <div className="portal-table-sub">{c.description}</div>}
                          </td>
                          <td data-label="Thời gian">
                            <div>{formatSessionRange(c.startsAt, c.endsAt)}</div>
                            {waitMs > 0 && (
                              <div
                                className="portal-table-sub"
                                style={{ fontVariantNumeric: 'tabular-nums', fontWeight: 600 }}
                              >
                                Mở sau: {formatCountdown(waitMs)}
                              </div>
                            )}
                            {c.timeLimitMinutes && (
                              <div className="portal-table-sub">{c.timeLimitMinutes} phút</div>
                            )}
                          </td>
                          <td data-label="Trạng thái" style={{ textAlign: 'right' }}>
                            {c.examId ? (
                              <Link
                                className="button button-secondary button-small"
                                href={`/exams/${c.examId}?contestId=${encodeURIComponent(c.id)}`}
                              >
                                Phòng chờ
                              </Link>
                            ) : (
                              <span className="portal-table-sub">Chờ giờ mở</span>
                            )}
                          </td>
                        </tr>
                      );
                    })}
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
                        <td data-label="Kỳ thi">
                          <strong>{c.title}</strong>
                          <div className="portal-table-sub">{renderContestMeta(c)}</div>
                          {c.description && <div className="portal-table-sub">{c.description}</div>}
                        </td>
                        <td data-label="Thời gian">
                          <div>{formatSessionRange(c.startsAt, c.endsAt)}</div>
                        </td>
                        <td data-label="Thao tác" style={{ textAlign: 'right' }}>
                          <div
                            className="portal-table-badges"
                            style={{ justifyContent: 'flex-end' }}
                          >
                            {c.virtualAvailable && c.examId && (
                              <Link
                                className="button button-secondary button-small"
                                href={`/exams/${c.examId}?contestId=${encodeURIComponent(c.id)}`}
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

      <Dialog
        open={Boolean(scoreboardContest)}
        onOpenChange={(open) => {
          if (!open) setScoreboardContest(null);
        }}
        size="lg"
        hideHeader
        title={scoreboardContest ? `Bảng xếp hạng · ${scoreboardContest.title}` : 'Bảng xếp hạng'}
      >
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
            <h2 style={{ margin: 0, fontSize: '1.15rem' }}>{scoreboardContest?.title}</h2>
            <div className="portal-table-sub">Bảng xếp hạng</div>
          </div>
          <button
            type="button"
            className="icon-button"
            aria-label="Đóng bảng xếp hạng"
            onClick={() => setScoreboardContest(null)}
          >
            <X size={20} aria-hidden="true" />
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
                    <td data-label="Hạng">
                      <strong>#{row.rank}</strong>
                    </td>
                    <td data-label="Thí sinh">
                      <strong>{row.fullName}</strong>
                      <div className="portal-table-sub">{row.username}</div>
                    </td>
                    <td data-label="Lớp">{row.className || '—'}</td>
                    <td data-label="Điểm" style={{ fontVariantNumeric: 'tabular-nums' }}>
                      <strong>
                        {row.score} / {row.maxPoints}
                      </strong>
                      {row.pendingManual && (
                        <div style={{ marginTop: '4px' }}>
                          <span className="status-badge status-badge-warning">
                            Chờ chấm bài tự luận
                          </span>
                        </div>
                      )}
                    </td>
                    <td data-label="Thời gian">{formatDuration(row.elapsedSeconds)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Dialog>
    </div>
  );
}
