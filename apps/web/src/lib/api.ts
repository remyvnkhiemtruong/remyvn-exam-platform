export class ApiError extends Error {
  constructor(
    public status: number,
    message: string,
    public code?: string,
    public details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

let csrfToken = '';
let unauthorizedHandler: (() => void) | null = null;
let csrfBootstrapPromise: Promise<string> | null = null;

export function setCsrfToken(token: string) {
  csrfToken = token;
}

export function setUnauthorizedHandler(handler: (() => void) | null) {
  unauthorizedHandler = handler;
}

function normalizePath(path: string): string {
  const withoutQuery = path.split('?')[0] ?? path;
  return withoutQuery.replace(/\/+$/, '').toLowerCase();
}

function isMutatingMethod(method?: string): boolean {
  const upper = (method ?? 'GET').toUpperCase();
  return upper === 'POST' || upper === 'PATCH' || upper === 'PUT' || upper === 'DELETE';
}

function isAuthChallengePath(normalizedPath: string): boolean {
  return (
    normalizedPath === '/auth/challenges' || normalizedPath.startsWith('/auth/challenges/')
  );
}

function isCsrfExemptPath(normalizedPath: string): boolean {
  return (
    normalizedPath === '/auth/login' ||
    normalizedPath === '/auth/register-temp' ||
    normalizedPath === '/auth/lookup-roster' ||
    normalizedPath === '/auth/register-complete' ||
    normalizedPath === '/auth/google/verify-url' ||
    isAuthChallengePath(normalizedPath)
  );
}

function isCsrfErrorMessage(message: string): boolean {
  const lower = message.toLowerCase();
  return (
    lower.includes('csrf') ||
    lower.includes('xác thực thao tác') ||
    lower.includes('phiên xác thực')
  );
}

function extractErrorPayload(
  data: unknown,
  fallback: string,
): { message: string; code?: string; details?: Record<string, unknown> } {
  const errObj =
    data && typeof data === 'object' && 'error' in data
      ? (data as { error?: unknown }).error
      : null;
  if (!errObj || typeof errObj !== 'object') {
    return { message: fallback };
  }
  const rec = errObj as Record<string, unknown>;
  const rawMsg = rec.message;
  const message =
    typeof rawMsg === 'string' && rawMsg.trim().length > 0 ? rawMsg : fallback;
  const code =
    typeof rec.code === 'string' && rec.code.trim().length > 0 ? rec.code.trim() : undefined;
  const details =
    rec.details && typeof rec.details === 'object' && !Array.isArray(rec.details)
      ? (rec.details as Record<string, unknown>)
      : undefined;
  return { message, code, details };
}

function defaultTimeoutSignal(ms: number): AbortSignal | undefined {
  return typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function'
    ? AbortSignal.timeout(ms)
    : undefined;
}

function isTimeoutOrAbortError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const name = 'name' in err ? String((err as { name?: unknown }).name) : '';
  return name === 'TimeoutError' || name === 'AbortError';
}

function isNetworkError(err: unknown): boolean {
  if (err instanceof TypeError) return true;
  if (!err || typeof err !== 'object') return false;
  const name = 'name' in err ? String((err as { name?: unknown }).name) : '';
  if (name === 'TypeError') return true;
  const message = 'message' in err ? String((err as { message?: unknown }).message) : '';
  return /failed to fetch|load failed|networkerror|fetch failed|network request failed/i.test(
    message,
  );
}

export type ApiRequestInit = RequestInit & {
  timeoutMs?: number;
};

async function refreshCsrfToken(): Promise<string> {
  if (csrfBootstrapPromise) return csrfBootstrapPromise;
  csrfBootstrapPromise = (async () => {
    try {
      const response = await fetch('/api/v1/auth/me', {
        credentials: 'same-origin',
        cache: 'no-store',
        signal: defaultTimeoutSignal(10_000),
      });
      if (!response.ok) return '';
      const data: unknown = await response.json().catch(() => null);
      const nextToken =
        data &&
        typeof data === 'object' &&
        'csrfToken' in data &&
        typeof (data as { csrfToken?: unknown }).csrfToken === 'string'
          ? (data as { csrfToken: string }).csrfToken
          : '';
      if (nextToken) csrfToken = nextToken;
      return nextToken;
    } catch {
      return '';
    } finally {
      csrfBootstrapPromise = null;
    }
  })();
  return csrfBootstrapPromise;
}

export async function api<T>(path: string, options: ApiRequestInit = {}): Promise<T> {
  const { timeoutMs = 15_000, ...fetchOptions } = options;
  const normalizedPath = normalizePath(path);
  const mutating = isMutatingMethod(fetchOptions.method);
  const needsCsrf = mutating && !isCsrfExemptPath(normalizedPath);

  if (needsCsrf && !csrfToken) {
    await refreshCsrfToken();
  }

  const execute = async (): Promise<Response> => {
    const isFormData = typeof FormData !== 'undefined' && fetchOptions.body instanceof FormData;
    const signal =
      fetchOptions.signal ?? (timeoutMs > 0 ? defaultTimeoutSignal(timeoutMs) : undefined);
    try {
      return await fetch(`/api/v1${path}`, {
        ...fetchOptions,
        signal,
        credentials: 'same-origin',
        cache: 'no-store',
        headers: {
          ...(!isFormData ? { 'Content-Type': 'application/json' } : {}),
          ...(csrfToken ? { 'X-CSRF-Token': csrfToken } : {}),
          ...fetchOptions.headers,
        },
      });
    } catch (err) {
      if (isTimeoutOrAbortError(err)) {
        throw new ApiError(408, 'Hết thời gian chờ phản hồi từ máy chủ. Vui lòng thử lại.');
      }
      if (err instanceof ApiError) throw err;
      if (isNetworkError(err)) {
        throw new ApiError(
          0,
          'Không thể kết nối máy chủ. Vui lòng kiểm tra kết nối mạng và thử lại.',
        );
      }
      throw err;
    }
  };

  let response = await execute();
  let data: unknown = await response.json().catch(() => null);

  if (!response.ok && response.status === 403 && needsCsrf) {
    const initialErr = extractErrorPayload(data, '');
    if (isCsrfErrorMessage(initialErr.message)) {
      const refreshed = await refreshCsrfToken();
      if (refreshed && !fetchOptions.signal?.aborted) {
        response = await execute();
        data = await response.json().catch(() => null);
      }
    }
  }

  if (!response.ok) {
    const errPayload = extractErrorPayload(data, 'Không thể kết nối hệ thống. Vui lòng thử lại.');
    const skipUnauthorized =
      normalizedPath === '/auth/login' ||
      normalizedPath === '/auth/me' ||
      normalizedPath === '/auth/google/verify-url' ||
      isAuthChallengePath(normalizedPath) ||
      (normalizedPath === '/auth/mfa/step-up' && errPayload.code === 'MFA_INVALID_CODE');
    if (response.status === 401 && !skipUnauthorized) {
      unauthorizedHandler?.();
    }
    throw new ApiError(response.status, errPayload.message, errPayload.code, errPayload.details);
  }

  return data as T;
}
