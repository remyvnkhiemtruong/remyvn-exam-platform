import { openDB, type IDBPDatabase } from 'idb';
import type { OfflineRecord } from '../../../../../../../../packages/exam-core/src/index.ts';

let dbPromise: Promise<IDBPDatabase> | null = null;

function getDb(): Promise<IDBPDatabase> {
  if (!dbPromise) {
    dbPromise = openDB('exam-drafts-v1', 1, {
      upgrade(database) {
        if (!database.objectStoreNames.contains('attempts')) {
          database.createObjectStore('attempts');
        }
      },
      terminated() {
        dbPromise = null;
      },
    })
      .then((database) => {
        database.addEventListener('versionchange', () => {
          database.close();
          dbPromise = null;
        });
        database.addEventListener('close', () => {
          dbPromise = null;
        });
        return database;
      })
      .catch((err) => {
        dbPromise = null;
        throw err;
      });
  }
  return dbPromise;
}

const key = (ownerId: string, attemptId: string) => `${ownerId}:${attemptId}`;

export async function loadDraft(
  ownerId: string,
  attemptId: string,
): Promise<OfflineRecord | undefined> {
  return (await getDb()).get('attempts', key(ownerId, attemptId));
}

export async function saveDraft(draft: OfflineRecord) {
  await (await getDb()).put('attempts', draft, key(draft.ownerId, draft.attemptId));
}

export async function clearDraft(ownerId: string, attemptId: string) {
  await (await getDb()).delete('attempts', key(ownerId, attemptId));
}

export async function archiveConflictDraft(archiveKey: string, record: OfflineRecord) {
  await (await getDb()).put('attempts', record, archiveKey);
}
