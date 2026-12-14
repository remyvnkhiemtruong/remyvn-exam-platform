import { headers } from 'next/headers';
import { redirect } from 'next/navigation';
import { ApiError } from '@/lib/api';
import type { User } from '@/lib/types';

export async function serverApi<T>(path: string): Promise<T> {
  const hdrs = await headers();
  const cookie = hdrs.get('cookie') ?? '';
  const response = await fetch(
    `${process.env.API_INTERNAL_URL ?? 'http://127.0.0.1:4000'}/api/v1${path}`,
    {
      cache: 'no-store',
      signal: AbortSignal.timeout(5000),
      headers: cookie ? { cookie } : undefined,
    },
  );
  if (!response.ok) {
    const data = await response.json().catch(() => null);
    const message =
      data && typeof data === 'object' && 'error' in data
        ? (data as { error: { message?: string } }).error?.message
        : null;
    throw new ApiError(response.status, message ?? 'Không tải được nội dung. Vui lòng thử lại.');
  }
  return response.json() as Promise<T>;
}

export async function getServerUser(): Promise<User | null> {
  try {
    const data = await serverApi<{ user: User }>('/auth/me');
    return data.user ?? null;
  } catch {
    return null;
  }
}

export async function redirectToRoleHome(): Promise<never> {
  const user = await getServerUser();
  if (!user) redirect('/login');
  const isStaff = user.roles.includes('ADMIN') || user.roles.includes('TEACHER');
  redirect(isStaff ? '/admin' : '/contests');
}
