import React from 'react';
import { Link2, X, Download, AlertCircle, Loader2, Clipboard } from 'lucide-react';
import type { PlatformType, UiMode } from '../types/index.ts';

interface UrlInputCardProps {
  url: string;
  setUrl: (url: string) => void;
  selectedPlatform: PlatformType;
  errorMessage: string | null;
  onClearError: () => void;
  onDownloadClick: () => void;
  isLoading?: boolean;
  uiMode?: UiMode;
}

export const UrlInputCard: React.FC<UrlInputCardProps> = React.memo(({
  url,
  setUrl,
  errorMessage,
  onClearError,
  onDownloadClick,
  isLoading = false,
  uiMode = 'new'
}) => {
  const handleClear = () => {
    setUrl('');
    onClearError();
  };

  const handlePaste = async () => {
    try {
      const text = await navigator.clipboard.readText();
      if (text) {
        const trimmed = text.trim();
        const urlMatch = trimmed.match(/https?:\/\/[^\s<>"'`]+/i);
        const cleanUrl = urlMatch ? urlMatch[0].replace(/[),.;!?]+$/, '') : trimmed;
        setUrl(cleanUrl);
        onClearError();
      }
    } catch {
      // If clipboard permission prompt is blocked, allow user manual paste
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
            type="url"
            value={url}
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

  return (
    <div className="w-full space-y-3">
      {/* Large, full-width URL input bar */}
      <div className="w-full h-14 sm:h-[60px] rounded-2xl bg-white dark:bg-[#1f2937] border border-slate-300 dark:border-slate-600 focus-within:border-blue-600 dark:focus-within:border-blue-500 focus-within:ring-2 focus-within:ring-blue-600/15 px-4 flex items-center gap-3 shadow-sm transition-colors">
        <Link2 className="w-5 h-5 text-slate-400 dark:text-slate-500 shrink-0" />
        <input
          type="url"
          value={url}
          onChange={(e) => {
            setUrl(e.target.value);
            onClearError();
          }}
          onKeyDown={handleKeyDown}
          placeholder="Tempel link video, audio, atau foto di sini..."
          className="flex-1 bg-transparent text-slate-900 dark:text-white placeholder-slate-400 dark:placeholder-slate-500 text-sm sm:text-base focus:outline-none min-w-0"
        />
        {url ? (
          <button
            type="button"
            onClick={handleClear}
            className="w-10 h-10 rounded-xl bg-slate-100 hover:bg-slate-200 dark:bg-slate-800 dark:hover:bg-slate-700 text-slate-600 dark:text-slate-300 flex items-center justify-center shrink-0 cursor-pointer transition-colors"
            title="Hapus tautan"
            aria-label="Hapus tautan"
          >
            <X className="w-4 h-4" />
          </button>
        ) : (
          <button
            type="button"
            onClick={handlePaste}
            className="h-10 px-4 rounded-xl bg-blue-50 hover:bg-blue-100 dark:bg-blue-900/35 dark:hover:bg-blue-900/55 text-blue-700 dark:text-blue-300 text-xs sm:text-sm font-semibold flex items-center gap-1.5 shrink-0 cursor-pointer transition-colors whitespace-nowrap"
            title="Tempel tautan dari papan klip"
            aria-label="Tempel tautan dari papan klip"
          >
            <Clipboard className="w-4 h-4" />
            <span>Tempel</span>
          </button>
        )}
      </div>

      {/* Big Full-Width Download Button */}
      <button
        type="button"
        disabled={isLoading}
        onClick={onDownloadClick}
        className="w-full h-[52px] sm:h-14 rounded-2xl bg-blue-600 hover:bg-blue-700 active:bg-blue-800 text-white font-bold text-sm sm:text-base flex items-center justify-center gap-2 shadow-sm transition-colors cursor-pointer disabled:opacity-60 whitespace-nowrap"
      >
        {isLoading ? (
          <>
            <Loader2 className="w-5 h-5 animate-spin" />
            <span>Memeriksa Media...</span>
          </>
        ) : (
          <>
            <Download className="w-5 h-5 stroke-[2.25]" />
            <span>Download</span>
          </>
        )}
      </button>

      {/* Clean Error Alert */}
      {errorMessage && (
        <div className="p-3.5 rounded-xl bg-red-50 dark:bg-red-950/60 border border-red-200 dark:border-red-800/70 text-red-700 dark:text-red-200 text-xs flex items-start gap-2.5 dz-animate-enter">
          <AlertCircle className="w-4 h-4 text-red-600 dark:text-red-400 shrink-0 mt-0.5" />
          <span className="flex-1 leading-relaxed">{errorMessage}</span>
          <button
            type="button"
            onClick={onClearError}
            className="text-red-500 hover:text-red-700 dark:text-red-400 dark:hover:text-white p-0.5 cursor-pointer"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}
    </div>
  );
});

