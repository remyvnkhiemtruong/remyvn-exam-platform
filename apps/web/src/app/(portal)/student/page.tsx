'use client';
import Link from 'next/link';
import { useQuery } from '@tanstack/react-query';
import { useUser } from '@/components/providers';
import { api } from '@/lib/api';
import { Empty, Failure } from '@/components/common';
import { useState } from 'react';
import { ArrowRight, BookOpen, Clock3, CheckCircle2, ShieldAlert } from 'lucide-react';
import {
  ATTEMPT_STATUS_LABELS,
  formatExamCode,
} from '../../../../../../packages/exam-config/src/index';
export default function Student() {
  const [filter, setFilter] = useState('ALL');
  const user = useUser();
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
    enabled: !!user.data,
  });
  return (
    <div className="container section student-dashboard">
      <div className="dashboard-heading">
        <div>
          <p className="eyebrow">
            KHÔNG GIAN HỌC TẬP
            {user.data?.className ? ` · LỚP ${user.data.className}` : ''}
          </p>
          <h1>{user.data?.fullName ?? 'Bài làm của tôi'}</h1>
        </div>
        <Link className="button button-secondary" href="/exams">
          <BookOpen size={17} /> Chọn đề mới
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
          {user.data.roles.includes('STUDENT') &&
            !user.data.roles.includes('ADMIN') &&
            !user.data.roles.includes('TEACHER') &&
            user.data.examAccess === false && (
              <div role="status" className="notice-warning">
                <ShieldAlert size={20} />
                <div>
                  <strong>Tài khoản chưa được cấp quyền làm đề thi</strong>
                  <p>
                    Bạn đã đăng nhập thành công, nhưng tài khoản hiện chưa có quyền mở phòng thi.
                    Vui lòng liên hệ giáo viên hoặc quản trị viên để được cấp quyền truy cập đề.
                  </p>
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
              description="Chọn một đề để bắt đầu lượt luyện tập đầu tiên."
              action={
                <Link className="button button-primary" href="/exams">
                  Khám phá kho đề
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
