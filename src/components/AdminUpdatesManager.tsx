import React, { useState, useEffect, useMemo } from 'react';
import {
  Plus,
  Search,
  X,
  Eye,
  Pencil,
  Trash2,
  Send,
  Archive,
  RotateCcw,
  AlertTriangle,
  Check,
  FileEdit,
  ArrowUpDown,
  Loader2,
  LogIn,
  ShieldAlert
} from 'lucide-react';
import {
  UPDATE_CATEGORIES,
  UPDATE_CONSTRAINTS,
  UPDATE_STATUS_LABELS,
  UPDATES_FIRESTORE_COLLECTION,
  type DzUpdateRecord,
  type UpdateCategory,
  type UpdateSortOption,
  type UpdateStatus
} from '../types/updates.ts';
import {
  createUpdateInFirestore,
  deleteUpdateInFirestore,
  formatUpdateDateId,
  getTodayIsoDate,
  normalizeChangesInput,
  setUpdateStatusInFirestore,
  subscribeAdminUpdates,
  updateUpdateInFirestore
} from '../services/updatesRepository.ts';
import { isFirebaseSdkConfigured } from '../services/firebase.ts';

interface AdminUpdatesManagerProps {
  authUserEmail?: string | null;
  isSigningIn?: boolean;
  onRequestAdminSignIn?: () => void;
}

interface FormState {
  editingId: string | null;
  source: 'admin' | 'ai_studio';
  title: string;
  version: string;
  category: UpdateCategory;
  date: string;
  status: UpdateStatus;
  description: string;
  changesText: string;
}

const EMPTY_FORM = (): FormState => ({
  editingId: null,
  source: 'admin',
  title: '',
  version: '',
  category: 'Peningkatan',
  date: getTodayIsoDate(),
  status: 'draft',
  description: '',
  changesText: ''
});

function sortUpdates(items: DzUpdateRecord[], sortBy: UpdateSortOption): DzUpdateRecord[] {
  const copy = [...items];
  switch (sortBy) {
    case 'date_asc':
      return copy.sort((a, b) => a.date.localeCompare(b.date) || a.createdAt - b.createdAt);
    case 'updated_desc':
      return copy.sort((a, b) => b.updatedAt - a.updatedAt);
    case 'title_asc':
      return copy.sort((a, b) => a.title.localeCompare(b.title, 'id'));
    case 'date_desc':
    default:
      return copy.sort((a, b) => b.date.localeCompare(a.date) || b.updatedAt - a.updatedAt);
  }
}

