'use client';

import { useRef } from 'react';
import { useQuery } from '@tanstack/react-query';
import { api } from '@/lib/api';
import type { SectionPhase } from '@/lib/types';
import { HsaQdaExamRenderer } from '@/exam-clients/sectioned/versions/2025/Room';
import { VSATExamRoom } from '@/exam-clients/vsat/versions/2027/VSATExamRoom';
import { toControlLockState } from '@/exam-clients/shared/attempt-lock';
import { AttemptLockScreen } from '@/exam-clients/shared/attempt-lock-screen';

export function QDAExamClient({ attemptId }: { attemptId: string }) {
  const lockedModeRef = useRef<{ attemptId: string; mode: 'sectioned' | 'flat' } | null>(null);
  if (lockedModeRef.current && lockedModeRef.current.attemptId !== attemptId) {
    lockedModeRef.current = null;
  }

  const statusQuery = useQuery({
    queryKey: ['attempt-room-mode', 'QDA', attemptId],
    queryFn: () =>
      api<{ id: string; status: string; phase: SectionPhase | null }>(
        `/attempts/${attemptId}/status`,
      ),
    retry: false,
    staleTime: Infinity,
    refetchOnReconnect: false,
    refetchOnWindowFocus: false,
  });

  const lockState = statusQuery.isError ? toControlLockState(statusQuery.error, attemptId) : null;

  if (!lockedModeRef.current && !statusQuery.isPending && !lockState) {
    lockedModeRef.current = {
      attemptId,
      mode: statusQuery.data && !statusQuery.data.phase ? 'flat' : 'sectioned',
    };
  }

  if (lockState) {
    return (
      <AttemptLockScreen
        title="Phòng thi QDA"
        attemptId={attemptId}
        slug="qda"
        lockState={lockState}
        onResumed={() => {
          lockedModeRef.current = null;
          void statusQuery.refetch();
        }}
      />
    );
  }

  if (!lockedModeRef.current) {
    return (
      <div className="room-loading" role="status">
        <h1>Phòng thi QDA</h1>
        <p>Đang tải bài thi...</p>
      </div>
    );
  }

  if (lockedModeRef.current.mode === 'flat') {
    return <VSATExamRoom key={`qda-flat:${attemptId}`} attemptId={attemptId} examCode="QDA" />;
  }

  return <HsaQdaExamRenderer key={`qda:${attemptId}`} attemptId={attemptId} code="QDA" />;
}
