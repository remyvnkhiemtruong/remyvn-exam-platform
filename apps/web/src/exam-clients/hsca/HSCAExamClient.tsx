'use client';

import { VSATExamRoom } from '@/exam-clients/vsat/versions/2027/VSATExamRoom';

/**
 * Dedicated H-SCA (ĐHSP TP.HCM / HCMUE) Exam Client.
 * Supports 10-point subject exams (Toán, Lý, Hóa, Sinh, Ngữ văn, Tiếng Anh).
 */
export function HSCAExamClient({ attemptId }: { attemptId: string }) {
  return <VSATExamRoom key={`hsca:${attemptId}`} attemptId={attemptId} examCode="HSCA" />;
}
