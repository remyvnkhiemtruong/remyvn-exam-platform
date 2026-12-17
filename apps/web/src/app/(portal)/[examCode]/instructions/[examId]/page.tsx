import { notFound, redirect } from 'next/navigation';
import { ApiError } from '@/lib/api';
import { serverApi } from '@/lib/server-api';
import { Failure } from '@/components/common';
import { Instructions } from '@/features/exam-catalog/instructions';
import type { ExamDetail, Mode } from '@/lib/types';

export const dynamic = 'force-dynamic';

const SUPPORTED = new Set(['vsat', 'vact', 'hsca', 'thpt', 'hsa', 'qda']);

export default async function ExamInstructionsPage({
  params,
  searchParams,
}: {
  params: Promise<{ examCode: string; examId: string }>;
  searchParams: Promise<{ mode?: string; contestId?: string }>;
}) {
  const [{ examCode, examId }, sp] = await Promise.all([params, searchParams]);
  const low = examCode.toLowerCase();
  if (!SUPPORTED.has(low)) notFound();
  const mode: Mode = sp.mode === 'PRACTICE' ? 'PRACTICE' : 'SIMULATION';
  const contestId = typeof sp.contestId === 'string' && sp.contestId.trim() ? sp.contestId.trim() : undefined;
  const apiQs = contestId ? `?contestId=${encodeURIComponent(contestId)}` : '';
  let exam: ExamDetail;
  try {
    exam = await serverApi<ExamDetail>(`/exams/${encodeURIComponent(examId)}${apiQs}`);
  } catch (error) {
    if (error instanceof ApiError) {
      if (error.status === 401) {
        const nextParams = new URLSearchParams({ mode });
        if (contestId) nextParams.set('contestId', contestId);
        redirect(
          `/login?next=${encodeURIComponent(`/${low}/instructions/${examId}?${nextParams.toString()}`)}`,
        );
      }
      if (error.status === 404) notFound();
      return (
        <div className="container section">
          <Failure message={error.message} />
        </div>
      );
    }
    return (
      <div className="container section">
        <Failure message="Không tải được hướng dẫn làm bài. Vui lòng thử lại sau." />
      </div>
    );
  }
  if (!exam) notFound();
  return <Instructions exam={exam} mode={mode} contestId={contestId} />;
}
