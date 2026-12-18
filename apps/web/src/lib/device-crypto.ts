import { deleteDB, openDB, type DBSchema, type IDBPDatabase } from 'idb';

const DEVICE_CRYPTO_DB_NAME = 'remyvn-device-identity-v1';
const DEVICE_CRYPTO_DB_VERSION = 1;
const DEVICE_KEY_STORE = 'device-keys';
const DEFAULT_KEY_NAMESPACE = 'default';
const SHARED_DEVICE_SESSION_KEY = 'remyvn:shared-device-mode';

/** Known IndexedDB databases storing local student exam drafts. */
const KNOWN_DRAFT_DATABASES: ReadonlyArray<{ name: string; stores: readonly string[] }> = [
  { name: 'exam-drafts-v1', stores: ['attempts'] },
  { name: 'sectioned-drafts', stores: ['drafts'] },
];

/** localStorage keys that are safe to preserve on shared devices (non-personal UI preference). */
const SHARED_DEVICE_PRESERVED_LOCAL_KEYS = new Set(['theme']);

export type DevicePublicKeyJwk = {
  kty: 'EC';
  crv: 'P-256';
  x: string;
  y: string;
};

export type DeviceCryptoUnavailableReason =
  | 'ssr'
  | 'insecure_context'
  | 'webcrypto_unavailable'
  | 'indexeddb_unavailable'
  | 'storage_blocked'
  | 'key_storage_unsupported'
  | 'signing_failed';

export type DeviceKeyMetadata = {
  namespace: string;
  keyThumbprint: string;
  publicKeyJwk: DevicePublicKeyJwk;
  algorithm: 'ES256';
  createdAt: string;
};

export type DeviceKeyResult =
  | ({
      status: 'ready';
      newlyCreated: boolean;
    } & DeviceKeyMetadata)
  | {
      status: 'unsupported';
      reason: DeviceCryptoUnavailableReason;
      message: string;
    };

export type ExistingDeviceKeyResult =
  | ({
      status: 'found';
    } & DeviceKeyMetadata)
  | {
      status: 'missing';
      namespace: string;
    }
  | {
      status: 'unsupported';
      reason: DeviceCryptoUnavailableReason;
      message: string;
    };

export type DeviceChallengeSignResult =
  | ({
      status: 'signed';
      /** Base64url-encoded raw 64-byte IEEE P1363 ECDSA P-256 SHA-256 signature (r || s). */
      signature: string;
      signatureEncoding: 'ieee-p1363-base64url';
    } & DeviceKeyMetadata)
  | {
      status: 'missing_key';
      namespace: string;
      message: string;
    }
  | {
      status: 'unsupported';
      reason: DeviceCryptoUnavailableReason;
      message: string;
    };

export type ClearSharedDeviceResult = {
  clearedDatabases: string[];
  clearedLocalStorageKeys: number;
  clearedSessionStorage: boolean;
  errors: string[];
};

type StoredDeviceKeyRecord = {
  namespace: string;
  privateKey: CryptoKey;
  publicKey: CryptoKey;
  publicKeyJwk: DevicePublicKeyJwk;
  keyThumbprint: string;
  createdAt: string;
};

interface DeviceCryptoDbSchema extends DBSchema {
  [DEVICE_KEY_STORE]: {
    key: string;
    value: StoredDeviceKeyRecord;
  };
}

let dbPromise: Promise<IDBPDatabase<DeviceCryptoDbSchema>> | null = null;
const inflightKeyCreations = new Map<string, Promise<DeviceKeyResult>>();
let memorySharedDeviceFlag = false;

function normalizeNamespace(namespace?: string): string {
  const trimmed = (namespace ?? DEFAULT_KEY_NAMESPACE).trim().toLowerCase();
  if (!trimmed) return DEFAULT_KEY_NAMESPACE;
  return trimmed.replace(/[^a-z0-9:_-]/g, '_').slice(0, 96) || DEFAULT_KEY_NAMESPACE;
}

function storeKeyForNamespace(namespace: string): string {
  return `ecdsa-p256:${namespace}`;
}

