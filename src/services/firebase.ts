import { initializeApp, getApps, getApp } from 'firebase/app';
import { getAnalytics, isSupported as isAnalyticsSupported } from 'firebase/analytics';
import {
  getAuth,
  GoogleAuthProvider,
  signInWithPopup,
  signInWithRedirect,
  getRedirectResult,
  signOut,
  onAuthStateChanged,
  type Auth,
  type User
} from 'firebase/auth';
import {
  getFirestore,
  initializeFirestore,
  doc,
  collection,
  getDoc,
  getDocs,
  getDocFromServer,
  runTransaction,
  setDoc,
  addDoc,
  deleteDoc,
  writeBatch,
  increment,
  onSnapshot,
  query,
  orderBy,
  limit,
  serverTimestamp,
  type Firestore,
  type Timestamp,
  type Unsubscribe
} from 'firebase/firestore';
import type { PlatformType } from '../types/index.ts';
import { sanitizePublicLogUrl } from './security.ts';

export const TARGET_WEB_DOMAIN = 'https://downloader-zero.vercel.app/';
export const FIREBASE_PROJECT_ID = 'viewing-and-download';
export const FIRESTORE_REST_BASE = `https://firestore.googleapis.com/v1/projects/${FIREBASE_PROJECT_ID}/databases/(default)/documents`;
const ADMIN_ACCESS_STORAGE_KEY = 'dz_admin_access';
const MAX_ACTIVITY_LOGS = 50;

const firebaseConfig = {
  apiKey: (typeof import.meta !== 'undefined' && import.meta.env ? import.meta.env.VITE_FIREBASE_API_KEY : '') || '',
  authDomain: 'viewing-and-download.firebaseapp.com',
  projectId: FIREBASE_PROJECT_ID,
  storageBucket: 'viewing-and-download.firebasestorage.app',
  messagingSenderId: '277373651997',
  appId: '1:277373651997:web:50df7db704fa3821ed8af4',
  measurementId: 'G-3NQEGCD6HN'
};

export const isFirebaseSdkConfigured = Boolean(firebaseConfig.apiKey && firebaseConfig.projectId);

const app = isFirebaseSdkConfigured
  ? (getApps().length > 0 ? getApp() : initializeApp(firebaseConfig))
  : null;

function createFirestoreInstance(): Firestore | null {
  if (!app) return null;
  if (typeof window === 'undefined') {
    return getFirestore(app);
  }
  try {
    return initializeFirestore(app, {
      experimentalForceLongPolling: true,
      experimentalLongPollingOptions: {
        timeoutSeconds: 15
      }
    });
  } catch {
    return getFirestore(app);
  }
}

export const db: Firestore | null = createFirestoreInstance();
export const auth: Auth | null = app ? getAuth(app) : null;

export enum OperationType {
  CREATE = 'create',
  UPDATE = 'update',
  DELETE = 'delete',
  LIST = 'list',
  GET = 'get',
  WRITE = 'write'
}

export interface FirestoreErrorInfo {
  error: string;
  operationType: OperationType;
  path: string | null;
  authInfo: {
    userId?: string | null;
    email?: string | null;
    emailVerified?: boolean | null;
    isAnonymous?: boolean | null;
    tenantId?: string | null;
    providerInfo?: {
      providerId?: string | null;
      email?: string | null;
    }[];
  };
}

export function buildFirestoreErrorInfo(
  error: unknown,
  operationType: OperationType,
  path: string | null
): FirestoreErrorInfo {
  const currentUser = auth?.currentUser;
  return {
    error: error instanceof Error ? error.message : String(error),
    authInfo: {
      userId: currentUser?.uid ?? null,
      email: currentUser?.email ?? null,
      emailVerified: currentUser?.emailVerified ?? null,
      isAnonymous: currentUser?.isAnonymous ?? null,
      tenantId: currentUser?.tenantId ?? null,
      providerInfo:
        currentUser?.providerData?.map((provider) => ({
          providerId: provider.providerId,
          email: provider.email
        })) || []
    },
    operationType,
    path
  };
}

export function handleFirestoreError(
  error: unknown,
  operationType: OperationType,
  path: string | null
): never {
  const errInfo = buildFirestoreErrorInfo(error, operationType, path);
  console.error('Firestore Error: ', JSON.stringify(errInfo));
  throw new Error(JSON.stringify(errInfo));
}

// Initialize Analytics safely in browser environments only
if (typeof window !== 'undefined' && app && firebaseConfig.measurementId) {
  isAnalyticsSupported()
    .then((supported) => {
      if (supported) {
        getAnalytics(app);
      }
    })
    .catch(() => {});
}

export function isFirestoreNetworkOrOfflineError(error: unknown): boolean {
  const code = String((error as any)?.code || '').toLowerCase();
  const msg = (error instanceof Error ? error.message : String(error || '')).toLowerCase();
  return (
    code === 'unavailable' ||
    code === 'deadline-exceeded' ||
    msg.includes('client is offline') ||
    msg.includes('could not reach cloud firestore backend') ||
    msg.includes('network') ||
    msg.includes('timeout')
  );
}

// Validate Firestore connection on boot when SDK is active and browser is online
async function testConnection() {
  if (typeof window === 'undefined' || !db) return;
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    window.addEventListener('online', () => { void testConnection(); }, { once: true });
    return;
  }
  try {
    await getDocFromServer(doc(db, 'site_stats', 'downloader_zero'));
  } catch (error) {
    if (isFirestoreNetworkOrOfflineError(error)) {
      console.warn('[Firebase] Client is offline or slow — using Firestore REST fallback.');
    }
  }
}
void testConnection();

