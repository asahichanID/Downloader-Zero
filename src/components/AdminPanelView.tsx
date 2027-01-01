import React, { useState, useEffect, useMemo } from 'react';
import {
  ArrowLeft,
  ShieldCheck,
  Eye,
  Activity,
  CheckCircle2,
  XCircle,
  Globe,
  Link2,
  SlidersHorizontal,
  UserCheck,
  Clock,
  ExternalLink,
  Trash2,
  AlertTriangle,
  Loader2,
  ShieldAlert,
  LogIn,
  Megaphone,
  Copy,
  Check,
  X
} from 'lucide-react';
import { AdminUpdatesManager } from './AdminUpdatesManager.tsx';
import {
  TARGET_WEB_DOMAIN,
  hasAdminAccess,
  isFirebaseSdkConfigured,
  subscribeSiteViews,
  subscribeStatsTotal,
  subscribeDownloadActivities,
  deleteDownloadActivity,
  deleteAllDownloadActivities,
  subscribeAdminAuthUser,
  signInAdminWithGoogle,
  type DownloadActivityRecord,
  type StatsTotalRecord
} from '../services/firebase.ts';

interface AdminPanelViewProps {
  isAdmin?: boolean;
  onBackToSettings: () => void;
}

type ActivityFilter = 'all' | 'berhasil' | 'gagal';

type AdminSection = 'activity' | 'updates';

type DeleteConfirmState =
  | { mode: 'single'; item: DownloadActivityRecord }
  | { mode: 'all' }
  | null;

function formatPlatformName(platform: string): string {
  const p = (platform || '').toLowerCase().trim();
  switch (p) {
    case 'youtube':
      return 'YouTube';
    case 'tiktok':
      return 'TikTok';
    case 'twitter':
      return 'Twitter (X)';
    case 'facebook':
      return 'Facebook';
    case 'instagram':
      return 'Instagram';
    case 'pinterest':
      return 'Pinterest';
    case 'spotify':
      return 'Spotify';
    case 'terabox':
      return 'TeraBox';
    default:
      return p ? p.charAt(0).toUpperCase() + p.slice(1) : 'Lainnya';
  }
}

function formatVisitorTag(visitorId: string): string {
  const cleaned = (visitorId || '').replace(/^fp_/, '').toUpperCase();
  return cleaned ? `Pengunjung #${cleaned.slice(0, 6)}` : 'Pengunjung';
}

function formatActivityTime(ms: number): string {
  if (!ms || isNaN(ms)) return 'Baru saja';
  try {
    return new Intl.DateTimeFormat('id-ID', {
      day: '2-digit',
      month: 'short',
      hour: '2-digit',
      minute: '2-digit'
    }).format(new Date(ms));
  } catch {
    return 'Baru saja';
  }
}

/**
 * Dedicated Administrator Panel View (ADMIN ONLY).
 * - Displays persistent statistics from `stats/total` (`totalSuccess`, `totalFailed`, `totalViews`)
 *   and read-only Web Viewing counter (never deletable).
 * - Queries up to 50 latest logs using `orderBy('timestamp', 'desc').limit(50)`.
 * - Supports deleting individual logs or all download logs with mandatory "Yakin mau hapus?" confirmation
 *   without ever modifying or deleting `stats/total` or `totalViews`.
 */