function bytesToBase64Url(bytes: Uint8Array): string {
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const slice = bytes.subarray(i, i + chunkSize);
    binary += String.fromCharCode(...slice);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function isValidPublicKeyJwk(value: unknown): value is DevicePublicKeyJwk {
  if (!value || typeof value !== 'object') return false;
  const candidate = value as Record<string, unknown>;
  return (
    candidate.kty === 'EC' &&
    candidate.crv === 'P-256' &&
    typeof candidate.x === 'string' &&
    candidate.x.length > 0 &&
    typeof candidate.y === 'string' &&
    candidate.y.length > 0
  );
}

function isValidStoredRecord(value: unknown): value is StoredDeviceKeyRecord {
  if (!value || typeof value !== 'object') return false;
  const rec = value as Record<string, unknown>;
  const hasCryptoKeyGlobal = typeof CryptoKey !== 'undefined';
  const validPrivate =
    Boolean(rec.privateKey) &&
    typeof rec.privateKey === 'object' &&
    (!hasCryptoKeyGlobal || rec.privateKey instanceof CryptoKey);
  const validPublic =
    Boolean(rec.publicKey) &&
    typeof rec.publicKey === 'object' &&
    (!hasCryptoKeyGlobal || rec.publicKey instanceof CryptoKey);
  return (
    typeof rec.namespace === 'string' &&
    typeof rec.keyThumbprint === 'string' &&
    rec.keyThumbprint.length > 0 &&
    typeof rec.createdAt === 'string' &&
    validPrivate &&
    validPublic &&
    isValidPublicKeyJwk(rec.publicKeyJwk)
  );
}

function checkEnvironmentSupport():
  | { supported: true }
  | { supported: false; reason: DeviceCryptoUnavailableReason; message: string } {
  if (typeof window === 'undefined') {
    return {
      supported: false,
      reason: 'ssr',
      message: 'Khóa thiết bị chỉ khả dụng trên trình duyệt.',
    };
  }
  if (window.isSecureContext === false) {
    return {
      supported: false,
      reason: 'insecure_context',
      message: 'Trình duyệt cần kết nối bảo mật (HTTPS) để tạo khóa xác thực thiết bị.',
    };
  }
  if (typeof crypto === 'undefined' || !crypto.subtle) {
    return {
      supported: false,
      reason: 'webcrypto_unavailable',
      message: 'Trình duyệt hiện tại không hỗ trợ Web Crypto API.',
    };
  }
  if (typeof indexedDB === 'undefined') {
    return {
      supported: false,
      reason: 'indexeddb_unavailable',
      message: 'Trình duyệt không hỗ trợ bộ nhớ cục bộ IndexedDB cho khóa thiết bị.',
    };
  }
  return { supported: true };
}

function classifyStorageError(err: unknown): {
  reason: DeviceCryptoUnavailableReason;
  message: string;
} {
  const name =
    err && typeof err === 'object' && 'name' in err ? String((err as { name?: unknown }).name) : '';
  const rawMsg =
    err && typeof err === 'object' && 'message' in err
      ? String((err as { message?: unknown }).message)
      : '';

  if (name === 'DataCloneError' || /clone|cryptokey/i.test(rawMsg)) {
    return {
      reason: 'key_storage_unsupported',
      message: 'Trình duyệt không hỗ trợ lưu khóa bảo mật thiết bị trong IndexedDB.',
    };
  }
  if (
    name === 'SecurityError' ||
    name === 'InvalidStateError' ||
    name === 'QuotaExceededError' ||
    name === 'UnknownError' ||
    /private|incognito|quota|blocked|denied|permission/i.test(rawMsg)
  ) {
    return {
      reason: 'storage_blocked',
      message:
        'Bộ nhớ cục bộ bị hạn chế (ví dụ: chế độ ẩn danh hoặc máy dùng chung). Hệ thống sẽ tiếp tục với chế độ phiên tạm thời.',
    };
  }
  return {
    reason: 'storage_blocked',
    message: 'Không thể truy cập bộ nhớ khóa thiết bị trên trình duyệt này.',
  };
}

/** RFC 7638 canonical JWK SHA-256 thumbprint for EC P-256 keys. */
async function computeJwkThumbprint(jwk: DevicePublicKeyJwk): Promise<string> {
  const canonical = JSON.stringify({
    crv: jwk.crv,
    kty: jwk.kty,
    x: jwk.x,
    y: jwk.y,
  });
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(canonical));
  return bytesToBase64Url(new Uint8Array(digest));
}

