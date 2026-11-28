import { notFound } from 'next/navigation';
import { HsaQdaExamRenderer } from '@/exam-clients/sectioned/versions/2025/Room';

export default async function Page({
  params,
}: {
  params: Promise<{ examCode: string; attemptId: string }>;
}) {
  const { examCode, attemptId } = await params;
  if (examCode !== 'hsa' && examCode !== 'qda') notFound();
  return (
    <HsaQdaExamRenderer
      key={`${examCode}:${attemptId}`}
      attemptId={attemptId}
      code={examCode === 'hsa' ? 'HSA' : 'QDA'}
    />
  );
}
