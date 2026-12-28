import React from 'react';
import { History, ArrowRight, Clock } from 'lucide-react';
import type { HistoryItem, UiMode } from '../types/index.ts';
import { HistoryItemRow } from './HistoryItemRow.tsx';

interface HistorySectionProps {
  items: HistoryItem[];
  onViewAll: () => void;
  onPlay: (item: HistoryItem) => void;
  onDownloadAgain: (item: HistoryItem) => void;
  onDelete: (id: string) => void;
  uiMode?: UiMode;
}

export const HistorySection: React.FC<HistorySectionProps> = React.memo(({
  items,
  onViewAll,
  onPlay,
  onDownloadAgain,
  onDelete,
  uiMode = 'new'
}) => {
  // Only display the 3 latest items on the home screen
  const latestThree = items.slice(0, 3);
  const isNew = uiMode === 'new';

  if (isNew) {
    return (
      <div className="w-full space-y-2.5">
        <div className="flex items-center justify-between gap-3 px-0.5">
          <div className="flex items-baseline gap-1.5 min-w-0">
            <h2 className="text-xs font-semibold text-slate-900 dark:text-slate-100 tracking-wide whitespace-nowrap">
              Riwayat Terakhir
            </h2>
            {items.length > 0 && (
              <span className="text-[11px] text-slate-500 dark:text-slate-400 tabular-nums whitespace-nowrap">
                · {items.length} tersimpan
              </span>
            )}
          </div>

          {items.length > 0 && (
            <button
              type="button"
              onClick={onViewAll}
              className="group text-xs font-semibold text-blue-600 dark:text-blue-400 hover:text-blue-700 dark:hover:text-blue-300 flex items-center gap-1 cursor-pointer whitespace-nowrap shrink-0 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 rounded-md px-1 -mr-1"
            >
              <span>Lihat semua</span>
              <ArrowRight className="w-3.5 h-3.5 transition-transform duration-150 group-hover:translate-x-0.5" />
            </button>
          )}
        </div>

        {latestThree.length === 0 ? (
          <div className="py-7 px-4 rounded-xl bg-white dark:bg-[#151e2e] border border-slate-200 dark:border-slate-800 text-center flex flex-col items-center justify-center gap-1.5">
            <div className="w-9 h-9 rounded-lg bg-slate-100 dark:bg-slate-800/90 text-slate-400 dark:text-slate-500 flex items-center justify-center mb-0.5">
              <Clock className="w-4 h-4" />
            </div>
            <p className="text-[13px] font-semibold text-slate-800 dark:text-slate-200">
              Belum ada riwayat unduhan
            </p>
            <p className="text-[11px] text-slate-500 dark:text-slate-400">
              Tautan yang selesai diunduh akan tampil di sini
            </p>
          </div>
        ) : (
          <div className="bg-white dark:bg-[#151e2e] border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden divide-y divide-slate-100 dark:divide-slate-800/80">
            {latestThree.map((item) => (
              <HistoryItemRow
                key={item.id}
                item={item}
                onPlay={onPlay}
                onDownloadAgain={onDownloadAgain}
                onDelete={onDelete}
                uiMode="new"
                variant="grouped"
              />
            ))}
          </div>
        )}
      </div>
    );
  }

  return (
    <div className="w-full space-y-3">
      {/* Section Header */}
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2">
          <History className="w-5 h-5 text-sky-600 dark:text-cyan-400" />
          <h2 className="text-base font-bold text-slate-900 dark:text-white tracking-tight">
            Riwayat Download
          </h2>
        </div>

        {items.length > 0 && (
          <button
            type="button"
            onClick={onViewAll}
            className="text-xs font-semibold text-sky-600 dark:text-blue-400 hover:text-sky-700 dark:hover:text-cyan-300 flex items-center gap-1 active:scale-95 transition-colors duration-150 cursor-pointer"
          >
            <span>Lihat semua</span>
            <ArrowRight className="w-3.5 h-3.5" />
          </button>
        )}
      </div>

      {/* History Items or Empty State */}
      {latestThree.length === 0 ? (
        <div className="p-6 sm:p-7 rounded-2xl bg-white dark:bg-[#0c1836]/60 border border-slate-200 dark:border-blue-500/15 shadow-xs shadow-slate-900/5 dark:shadow-none text-center flex flex-col items-center justify-center">
          <div className="w-12 h-12 rounded-full bg-sky-100 dark:bg-blue-900/30 border border-sky-200 dark:border-blue-500/20 flex items-center justify-center text-sky-600 dark:text-blue-400 mb-2.5">
            <Clock className="w-6 h-6 stroke-[1.5]" />
          </div>
          <p className="text-sm font-bold text-slate-800 dark:text-slate-200">
            Belum ada riwayat
          </p>
        </div>
      ) : (
        <div className="space-y-2.5">
          {latestThree.map((item) => (
            <HistoryItemRow
              key={item.id}
              item={item}
              onPlay={onPlay}
              onDownloadAgain={onDownloadAgain}
              onDelete={onDelete}
              uiMode="old"
            />
          ))}
        </div>
      )}
    </div>
  );
});

