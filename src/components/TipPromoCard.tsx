import React from 'react';
import { Zap, ChevronRight, Clipboard } from 'lucide-react';
import type { UiMode } from '../types/index.ts';

interface TipPromoCardProps {
  onTap?: () => void;
  uiMode?: UiMode;
}

export const TipPromoCard: React.FC<TipPromoCardProps> = React.memo(({ onTap, uiMode = 'new' }) => {
  if (uiMode === 'new') {
    return (
      <button
        type="button"
        onClick={onTap}
        className="w-full rounded-xl bg-white dark:bg-[#1f2937] border border-slate-200 dark:border-slate-700/80 px-3.5 py-2.5 flex items-center justify-between gap-3 text-left hover:bg-slate-50 dark:hover:bg-slate-800/70 transition-colors cursor-pointer"
      >
        <div className="flex items-center gap-2.5 min-w-0">
          <div className="w-8 h-8 rounded-lg bg-blue-50 dark:bg-blue-900/30 text-blue-600 dark:text-blue-400 flex items-center justify-center shrink-0">
            <Clipboard className="w-4 h-4" />
          </div>
          <div className="min-w-0">
            <p className="text-xs font-semibold text-slate-800 dark:text-slate-100 truncate">
              Sudah menyalin tautan? Ketuk di sini untuk tempel cepat
            </p>
          </div>
        </div>
        <ChevronRight className="w-4 h-4 text-slate-400 shrink-0" />
      </button>
    );
  }

  return (
    <div
      onClick={onTap}
      role="button"
      tabIndex={0}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          onTap?.();
        }
      }}
      className="relative w-full rounded-2xl bg-gradient-to-r from-sky-50 via-white to-blue-50 dark:from-[#0c2354] dark:via-[#091b40] dark:to-[#0b275e] border border-sky-200 dark:border-blue-500/30 p-3.5 sm:p-4 shadow-md shadow-slate-900/5 dark:shadow-lg dark:shadow-black/35 flex items-center justify-between gap-3 overflow-hidden cursor-pointer hover:border-sky-400 dark:hover:border-cyan-400/50 active:scale-[0.99] transition-[border-color,transform] duration-150 group select-none dz-contain-card"
    >
      {/* Left Icon */}
      <div className="relative flex items-center justify-center w-11 h-11 rounded-2xl bg-sky-100 dark:bg-gradient-to-br dark:from-blue-500/30 dark:to-cyan-500/20 border border-sky-300 dark:border-cyan-400/40 shrink-0">
        <Zap className="w-5 h-5 text-amber-500 dark:text-amber-400 fill-amber-500 dark:fill-amber-400" />
      </div>

      {/* Text Content */}
      <div className="flex-1 min-w-0">
        <h4 className="text-sm font-bold text-slate-900 dark:text-white tracking-tight truncate">
          Download lebih cepat &amp; mudah!
        </h4>
        <p className="text-xs text-slate-600 dark:text-blue-200/80 truncate mt-0.5 font-medium">
          Salin link, lalu tekan tombol Download
        </p>
      </div>

      {/* Right Action: Chevron */}
      <div className="shrink-0 text-sky-600 dark:text-blue-300/80 group-hover:text-sky-700 dark:group-hover:text-cyan-300 group-hover:translate-x-0.5 transition-transform duration-150">
        <ChevronRight className="w-5 h-5" />
      </div>
    </div>
  );
});

