import {
  collection,
  deleteDoc,
  deleteField,
  doc,
  limit,
  onSnapshot,
  orderBy,
  query,
  runTransaction,
  serverTimestamp,
  where,
  type FieldValue,
  type Timestamp,
  type Unsubscribe
} from 'firebase/firestore';
import {
  FIREBASE_PROJECT_ID,
  FIRESTORE_REST_BASE,
  OperationType,
  auth,
  buildFirestoreErrorInfo,
  db,
  getRestAuthHeaders,
  hasAdminAccess,
  isFirestoreNetworkOrOfflineError
} from './firebase.ts';
import {
  UPDATE_CATEGORIES,
  UPDATE_CONSTRAINTS,
  UPDATES_FIRESTORE_COLLECTION,
  type DzUpdateInput,
  type DzUpdateRecord,
  type UpdateCategory,
  type UpdateSource,
  type UpdateStatus
} from '../types/updates.ts';

const VALID_CATEGORIES = new Set<string>(UPDATE_CATEGORIES);
const VALID_STATUSES = new Set<UpdateStatus>(['draft', 'published', 'archived']);
const MAX_ID_ATTEMPTS = 3;
const PUBLIC_UPDATES_LIMIT = 50;

let cachedAdminUpdates: DzUpdateRecord[] | null = null;
let cachedPublishedUpdates: DzUpdateRecord[] | null = null;

/**
 * Menghasilkan ID unik yang valid untuk document ID Firestore `dz_updates`.
 */
export function generateUpdateId(source: UpdateSource = 'admin'): string {
  const prefix = source === 'ai_studio' ? 'upd_ai' : 'upd_adm';
  const stamp = Date.now().toString(36);
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    const shortRand = crypto.randomUUID().replace(/-/g, '').slice(0, 12);
    return `${prefix}_${stamp}_${shortRand}`;
  }
  const fallbackRand = `${Math.random().toString(36).slice(2, 10)}${Math.random().toString(36).slice(2, 6)}`;
  return `${prefix}_${stamp}_${fallbackRand}`;
}

export function normalizeChangesInput(raw: string): string[] {
  return raw
    .split(/\r?\n/)
    .map((line) => line.replace(/^[\s•\-*]+/, '').trim())
    .filter(Boolean)
    .slice(0, UPDATE_CONSTRAINTS.maxChangesCount)
    .map((line) => line.slice(0, UPDATE_CONSTRAINTS.changeItemMaxLength));
}

export function formatUpdateDateId(isoDate: string): string {
  if (!isoDate) return '-';
  const parts = isoDate.split('-').map(Number);
  if (parts.length !== 3 || parts.some((n) => Number.isNaN(n))) {
    return isoDate;
  }
  const [year, month, day] = parts;
  try {
    return new Intl.DateTimeFormat('id-ID', {
      day: '2-digit',
      month: 'short',
      year: 'numeric'
    }).format(new Date(year, month - 1, day));
  } catch {
    return isoDate;
  }
}

export function getTodayIsoDate(): string {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function isValidUpdateId(id: string): boolean {
  return (
    typeof id === 'string' &&
    id.length >= 1 &&
    id.length <= UPDATE_CONSTRAINTS.idMaxLength &&
    UPDATE_CONSTRAINTS.idPattern.test(id)
  );
}

function stripControlChars(value: string): string {
  return value.replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, '');
}

function sanitizeVersion(raw?: string): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const cleaned = stripControlChars(raw).trim().slice(0, UPDATE_CONSTRAINTS.versionMaxLength);
  return cleaned.length > 0 ? cleaned : undefined;
}

function sanitizeChanges(raw: string[]): string[] {
  return raw
    .map((item) => stripControlChars(String(item || '')).trim())
    .filter((item) => item.length > 0)
    .slice(0, UPDATE_CONSTRAINTS.maxChangesCount)
    .map((item) => item.slice(0, UPDATE_CONSTRAINTS.changeItemMaxLength));
}

