'use client';
import { QueryClient, QueryClientProvider, useQuery } from '@tanstack/react-query';
import { useState, type ReactNode } from 'react';
import { api, ApiError, setCsrfToken } from '@/lib/api';
import type { User } from '../../../../packages/types/src/index.ts';
export function Providers({ children }: { children: ReactNode }) {
  const [client] = useState(
    () =>
      new QueryClient({ defaultOptions: { queries: { retry: 1, refetchOnWindowFocus: false } } }),
  );
  return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
}
export function useUser() {
  return useQuery({
    queryKey: ['me'],
    queryFn: async () => {
      try {
        const response = await api<{ user: User; csrfToken: string }>('/auth/me');
        setCsrfToken(response.csrfToken);
        return response.user;
      } catch (error) {
        if (error instanceof ApiError && error.status === 401) {
          setCsrfToken('');
          return null;
        }
        throw error;
      }
    },
    retry: false,
    staleTime: 15000,
  });
}
