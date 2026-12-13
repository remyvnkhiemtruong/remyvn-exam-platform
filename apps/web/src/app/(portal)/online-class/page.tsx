'use client';

import { useState } from 'react';
import Link from 'next/link';
import { useQuery } from '@tanstack/react-query';
import {
  BookOpen,
  Calendar,
  Clock3,
  ExternalLink,
  Lock,
  PlayCircle,
  Trophy,
  Video,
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
  meetUrl: string | null;
  youtubeUrl: string | null;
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

function toYoutubeEmbed(url: string): string | null {
  try {
    const u = new URL(url);
    if (u.hostname.includes('youtu.be')) {
      const id = u.pathname.replace('/', '').trim();
      return id ? `https://www.youtube.com/embed/${id}` : null;
    }
    if (u.hostname.includes('youtube.com')) {
      const id = u.searchParams.get('v');
      if (id) return `https://www.youtube.com/embed/${id}`;
      if (u.pathname.startsWith('/embed/')) return url;
    }
  } catch {
    return null;
  }
  return null;
}

export default function OnlineClassPage() {
  const user = useUser();
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [activeTab, setActiveTab] = useState<'schedule' | 'contests'>('schedule');

  const classes = useQuery({
    queryKey: ['student-online-classes'],
    queryFn: () => api<OnlineClassResponse>('/online-classes'),
    enabled: !!user.data,
    refetchInterval: 30000,
  });

  const items = classes.data?.items ?? [];
  const selectedClass = items.find((c) => c.id === selectedId) ?? items[0] ?? null;

  // Fallback to class-level session if no child sessions exist yet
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
      <PageHeading
        eyebrow="LỚP HỌC TRỰC TUYẾN"
        title="Lớp học online"
        description="Danh sách lớp học bạn được cấp quyền, lịch học Google Meet, video xem lại bài giảng và các kỳ thi gán riêng cho lớp."
      />

      {user.isPending ? (
        <div className="skeleton-list" role="status" aria-label="Đang kiểm tra tài khoản">
          <div className="skeleton-row" />
          <div className="skeleton-row" />
        </div>
      ) : !user.data ? (
        <Empty
          icon={<Lock size={32} aria-hidden="true" />}
          title="Đăng nhập để xem lớp học online"
          description="Chỉ học sinh được cấp quyền mới có thể xem danh sách lớp, lịch học và kỳ thi của lớp."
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
          title="Chưa được cấp quyền lớp học online"
          description={
            classes.data?.reason ??
            'Tài khoản của bạn chưa được mở quyền tham gia lớp học online.'
          }
        />
      ) : !items.length ? (
        <Empty
          icon={<Calendar size={32} aria-hidden="true" />}
          title="Chưa có lớp học online"
          description="Khi giáo viên mở lớp học mới cho bạn, lớp học sẽ tự động hiển thị tại đây."
        />
      ) : (
        <div style={{ display: 'grid', gap: '24px' }}>
          {/* Danh sách lớp học */}
          <div className="online-class-grid">
            {items.map((cls) => {
              const isSelected = selectedClass?.id === cls.id;
              return (
                <article
                  key={cls.id}
                  role="button"
                  tabIndex={0}
                  aria-pressed={isSelected}
                  className="online-class-card"
                  style={{
                    cursor: 'pointer',
                    borderColor: isSelected ? 'var(--accent, #1e3a5f)' : undefined,
                    boxShadow: isSelected ? '0 0 0 2px rgba(30, 58, 95, 0.15)' : undefined,
                  }}
                  onClick={() => setSelectedId(cls.id)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      setSelectedId(cls.id);
                    }
                  }}
                >
                  <div className="online-class-top">
                    <span className="eyebrow">
                      {cls.subjectName} · {cls.teacherName}
                    </span>
                    <span className="status-badge">
                      <BookOpen size={12} aria-hidden="true" /> Lớp học
                    </span>
                  </div>
                  <h3>{cls.title}</h3>
                  {cls.description && <p className="online-class-desc">{cls.description}</p>}
                  <div className="exam-meta" style={{ display: 'flex', gap: '16px', flexWrap: 'wrap' }}>
                    <span>
                      <Calendar size={14} aria-hidden="true" />{' '}
                      {cls.sessions.length || 1} buổi học
                    </span>
                    <span>
                      <Trophy size={14} aria-hidden="true" /> {cls.contests.length} kỳ thi
                    </span>
                  </div>
                </article>
              );
            })}
          </div>

          {/* Chi tiết lớp học đang chọn */}
          {selectedClass && (
            <section className="admin-card" style={{ padding: '24px' }}>
              <div
                style={{
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  flexWrap: 'wrap',
                  gap: '12px',
                  marginBottom: '20px',
                }}
              >
                <div>
                  <span className="eyebrow">
                    {selectedClass.subjectName} · {selectedClass.teacherName}
                  </span>
                  <h2 style={{ margin: '4px 0 0' }}>{selectedClass.title}</h2>
                </div>
                <div role="tablist" style={{ display: 'flex', gap: '8px' }}>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={activeTab === 'schedule'}
                    className={`button button-small ${activeTab === 'schedule' ? 'button-primary' : 'button-secondary'}`}
                    onClick={() => setActiveTab('schedule')}
                  >
                    <Calendar size={14} aria-hidden="true" /> Lịch học ({scheduleItems.length})
                  </button>
                  <button
                    type="button"
                    role="tab"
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
                <div className="online-class-grid">
                  {scheduleItems.map((item) => {
                    const embedUrl = item.youtubeUrl ? toYoutubeEmbed(item.youtubeUrl) : null;
                    return (
                      <article key={item.id} className="online-class-card">
                        <div className="online-class-top">
                          <span className="eyebrow">Buổi học</span>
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
                              ? 'Đang diễn ra'
                              : item.status === 'ENDED'
                                ? 'Đã kết thúc'
                                : 'Sắp diễn ra'}
                          </span>
                        </div>
                        <h3>{item.title}</h3>
                        {item.description && <p className="online-class-desc">{item.description}</p>}
                        <p className="exam-meta">
                          <Clock3 size={14} aria-hidden="true" />{' '}
                          {new Date(item.startsAt).toLocaleString('vi-VN')} –{' '}
                          {new Date(item.endsAt).toLocaleTimeString('vi-VN', {
                            hour: '2-digit',
                            minute: '2-digit',
                          })}
                        </p>

                        {item.status === 'LIVE' &&
                          (item.meetUrl ? (
                            <div className="online-class-actions">
                              <a
                                href={item.meetUrl}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="button button-primary"
                              >
                                <Video size={17} aria-hidden="true" /> Vào lớp Google Meet{' '}
                                <ExternalLink size={15} aria-hidden="true" />
                              </a>
                            </div>
                          ) : (
                            <p className="detail-mode-note">
                              Buổi học đang diễn ra. Đang chờ giáo viên cập nhật link Google Meet.
                            </p>
                          ))}

                        {item.status === 'UPCOMING' && (
                          <p className="detail-mode-note">
                            Link Google Meet sẽ tự động hiển thị trước giờ học 10 phút.
                          </p>
                        )}

                        {item.status === 'ENDED' && (
                          <div className="online-class-replay">
                            {item.youtubeUrl ? (
                              <>
                                {embedUrl && (
                                  <div className="online-class-video">
                                    <iframe
                                      src={embedUrl}
                                      title={item.title}
                                      allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture"
                                      allowFullScreen
                                    />
                                  </div>
                                )}
                                <a
                                  href={item.youtubeUrl}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  className="button button-secondary button-small"
                                >
                                  <PlayCircle size={16} aria-hidden="true" /> Mở trên YouTube
                                </a>
                              </>
                            ) : (
                              <p className="detail-mode-note">
                                Buổi học đã kết thúc. Đang chờ giáo viên cập nhật link YouTube xem
                                lại.
                              </p>
                            )}
                          </div>
                        )}
                      </article>
                    );
                  })}
                </div>
              ) : !selectedClass.contests.length ? (
                <Empty
                  icon={<Trophy size={28} aria-hidden="true" />}
                  title="Chưa có kỳ thi nào được gán cho lớp này"
                  description="Khi giáo viên gán kỳ thi cho lớp học, danh sách kỳ thi sẽ hiển thị tại đây."
                />
              ) : (
                <div className="online-class-grid">
                  {selectedClass.contests.map((ct) => (
                    <article key={ct.id} className="online-class-card">
                      <div className="online-class-top">
                        <span className="eyebrow">Mã kỳ thi: {ct.code}</span>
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
                      </div>
                      <h3>{ct.title}</h3>
                      {ct.description && <p className="online-class-desc">{ct.description}</p>}
                      <p className="exam-meta">
                        <Clock3 size={14} aria-hidden="true" />{' '}
                        {new Date(ct.startsAt).toLocaleString('vi-VN')} –{' '}
                        {new Date(ct.endsAt).toLocaleString('vi-VN')}
                        {ct.timeLimitMinutes ? ` · ${ct.timeLimitMinutes} phút` : ''}
                      </p>
                      <div className="online-class-actions">
                        {ct.status === 'RUNNING' && ct.examId ? (
                          <Link
                            href={`/exams/${ct.examId}`}
                            className="button button-primary button-small"
                          >
                            <Trophy size={15} aria-hidden="true" /> Vào phòng thi
                          </Link>
                        ) : ct.status === 'UPCOMING' ? (
                          <span className="detail-mode-note">
                            Nút Vào phòng thi sẽ mở khi đến giờ bắt đầu.
                          </span>
                        ) : (
                          <Link href="/contests" className="button button-secondary button-small">
                            <Trophy size={15} aria-hidden="true" /> Xem kết quả / BXH
                          </Link>
                        )}
                      </div>
                    </article>
                  ))}
                </div>
              )}
            </section>
          )}
        </div>
      )}
    </div>
  );
}
