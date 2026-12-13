'use client';

import Link from 'next/link';
import { useQuery } from '@tanstack/react-query';
import { ArrowRight, Calendar, Clock3, KeyRound, Lock, Trophy } from 'lucide-react';
import { useUser } from '@/components/providers';
import { api } from '@/lib/api';
import { Empty, Failure, PageHeading } from '@/components/common';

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

export default function ContestsPage() {
  const user = useUser();
  const contests = useQuery({
    queryKey: ['public-contests'],
    queryFn: () => api<{ items: PublicContest[] }>('/contests'),
    enabled: !!user.data,
    refetchInterval: 30000,
  });

  const running = contests.data?.items.filter((c) => c.status === 'RUNNING') ?? [];
  const upcoming = contests.data?.items.filter((c) => c.status === 'UPCOMING') ?? [];
  const ended = contests.data?.items.filter((c) => c.status === 'ENDED') ?? [];

  return (
    <div className="container section">
      <PageHeading
        eyebrow="LỊCH THI & PHÒNG THI"
        title="Kỳ thi"
        description="Theo dõi các kỳ thi đang diễn ra và sắp diễn ra. Khi đến giờ mở cửa sổ kỳ thi, nút Vào thi sẽ tự động hiển thị."
      />

      {user.isPending ? (
        <div className="skeleton-list" role="status" aria-label="Đang kiểm tra tài khoản">
          <div className="skeleton-row" />
          <div className="skeleton-row" />
        </div>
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
          title="Chưa có kỳ thi nào"
          description="Khi quản trị viên hoặc giáo viên tạo lịch thi mới, kỳ thi sẽ xuất hiện tại đây."
        />
      ) : (
        <div style={{ display: 'grid', gap: '36px' }}>
          <section>
            <h2 style={{ marginBottom: '16px' }}>Đang diễn ra ({running.length})</h2>
            {running.length ? (
              <div className="online-class-grid">
                {running.map((c) => (
                  <article key={c.id} className="online-class-card">
                    <div className="online-class-top">
                      <span className="eyebrow">MÃ: {c.code}</span>
                      <span className="status-badge status-badge-progress">Đang diễn ra</span>
                    </div>
                    <h3>{c.title}</h3>
                    {c.description && <p className="online-class-desc">{c.description}</p>}
                    <p className="exam-meta">
                      <Clock3 size={14} aria-hidden="true" /> Kết thúc:{' '}
                      {new Date(c.endsAt).toLocaleString('vi-VN')}
                      {c.timeLimitMinutes ? ` · ${c.timeLimitMinutes} phút` : ''}
                    </p>
                    {c.requiresAccessCode && (
                      <p className="exam-meta">
                        <KeyRound size={14} aria-hidden="true" /> Yêu cầu nhập mã kỳ thi
                      </p>
                    )}
                    <div className="online-class-actions">
                      <Link
                        className="button button-primary"
                        href={c.examId ? `/exams/${c.examId}` : '/exams'}
                      >
                        Vào thi <ArrowRight size={16} aria-hidden="true" />
                      </Link>
                    </div>
                  </article>
                ))}
              </div>
            ) : (
              <p className="detail-mode-note">Hiện chưa có kỳ thi nào đang diễn ra.</p>
            )}
          </section>

          <section>
            <h2 style={{ marginBottom: '16px' }}>Sắp diễn ra ({upcoming.length})</h2>
            {upcoming.length ? (
              <div className="online-class-grid">
                {upcoming.map((c) => (
                  <article key={c.id} className="online-class-card">
                    <div className="online-class-top">
                      <span className="eyebrow">MÃ: {c.code}</span>
                      <span className="status-badge">Sắp diễn ra</span>
                    </div>
                    <h3>{c.title}</h3>
                    {c.description && <p className="online-class-desc">{c.description}</p>}
                    <p className="exam-meta">
                      <Calendar size={14} aria-hidden="true" /> Bắt đầu:{' '}
                      {new Date(c.startsAt).toLocaleString('vi-VN')}
                      {c.timeLimitMinutes ? ` · ${c.timeLimitMinutes} phút` : ''}
                    </p>
                    <p className="detail-mode-note">
                      Nút Vào thi sẽ tự động hiển thị khi đến giờ mở kỳ thi.
                    </p>
                  </article>
                ))}
              </div>
            ) : (
              <p className="detail-mode-note">Hiện chưa có lịch kỳ thi sắp diễn ra.</p>
            )}
          </section>

          {ended.length > 0 && (
            <section>
              <h2 style={{ marginBottom: '16px' }}>Đã kết thúc ({ended.length})</h2>
              <div className="online-class-grid">
                {ended.map((c) => (
                  <article key={c.id} className="online-class-card">
                    <div className="online-class-top">
                      <span className="eyebrow">MÃ: {c.code}</span>
                      <span className="status-badge status-badge-done">Đã kết thúc</span>
                    </div>
                    <h3>{c.title}</h3>
                    <p className="exam-meta">
                      <Clock3 size={14} aria-hidden="true" /> Đã kết thúc lúc{' '}
                      {new Date(c.endsAt).toLocaleString('vi-VN')}
                    </p>
                    <div className="online-class-actions">
                      {c.virtualAvailable && (
                        <Link
                          className="button button-secondary button-small"
                          href={c.examId ? `/exams/${c.examId}` : '/exams'}
                        >
                          Thi ảo / Luyện tập <ArrowRight size={15} aria-hidden="true" />
                        </Link>
                      )}
                      {c.scoreboardAvailable && (
                        <span className="exam-meta">
                          <Trophy size={14} aria-hidden="true" /> Bảng xếp hạng đã công bố
                        </span>
                      )}
                    </div>
                  </article>
                ))}
              </div>
            </section>
          )}
        </div>
      )}
    </div>
  );
}
