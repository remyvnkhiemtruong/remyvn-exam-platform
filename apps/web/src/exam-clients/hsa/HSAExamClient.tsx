'use client';

import { HsaQdaExamRenderer } from '@/exam-clients/sectioned/versions/2025/Room';

export function HSAExamClient({ attemptId }: { attemptId: string }) {
  return <HsaQdaExamRenderer key={`hsa:${attemptId}`} attemptId={attemptId} code="HSA" />;
}