function validateRequiredFields(input: {
  title: string;
  version?: string;
  category: UpdateCategory;
  description: string;
  date: string;
  changes: string[];
  status: UpdateStatus;
}) {
  const title = stripControlChars(input.title).trim();
  if (!title) {
    throw new Error('Judul pembaruan wajib diisi.');
  }
  if (title.length > UPDATE_CONSTRAINTS.titleMaxLength) {
    throw new Error(`Judul maksimal ${UPDATE_CONSTRAINTS.titleMaxLength} karakter.`);
  }

  const version = sanitizeVersion(input.version);

  if (!VALID_CATEGORIES.has(input.category)) {
    throw new Error('Kategori pembaruan tidak valid.');
  }

  const description = stripControlChars(input.description).trim();
  if (!description) {
    throw new Error('Deskripsi pembaruan wajib diisi.');
  }
  if (description.length > UPDATE_CONSTRAINTS.descriptionMaxLength) {
    throw new Error(`Deskripsi maksimal ${UPDATE_CONSTRAINTS.descriptionMaxLength} karakter.`);
  }

  const date = String(input.date || '').trim();
  if (!UPDATE_CONSTRAINTS.datePattern.test(date)) {
    throw new Error('Format tanggal harus YYYY-MM-DD.');
  }

  if (input.changes.length > UPDATE_CONSTRAINTS.maxChangesCount) {
    throw new Error(`Maksimal ${UPDATE_CONSTRAINTS.maxChangesCount} poin ringkasan perubahan.`);
  }
  const changes = sanitizeChanges(input.changes);

  if (!VALID_STATUSES.has(input.status)) {
    throw new Error('Status pembaruan tidak valid.');
  }

  return {
    title,
    version,
    category: input.category,
    description,
    date,
    changes,
    status: input.status
  };
}

function requireAdminUid(): string {
  if (!hasAdminAccess()) {
    throw new Error('Akses ditolak: hanya administrator yang dapat mengelola pembaruan.');
  }
  const uid = auth?.currentUser?.uid;
  if (!uid) {
    throw new Error(
      'Silakan klik "Verifikasi Google Admin" terlebih dahulu untuk mengelola data di Firebase.'
    );
  }
  return uid;
}

function formatFirestoreFailure(
  error: unknown,
  operationType: OperationType,
  path: string
): Error {
  const errInfo = buildFirestoreErrorInfo(error, operationType, path);
  console.error('Firestore Updates Error:', JSON.stringify(errInfo));

  const raw = errInfo.error;
  if (/permission[-_ ]denied|missing or insufficient permissions|HTTP 403/i.test(raw)) {
    if (!auth?.currentUser) {
      return new Error(
        'Izin Firebase ditolak. Silakan klik "Verifikasi Google Admin" terlebih dahulu dan pastikan Firestore Rules sudah diterapkan.'
      );
    }
    return new Error(
      'Izin Firebase ditolak untuk akun ini. Pastikan email Google Admin terdaftar & terverifikasi pada firestore.rules proyek viewing-and-download.'
    );
  }
  if (/HTTP 401|unauthenticated/i.test(raw)) {
    return new Error('Sesi Google Admin tidak aktif. Silakan klik "Verifikasi Google Admin" ulang.');
  }
  if (/already exists|HTTP 409/i.test(raw)) {
    return new Error('ID pembaruan bentrok dengan dokumen lain. Silakan coba simpan kembali.');
  }
  return error instanceof Error ? error : new Error(raw || 'Terjadi kesalahan saat mengakses Firebase.');
}

function toMillis(value: unknown, fallbackMs: number): number {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (value && typeof (value as Timestamp).toMillis === 'function') {
    return (value as Timestamp).toMillis();
  }
  if (typeof value === 'string') {
    const parsed = Date.parse(value);
    if (!Number.isNaN(parsed)) return parsed;
  }
  return fallbackMs;
}

function mapSdkDoc(docId: string, data: Record<string, unknown>): DzUpdateRecord {
  const now = Date.now();
  const rawCategory = String(data.category || 'Peningkatan');
  const category = (VALID_CATEGORIES.has(rawCategory) ? rawCategory : 'Peningkatan') as UpdateCategory;
  const rawStatus = String(data.status || 'draft') as UpdateStatus;
  const status: UpdateStatus = VALID_STATUSES.has(rawStatus) ? rawStatus : 'draft';
  const source: UpdateSource = data.source === 'ai_studio' ? 'ai_studio' : 'admin';
  const version = sanitizeVersion(typeof data.version === 'string' ? data.version : undefined);
  const changes = Array.isArray(data.changes)
    ? sanitizeChanges(data.changes.map((c) => String(c || '')))
    : [];

  return {
    id: typeof data.id === 'string' && isValidUpdateId(data.id) ? data.id : docId,
    title: String(data.title || '').trim(),
    version,
    category,
    description: String(data.description || '').trim(),
    date: typeof data.date === 'string' ? data.date : getTodayIsoDate(),
    changes,
    status,
    source,
    updatedBy: typeof data.updatedBy === 'string' ? data.updatedBy : undefined,
    createdAt: toMillis(data.createdAt, now),
    updatedAt: toMillis(data.updatedAt, now),
    publishedAt: data.publishedAt == null ? null : toMillis(data.publishedAt, now),
    archivedAt: data.archivedAt == null ? null : toMillis(data.archivedAt, now)
  };
}

function decodeRestTimestamp(field: any): number | null {
  if (!field || field.nullValue !== undefined) return null;
  if (typeof field.timestampValue === 'string') {
    const parsed = Date.parse(field.timestampValue);
    return Number.isNaN(parsed) ? null : parsed;
  }
  return null;
}

