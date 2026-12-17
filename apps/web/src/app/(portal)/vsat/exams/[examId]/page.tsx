import { notFound, redirect } from 'next/navigation';
import { ApiError } from '@/lib/api';
import { serverApi } from '@/lib/server-api';
import { Failure } from '@/components/common';
import { ExamDetailView } from '@/features/exam-catalog/detail';
import type { ExamDetail } from '@/lib/types';

export const dynamic = 'force-dynamic';

export default async function Detail({
  params,
  searchParams,
}: {
  params: Promise<{ examId: string }>;
  searchParams: Promise<{ contestId?: string }>;
}) {
  const [{ examId }, sp] = await Promise.all([params, searchParams]);
  const contestId = typeof sp.contestId === 'string' && sp.contestId.trim() ? sp.contestId.trim() : undefined;
  const qs = contestId ? `?contestId=${encodeURIComponent(contestId)}` : '';
  let exam: ExamDetail;
  try {
    exam = await serverApi<ExamDetail>(`/exams/${encodeURIComponent(examId)}${qs}`);
  } catch (error) {
    if (error instanceof ApiError) {
      if (error.status === 401) {
        redirect(`/login?next=${encodeURIComponent(`/vsat/exams/${examId}${qs}`)}`);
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
        <Failure message="Không tải được thông tin đề thi. Vui lòng thử lại sau." />
      </div>
    );
  }
  if (!exam) notFound();
  return <ExamDetailView exam={exam} />;
}
