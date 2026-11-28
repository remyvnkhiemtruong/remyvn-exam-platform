import { notFound } from 'next/navigation';
import { publicApi } from '@/lib/api';
import { Failure } from '@/components/common';
import { ExamDetailView } from '@/features/exam-catalog/detail';
import type { ExamDetail } from '@/lib/types';
export const dynamic = 'force-dynamic';
export default async function Detail({ params }: { params: Promise<{ examId: string }> }) {
  const { examId } = await params;
  let exam: ExamDetail;
  try {
    exam = await publicApi(`/exams/${encodeURIComponent(examId)}`);
  } catch {
    return (
      <div className="container section">
        <Failure message="Đề thi không tồn tại, chưa phát hành hoặc dịch vụ tạm gián đoạn." />
      </div>
    );
  }
  if (!exam) notFound();
  return <ExamDetailView exam={exam} />;
}
