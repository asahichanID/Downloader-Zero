export type PlatformType = 'youtube' | 'tiktok' | 'twitter' | 'facebook' | 'instagram' | 'pinterest' | 'spotify' | 'terabox' | 'unknown';

export type ServerMode = 'auto' | 'server1' | 'server2';

export type MediaType = 'video' | 'audio' | 'photos';

export type UiMode = 'new' | 'old';

export type ClipboardPermissionStatus = 'granted' | 'prompt' | 'denied' | 'unsupported';

export type NotificationPermissionStatus = 'granted' | 'default' | 'denied' | 'unsupported';


export interface AudioTrack {
  id: string;
  title: string;
  artist: string;
  album?: string;
  genre?: string;
  releaseDate?: string;
  thumbnail: string;
  duration?: number;
  durationFormatted?: string;
  url: string;
  previewUrl?: string;
  filesize?: string;
}

export interface MediaFormat {
  id: string;
  quality: string; // e.g., '360p', '480p', '720p HD', '1080p FHD', '2K', '4K', '128 kbps', '320 kbps'
  resolution?: string; // '1080p', '720p', etc.
  type: 'video' | 'audio' | 'photos';
  extension: 'mp4' | 'webm' | 'mp3' | 'm4a' | 'jpg' | 'jpeg' | 'png' | 'zip';
  filesize?: string; // e.g. '15.4 MB'
  filesizeBytes?: number;
  url: string; // direct download or conversion URL
  jobId?: string; // for async polling like loader.to
  isDirect: boolean;
  needsResolution?: boolean; // When true, resolves exact stream API on-demand upon format selection
  dashAudioUrl?: string; // Optional paired DASH audio stream URL for server-side muxing
  note?: string; // e.g., 'No Watermark', 'Original Audio', 'Lossless'
}

export interface PhotoResolutionVariant {
  resolution: string; // e.g., 'Asli HD', '1080p', '720p', '480p'
  label: string;
  images: string[];
}

export interface TeraboxFile {
  id: string;
  filename: string;
  folderPath?: string;
  size?: string;
  sizeBytes?: number;
  extension: string;
  thumbnail?: string;
  duration?: number;
  durationFormatted?: string;
  url: string;
  mediaType: 'video' | 'audio' | 'photos' | 'file';
}

export interface SongInfo {
  status: 'detected' | 'no_song' | 'unavailable' | 'error';
  title?: string;
  artist?: string;
  album?: string;
  cover?: string;
  confidence?: 'high' | 'medium' | 'low';
  method?: 'audio-content' | 'metadata' | 'catalog';
  reason?: string;
}

export interface MediaMetadata {
  id: string;
  url: string;
  platform: PlatformType;
  isYoutubeMusic?: boolean;
  title: string;
  author: string;
  authorUrl?: string;
  thumbnail: string;
  genre?: string;
  album?: string;
  releaseDate?: string;
  previewUrl?: string;
  duration?: number; // in seconds
  durationFormatted?: string; // '03:45'
  views?: number | string;
  likes?: number | string;
  comments?: number | string;
  songInfo?: SongInfo;
  formats: MediaFormat[];
  images?: string[];
  photoVariants?: PhotoResolutionVariant[];
  isPhotoSlide?: boolean;
  tracks?: AudioTrack[];
  isAudioPlaylist?: boolean;
  files?: TeraboxFile[];
  source: string;
  createdAt: string;
}

export interface ExtractResponse {
  success: boolean;
  data?: MediaMetadata;
  error?: string;
}

export interface ProgressResponse {
  success: boolean;
  progress: number; // 0 - 100
  downloadUrl?: string;
  statusText?: string;
  error?: string;
}

export interface HistoryItem {
  id: string;
  sourceUrl: string;
  platform: PlatformType;
  title: string;
  author: string;
  artist?: string;
  album?: string;
  songInfo?: SongInfo;
  thumbnail: string;
  duration?: number;
  durationFormatted?: string;
  quality: string;
  resolution?: string;
  mediaType: 'video' | 'audio' | 'photos';
  extension: 'mp4' | 'webm' | 'mp3' | 'm4a' | 'jpg' | 'jpeg' | 'png' | 'zip';
  filename: string;
  filesize: string;
  filesizeBytes: number;
  downloadUrl?: string; // Direct streamable URL for instant floating player playback
  blob?: Blob;
  downloadedAt: number;
}