export const AdminUpdatesManager: React.FC<AdminUpdatesManagerProps> = React.memo(({
  authUserEmail = null,
  isSigningIn = false,
  onRequestAdminSignIn
}) => {
  const [items, setItems] = useState<DzUpdateRecord[]>([]);
  const [isLoading, setIsLoading] = useState<boolean>(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [activeStatus, setActiveStatus] = useState<UpdateStatus>('draft');
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [sortBy, setSortBy] = useState<UpdateSortOption>('date_desc');

  const [formState, setFormState] = useState<FormState | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [isSaving, setIsSaving] = useState<boolean>(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [isDeleting, setIsDeleting] = useState<boolean>(false);

  const [previewItem, setPreviewItem] = useState<DzUpdateRecord | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<DzUpdateRecord | null>(null);
  const [feedback, setFeedback] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  const requiresGoogleAuth = isFirebaseSdkConfigured && !authUserEmail;

  useEffect(() => {
    if (requiresGoogleAuth) {
      setItems([]);
      setLoadError(null);
      setIsLoading(false);
      return;
    }

    setIsLoading(true);
    setLoadError(null);
    const unsubscribe = subscribeAdminUpdates(
      (list) => {
        setItems(list);
        setLoadError(null);
        setIsLoading(false);
      },
      (errMsg) => {
        setLoadError(errMsg);
        setIsLoading(false);
      }
    );

    return () => {
      unsubscribe();
    };
  }, [authUserEmail, requiresGoogleAuth]);

  useEffect(() => {
    if (!formState && !previewItem && !deleteTarget) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (deleteTarget && !isDeleting) {
          setDeleteTarget(null);
        } else if (previewItem) {
          setPreviewItem(null);
        } else if (formState && !isSaving) {
          setFormState(null);
          setFormError(null);
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [formState, previewItem, deleteTarget, isSaving, isDeleting]);

  const showFeedback = (type: 'success' | 'error', text: string) => {
    setFeedback({ type, text });
  };

  const counts = useMemo(() => {
    const draft = items.filter((i) => i.status === 'draft').length;
    const published = items.filter((i) => i.status === 'published').length;
    const archived = items.filter((i) => i.status === 'archived').length;
    return { draft, published, archived };
  }, [items]);

  const visibleItems = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const filtered = items.filter((item) => {
      if (item.status !== activeStatus) return false;
      if (!q) return true;
      const inChanges = item.changes.some((c) => c.toLowerCase().includes(q));
      return (
        item.title.toLowerCase().includes(q) ||
        item.description.toLowerCase().includes(q) ||
        item.category.toLowerCase().includes(q) ||
        (item.version || '').toLowerCase().includes(q) ||
        item.id.toLowerCase().includes(q) ||
        inChanges
      );
    });
    return sortUpdates(filtered, sortBy);
  }, [items, activeStatus, searchQuery, sortBy]);

  const openCreateForm = () => {
    setFormError(null);
    setFormState(EMPTY_FORM());
  };

  const openEditForm = (item: DzUpdateRecord) => {
    setFormError(null);
    setFormState({
      editingId: item.id,
      source: item.source,
      title: item.title,
      version: item.version || '',
      category: item.category,
      date: item.date,
      status: item.status,
      description: item.description,
      changesText: item.changes.join('\n')
    });
  };

  const buildPreviewFromForm = (): DzUpdateRecord | null => {
    if (!formState) return null;
    const changes = normalizeChangesInput(formState.changesText);
    const now = Date.now();
    return {
      id: formState.editingId || 'preview_belum_disimpan',
      title: formState.title.trim() || 'Judul pembaruan (preview)',
      version: formState.version.trim() || undefined,
      category: formState.category,
      description: formState.description.trim() || 'Deskripsi pembaruan akan tampil di sini.',
      date: formState.date || getTodayIsoDate(),
      changes: changes.length > 0 ? changes : ['Belum ada poin ringkasan perubahan.'],
      status: formState.status,
      source: formState.source,
      createdAt: now,
      updatedAt: now,
      publishedAt: formState.status === 'published' ? now : null,
      archivedAt: formState.status === 'archived' ? now : null
    };
  };

  const handleSaveForm = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!formState || isSaving) return;

    const title = formState.title.trim();
    const description = formState.description.trim();
    const rawLines = formState.changesText
      .split(/\r?\n/)
      .map((line) => line.replace(/^[\s•\-*]+/, '').trim())
      .filter(Boolean);

    if (!title) {
      setFormError('Judul pembaruan wajib diisi.');
      return;
    }
    if (title.length > UPDATE_CONSTRAINTS.titleMaxLength) {
      setFormError(`Judul maksimal ${UPDATE_CONSTRAINTS.titleMaxLength} karakter.`);
      return;
    }
    if (!description) {
      setFormError('Deskripsi pembaruan wajib diisi.');
      return;
    }
    if (description.length > UPDATE_CONSTRAINTS.descriptionMaxLength) {
      setFormError(`Deskripsi maksimal ${UPDATE_CONSTRAINTS.descriptionMaxLength} karakter.`);
      return;
    }
    if (!formState.date) {
      setFormError('Tanggal pembaruan wajib diisi.');
      return;
    }
    if (rawLines.length > UPDATE_CONSTRAINTS.maxChangesCount) {
      setFormError(`Maksimal ${UPDATE_CONSTRAINTS.maxChangesCount} poin ringkasan perubahan.`);
      return;
    }
    const changes = normalizeChangesInput(formState.changesText);

    setIsSaving(true);
    setFormError(null);
    try {
      if (formState.editingId) {
        const updated = await updateUpdateInFirestore(formState.editingId, {
          title,
          version: formState.version.trim() || undefined,
          category: formState.category,
          description,
          date: formState.date,
          changes,
          status: formState.status
        });
        setItems((prev) => prev.map((it) => (it.id === updated.id ? updated : it)));
        setActiveStatus(updated.status);
        showFeedback('success', `Perubahan pada "${updated.title}" tersimpan di Firebase.`);
      } else {
        const created = await createUpdateInFirestore({
          title,
          version: formState.version.trim() || undefined,
          category: formState.category,
          description,
          date: formState.date,
          changes,
          status: formState.status,
          source: 'admin'
        });
        setItems((prev) => [created, ...prev.filter((it) => it.id !== created.id)]);
        setActiveStatus(created.status);
        showFeedback(
          'success',
          `Pembaruan baru (${created.id}) tersimpan permanen di ${UPDATE_STATUS_LABELS[created.status]}.`
        );
      }
      setFormState(null);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Gagal menyimpan pembaruan ke Firebase.';
      setFormError(msg);
    } finally {
      setIsSaving(false);
    }
  };

  const handleStatusChange = async (item: DzUpdateRecord, nextStatus: UpdateStatus) => {
    if (busyId) return;
    setBusyId(item.id);
    try {
      const updated = await setUpdateStatusInFirestore(item.id, nextStatus);
      setItems((prev) => prev.map((it) => (it.id === updated.id ? updated : it)));
      if (previewItem?.id === updated.id) {
        setPreviewItem(updated);
      }
      showFeedback(
        'success',
        `"${updated.title}" dipindahkan ke ${UPDATE_STATUS_LABELS[nextStatus]} di Firebase.`
      );
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Gagal mengubah status di Firebase.';
      showFeedback('error', msg);
    } finally {
      setBusyId(null);
    }
  };

  const handleConfirmDelete = async () => {
    if (!deleteTarget || isDeleting) return;
    setIsDeleting(true);
    try {
      await deleteUpdateInFirestore(deleteTarget.id);
      setItems((prev) => prev.filter((it) => it.id !== deleteTarget.id));
      if (previewItem?.id === deleteTarget.id) {
        setPreviewItem(null);
      }
      showFeedback('success', `"${deleteTarget.title}" dihapus permanen dari Firebase.`);
      setDeleteTarget(null);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Gagal menghapus pembaruan dari Firebase.';
      showFeedback('error', msg);
    } finally {
      setIsDeleting(false);
    }
  };

  const tabs: Array<{ id: UpdateStatus; label: string; count: number }> = [
    { id: 'draft', label: 'Draft', count: counts.draft },
    { id: 'published', label: 'Published', count: counts.published },
    { id: 'archived', label: 'Archived', count: counts.archived }
  ];

  const parsedFormChangesCount = formState ? normalizeChangesInput(formState.changesText).length : 0;

  return (
    <div className="w-full space-y-4">
      {/* Top Action Header */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div className="min-w-0">
          <h2 className="text-base font-bold text-slate-900 dark:text-slate-100 leading-tight">
            Manajemen Pembaruan
          </h2>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5 leading-snug">
            Kelola draft otomatis AI Studio, rilis aktif, dan arsip pembaruan DZ.
          </p>
        </div>

        <button
          type="button"
          onClick={openCreateForm}
          disabled={requiresGoogleAuth}
          className="h-10 px-4 rounded-lg bg-blue-600 hover:bg-blue-700 disabled:opacity-50 disabled:cursor-not-allowed active:scale-[0.98] text-white text-xs sm:text-sm font-semibold flex items-center justify-center gap-1.5 cursor-pointer transition-all duration-150 whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500"
        >
          <Plus className="w-4 h-4 stroke-[2.25]" />
          <span>Tambah Pembaruan</span>
        </button>
      </div>

      {/* Google Admin Auth Required Prompt */}
      {requiresGoogleAuth && (
        <div className="px-3.5 py-3 rounded-xl bg-amber-50/90 dark:bg-amber-950/30 border border-amber-200/80 dark:border-amber-800/50 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs text-amber-800 dark:text-amber-200">
          <div className="flex items-start gap-2.5 min-w-0">
            <ShieldAlert className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
            <p className="leading-relaxed">
              Verifikasi akun Google Admin diperlukan untuk membaca draft, menambah, mengedit, atau menghapus data pada koleksi{' '}
              <span className="font-mono font-semibold">{UPDATES_FIRESTORE_COLLECTION}</span> di Firebase.
            </p>
          </div>
          {onRequestAdminSignIn && (
            <button
              type="button"
              onClick={onRequestAdminSignIn}
              disabled={isSigningIn}
              className="h-9 px-3.5 rounded-lg bg-blue-600 hover:bg-blue-700 disabled:opacity-60 text-white text-xs font-semibold inline-flex items-center justify-center gap-1.5 cursor-pointer whitespace-nowrap shrink-0"
            >
              {isSigningIn ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <LogIn className="w-3.5 h-3.5" />}
              <span>Verifikasi Google Admin</span>
            </button>
          )}
        </div>
      )}

      {loadError && !requiresGoogleAuth && (
        <div className="px-3.5 py-2.5 rounded-xl bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-800/60 text-xs text-red-700 dark:text-red-300 leading-relaxed">
          {loadError}
        </div>
      )}

      {feedback && (
        <div
          className={`px-3.5 py-2.5 rounded-xl border text-xs font-medium flex items-center justify-between gap-2.5 dz-animate-enter-fast ${
            feedback.type === 'success'
              ? 'bg-emerald-50 dark:bg-emerald-950/40 border-emerald-200 dark:border-emerald-800/60 text-emerald-800 dark:text-emerald-200'
              : 'bg-red-50 dark:bg-red-950/40 border-red-200 dark:border-red-800/60 text-red-700 dark:text-red-300'
          }`}
        >
          <span className="leading-snug">{feedback.text}</span>
          <button
            type="button"
            onClick={() => setFeedback(null)}
            className="text-[11px] font-semibold opacity-75 hover:opacity-100 cursor-pointer shrink-0"
          >
            Tutup
          </button>
        </div>
      )}

      {/* Main Grouped Management Surface */}
      <div className="bg-white dark:bg-[#151e2e] border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden">
        {/* Status Segmented Tabs + Search & Sort */}
        <div className="p-3.5 sm:p-4 border-b border-slate-100 dark:border-slate-800/80 space-y-3">
          <div
            className="grid grid-cols-3 gap-1 p-1 rounded-lg bg-slate-100 dark:bg-slate-800/80 border border-slate-200/70 dark:border-slate-700/60"
            role="tablist"
            aria-label="Filter status pembaruan"
          >
            {tabs.map((tab) => {
              const active = activeStatus === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  onClick={() => setActiveStatus(tab.id)}
                  className={`h-9 px-2 rounded-md text-xs font-semibold flex items-center justify-center gap-1.5 whitespace-nowrap cursor-pointer transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 ${
                    active
                      ? 'bg-white dark:bg-slate-900 text-blue-600 dark:text-blue-400 shadow-xs'
                      : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                  }`}
                >
                  <span>{tab.label}</span>
                  <span
                    className={`tabular-nums text-[11px] ${
                      active ? 'text-blue-500 dark:text-blue-300' : 'text-slate-400 dark:text-slate-500'
                    }`}
                  >
                    {tab.count}
                  </span>
                </button>
              );
            })}
          </div>

          <div className="flex flex-col sm:flex-row gap-2">
            <div className="relative flex-1 min-w-0">
              <Search className="w-4 h-4 text-slate-400 dark:text-slate-500 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Cari judul, versi, kategori, atau ID..."
                className="w-full h-10 pl-9 pr-9 rounded-lg bg-slate-50 dark:bg-slate-900/60 border border-slate-200 dark:border-slate-700/80 text-xs sm:text-sm text-slate-900 dark:text-slate-100 placeholder-slate-400 dark:placeholder-slate-500 focus:outline-none focus:border-blue-500 dark:focus:border-blue-400"
              />
              {searchQuery && (
                <button
                  type="button"
                  onClick={() => setSearchQuery('')}
                  aria-label="Hapus pencarian"
                  className="w-7 h-7 rounded-md hover:bg-slate-200/80 dark:hover:bg-slate-800 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 flex items-center justify-center absolute right-1.5 top-1/2 -translate-y-1/2 cursor-pointer"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              )}
            </div>

            <div className="relative sm:w-44 shrink-0">
              <ArrowUpDown className="w-3.5 h-3.5 text-slate-400 dark:text-slate-500 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <select
                value={sortBy}
                onChange={(e) => setSortBy(e.target.value as UpdateSortOption)}
                aria-label="Urutkan pembaruan"
                className="w-full h-10 pl-8 pr-3 rounded-lg bg-slate-50 dark:bg-slate-900/60 border border-slate-200 dark:border-slate-700/80 text-xs font-medium text-slate-700 dark:text-slate-200 focus:outline-none focus:border-blue-500 dark:focus:border-blue-400 cursor-pointer"
              >
                <option value="date_desc">Tanggal terbaru</option>
                <option value="date_asc">Tanggal terlama</option>
                <option value="updated_desc">Terakhir diubah</option>
                <option value="title_asc">Judul (A–Z)</option>
              </select>
            </div>
          </div>
        </div>

        {/* List Body */}
        <div className="divide-y divide-slate-100 dark:divide-slate-800/80">
          {isLoading ? (
            <div className="py-10 text-center text-xs text-slate-500 dark:text-slate-400 flex items-center justify-center gap-2">
              <Loader2 className="w-4 h-4 animate-spin text-blue-600 dark:text-blue-400" />
              <span>Memuat pembaruan dari Firebase...</span>
            </div>
          ) : requiresGoogleAuth ? (
            <div className="py-10 px-4 text-center space-y-1.5">
              <div className="w-9 h-9 rounded-lg bg-slate-100 dark:bg-slate-800 text-slate-400 dark:text-slate-500 flex items-center justify-center mx-auto mb-1">
                <ShieldAlert className="w-4 h-4" />
              </div>
              <p className="text-[13px] font-semibold text-slate-800 dark:text-slate-200">
                Menunggu verifikasi Google Admin
              </p>
              <p className="text-[11px] text-slate-500 dark:text-slate-400">
                Klik tombol Verifikasi Google Admin untuk mengakses koleksi {UPDATES_FIRESTORE_COLLECTION}.
              </p>
            </div>
          ) : visibleItems.length === 0 ? (
            <div className="py-10 px-4 text-center space-y-1.5">
              <div className="w-9 h-9 rounded-lg bg-slate-100 dark:bg-slate-800 text-slate-400 dark:text-slate-500 flex items-center justify-center mx-auto mb-1">
                <FileEdit className="w-4 h-4" />
              </div>
              <p className="text-[13px] font-semibold text-slate-800 dark:text-slate-200">
                {searchQuery
                  ? 'Tidak ada pembaruan yang cocok'
                  : `Belum ada pembaruan di ${UPDATE_STATUS_LABELS[activeStatus]}`}
              </p>
              <p className="text-[11px] text-slate-500 dark:text-slate-400">
                {searchQuery
                  ? 'Coba kata kunci lain atau bersihkan pencarian.'
                  : activeStatus === 'draft'
                    ? 'Draft otomatis dari AI Studio maupun pembaruan baru akan tersimpan di sini.'
                    : 'Pindahkan pembaruan dari tab lain untuk menampilkannya di sini.'}
              </p>
            </div>
          ) : (
            visibleItems.map((item) => {
              const isAiDraft = item.source === 'ai_studio';
              const isRowBusy = busyId === item.id;
              return (
                <article
                  key={item.id}
                  className="px-3.5 sm:px-4 py-3.5 space-y-2.5 hover:bg-slate-50/70 dark:hover:bg-slate-800/30 transition-colors duration-150"
                >
                  <div className="space-y-1 min-w-0">
                    {/* Clean Unboxed Metadata */}
                    <div className="flex items-center gap-1.5 flex-wrap text-[11px] text-slate-500 dark:text-slate-400 leading-tight">
                      {item.version && (
                        <>
                          <span className="font-semibold tabular-nums text-blue-600 dark:text-blue-400">
                            {item.version}
                          </span>
                          <span className="text-slate-300 dark:text-slate-600" aria-hidden="true">·</span>
                        </>
                      )}
                      <span className="tabular-nums">{formatUpdateDateId(item.date)}</span>
                      <span className="text-slate-300 dark:text-slate-600" aria-hidden="true">·</span>
                      <span>{item.category}</span>
                      {isAiDraft && (
                        <>
                          <span className="text-slate-300 dark:text-slate-600" aria-hidden="true">·</span>
                          <span className="font-medium text-amber-700 dark:text-amber-300">
                            Draft otomatis AI Studio
                          </span>
                        </>
                      )}
                    </div>

                    <h3 className="text-[13px] sm:text-sm font-semibold text-slate-900 dark:text-slate-100 leading-snug">
                      {item.title}
                    </h3>

                    <p className="text-xs text-slate-500 dark:text-slate-400 leading-relaxed line-clamp-2">
                      {item.description}
                    </p>

                    <div className="flex items-center gap-2 text-[11px] text-slate-400 dark:text-slate-500 pt-0.5 flex-wrap">
                      <span className="tabular-nums">{item.changes.length} poin perubahan</span>
                      <span className="text-slate-300 dark:text-slate-700" aria-hidden="true">·</span>
                      <span className="font-mono text-[10px] select-all truncate max-w-full">
                        {item.id}
                      </span>
                    </div>
                  </div>

                  {/* Action Controls Row */}
                  <div className="flex items-center justify-between gap-2 flex-wrap pt-0.5">
                    <div className="flex items-center gap-1.5 flex-wrap">
                      <button
                        type="button"
                        onClick={() => setPreviewItem(item)}
                        className="h-8 px-2.5 rounded-lg bg-slate-100 hover:bg-slate-200 dark:bg-slate-800 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 text-[11px] font-semibold inline-flex items-center gap-1.5 cursor-pointer transition-colors"
                      >
                        <Eye className="w-3.5 h-3.5" />
                        <span>Preview</span>
                      </button>

                      <button
                        type="button"
                        onClick={() => openEditForm(item)}
                        className="h-8 px-2.5 rounded-lg bg-slate-100 hover:bg-slate-200 dark:bg-slate-800 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 text-[11px] font-semibold inline-flex items-center gap-1.5 cursor-pointer transition-colors"
                      >
                        <Pencil className="w-3.5 h-3.5" />
                        <span>Edit</span>
                      </button>

                      {item.status !== 'published' ? (
                        <button
                          type="button"
                          disabled={isRowBusy}
                          onClick={() => void handleStatusChange(item, 'published')}
                          className="h-8 px-2.5 rounded-lg bg-blue-600 hover:bg-blue-700 disabled:opacity-60 text-white text-[11px] font-semibold inline-flex items-center gap-1.5 cursor-pointer transition-colors"
                        >
                          {isRowBusy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Send className="w-3.5 h-3.5" />}
                          <span>Publikasikan</span>
                        </button>
                      ) : (
                        <>
                          <button
                            type="button"
                            disabled={isRowBusy}
                            onClick={() => void handleStatusChange(item, 'draft')}
                            className="h-8 px-2.5 rounded-lg bg-slate-100 hover:bg-slate-200 dark:bg-slate-800 dark:hover:bg-slate-700 disabled:opacity-60 text-slate-700 dark:text-slate-200 text-[11px] font-semibold inline-flex items-center gap-1.5 cursor-pointer transition-colors"
                          >
                            <RotateCcw className="w-3.5 h-3.5" />
                            <span>Ke Draft</span>
                          </button>
                          <button
                            type="button"
                            disabled={isRowBusy}
                            onClick={() => void handleStatusChange(item, 'archived')}
                            className="h-8 px-2.5 rounded-lg bg-slate-100 hover:bg-slate-200 dark:bg-slate-800 dark:hover:bg-slate-700 disabled:opacity-60 text-slate-700 dark:text-slate-200 text-[11px] font-semibold inline-flex items-center gap-1.5 cursor-pointer transition-colors"
                          >
                            <Archive className="w-3.5 h-3.5" />
                            <span>Arsipkan</span>
                          </button>
                        </>
                      )}
                    </div>

                    <button
                      type="button"
                      disabled={isRowBusy}
                      onClick={() => setDeleteTarget(item)}
                      aria-label={`Hapus ${item.title}`}
                      className="h-8 px-2.5 rounded-lg bg-red-50 hover:bg-red-100 dark:bg-red-950/40 dark:hover:bg-red-950/70 border border-red-200/80 dark:border-red-900/50 disabled:opacity-60 text-red-600 dark:text-red-400 text-[11px] font-semibold inline-flex items-center gap-1 cursor-pointer transition-colors"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                      <span className="hidden sm:inline">Hapus</span>
                    </button>
                  </div>
                </article>
              );
            })
          )}
        </div>
      </div>

      {/* Add / Edit Modal */}
      {formState && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="dz-update-form-title"
          className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-4 bg-slate-950/65"
          onClick={() => {
            if (!isSaving) {
              setFormState(null);
              setFormError(null);
            }
          }}
        >
          <form
            onSubmit={handleSaveForm}
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-lg max-h-[90vh] flex flex-col rounded-xl bg-white dark:bg-[#151e2e] border border-slate-200 dark:border-slate-800 shadow-2xl overflow-hidden dz-animate-scale"
          >
            {/* Modal Header */}
            <div className="px-4 py-3.5 border-b border-slate-100 dark:border-slate-800 flex items-center justify-between gap-3 shrink-0">
              <div className="min-w-0">
                <h3
                  id="dz-update-form-title"
                  className="text-sm sm:text-base font-bold text-slate-900 dark:text-slate-100 truncate"
                >
                  {formState.editingId ? 'Edit Pembaruan' : 'Tambah Pembaruan'}
                </h3>
                {formState.source === 'ai_studio' && (
                  <p className="text-[11px] text-amber-700 dark:text-amber-300 mt-0.5">
                    Draft otomatis AI Studio · hanya tampil publik setelah Anda klik Publikasikan
                  </p>
                )}
              </div>
              <button
                type="button"
                onClick={() => {
                  setFormState(null);
                  setFormError(null);
                }}
                aria-label="Tutup form"
                className="w-8 h-8 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-500 flex items-center justify-center cursor-pointer shrink-0"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {/* Modal Body */}
            <div className="p-4 space-y-3.5 overflow-y-auto flex-1">
              {formError && (
                <div className="px-3 py-2 rounded-lg bg-red-50 dark:bg-red-950/45 border border-red-200 dark:border-red-900/60 text-xs text-red-700 dark:text-red-300">
                  {formError}
                </div>
              )}

              <div className="space-y-1">
                <label className="text-xs font-semibold text-slate-700 dark:text-slate-200 block">
                  Judul pembaruan
                </label>
                <input
                  type="text"
                  maxLength={UPDATE_CONSTRAINTS.titleMaxLength}
                  value={formState.title}
                  onChange={(e) => setFormState({ ...formState, title: e.target.value })}
                  placeholder="Contoh: Penyegaran tampilan Beranda"
                  className="w-full h-10 px-3 rounded-lg bg-slate-50 dark:bg-slate-900/60 border border-slate-200 dark:border-slate-700 text-xs sm:text-sm text-slate-900 dark:text-slate-100 placeholder-slate-400 focus:outline-none focus:border-blue-500 dark:focus:border-blue-400"
                />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div className="space-y-1">
                  <label className="text-xs font-semibold text-slate-700 dark:text-slate-200 block">
                    Versi (opsional)
                  </label>
                  <input
                    type="text"
                    maxLength={UPDATE_CONSTRAINTS.versionMaxLength}
                    value={formState.version}
                    onChange={(e) => setFormState({ ...formState, version: e.target.value })}
                    placeholder="v1.2.1"
                    className="w-full h-10 px-3 rounded-lg bg-slate-50 dark:bg-slate-900/60 border border-slate-200 dark:border-slate-700 text-xs sm:text-sm font-mono text-slate-900 dark:text-slate-100 placeholder-slate-400 focus:outline-none focus:border-blue-500 dark:focus:border-blue-400"
                  />
                </div>

                <div className="space-y-1">
                  <label className="text-xs font-semibold text-slate-700 dark:text-slate-200 block">
                    Kategori
                  </label>
                  <select
                    value={formState.category}
                    onChange={(e) =>
                      setFormState({ ...formState, category: e.target.value as UpdateCategory })
                    }
                    className="w-full h-10 px-3 rounded-lg bg-slate-50 dark:bg-slate-900/60 border border-slate-200 dark:border-slate-700 text-xs sm:text-sm text-slate-900 dark:text-slate-100 focus:outline-none focus:border-blue-500 dark:focus:border-blue-400"
                  >
                    {UPDATE_CATEGORIES.map((cat) => (
                      <option key={cat} value={cat}>
                        {cat}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="space-y-1">
                  <label className="text-xs font-semibold text-slate-700 dark:text-slate-200 block">
                    Tanggal
                  </label>
                  <input
                    type="date"
                    value={formState.date}
                    onChange={(e) => setFormState({ ...formState, date: e.target.value })}
                    className="w-full h-10 px-3 rounded-lg bg-slate-50 dark:bg-slate-900/60 border border-slate-200 dark:border-slate-700 text-xs sm:text-sm text-slate-900 dark:text-slate-100 focus:outline-none focus:border-blue-500 dark:focus:border-blue-400"
                  />
                </div>
              </div>

              <div className="space-y-1">
                <label className="text-xs font-semibold text-slate-700 dark:text-slate-200 block">
                  Deskripsi
                </label>
                <textarea
                  rows={3}
                  maxLength={UPDATE_CONSTRAINTS.descriptionMaxLength}
                  value={formState.description}
                  onChange={(e) => setFormState({ ...formState, description: e.target.value })}
                  placeholder="Ringkasan singkat tujuan pembaruan ini..."
                  className="w-full px-3 py-2.5 rounded-lg bg-slate-50 dark:bg-slate-900/60 border border-slate-200 dark:border-slate-700 text-xs sm:text-sm text-slate-900 dark:text-slate-100 placeholder-slate-400 focus:outline-none focus:border-blue-500 dark:focus:border-blue-400 resize-y"
                />
              </div>

              <div className="space-y-1">
                <div className="flex items-center justify-between gap-2">
                  <label className="text-xs font-semibold text-slate-700 dark:text-slate-200">
                    Ringkasan perubahan (satu poin per baris)
                  </label>
                  <span className="text-[11px] text-slate-400 tabular-nums">
                    {parsedFormChangesCount} / {UPDATE_CONSTRAINTS.maxChangesCount} poin
                  </span>
                </div>
                <textarea
                  rows={4}
                  value={formState.changesText}
                  onChange={(e) => setFormState({ ...formState, changesText: e.target.value })}
                  placeholder={'Perbaikan tampilan tombol Analisis\nPeningkatan stabilitas saat jaringan lambat'}
                  className="w-full px-3 py-2.5 rounded-lg bg-slate-50 dark:bg-slate-900/60 border border-slate-200 dark:border-slate-700 text-xs sm:text-sm text-slate-900 dark:text-slate-100 placeholder-slate-400 focus:outline-none focus:border-blue-500 dark:focus:border-blue-400 resize-y leading-relaxed"
                />
              </div>

              <div className="space-y-1">
                <label className="text-xs font-semibold text-slate-700 dark:text-slate-200 block">
                  Status publikasi
                </label>
                <div className="grid grid-cols-3 gap-1 p-1 rounded-lg bg-slate-100 dark:bg-slate-800/80 border border-slate-200/70 dark:border-slate-700/60">
                  {(['draft', 'published', 'archived'] as UpdateStatus[]).map((st) => {
                    const active = formState.status === st;
                    return (
                      <button
                        key={st}
                        type="button"
                        onClick={() => setFormState({ ...formState, status: st })}
                        className={`h-8 rounded-md text-xs font-semibold cursor-pointer transition-colors ${
                          active
                            ? 'bg-white dark:bg-slate-900 text-blue-600 dark:text-blue-400 shadow-xs'
                            : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                        }`}
                      >
                        {UPDATE_STATUS_LABELS[st]}
                      </button>
                    );
                  })}
                </div>
              </div>
            </div>

            {/* Modal Footer */}
            <div className="px-4 py-3 border-t border-slate-100 dark:border-slate-800 bg-slate-50/80 dark:bg-slate-900/40 flex items-center justify-between gap-2 shrink-0">
              <button
                type="button"
                onClick={() => {
                  const p = buildPreviewFromForm();
                  if (p) setPreviewItem(p);
                }}
                className="h-9 px-3 rounded-lg bg-white dark:bg-slate-800 hover:bg-slate-100 dark:hover:bg-slate-700 border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
              >
                <Eye className="w-3.5 h-3.5" />
                <span>Preview</span>
              </button>

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => {
                    setFormState(null);
                    setFormError(null);
                  }}
                  className="h-9 px-3.5 rounded-lg text-slate-600 dark:text-slate-300 hover:bg-slate-200/70 dark:hover:bg-slate-800 text-xs font-semibold cursor-pointer"
                >
                  Batal
                </button>
                <button
                  type="submit"
                  disabled={isSaving}
                  className="h-9 px-4 rounded-lg bg-blue-600 hover:bg-blue-700 disabled:opacity-60 text-white text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
                >
                  {isSaving ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Check className="w-3.5 h-3.5" />}
                  <span>{isSaving ? 'Menyimpan...' : formState.editingId ? 'Simpan Perubahan' : 'Simpan'}</span>
                </button>
              </div>
            </div>
          </form>
        </div>
      )}

      {/* Preview Modal (matches Beranda "Pembaruan DZ" presentation) */}
      {previewItem && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="dz-update-preview-title"
          className="fixed inset-0 z-[60] flex items-center justify-center p-3 sm:p-4 bg-slate-950/70"
          onClick={() => setPreviewItem(null)}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-md rounded-xl bg-white dark:bg-[#151e2e] border border-slate-200 dark:border-slate-800 shadow-2xl overflow-hidden dz-animate-scale"
          >
            <div className="px-4 py-3 border-b border-slate-100 dark:border-slate-800 flex items-center justify-between gap-2">
              <div className="min-w-0">
                <h3
                  id="dz-update-preview-title"
                  className="text-sm font-bold text-slate-900 dark:text-slate-100"
                >
                  Preview Pembaruan DZ
                </h3>
                <p className="text-[11px] text-slate-500 dark:text-slate-400">
                  Tampilan saat muncul di bagian bawah Beranda
                </p>
              </div>
              <button
                type="button"
                onClick={() => setPreviewItem(null)}
                aria-label="Tutup preview"
                className="w-8 h-8 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-500 flex items-center justify-center cursor-pointer shrink-0"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-4 bg-slate-50 dark:bg-[#111827] space-y-3">
              <div className="bg-white dark:bg-[#151e2e] border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden">
                <div className="px-4 py-3.5 space-y-1.5">
                  <div className="flex items-center gap-1.5 text-[11px] text-slate-500 dark:text-slate-400 flex-wrap leading-none">
                    {previewItem.version && (
                      <>
                        <span className="font-semibold tabular-nums text-blue-600 dark:text-blue-400">
                          {previewItem.version}
                        </span>
                        <span className="text-slate-300 dark:text-slate-600" aria-hidden="true">·</span>
                      </>
                    )}
                    <span className="tabular-nums">{formatUpdateDateId(previewItem.date)}</span>
                    <span className="text-slate-300 dark:text-slate-600" aria-hidden="true">·</span>
                    <span>{previewItem.category}</span>
                  </div>
                  <h4 className="text-[13px] font-semibold text-slate-900 dark:text-slate-100 leading-snug">
                    {previewItem.title}
                  </h4>
                  <p className="text-xs text-slate-500 dark:text-slate-400 leading-relaxed">
                    {previewItem.description}
                  </p>
                </div>

                {previewItem.changes.length > 0 && (
                  <div className="px-4 py-3 bg-slate-50/70 dark:bg-slate-900/35 border-t border-slate-100 dark:border-slate-800/70">
                    <ul className="space-y-1.5 text-xs text-slate-600 dark:text-slate-300 leading-relaxed">
                      {previewItem.changes.map((note, idx) => (
                        <li key={`${note}-${idx}`} className="flex items-start gap-2">
                          <span
                            className="mt-1.5 w-1 h-1 rounded-full bg-blue-600/80 dark:bg-blue-400/80 shrink-0"
                            aria-hidden="true"
                          />
                          <span>{note}</span>
                        </li>
                      ))}
                    </ul>
                  </div>
                )}
              </div>

              <div className="text-[11px] text-slate-500 dark:text-slate-400 flex items-center justify-between gap-2 px-0.5 flex-wrap">
                <span>
                  Status: <strong className="text-slate-700 dark:text-slate-200">{UPDATE_STATUS_LABELS[previewItem.status]}</strong>
                  <span className="mx-1.5 text-slate-300 dark:text-slate-600" aria-hidden="true">·</span>
                  Sumber: <strong className="text-slate-700 dark:text-slate-200">{previewItem.source === 'ai_studio' ? 'AI Studio' : 'Admin'}</strong>
                </span>
                <span className="font-mono text-[10px] text-slate-400">{previewItem.id}</span>
              </div>
            </div>

            <div className="px-4 py-3 border-t border-slate-100 dark:border-slate-800 flex items-center justify-end gap-2">
              {previewItem.id !== 'preview_belum_disimpan' && previewItem.status !== 'published' && (
                <button
                  type="button"
                  disabled={busyId === previewItem.id}
                  onClick={() => void handleStatusChange(previewItem, 'published')}
                  className="h-9 px-3.5 rounded-lg bg-blue-600 hover:bg-blue-700 disabled:opacity-60 text-white text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
                >
                  {busyId === previewItem.id ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Send className="w-3.5 h-3.5" />}
                  <span>Publikasikan</span>
                </button>
              )}
              <button
                type="button"
                onClick={() => setPreviewItem(null)}
                className="h-9 px-3.5 rounded-lg bg-slate-100 hover:bg-slate-200 dark:bg-slate-800 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 text-xs font-semibold cursor-pointer"
              >
                Tutup
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Delete Confirmation Modal */}
      {deleteTarget && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="dz-update-delete-title"
          className="fixed inset-0 z-[70] flex items-center justify-center p-4 bg-slate-950/65"
          onClick={() => {
            if (!isDeleting) setDeleteTarget(null);
          }}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-sm rounded-xl bg-white dark:bg-[#151e2e] border border-red-200 dark:border-red-900/60 p-5 space-y-4 shadow-2xl dz-animate-scale"
          >
            <div className="flex items-start gap-3">
              <div className="w-9 h-9 rounded-lg bg-red-50 dark:bg-red-950/50 text-red-600 dark:text-red-400 flex items-center justify-center shrink-0">
                <AlertTriangle className="w-4 h-4" />
              </div>
              <div className="min-w-0 space-y-1">
                <h3
                  id="dz-update-delete-title"
                  className="text-sm font-bold text-slate-900 dark:text-slate-100"
                >
                  Yakin hapus pembaruan ini?
                </h3>
                <p className="text-xs text-slate-600 dark:text-slate-300 leading-relaxed">
                  &ldquo;{deleteTarget.title}&rdquo; akan dihapus permanen dari Firebase ({UPDATE_STATUS_LABELS[deleteTarget.status]}).
                </p>
                <p className="text-[10px] font-mono text-slate-400">{deleteTarget.id}</p>
              </div>
            </div>

            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                disabled={isDeleting}
                onClick={() => setDeleteTarget(null)}
                className="h-9 rounded-lg bg-slate-100 hover:bg-slate-200 dark:bg-slate-800 dark:hover:bg-slate-700 disabled:opacity-60 text-slate-700 dark:text-slate-200 text-xs font-semibold cursor-pointer"
              >
                Batal
              </button>
              <button
                type="button"
                disabled={isDeleting}
                onClick={() => void handleConfirmDelete()}
                className="h-9 rounded-lg bg-red-600 hover:bg-red-700 disabled:opacity-60 text-white text-xs font-semibold inline-flex items-center justify-center gap-1.5 cursor-pointer"
              >
                {isDeleting ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Trash2 className="w-3.5 h-3.5" />}
                <span>{isDeleting ? 'Menghapus...' : 'Ya, Hapus'}</span>
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
});