export interface DownloadActivityRecord {
  id: string;
  platform: PlatformType | string;
  url: string;
  resolution: string;
  status: 'berhasil' | 'gagal';
  mediaType: 'video' | 'audio' | 'photos' | 'file';
  title: string;
  detail?: string;
  visitorId: string;
  createdAtMs: number;
}

export interface StatsTotalRecord {
  totalSuccess: number;
  totalFailed: number;
  totalViews: number;
  exists: boolean;
}

const VIEW_COUNTED_STORAGE_KEY = 'dz_web_view_counted_v1';
const VISITOR_ID_STORAGE_KEY = 'dz_web_visitor_id_v1';
const VIEW_COOKIE_NAME = 'dz_vw_v1';

// In-memory cache prevents temporary 0 flicker across tab switches
let cachedSiteViews: number | null = null;
let cachedStatsTotal: StatsTotalRecord | null = null;
let cachedDownloadActivities: DownloadActivityRecord[] | null = null;

export function hasAdminAccess(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    return localStorage.getItem(ADMIN_ACCESS_STORAGE_KEY) === '1';
  } catch {
    return false;
  }
}

function assertAdminAccess(): void {
  if (!hasAdminAccess()) {
    throw new Error('Akses ditolak: hanya admin yang dapat menjalankan operasi ini.');
  }
}

export function subscribeAdminAuthUser(callback: (user: User | null) => void): Unsubscribe {
  if (!auth) {
    callback(null);
    return () => {};
  }
  return onAuthStateChanged(auth, callback);
}

// Complete any pending redirect sign-in on page load
if (typeof window !== 'undefined' && auth) {
  void getRedirectResult(auth).catch((err) => {
    console.warn('[Firebase Auth] Redirect result notice:', err?.code || err?.message || err);
  });
}

export async function signInAdminWithGoogle(): Promise<User | null> {
  if (!auth) {
    throw new Error('Firebase Auth belum dikonfigurasi (VITE_FIREBASE_API_KEY belum tersedia).');
  }
  const provider = new GoogleAuthProvider();
  provider.setCustomParameters({ prompt: 'select_account' });

  const inIframe = (() => {
    try {
      return window.self !== window.top;
    } catch {
      return true;
    }
  })();

  const startedAt = Date.now();
  try {
    const cred = await signInWithPopup(auth, provider);
    return cred.user;
  } catch (err: any) {
    const code = String(err?.code || '');
    const elapsed = Date.now() - startedAt;

    // On standalone mobile tabs, browser popup blockers often close popups immediately -> fallback to redirect
    const shouldTryRedirect =
      !inIframe &&
      (code === 'auth/popup-blocked' ||
        code === 'auth/operation-not-supported-in-this-environment' ||
        (code === 'auth/popup-closed-by-user' && elapsed < 2500));

    if (shouldTryRedirect) {
      await signInWithRedirect(auth, provider);
      return null;
    }

    if (inIframe && (code === 'auth/popup-closed-by-user' || code === 'auth/popup-blocked')) {
      throw new Error(
        'Popup login diblokir/ditutup oleh browser di dalam frame preview. Buka halaman ini langsung di tab baru Chrome untuk login Google Admin.'
      );
    }

    throw err;
  }
}

export async function signOutAdmin(): Promise<void> {
  if (!auth) return;
  await signOut(auth);
}

export async function getRestAuthHeaders(extra?: Record<string, string>): Promise<Record<string, string>> {
  const headers: Record<string, string> = { ...(extra || {}) };
  if (auth?.currentUser) {
    try {
      const token = await auth.currentUser.getIdToken();
      if (token) {
        headers['Authorization'] = `Bearer ${token}`;
      }
    } catch {}
  }
  return headers;
}

function readCookie(name: string): string | null {
  if (typeof document === 'undefined') return null;
  try {
    const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const match = document.cookie.match(new RegExp(`(?:^|; )${escaped}=([^;]*)`));
    return match ? decodeURIComponent(match[1]) : null;
  } catch {
    return null;
  }
}

function writeCookie(name: string, value: string) {
  if (typeof document === 'undefined') return;
  try {
    const secureFlag = typeof window !== 'undefined' && window.location?.protocol === 'https:' ? '; Secure' : '';
    document.cookie = `${name}=${encodeURIComponent(value)}; max-age=31536000; path=/; SameSite=Lax${secureFlag}`;
  } catch {}
}

function hashStringHex(input: string): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  for (let i = 0; i < input.length; i++) {
    const c = input.charCodeAt(i);
    h1 ^= c;
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= c + i;
    h2 = Math.imul(h2, 0x85ebca6b);
  }
  return (h1 >>> 0).toString(16).padStart(8, '0') + (h2 >>> 0).toString(16).padStart(8, '0');
}

function getCanvasSignature(): string {
  try {
    const canvas = document.createElement('canvas');
    canvas.width = 160;
    canvas.height = 32;
    const ctx = canvas.getContext('2d');
    if (!ctx) return 'no-ctx';
    ctx.textBaseline = 'top';
    ctx.font = '14px sans-serif';
    ctx.fillStyle = '#0ea5e9';
    ctx.fillRect(4, 4, 48, 18);
    ctx.fillStyle = '#0f172a';
    ctx.fillText('DownloaderZero-FP', 8, 8);
    return canvas.toDataURL().slice(-48);
  } catch {
    return 'no-canvas';
  }
}

function generateFirestoreId(): string {
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
  let out = '';
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    const bytes = new Uint8Array(20);
    crypto.getRandomValues(bytes);
    for (let i = 0; i < 20; i++) {
      out += chars.charAt(bytes[i] % chars.length);
    }
    return out;
  }
  for (let i = 0; i < 20; i++) {
    out += chars.charAt(Math.floor(Math.random() * chars.length));
  }
  return out;
}

