'use client';

import { VSATExamRoom } from '@/exam-clients/vsat/versions/2027/VSATExamRoom';

/**
 * Dedicated THPT (GDPT 2018) Online Practice Client.
 * Official THPT graduation exam is paper-based; this client runs online practice & mock sessions.
 */
export function THPTPracticeClient({ attemptId }: { attemptId: string }) {
  return <VSATExamRoom key={`thpt:${attemptId}`} attemptId={attemptId} examCode="THPT" />;
}