function mapRestDoc(docData: any): DzUpdateRecord | null {
  if (!docData || typeof docData.name !== 'string') return null;
  const docId = docData.name.split('/').pop() || '';
  if (!isValidUpdateId(docId)) return null;

  const f = docData.fields || {};
  const now = Date.now();
  const rawCategory = String(f.category?.stringValue || 'Peningkatan');
  const category = (VALID_CATEGORIES.has(rawCategory) ? rawCategory : 'Peningkatan') as UpdateCategory;
  const rawStatus = String(f.status?.stringValue || 'draft') as UpdateStatus;
  const status: UpdateStatus = VALID_STATUSES.has(rawStatus) ? rawStatus : 'draft';
  const source: UpdateSource = f.source?.stringValue === 'ai_studio' ? 'ai_studio' : 'admin';
  const version = sanitizeVersion(f.version?.stringValue);
  const rawChanges: any[] = Array.isArray(f.changes?.arrayValue?.values)
    ? f.changes.arrayValue.values
    : [];
  const changes = sanitizeChanges(rawChanges.map((v) => String(v?.stringValue || '')));
  const fallbackCreated = docData.createTime ? Date.parse(docData.createTime) || now : now;
  const fallbackUpdated = docData.updateTime ? Date.parse(docData.updateTime) || now : now;

  return {
    id: typeof f.id?.stringValue === 'string' && isValidUpdateId(f.id.stringValue)
      ? f.id.stringValue
      : docId,
    title: String(f.title?.stringValue || '').trim(),
    version,
    category,
    description: String(f.description?.stringValue || '').trim(),
    date: typeof f.date?.stringValue === 'string' ? f.date.stringValue : getTodayIsoDate(),
    changes,
    status,
    source,
    updatedBy: typeof f.updatedBy?.stringValue === 'string' ? f.updatedBy.stringValue : undefined,
    createdAt: decodeRestTimestamp(f.createdAt) ?? fallbackCreated,
    updatedAt: decodeRestTimestamp(f.updatedAt) ?? fallbackUpdated,
    publishedAt: decodeRestTimestamp(f.publishedAt),
    archivedAt: decodeRestTimestamp(f.archivedAt)
  };
}

function encodeChangesRest(changes: string[]) {
  return {
    arrayValue: {
      values: changes.map((line) => ({ stringValue: line }))
    }
  };
}

function sortPublishedNewestFirst(list: DzUpdateRecord[]): DzUpdateRecord[] {
  return [...list]
    .filter((item) => item.status === 'published')
    .sort(
      (a, b) =>
        b.date.localeCompare(a.date) ||
        (b.publishedAt ?? b.updatedAt) - (a.publishedAt ?? a.updatedAt)
    );
}

function updateCacheFromList(list: DzUpdateRecord[]) {
  cachedAdminUpdates = list;
  cachedPublishedUpdates = sortPublishedNewestFirst(list);
}

function upsertCacheItem(item: DzUpdateRecord) {
  if (!cachedAdminUpdates) {
    cachedAdminUpdates = [item];
  } else {
    const idx = cachedAdminUpdates.findIndex((x) => x.id === item.id);
    if (idx === -1) {
      cachedAdminUpdates = [item, ...cachedAdminUpdates];
    } else {
      cachedAdminUpdates = cachedAdminUpdates.map((x) => (x.id === item.id ? item : x));
    }
  }
  if (cachedPublishedUpdates !== null) {
    if (item.status === 'published') {
      const next = [item, ...cachedPublishedUpdates.filter((x) => x.id !== item.id)];
      cachedPublishedUpdates = sortPublishedNewestFirst(next);
    } else {
      cachedPublishedUpdates = cachedPublishedUpdates.filter((x) => x.id !== item.id);
    }
  }
}

function removeCacheItem(id: string) {
  if (cachedAdminUpdates) {
    cachedAdminUpdates = cachedAdminUpdates.filter((x) => x.id !== id);
  }
  if (cachedPublishedUpdates) {
    cachedPublishedUpdates = cachedPublishedUpdates.filter((x) => x.id !== id);
  }
}

async function fetchPublishedUpdatesRest(): Promise<DzUpdateRecord[]> {
  const headers = await getRestAuthHeaders({ 'Content-Type': 'application/json' });
  const res = await fetch(`${FIRESTORE_REST_BASE}:runQuery`, {
    method: 'POST',
    headers,
    cache: 'no-store',
    body: JSON.stringify({
      structuredQuery: {
        from: [{ collectionId: UPDATES_FIRESTORE_COLLECTION }],
        where: {
          fieldFilter: {
            field: { fieldPath: 'status' },
            op: 'EQUAL',
            value: { stringValue: 'published' }
          }
        },
        limit: PUBLIC_UPDATES_LIMIT
      }
    })
  });
  if (!res.ok) {
    const body = await res.text().catch(() => '');
    throw new Error(body ? `HTTP ${res.status}: ${body.slice(0, 140)}` : `HTTP ${res.status}`);
  }
  const rows = (await res.json()) as Array<{ document?: any }>;
  if (!Array.isArray(rows)) return [];
  const list: DzUpdateRecord[] = [];
  for (const row of rows) {
    const mapped = mapRestDoc(row?.document);
    if (mapped && mapped.status === 'published') list.push(mapped);
  }
  return sortPublishedNewestFirst(list);
}

