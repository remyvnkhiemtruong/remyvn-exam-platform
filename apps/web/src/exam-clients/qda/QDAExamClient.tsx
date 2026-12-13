'use client';

import { HsaQdaExamRenderer } from '@/exam-clients/sectioned/versions/2025/Room';

export function QDAExamClient({ attemptId }: { attemptId: string }) {
  return <HsaQdaExamRenderer key={`qda:${attemptId}`} attemptId={attemptId} code="QDA" />;
}
