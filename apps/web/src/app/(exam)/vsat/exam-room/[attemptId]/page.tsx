import { VSATExamRoom } from '@/exam-clients/vsat';
export default async function Room({ params }: { params: Promise<{ attemptId: string }> }) {
  const { attemptId } = await params;
  return <VSATExamRoom key={attemptId} attemptId={attemptId} />;
}
