import { notFound } from 'next/navigation';
import { publicApi, ApiError } from '@/lib/api';
import { Failure } from '@/components/common';
import { ExamDetailView } from '@/features/exam-catalog/detail';
import type { ExamDetail } from '@/lib/types';
export default async function Page({ params }: { params: Promise<{ examId: string }> }) {
  const { examId } = await params;
  let exam: ExamDetail;
  try {
    exam = await publicApi<ExamDetail>(`/exams/${encodeURIComponent(examId)}`);
  } catch (error) {
    if (error instanceof ApiError && error.status === 404) notFound();
    return (
      <div className="container section">
        <Failure />
      </div>
    );
  }
  return <ExamDetailView exam={exam} />;
}
