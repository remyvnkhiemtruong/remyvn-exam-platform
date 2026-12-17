import { notFound, redirect } from 'next/navigation';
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
  searchParams: Promise<{ mode?: string; contestId?: string }>;
}) {
  const [{ examId }, sp] = await Promise.all([params, searchParams]);
  const resolvedMode: Mode = sp.mode === 'PRACTICE' ? 'PRACTICE' : 'SIMULATION';
  const contestId = typeof sp.contestId === 'string' && sp.contestId.trim() ? sp.contestId.trim() : undefined;
  const apiQs = contestId ? `?contestId=${encodeURIComponent(contestId)}` : '';
  let exam: ExamDetail;
  try {
    exam = await serverApi<ExamDetail>(`/exams/${encodeURIComponent(examId)}${apiQs}`);
  } catch (error) {
    if (error instanceof ApiError) {
      if (error.status === 401) {
        const nextParams = new URLSearchParams({ mode: resolvedMode });
        if (contestId) nextParams.set('contestId', contestId);
        redirect(
          `/login?next=${encodeURIComponent(`/vsat/instructions/${examId}?${nextParams.toString()}`)}`,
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
  return <Instructions exam={exam} mode={resolvedMode} contestId={contestId} />;
}
