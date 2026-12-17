'use client';

import { useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useQuery } from '@tanstack/react-query';
import {
  Calendar,
  ExternalLink,
  Lock,
  PlayCircle,
  Trophy,
  Video,
  X,
} from 'lucide-react';
import { useUser } from '@/components/providers';
import { api } from '@/lib/api';
import { Empty, Failure, PageHeading } from '@/components/common';
import { EnrollmentStatusBanner } from '@/components/enrollment-status-banner';
import { Dialog } from '@/components/ui/dialog';
import { formatDateTimeShort, formatSessionRange, formatTimeOnly } from '@/lib/format';

type StudentSession = {
  id: string;
  title: string;
  description: string;
  startsAt: string;
  endsAt: string;
  status: 'UPCOMING' | 'LIVE' | 'ENDED';
  isOvertime?: boolean;
  teacherInMeet?: boolean;
  actualEndedAt?: string | null;
  meetUrl: string | null;
  youtubeUrl: string | null;
  minAttendanceMinutes?: number;
  attendanceSyncedAt?: string | null;
  myAttendance?: {
    status: 'PRESENT' | 'PARTIAL' | 'ABSENT' | 'EXCUSED';
    durationSeconds: number;
    durationMinutes: number;
    source: string;
    note: string | null;
  } | null;
};

type StudentClassContest = {
  id: string;
  code: string;
  title: string;
  description: string;
  examId: string | null;
  startsAt: string;
  endsAt: string;
  timeLimitMinutes: number | null;
  isPrivate: boolean;
  requiresAccessCode?: boolean;
  scoreboardAvailable?: boolean;
  allowVirtualAfterEnd?: boolean;
  virtualAvailable?: boolean;
  status: 'UPCOMING' | 'RUNNING' | 'ENDED';
};

type StudentOnlineClass = {
  id: string;
  title: string;
  subjectName: string;
  teacherName: string;
  description: string;
  startsAt: string;
  endsAt: string;
  status: 'UPCOMING' | 'LIVE' | 'ENDED';
  meetUrl: string | null;
  youtubeUrl: string | null;
  sessions: StudentSession[];
  contests: StudentClassContest[];
};

