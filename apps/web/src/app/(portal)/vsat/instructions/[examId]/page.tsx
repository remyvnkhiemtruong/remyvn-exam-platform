import { notFound } from 'next/navigation';
import { ApiError } from '@/lib/api';
import { serverApi } from '@/lib/server-api';
import { Failure } from '@/components/common';
import { Instructions } from '@/features/exam-catalog/instructions';
import type { ExamDetail, Mode } from '@/lib/types';

export const dynamic = 'force-dynamic';

export default async function InstructionsPage({
  params,
  searchParams,
}: {
  params: Promise<{ examId: string }>;
  searchParams: Promise<{ mode?: string }>;
}) {
  const [{ examId }, { mode }] = await Promise.all([params, searchParams]);
  let exam: ExamDetail;
  try {
    exam = await serverApi<ExamDetail>(`/exams/${encodeURIComponent(examId)}`);
  } catch (error) {
    if (error instanceof ApiError && error.status === 404) notFound();
    return (
      <div className="container section">
        <Failure />
      </div>
    );
  }
  const resolvedMode: Mode = mode === 'PRACTICE' ? 'PRACTICE' : 'SIMULATION';
  return <Instructions exam={exam} mode={resolvedMode} />;
}
