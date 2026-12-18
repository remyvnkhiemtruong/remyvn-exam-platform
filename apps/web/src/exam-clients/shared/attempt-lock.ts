'use client';

import { api, ApiError } from '../../lib/api';
import type { AttemptStatus, Mode, SectionPhase } from '../../lib/types';

export const CONTROL_VERSION_HEADER = 'X-Attempt-Control-Version';

export const CONTROL_TRANSFERRED_MESSAGE_VI =
  'Quyền làm bài đã được chuyển sang thiết bị hoặc phiên khác. Bản nháp cục bộ trên máy này được giữ riêng và không thể gửi đè lên máy chủ.';

export const LOCKED_OTHER_DEVICE_MESSAGE_VI =
  'Lượt thi này đang mở trên một thiết bị hoặc phiên khác. Bạn không thể làm bài song song trên hai thiết bị.';

export const TRANSFER_SYNCED_NOTICE_VI =
  'Bạn đang tiếp tục bài thi sau khi chuyển thiết bị. Máy này chỉ có dữ liệu đã được đồng bộ lên máy chủ trước đó; thời hạn làm bài gốc vẫn giữ nguyên.';

export type AttemptLockErrorKind =
  | 'CONTROL_TRANSFERRED'
  | 'LOCKED_OTHER_DEVICE'
  | 'SESSION_REVOKED'
  | 'ATTEMPT_CLOSED'
  | 'REVISION_CONFLICT';

export interface AttemptControlLockState {
  kind: 'CONTROL_TRANSFERRED' | 'LOCKED_OTHER_DEVICE';
  code: string;
  message: string;
  canSelfResume: boolean;
  mode?: Mode;
  controlVersion?: number;
  attemptId?: string;
}

export interface AttemptHeartbeatResponse {
  id: string;
  status: AttemptStatus;
  revision: number;
  controlVersion?: number;
  serverTime: string;
  deadline: string;
  phase: SectionPhase | null;
  leaseActive?: boolean;
}

export interface AttemptResumeResponse {
  id: string;
  controlVersion: number;
  transferred: boolean;
  revision: number;
  deadline: string;
  serverTime: string;
  syncedOnlyNotice?: boolean;
  message?: string;
}

type ExtendedApiError = ApiError & {
  code?: string;
  details?: Record<string, unknown>;
};

export interface ExtractedApiError {
  isApiError: boolean;
  status: number;
  code?: string;
  message: string;
  details?: Record<string, unknown>;
}

export function extractApiErrorInfo(err: unknown): ExtractedApiError {
  if (err instanceof ApiError) {
    const ext = err as ExtendedApiError;
    return {
      isApiError: true,
      status: ext.status,
      ...(typeof ext.code === 'string' && ext.code.trim() ? { code: ext.code.trim() } : {}),
      message: ext.message,
      ...(ext.details && typeof ext.details === 'object' ? { details: ext.details } : {}),
    };
  }
  if (err && typeof err === 'object' && 'status' in err) {
    const raw = err as {
      status?: unknown;
      code?: unknown;
      message?: unknown;
      details?: unknown;
    };
    if (typeof raw.status === 'number') {
      return {
        isApiError: true,
        status: raw.status,
        ...(typeof raw.code === 'string' && raw.code.trim() ? { code: raw.code.trim() } : {}),
        message: typeof raw.message === 'string' ? raw.message : '',
        ...(raw.details && typeof raw.details === 'object'
          ? { details: raw.details as Record<string, unknown> }
          : {}),
      };
    }
  }
  return {
    isApiError: false,
    status: 0,
    message: err instanceof Error ? err.message : '',
  };
}

