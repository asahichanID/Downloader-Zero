export type UpdateStatus = 'draft' | 'published' | 'archived';

export type UpdateCategory =
  | 'Rilis'
  | 'Fitur Baru'
  | 'Peningkatan'
  | 'Perbaikan'
  | 'Keamanan'
  | 'Pengumuman';

export type UpdateSource = 'admin' | 'ai_studio';

export type UpdateSortOption =
  | 'date_desc'
  | 'date_asc'
  | 'updated_desc'
  | 'title_asc';

/**
 * Schema dokumen pembaruan DownloaderZero di Firestore koleksi `dz_updates`.
 * Seluruh konstanta batas selaras dengan `firebase-blueprint.json` dan `firestore.rules`.
 */
export interface DzUpdateRecord {
  id: string;
  title: string;
  version?: string;
  category: UpdateCategory;
  description: string;
  /** Format ISO tanggal: YYYY-MM-DD */
  date: string;
  /** Daftar poin ringkasan perubahan (maks. 20 poin) */
  changes: string[];
  status: UpdateStatus;
  /** Menandai apakah dibuat manual oleh admin atau draft otomatis dari AI Studio */
  source: UpdateSource;
  updatedBy?: string;
  createdAt: number;
  updatedAt: number;
  publishedAt: number | null;
  archivedAt: number | null;
}

export interface DzUpdateInput {
  title: string;
  version?: string;
  category: UpdateCategory;
  description: string;
  date: string;
  changes: string[];
  status?: UpdateStatus;
  source?: UpdateSource;
}

export const UPDATE_CATEGORIES: UpdateCategory[] = [
  'Rilis',
  'Fitur Baru',
  'Peningkatan',
  'Perbaikan',
  'Keamanan',
  'Pengumuman'
];

export const UPDATE_STATUS_LABELS: Record<UpdateStatus, string> = {
  draft: 'Draft',
  published: 'Published',
  archived: 'Archived'
};

export const UPDATES_FIRESTORE_COLLECTION = 'dz_updates';

export const UPDATE_CONSTRAINTS = {
  idMaxLength: 128,
  idPattern: /^[a-zA-Z0-9_-]+$/,
  titleMaxLength: 160,
  versionMaxLength: 32,
  descriptionMaxLength: 1000,
  datePattern: /^[0-9]{4}-[0-9]{2}-[0-9]{2}$/,
  maxChangesCount: 20,
  changeItemMaxLength: 240,
  maxListLimit: 100
} as const;
