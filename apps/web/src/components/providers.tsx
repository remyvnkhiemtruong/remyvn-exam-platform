'use client';
import { QueryClient, QueryClientProvider, useQuery } from '@tanstack/react-query';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { api, ApiError, setCsrfToken, setUnauthorizedHandler } from '@/lib/api';
import type { User } from '../../../../packages/types/src/index.ts';

const NON_RETRYABLE_STATUSES = new Set([401, 403, 404, 409, 429, 503]);
const KEEPALIVE_INTERVAL_MS = 4 * 60 * 60 * 1000;

export function Providers({ children }: { children: ReactNode }) {
  const [client] = useState(
    () =>
      new QueryClient({
        defaultOptions: {
          queries: {
            retry: (failureCount, error) => {
              if (error instanceof ApiError && NON_RETRYABLE_STATUSES.has(error.status)) {
                return false;
              }
              return failureCount < 1;
            },
            refetchOnWindowFocus: false,
          },
        },
      }),
  );

  const lastKeepaliveAtRef = useRef<number>(Date.now());
  const keepaliveInFlightRef = useRef<boolean>(false);

  useEffect(() => {
    setUnauthorizedHandler(() => {
      setCsrfToken('');
      void client.invalidateQueries({ queryKey: ['me'] });
    });
    return () => setUnauthorizedHandler(null);
  }, [client]);

  useEffect(() => {
    async function refreshSessionIfActive() {
      if (keepaliveInFlightRef.current) return;
      if (typeof document !== 'undefined' && document.visibilityState !== 'visible') return;
      const currentUser = client.getQueryData<User | null>(['me']);
      if (!currentUser || currentUser.mustChangePassword) return;

      keepaliveInFlightRef.current = true;
      try {
        const res = await api<{ user?: User; csrfToken?: string }>('/auth/refresh', {
          method: 'POST',
          body: '{}',
        });
        if (res?.csrfToken) setCsrfToken(res.csrfToken);
        if (res?.user) client.setQueryData(['me'], res.user);
        lastKeepaliveAtRef.current = Date.now();
      } catch {
        // Ignore transient keepalive failures quietly
      } finally {
        keepaliveInFlightRef.current = false;
      }
    }

    const timer = window.setInterval(() => {
      void refreshSessionIfActive();
    }, KEEPALIVE_INTERVAL_MS);

    const onVisibilityChange = () => {
      if (
        document.visibilityState === 'visible' &&
        Date.now() - lastKeepaliveAtRef.current >= KEEPALIVE_INTERVAL_MS
      ) {
        void refreshSessionIfActive();
      }
    };

    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisibilityChange);
    };
  }, [client]);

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
        if (error instanceof ApiError && (error.status === 401 || error.status === 503)) {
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
