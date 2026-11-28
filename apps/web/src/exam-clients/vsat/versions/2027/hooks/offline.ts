import { openDB } from 'idb';
import type { OfflineRecord } from '../../../../../../../../packages/exam-core/src/index.ts';
const db = () =>
  openDB('exam-drafts-v1', 1, {
    upgrade(database) {
      database.createObjectStore('attempts');
    },
  });
const key = (ownerId: string, attemptId: string) => `${ownerId}:${attemptId}`;
export async function loadDraft(
  ownerId: string,
  attemptId: string,
): Promise<OfflineRecord | undefined> {
  return (await db()).get('attempts', key(ownerId, attemptId));
}
export async function saveDraft(draft: OfflineRecord) {
  await (await db()).put('attempts', draft, key(draft.ownerId, draft.attemptId));
}
export async function clearDraft(ownerId: string, attemptId: string) {
  await (await db()).delete('attempts', key(ownerId, attemptId));
}