function isValidFirestoreDocId(id: string): boolean {
  return typeof id === 'string' && /^[a-zA-Z0-9_-]{1,128}$/.test(id);
}

/**
 * Generates a deterministic, auth-free browser/device ID matching ^[a-zA-Z0-9_-]+$
 * so the same browser/device cannot spam view counts even if localStorage is cleared.
 */
export function getStableVisitorId(): string {
  if (typeof window === 'undefined') return 'fp_server';

  try {
    const saved = localStorage.getItem(VISITOR_ID_STORAGE_KEY);
    if (saved && /^[a-zA-Z0-9_-]{8,64}$/.test(saved)) {
      return saved;
    }
  } catch {}

  const traits = [
    navigator.userAgent || '',
    navigator.language || '',
    navigator.platform || '',
    String(window.screen?.width || 0),
    String(window.screen?.height || 0),
    String(window.screen?.colorDepth || 0),
    String(Intl.DateTimeFormat().resolvedOptions().timeZone || ''),
    String(navigator.hardwareConcurrency || 0),
    String((navigator as any).deviceMemory || 0),
    String(navigator.maxTouchPoints || 0),
    getCanvasSignature()
  ].join('|');

  const visitorId = `fp_${hashStringHex(traits)}`;
  try {
    localStorage.setItem(VISITOR_ID_STORAGE_KEY, visitorId);
  } catch {}
  return visitorId;
}

function isDownloaderWebContext(): boolean {
  if (typeof window === 'undefined' || typeof document === 'undefined') return false;
  if (navigator.webdriver) return false;
  const protocol = window.location.protocol;
  if (protocol !== 'http:' && protocol !== 'https:') return false;

  const host = window.location.hostname.toLowerCase();
  const isOfficialOrPreviewHost =
    host === 'downloader-zero.vercel.app' ||
    host.endsWith('.vercel.app') ||
    host.endsWith('.run.app') ||
    host === 'localhost' ||
    host === '127.0.0.1';

  const hasDownloaderMarker =
    document.title.toLowerCase().includes('downloaderzero') ||
    Boolean(document.getElementById('root'));

  return isOfficialOrPreviewHost && hasDownloaderMarker;
}

// ---------- Firestore v1 REST API Helpers ----------

function decodeFirestoreInt(field: any): number {
  if (!field) return 0;
  const raw = field.integerValue ?? field.doubleValue ?? 0;
  const num = Number(raw);
  return Number.isFinite(num) ? Math.max(0, Math.trunc(num)) : 0;
}

function decodeFirestoreString(field: any, fallback = ''): string {
  if (!field) return fallback;
  return typeof field.stringValue === 'string' ? field.stringValue : fallback;
}

function decodeFirestoreTimestampMs(field: any, createTimeIso?: string): number {
  const iso = field?.timestampValue || createTimeIso || '';
  if (iso) {
    const parsed = Date.parse(iso);
    if (!Number.isNaN(parsed)) return parsed;
  }
  return Date.now();
}

async function fetchSiteViewsRest(): Promise<number> {
  const headers = await getRestAuthHeaders();
  const res = await fetch(`${FIRESTORE_REST_BASE}/site_stats/downloader_zero`, {
    cache: 'no-store',
    headers
  });
  if (res.status === 404) return 0;
  if (!res.ok) {
    throw new Error(`HTTP ${res.status}`);
  }
  const data = await res.json();
  return decodeFirestoreInt(data?.fields?.totalViews);
}

async function fetchStatsTotalRest(): Promise<StatsTotalRecord> {
  const headers = await getRestAuthHeaders();
  const res = await fetch(`${FIRESTORE_REST_BASE}/stats/total`, {
    cache: 'no-store',
    headers
  });
  if (res.status === 404) {
    return { totalSuccess: 0, totalFailed: 0, totalViews: 0, exists: false };
  }
  if (!res.ok) {
    const bodyText = await res.text().catch(() => '');
    throw new Error(bodyText ? `HTTP ${res.status}: ${bodyText.slice(0, 140)}` : `HTTP ${res.status}`);
  }
  const data = await res.json();
  const f = data?.fields || {};
  return {
    totalSuccess: decodeFirestoreInt(f.totalSuccess),
    totalFailed: decodeFirestoreInt(f.totalFailed),
    totalViews: decodeFirestoreInt(f.totalViews),
    exists: true
  };
}

async function ensureStatsTotalDocumentRest(seedViews = 0): Promise<void> {
  const docName = `projects/${FIREBASE_PROJECT_ID}/databases/(default)/documents/stats/total`;
  const headers = await getRestAuthHeaders({ 'Content-Type': 'application/json' });
  const safeViews = Number.isFinite(seedViews) && seedViews > 0 ? Math.trunc(seedViews) : 0;

  const res = await fetch(`${FIRESTORE_REST_BASE}:commit`, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      writes: [
        {
          update: {
            name: docName,
            fields: {
              totalSuccess: { integerValue: '0' },
              totalFailed: { integerValue: '0' },
              totalViews: { integerValue: String(safeViews) }
            }
          },
          updateTransforms: [{ fieldPath: 'updatedAt', setToServerValue: 'REQUEST_TIME' }],
          currentDocument: { exists: false }
        }
      ]
    })
  });

  // 409 / FAILED_PRECONDITION means stats/total already exists — never overwrite
  if (!res.ok && res.status !== 409 && res.status !== 400) {
    throw new Error(`Init stats/total HTTP ${res.status}`);
  }
}

