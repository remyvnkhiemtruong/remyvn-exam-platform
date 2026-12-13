'use client';

import { VSATExamRoom } from '@/exam-clients/vsat/versions/2027/VSATExamRoom';

/**
 * Dedicated V-ACT Online Practice Client.
 * Official V-ACT (ĐHQG TP.HCM) is a paper-based 120-question / 150-minute exam with IRT scoring.
 * This client provides an online practice & mock simulation experience with raw-score reporting.
 */
export function VACTPracticeClient({ attemptId }: { attemptId: string }) {
  return <VSATExamRoom key={`vact:${attemptId}`} attemptId={attemptId} examCode="VACT" />;
}