type OnlineClassResponse = {
  permitted: boolean;
  reason?: string;
  items: StudentOnlineClass[];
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

function isSafeHttpUrl(url?: string | null): boolean {
  if (!url) return false;
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

function isPlaceholderMeetUrl(url?: string | null): boolean {
  if (!url) return false;
  try {
    const parsed = new URL(url.trim());
    return (
      parsed.hostname.toLowerCase() === 'meet.google.com' &&
      parsed.pathname.replace(/\/+$/, '').toLowerCase() === '/new'
    );
  } catch {
    return false;
  }
}

function hostMatches(host: string, domain: string): boolean {
  return host === domain || host.endsWith(`.${domain}`);
}

function parseEmbedVideo(url: string): {
  embedUrl: string;
  openUrl: string;
  provider: 'drive' | 'youtube' | 'external' | 'invalid';
} {
  if (!isSafeHttpUrl(url)) {
    return { embedUrl: '', openUrl: '', provider: 'invalid' };
  }
  try {
    const parsed = new URL(url);
    const host = parsed.hostname.toLowerCase();

    if (hostMatches(host, 'drive.google.com') || hostMatches(host, 'docs.google.com')) {
      const pathMatch = /\/file\/(?:u\/\d+\/)?d\/([a-zA-Z0-9_-]{15,})/.exec(parsed.pathname);
      const id = pathMatch?.[1] ?? parsed.searchParams.get('id');
      if (id && /^[a-zA-Z0-9_-]{15,}$/.test(id)) {
        return {
          embedUrl: `https://drive.google.com/file/d/${id}/preview`,
          openUrl: `https://drive.google.com/file/d/${id}/view`,
          provider: 'drive',
        };
      }
    }

    if (
      hostMatches(host, 'youtube.com') ||
      host === 'youtu.be' ||
      hostMatches(host, 'youtube-nocookie.com')
    ) {
      let id = parsed.searchParams.get('v');
      if (!id && host === 'youtu.be') {
        id = parsed.pathname.replace(/^\/+/, '').split('/')[0] ?? null;
      }
      if (!id) {
        const segMatch = /\/(?:embed|shorts|live)\/([a-zA-Z0-9_-]{11})/.exec(parsed.pathname);
        id = segMatch?.[1] ?? null;
      }
      if (id && /^[a-zA-Z0-9_-]{11}$/.test(id)) {
        return {
          embedUrl: `https://www.youtube-nocookie.com/embed/${id}`,
          openUrl: `https://www.youtube.com/watch?v=${id}`,
          provider: 'youtube',
        };
      }
    }
  } catch {
    return { embedUrl: '', openUrl: '', provider: 'invalid' };
  }
  return { embedUrl: url, openUrl: url, provider: 'external' };
}

function formatAttendanceNote(item: StudentSession): string | null {
  if (!item.myAttendance) return null;
  const a = item.myAttendance;
  const suffix = a.note?.trim() ? ` · ${a.note.trim()}` : '';
  if (a.status === 'PRESENT') {
    if (a.source === 'MANUAL' && a.durationMinutes === 0) return `Có mặt${suffix}`;
    return `Có mặt (${a.durationMinutes} phút)${suffix}`;
  }
  if (a.status === 'EXCUSED') return `Nghỉ có phép${suffix}`;
  if (item.status === 'LIVE') {
    return a.durationMinutes > 0
      ? `Đang ghi nhận (${a.durationMinutes} phút)${suffix}`
      : null;
  }
  if (a.status === 'PARTIAL') {
    return `Chưa đủ ${item.minAttendanceMinutes ?? 30} phút (${a.durationMinutes} phút)${suffix}`;
  }
  return `Vắng mặt${suffix}`;
}

function formatDuration(sec: number): string {
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return `${m} phút ${String(s).padStart(2, '0')} giây`;
}

const SESSION_ORDER: Record<StudentSession['status'], number> = {
  LIVE: 0,
  UPCOMING: 1,
  ENDED: 2,
};

export default function OnlineClassPage() {
  const user = useUser();
  const router = useRouter();
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [activeTab, setActiveTab] = useState<'schedule' | 'contests'>('schedule');
  const [videoLoaded, setVideoLoaded] = useState(false);
  const [replayVideo, setReplayVideo] = useState<{
    title: string;
    subtitle: string;
    embedUrl: string;
    openUrl: string;
    provider: 'drive' | 'youtube';
  } | null>(null);
  const [scoreboardContest, setScoreboardContest] = useState<StudentClassContest | null>(null);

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

  useEffect(() => {
    if (replayVideo) setVideoLoaded(false);
  }, [replayVideo]);

  const classes = useQuery({
    queryKey: ['student-online-classes', user.data?.id],
    queryFn: () => api<OnlineClassResponse>('/online-classes'),
    enabled: !!user.data && !isStaff && !user.data.mustChangePassword && !user.data.mustLinkGoogle,
    refetchInterval: 30000,
  });

  const scoreboardQuery = useQuery({
    queryKey: ['contest-scoreboard', scoreboardContest?.id],
    queryFn: () => api<ScoreboardResponse>(`/contests/${scoreboardContest!.id}/scoreboard`),
    enabled: Boolean(scoreboardContest?.id),
  });

  const items = useMemo(() => classes.data?.items ?? [], [classes.data?.items]);
  const selectedClass = items.find((c) => c.id === selectedId) ?? items[0] ?? null;

  const scheduleItems: StudentSession[] = useMemo(() => {
    if (!selectedClass) return [];
    const base: StudentSession[] =
      selectedClass.sessions.length > 0
        ? [...selectedClass.sessions]
        : [
            {
              id: selectedClass.id,
              title: selectedClass.title,
              description: selectedClass.description,
              startsAt: selectedClass.startsAt,
              endsAt: selectedClass.endsAt,
              status: selectedClass.status,
              meetUrl: selectedClass.meetUrl,
              youtubeUrl: selectedClass.youtubeUrl,
            },
          ];
    return base.sort((a, b) => {
      const rankDiff = SESSION_ORDER[a.status] - SESSION_ORDER[b.status];
      if (rankDiff !== 0) return rankDiff;
      const aTime = Date.parse(a.startsAt);
      const bTime = Date.parse(b.startsAt);
      return a.status === 'ENDED' ? bTime - aTime : aTime - bTime;
    });
  }, [selectedClass]);

  if (isStaff) return null;

  return (
    <div className="container section">
      <PageHeading title="Lớp học" />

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
          title="Đăng nhập để xem lớp học trực tuyến"
          description="Chỉ học sinh được cấp quyền mới có thể truy cập lớp học."
          action={
            <Link className="button button-primary" href="/login?next=/online-class">
              Đăng nhập ngay
            </Link>
          }
        />
      ) : classes.isPending ? (
        <div className="skeleton-list" role="status" aria-label="Đang tải danh sách lớp học">
          <div className="skeleton-row" />
          <div className="skeleton-row" />
        </div>
      ) : classes.error ? (
        <Failure message={classes.error.message} onRetry={() => void classes.refetch()} />
      ) : !classes.data?.permitted ? (
        hasEnrollmentBannerOnly ? null : (
          <Empty
            icon={<Lock size={32} aria-hidden="true" />}
            title="Chưa được cấp quyền lớp học trực tuyến"
            description={
              classes.data?.reason ??
              'Tài khoản chưa được cấp quyền tham gia lớp học trực tuyến.'
            }
            action={
              <Link className="button button-primary" href="/contests">
                Xem lịch kỳ thi
              </Link>
            }
          />
        )
      ) : !items.length ? (
        <Empty
          icon={<Calendar size={32} aria-hidden="true" />}
          title="Chưa có lớp học trực tuyến"
          description="Lớp học sẽ hiển thị tại đây khi giáo viên thêm bạn vào lớp."
        />
      ) : (
        <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr)', gap: '20px' }}>
          {items.length > 1 && (
            <div className="portal-tabs" role="tablist" aria-label="Chọn lớp học">
              {items.map((cls) => {
                const isSelected = selectedClass?.id === cls.id;
                return (
                  <button
                    key={cls.id}
                    type="button"
                    role="tab"
                    aria-selected={isSelected}
                    className="portal-tab"
                    onClick={() => setSelectedId(cls.id)}
                  >
                    {cls.title}
                  </button>
                );
              })}
            </div>
          )}

          {selectedClass && (
            <section>
              <div style={{ marginBottom: '12px' }}>
                <h2 style={{ margin: 0, fontSize: '1.15rem' }}>{selectedClass.title}</h2>
                <div className="portal-table-sub">
                  {selectedClass.subjectName} · {selectedClass.teacherName}
                </div>
              </div>

              <div className="portal-tabs" role="tablist" aria-label="Nội dung lớp học">
                <button
                  type="button"
                  role="tab"
                  id="tab-class-schedule"
                  aria-controls="panel-class-schedule"
                  aria-selected={activeTab === 'schedule'}
                  className="portal-tab"
                  onClick={() => setActiveTab('schedule')}
                >
                  Lịch học ({scheduleItems.length})
                </button>
                <button
                  type="button"
                  role="tab"
                  id="tab-class-contests"
                  aria-controls="panel-class-contests"
                  aria-selected={activeTab === 'contests'}
                  className="portal-tab"
                  onClick={() => setActiveTab('contests')}
                >
                  Kỳ thi của lớp ({selectedClass.contests.length})
                </button>
              </div>

              {activeTab === 'schedule' ? (
                <div
                  id="panel-class-schedule"
                  role="tabpanel"
                  aria-labelledby="tab-class-schedule"
                  className="portal-table-wrap"
                >
                  <table className="portal-table portal-table-cards">
                    <thead>
                      <tr>
                        <th>Buổi học</th>
                        <th>Thời gian</th>
                        <th>Trạng thái</th>
                        <th style={{ textAlign: 'right' }}>Vào lớp / Xem lại</th>
                      </tr>
                    </thead>
                    <tbody>
                      {scheduleItems.map((item) => {
                        const attNote = formatAttendanceNote(item);
                        const overtimeExtended =
                          item.status === 'ENDED' &&
                          item.actualEndedAt &&
                          Date.parse(item.actualEndedAt) > Date.parse(item.endsAt) + 2 * 60_000;
                        return (
                          <tr key={item.id}>
                            <td data-label="Buổi học">
                              <strong>{item.title}</strong>
                              {item.description && (
                                <div className="portal-table-sub">{item.description}</div>
                              )}
                            </td>
                            <td data-label="Thời gian">
                              <div>{formatSessionRange(item.startsAt, item.endsAt)}</div>
                              {overtimeExtended && item.actualEndedAt && (
                                <div className="portal-table-sub">
                                  Kết thúc thực tế {formatTimeOnly(item.actualEndedAt)}
                                </div>
                              )}
                            </td>
                            <td data-label="Trạng thái">
                              <span
                                className={`status-badge ${
                                  item.status === 'LIVE'
                                    ? 'status-badge-progress'
                                    : item.status === 'ENDED'
                                      ? 'status-badge-done'
                                      : ''
                                }`}
                              >
                                {item.status === 'LIVE'
                                  ? item.isOvertime
                                    ? 'Quá giờ'
                                    : 'Đang diễn ra'
                                  : item.status === 'ENDED'
                                    ? 'Đã kết thúc'
                                    : 'Sắp diễn ra'}
                              </span>
                              {item.status === 'LIVE' && item.teacherInMeet && (
                                <div className="portal-table-sub">Giáo viên đang trong phòng</div>
                              )}
                              {attNote && <div className="portal-table-sub">{attNote}</div>}
                            </td>
                            <td data-label="Vào lớp / Xem lại" style={{ textAlign: 'right' }}>
                              {item.status === 'LIVE' ? (
                                isPlaceholderMeetUrl(item.meetUrl) ? (
                                  <span className="portal-table-sub">Đang tạo phòng học...</span>
                                ) : isSafeHttpUrl(item.meetUrl) ? (
                                  <a
                                    href={item.meetUrl!}
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    className="button button-primary button-small"
                                  >
                                    <Video size={14} aria-hidden="true" /> Vào phòng học
                                  </a>
                                ) : (
                                  <span className="portal-table-sub">Chưa có liên kết</span>
                                )
                              ) : item.status === 'UPCOMING' ? (
                                <span className="portal-table-sub">Mở trước 10 phút</span>
                              ) : item.youtubeUrl ? (
                                (() => {
                                  const parsed = parseEmbedVideo(item.youtubeUrl);
                                  if (parsed.provider === 'invalid') {
                                    return (
                                      <span className="portal-table-sub">Liên kết không hợp lệ</span>
                                    );
                                  }
                                  if (parsed.provider === 'external') {
                                    return (
                                      <a
                                        href={parsed.openUrl}
                                        target="_blank"
                                        rel="noopener noreferrer"
                                        className="button button-secondary button-small"
                                      >
                                        <PlayCircle size={14} aria-hidden="true" /> Xem lại
                                      </a>
                                    );
                                  }
                                  const provider: 'drive' | 'youtube' = parsed.provider;
                                  return (
                                    <button
                                      type="button"
                                      className="button button-secondary button-small"
                                      onClick={() =>
                                        setReplayVideo({
                                          title: item.title,
                                          subtitle: `${selectedClass.title} · ${formatDateTimeShort(item.startsAt)}`,
                                          embedUrl: parsed.embedUrl,
                                          openUrl: parsed.openUrl,
                                          provider,
                                        })
                                      }
                                    >
                                      <PlayCircle size={14} aria-hidden="true" /> Xem lại
                                    </button>
                                  );
                                })()
                              ) : (
                                <span className="portal-table-sub">Chưa có video</span>
                              )}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              ) : (
                <div
                  id="panel-class-contests"
                  role="tabpanel"
                  aria-labelledby="tab-class-contests"
                >
                  {!selectedClass.contests.length ? (
                    <Empty
                      icon={<Trophy size={28} aria-hidden="true" />}
                      title="Chưa có kỳ thi nào được gán cho lớp này"
                      description="Kỳ thi của lớp sẽ hiển thị tại đây khi được giáo viên gán."
                    />
                  ) : (
                    <div className="portal-table-wrap">
                      <table className="portal-table portal-table-cards">
                        <thead>
                          <tr>
                            <th>Kỳ thi</th>
                            <th>Khung giờ</th>
                            <th>Trạng thái</th>
                            <th style={{ textAlign: 'right' }}>Thao tác</th>
                          </tr>
                        </thead>
                        <tbody>
                          {selectedClass.contests.map((ct) => {
                            const examHref = ct.examId
                              ? `/exams/${ct.examId}?contestId=${encodeURIComponent(ct.id)}`
                              : null;
                            const canPractice = Boolean(
                              ct.status === 'ENDED' &&
                                (ct.virtualAvailable ?? ct.allowVirtualAfterEnd) &&
                                examHref,
                            );
                            return (
                              <tr key={ct.id}>
                                <td data-label="Kỳ thi">
                                  <strong>{ct.title}</strong>
                                  <div className="portal-table-sub">Mã: {ct.code}</div>
                                </td>
                                <td data-label="Khung giờ">
                                  <div>{formatSessionRange(ct.startsAt, ct.endsAt)}</div>
                                  {ct.timeLimitMinutes && (
                                    <div className="portal-table-sub">
                                      {ct.timeLimitMinutes} phút
                                    </div>
                                  )}
                                </td>
                                <td data-label="Trạng thái">
                                  <span
                                    className={`status-badge ${
                                      ct.status === 'RUNNING'
                                        ? 'status-badge-progress'
                                        : ct.status === 'ENDED'
                                          ? 'status-badge-done'
                                          : ''
                                    }`}
                                  >
                                    {ct.status === 'RUNNING'
                                      ? 'Đang diễn ra'
                                      : ct.status === 'ENDED'
                                        ? 'Đã kết thúc'
                                        : 'Sắp diễn ra'}
                                  </span>
                                </td>
                                <td data-label="Thao tác" style={{ textAlign: 'right' }}>
                                  {ct.status === 'RUNNING' ? (
                                    examHref ? (
                                      <Link
                                        href={examHref}
                                        className="button button-primary button-small"
                                      >
                                        Vào thi
                                      </Link>
                                    ) : (
                                      <span className="portal-table-sub">Chưa gắn đề</span>
                                    )
                                  ) : ct.status === 'UPCOMING' ? (
                                    examHref ? (
                                      <Link
                                        href={examHref}
                                        className="button button-secondary button-small"
                                      >
                                        Phòng chờ
                                      </Link>
                                    ) : (
                                      <span className="portal-table-sub">Chờ giờ mở</span>
                                    )
                                  ) : (
                                    <div
                                      className="portal-table-badges"
                                      style={{ justifyContent: 'flex-end' }}
                                    >
                                      {canPractice && examHref && (
                                        <Link
                                          href={examHref}
                                          className="button button-secondary button-small"
                                        >
                                          Luyện tập
                                        </Link>
                                      )}
                                      {ct.scoreboardAvailable && (
                                        <button
                                          type="button"
                                          className="button button-secondary button-small"
                                          onClick={() => setScoreboardContest(ct)}
                                        >
                                          Bảng xếp hạng
                                        </button>
                                      )}
                                      {!canPractice && !ct.scoreboardAvailable && (
                                        <span className="portal-table-sub">—</span>
                                      )}
                                    </div>
                                  )}
                                </td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>
                  )}
                </div>
              )}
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

      <Dialog
        open={Boolean(replayVideo)}
        onOpenChange={(open) => {
          if (!open) setReplayVideo(null);
        }}
        size="video"
        hideHeader
        title={replayVideo ? `Xem lại bài giảng: ${replayVideo.title}` : 'Xem lại bài giảng'}
      >
        {replayVideo && (
          <>
            <div
              style={{
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
                flexWrap: 'wrap',
                gap: '10px 12px',
                padding: '14px 18px',
                borderBottom: '1px solid var(--border)',
              }}
            >
              <div style={{ minWidth: 0, flex: '1 1 200px' }}>
                <strong style={{ fontSize: '1rem' }}>{replayVideo.title}</strong>
                <div className="portal-table-sub">{replayVideo.subtitle}</div>
              </div>
              <div style={{ display: 'flex', gap: '8px', alignItems: 'center' }}>
                <a
                  href={replayVideo.openUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="button button-secondary button-small"
                >
                  <ExternalLink size={14} aria-hidden="true" /> Mở cửa sổ mới
                </a>
                <button
                  type="button"
                  className="icon-button"
                  onClick={() => setReplayVideo(null)}
                  aria-label="Đóng trình phát video"
                >
                  <X size={18} aria-hidden="true" />
                </button>
              </div>
            </div>
            <div style={{ position: 'relative', width: '100%', paddingTop: '56.25%', background: '#000' }}>
              {!videoLoaded && (
                <div
                  role="status"
                  style={{
                    position: 'absolute',
                    inset: 0,
                    display: 'grid',
                    placeItems: 'center',
                    color: '#e2e8f0',
                    fontSize: '0.9rem',
                  }}
                >
                  Đang tải trình phát video...
                </div>
              )}
              <iframe
                src={replayVideo.embedUrl}
                title={replayVideo.title}
                onLoad={() => setVideoLoaded(true)}
                referrerPolicy="strict-origin-when-cross-origin"
                allow="autoplay; fullscreen; encrypted-media; picture-in-picture"
                allowFullScreen
                style={{
                  position: 'absolute',
                  inset: 0,
                  width: '100%',
                  height: '100%',
                  border: 0,
                }}
              />
            </div>
            {replayVideo.provider === 'drive' && (
              <div
                className="portal-table-sub"
                style={{ padding: '10px 18px', borderTop: '1px solid var(--border)' }}
              >
                Nếu khung phát yêu cầu đăng nhập, chọn <strong>Mở cửa sổ mới</strong> bằng đúng Gmail đã liên kết.
              </div>
            )}
          </>
        )}
      </Dialog>
    </div>
  );
}
