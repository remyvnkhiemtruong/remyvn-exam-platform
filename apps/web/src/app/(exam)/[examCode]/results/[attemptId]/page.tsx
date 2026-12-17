import { notFound } from 'next/navigation';
import { Results } from '@/features/results/results';

const SUPPORTED = new Set(['vsat', 'thpt', 'vact', 'hsca', 'hsa', 'qda']);

export default async function Page({
  params,
}: {
  params: Promise<{ examCode: string; attemptId: string }>;
}) {
  const { examCode, attemptId } = await params;
  if (!SUPPORTED.has(examCode.toLowerCase())) notFound();
  return (
    <main>
      <Results attemptId={attemptId} />
    </main>
  );
}
