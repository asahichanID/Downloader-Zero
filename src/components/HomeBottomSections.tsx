import React, { useState, useEffect } from 'react';
import { ChevronDown, Download, Cpu, User, Tag, AlertCircle, Megaphone, RefreshCw } from 'lucide-react';
import type { DzUpdateRecord } from '../types/updates.ts';
import { formatUpdateDateId, subscribePublishedUpdates } from '../services/updatesRepository.ts';

interface HomeBottomSectionsProps {
  onOpenTerms: (tab: 'terms' | 'privacy') => void;
}

export const HomeBottomSections: React.FC<HomeBottomSectionsProps> = React.memo(({ onOpenTerms }) => {
  const [updates, setUpdates] = useState<DzUpdateRecord[]>([]);
  const [isLoading, setIsLoading] = useState<boolean>(true);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [retryCount, setRetryCount] = useState<number>(0);
  const [expandedId, setExpandedId] = useState<string | null>(null);

  useEffect(() => {
    setIsLoading(true);
    setErrorMsg(null);
    const unsubscribe = subscribePublishedUpdates(
      (list) => {
        setUpdates(list);
        setErrorMsg(null);
        setIsLoading(false);
        setExpandedId((prev) => {
          if (prev === '') return '';
          if (prev && list.some((item) => item.id === prev)) return prev;
          const firstWithChanges = list.find((item) => item.changes.length > 0);
          return firstWithChanges ? firstWithChanges.id : null;
        });
      },
      (msg) => {
        setErrorMsg(msg);
        setIsLoading(false);
      }
    );

    return () => {
      unsubscribe();
    };
  }, [retryCount]);

  const toggleItem = (id: string) => {
    setExpandedId((prev) => (prev === id ? '' : id));
  };

  const handleRetry = () => {
    setRetryCount((prev) => prev + 1);
  };

  const latestVersion = updates.find((item) => Boolean(item.version))?.version;

  const infoItems = [
    {
      label: 'Versi aplikasi',
      value: 'v1.2.0',
      icon: Tag,
      tabular: true
    },
    {
      label: 'Media Engine',
      value: 'DZ Engine',
      icon: Cpu,
      tabular: false
    },
    {
      label: 'Pengembang',
      value: 'Shiro Anna',
      icon: User,
      tabular: false
    }
  ];

  return (
    <>
      {/* 1. Pembaruan DZ (Live dari Firestore: status == 'published') */}
      <section aria-labelledby="dz-updates-heading" className="w-full space-y-2.5 dz-animate-enter-fast dz-delay-3">
        <div className="flex items-baseline justify-between gap-3 px-0.5">
          <div className="flex items-baseline gap-1.5 min-w-0">
            <h2
              id="dz-updates-heading"
              className="text-xs font-semibold text-slate-900 dark:text-slate-100 tracking-wide whitespace-nowrap"
            >
              Pembaruan DZ
            </h2>
            <span className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
              · Pengumuman &amp; catatan rilis
            </span>
          </div>
          {latestVersion && (
            <span className="text-[11px] font-medium text-slate-500 dark:text-slate-400 tabular-nums whitespace-nowrap shrink-0">
              {latestVersion}
            </span>
          )}
        </div>

        <div className="bg-white dark:bg-[#151e2e] border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden divide-y divide-slate-100 dark:divide-slate-800/80">
          {isLoading ? (
            <div className="divide-y divide-slate-100 dark:divide-slate-800/80" aria-busy="true" aria-label="Memuat pengumuman">
              {[0, 1].map((idx) => (
                <div key={idx} className="px-3.5 sm:px-4 py-3.5 space-y-2">
                  <div className="h-2.5 w-36 rounded bg-slate-200/80 dark:bg-slate-800" />
                  <div className="h-3.5 w-2/3 rounded bg-slate-200/80 dark:bg-slate-800" />
                  <div className="h-3 w-full rounded bg-slate-100 dark:bg-slate-800/70" />
                </div>
              ))}
            </div>
          ) : errorMsg ? (
            <div className="px-4 py-6 text-center space-y-2.5">
              <div className="w-8 h-8 rounded-lg bg-amber-50 dark:bg-amber-950/40 text-amber-600 dark:text-amber-400 flex items-center justify-center mx-auto">
                <AlertCircle className="w-4 h-4" />
              </div>
              <div className="space-y-1 max-w-sm mx-auto">
                <p className="text-xs font-semibold text-slate-800 dark:text-slate-200">
                  Belum dapat memuat pembaruan
                </p>
                <p className="text-[11px] text-slate-500 dark:text-slate-400 leading-relaxed">
                  {errorMsg}
                </p>
              </div>
              <button
                type="button"
                onClick={handleRetry}
                className="h-8 px-3 rounded-lg bg-slate-100 hover:bg-slate-200 dark:bg-slate-800 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 text-[11px] font-semibold inline-flex items-center gap-1.5 cursor-pointer transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500"
              >
                <RefreshCw className="w-3 h-3" />
                <span>Coba lagi</span>
              </button>
            </div>
          ) : updates.length === 0 ? (
            <div className="px-4 py-7 text-center space-y-1.5">
              <div className="w-8 h-8 rounded-lg bg-slate-100 dark:bg-slate-800/90 text-slate-400 dark:text-slate-500 flex items-center justify-center mx-auto">
                <Megaphone className="w-4 h-4" />
              </div>
              <p className="text-xs font-semibold text-slate-800 dark:text-slate-200">
                Belum ada pengumuman terbaru
              </p>
              <p className="text-[11px] text-slate-500 dark:text-slate-400">
                Informasi rilis dan pembaruan resmi akan tampil di sini saat dipublikasikan.
              </p>
            </div>
          ) : (
            updates.map((entry, idx) => {
              const hasChanges = entry.changes.length > 0;
              const isOpen = hasChanges && expandedId === entry.id;
              const isLatest = idx === 0;

              const headerContent = (
                <div className="min-w-0 flex-1 space-y-1">
                  <div className="flex items-center gap-1.5 text-[11px] text-slate-500 dark:text-slate-400 flex-wrap leading-none">
                    {entry.version && (
                      <>
                        <span
                          className={`font-semibold tabular-nums ${
                            isLatest ? 'text-blue-600 dark:text-blue-400' : 'text-slate-700 dark:text-slate-300'
                          }`}
                        >
                          {entry.version}
                        </span>
                        <span className="text-slate-300 dark:text-slate-600" aria-hidden="true">·</span>
                      </>
                    )}
                    <span className="tabular-nums">{formatUpdateDateId(entry.date)}</span>
                    <span className="text-slate-300 dark:text-slate-600" aria-hidden="true">·</span>
                    <span className={isLatest && !entry.version ? 'font-semibold text-blue-600 dark:text-blue-400' : ''}>
                      {entry.category}
                    </span>
                  </div>

                  <h3 className="text-[13px] font-semibold text-slate-900 dark:text-slate-100 leading-snug">
                    {entry.title}
                  </h3>

                  <p className="text-xs text-slate-500 dark:text-slate-400 leading-relaxed">
                    {entry.description}
                  </p>
                </div>
              );

              return (
                <div key={entry.id}>
                  {hasChanges ? (
                    <>
                      <button
                        type="button"
                        onClick={() => toggleItem(entry.id)}
                        aria-expanded={isOpen}
                        className="w-full px-3.5 sm:px-4 py-3 text-left flex items-start justify-between gap-3 hover:bg-slate-50 dark:hover:bg-slate-800/40 active:bg-slate-100/80 dark:active:bg-slate-800/60 transition-colors duration-150 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-blue-500"
                      >
                        {headerContent}
                        <span className="mt-1 w-7 h-7 rounded-lg flex items-center justify-center text-slate-400 dark:text-slate-500 shrink-0">
                          <ChevronDown
                            className={`w-4 h-4 transition-transform duration-200 ease-out ${
                              isOpen ? 'rotate-180 text-blue-600 dark:text-blue-400' : ''
                            }`}
                          />
                        </span>
                      </button>

                      <div className={`dz-curtain-wrapper ${isOpen ? 'dz-curtain-open' : ''}`}>
                        <div className="dz-curtain-inner">
                          <div className="px-3.5 sm:px-4 pb-3.5 pt-0.5 bg-slate-50/70 dark:bg-slate-900/35 border-t border-slate-100/80 dark:border-slate-800/60">
                            <ul className="space-y-1.5 pt-2.5 text-xs text-slate-600 dark:text-slate-300 leading-relaxed">
                              {entry.changes.map((note, noteIdx) => (
                                <li key={`${entry.id}-c-${noteIdx}`} className="flex items-start gap-2">
                                  <span
                                    className="mt-1.5 w-1 h-1 rounded-full bg-blue-600/80 dark:bg-blue-400/80 shrink-0"
                                    aria-hidden="true"
                                  />
                                  <span>{note}</span>
                                </li>
                              ))}
                            </ul>
                          </div>
                        </div>
                      </div>
                    </>
                  ) : (
                    <div className="w-full px-3.5 sm:px-4 py-3 flex items-start justify-between gap-3">
                      {headerContent}
                    </div>
                  )}
                </div>
              );
            })
          )}
        </div>
      </section>

      {/* 2. Informasi DownloaderZero */}
      <section aria-labelledby="dz-info-heading" className="w-full space-y-2.5">
        <div className="px-0.5">
          <h2
            id="dz-info-heading"
            className="text-xs font-semibold text-slate-900 dark:text-slate-100 tracking-wide"
          >
            Informasi DownloaderZero
          </h2>
        </div>

        <dl className="bg-white dark:bg-[#151e2e] border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden grid grid-cols-1 sm:grid-cols-3 divide-y sm:divide-y-0 sm:divide-x divide-slate-100 dark:divide-slate-800/80">
          {infoItems.map((item) => {
            const Icon = item.icon;
            return (
              <div
                key={item.label}
                className="px-3.5 sm:px-4 py-3 flex items-center gap-3"
              >
                <div className="w-8 h-8 rounded-lg bg-slate-100 dark:bg-slate-800/90 text-slate-600 dark:text-slate-300 flex items-center justify-center shrink-0">
                  <Icon className="w-4 h-4" />
                </div>
                <div className="min-w-0">
                  <dt className="text-[11px] text-slate-500 dark:text-slate-400 leading-tight">
                    {item.label}
                  </dt>
                  <dd
                    className={`text-[13px] font-semibold text-slate-900 dark:text-slate-100 mt-0.5 truncate leading-tight ${
                      item.tabular ? 'tabular-nums' : ''
                    }`}
                  >
                    {item.value}
                  </dd>
                </div>
              </div>
            );
          })}
        </dl>
      </section>

      {/* 3. Footer */}
      <footer className="w-full pt-5 pb-2 border-t border-slate-200/90 dark:border-slate-800 text-center space-y-2">
        <div className="inline-flex items-center justify-center gap-2">
          <span className="w-6 h-6 rounded-md bg-blue-600 text-white flex items-center justify-center shrink-0">
            <Download className="w-3.5 h-3.5 stroke-[2.5]" />
          </span>
          <span className="text-sm font-extrabold tracking-tight text-slate-900 dark:text-slate-100">
            Downloader<span className="text-blue-600 dark:text-blue-400">Zero</span>
          </span>
        </div>

        <p className="text-xs text-slate-500 dark:text-slate-400 max-w-sm mx-auto leading-relaxed">
          Unduh video, musik, &amp; foto dengan cepat dan ringan.
        </p>

        <div className="flex items-center justify-center gap-2 text-[11px] text-slate-500 dark:text-slate-400 pt-0.5">
          <button
            type="button"
            onClick={() => onOpenTerms('terms')}
            className="hover:text-blue-600 dark:hover:text-blue-400 transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 rounded-sm px-0.5"
          >
            Ketentuan Layanan
          </button>
          <span className="text-slate-300 dark:text-slate-600" aria-hidden="true">·</span>
          <button
            type="button"
            onClick={() => onOpenTerms('privacy')}
            className="hover:text-blue-600 dark:hover:text-blue-400 transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 rounded-sm px-0.5"
          >
            Kebijakan Privasi
          </button>
        </div>

        <p className="text-[11px] text-slate-400 dark:text-slate-500 pt-0.5">
          © 2026 DownloaderZero · Shiro Anna
        </p>
      </footer>
    </>
  );
});
