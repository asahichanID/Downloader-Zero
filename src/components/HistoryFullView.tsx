import React, { useState, useMemo } from 'react';
import { History, Search, Trash2, Clock, ArrowLeft } from 'lucide-react';
import type { HistoryItem, UiMode } from '../types/index.ts';
import { HistoryItemRow } from './HistoryItemRow.tsx';

interface HistoryFullViewProps {
  items: HistoryItem[];
  onBackToHome: () => void;
  onPlay: (item: HistoryItem) => void;
  onDownloadAgain: (item: HistoryItem) => void;
  onDelete: (id: string) => void;
  onClearAll: () => void;
  uiMode?: UiMode;
}

export const HistoryFullView: React.FC<HistoryFullViewProps> = React.memo(({
  items,
  onBackToHome,
  onPlay,
  onDownloadAgain,
  onDelete,
  onClearAll,
  uiMode = 'new'
}) => {
  const isNew = uiMode === 'new';
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [selectedFilter, setSelectedFilter] = useState<string>('all');
  const [showClearConfirm, setShowClearConfirm] = useState<boolean>(false);

  // Filter items by search query and platform filter
  const filteredItems = useMemo(() => {
    const q = searchQuery.toLowerCase();
    return items.filter((item) => {
      const matchesSearch = !q || item.title.toLowerCase().includes(q) ||
        item.author.toLowerCase().includes(q);
      const matchesFilter = selectedFilter === 'all' || item.platform === selectedFilter;
      return matchesSearch && matchesFilter;
    });
  }, [items, searchQuery, selectedFilter]);

  const platforms = [
    { id: 'all', label: 'Semua' },
    { id: 'youtube', label: 'YouTube' },
    { id: 'tiktok', label: 'TikTok' },
    { id: 'twitter', label: 'Twitter (X)' },
    { id: 'spotify', label: 'Spotify' },
    { id: 'instagram', label: 'Instagram' },
    { id: 'facebook', label: 'Facebook' },
    { id: 'pinterest', label: 'Pinterest' },
    { id: 'terabox', label: 'TeraBox' },
  ];

  return (
    <div className="w-full space-y-4 pb-24 pt-2">
      {/* View Header */}
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2.5">
          <button
            type="button"
            onClick={onBackToHome}
            className={`w-9 h-9 rounded-full flex items-center justify-center border active:scale-90 transition-transform duration-150 cursor-pointer ${
              isNew
                ? 'bg-white dark:bg-[#1f2937] hover:bg-slate-100 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 border-slate-200 dark:border-slate-700'
                : 'w-8 h-8 bg-white dark:bg-slate-900/80 hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-300 hover:text-slate-950 dark:hover:text-white border-slate-200 dark:border-white/10'
            }`}
            aria-label="Kembali ke Beranda"
          >
            <ArrowLeft className="w-4 h-4" />
          </button>
          <div className="flex items-center gap-2">
            <History className={`w-5 h-5 ${isNew ? 'text-blue-600 dark:text-blue-400' : 'text-sky-600 dark:text-cyan-400'}`} />
            <h1 className="text-lg font-bold text-slate-900 dark:text-white">Semua Riwayat Unduhan</h1>
          </div>
        </div>

        {items.length > 0 && (
          <button
            type="button"
            onClick={() => setShowClearConfirm(true)}
            className="text-xs font-semibold text-red-600 dark:text-red-400 hover:text-red-700 dark:hover:text-red-300 flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-800/40 active:scale-95 transition-colors duration-150 cursor-pointer"
          >
            <Trash2 className="w-3.5 h-3.5" />
            <span>Hapus Semua</span>
          </button>
        )}
      </div>

      {/* Search Input */}
      {items.length > 0 && (
        <div className="relative w-full">
          <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Cari judul atau platform..."
            className={
              isNew
                ? 'w-full h-11 pl-10 pr-4 bg-white dark:bg-[#1f2937] border border-slate-300 dark:border-slate-600 rounded-xl text-xs sm:text-sm text-slate-900 dark:text-white placeholder-slate-400 focus:outline-none focus:border-blue-600 dark:focus:border-blue-500 focus:ring-2 focus:ring-blue-600/15'
                : 'w-full h-11 pl-10 pr-4 bg-white dark:bg-[#0a183d]/90 border border-slate-300 dark:border-blue-500/25 rounded-2xl text-xs sm:text-sm text-slate-900 dark:text-white placeholder-slate-400 focus:outline-none focus:border-sky-500 dark:focus:border-cyan-400 focus:ring-1 focus:ring-sky-500/30 dark:focus:ring-cyan-400/40'
            }
          />
        </div>
      )}

      {/* Platform Filter Buttons */}
      {items.length > 0 && (
        <div className="flex items-center gap-1.5 overflow-x-auto pb-1 no-scrollbar">
          {platforms.map((p) => (
            <button
              key={p.id}
              type="button"
              onClick={() => setSelectedFilter(p.id)}
              className={`py-1.5 px-3 text-xs font-semibold whitespace-nowrap transition-colors duration-150 cursor-pointer ${
                isNew ? 'rounded-lg' : 'rounded-full'
              } ${
                selectedFilter === p.id
                  ? 'bg-blue-600 text-white shadow-sm'
                  : isNew
                    ? 'bg-white dark:bg-[#1f2937] border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
                    : 'bg-white dark:bg-[#0c1836] border border-slate-200 dark:border-blue-500/20 text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
              }`}
            >
              {p.label}
            </button>
          ))}
        </div>
      )}

      {/* History Items List */}
      {filteredItems.length === 0 ? (
        <div className={`p-8 rounded-2xl text-center flex flex-col items-center justify-center ${
          isNew
            ? 'bg-white dark:bg-[#1f2937] border border-slate-200 dark:border-slate-700'
            : 'bg-white dark:bg-[#0c1836]/60 border border-slate-200 dark:border-blue-500/15 shadow-xs shadow-slate-900/5 dark:shadow-none'
        }`}>
          <Clock className="w-8 h-8 text-slate-400 dark:text-slate-500 mb-2" />
          <p className="text-sm font-bold text-slate-800 dark:text-slate-300">
            {searchQuery ? 'Tidak ada hasil pencarian' : 'Belum ada riwayat'}
          </p>
          {searchQuery && (
            <p className="text-xs text-slate-500 mt-1 max-w-xs">
              Coba gunakan kata kunci pencarian yang lain.
            </p>
          )}
        </div>
      ) : (
        <div className="space-y-2.5">
          {filteredItems.map((item) => (
            <HistoryItemRow
              key={item.id}
              item={item}
              onPlay={onPlay}
              onDownloadAgain={onDownloadAgain}
              onDelete={onDelete}
              uiMode={uiMode}
            />
          ))}
        </div>
      )}

      {/* Confirmation Dialog for Clear All */}
      {showClearConfirm && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/75"
          onClick={() => setShowClearConfirm(false)}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className={`w-full max-w-sm rounded-2xl sm:rounded-3xl p-5 shadow-2xl text-slate-900 dark:text-white text-center space-y-3 dz-animate-scale ${
              isNew
                ? 'bg-white dark:bg-[#1f2937] border border-slate-200 dark:border-slate-700'
                : 'bg-white dark:bg-[#081530] border border-red-300 dark:border-red-500/40'
            }`}
          >
            <div className="w-12 h-12 rounded-full bg-red-100 dark:bg-red-950/80 border border-red-200 dark:border-red-500/30 text-red-600 dark:text-red-400 flex items-center justify-center mx-auto">
              <Trash2 className="w-6 h-6" />
            </div>
            <h3 className="text-base font-bold text-slate-900 dark:text-white">Hapus Semua Riwayat?</h3>
            <p className="text-xs text-slate-600 dark:text-slate-300">
              Semua daftar unduhan di perangkat ini akan dibersihkan secara permanen.
            </p>
            <div className="flex items-center gap-2 pt-2">
              <button
                type="button"
                onClick={() => setShowClearConfirm(false)}
                className="flex-1 py-2.5 rounded-xl bg-slate-200 hover:bg-slate-300 dark:bg-slate-800 dark:hover:bg-slate-700 text-slate-800 dark:text-slate-200 text-xs font-semibold cursor-pointer"
              >
                Batal
              </button>
              <button
                type="button"
                onClick={() => {
                  onClearAll();
                  setShowClearConfirm(false);
                }}
                className="flex-1 py-2.5 rounded-xl bg-red-600 hover:bg-red-500 text-white text-xs font-bold cursor-pointer"
              >
                Ya, Hapus Semua
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
});

