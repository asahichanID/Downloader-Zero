import React, { useState, useEffect } from 'react';
import {
  Settings,
  Moon,
  Sun,
  Key,
  Trash2,
  FileText,
  Shield,
  ArrowLeft,
  Check,
  Server,
  ChevronRight,
  ShieldCheck,
  Film,
  AlertTriangle,
  Menu,
  Zap,
  Layout,
  ClipboardCheck,
  Bell
} from 'lucide-react';
import type { ServerMode, UiMode, ClipboardPermissionStatus, NotificationPermissionStatus } from '../types/index.ts';
import type { BannerOptionId } from '../services/bannerStorage.ts';

const ADMIN_ENTER_CODE = 'AA56026';
const ADMIN_EXIT_CODE = 'AC52026';

interface SettingsFullViewProps {
  isDark: boolean;
  onToggleTheme: () => void;
  onBackToHome: () => void;
  onOpenTerms: (tab: 'terms' | 'privacy') => void;
  onClearHistory: () => void;
  serverMode?: ServerMode;
  onSelectServerMode?: (mode: ServerMode) => void;
  isServer1Limited?: boolean;
  onRefreshNeoxrStatus?: (force?: boolean, customKeyOverride?: string) => Promise<boolean | void> | void;
  isAdmin?: boolean;
  onAdminAccessChange?: (active: boolean, openPanel?: boolean) => void;
  onOpenAdmin?: () => void;
  activeBanner?: BannerOptionId;
  isDownloadingBanner?: boolean;
  bannerDownloadProgress?: number;
  downloadingBannerLabel?: string;
  onOpenBannerSelector?: () => void;
  instantDownload?: boolean;
  onToggleInstantDownload?: () => void;
  autoClipboard?: boolean;
  onToggleAutoClipboard?: () => void;
  clipboardPermission?: ClipboardPermissionStatus;
  onRequestClipboardPermission?: () => void;
  autoNotification?: boolean;
  onToggleAutoNotification?: () => void;
  notificationPermission?: NotificationPermissionStatus;
  onRequestNotificationPermission?: () => void;
  onTestNotification?: () => void;
  uiMode?: UiMode;
  onChangeUiMode?: (mode: UiMode) => void;
}

