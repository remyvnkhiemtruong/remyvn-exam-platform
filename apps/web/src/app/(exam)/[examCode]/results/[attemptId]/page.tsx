import { notFound } from 'next/navigation';
import { SectionedResults } from '@/exam-clients/sectioned/versions/2025/Results';

export default async function Page({
  params,
}: {
  params: Promise<{ examCode: string; attemptId: string }>;
}) {
  const { examCode, attemptId } = await params;
  if (examCode !== 'hsa' && examCode !== 'qda') notFound();
  return (
    <SectionedResults
      key={`${examCode}:${attemptId}`}
      attemptId={attemptId}
      code={examCode === 'hsa' ? 'HSA' : 'QDA'}
    />
  );
}
