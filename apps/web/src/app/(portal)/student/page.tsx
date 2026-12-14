'use client';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useQuery } from '@tanstack/react-query';
import { useUser } from '@/components/providers';
import { api } from '@/lib/api';
import { Empty, Failure } from '@/components/common';
import { useEffect, useState } from 'react';
import { ArrowRight, BookOpen, Clock3, CheckCircle2, ShieldAlert } from 'lucide-react';
import {
  ATTEMPT_STATUS_LABELS,
  formatExamCode,
} from '../../../../../../packages/exam-config/src/index';
export default function Student() {
  const [filter, setFilter] = useState('ALL');
  const router = useRouter();
  const user = useUser();
  const isStaff = Boolean(
    user.data?.roles.includes('ADMIN') || user.data?.roles.includes('TEACHER'),
  );
  useEffect(() => {
    if (isStaff) router.replace('/admin');
  }, [isStaff, router]);
  const attempts = useQuery({
    queryKey: ['my-attempts'],
    queryFn: () =>
      api<{
        items: {
          id: string;
          title: string;
          status: string;
          startedAt: string;
          typeCode?: string;
        }[];
      }>('/student/attempts'),
    enabled: !!user.data && !isStaff && !user.data.mustChangePassword && !user.data.mustLinkGoogle,
  });
  const onlineClasses = useQuery({
    queryKey: ['student-profile-classes'],
    queryFn: () =>
      api<{
        permitted: boolean;
        items: Array<{ id: string; title: string; subjectName: string; teacherName: string }>;
      }>('/online-classes'),
    enabled: !!user.data && !isStaff && !user.data.mustChangePassword && !user.data.mustLinkGoogle,
  });
  if (isStaff) return null;
  return (
    <div className="container section student-dashboard">
      <div className="dashboard-heading">
        <div>
          <p className="eyebrow">
            HỒ SƠ HỌC SINH
            {user.data?.className ? ` · LỚP ${user.data.className}` : ''}
          </p>
          <h1>{user.data?.fullName ?? 'Hồ sơ cá nhân'}</h1>
        </div>
        <Link className="button button-secondary" href="/contests">
          <BookOpen size={17} /> Xem lịch kỳ thi
        </Link>
      </div>
      {user.isPending ? (
        <div className="catalog-loading" role="status">
          Đang kiểm tra phiên đăng nhập...
        </div>
      ) : user.isError ? (
        <Failure message="Không thể kiểm tra tài khoản. Vui lòng kiểm tra kết nối mạng và tải lại trang." />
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
          <section
            style={{
              background: 'var(--surface)',
              border: '1px solid var(--border)',
              borderRadius: '12px',
              padding: '20px',
              marginBottom: '20px',
              display: 'grid',
              gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))',
              gap: '12px 20px',
            }}
            aria-label="Thông tin học sinh"
          >
            <div>
              <div className="portal-table-sub">Tên đăng nhập</div>
              <strong>{user.data.username}</strong>
            </div>
            <div>
              <div className="portal-table-sub">Khối / Lớp</div>
              <strong>
                {user.data.grade ? `Khối ${user.data.grade}` : '—'}
                {user.data.className ? ` · ${user.data.className}` : ''}
              </strong>
            </div>
            <div>
              <div className="portal-table-sub">Ngày sinh</div>
              <strong>{user.data.dateOfBirth || 'Chưa cập nhật'}</strong>
            </div>
            <div>
              <div className="portal-table-sub">Số điện thoại</div>
              <strong>{user.data.phone || 'Chưa cập nhật'}</strong>
            </div>
            <div>
              <div className="portal-table-sub">Email</div>
              <strong>{user.data.email || 'Chưa cập nhật'}</strong>
            </div>
            <div>
              <div className="portal-table-sub">Trường học</div>
              <strong>{user.data.schoolName || 'Chưa cập nhật'}</strong>
            </div>
            <div>
              <div className="portal-table-sub">Tài khoản Google</div>
              {user.data.googleLinked ? (
                <span className="status-badge status-badge-done">
                  Đã liên kết: {user.data.googleEmail}
                </span>
              ) : (
                <span className="status-badge">Chưa liên kết</span>
              )}
            </div>
            <div style={{ gridColumn: '1 / -1' }}>
              <div className="portal-table-sub" style={{ marginBottom: '6px' }}>
                Lớp học trực tuyến đang học
              </div>
              {onlineClasses.data?.items.length ? (
                <div className="portal-table-badges">
                  {onlineClasses.data.items.map((cls) => (
                    <Link
                      key={cls.id}
                      href="/online-class"
                      className="status-badge status-badge-progress"
                    >
                      {cls.title} ({cls.subjectName})
                    </Link>
                  ))}
                </div>
              ) : (
                <span className="portal-table-sub">Chưa ghi danh lớp học trực tuyến nào.</span>
              )}
            </div>
          </section>

          {user.data.roles.includes('STUDENT') &&
            !user.data.roles.includes('ADMIN') &&
            !user.data.roles.includes('TEACHER') &&
            (user.data.accessScope
              ? user.data.accessScope === 'NONE'
              : user.data.examAccess === false &&
                !onlineClasses.data?.items.length &&
                !attempts.data?.items.length) && (
              <div role="status" className="notice-warning">
                <ShieldAlert size={20} />
                <div>
                  <strong>Tài khoản chưa được cấp quyền làm đề</strong>
                  <p>Liên hệ giáo viên hoặc quản trị viên để được cấp quyền làm đề.</p>
                </div>
              </div>
            )}
          {attempts.data && (
            <div className="dashboard-summary">
              <div>
                <Clock3 size={22} />
                <strong>
                  {attempts.data.items.filter((a) => a.status === 'IN_PROGRESS').length}
                </strong>
                <span>Bài đang làm</span>
              </div>
              <div>
                <CheckCircle2 size={22} />
                <strong>
                  {attempts.data.items.filter((a) => a.status !== 'IN_PROGRESS').length}
                </strong>
                <span>Bài đã kết thúc</span>
              </div>
              <div>
                <BookOpen size={22} />
                <strong>
                  {new Set(attempts.data.items.map((a) => a.typeCode ?? 'VSAT')).size}
                </strong>
                <span>Kỳ thi trong danh sách</span>
              </div>
            </div>
          )}
          <div className="dashboard-list-heading">
            <h2>Bài làm gần đây</h2>
            <nav className="dashboard-filters" aria-label="Lọc bài làm">
              {[
                ['ALL', 'Tất cả'],
                ['IN_PROGRESS', 'Đang làm'],
                ['FINISHED', 'Đã kết thúc'],
              ].map(([value, label]) => (
                <button
                  key={value}
                  type="button"
                  aria-pressed={filter === value}
                  onClick={() => setFilter(value!)}
                >
                  {label}
                </button>
              ))}
            </nav>
          </div>
          {attempts.error ? (
            <Failure message={attempts.error.message} onRetry={() => void attempts.refetch()} />
          ) : attempts.isPending ? (
            <div className="skeleton-list" role="status" aria-label="Đang tải bài làm">
              <div className="skeleton-row" />
              <div className="skeleton-row" />
            </div>
          ) : attempts.data?.items.length ? (
            attempts.data.items
              .filter(
                (a) =>
                  filter === 'ALL' ||
                  (filter === 'FINISHED' ? a.status !== 'IN_PROGRESS' : a.status === filter),
              )
              .map((a) => (
                <article className="attempt-item" key={a.id}>
                  <div>
                    <h3>{a.title}</h3>
                    <p>
                      {formatExamCode(a.typeCode)} ·{' '}
                      {new Date(a.startedAt).toLocaleString('vi-VN')}{' '}
                      <span
                        className={`status-badge ${
                          a.status === 'IN_PROGRESS' ? 'status-badge-progress' : 'status-badge-done'
                        }`}
                      >
                        {ATTEMPT_STATUS_LABELS[a.status] ?? a.status}
                      </span>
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
              ))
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
          {attempts.data?.items.length &&
          !attempts.data.items.some(
            (a) =>
              filter === 'ALL' ||
              (filter === 'FINISHED' ? a.status !== 'IN_PROGRESS' : a.status === filter),
          ) ? (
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
          ) : null}
        </>
      )}
    </div>
  );
}
