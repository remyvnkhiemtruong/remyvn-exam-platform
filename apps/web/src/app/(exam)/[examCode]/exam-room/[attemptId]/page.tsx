import { notFound } from 'next/navigation';
import { HSAExamClient } from '@/exam-clients/hsa/HSAExamClient';
import { QDAExamClient } from '@/exam-clients/qda/QDAExamClient';
import { VACTPracticeClient } from '@/exam-clients/vact/VACTPracticeClient';
import { HSCAExamClient } from '@/exam-clients/hsca/HSCAExamClient';
import { THPTPracticeClient } from '@/exam-clients/thpt/THPTPracticeClient';

export default async function Page({
  params,
}: {
  params: Promise<{ examCode: string; attemptId: string }>;
}) {
  const { examCode, attemptId } = await params;
  const low = examCode.toLowerCase();
  if (low === 'hsa') return <HSAExamClient attemptId={attemptId} />;
  if (low === 'qda') return <QDAExamClient attemptId={attemptId} />;
  if (low === 'vact') return <VACTPracticeClient attemptId={attemptId} />;
  if (low === 'hsca') return <HSCAExamClient attemptId={attemptId} />;
  if (low === 'thpt') return <THPTPracticeClient attemptId={attemptId} />;
  notFound();
}