export const AdminPanelView: React.FC<AdminPanelViewProps> = React.memo(({
  isAdmin = false,
  onBackToSettings
}) => {
  const isAuthorizedAdmin = Boolean(isAdmin && hasAdminAccess());

  const [adminSection, setAdminSection] = useState<AdminSection>('activity');

  const [siteViews, setSiteViews] = useState<number | null>(null);
  const [viewsError, setViewsError] = useState<string | null>(null);

  const [statsTotal, setStatsTotal] = useState<StatsTotalRecord | null>(null);
  const [statsError, setStatsError] = useState<string | null>(null);

  const [activities, setActivities] = useState<DownloadActivityRecord[]>([]);
  const [selectedActivityDetail, setSelectedActivityDetail] = useState<DownloadActivityRecord | null>(null);
  const [copiedDetail, setCopiedDetail] = useState(false);
  const [activitiesLoading, setActivitiesLoading] = useState<boolean>(true);
  const [activitiesError, setActivitiesError] = useState<string | null>(null);
  const [filter, setFilter] = useState<ActivityFilter>('all');

  const [deleteConfirm, setDeleteConfirm] = useState<DeleteConfirmState>(null);
  const [isDeleting, setIsDeleting] = useState<boolean>(false);
  const [deletingItemId, setDeletingItemId] = useState<string | null>(null);
  const [actionFeedback, setActionFeedback] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  const [authUserEmail, setAuthUserEmail] = useState<string | null>(null);
  const [isSigningIn, setIsSigningIn] = useState<boolean>(false);

  useEffect(() => {
    if (!isAuthorizedAdmin) return;
    const unsubAuth = subscribeAdminAuthUser((user) => {
      setAuthUserEmail(user?.email || null);
    });
    return () => unsubAuth();
  }, [isAuthorizedAdmin]);

  useEffect(() => {
    if (!isAuthorizedAdmin) return;

    const unsubViews = subscribeSiteViews(
      (count) => {
        setSiteViews(count);
        setViewsError(null);
      },
      (errMsg) => {
        setViewsError(errMsg);
      }
    );

    const unsubStatsTotal = subscribeStatsTotal(
      (stats) => {
        setStatsTotal(stats);
        setStatsError(null);
      },
      (errMsg) => {
        setStatsError(errMsg);
      }
    );

    const unsubActivities = subscribeDownloadActivities(
      (items) => {
        setActivities(items);
        setActivitiesLoading(false);
        setActivitiesError(null);
      },
      (errMsg) => {
        setActivitiesLoading(false);
        setActivitiesError(errMsg);
      },
      50
    );

    return () => {
      unsubViews();
      unsubStatsTotal();
      unsubActivities();
    };
  }, [isAuthorizedAdmin, authUserEmail]);

  useEffect(() => {
    if (!deleteConfirm) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !isDeleting) {
        setDeleteConfirm(null);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [deleteConfirm, isDeleting]);

  const persistentStats = useMemo(() => {
    const totalSuccess = statsTotal?.totalSuccess ?? 0;
    const totalFailed = statsTotal?.totalFailed ?? 0;
    const totalViews =
      statsTotal?.exists
        ? Math.max(statsTotal.totalViews, siteViews ?? 0)
        : (siteViews ?? statsTotal?.totalViews ?? null);
    const totalDownloads = totalSuccess + totalFailed;
    return { totalSuccess, totalFailed, totalViews, totalDownloads };
  }, [statsTotal, siteViews]);

  const filteredActivities = useMemo(() => {
    if (filter === 'all') return activities;
    return activities.filter((item) => item.status === filter);
  }, [activities, filter]);

  const handleConfirmDelete = async () => {
    if (!isAuthorizedAdmin || !deleteConfirm || isDeleting) return;

    setIsDeleting(true);
    setActionFeedback(null);

    try {
      if (deleteConfirm.mode === 'single') {
        const targetId = deleteConfirm.item.id;
        setDeletingItemId(targetId);
        await deleteDownloadActivity(targetId);
        setActivities((prev) => prev.filter((item) => item.id !== targetId));
        setActionFeedback({
          type: 'success',
          text: '1 log unduhan berhasil dihapus. Statistik permanen tetap terjaga.'
        });
      } else {
        const deletedCount = await deleteAllDownloadActivities();
        setActivities([]);
        setActionFeedback({
          type: 'success',
          text:
            deletedCount > 0
              ? `${deletedCount} log unduhan berhasil dihapus. Statistik dan Total Views tetap terjaga.`
              : 'Seluruh log unduhan sudah bersih. Statistik tetap terjaga.'
        });
      }
      setDeleteConfirm(null);
    } catch (err: any) {
      setActionFeedback({
        type: 'error',
        text: err?.message || 'Gagal menghapus log dari Firestore.'
      });
    } finally {
      setIsDeleting(false);
      setDeletingItemId(null);
    }
  };

  const handleGoogleAdminLogin = async () => {
    if (isSigningIn) return;
    setIsSigningIn(true);
    setActionFeedback(null);
    try {
      await signInAdminWithGoogle();
    } catch (err: any) {
      setActionFeedback({
        type: 'error',
        text: err?.message || 'Gagal login Google Admin.'
      });
    } finally {
      setIsSigningIn(false);
    }
  };

  if (!isAuthorizedAdmin) {
    return (
      <div className="w-full space-y-4 pb-24 pt-2">
        <div className="flex items-center gap-3">
          <button
            type="button"
            onClick={onBackToSettings}
            className="w-9 h-9 rounded-full bg-white dark:bg-slate-900/90 hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-300 flex items-center justify-center border border-slate-200 dark:border-white/10 active:scale-95 transition-transform cursor-pointer shrink-0"
            aria-label="Kembali ke Pengaturan"
          >
            <ArrowLeft className="w-4 h-4" />
          </button>
          <h1 className="text-lg font-bold text-slate-900 dark:text-white">
            Akses Terbatas
          </h1>
        </div>

        <div className="dz-card rounded-2xl p-6 text-center space-y-3">
          <div className="w-12 h-12 rounded-2xl bg-red-100 dark:bg-red-500/15 border border-red-200 dark:border-red-500/30 flex items-center justify-center text-red-600 dark:text-red-400 mx-auto">
            <ShieldAlert className="w-6 h-6" />
          </div>
          <h2 className="font-bold text-base text-slate-900 dark:text-white">
            Halaman Khusus Administrator
          </h2>
          <p className="text-xs text-slate-500 dark:text-slate-400 max-w-sm mx-auto">
            Anda tidak memiliki izin admin untuk mengakses aktivitas maupun menghapus log Firestore.
          </p>
        </div>
      </div>
    );
  }

  const hasPermissionWarning = Boolean(
    (statsError && /permission|403/i.test(statsError)) ||
    (activitiesError && /permission|403/i.test(activitiesError)) ||
    (actionFeedback?.type === 'error' && /permission|403/i.test(actionFeedback.text))
  );

  return (
    <div className="w-full space-y-4 pb-24 pt-2">
      {/* Header */}
      <div className="flex items-center justify-between gap-3 flex-wrap">
        <div className="flex items-center gap-3">
          <button
            type="button"
            onClick={onBackToSettings}
            className="w-9 h-9 rounded-full bg-white dark:bg-slate-900/90 hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-300 hover:text-slate-950 dark:hover:text-white flex items-center justify-center border border-slate-200 dark:border-white/10 active:scale-95 transition-transform cursor-pointer shrink-0"
            aria-label="Kembali ke Pengaturan"
          >
            <ArrowLeft className="w-4 h-4" />
          </button>
          <div>
            <h1 className="text-lg font-bold text-slate-900 dark:text-white flex items-center gap-2 leading-tight">
              <ShieldCheck className="w-4 h-4 text-sky-600 dark:text-cyan-400" />
              <span>Administrasi</span>
            </h1>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Area khusus administrator · Statistik permanen &amp; aktivitas
            </p>
          </div>
        </div>

        {isFirebaseSdkConfigured && (
          authUserEmail ? (
            <span className="text-[11px] font-mono px-2.5 py-1 rounded-full bg-emerald-100 dark:bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-500/30 truncate max-w-[220px]">
              {authUserEmail}
            </span>
          ) : (
            <button
              type="button"
              onClick={handleGoogleAdminLogin}
              disabled={isSigningIn}
              className="px-3 py-1.5 rounded-xl bg-sky-600 hover:bg-sky-700 text-white text-xs font-bold flex items-center gap-1.5 cursor-pointer active:scale-95 transition-transform disabled:opacity-60"
            >
              {isSigningIn ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <LogIn className="w-3.5 h-3.5" />}
              <span>Verifikasi Google Admin</span>
            </button>
          )
        )}
      </div>

      {/* Admin Section Switcher */}
      <div
        className="grid grid-cols-2 gap-1 p-1 rounded-xl bg-slate-100 dark:bg-slate-800/80 border border-slate-200 dark:border-slate-700/70"
        role="tablist"
        aria-label="Bagian panel administrator"
      >
        <button
          type="button"
          role="tab"
          aria-selected={adminSection === 'activity'}
          onClick={() => setAdminSection('activity')}
          className={`h-9 px-3 rounded-lg text-xs font-semibold flex items-center justify-center gap-1.5 whitespace-nowrap cursor-pointer transition-colors ${
            adminSection === 'activity'
              ? 'bg-white dark:bg-slate-900 text-blue-600 dark:text-blue-400 shadow-xs'
              : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
          }`}
        >
          <Activity className="w-3.5 h-3.5 shrink-0" />
          <span className="truncate">Aktivitas &amp; Statistik</span>
        </button>

        <button
          type="button"
          role="tab"
          aria-selected={adminSection === 'updates'}
          onClick={() => setAdminSection('updates')}
          className={`h-9 px-3 rounded-lg text-xs font-semibold flex items-center justify-center gap-1.5 whitespace-nowrap cursor-pointer transition-colors ${
            adminSection === 'updates'
              ? 'bg-white dark:bg-slate-900 text-blue-600 dark:text-blue-400 shadow-xs'
              : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
          }`}
        >
          <Megaphone className="w-3.5 h-3.5 shrink-0" />
          <span className="truncate">Manajemen Pembaruan</span>
        </button>
      </div>

      {adminSection === 'updates' ? (
        <AdminUpdatesManager
          authUserEmail={authUserEmail}
          isSigningIn={isSigningIn}
          onRequestAdminSignIn={handleGoogleAdminLogin}
        />
      ) : (
        <>
      {/* 1. Viewing Module (Strictly Non-Clickable / Read-Only, NO Delete Button) */}
      <div
        aria-label="Viewing Kunjungan Web"
        className="dz-card rounded-2xl p-4 flex items-center justify-between gap-3 select-none"
      >
        <div className="flex items-center gap-3 min-w-0">
          <div className="w-10 h-10 rounded-xl bg-sky-100 dark:bg-cyan-500/15 border border-sky-200 dark:border-cyan-400/30 flex items-center justify-center text-sky-600 dark:text-cyan-400 shrink-0">
            <Eye className="w-5 h-5" />
          </div>
          <div className="min-w-0 space-y-0.5">
            <h2 className="font-bold text-sm sm:text-base text-slate-900 dark:text-white leading-tight">
              Viewing
            </h2>
            <p className="text-[11px] sm:text-xs text-slate-500 dark:text-slate-400 flex items-center gap-1.5 truncate">
              <Globe className="w-3 h-3 text-sky-500 dark:text-cyan-400 shrink-0" />
              <span className="truncate font-mono">{TARGET_WEB_DOMAIN}</span>
            </p>
          </div>
        </div>

        <div className="text-right shrink-0 pl-2">
          <div className="text-xl sm:text-2xl font-extrabold font-mono tabular-nums text-sky-600 dark:text-cyan-400 leading-none">
            {persistentStats.totalViews === null
              ? '...'
              : persistentStats.totalViews.toLocaleString('id-ID')}
          </div>
          <span className="text-[10px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400 block mt-1">
            Total Views
          </span>
        </div>
      </div>

      {/* 1b. Persistent Statistics Cards (from Firestore stats/total) */}
      <div
        aria-label="Statistik Permanen Firestore stats/total"
        className="grid grid-cols-3 gap-2 sm:gap-3"
      >
        <div className="dz-card rounded-2xl p-3 sm:p-4 space-y-1">
          <div className="flex items-center gap-1.5 text-[11px] font-bold text-emerald-700 dark:text-emerald-300">
            <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
            <span className="truncate">Berhasil</span>
          </div>
          <div className="text-lg sm:text-2xl font-extrabold font-mono tabular-nums text-slate-900 dark:text-white">
            {statsTotal === null && !statsError
              ? '...'
              : persistentStats.totalSuccess.toLocaleString('id-ID')}
          </div>
          <p className="text-[10px] text-slate-500 dark:text-slate-400 truncate">
            totalSuccess
          </p>
        </div>

        <div className="dz-card rounded-2xl p-3 sm:p-4 space-y-1">
          <div className="flex items-center gap-1.5 text-[11px] font-bold text-red-600 dark:text-red-400">
            <XCircle className="w-3.5 h-3.5 shrink-0" />
            <span className="truncate">Gagal</span>
          </div>
          <div className="text-lg sm:text-2xl font-extrabold font-mono tabular-nums text-slate-900 dark:text-white">
            {statsTotal === null && !statsError
              ? '...'
              : persistentStats.totalFailed.toLocaleString('id-ID')}
          </div>
          <p className="text-[10px] text-slate-500 dark:text-slate-400 truncate">
            totalFailed
          </p>
        </div>

        <div className="dz-card rounded-2xl p-3 sm:p-4 space-y-1">
          <div className="flex items-center gap-1.5 text-[11px] font-bold text-sky-600 dark:text-cyan-400">
            <Eye className="w-3.5 h-3.5 shrink-0" />
            <span className="truncate">Views</span>
          </div>
          <div className="text-lg sm:text-2xl font-extrabold font-mono tabular-nums text-slate-900 dark:text-white">
            {persistentStats.totalViews === null
              ? '...'
              : persistentStats.totalViews.toLocaleString('id-ID')}
          </div>
          <p className="text-[10px] text-slate-500 dark:text-slate-400 truncate">
            totalViews
          </p>
        </div>
      </div>

      {(viewsError || statsError) && (
        <div className="px-3.5 py-2.5 rounded-xl bg-amber-50 dark:bg-amber-950/50 border border-amber-200 dark:border-amber-700/50 text-xs text-amber-800 dark:text-amber-200 space-y-1">
          {viewsError && <p>Viewing belum dapat dimuat dari Firebase: {viewsError}</p>}
          {statsError && <p>Statistik stats/total belum dapat dimuat: {statsError}</p>}
          {hasPermissionWarning && isFirebaseSdkConfigured && !authUserEmail && (
            <p className="text-[11px] opacity-90">
              Jika Security Rules mewajibkan akun admin, silakan klik &ldquo;Verifikasi Google Admin&rdquo; di atas atau perbarui Firestore Rules proyek Firebase Anda.
            </p>
          )}
        </div>
      )}

      {actionFeedback && (
        <div
          className={`px-3.5 py-2.5 rounded-xl border text-xs font-medium flex flex-col sm:flex-row sm:items-center justify-between gap-2 ${
            actionFeedback.type === 'success'
              ? 'bg-emerald-50 dark:bg-emerald-950/50 border-emerald-200 dark:border-emerald-700/50 text-emerald-800 dark:text-emerald-200'
              : 'bg-red-50 dark:bg-red-950/50 border-red-200 dark:border-red-700/50 text-red-700 dark:text-red-300'
          }`}
        >
          <span>{actionFeedback.text}</span>
          <div className="flex items-center gap-2 shrink-0">
            {actionFeedback.type === 'error' && /tab baru|popup/i.test(actionFeedback.text) && typeof window !== 'undefined' && (
              <a
                href={window.location.href}
                target="_blank"
                rel="noopener noreferrer"
                className="px-2.5 py-1 rounded-lg bg-red-600 hover:bg-red-700 text-white text-[11px] font-bold inline-flex items-center gap-1"
              >
                <ExternalLink className="w-3 h-3" />
                <span>Buka di Tab Baru</span>
              </a>
            )}
            <button
              type="button"
              onClick={() => setActionFeedback(null)}
              className="text-[11px] font-bold opacity-75 hover:opacity-100 cursor-pointer shrink-0"
            >
              Tutup
            </button>
          </div>
        </div>
      )}

      {/* 2. Aktifitas Unduhan (Max 50 Latest Logs) */}
      <div className="dz-card rounded-2xl overflow-hidden">
        {/* Card Header */}
        <div className="p-4 border-b border-slate-200 dark:border-blue-500/15 space-y-3">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="flex items-center gap-2.5 min-w-0">
              <div className="w-9 h-9 rounded-xl bg-blue-100 dark:bg-blue-600/20 border border-blue-200 dark:border-blue-400/30 flex items-center justify-center text-blue-600 dark:text-cyan-400 shrink-0">
                <Activity className="w-4 h-4" />
              </div>
              <div className="min-w-0">
                <div className="flex items-center gap-2 flex-wrap">
                  <h2 className="font-bold text-sm sm:text-base text-slate-900 dark:text-white leading-tight">
                    Aktifitas Unduhan
                  </h2>
                  <span className="text-[11px] font-mono font-bold tabular-nums px-2 py-0.5 rounded-full bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 border border-slate-200 dark:border-slate-700 shrink-0">
                    {activities.length} / 50 Log Terbaru
                  </span>
                </div>
                <p className="text-[11px] text-slate-500 dark:text-slate-400 truncate mt-0.5">
                  Menampilkan maksimal 50 log terbaru · Statistik di atas tetap permanen
                </p>
              </div>
            </div>

            {/* Delete All Download Logs Button */}
            <button
              type="button"
              onClick={() => setDeleteConfirm({ mode: 'all' })}
              disabled={isDeleting || activitiesLoading || activities.length === 0}
              className="w-full sm:w-auto px-3.5 py-2 rounded-xl bg-red-600 hover:bg-red-700 disabled:bg-red-600/40 text-white font-bold text-xs flex items-center justify-center gap-1.5 cursor-pointer disabled:cursor-not-allowed active:scale-95 transition-all shrink-0 shadow-xs"
            >
              <Trash2 className="w-3.5 h-3.5 shrink-0" />
              <span>Hapus Semua Log Download</span>
            </button>
          </div>

          {/* Filter Tabs (Counts from stats/total) */}
          <div className="grid grid-cols-3 gap-1.5 p-1 rounded-xl bg-slate-100 dark:bg-[#050e24] border border-slate-200 dark:border-blue-900/60">
            <button
              type="button"
              onClick={() => setFilter('all')}
              className={`py-1.5 px-2 rounded-lg text-xs font-bold transition-colors cursor-pointer truncate ${
                filter === 'all'
                  ? 'bg-white dark:bg-[#0e2650] text-sky-700 dark:text-cyan-300 shadow-xs'
                  : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
              }`}
            >
              Semua ({persistentStats.totalDownloads.toLocaleString('id-ID')})
            </button>
            <button
              type="button"
              onClick={() => setFilter('berhasil')}
              className={`py-1.5 px-2 rounded-lg text-xs font-bold transition-colors cursor-pointer truncate ${
                filter === 'berhasil'
                  ? 'bg-emerald-600 text-white shadow-xs'
                  : 'text-slate-600 dark:text-slate-400 hover:text-emerald-600 dark:hover:text-emerald-400'
              }`}
            >
              Berhasil ({persistentStats.totalSuccess.toLocaleString('id-ID')})
            </button>
            <button
              type="button"
              onClick={() => setFilter('gagal')}
              className={`py-1.5 px-2 rounded-lg text-xs font-bold transition-colors cursor-pointer truncate ${
                filter === 'gagal'
                  ? 'bg-red-600 text-white shadow-xs'
                  : 'text-slate-600 dark:text-slate-400 hover:text-red-600 dark:hover:text-red-400'
              }`}
            >
              Gagal ({persistentStats.totalFailed.toLocaleString('id-ID')})
            </button>
          </div>
        </div>

        {/* Activity List Body */}
        <div className="divide-y divide-slate-200 dark:divide-blue-500/15 max-h-[520px] overflow-y-auto">
          {activitiesError ? (
            <div className="p-6 text-center text-xs text-amber-700 dark:text-amber-300">
              Gagal memuat aktifitas unduhan: {activitiesError}
            </div>
          ) : activitiesLoading ? (
            <div className="p-8 text-center text-xs text-slate-500 dark:text-slate-400">
              Memuat maksimal 50 log terbaru dari Firebase...
            </div>
          ) : filteredActivities.length === 0 ? (
            <div className="p-8 text-center space-y-2">
              <div className="w-10 h-10 rounded-xl bg-slate-100 dark:bg-slate-800/80 flex items-center justify-center text-slate-400 mx-auto">
                <Activity className="w-5 h-5" />
              </div>
              <p className="text-xs sm:text-sm font-semibold text-slate-700 dark:text-slate-300">
                {activities.length === 0
                  ? 'Belum ada log aktifitas unduhan'
                  : 'Tidak ada log untuk filter ini pada 50 data terbaru'}
              </p>
              <p className="text-[11px] text-slate-500 dark:text-slate-400">
                Aktifitas akan otomatis tercatat setiap kali pengguna menekan tombol download.
              </p>
            </div>
          ) : (
            filteredActivities.map((item) => {
              const isSuccess = item.status === 'berhasil';
              const isRowDeleting = deletingItemId === item.id;
              return (
                <div
                  key={item.id}
                  className="p-3.5 sm:p-4 space-y-2 hover:bg-slate-50/70 dark:hover:bg-white/[0.02] transition-colors"
                >
                  {/* Top Row: Platform + Visitor + Status Badge + Red Trash Icon */}
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2 min-w-0 flex-wrap">
                      <span className="px-2 py-0.5 rounded-md bg-sky-100 dark:bg-cyan-500/15 border border-sky-200 dark:border-cyan-400/30 text-[11px] font-bold text-sky-700 dark:text-cyan-300">
                        {formatPlatformName(item.platform)}
                      </span>
                      <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-slate-600 dark:text-slate-300">
                        <UserCheck className="w-3 h-3 text-slate-400" />
                        <span>{formatVisitorTag(item.visitorId)}</span>
                      </span>
                    </div>

                    <div className="flex items-center gap-1.5 shrink-0">
                      <button
                        type="button"
                        onClick={() => {
                          setCopiedDetail(false);
                          setSelectedActivityDetail(item);
                        }}
                        title={isSuccess ? 'Lihat detail & salin info' : 'Lihat detail error & salin'}
                        aria-label={isSuccess ? 'Lihat detail unduhan berhasil' : 'Lihat detail error unduhan gagal'}
                        className={`inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-bold border cursor-pointer active:scale-95 transition-all ${
                          isSuccess
                            ? 'bg-emerald-100 hover:bg-emerald-200 dark:bg-emerald-500/15 dark:hover:bg-emerald-500/25 text-emerald-700 dark:text-emerald-300 border-emerald-200 dark:border-emerald-500/30'
                            : 'bg-red-100 hover:bg-red-200 dark:bg-red-500/15 dark:hover:bg-red-500/25 text-red-700 dark:text-red-300 border-red-200 dark:border-red-500/30'
                        }`}
                      >
                        {isSuccess ? (
                          <CheckCircle2 className="w-3 h-3" />
                        ) : (
                          <XCircle className="w-3 h-3" />
                        )}
                        <span>{isSuccess ? 'Berhasil' : 'Gagal'}</span>
                      </button>

                      <button
                        type="button"
                        onClick={() => setDeleteConfirm({ mode: 'single', item })}
                        disabled={isDeleting}
                        aria-label={`Hapus log ${formatPlatformName(item.platform)}`}
                        title="Hapus log ini"
                        className="w-7 h-7 sm:w-8 sm:h-8 rounded-lg bg-red-50 hover:bg-red-100 dark:bg-red-950/60 dark:hover:bg-red-900/70 border border-red-200 dark:border-red-700/50 text-red-600 dark:text-red-400 flex items-center justify-center cursor-pointer active:scale-95 transition-all disabled:opacity-50 disabled:cursor-not-allowed"
                      >
                        {isRowDeleting ? (
                          <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        ) : (
                          <Trash2 className="w-3.5 h-3.5" />
                        )}
                      </button>
                    </div>
                  </div>

                  {/* URL Row */}
                  <div className="flex items-center gap-2 text-xs text-slate-700 dark:text-slate-200 bg-slate-100/80 dark:bg-[#050e24] border border-slate-200/80 dark:border-blue-900/50 rounded-xl px-2.5 py-1.5">
                    <Link2 className="w-3.5 h-3.5 text-sky-600 dark:text-cyan-400 shrink-0" />
                    <span className="font-mono text-[11px] truncate flex-1 select-all">
                      {item.url}
                    </span>
                    {item.url.startsWith('http') && (
                      <a
                        href={item.url}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="text-slate-400 hover:text-sky-600 dark:hover:text-cyan-400 shrink-0"
                        title="Buka URL"
                      >
                        <ExternalLink className="w-3.5 h-3.5" />
                      </a>
                    )}
                  </div>

                  {/* Bottom Meta Row: Resolusi + Timestamp */}
                  <div className="flex items-center justify-between gap-2 text-[11px] text-slate-500 dark:text-slate-400">
                    <span className="inline-flex items-center gap-1.5 font-semibold text-slate-700 dark:text-slate-300 min-w-0 truncate">
                      <SlidersHorizontal className="w-3 h-3 text-sky-600 dark:text-cyan-400 shrink-0" />
                      <span className="truncate">Resolusi: {item.resolution}</span>
                    </span>
                    <span className="inline-flex items-center gap-1 tabular-nums shrink-0">
                      <Clock className="w-3 h-3" />
                      <span>{formatActivityTime(item.createdAtMs)}</span>
                    </span>
                  </div>
                </div>
              );
            })
          )}
        </div>
      </div>

      {/* Mandatory Confirmation Modal: "Yakin mau hapus?" */}
      {deleteConfirm && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="dz-delete-confirm-title"
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/60 backdrop-blur-xs"
          onClick={() => {
            if (!isDeleting) setDeleteConfirm(null);
          }}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-sm dz-card rounded-2xl p-5 space-y-4 shadow-2xl border border-red-200 dark:border-red-500/30"
          >
            <div className="flex items-start gap-3">
              <div className="w-10 h-10 rounded-xl bg-red-100 dark:bg-red-500/15 border border-red-200 dark:border-red-500/30 flex items-center justify-center text-red-600 dark:text-red-400 shrink-0">
                <AlertTriangle className="w-5 h-5" />
              </div>
              <div className="min-w-0 space-y-1">
                <h3
                  id="dz-delete-confirm-title"
                  className="text-base font-bold text-slate-900 dark:text-white leading-tight"
                >
                  Yakin mau hapus?
                </h3>
                <p className="text-xs text-slate-600 dark:text-slate-300 leading-relaxed">
                  {deleteConfirm.mode === 'single'
                    ? `Log unduhan ${formatPlatformName(deleteConfirm.item.platform)} (${deleteConfirm.item.resolution}) akan dihapus permanen dari daftar.`
                    : 'Seluruh log unduhan di koleksi Firestore akan dihapus permanen.'}
                </p>
              </div>
            </div>

            {deleteConfirm.mode === 'single' && (
              <div className="px-2.5 py-1.5 rounded-xl bg-slate-100 dark:bg-[#050e24] border border-slate-200 dark:border-blue-900/50 text-[11px] font-mono text-slate-600 dark:text-slate-300 truncate">
                {deleteConfirm.item.url}
              </div>
            )}

            <div className="px-3 py-2 rounded-xl bg-emerald-50/80 dark:bg-emerald-950/30 border border-emerald-200/80 dark:border-emerald-700/40 text-[11px] text-emerald-800 dark:text-emerald-300">
              Statistik permanen (<span className="font-mono font-semibold">stats/total</span> &amp; <span className="font-mono font-semibold">Total Views</span>) tidak akan berkurang atau ikut terhapus.
            </div>

            <div className="grid grid-cols-2 gap-2.5 pt-1">
              <button
                type="button"
                disabled={isDeleting}
                onClick={() => setDeleteConfirm(null)}
                className="h-10 rounded-xl bg-slate-100 hover:bg-slate-200 dark:bg-slate-800 dark:hover:bg-slate-700 border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 font-bold text-xs cursor-pointer disabled:opacity-50 transition-colors"
              >
                Batal
              </button>
              <button
                type="button"
                disabled={isDeleting}
                onClick={handleConfirmDelete}
                className="h-10 rounded-xl bg-red-600 hover:bg-red-700 disabled:bg-red-600/60 text-white font-bold text-xs flex items-center justify-center gap-1.5 cursor-pointer disabled:cursor-not-allowed active:scale-95 transition-all"
              >
                {isDeleting ? (
                  <>
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    <span>Menghapus...</span>
                  </>
                ) : (
                  <>
                    <Trash2 className="w-3.5 h-3.5" />
                    <span>{deleteConfirm.mode === 'all' ? 'Ya, Hapus Semua' : 'Ya, Hapus'}</span>
                  </>
                )}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Activity Detail Modal (click "Berhasil" / "Gagal" badge) */}
      {selectedActivityDetail && (() => {
        const isSuccess = selectedActivityDetail.status === 'berhasil';
        const detailBody =
          selectedActivityDetail.detail?.trim() ||
          (isSuccess
            ? 'Unduhan tercatat berhasil. Tidak ada catatan tambahan pada log ini.'
            : 'Tidak ada detail error tambahan yang tercatat pada log ini.');
        const fullCopyText = [
          `Status: ${isSuccess ? 'Berhasil' : 'Gagal'}`,
          `Platform: ${formatPlatformName(selectedActivityDetail.platform)}`,
          `Resolusi: ${selectedActivityDetail.resolution}`,
          `Waktu: ${formatActivityTime(selectedActivityDetail.createdAtMs)}`,
          `Visitor: ${formatVisitorTag(selectedActivityDetail.visitorId)}`,
          ...(selectedActivityDetail.title ? [`Judul: ${selectedActivityDetail.title}`] : []),
          `URL: ${selectedActivityDetail.url}`,
          `${isSuccess ? 'Detail' : 'Error'}: ${detailBody}`
        ].join('\n');

        const handleCopyDetail = async () => {
          try {
            if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
              await navigator.clipboard.writeText(fullCopyText);
            } else {
              throw new Error('clipboard-unavailable');
            }
          } catch {
            try {
              const ta = document.createElement('textarea');
              ta.value = fullCopyText;
              ta.style.position = 'fixed';
              ta.style.opacity = '0';
              document.body.appendChild(ta);
              ta.focus();
              ta.select();
              document.execCommand('copy');
              ta.remove();
            } catch {}
          }
          setCopiedDetail(true);
          window.setTimeout(() => setCopiedDetail(false), 2000);
        };

        return (
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="dz-activity-detail-title"
            className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/60 backdrop-blur-xs"
            onClick={() => setSelectedActivityDetail(null)}
          >
            <div
              onClick={(e) => e.stopPropagation()}
              className={`w-full max-w-md dz-card rounded-2xl p-5 space-y-4 shadow-2xl border ${
                isSuccess
                  ? 'border-emerald-200 dark:border-emerald-500/30'
                  : 'border-red-200 dark:border-red-500/30'
              }`}
            >
              <div className="flex items-start justify-between gap-3">
                <div className="flex items-center gap-2.5 min-w-0">
                  <div
                    className={`w-10 h-10 rounded-xl border flex items-center justify-center shrink-0 ${
                      isSuccess
                        ? 'bg-emerald-100 dark:bg-emerald-500/15 border-emerald-200 dark:border-emerald-500/30 text-emerald-600 dark:text-emerald-400'
                        : 'bg-red-100 dark:bg-red-500/15 border-red-200 dark:border-red-500/30 text-red-600 dark:text-red-400'
                    }`}
                  >
                    {isSuccess ? <CheckCircle2 className="w-5 h-5" /> : <XCircle className="w-5 h-5" />}
                  </div>
                  <div className="min-w-0">
                    <h3
                      id="dz-activity-detail-title"
                      className="text-base font-bold text-slate-900 dark:text-white leading-tight"
                    >
                      {isSuccess ? 'Detail Unduhan Berhasil' : 'Detail Error Unduhan'}
                    </h3>
                    <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5 truncate">
                      {formatPlatformName(selectedActivityDetail.platform)} · {selectedActivityDetail.resolution} · {formatActivityTime(selectedActivityDetail.createdAtMs)}
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => setSelectedActivityDetail(null)}
                  aria-label="Tutup detail"
                  className="w-8 h-8 rounded-lg bg-slate-100 hover:bg-slate-200 dark:bg-slate-800 dark:hover:bg-slate-700 text-slate-600 dark:text-slate-300 flex items-center justify-center cursor-pointer shrink-0"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              <div className="space-y-2">
                {selectedActivityDetail.title && (
                  <div className="text-xs text-slate-700 dark:text-slate-200 bg-slate-100/80 dark:bg-[#050e24] border border-slate-200/80 dark:border-blue-900/50 rounded-xl px-3 py-2 break-words">
                    <span className="font-bold text-slate-500 dark:text-slate-400 mr-1.5">Judul:</span>
                    <span>{selectedActivityDetail.title}</span>
                  </div>
                )}

                <div className="text-[11px] font-mono text-slate-700 dark:text-slate-200 bg-slate-100/80 dark:bg-[#050e24] border border-slate-200/80 dark:border-blue-900/50 rounded-xl px-3 py-2 break-all select-all">
                  {selectedActivityDetail.url}
                </div>

                <div
                  className={`rounded-xl border px-3 py-2.5 text-xs font-mono leading-relaxed whitespace-pre-wrap break-words select-all max-h-52 overflow-y-auto ${
                    isSuccess
                      ? 'bg-emerald-50/80 dark:bg-emerald-950/30 border-emerald-200 dark:border-emerald-700/40 text-emerald-900 dark:text-emerald-200'
                      : 'bg-red-50/80 dark:bg-red-950/30 border-red-200 dark:border-red-700/40 text-red-900 dark:text-red-200'
                  }`}
                >
                  {detailBody}
                </div>
              </div>

              <div className="grid grid-cols-2 gap-2.5 pt-1">
                <button
                  type="button"
                  onClick={() => setSelectedActivityDetail(null)}
                  className="h-10 rounded-xl bg-slate-100 hover:bg-slate-200 dark:bg-slate-800 dark:hover:bg-slate-700 border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 font-bold text-xs cursor-pointer transition-colors"
                >
                  Tutup
                </button>
                <button
                  type="button"
                  onClick={handleCopyDetail}
                  className={`h-10 rounded-xl text-white font-bold text-xs flex items-center justify-center gap-1.5 cursor-pointer active:scale-95 transition-all ${
                    copiedDetail
                      ? 'bg-emerald-600 hover:bg-emerald-700'
                      : isSuccess
                        ? 'bg-emerald-600 hover:bg-emerald-700'
                        : 'bg-sky-600 hover:bg-sky-700'
                  }`}
                >
                  {copiedDetail ? (
                    <>
                      <Check className="w-3.5 h-3.5" />
                      <span>Tersalin!</span>
                    </>
                  ) : (
                    <>
                      <Copy className="w-3.5 h-3.5" />
                      <span>{isSuccess ? 'Salin Detail' : 'Salin Error'}</span>
                    </>
                  )}
                </button>
              </div>
            </div>
          </div>
        );
      })()}
        </>
      )}
    </div>
  );
});