async function incrementStatsTotalRest(field: 'totalSuccess' | 'totalFailed' | 'totalViews'): Promise<void> {
  const docName = `projects/${FIREBASE_PROJECT_ID}/databases/(default)/documents/stats/total`;
  const headers = await getRestAuthHeaders({ 'Content-Type': 'application/json' });
  const res = await fetch(`${FIRESTORE_REST_BASE}:commit`, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      writes: [
        {
          transform: {
            document: docName,
            fieldTransforms: [
              { fieldPath: 'totalSuccess', increment: { integerValue: field === 'totalSuccess' ? '1' : '0' } },
              { fieldPath: 'totalFailed', increment: { integerValue: field === 'totalFailed' ? '1' : '0' } },
              { fieldPath: 'totalViews', increment: { integerValue: field === 'totalViews' ? '1' : '0' } },
              { fieldPath: 'updatedAt', setToServerValue: 'REQUEST_TIME' }
            ]
          }
        }
      ]
    })
  });
  if (!res.ok) {
    throw new Error(`Stats increment HTTP ${res.status}`);
  }
}

function mapRestActivityDocument(docData: any): DownloadActivityRecord | null {
  if (!docData || !docData.name) return null;
  const f = docData.fields || {};
  const id = String(docData.name).split('/').pop() || generateFirestoreId();
  const mType = decodeFirestoreString(f.mediaType, 'video');
  return {
    id,
    platform: decodeFirestoreString(f.platform, 'unknown'),
    url: decodeFirestoreString(f.url, '-'),
    resolution: decodeFirestoreString(f.resolution, '-'),
    status: decodeFirestoreString(f.status, 'berhasil') === 'gagal' ? 'gagal' : 'berhasil',
    mediaType: mType === 'audio' || mType === 'photos' || mType === 'file' ? mType : 'video',
    title: decodeFirestoreString(f.title, ''),
    detail: decodeFirestoreString(f.detail, ''),
    visitorId: decodeFirestoreString(f.visitorId, ''),
    createdAtMs: decodeFirestoreTimestampMs(f.timestamp || f.createdAt, docData.createTime)
  };
}

async function runActivityQueryRest(orderField: 'timestamp' | 'createdAt', maxItems: number): Promise<DownloadActivityRecord[]> {
  const headers = await getRestAuthHeaders({ 'Content-Type': 'application/json' });
  const res = await fetch(`${FIRESTORE_REST_BASE}:runQuery`, {
    method: 'POST',
    headers,
    cache: 'no-store',
    body: JSON.stringify({
      structuredQuery: {
        from: [{ collectionId: 'download_activities' }],
        orderBy: [{ field: { fieldPath: orderField }, direction: 'DESCENDING' }],
        limit: maxItems
      }
    })
  });
  if (!res.ok) {
    throw new Error(`HTTP ${res.status}`);
  }
  const rows = (await res.json()) as Array<{ document?: any }>;
  if (!Array.isArray(rows)) return [];

  const records: DownloadActivityRecord[] = [];
  for (const row of rows) {
    const mapped = mapRestActivityDocument(row?.document);
    if (mapped) records.push(mapped);
  }
  return records;
}

async function fetchDownloadActivitiesRest(maxItems = MAX_ACTIVITY_LOGS): Promise<DownloadActivityRecord[]> {
  const capped = Math.max(1, Math.min(maxItems, MAX_ACTIVITY_LOGS));
  const primary = await runActivityQueryRest('timestamp', capped);
  if (primary.length > 0) {
    return primary;
  }
  // Legacy fallback: records written before the `timestamp` field migration used `createdAt`
  return await runActivityQueryRest('createdAt', capped);
}

async function registerWebViewRest(visitorId: string): Promise<void> {
  // 1. Check whether visitor already recorded
  const checkRes = await fetch(`${FIRESTORE_REST_BASE}/web_visitors/${encodeURIComponent(visitorId)}`, {
    cache: 'no-store'
  });
  if (checkRes.ok) {
    return;
  }
  if (checkRes.status !== 404) {
    throw new Error(`Visitor check HTTP ${checkRes.status}`);
  }

  // 2. Atomically create visitor record and increment legacy site_stats/downloader_zero
  const docBase = `projects/${FIREBASE_PROJECT_ID}/databases/(default)/documents`;
  const commitRes = await fetch(`${FIRESTORE_REST_BASE}:commit`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      writes: [
        {
          update: {
            name: `${docBase}/web_visitors/${visitorId}`,
            fields: {
              visitorId: { stringValue: visitorId },
              domain: { stringValue: TARGET_WEB_DOMAIN }
            }
          },
          updateTransforms: [{ fieldPath: 'createdAt', setToServerValue: 'REQUEST_TIME' }],
          currentDocument: { exists: false }
        },
        {
          transform: {
            document: `${docBase}/site_stats/downloader_zero`,
            fieldTransforms: [
              { fieldPath: 'totalViews', increment: { integerValue: '1' } },
              { fieldPath: 'updatedAt', setToServerValue: 'REQUEST_TIME' }
            ]
          }
        }
      ]
    })
  });

  if (!commitRes.ok && commitRes.status !== 409) {
    throw new Error(`Visitor commit HTTP ${commitRes.status}`);
  }

  // 3. Increment stats/total.totalViews independently so legacy site_stats never fails if rules differ
  try {
    await incrementStatsTotalRest('totalViews');
  } catch (err) {
    console.warn('[Firebase Stats] Gagal increment totalViews di stats/total:', err);
  }
}

