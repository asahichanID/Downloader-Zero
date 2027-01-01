/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useState, useEffect, useCallback, useRef } from 'react';
import JSZip from 'jszip';
import { BannerDZ } from './components/BannerDZ.tsx';
import { UrlInputCard } from './components/UrlInputCard.tsx';
import { PlatformCards } from './components/PlatformCards.tsx';
import { TipPromoCard } from './components/TipPromoCard.tsx';
import { HistorySection } from './components/HistorySection.tsx';
import { HomeBottomSections } from './components/HomeBottomSections.tsx';
import { BottomNavbar, type TabType } from './components/BottomNavbar.tsx';
import { FormatSelectorModal, type InstantModalStage, type InstantDownloadFileStats } from './components/FormatSelectorModal.tsx';
import { FloatingVideoPlayer } from './components/FloatingVideoPlayer.tsx';
import { FloatingSpotifyPlayer } from './components/FloatingSpotifyPlayer.tsx';
import { FloatingPhotoViewer } from './components/FloatingPhotoViewer.tsx';
import { SupportedPlatformsModal } from './components/SupportedPlatformsModal.tsx';
import { HistoryFullView } from './components/HistoryFullView.tsx';
import { SettingsFullView } from './components/SettingsFullView.tsx';
import { AdminPanelView } from './components/AdminPanelView.tsx';
import { TermsModal } from './components/TermsModal.tsx';
import { BannerSelectorModal, type AnimatedBannerItemState } from './components/BannerSelectorModal.tsx';
import {
  BerandaResultView,
  type BerandaStage,
  type PreparedDownloadPayload
} from './components/BerandaResultView.tsx';

import { detectPlatform, formatDuration, formatBytes, extractMedia, resolveTikTokDownload } from './services/scraper.ts';
import {
  getCachedExtract,
  setCachedExtract,
  getCachedPrepared,
  setCachedPrepared,
  invalidateCacheForUrl
} from './services/mediaCache.ts';
import {
  saveDownloadedMedia,
  getAllHistory,
  deleteHistoryItem,
  clearAllHistory,
  purgeExpiredHistoryItems
} from './services/historyStorage.ts';
import { registerWebViewOnce, logDownloadActivity } from './services/firebase.ts';
import { initAutoRefresh, AUTO_REFRESH_PENDING_KEY } from './services/autoRefresh.ts';
import {
  ANIMATED_BANNER_CATALOG,
  getStoredActiveBanner,
  setStoredActiveBanner,
  loadAnimatedBannerFromPrivateStorage,
  downloadAndPersistAnimatedBanner,
  type AnimatedBannerId,
  type BannerOptionId
} from './services/bannerStorage.ts';
import {
  getNotificationPermissionStatus,
  registerNotificationServiceWorker,
  subscribeNotificationPermissionChange,
  requestChromeNotificationPermission,
  showDownloadProgressNotification,
  showDownloadResultNotification,
  showNotificationEnabledWelcome,
  resetProgressNotificationThrottle
} from './services/notifications.ts';
import { ensureFaststartMp4Blob } from './utils/mp4Compat.ts';
import {
  isDirectCdnVideoUrl,
  isSignedUrlExpired,
  probeDirectCdnAttachment,
  createDownloadToken,
  readDownloadTokenCookie,
  clearDownloadTokenCookie,
  triggerNativeBrowserDownload,
  isYouTubeMusicUrl
} from './utils/directStream.ts';
import type {
  PlatformType,
  MediaType,
  MediaMetadata,
  MediaFormat,
  HistoryItem,
  ServerMode,
  AudioTrack,
  SongInfo,
  UiMode,
  ClipboardPermissionStatus,
  NotificationPermissionStatus,
  TeraboxFile
} from './types/index.ts';

async function withDownloadWebLock<T>(task: () => Promise<T>): Promise<T> {
  if (typeof navigator !== 'undefined' && navigator.locks && typeof navigator.locks.request === 'function') {
    try {
      return await navigator.locks.request('dz-active-download', { mode: 'exclusive' }, () => task());
    } catch {
      return task();
    }
  }
  return task();
}

const PRESERVED_SESSION_KEY = 'dz_preserved_session_v1';

interface PreservedSessionState {
  savedAt: number;
  activeTab: TabType;
  isAdminPanelOpen: boolean;
  url: string;
  selectedPlatform: PlatformType;
  mediaType: MediaType;
  selectedVideoRes: string;
  selectedAudioQuality: string;
  mediaData: MediaMetadata | null;
  isFormatModalOpen: boolean;
  berandaStage: BerandaStage;
  preparedDownload: PreparedDownloadPayload | null;
  selectedTeraboxFileIds: string[];
  selectedSpotifyTrackId: string | null;
  pendingPreparingFormat?: MediaFormat | null;
  pendingExtractOnRestore?: boolean;
}

let cachedInitialSnapshot: PreservedSessionState | null | undefined;
function getInitialPreservedSession(): PreservedSessionState | null {
  if (cachedInitialSnapshot !== undefined) return cachedInitialSnapshot;
  if (typeof window === 'undefined') {
    cachedInitialSnapshot = null;
    return null;
  }
  try {
    const pending = sessionStorage.getItem(AUTO_REFRESH_PENDING_KEY);
    const raw = sessionStorage.getItem(PRESERVED_SESSION_KEY);
    if (pending === '1' && raw) {
      const parsed = JSON.parse(raw) as PreservedSessionState;
      if (parsed && typeof parsed.savedAt === 'number' && Date.now() - parsed.savedAt < 120_000) {
        cachedInitialSnapshot = parsed;
        return parsed;
      }
    }
  } catch {}
  cachedInitialSnapshot = null;
  return null;
}

