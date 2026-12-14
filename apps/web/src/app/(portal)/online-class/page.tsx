'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useQuery } from '@tanstack/react-query';
import {
  Calendar,
  Clock3,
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

function isSafeHttpUrl(url?: string | null): boolean {
  if (!url) return false;
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch {
    return false;
  }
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

    if (host.includes('drive.google.com') || host.includes('docs.google.com')) {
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

    if (host.includes('youtube.com') || host.includes('youtu.be') || host.includes('youtube-nocookie.com')) {
      let id = parsed.searchParams.get('v');
      if (!id && host.includes('youtu.be')) {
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

function formatSessionEnd(startsAt: string, endsAt: string): string {
  const s = new Date(startsAt);
  const e = new Date(endsAt);
  const sameDay =
    s.getFullYear() === e.getFullYear() &&
    s.getMonth() === e.getMonth() &&
    s.getDate() === e.getDate();
  return sameDay
    ? e.toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit' })
    : e.toLocaleString('vi-VN');
}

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

  const isStaff = Boolean(
    user.data?.roles.includes('ADMIN') || user.data?.roles.includes('TEACHER'),
  );
  useEffect(() => {
    if (isStaff) router.replace('/admin');
  }, [isStaff, router]);

  useEffect(() => {
    if (!replayVideo) return;
    setVideoLoaded(false);
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setReplayVideo(null);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => {
      document.body.style.overflow = prevOverflow;
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [replayVideo]);

  const classes = useQuery({
    queryKey: ['student-online-classes'],
    queryFn: () => api<OnlineClassResponse>('/online-classes'),
    enabled: !!user.data && !isStaff && !user.data.mustChangePassword && !user.data.mustLinkGoogle,
    refetchInterval: 30000,
  });

  if (isStaff) return null;

  const items = classes.data?.items ?? [];
  const selectedClass = items.find((c) => c.id === selectedId) ?? items[0] ?? null;

  const scheduleItems: StudentSession[] = selectedClass
    ? selectedClass.sessions.length > 0
      ? selectedClass.sessions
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
        ]
    : [];

  return (
    <div className="container section">
      <PageHeading eyebrow="HỌC TẬP" title="Lớp học trực tuyến" />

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
      ) : !items.length ? (
        <Empty
          icon={<Calendar size={32} aria-hidden="true" />}
          title="Chưa có lớp học trực tuyến"
          description="Lớp học sẽ hiển thị tại đây khi giáo viên thêm bạn vào lớp."
        />
      ) : (
        <div style={{ display: 'grid', gap: '28px' }}>
          {/* Danh sách lớp học (dạng bảng ngang chuẩn) */}
          <section>
            <h2 style={{ marginBottom: '12px', fontSize: '1.15rem' }}>
              Danh sách lớp của bạn ({items.length})
            </h2>
            <div className="portal-table-wrap">
              <table className="portal-table">
                <thead>
                  <tr>
                    <th>Lớp học</th>
                    <th>Môn & Giáo viên</th>
                    <th>Nội dung</th>
                    <th style={{ textAlign: 'right' }}>Thao tác</th>
                  </tr>
                </thead>
                <tbody>
                  {items.map((cls) => {
                    const isSelected = selectedClass?.id === cls.id;
                    return (
                      <tr
                        key={cls.id}
                        style={
                          isSelected ? { background: 'var(--soft-blue)' } : undefined
                        }
                      >
                        <td>
                          <strong>{cls.title}</strong>
                        </td>
                        <td>
                          <div>{cls.subjectName}</div>
                          <div className="portal-table-sub">{cls.teacherName}</div>
                        </td>
                        <td>
                          <div className="portal-table-badges">
                            <span className="status-badge">
                              <Calendar size={12} aria-hidden="true" />{' '}
                              {cls.sessions.length || 1} buổi học
                            </span>
                            <span className="status-badge">
                              <Trophy size={12} aria-hidden="true" /> {cls.contests.length} kỳ thi
                            </span>
                          </div>
                        </td>
                        <td style={{ textAlign: 'right' }}>
                          <button
                            type="button"
                            className={`button button-small ${isSelected ? 'button-primary' : 'button-secondary'}`}
                            onClick={() => setSelectedId(cls.id)}
                          >
                            {isSelected ? 'Đang xem' : 'Mở lớp'}
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </section>

          {/* Chi tiết lớp học đang chọn */}
          {selectedClass && (
            <section>
              <div
                style={{
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  flexWrap: 'wrap',
                  gap: '12px',
                  marginBottom: '14px',
                }}
              >
                <div>
                  <span className="eyebrow">
                    {selectedClass.subjectName} · {selectedClass.teacherName}
                  </span>
                  <h2 style={{ margin: '4px 0 0', fontSize: '1.25rem' }}>{selectedClass.title}</h2>
                </div>
                <div
                  role="tablist"
                  aria-label="Nội dung lớp học"
                  style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}
                >
                  <button
                    type="button"
                    role="tab"
                    id="tab-class-schedule"
                    aria-controls="panel-class-schedule"
                    aria-selected={activeTab === 'schedule'}
                    className={`button button-small ${activeTab === 'schedule' ? 'button-primary' : 'button-secondary'}`}
                    onClick={() => setActiveTab('schedule')}
                  >
                    <Calendar size={14} aria-hidden="true" /> Lịch học ({scheduleItems.length})
                  </button>
                  <button
                    type="button"
                    role="tab"
                    id="tab-class-contests"
                    aria-controls="panel-class-contests"
                    aria-selected={activeTab === 'contests'}
                    className={`button button-small ${activeTab === 'contests' ? 'button-primary' : 'button-secondary'}`}
                    onClick={() => setActiveTab('contests')}
                  >
                    <Trophy size={14} aria-hidden="true" /> Kỳ thi của lớp (
                    {selectedClass.contests.length})
                  </button>
                </div>
              </div>

              {activeTab === 'schedule' ? (
                <div className="portal-table-wrap">
                  <table className="portal-table">
                    <thead>
                      <tr>
                        <th>Buổi học</th>
                        <th>Thời gian</th>
                        <th>Trạng thái</th>
                        <th style={{ textAlign: 'right' }}>Vào lớp / Xem lại</th>
                      </tr>
                    </thead>
                    <tbody>
                      {scheduleItems.map((item) => (
                        <tr key={item.id}>
                          <td>
                            <strong>{item.title}</strong>
                            {item.description && (
                              <div className="portal-table-sub">{item.description}</div>
                            )}
                          </td>
                          <td>
                            <div>
                              <Clock3 size={13} aria-hidden="true" />{' '}
                              {new Date(item.startsAt).toLocaleString('vi-VN')}
                            </div>
                            <div className="portal-table-sub">
                              đến {formatSessionEnd(item.startsAt, item.endsAt)}
                              {item.status === 'ENDED' &&
                                item.actualEndedAt &&
                                Date.parse(item.actualEndedAt) > Date.parse(item.endsAt) + 2 * 60_000 && (
                                  <> · kết thúc {formatSessionEnd(item.startsAt, item.actualEndedAt)}</>
                                )}
                            </div>
                          </td>
                          <td>
                            <div className="portal-table-badges">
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
                                    ? 'Đang diễn ra (quá giờ)'
                                    : 'Đang diễn ra'
                                  : item.status === 'ENDED'
                                    ? 'Đã kết thúc'
                                    : 'Sắp diễn ra'}
                              </span>
                              {item.status === 'LIVE' && item.teacherInMeet && (
                                <span className="status-badge status-badge-done">
                                  GV đang trong phòng họp
                                </span>
                              )}
                              {item.myAttendance && (
                                <span
                                  className={`status-badge ${
                                    item.myAttendance.status === 'PRESENT'
                                      ? 'status-badge-done'
                                      : item.myAttendance.status === 'PARTIAL'
                                        ? 'status-badge-progress'
                                        : ''
                                  }`}
                                >
                                  {item.myAttendance.status === 'PRESENT'
                                    ? `Đã điểm danh (${item.myAttendance.durationMinutes} phút)`
                                    : item.myAttendance.status === 'PARTIAL'
                                      ? `Chưa đủ ${item.minAttendanceMinutes ?? 30} phút (${item.myAttendance.durationMinutes} phút)`
                                      : item.myAttendance.status === 'EXCUSED'
                                        ? 'Nghỉ có phép'
                                        : 'Vắng mặt'}
                                </span>
                              )}
                            </div>
                          </td>
                          <td style={{ textAlign: 'right' }}>
                            {item.status === 'LIVE' ? (
                              isSafeHttpUrl(item.meetUrl) ? (
                                <a
                                  href={item.meetUrl!}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  className="button button-primary button-small"
                                >
                                  <Video size={14} aria-hidden="true" /> Vào phòng học{' '}
                                  <ExternalLink size={13} aria-hidden="true" />
                                </a>
                              ) : (
                                <span className="portal-table-sub">Chưa có liên kết phòng học</span>
                              )
                            ) : item.status === 'UPCOMING' ? (
                              <span className="portal-table-sub">Mở trước giờ học 10 phút</span>
                            ) : item.youtubeUrl ? (
                              (() => {
                                const parsed = parseEmbedVideo(item.youtubeUrl);
                                if (parsed.provider === 'invalid') {
                                  return (
                                    <span className="portal-table-sub">Liên kết video không hợp lệ</span>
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
                                      <PlayCircle size={14} aria-hidden="true" /> Xem lại bài giảng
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
                                        subtitle: `${selectedClass.title} · ${new Date(item.startsAt).toLocaleString('vi-VN')}`,
                                        embedUrl: parsed.embedUrl,
                                        openUrl: parsed.openUrl,
                                        provider,
                                      })
                                    }
                                  >
                                    <PlayCircle size={14} aria-hidden="true" /> Xem lại bài giảng
                                  </button>
                                );
                              })()
                            ) : (
                              <span className="portal-table-sub">Chưa có video xem lại</span>
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : !selectedClass.contests.length ? (
                <Empty
                  icon={<Trophy size={28} aria-hidden="true" />}
                  title="Chưa có kỳ thi nào được gán cho lớp này"
                  description="Kỳ thi của lớp sẽ hiển thị tại đây khi được giáo viên gán."
                />
              ) : (
                <div className="portal-table-wrap">
                  <table className="portal-table">
                    <thead>
                      <tr>
                        <th>Kỳ thi</th>
                        <th>Khung giờ</th>
                        <th>Trạng thái</th>
                        <th style={{ textAlign: 'right' }}>Thao tác</th>
                      </tr>
                    </thead>
                    <tbody>
                      {selectedClass.contests.map((ct) => (
                        <tr key={ct.id}>
                          <td>
                            <strong>{ct.title}</strong>
                            <div className="portal-table-sub">Mã: {ct.code}</div>
                          </td>
                          <td>
                            <div>{new Date(ct.startsAt).toLocaleString('vi-VN')}</div>
                            <div className="portal-table-sub">
                              đến {new Date(ct.endsAt).toLocaleString('vi-VN')}
                              {ct.timeLimitMinutes ? ` · ${ct.timeLimitMinutes} phút` : ''}
                            </div>
                          </td>
                          <td>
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
                          <td style={{ textAlign: 'right' }}>
                            {ct.status === 'RUNNING' ? (
                              ct.examId ? (
                                <Link
                                  href={`/exams/${ct.examId}`}
                                  className="button button-primary button-small"
                                >
                                  <Trophy size={14} aria-hidden="true" /> Vào thi
                                </Link>
                              ) : (
                                <span className="portal-table-sub">Chưa gắn đề</span>
                              )
                            ) : ct.status === 'UPCOMING' ? (
                              <span className="portal-table-sub">Chờ đến giờ mở</span>
                            ) : ct.scoreboardAvailable ? (
                              <Link href="/contests" className="button button-secondary button-small">
                                <Trophy size={14} aria-hidden="true" /> Xem bảng xếp hạng
                              </Link>
                            ) : (
                              <span className="portal-table-sub">Đã kết thúc</span>
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </section>
          )}
        </div>
      )}
      {replayVideo && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label={`Xem lại bài giảng: ${replayVideo.title}`}
          onClick={() => setReplayVideo(null)}
          style={{
            position: 'fixed',
            inset: 0,
            zIndex: 120,
            background: 'rgba(15, 23, 42, 0.72)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            padding: '16px',
          }}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            style={{
              width: 'min(960px, calc((100dvh - 180px) * 16 / 9), 100%)',
              maxHeight: 'calc(100dvh - 32px)',
              overflowY: 'auto',
              background: 'var(--surface)',
              color: 'var(--text)',
              borderRadius: '14px',
              border: '1px solid var(--border)',
              boxShadow: '0 24px 60px rgba(0, 0, 0, 0.35)',
            }}
          >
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
                <strong style={{ fontSize: '1.02rem' }}>{replayVideo.title}</strong>
                <div className="portal-table-sub">{replayVideo.subtitle}</div>
              </div>
              <div style={{ display: 'flex', gap: '8px', alignItems: 'center', flexWrap: 'wrap' }}>
                <a
                  href={replayVideo.openUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="button button-secondary button-small"
                >
                  <ExternalLink size={14} aria-hidden="true" /> Mở ở cửa sổ mới
                </a>
                <button
                  type="button"
                  className="button button-secondary button-small"
                  onClick={() => setReplayVideo(null)}
                  aria-label="Đóng trình phát video"
                >
                  <X size={15} aria-hidden="true" /> Đóng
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
                Video được bảo vệ quyền xem riêng cho lớp. Nếu khung phát yêu cầu đăng nhập hoặc báo
                chưa có quyền, hãy bấm <strong>Mở ở cửa sổ mới</strong> và đăng nhập đúng email đã
                đăng ký với giáo viên.
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