async function fetchAdminUpdatesRest(): Promise<DzUpdateRecord[]> {
  const headers = await getRestAuthHeaders({ 'Content-Type': 'application/json' });
  const res = await fetch(`${FIRESTORE_REST_BASE}:runQuery`, {
    method: 'POST',
    headers,
    cache: 'no-store',
    body: JSON.stringify({
      structuredQuery: {
        from: [{ collectionId: UPDATES_FIRESTORE_COLLECTION }],
        orderBy: [{ field: { fieldPath: 'date' }, direction: 'DESCENDING' }],
        limit: UPDATE_CONSTRAINTS.maxListLimit
      }
    })
  });
  if (!res.ok) {
    const body = await res.text().catch(() => '');
    throw new Error(body ? `HTTP ${res.status}: ${body.slice(0, 140)}` : `HTTP ${res.status}`);
  }
  const rows = (await res.json()) as Array<{ document?: any }>;
  if (!Array.isArray(rows)) return [];
  const list: DzUpdateRecord[] = [];
  for (const row of rows) {
    const mapped = mapRestDoc(row?.document);
    if (mapped) list.push(mapped);
  }
  return list;
}

async function createUpdateRest(
  id: string,
  validated: ReturnType<typeof validateRequiredFields>,
  source: UpdateSource,
  uid: string
): Promise<DzUpdateRecord> {
  const docName = `projects/${FIREBASE_PROJECT_ID}/databases/(default)/documents/${UPDATES_FIRESTORE_COLLECTION}/${id}`;
  const headers = await getRestAuthHeaders({ 'Content-Type': 'application/json' });
  const fields: Record<string, any> = {
    id: { stringValue: id },
    title: { stringValue: validated.title },
    category: { stringValue: validated.category },
    description: { stringValue: validated.description },
    date: { stringValue: validated.date },
    changes: encodeChangesRest(validated.changes),
    status: { stringValue: validated.status },
    source: { stringValue: source },
    updatedBy: { stringValue: uid },
    publishedAt: { nullValue: null },
    archivedAt: { nullValue: null }
  };
  if (validated.version) {
    fields.version = { stringValue: validated.version };
  }

  const updateTransforms: Array<{ fieldPath: string; setToServerValue: 'REQUEST_TIME' }> = [
    { fieldPath: 'createdAt', setToServerValue: 'REQUEST_TIME' },
    { fieldPath: 'updatedAt', setToServerValue: 'REQUEST_TIME' }
  ];
  if (validated.status === 'published') {
    delete fields.publishedAt;
    updateTransforms.push({ fieldPath: 'publishedAt', setToServerValue: 'REQUEST_TIME' });
  }
  if (validated.status === 'archived') {
    delete fields.archivedAt;
    updateTransforms.push({ fieldPath: 'archivedAt', setToServerValue: 'REQUEST_TIME' });
  }

  const res = await fetch(`${FIRESTORE_REST_BASE}:commit`, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      writes: [
        {
          update: {
            name: docName,
            fields
          },
          updateTransforms,
          currentDocument: { exists: false }
        }
      ]
    })
  });

  if (!res.ok) {
    const body = await res.text().catch(() => '');
    throw new Error(body ? `HTTP ${res.status}: ${body.slice(0, 140)}` : `HTTP ${res.status}`);
  }

  const now = Date.now();
  return {
    id,
    title: validated.title,
    version: validated.version,
    category: validated.category,
    description: validated.description,
    date: validated.date,
    changes: validated.changes,
    status: validated.status,
    source,
    updatedBy: uid,
    createdAt: now,
    updatedAt: now,
    publishedAt: validated.status === 'published' ? now : null,
    archivedAt: validated.status === 'archived' ? now : null
  };
}

async function fetchSingleUpdateRest(id: string): Promise<DzUpdateRecord> {
  const headers = await getRestAuthHeaders();
  const res = await fetch(
    `${FIRESTORE_REST_BASE}/${UPDATES_FIRESTORE_COLLECTION}/${encodeURIComponent(id)}`,
    { cache: 'no-store', headers }
  );
  if (res.status === 404) {
    throw new Error('Dokumen pembaruan tidak ditemukan di Firebase.');
  }
  if (!res.ok) {
    const body = await res.text().catch(() => '');
    throw new Error(body ? `HTTP ${res.status}: ${body.slice(0, 140)}` : `HTTP ${res.status}`);
  }
  const docJson = await res.json();
  const mapped = mapRestDoc(docJson);
  if (!mapped) {
    throw new Error('Data dokumen pembaruan di Firebase tidak valid.');
  }
  return mapped;
}