async function logDownloadActivityRest(payload: {
  platform: string;
  url: string;
  resolution: string;
  status: 'berhasil' | 'gagal';
  mediaType: 'video' | 'audio' | 'photos' | 'file';
  title: string;
  detail?: string;
  visitorId: string;
}): Promise<void> {
  const docId = generateFirestoreId();
  const docName = `projects/${FIREBASE_PROJECT_ID}/databases/(default)/documents/download_activities/${docId}`;
  const writeActivity = async (includeDetail: boolean) => {
    const fields: Record<string, { stringValue: string }> = {
      platform: { stringValue: payload.platform },
      url: { stringValue: payload.url },
      resolution: { stringValue: payload.resolution },
      status: { stringValue: payload.status },
      mediaType: { stringValue: payload.mediaType },
      title: { stringValue: payload.title },
      visitorId: { stringValue: payload.visitorId }
    };
    if (includeDetail && payload.detail) {
      fields.detail = { stringValue: payload.detail };
    }
    return await fetch(`${FIRESTORE_REST_BASE}:commit`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        writes: [
          {
            update: { name: docName, fields },
            updateTransforms: [
              { fieldPath: 'timestamp', setToServerValue: 'REQUEST_TIME' },
              { fieldPath: 'createdAt', setToServerValue: 'REQUEST_TIME' }
            ],
            currentDocument: { exists: false }
          }
        ]
      })
    });
  };

  let res = await writeActivity(Boolean(payload.detail));
  if (res.status === 403 && payload.detail) {
    // Graceful fallback if older firestore.rules are still active on the remote project
    res = await writeActivity(false);
  }
  if (!res.ok) {
    throw new Error(`Activity commit HTTP ${res.status}`);
  }

  // Update persistent stats/total using atomic increment(1)
  try {
    await incrementStatsTotalRest(payload.status === 'berhasil' ? 'totalSuccess' : 'totalFailed');
  } catch (err) {
    console.warn('[Firebase Stats] Gagal increment statistik di stats/total:', err);
  }
}

// ---------- Public Firebase / Firestore API ----------

let viewRegistrationInFlight = false;

/**
 * Records exactly 1 view per browser/device for https://downloader-zero.vercel.app/
 * permanently in Firestore (both `site_stats/downloader_zero` and `stats/total`).
 */
export async function registerWebViewOnce(): Promise<void> {
  if (!isDownloaderWebContext() || viewRegistrationInFlight) return;

  try {
    if (localStorage.getItem(VIEW_COUNTED_STORAGE_KEY) === '1' || readCookie(VIEW_COOKIE_NAME) === '1') {
      return;
    }
  } catch {}

  viewRegistrationInFlight = true;
  try {
    const visitorId = getStableVisitorId();

    if (db) {
      try {
        const visitorRef = doc(db, 'web_visitors', visitorId);
        const statsRef = doc(db, 'site_stats', 'downloader_zero');

        let countedNewVisitor = false;
        await runTransaction(db, async (tx) => {
          const visitorSnap = await tx.get(visitorRef);
          if (visitorSnap.exists()) {
            return;
          }
          countedNewVisitor = true;

          const statsSnap = await tx.get(statsRef);
          const currentViews =
            statsSnap.exists() && typeof statsSnap.data()?.totalViews === 'number'
              ? statsSnap.data().totalViews
              : 0;

          if (!statsSnap.exists()) {
            tx.set(statsRef, {
              domain: TARGET_WEB_DOMAIN,
              totalViews: 1,
              updatedAt: serverTimestamp()
            });
          } else {
            tx.update(statsRef, {
              domain: TARGET_WEB_DOMAIN,
              totalViews: currentViews + 1,
              updatedAt: serverTimestamp()
            });
          }

          tx.set(visitorRef, {
            visitorId,
            domain: TARGET_WEB_DOMAIN,
            createdAt: serverTimestamp()
          });
        });

        if (countedNewVisitor) {
          try {
            await setDoc(
              doc(db, 'stats', 'total'),
              {
                totalSuccess: increment(0),
                totalFailed: increment(0),
                totalViews: increment(1),
                updatedAt: serverTimestamp()
              },
              { merge: true }
            );
          } catch (err) {
            console.warn('[Firebase Stats] Gagal increment totalViews di stats/total:', err);
          }
        }
      } catch (sdkErr) {
        if (isFirestoreNetworkOrOfflineError(sdkErr)) {
          await registerWebViewRest(visitorId);
        } else {
          throw sdkErr;
        }
      }
    } else {
      await registerWebViewRest(visitorId);
    }

    try {
      localStorage.setItem(VIEW_COUNTED_STORAGE_KEY, '1');
    } catch {}
    writeCookie(VIEW_COOKIE_NAME, '1');
  } catch (err) {
    console.warn('[Firebase Viewing] Gagal mencatat kunjungan:', err);
  } finally {
    viewRegistrationInFlight = false;
  }
}

/**
 * Ensures the `stats/total` document exists (without overwriting existing counters).
 * Seeds `totalViews` from `site_stats/downloader_zero` only when initializing for the first time.
 */
export async function ensureStatsTotalDocument(seedViews?: number): Promise<void> {
  if (!hasAdminAccess()) return;
  try {
    let initialViews = typeof seedViews === 'number' && seedViews > 0 ? Math.trunc(seedViews) : 0;
    if (initialViews === 0) {
      try {
        initialViews = db
          ? await getDoc(doc(db, 'site_stats', 'downloader_zero')).then((s) =>
              s.exists() && typeof s.data()?.totalViews === 'number' ? s.data().totalViews : 0
            )
          : await fetchSiteViewsRest();
      } catch {
        initialViews = cachedSiteViews ?? 0;
      }
    }

    if (db) {
      try {
        const statsTotalRef = doc(db, 'stats', 'total');
        await runTransaction(db, async (tx) => {
          const snap = await tx.get(statsTotalRef);
          if (!snap.exists()) {
            tx.set(statsTotalRef, {
              totalSuccess: 0,
              totalFailed: 0,
              totalViews: initialViews,
              updatedAt: serverTimestamp()
            });
          }
        });
      } catch (sdkErr) {
        if (isFirestoreNetworkOrOfflineError(sdkErr)) {
          await ensureStatsTotalDocumentRest(initialViews);
        } else {
          throw sdkErr;
        }
      }
    } else {
      await ensureStatsTotalDocumentRest(initialViews);
    }
  } catch (err) {
    console.warn('[Firebase Stats] Tidak dapat menginisialisasi stats/total:', err);
  }
}

