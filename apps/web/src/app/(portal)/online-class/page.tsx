'use client';

import { useState } from 'react';
import Link from 'next/link';
import { useQuery } from '@tanstack/react-query';
import {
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
        <div style={{ display: 'grid', gap: '28px' }}>
          {/* Danh sách lớp học (dạng bảng ngang chuẩn) */}
          <section>
            <h2 style={{ marginBottom: '12px', fontSize: '1.15rem' }}>
              Danh sách lớp của bạn ({items.length})
            </h2>
            <div className="admin-table-wrap">
              <table className="admin-table">
                <thead>
                  <tr>
                    <th>Lớp học</th>
                    <th>Môn & Giảng viên</th>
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
                          isSelected
                            ? { background: 'var(--surface-subtle, #f1f5f9)' }
                            : undefined
                        }
                      >
                        <td>
                          <strong>{cls.title}</strong>
                          {cls.description && <div className="admin-sub">{cls.description}</div>}
                        </td>
                        <td>
                          <div>{cls.subjectName}</div>
                          <div className="admin-sub">{cls.teacherName}</div>
                        </td>
                        <td>
                          <div className="admin-actions-inline">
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
                <div className="admin-table-wrap">
                  <table className="admin-table">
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
                              <div className="admin-sub">{item.description}</div>
                            )}
                          </td>
                          <td>
                            <div>
                              <Clock3 size={13} aria-hidden="true" />{' '}
                              {new Date(item.startsAt).toLocaleString('vi-VN')}
                            </div>
                            <div className="admin-sub">
                              đến{' '}
                              {new Date(item.endsAt).toLocaleTimeString('vi-VN', {
                                hour: '2-digit',
                                minute: '2-digit',
                              })}
                            </div>
                          </td>
                          <td>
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
                          </td>
                          <td style={{ textAlign: 'right' }}>
                            {item.status === 'LIVE' ? (
                              item.meetUrl ? (
                                <a
                                  href={item.meetUrl}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  className="button button-primary button-small"
                                >
                                  <Video size={14} aria-hidden="true" /> Vào Google Meet{' '}
                                  <ExternalLink size={13} aria-hidden="true" />
                                </a>
                              ) : (
                                <span className="admin-sub">Chờ link Google Meet</span>
                              )
                            ) : item.status === 'UPCOMING' ? (
                              <span className="admin-sub">Mở trước giờ học 10 phút</span>
                            ) : item.youtubeUrl ? (
                              <a
                                href={item.youtubeUrl}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="button button-secondary button-small"
                              >
                                <PlayCircle size={14} aria-hidden="true" /> Xem lại YouTube
                              </a>
                            ) : (
                              <span className="admin-sub">Chưa có video xem lại</span>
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
                  description="Khi giáo viên gán kỳ thi cho lớp học, danh sách kỳ thi sẽ hiển thị tại đây."
                />
              ) : (
                <div className="admin-table-wrap">
                  <table className="admin-table">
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
                            <div className="admin-sub">Mã: {ct.code}</div>
                          </td>
                          <td>
                            <div>{new Date(ct.startsAt).toLocaleString('vi-VN')}</div>
                            <div className="admin-sub">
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
                            {ct.status === 'RUNNING' && ct.examId ? (
                              <Link
                                href={`/exams/${ct.examId}`}
                                className="button button-primary button-small"
                              >
                                <Trophy size={14} aria-hidden="true" /> Vào phòng thi
                              </Link>
                            ) : ct.status === 'UPCOMING' ? (
                              <span className="admin-sub">Chờ đến giờ mở</span>
                            ) : (
                              <Link href="/contests" className="button button-secondary button-small">
                                <Trophy size={14} aria-hidden="true" /> Xem kết quả / BXH
                              </Link>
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
    </div>
  );
}
