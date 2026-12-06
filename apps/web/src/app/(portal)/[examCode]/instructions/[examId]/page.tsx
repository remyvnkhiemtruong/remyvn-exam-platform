import { notFound } from 'next/navigation';
import { publicApi } from '@/lib/api';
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
  if (!['vsat', 'vact', 'hsca', 'thpt'].includes(low)) notFound();
  const exam = await publicApi<ExamDetail>(`/exams/${examId}`).catch(() => null);
  if (!exam) notFound();
  const mode: Mode = sp.mode === 'SIMULATION' ? 'SIMULATION' : 'PRACTICE';
  return <Instructions exam={exam} mode={mode} />;
}
