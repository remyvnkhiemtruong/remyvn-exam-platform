import { notFound } from 'next/navigation';
import { SectionedResults } from '@/exam-clients/sectioned/versions/2025/Results';
import { Results } from '@/features/results/results';

export default async function Page({
  params,
}: {
  params: Promise<{ examCode: string; attemptId: string }>;
}) {
  const { examCode, attemptId } = await params;
  const low = examCode.toLowerCase();
  if (low === 'hsa' || low === 'qda') {
    return (
      <SectionedResults
        key={`${low}:${attemptId}`}
        attemptId={attemptId}
        code={low === 'hsa' ? 'HSA' : 'QDA'}
      />
    );
  }
  if (low === 'vact' || low === 'hsca' || low === 'thpt') {
    return <Results attemptId={attemptId} />;
  }
  notFound();
}
