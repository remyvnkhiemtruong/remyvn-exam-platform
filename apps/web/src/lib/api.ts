export class ApiError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}
let csrfToken = '';
export function setCsrfToken(token: string) {
  csrfToken = token;
}
export async function api<T>(path: string, options: RequestInit = {}): Promise<T> {
  const response = await fetch(`/api/v1${path}`, {
    ...options,
    credentials: 'same-origin',
    cache: 'no-store',
    headers: {
      'Content-Type': 'application/json',
      ...(csrfToken ? { 'X-CSRF-Token': csrfToken } : {}),
      ...options.headers,
    },
  });
  const data: unknown = await response.json().catch(() => null);
  if (!response.ok) {
    const message =
      data && typeof data === 'object' && 'error' in data
        ? (data as { error: { message?: string } }).error?.message
        : null;
    throw new ApiError(response.status, message ?? 'Không thể kết nối hệ thống. Vui lòng thử lại.');
  }
  return data as T;
}
export async function publicApi<T>(path: string): Promise<T> {
  const response = await fetch(
    `${process.env.API_INTERNAL_URL ?? 'http://127.0.0.1:4000'}/api/v1${path}`,
    { cache: 'no-store', signal: AbortSignal.timeout(5000) },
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