export const SettingsFullView: React.FC<SettingsFullViewProps> = React.memo(({
  isDark,
  onToggleTheme,
  onBackToHome,
  onOpenTerms,
  onClearHistory,
  serverMode = 'auto',
  onSelectServerMode,
  isServer1Limited = false,
  onRefreshNeoxrStatus,
  isAdmin = false,
  onAdminAccessChange,
  onOpenAdmin,
  activeBanner = 'default',
  isDownloadingBanner = false,
  bannerDownloadProgress = 0,
  downloadingBannerLabel = 'Banner Animasi',
  onOpenBannerSelector,
  instantDownload = false,
  onToggleInstantDownload,
  autoClipboard = true,
  onToggleAutoClipboard,
  clipboardPermission = 'prompt',
  onRequestClipboardPermission,
  autoNotification = true,
  onToggleAutoNotification,
  notificationPermission = 'default',
  onRequestNotificationPermission,
  onTestNotification,
  uiMode = 'new',
  onChangeUiMode
}) => {
  const isNew = uiMode === 'new';

  const [currentMode, setCurrentMode] = useState<ServerMode>(() => {
    try {
      const saved = localStorage.getItem('dz_server_mode');
      if (saved === 'server1' || saved === 'server2' || saved === 'auto') {
        return saved;
      }
      return serverMode || 'auto';
    } catch {
      return serverMode || 'auto';
    }
  });

  const [apiKey, setApiKey] = useState<string>(() => {
    try {
      return localStorage.getItem('dz_neoxr_api_key') || '';
    } catch {
      return '';
    }
  });
  const [isSaved, setIsSaved] = useState<boolean>(false);
  const [showApiInfo, setShowApiInfo] = useState<boolean>(false);
  const [historyCleared, setHistoryCleared] = useState<boolean>(false);

  useEffect(() => {
    if (serverMode && serverMode !== currentMode) {
      setCurrentMode(serverMode);
    }
  }, [serverMode]);

  const handleSelectMode = (mode: ServerMode) => {
    setCurrentMode(mode);
    if (mode !== 'server1') {
      setShowApiInfo(false);
    }
    try {
      localStorage.setItem('dz_server_mode', mode);
      window.dispatchEvent(new CustomEvent('dz_server_mode_changed', { detail: mode }));
    } catch {}
    if (onSelectServerMode) {
      onSelectServerMode(mode);
    }
  };

  const handleSaveApiKey = () => {
    try {
      const trimmed = apiKey.trim();

      // Kode khusus akses admin (tidak pernah disimpan sebagai API key)
      if (trimmed === ADMIN_ENTER_CODE) {
        localStorage.setItem('dz_admin_access', '1');
        setApiKey(localStorage.getItem('dz_neoxr_api_key') || '');
        if (onAdminAccessChange) {
          onAdminAccessChange(true, true);
        }
        return;
      }

      if (trimmed === ADMIN_EXIT_CODE) {
        localStorage.removeItem('dz_admin_access');
        setApiKey(localStorage.getItem('dz_neoxr_api_key') || '');
        if (onAdminAccessChange) {
          onAdminAccessChange(false, false);
        }
        return;
      }

      if (trimmed) {
        localStorage.setItem('dz_neoxr_api_key', trimmed);
      } else {
        localStorage.removeItem('dz_neoxr_api_key');
      }
      setIsSaved(true);
      setTimeout(() => setIsSaved(false), 2000);
      void onRefreshNeoxrStatus?.(true, trimmed);
    } catch {}
  };

  const handleClear = () => {
    onClearHistory();
    setHistoryCleared(true);
    setTimeout(() => setHistoryCleared(false), 2000);
  };

  const serverOptions: Array<{
    id: ServerMode;
    label: string;
    badge: string;
    desc: string;
  }> = [
    {
      id: 'auto',
      label: 'Otomatis',
      badge: 'Rekomendasi',
      desc: 'Pemilihan server terbaik'
    },
    {
      id: 'server1',
      label: 'Server 1',
      badge: 'Utama',
      desc: 'Prioritas S1, cadangan ke S2'
    },
    {
      id: 'server2',
      label: 'Server 2',
      badge: 'Alternatif',
      desc: 'Prioritas S2, cadangan ke S1'
    }
  ];

  const uiOptions: Array<{
    id: UiMode;
    label: string;
    desc: string;
  }> = [
    {
      id: 'new',
      label: 'Tampilan Baru',
      desc: 'Simpel, bersih & mudah digunakan'
    },
    {
      id: 'old',
      label: 'Tampilan Lama',
      desc: 'Tata letak asli sebelum dirombak'
    }
  ];

  const bannerSubtitle = isDownloadingBanner
    ? `${downloadingBannerLabel} (${bannerDownloadProgress}%)`
    : activeBanner === 'lily_wuwa'
      ? 'Lily - Wuwa · Animasi'
      : activeBanner === 'wuthering_waves'
        ? 'Wuthering waves · Animasi'
        : 'Default · PNG';

  const activeServerSummary =
    currentMode === 'auto'
      ? 'Otomatis'
      : currentMode === 'server1'
        ? (isServer1Limited ? 'Server 1 · Limit' : 'Server 1')
        : 'Server 2';

  const activeServerDesc =
    currentMode === 'auto'
      ? 'Memilih jalur server terbaik secara otomatis.'
      : currentMode === 'server1'
        ? (isServer1Limited
          ? 'Kuota utama sedang limit. Anda dapat memasukkan API Key pribadi atau beralih ke Otomatis.'
          : 'Memprioritaskan Server 1 dengan cadangan otomatis ke Server 2.')
        : 'Memprioritaskan Server 2 dengan cadangan otomatis ke Server 1.';

  const clipboardStatusLabel = !autoClipboard
    ? 'Nonaktif'
    : clipboardPermission === 'granted'
      ? 'Diizinkan'
      : clipboardPermission === 'denied'
        ? 'Diblokir Chrome'
        : clipboardPermission === 'unsupported'
          ? 'Terbatas'
          : 'Perlu izin';

  const clipboardStatusTone = !autoClipboard
    ? 'text-slate-500 dark:text-slate-400'
    : clipboardPermission === 'granted'
      ? 'text-emerald-600 dark:text-emerald-400'
      : clipboardPermission === 'denied'
        ? 'text-amber-600 dark:text-amber-400'
        : clipboardPermission === 'unsupported'
          ? 'text-slate-500 dark:text-slate-400'
          : 'text-blue-600 dark:text-blue-400';

  const notificationStatusLabel = !autoNotification
    ? 'Nonaktif'
    : notificationPermission === 'granted'
      ? 'Diizinkan'
      : notificationPermission === 'denied'
        ? 'Diblokir Chrome'
        : notificationPermission === 'unsupported'
          ? 'Tidak didukung'
          : 'Perlu izin';

  const notificationStatusTone = !autoNotification
    ? 'text-slate-500 dark:text-slate-400'
    : notificationPermission === 'granted'
      ? 'text-emerald-600 dark:text-emerald-400'
      : notificationPermission === 'denied'
        ? 'text-amber-600 dark:text-amber-400'
        : notificationPermission === 'unsupported'
          ? 'text-slate-500 dark:text-slate-400'
          : 'text-blue-600 dark:text-blue-400';

  if (isNew) {
    const groupClass =
      'bg-white dark:bg-[#151e2e] border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden divide-y divide-slate-100 dark:divide-slate-800/80';
    const sectionRowClass =
      'grid grid-cols-1 md:grid-cols-[188px_minmax(0,1fr)] gap-2 md:gap-6 items-start';
    const iconBoxClass =
      'w-8 h-8 rounded-lg bg-slate-100 dark:bg-slate-800/90 text-slate-600 dark:text-slate-300 flex items-center justify-center shrink-0';

    return (
      <div className="w-full pb-24 pt-2 space-y-5 md:space-y-6">
        {/* Compact Page Header */}
        <div className="flex items-center gap-3 pb-3.5 border-b border-slate-200 dark:border-slate-800">
          <button
            type="button"
            onClick={onBackToHome}
            aria-label="Kembali ke Beranda"
            className="w-10 h-10 rounded-lg flex items-center justify-center bg-white dark:bg-[#151e2e] hover:bg-slate-100 dark:hover:bg-slate-800 border border-slate-200 dark:border-slate-800 text-slate-700 dark:text-slate-200 active:scale-95 transition-all duration-150 cursor-pointer shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500"
          >
            <ArrowLeft className="w-4 h-4" />
          </button>
          <div className="min-w-0">
            <h1 className="text-base sm:text-lg font-bold tracking-tight text-slate-900 dark:text-slate-50 leading-tight">
              Pengaturan
            </h1>
            <p className="text-xs text-slate-500 dark:text-slate-400 truncate mt-0.5">
              Tampilan, server unduhan, izin browser, dan data lokal
            </p>
          </div>
        </div>

        {/* Category 1: Tampilan */}
        <section className={sectionRowClass} aria-labelledby="settings-cat-display">
          <div className="px-0.5 md:pt-1">
            <h2
              id="settings-cat-display"
              className="text-xs font-semibold text-slate-900 dark:text-slate-100 tracking-wide"
            >
              Tampilan
            </h2>
            <p className="text-[11px] text-slate-500 dark:text-slate-400 leading-snug mt-0.5">
              Antarmuka, tema warna, dan banner
            </p>
          </div>

          <div className={groupClass}>
            {/* Mode Tampilan UI */}
            <div className="px-3.5 sm:px-4 py-3 flex items-center justify-between gap-3">
              <div className="flex items-center gap-3 min-w-0">
                <div className={iconBoxClass}>
                  <Layout className="w-4 h-4" />
                </div>
                <div className="min-w-0">
                  <h3 className="text-[13px] font-semibold text-slate-900 dark:text-slate-100 truncate leading-tight">
                    Mode Antarmuka
                  </h3>
                  <p className="text-[11px] text-slate-500 dark:text-slate-400 truncate mt-0.5">
                    Simpel &amp; terstruktur
                  </p>
                </div>
              </div>

              <div
                className="inline-flex items-center p-0.5 rounded-lg bg-slate-100 dark:bg-slate-800/90 border border-slate-200/80 dark:border-slate-700/70 shrink-0"
                role="group"
                aria-label="Pilih mode tampilan UI"
              >
                {uiOptions.map((opt) => {
                  const active = uiMode === opt.id;
                  return (
                    <button
                      key={opt.id}
                      type="button"
                      onClick={() => onChangeUiMode?.(opt.id)}
                      className={`px-2.5 sm:px-3 h-8 rounded-md text-xs font-semibold whitespace-nowrap shrink-0 cursor-pointer transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 ${
                        active
                          ? 'bg-white dark:bg-slate-900 text-blue-600 dark:text-blue-400 shadow-xs'
                          : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                      }`}
                    >
                      {opt.id === 'new' ? 'Baru' : 'Lama'}
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Tema */}
            <div className="px-3.5 sm:px-4 py-3 flex items-center justify-between gap-3">
              <div className="flex items-center gap-3 min-w-0">
                <div className={iconBoxClass}>
                  {isDark ? <Moon className="w-4 h-4" /> : <Sun className="w-4 h-4" />}
                </div>
                <div className="min-w-0">
                  <h3 className="text-[13px] font-semibold text-slate-900 dark:text-slate-100 truncate leading-tight">
                    Tema Warna
                  </h3>
                  <p className="text-[11px] text-slate-500 dark:text-slate-400 truncate mt-0.5">
                    {isDark ? 'Mode gelap aktif' : 'Mode terang aktif'}
                  </p>
                </div>
              </div>

              <div
                className="inline-flex items-center p-0.5 rounded-lg bg-slate-100 dark:bg-slate-800/90 border border-slate-200/80 dark:border-slate-700/70 shrink-0"
                role="group"
                aria-label="Pilih tema warna"
              >
                <button
                  type="button"
                  onClick={() => {
                    if (isDark) onToggleTheme();
                  }}
                  className={`px-2.5 sm:px-3 h-8 rounded-md text-xs font-semibold flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 ${
                    !isDark
                      ? 'bg-white text-blue-600 shadow-xs'
                      : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  <Sun className="w-3.5 h-3.5" />
                  <span>Terang</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    if (!isDark) onToggleTheme();
                  }}
                  className={`px-2.5 sm:px-3 h-8 rounded-md text-xs font-semibold flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 ${
                    isDark
                      ? 'bg-slate-900 text-blue-400 shadow-xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  <Moon className="w-3.5 h-3.5" />
                  <span>Gelap</span>
                </button>
              </div>
            </div>

            {/* Banner Animasi */}
            <button
              type="button"
              onClick={onOpenBannerSelector}
              aria-label="Buka pilihan Banner Animasi"
              className="w-full px-3.5 sm:px-4 py-3 flex items-center justify-between gap-3 text-left hover:bg-slate-50 dark:hover:bg-slate-800/40 active:bg-slate-100/80 dark:active:bg-slate-800/60 transition-colors duration-150 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-blue-500"
            >
              <div className="flex items-center gap-3 min-w-0">
                <div className={iconBoxClass}>
                  <Film className="w-4 h-4" />
                </div>
                <div className="min-w-0">
                  <h3 className="text-[13px] font-semibold text-slate-900 dark:text-slate-100 truncate leading-tight">
                    Banner Animasi
                  </h3>
                  <p className="text-[11px] text-slate-500 dark:text-slate-400 truncate mt-0.5 tabular-nums">
                    {bannerSubtitle}
                  </p>
                </div>
              </div>

              <ChevronRight className="w-4 h-4 text-slate-400 shrink-0" />
            </button>
          </div>
        </section>

        {/* Category 2: Server & Unduhan */}
        <section className={sectionRowClass} aria-labelledby="settings-cat-download">
          <div className="px-0.5 md:pt-1">
            <h2
              id="settings-cat-download"
              className="text-xs font-semibold text-slate-900 dark:text-slate-100 tracking-wide"
            >
              Server &amp; Unduhan
            </h2>
            <p className="text-[11px] text-slate-500 dark:text-slate-400 leading-snug mt-0.5">
              Jalur ekstraksi dan perilaku unduh
            </p>
          </div>

          <div className={groupClass}>
            {/* Server Selection */}
            <div className="px-3.5 sm:px-4 py-3.5 space-y-2.5">
              <div className="flex items-center justify-between gap-3">
                <div className="flex items-center gap-3 min-w-0">
                  <div className={iconBoxClass}>
                    <Server className="w-4 h-4" />
                  </div>
                  <div className="min-w-0">
                    <h3 className="text-[13px] font-semibold text-slate-900 dark:text-slate-100 truncate leading-tight">
                      Server Unduhan
                    </h3>
                    <p className="text-[11px] text-slate-500 dark:text-slate-400 truncate mt-0.5">
                      Langsung aktif tanpa konfirmasi
                    </p>
                  </div>
                </div>

                <span
                  className={`text-[11px] font-semibold whitespace-nowrap shrink-0 ${
                    currentMode === 'server1' && isServer1Limited
                      ? 'text-amber-600 dark:text-amber-400'
                      : 'text-slate-600 dark:text-slate-300'
                  }`}
                >
                  {activeServerSummary}
                </span>
              </div>

              <div
                className="grid grid-cols-3 gap-1 p-1 rounded-lg bg-slate-100 dark:bg-slate-800/80 border border-slate-200/70 dark:border-slate-700/60"
                role="radiogroup"
                aria-label="Pilih server unduhan"
              >
                {serverOptions.map((opt) => {
                  const isLimitedServer1 = opt.id === 'server1' && isServer1Limited;
                  const isSelected = isLimitedServer1 ? false : currentMode === opt.id;
                  return (
                    <button
                      key={opt.id}
                      type="button"
                      role="radio"
                      aria-checked={currentMode === opt.id}
                      onClick={() => handleSelectMode(opt.id)}
                      className={`h-9 px-2 rounded-md text-xs font-semibold flex items-center justify-center gap-1.5 whitespace-nowrap cursor-pointer transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 ${
                        isSelected
                          ? 'bg-white dark:bg-slate-900 text-blue-600 dark:text-blue-400 shadow-xs'
                          : isLimitedServer1
                            ? 'text-amber-700 dark:text-amber-400 hover:bg-white/60 dark:hover:bg-slate-900/40'
                            : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                      }`}
                    >
                      {isLimitedServer1 && <AlertTriangle className="w-3.5 h-3.5 shrink-0" />}
                      <span className="truncate">{opt.label}</span>
                    </button>
                  );
                })}
              </div>

              <p
                className={`text-[11px] leading-snug ${
                  currentMode === 'server1' && isServer1Limited
                    ? 'text-amber-700 dark:text-amber-300'
                    : 'text-slate-500 dark:text-slate-400'
                }`}
              >
                {activeServerDesc}
              </p>
            </div>

            {/* Optional API Key sub-row inside Server group */}
            {currentMode === 'server1' && (
              <div className="px-3.5 sm:px-4 py-3 bg-slate-50/70 dark:bg-slate-900/40 space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2 min-w-0">
                    <Key className="w-3.5 h-3.5 text-slate-500 dark:text-slate-400 shrink-0" />
                    <span className="text-xs font-semibold text-slate-900 dark:text-slate-100 truncate">
                      API Key Server 1
                    </span>
                    <span className="text-[11px] text-slate-500 dark:text-slate-400 shrink-0">
                      · Opsional
                    </span>
                  </div>

                  <button
                    type="button"
                    onClick={() => setShowApiInfo((prev) => !prev)}
                    aria-label="Penjelasan API Key Server 1"
                    aria-expanded={showApiInfo}
                    className={`w-6 h-6 rounded-md border flex items-center justify-center text-[11px] font-bold cursor-pointer shrink-0 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 ${
                      showApiInfo
                        ? 'border-blue-500 bg-blue-50 dark:bg-blue-950/60 text-blue-600 dark:text-blue-400'
                        : 'border-slate-200 dark:border-slate-700 text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                    }`}
                  >
                    ?
                  </button>
                </div>

                {showApiInfo && (
                  <p className="text-[11px] text-slate-600 dark:text-slate-300 leading-relaxed">
                    Server 1 tetap bisa dipakai tanpa API Key. Tambahkan key pribadi jika ingin memakai kuota sendiri melalui{' '}
                    <a
                      href="https://api.neoxr.eu"
                      target="_blank"
                      rel="noopener noreferrer"
                      className="font-semibold text-blue-600 dark:text-blue-400 underline underline-offset-2 hover:text-blue-700 dark:hover:text-blue-300"
                    >
                      api.neoxr.eu
                    </a>
                    .
                  </p>
                )}

                <div className="flex items-center gap-2">
                  <input
                    type="text"
                    value={apiKey}
                    onChange={(e) => setApiKey(e.target.value)}
                    placeholder="Masukkan API Key..."
                    className="flex-1 min-w-0 h-9 px-3 bg-white dark:bg-[#0f172a] border border-slate-200 dark:border-slate-700 rounded-lg text-xs text-slate-900 dark:text-slate-100 placeholder-slate-400 dark:placeholder-slate-500 font-mono focus:outline-none focus:border-blue-500 dark:focus:border-blue-400"
                  />
                  <button
                    type="button"
                    onClick={handleSaveApiKey}
                    className="h-9 px-4 rounded-lg bg-blue-600 hover:bg-blue-700 text-white font-semibold text-xs flex items-center gap-1.5 cursor-pointer active:scale-95 transition-all duration-150 shrink-0 whitespace-nowrap focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500"
                  >
                    {isSaved && <Check className="w-3.5 h-3.5" />}
                    <span>{isSaved ? 'Tersimpan' : 'Simpan'}</span>
                  </button>
                </div>
              </div>
            )}

            {/* Unduh Instan */}
            <div
              onClick={() => onToggleInstantDownload?.()}
              className="px-3.5 sm:px-4 py-3 flex items-center justify-between gap-3 cursor-pointer hover:bg-slate-50 dark:hover:bg-slate-800/40 transition-colors duration-150"
            >
              <div className="flex items-center gap-3 min-w-0">
                <div
                  className={`w-8 h-8 rounded-lg flex items-center justify-center shrink-0 transition-colors ${
                    instantDownload
                      ? 'bg-blue-50 dark:bg-blue-950/60 text-blue-600 dark:text-blue-400'
                      : 'bg-slate-100 dark:bg-slate-800/90 text-slate-600 dark:text-slate-300'
                  }`}
                >
                  <Zap className="w-4 h-4" />
                </div>
                <div className="min-w-0">
                  <div className="flex items-center gap-1.5 text-[13px] leading-tight">
                    <h3 className="font-semibold text-slate-900 dark:text-slate-100 truncate">
                      Unduh Instan
                    </h3>
                    <span className="text-slate-300 dark:text-slate-600" aria-hidden="true">·</span>
                    <span
                      className={`text-[11px] font-medium whitespace-nowrap shrink-0 ${
                        instantDownload
                          ? 'text-blue-600 dark:text-blue-400'
                          : 'text-slate-500 dark:text-slate-400'
                      }`}
                    >
                      {instantDownload ? 'Aktif' : 'Nonaktif'}
                    </span>
                  </div>
                  <p className="text-[11px] text-slate-500 dark:text-slate-400 leading-snug mt-0.5">
                    Langsung unduh setelah pilih kualitas tanpa pratinjau
                  </p>
                </div>
              </div>

              <button
                type="button"
                role="switch"
                aria-checked={instantDownload}
                aria-label="Aktifkan Unduh Instan"
                onClick={(e) => {
                  e.stopPropagation();
                  onToggleInstantDownload?.();
                }}
                className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors duration-150 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 focus-visible:ring-offset-2 dark:focus-visible:ring-offset-[#151e2e] ${
                  instantDownload ? 'bg-blue-600' : 'bg-slate-300 dark:bg-slate-700'
                }`}
              >
                <span
                  className={`inline-block h-4 w-4 rounded-full bg-white shadow-xs transition-transform duration-150 ${
                    instantDownload ? 'translate-x-6' : 'translate-x-1'
                  }`}
                />
              </button>
            </div>
          </div>
        </section>

        {/* Category 3: Otomasi & Izin Browser */}
        <section className={sectionRowClass} aria-labelledby="settings-cat-permissions">
          <div className="px-0.5 md:pt-1">
            <h2
              id="settings-cat-permissions"
              className="text-xs font-semibold text-slate-900 dark:text-slate-100 tracking-wide"
            >
              Otomasi &amp; Izin
            </h2>
            <p className="text-[11px] text-slate-500 dark:text-slate-400 leading-snug mt-0.5">
              Papan klip dan notifikasi browser
            </p>
          </div>

          <div className={groupClass}>
            {/* Klip Otomatis */}
            <div className="px-3.5 sm:px-4 py-3 space-y-2.5">
              <div
                onClick={() => onToggleAutoClipboard?.()}
                className="flex items-center justify-between gap-3 cursor-pointer"
              >
                <div className="flex items-center gap-3 min-w-0">
                  <div
                    className={`w-8 h-8 rounded-lg flex items-center justify-center shrink-0 transition-colors ${
                      autoClipboard && clipboardPermission === 'granted'
                        ? 'bg-emerald-50 dark:bg-emerald-950/50 text-emerald-600 dark:text-emerald-400'
                        : 'bg-slate-100 dark:bg-slate-800/90 text-slate-600 dark:text-slate-300'
                    }`}
                  >
                    <ClipboardCheck className="w-4 h-4" />
                  </div>
                  <div className="min-w-0">
                    <div className="flex items-center gap-1.5 text-[13px] leading-tight flex-wrap">
                      <h3 className="font-semibold text-slate-900 dark:text-slate-100 truncate">
                        Klip Otomatis
                      </h3>
                      <span className="text-slate-300 dark:text-slate-600" aria-hidden="true">·</span>
                      <span className={`text-[11px] font-medium whitespace-nowrap ${clipboardStatusTone}`}>
                        {clipboardStatusLabel}
                      </span>
                    </div>
                    <p className="text-[11px] text-slate-500 dark:text-slate-400 leading-snug mt-0.5">
                      Otomatis menempelkan link yang baru disalin ke kotak input
                    </p>
                  </div>
                </div>

                <button
                  type="button"
                  role="switch"
                  aria-checked={autoClipboard}
                  aria-label="Aktifkan Klip Otomatis"
                  onClick={(e) => {
                    e.stopPropagation();
                    onToggleAutoClipboard?.();
                  }}
                  className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors duration-150 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 focus-visible:ring-offset-2 dark:focus-visible:ring-offset-[#151e2e] ${
                    autoClipboard ? 'bg-blue-600' : 'bg-slate-300 dark:bg-slate-700'
                  }`}
                >
                  <span
                    className={`inline-block h-4 w-4 rounded-full bg-white shadow-xs transition-transform duration-150 ${
                      autoClipboard ? 'translate-x-6' : 'translate-x-1'
                    }`}
                  />
                </button>
              </div>

              {autoClipboard && clipboardPermission === 'prompt' && (
                <div className="pl-11 flex items-center justify-between gap-2.5">
                  <p className="text-[11px] text-slate-500 dark:text-slate-400 leading-snug">
                    Ketuk tombol untuk memunculkan permintaan izin papan klip di Chrome.
                  </p>
                  <button
                    type="button"
                    onClick={() => onRequestClipboardPermission?.()}
                    className="h-8 px-3 rounded-lg bg-blue-600 hover:bg-blue-700 text-white text-[11px] font-semibold whitespace-nowrap shrink-0 cursor-pointer active:scale-95 transition-all duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500"
                  >
                    Izinkan Chrome
                  </button>
                </div>
              )}

              {autoClipboard && clipboardPermission === 'denied' && (
                <div className="pl-11 flex items-center justify-between gap-2.5">
                  <p className="text-[11px] text-amber-700 dark:text-amber-300 leading-snug">
                    Diblokir Chrome. Aktifkan izin Papan Klip lewat ikon pengaturan situs di bilah alamat.
                  </p>
                  <button
                    type="button"
                    onClick={() => onRequestClipboardPermission?.()}
                    className="h-8 px-3 rounded-lg bg-amber-100 hover:bg-amber-200 dark:bg-amber-500/20 dark:hover:bg-amber-500/30 text-amber-800 dark:text-amber-200 text-[11px] font-semibold whitespace-nowrap shrink-0 cursor-pointer transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-500"
                  >
                    Cek Izin
                  </button>
                </div>
              )}
            </div>

            {/* Notifikasi Real-time */}
            <div className="px-3.5 sm:px-4 py-3 space-y-2.5">
              <div
                onClick={() => onToggleAutoNotification?.()}
                className="flex items-center justify-between gap-3 cursor-pointer"
              >
                <div className="flex items-center gap-3 min-w-0">
                  <div
                    className={`w-8 h-8 rounded-lg flex items-center justify-center shrink-0 transition-colors ${
                      autoNotification && notificationPermission === 'granted'
                        ? 'bg-emerald-50 dark:bg-emerald-950/50 text-emerald-600 dark:text-emerald-400'
                        : 'bg-slate-100 dark:bg-slate-800/90 text-slate-600 dark:text-slate-300'
                    }`}
                  >
                    <Bell className="w-4 h-4" />
                  </div>
                  <div className="min-w-0">
                    <div className="flex items-center gap-1.5 text-[13px] leading-tight flex-wrap">
                      <h3 className="font-semibold text-slate-900 dark:text-slate-100 truncate">
                        Notifikasi Real-time
                      </h3>
                      <span className="text-slate-300 dark:text-slate-600" aria-hidden="true">·</span>
                      <span className={`text-[11px] font-medium whitespace-nowrap ${notificationStatusTone}`}>
                        {notificationStatusLabel}
                      </span>
                    </div>
                    <p className="text-[11px] text-slate-500 dark:text-slate-400 leading-snug mt-0.5">
                      Progres &amp; kabar unduhan selesai saat web ditinggal
                    </p>
                  </div>
                </div>

                <button
                  type="button"
                  role="switch"
                  aria-checked={autoNotification}
                  aria-label="Aktifkan Notifikasi Real-time"
                  onClick={(e) => {
                    e.stopPropagation();
                    onToggleAutoNotification?.();
                  }}
                  className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors duration-150 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 focus-visible:ring-offset-2 dark:focus-visible:ring-offset-[#151e2e] ${
                    autoNotification ? 'bg-blue-600' : 'bg-slate-300 dark:bg-slate-700'
                  }`}
                >
                  <span
                    className={`inline-block h-4 w-4 rounded-full bg-white shadow-xs transition-transform duration-150 ${
                      autoNotification ? 'translate-x-6' : 'translate-x-1'
                    }`}
                  />
                </button>
              </div>

              {autoNotification && notificationPermission === 'default' && (
                <div className="pl-11 flex items-center justify-between gap-2.5">
                  <p className="text-[11px] text-slate-500 dark:text-slate-400 leading-snug">
                    Ketuk tombol untuk mengizinkan notifikasi browser sekarang.
                  </p>
                  <button
                    type="button"
                    onClick={() => onRequestNotificationPermission?.()}
                    className="h-8 px-3 rounded-lg bg-blue-600 hover:bg-blue-700 text-white text-[11px] font-semibold whitespace-nowrap shrink-0 cursor-pointer active:scale-95 transition-all duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500"
                  >
                    Izinkan Chrome
                  </button>
                </div>
              )}

              {autoNotification && notificationPermission === 'denied' && (
                <div className="pl-11 flex items-center justify-between gap-2.5">
                  <p className="text-[11px] text-amber-700 dark:text-amber-300 leading-snug">
                    Diblokir Chrome. Buka ikon pengaturan situs → Izin → Notifikasi → Izinkan.
                  </p>
                  <button
                    type="button"
                    onClick={() => onRequestNotificationPermission?.()}
                    className="h-8 px-3 rounded-lg bg-amber-100 hover:bg-amber-200 dark:bg-amber-500/20 dark:hover:bg-amber-500/30 text-amber-800 dark:text-amber-200 text-[11px] font-semibold whitespace-nowrap shrink-0 cursor-pointer transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-500"
                  >
                    Cek Izin
                  </button>
                </div>
              )}

              {autoNotification && notificationPermission === 'granted' && onTestNotification && (
                <div className="pl-11 flex items-center justify-between gap-2.5">
                  <p className="text-[11px] text-emerald-700 dark:text-emerald-300 leading-snug">
                    Aktif. Anda bisa meninggalkan halaman saat unduhan berjalan.
                  </p>
                  <button
                    type="button"
                    onClick={() => onTestNotification()}
                    className="h-8 px-3 rounded-lg bg-slate-100 hover:bg-slate-200 dark:bg-slate-800 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 text-[11px] font-semibold whitespace-nowrap shrink-0 cursor-pointer transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500"
                  >
                    Tes
                  </button>
                </div>
              )}
            </div>
          </div>
        </section>

        {/* Category 4: Data & Sistem */}
        <section className={sectionRowClass} aria-labelledby="settings-cat-data">
          <div className="px-0.5 md:pt-1">
            <h2
              id="settings-cat-data"
              className="text-xs font-semibold text-slate-900 dark:text-slate-100 tracking-wide"
            >
              Data &amp; Sistem
            </h2>
            <p className="text-[11px] text-slate-500 dark:text-slate-400 leading-snug mt-0.5">
              {isAdmin ? 'Cache lokal dan panel admin' : 'Penyimpanan cache lokal'}
            </p>
          </div>

          <div className={groupClass}>
            {/* Riwayat Unduhan */}
            <div className="px-3.5 sm:px-4 py-3 flex items-center justify-between gap-3">
              <div className="flex items-center gap-3 min-w-0">
                <div className="w-8 h-8 rounded-lg bg-red-50 dark:bg-red-950/50 text-red-600 dark:text-red-400 flex items-center justify-center shrink-0">
                  <Trash2 className="w-4 h-4" />
                </div>
                <div className="min-w-0">
                  <h3 className="text-[13px] font-semibold text-slate-900 dark:text-slate-100 truncate leading-tight">
                    Riwayat Unduhan
                  </h3>
                  <p className="text-[11px] text-slate-500 dark:text-slate-400 truncate mt-0.5">
                    Hapus seluruh cache riwayat di perangkat ini
                  </p>
                </div>
              </div>

              <button
                type="button"
                onClick={handleClear}
                className={`h-8 px-3 rounded-lg border text-xs font-semibold whitespace-nowrap shrink-0 cursor-pointer active:scale-95 transition-all duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-500 ${
                  historyCleared
                    ? 'bg-emerald-50 dark:bg-emerald-950/50 border-emerald-200 dark:border-emerald-800/70 text-emerald-700 dark:text-emerald-300'
                    : 'bg-red-50 hover:bg-red-100 dark:bg-red-950/40 dark:hover:bg-red-950/70 border-red-200 dark:border-red-900/60 text-red-600 dark:text-red-400'
                }`}
              >
                {historyCleared ? 'Bersih!' : 'Bersihkan'}
              </button>
            </div>

            {/* Administrasi (khusus admin) */}
            {isAdmin && (
              <button
                type="button"
                onClick={onOpenAdmin}
                className="w-full px-3.5 sm:px-4 py-3 flex items-center justify-between gap-3 text-left hover:bg-slate-50 dark:hover:bg-slate-800/40 active:bg-slate-100/80 dark:active:bg-slate-800/60 transition-colors duration-150 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-blue-500"
              >
                <div className="flex items-center gap-3 min-w-0">
                  <div className="w-8 h-8 rounded-lg bg-blue-50 dark:bg-blue-950/60 text-blue-600 dark:text-blue-400 flex items-center justify-center shrink-0">
                    <ShieldCheck className="w-4 h-4" />
                  </div>
                  <div className="min-w-0">
                    <h3 className="text-[13px] font-semibold text-slate-900 dark:text-slate-100 truncate leading-tight">
                      Administrasi
                    </h3>
                    <p className="text-[11px] text-slate-500 dark:text-slate-400 truncate mt-0.5">
                      Panel khusus administrator
                    </p>
                  </div>
                </div>

                <ChevronRight className="w-4 h-4 text-slate-400 shrink-0" />
              </button>
            )}
          </div>
        </section>

        {/* Category 5: Kebijakan & Informasi */}
        <section className={sectionRowClass} aria-labelledby="settings-cat-legal">
          <div className="px-0.5 md:pt-1">
            <h2
              id="settings-cat-legal"
              className="text-xs font-semibold text-slate-900 dark:text-slate-100 tracking-wide"
            >
              Informasi
            </h2>
            <p className="text-[11px] text-slate-500 dark:text-slate-400 leading-snug mt-0.5">
              Ketentuan layanan dan privasi
            </p>
          </div>

          <div className={groupClass}>
            <button
              type="button"
              onClick={() => onOpenTerms('terms')}
              className="w-full px-3.5 sm:px-4 py-3 flex items-center justify-between gap-3 text-left hover:bg-slate-50 dark:hover:bg-slate-800/40 transition-colors duration-150 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-blue-500"
            >
              <span className="flex items-center gap-3 min-w-0">
                <span className={iconBoxClass}>
                  <FileText className="w-4 h-4" />
                </span>
                <span className="text-[13px] font-semibold text-slate-900 dark:text-slate-100 truncate">
                  Ketentuan Layanan (Terms of Service)
                </span>
              </span>
              <ChevronRight className="w-4 h-4 text-slate-400 shrink-0" />
            </button>

            <button
              type="button"
              onClick={() => onOpenTerms('privacy')}
              className="w-full px-3.5 sm:px-4 py-3 flex items-center justify-between gap-3 text-left hover:bg-slate-50 dark:hover:bg-slate-800/40 transition-colors duration-150 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-blue-500"
            >
              <span className="flex items-center gap-3 min-w-0">
                <span className={iconBoxClass}>
                  <Shield className="w-4 h-4" />
                </span>
                <span className="text-[13px] font-semibold text-slate-900 dark:text-slate-100 truncate">
                  Kebijakan Privasi (Privacy Policy)
                </span>
              </span>
              <ChevronRight className="w-4 h-4 text-slate-400 shrink-0" />
            </button>
          </div>
        </section>

        {/* Quiet unboxed footer */}
        <footer className="pt-2 text-center text-[11px] text-slate-500 dark:text-slate-400">
          <span className="font-semibold text-slate-700 dark:text-slate-300">DownloaderZero (DZ)</span>
          <span className="mx-1.5 text-slate-300 dark:text-slate-600" aria-hidden="true">·</span>
          <span>Media Engine v2026.1</span>
        </footer>
      </div>
    );
  }

  return (
    <div className="w-full space-y-4 pb-24 pt-2">
      {/* Header */}
      <div className="flex items-center gap-3">
        <button
          type="button"
          onClick={onBackToHome}
          className={`w-9 h-9 rounded-full flex items-center justify-center border active:scale-95 transition-transform cursor-pointer shrink-0 ${
            isNew
              ? 'bg-white dark:bg-[#1f2937] hover:bg-slate-100 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 border-slate-200 dark:border-slate-700'
              : 'bg-white dark:bg-slate-900/90 hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-300 hover:text-slate-950 dark:hover:text-white border-slate-200 dark:border-white/10'
          }`}
          aria-label="Kembali ke Beranda"
        >
          <ArrowLeft className="w-4 h-4" />
        </button>
        <div>
          <h1 className="text-lg font-bold text-slate-900 dark:text-white flex items-center gap-2 leading-tight">
            <Settings className={`w-4 h-4 ${isNew ? 'text-blue-600 dark:text-blue-400' : 'text-sky-600 dark:text-cyan-400'}`} />
            <span>Pengaturan</span>
          </h1>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            Atur tampilan UI, server unduhan, dan cache lokal
          </p>
        </div>
      </div>

      {/* 0. Mode Tampilan UI (Tampilan Baru / Tampilan Lama) */}
      <div className="dz-card rounded-2xl p-4 space-y-3">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className={`w-8 h-8 rounded-xl border flex items-center justify-center shrink-0 ${
              isNew
                ? 'bg-blue-50 dark:bg-blue-900/30 border-blue-200 dark:border-blue-800 text-blue-600 dark:text-blue-400'
                : 'bg-sky-100 dark:bg-cyan-500/15 border-sky-200 dark:border-cyan-400/30 text-sky-600 dark:text-cyan-400'
            }`}>
              <Layout className="w-4 h-4" />
            </div>
            <div className="min-w-0">
              <h2 className="font-bold text-sm text-slate-900 dark:text-white leading-tight truncate">
                Mode Tampilan UI
              </h2>
              <p className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
                Ganti kapan saja ke tampilan lama atau tampilan baru
              </p>
            </div>
          </div>

          <span className={`text-[11px] font-semibold px-2.5 py-0.5 rounded-full border shrink-0 ${
            isNew
              ? 'bg-blue-50 dark:bg-blue-900/30 text-blue-700 dark:text-blue-300 border-blue-200 dark:border-blue-800'
              : 'bg-sky-100 dark:bg-cyan-500/15 text-sky-700 dark:text-cyan-300 border-sky-200 dark:border-cyan-400/30'
          }`}>
            {uiMode === 'old' ? 'Tampilan Lama' : 'Tampilan Baru'}
          </span>
        </div>

        <div className="grid grid-cols-2 gap-2.5">
          {uiOptions.map((opt) => {
            const isSelected = uiMode === opt.id;
            return (
              <button
                key={opt.id}
                type="button"
                onClick={() => onChangeUiMode?.(opt.id)}
                className={`p-3 rounded-xl text-left border cursor-pointer flex flex-col justify-between gap-1.5 min-w-0 transition-colors ${
                  isSelected
                    ? isNew
                      ? 'bg-blue-50 dark:bg-blue-900/30 border-blue-600 dark:border-blue-500 text-slate-900 dark:text-white'
                      : 'bg-sky-50 dark:bg-cyan-950/60 border-sky-500 dark:border-cyan-400 text-slate-900 dark:text-white'
                    : isNew
                      ? 'bg-slate-50 dark:bg-[#111827] hover:bg-slate-100 dark:hover:bg-slate-800 border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300'
                      : 'bg-slate-50 dark:bg-[#060e22]/90 hover:bg-slate-100 dark:hover:bg-[#0a1738] border-slate-200 dark:border-slate-800 text-slate-700 dark:text-slate-300'
                }`}
              >
                <div className="flex items-center justify-between gap-1.5">
                  <span className={`text-xs sm:text-sm font-bold truncate ${
                    isSelected
                      ? isNew
                        ? 'text-blue-700 dark:text-blue-300'
                        : 'text-sky-700 dark:text-cyan-300'
                      : 'text-slate-900 dark:text-white'
                  }`}>
                    {opt.label}
                  </span>
                  <span className={`w-4 h-4 rounded-full border flex items-center justify-center shrink-0 ${
                    isSelected
                      ? isNew
                        ? 'border-blue-600 dark:border-blue-500 bg-blue-600 text-white'
                        : 'border-sky-600 dark:border-cyan-400 bg-sky-600 dark:bg-cyan-400 text-white dark:text-slate-950'
                      : 'border-slate-300 dark:border-slate-600'
                  }`}>
                    {isSelected && <Check className="w-2.5 h-2.5 stroke-[3]" />}
                  </span>
                </div>
                <p className="text-[10px] sm:text-[11px] text-slate-500 dark:text-slate-400 leading-snug">
                  {opt.desc}
                </p>
              </button>
            );
          })}
        </div>
      </div>

      {/* 1. Pemilihan Server Unduhan (Horizontal / Menyamping) */}
      <div className="dz-card rounded-2xl p-4 space-y-3.5">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2.5">
            <div className={`w-8 h-8 rounded-xl border flex items-center justify-center shrink-0 ${
              isNew
                ? 'bg-blue-50 dark:bg-blue-900/30 border-blue-200 dark:border-blue-800 text-blue-600 dark:text-blue-400'
                : 'bg-sky-100 dark:bg-cyan-500/15 border-sky-200 dark:border-cyan-400/30 text-sky-600 dark:text-cyan-400'
            }`}>
              <Server className="w-4 h-4" />
            </div>
            <div>
              <h2 className="font-bold text-sm text-slate-900 dark:text-white leading-tight">
                Pilihan Server Unduhan
              </h2>
              <p className="text-[11px] text-slate-500 dark:text-slate-400">
                Langsung aktif tanpa tombol konfirmasi
              </p>
            </div>
          </div>

          <span className={`text-[11px] font-semibold px-2.5 py-0.5 rounded-full border shrink-0 ${
            currentMode === 'server1' && isServer1Limited
              ? 'bg-amber-100/80 dark:bg-amber-500/15 text-amber-700 dark:text-amber-300 border-amber-300/70 dark:border-amber-500/30'
              : 'bg-emerald-100 dark:bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border-emerald-200 dark:border-emerald-500/30'
          }`}>
            {currentMode === 'auto'
              ? 'Otomatis'
              : currentMode === 'server1'
                ? (isServer1Limited ? 'Server 1 • Limit' : 'Server 1')
                : 'Server 2'}
          </span>
        </div>

        {/* 3 Pilihan Server Menyamping */}
        <div className="grid grid-cols-3 gap-2">
          {serverOptions.map((opt) => {
            const isLimitedServer1 = opt.id === 'server1' && isServer1Limited;
            const isSelected = isLimitedServer1 ? false : currentMode === opt.id;
            return (
              <button
                key={opt.id}
                type="button"
                onClick={() => handleSelectMode(opt.id)}
                className={`p-2.5 sm:p-3 rounded-xl text-left border cursor-pointer flex flex-col justify-between gap-1.5 min-w-0 transition-colors ${
                  isLimitedServer1
                    ? isNew
                      ? 'bg-slate-100 dark:bg-slate-800/60 border-slate-200 dark:border-slate-700 text-slate-400 dark:text-slate-500'
                      : 'bg-slate-100/80 dark:bg-[#040a1a]/80 hover:bg-slate-100 dark:hover:bg-[#071128] border-slate-200/80 dark:border-slate-800/80 text-slate-400 dark:text-slate-500'
                    : isSelected
                      ? isNew
                        ? 'bg-blue-50 dark:bg-blue-900/30 border-blue-600 dark:border-blue-500 text-slate-900 dark:text-white'
                        : 'bg-sky-50 dark:bg-cyan-950/60 border-sky-500 dark:border-cyan-400 text-slate-900 dark:text-white'
                      : isNew
                        ? 'bg-slate-50 dark:bg-[#111827] hover:bg-slate-100 dark:hover:bg-slate-800 border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300'
                        : 'bg-slate-50 dark:bg-[#060e22]/90 hover:bg-slate-100 dark:hover:bg-[#0a1738] border-slate-200 dark:border-slate-800 text-slate-700 dark:text-slate-300'
                }`}
              >
                <div className="flex items-center justify-between gap-1">
                  <span className={`text-xs sm:text-sm font-bold truncate ${
                    isLimitedServer1
                      ? 'text-slate-400 dark:text-slate-500'
                      : isSelected
                        ? isNew
                          ? 'text-blue-700 dark:text-blue-300'
                          : 'text-sky-700 dark:text-cyan-300'
                        : 'text-slate-900 dark:text-white'
                  }`}>
                    {opt.label}
                  </span>
                  <span className={`w-4 h-4 rounded-full border flex items-center justify-center shrink-0 ${
                    isLimitedServer1
                      ? 'border-slate-300/70 dark:border-slate-700/80 opacity-60'
                      : isSelected
                        ? isNew
                          ? 'border-blue-600 dark:border-blue-500 bg-blue-600 text-white'
                          : 'border-sky-600 dark:border-cyan-400 bg-sky-600 dark:bg-cyan-400 text-white dark:text-slate-950'
                        : 'border-slate-300 dark:border-slate-600'
                  }`}>
                    {isSelected && <Check className="w-2.5 h-2.5 stroke-[3]" />}
                  </span>
                </div>

                {isLimitedServer1 ? (
                  <div className="pt-0.5">
                    <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-amber-100 dark:bg-amber-500/20 border border-amber-300/80 dark:border-amber-400/40 text-amber-600 dark:text-amber-400">
                      <AlertTriangle className="w-3 h-3 shrink-0 stroke-[2.5]" />
                      <span className="text-[10px] font-bold">Limit</span>
                    </span>
                  </div>
                ) : (
                  <div className="space-y-1">
                    <span className={`inline-block text-[10px] font-semibold px-1.5 py-0.5 rounded ${
                      opt.id === 'auto'
                        ? 'bg-emerald-100 dark:bg-emerald-500/20 text-emerald-700 dark:text-emerald-300'
                        : opt.id === 'server1'
                        ? 'bg-blue-100 dark:bg-blue-500/20 text-blue-700 dark:text-blue-300'
                        : 'bg-slate-200 dark:bg-slate-700 text-slate-700 dark:text-slate-200'
                    }`}>
                      {opt.badge}
                    </span>
                    <p className="text-[10px] sm:text-[11px] text-slate-500 dark:text-slate-400 leading-snug line-clamp-2">
                      {opt.desc}
                    </p>
                  </div>
                )}
              </button>
            );
          })}
        </div>

        {/* Input API Key Server 1 */}
        {currentMode === 'server1' && (
          <div className={`pt-3 border-t space-y-2.5 ${isNew ? 'border-slate-200 dark:border-slate-700' : 'border-slate-200 dark:border-blue-500/20'}`}>
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 flex-wrap">
                <Key className="w-4 h-4 text-amber-500 dark:text-amber-400 shrink-0" />
                <span className="text-xs sm:text-sm font-bold text-slate-900 dark:text-white">
                  API Key Server 1
                </span>
                <span className="text-sm sm:text-base font-extrabold text-amber-600 dark:text-amber-400">
                  (Opsional)
                </span>
                <button
                  type="button"
                  onClick={() => setShowApiInfo((prev) => !prev)}
                  aria-label="Penjelasan API Key Server 1"
                  aria-expanded={showApiInfo}
                  className={`w-6 h-6 rounded-full border flex items-center justify-center text-xs font-bold cursor-pointer shrink-0 ${
                    showApiInfo
                      ? isNew
                        ? 'border-blue-600 bg-blue-50 dark:bg-blue-900/40 text-blue-700 dark:text-blue-300'
                        : 'border-sky-600 dark:border-cyan-400 bg-sky-100 dark:bg-cyan-950 text-sky-700 dark:text-cyan-300'
                      : 'border-slate-300 dark:border-slate-600 text-slate-600 dark:text-slate-300 hover:border-blue-500'
                  }`}
                >
                  ?
                </button>
              </div>
            </div>

            {showApiInfo && (
              <div className={`p-2.5 rounded-xl border text-xs text-slate-700 dark:text-slate-300 leading-relaxed ${
                isNew
                  ? 'bg-slate-50 dark:bg-[#111827] border-slate-200 dark:border-slate-700'
                  : 'bg-slate-100 dark:bg-[#050e24] border-slate-200 dark:border-slate-700'
              }`}>
                API Key ini bersifat opsional. Server 1 tetap dapat digunakan tanpa mengisinya, namun Anda bisa menambahkan API Key pribadi untuk memakai kuota sendiri. Untuk mendapatkan API Key klik{' '}
                <a
                  href="https://api.neoxr.eu"
                  target="_blank"
                  rel="noopener noreferrer"
                  className={`font-bold underline underline-offset-2 ${
                    isNew
                      ? 'text-blue-600 dark:text-blue-400 hover:text-blue-700'
                      : 'text-sky-600 dark:text-cyan-400 hover:text-sky-700 dark:hover:text-cyan-300'
                  }`}
                >
                  disini
                </a>
                .
              </div>
            )}

            <div className="flex items-center gap-2">
              <input
                type="text"
                value={apiKey}
                onChange={(e) => setApiKey(e.target.value)}
                placeholder="Masukkan API Key..."
                className={
                  isNew
                    ? 'flex-1 min-w-0 h-10 px-3 bg-white dark:bg-[#111827] border border-slate-300 dark:border-slate-600 rounded-xl text-xs text-slate-900 dark:text-white placeholder-slate-400 dark:placeholder-slate-500 font-mono focus:outline-none focus:border-blue-600'
                    : 'flex-1 min-w-0 h-10 px-3 bg-white dark:bg-[#050e24] border border-slate-300 dark:border-blue-900/80 rounded-xl text-xs text-slate-900 dark:text-white placeholder-slate-400 dark:placeholder-slate-500 font-mono focus:outline-none focus:border-sky-500 dark:focus:border-cyan-400'
                }
              />
              <button
                type="button"
                onClick={handleSaveApiKey}
                className={`h-10 px-4 rounded-xl text-white font-bold text-xs flex items-center gap-1.5 cursor-pointer active:scale-95 transition-transform shrink-0 ${
                  isNew
                    ? 'bg-blue-600 hover:bg-blue-700'
                    : 'bg-sky-600 hover:bg-sky-500 dark:bg-blue-600 dark:hover:bg-blue-500'
                }`}
              >
                {isSaved && <Check className="w-4 h-4 text-emerald-300" />}
                <span>{isSaved ? 'Tersimpan' : 'Simpan'}</span>
              </button>
            </div>
          </div>
        )}
      </div>

      {/* 2. Tampilan (Tema Tampilan & Banner Selalu Jalan tepat di bawahnya) */}
      <div className={`dz-card rounded-2xl overflow-hidden divide-y ${isNew ? 'divide-slate-200 dark:divide-slate-700/80' : 'divide-slate-200 dark:divide-blue-500/15'}`}>
        {/* Tema Tampilan */}
        <div className="p-4 flex items-center justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <div className={`w-9 h-9 rounded-xl border flex items-center justify-center shrink-0 ${
              isNew
                ? 'bg-blue-50 dark:bg-blue-900/30 border-blue-200 dark:border-blue-800 text-blue-600 dark:text-blue-400'
                : 'bg-sky-100 dark:bg-blue-600/20 border-sky-200 dark:border-blue-500/30 text-sky-600 dark:text-cyan-400'
            }`}>
              {isDark ? <Moon className="w-4 h-4" /> : <Sun className="w-4 h-4" />}
            </div>
            <div className="min-w-0">
              <h3 className="font-bold text-sm text-slate-900 dark:text-white truncate">
                Tema Tampilan
              </h3>
              <p className="text-xs text-slate-500 dark:text-slate-400 truncate">
                {isDark ? 'Mode Gelap' : 'Mode Terang'}
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onToggleTheme}
            className={`px-3 py-2 rounded-xl border font-bold text-xs flex items-center gap-1.5 cursor-pointer active:scale-95 transition-transform shrink-0 ${
              isNew
                ? 'bg-slate-100 hover:bg-slate-200 dark:bg-slate-800 dark:hover:bg-slate-700 border-slate-200 dark:border-slate-600 text-slate-800 dark:text-slate-100'
                : 'bg-sky-50 hover:bg-sky-100 dark:bg-blue-600/25 dark:hover:bg-blue-600/40 border-sky-200 dark:border-blue-400/40 text-sky-700 dark:text-cyan-300'
            }`}
          >
            {isDark ? <Sun className="w-3.5 h-3.5" /> : <Moon className="w-3.5 h-3.5" />}
            <span>{isDark ? 'Terang' : 'Gelap'}</span>
          </button>
        </div>

        {/* Banner Animasi */}
        <div
          onClick={onOpenBannerSelector}
          className="p-4 flex items-center justify-between gap-3 cursor-pointer hover:bg-slate-50/70 dark:hover:bg-white/[0.02] transition-colors"
        >
          <div className="flex items-center gap-3 min-w-0">
            <div className={`w-9 h-9 rounded-xl border flex items-center justify-center shrink-0 ${
              isNew
                ? 'bg-blue-50 dark:bg-blue-900/30 border-blue-200 dark:border-blue-800 text-blue-600 dark:text-blue-400'
                : 'bg-sky-100 dark:bg-cyan-500/15 border-sky-200 dark:border-cyan-400/30 text-sky-600 dark:text-cyan-400'
            }`}>
              <Film className="w-4 h-4" />
            </div>
            <div className="min-w-0">
              <h3 className="font-bold text-sm text-slate-900 dark:text-white truncate">
                Banner Animasi
              </h3>
              <p className="text-xs text-slate-500 dark:text-slate-400 truncate">
                {isDownloadingBanner
                  ? `${downloadingBannerLabel} (${bannerDownloadProgress}%)`
                  : activeBanner === 'lily_wuwa'
                    ? 'Dipakai · Lily - Wuwa (Animasi)'
                    : activeBanner === 'wuthering_waves'
                      ? 'Dipakai · Wuthering waves (Animasi)'
                      : 'Dipakai · Default (PNG)'}
              </p>
            </div>
          </div>

          <button
            type="button"
            aria-label="Buka pilihan Banner Animasi"
            onClick={(e) => {
              e.stopPropagation();
              onOpenBannerSelector?.();
            }}
            className={`w-11 h-11 rounded-xl border flex items-center justify-center cursor-pointer active:scale-95 transition-transform shrink-0 ${
              isNew
                ? 'bg-slate-100 hover:bg-slate-200 dark:bg-slate-800 dark:hover:bg-slate-700 border-slate-200 dark:border-slate-600 text-slate-700 dark:text-slate-200'
                : 'bg-slate-100 hover:bg-slate-200 dark:bg-[#0c1e44] dark:hover:bg-[#122a5c] border-slate-200 dark:border-blue-500/30 text-slate-700 dark:text-cyan-300'
            }`}
          >
            <Menu className="w-5 h-5" />
          </button>
        </div>
      </div>

      {/* 3. Unduh Instan */}
      <div
        onClick={() => onToggleInstantDownload?.()}
        className="dz-card rounded-2xl p-4 flex items-center justify-between gap-3 cursor-pointer hover:bg-slate-50/70 dark:hover:bg-white/[0.02] transition-colors"
      >
        <div className="flex items-center gap-3 min-w-0">
          <div className={`w-9 h-9 rounded-xl border flex items-center justify-center shrink-0 transition-colors ${
            instantDownload
              ? 'bg-emerald-100 dark:bg-emerald-500/20 border-emerald-300 dark:border-emerald-400/40 text-emerald-600 dark:text-emerald-400'
              : isNew
                ? 'bg-blue-50 dark:bg-blue-900/30 border-blue-200 dark:border-blue-800 text-blue-600 dark:text-blue-400'
                : 'bg-sky-100 dark:bg-cyan-500/15 border-sky-200 dark:border-cyan-400/30 text-sky-600 dark:text-cyan-400'
          }`}>
            <Zap className="w-4 h-4" />
          </div>
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <h3 className="font-bold text-sm text-slate-900 dark:text-white truncate">
                Unduh Instan
              </h3>
              <span className={`text-[10px] font-bold px-1.5 py-0.5 rounded shrink-0 ${
                instantDownload
                  ? 'bg-emerald-100 dark:bg-emerald-500/20 text-emerald-700 dark:text-emerald-300'
                  : 'bg-slate-100 dark:bg-slate-800 text-slate-500 dark:text-slate-400'
              }`}>
                {instantDownload ? 'Aktif' : 'Nonaktif'}
              </span>
            </div>
            <p className="text-xs text-slate-500 dark:text-slate-400 leading-snug mt-0.5">
              Langsung unduh setelah pilih kualitas tanpa pratinjau
            </p>
          </div>
        </div>

        <button
          type="button"
          role="switch"
          aria-checked={instantDownload}
          aria-label="Aktifkan Unduh Instan"
          onClick={(e) => {
            e.stopPropagation();
            onToggleInstantDownload?.();
          }}
          className={`relative inline-flex h-7 w-12 shrink-0 items-center rounded-full border transition-colors duration-200 cursor-pointer focus:outline-none ${
            instantDownload
              ? 'bg-emerald-600 border-emerald-600'
              : isNew
                ? 'bg-slate-200 dark:bg-slate-700 border-slate-300 dark:border-slate-600'
                : 'bg-slate-200 dark:bg-[#0c1e44] border-slate-300 dark:border-blue-500/30'
          }`}
        >
          <span
            className={`inline-block h-5 w-5 transform rounded-full bg-white shadow-sm transition-transform duration-200 ${
              instantDownload ? 'translate-x-6' : 'translate-x-1'
            }`}
          />
        </button>
      </div>

      {/* 3b. Izinkan Klip Otomatis */}
      <div className="dz-card rounded-2xl p-4 space-y-3">
        <div
          onClick={() => onToggleAutoClipboard?.()}
          className="flex items-center justify-between gap-3 cursor-pointer"
        >
          <div className="flex items-center gap-3 min-w-0">
            <div className={`w-9 h-9 rounded-xl border flex items-center justify-center shrink-0 transition-colors ${
              autoClipboard
                ? 'bg-emerald-100 dark:bg-emerald-500/20 border-emerald-300 dark:border-emerald-400/40 text-emerald-600 dark:text-emerald-400'
                : isNew
                  ? 'bg-blue-50 dark:bg-blue-900/30 border-blue-200 dark:border-blue-800 text-blue-600 dark:text-blue-400'
                  : 'bg-sky-100 dark:bg-cyan-500/15 border-sky-200 dark:border-cyan-400/30 text-sky-600 dark:text-cyan-400'
            }`}>
              <ClipboardCheck className="w-4 h-4" />
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-1.5 flex-wrap">
                <h3 className="font-bold text-sm text-slate-900 dark:text-white truncate">
                  Izinkan Klip Otomatis
                </h3>
                <span className={`text-[10px] font-bold px-1.5 py-0.5 rounded shrink-0 ${
                  !autoClipboard
                    ? 'bg-slate-100 dark:bg-slate-800 text-slate-500 dark:text-slate-400'
                    : clipboardPermission === 'granted'
                      ? 'bg-emerald-100 dark:bg-emerald-500/20 text-emerald-700 dark:text-emerald-300'
                      : clipboardPermission === 'denied'
                        ? 'bg-amber-100 dark:bg-amber-500/20 text-amber-700 dark:text-amber-300'
                        : 'bg-blue-100 dark:bg-blue-500/20 text-blue-700 dark:text-blue-300'
                }`}>
                  {!autoClipboard
                    ? 'Nonaktif'
                    : clipboardPermission === 'granted'
                      ? 'Aktif · Diizinkan'
                      : clipboardPermission === 'denied'
                        ? 'Aktif · Diblokir Chrome'
                        : clipboardPermission === 'unsupported'
                          ? 'Aktif · Terbatas'
                          : 'Aktif · Perlu Izin Chrome'}
                </span>
              </div>
              <p className="text-xs text-slate-500 dark:text-slate-400 leading-snug mt-0.5">
                Otomatis menempelkan link platform yang baru disalin ke kotak input
              </p>
            </div>
          </div>

          <button
            type="button"
            role="switch"
            aria-checked={autoClipboard}
            aria-label="Aktifkan Klip Otomatis"
            onClick={(e) => {
              e.stopPropagation();
              onToggleAutoClipboard?.();
            }}
            className={`relative inline-flex h-7 w-12 shrink-0 items-center rounded-full border transition-colors duration-200 cursor-pointer focus:outline-none ${
              autoClipboard
                ? 'bg-emerald-600 border-emerald-600'
                : isNew
                  ? 'bg-slate-200 dark:bg-slate-700 border-slate-300 dark:border-slate-600'
                  : 'bg-slate-200 dark:bg-[#0c1e44] border-slate-300 dark:border-blue-500/30'
            }`}
          >
            <span
              className={`inline-block h-5 w-5 transform rounded-full bg-white shadow-sm transition-transform duration-200 ${
                autoClipboard ? 'translate-x-6' : 'translate-x-1'
              }`}
            />
          </button>
        </div>

        {autoClipboard && clipboardPermission === 'prompt' && (
          <div className={`pt-2.5 border-t flex items-center justify-between gap-2.5 ${
            isNew ? 'border-slate-200 dark:border-slate-700/80' : 'border-slate-200 dark:border-blue-500/20'
          }`}>
            <p className="text-[11px] text-slate-600 dark:text-slate-300 leading-snug">
              Fitur tetap aktif. Klik tombol di kanan agar Chrome meminta izin papan klip sekarang.
            </p>
            <button
              type="button"
              onClick={() => onRequestClipboardPermission?.()}
              className={`px-3 py-1.5 rounded-lg text-[11px] font-bold text-white shrink-0 cursor-pointer active:scale-95 transition-transform ${
                isNew
                  ? 'bg-blue-600 hover:bg-blue-700'
                  : 'bg-sky-600 hover:bg-sky-500 dark:bg-blue-600 dark:hover:bg-blue-500'
              }`}
            >
              Izinkan Chrome
            </button>
          </div>
        )}

        {autoClipboard && clipboardPermission === 'denied' && (
          <div className={`pt-2.5 border-t flex items-center justify-between gap-2.5 ${
            isNew ? 'border-slate-200 dark:border-slate-700/80' : 'border-slate-200 dark:border-blue-500/20'
          }`}>
            <p className="text-[11px] text-amber-700 dark:text-amber-300 leading-snug">
              Izin papan klip sedang diblokir Chrome. Buka ikon pengaturan situs di bilah alamat Chrome dan aktifkan Papan Klip (Clipboard).
            </p>
            <button
              type="button"
              onClick={() => onRequestClipboardPermission?.()}
              className="px-2.5 py-1.5 rounded-lg text-[11px] font-bold bg-amber-100 hover:bg-amber-200 dark:bg-amber-500/20 dark:hover:bg-amber-500/30 text-amber-800 dark:text-amber-200 shrink-0 cursor-pointer"
            >
              Cek Izin
            </button>
          </div>
        )}
      </div>

      {/* 3c. Izinkan Notifikasi Real-time */}
      <div className="dz-card rounded-2xl p-4 space-y-3">
        <div
          onClick={() => onToggleAutoNotification?.()}
          className="flex items-center justify-between gap-3 cursor-pointer"
        >
          <div className="flex items-center gap-3 min-w-0">
            <div className={`w-9 h-9 rounded-xl border flex items-center justify-center shrink-0 transition-colors ${
              autoNotification && notificationPermission === 'granted'
                ? 'bg-emerald-100 dark:bg-emerald-500/20 border-emerald-300 dark:border-emerald-400/40 text-emerald-600 dark:text-emerald-400'
                : isNew
                  ? 'bg-blue-50 dark:bg-blue-900/30 border-blue-200 dark:border-blue-800 text-blue-600 dark:text-blue-400'
                  : 'bg-sky-100 dark:bg-cyan-500/15 border-sky-200 dark:border-cyan-400/30 text-sky-600 dark:text-cyan-400'
            }`}>
              <Bell className="w-4 h-4" />
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-1.5 flex-wrap">
                <h3 className="font-bold text-sm text-slate-900 dark:text-white truncate">
                  Izinkan Notifikasi
                </h3>
                <span className={`text-[10px] font-bold px-1.5 py-0.5 rounded shrink-0 ${
                  !autoNotification
                    ? 'bg-slate-100 dark:bg-slate-800 text-slate-500 dark:text-slate-400'
                    : notificationPermission === 'granted'
                      ? 'bg-emerald-100 dark:bg-emerald-500/20 text-emerald-700 dark:text-emerald-300'
                      : notificationPermission === 'denied'
                        ? 'bg-amber-100 dark:bg-amber-500/20 text-amber-700 dark:text-amber-300'
                        : notificationPermission === 'unsupported'
                          ? 'bg-slate-100 dark:bg-slate-800 text-slate-500 dark:text-slate-400'
                          : 'bg-blue-100 dark:bg-blue-500/20 text-blue-700 dark:text-blue-300'
                }`}>
                  {!autoNotification
                    ? 'Nonaktif'
                    : notificationPermission === 'granted'
                      ? 'Aktif · Diizinkan'
                      : notificationPermission === 'denied'
                        ? 'Diblokir Chrome'
                        : notificationPermission === 'unsupported'
                          ? 'Tidak Didukung'
                          : 'Perlu Izin Chrome'}
                </span>
              </div>
              <p className="text-xs text-slate-500 dark:text-slate-400 leading-snug mt-0.5">
                Tampilkan progres &amp; kabar unduhan selesai secara real-time saat web ditinggal
              </p>
            </div>
          </div>

          <button
            type="button"
            role="switch"
            aria-checked={autoNotification}
            aria-label="Aktifkan Notifikasi Real-time"
            onClick={(e) => {
              e.stopPropagation();
              onToggleAutoNotification?.();
            }}
            className={`relative inline-flex h-7 w-12 shrink-0 items-center rounded-full border transition-colors duration-200 cursor-pointer focus:outline-none ${
              autoNotification
                ? 'bg-emerald-600 border-emerald-600'
                : isNew
                  ? 'bg-slate-200 dark:bg-slate-700 border-slate-300 dark:border-slate-600'
                  : 'bg-slate-200 dark:bg-[#0c1e44] border-slate-300 dark:border-blue-500/30'
            }`}
          >
            <span
              className={`inline-block h-5 w-5 transform rounded-full bg-white shadow-sm transition-transform duration-200 ${
                autoNotification ? 'translate-x-6' : 'translate-x-1'
              }`}
            />
          </button>
        </div>

        {autoNotification && notificationPermission === 'default' && (
          <div className={`pt-2.5 border-t flex items-center justify-between gap-2.5 ${
            isNew ? 'border-slate-200 dark:border-slate-700/80' : 'border-slate-200 dark:border-blue-500/20'
          }`}>
            <p className="text-[11px] text-slate-600 dark:text-slate-300 leading-snug">
              Jika Chrome belum memunculkan permintaan izin, ketuk tombol di kanan untuk mengizinkan notifikasi.
            </p>
            <button
              type="button"
              onClick={() => onRequestNotificationPermission?.()}
              className={`px-3 py-1.5 rounded-lg text-[11px] font-bold text-white shrink-0 cursor-pointer active:scale-95 transition-transform ${
                isNew
                  ? 'bg-blue-600 hover:bg-blue-700'
                  : 'bg-sky-600 hover:bg-sky-500 dark:bg-blue-600 dark:hover:bg-blue-500'
              }`}
            >
              Izinkan Chrome
            </button>
          </div>
        )}

        {autoNotification && notificationPermission === 'denied' && (
          <div className={`pt-2.5 border-t flex items-center justify-between gap-2.5 ${
            isNew ? 'border-slate-200 dark:border-slate-700/80' : 'border-slate-200 dark:border-blue-500/20'
          }`}>
            <p className="text-[11px] text-amber-700 dark:text-amber-300 leading-snug">
              Notifikasi sedang diblokir Chrome sehingga tidak bisa meminta otomatis. Ketuk ikon pengaturan situs / gembok di bilah alamat Chrome → Izin → Notifikasi → Izinkan.
            </p>
            <button
              type="button"
              onClick={() => onRequestNotificationPermission?.()}
              className="px-2.5 py-1.5 rounded-lg text-[11px] font-bold bg-amber-100 hover:bg-amber-200 dark:bg-amber-500/20 dark:hover:bg-amber-500/30 text-amber-800 dark:text-amber-200 shrink-0 cursor-pointer"
            >
              Cek Izin
            </button>
          </div>
        )}

        {autoNotification && notificationPermission === 'granted' && onTestNotification && (
          <div className={`pt-2.5 border-t flex items-center justify-between gap-2.5 ${
            isNew ? 'border-slate-200 dark:border-slate-700/80' : 'border-slate-200 dark:border-blue-500/20'
          }`}>
            <p className="text-[11px] text-emerald-700 dark:text-emerald-300 leading-snug">
              Notifikasi real-time aktif. Anda bisa meninggalkan halaman saat unduhan berjalan.
            </p>
            <button
              type="button"
              onClick={() => onTestNotification()}
              className={`px-2.5 py-1.5 rounded-lg text-[11px] font-bold shrink-0 cursor-pointer transition-colors ${
                isNew
                  ? 'bg-slate-100 hover:bg-slate-200 dark:bg-slate-800 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200'
                  : 'bg-sky-100 hover:bg-sky-200 dark:bg-blue-900/40 dark:hover:bg-blue-800/60 text-sky-700 dark:text-cyan-300'
              }`}
            >
              Tes
            </button>
          </div>
        )}
      </div>

      {/* 4. Bersihkan Riwayat */}
      <div className="dz-card rounded-2xl p-4 flex items-center justify-between gap-3">
        <div className="flex items-center gap-3 min-w-0">
          <div className="w-9 h-9 rounded-xl bg-red-100 dark:bg-red-600/20 border border-red-200 dark:border-red-500/30 flex items-center justify-center text-red-600 dark:text-red-400 shrink-0">
            <Trash2 className="w-4 h-4" />
          </div>
          <div className="min-w-0">
            <h3 className="font-bold text-sm text-slate-900 dark:text-white truncate">
              Riwayat Unduhan
            </h3>
            <p className="text-xs text-slate-500 dark:text-slate-400 truncate">
              Hapus cache lokal
            </p>
          </div>
        </div>

        <button
          type="button"
          onClick={handleClear}
          className="px-3 py-2 rounded-xl bg-red-50 hover:bg-red-100 dark:bg-red-950/60 dark:hover:bg-red-900/60 border border-red-200 dark:border-red-700/50 text-red-600 dark:text-red-300 font-semibold text-xs cursor-pointer active:scale-95 transition-transform shrink-0"
        >
          {historyCleared ? 'Bersih!' : 'Bersihkan'}
        </button>
      </div>

      {/* Administrasi */}
      {isAdmin && (
        <button
          type="button"
          onClick={onOpenAdmin}
          className="w-full dz-card rounded-2xl p-4 flex items-center justify-between gap-3 text-left cursor-pointer active:scale-[0.99] transition-transform"
        >
          <div className="flex items-center gap-3 min-w-0">
            <div className={`w-9 h-9 rounded-xl border flex items-center justify-center shrink-0 ${
              isNew
                ? 'bg-blue-50 dark:bg-blue-900/30 border-blue-200 dark:border-blue-800 text-blue-600 dark:text-blue-400'
                : 'bg-sky-100 dark:bg-cyan-500/15 border-sky-200 dark:border-cyan-400/30 text-sky-600 dark:text-cyan-400'
            }`}>
              <ShieldCheck className="w-4 h-4" />
            </div>
            <div className="min-w-0">
              <h3 className="font-bold text-sm text-slate-900 dark:text-white truncate">
                Administrasi
              </h3>
              <p className="text-xs text-slate-500 dark:text-slate-400 truncate">
                Panel khusus administrator
              </p>
            </div>
          </div>

          <ChevronRight className="w-4 h-4 text-slate-400 shrink-0" />
        </button>
      )}

      {/* Kebijakan & Informasi */}
      <div className={`dz-card rounded-2xl overflow-hidden divide-y ${isNew ? 'divide-slate-200 dark:divide-slate-700/80' : 'divide-slate-200 dark:divide-blue-500/15'}`}>
        <div className="px-4 py-2.5">
          <h3 className="font-bold text-[11px] text-slate-500 dark:text-slate-400 uppercase tracking-wider">
            Kebijakan &amp; Informasi
          </h3>
        </div>

        <button
          type="button"
          onClick={() => onOpenTerms('terms')}
          className="w-full px-4 py-3 hover:bg-slate-50 dark:hover:bg-white/5 flex items-center justify-between text-left cursor-pointer transition-colors"
        >
          <span className="text-xs sm:text-sm font-semibold text-slate-800 dark:text-slate-200 flex items-center gap-2.5">
            <FileText className={`w-4 h-4 ${isNew ? 'text-blue-600 dark:text-blue-400' : 'text-sky-600 dark:text-cyan-400'}`} />
            <span>Ketentuan Layanan (Terms of Service)</span>
          </span>
          <ChevronRight className="w-4 h-4 text-slate-400" />
        </button>

        <button
          type="button"
          onClick={() => onOpenTerms('privacy')}
          className="w-full px-4 py-3 hover:bg-slate-50 dark:hover:bg-white/5 flex items-center justify-between text-left cursor-pointer transition-colors"
        >
          <span className="text-xs sm:text-sm font-semibold text-slate-800 dark:text-slate-200 flex items-center gap-2.5">
            <Shield className={`w-4 h-4 ${isNew ? 'text-blue-600 dark:text-blue-400' : 'text-sky-600 dark:text-cyan-400'}`} />
            <span>Kebijakan Privasi (Privacy Policy)</span>
          </span>
          <ChevronRight className="w-4 h-4 text-slate-400" />
        </button>
      </div>

      {/* Info Versi Ringkas */}
      <div className={`px-4 py-3 rounded-2xl border text-center text-xs text-slate-500 dark:text-slate-400 ${
        isNew
          ? 'bg-white dark:bg-[#1f2937] border-slate-200 dark:border-slate-700'
          : 'bg-white/70 dark:bg-[#07132e] border-slate-200 dark:border-blue-500/15'
      }`}>
        <span className="font-bold text-slate-700 dark:text-slate-300">DownloaderZero (DZ)</span>
        <span className="mx-1.5">•</span>
        <span>Media Engine v2026.1</span>
      </div>
    </div>
  );
});

