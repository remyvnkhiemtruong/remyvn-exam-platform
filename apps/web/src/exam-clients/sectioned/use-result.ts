'use client';
import { useQuery } from '@tanstack/react-query';
import { api } from '@/lib/api';
import type { Result } from '@/lib/types';
export function useSectionResult(attemptId: string, code: 'HSA' | 'QDA') {
  return useQuery({
    queryKey: ['result', code, attemptId],
    retry: false,
    queryFn: async () => {
      const result = await api<Result>(`/attempts/${attemptId}/result`);
      if (result.exam.typeCode !== code) throw new Error('Bài thi không thuộc kỳ thi này.');
      return result;
    },
  });
}