export default function App() {
  const initialSnap = getInitialPreservedSession();

  // Navigation tab: 'beranda' | 'riwayat' | 'pengaturan'
  const [activeTab, setActiveTab] = useState<TabType>(() => initialSnap?.activeTab || 'beranda');

  // Input and Platform states
  const [url, setUrl] = useState<string>(() => initialSnap?.url || '');
  const [selectedPlatform, setSelectedPlatform] = useState<PlatformType>(() => initialSnap?.selectedPlatform || 'youtube');
  const [mediaType, setMediaType] = useState<MediaType>(() => initialSnap?.mediaType || 'video');

  // Quality selection states
  const [selectedVideoRes, setSelectedVideoRes] = useState<string>(() => initialSnap?.selectedVideoRes || '1080p');
  const [selectedAudioQuality, setSelectedAudioQuality] = useState<string>(() => initialSnap?.selectedAudioQuality || '320');

  // Processing & Download states
  const [isLoading, setIsLoading] = useState<boolean>(false);
  const [berandaStage, setBerandaStage] = useState<BerandaStage>(() => {
    if (initialSnap?.berandaStage === 'preview' && initialSnap.preparedDownload) {
      return 'preview';
    }
    return 'idle';
  });
  const [preparedDownload, setPreparedDownload] = useState<PreparedDownloadPayload | null>(() =>
    initialSnap?.berandaStage === 'preview' ? initialSnap.preparedDownload : null
  );
  const [downloadProgress, setDownloadProgress] = useState<number>(() =>
    initialSnap?.berandaStage === 'preview' ? 100 : 0
  );
  const [downloadStatusText, setDownloadStatusText] = useState<string>('');
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [completedCountdown, setCompletedCountdown] = useState<number>(3);
  const [completedLabel, setCompletedLabel] = useState<string>('');
  const [chromeDownloadHref, setChromeDownloadHref] = useState<string | null>(null);
  const [chromeDownloadFilename, setChromeDownloadFilename] = useState<string | null>(null);
  const [chromeDownloadReferrerPolicy, setChromeDownloadReferrerPolicy] = useState<ReferrerPolicy | undefined>(undefined);
  const [hasTriggeredDownload, setHasTriggeredDownload] = useState<boolean>(false);
  const [directDownloadNotice, setDirectDownloadNotice] = useState<string | null>(null);
  const [directDownloadState, setDirectDownloadState] = useState<'idle' | 'pending' | 'confirmed' | 'timeout'>('idle');
  const [resolvingFormatKey, setResolvingFormatKey] = useState<string | null>(null);
  const downloadPollTimersRef = useRef<Set<number>>(new Set());
  const activeDownloadTokenRef = useRef<string | null>(null);

  useEffect(() => {
    const timers = downloadPollTimersRef.current;
    return () => {
      timers.forEach((id) => window.clearInterval(id));
      timers.clear();
    };
  }, []);
  const [selectedTeraboxFileIds, setSelectedTeraboxFileIds] = useState<string[]>(() => initialSnap?.selectedTeraboxFileIds || []);
  const [selectedSpotifyTrackId, setSelectedSpotifyTrackId] = useState<string | null>(() => initialSnap?.selectedSpotifyTrackId ?? null);
  const [spotifyPlayTrigger, setSpotifyPlayTrigger] = useState<number>(0);
  const [spotifyTrackStatuses, setSpotifyTrackStatuses] = useState<Record<string, 'downloading' | 'done' | 'error'>>({});
  const [teraboxFileStatuses, setTeraboxFileStatuses] = useState<Record<string, 'downloading' | 'done' | 'error'>>({});
  const [photoDownloadStatuses, setPhotoDownloadStatuses] = useState<Record<number, 'downloading' | 'done' | 'error'>>({});

  // Instant Download setting & in-place modal workflow states
  const [instantDownload, setInstantDownload] = useState<boolean>(() => {
    try {
      return localStorage.getItem('dz_instant_download') === '1';
    } catch {
      return false;
    }
  });
  const [autoClipboard, setAutoClipboard] = useState<boolean>(() => {
    try {
      return localStorage.getItem('dz_auto_clipboard') !== '0';
    } catch {
      return true;
    }
  });
  const [clipboardPermission, setClipboardPermission] = useState<ClipboardPermissionStatus>(() => {
    if (typeof navigator !== 'undefined' && navigator.clipboard && typeof navigator.clipboard.readText === 'function') {
      return 'prompt';
    }
    return 'unsupported';
  });
  const [autoClipboardNotice, setAutoClipboardNotice] = useState<PlatformType | null>(null);
  const autoClipboardRef = useRef<boolean>(autoClipboard);
  autoClipboardRef.current = autoClipboard;
  const clipboardPermissionRef = useRef<ClipboardPermissionStatus>(clipboardPermission);
  clipboardPermissionRef.current = clipboardPermission;
  const [autoNotification, setAutoNotification] = useState<boolean>(() => {
    try {
      return localStorage.getItem('dz_auto_notification') !== '0';
    } catch {
      return true;
    }
  });
  const [notificationPermission, setNotificationPermission] = useState<NotificationPermissionStatus>(() =>
    getNotificationPermissionStatus()
  );
  const autoNotificationRef = useRef<boolean>(autoNotification);
  autoNotificationRef.current = autoNotification;
  const isLoadingRef = useRef<boolean>(isLoading);
  isLoadingRef.current = isLoading;
  const activeDownloadInFlightRef = useRef<boolean>(false);
  const activeDownloadAbortRef = useRef<AbortController | null>(null);
  const isDownloadAbortError = (err: unknown): boolean => {
    if (!err || typeof err !== 'object') return false;
    const e = err as { name?: string; message?: string };
    return e.name === 'AbortError' || /cancelled|aborted by user/i.test(String(e.message || ''));
  };
  const createAbortError = (): Error => {
    const err = new Error('Unduhan dibatalkan.');
    err.name = 'AbortError';
    return err;
  };
  const beginDownloadAbortController = (): AbortController => {
    if (activeDownloadAbortRef.current) {
      try {
        activeDownloadAbortRef.current.abort();
      } catch {}
    }
    const ctrl = new AbortController();
    activeDownloadAbortRef.current = ctrl;
    return ctrl;
  };
  const handleCancelDownload = useCallback(() => {
    const ctrl = activeDownloadAbortRef.current;
    activeDownloadAbortRef.current = null;
    activeDownloadInFlightRef.current = false;
    if (ctrl) {
      try {
        ctrl.abort();
      } catch {}
    }
    setTeraboxFileStatuses((prev) => {
      const next: Record<string, 'downloading' | 'done' | 'error'> = {};
      for (const [k, v] of Object.entries(prev)) {
        if (v !== 'downloading') next[k] = v;
      }
      return next;
    });
    setSpotifyTrackStatuses((prev) => {
      const next: Record<string, 'downloading' | 'done' | 'error'> = {};
      for (const [k, v] of Object.entries(prev)) {
        if (v !== 'downloading') next[k] = v;
      }
      return next;
    });
    setPhotoDownloadStatuses((prev) => {
      const next: Record<number, 'downloading' | 'done' | 'error'> = {};
      for (const [k, v] of Object.entries(prev)) {
        if (v !== 'downloading') next[Number(k)] = v;
      }
      return next;
    });
    setDownloadProgress(0);
    setDownloadStatusText('');
    setErrorMessage(null);
    setBerandaStage('preview');
  }, []);
  const lastHandledClipboardRef = useRef<string>('');
  const urlRef = useRef<string>(url);
  urlRef.current = url;
  const berandaStageRef = useRef<BerandaStage>(berandaStage);
  berandaStageRef.current = berandaStage;
  const activeTabRef = useRef<TabType>(activeTab);
  activeTabRef.current = activeTab;
  const clipboardReadInFlightRef = useRef<boolean>(false);
  const gesturePromptAttemptedRef = useRef<boolean>(false);
  const autoClipboardTimerRef = useRef<number | null>(null);
  const [instantStage, setInstantStage] = useState<InstantModalStage>('select');
  const [instantProgress, setInstantProgress] = useState<number>(0);
  const [instantStatusText, setInstantStatusText] = useState<string>('');
  const [instantSelectedLabel, setInstantSelectedLabel] = useState<string>('');
  const [instantCompletedLabel, setInstantCompletedLabel] = useState<string>('');
  const [instantError, setInstantError] = useState<string | null>(null);
  const [instantFileStats, setInstantFileStats] = useState<InstantDownloadFileStats | null>(null);
  const [instantSongInfo, setInstantSongInfo] = useState<SongInfo | null>(null);
  const [instantSongLoading, setInstantSongLoading] = useState<boolean>(false);
  const [berandaSongLoading, setBerandaSongLoading] = useState<boolean>(false);
  const instantStageRef = useRef<InstantModalStage>('select');
  instantStageRef.current = instantStage;
  const songDetectSeqRef = useRef<number>(0);
  const instantActiveStreamRef = useRef<{ media: MediaMetadata; streamUrl: string; audioUrl?: string } | null>(null);

  // Extracted media metadata
  const [mediaData, setMediaData] = useState<MediaMetadata | null>(() => initialSnap?.mediaData || null);

  // Modals state
  const [isFormatModalOpen, setIsFormatModalOpen] = useState<boolean>(() => Boolean(initialSnap?.isFormatModalOpen && initialSnap?.mediaData));
  const [isPlatformsModalOpen, setIsPlatformsModalOpen] = useState<boolean>(false);
  const [isTermsOpen, setIsTermsOpen] = useState<boolean>(false);
  const [termsDefaultTab, setTermsDefaultTab] = useState<'terms' | 'privacy'>('terms');

  // Admin access mode (unlocked via secret access code in Settings Server 1 input)
  const [isAdmin, setIsAdmin] = useState<boolean>(() => {
    try {
      return localStorage.getItem('dz_admin_access') === '1';
    } catch {
      return false;
    }
  });
  const [isAdminPanelOpen, setIsAdminPanelOpen] = useState<boolean>(() => Boolean(initialSnap?.isAdminPanelOpen));

  // Floating Player state (for video or Spotify-style audio)
  const [playingItem, setPlayingItem] = useState<HistoryItem | null>(null);

  // History list & count
  const [historyItems, setHistoryItems] = useState<HistoryItem[]>([]);

  // Refresh history items
  const loadHistory = async () => {
    try {
      await purgeExpiredHistoryItems();
      const items = await getAllHistory();
      setHistoryItems(items);
    } catch (err) {
      console.warn('Load history error:', err);
    }
  };

  const pendingPreparingFormatRef = useRef<MediaFormat | null>(null);
  const latestSessionRef = useRef<PreservedSessionState>({
    savedAt: Date.now(),
    activeTab,
    isAdminPanelOpen,
    url,
    selectedPlatform,
    mediaType,
    selectedVideoRes,
    selectedAudioQuality,
    mediaData,
    isFormatModalOpen,
    berandaStage,
    preparedDownload,
    selectedTeraboxFileIds,
    selectedSpotifyTrackId,
    pendingPreparingFormat: null,
    pendingExtractOnRestore: false
  });

  useEffect(() => {
    latestSessionRef.current = {
      savedAt: Date.now(),
      activeTab,
      isAdminPanelOpen,
      url,
      selectedPlatform,
      mediaType,
      selectedVideoRes,
      selectedAudioQuality,
      mediaData,
      isFormatModalOpen,
      berandaStage,
      preparedDownload,
      selectedTeraboxFileIds,
      selectedSpotifyTrackId,
      pendingPreparingFormat: berandaStage === 'preparing' ? pendingPreparingFormatRef.current : null,
      pendingExtractOnRestore: isLoading
    };
  }, [
    activeTab,
    isAdminPanelOpen,
    url,
    selectedPlatform,
    mediaType,
    selectedVideoRes,
    selectedAudioQuality,
    mediaData,
    isFormatModalOpen,
    berandaStage,
    preparedDownload,
    selectedTeraboxFileIds,
    selectedSpotifyTrackId,
    isLoading
  ]);

  const resumeActionsRef = useRef<{
    resumeExtract: () => void;
    resumeConfirm: (fmt: MediaFormat) => void;
  }>({
    resumeExtract: () => {},
    resumeConfirm: () => {}
  });

  useEffect(() => {
    try {
      sessionStorage.removeItem(AUTO_REFRESH_PENDING_KEY);
      sessionStorage.removeItem(PRESERVED_SESSION_KEY);
    } catch {}

    void registerWebViewOnce();
    void registerNotificationServiceWorker();

    const syncNotificationPermission = () => {
      setNotificationPermission(getNotificationPermissionStatus());
    };
    const unsubscribeNotificationPerm = subscribeNotificationPermissionChange((status) => {
      setNotificationPermission(status);
    });
    window.addEventListener('focus', syncNotificationPermission);
    document.addEventListener('visibilitychange', syncNotificationPermission);

    let gestureNotificationArmed = false;
    const triggerNotificationGestureFallback = () => {
      if (!gestureNotificationArmed) return;
      gestureNotificationArmed = false;
      window.removeEventListener('pointerdown', triggerNotificationGestureFallback, true);
      window.removeEventListener('keydown', triggerNotificationGestureFallback, true);
      if (!autoNotificationRef.current || getNotificationPermissionStatus() !== 'default') return;
      void requestChromeNotificationPermission().then((status) => {
        setNotificationPermission(status);
        if (status === 'granted') {
          void showNotificationEnabledWelcome();
        }
      });
    };

    if (autoNotificationRef.current && getNotificationPermissionStatus() === 'default') {
      void requestChromeNotificationPermission().then((status) => {
        setNotificationPermission(status);
        if (status === 'default' && autoNotificationRef.current) {
          gestureNotificationArmed = true;
          window.addEventListener('pointerdown', triggerNotificationGestureFallback, { capture: true, once: true });
          window.addEventListener('keydown', triggerNotificationGestureFallback, { capture: true, once: true });
        }
      });
    }

    const stopAutoRefresh = initAutoRefresh({
      isDownloading: () =>
        activeDownloadInFlightRef.current ||
        isLoadingRef.current ||
        latestSessionRef.current.berandaStage === 'preparing' ||
        latestSessionRef.current.berandaStage === 'downloading' ||
        latestSessionRef.current.berandaStage === 'completed' ||
        instantStageRef.current === 'processing',
      onBeforeReload: () => {
        try {
          sessionStorage.setItem(
            PRESERVED_SESSION_KEY,
            JSON.stringify({
              ...latestSessionRef.current,
              savedAt: Date.now()
            })
          );
        } catch {}
      }
    });

    if (initialSnap?.pendingPreparingFormat && initialSnap.mediaData) {
      const fmt = initialSnap.pendingPreparingFormat;
      window.setTimeout(() => resumeActionsRef.current.resumeConfirm(fmt), 50);
    } else if (initialSnap?.pendingExtractOnRestore && initialSnap.url) {
      window.setTimeout(() => resumeActionsRef.current.resumeExtract(), 50);
    }

    loadHistory();
    const handleUpdate = () => loadHistory();
    window.addEventListener('dz_history_updated', handleUpdate);
    const expiryTimer = window.setInterval(() => {
      loadHistory();
    }, 60_000);
    return () => {
      stopAutoRefresh();
      unsubscribeNotificationPerm();
      gestureNotificationArmed = false;
      window.removeEventListener('pointerdown', triggerNotificationGestureFallback, true);
      window.removeEventListener('keydown', triggerNotificationGestureFallback, true);
      window.removeEventListener('focus', syncNotificationPermission);
      document.removeEventListener('visibilitychange', syncNotificationPermission);
      window.removeEventListener('dz_history_updated', handleUpdate);
      window.clearInterval(expiryTimer);
    };
  }, []);

  // UI Mode setting ('new' = Tampilan Baru non-neon, 'old' = Tampilan Lama pre-redesign)
  const [uiMode, setUiMode] = useState<UiMode>(() => {
    try {
      const saved = localStorage.getItem('dz_ui_mode');
      return saved === 'old' ? 'old' : 'new';
    } catch {
      return 'new';
    }
  });

  // Theme setting with persistent localStorage (defaults to light/white mode)
  const [isDark, setIsDark] = useState<boolean>(() => {
    try {
      const userSet = localStorage.getItem('dz_theme_user') === '1';
      const saved = localStorage.getItem('dz_theme');
      return userSet && saved === 'dark';
    } catch {
      return false;
    }
  });

  useEffect(() => {
    const root = document.documentElement;
    root.setAttribute('data-ui-mode', uiMode);
    try {
      if (localStorage.getItem('dz_theme_user') === '1') {
        localStorage.setItem('dz_theme', isDark ? 'dark' : 'light');
      }
      localStorage.setItem('dz_ui_mode', uiMode);
    } catch (e) {
      console.warn('Theme storage error:', e);
    }

    const isNewUi = uiMode === 'new';
    if (isDark) {
      root.classList.add('dark');
      root.classList.remove('light');
      document.body.className = isNewUi
        ? 'bg-[#111827] text-slate-100 antialiased min-h-screen selection:bg-blue-500/30 selection:text-blue-200'
        : 'bg-[#050B18] text-slate-100 antialiased min-h-screen selection:bg-cyan-500/30 selection:text-cyan-200';
    } else {
      root.classList.remove('dark');
      root.classList.add('light');
      document.body.className = isNewUi
        ? 'bg-slate-50 text-slate-900 antialiased min-h-screen selection:bg-blue-500/20 selection:text-blue-900'
        : 'bg-[#f0f4fa] text-slate-900 antialiased min-h-screen selection:bg-cyan-500/30 selection:text-cyan-800';
    }
  }, [isDark, uiMode]);

  // Server mode selection ('auto' | 'server1' | 'server2')
  const [serverMode, setServerMode] = useState<ServerMode>(() => {
    try {
      const saved = localStorage.getItem('dz_server_mode');
      if (saved === 'server1' || saved === 'server2' || saved === 'auto') {
        return saved;
      }
      return 'auto';
    } catch {
      return 'auto';
    }
  });
  const [isServer1Limited, setIsServer1Limited] = useState<boolean>(false);

  const refreshNeoxrStatus = useCallback(async (force = false, customKeyOverride?: string) => {
    try {
      const activeCustomKey =
        typeof customKeyOverride === 'string'
          ? customKeyOverride.trim()
          : (localStorage.getItem('dz_neoxr_api_key') || '').trim();
      const qs = new URLSearchParams();
      if (activeCustomKey) qs.set('apiKey', activeCustomKey);
      if (force) qs.set('force', '1');
      const res = await fetch(`/api/neoxr-status${qs.toString() ? `?${qs.toString()}` : ''}`);
      if (res.ok) {
        const data = await res.json();
        if (data && data.success) {
          const limited = Boolean(data.isLimited);
          setIsServer1Limited(limited);
          return limited;
        }
      }
    } catch {}
    return undefined;
  }, []);

  useEffect(() => {
    void refreshNeoxrStatus();
  }, [refreshNeoxrStatus]);

  useEffect(() => {
    if (activeTab === 'pengaturan' && !isAdminPanelOpen) {
      void refreshNeoxrStatus();
    }
  }, [activeTab, isAdminPanelOpen, refreshNeoxrStatus]);

  // If Server 1 API is at limit, allow inspecting/configuring Server 1 inside Settings,
  // but automatically switch to Server 2 whenever user leaves Settings or is elsewhere.
  useEffect(() => {
    const isInsideSettings = activeTab === 'pengaturan' && !isAdminPanelOpen;
    if (!isInsideSettings && isServer1Limited && serverMode === 'server1') {
      setServerMode('server2');
      try {
        localStorage.setItem('dz_server_mode', 'server2');
        window.dispatchEvent(new CustomEvent('dz_server_mode_changed', { detail: 'server2' }));
      } catch {}
    }
  }, [activeTab, isAdminPanelOpen, isServer1Limited, serverMode]);

  useEffect(() => {
    const handleServerModeChange = (e: any) => {
      const newMode = e.detail;
      if (newMode === 'auto' || newMode === 'server1' || newMode === 'server2') {
        setServerMode(newMode);
      }
    };
    window.addEventListener('dz_server_mode_changed', handleServerModeChange);
    return () => window.removeEventListener('dz_server_mode_changed', handleServerModeChange);
  }, []);

  // Banner selection ('default' PNG vs animated videos stored permanently in private browser storage)
  const [activeBanner, setActiveBanner] = useState<BannerOptionId>(() => getStoredActiveBanner());
  const [isBannerModalOpen, setIsBannerModalOpen] = useState<boolean>(false);
  const [bannerAssets, setBannerAssets] = useState<Record<AnimatedBannerId, AnimatedBannerItemState>>({
    lily_wuwa: {
      isDownloaded: false,
      url: null,
      sizeBytes: null,
      isBusy: false,
      phase: null,
      progress: 0,
      loadedBytes: 0,
      totalBytes: 0,
      error: null
    },
    wuthering_waves: {
      isDownloaded: false,
      url: null,
      sizeBytes: null,
      isBusy: false,
      phase: null,
      progress: 0,
      loadedBytes: 0,
      totalBytes: 0,
      error: null
    }
  });
  const bannerObjectUrlsRef = useRef<Partial<Record<AnimatedBannerId, string>>>({});

  useEffect(() => {
    let cancelled = false;
    const ids: AnimatedBannerId[] = ['lily_wuwa', 'wuthering_waves'];

    void Promise.all(
      ids.map(async (id) => ({
        id,
        res: await loadAnimatedBannerFromPrivateStorage(id)
      }))
    ).then((results) => {
      if (cancelled) return;
      const loadedMap = new Map<AnimatedBannerId, { url: string; sizeBytes: number }>();

      for (const { id, res } of results) {
        if (res) {
          const urlObj = URL.createObjectURL(res.blob);
          const prevUrl = bannerObjectUrlsRef.current[id];
          if (prevUrl) {
            try { URL.revokeObjectURL(prevUrl); } catch {}
          }
          bannerObjectUrlsRef.current[id] = urlObj;
          loadedMap.set(id, { url: urlObj, sizeBytes: res.sizeBytes });
        }
      }

      if (loadedMap.size > 0) {
        setBannerAssets((prev) => {
          const next = { ...prev };
          for (const [id, info] of loadedMap.entries()) {
            next[id] = {
              ...prev[id],
              isDownloaded: true,
              url: info.url,
              sizeBytes: info.sizeBytes
            };
          }
          return next;
        });
      }

      setActiveBanner((prev) => {
        if (prev !== 'default' && !loadedMap.has(prev)) {
          setStoredActiveBanner('default');
          return 'default';
        }
        return prev;
      });
    });

    return () => {
      cancelled = true;
      for (const id of ids) {
        const u = bannerObjectUrlsRef.current[id];
        if (u) {
          try { URL.revokeObjectURL(u); } catch {}
          delete bannerObjectUrlsRef.current[id];
        }
      }
    };
  }, []);

  // Auto-return to initial Beranda view 3 seconds after download completes (only counts down while visible)
  useEffect(() => {
    if (berandaStage !== 'completed') return;

    let remaining = 3;
    setCompletedCountdown(3);

    const interval = window.setInterval(() => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
        return;
      }
      remaining -= 1;
      if (remaining > 0) {
        setCompletedCountdown(remaining);
      } else {
        window.clearInterval(interval);
        resetProgressNotificationThrottle();
        setBerandaStage('idle');
        setPreparedDownload(null);
        setMediaData(null);
        setUrl('');
        setDownloadProgress(0);
        setDownloadStatusText('');
        setErrorMessage(null);
        setCompletedLabel('');
        setChromeDownloadHref(null);
        setChromeDownloadFilename(null);
        setSelectedTeraboxFileIds([]);
        setSelectedSpotifyTrackId(null);
      }
    }, 1000);

    return () => {
      window.clearInterval(interval);
    };
  }, [berandaStage]);

  const finishInstantDownloadReset = useCallback(() => {
    songDetectSeqRef.current++;
    instantActiveStreamRef.current = null;
    setIsFormatModalOpen(false);
    setInstantStage('select');
    setInstantProgress(0);
    setInstantStatusText('');
    setInstantSelectedLabel('');
    setInstantCompletedLabel('');
    setInstantError(null);
    setInstantFileStats(null);
    setInstantSongInfo(null);
    setInstantSongLoading(false);
    setBerandaStage('idle');
    setPreparedDownload(null);
    setMediaData(null);
    setUrl('');
    setDownloadProgress(0);
    setDownloadStatusText('');
    setErrorMessage(null);
    setCompletedLabel('');
    setChromeDownloadHref(null);
    setChromeDownloadFilename(null);
    setSelectedTeraboxFileIds([]);
    setSelectedSpotifyTrackId(null);
  }, []);

  const extractCleanUrl = (raw: string): string => {
    const trimmed = (raw || '').trim();
    const match = trimmed.match(/https?:\/\/[^\s<>"'`]+/i);
    return match ? match[0].replace(/[),.;!?]+$/, '') : trimmed;
  };

  // Handle URL change with auto platform detection (NO auto-select badge text!)
  const handleUrlChange = useCallback((newUrl: string) => {
    const hasShareText = /\s+https?:\/\//i.test(newUrl) || /https?:\/\/\S+\s+/i.test(newUrl);
    const cleaned = hasShareText ? extractCleanUrl(newUrl) : newUrl;
    setUrl(cleaned);
    setErrorMessage(null);
    if (!cleaned.trim()) {
      setAutoClipboardNotice(null);
    }

    if (cleaned.trim()) {
      const detected = detectPlatform(cleaned);
      if (detected !== 'unknown') {
        setSelectedPlatform(detected);
        if (detected === 'spotify') {
          setMediaType('audio');
        }
      }
    }
  }, []);

  const showAutoClipboardNotice = useCallback((platform: PlatformType) => {
    if (autoClipboardTimerRef.current) {
      window.clearTimeout(autoClipboardTimerRef.current);
      autoClipboardTimerRef.current = null;
    }
    setAutoClipboardNotice(platform);
    autoClipboardTimerRef.current = window.setTimeout(() => {
      setAutoClipboardNotice(null);
      autoClipboardTimerRef.current = null;
    }, 4500);
  }, []);

  const scanClipboardForSupportedUrl = useCallback(async (options?: { force?: boolean; userInitiated?: boolean; surfaceBlockedHint?: boolean }): Promise<boolean> => {
    if (!options?.userInitiated && !autoClipboardRef.current) {
      return false;
    }
    if (typeof navigator === 'undefined' || !navigator.clipboard || typeof navigator.clipboard.readText !== 'function') {
      setClipboardPermission('unsupported');
      clipboardPermissionRef.current = 'unsupported';
      if (options?.surfaceBlockedHint) {
        setErrorMessage('Browser ini tidak mendukung akses papan klip otomatis. Ketuk kotak link lalu tempel secara manual.');
      }
      return false;
    }
    if (!options?.userInitiated && clipboardPermissionRef.current !== 'granted') {
      return false;
    }
    if (!options?.userInitiated && typeof document !== 'undefined' && !document.hasFocus()) {
      return false;
    }
    if (clipboardReadInFlightRef.current) {
      return false;
    }

    clipboardReadInFlightRef.current = true;
    try {
      const rawText = await navigator.clipboard.readText();
      setClipboardPermission('granted');
      clipboardPermissionRef.current = 'granted';
      gesturePromptAttemptedRef.current = false;

      if (!autoClipboardRef.current && !options?.force) {
        return false;
      }

      const cleaned = extractCleanUrl(rawText || '');
      if (!cleaned || !/^https?:\/\//i.test(cleaned)) {
        return false;
      }
      const detected = detectPlatform(cleaned);
      if (detected === 'unknown') {
        return false;
      }

      if (berandaStageRef.current === 'idle') {
        const currentUrlTrimmed = urlRef.current.trim();
        const isNewClipboardUrl = Boolean(options?.force) || cleaned !== lastHandledClipboardRef.current;
        const canReplaceInput =
          !currentUrlTrimmed ||
          currentUrlTrimmed === lastHandledClipboardRef.current ||
          Boolean(options?.force);

        if (isNewClipboardUrl && canReplaceInput) {
          lastHandledClipboardRef.current = cleaned;
          handleUrlChange(cleaned);
          showAutoClipboardNotice(detected);
          return true;
        }
      }
      return false;
    } catch (err: any) {
      let resolvedState: ClipboardPermissionStatus = clipboardPermissionRef.current;
      let queried = false;
      try {
        if (navigator.permissions && typeof navigator.permissions.query === 'function') {
          const perm = await navigator.permissions.query({ name: 'clipboard-read' as PermissionName });
          resolvedState = perm.state === 'granted' || perm.state === 'denied' ? perm.state : 'prompt';
          queried = true;
        }
      } catch {}

      if (!queried && options?.userInitiated && err?.name === 'NotAllowedError') {
        resolvedState = 'denied';
      }

      setClipboardPermission(resolvedState);
      clipboardPermissionRef.current = resolvedState;

      if (options?.surfaceBlockedHint && resolvedState === 'denied') {
        setErrorMessage('Izin papan klip sedang diblokir Chrome. Ketuk ikon pengaturan/gembok di address bar Chrome lalu aktifkan Papan Klip (Clipboard), atau tempel langsung ke kotak input.');
      }
      return false;
    } finally {
      clipboardReadInFlightRef.current = false;
    }
  }, [handleUrlChange, showAutoClipboardNotice]);

  useEffect(() => {
    if (typeof navigator === 'undefined' || !navigator.clipboard || typeof navigator.clipboard.readText !== 'function') {
      setClipboardPermission('unsupported');
      clipboardPermissionRef.current = 'unsupported';
      return;
    }

    let permStatus: PermissionStatus | null = null;
    let isDisposed = false;

    const syncPermissionsAndScan = async () => {
      try {
        if (navigator.permissions && typeof navigator.permissions.query === 'function') {
          permStatus = await navigator.permissions.query({ name: 'clipboard-read' as PermissionName });
          if (isDisposed) return;
          const initialState: ClipboardPermissionStatus =
            permStatus.state === 'granted' || permStatus.state === 'denied' ? permStatus.state : 'prompt';
          setClipboardPermission(initialState);
          clipboardPermissionRef.current = initialState;

          permStatus.onchange = () => {
            if (!permStatus || isDisposed) return;
            const updatedState: ClipboardPermissionStatus =
              permStatus.state === 'granted' || permStatus.state === 'denied' ? permStatus.state : 'prompt';
            setClipboardPermission(updatedState);
            clipboardPermissionRef.current = updatedState;
            if (updatedState === 'granted' && autoClipboardRef.current) {
              void scanClipboardForSupportedUrl({ force: true });
            }
          };

          if (initialState === 'granted' && autoClipboardRef.current) {
            void scanClipboardForSupportedUrl();
          }
          return;
        }
      } catch {}
    };

    void syncPermissionsAndScan();

    const handleWindowFocus = () => {
      gesturePromptAttemptedRef.current = false;
      if (autoClipboardRef.current && clipboardPermissionRef.current === 'granted') {
        void scanClipboardForSupportedUrl();
      }
    };

    const handleVisibilityChange = () => {
      if (document.visibilityState === 'visible') {
        gesturePromptAttemptedRef.current = false;
        if (autoClipboardRef.current && clipboardPermissionRef.current === 'granted') {
          void scanClipboardForSupportedUrl();
        }
      }
    };

    window.addEventListener('focus', handleWindowFocus);
    document.addEventListener('visibilitychange', handleVisibilityChange);

    return () => {
      isDisposed = true;
      if (permStatus) {
        permStatus.onchange = null;
      }
      if (autoClipboardTimerRef.current) {
        window.clearTimeout(autoClipboardTimerRef.current);
        autoClipboardTimerRef.current = null;
      }
      window.removeEventListener('focus', handleWindowFocus);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
    };
  }, [scanClipboardForSupportedUrl]);

  useEffect(() => {
    if (autoClipboard && berandaStage === 'idle' && clipboardPermission === 'granted') {
      void scanClipboardForSupportedUrl();
    }
  }, [autoClipboard, berandaStage, activeTab, clipboardPermission, scanClipboardForSupportedUrl]);

  const handleClearUrlInput = useCallback(() => {
    const existing = extractCleanUrl(urlRef.current) || urlRef.current.trim();
    if (existing) {
      lastHandledClipboardRef.current = existing;
    }
    setUrl('');
    setAutoClipboardNotice(null);
    setErrorMessage(null);
  }, []);

  const handleManualPasteSuccess = useCallback((cleanUrl: string) => {
    if (cleanUrl) {
      lastHandledClipboardRef.current = cleanUrl;
    }
    setClipboardPermission('granted');
    clipboardPermissionRef.current = 'granted';
    gesturePromptAttemptedRef.current = false;
    setAutoClipboardNotice(null);
  }, []);

  const handleManualPasteError = useCallback(async (err: unknown) => {
    let nextState: ClipboardPermissionStatus = clipboardPermissionRef.current;
    let queried = false;
    try {
      if (navigator.permissions && typeof navigator.permissions.query === 'function') {
        const perm = await navigator.permissions.query({ name: 'clipboard-read' as PermissionName });
        nextState = perm.state === 'granted' || perm.state === 'denied' ? perm.state : 'prompt';
        queried = true;
      }
    } catch {}

    const errName = (err as any)?.name || '';
    if (!queried && (errName === 'NotAllowedError' || errName === 'SecurityError')) {
      nextState = 'denied';
    } else if (typeof navigator === 'undefined' || !navigator.clipboard?.readText) {
      nextState = 'unsupported';
    }

    setClipboardPermission(nextState);
    clipboardPermissionRef.current = nextState;

    if (nextState === 'denied') {
      setErrorMessage('Browser memblokir tombol Tempel otomatis. Aktifkan izin Clipboard di pengaturan situs Chrome (ikon gembok di address bar), atau ketuk tahan kotak link lalu pilih Tempel.');
    } else {
      setErrorMessage('Tidak dapat membaca papan klip otomatis. Silakan ketuk tahan kotak link di atas lalu pilih Tempel secara manual.');
    }
  }, []);

  const handleEmptyClipboard = useCallback(() => {
    setErrorMessage('Papan klip sedang kosong. Salin tautan video, audio, atau foto terlebih dahulu lalu ketuk Tempel.');
  }, []);

  const handleInputClickForClipboard = useCallback(() => {
    if (!autoClipboardRef.current || clipboardPermissionRef.current !== 'prompt') return;
    if (gesturePromptAttemptedRef.current) return;
    gesturePromptAttemptedRef.current = true;
    void scanClipboardForSupportedUrl({ force: true, userInitiated: true });
  }, [scanClipboardForSupportedUrl]);

  const handleRequestClipboardPermission = useCallback(() => {
    gesturePromptAttemptedRef.current = true;
    void scanClipboardForSupportedUrl({ force: true, userInitiated: true, surfaceBlockedHint: true });
  }, [scanClipboardForSupportedUrl]);

  // Helper to map MediaFormat to loader.to format
  const mapFormatForLoader = (fmt: MediaFormat): string => {
    if (fmt.type === 'audio') return 'mp3';
    const id = (fmt.id || '').toLowerCase();
    const res = (fmt.resolution || '').toLowerCase();
    const qual = (fmt.quality || '').toLowerCase();

    if (res === 'original' || id.includes('original')) {
      return 'original';
    }
    // Check 2K / 1440p explicitly first so 2K never gets overridden by 4K
    if (res === '2k' || res.includes('1440') || id.includes('1440') || id === 'tt-2k' || qual.includes('1440') || qual.includes('2k')) {
      return '1440';
    }
    if (id.includes('2160') || res.includes('2160') || res === '4k' || qual.includes('2160') || qual.includes('4k')) {
      return '2160';
    }
    if (id.includes('1080') || res.includes('1080') || qual.includes('1080')) {
      return '1080';
    }
    if (id.includes('720') || res.includes('720') || qual.includes('720')) {
      return '720';
    }
    if (id.includes('480') || res.includes('480') || qual.includes('480')) {
      return '480';
    }
    if (id.includes('360') || res.includes('360') || qual.includes('360')) {
      return '360';
    }
    return res.replace(/p$/i, '') || '1080';
  };

  const buildProxyHref = (
    targetUrl: string,
    filename: string,
    meta: MediaMetadata,
    inline: boolean,
    trackOverride?: AudioTrack,
    formatOverride?: MediaFormat
  ): string => {
    let href = `/api/proxy-download?url=${encodeURIComponent(targetUrl)}&filename=${encodeURIComponent(filename)}&platform=${encodeURIComponent(meta.platform)}&sourceUrl=${encodeURIComponent(meta.url)}&server=${encodeURIComponent(serverMode)}`;
    if (inline) {
      href += '&inline=1';
    }
    if (formatOverride?.resolution) {
      href += `&res=${encodeURIComponent(formatOverride.resolution)}`;
    }
    if (
      formatOverride?.resolution?.toLowerCase() === 'original' ||
      formatOverride?.id?.toLowerCase().includes('original')
    ) {
      href += '&original=1';
    }
    const bitrateMatch =
      (formatOverride?.resolution || '').match(/(320|256|192|128|64)/) ||
      (formatOverride?.quality || '').match(/(320|256|192|128|64)\s*k/i) ||
      (formatOverride?.id || '').match(/(320|256|192|128|64)/) ||
      String(selectedAudioQuality || '').match(/(320|256|192|128|64)/);
    const bitrate = bitrateMatch ? `${bitrateMatch[1]}k` : (meta.platform === 'spotify' ? '320k' : '192k');

    if (meta.platform === 'spotify') {
      const customKey = localStorage.getItem('dz_neoxr_api_key') || '';
      const tTitle = trackOverride?.title || meta.title || '';
      const tArtist = trackOverride?.artist || meta.author || '';
      const tAlbum = trackOverride?.album || meta.album || '';
      const tGenre = trackOverride?.genre || meta.genre || 'Pop';
      const tYear = trackOverride?.releaseDate || meta.releaseDate || '';
      const tCover = trackOverride?.thumbnail || meta.thumbnail || '';
      const tDuration = trackOverride?.duration || meta.duration || 0;
      href += `&bitrate=${encodeURIComponent(bitrate)}&title=${encodeURIComponent(tTitle)}&artist=${encodeURIComponent(tArtist)}&album=${encodeURIComponent(tAlbum)}&genre=${encodeURIComponent(tGenre)}&year=${encodeURIComponent(tYear)}&cover=${encodeURIComponent(tCover)}&duration=${tDuration}&apiKey=${encodeURIComponent(customKey)}`;
    } else if (formatOverride?.type === 'audio' || filename.toLowerCase().endsWith('.mp3')) {
      href += `&bitrate=${encodeURIComponent(bitrate)}&title=${encodeURIComponent(meta.title || '')}&artist=${encodeURIComponent(meta.author || '')}`;
    } else if (formatOverride?.dashAudioUrl && formatOverride.dashAudioUrl.startsWith('http')) {
      href += `&audioUrl=${encodeURIComponent(formatOverride.dashAudioUrl)}`;
    }
    return href;
  };

  const getMimeTypeForExtension = (ext: string): string => {
    switch (ext.toLowerCase()) {
      case 'mp4':
        return 'video/mp4';
      case 'webm':
        return 'video/webm';
      case 'mp3':
        return 'audio/mpeg';
      case 'm4a':
        return 'audio/mp4';
      case 'jpg':
      case 'jpeg':
        return 'image/jpeg';
      case 'png':
        return 'image/png';
      case 'zip':
        return 'application/zip';
      default:
        return 'application/octet-stream';
    }
  };

  const isChunkHtmlOrJsonError = (chunk: Uint8Array): string | null => {
    const head = new TextDecoder('utf-8', { fatal: false })
      .decode(chunk.subarray(0, 512))
      .replace(/^\uFEFF/, '')
      .trim();
    if (
      /^<!doctype\s+html/i.test(head) ||
      /^<html[\s>]/i.test(head) ||
      /^<head[\s>]/i.test(head) ||
      /^<script[\s>]/i.test(head) ||
      /^<!--/.test(head) ||
      head.includes('accounts.google.com')
    ) {
      return 'Server mengembalikan halaman HTML, bukan berkas media asli. Silakan coba lagi.';
    }
    if (head.startsWith('{') && (head.includes('"success":false') || head.includes('"error"'))) {
      try {
        const parsed = JSON.parse(head);
        if (parsed?.error) return String(parsed.error);
      } catch {}
      return 'Server gagal menyiapkan berkas media asli.';
    }
    return null;
  };

  const fetchVerifiedMediaBlob = async (
    downloadHref: string,
    expectedExt: string,
    options?: {
      startPct?: number;
      endPct?: number;
      onProgress?: (pct: number) => void;
      onStatusText?: (text: string) => void;
      signal?: AbortSignal;
    }
  ): Promise<Blob> => {
    const startPct = options?.startPct ?? 12;
    const endPct = options?.endPct ?? 97;
    const onProgress = options?.onProgress;
    const onStatusText = options?.onStatusText;
    const externalSignal = options?.signal;
    const mimeType = getMimeTypeForExtension(expectedExt);
    const normalizedExt = expectedExt.toLowerCase().replace(/^\./, '');

    if (externalSignal?.aborted) {
      throw createAbortError();
    }

    const attemptDownload = async (attemptHref: string): Promise<Blob> => {
      const reqAbort = new AbortController();
      let didTimeoutHeader = false;
      const onExternalAbort = () => {
        try {
          reqAbort.abort();
        } catch {}
      };
      if (externalSignal) {
        if (externalSignal.aborted) {
          throw createAbortError();
        }
        externalSignal.addEventListener('abort', onExternalAbort, { once: true });
      }
      const headerTimer = window.setTimeout(() => {
        didTimeoutHeader = true;
        reqAbort.abort();
      }, 22000);

      try {
        let res: Response;
        try {
          res = await fetch(attemptHref, { credentials: 'same-origin', signal: reqAbort.signal });
        } catch (fetchErr: any) {
          window.clearTimeout(headerTimer);
          if (externalSignal?.aborted) {
            throw createAbortError();
          }
          if (didTimeoutHeader) {
            throw Object.assign(
              new Error('Server sumber lambat merespon. Mencoba jalur alternatif...'),
              { httpStatus: 504, isClientHeaderTimeout: true }
            );
          }
          throw fetchErr;
        }
        window.clearTimeout(headerTimer);

        const rawCt = (res.headers.get('content-type') || '').toLowerCase();

        if (!res.ok) {
          let serverMsg = `Gagal mengunduh berkas dari server (HTTP ${res.status}).`;
          if (rawCt.includes('application/json')) {
            try {
              const errJson = await res.json();
              if (errJson?.error) serverMsg = String(errJson.error);
            } catch {}
          }
          throw Object.assign(new Error(serverMsg), { httpStatus: res.status });
        }

        if (rawCt.includes('text/html') || rawCt.includes('application/xhtml+xml')) {
          throw Object.assign(new Error('Respon server berupa halaman HTML, bukan berkas media asli. Silakan coba lagi.'), { retryable: true });
        }
        if (rawCt.includes('application/json')) {
          let jsonErrMsg = 'Server mengembalikan data JSON, bukan berkas media.';
          try {
            const errJson = await res.json();
            if (errJson?.error) jsonErrMsg = String(errJson.error);
          } catch {}
          throw Object.assign(new Error(jsonErrMsg), { retryable: true });
        }

        const contentLen = Number(res.headers.get('content-length') || 0);
        const reader = res.body?.getReader();

        if (!reader) {
          const fallbackBuf = new Uint8Array(await res.arrayBuffer());
          if (externalSignal?.aborted) throw createAbortError();
          if (fallbackBuf.byteLength < 256) {
            throw Object.assign(new Error('Berkas media dari server kosong atau rusak.'), { retryable: true });
          }
          const errSig = isChunkHtmlOrJsonError(fallbackBuf);
          if (errSig) throw Object.assign(new Error(errSig), { retryable: true });
          const rawBlob = new Blob([fallbackBuf], { type: mimeType });
          return normalizedExt === 'mp4' ? await ensureFaststartMp4Blob(rawBlob) : rawBlob;
        }

        const chunks: BlobPart[] = [];
        let received = 0;
        let checkedFirstChunk = false;

        while (true) {
          if (externalSignal?.aborted) {
            try { await reader.cancel(); } catch {}
            throw createAbortError();
          }
          const { done, value } = await reader.read();
          if (externalSignal?.aborted) {
            try { await reader.cancel(); } catch {}
            throw createAbortError();
          }
          if (done) break;
          if (!value || value.byteLength === 0) continue;

          if (!checkedFirstChunk) {
            checkedFirstChunk = true;
            const errSig = isChunkHtmlOrJsonError(value);
            if (errSig) {
              try { await reader.cancel(); } catch {}
              throw Object.assign(new Error(errSig), { retryable: true });
            }
          }

          chunks.push(value);
          received += value.byteLength;

          if (onProgress) {
            if (contentLen > 0) {
              const ratio = Math.min(1, received / contentLen);
              onProgress(Math.round(startPct + ratio * (endPct - startPct)));
            } else {
              const approxRatio = 1 - Math.exp(-received / (4 * 1024 * 1024));
              onProgress(Math.round(startPct + approxRatio * (endPct - startPct)));
            }
          }
          if (onStatusText) {
            if (contentLen > 0) {
              const pctVal = Math.min(99, Math.round((received / contentLen) * 100));
              onStatusText(`Mengunduh berkas asli... ${pctVal}% (${formatBytes(received)})`);
            } else {
              onStatusText(`Mengunduh berkas asli... ${formatBytes(received)}`);
            }
          }
        }

        if (received < 256) {
          throw Object.assign(new Error('Berkas media dari server kosong atau tidak lengkap.'), { retryable: true });
        }

        const rawBlob = new Blob(chunks, { type: mimeType });
        return normalizedExt === 'mp4' ? await ensureFaststartMp4Blob(rawBlob) : rawBlob;
      } finally {
        window.clearTimeout(headerTimer);
        if (externalSignal) {
          externalSignal.removeEventListener('abort', onExternalAbort);
        }
      }
    };

    const maxAttempts = 2;
    let lastError: any = null;
    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      if (externalSignal?.aborted) {
        throw createAbortError();
      }
      try {
        let targetHref = downloadHref;
        if (attempt > 0) {
          if (/[?&]server=server[12]\b/i.test(targetHref)) {
            targetHref = targetHref.replace(/([?&]server=)server[12]\b/i, '$1auto');
          }
          targetHref = `${targetHref}${targetHref.includes('?') ? '&' : '?'}_rt=${attempt}`;
        }
        return await attemptDownload(targetHref);
      } catch (err: any) {
        if (externalSignal?.aborted || isDownloadAbortError(err)) {
          throw createAbortError();
        }
        lastError = err;
        const status = Number(err?.httpStatus || 0);
        const isServer504Timeout = status === 504 && !err?.isClientHeaderTimeout;
        const isClientPermanentError = status === 400 || status === 401 || status === 404 || status === 413 || status === 422 || isServer504Timeout;
        if (attempt < maxAttempts - 1 && !isClientPermanentError) {
          if (onStatusText) {
            onStatusText('Mencoba jalur server cadangan...');
          }
          await new Promise((r) => setTimeout(r, 400));
          continue;
        }
        throw err;
      }
    }
    throw lastError || new Error('Gagal mengunduh berkas dari tautan sumber.');
  };

  const triggerBlobDownload = (blob: Blob, filename: string) => {
    const blobUrl = URL.createObjectURL(blob);
    const dlLink = document.createElement('a');
    dlLink.style.display = 'none';
    dlLink.href = blobUrl;
    dlLink.download = filename;
    document.body.appendChild(dlLink);
    dlLink.click();
    setTimeout(() => {
      try {
        document.body.removeChild(dlLink);
        URL.revokeObjectURL(blobUrl);
      } catch {}
    }, 30000);
  };

  const runUnifiedSongDetection = useCallback(async ({
    media,
    streamUrl,
    audioUrl,
    forceAudioScan = false,
    forInstant = false
  }: {
    media: MediaMetadata;
    streamUrl?: string;
    audioUrl?: string;
    forceAudioScan?: boolean;
    forInstant?: boolean;
  }): Promise<SongInfo | null> => {
    if (!media || media.platform === 'spotify') {
      return media?.songInfo || null;
    }

    const seq = ++songDetectSeqRef.current;
    if (forInstant) {
      setInstantSongLoading(true);
    } else {
      setBerandaSongLoading(true);
    }

    try {
      const res = await fetch('/api/detect-song', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          sourceUrl: media.url,
          streamUrl: streamUrl || '',
          audioUrl: audioUrl || '',
          platform: media.platform,
          title: media.title || '',
          author: media.author || '',
          metadataSongHint: media.songInfo,
          forceAudioScan
        })
      });
      if (!res.ok) return null;
      const json = await res.json();
      if (!json?.success || !json?.songInfo) return null;
      const detected: SongInfo = json.songInfo;

      if (seq !== songDetectSeqRef.current) {
        return detected;
      }

      if (forInstant) {
        setInstantSongInfo(detected);
      }
      setMediaData((prev) => (prev && prev.url === media.url ? { ...prev, songInfo: detected } : prev));
      setPreparedDownload((prev) =>
        prev && prev.media.url === media.url
          ? { ...prev, media: { ...prev.media, songInfo: detected } }
          : prev
      );
      return detected;
    } catch {
      return null;
    } finally {
      if (forInstant) {
        setInstantSongLoading(false);
      } else {
        setBerandaSongLoading(false);
      }
    }
  }, []);

  const enterPreviewStage = (meta: MediaMetadata, fmt: MediaFormat, resolvedUrl: string) => {
    const ext = fmt.extension || (fmt.type === 'audio' ? 'mp3' : 'mp4');
    const previewProxyUrl = buildProxyHref(resolvedUrl, `preview.${ext}`, meta, true, undefined, fmt);
    if (meta.platform === 'terabox') {
      const firstId = meta.files?.[0]?.id || meta.id;
      setSelectedTeraboxFileIds(firstId ? [firstId] : []);
      setTeraboxFileStatuses({});
    } else {
      setSelectedTeraboxFileIds([]);
      setTeraboxFileStatuses({});
    }
    if (meta.platform === 'spotify' && meta.tracks && meta.tracks.length > 0) {
      setSelectedSpotifyTrackId(meta.tracks[0].id);
      setSpotifyPlayTrigger(0);
      setSpotifyTrackStatuses({});
    } else {
      setSelectedSpotifyTrackId(null);
      setSpotifyPlayTrigger(0);
      setSpotifyTrackStatuses({});
    }
    setPhotoDownloadStatuses({});
    setHasTriggeredDownload(false);
    setDirectDownloadNotice(null);
    setResolvingFormatKey(null);
    setPreparedDownload({
      media: meta,
      format: fmt,
      resolvedUrl,
      previewProxyUrl
    });
    setDownloadProgress(100);
    setDownloadStatusText('');
    setBerandaStage('preview');

    // Run unified cross-platform audio-content song recognition in the background when song attribution is missing
    if (
      fmt.type !== 'photos' &&
      meta.platform !== 'spotify' &&
      (!meta.songInfo || meta.songInfo.status !== 'detected')
    ) {
      void runUnifiedSongDetection({
        media: meta,
        streamUrl: resolvedUrl,
        audioUrl: fmt.dashAudioUrl,
        forInstant: false
      });
    }
  };

  const handleBackFromPreview = useCallback(() => {
    songDetectSeqRef.current++;
    setBerandaSongLoading(false);
    setBerandaStage((prev) => (prev === 'preview' ? 'idle' : prev));
    setErrorMessage(null);
    setDownloadStatusText('');
    setChromeDownloadHref(null);
    setChromeDownloadFilename(null);
    setChromeDownloadReferrerPolicy(undefined);
    setHasTriggeredDownload(false);
    setDirectDownloadNotice(null);
    setDirectDownloadState('idle');
    setResolvingFormatKey(null);
    activeDownloadTokenRef.current = null;
  }, []);

  // Two-stage native browser download (stays right on Preview, zero JS blob buffering):
  //   Stage 1: Direct CDN download when the CDN responds directly to the user's browser
  //            with verified binary media + attachment disposition (fastest, bypasses server IP blocks).
  //   Stage 2: Automatic fallback to /api/proxy-download with dlToken confirmation cookie
  //            (handles Referer/Cookie/mux/transcode/CORS/403).
  // Only records 'berhasil' in local & admin history after real download confirmation.
  const dispatchBrowserFileDownload = ({
    media,
    targetFormat,
    resolvedUrl,
    filename,
    trackOverride,
    ext,
    filesizeLabel,
    noticeLabel,
    onResult
  }: {
    media: MediaMetadata;
    targetFormat: MediaFormat;
    resolvedUrl: string;
    filename: string;
    trackOverride?: AudioTrack;
    ext: string;
    filesizeLabel?: string;
    noticeLabel?: string;
    onResult?: (ok: boolean, errorText?: string) => void;
  }) => {
    const dlToken = createDownloadToken();
    const baseProxyHref = buildProxyHref(resolvedUrl, filename, media, false, trackOverride, targetFormat);
    const proxyDownloadHref = `${baseProxyHref}&dlToken=${encodeURIComponent(dlToken)}`;
    const displayRes = targetFormat.resolution || ext.toUpperCase();

    activeDownloadTokenRef.current = dlToken;
    setChromeDownloadHref(proxyDownloadHref);
    setChromeDownloadFilename(filename);
    setChromeDownloadReferrerPolicy('no-referrer');
    setHasTriggeredDownload(true);
    setDirectDownloadState('pending');
    setDirectDownloadNotice(`Menyiapkan unduhan di browser (${displayRes})...`);

    const effectiveTitle = trackOverride?.title || media.title || 'Media DownloaderZero';
    const effectiveAuthor = trackOverride?.artist || media.author || media.platform;
    const effectiveThumb =
      trackOverride?.thumbnail ||
      media.thumbnail ||
      (media.platform === 'spotify' ? 'https://open.spotifycdn.com/cdn/images/favicon.0f31d2ea.ico' : '');
    const effectiveDuration = trackOverride?.duration || media.duration || 0;
    const effectiveDurationFmt = trackOverride?.durationFormatted || media.durationFormatted || formatDuration(effectiveDuration);

    const recordSuccess = (customNotice?: string, detailText?: string) => {
      if (activeDownloadTokenRef.current === dlToken) {
        setDirectDownloadState('confirmed');
        setDirectDownloadNotice(customNotice || noticeLabel || `Unduhan dimulai di browser (${displayRes})`);
      }

      void saveDownloadedMedia({
        sourceUrl: media.url,
        platform: media.platform,
        title: effectiveTitle,
        author: effectiveAuthor,
        artist: effectiveAuthor,
        album: trackOverride?.album || media.album,
        thumbnail: effectiveThumb,
        duration: effectiveDuration,
        durationFormatted: effectiveDurationFmt,
        quality: targetFormat.quality || targetFormat.resolution || 'Original',
        resolution: targetFormat.resolution || ext.toUpperCase(),
        mediaType: targetFormat.type,
        extension: ext as any,
        filename,
        filesize: filesizeLabel || targetFormat.filesize || 'Browser Download',
        filesizeBytes: targetFormat.filesizeBytes || 0,
        downloadUrl: resolvedUrl,
        songInfo: media.songInfo
      })
        .then(() => loadHistory())
        .catch(() => {});

      void logDownloadActivity({
        platform: media.platform,
        url: media.url,
        resolution: targetFormat.resolution || targetFormat.quality || ext.toUpperCase(),
        status: 'berhasil',
        mediaType: targetFormat.type,
        title: effectiveTitle,
        detail: detailText || customNotice || noticeLabel || `Unduhan berhasil dimulai di browser (${displayRes}).`
      });

      onResult?.(true);
    };

    const runProxyStage = (usedFallback: boolean) => {
      if (activeDownloadTokenRef.current === dlToken) {
        setChromeDownloadHref(proxyDownloadHref);
        setChromeDownloadFilename(filename);
        setChromeDownloadReferrerPolicy('no-referrer');
        setDirectDownloadState('pending');
        setDirectDownloadNotice(
          usedFallback
            ? `Mengalihkan ke server cadangan (${displayRes})...`
            : `Menyiapkan unduhan di browser (${displayRes})...`
        );
      }

      // Clear any stale cookie for this token before triggering
      clearDownloadTokenCookie(dlToken);

      // Trigger native browser download through /api/proxy-download
      triggerNativeBrowserDownload(proxyDownloadHref, filename, { referrerPolicy: 'no-referrer' });

      // Poll confirmation cookie emitted by /api/proxy-download right before sending real binary bytes
      const startedAt = Date.now();
      const maxWaitMs = 55000;
      const intervalId = window.setInterval(() => {
        const cookieVal = readDownloadTokenCookie(dlToken);
        if (cookieVal !== null) {
          window.clearInterval(intervalId);
          downloadPollTimersRef.current.delete(intervalId);
          clearDownloadTokenCookie(dlToken);

          if (cookieVal === 'ok') {
            recordSuccess(
              undefined,
              `Unduhan melalui server proxy terkonfirmasi oleh browser (${displayRes}${usedFallback ? ', fallback dari CDN' : ''}).`
            );
            return;
          }

          const errMsg = cookieVal.startsWith('err:')
            ? cookieVal.slice(4).trim() || 'Gagal mengunduh berkas dari server sumber.'
            : 'Gagal mengunduh berkas dari server sumber.';

          if (activeDownloadTokenRef.current === dlToken) {
            setDirectDownloadNotice(null);
            setDirectDownloadState('idle');
            setErrorMessage(errMsg);
          }

          void logDownloadActivity({
            platform: media.platform,
            url: media.url,
            resolution: targetFormat.resolution || targetFormat.quality || ext.toUpperCase(),
            status: 'gagal',
            mediaType: targetFormat.type,
            title: effectiveTitle,
            detail: errMsg
          });

          onResult?.(false, errMsg);
          return;
        }

        if (Date.now() - startedAt >= maxWaitMs) {
          window.clearInterval(intervalId);
          downloadPollTimersRef.current.delete(intervalId);
          if (activeDownloadTokenRef.current === dlToken) {
            setDirectDownloadState('timeout');
            setDirectDownloadNotice('Jika unduhan belum muncul otomatis, ketuk "Unduh manual".');
          }
          onResult?.(false, 'Konfirmasi unduhan belum diterima dari browser.');
        }
      }, 250);

      downloadPollTimersRef.current.add(intervalId);
    };

    const canTryDirectCdn =
      media.platform !== 'spotify' &&
      !targetFormat.dashAudioUrl &&
      !/\.(?:m3u8|mpd)(?:[?#]|$)/i.test(resolvedUrl) &&
      isDirectCdnVideoUrl(resolvedUrl) &&
      !isSignedUrlExpired(resolvedUrl);

    if (!canTryDirectCdn) {
      runProxyStage(false);
      return;
    }

    // Stage 1: verify direct CDN attachment download from the user's own browser first
    void probeDirectCdnAttachment(resolvedUrl, 4000).then((probe) => {
      if (probe.ok && probe.isAttachment) {
        if (activeDownloadTokenRef.current === dlToken) {
          setChromeDownloadHref(resolvedUrl);
          setChromeDownloadFilename(filename);
          setChromeDownloadReferrerPolicy(probe.referrerPolicy);
        }
        triggerNativeBrowserDownload(resolvedUrl, filename, {
          referrerPolicy: probe.referrerPolicy,
          allowDirectIframe: true
        });
        recordSuccess(
          noticeLabel || `Unduhan langsung dimulai di browser (${displayRes})`,
          `Unduhan langsung dari CDN dimulai di browser (${displayRes}).`
        );
        return;
      }
      // Stage 2: seamless proxy fallback if direct CDN is blocked, expired, non-attachment, or unreachable
      runProxyStage(true);
    });
  };

  // Re-resolve a fresh direct CDN URL (tiny JSON response only, zero video bytes proxied)
  const handleRefreshPreviewUrl = useCallback(async (): Promise<string | null> => {
    if (!preparedDownload?.media || !preparedDownload?.format) return null;
    try {
      const customKey = localStorage.getItem('dz_neoxr_api_key') || '';
      const staleFormat: MediaFormat = {
        ...preparedDownload.format,
        url: '',
        needsResolution: true
      };
      const { resolvedFormat, finalUrl } = await resolveFormatStreamOnServer(
        preparedDownload.media,
        staleFormat,
        customKey
      );
      if (finalUrl && finalUrl.startsWith('http')) {
        const ext = resolvedFormat.extension || (resolvedFormat.type === 'audio' ? 'mp3' : 'mp4');
        const nextProxyUrl = buildProxyHref(
          finalUrl,
          `preview.${ext}`,
          preparedDownload.media,
          true,
          undefined,
          resolvedFormat
        );
        setPreparedDownload((prev) =>
          prev && prev.media.url === preparedDownload.media.url
            ? {
                ...prev,
                format: resolvedFormat,
                resolvedUrl: finalUrl,
                previewProxyUrl: nextProxyUrl
              }
            : prev
        );
        return finalUrl;
      }
      return null;
    } catch {
      return null;
    }
  }, [preparedDownload, serverMode, selectedAudioQuality]);

  // Lazily resolve a lightweight direct CDN MP4 stream when user toggles YouTube Music to Video mode
  const handleResolveYoutubeMusicVideoUrl = useCallback(async (): Promise<string | null> => {
    if (!preparedDownload?.media) return null;
    try {
      const customKey = localStorage.getItem('dz_neoxr_api_key') || '';
      const videoCandidates = preparedDownload.media.formats.filter((f) => f.type === 'video' && !f.dashAudioUrl);
      const preferredVideo =
        videoCandidates.find((f) => /\b360\b/.test(`${f.resolution || ''} ${f.id || ''}`)) ||
        videoCandidates.find((f) => /\b480\b/.test(`${f.resolution || ''} ${f.id || ''}`)) ||
        videoCandidates.find((f) => /\b720\b/.test(`${f.resolution || ''} ${f.id || ''}`)) ||
        videoCandidates[0] ||
        {
          id: 'yt-s2-360',
          quality: '360p Ringan',
          resolution: '360p',
          type: 'video' as const,
          extension: 'mp4' as const,
          url: '',
          isDirect: true,
          needsResolution: true
        };
      const { finalUrl } = await resolveFormatStreamOnServer(
        preparedDownload.media,
        preferredVideo,
        customKey
      );
      return finalUrl && finalUrl.startsWith('http') ? finalUrl : null;
    } catch {
      return null;
    }
  }, [preparedDownload, serverMode, selectedAudioQuality]);

  // Resolve a single requested MediaFormat on the backend (/api/start-job -> /api/progress -> fallbacks)
  const resolveFormatStreamOnServer = async (
    media: MediaMetadata,
    targetFormat: MediaFormat,
    customKey: string,
    onStatus?: (text: string) => void,
    onProgress?: (pct: number) => void
  ): Promise<{ resolvedFormat: MediaFormat; finalUrl: string }> => {
    let resolvedFormat: MediaFormat = targetFormat;
    let finalUrl = targetFormat.url;
    let jobId = targetFormat.jobId;
    let startJobError = '';

    if (!finalUrl || !finalUrl.startsWith('http') || targetFormat.needsResolution) {
      const loaderFormat = mapFormatForLoader(targetFormat);
      onStatus?.(`Menyiapkan ${targetFormat.quality || targetFormat.resolution}...`);

      const tryStartJob = async (srvMode: ServerMode) => {
        const startRes = await fetch('/api/start-job', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            platform: media.platform,
            format: loaderFormat,
            formatId: targetFormat.id,
            resolution: targetFormat.resolution,
            quality: targetFormat.quality,
            type: targetFormat.type,
            url: media.url,
            server: srvMode,
            apiKey: customKey
          })
        });
        const ct = startRes.headers.get('content-type') || '';
        if (ct.includes('application/json')) {
          const startData = await startRes.json();
          if (startRes.ok && startData.downloadUrl) {
            finalUrl = startData.downloadUrl;
            resolvedFormat = {
              ...resolvedFormat,
              url: finalUrl,
              ...(typeof startData.extension === 'string' && startData.extension
                ? { extension: startData.extension }
                : {}),
              ...(typeof startData.dashAudioUrl === 'string' && startData.dashAudioUrl.startsWith('http')
                ? { dashAudioUrl: startData.dashAudioUrl }
                : {})
            };
            return true;
          }
          if (startRes.ok && startData.id) {
            jobId = startData.id;
            return true;
          }
          if (startData?.error) {
            startJobError = startData.error;
          }
        }
        return false;
      };

      try {
        const okFirst = await tryStartJob(serverMode);
        if (!okFirst && serverMode !== 'auto') {
          onStatus?.('Mencoba server cadangan...');
          await tryStartJob(serverMode === 'server1' ? 'server2' : 'auto');
        }
      } catch (e: any) {
        console.warn('Start job notice:', e);
      }

      if (jobId && (!finalUrl || !finalUrl.startsWith('http'))) {
        onStatus?.('Sedang menyiapkan media...');
        let finished = false;
        let attempts = 0;

        while (!finished && attempts < 25) {
          attempts++;
          const pollDelay = attempts <= 4 ? 450 : attempts <= 10 ? 750 : 1000;
          await new Promise((r) => setTimeout(r, pollDelay));
          onProgress?.(Math.min(88, 25 + attempts * 3));

          try {
            const progRes = await fetch(`/api/progress/${encodeURIComponent(jobId)}`);
            if (progRes.ok) {
              const pData = await progRes.json();
              if (pData.success && pData.downloadUrl) {
                finalUrl = pData.downloadUrl;
                finished = true;
                break;
              } else if (pData.statusText) {
                onStatus?.(pData.statusText);
              }
            }
          } catch (e) {
            console.warn('Progress poll notice:', e);
          }
        }
      }

      if (!finalUrl && (media.platform === 'tiktok' || detectPlatform(media.url) === 'tiktok')) {
        try {
          const resolved = await resolveTikTokDownload(
            media.url,
            targetFormat.id || 'tt-1080',
            targetFormat.resolution || '1080p',
            targetFormat.type || 'video',
            serverMode,
            customKey
          );
          if (resolved && resolved.downloadUrl) {
            finalUrl = resolved.downloadUrl;
          }
        } catch (ttErr) {
          console.warn('Direct TikTok resolution notice:', ttErr);
        }
      }
    }

    if (!finalUrl || !finalUrl.startsWith('http')) {
      const directFallback = media.formats.find(
        (f) => f.type === targetFormat.type && f.isDirect && f.url && f.url.startsWith('http') && !f.url.includes('loader.to')
      );
      if (directFallback) {
        finalUrl = directFallback.url;
      }
    }

    if (!finalUrl || typeof finalUrl !== 'string' || !finalUrl.startsWith('http')) {
      throw new Error(startJobError || 'Tautan media tidak tersedia dari server sumber saat ini.');
    }

    return { resolvedFormat, finalUrl };
  };

  // New UI ONLY: resolve only the Original stream during ANALISIS and enter Preview immediately
  const prepareOriginalAndEnterPreview = async (meta: MediaMetadata) => {
    const customKey = localStorage.getItem('dz_neoxr_api_key') || '';

    if (meta.platform === 'terabox' && meta.formats[0]) {
      enterPreviewStage(meta, meta.formats[0], meta.formats[0].url);
      return;
    }

    if (meta.platform === 'spotify') {
      const spFmt = meta.formats.find((f) => f.type === 'audio') || meta.formats[0];
      if (spFmt) {
        enterPreviewStage(meta, spFmt, spFmt.url || meta.url);
        return;
      }
    }

    const isYtMusicMeta =
      meta.platform === 'youtube' && Boolean(meta.isYoutubeMusic || isYouTubeMusicUrl(meta.url));

    const photoFmt = meta.formats.find((f) => f.type === 'photos');
    const hasVideoFmt = meta.formats.some((f) => f.type === 'video');
    if (photoFmt && (meta.isPhotoSlide || !hasVideoFmt)) {
      enterPreviewStage(meta, photoFmt, photoFmt.url);
      return;
    }

    const audioFormats = meta.formats.filter((f) => f.type === 'audio');
    const videoFormats = meta.formats.filter((f) => f.type === 'video');
    const baseVid = isYtMusicMeta
      ? (audioFormats.find((f) => /\b128\b/.test(`${f.resolution || ''} ${f.quality || ''} ${f.id || ''}`)) ||
         audioFormats.find((f) => /\b192\b/.test(`${f.resolution || ''} ${f.quality || ''} ${f.id || ''}`)) ||
         audioFormats[0] ||
         videoFormats.find((f) => /\b360\b/.test(`${f.resolution || ''} ${f.id || ''}`)) ||
         meta.formats[0])
      : (videoFormats.find((f) => (f.resolution || '').toLowerCase() === 'original') ||
         videoFormats.find((f) => (f.extension || 'mp4').toLowerCase() === 'mp4') ||
         videoFormats[0] ||
         meta.formats[0]);

    if (!baseVid) {
      throw new Error('Format media tidak ditemukan untuk tautan ini.');
    }

    const origFormat: MediaFormat =
      !isYtMusicMeta && baseVid.type === 'video'
        ? {
            ...baseVid,
            id: meta.platform === 'tiktok' ? 'tt-original' : `${baseVid.id || 'video'}-original`,
            resolution: 'Original',
            extension: 'mp4',
            quality: `Original (${baseVid.resolution || 'Asli'})`
          }
        : baseVid;

    const cachedPrep = getCachedPrepared(meta.url, origFormat, serverMode, customKey);
    if (cachedPrep) {
      setErrorMessage(null);
      enterPreviewStage(cachedPrep.media, cachedPrep.format, cachedPrep.resolvedUrl);
      return;
    }

    const needsServerResolution =
      !origFormat.url ||
      !origFormat.url.startsWith('http') ||
      Boolean(origFormat.needsResolution);

    if (!needsServerResolution) {
      setErrorMessage(null);
      setCachedPrepared(meta.url, origFormat, serverMode, customKey, meta, origFormat.url);
      enterPreviewStage(meta, origFormat, origFormat.url);
      return;
    }

    pendingPreparingFormatRef.current = origFormat;
    setErrorMessage(null);
    setBerandaStage('preparing');
    setDownloadProgress(25);
    setDownloadStatusText('Menganalisis & menyiapkan stream Original...');

    try {
      const { resolvedFormat, finalUrl } = await resolveFormatStreamOnServer(
        meta,
        origFormat,
        customKey,
        setDownloadStatusText,
        setDownloadProgress
      );

      setCachedPrepared(meta.url, resolvedFormat, serverMode, customKey, meta, finalUrl);
      setDownloadProgress(100);
      setDownloadStatusText('Memuat pratinjau...');
      enterPreviewStage(meta, resolvedFormat, finalUrl);

      if (
        resolvedFormat.type === 'video' &&
        (resolvedFormat.extension || 'mp4').toLowerCase() === 'mp4' &&
        !resolvedFormat.filesizeBytes &&
        !resolvedFormat.dashAudioUrl
      ) {
        const prepareHref = `${buildProxyHref(finalUrl, `preview.${resolvedFormat.extension || 'mp4'}`, meta, true, undefined, resolvedFormat)}&prepare=1`;
        void fetch(prepareHref, { credentials: 'same-origin' })
          .then((r) => (r.ok ? r.json() : null))
          .then((prepJson) => {
            if (!prepJson || typeof prepJson.size !== 'number' || prepJson.size <= 0) return;
            const enrichedFmt: MediaFormat = {
              ...resolvedFormat,
              filesize: formatBytes(prepJson.size),
              filesizeBytes: prepJson.size
            };
            setCachedPrepared(meta.url, enrichedFmt, serverMode, customKey, meta, finalUrl);
            setPreparedDownload((prev) =>
              prev && prev.resolvedUrl === finalUrl ? { ...prev, format: enrichedFmt } : prev
            );
          })
          .catch(() => {});
      }
    } catch (err: any) {
      console.error('New UI Original analysis error:', err);
      invalidateCacheForUrl(meta.url);
      setBerandaStage('idle');
      setPreparedDownload(null);
      setDownloadProgress(0);
      setDownloadStatusText('');
      setErrorMessage(err?.message || 'Gagal menganalisis media. Silakan coba kembali.');
    } finally {
      pendingPreparingFormatRef.current = null;
    }
  };

  const openAfterExtraction = (meta: MediaMetadata) => {
    songDetectSeqRef.current++;
    instantActiveStreamRef.current = null;
    setInstantFileStats(null);
    setInstantSongInfo(meta.songInfo || null);
    setInstantSongLoading(false);
    setBerandaSongLoading(false);
    setChromeDownloadHref(null);
    setChromeDownloadFilename(null);
    setMediaData(meta);
    setSelectedPlatform(meta.platform);
    if (meta.platform === 'spotify') {
      setMediaType('audio');
    } else if (meta.platform === 'twitter') {
      setMediaType('video');
      if (selectedVideoRes.toLowerCase() !== 'original') {
        const topTwitterVideo = meta.formats.find((f) => f.type === 'video' && f.resolution);
        if (topTwitterVideo?.resolution) {
          setSelectedVideoRes(topTwitterVideo.resolution);
        }
      }
    } else if (meta.platform === 'youtube' || meta.platform === 'tiktok' || meta.platform === 'instagram' || meta.platform === 'pinterest' || meta.platform === 'facebook') {
      const resVideos = meta.formats.filter((f) => f.type === 'video' && f.resolution);
      if (resVideos.length > 0 && selectedVideoRes.toLowerCase() !== 'original') {
        const curLower = selectedVideoRes.toLowerCase();
        const curMatch = resVideos.find((f) => {
          const r = (f.resolution || '').toLowerCase();
          if (r === curLower) return true;
          if ((r === '4k' || r.includes('2160')) && (curLower === '4k' || curLower.includes('2160'))) return true;
          if ((r === '2k' || r.includes('1440')) && (curLower === '2k' || curLower.includes('1440'))) return true;
          return false;
        });
        if (curMatch?.resolution) {
          setSelectedVideoRes(curMatch.resolution);
        } else {
          const fallbackRes =
            resVideos.find((f) => f.resolution === '1080p') ||
            resVideos.find((f) => f.resolution === '720p') ||
            resVideos[0];
          if (fallbackRes?.resolution) {
            setSelectedVideoRes(fallbackRes.resolution);
          }
        }
      }
    }

    // New UI mode: NEVER show resolution/type modal; resolve only Original & go directly to Preview
    if (uiMode === 'new') {
      void prepareOriginalAndEnterPreview(meta);
      return;
    }

    if (meta.platform === 'terabox' && meta.formats[0]) {
      if (instantDownload && (!meta.files || meta.files.length <= 1)) {
        setInstantStage('select');
        setInstantProgress(0);
        setInstantStatusText('');
        setInstantError(null);
        setIsFormatModalOpen(true);
        return;
      }
      enterPreviewStage(meta, meta.formats[0], meta.formats[0].url);
      return;
    }
    if (meta.platform === 'spotify' && meta.isAudioPlaylist && meta.formats[0]) {
      enterPreviewStage(meta, meta.formats[0], meta.formats[0].url);
      return;
    }
    const photoFmt = meta.formats.find((f) => f.type === 'photos');
    const hasVideoFmt = meta.formats.some((f) => f.type === 'video');
    if (photoFmt && (meta.isPhotoSlide || !hasVideoFmt)) {
      enterPreviewStage(meta, photoFmt, photoFmt.url);
      return;
    }
    setInstantStage('select');
    setInstantProgress(0);
    setInstantStatusText('');
    setInstantError(null);
    setIsFormatModalOpen(true);
  };

  // When clicking the main "Download" button on Beranda:
  // Checks expiration-aware cache first so returning back and using the same link makes ZERO API requests
  const handleDownloadButtonClick = async (overrideUrl?: string, allowFromPreview = false) => {
    if ((!allowFromPreview && berandaStage !== 'idle') || isLoading) return;

    const sourceInput = typeof overrideUrl === 'string' ? overrideUrl : url;
    const trimmed = extractCleanUrl(sourceInput);
    if (!trimmed) {
      setErrorMessage('Silakan tempelkan link video atau audio terlebih dahulu.');
      return;
    }
    if (trimmed !== url) {
      setUrl(trimmed);
    }

    lastHandledClipboardRef.current = trimmed;
    setAutoClipboardNotice(null);
    setErrorMessage(null);

    const customKey = localStorage.getItem('dz_neoxr_api_key') || '';
    const cachedMeta = getCachedExtract(trimmed, serverMode, customKey);
    if (cachedMeta) {
      openAfterExtraction(cachedMeta);
      return;
    }

    setIsLoading(true);
    try {
      let meta: MediaMetadata | null = null;

      const tryBackendExtract = async (srvMode: ServerMode): Promise<{ meta: MediaMetadata | null; errMsg: string | null }> => {
        try {
          const response = await fetch('/api/extract', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ url: trimmed, apiKey: customKey, server: srvMode })
          });
          const ct = response.headers.get('content-type') || '';
          if (ct.includes('application/json')) {
            const result = await response.json();
            if (response.ok && result && result.success && result.data) {
              return { meta: result.data, errMsg: null };
            }
            if (result?.error && response.status >= 400) {
              return { meta: null, errMsg: result.error };
            }
          }
        } catch (backendErr) {
          console.warn('Backend extract notice:', backendErr);
        }
        return { meta: null, errMsg: null };
      };

      const firstAttempt = await tryBackendExtract(serverMode);
      meta = firstAttempt.meta;
      let backendExplicitError: string | null = firstAttempt.errMsg;

      // Flexible failover: if chosen server failed or returned error, automatically retry with alternate/auto server
      if (!meta && serverMode !== 'auto') {
        const altMode: ServerMode = serverMode === 'server1' ? 'server2' : 'auto';
        const secondAttempt = await tryBackendExtract(altMode);
        if (secondAttempt.meta) {
          meta = secondAttempt.meta;
          backendExplicitError = null;
        } else if (secondAttempt.errMsg) {
          backendExplicitError = secondAttempt.errMsg;
        }
      }

      // Client-side flexible fallback if backend did not succeed
      if (!meta) {
        try {
          meta = await extractMedia(trimmed, customKey, 'auto');
        } catch (clientErr: any) {
          if (backendExplicitError) {
            throw new Error(backendExplicitError);
          }
          throw clientErr;
        }
      }

      if (!meta) {
        throw new Error(backendExplicitError || 'Gagal mengekstrak media dari link yang diberikan.');
      }

      setCachedExtract(trimmed, serverMode, customKey, meta);
      if (meta.url && meta.url !== trimmed) {
        setCachedExtract(meta.url, serverMode, customKey, meta);
      }
      openAfterExtraction(meta);
    } catch (err: any) {
      console.warn('Extraction notice:', err);
      const errMsg = err.message || 'Terjadi kesalahan saat memeriksa tautan.';
      setErrorMessage(errMsg);
      if (/limit|habis|server 1/i.test(errMsg)) {
        void refreshNeoxrStatus(true);
      }
      const detected = detectPlatform(trimmed);
      void logDownloadActivity({
        platform: detected !== 'unknown' ? detected : selectedPlatform,
        url: trimmed,
        resolution: mediaType === 'audio' ? `${selectedAudioQuality} kbps` : selectedVideoRes,
        status: 'gagal',
        mediaType,
        title: '',
        detail: errMsg
      });
    } finally {
      setIsLoading(false);
    }
  };

  // Prepare media stream & either run Instant Download inside modal or switch Beranda to Preview Result View
  const handleConfirmDownload = async (targetFormat: MediaFormat) => {
    if (!mediaData || berandaStage !== 'idle' || instantStageRef.current === 'processing') return;

    const customKey = localStorage.getItem('dz_neoxr_api_key') || '';
    const cachedPrep = getCachedPrepared(mediaData.url, targetFormat, serverMode, customKey);
    const useInstantFlow = instantDownload;

    if (useInstantFlow) {
      if (activeDownloadInFlightRef.current) return;
      activeDownloadInFlightRef.current = true;
      const startedAt = Date.now();
      const labelParts = [
        targetFormat.resolution || targetFormat.quality || '',
        targetFormat.type === 'audio'
          ? 'Audio MP3'
          : targetFormat.type === 'photos'
            ? 'Foto'
            : (targetFormat.extension || 'MP4').toUpperCase()
      ].filter(Boolean);
      setInstantSelectedLabel(labelParts.join(' · '));
      setInstantError(null);
      setInstantFileStats(null);
      setInstantSongInfo(mediaData.songInfo || null);
      setInstantSongLoading(false);
      instantActiveStreamRef.current = null;
      setInstantStage('processing');
      resetProgressNotificationThrottle();
      showDownloadProgressNotification({
        title: mediaData.title || 'Media',
        progress: 12,
        statusText: 'Menyiapkan media...',
        phase: 'preparing',
        autoEnabled: autoNotificationRef.current
      });

      await withDownloadWebLock(async () => {
        try {
          let resolvedFormat: MediaFormat = targetFormat;
          let finalUrl = targetFormat.url;
          let activeMedia: MediaMetadata = mediaData;

          if (cachedPrep) {
            activeMedia = cachedPrep.media;
            resolvedFormat = cachedPrep.format;
            finalUrl = cachedPrep.resolvedUrl;
            setInstantProgress(25);
            setInstantStatusText('Mengunduh berkas media asli...');
          } else {
            const needsServerResolution =
              !targetFormat.url ||
              !targetFormat.url.startsWith('http') ||
              Boolean(targetFormat.needsResolution);

            if (!needsServerResolution) {
              setCachedPrepared(mediaData.url, targetFormat, serverMode, customKey, mediaData, targetFormat.url);
              setInstantProgress(25);
              setInstantStatusText('Mengunduh berkas media asli...');
            } else {
              setInstantProgress(12);
              setInstantStatusText(`Menyiapkan ${targetFormat.quality || targetFormat.resolution} dari server...`);

              let jobId = targetFormat.jobId;
              let startJobError = '';
              const loaderFormat = mapFormatForLoader(targetFormat);

              const tryStartJobInstant = async (srvMode: ServerMode) => {
                const startRes = await fetch('/api/start-job', {
                  method: 'POST',
                  headers: { 'Content-Type': 'application/json' },
                  body: JSON.stringify({
                    platform: mediaData.platform,
                    format: loaderFormat,
                    formatId: targetFormat.id,
                    resolution: targetFormat.resolution,
                    quality: targetFormat.quality,
                    type: targetFormat.type,
                    url: mediaData.url,
                    server: srvMode,
                    apiKey: customKey
                  })
                });
                const ct = startRes.headers.get('content-type') || '';
                if (ct.includes('application/json')) {
                  const startData = await startRes.json();
                  if (startRes.ok && startData.downloadUrl) {
                    finalUrl = startData.downloadUrl;
                    resolvedFormat = {
                      ...resolvedFormat,
                      url: finalUrl,
                      ...(typeof startData.extension === 'string' && startData.extension
                        ? { extension: startData.extension }
                        : {}),
                      ...(typeof startData.dashAudioUrl === 'string' && startData.dashAudioUrl.startsWith('http')
                        ? { dashAudioUrl: startData.dashAudioUrl }
                        : {})
                    };
                    return true;
                  }
                  if (startRes.ok && startData.id) {
                    jobId = startData.id;
                    return true;
                  }
                  if (startData?.error) {
                    startJobError = startData.error;
                  }
                }
                return false;
              };

              try {
                const okFirst = await tryStartJobInstant(serverMode);
                if (!okFirst && serverMode !== 'auto') {
                  setInstantStatusText('Mencoba server cadangan...');
                  await tryStartJobInstant(serverMode === 'server1' ? 'server2' : 'auto');
                }
              } catch (e: any) {
                console.warn('Instant start job notice:', e);
              }

              if (jobId && (!finalUrl || !finalUrl.startsWith('http'))) {
                setInstantStatusText('Menunggu tautan dari server...');
                let finished = false;
                let attempts = 0;

                while (!finished && attempts < 25) {
                  attempts++;
                  const pollDelay = attempts <= 4 ? 450 : attempts <= 10 ? 750 : 1000;
                  await new Promise((r) => setTimeout(r, pollDelay));
                  setInstantProgress((prev) => Math.min(48, prev + 3));

                  try {
                    const progRes = await fetch(`/api/progress/${encodeURIComponent(jobId)}`);
                    if (progRes.ok) {
                      const pData = await progRes.json();
                      if (pData.success && pData.downloadUrl) {
                        finalUrl = pData.downloadUrl;
                        finished = true;
                        break;
                      } else if (pData.statusText) {
                        setInstantStatusText(pData.statusText);
                      }
                    }
                  } catch (e) {
                    console.warn('Instant progress poll notice:', e);
                  }
                }
              }

              if (!finalUrl && (mediaData.platform === 'tiktok' || detectPlatform(mediaData.url) === 'tiktok')) {
                try {
                  const resolved = await resolveTikTokDownload(
                    mediaData.url,
                    targetFormat.id || 'tt-1080',
                    targetFormat.resolution || '1080p',
                    targetFormat.type || 'video',
                    serverMode,
                    customKey
                  );
                  if (resolved && resolved.downloadUrl) {
                    finalUrl = resolved.downloadUrl;
                  }
                } catch (ttErr) {
                  console.warn('Direct TikTok resolution notice:', ttErr);
                }
              }

              if (!finalUrl || !finalUrl.startsWith('http')) {
                const directFallback = mediaData.formats.find(
                  (f) => f.type === targetFormat.type && f.isDirect && f.url && f.url.startsWith('http') && !f.url.includes('loader.to')
                );
                if (directFallback) {
                  finalUrl = directFallback.url;
                }
              }

              if (!finalUrl || typeof finalUrl !== 'string' || !finalUrl.startsWith('http')) {
                throw new Error(startJobError || 'Tautan media tidak tersedia dari server sumber saat ini.');
              }

              setCachedPrepared(mediaData.url, resolvedFormat, serverMode, customKey, mediaData, finalUrl);
            }
          }

          setInstantProgress(50);
          setInstantStatusText('Mengunduh berkas media asli...');

          instantActiveStreamRef.current = {
            media: activeMedia,
            streamUrl: finalUrl,
            audioUrl: resolvedFormat.dashAudioUrl
          };

          // Run unified audio-content song detection concurrently with the file download
          if (
            resolvedFormat.type !== 'photos' &&
            activeMedia.platform !== 'spotify' &&
            (!activeMedia.songInfo || activeMedia.songInfo.status !== 'detected' || activeMedia.songInfo.confidence !== 'high')
          ) {
            void runUnifiedSongDetection({
              media: activeMedia,
              streamUrl: finalUrl,
              audioUrl: resolvedFormat.dashAudioUrl,
              forInstant: true
            });
          }

          let latestInstantPct = 50;
          let latestInstantText = 'Mengunduh berkas media asli...';
          const dlResult = await executeSingleMediaDownload({
            media: activeMedia,
            targetFormat: resolvedFormat,
            resolvedUrl: finalUrl,
            startPct: 50,
            onProgress: (pct) => {
              latestInstantPct = pct;
              setInstantProgress(pct);
              showDownloadProgressNotification({
                title: activeMedia.title || 'Media',
                progress: pct,
                statusText: latestInstantText,
                phase: 'downloading',
                autoEnabled: autoNotificationRef.current
              });
            },
            onStatusText: (text) => {
              latestInstantText = text;
              setInstantStatusText(text);
              showDownloadProgressNotification({
                title: activeMedia.title || 'Media',
                progress: latestInstantPct,
                statusText: text,
                phase: 'downloading',
                autoEnabled: autoNotificationRef.current
              });
            }
          });

          const elapsedSec = Math.max(0.1, (Date.now() - startedAt) / 1000).toFixed(1);
          setInstantFileStats({
            filesize: dlResult.filesize,
            filesizeBytes: dlResult.filesizeBytes,
            resolution: dlResult.resolution,
            extension: dlResult.extension,
            elapsedSec
          });
          setInstantProgress(100);
          setInstantStatusText('Berkas asli berhasil diunduh!');
          setInstantCompletedLabel(dlResult.completedLabel);
          setInstantStage('completed');
          await showDownloadResultNotification({
            title: activeMedia.title || 'Media DownloaderZero',
            subtitle: `${dlResult.resolution} · ${dlResult.filesize}`,
            success: true,
            autoEnabled: autoNotificationRef.current
          });
        } catch (err: any) {
          console.error('Instant download error:', err);
          void logDownloadActivity({
            platform: mediaData.platform,
            url: mediaData.url,
            resolution: targetFormat.resolution || targetFormat.quality || '-',
            status: 'gagal',
            mediaType: targetFormat.type,
            title: mediaData.title || '',
            detail: err?.message || String(err || 'Gagal mengunduh berkas.')
          });
          invalidateCacheForUrl(mediaData.url);
          if (url.trim() && url.trim() !== mediaData.url) {
            invalidateCacheForUrl(url.trim());
          }
          setInstantProgress(0);
          setInstantStatusText('');
          setInstantError(err?.message || 'Gagal mengunduh media. Silakan coba kembali.');
          setInstantStage('error');
          await showDownloadResultNotification({
            title: mediaData.title || 'Media DownloaderZero',
            subtitle: err?.message || 'Gagal mengunduh media.',
            success: false,
            autoEnabled: autoNotificationRef.current
          });
        } finally {
          activeDownloadInFlightRef.current = false;
        }
      });
      return;
    }

    if (cachedPrep) {
      setIsFormatModalOpen(false);
      setErrorMessage(null);
      enterPreviewStage(cachedPrep.media, cachedPrep.format, cachedPrep.resolvedUrl);
      return;
    }

    const needsServerResolution = !targetFormat.url || !targetFormat.url.startsWith('http') || Boolean(targetFormat.needsResolution);
    if (!needsServerResolution) {
      setIsFormatModalOpen(false);
      setErrorMessage(null);
      setCachedPrepared(mediaData.url, targetFormat, serverMode, customKey, mediaData, targetFormat.url);
      enterPreviewStage(mediaData, targetFormat, targetFormat.url);
      return;
    }

    pendingPreparingFormatRef.current = targetFormat;
    setIsFormatModalOpen(false);
    setErrorMessage(null);
    setBerandaStage('preparing');
    setDownloadProgress(20);
    setDownloadStatusText(`Menyiapkan ${targetFormat.quality || targetFormat.resolution}...`);

    try {
      let resolvedFormat: MediaFormat = targetFormat;
      let finalUrl = targetFormat.url;
      let jobId = targetFormat.jobId;
      let startJobError = '';

      if (!finalUrl || !finalUrl.startsWith('http') || targetFormat.needsResolution) {
        const loaderFormat = mapFormatForLoader(targetFormat);
        setDownloadStatusText(`Menyiapkan ${targetFormat.quality}...`);
        const tryStartJobPreview = async (srvMode: ServerMode) => {
          const startRes = await fetch('/api/start-job', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              platform: mediaData.platform,
              format: loaderFormat,
              formatId: targetFormat.id,
              resolution: targetFormat.resolution,
              quality: targetFormat.quality,
              type: targetFormat.type,
              url: mediaData.url,
              server: srvMode,
              apiKey: customKey
            })
          });
          const ct = startRes.headers.get('content-type') || '';
          if (ct.includes('application/json')) {
            const startData = await startRes.json();
            if (startRes.ok && startData.downloadUrl) {
              finalUrl = startData.downloadUrl;
              resolvedFormat = {
                ...resolvedFormat,
                url: finalUrl,
                ...(typeof startData.extension === 'string' && startData.extension
                  ? { extension: startData.extension }
                  : {}),
                ...(typeof startData.dashAudioUrl === 'string' && startData.dashAudioUrl.startsWith('http')
                  ? { dashAudioUrl: startData.dashAudioUrl }
                  : {})
              };
              return true;
            }
            if (startRes.ok && startData.id) {
              jobId = startData.id;
              return true;
            }
            if (startData?.error) {
              startJobError = startData.error;
            }
          }
          return false;
        };

        try {
          const okFirst = await tryStartJobPreview(serverMode);
          if (!okFirst && serverMode !== 'auto') {
            setDownloadStatusText('Mencoba server cadangan...');
            await tryStartJobPreview(serverMode === 'server1' ? 'server2' : 'auto');
          }
        } catch (e: any) {
          console.warn('Start job notice:', e);
        }

        // Poll progress if jobId exists
        if (jobId && (!finalUrl || !finalUrl.startsWith('http'))) {
          setDownloadStatusText('Sedang menyiapkan media...');
          let finished = false;
          let attempts = 0;

          while (!finished && attempts < 25) {
            attempts++;
            const pollDelay = attempts <= 4 ? 450 : attempts <= 10 ? 750 : 1000;
            await new Promise((r) => setTimeout(r, pollDelay));
            setDownloadProgress((prev) => Math.min(88, prev + 3));

            try {
              const progRes = await fetch(`/api/progress/${encodeURIComponent(jobId)}`);
              if (progRes.ok) {
                const pData = await progRes.json();
                if (pData.success && pData.downloadUrl) {
                  finalUrl = pData.downloadUrl;
                  finished = true;
                  break;
                } else if (pData.statusText) {
                  setDownloadStatusText(pData.statusText);
                }
              }
            } catch (e) {
              console.warn('Progress poll notice:', e);
            }
          }
        }

        // TikTok direct client fallback if start-job not resolved
        if (!finalUrl && (mediaData.platform === 'tiktok' || detectPlatform(mediaData.url) === 'tiktok')) {
          try {
            const resolved = await resolveTikTokDownload(
              mediaData.url,
              targetFormat.id || 'tt-1080',
              targetFormat.resolution || '1080p',
              targetFormat.type || 'video',
              serverMode,
              customKey
            );
            if (resolved && resolved.downloadUrl) {
              finalUrl = resolved.downloadUrl;
            }
          } catch (ttErr) {
            console.warn('Direct TikTok resolution notice:', ttErr);
          }
        }
      }

      // Direct fallback to best available same-type format from metadata if still missing
      if (!finalUrl || !finalUrl.startsWith('http')) {
        const directFallback = mediaData.formats.find(
          (f) => f.type === targetFormat.type && f.isDirect && f.url && f.url.startsWith('http') && !f.url.includes('loader.to')
        );
        if (directFallback) {
          finalUrl = directFallback.url;
        }
      }

      if (!finalUrl || typeof finalUrl !== 'string' || !finalUrl.startsWith('http')) {
        throw new Error(startJobError || 'Tautan media tidak tersedia dari server sumber saat ini.');
      }

      // Immediately open Preview Stage and let <video> stream via high-speed HTTP Range pass-through
      setCachedPrepared(mediaData.url, resolvedFormat, serverMode, customKey, mediaData, finalUrl);
      setDownloadProgress(100);
      setDownloadStatusText('Memuat pratinjau...');
      enterPreviewStage(mediaData, resolvedFormat, finalUrl);

      // Non-blocking background metadata probe to backfill exact filesize without delaying preview
      if (
        resolvedFormat.type === 'video' &&
        (resolvedFormat.extension || 'mp4').toLowerCase() === 'mp4' &&
        !resolvedFormat.filesizeBytes &&
        !resolvedFormat.dashAudioUrl
      ) {
        const probeMediaUrl = mediaData.url;
        const probeFormatSnapshot = resolvedFormat;
        const probeFinalUrl = finalUrl;
        const prepareHref = `${buildProxyHref(finalUrl, `preview.${resolvedFormat.extension || 'mp4'}`, mediaData, true, undefined, resolvedFormat)}&prepare=1`;
        void fetch(prepareHref, { credentials: 'same-origin' })
          .then((r) => (r.ok ? r.json() : null))
          .then((prepJson) => {
            if (!prepJson || typeof prepJson.size !== 'number' || prepJson.size <= 0) return;
            const enrichedFmt: MediaFormat = {
              ...probeFormatSnapshot,
              filesize: formatBytes(prepJson.size),
              filesizeBytes: prepJson.size
            };
            setCachedPrepared(probeMediaUrl, enrichedFmt, serverMode, customKey, mediaData, probeFinalUrl);
            setPreparedDownload((prev) => {
              if (!prev || prev.resolvedUrl !== probeFinalUrl || prev.format.id !== probeFormatSnapshot.id) {
                return prev;
              }
              return {
                ...prev,
                format: enrichedFmt
              };
            });
          })
          .catch(() => {});
      }
    } catch (err: any) {
      console.error('Prepare preview error:', err);
      void logDownloadActivity({
        platform: mediaData.platform,
        url: mediaData.url,
        resolution: targetFormat.resolution || targetFormat.quality || '-',
        status: 'gagal',
        mediaType: targetFormat.type,
        title: mediaData.title || '',
        detail: err?.message || String(err || 'Gagal menyiapkan pratinjau media.')
      });
      invalidateCacheForUrl(mediaData.url);
      if (url.trim() && url.trim() !== mediaData.url) {
        invalidateCacheForUrl(url.trim());
      }
      setBerandaStage('idle');
      setPreparedDownload(null);
      setDownloadProgress(0);
      setDownloadStatusText('');
      setErrorMessage(err.message || 'Gagal menyiapkan pratinjau media.');
    } finally {
      pendingPreparingFormatRef.current = null;
    }
  };

  resumeActionsRef.current = {
    resumeExtract: () => {
      void handleDownloadButtonClick();
    },
    resumeConfirm: (fmt: MediaFormat) => {
      void handleConfirmDownload(fmt);
    }
  };

  // Toggle TeraBox file selection (unlimited files, can uncheck down to 0)
  const handleToggleTeraboxFile = (fileId: string) => {
    setSelectedTeraboxFileIds((prev) =>
      prev.includes(fileId) ? prev.filter((id) => id !== fileId) : [...prev, fileId]
    );
  };

  // Toggle select all / clear all TeraBox files
  const handleToggleAllTeraboxFiles = () => {
    const allFiles = preparedDownload?.media?.files || [];
    if (allFiles.length === 0) return;
    setSelectedTeraboxFileIds((prev) =>
      prev.length === allFiles.length ? [] : allFiles.map((f) => f.id)
    );
  };

  // Helper to download a list of TeraBox files individually (used by "Unduh File (N)" button)
  const runTeraboxFilesDownload = async (filesToDownload: TeraboxFile[]) => {
    if (!preparedDownload || filesToDownload.length === 0 || activeDownloadInFlightRef.current) return;
    const { media } = preparedDownload;

    // Single TeraBox file: hand directly to Chrome without web downloading screen
    if (filesToDownload.length === 1) {
      const tbFile = filesToDownload[0];
      const safeName = tbFile.filename.replace(/[^a-zA-Z0-9._-]/g, '_');
      const filename = safeName.startsWith('DownloaderZero_') ? safeName : `DownloaderZero_${safeName}`;
      const tbFormat: MediaFormat = {
        id: tbFile.id,
        quality: tbFile.size || 'Original',
        resolution: (tbFile.extension || 'mp4').toUpperCase(),
        extension: (tbFile.extension || 'mp4') as any,
        filesize: tbFile.size,
        filesizeBytes: tbFile.sizeBytes,
        url: tbFile.url,
        type: tbFile.mediaType === 'audio' ? 'audio' : tbFile.mediaType === 'photos' ? 'photos' : 'video',
        isDirect: true
      };
      setErrorMessage(null);
      setTeraboxFileStatuses((prev) => ({ ...prev, [tbFile.id]: 'downloading' }));
      dispatchBrowserFileDownload({
        media,
        targetFormat: tbFormat,
        resolvedUrl: tbFile.url,
        filename,
        ext: tbFile.extension || 'mp4',
        filesizeLabel: tbFile.size || 'Original',
        noticeLabel: `Unduhan "${tbFile.filename}" dimulai di browser`,
        onResult: (ok) => {
          setTeraboxFileStatuses((prev) => ({ ...prev, [tbFile.id]: ok ? 'done' : 'error' }));
        }
      });
      return;
    }

    activeDownloadInFlightRef.current = true;
    const abortCtrl = beginDownloadAbortController();
    const { signal } = abortCtrl;
    setErrorMessage(null);
    setBerandaStage('downloading');
    setDownloadProgress(8);
    resetProgressNotificationThrottle();

    await withDownloadWebLock(async () => {
      try {
        let totalTbBytes = 0;

        for (let i = 0; i < filesToDownload.length; i++) {
          if (signal.aborted) throw createAbortError();
          const tbFile = filesToDownload[i];
          const sliceStart = Math.round((i / filesToDownload.length) * 80) + 10;
          const sliceEnd = Math.round(((i + 1) / filesToDownload.length) * 80) + 10;
          setDownloadProgress(sliceStart);
          setTeraboxFileStatuses((prev) => ({ ...prev, [tbFile.id]: 'downloading' }));
          const initTbStatus =
            filesToDownload.length > 1
              ? `Mengunduh file ${i + 1} dari ${filesToDownload.length}: ${tbFile.filename}...`
              : `Mengunduh ${tbFile.filename}...`;
          setDownloadStatusText(initTbStatus);
          showDownloadProgressNotification({
            title: tbFile.filename,
            progress: sliceStart,
            statusText: initTbStatus,
            phase: 'downloading',
            autoEnabled: autoNotificationRef.current
          });

          const safeName = tbFile.filename.replace(/[^a-zA-Z0-9._-]/g, '_');
          const filename = safeName.startsWith('DownloaderZero_') ? safeName : `DownloaderZero_${safeName}`;
          const downloadHref = buildProxyHref(tbFile.url, filename, media, false);

          let tbPct = sliceStart;
          let tbStatus = initTbStatus;
          const tbBlob = await fetchVerifiedMediaBlob(downloadHref, tbFile.extension || 'mp4', {
            startPct: sliceStart,
            endPct: sliceEnd,
            signal,
            onProgress: (pct) => {
              if (signal.aborted) return;
              tbPct = pct;
              setDownloadProgress(pct);
              showDownloadProgressNotification({
                title: tbFile.filename,
                progress: pct,
                statusText: tbStatus,
                phase: 'downloading',
                autoEnabled: autoNotificationRef.current
              });
            },
            onStatusText: (text) => {
              if (signal.aborted) return;
              tbStatus = text;
              setDownloadStatusText(text);
              showDownloadProgressNotification({
                title: tbFile.filename,
                progress: tbPct,
                statusText: text,
                phase: 'downloading',
                autoEnabled: autoNotificationRef.current
              });
            }
          });

          if (signal.aborted) throw createAbortError();
          totalTbBytes += tbBlob.size;
          if (i > 0) {
            await new Promise((r) => setTimeout(r, 350));
          }
          if (signal.aborted) throw createAbortError();

          triggerBlobDownload(tbBlob, filename);
          setTeraboxFileStatuses((prev) => ({ ...prev, [tbFile.id]: 'done' }));

          const historyMediaType = tbFile.mediaType === 'audio' ? 'audio' : tbFile.mediaType === 'photos' ? 'photos' : 'video';
          await saveDownloadedMedia({
            sourceUrl: media.url,
            platform: 'terabox',
            title: tbFile.filename,
            author: media.author || 'TeraBox Cloud',
            thumbnail: tbFile.thumbnail || media.thumbnail || '',
            duration: tbFile.duration || 0,
            durationFormatted: tbFile.durationFormatted || '',
            quality: tbFile.size || 'Original',
            resolution: tbFile.extension.toUpperCase(),
            mediaType: historyMediaType,
            extension: (tbFile.extension as any) || 'mp4',
            filename,
            filesize: formatBytes(tbBlob.size),
            filesizeBytes: tbBlob.size,
            downloadUrl: tbFile.url,
            blob: tbBlob
          }).catch(() => {});
        }

        if (signal.aborted) throw createAbortError();
        await loadHistory();
        void logDownloadActivity({
          platform: 'terabox',
          url: media.url,
          resolution: filesToDownload.map((f) => f.extension.toUpperCase()).slice(0, 5).join(', ') || 'File',
          status: 'berhasil',
          mediaType: filesToDownload[0]?.mediaType || 'file',
          title: filesToDownload.map((f) => f.filename).join(', ')
        });
        setDownloadProgress(100);
        setDownloadStatusText('Unduhan selesai!');
        setCompletedLabel(
          filesToDownload.length > 1
            ? `${filesToDownload.length} File Terunduh!`
            : filesToDownload[0].mediaType === 'video'
              ? 'Video Terunduh!'
              : 'File Terunduh!'
        );
        setBerandaStage('completed');
        await showDownloadResultNotification({
          title: filesToDownload.length > 1 ? `${filesToDownload.length} File TeraBox` : filesToDownload[0].filename,
          subtitle: formatBytes(totalTbBytes),
          success: true,
          autoEnabled: autoNotificationRef.current
        });
      } catch (err: any) {
        if (signal.aborted || isDownloadAbortError(err)) {
          return;
        }
        console.error('[TeraBox] Selected files download error:', err);
        setBerandaStage('preview');
        setDownloadProgress(0);
        setDownloadStatusText('');
        setErrorMessage(err?.message || 'Gagal mengunduh berkas TeraBox.');
        await showDownloadResultNotification({
          title: filesToDownload.length > 1 ? `${filesToDownload.length} File TeraBox` : filesToDownload[0].filename,
          subtitle: err?.message || 'Gagal mengunduh berkas TeraBox.',
          success: false,
          autoEnabled: autoNotificationRef.current
        });
      } finally {
        if (activeDownloadAbortRef.current === abortCtrl) {
          activeDownloadAbortRef.current = null;
          activeDownloadInFlightRef.current = false;
        }
      }
    });
  };

  // Download only the checked TeraBox files via secondary "Unduh File (N)" button
  const handleDownloadSelectedTeraboxFiles = async () => {
    if (!preparedDownload || preparedDownload.media.platform !== 'terabox') return;
    const allFiles = preparedDownload.media.files || [];
    const chosenFiles = allFiles.filter((f) => selectedTeraboxFileIds.includes(f.id));
    if (chosenFiles.length === 0) return;
    await runTeraboxFilesDownload(chosenFiles);
  };

  // Download 1 individual TeraBox file from its row download button (direct Chrome download, stays in preview)
  const handleDownloadSingleTeraboxFile = async (tbFile: TeraboxFile) => {
    if (!preparedDownload) return;
    const { media } = preparedDownload;
    const safeName = tbFile.filename.replace(/[^a-zA-Z0-9._-]/g, '_');
    const filename = safeName.startsWith('DownloaderZero_') ? safeName : `DownloaderZero_${safeName}`;
    const tbFormat: MediaFormat = {
      id: tbFile.id,
      quality: tbFile.size || 'Original',
      resolution: (tbFile.extension || 'mp4').toUpperCase(),
      extension: (tbFile.extension || 'mp4') as any,
      filesize: tbFile.size,
      filesizeBytes: tbFile.sizeBytes,
      url: tbFile.url,
      type: tbFile.mediaType === 'audio' ? 'audio' : tbFile.mediaType === 'photos' ? 'photos' : 'video',
      isDirect: true
    };
    setErrorMessage(null);
    setTeraboxFileStatuses((prev) => ({ ...prev, [tbFile.id]: 'downloading' }));
    dispatchBrowserFileDownload({
      media,
      targetFormat: tbFormat,
      resolvedUrl: tbFile.url,
      filename,
      ext: tbFile.extension || 'mp4',
      filesizeLabel: tbFile.size || 'Original',
      noticeLabel: `Unduhan "${tbFile.filename}" dimulai di browser`,
      onResult: (ok) => {
        setTeraboxFileStatuses((prev) => ({ ...prev, [tbFile.id]: ok ? 'done' : 'error' }));
      }
    });
  };

  // Handle Spotify track selection (preview playback only)
  const handleSelectSpotifyTrack = (track: AudioTrack) => {
    setSelectedSpotifyTrackId(track.id);
    setSpotifyPlayTrigger((prev) => prev + 1);
  };

  // Resolve canonical full-song Spotify track URL (never mp3-preview)
  const getSpotifyCanonicalTrackUrl = (track: AudioTrack, fallbackUrl: string): string => {
    if (track.url?.startsWith('http') && !track.url.includes('mp3-preview')) {
      return track.url;
    }
    const trackId = track.id?.replace(/^sp-track-/, '') || '';
    if (trackId && !trackId.startsWith('sp-')) {
      return `https://open.spotify.com/track/${trackId}`;
    }
    return fallbackUrl;
  };

  // New UI ONLY: hand selected single file directly to Chrome/browser Download Manager (NO web progress screen, stays in preview)
  const handleNewUiSelectDownloadFormat = async (targetFormat: MediaFormat) => {
    if (berandaStage !== 'preview' || !preparedDownload || resolvingFormatKey) return;

    const { media, resolvedUrl: currentResolvedUrl } = preparedDownload;
    const customKey = localStorage.getItem('dz_neoxr_api_key') || '';
    const selectedTrack =
      media.platform === 'spotify' && media.tracks && media.tracks.length > 0
        ? media.tracks.find((t) => t.id === selectedSpotifyTrackId) || media.tracks[0]
        : undefined;
    const displayTitle = selectedTrack?.title || media.title || 'Media DownloaderZero';
    const formatKey = targetFormat.id || targetFormat.resolution || targetFormat.quality;

    setErrorMessage(null);

    try {
      let resolvedFormat: MediaFormat = targetFormat;
      let finalUrl = targetFormat.url;

      const cachedPrep = getCachedPrepared(media.url, targetFormat, serverMode, customKey);
      if (cachedPrep) {
        resolvedFormat = cachedPrep.format;
        finalUrl = cachedPrep.resolvedUrl;
      } else if (media.platform === 'spotify') {
        finalUrl = finalUrl || currentResolvedUrl || media.url;
      } else if (
        targetFormat.resolution?.toLowerCase() === 'original' &&
        currentResolvedUrl &&
        currentResolvedUrl.startsWith('http')
      ) {
        finalUrl = currentResolvedUrl;
      } else {
        const needsServerRes =
          !finalUrl ||
          !finalUrl.startsWith('http') ||
          Boolean(targetFormat.needsResolution);

        if (needsServerRes) {
          setResolvingFormatKey(formatKey);
          try {
            const resolved = await resolveFormatStreamOnServer(media, targetFormat, customKey);
            resolvedFormat = resolved.resolvedFormat;
            finalUrl = resolved.finalUrl;
            setCachedPrepared(media.url, resolvedFormat, serverMode, customKey, media, finalUrl);
          } catch (resErr: any) {
            if (targetFormat.type === 'audio' && currentResolvedUrl && currentResolvedUrl.startsWith('http')) {
              finalUrl = currentResolvedUrl;
            } else {
              throw resErr;
            }
          } finally {
            setResolvingFormatKey(null);
          }
        } else {
          setCachedPrepared(media.url, resolvedFormat, serverMode, customKey, media, finalUrl);
        }
      }

      if (!finalUrl || !finalUrl.startsWith('http')) {
        throw new Error('Tautan unduhan tidak tersedia dari server sumber saat ini.');
      }

      const effectiveTitle = selectedTrack?.title || media.title || 'media';
      const rawExt = resolvedFormat.extension || (resolvedFormat.type === 'audio' ? 'mp3' : resolvedFormat.type === 'photos' ? 'jpg' : 'mp4');
      const ext =
        resolvedFormat.type === 'photos' && rawExt === 'zip'
          ? (/\.(png)(?:[?#]|$)/i.test(finalUrl) ? 'png' : 'jpg')
          : rawExt;
      const sanitizedTitle = effectiveTitle.slice(0, 40).replace(/[^a-zA-Z0-9_-]/g, '_');
      const rawResTag =
        resolvedFormat.type === 'photos'
          ? 'Ultra_HD'
          : (resolvedFormat.resolution || resolvedFormat.quality.split(' ')[0] || (resolvedFormat.type === 'audio' ? 'Audio' : '1080p'));
      const resTag = rawResTag.replace(/\s+/g, '_');
      const filename = `DownloaderZero_${sanitizedTitle}_${resTag}.${ext}`;

      const effectiveUrl =
        media.platform === 'spotify' && selectedTrack
          ? getSpotifyCanonicalTrackUrl(selectedTrack, finalUrl)
          : resolvedFormat.type === 'photos' && media.images?.[0]?.startsWith('http')
            ? media.images[0]
            : finalUrl;

      dispatchBrowserFileDownload({
        media,
        targetFormat:
          resolvedFormat.type === 'photos'
            ? { ...resolvedFormat, resolution: 'Ultra HD', quality: 'Foto Ultra HD' }
            : resolvedFormat,
        resolvedUrl: effectiveUrl,
        filename,
        trackOverride: selectedTrack,
        ext,
        noticeLabel: `Unduhan dimulai di browser (${resolvedFormat.resolution || rawResTag})`
      });
    } catch (err: any) {
      setResolvingFormatKey(null);
      console.error('Direct browser download error:', err);
      void logDownloadActivity({
        platform: media.platform,
        url: media.url,
        resolution: targetFormat.resolution || targetFormat.quality || '-',
        status: 'gagal',
        mediaType: targetFormat.type,
        title: displayTitle,
        detail: err?.message || String(err || 'Gagal menyiapkan tautan unduhan.')
      });
      invalidateCacheForUrl(media.url);
      if (url.trim() && url.trim() !== media.url) {
        invalidateCacheForUrl(url.trim());
      }
      setErrorMessage(err?.message || 'Gagal menyiapkan tautan unduhan. Silakan coba kembali.');
    }
  };

  // Download 1 individual full song from Spotify playlist row button (direct Chrome download)
  const handleDownloadSingleSpotifyTrack = async (track: AudioTrack) => {
    if (!preparedDownload) return;
    const { media, format: targetFormat } = preparedDownload;
    const effectiveUrl = getSpotifyCanonicalTrackUrl(track, media.url);
    const brMatch =
      (targetFormat?.resolution || '').match(/(320|256|192|128|64)/) ||
      (targetFormat?.id || '').match(/(320|256|192|128|64)/) ||
      String(selectedAudioQuality || '').match(/(320|256|192|128|64)/);
    const activeKbps = brMatch ? brMatch[1] : '320';
    const safeTitle = (track.title || 'Spotify_Track').slice(0, 40).replace(/[^a-zA-Z0-9_-]/g, '_');
    const filename = `DownloaderZero_${safeTitle}_${activeKbps}kbps.mp3`;

    setErrorMessage(null);
    setSpotifyTrackStatuses((prev) => ({ ...prev, [track.id]: 'downloading' }));
    dispatchBrowserFileDownload({
      media,
      targetFormat: {
        ...targetFormat,
        type: 'audio',
        extension: 'mp3',
        quality: `${activeKbps} kbps (MP3 Lagu Penuh)`,
        resolution: `${activeKbps} kbps`
      },
      resolvedUrl: effectiveUrl,
      filename,
      trackOverride: track,
      ext: 'mp3',
      noticeLabel: `Unduhan "${track.title}" dimulai di browser (${activeKbps} kbps)`,
      onResult: (ok) => {
        setSpotifyTrackStatuses((prev) => ({ ...prev, [track.id]: ok ? 'done' : 'error' }));
      }
    });
  };

  // Download 1 individual slide photo by serial number (direct Chrome download, never wraps in ZIP)
  const handleDownloadSingleSlidePhoto = async (photoUrl: string, slideIndex: number) => {
    if (!preparedDownload || !photoUrl || !photoUrl.startsWith('http')) return;
    const { media, format: baseFormat } = preparedDownload;
    const slideNumber = slideIndex + 1;
    const extMatch = photoUrl.match(/\.(png|jpg|jpeg)(?:[?#]|$)/i);
    const rawExt = extMatch ? extMatch[1].toLowerCase() : 'jpg';
    const ext: 'jpg' | 'png' = rawExt === 'png' ? 'png' : 'jpg';

    const sanitizedTitle = (media.title || 'Media_Foto').slice(0, 35).replace(/[^a-zA-Z0-9_-]/g, '_');
    const serialTag = String(slideNumber).padStart(2, '0');
    const filename = `DownloaderZero_${sanitizedTitle}_foto_${serialTag}_Ultra_HD.${ext}`;

    setErrorMessage(null);
    setPhotoDownloadStatuses((prev) => ({ ...prev, [slideIndex]: 'downloading' }));
    dispatchBrowserFileDownload({
      media,
      targetFormat: {
        ...baseFormat,
        type: 'photos',
        extension: ext,
        quality: `Foto #${slideNumber} · Ultra HD`,
        resolution: 'Ultra HD'
      },
      resolvedUrl: photoUrl,
      filename,
      ext,
      noticeLabel: `Unduhan Foto #${slideNumber} dimulai di browser`,
      onResult: (ok) => {
        setPhotoDownloadStatuses((prev) => ({ ...prev, [slideIndex]: ok ? 'done' : 'error' }));
      }
    });
  };

  // Download ALL tracks in Spotify playlist into 1 ZIP archive using max 10 concurrent queue
  const handleDownloadAllSpotifyZip = async () => {
    if (berandaStage !== 'preview' || !preparedDownload || activeDownloadInFlightRef.current) return;
    const { media, format: targetFormat } = preparedDownload;
    const tracks = media.tracks || [];
    if (tracks.length === 0) return;

    activeDownloadInFlightRef.current = true;
    const abortCtrl = beginDownloadAbortController();
    const { signal } = abortCtrl;
    setErrorMessage(null);
    setBerandaStage('downloading');
    setDownloadProgress(6);
    const total = tracks.length;
    const MAX_CONCURRENT = Math.min(10, total);
    const initText =
      total > 10
        ? `Menyiapkan antrean ${total} lagu penuh (maks 10 paralel, sisanya mengantri)...`
        : `Mengunduh ${total} lagu penuh secara paralel...`;
    setDownloadStatusText(initText);
    resetProgressNotificationThrottle();
    showDownloadProgressNotification({
      title: media.title || 'Playlist Spotify',
      progress: 6,
      statusText: initText,
      phase: 'downloading',
      autoEnabled: autoNotificationRef.current
    });

    await withDownloadWebLock(async () => {
      try {
        const results: Array<{ index: number; entryName: string; blob: Blob } | null> = new Array(total).fill(null);
        let nextCursor = 0;
        let finishedCount = 0;
        let successCount = 0;

        const fetchSingleTrackWithRetry = async (trk: AudioTrack, idx: number): Promise<Blob | null> => {
          const effectiveUrl = getSpotifyCanonicalTrackUrl(trk, media.url);
          const safeTrackName = (trk.title || `Track_${idx + 1}`).slice(0, 45).replace(/[^a-zA-Z0-9._ -]/g, '_').trim();
          const downloadHref = buildProxyHref(effectiveUrl, `${safeTrackName}.mp3`, media, false, trk, targetFormat);

          for (let attempt = 0; attempt < 2; attempt++) {
            if (signal.aborted) return null;
            try {
              const res = await fetch(downloadHref, { credentials: 'same-origin', signal });
              if (!res.ok) continue;
              const ct = (res.headers.get('content-type') || '').toLowerCase();
              if (ct.includes('text/html')) continue;
              const blob = await res.blob();
              if (signal.aborted) return null;
              if (blob.size >= 10000) {
                return blob;
              }
            } catch (fetchErr) {
              if (signal.aborted || isDownloadAbortError(fetchErr)) return null;
            }
            if (signal.aborted) return null;
            await new Promise((r) => setTimeout(r, 400));
          }
          return null;
        };

        const worker = async () => {
          while (!signal.aborted) {
            const idx = nextCursor;
            nextCursor += 1;
            if (idx >= total) break;

            const trk = tracks[idx];
            const blob = await fetchSingleTrackWithRetry(trk, idx);
            if (signal.aborted) break;
            if (blob) {
              const cleanArtist = (trk.artist || 'Artist').slice(0, 30).replace(/[\\/:*?"<>|]/g, '_').trim();
              const cleanTitle = (trk.title || `Track_${idx + 1}`).slice(0, 45).replace(/[\\/:*?"<>|]/g, '_').trim();
              const entryName = `${String(idx + 1).padStart(2, '0')}_${cleanArtist} - ${cleanTitle}.mp3`;
              results[idx] = { index: idx, entryName, blob };
              successCount += 1;
            }

            finishedCount += 1;
            const remainingQueue = Math.max(0, total - finishedCount);
            const pct = 8 + Math.round((finishedCount / total) * 76);
            const stText =
              remainingQueue > 0 && total > 10
                ? `Mengunduh ${finishedCount} / ${total} lagu (${successCount} selesai · ${remainingQueue} dalam antrean)...`
                : `Mengunduh ${finishedCount} / ${total} lagu penuh (${successCount} berhasil)...`;
            setDownloadProgress(pct);
            setDownloadStatusText(stText);
            showDownloadProgressNotification({
              title: media.title || 'Playlist Spotify',
              progress: pct,
              statusText: stText,
              phase: 'downloading',
              autoEnabled: autoNotificationRef.current
            });
          }
        };

        // Launch worker pool capped at max 10 concurrent downloads
        await Promise.all(Array.from({ length: MAX_CONCURRENT }, () => worker()));
        if (signal.aborted) throw createAbortError();

        if (successCount === 0) {
          throw new Error('Gagal mengunduh lagu-lagu dari playlist Spotify. Silakan coba lagi.');
        }

        setDownloadProgress(88);
        setDownloadStatusText(`Mengemas ${successCount} lagu penuh MP3 ke dalam 1 file ZIP...`);

        const zip = new JSZip();
        const sanitizedPlaylist = (media.title || 'Spotify_Playlist').slice(0, 35).replace(/[^a-zA-Z0-9_-]/g, '_');
        const folder = zip.folder(sanitizedPlaylist) || zip;

        for (const item of results) {
          if (item) {
            folder.file(item.entryName, item.blob);
          }
        }

        // Use STORE (fast) because MP3 frames are already compressed
        const zipBlob = await zip.generateAsync({
          type: 'blob',
          compression: 'STORE'
        });
        if (signal.aborted) throw createAbortError();

        const zipFilename = `DownloaderZero_${sanitizedPlaylist}_${successCount}Lagu.zip`;
        triggerBlobDownload(zipBlob, zipFilename);

        const brZipMatch =
          (targetFormat?.resolution || '').match(/(320|256|192|128|64)/) ||
          (targetFormat?.id || '').match(/(320|256|192|128|64)/) ||
          String(selectedAudioQuality || '').match(/(320|256|192|128|64)/);
        const zipKbps = brZipMatch ? brZipMatch[1] : '320';

        await saveDownloadedMedia({
          sourceUrl: media.url,
          platform: 'spotify',
          title: `${media.title || 'Playlist Spotify'} (${successCount} Lagu MP3)`,
          author: media.author || 'Spotify Playlist',
          album: media.album || media.title,
          thumbnail: media.thumbnail || tracks[0]?.thumbnail || '',
          quality: `${successCount} Lagu MP3 (ZIP)`,
          resolution: `${zipKbps} kbps ZIP`,
          mediaType: 'audio',
          extension: 'zip',
          filename: zipFilename,
          filesize: formatBytes(zipBlob.size),
          filesizeBytes: zipBlob.size,
          downloadUrl: media.url,
          blob: zipBlob
        }).catch(() => {});

        await loadHistory();
        void logDownloadActivity({
          platform: 'spotify',
          url: media.url,
          resolution: `${successCount}/${total} Lagu ZIP`,
          status: 'berhasil',
          mediaType: 'audio',
          title: media.title || 'Playlist Spotify'
        });

        setDownloadProgress(100);
        setDownloadStatusText('Unduhan selesai!');
        setCompletedLabel(
          successCount === total
            ? `${successCount} Lagu Terunduh (ZIP)!`
            : `${successCount} dari ${total} Lagu Terunduh (ZIP)!`
        );
        setBerandaStage('completed');

        await showDownloadResultNotification({
          title: media.title || 'Playlist Spotify',
          subtitle: `${successCount} lagu MP3 · ${formatBytes(zipBlob.size)}`,
          success: true,
          autoEnabled: autoNotificationRef.current
        });
      } catch (err: any) {
        if (signal.aborted || isDownloadAbortError(err)) {
          return;
        }
        console.error('Spotify playlist ZIP error:', err);
        void logDownloadActivity({
          platform: 'spotify',
          url: media.url,
          resolution: `${total} Lagu ZIP`,
          status: 'gagal',
          mediaType: 'audio',
          title: media.title || 'Playlist Spotify',
          detail: err?.message || String(err || 'Gagal mengunduh playlist Spotify menjadi ZIP.')
        });
        setBerandaStage('preview');
        setDownloadProgress(0);
        setDownloadStatusText('');
        setErrorMessage(err?.message || 'Gagal mengunduh playlist Spotify menjadi ZIP.');
        await showDownloadResultNotification({
          title: media.title || 'Playlist Spotify',
          subtitle: err?.message || 'Gagal mengunduh playlist Spotify.',
          success: false,
          autoEnabled: autoNotificationRef.current
        });
      } finally {
        if (activeDownloadAbortRef.current === abortCtrl) {
          activeDownloadAbortRef.current = null;
          activeDownloadInFlightRef.current = false;
        }
      }
    });
  };

  // Shared single-item download pipeline: authenticated stream validation -> local Blob download (never .html, never opens server URL)
  const executeSingleMediaDownload = async ({
    media,
    targetFormat,
    resolvedUrl,
    startPct = 15,
    onProgress,
    onStatusText,
    signal
  }: {
    media: MediaMetadata;
    targetFormat: MediaFormat;
    resolvedUrl: string;
    startPct?: number;
    onProgress: (pct: number) => void;
    onStatusText: (text: string) => void;
    signal?: AbortSignal;
  }): Promise<{ completedLabel: string; filesize: string; filesizeBytes: number; extension: string; resolution: string }> => {
    const activePhotoSlideImages = media.images;
    const selectedTrack =
      media.platform === 'spotify' && media.tracks && media.tracks.length > 0
        ? media.tracks.find((t) => t.id === selectedSpotifyTrackId) || media.tracks[0]
        : undefined;

    const effectiveTitle = selectedTrack?.title || media.title || 'media';
    const effectiveAuthor = selectedTrack?.artist || media.author || media.platform;
    const effectiveThumb = selectedTrack?.thumbnail || media.thumbnail || '';
    const effectiveDuration = selectedTrack?.duration || media.duration || (targetFormat.type === 'audio' ? 210 : 60);
    const effectiveDurationFmt = selectedTrack?.durationFormatted || media.durationFormatted || formatDuration(effectiveDuration);

    let effectiveUrl = resolvedUrl;
    if (media.platform === 'spotify' && selectedTrack) {
      effectiveUrl = getSpotifyCanonicalTrackUrl(selectedTrack, resolvedUrl || media.url);
    } else if (targetFormat.type === 'photos') {
      const singlePhotoUrl = (activePhotoSlideImages && activePhotoSlideImages[0]) || resolvedUrl;
      if (singlePhotoUrl && singlePhotoUrl.startsWith('http')) {
        effectiveUrl = singlePhotoUrl;
      }
    }

    const rawExt = targetFormat.extension || (targetFormat.type === 'audio' ? 'mp3' : targetFormat.type === 'photos' ? 'jpg' : 'mp4');
    const ext =
      targetFormat.type === 'photos' && rawExt === 'zip'
        ? (/\.(png)(?:[?#]|$)/i.test(effectiveUrl) ? 'png' : 'jpg')
        : rawExt;
    const sanitizedTitle = effectiveTitle.slice(0, 40).replace(/[^a-zA-Z0-9_-]/g, '_');
    const rawResTag =
      targetFormat.type === 'photos'
        ? 'Ultra_HD'
        : (targetFormat.resolution || targetFormat.quality.split(' ')[0] || (targetFormat.type === 'audio' ? 'Audio' : '1080p'));
    const resTag = rawResTag.replace(/\s+/g, '_');
    const filename = `DownloaderZero_${sanitizedTitle}_${resTag}.${ext}`;

    const effectiveFormatForHistory: MediaFormat =
      targetFormat.type === 'photos'
        ? { ...targetFormat, resolution: 'Ultra HD', quality: 'Foto Ultra HD' }
        : targetFormat;

    const downloadHref = buildProxyHref(effectiveUrl, filename, media, false, selectedTrack, effectiveFormatForHistory);

    onProgress(startPct);
    onStatusText('Mengunduh berkas media asli...');
    const mediaBlob = await fetchVerifiedMediaBlob(downloadHref, ext, {
      startPct,
      endPct: 97,
      onProgress,
      onStatusText,
      signal
    });

    if (signal?.aborted) {
      throw createAbortError();
    }

    onProgress(98);
    onStatusText('Menyimpan file ke perangkat...');
    triggerBlobDownload(mediaBlob, filename);

    try {
      const finalThumbnail =
        effectiveThumb || (media.platform === 'spotify' ? 'https://open.spotifycdn.com/cdn/images/favicon.0f31d2ea.ico' : '');

      const formattedSize = formatBytes(mediaBlob.size);
      const resolvedQualityLabel = effectiveFormatForHistory.quality || (targetFormat.type === 'audio' ? `${selectedAudioQuality} kbps` : selectedVideoRes);
      const resolvedResLabel = effectiveFormatForHistory.resolution || (targetFormat.type === 'audio' ? `${selectedAudioQuality} kbps` : selectedVideoRes);

      await saveDownloadedMedia({
        sourceUrl: media.url,
        platform: media.platform,
        title: effectiveTitle || 'Media DownloaderZero',
        author: effectiveAuthor || media.platform,
        artist: effectiveAuthor,
        album: selectedTrack?.album || media.album,
        thumbnail: finalThumbnail,
        duration: effectiveDuration,
        durationFormatted: effectiveDurationFmt,
        quality: resolvedQualityLabel,
        resolution: resolvedResLabel,
        mediaType: targetFormat.type,
        extension: ext as any,
        filename,
        filesize: formattedSize,
        filesizeBytes: mediaBlob.size,
        downloadUrl: effectiveUrl,
        songInfo: media.songInfo,
        blob: mediaBlob
      });
      await loadHistory();
    } catch (histErr) {
      console.warn('Save history notice:', histErr);
    }

    void logDownloadActivity({
      platform: media.platform,
      url: media.url,
      resolution: targetFormat.resolution || targetFormat.quality || (targetFormat.type === 'audio' ? `${selectedAudioQuality} kbps` : selectedVideoRes),
      status: 'berhasil',
      mediaType: targetFormat.type,
      title: effectiveTitle || 'Media DownloaderZero'
    });

    return {
      completedLabel:
        targetFormat.type === 'audio'
          ? 'Audio Terunduh!'
          : targetFormat.type === 'photos'
            ? 'Foto Terunduh!'
            : 'Video Terunduh!',
      filesize: formatBytes(mediaBlob.size),
      filesizeBytes: mediaBlob.size,
      extension: ext,
      resolution: effectiveFormatForHistory.resolution || (targetFormat.type === 'audio' ? `${selectedAudioQuality} kbps` : selectedVideoRes)
    };
  };

  // Execute actual download when user clicks the "Download" button in BerandaResultView
  // Single files -> instant Chrome native download (NO downloading screen).
  // ZIP / multi-file archives -> keep web downloading progress screen with Cancel button.
  const handleExecuteActualDownload = async () => {
    if (berandaStage !== 'preview' || !preparedDownload || activeDownloadInFlightRef.current) return;
    const { media, format: targetFormat, resolvedUrl } = preparedDownload;

    // Single TeraBox file -> direct Chrome download (no web downloading screen)
    if (media.platform === 'terabox') {
      const tbFiles = media.files && media.files.length > 0
        ? media.files
        : [{
            id: media.id,
            filename: media.title || 'TeraBox_File.mp4',
            size: targetFormat.filesize,
            sizeBytes: targetFormat.filesizeBytes,
            extension: targetFormat.extension || 'mp4',
            thumbnail: media.thumbnail,
            duration: media.duration,
            durationFormatted: media.durationFormatted,
            url: resolvedUrl || targetFormat.url,
            mediaType: targetFormat.type === 'audio' ? 'audio' as const : targetFormat.type === 'photos' ? 'photos' as const : 'video' as const
          }];

      if (tbFiles.length === 1) {
        const tbFile = tbFiles[0];
        const safeName = tbFile.filename.replace(/[^a-zA-Z0-9._-]/g, '_');
        const filename = safeName.startsWith('DownloaderZero_') ? safeName : `DownloaderZero_${safeName}`;
        setErrorMessage(null);
        setTeraboxFileStatuses((prev) => ({ ...prev, [tbFile.id]: 'downloading' }));
        dispatchBrowserFileDownload({
          media,
          targetFormat: {
            ...targetFormat,
            resolution: (tbFile.extension || 'mp4').toUpperCase(),
            extension: (tbFile.extension || 'mp4') as any,
            quality: tbFile.size || 'Original',
            filesize: tbFile.size,
            filesizeBytes: tbFile.sizeBytes
          },
          resolvedUrl: tbFile.url,
          filename,
          ext: tbFile.extension || 'mp4',
          filesizeLabel: tbFile.size || 'Original',
          noticeLabel: `Unduhan "${tbFile.filename}" dimulai di browser`,
          onResult: (ok) => {
            setTeraboxFileStatuses((prev) => ({ ...prev, [tbFile.id]: ok ? 'done' : 'error' }));
          }
        });
        return;
      }
    }

    // Single non-ZIP media (single video, audio, Spotify track, or single photo) -> direct Chrome download
    const isPhotoZip = Boolean(targetFormat.type === 'photos' && media.images && media.images.length > 1);
    const isTeraboxZip = Boolean(media.platform === 'terabox' && media.files && media.files.length > 1);
    if (!isPhotoZip && !isTeraboxZip) {
      const selectedTrack =
        media.platform === 'spotify' && media.tracks && media.tracks.length > 0
          ? media.tracks.find((t) => t.id === selectedSpotifyTrackId) || media.tracks[0]
          : undefined;
      const effectiveTitle = selectedTrack?.title || media.title || 'media';
      let effectiveUrl = resolvedUrl;
      if (media.platform === 'spotify' && selectedTrack) {
        effectiveUrl = getSpotifyCanonicalTrackUrl(selectedTrack, resolvedUrl || media.url);
      } else if (targetFormat.type === 'photos') {
        const singlePhotoUrl = (media.images && media.images[0]) || resolvedUrl;
        if (singlePhotoUrl && singlePhotoUrl.startsWith('http')) {
          effectiveUrl = singlePhotoUrl;
        }
      }
      const rawExt = targetFormat.extension || (targetFormat.type === 'audio' ? 'mp3' : targetFormat.type === 'photos' ? 'jpg' : 'mp4');
      const ext =
        targetFormat.type === 'photos' && rawExt === 'zip'
          ? (/\.(png)(?:[?#]|$)/i.test(effectiveUrl) ? 'png' : 'jpg')
          : rawExt;
      const sanitizedTitle = effectiveTitle.slice(0, 40).replace(/[^a-zA-Z0-9_-]/g, '_');
      const rawResTag =
        targetFormat.type === 'photos'
          ? 'Ultra_HD'
          : (targetFormat.resolution || targetFormat.quality.split(' ')[0] || (targetFormat.type === 'audio' ? 'Audio' : '1080p'));
      const filename = `DownloaderZero_${sanitizedTitle}_${rawResTag.replace(/\s+/g, '_')}.${ext}`;
      setErrorMessage(null);
      dispatchBrowserFileDownload({
        media,
        targetFormat:
          targetFormat.type === 'photos'
            ? { ...targetFormat, resolution: 'Ultra HD', quality: 'Foto Ultra HD' }
            : targetFormat,
        resolvedUrl: effectiveUrl,
        filename,
        trackOverride: selectedTrack,
        ext,
        noticeLabel: `Unduhan dimulai di browser (${targetFormat.resolution || rawResTag})`
      });
      return;
    }

    // ZIP Downloads ONLY (TeraBox multi-file ZIP & Photo Slideshow ZIP) keep full web progress screen
    activeDownloadInFlightRef.current = true;
    const abortCtrl = beginDownloadAbortController();
    const { signal } = abortCtrl;

    setErrorMessage(null);
    setChromeDownloadHref(null);
    setChromeDownloadFilename(null);
    setHasTriggeredDownload(true);
    setBerandaStage('downloading');
    setDownloadProgress(12);
    setDownloadStatusText('Mengemas arsip ZIP...');
    resetProgressNotificationThrottle();
    showDownloadProgressNotification({
      title: media.title || 'Media DownloaderZero',
      progress: 12,
      statusText: 'Mengemas arsip ZIP...',
      phase: 'downloading',
      autoEnabled: autoNotificationRef.current
    });

    await withDownloadWebLock(async () => {
      try {
        // CASE A: TeraBox multiple-file ZIP
        if (media.platform === 'terabox') {
          const allFiles = media.files && media.files.length > 0 ? media.files : [];

          if (allFiles.length === 1) {
            const tbFile = allFiles[0];
            setTeraboxFileStatuses((prev) => ({ ...prev, [tbFile.id]: 'downloading' }));
            setDownloadProgress(10);
            const initTbStatus = `Mengunduh ${tbFile.filename}...`;
            setDownloadStatusText(initTbStatus);
            showDownloadProgressNotification({
              title: tbFile.filename,
              progress: 10,
              statusText: initTbStatus,
              phase: 'downloading',
              autoEnabled: autoNotificationRef.current
            });

            const safeName = tbFile.filename.replace(/[^a-zA-Z0-9._-]/g, '_');
            const filename = safeName.startsWith('DownloaderZero_') ? safeName : `DownloaderZero_${safeName}`;
            const downloadHref = buildProxyHref(tbFile.url, filename, media, false);

            let tbPct = 10;
            let tbStatus = initTbStatus;
            const tbBlob = await fetchVerifiedMediaBlob(downloadHref, tbFile.extension || 'mp4', {
              startPct: 10,
              endPct: 95,
              signal,
              onProgress: (pct) => {
                if (signal.aborted) return;
                tbPct = pct;
                setDownloadProgress(pct);
                showDownloadProgressNotification({
                  title: tbFile.filename,
                  progress: pct,
                  statusText: tbStatus,
                  phase: 'downloading',
                  autoEnabled: autoNotificationRef.current
                });
              },
              onStatusText: (text) => {
                if (signal.aborted) return;
                tbStatus = text;
                setDownloadStatusText(text);
                showDownloadProgressNotification({
                  title: tbFile.filename,
                  progress: tbPct,
                  statusText: text,
                  phase: 'downloading',
                  autoEnabled: autoNotificationRef.current
                });
              }
            });

            if (signal.aborted) throw createAbortError();
            triggerBlobDownload(tbBlob, filename);
            setTeraboxFileStatuses((prev) => ({ ...prev, [tbFile.id]: 'done' }));

            const historyMediaType = tbFile.mediaType === 'audio' ? 'audio' : tbFile.mediaType === 'photos' ? 'photos' : 'video';
            await saveDownloadedMedia({
              sourceUrl: media.url,
              platform: 'terabox',
              title: tbFile.filename,
              author: media.author || 'TeraBox Cloud',
              thumbnail: tbFile.thumbnail || media.thumbnail || '',
              duration: tbFile.duration || 0,
              durationFormatted: tbFile.durationFormatted || '',
              quality: tbFile.size || 'Original',
              resolution: tbFile.extension.toUpperCase(),
              mediaType: historyMediaType,
              extension: (tbFile.extension as any) || 'mp4',
              filename,
              filesize: formatBytes(tbBlob.size),
              filesizeBytes: tbBlob.size,
              downloadUrl: tbFile.url,
              blob: tbBlob
            }).catch(() => {});

            await loadHistory();
            void logDownloadActivity({
              platform: 'terabox',
              url: media.url,
              resolution: tbFile.extension.toUpperCase() || targetFormat.resolution || 'File',
              status: 'berhasil',
              mediaType: tbFile.mediaType || 'file',
              title: tbFile.filename
            });
            setDownloadProgress(100);
            setDownloadStatusText('Unduhan selesai!');
            setCompletedLabel(tbFile.mediaType === 'video' ? 'Video Terunduh!' : 'File Terunduh!');
            setBerandaStage('completed');
            await showDownloadResultNotification({
              title: tbFile.filename,
              subtitle: formatBytes(tbBlob.size),
              success: true,
              autoEnabled: autoNotificationRef.current
            });
            return;
          }

          // Multiple files: download ALL files into 1 ZIP archive (preserving nested folderPath)
          const total = allFiles.length;
          const zip = new JSZip();
          const sanitizedTitle = (media.title || 'TeraBox_Files').slice(0, 35).replace(/[^a-zA-Z0-9_-]/g, '_');
          const usedEntryNames = new Set<string>();
          let addedCount = 0;

          for (let i = 0; i < total; i++) {
            if (signal.aborted) throw createAbortError();
            const tbFile = allFiles[i];
            const sliceStart = Math.round((i / total) * 76) + 6;
            const sliceEnd = Math.round(((i + 1) / total) * 76) + 6;
            const statusText = `Mengemas file ${i + 1} dari ${total}: ${tbFile.filename}...`;
            setDownloadProgress(sliceStart);
            setDownloadStatusText(statusText);
            setTeraboxFileStatuses((prev) => ({ ...prev, [tbFile.id]: 'downloading' }));
            showDownloadProgressNotification({
              title: media.title || 'TeraBox ZIP',
              progress: sliceStart,
              statusText,
              phase: 'downloading',
              autoEnabled: autoNotificationRef.current
            });

            const safeName = tbFile.filename.replace(/[<>:"/\\|?*]+/g, '_').trim() || `file_${i + 1}.${tbFile.extension || 'mp4'}`;
            const safeFolder = tbFile.folderPath
              ? tbFile.folderPath
                  .split('/')
                  .map((seg) => seg.replace(/[<>:"/\\|?*]+/g, '_').trim())
                  .filter(Boolean)
                  .join('/')
              : '';
            let entryPath = safeFolder ? `${safeFolder}/${safeName}` : safeName;
            if (usedEntryNames.has(entryPath)) {
              const dot = entryPath.lastIndexOf('.');
              entryPath = dot > 0
                ? `${entryPath.slice(0, dot)}_${i + 1}${entryPath.slice(dot)}`
                : `${entryPath}_${i + 1}`;
            }
            usedEntryNames.add(entryPath);

            const downloadHref = buildProxyHref(tbFile.url, safeName, media, false);
            try {
              const tbBlob = await fetchVerifiedMediaBlob(downloadHref, tbFile.extension || 'mp4', {
                startPct: sliceStart,
                endPct: sliceEnd,
                signal,
                onProgress: (pct) => {
                  if (signal.aborted) return;
                  setDownloadProgress(pct);
                  showDownloadProgressNotification({
                    title: media.title || 'TeraBox ZIP',
                    progress: pct,
                    statusText,
                    phase: 'downloading',
                    autoEnabled: autoNotificationRef.current
                  });
                }
              });
              if (signal.aborted) throw createAbortError();
              zip.file(entryPath, tbBlob);
              addedCount++;
              setTeraboxFileStatuses((prev) => ({ ...prev, [tbFile.id]: 'done' }));
            } catch (fileErr) {
              if (signal.aborted || isDownloadAbortError(fileErr)) throw createAbortError();
              console.warn(`[TeraBox ZIP] Failed to fetch ${tbFile.filename}:`, fileErr);
              setTeraboxFileStatuses((prev) => ({ ...prev, [tbFile.id]: 'error' }));
            }
          }

          if (signal.aborted) throw createAbortError();
          if (addedCount === 0) {
            throw new Error('Gagal mengunduh berkas TeraBox dari server sumber.');
          }

          setDownloadProgress(86);
          setDownloadStatusText('Mengemas semua file ke dalam ZIP...');
          const zipBlob = await zip.generateAsync({
            type: 'blob',
            compression: 'DEFLATE',
            compressionOptions: { level: 5 }
          });
          if (signal.aborted) throw createAbortError();
          const zipFilename = `DownloaderZero_${sanitizedTitle}_${addedCount}_File.zip`;
          triggerBlobDownload(zipBlob, zipFilename);

          await saveDownloadedMedia({
            sourceUrl: media.url,
            platform: 'terabox',
            title: `${media.title || 'TeraBox'} (${addedCount} File)`,
            author: media.author || 'TeraBox Cloud',
            thumbnail: media.thumbnail || allFiles.find((f) => f.thumbnail)?.thumbnail || '',
            quality: `${addedCount} File (ZIP)`,
            resolution: 'ZIP',
            mediaType: 'video',
            extension: 'zip',
            filename: zipFilename,
            filesize: formatBytes(zipBlob.size),
            filesizeBytes: zipBlob.size,
            downloadUrl: allFiles[0].url,
            blob: zipBlob
          }).catch(() => {});

          await loadHistory();
          void logDownloadActivity({
            platform: 'terabox',
            url: media.url,
            resolution: `ZIP (${addedCount} File)`,
            status: 'berhasil',
            mediaType: 'file',
            title: media.title || `${addedCount} File TeraBox`
          });

          setDownloadProgress(100);
          setDownloadStatusText('Unduhan selesai!');
          setCompletedLabel(`${addedCount} File TeraBox (ZIP) Terunduh!`);
          setBerandaStage('completed');
          await showDownloadResultNotification({
            title: `${media.title || 'TeraBox'} (${addedCount} File ZIP)`,
            subtitle: formatBytes(zipBlob.size),
            success: true,
            autoEnabled: autoNotificationRef.current
          });
          return;
        }

        // CASE B: Photo Slideshow (2+ images -> ZIP, 1 image -> JPG/PNG, automatic Ultra HD)
        const activePhotoSlideImages = media.images;
        const activePhotoResLabel = 'Ultra HD';

        if (targetFormat.type === 'photos' && activePhotoSlideImages && activePhotoSlideImages.length > 1) {
          const total = activePhotoSlideImages.length;
          const zip = new JSZip();
          const sanitizedTitle = (media.title || 'Media_Photos').slice(0, 30).replace(/[^a-zA-Z0-9_-]/g, '_');
          const folder = zip.folder(sanitizedTitle) || zip;

          let downloadedPhotoCount = 0;
          for (let i = 0; i < total; i++) {
            if (signal.aborted) throw createAbortError();
            const pText = `Mengunduh foto ${i + 1} dari ${total} (${activePhotoResLabel})...`;
            const pPct = 10 + Math.round(((i + 1) / total) * 70);
            setDownloadStatusText(pText);
            setDownloadProgress(pPct);
            showDownloadProgressNotification({
              title: media.title || 'Slide Foto',
              progress: pPct,
              statusText: pText,
              phase: 'downloading',
              autoEnabled: autoNotificationRef.current
            });

            const imgUrl = activePhotoSlideImages[i];
            const isPng = /\.(png)(?:[?#]|$)/i.test(imgUrl);
            const photoExt = isPng ? 'png' : 'jpg';
            const photoEntryName = `${sanitizedTitle}_foto_${String(i + 1).padStart(2, '0')}.${photoExt}`;
            const slideProxyHref = `/api/proxy-download?url=${encodeURIComponent(imgUrl)}&filename=${encodeURIComponent(photoEntryName)}&platform=${encodeURIComponent(media.platform)}&sourceUrl=${encodeURIComponent(media.url)}&server=${encodeURIComponent(serverMode)}`;

            for (let attempt = 0; attempt < 2; attempt++) {
              if (signal.aborted) throw createAbortError();
              try {
                const res = await fetch(attempt === 0 ? slideProxyHref : `${slideProxyHref}&_rt=1`, { credentials: 'same-origin', signal });
                if (res.ok) {
                  const ct = (res.headers.get('content-type') || '').toLowerCase();
                  if (!ct.includes('text/html') && !ct.includes('application/json')) {
                    const imgBlob = await res.blob();
                    if (signal.aborted) throw createAbortError();
                    if (imgBlob.size >= 500) {
                      folder.file(photoEntryName, imgBlob);
                      downloadedPhotoCount++;
                      break;
                    }
                  }
                }
              } catch (fetchErr) {
                if (signal.aborted || isDownloadAbortError(fetchErr)) throw createAbortError();
              }
              if (attempt === 0 && !signal.aborted) {
                await new Promise((r) => setTimeout(r, 300));
              }
            }
          }
          if (signal.aborted) throw createAbortError();
          if (downloadedPhotoCount === 0) {
            throw new Error('Gagal mengunduh koleksi foto dari server sumber.');
          }

          setDownloadProgress(85);
          setDownloadStatusText('Mengemas arsip ZIP...');
          const zipBlob = await zip.generateAsync({
            type: 'blob',
            compression: 'DEFLATE',
            compressionOptions: { level: 6 }
          });
          if (signal.aborted) throw createAbortError();
          const resSlug = activePhotoResLabel.replace(/\s+/g, '_');
          const zipFilename = `DownloaderZero_${sanitizedTitle}_${resSlug}_Semua_Foto.zip`;
          triggerBlobDownload(zipBlob, zipFilename);

          await saveDownloadedMedia({
            sourceUrl: media.url,
            platform: media.platform,
            title: `${media.title || 'Slide Foto'} (${total} Foto)`,
            author: media.author || media.platform,
            thumbnail: media.thumbnail || activePhotoSlideImages[0] || '',
            quality: `${total} Foto · ${activePhotoResLabel} (ZIP)`,
            resolution: activePhotoResLabel,
            mediaType: 'photos',
            extension: 'zip',
            filename: zipFilename,
            filesize: formatBytes(zipBlob.size),
            filesizeBytes: zipBlob.size,
            downloadUrl: activePhotoSlideImages[0],
            blob: zipBlob
          }).catch(() => {});

          await loadHistory();
          void logDownloadActivity({
            platform: media.platform,
            url: media.url,
            resolution: `${total} Foto ${activePhotoResLabel} (ZIP)`,
            status: 'berhasil',
            mediaType: 'photos',
            title: media.title || 'Slide Foto'
          });
          setDownloadProgress(100);
          setDownloadStatusText('Unduhan selesai!');
          setCompletedLabel('Foto Terunduh!');
          setBerandaStage('completed');
          await showDownloadResultNotification({
            title: `${media.title || 'Slide Foto'} (${total} Foto)`,
            subtitle: `${activePhotoResLabel} ZIP · ${formatBytes(zipBlob.size)}`,
            success: true,
            autoEnabled: autoNotificationRef.current
          });
          return;
        }

        // CASE C: Single video, audio, Spotify track, or single photo
        let latestPct = 12;
        let latestStatus = 'Mengunduh berkas media asli...';
        const dlResult = await executeSingleMediaDownload({
          media,
          targetFormat,
          resolvedUrl,
          startPct: 12,
          signal,
          onProgress: (pct) => {
            if (signal.aborted) return;
            latestPct = pct;
            setDownloadProgress(pct);
            showDownloadProgressNotification({
              title: media.title || 'Media DownloaderZero',
              progress: pct,
              statusText: latestStatus,
              phase: 'downloading',
              autoEnabled: autoNotificationRef.current
            });
          },
          onStatusText: (text) => {
            if (signal.aborted) return;
            latestStatus = text;
            setDownloadStatusText(text);
            showDownloadProgressNotification({
              title: media.title || 'Media DownloaderZero',
              progress: latestPct,
              statusText: text,
              phase: 'downloading',
              autoEnabled: autoNotificationRef.current
            });
          }
        });

        if (signal.aborted) throw createAbortError();
        setDownloadProgress(100);
        setDownloadStatusText('Berkas asli berhasil diunduh!');
        setCompletedLabel(dlResult.completedLabel);
        setBerandaStage('completed');
        await showDownloadResultNotification({
          title: media.title || 'Media DownloaderZero',
          subtitle: `${dlResult.resolution} · ${dlResult.filesize}`,
          success: true,
          autoEnabled: autoNotificationRef.current
        });
      } catch (err: any) {
        if (signal.aborted || isDownloadAbortError(err)) {
          return;
        }
        console.error('Download execution error:', err);
        void logDownloadActivity({
          platform: media.platform,
          url: media.url,
          resolution: targetFormat.resolution || targetFormat.quality || (targetFormat.type === 'audio' ? `${selectedAudioQuality} kbps` : selectedVideoRes),
          status: 'gagal',
          mediaType: targetFormat.type,
          title: media.title || '',
          detail: err?.message || String(err || 'Gagal mengunduh media.')
        });
        invalidateCacheForUrl(media.url);
        if (url.trim() && url.trim() !== media.url) {
          invalidateCacheForUrl(url.trim());
        }
        setBerandaStage('preview');
        setDownloadProgress(0);
        setDownloadStatusText('');
        setErrorMessage(err.message || 'Gagal mengunduh media. Silakan coba kembali.');
        await showDownloadResultNotification({
          title: media.title || 'Media DownloaderZero',
          subtitle: err?.message || 'Gagal mengunduh media.',
          success: false,
          autoEnabled: autoNotificationRef.current
        });
      } finally {
        if (activeDownloadAbortRef.current === abortCtrl) {
          activeDownloadAbortRef.current = null;
          activeDownloadInFlightRef.current = false;
        }
      }
    });
  };

  // Re-download from history item (uses local Blob if present, otherwise verified authenticated fetch -> Blob)
  const handleDownloadAgain = useCallback(async (item: HistoryItem) => {
    const ext = item.extension || 'mp4';
    const filename = item.filename || `DownloaderZero_${item.title.slice(0, 30)}.${ext}`;

    if (item.blob && item.blob.size > 500) {
      triggerBlobDownload(item.blob, filename);
      return;
    }

    const streamUrl = item.downloadUrl || item.sourceUrl;
    let downloadHref = `/api/proxy-download?url=${encodeURIComponent(streamUrl)}&filename=${encodeURIComponent(filename)}&platform=${encodeURIComponent(item.platform)}&sourceUrl=${encodeURIComponent(item.sourceUrl)}&server=${encodeURIComponent(serverMode)}`;
    if (item.resolution) {
      downloadHref += `&res=${encodeURIComponent(item.resolution)}`;
      if (item.resolution.toLowerCase() === 'original') {
        downloadHref += '&original=1';
      }
    }
    const kbpsMatch = `${item.resolution || ''} ${item.quality || ''}`.match(/(320|256|192|128|64)/);
    if (item.platform === 'spotify') {
      const customKey = localStorage.getItem('dz_neoxr_api_key') || '';
      const bitrate = kbpsMatch ? `${kbpsMatch[1]}k` : '320k';
      downloadHref += `&bitrate=${encodeURIComponent(bitrate)}&title=${encodeURIComponent(item.title || '')}&artist=${encodeURIComponent(item.artist || item.author || '')}&album=${encodeURIComponent(item.album || '')}&cover=${encodeURIComponent(item.thumbnail || '')}&duration=${item.duration || 0}&apiKey=${encodeURIComponent(customKey)}`;
    } else if (item.mediaType === 'audio' || ext.toLowerCase() === 'mp3') {
      const bitrate = kbpsMatch ? `${kbpsMatch[1]}k` : '192k';
      downloadHref += `&bitrate=${encodeURIComponent(bitrate)}&title=${encodeURIComponent(item.title || '')}&artist=${encodeURIComponent(item.artist || item.author || '')}`;
    }

    try {
      const freshBlob = await fetchVerifiedMediaBlob(downloadHref, ext);
      triggerBlobDownload(freshBlob, filename);
    } catch (err: any) {
      console.warn('Re-download error:', err);
      setErrorMessage(err?.message || 'Gagal mengunduh ulang berkas media asli.');
    }
  }, [serverMode]);

  // Delete history item
  const handleDeleteHistory = useCallback(async (id: string) => {
    try {
      await deleteHistoryItem(id);
      await loadHistory();
    } catch (err) {
      console.warn('Delete history item error:', err);
    }
  }, []);

  // Clear all history
  const handleClearAllHistory = useCallback(async () => {
    try {
      await clearAllHistory();
      await loadHistory();
    } catch (err) {
      console.warn('Clear history error:', err);
    }
  }, []);

  // Play item in floating player (video or Spotify-style audio)
  const handlePlayItem = useCallback((item: HistoryItem) => {
    setPlayingItem(item);
  }, []);

  // Quick clipboard paste on TipPromoCard tap
  const handleTipCardTap = useCallback(async () => {
    try {
      const text = await navigator.clipboard.readText();
      if (text && text.trim().startsWith('http')) {
        handleUrlChange(text.trim());
      }
    } catch {}
  }, [handleUrlChange]);

  const handleClearError = useCallback(() => setErrorMessage(null), []);

  const handleSelectPlatform = useCallback((p: PlatformType) => {
    setSelectedPlatform(p);
    if (p === 'spotify') setMediaType('audio');
  }, []);

  const handleOpenPlatformsModal = useCallback(() => setIsPlatformsModalOpen(true), []);
  const handleClosePlatformsModal = useCallback(() => setIsPlatformsModalOpen(false), []);
  const handleGoToHistory = useCallback(() => setActiveTab('riwayat'), []);
  const handleBackToBeranda = useCallback(() => setActiveTab('beranda'), []);
  const handleToggleTheme = useCallback(() => {
    setIsDark((prev) => {
      const next = !prev;
      try {
        localStorage.setItem('dz_theme_user', '1');
        localStorage.setItem('dz_theme', next ? 'dark' : 'light');
      } catch {
        // ignore storage errors
      }
      return next;
    });
  }, []);
  const handleChangeUiMode = useCallback((mode: UiMode) => setUiMode(mode), []);
  const handleOpenBannerSelector = useCallback(() => setIsBannerModalOpen(true), []);
  const handleCloseBannerSelector = useCallback(() => setIsBannerModalOpen(false), []);

  const handleSelectBanner = useCallback((id: BannerOptionId) => {
    if (id !== 'default' && (!bannerAssets[id]?.isDownloaded || !bannerAssets[id]?.url)) {
      return;
    }
    setActiveBanner(id);
    setStoredActiveBanner(id);
  }, [bannerAssets]);

  const handleDownloadBanner = useCallback(async (id: AnimatedBannerId) => {
    const current = bannerAssets[id];
    if (current?.isBusy || current?.isDownloaded) return;

    setBannerAssets((prev) => ({
      ...prev,
      [id]: {
        ...prev[id],
        isBusy: true,
        phase: 'downloading',
        progress: 0,
        loadedBytes: 0,
        totalBytes: 0,
        error: null
      }
    }));

    try {
      const result = await downloadAndPersistAnimatedBanner(id, ({ phase, percent, loadedBytes, totalBytes }) => {
        setBannerAssets((prev) => ({
          ...prev,
          [id]: {
            ...prev[id],
            phase,
            progress: percent,
            loadedBytes,
            totalBytes: totalBytes > 0 ? totalBytes : prev[id].totalBytes
          }
        }));
      });

      const urlObj = URL.createObjectURL(result.blob);
      const prevUrl = bannerObjectUrlsRef.current[id];
      if (prevUrl) {
        try { URL.revokeObjectURL(prevUrl); } catch {}
      }
      bannerObjectUrlsRef.current[id] = urlObj;

      setBannerAssets((prev) => ({
        ...prev,
        [id]: {
          ...prev[id],
          isDownloaded: true,
          url: urlObj,
          sizeBytes: result.sizeBytes,
          isBusy: false,
          phase: null,
          progress: 100,
          error: null
        }
      }));
    } catch (err: any) {
      setBannerAssets((prev) => ({
        ...prev,
        [id]: {
          ...prev[id],
          isBusy: false,
          phase: null,
          error: err?.message || 'Gagal mengunduh banner animasi.'
        }
      }));
    }
  }, [bannerAssets]);
  const handleOpenTerms = useCallback((tab: 'terms' | 'privacy') => {
    setTermsDefaultTab(tab);
    setIsTermsOpen(true);
  }, []);
  const handleToggleInstantDownload = useCallback(() => {
    setInstantDownload((prev) => {
      const next = !prev;
      try {
        localStorage.setItem('dz_instant_download', next ? '1' : '0');
      } catch {}
      return next;
    });
  }, []);
  const handleToggleAutoClipboard = useCallback(() => {
    const next = !autoClipboardRef.current;
    autoClipboardRef.current = next;
    setAutoClipboard(next);
    try {
      localStorage.setItem('dz_auto_clipboard', next ? '1' : '0');
    } catch {}
    if (next) {
      lastHandledClipboardRef.current = '';
      gesturePromptAttemptedRef.current = false;
      void scanClipboardForSupportedUrl({ force: true, userInitiated: true });
    } else {
      setAutoClipboardNotice(null);
    }
  }, [scanClipboardForSupportedUrl]);
  const handleToggleAutoNotification = useCallback(() => {
    const next = !autoNotificationRef.current;
    autoNotificationRef.current = next;
    setAutoNotification(next);
    try {
      localStorage.setItem('dz_auto_notification', next ? '1' : '0');
    } catch {}
    if (next && getNotificationPermissionStatus() === 'default') {
      void requestChromeNotificationPermission().then((status) => {
        setNotificationPermission(status);
        if (status === 'granted') {
          void showNotificationEnabledWelcome();
        }
      });
    }
  }, []);
  const handleRequestNotificationPermission = useCallback(() => {
    void requestChromeNotificationPermission().then((status) => {
      setNotificationPermission(status);
      if (status === 'granted') {
        autoNotificationRef.current = true;
        setAutoNotification(true);
        try {
          localStorage.setItem('dz_auto_notification', '1');
        } catch {}
        void showNotificationEnabledWelcome();
      }
    });
  }, []);
  const handleTestNotification = useCallback(() => {
    if (getNotificationPermissionStatus() !== 'granted') {
      handleRequestNotificationPermission();
      return;
    }
    void showNotificationEnabledWelcome();
  }, [handleRequestNotificationPermission]);
  const handleCloseTerms = useCallback(() => setIsTermsOpen(false), []);
  const handleCloseFormatModal = useCallback(() => {
    if (instantStageRef.current === 'processing') return;
    setIsFormatModalOpen(false);
    setInstantStage('select');
    setInstantProgress(0);
    setInstantStatusText('');
    setInstantSelectedLabel('');
    setInstantCompletedLabel('');
    setInstantError(null);
  }, []);
  const handleBackToFormatSelect = useCallback(() => {
    setInstantStage('select');
    setInstantProgress(0);
    setInstantStatusText('');
    setInstantError(null);
  }, []);
  const handleClosePlayer = useCallback(() => setPlayingItem(null), []);
  const handleSelectServerMode = useCallback((mode: ServerMode) => setServerMode(mode), []);
  const handleAdminAccessChange = useCallback((active: boolean, openPanel?: boolean) => {
    setIsAdmin(active);
    setIsAdminPanelOpen(Boolean(active && openPanel));
  }, []);
  const handleOpenAdmin = useCallback(() => setIsAdminPanelOpen(true), []);
  const handleBackFromAdmin = useCallback(() => setIsAdminPanelOpen(false), []);

  const isBusy =
    berandaStage === 'preparing' ||
    berandaStage === 'downloading' ||
    instantStage === 'processing';
  const handleChangeTab = useCallback((tab: TabType) => {
    if (!isBusy) {
      setIsAdminPanelOpen(false);
      setActiveTab(tab);
    }
  }, [isBusy]);

  const activeAnimatedBannerUrl =
    activeBanner !== 'default' && bannerAssets[activeBanner]?.isDownloaded
      ? bannerAssets[activeBanner].url
      : null;

  const activeBusyBannerEntry = (['wuthering_waves', 'lily_wuwa'] as AnimatedBannerId[]).find(
    (id) => bannerAssets[id]?.isBusy
  );
  const busyBannerState = activeBusyBannerEntry ? bannerAssets[activeBusyBannerEntry] : null;
  const busyBannerLabel = activeBusyBannerEntry
    ? (busyBannerState?.phase === 'adapting' || busyBannerState?.phase === 'saving'
        ? `Menyesuaikan ${ANIMATED_BANNER_CATALOG[activeBusyBannerEntry].name}`
        : `Mengunduh ${ANIMATED_BANNER_CATALOG[activeBusyBannerEntry].name}`)
    : '';

  const isNewUi = uiMode === 'new';

  return (
    <div className={`relative min-h-screen w-full text-slate-900 dark:text-slate-100 flex flex-col items-center overflow-x-hidden transition-colors duration-200 ${
      isNewUi ? 'bg-slate-50 dark:bg-[#111827]' : 'bg-[#f0f4fa] dark:bg-[#050B18]'
    }`}>
      {/* Top Banner (Spans 100% full-width across the screen) */}
      <header className={`w-full ${isNewUi ? 'bg-slate-50 dark:bg-[#111827]' : 'bg-[#f0f4fa] dark:bg-[#050B18]'}`}>
        <BannerDZ
          activeBanner={activeAnimatedBannerUrl ? activeBanner : 'default'}
          animatedBannerUrl={activeAnimatedBannerUrl}
          uiMode={uiMode}
        />
      </header>

      {/* Main Content Area (Spans full width on mobile/Android, gracefully expanding on larger screens) */}
      <main className="w-full max-w-3xl lg:max-w-4xl mx-auto px-3.5 sm:px-6 relative z-20 pb-28">
        {/* TAB 1: BERANDA (HOME VIEW OR IN-PLACE RESULT VIEW) */}
        {activeTab === 'beranda' && (
          berandaStage !== 'idle' ? (
            <section aria-label="Hasil Pratinjau Media" className="pt-4 relative z-20">
              <BerandaResultView
                stage={berandaStage}
                prepared={preparedDownload}
                progress={downloadProgress}
                statusText={downloadStatusText}
                errorMessage={errorMessage}
                completedCountdown={completedCountdown}
                completedLabel={completedLabel}
                serverMode={serverMode}
                selectedTeraboxFileIds={selectedTeraboxFileIds}
                onToggleTeraboxFile={handleToggleTeraboxFile}
                onToggleAllTeraboxFiles={handleToggleAllTeraboxFiles}
                teraboxFileStatuses={teraboxFileStatuses}
                onDownloadSingleTeraboxFile={handleDownloadSingleTeraboxFile}
                onDownloadSelectedTeraboxFiles={handleDownloadSelectedTeraboxFiles}
                selectedSpotifyTrackId={selectedSpotifyTrackId}
                spotifyPlayTrigger={spotifyPlayTrigger}
                spotifyTrackStatuses={spotifyTrackStatuses}
                photoDownloadStatuses={photoDownloadStatuses}
                onOpenVideoFormatModal={
                  isNewUi
                    ? undefined
                    : () => {
                        setBerandaStage('idle');
                        setIsFormatModalOpen(true);
                      }
                }
                onSelectSpotifyTrack={handleSelectSpotifyTrack}
                onDownloadSingleSpotifyTrack={handleDownloadSingleSpotifyTrack}
                onDownloadAllSpotifyZip={handleDownloadAllSpotifyZip}
                onDownloadSinglePhoto={handleDownloadSingleSlidePhoto}
                onClickDownload={handleExecuteActualDownload}
                onSelectNewUiFormat={handleNewUiSelectDownloadFormat}
                onDownloadAllPhotosZip={handleExecuteActualDownload}
                chromeDownloadHref={chromeDownloadHref}
                chromeDownloadFilename={chromeDownloadFilename}
                chromeDownloadReferrerPolicy={chromeDownloadReferrerPolicy}
                onFinishNow={finishInstantDownloadReset}
                onCancelDownload={handleCancelDownload}
                onBackToHome={handleBackFromPreview}
                onRefreshPreviewUrl={handleRefreshPreviewUrl}
                onResolveYoutubeMusicVideoUrl={handleResolveYoutubeMusicVideoUrl}
                hasTriggeredDownload={hasTriggeredDownload}
                directDownloadNotice={directDownloadNotice}
                directDownloadState={directDownloadState}
                resolvingFormatKey={resolvingFormatKey}
                onAnalyzeNextUrl={(nextUrl) => {
                  void handleDownloadButtonClick(nextUrl, true);
                }}
                isAnalyzingNextUrl={isLoading}
                uiMode={uiMode}
              />
            </section>
          ) : (
            <div className={isNewUi ? 'space-y-5 sm:space-y-6' : 'space-y-5'}>
              {/* URL Input Bar & Download CTA */}
              <section
                aria-label="Input Link Unduhan"
                className={`${isNewUi ? '-mt-7 sm:-mt-9 dz-animate-enter-fast' : '-mt-10 sm:-mt-12'} relative z-20`}
              >
                <UrlInputCard
                  url={url}
                  setUrl={handleUrlChange}
                  selectedPlatform={selectedPlatform}
                  errorMessage={errorMessage}
                  onClearError={handleClearError}
                  onDownloadClick={() => { void handleDownloadButtonClick(); }}
                  isLoading={isLoading}
                  uiMode={uiMode}
                  autoClipboard={autoClipboard}
                  clipboardPermission={clipboardPermission}
                  autoClipboardNotice={autoClipboardNotice}
                  onRequestClipboardPermission={handleRequestClipboardPermission}
                  onClearUrl={handleClearUrlInput}
                  onManualPasteSuccess={handleManualPasteSuccess}
                  onManualPasteError={handleManualPasteError}
                  onEmptyClipboard={handleEmptyClipboard}
                  onInputClickForClipboard={handleInputClickForClipboard}
                />
              </section>

              {/* Platform yang didukung */}
              <section
                aria-label="Platform yang didukung"
                className={isNewUi ? 'dz-animate-enter-fast dz-delay-1' : undefined}
              >
                <PlatformCards
                  selectedPlatform={selectedPlatform}
                  onSelectPlatform={handleSelectPlatform}
                  onViewAll={handleOpenPlatformsModal}
                  uiMode={uiMode}
                />
              </section>

              {/* Tip Promo Banner (shown only in old mode; new mode keeps home screen super clean) */}
              {!isNewUi && (
                <section aria-label="Tips Unduhan">
                  <TipPromoCard onTap={handleTipCardTap} uiMode={uiMode} />
                </section>
              )}

              {/* Riwayat Download */}
              <section
                aria-label="Riwayat Unduhan"
                className={isNewUi ? 'dz-animate-enter-fast dz-delay-2' : undefined}
              >
                <HistorySection
                  items={historyItems}
                  onViewAll={handleGoToHistory}
                  onPlay={handlePlayItem}
                  onDownloadAgain={handleDownloadAgain}
                  onDelete={handleDeleteHistory}
                  uiMode={uiMode}
                />
              </section>

              {/* Pembaruan DZ, Informasi DownloaderZero & Footer (Tampilan Baru) */}
              {isNewUi && (
                <HomeBottomSections onOpenTerms={handleOpenTerms} />
              )}
            </div>
          )
        )}

        {/* TAB 2: RIWAYAT (FULL HISTORY VIEW) */}
        {activeTab === 'riwayat' && (
          <HistoryFullView
            items={historyItems}
            onBackToHome={handleBackToBeranda}
            onPlay={handlePlayItem}
            onDownloadAgain={handleDownloadAgain}
            onDelete={handleDeleteHistory}
            onClearAll={handleClearAllHistory}
            uiMode={uiMode}
          />
        )}

        {/* TAB 3: PENGATURAN (SETTINGS VIEW OR ADMIN PANEL VIEW) */}
        {activeTab === 'pengaturan' && (
          isAdmin && isAdminPanelOpen ? (
            <AdminPanelView
              isAdmin={isAdmin}
              onBackToSettings={handleBackFromAdmin}
            />
          ) : (
            <SettingsFullView
              isDark={isDark}
              onToggleTheme={handleToggleTheme}
              uiMode={uiMode}
              onChangeUiMode={handleChangeUiMode}
              onBackToHome={handleBackToBeranda}
              onOpenTerms={handleOpenTerms}
              onClearHistory={handleClearAllHistory}
              serverMode={serverMode}
              onSelectServerMode={handleSelectServerMode}
              isServer1Limited={isServer1Limited}
              onRefreshNeoxrStatus={refreshNeoxrStatus}
              isAdmin={isAdmin}
              onAdminAccessChange={handleAdminAccessChange}
              onOpenAdmin={handleOpenAdmin}
              activeBanner={activeAnimatedBannerUrl ? activeBanner : 'default'}
              isDownloadingBanner={Boolean(activeBusyBannerEntry)}
              bannerDownloadProgress={busyBannerState?.progress || 0}
              downloadingBannerLabel={busyBannerLabel}
              onOpenBannerSelector={handleOpenBannerSelector}
              instantDownload={instantDownload}
              onToggleInstantDownload={handleToggleInstantDownload}
              autoClipboard={autoClipboard}
              onToggleAutoClipboard={handleToggleAutoClipboard}
              clipboardPermission={clipboardPermission}
              onRequestClipboardPermission={handleRequestClipboardPermission}
              autoNotification={autoNotification}
              onToggleAutoNotification={handleToggleAutoNotification}
              notificationPermission={notificationPermission}
              onRequestNotificationPermission={handleRequestNotificationPermission}
              onTestNotification={handleTestNotification}
            />
          )
        )}
      </main>

      {/* Floating Bottom Navigation Bar (Locked only while actively preparing or downloading) */}
      <BottomNavbar
        activeTab={activeTab}
        onChangeTab={handleChangeTab}
        historyCount={historyItems.length}
        locked={isBusy}
        uiMode={uiMode}
      />

      {/* MODAL 1: Format & Quality Selector (Triggered when pressing Download) */}
      {mediaData && (
        <FormatSelectorModal
          isOpen={isFormatModalOpen}
          onClose={handleCloseFormatModal}
          media={mediaData}
          selectedType={mediaType}
          onChangeType={setMediaType}
          selectedVideoRes={selectedVideoRes}
          onSelectVideoRes={setSelectedVideoRes}
          selectedAudioQuality={selectedAudioQuality}
          onSelectAudioQuality={setSelectedAudioQuality}
          onConfirmDownload={handleConfirmDownload}
          isDownloading={isBusy}
          instantDownload={instantDownload}
          instantStage={instantStage}
          instantProgress={instantProgress}
          instantStatusText={instantStatusText}
          instantSelectedLabel={instantSelectedLabel}
          instantCompletedLabel={instantCompletedLabel}
          instantError={instantError}
          instantFileStats={instantFileStats}
          onBackToFormatSelect={handleBackToFormatSelect}
          onCompleteFinish={finishInstantDownloadReset}
          uiMode={uiMode}
        />
      )}

      {/* MODAL 2: Floating Video Player (Played directly from history streamable URL) */}
      {playingItem && playingItem.mediaType === 'video' && (
        <FloatingVideoPlayer
          item={playingItem}
          onClose={handleClosePlayer}
          onDownloadAgain={handleDownloadAgain}
        />
      )}

      {/* MODAL 3: Floating Spotify Player (Played directly with Spotify aesthetic) */}
      {playingItem && playingItem.mediaType === 'audio' && (
        <FloatingSpotifyPlayer
          item={playingItem}
          onClose={handleClosePlayer}
          onDownloadAgain={handleDownloadAgain}
        />
      )}

      {/* MODAL 4: Floating Photo Viewer (Played directly from history photos / photo ZIP) */}
      {playingItem && playingItem.mediaType === 'photos' && (
        <FloatingPhotoViewer
          item={playingItem}
          onClose={handleClosePlayer}
          onDownloadAgain={handleDownloadAgain}
        />
      )}

      {/* MODAL 4: Supported Platforms Details */}
      <SupportedPlatformsModal
        isOpen={isPlatformsModalOpen}
        onClose={handleClosePlatformsModal}
        onSelectPlatform={handleSelectPlatform}
        uiMode={uiMode}
      />

      {/* MODAL 5: Terms of Service & Privacy */}
      <TermsModal
        isOpen={isTermsOpen}
        onClose={handleCloseTerms}
        defaultTab={termsDefaultTab}
        uiMode={uiMode}
      />

      {/* MODAL 6: Banner Animasi Selector (Floating modal triggered by 3-line hamburger in Settings) */}
      <BannerSelectorModal
        isOpen={isBannerModalOpen}
        onClose={handleCloseBannerSelector}
        activeBanner={activeAnimatedBannerUrl ? activeBanner : 'default'}
        onSelectBanner={handleSelectBanner}
        banners={bannerAssets}
        onDownloadBanner={handleDownloadBanner}
        uiMode={uiMode}
      />
    </div>
  );
}
