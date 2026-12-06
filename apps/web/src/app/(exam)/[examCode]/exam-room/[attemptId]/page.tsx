import { notFound } from 'next/navigation';
import { HsaQdaExamRenderer } from '@/exam-clients/sectioned/versions/2025/Room';
import { VSATExamRoom } from '@/exam-clients/vsat/versions/2027/VSATExamRoom';

export default async function Page({
  params,
}: {
  params: Promise<{ examCode: string; attemptId: string }>;
}) {
  const { examCode, attemptId } = await params;
  const low = examCode.toLowerCase();
  if (low === 'hsa' || low === 'qda') {
    return (
      <HsaQdaExamRenderer
        key={`${low}:${attemptId}`}
        attemptId={attemptId}
        code={low === 'hsa' ? 'HSA' : 'QDA'}
      />
    );
  }
  if (low === 'vact' || low === 'hsca' || low === 'thpt') {
    return (
      <VSATExamRoom
        key={`${low}:${attemptId}`}
        attemptId={attemptId}
        examCode={low.toUpperCase() as 'VACT' | 'HSCA' | 'THPT'}
      />
    );
  }
  notFound();
}
