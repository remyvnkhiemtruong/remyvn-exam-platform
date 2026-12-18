'use client';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useQuery } from '@tanstack/react-query';
import { useUser } from '@/components/providers';
import { api } from '@/lib/api';
import { Empty, Failure } from '@/components/common';
import { EnrollmentStatusBanner } from '@/components/enrollment-status-banner';
import { useEffect, useState } from 'react';
import { ArrowRight, ShieldAlert, ShieldCheck } from 'lucide-react';
import { formatDateTimeShort } from '@/lib/format';
import { StudentSecurityPanel } from '@/features/student/student-security-panel';
import type { AttemptStatus, Mode } from '@/lib/types';
import {
  ATTEMPT_STATUS_LABELS,
  MODE_LABELS,
  formatExamCode,
} from '../../../../../../packages/exam-config/src/index';

type StudentAttemptItem = {
  id: string;
  examId?: string;
  title?: string;
  examTitle?: string;
  subjectName?: string;
  typeCode?: string;
  mode?: Mode;
  status: AttemptStatus | string;
  startedAt: string;
  submittedAt?: string | null;
  score?: number | null;
  maxPoints?: number;
  pendingManual?: boolean;
};

export default function Student() {
  const [section, setSection] = useState<'attempts' | 'security'>('attempts');
  const [filter, setFilter] = useState('ALL');
  const router = useRouter();
  const user = useUser();
  const isStaff = Boolean(
    user.data?.roles.includes('ADMIN') || user.data?.roles.includes('TEACHER'),
  );
  useEffect(() => {
    if (isStaff) router.replace('/admin');
  }, [isStaff, router]);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const raw = new URLSearchParams(window.location.search).get('section');
    if (raw === 'security') setSection('security');
    else if (raw === 'attempts') setSection('attempts');
  }, []);

  function selectSection(next: 'attempts' | 'security') {
    setSection(next);
    if (typeof window === 'undefined') return;
    const sp = new URLSearchParams(window.location.search);
    if (next === 'attempts') sp.delete('section');
    else sp.set('section', next);
    const qs = sp.toString();
    window.history.replaceState({}, '', `${window.location.pathname}${qs ? `?${qs}` : ''}`);
  }

  const attempts = useQuery({
    queryKey: ['my-attempts'],
    queryFn: () => api<{ items: StudentAttemptItem[] }>('/student/attempts'),
    enabled: !!user.data && !isStaff && !user.data.mustChangePassword && !user.data.mustLinkGoogle,
  });

  const onlineClasses = useQuery({
    queryKey: ['student-online-classes', user.data?.id],
    queryFn: () =>
      api<{
        permitted: boolean;
        items: Array<{ id: string; title: string; subjectName: string; teacherName: string }>;
      }>('/online-classes'),
    enabled: !!user.data && !isStaff && !user.data.mustChangePassword && !user.data.mustLinkGoogle,
  });

  if (isStaff) return null;

  const allAttempts = attempts.data?.items ?? [];
  const inProgressCount = allAttempts.filter((a) => a.status === 'IN_PROGRESS').length;
  const finishedCount = allAttempts.filter((a) => a.status !== 'IN_PROGRESS').length;
  const visibleAttempts = allAttempts.filter(
    (a) =>
      filter === 'ALL' ||
      (filter === 'FINISHED' ? a.status !== 'IN_PROGRESS' : a.status === filter),
  );

  const showLegacyNoAccessWarning = Boolean(
    user.data &&
      user.data.roles.includes('STUDENT') &&
      !user.data.roles.includes('ADMIN') &&
      !user.data.roles.includes('TEACHER') &&
      !user.data.accessScope &&
      user.data.examAccess === false &&
      !(user.data.enrollmentRequests?.length) &&
      !onlineClasses.data?.items.length &&
      !allAttempts.length,
  );

  return (
    <div className="container section student-dashboard">
      <div className="portal-page-bar">
        <h1>{user.data?.fullName ?? 'Hồ sơ cá nhân'}</h1>
      </div>

      {user.data && <EnrollmentStatusBanner user={user.data} />}

      {user.isPending ? (
        <div className="catalog-loading" role="status">
          Đang kiểm tra phiên đăng nhập...
        </div>
      ) : user.isError ? (
        <Failure
          message="Không thể kiểm tra tài khoản. Vui lòng kiểm tra kết nối mạng và thử lại."
          onRetry={() => void user.refetch()}
        />
      ) : !user.data ? (
        <div className="empty">
          <h3>Đăng nhập để xem bài làm cá nhân</h3>
          <p>Theo dõi bài đang làm dở và lịch sử điểm số của bạn.</p>
          <Link className="button button-primary" href="/login?next=/student">
            Đăng nhập
          </Link>
        </div>
      ) : (
        <>
          <dl className="student-profile-grid" aria-label="Thông tin học sinh">
            <div>
              <dt>Tên đăng nhập</dt>
              <dd>{user.data.username}</dd>
            </div>
            {(user.data.grade || user.data.className) && (
              <div>
                <dt>Khối / Lớp</dt>
                <dd>
                  {[user.data.grade ? `Khối ${user.data.grade}` : '', user.data.className ?? '']
                    .filter(Boolean)
                    .join(' · ')}
                </dd>
              </div>
            )}
            {user.data.dateOfBirth && (
              <div>
                <dt>Ngày sinh</dt>
                <dd>{user.data.dateOfBirth}</dd>
              </div>
            )}
            {user.data.phone && (
              <div>
                <dt>Số điện thoại</dt>
                <dd>{user.data.phone}</dd>
              </div>
            )}
            {user.data.email && (
              <div>
                <dt>Email</dt>
                <dd>{user.data.email}</dd>
              </div>
            )}
            {user.data.schoolName && (
              <div>
                <dt>Trường học</dt>
                <dd>{user.data.schoolName}</dd>
              </div>
            )}
            <div>
              <dt>Tài khoản Google</dt>
              <dd>
                {user.data.googleLinked ? (
                  <span className="status-badge status-badge-done">
                    {user.data.googleEmail || 'Đã liên kết'}
                  </span>
                ) : (
                  <span className="status-badge">Chưa liên kết</span>
                )}
              </dd>
            </div>
            {onlineClasses.data?.items.length ? (
              <div style={{ gridColumn: '1 / -1' }}>
                <dt style={{ marginBottom: '6px' }}>Lớp học đang theo học</dt>
                <dd className="portal-table-badges">
                  {onlineClasses.data.items.map((cls) => (
                    <Link key={cls.id} href="/online-class" className="student-class-link">
                      {cls.title} ({cls.subjectName})
                    </Link>
                  ))}
                </dd>
              </div>
            ) : null}
          </dl>

          {showLegacyNoAccessWarning && (
            <div role="status" className="notice-warning">
              <ShieldAlert size={20} aria-hidden="true" />
              <div>
                <strong>Tài khoản chưa được cấp quyền làm đề</strong>
                <p>Liên hệ giáo viên hoặc quản trị viên để được cấp quyền làm đề.</p>
              </div>
            </div>
          )}

          <div
            className="portal-tabs"
            role="tablist"
            aria-label="Mục hồ sơ học sinh"
            style={{ marginBottom: '18px' }}
          >
            <button
              type="button"
              role="tab"
              className="portal-tab"
              aria-selected={section === 'attempts'}
              onClick={() => selectSection('attempts')}
            >
              Bài làm gần đây{allAttempts.length > 0 ? ` (${allAttempts.length})` : ''}
            </button>
            <button
              type="button"
              role="tab"
              className="portal-tab"
              data-testid="student-security-tab"
              aria-selected={section === 'security'}
              onClick={() => selectSection('security')}
            >
              <ShieldCheck size={15} aria-hidden="true" style={{ marginRight: '5px' }} />
              Thiết bị &amp; Bảo mật
            </button>
          </div>

          {section === 'security' ? (
            <StudentSecurityPanel />
          ) : (
            <>
              <div style={{ marginBottom: '12px' }}>
                <h2 style={{ margin: '0 0 10px', fontSize: '1.1rem' }}>Bài làm gần đây</h2>
                {allAttempts.length > 0 && (
                  <div className="portal-tabs" role="tablist" aria-label="Lọc bài làm">
                    {(
                      [
                        ['ALL', `Tất cả (${allAttempts.length})`],
                        ['IN_PROGRESS', `Đang làm (${inProgressCount})`],
                        ['FINISHED', `Đã kết thúc (${finishedCount})`],
                      ] as const
                    ).map(([value, label]) => (
                      <button
                        key={value}
                        type="button"
                        role="tab"
                        className="portal-tab"
                        aria-selected={filter === value}
                        onClick={() => setFilter(value)}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                )}
              </div>

              {attempts.error ? (
                <Failure message={attempts.error.message} onRetry={() => void attempts.refetch()} />
              ) : attempts.isPending ? (
                <div className="skeleton-list" role="status" aria-label="Đang tải bài làm">
                  <div className="skeleton-row" />
                  <div className="skeleton-row" />
                </div>
              ) : allAttempts.length ? (
                visibleAttempts.length ? (
                  visibleAttempts.map((a) => {
                    const displayTitle = a.examTitle || a.title || 'Bài thi';
                    const modeLabel = a.mode ? (MODE_LABELS[a.mode] ?? a.mode) : null;
                    const hasScore =
                      a.status !== 'IN_PROGRESS' &&
                      typeof a.score === 'number' &&
                      typeof a.maxPoints === 'number';
                    return (
                      <article className="attempt-item" key={a.id}>
                        <div>
                          <h3>{displayTitle}</h3>
                          <p
                            style={{
                              display: 'flex',
                              flexWrap: 'wrap',
                              alignItems: 'center',
                              gap: '6px 8px',
                            }}
                          >
                            <span>
                              {[
                                formatExamCode(a.typeCode),
                                a.subjectName,
                                modeLabel,
                                formatDateTimeShort(a.startedAt),
                              ]
                                .filter(Boolean)
                                .join(' · ')}
                            </span>
                            {a.pendingManual ? (
                              <span className="status-badge status-badge-warning">
                                Chờ chấm bài tự luận
                              </span>
                            ) : (
                              <span
                                className={`status-badge ${
                                  a.status === 'IN_PROGRESS'
                                    ? 'status-badge-progress'
                                    : 'status-badge-done'
                                }`}
                              >
                                {ATTEMPT_STATUS_LABELS[a.status] ?? a.status}
                              </span>
                            )}
                            {hasScore && (
                              <strong style={{ fontVariantNumeric: 'tabular-nums' }}>
                                {a.score} / {a.maxPoints} điểm
                              </strong>
                            )}
                          </p>
                        </div>
                        <Link
                          className="text-link"
                          href={`/${(a.typeCode ?? 'VSAT').toLowerCase()}/${a.status === 'IN_PROGRESS' ? 'exam-room' : 'results'}/${a.id}`}
                        >
                          {a.status === 'IN_PROGRESS' ? 'Tiếp tục làm bài' : 'Xem kết quả'}
                          <ArrowRight size={16} aria-hidden="true" />
                        </Link>
                      </article>
                    );
                  })
                ) : (
                  <Empty
                    title="Chưa có bài làm ở trạng thái này"
                    description="Chuyển bộ lọc để xem toàn bộ lịch sử làm bài."
                    action={
                      <button
                        type="button"
                        className="button button-secondary button-small"
                        onClick={() => setFilter('ALL')}
                      >
                        Xem tất cả
                      </button>
                    }
                  />
                )
              ) : (
                <Empty
                  title="Bạn chưa làm bài nào"
                  description="Theo dõi lịch kỳ thi để bắt đầu lượt làm bài."
                  action={
                    <Link className="button button-primary" href="/contests">
                      Xem lịch kỳ thi
                    </Link>
                  }
                />
              )}
            </>
          )}
        </>
      )}
    </div>
  );
}
