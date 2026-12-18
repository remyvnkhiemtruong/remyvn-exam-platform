import type { OfflineRecord } from '../../../../../../../../packages/exam-core/src/index.ts';
import {
  archiveConflictScopedDraft,
  clearScopedDraft,
  clearSyncedDraftIfShared,
  loadScopedDraft,
  saveScopedDraft,
  type DraftStorageOptions,
  type ScopedDraftEnvelope,
} from '../../../../shared/draft-storage';

export type VersionedOfflineRecord = OfflineRecord & {
  controlVersion?: number;
};

function isLegacyOfflineRecord(value: unknown): value is OfflineRecord {
  if (!value || typeof value !== 'object') return false;
  const rec = value as Record<string, unknown>;
  return (
    typeof rec.attemptId === 'string' &&
    typeof rec.ownerId === 'string' &&
    typeof rec.serverRevision === 'number' &&
    Array.isArray(rec.dirtyIds) &&
    typeof rec.updatedAt === 'number' &&
    typeof rec.answers === 'object' &&
    rec.answers !== null
  );
}

function adaptLegacyOfflineRecord(raw: unknown): ScopedDraftEnvelope<OfflineRecord> | undefined {
  if (!isLegacyOfflineRecord(raw)) return undefined;
  return {
    version: 1,
    userId: raw.ownerId,
    attemptId: raw.attemptId,
    hasUnsyncedChanges: raw.dirtyIds.length > 0,
    updatedAt: raw.updatedAt,
    payload: raw,
  };
}

export async function loadDraft(
  ownerId: string,
  attemptId: string,
  options?: DraftStorageOptions,
): Promise<VersionedOfflineRecord | undefined> {
  const envelope = await loadScopedDraft<OfflineRecord>(ownerId, attemptId, {
    ...options,
    legacyAdapter: adaptLegacyOfflineRecord,
  });
  if (!envelope) return undefined;
  return {
    ...envelope.payload,
    ...(envelope.controlVersion !== undefined ? { controlVersion: envelope.controlVersion } : {}),
  };
}

export async function saveDraft(
  draft: VersionedOfflineRecord,
  options?: DraftStorageOptions,
): Promise<void> {
  const { controlVersion, ...record } = draft;
  const backend = await saveScopedDraft<OfflineRecord>(
    {
      userId: record.ownerId,
      attemptId: record.attemptId,
      ...(controlVersion !== undefined ? { controlVersion } : {}),
      hasUnsyncedChanges: record.dirtyIds.length > 0,
      updatedAt: record.updatedAt,
      payload: record,
    },
    options,
  );
  if (backend === 'none') {
    throw new Error('Không thể lưu bản nháp cục bộ trên trình duyệt.');
  }
}

export async function clearDraft(
  ownerId: string,
  attemptId: string,
  options?: DraftStorageOptions,
): Promise<void> {
  await clearScopedDraft(ownerId, attemptId, options);
}

export async function clearSyncedDraftOnShared(
  ownerId: string,
  attemptId: string,
  hasUnsyncedChanges: boolean,
  options?: DraftStorageOptions,
): Promise<boolean> {
  return clearSyncedDraftIfShared(ownerId, attemptId, hasUnsyncedChanges, options);
}

export async function archiveConflictDraft(
  ownerId: string,
  attemptId: string,
  record: VersionedOfflineRecord,
  options?: DraftStorageOptions,
): Promise<string> {
  return archiveConflictScopedDraft(ownerId, attemptId, record, {
    ...options,
    ...(record.controlVersion !== undefined ? { controlVersion: record.controlVersion } : {}),
  });
}