async function updateUpdateRest(
  id: string,
  input: Partial<DzUpdateInput>,
  uid: string
): Promise<DzUpdateRecord> {
  const current = await fetchSingleUpdateRest(id);
  const validated = validateRequiredFields({
    title: input.title !== undefined ? input.title : current.title,
    version: input.version !== undefined ? input.version : current.version,
    category: input.category ?? current.category,
    description: input.description !== undefined ? input.description : current.description,
    date: input.date ?? current.date,
    changes: input.changes !== undefined ? input.changes : current.changes,
    status: input.status ?? current.status
  });

  const docName = `projects/${FIREBASE_PROJECT_ID}/databases/(default)/documents/${UPDATES_FIRESTORE_COLLECTION}/${id}`;
  const headers = await getRestAuthHeaders({ 'Content-Type': 'application/json' });
  const fields: Record<string, any> = {
    title: { stringValue: validated.title },
    category: { stringValue: validated.category },
    description: { stringValue: validated.description },
    date: { stringValue: validated.date },
    changes: encodeChangesRest(validated.changes),
    status: { stringValue: validated.status },
    updatedBy: { stringValue: uid }
  };
  const fieldPaths = ['title', 'version', 'category', 'description', 'date', 'changes', 'status', 'updatedBy'];
  if (validated.version) {
    fields.version = { stringValue: validated.version };
  }

  const updateTransforms: Array<{ fieldPath: string; setToServerValue: 'REQUEST_TIME' }> = [
    { fieldPath: 'updatedAt', setToServerValue: 'REQUEST_TIME' }
  ];

  const now = Date.now();
  let nextPublishedAt = current.publishedAt;
  let nextArchivedAt = current.archivedAt;

  if (validated.status === 'published' && current.publishedAt == null) {
    updateTransforms.push({ fieldPath: 'publishedAt', setToServerValue: 'REQUEST_TIME' });
    nextPublishedAt = now;
  }

  if (validated.status === 'archived') {
    if (current.archivedAt == null) {
      updateTransforms.push({ fieldPath: 'archivedAt', setToServerValue: 'REQUEST_TIME' });
      nextArchivedAt = now;
    }
  } else if (current.archivedAt != null) {
    fields.archivedAt = { nullValue: null };
    fieldPaths.push('archivedAt');
    nextArchivedAt = null;
  }

  const res = await fetch(`${FIRESTORE_REST_BASE}:commit`, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      writes: [
        {
          update: {
            name: docName,
            fields
          },
          updateMask: { fieldPaths },
          updateTransforms,
          currentDocument: { exists: true }
        }
      ]
    })
  });

  if (!res.ok) {
    const body = await res.text().catch(() => '');
    throw new Error(body ? `HTTP ${res.status}: ${body.slice(0, 140)}` : `HTTP ${res.status}`);
  }

  return {
    ...current,
    title: validated.title,
    version: validated.version,
    category: validated.category,
    description: validated.description,
    date: validated.date,
    changes: validated.changes,
    status: validated.status,
    updatedBy: uid,
    updatedAt: now,
    publishedAt: nextPublishedAt,
    archivedAt: nextArchivedAt
  };
}

/**
 * Berlangganan publik hanya untuk pengumuman berstatus `published` pada koleksi `dz_updates`,
 * diurutkan dari yang terbaru. Menggunakan filter `where('status', '==', 'published')` tanpa
 * composite index agar kompatibel langsung dengan Firestore Rules publik maupun admin.
 */
