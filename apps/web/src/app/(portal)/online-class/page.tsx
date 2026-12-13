'use client';

import Link from 'next/link';
import { useQuery } from '@tanstack/react-query';
import { Calendar, Clock3, ExternalLink, Lock, PlayCircle, Video } from 'lucide-react';
import { useUser } from '@/components/providers';
import { api } from '@/lib/api';
import { Empty, Failure, PageHeading } from '@/components/common';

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
  const classes = useQuery({
    queryKey: ['student-online-classes'],
    queryFn: () => api<OnlineClassResponse>('/online-classes'),
    enabled: !!user.data,
    refetchInterval: 30000,
  });

  return (
    <div className="container section">
      <PageHeading
        eyebrow="LỚP HỌC TRỰC TUYẾN"
        title="Học online"
        description="Lịch học trực tuyến qua Google Meet và kho video xem lại bài giảng dành riêng cho học sinh được cấp quyền."
      />

      {user.isPending ? (
        <div className="skeleton-list" role="status" aria-label="Đang kiểm tra tài khoản">
          <div className="skeleton-row" />
          <div className="skeleton-row" />
        </div>
      ) : !user.data ? (
        <Empty
          icon={<Lock size={32} aria-hidden="true" />}
          title="Đăng nhập để xem lịch học online"
          description="Chỉ học sinh được cấp quyền mới có thể xem lịch học, vào phòng Google Meet và xem lại bài giảng."
          action={
            <Link className="button button-primary" href="/login?next=/online-class">
              Đăng nhập ngay
            </Link>
          }
        />
      ) : classes.isPending ? (
        <div className="skeleton-list" role="status" aria-label="Đang tải lịch học">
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
      ) : !classes.data.items.length ? (
        <Empty
          icon={<Calendar size={32} aria-hidden="true" />}
          title="Chưa có lịch học online"
          description="Khi giáo viên tạo lịch học mới cho lớp của bạn, buổi học sẽ tự động hiển thị tại đây."
        />
      ) : (
        <div className="online-class-grid">
          {classes.data.items.map((item) => {
            const embedUrl = item.youtubeUrl ? toYoutubeEmbed(item.youtubeUrl) : null;
            return (
              <article key={item.id} className="online-class-card">
                <div className="online-class-top">
                  <span className="eyebrow">
                    {item.subjectName} · {item.teacherName}
                  </span>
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

                {item.status === 'LIVE' && item.meetUrl && (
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
                )}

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
                        Buổi học đã kết thúc. Đang chờ giáo viên cập nhật link YouTube xem lại.
                      </p>
                    )}
                  </div>
                )}
              </article>
            );
          })}
        </div>
      )}
    </div>
  );
}
