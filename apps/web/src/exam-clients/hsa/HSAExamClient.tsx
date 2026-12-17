'use client';

import { useRef } from 'react';
import { useQuery } from '@tanstack/react-query';
import { api } from '@/lib/api';
import type { SectionPhase } from '@/lib/types';
import { HsaQdaExamRenderer } from '@/exam-clients/sectioned/versions/2025/Room';
import { VSATExamRoom } from '@/exam-clients/vsat/versions/2027/VSATExamRoom';

export function HSAExamClient({ attemptId }: { attemptId: string }) {
  const lockedModeRef = useRef<{ attemptId: string; mode: 'sectioned' | 'flat' } | null>(null);
  if (lockedModeRef.current && lockedModeRef.current.attemptId !== attemptId) {
    lockedModeRef.current = null;
  }

  const statusQuery = useQuery({
    queryKey: ['attempt-room-mode', 'HSA', attemptId],
    queryFn: () =>
      api<{ id: string; status: string; phase: SectionPhase | null }>(
        `/attempts/${attemptId}/status`,
      ),
    retry: false,
    staleTime: Infinity,
    refetchOnReconnect: false,
    refetchOnWindowFocus: false,
  });

  if (!lockedModeRef.current && !statusQuery.isPending) {
    lockedModeRef.current = {
      attemptId,
      mode: statusQuery.data && !statusQuery.data.phase ? 'flat' : 'sectioned',
    };
  }

  if (!lockedModeRef.current) {
    return (
      <div className="room-loading" role="status">
        <h1>Phòng thi HSA</h1>
        <p>Đang tải bài thi...</p>
      </div>
    );
  }

  if (lockedModeRef.current.mode === 'flat') {
    return <VSATExamRoom key={`hsa-flat:${attemptId}`} attemptId={attemptId} examCode="HSA" />;
  }

  return <HsaQdaExamRenderer key={`hsa:${attemptId}`} attemptId={attemptId} code="HSA" />;
}
