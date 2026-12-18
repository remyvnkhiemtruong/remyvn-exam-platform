import { headers } from 'next/headers';
import { redirect } from 'next/navigation';
import { ApiError } from '@/lib/api';
import type { User } from '@/lib/types';

export async function serverApi<T>(path: string): Promise<T> {
  const hdrs = await headers();
  const forwardedHeaders: Record<string, string> = {};
  const cookie = hdrs.get('cookie');
  if (cookie) forwardedHeaders.cookie = cookie;
  const xff = hdrs.get('x-forwarded-for');
  if (xff) forwardedHeaders['x-forwarded-for'] = xff;
  const xRealIp = hdrs.get('x-real-ip');
  if (xRealIp) forwardedHeaders['x-real-ip'] = xRealIp;
  const xRequestId = hdrs.get('x-request-id');
  if (xRequestId) forwardedHeaders['x-request-id'] = xRequestId;

  const response = await fetch(
    `${process.env.API_INTERNAL_URL ?? 'http://127.0.0.1:4000'}/api/v1${path}`,
    {
      cache: 'no-store',
      signal: AbortSignal.timeout(5000),
      headers: Object.keys(forwardedHeaders).length > 0 ? forwardedHeaders : undefined,
    },
  );
  if (!response.ok) {
    const data: unknown = await response.json().catch(() => null);
    const rawMsg =
      data && typeof data === 'object' && 'error' in data
        ? (data as { error?: { message?: unknown } }).error?.message
        : null;
    const message =
      typeof rawMsg === 'string' && rawMsg.trim().length > 0
        ? rawMsg
        : 'Không tải được nội dung. Vui lòng thử lại.';
    throw new ApiError(response.status, message);
  }
  return response.json() as Promise<T>;
}

export async function getServerUser(): Promise<User | null> {
  try {
    const data = await serverApi<{ user: User }>('/auth/me');
    return data.user ?? null;
  } catch (error) {
    if (error instanceof ApiError && (error.status === 401 || error.status === 503)) {
      return null;
    }
    throw error;
  }
}

export async function redirectToRoleHome(): Promise<never> {
  const user = await getServerUser();
  if (!user) redirect('/login');
  const isStaff = user.roles.includes('ADMIN') || user.roles.includes('TEACHER');
  redirect(isStaff ? '/admin' : '/contests');
}