export function classifyAttemptLockError(err: unknown): AttemptLockErrorKind | null {
  const info = extractApiErrorInfo(err);
  if (!info.isApiError) return null;

  if (info.code === 'ATTEMPT_CONTROL_TRANSFERRED' || info.code === 'EXAM_CONTROL_TRANSFERRED') {
    return 'CONTROL_TRANSFERRED';
  }
  if (info.code === 'ATTEMPT_LOCKED_OTHER_DEVICE') {
    return 'LOCKED_OTHER_DEVICE';
  }
  if (
    info.status === 401 &&
    (info.code === 'SESSION_TAKEN_OVER' || info.code === 'DEVICE_REVOKED')
  ) {
    return 'SESSION_REVOKED';
  }
  if (info.status === 409 && info.code === 'ATTEMPT_CLOSED') {
    return 'ATTEMPT_CLOSED';
  }
  if (info.status === 409 && (!info.code || info.code === 'ATTEMPT_REVISION_CONFLICT')) {
    return 'REVISION_CONFLICT';
  }
  return null;
}

export function toControlLockState(
  err: unknown,
  fallbackAttemptId?: string,
): AttemptControlLockState | null {
  const kind = classifyAttemptLockError(err);
  if (kind !== 'CONTROL_TRANSFERRED' && kind !== 'LOCKED_OTHER_DEVICE') {
    return null;
  }
  const info = extractApiErrorInfo(err);
  const details = info.details;
  const mode =
    details?.mode === 'PRACTICE' || details?.mode === 'SIMULATION' ? details.mode : undefined;
  const canSelfResume =
    details?.canSelfResume === true ||
    (details?.canSelfResume !== false && details?.canTransfer === true && mode === 'PRACTICE');
  const controlVersion =
    typeof details?.controlVersion === 'number' && Number.isFinite(details.controlVersion)
      ? details.controlVersion
      : undefined;
  const attemptId =
    typeof details?.attemptId === 'string' && details.attemptId.trim()
      ? details.attemptId.trim()
      : fallbackAttemptId;

  const defaultMessage =
    kind === 'CONTROL_TRANSFERRED'
      ? CONTROL_TRANSFERRED_MESSAGE_VI
      : LOCKED_OTHER_DEVICE_MESSAGE_VI;

  return {
    kind,
    code:
      info.code ??
      (kind === 'CONTROL_TRANSFERRED'
        ? 'ATTEMPT_CONTROL_TRANSFERRED'
        : 'ATTEMPT_LOCKED_OTHER_DEVICE'),
    message: info.message.trim() || defaultMessage,
    canSelfResume,
    ...(mode ? { mode } : {}),
    ...(controlVersion !== undefined ? { controlVersion } : {}),
    ...(attemptId ? { attemptId } : {}),
  };
}

export function buildControlVersionHeaders(controlVersion?: number | null): Record<string, string> {
  if (
    typeof controlVersion === 'number' &&
    Number.isInteger(controlVersion) &&
    controlVersion > 0
  ) {
    return { [CONTROL_VERSION_HEADER]: String(controlVersion) };
  }
  return {};
}

export async function sendAttemptHeartbeat(
  attemptId: string,
  opts: {
    controlVersion?: number | null;
    tabVisible?: boolean;
  } = {},
): Promise<AttemptHeartbeatResponse> {
  const headers = buildControlVersionHeaders(opts.controlVersion);
  const hasControlVersion =
    typeof opts.controlVersion === 'number' &&
    Number.isInteger(opts.controlVersion) &&
    opts.controlVersion > 0;

  try {
    return await api<AttemptHeartbeatResponse>(`/attempts/${attemptId}/heartbeat`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        ...(hasControlVersion ? { controlVersion: opts.controlVersion } : {}),
        ...(typeof opts.tabVisible === 'boolean' ? { tabVisible: opts.tabVisible } : {}),
      }),
    });
  } catch (err) {
    const info = extractApiErrorInfo(err);
    // Graceful rollout fallback if /heartbeat endpoint is not yet deployed on an older API instance
    if (info.isApiError && (info.status === 404 || info.status === 405)) {
      return api<AttemptHeartbeatResponse>(`/attempts/${attemptId}/status`, { headers });
    }
    throw err;
  }
}

export async function resumePracticeAttempt(
  attemptId: string,
  reason = 'Chuyển tiếp phiên luyện tập sang máy hiện tại',
): Promise<AttemptResumeResponse> {
  return api<AttemptResumeResponse>(`/attempts/${attemptId}/resume`, {
    method: 'POST',
    body: JSON.stringify({
      confirmTransfer: true,
      reason,
    }),
  });
}
