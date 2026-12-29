import React, { useRef } from 'react';
import { Link2, X, Download, AlertCircle, Loader2, Clipboard, ScanSearch, ClipboardCheck, Sparkles, ShieldAlert } from 'lucide-react';
import type { PlatformType, UiMode, ClipboardPermissionStatus } from '../types/index.ts';

interface UrlInputCardProps {
  url: string;
  setUrl: (url: string) => void;
  selectedPlatform: PlatformType;
  errorMessage: string | null;
  onClearError: () => void;
  onDownloadClick: () => void;
  isLoading?: boolean;
  uiMode?: UiMode;
  autoClipboard?: boolean;
  clipboardPermission?: ClipboardPermissionStatus;
  autoClipboardNotice?: PlatformType | null;
  onRequestClipboardPermission?: () => void;
  onClearUrl?: () => void;
  onManualPasteSuccess?: (cleanUrl: string) => void;
  onManualPasteError?: (err: unknown) => void;
  onEmptyClipboard?: () => void;
  onInputClickForClipboard?: () => void;
}

export const UrlInputCard: React.FC<UrlInputCardProps> = React.memo(({
  url,
  setUrl,
  errorMessage,
  onClearError,
  onDownloadClick,
  isLoading = false,
  uiMode = 'new',
  autoClipboard = true,
  clipboardPermission = 'prompt',
  autoClipboardNotice = null,
  onRequestClipboardPermission,
  onClearUrl,
  onManualPasteSuccess,
  onManualPasteError,
  onEmptyClipboard,
  onInputClickForClipboard
}) => {
  const inputRef = useRef<HTMLInputElement | null>(null);

  const handleClear = () => {
    if (onClearUrl) {
      onClearUrl();
    } else {
      setUrl('');
    }
    onClearError();
  };

  const handlePaste = async (e: React.MouseEvent<HTMLButtonElement>) => {
    e.stopPropagation();
    if (typeof navigator === 'undefined' || !navigator.clipboard || typeof navigator.clipboard.readText !== 'function') {
      inputRef.current?.focus();
      onManualPasteError?.(new Error('Clipboard API tidak didukung di browser ini.'));
      return;
    }

    try {
      const text = await navigator.clipboard.readText();
      const trimmed = (text || '').trim();
      if (trimmed) {
        const urlMatch = trimmed.match(/https?:\/\/[^\s<>"'`]+/i);
        const cleanUrl = urlMatch ? urlMatch[0].replace(/[),.;!?]+$/, '') : trimmed;
        setUrl(cleanUrl);
        onManualPasteSuccess?.(cleanUrl);
        onClearError();
      } else {
        onManualPasteSuccess?.('');
        onEmptyClipboard?.();
      }
    } catch (err) {
      inputRef.current?.focus();
      onManualPasteError?.(err);
    }
  };

  const platformDisplayName = (p: PlatformType): string => {
    switch (p) {
      case 'youtube': return 'YouTube';
      case 'tiktok': return 'TikTok';
      case 'instagram': return 'Instagram';
      case 'facebook': return 'Facebook';
      case 'twitter': return 'X / Twitter';
      case 'pinterest': return 'Pinterest';
      case 'spotify': return 'Spotify';
      case 'terabox': return 'TeraBox';
      default: return 'Media';
    }
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      onDownloadClick();
    }
  };

  if (uiMode === 'old') {
    return (
      <div className="w-full space-y-3">
        {/* URL Input Capsule Bar */}
        <div className="relative w-full rounded-full bg-white/98 dark:bg-[#0a183d]/97 border border-slate-300 dark:border-blue-500/35 hover:border-sky-500 dark:hover:border-cyan-400/60 focus-within:border-sky-500 dark:focus-within:border-cyan-400 focus-within:ring-2 focus-within:ring-sky-500/25 dark:focus-within:ring-cyan-500/30 px-3.5 sm:px-4 py-2.5 sm:py-3.5 flex items-center gap-2.5 sm:gap-3 shadow-lg shadow-slate-900/10 dark:shadow-xl dark:shadow-black/50 transition-colors duration-150">
          {/* Chain Link Icon */}
          <div className="w-8 h-8 rounded-full bg-sky-100 dark:bg-blue-500/20 border border-sky-300 dark:border-blue-400/40 flex items-center justify-center text-sky-600 dark:text-cyan-400 shrink-0">
            <Link2 className="w-4 h-4 rotate-45 stroke-[2.5]" />
          </div>

          {/* Input Field */}
          <input
            ref={inputRef}
            type="url"
            value={url}
            onClick={() => {
              if (!url && autoClipboard && clipboardPermission === 'prompt') {
                onInputClickForClipboard?.();
              }
            }}
            onChange={(e) => {
              setUrl(e.target.value);
              onClearError();
            }}
            onKeyDown={handleKeyDown}
            placeholder="Tempel link di sini..."
            className="flex-1 bg-transparent text-slate-900 dark:text-white placeholder-slate-400 text-sm font-sans focus:outline-none min-w-0"
          />

          {/* Dynamic Action Button: Instant swap between "Tempel" and "X" */}
          <div className="shrink-0 flex items-center">
            {url ? (
              <button
                type="button"
                onClick={handleClear}
                className="w-8 h-8 rounded-full bg-slate-200 hover:bg-slate-300 dark:bg-white/10 dark:hover:bg-white/20 text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white flex items-center justify-center active:scale-90 transition-transform duration-150 cursor-pointer"
                title="Hapus tautan"
                aria-label="Hapus tautan"
              >
                <X className="w-4 h-4 stroke-[2.5]" />
              </button>
            ) : (
              <button
                type="button"
                onClick={handlePaste}
                className="px-3.5 py-1.5 rounded-full bg-sky-100 hover:bg-sky-200 dark:bg-blue-500/20 dark:hover:bg-blue-500/35 border border-sky-300 dark:border-cyan-400/40 text-sky-700 dark:text-cyan-300 text-xs font-bold flex items-center gap-1.5 active:scale-95 transition-transform duration-150 cursor-pointer shadow-xs"
                title="Tempel tautan dari papan klip"
                aria-label="Tempel tautan dari papan klip"
              >
                <Clipboard className="w-3.5 h-3.5 stroke-[2.5]" />
                <span>Tempel</span>
              </button>
            )}
          </div>
        </div>

        {/* Main Download Button */}
        <button
          type="button"
          disabled={isLoading}
          onClick={onDownloadClick}
          className="w-full py-3.5 sm:py-4 rounded-full bg-gradient-to-r from-[#1864f7] via-[#1d74fe] to-[#00b4d8] hover:from-[#1354d4] hover:to-[#009ec0] active:scale-[0.98] text-white font-bold flex items-center justify-center gap-2.5 shadow-lg shadow-blue-600/30 transition-[transform,opacity] duration-150 text-sm sm:text-base cursor-pointer disabled:opacity-60"
        >
          {isLoading ? (
            <>
              <Loader2 className="w-5 h-5 animate-spin" />
              <span>Memeriksa Media...</span>
            </>
          ) : (
            <>
              <Download className="w-5 h-5 stroke-[2.5]" />
              <span>Download</span>
            </>
          )}
        </button>

        {/* Auto Clipboard Chrome Permission / Detection Notice (Old UI) */}
        {autoClipboard && !url && clipboardPermission === 'prompt' && (
          <div className="px-3.5 py-2.5 rounded-2xl bg-sky-50/95 dark:bg-[#0b1d45]/90 border border-sky-200 dark:border-cyan-500/30 flex items-center justify-between gap-2.5 text-xs">
            <div className="flex items-center gap-2 min-w-0 text-slate-700 dark:text-slate-200">
              <ClipboardCheck className="w-4 h-4 text-sky-600 dark:text-cyan-400 shrink-0" />
              <span className="truncate">Izinkan papan klip Chrome agar link otomatis tertempel</span>
            </div>
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onRequestClipboardPermission?.();
              }}
              className="px-3 py-1 rounded-full bg-sky-600 hover:bg-sky-500 text-white font-bold text-[11px] shrink-0 cursor-pointer active:scale-95 transition-transform"
            >
              Izinkan
            </button>
          </div>
        )}

        {autoClipboard && !url && clipboardPermission === 'denied' && (
          <div className="px-3.5 py-2.5 rounded-2xl bg-amber-50/95 dark:bg-amber-950/45 border border-amber-200 dark:border-amber-700/50 flex items-center justify-between gap-2.5 text-xs">
            <div className="flex items-center gap-2 min-w-0 text-amber-800 dark:text-amber-200">
              <ShieldAlert className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0" />
              <span className="leading-snug">Izin papan klip diblokir Chrome. Buka ikon pengaturan situs di bilah alamat lalu izinkan Clipboard.</span>
            </div>
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onRequestClipboardPermission?.();
              }}
              className="px-3 py-1 rounded-full bg-amber-600 hover:bg-amber-500 text-white font-bold text-[11px] shrink-0 cursor-pointer"
            >
              Cek Izin
            </button>
          </div>
        )}

        {autoClipboardNotice && url && !errorMessage && (
          <div className="px-3.5 py-2 rounded-2xl bg-emerald-50 dark:bg-emerald-950/60 border border-emerald-200 dark:border-emerald-700/50 text-emerald-700 dark:text-emerald-300 text-xs font-medium flex items-center gap-2 dz-animate-enter">
            <Sparkles className="w-3.5 h-3.5 shrink-0" />
            <span>Link {platformDisplayName(autoClipboardNotice)} terdeteksi &amp; ditempel otomatis.</span>
          </div>
        )}

        {/* Error Message */}
        {errorMessage && (
          <div className="p-3 rounded-2xl bg-red-50 dark:bg-red-950/85 border border-red-200 dark:border-red-800/80 text-red-700 dark:text-red-200 text-xs flex items-start gap-2.5 shadow-md dz-animate-enter">
            <AlertCircle className="w-4 h-4 text-red-500 dark:text-red-400 shrink-0 mt-0.5" />
            <span className="flex-1 leading-relaxed">{errorMessage}</span>
            <button
              type="button"
              onClick={onClearError}
              className="text-red-500 hover:text-red-700 dark:text-red-400 dark:hover:text-white p-0.5 active:scale-90 transition-transform cursor-pointer"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        )}
      </div>
    );
  }

  const hasUrl = Boolean(url.trim());
  const detectedQuickName = (() => {
    const u = url.trim().toLowerCase();
    if (!u) return '';
    if (u.includes('music.youtube.com')) return 'YouTube Music';
    if (u.includes('youtube.com') || u.includes('youtu.be')) return 'YouTube';
    if (u.includes('tiktok.com')) return 'TikTok';
    if (u.includes('instagram.com') || u.includes('instagr.am')) return 'Instagram';
    if (u.includes('facebook.com') || u.includes('fb.watch') || u.includes('fb.com')) return 'Facebook';
    if (u.includes('twitter.com') || u.includes('x.com')) return 'Twitter (X)';
    if (u.includes('pinterest.') || u.includes('pin.it')) return 'Pinterest';
    if (u.includes('spotify.com') || u.includes('spotify.link')) return 'Spotify';
    if (u.includes('terabox') || u.includes('1024terabox') || u.includes('4funbox') || u.includes('nephobox') || u.includes('mirrobox') || u.includes('tibibox')) return 'TeraBox';
    return '';
  })();

  return (
    <div className="w-full space-y-2.5">
      {/* Unified Action Composer Panel */}
      <div className="w-full rounded-xl bg-white dark:bg-[#151e2e] border border-slate-200 dark:border-slate-800 focus-within:border-blue-500 dark:focus-within:border-blue-400 focus-within:ring-2 focus-within:ring-blue-500/15 shadow-sm shadow-slate-900/5 dark:shadow-black/25 overflow-hidden transition-[border-color,box-shadow] duration-150">
        {/* Input Row */}
        <div className="px-3.5 sm:px-4 h-14 sm:h-[58px] flex items-center gap-3">
          <Link2
            className={`w-[18px] h-[18px] shrink-0 transition-colors duration-150 ${
              hasUrl ? 'text-blue-600 dark:text-blue-400' : 'text-slate-400 dark:text-slate-500'
            }`}
          />
          <input
            ref={inputRef}
            type="url"
            value={url}
            onClick={() => {
              if (!url && autoClipboard && clipboardPermission === 'prompt') {
                onInputClickForClipboard?.();
              }
            }}
            onChange={(e) => {
              setUrl(e.target.value);
              onClearError();
            }}
            onKeyDown={handleKeyDown}
            placeholder="Tempel link video, audio, atau foto..."
            className="flex-1 bg-transparent text-slate-900 dark:text-slate-100 placeholder-slate-400 dark:placeholder-slate-500 text-sm sm:text-[15px] focus:outline-none min-w-0"
          />
          {url ? (
            <button
              type="button"
              onClick={handleClear}
              className="w-10 h-10 sm:w-9 sm:h-9 rounded-lg bg-slate-100 hover:bg-slate-200 dark:bg-slate-800 dark:hover:bg-slate-700 text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white flex items-center justify-center shrink-0 cursor-pointer active:scale-95 transition-all duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500"
              title="Hapus tautan"
              aria-label="Hapus tautan"
            >
              <X className="w-4 h-4" />
            </button>
          ) : (
            <button
              type="button"
              onClick={handlePaste}
              className="h-10 sm:h-9 px-3.5 sm:px-3 rounded-lg bg-slate-100 hover:bg-blue-50 dark:bg-slate-800 dark:hover:bg-blue-950/60 text-slate-700 hover:text-blue-700 dark:text-slate-200 dark:hover:text-blue-300 text-xs font-semibold flex items-center gap-1.5 shrink-0 cursor-pointer active:scale-95 transition-all duration-150 whitespace-nowrap focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500"
              title="Tempel tautan dari papan klip"
              aria-label="Tempel tautan dari papan klip"
            >
              <Clipboard className="w-3.5 h-3.5" />
              <span>Tempel</span>
            </button>
          )}
        </div>

        {/* Bottom Action Bar */}
        <div className="px-3 sm:px-3.5 py-2.5 bg-slate-50/80 dark:bg-slate-900/40 border-t border-slate-100 dark:border-slate-800/80 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2.5">
          <div className="text-[11px] sm:text-xs text-slate-500 dark:text-slate-400 px-0.5 truncate leading-snug">
            {autoClipboardNotice && hasUrl && !errorMessage ? (
              <span className="inline-flex items-center gap-1.5 font-medium text-emerald-700 dark:text-emerald-400">
                <ClipboardCheck className="w-3.5 h-3.5 shrink-0" />
                <span className="truncate">
                  {platformDisplayName(autoClipboardNotice)} ditempel otomatis · tekan Analisis
                </span>
              </span>
            ) : detectedQuickName ? (
              <span className="inline-flex items-center gap-1.5">
                <span className="font-semibold text-blue-600 dark:text-blue-400">
                  {detectedQuickName}
                </span>
                <span className="text-slate-300 dark:text-slate-600" aria-hidden="true">·</span>
                <span>Tekan Enter atau ketuk Analisis</span>
              </span>
            ) : hasUrl ? (
              <span>Tekan Enter atau ketuk Analisis untuk memeriksa tautan</span>
            ) : (
              <span>Mendukung video, musik, &amp; foto dari berbagai platform</span>
            )}
          </div>

          <button
            type="button"
            disabled={isLoading}
            onClick={onDownloadClick}
            className="group w-full sm:w-auto sm:min-w-[144px] h-11 sm:h-10 px-5 rounded-lg bg-blue-600 hover:bg-blue-700 active:bg-blue-800 active:scale-[0.98] text-white font-semibold text-sm flex items-center justify-center gap-2 transition-all duration-150 cursor-pointer disabled:opacity-65 whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 focus-visible:ring-offset-2 dark:focus-visible:ring-offset-[#151e2e]"
          >
            {isLoading ? (
              <>
                <Loader2 className="w-4 h-4 animate-spin shrink-0" />
                <span>Menganalisis...</span>
              </>
            ) : (
              <>
                <ScanSearch className="w-4 h-4 stroke-[2.25] shrink-0 transition-transform duration-150 group-hover:scale-105" />
                <span>Analisis</span>
              </>
            )}
          </button>
        </div>
      </div>

      {/* Auto Clipboard Chrome Permission Notice (New UI) */}
      {autoClipboard && !url && clipboardPermission === 'prompt' && (
        <div className="px-3.5 py-2.5 rounded-xl bg-white dark:bg-[#151e2e] border border-slate-200 dark:border-slate-800 flex items-center justify-between gap-3 text-xs dz-animate-enter-fast">
          <div className="flex items-center gap-2.5 min-w-0 text-slate-600 dark:text-slate-300">
            <ClipboardCheck className="w-4 h-4 text-blue-600 dark:text-blue-400 shrink-0" />
            <span className="truncate">Izinkan papan klip Chrome agar link otomatis tertempel</span>
          </div>
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onRequestClipboardPermission?.();
            }}
            className="h-8 px-3 rounded-lg bg-blue-50 hover:bg-blue-100 dark:bg-blue-950/60 dark:hover:bg-blue-900/60 text-blue-700 dark:text-blue-300 font-semibold text-[11px] shrink-0 cursor-pointer active:scale-95 transition-all duration-150 whitespace-nowrap focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500"
          >
            Izinkan
          </button>
        </div>
      )}

      {autoClipboard && !url && clipboardPermission === 'denied' && (
        <div className="px-3.5 py-2.5 rounded-xl bg-amber-50/90 dark:bg-amber-950/35 border border-amber-200/90 dark:border-amber-800/60 flex items-center justify-between gap-3 text-xs dz-animate-enter-fast">
          <div className="flex items-center gap-2.5 min-w-0 text-amber-800 dark:text-amber-200">
            <ShieldAlert className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0" />
            <span className="leading-snug">Izin papan klip diblokir Chrome. Buka pengaturan situs di bilah alamat lalu izinkan Clipboard.</span>
          </div>
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onRequestClipboardPermission?.();
            }}
            className="h-8 px-3 rounded-lg bg-amber-100 hover:bg-amber-200 dark:bg-amber-500/20 dark:hover:bg-amber-500/30 text-amber-900 dark:text-amber-200 font-semibold text-[11px] shrink-0 cursor-pointer active:scale-95 transition-all duration-150 whitespace-nowrap focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-500"
          >
            Cek Izin
          </button>
        </div>
      )}

      {/* Clean Error Alert */}
      {errorMessage && (
        <div className="px-3.5 py-3 rounded-xl bg-red-50/95 dark:bg-red-950/45 border border-red-200 dark:border-red-900/60 text-red-700 dark:text-red-200 text-xs flex items-start gap-2.5 dz-animate-enter-fast">
          <AlertCircle className="w-4 h-4 text-red-600 dark:text-red-400 shrink-0 mt-0.5" />
          <span className="flex-1 leading-relaxed">{errorMessage}</span>
          <button
            type="button"
            onClick={onClearError}
            aria-label="Tutup pesan error"
            className="w-7 h-7 -my-1 -mr-1 rounded-lg hover:bg-red-100 dark:hover:bg-red-900/50 text-red-500 hover:text-red-700 dark:text-red-400 dark:hover:text-red-200 flex items-center justify-center shrink-0 cursor-pointer transition-colors"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}
    </div>
  );
});

