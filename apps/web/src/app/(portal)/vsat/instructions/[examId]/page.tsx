import { publicApi } from '@/lib/api';
import { Failure } from '@/components/common';
import { Instructions } from '@/features/exam-catalog/instructions';
import type { ExamDetail } from '@/lib/types';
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
    exam = await publicApi(`/exams/${encodeURIComponent(examId)}`);
  } catch {
    return (
      <div className="container section">
        <Failure />
      </div>
    );
  }
  return <Instructions exam={exam} mode={mode === 'SIMULATION' ? 'SIMULATION' : 'PRACTICE'} />;
}