export function subscribePublishedUpdates(
  onUpdate: (items: DzUpdateRecord[]) => void,
  onError?: (message: string) => void
): Unsubscribe {
  if (cachedPublishedUpdates !== null) {
    onUpdate(cachedPublishedUpdates);
  }

  let disposed = false;
  let pollTimer: ReturnType<typeof setInterval> | null = null;
  let sdkFallbackTimer: ReturnType<typeof setTimeout> | null = null;
  let unsubSdk: Unsubscribe | null = null;

  const stopRestPolling = () => {
    if (pollTimer) {
      clearInterval(pollTimer);
      pollTimer = null;
    }
  };

  const formatPublicReadError = (err: unknown): string => {
    const errInfo = buildFirestoreErrorInfo(err, OperationType.LIST, UPDATES_FIRESTORE_COLLECTION);
    console.error('Firestore Published Updates Error:', JSON.stringify(errInfo));
    const raw = errInfo.error;
    if (/permission[-_ ]denied|missing or insufficient permissions|HTTP 403/i.test(raw)) {
      return 'Pengumuman belum dapat dimuat karena izin baca Firestore (Rules) belum diperbarui.';
    }
    return 'Gagal memuat pengumuman terbaru dari server. Coba lagi beberapa saat.';
  };

  const startRestPolling = () => {
    if (disposed || pollTimer) return;
    const load = async () => {
      try {
        const list = await fetchPublishedUpdatesRest();
        if (!disposed) {
          cachedPublishedUpdates = list;
          onUpdate(list);
        }
      } catch (err) {
        if (!disposed && onError) {
          onError(formatPublicReadError(err));
        }
      }
    };
    void load();
    pollTimer = setInterval(() => {
      void load();
    }, 30000);
  };

  if (db) {
    sdkFallbackTimer = setTimeout(() => {
      if (!disposed) startRestPolling();
    }, 6000);

    const q = query(
      collection(db, UPDATES_FIRESTORE_COLLECTION),
      where('status', '==', 'published'),
      limit(PUBLIC_UPDATES_LIMIT)
    );

    unsubSdk = onSnapshot(
      q,
      (snapshot) => {
        if (disposed) return;
        if (sdkFallbackTimer) {
          clearTimeout(sdkFallbackTimer);
          sdkFallbackTimer = null;
        }
        stopRestPolling();

        const mapped = snapshot.docs.map((docSnap) =>
          mapSdkDoc(docSnap.id, docSnap.data() as Record<string, unknown>)
        );
        const sorted = sortPublishedNewestFirst(mapped);
        cachedPublishedUpdates = sorted;
        onUpdate(sorted);
      },
      (err) => {
        if (sdkFallbackTimer) {
          clearTimeout(sdkFallbackTimer);
          sdkFallbackTimer = null;
        }
        if (isFirestoreNetworkOrOfflineError(err)) {
          startRestPolling();
          return;
        }
        if (!disposed && onError) {
          onError(formatPublicReadError(err));
        }
      }
    );
  } else {
    startRestPolling();
  }

  return () => {
    disposed = true;
    if (sdkFallbackTimer) clearTimeout(sdkFallbackTimer);
    if (unsubSdk) unsubSdk();
    stopRestPolling();
  };
}

/**
 * Berlangganan daftar seluruh pembaruan (`draft`, `published`, `archived`) untuk panel admin.
 * Membutuhkan sesi Google Admin terverifikasi sesuai aturan `firestore.rules`.
 */
export function subscribeAdminUpdates(
  onUpdate: (items: DzUpdateRecord[]) => void,
  onError?: (message: string) => void
): Unsubscribe {
  if (!hasAdminAccess()) {
    onError?.('Akses ditolak: hanya administrator yang dapat melihat manajemen pembaruan.');
    return () => {};
  }

  if (!auth?.currentUser) {
    onUpdate([]);
    return () => {};
  }

  if (cachedAdminUpdates !== null) {
    onUpdate(cachedAdminUpdates);
  }

  let disposed = false;
  let pollTimer: ReturnType<typeof setInterval> | null = null;
  let sdkFallbackTimer: ReturnType<typeof setTimeout> | null = null;
  let unsubSdk: Unsubscribe | null = null;

  const stopRestPolling = () => {
    if (pollTimer) {
      clearInterval(pollTimer);
      pollTimer = null;
    }
  };

  const startRestPolling = () => {
    if (disposed || pollTimer) return;
    const load = async () => {
      try {
        const list = await fetchAdminUpdatesRest();
        if (!disposed) {
          updateCacheFromList(list);
          onUpdate(list);
        }
      } catch (err) {
        if (!disposed && onError) {
          onError(formatFirestoreFailure(err, OperationType.LIST, UPDATES_FIRESTORE_COLLECTION).message);
        }
      }
    };
    void load();
    pollTimer = setInterval(() => {
      void load();
    }, 15000);
  };

  if (db) {
    sdkFallbackTimer = setTimeout(() => {
      if (!disposed) startRestPolling();
    }, 6000);

    const q = query(
      collection(db, UPDATES_FIRESTORE_COLLECTION),
      orderBy('date', 'desc'),
      limit(UPDATE_CONSTRAINTS.maxListLimit)
    );

    unsubSdk = onSnapshot(
      q,
      (snapshot) => {
        if (disposed) return;
        if (sdkFallbackTimer) {
          clearTimeout(sdkFallbackTimer);
          sdkFallbackTimer = null;
        }
        stopRestPolling();

        const list = snapshot.docs.map((docSnap) =>
          mapSdkDoc(docSnap.id, docSnap.data() as Record<string, unknown>)
        );
        updateCacheFromList(list);
        onUpdate(list);
      },
      (err) => {
        if (sdkFallbackTimer) {
          clearTimeout(sdkFallbackTimer);
          sdkFallbackTimer = null;
        }
        if (isFirestoreNetworkOrOfflineError(err)) {
          startRestPolling();
          return;
        }
        const formatted = formatFirestoreFailure(err, OperationType.LIST, UPDATES_FIRESTORE_COLLECTION);
        if (!disposed) {
          onError?.(formatted.message);
        }
      }
    );
  } else {
    startRestPolling();
  }

  return () => {
    disposed = true;
    if (sdkFallbackTimer) clearTimeout(sdkFallbackTimer);
    if (unsubSdk) unsubSdk();
    stopRestPolling();
  };
}

