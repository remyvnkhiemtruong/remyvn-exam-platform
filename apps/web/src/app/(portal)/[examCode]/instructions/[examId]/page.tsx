import { notFound } from 'next/navigation';
import { serverApi } from '@/lib/server-api';
import { Instructions } from '@/features/exam-catalog/instructions';
import type { ExamDetail, Mode } from '@/lib/types';

export const dynamic = 'force-dynamic';

export default async function ExamInstructionsPage({
  params,
  searchParams,
}: {
  params: Promise<{ examCode: string; examId: string }>;
  searchParams: Promise<{ mode?: string }>;
}) {
  const { examCode, examId } = await params;
  const sp = await searchParams;
  const low = examCode.toLowerCase();
  if (!['vsat', 'vact', 'hsca', 'thpt', 'hsa', 'qda'].includes(low)) notFound();
  const exam = await serverApi<ExamDetail>(`/exams/${encodeURIComponent(examId)}`).catch(
    () => null,
  );
  if (!exam) notFound();
  const mode: Mode = sp.mode === 'PRACTICE' ? 'PRACTICE' : 'SIMULATION';
  return <Instructions exam={exam} mode={mode} />;
}
