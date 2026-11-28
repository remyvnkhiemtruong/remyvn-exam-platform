import Link from 'next/link';
import { ArrowRight, Clock3, FileText, Inbox, TriangleAlert } from 'lucide-react';
import type { ExamSummary } from '../../../../packages/types/src/index.ts';
export function Failure({ message = 'Thử lại sau.' }: { message?: string }) {
  return (
    <div className="notice error" role="alert">
      <TriangleAlert size={22} />
      <div>
        <strong>Không tải được dữ liệu</strong>
        <p>{message}</p>
        <Link href="/help">Xem hướng dẫn hỗ trợ</Link>
      </div>
    </div>
  );
}
export function Empty() {
  return (
    <div className="empty">
      <Inbox size={32} />
      <h3>Chưa có đề thi phù hợp</h3>
      <p>Đổi từ khóa hoặc xóa bộ lọc.</p>
    </div>
  );
}
export function ExamCard({ exam }: { exam: ExamSummary }) {
  const href =
    exam.typeCode && exam.typeCode !== 'VSAT' ? `/exams/${exam.id}` : `/vsat/exams/${exam.id}`;
  return (
    <article className="exam-row">
      <div className="exam-symbol">
        <FileText size={24} />
      </div>
      <div className="exam-row-content">
        <div className="eyebrow">
          {exam.subjectName} <span>·</span> {exam.year} <span>·</span>{' '}
          {exam.kind === 'PRACTICE'
            ? 'Đề luyện tập'
            : exam.kind === 'ILLUSTRATION'
              ? 'Đề minh họa'
              : exam.kind === 'MOCK'
                ? 'Đề thi thử'
                : 'Đề nội bộ'}
        </div>
        <h3>
          <Link href={href}>{exam.title}</Link>
        </h3>
        <p className="exam-meta">
          <Clock3 size={14} /> {exam.minutes} phút <span>·</span> {exam.questionCount} câu{' '}
          <span>·</span> {exam.maxPoints} điểm
        </p>
      </div>
      <Link className="text-link" href={href}>
        Xem đề <ArrowRight size={16} />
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