/**
 * Menambahkan dokumen pembaruan baru ke Firestore `dz_updates` dengan ID unik
 * dan jaminan tidak menimpa dokumen lain (`snap.exists()` / `currentDocument: { exists: false }`).
 * Draft dari sumber `ai_studio` selalu dipaksa berstatus `draft`.
 */
export async function createUpdateInFirestore(input: DzUpdateInput): Promise<DzUpdateRecord> {
  const uid = requireAdminUid();
  const source: UpdateSource = input.source === 'ai_studio' ? 'ai_studio' : 'admin';
  const requestedStatus: UpdateStatus =
    source === 'ai_studio' ? 'draft' : (input.status ?? 'draft');

  const validated = validateRequiredFields({
    title: input.title,
    version: input.version,
    category: input.category,
    description: input.description,
    date: input.date || getTodayIsoDate(),
    changes: input.changes,
    status: requestedStatus
  });

  for (let attempt = 0; attempt < MAX_ID_ATTEMPTS; attempt++) {
    const id = generateUpdateId(source);
    const docPath = `${UPDATES_FIRESTORE_COLLECTION}/${id}`;

    if (db) {
      try {
        const docRef = doc(db, UPDATES_FIRESTORE_COLLECTION, id);
        await runTransaction(db, async (tx) => {
          const existingSnap = await tx.get(docRef);
          if (existingSnap.exists()) {
            throw new Error('ID_COLLISION');
          }

          const payload: Record<string, string | string[] | FieldValue | null> = {
            id,
            title: validated.title,
            category: validated.category,
            description: validated.description,
            date: validated.date,
            changes: validated.changes,
            status: validated.status,
            source,
            updatedBy: uid,
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
            publishedAt: validated.status === 'published' ? serverTimestamp() : null,
            archivedAt: validated.status === 'archived' ? serverTimestamp() : null
          };
          if (validated.version) {
            payload.version = validated.version;
          }

          tx.set(docRef, payload);
        });

        const now = Date.now();
        const created: DzUpdateRecord = {
          id,
          title: validated.title,
          version: validated.version,
          category: validated.category,
          description: validated.description,
          date: validated.date,
          changes: validated.changes,
          status: validated.status,
          source,
          updatedBy: uid,
          createdAt: now,
          updatedAt: now,
          publishedAt: validated.status === 'published' ? now : null,
          archivedAt: validated.status === 'archived' ? now : null
        };
        upsertCacheItem(created);
        return created;
      } catch (err) {
        if (err instanceof Error && err.message === 'ID_COLLISION') {
          continue;
        }
        if (isFirestoreNetworkOrOfflineError(err)) {
          try {
            const created = await createUpdateRest(id, validated, source, uid);
            upsertCacheItem(created);
            return created;
          } catch (restErr) {
            throw formatFirestoreFailure(restErr, OperationType.CREATE, docPath);
          }
        }
        throw formatFirestoreFailure(err, OperationType.CREATE, docPath);
      }
    } else {
      try {
        const created = await createUpdateRest(id, validated, source, uid);
        upsertCacheItem(created);
        return created;
      } catch (restErr) {
        const message = restErr instanceof Error ? restErr.message : String(restErr);
        if (/HTTP 409|already exists/i.test(message) && attempt < MAX_ID_ATTEMPTS - 1) {
          continue;
        }
        throw formatFirestoreFailure(restErr, OperationType.CREATE, docPath);
      }
    }
  }

  throw new Error('Gagal membuat ID pembaruan unik. Silakan coba lagi.');
}

/**
 * Memperbarui dokumen pembaruan yang sudah ada tanpa mengubah `id`, `source`, atau `createdAt`.
 */