/**
 * Subscribes to persistent statistics document `stats/total` (`totalSuccess`, `totalFailed`, `totalViews`).
 * Admin-only read for AdminPanelView; never computed from the limited log list.
 */
export function subscribeStatsTotal(
  onUpdate: (stats: StatsTotalRecord) => void,
  onError?: (message: string) => void
): Unsubscribe {
  if (!hasAdminAccess()) {
    onError?.('Akses ditolak: hanya admin yang dapat melihat statistik.');
    return () => {};
  }

  if (cachedStatsTotal !== null) {
    onUpdate(cachedStatsTotal);
  }

  let disposed = false;
  let pollTimer: ReturnType<typeof setInterval> | null = null;
  let sdkFallbackTimer: ReturnType<typeof setTimeout> | null = null;
  let unsubSdk: Unsubscribe | null = null;
  let initAttempted = false;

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
        const stats = await fetchStatsTotalRest();
        if (!stats.exists && !initAttempted) {
          initAttempted = true;
          await ensureStatsTotalDocument(cachedSiteViews ?? 0);
          const afterInit = await fetchStatsTotalRest();
          if (!disposed) {
            cachedStatsTotal = afterInit;
            onUpdate(afterInit);
          }
          return;
        }
        if (!disposed) {
          cachedStatsTotal = stats;
          onUpdate(stats);
        }
      } catch (err: any) {
        if (!disposed && onError) {
          onError(err?.message || 'Gagal memuat dokumen statistik stats/total dari Firebase.');
        }
      }
    };
    void load();
    pollTimer = setInterval(() => {
      void load();
    }, 10000);
  };

  if (db) {
    sdkFallbackTimer = setTimeout(() => {
      if (!disposed) startRestPolling();
    }, 6000);

    const statsRef = doc(db, 'stats', 'total');
    unsubSdk = onSnapshot(
      statsRef,
      (snap) => {
        if (disposed) return;
        if (sdkFallbackTimer) {
          clearTimeout(sdkFallbackTimer);
          sdkFallbackTimer = null;
        }
        stopRestPolling();
        if (snap.exists()) {
          const d = snap.data() || {};
          const record: StatsTotalRecord = {
            totalSuccess: typeof d.totalSuccess === 'number' && !isNaN(d.totalSuccess) ? Math.max(0, d.totalSuccess) : 0,
            totalFailed: typeof d.totalFailed === 'number' && !isNaN(d.totalFailed) ? Math.max(0, d.totalFailed) : 0,
            totalViews: typeof d.totalViews === 'number' && !isNaN(d.totalViews) ? Math.max(0, d.totalViews) : 0,
            exists: true
          };
          cachedStatsTotal = record;
          onUpdate(record);
        } else {
          if (!initAttempted) {
            initAttempted = true;
            void ensureStatsTotalDocument(cachedSiteViews ?? 0);
          }
          const emptyRecord: StatsTotalRecord = {
            totalSuccess: 0,
            totalFailed: 0,
            totalViews: cachedSiteViews ?? 0,
            exists: false
          };
          cachedStatsTotal = emptyRecord;
          onUpdate(emptyRecord);
        }
      },
      (err) => {
        if (sdkFallbackTimer) {
          clearTimeout(sdkFallbackTimer);
          sdkFallbackTimer = null;
        }
        console.warn('[Firebase Stats] SDK listener error:', buildFirestoreErrorInfo(err, OperationType.GET, 'stats/total'));
        startRestPolling();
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
 * Subscribes to live total view count for https://downloader-zero.vercel.app/.
 * Uses Firestore SDK when available, or live REST polling fallback if VITE_FIREBASE_API_KEY is unset.
 */
export function subscribeSiteViews(
  onUpdate: (views: number) => void,
  onError?: (message: string) => void
): Unsubscribe {
  if (cachedSiteViews !== null) {
    onUpdate(cachedSiteViews);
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
        const count = await fetchSiteViewsRest();
        if (!disposed) {
          cachedSiteViews = count;
          onUpdate(count);
        }
      } catch (err: any) {
        if (!disposed && cachedSiteViews === null && onError) {
          onError(err?.message || 'Gagal memuat data kunjungan dari Firebase.');
        }
      }
    };
    void load();
    pollTimer = setInterval(() => {
      void load();
    }, 12000);
  };

  if (db) {
    sdkFallbackTimer = setTimeout(() => {
      if (!disposed) startRestPolling();
    }, 6000);

    const statsRef = doc(db, 'site_stats', 'downloader_zero');
    unsubSdk = onSnapshot(
      statsRef,
      (snap) => {
        if (disposed) return;
        if (sdkFallbackTimer) {
          clearTimeout(sdkFallbackTimer);
          sdkFallbackTimer = null;
        }
        stopRestPolling();
        if (snap.exists()) {
          const raw = snap.data()?.totalViews;
          const val = typeof raw === 'number' && !isNaN(raw) ? raw : 0;
          cachedSiteViews = val;
          onUpdate(val);
        } else {
          cachedSiteViews = 0;
          onUpdate(0);
        }
      },
      (err) => {
        if (sdkFallbackTimer) {
          clearTimeout(sdkFallbackTimer);
          sdkFallbackTimer = null;
        }
        console.warn('[Firebase Viewing] SDK listener fallback ke REST:', err);
        startRestPolling();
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

export interface LogDownloadActivityInput {
  platform: PlatformType | string;
  url: string;
  resolution: string;
  status: 'berhasil' | 'gagal';
  mediaType?: 'video' | 'audio' | 'photos' | 'file';
  title?: string;
  detail?: string;
}

/**
 * Records a single download attempt into Firestore `download_activities` (with `timestamp`)
 * and atomically updates `stats/total` (`totalSuccess` / `totalFailed`) via `increment(1)`.
 */
export async function logDownloadActivity(input: LogDownloadActivityInput): Promise<void> {
  if (typeof window === 'undefined') return;
  try {
    const rawVisitorId = getStableVisitorId().replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 64);
    const visitorId = rawVisitorId || 'fp_unknown';
    const cleanPlatform = String(input.platform || 'unknown').replace(/[^a-zA-Z0-9_-]/g, '').trim().slice(0, 30) || 'unknown';
    const cleanUrl = sanitizePublicLogUrl(input.url);
    const cleanResolution = String(input.resolution || '-').replace(/[\x00-\x1f\x7f]/g, '').trim().slice(0, 80) || '-';
    const cleanStatus: 'berhasil' | 'gagal' = input.status === 'berhasil' ? 'berhasil' : 'gagal';
    const cleanMediaType =
      input.mediaType === 'audio' || input.mediaType === 'photos' || input.mediaType === 'file'
        ? input.mediaType
        : 'video';
    const cleanTitle = String(input.title || '').replace(/[\x00-\x1f\x7f]/g, '').trim().slice(0, 200);
    const cleanDetail = String(input.detail || '').replace(/[\x00-\x09\x0b-\x1f\x7f]/g, '').trim().slice(0, 1000);

    const buildDocPayload = (includeDetail: boolean) => ({
      platform: cleanPlatform,
      url: cleanUrl,
      resolution: cleanResolution,
      status: cleanStatus,
      mediaType: cleanMediaType,
      title: cleanTitle,
      ...(includeDetail && cleanDetail ? { detail: cleanDetail } : {}),
      visitorId,
      timestamp: serverTimestamp(),
      createdAt: serverTimestamp()
    });

    if (db) {
      try {
        try {
          await addDoc(collection(db, 'download_activities'), buildDocPayload(Boolean(cleanDetail)));
        } catch (writeErr: any) {
          const code = String(writeErr?.code || '');
          if (cleanDetail && (code === 'permission-denied' || code === 'invalid-argument')) {
            // Graceful fallback if older firestore.rules are still active on the remote project
            await addDoc(collection(db, 'download_activities'), buildDocPayload(false));
          } else {
            throw writeErr;
          }
        }

        // Atomic increment(1) on stats/total — keeps totalViews untouched
        try {
          await setDoc(
            doc(db, 'stats', 'total'),
            {
              totalSuccess: increment(cleanStatus === 'berhasil' ? 1 : 0),
              totalFailed: increment(cleanStatus === 'gagal' ? 1 : 0),
              totalViews: increment(0),
              updatedAt: serverTimestamp()
            },
            { merge: true }
          );
        } catch (statsErr) {
          console.warn('[Firebase Stats] Gagal increment stats/total:', buildFirestoreErrorInfo(statsErr, OperationType.UPDATE, 'stats/total'));
        }
      } catch (sdkErr) {
        if (isFirestoreNetworkOrOfflineError(sdkErr)) {
          await logDownloadActivityRest({
            platform: cleanPlatform,
            url: cleanUrl,
            resolution: cleanResolution,
            status: cleanStatus,
            mediaType: cleanMediaType,
            title: cleanTitle,
            detail: cleanDetail,
            visitorId
          });
        } else {
          throw sdkErr;
        }
      }
    } else {
      await logDownloadActivityRest({
        platform: cleanPlatform,
        url: cleanUrl,
        resolution: cleanResolution,
        status: cleanStatus,
        mediaType: cleanMediaType,
        title: cleanTitle,
        detail: cleanDetail,
        visitorId
      });
    }
  } catch (err) {
    console.warn('[Firebase Activity] Gagal mencatat aktivitas unduhan:', err);
  }
}

/**
 * Subscribes to the latest 50 download activity records for AdminPanelView
 * using `orderBy('timestamp', 'desc').limit(50)` to minimize Firestore reads.
 */
export function subscribeDownloadActivities(
  onUpdate: (items: DownloadActivityRecord[]) => void,
  onError?: (message: string) => void,
  maxItems = MAX_ACTIVITY_LOGS
): Unsubscribe {
  if (!hasAdminAccess()) {
    onError?.('Akses ditolak: hanya admin yang dapat melihat log aktivitas.');
    return () => {};
  }

  const cappedLimit = Math.max(1, Math.min(maxItems, MAX_ACTIVITY_LOGS));

  if (cachedDownloadActivities !== null) {
    onUpdate(cachedDownloadActivities.slice(0, cappedLimit));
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
        const items = await fetchDownloadActivitiesRest(cappedLimit);
        if (!disposed) {
          cachedDownloadActivities = items;
          onUpdate(items);
        }
      } catch (err: any) {
        if (!disposed && cachedDownloadActivities === null && onError) {
          onError(err?.message || 'Gagal memuat aktivitas unduhan dari Firebase.');
        }
      }
    };
    void load();
    pollTimer = setInterval(() => {
      void load();
    }, 10000);
  };

  if (db) {
    sdkFallbackTimer = setTimeout(() => {
      if (!disposed) startRestPolling();
    }, 6000);

    const q = query(
      collection(db, 'download_activities'),
      orderBy('timestamp', 'desc'),
      limit(cappedLimit)
    );

    const mapSnapshot = (docs: any[]): DownloadActivityRecord[] =>
      docs.map((docSnap) => {
        const d = docSnap.data() || {};
        const ts = (d.timestamp || d.createdAt) as Timestamp | undefined;
        const createdAtMs = ts && typeof ts.toMillis === 'function' ? ts.toMillis() : Date.now();
        return {
          id: docSnap.id,
          platform: String(d.platform || 'unknown'),
          url: String(d.url || '-'),
          resolution: String(d.resolution || '-'),
          status: d.status === 'gagal' ? 'gagal' : 'berhasil',
          mediaType:
            d.mediaType === 'audio' || d.mediaType === 'photos' || d.mediaType === 'file'
              ? d.mediaType
              : 'video',
          title: String(d.title || ''),
          detail: String(d.detail || ''),
          visitorId: String(d.visitorId || ''),
          createdAtMs
        };
      });

    unsubSdk = onSnapshot(
      q,
      async (snapshot) => {
        if (disposed) return;
        if (sdkFallbackTimer) {
          clearTimeout(sdkFallbackTimer);
          sdkFallbackTimer = null;
        }
        stopRestPolling();

        let items = mapSnapshot(snapshot.docs);

        // Legacy fallback when no documents have the `timestamp` field yet
        if (items.length === 0) {
          try {
            const legacyQ = query(
              collection(db!, 'download_activities'),
              orderBy('createdAt', 'desc'),
              limit(cappedLimit)
            );
            const legacySnap = await getDocs(legacyQ);
            if (!disposed && !legacySnap.empty) {
              items = mapSnapshot(legacySnap.docs);
            }
          } catch {}
        }

        if (!disposed) {
          cachedDownloadActivities = items;
          onUpdate(items);
        }
      },
      (err) => {
        if (sdkFallbackTimer) {
          clearTimeout(sdkFallbackTimer);
          sdkFallbackTimer = null;
        }
        console.warn('[Firebase Activity] SDK listener fallback ke REST:', buildFirestoreErrorInfo(err, OperationType.LIST, 'download_activities'));
        startRestPolling();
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
 * Deletes a single download log from `download_activities` (ADMIN ONLY).
 * Does NOT touch `stats/total`, `site_stats`, or `web_visitors`.
 */
export async function deleteDownloadActivity(activityId: string): Promise<void> {
  assertAdminAccess();
  if (!isValidFirestoreDocId(activityId)) {
    throw new Error('ID log aktivitas tidak valid.');
  }

  const deleteSingleRest = async () => {
    const headers = await getRestAuthHeaders();
    const res = await fetch(`${FIRESTORE_REST_BASE}/download_activities/${encodeURIComponent(activityId)}`, {
      method: 'DELETE',
      headers
    });
    if (!res.ok && res.status !== 404) {
      const msg = await res.text().catch(() => '');
      throw new Error(msg ? `Gagal menghapus log (HTTP ${res.status}): ${msg.slice(0, 140)}` : `Gagal menghapus log (HTTP ${res.status})`);
    }
  };

  const docPath = `download_activities/${activityId}`;
  if (db) {
    try {
      await deleteDoc(doc(db, 'download_activities', activityId));
    } catch (err) {
      if (isFirestoreNetworkOrOfflineError(err)) {
        await deleteSingleRest();
      } else {
        handleFirestoreError(err, OperationType.DELETE, docPath);
      }
    }
  } else {
    await deleteSingleRest();
  }

  if (cachedDownloadActivities) {
    cachedDownloadActivities = cachedDownloadActivities.filter((item) => item.id !== activityId);
  }
}

/**
 * Deletes all download log documents in `download_activities` in batches (ADMIN ONLY).
 * NEVER modifies or deletes `stats/total`, `site_stats`, or `web_visitors`.
 */
export async function deleteAllDownloadActivities(): Promise<number> {
  assertAdminAccess();

  let totalDeleted = 0;

  const deleteAllRest = async () => {
    const headers = await getRestAuthHeaders({ 'Content-Type': 'application/json' });
    while (true) {
      const listRes = await fetch(
        `${FIRESTORE_REST_BASE}/download_activities?pageSize=200&mask.fieldPaths=__name__`,
        { cache: 'no-store', headers }
      );
      if (!listRes.ok) {
        const msg = await listRes.text().catch(() => '');
        throw new Error(msg ? `Gagal mengambil log untuk dihapus (HTTP ${listRes.status})` : `HTTP ${listRes.status}`);
      }
      const listJson = await listRes.json();
      const docs: Array<{ name?: string }> = Array.isArray(listJson?.documents) ? listJson.documents : [];
      if (docs.length === 0) break;

      const writes = docs
        .map((d) => d.name)
        .filter((name): name is string => typeof name === 'string' && name.length > 0)
        .map((name) => ({ delete: name }));

      if (writes.length === 0) break;

      const commitRes = await fetch(`${FIRESTORE_REST_BASE}:commit`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ writes })
      });
      if (!commitRes.ok) {
        const msg = await commitRes.text().catch(() => '');
        throw new Error(msg ? `Gagal menghapus semua log (HTTP ${commitRes.status}): ${msg.slice(0, 140)}` : `HTTP ${commitRes.status}`);
      }

      totalDeleted += writes.length;
      if (!listJson?.nextPageToken || docs.length < 200) break;
    }
  };

  if (db) {
    try {
      while (true) {
        const snap = await getDocs(query(collection(db, 'download_activities'), limit(200)));
        if (snap.empty) break;

        const batch = writeBatch(db);
        for (const docSnap of snap.docs) {
          batch.delete(docSnap.ref);
        }
        await batch.commit();
        totalDeleted += snap.size;

        if (snap.size < 200) break;
      }
    } catch (err) {
      if (isFirestoreNetworkOrOfflineError(err)) {
        await deleteAllRest();
      } else {
        handleFirestoreError(err, OperationType.DELETE, 'download_activities');
      }
    }
  } else {
    await deleteAllRest();
  }

  cachedDownloadActivities = [];
  return totalDeleted;
}
