/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

export type NotificationPermissionStatus = 'granted' | 'default' | 'denied' | 'unsupported';

const PROGRESS_TAG = 'dz-download-progress';
const RESULT_TAG = 'dz-download-result';
const APP_ICON_URL = '/icon-192.png';

let swRegPromise: Promise<ServiceWorkerRegistration | null> | null = null;
let lastProgressNotifyAt = 0;
let lastProgressNotifyPct = -1;
let lastProgressNotifyPhase: string | null = null;

export function getNotificationPermissionStatus(): NotificationPermissionStatus {
  if (typeof window === 'undefined' || !('Notification' in window)) {
    return 'unsupported';
  }
  const perm = Notification.permission;
  if (perm === 'granted' || perm === 'denied' || perm === 'default') {
    return perm;
  }
  return 'default';
}

export async function registerNotificationServiceWorker(): Promise<ServiceWorkerRegistration | null> {
  if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) {
    return null;
  }
  if (!swRegPromise) {
    swRegPromise = (async () => {
      try {
        const existing = await navigator.serviceWorker.getRegistration('/');
        if (existing) return existing;
        const reg = await navigator.serviceWorker.register('/sw.js', { scope: '/' });
        return reg;
      } catch {
        return null;
      }
    })();
  }
  return swRegPromise;
}

export function subscribeNotificationPermissionChange(
  onChange: (status: NotificationPermissionStatus) => void
): () => void {
  if (typeof navigator === 'undefined' || !navigator.permissions?.query) {
    return () => {};
  }

  let disposed = false;
  let permStatus: PermissionStatus | null = null;

  void navigator.permissions
    .query({ name: 'notifications' as PermissionName })
    .then((status) => {
      if (disposed) return;
      permStatus = status;
      onChange(getNotificationPermissionStatus());
      status.onchange = () => {
        if (!disposed) {
          onChange(getNotificationPermissionStatus());
        }
      };
    })
    .catch(() => {});

  return () => {
    disposed = true;
    if (permStatus) {
      permStatus.onchange = null;
    }
  };
}

export async function requestChromeNotificationPermission(): Promise<NotificationPermissionStatus> {
  if (typeof window === 'undefined' || !('Notification' in window)) {
    return 'unsupported';
  }

  if (Notification.permission === 'granted') {
    void registerNotificationServiceWorker();
    return 'granted';
  }

  try {
    const result = await Notification.requestPermission();
    const resolved: NotificationPermissionStatus =
      result === 'granted' || result === 'denied' ? result : 'default';
    if (resolved === 'granted') {
      await registerNotificationServiceWorker();
    }
    return resolved;
  } catch {
    return getNotificationPermissionStatus();
  }
}

async function emitNotification(
  title: string,
  options: NotificationOptions
): Promise<boolean> {
  if (getNotificationPermissionStatus() !== 'granted') {
    return false;
  }

  try {
    const reg = await registerNotificationServiceWorker();
    if (reg && typeof reg.showNotification === 'function') {
      await reg.showNotification(title, options);
      return true;
    }
  } catch {}

  try {
    const n = new Notification(title, options);
    n.onclick = () => {
      try {
        window.focus();
        n.close();
      } catch {}
    };
    return true;
  } catch {
    return false;
  }
}

export function resetProgressNotificationThrottle(): void {
  lastProgressNotifyAt = 0;
  lastProgressNotifyPct = -1;
  lastProgressNotifyPhase = null;
}

export function showDownloadProgressNotification(params: {
  title: string;
  progress: number;
  statusText?: string;
  phase: 'preparing' | 'downloading';
  autoEnabled: boolean;
}): void {
  if (!params.autoEnabled || getNotificationPermissionStatus() !== 'granted') {
    return;
  }

  const now = Date.now();
  const clampedPct = Math.max(0, Math.min(99, Math.round(params.progress)));
  const phaseChanged = lastProgressNotifyPhase !== params.phase;
  const elapsedMs = now - lastProgressNotifyAt;
  const pctDelta = Math.abs(clampedPct - lastProgressNotifyPct);

  if (!phaseChanged && elapsedMs < 1500 && pctDelta < 12) {
    return;
  }

  lastProgressNotifyAt = now;
  lastProgressNotifyPct = clampedPct;
  lastProgressNotifyPhase = params.phase;

  const shortTitle = (params.title || 'Media').slice(0, 48);
  const heading =
    params.phase === 'preparing'
      ? `Menyiapkan · ${shortTitle}`
      : `Mengunduh (${clampedPct}%) · ${shortTitle}`;
  const body =
    params.statusText?.trim() ||
    (params.phase === 'preparing'
      ? 'Menyiapkan media di latar belakang...'
      : `Progres unduhan ${clampedPct}% · Aman ditinggal`);

  void emitNotification(heading, {
    body,
    icon: APP_ICON_URL,
    badge: APP_ICON_URL,
    tag: PROGRESS_TAG,
    silent: true,
    requireInteraction: false,
    data: { url: '/' }
  });
}

export async function showDownloadResultNotification(params: {
  title: string;
  subtitle?: string;
  success: boolean;
  autoEnabled: boolean;
}): Promise<void> {
  resetProgressNotificationThrottle();

  try {
    const reg = await registerNotificationServiceWorker();
    if (reg && typeof reg.getNotifications === 'function') {
      const existing = await reg.getNotifications({ tag: PROGRESS_TAG });
      existing.forEach((n) => {
        try { n.close(); } catch {}
      });
    }
  } catch {}

  if (!params.autoEnabled || getNotificationPermissionStatus() !== 'granted') {
    return;
  }

  const shortTitle = (params.title || 'Media DownloaderZero').slice(0, 56);
  const heading = params.success
    ? 'Unduhan Selesai · DownloaderZero'
    : 'Unduhan Gagal · DownloaderZero';
  const body = params.subtitle
    ? `${shortTitle} — ${params.subtitle}`
    : params.success
      ? `${shortTitle} berhasil disimpan ke perangkat Anda.`
      : `${shortTitle} gagal diunduh. Ketuk untuk membuka kembali.`;

  await emitNotification(heading, {
    body,
    icon: APP_ICON_URL,
    badge: APP_ICON_URL,
    tag: RESULT_TAG,
    silent: false,
    requireInteraction: false,
    data: { url: '/' }
  });
}

export async function showNotificationEnabledWelcome(): Promise<boolean> {
  return emitNotification('Notifikasi Unduhan Aktif', {
    body: 'Anda bisa meninggalkan browser saat mengunduh — kami akan memberi tahu saat selesai.',
    icon: APP_ICON_URL,
    badge: APP_ICON_URL,
    tag: RESULT_TAG,
    silent: false,
    data: { url: '/' }
  });
}