export async function updateUpdateInFirestore(
  id: string,
  input: Partial<DzUpdateInput>
): Promise<DzUpdateRecord> {
  const uid = requireAdminUid();
  if (!isValidUpdateId(id)) {
    throw new Error('ID pembaruan tidak valid.');
  }

  const docPath = `${UPDATES_FIRESTORE_COLLECTION}/${id}`;

  if (db) {
    try {
      const docRef = doc(db, UPDATES_FIRESTORE_COLLECTION, id);
      const updatedRecord = await runTransaction(db, async (tx) => {
        const existingSnap = await tx.get(docRef);
        if (!existingSnap.exists()) {
          throw new Error('Dokumen pembaruan tidak ditemukan di Firebase.');
        }

        const current = mapSdkDoc(existingSnap.id, existingSnap.data() as Record<string, unknown>);
        const validated = validateRequiredFields({
          title: input.title !== undefined ? input.title : current.title,
          version: input.version !== undefined ? input.version : current.version,
          category: input.category ?? current.category,
          description: input.description !== undefined ? input.description : current.description,
          date: input.date ?? current.date,
          changes: input.changes !== undefined ? input.changes : current.changes,
          status: input.status ?? current.status
        });

        const patch: Record<string, string | string[] | FieldValue | null> = {
          title: validated.title,
          category: validated.category,
          description: validated.description,
          date: validated.date,
          changes: validated.changes,
          status: validated.status,
          updatedBy: uid,
          updatedAt: serverTimestamp()
        };

        if (validated.version) {
          patch.version = validated.version;
        } else if (current.version) {
          patch.version = deleteField();
        }

        const now = Date.now();
        let nextPublishedAt = current.publishedAt;
        let nextArchivedAt = current.archivedAt;

        if (validated.status === 'published' && current.publishedAt == null) {
          patch.publishedAt = serverTimestamp();
          nextPublishedAt = now;
        }

        if (validated.status === 'archived') {
          if (current.archivedAt == null) {
            patch.archivedAt = serverTimestamp();
            nextArchivedAt = now;
          }
        } else if (current.archivedAt != null) {
          patch.archivedAt = null;
          nextArchivedAt = null;
        }

        tx.update(docRef, patch);

        return {
          ...current,
          title: validated.title,
          version: validated.version,
          category: validated.category,
          description: validated.description,
          date: validated.date,
          changes: validated.changes,
          status: validated.status,
          updatedBy: uid,
          updatedAt: now,
          publishedAt: nextPublishedAt,
          archivedAt: nextArchivedAt
        } satisfies DzUpdateRecord;
      });

      upsertCacheItem(updatedRecord);
      return updatedRecord;
    } catch (err) {
      if (isFirestoreNetworkOrOfflineError(err)) {
        try {
          const updated = await updateUpdateRest(id, input, uid);
          upsertCacheItem(updated);
          return updated;
        } catch (restErr) {
          throw formatFirestoreFailure(restErr, OperationType.UPDATE, docPath);
        }
      }
      throw formatFirestoreFailure(err, OperationType.UPDATE, docPath);
    }
  }

  try {
    const updated = await updateUpdateRest(id, input, uid);
    upsertCacheItem(updated);
    return updated;
  } catch (restErr) {
    throw formatFirestoreFailure(restErr, OperationType.UPDATE, docPath);
  }
}

/**
 * Mengubah status publikasi pembaruan (`draft` / `published` / `archived`).
 */
export async function setUpdateStatusInFirestore(
  id: string,
  status: UpdateStatus
): Promise<DzUpdateRecord> {
  if (!VALID_STATUSES.has(status)) {
    throw new Error('Status pembaruan tidak valid.');
  }
  return updateUpdateInFirestore(id, { status });
}

/**
 * Menghapus dokumen pembaruan secara permanen dari Firestore `dz_updates`.
 */
export async function deleteUpdateInFirestore(id: string): Promise<void> {
  requireAdminUid();
  if (!isValidUpdateId(id)) {
    throw new Error('ID pembaruan tidak valid.');
  }

  const docPath = `${UPDATES_FIRESTORE_COLLECTION}/${id}`;

  const deleteRest = async () => {
    const headers = await getRestAuthHeaders();
    const res = await fetch(
      `${FIRESTORE_REST_BASE}/${UPDATES_FIRESTORE_COLLECTION}/${encodeURIComponent(id)}`,
      { method: 'DELETE', headers }
    );
    if (!res.ok && res.status !== 404) {
      const body = await res.text().catch(() => '');
      throw new Error(body ? `HTTP ${res.status}: ${body.slice(0, 140)}` : `HTTP ${res.status}`);
    }
  };

  if (db) {
    try {
      await deleteDoc(doc(db, UPDATES_FIRESTORE_COLLECTION, id));
    } catch (err) {
      if (isFirestoreNetworkOrOfflineError(err)) {
        try {
          await deleteRest();
        } catch (restErr) {
          throw formatFirestoreFailure(restErr, OperationType.DELETE, docPath);
        }
      } else {
        throw formatFirestoreFailure(err, OperationType.DELETE, docPath);
      }
    }
  } else {
    try {
      await deleteRest();
    } catch (restErr) {
      throw formatFirestoreFailure(restErr, OperationType.DELETE, docPath);
    }
  }

  removeCacheItem(id);
}