async function openDeviceCryptoDb(): Promise<IDBPDatabase<DeviceCryptoDbSchema>> {
  if (!dbPromise) {
    dbPromise = openDB<DeviceCryptoDbSchema>(DEVICE_CRYPTO_DB_NAME, DEVICE_CRYPTO_DB_VERSION, {
      upgrade(database) {
        if (!database.objectStoreNames.contains(DEVICE_KEY_STORE)) {
          database.createObjectStore(DEVICE_KEY_STORE);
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

async function closeDeviceCryptoDb(): Promise<void> {
  const current = dbPromise;
  dbPromise = null;
  if (!current) return;
  try {
    const db = await current;
    db.close();
  } catch {
    // Ignore close failures when DB never finished opening
  }
}

async function readStoredRecord(
  namespace: string,
): Promise<
  | { ok: true; record: StoredDeviceKeyRecord | null }
  | { ok: false; reason: DeviceCryptoUnavailableReason; message: string }
> {
  try {
    const db = await openDeviceCryptoDb();
    const raw = await db.get(DEVICE_KEY_STORE, storeKeyForNamespace(namespace));
    if (!raw) return { ok: true, record: null };
    if (!isValidStoredRecord(raw)) {
      // Remove corrupted entry cleanly so caller can regenerate
      await db.delete(DEVICE_KEY_STORE, storeKeyForNamespace(namespace)).catch(() => {});
      return { ok: true, record: null };
    }
    return { ok: true, record: raw };
  } catch (err) {
    const classified = classifyStorageError(err);
    return { ok: false, reason: classified.reason, message: classified.message };
  }
}

async function createAndStoreRecord(
  namespace: string,
): Promise<
  | { ok: true; record: StoredDeviceKeyRecord }
  | { ok: false; reason: DeviceCryptoUnavailableReason; message: string }
> {
  let keyPair: CryptoKeyPair;
  let publicKeyJwk: DevicePublicKeyJwk;
  let keyThumbprint: string;

  try {
    keyPair = await crypto.subtle.generateKey(
      { name: 'ECDSA', namedCurve: 'P-256' },
      false, // Non-extractable private key
      ['sign', 'verify'],
    );
    const exported = await crypto.subtle.exportKey('jwk', keyPair.publicKey);
    if (!isValidPublicKeyJwk(exported)) {
      return {
        ok: false,
        reason: 'webcrypto_unavailable',
        message: 'Không thể xuất khóa công khai thiết bị theo chuẩn ECDSA P-256.',
      };
    }
    publicKeyJwk = {
      kty: 'EC',
      crv: 'P-256',
      x: exported.x,
      y: exported.y,
    };
    keyThumbprint = await computeJwkThumbprint(publicKeyJwk);
  } catch {
    return {
      ok: false,
      reason: 'webcrypto_unavailable',
      message: 'Trình duyệt không hỗ trợ tạo khóa xác thực ECDSA P-256.',
    };
  }

  const record: StoredDeviceKeyRecord = {
    namespace,
    privateKey: keyPair.privateKey,
    publicKey: keyPair.publicKey,
    publicKeyJwk,
    keyThumbprint,
    createdAt: new Date().toISOString(),
  };

  try {
    const db = await openDeviceCryptoDb();
    await db.put(DEVICE_KEY_STORE, record, storeKeyForNamespace(namespace));
    return { ok: true, record };
  } catch (err) {
    const classified = classifyStorageError(err);
    return { ok: false, reason: classified.reason, message: classified.message };
  }
}

/**
 * Checks whether the current browser environment can use Web Crypto + IndexedDB
 * for non-extractable ECDSA P-256 device keys.
 */
export function probeDeviceCryptoSupport(): {
  supported: boolean;
  reason?: DeviceCryptoUnavailableReason;
  message?: string;
} {
  const env = checkEnvironmentSupport();
  if (!env.supported) {
    return { supported: false, reason: env.reason, message: env.message };
  }
  return { supported: true };
}

/**
 * Reads an existing device keypair in the given namespace without creating a new one.
 */
export async function getExistingDeviceKey(namespace?: string): Promise<ExistingDeviceKeyResult> {
  const env = checkEnvironmentSupport();
  if (!env.supported) {
    return { status: 'unsupported', reason: env.reason, message: env.message };
  }
  const norm = normalizeNamespace(namespace);
  const loaded = await readStoredRecord(norm);
  if (!loaded.ok) {
    return { status: 'unsupported', reason: loaded.reason, message: loaded.message };
  }
  if (!loaded.record) {
    return { status: 'missing', namespace: norm };
  }
  return {
    status: 'found',
    namespace: loaded.record.namespace,
    keyThumbprint: loaded.record.keyThumbprint,
    publicKeyJwk: loaded.record.publicKeyJwk,
    algorithm: 'ES256',
    createdAt: loaded.record.createdAt,
  };
}

/**
 * Loads the non-extractable ECDSA P-256 keypair for a namespace, or generates
 * and stores a new one in IndexedDB if none exists yet.
 * Never throws: returns `{ status: 'unsupported', ... }` when blocked/unsupported.
 */
export async function getOrCreateDeviceKey(options?: {
  namespace?: string;
}): Promise<DeviceKeyResult> {
  const env = checkEnvironmentSupport();
  if (!env.supported) {
    return { status: 'unsupported', reason: env.reason, message: env.message };
  }
  const norm = normalizeNamespace(options?.namespace);

  const existingPromise = inflightKeyCreations.get(norm);
  if (existingPromise) return existingPromise;

  const task = (async (): Promise<DeviceKeyResult> => {
    const loaded = await readStoredRecord(norm);
    if (!loaded.ok) {
      return { status: 'unsupported', reason: loaded.reason, message: loaded.message };
    }
    if (loaded.record) {
      return {
        status: 'ready',
        newlyCreated: false,
        namespace: loaded.record.namespace,
        keyThumbprint: loaded.record.keyThumbprint,
        publicKeyJwk: loaded.record.publicKeyJwk,
        algorithm: 'ES256',
        createdAt: loaded.record.createdAt,
      };
    }

    const created = await createAndStoreRecord(norm);
    if (!created.ok) {
      return { status: 'unsupported', reason: created.reason, message: created.message };
    }
    return {
      status: 'ready',
      newlyCreated: true,
      namespace: created.record.namespace,
      keyThumbprint: created.record.keyThumbprint,
      publicKeyJwk: created.record.publicKeyJwk,
      algorithm: 'ES256',
      createdAt: created.record.createdAt,
    };
  })();

  inflightKeyCreations.set(norm, task);
  try {
    return await task;
  } finally {
    inflightKeyCreations.delete(norm);
  }
}

/**
 * Exports the device's public key in JWK format (creating the keypair if needed).
 */
export async function exportDevicePublicKeyJwk(options?: {
  namespace?: string;
}): Promise<DeviceKeyResult> {
  return getOrCreateDeviceKey(options);
}

/**
 * Signs a server-issued one-time challenge nonce using the non-extractable
 * ECDSA P-256 private key stored in IndexedDB.
 *
 * Output signature is base64url-encoded IEEE P1363 (64-byte raw `r || s`, standard ES256).
 * Never throws: returns `unsupported` or `missing_key` on failure.
 */
export async function signChallenge(
  nonce: string,
  options?: {
    namespace?: string;
    /** When false, fails with `missing_key` instead of generating a fresh keypair. Defaults to true. */
    createIfMissing?: boolean;
  },
): Promise<DeviceChallengeSignResult> {
  const env = checkEnvironmentSupport();
  if (!env.supported) {
    return { status: 'unsupported', reason: env.reason, message: env.message };
  }
  if (typeof nonce !== 'string' || nonce.trim().length === 0) {
    return {
      status: 'unsupported',
      reason: 'signing_failed',
      message: 'Mã thử thách xác thực thiết bị không hợp lệ.',
    };
  }

  const norm = normalizeNamespace(options?.namespace);
  const createIfMissing = options?.createIfMissing ?? true;

  let record: StoredDeviceKeyRecord | null = null;
  const loaded = await readStoredRecord(norm);
  if (!loaded.ok) {
    return { status: 'unsupported', reason: loaded.reason, message: loaded.message };
  }
  record = loaded.record;

  if (!record) {
    if (!createIfMissing) {
      return {
        status: 'missing_key',
        namespace: norm,
        message: 'Thiết bị này chưa có khóa xác thực đã lưu.',
      };
    }
    const ensure = await getOrCreateDeviceKey({ namespace: norm });
    if (ensure.status !== 'ready') return ensure;
    const reloaded = await readStoredRecord(norm);
    if (!reloaded.ok) {
      return { status: 'unsupported', reason: reloaded.reason, message: reloaded.message };
    }
    record = reloaded.record;
    if (!record) {
      return {
        status: 'unsupported',
        reason: 'storage_blocked',
        message: 'Không thể đọc lại khóa thiết bị vừa tạo từ bộ nhớ trình duyệt.',
      };
    }
  }

  try {
    const payload = new TextEncoder().encode(nonce);
    const sigBuffer = await crypto.subtle.sign(
      { name: 'ECDSA', hash: { name: 'SHA-256' } },
      record.privateKey,
      payload,
    );
    return {
      status: 'signed',
      signature: bytesToBase64Url(new Uint8Array(sigBuffer)),
      signatureEncoding: 'ieee-p1363-base64url',
      algorithm: 'ES256',
      namespace: record.namespace,
      keyThumbprint: record.keyThumbprint,
      publicKeyJwk: record.publicKeyJwk,
      createdAt: record.createdAt,
    };
  } catch {
    return {
      status: 'unsupported',
      reason: 'signing_failed',
      message: 'Không thể ký mã xác thực thiết bị trên trình duyệt này.',
    };
  }
}

/**
 * Deletes the stored device key for a single namespace (best-effort, never throws).
 */
export async function deleteDeviceKey(namespace?: string): Promise<boolean> {
  const env = checkEnvironmentSupport();
  if (!env.supported) return false;
  const norm = normalizeNamespace(namespace);
  try {
    const db = await openDeviceCryptoDb();
    await db.delete(DEVICE_KEY_STORE, storeKeyForNamespace(norm));
    return true;
  } catch {
    return false;
  }
}

/**
 * Marks whether the current browser tab/session is running in shared-device mode
 * (e.g. school lab PC or internet cafe) so logout clears all local drafts and keys.
 */
export function markSharedDeviceSession(enabled: boolean): void {
  memorySharedDeviceFlag = enabled;
  if (typeof window === 'undefined') return;
  try {
    if (enabled) {
      window.sessionStorage.setItem(SHARED_DEVICE_SESSION_KEY, '1');
    } else {
      window.sessionStorage.removeItem(SHARED_DEVICE_SESSION_KEY);
    }
  } catch {
    // Fallback to in-memory flag when sessionStorage is blocked
  }
}

/**
 * Returns true if the active session was opened in shared-device mode.
 */
export function isSharedDeviceSession(): boolean {
  if (memorySharedDeviceFlag) return true;
  if (typeof window === 'undefined') return false;
  try {
    return window.sessionStorage.getItem(SHARED_DEVICE_SESSION_KEY) === '1';
  } catch {
    return memorySharedDeviceFlag;
  }
}

/**
 * Suggests a concise, human-readable label for the current browser/OS
 * (e.g. "Chrome trên Windows") for display in Trusted Devices and Active Sessions.
 */
export function getFriendlyDeviceLabel(): string {
  if (typeof navigator === 'undefined') return 'Trình duyệt web';
  const ua = navigator.userAgent || '';

  let browser = 'Trình duyệt web';
  if (/Edg\//i.test(ua)) browser = 'Microsoft Edge';
  else if (/OPR\/|Opera/i.test(ua)) browser = 'Opera';
  else if (/CocCoc/i.test(ua)) browser = 'Cốc Cốc';
  else if (/Firefox\//i.test(ua)) browser = 'Firefox';
  else if (/Chrome\//i.test(ua) && !/Edg\//i.test(ua)) browser = 'Chrome';
  else if (/Safari\//i.test(ua) && !/Chrome\//i.test(ua)) browser = 'Safari';

  let os = '';
  if (/iPhone/i.test(ua)) os = 'iPhone';
  else if (/iPad/i.test(ua)) os = 'iPad';
  else if (/Android/i.test(ua)) os = 'Android';
  else if (/Windows NT/i.test(ua)) os = 'Windows';
  else if (/Mac OS X|Macintosh/i.test(ua)) os = 'macOS';
  else if (/CrOS/i.test(ua)) os = 'ChromeOS';
  else if (/Linux/i.test(ua)) os = 'Linux';

  return os ? `${browser} trên ${os}` : browser;
}

async function indexedDbExists(dbName: string): Promise<boolean | null> {
  if (typeof indexedDB === 'undefined') return false;
  const idbFactory = indexedDB as IDBFactory & {
    databases?: () => Promise<Array<{ name?: string }>>;
  };
  if (typeof idbFactory.databases !== 'function') return null;
  try {
    const list = await idbFactory.databases();
    return list.some((info) => info.name === dbName);
  } catch {
    return null;
  }
}

async function clearAndDeleteIndexedDb(
  dbName: string,
  knownStores: readonly string[],
  timeoutMs = 2000,
): Promise<boolean> {
  if (typeof indexedDB === 'undefined') return false;

  const exists = await indexedDbExists(dbName);
  if (exists === false) {
    return false;
  }

  // Step 1: Best-effort immediate clear of known stores so data is wiped even if deleteDB is blocked by another tab.
  try {
    const db = await openDB(dbName);
    try {
      for (const storeName of knownStores) {
        if (db.objectStoreNames.contains(storeName)) {
          await db.clear(storeName).catch(() => {});
        }
      }
    } finally {
      db.close();
    }
  } catch {
    // Database may not exist yet or IndexedDB may be blocked
  }

  // Step 2: Best-effort database removal bounded by timeout so logout never hangs.
  try {
    await Promise.race([
      deleteDB(dbName, {
        blocked() {
          // Another tab holds an open handle; stores were already cleared above.
        },
      }),
      new Promise<void>((resolve) => {
        window.setTimeout(resolve, timeoutMs);
      }),
    ]);
    return true;
  } catch {
    return false;
  }
}

/**
 * Cleans all local exam drafts, temporary session data, and (unless preserved)
 * stored device keys after logging out on a shared computer.
 * Never throws so logout flow always finishes cleanly.
 */
export async function clearSharedDeviceLocalState(options?: {
  preserveDeviceKey?: boolean;
}): Promise<ClearSharedDeviceResult> {
  const result: ClearSharedDeviceResult = {
    clearedDatabases: [],
    clearedLocalStorageKeys: 0,
    clearedSessionStorage: false,
    errors: [],
  };

  memorySharedDeviceFlag = false;

  if (typeof window === 'undefined') {
    return result;
  }

  // 1. Clear sessionStorage (audio play counters, shared-device flag, ephemeral state)
  try {
    window.sessionStorage.clear();
    result.clearedSessionStorage = true;
  } catch (err) {
    result.errors.push(
      err instanceof Error ? `sessionStorage: ${err.message}` : 'Không xóa được sessionStorage.',
    );
  }

  // 2. Clear localStorage except non-personal theme preference
  try {
    const keysToRemove: string[] = [];
    for (let i = 0; i < window.localStorage.length; i++) {
      const key = window.localStorage.key(i);
      if (key && !SHARED_DEVICE_PRESERVED_LOCAL_KEYS.has(key)) {
        keysToRemove.push(key);
      }
    }
    for (const key of keysToRemove) {
      window.localStorage.removeItem(key);
      result.clearedLocalStorageKeys++;
    }
  } catch (err) {
    result.errors.push(
      err instanceof Error ? `localStorage: ${err.message}` : 'Không xóa được localStorage.',
    );
  }

  // 3. Clear exam draft IndexedDB databases and (by default) the device identity key database
  const dbsToClear: Array<{ name: string; stores: readonly string[] }> = [
    ...KNOWN_DRAFT_DATABASES,
  ];
  if (!options?.preserveDeviceKey) {
    await closeDeviceCryptoDb();
    dbsToClear.push({ name: DEVICE_CRYPTO_DB_NAME, stores: [DEVICE_KEY_STORE] });
  }

  await Promise.all(
    dbsToClear.map(async (target) => {
      const ok = await clearAndDeleteIndexedDb(target.name, target.stores);
      if (ok) {
        result.clearedDatabases.push(target.name);
      }
    }),
  );

  return result;
}
