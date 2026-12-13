import type { ReactNode } from 'react';
import Link from 'next/link';
import { ArrowRight, Clock3, FileText, Inbox, RefreshCw, TriangleAlert } from 'lucide-react';
import type { ExamSummary } from '../../../../packages/types/src/index.ts';
import { EXAM_KIND_LABELS } from '../../../../packages/exam-config/src/index.ts';

export function Failure({
  message = 'Thử lại sau.',
  onRetry,
}: {
  message?: string;
  onRetry?: () => void;
}) {
  return (
    <div className="notice error" role="alert">
      <TriangleAlert size={22} aria-hidden="true" />
      <div>
        <strong>Không tải được dữ liệu</strong>
        <p>{message}</p>
        <div className="notice-actions">
          {onRetry && (
            <button type="button" className="button button-secondary button-small" onClick={onRetry}>
              <RefreshCw size={14} aria-hidden="true" /> Thử lại
            </button>
          )}
          <Link href="/help">Xem hướng dẫn hỗ trợ</Link>
        </div>
      </div>
    </div>
  );
}

export function Empty({
  title = 'Chưa có đề thi phù hợp',
  description = 'Đổi từ khóa hoặc xóa bộ lọc.',
  icon,
  action,
}: {
  title?: string;
  description?: string;
  icon?: ReactNode;
  action?: ReactNode;
}) {
  return (
    <div className="empty">
      {icon ?? <Inbox size={32} aria-hidden="true" />}
      <h3>{title}</h3>
      <p>{description}</p>
      {action && <div className="empty-action">{action}</div>}
    </div>
  );
}

export function ExamCard({ exam }: { exam: ExamSummary }) {
  const href =
    exam.typeCode && exam.typeCode !== 'VSAT' ? `/exams/${exam.id}` : `/vsat/exams/${exam.id}`;
  return (
    <article className="exam-row">
      <div className="exam-symbol" aria-hidden="true">
        <FileText size={24} />
      </div>
      <div className="exam-row-content">
        <div className="eyebrow">
          {exam.subjectName} <span>·</span> {exam.year} <span>·</span>{' '}
          {EXAM_KIND_LABELS[exam.kind] ?? 'Đề thi'}
        </div>
        <h3>
          <Link href={href}>{exam.title}</Link>
        </h3>
        <p className="exam-meta">
          <Clock3 size={14} aria-hidden="true" /> {exam.minutes} phút <span>·</span>{' '}
          {exam.questionCount} câu <span>·</span> {exam.maxPoints} điểm
        </p>
      </div>
      <Link className="text-link" href={href}>
        Xem đề <ArrowRight size={16} aria-hidden="true" />
      </Link>
    </article>
  );
}

export function PageHeading({
  eyebrow,
  title,
  description,
}: {
  eyebrow: string;
  title: string;
  description: string;
}) {
  return (
    <div className="page-heading">
      <p className="eyebrow">{eyebrow}</p>
      <h1>{title}</h1>
      <p>{description}</p>
    </div>
  );
}
