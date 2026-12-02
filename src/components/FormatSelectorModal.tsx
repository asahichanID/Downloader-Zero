import React from 'react';
import {
  X,
  Video,
  Music,
  Check,
  Download,
  Sparkles,
  Film,
  Disc,
  ShieldCheck,
  Zap,
  Loader2,
  CheckCircle2,
  AlertCircle,
  RotateCcw,
  Eye,
  Heart,
  MessageCircle,
  Clock,
  FileCheck,
  RefreshCw
} from 'lucide-react';
import type { MediaMetadata, MediaFormat, MediaType, SongInfo, UiMode } from '../types/index.ts';
import { formatDuration, formatBytes, formatCount } from '../services/scraper.ts';

export type InstantModalStage = 'select' | 'processing' | 'completed' | 'error';

export interface InstantDownloadFileStats {
  filesize: string;
  filesizeBytes: number;
  resolution: string;
  extension: string;
  elapsedSec: string;
}

interface FormatSelectorModalProps {
  isOpen: boolean;
  onClose: () => void;
  media: MediaMetadata;
  selectedType: MediaType;
  onChangeType: (type: MediaType) => void;
  selectedVideoRes: string;
  onSelectVideoRes: (res: string) => void;
  selectedAudioQuality: string;
  onSelectAudioQuality: (quality: string) => void;
  onConfirmDownload: (format: MediaFormat) => void;
  isDownloading?: boolean;
  instantDownload?: boolean;
  instantStage?: InstantModalStage;
  instantProgress?: number;
  instantStatusText?: string;
  instantSelectedLabel?: string;
  instantCompletedLabel?: string;
  instantCountdown?: number;
  instantError?: string | null;
  instantFileStats?: InstantDownloadFileStats | null;
  instantSongInfo?: SongInfo | null;
  instantSongLoading?: boolean;
  onRetrySongDetect?: () => void;
  onBackToFormatSelect?: () => void;
  onCompleteFinish?: () => void;
  uiMode?: UiMode;
}

export const FormatSelectorModal: React.FC<FormatSelectorModalProps> = React.memo(({
  isOpen,
  onClose,
  media,
  selectedType,
  onChangeType,
  selectedVideoRes,
  onSelectVideoRes,
  selectedAudioQuality,
  onSelectAudioQuality,
  onConfirmDownload,
  isDownloading = false,
  instantDownload = false,
  instantStage = 'select',
  instantProgress = 0,
  instantStatusText = '',
  instantSelectedLabel = '',
  instantCompletedLabel = '',
  instantCountdown: _instantCountdown = 3,
  instantError = null,
  instantFileStats = null,
  instantSongInfo = null,
  instantSongLoading = false,
  onRetrySongDetect,
  onBackToFormatSelect,
  onCompleteFinish,
  uiMode = 'new'
}) => {
  if (!isOpen) return null;
  const isNew = uiMode === 'new';

  // Video formats available from metadata or defaults
  const videoFormats = media.formats.filter((f) => f.type === 'video');
  const audioFormats = media.formats.filter((f) => f.type === 'audio');

  // Video quality presets
  const videoPresets = [
    { id: '2160p', label: '4K Ultra HD', resolution: '2160p', badge: 'Ultra 4K' },
    { id: '1440p', label: '2K Quad HD', resolution: '1440p', badge: '2K QHD' },
    { id: '1080p', label: '1080p Full HD', resolution: '1080p', badge: 'Populer' },
    { id: '720p', label: '720p HD', resolution: '720p', badge: 'Standar' },
    { id: '480p', label: '480p SD', resolution: '480p', badge: 'Hemat Data' },
    { id: '360p', label: '360p Low', resolution: '360p', badge: 'Cepat' },
  ];

  // Audio quality presets
  const audioPresets = [
    { id: '320', label: '320 kbps Ultra HQ', quality: '320 kbps', badge: 'Master Jernih' },
    { id: '256', label: '256 kbps High', quality: '256 kbps', badge: 'Kualitas Tinggi' },
    { id: '128', label: '128 kbps Standard', quality: '128 kbps', badge: 'Ukuran Ringan' },
  ];

  const isSpotify = media.platform === 'spotify';
  const isTerabox = media.platform === 'terabox';
  const isTwitter = media.platform === 'twitter';
  const isYouTubeServer2 =
    media.platform === 'youtube' &&
    videoFormats.length > 0 &&
    (Boolean(media.source?.includes('Server 2')) || videoFormats.some((f) => f.id.startsWith('yt-s2-')));
  const isInstagramServer2 =
    media.platform === 'instagram' &&
    videoFormats.length > 0 &&
    (Boolean(media.source?.includes('Server 2')) || videoFormats.some((f) => f.id.startsWith('ig-s2-')));
  const isPinterestServer2 =
    media.platform === 'pinterest' &&
    videoFormats.length > 0 &&
    (Boolean(media.source?.includes('Server 2')) || videoFormats.some((f) => f.id.startsWith('pin-s2-')));
  const isFacebookServer2 =
    media.platform === 'facebook' &&
    videoFormats.length > 0 &&
    (Boolean(media.source?.includes('Server 2')) || videoFormats.some((f) => f.id.startsWith('fb-s2-')));

  const isSameResolution = (a: string, b: string): boolean => {
    const na = a.toLowerCase().trim();
    const nb = b.toLowerCase().trim();
    if (na === nb) return true;
    const isA4k = na === '4k' || na.includes('2160');
    const isB4k = nb === '4k' || nb.includes('2160');
    if (isA4k && isB4k) return true;
    const isA2k = na === '2k' || na.includes('1440');
    const isB2k = nb === '2k' || nb.includes('1440');
    if (isA2k && isB2k) return true;
    return na.replace(/p$/i, '') === nb.replace(/p$/i, '');
  };

  const isSelectedOriginal = selectedVideoRes.trim().toLowerCase() === 'original';

  const activeYoutubeRes = isYouTubeServer2
    ? (isSelectedOriginal
        ? 'Original'
        : videoFormats.find((vf) => isSameResolution(vf.resolution || '', selectedVideoRes))?.resolution ||
          videoFormats.find((vf) => isSameResolution(vf.resolution || '', '1080p'))?.resolution ||
          videoFormats[0]?.resolution ||
          '1080p')
    : selectedVideoRes;

  const activeInstagramRes = isInstagramServer2
    ? (isSelectedOriginal
        ? 'Original'
        : videoFormats.find((vf) => isSameResolution(vf.resolution || '', selectedVideoRes))?.resolution ||
          videoFormats.find((vf) => isSameResolution(vf.resolution || '', '1080p'))?.resolution ||
          videoFormats[0]?.resolution ||
          '1080p')
    : selectedVideoRes;

  const activePinterestRes = isPinterestServer2
    ? (isSelectedOriginal
        ? 'Original'
        : videoFormats.find((vf) => isSameResolution(vf.resolution || '', selectedVideoRes))?.resolution ||
          videoFormats.find((vf) => isSameResolution(vf.resolution || '', '720p'))?.resolution ||
          videoFormats[0]?.resolution ||
          '720p')
    : selectedVideoRes;

  const activeFacebookRes = isFacebookServer2
    ? (isSelectedOriginal
        ? 'Original'
        : videoFormats.find((vf) => isSameResolution(vf.resolution || '', selectedVideoRes))?.resolution ||
          videoFormats.find((vf) => isSameResolution(vf.resolution || '', '1080p'))?.resolution ||
          videoFormats.find((vf) => isSameResolution(vf.resolution || '', '720p'))?.resolution ||
          videoFormats[0]?.resolution ||
          '720p')
    : selectedVideoRes;

  const calcAudioMb = (kbpsNum: number): string | undefined => {
    if (!media.duration || media.duration <= 0 || isNaN(kbpsNum)) return undefined;
    return `~ ${Math.max(0.2, +((media.duration * kbpsNum) / 8 / 1024).toFixed(1))} MB`;
  };

  const estimateVideoSizeLabel = (
    resLabel: string,
    rawBytes?: number
  ): string | undefined => {
    if (rawBytes && rawBytes > 0) {
      return `~ ${formatBytes(rawBytes)}`;
    }

    const r = (resLabel || '').toLowerCase();
    const dur = media.duration && media.duration > 0 ? media.duration : 0;
    if (dur <= 0) return undefined;

    let baseKbps = 4800;
    if (r.includes('4k') || r.includes('2160')) baseKbps = 14500;
    else if (r.includes('2k') || r.includes('1440')) baseKbps = 9000;
    else if (r.includes('1080')) baseKbps = 5600;
    else if (r.includes('720')) baseKbps = 3000;
    else if (r.includes('540') || r.includes('640')) baseKbps = 2000;
    else if (r.includes('480')) baseKbps = 1500;
    else if (r.includes('360') || r.includes('240')) baseKbps = 850;

    const estBytes = Math.round(((baseKbps * 1000) / 8) * dur);
    return `~ ${formatBytes(estBytes)}`;
  };

  // Determine current active format to download
  const handleStartDownload = () => {
    if (isTerabox) {
      const tbFormat: MediaFormat = media.formats[0] || {
        id: `tb-${media.id}`,
        quality: media.title || 'File TeraBox',
        resolution: 'File',
        type: 'video',
        extension: 'mp4',
        url: '',
        isDirect: true
      };
      onConfirmDownload(tbFormat);
      return;
    }

    const effectiveType: MediaType = isSpotify ? 'audio' : selectedType;
    const preset = audioPresets.find((p) => p.id === selectedAudioQuality);
    const chosenKbps = preset ? preset.id : (selectedAudioQuality || '320');
    const chosenEstSize = calcAudioMb(Number(chosenKbps));

    if (isTwitter) {
      if (effectiveType === 'audio' && audioFormats.length > 0) {
        const matchedTw = audioFormats.find((f) => {
          const r = (f.resolution || '').toLowerCase();
          const q = (f.quality || '').toLowerCase();
          const id = (f.id || '').toLowerCase();
          return r.includes(chosenKbps) || q.includes(chosenKbps) || id.includes(chosenKbps);
        });
        const baseTw = matchedTw || audioFormats[0];
        if (baseTw) {
          onConfirmDownload({
            ...baseTw,
            id: matchedTw ? matchedTw.id : `${baseTw.id || 'tw-audio'}-${chosenKbps}`,
            quality: `${chosenKbps} kbps (Audio MP3)`,
            resolution: `${chosenKbps} kbps`,
            extension: 'mp3',
            type: 'audio',
            filesize: chosenEstSize || baseTw.filesize
          });
        }
        return;
      }

      if (isSelectedOriginal && videoFormats[0]) {
        const topTw = videoFormats[0];
        onConfirmDownload({
          ...topTw,
          id: `${topTw.id}-original`,
          resolution: 'Original',
          quality: `Original (${topTw.resolution || 'Asli Tanpa Encode'})`,
          filesize: estimateVideoSizeLabel(topTw.resolution || '1080p', topTw.filesizeBytes) || topTw.filesize
        });
        return;
      }

      const exactTwitterFormat =
        videoFormats.find((f) => (f.resolution || '').toLowerCase() === selectedVideoRes.toLowerCase()) ||
        videoFormats[0];
      if (exactTwitterFormat) {
        onConfirmDownload({
          ...exactTwitterFormat,
          filesize: estimateVideoSizeLabel(exactTwitterFormat.resolution || selectedVideoRes, exactTwitterFormat.filesizeBytes) || exactTwitterFormat.filesize
        });
      }
      return;
    }

    if (isYouTubeServer2 && effectiveType === 'video') {
      if (isSelectedOriginal && videoFormats[0]) {
        const topYt = videoFormats[0];
        onConfirmDownload({
          ...topYt,
          id: 'yt-s2-original',
          resolution: 'Original',
          quality: `Original (${topYt.resolution || 'Asli'} Tanpa Encode)`,
          filesize: estimateVideoSizeLabel(topYt.resolution || '1080p', topYt.filesizeBytes) || topYt.filesize
        });
        return;
      }
      const exactYtFormat =
        videoFormats.find((f) => isSameResolution(f.resolution || '', activeYoutubeRes)) ||
        videoFormats[0];
      if (exactYtFormat) {
        onConfirmDownload({
          ...exactYtFormat,
          filesize: estimateVideoSizeLabel(exactYtFormat.resolution || activeYoutubeRes, exactYtFormat.filesizeBytes) || exactYtFormat.filesize
        });
      }
      return;
    }

    if (isInstagramServer2 && effectiveType === 'video') {
      if (isSelectedOriginal && videoFormats[0]) {
        const topIg = videoFormats[0];
        onConfirmDownload({
          ...topIg,
          id: `${topIg.id}-original`,
          resolution: 'Original',
          quality: `Original (${topIg.resolution || 'Asli'} Tanpa Encode)`,
          filesize: estimateVideoSizeLabel(topIg.resolution || '1080p', topIg.filesizeBytes) || topIg.filesize
        });
        return;
      }
      const exactIgFormat =
        videoFormats.find((f) => isSameResolution(f.resolution || '', activeInstagramRes)) ||
        videoFormats[0];
      if (exactIgFormat) {
        onConfirmDownload({
          ...exactIgFormat,
          filesize: estimateVideoSizeLabel(exactIgFormat.resolution || activeInstagramRes, exactIgFormat.filesizeBytes) || exactIgFormat.filesize
        });
      }
      return;
    }

    if (isPinterestServer2 && effectiveType === 'video') {
      if (isSelectedOriginal && videoFormats[0]) {
        const topPin = videoFormats[0];
        onConfirmDownload({
          ...topPin,
          id: `${topPin.id}-original`,
          resolution: 'Original',
          quality: `Original (${topPin.resolution || 'Asli'} Tanpa Encode)`,
          filesize: estimateVideoSizeLabel(topPin.resolution || '720p', topPin.filesizeBytes) || topPin.filesize
        });
        return;
      }
      const exactPinFormat =
        videoFormats.find((f) => isSameResolution(f.resolution || '', activePinterestRes)) ||
        videoFormats[0];
      if (exactPinFormat) {
        onConfirmDownload({
          ...exactPinFormat,
          filesize: estimateVideoSizeLabel(exactPinFormat.resolution || activePinterestRes, exactPinFormat.filesizeBytes) || exactPinFormat.filesize
        });
      }
      return;
    }

    if (isFacebookServer2 && effectiveType === 'video') {
      if (isSelectedOriginal && videoFormats[0]) {
        const topFb = videoFormats[0];
        onConfirmDownload({
          ...topFb,
          id: `${topFb.id}-original`,
          resolution: 'Original',
          quality: `Original (${topFb.resolution || 'Asli'} Tanpa Encode)`,
          filesize: estimateVideoSizeLabel(topFb.resolution || '720p', topFb.filesizeBytes) || topFb.filesize
        });
        return;
      }
      const exactFbFormat =
        videoFormats.find((f) => isSameResolution(f.resolution || '', activeFacebookRes)) ||
        videoFormats[0];
      if (exactFbFormat) {
        onConfirmDownload({
          ...exactFbFormat,
          filesize: estimateVideoSizeLabel(exactFbFormat.resolution || activeFacebookRes, exactFbFormat.filesizeBytes) || exactFbFormat.filesize
        });
      }
      return;
    }

    if (effectiveType === 'audio') {
      const matched = audioFormats.find((f) => {
        const r = (f.resolution || '').toLowerCase();
        const q = (f.quality || '').toLowerCase();
        const id = (f.id || '').toLowerCase();
        return r.includes(chosenKbps) || q.includes(chosenKbps) || id.includes(chosenKbps);
      });
      const baseAudio = matched || audioFormats[0];
      const matchAudio: MediaFormat = baseAudio
        ? {
            ...baseAudio,
            id: matched ? matched.id : `${baseAudio.id || 'audio'}-${chosenKbps}`,
            quality: `${chosenKbps} kbps (${isSpotify ? 'MP3 Lagu Penuh' : 'Audio MP3'})`,
            resolution: `${chosenKbps} kbps`,
            type: 'audio',
            extension: 'mp3',
            filesize: chosenEstSize || matched?.filesize
          }
        : {
            id: `audio-${chosenKbps}`,
            quality: `${chosenKbps} kbps (Original Sound MP3)`,
            resolution: `${chosenKbps} kbps`,
            type: 'audio' as const,
            extension: 'mp3' as const,
            url: '',
            isDirect: false,
            needsResolution: true,
            filesize: chosenEstSize
          };
      onConfirmDownload(matchAudio);
    } else {
      const targetRes = selectedVideoRes.toLowerCase();
      if (targetRes === 'original') {
        const topFmt = videoFormats[0];
        const topSize = topFmt
          ? (estimateVideoSizeLabel(topFmt.resolution || '1080p', topFmt.filesizeBytes) || topFmt.filesize)
          : undefined;
        const origFormat: MediaFormat = topFmt
          ? {
              ...topFmt,
              id: media.platform === 'tiktok' ? 'tt-original' : `${topFmt.id || 'video'}-original`,
              quality: 'Original (Tanpa Encode)',
              resolution: 'Original',
              filesize: topSize,
              type: 'video',
              extension: 'mp4'
            }
          : {
              id: media.platform === 'tiktok' ? 'tt-original' : 'video-original',
              quality: 'Original (Tanpa Encode)',
              resolution: 'Original',
              type: 'video',
              extension: 'mp4',
              url: '',
              isDirect: false,
              needsResolution: true
            };
        onConfirmDownload(origFormat);
        return;
      }

      const is2K = targetRes.includes('1440') || targetRes.includes('2k');
      const is4K = targetRes.includes('2160') || targetRes.includes('4k');

      // Strictly find matching format for the selected resolution
      let matchVideo = videoFormats.find((f) => {
        const r = (f.resolution || '').toLowerCase();
        const q = (f.quality || '').toLowerCase();
        const id = (f.id || '').toLowerCase();
        if (is2K) {
          // Strictly match 2K or 1440, NEVER 4K or 2160!
          return (r === '2k' || r.includes('1440') || q.includes('1440') || q.includes('2k') || id.includes('1440') || id.includes('2k')) &&
                 !r.includes('4k') && !r.includes('2160') && !q.includes('4k') && !q.includes('2160');
        }
        if (is4K) {
          return r === '4k' || r.includes('2160') || q.includes('2160') || q.includes('4k') || id.includes('2160') || id.includes('4k');
        }
        return r.includes(targetRes) || q.includes(targetRes) || id.includes(targetRes);
      });

      if (matchVideo) {
        const resolvedResTag = is2K ? '2K' : is4K ? '4K' : selectedVideoRes;
        const estLabel = estimateVideoSizeLabel(resolvedResTag, matchVideo.filesizeBytes);
        if (is2K) {
          matchVideo = {
            ...matchVideo,
            id: matchVideo.id && !matchVideo.id.includes('4k') ? matchVideo.id : 'tt-2k',
            resolution: '2K',
            filesize: estLabel || matchVideo.filesize,
            quality: matchVideo.quality && !matchVideo.quality.includes('4K') ? matchVideo.quality : '2K Quad HD (1440p Tanpa Watermark)'
          };
        } else if (is4K) {
          matchVideo = {
            ...matchVideo,
            resolution: '4K',
            filesize: estLabel || matchVideo.filesize,
            quality: matchVideo.quality || '4K Ultra HD (2160p Tanpa Watermark)'
          };
        } else {
          matchVideo = {
            ...matchVideo,
            resolution: resolvedResTag,
            filesize: estLabel || matchVideo.filesize
          };
        }
      } else {
        // If not found in media.formats, build dedicated format strictly matching selection
        const preset = videoPresets.find((p) => p.resolution === selectedVideoRes || p.id === selectedVideoRes);
        const resolvedTag = is2K ? '2K' : (is4K ? '4K' : selectedVideoRes);
        const directSourceVid =
          media.platform !== 'youtube'
            ? videoFormats.find((vf) => vf.isDirect && vf.url && vf.url.startsWith('http'))
            : undefined;
        matchVideo = {
          id: is2K ? 'tt-2k' : (is4K ? 'tt-4k' : `video-${selectedVideoRes}`),
          quality: preset ? preset.label : `${selectedVideoRes} Video`,
          resolution: resolvedTag,
          filesize: estimateVideoSizeLabel(resolvedTag, directSourceVid?.filesizeBytes),
          type: 'video',
          extension: 'mp4',
          url: directSourceVid?.url || '',
          dashAudioUrl: directSourceVid?.dashAudioUrl,
          isDirect: Boolean(directSourceVid?.url),
          needsResolution: !Boolean(directSourceVid?.url)
        };
      }

      onConfirmDownload(matchVideo);
    }
  };

  // Resilient thumbnail resolution for YouTube, TikTok, and Spotify
  const ytMatch = media.url?.match(/(?:youtube\.com\/(?:watch\?[^#]*v=|shorts\/|embed\/|live\/)|youtu\.be\/)([A-Za-z0-9_-]{11})/i);
  const resolvedThumbnail =
    media.thumbnail ||
    (ytMatch ? `https://i.ytimg.com/vi/${ytMatch[1]}/hqdefault.jpg` : '');

  // Resilient duration resolution
  const displayDuration =
    media.durationFormatted ||
    (media.duration && media.duration > 0
      ? formatDuration(media.duration)
      : (isSpotify || selectedType === 'audio' ? '03:30' : '01:00'));

  const hasTwitterAudio = isTwitter && audioFormats.length > 0;
  const hasInstagramAudio = !isInstagramServer2 || audioFormats.length > 0;
  const hasPinterestAudio = !isPinterestServer2 || audioFormats.length > 0;
  const hasFacebookAudio = !isFacebookServer2 || audioFormats.length > 0;
  const hideAudioTab =
    (isTwitter && !hasTwitterAudio) ||
    (isInstagramServer2 && !hasInstagramAudio) ||
    (isPinterestServer2 && !hasPinterestAudio) ||
    (isFacebookServer2 && !hasFacebookAudio);
  const effectiveType: MediaType = isSpotify ? 'audio' : hideAudioTab ? 'video' : selectedType;

  const activeStage: InstantModalStage = instantDownload ? instantStage : 'select';
  const lockDismiss = activeStage === 'processing';
  const handleDismiss = () => {
    if (lockDismiss) return;
    if (activeStage === 'completed' && onCompleteFinish) {
      onCompleteFinish();
      return;
    }
    onClose();
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-4 bg-black/75 overflow-y-auto"
      onClick={handleDismiss}
      role="dialog"
      aria-modal="true"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className={`relative w-full max-w-md sm:max-w-lg p-5 sm:p-6 shadow-2xl text-slate-900 dark:text-white max-h-[85vh] flex flex-col overflow-hidden my-auto dz-animate-scale ${
          isNew
            ? 'rounded-2xl bg-white dark:bg-[#1f2937] border border-slate-200 dark:border-slate-700'
            : 'rounded-3xl bg-white dark:bg-[#081530] border border-slate-200 dark:border-blue-500/30 shadow-slate-900/20 dark:shadow-black/95'
        }`}
      >
          {/* Header */}
          <div className={`flex items-center justify-between pb-3.5 border-b ${
            isNew ? 'border-slate-200 dark:border-slate-700' : 'border-slate-200 dark:border-blue-900/60'
          }`}>
            <div className="min-w-0 pr-2">
              <h2 className="text-base sm:text-lg font-bold text-slate-900 dark:text-white flex items-center gap-2">
                {activeStage === 'processing' ? (
                  <Zap className="w-4 h-4 text-emerald-500 dark:text-emerald-400 shrink-0" />
                ) : activeStage === 'completed' ? (
                  <CheckCircle2 className="w-4 h-4 text-emerald-500 dark:text-emerald-400 shrink-0" />
                ) : activeStage === 'error' ? (
                  <AlertCircle className="w-4 h-4 text-red-500 dark:text-red-400 shrink-0" />
                ) : instantDownload ? (
                  <Zap className="w-4 h-4 text-emerald-500 dark:text-emerald-400 shrink-0" />
                ) : (
                  <Sparkles className={`w-4 h-4 shrink-0 ${isNew ? 'text-blue-600 dark:text-blue-400' : 'text-sky-600 dark:text-cyan-400'}`} />
                )}
                <span className="truncate">
                  {activeStage === 'processing'
                    ? 'Memproses Unduhan Instan'
                    : activeStage === 'completed'
                      ? (instantCompletedLabel || 'Unduhan Selesai!')
                      : activeStage === 'error'
                        ? 'Unduhan Gagal'
                        : isTerabox
                          ? 'Siap Unduh File'
                          : isSpotify
                            ? 'Pilih Kualitas Audio'
                            : hideAudioTab
                              ? 'Pilih Resolusi Video'
                              : 'Pilih Format & Kualitas'}
                </span>
              </h2>
              <p className={`text-xs mt-0.5 ${isNew ? 'text-slate-500 dark:text-slate-400' : 'text-slate-500 dark:text-blue-200/70'}`}>
                {activeStage === 'processing'
                  ? 'Mengunduh & memverifikasi berkas media asli'
                  : activeStage === 'completed'
                    ? 'Berkas media asli terunduh & tersimpan di Riwayat'
                    : activeStage === 'error'
                      ? 'Terjadi kendala saat menyiapkan atau mengunduh berkas'
                      : isTerabox
                        ? 'File TeraBox akan diunduh sesuai berkas aslinya'
                        : isSpotify
                          ? 'Sesuaikan bitrate audio MP3 yang ingin disimpan'
                          : isTwitter
                            ? (hasTwitterAudio
                                ? 'Pilih resolusi video asli atau ekstrak audio MP3 dari postingan X'
                                : 'Menampilkan resolusi asli yang tersedia dari postingan X')
                            : isInstagramServer2
                              ? 'Menampilkan resolusi asli yang tersedia dari Instagram Server 2'
                              : isPinterestServer2
                                ? 'Menampilkan resolusi asli yang tersedia dari Pinterest Server 2'
                                : isFacebookServer2
                                  ? 'Pilih resolusi video asli atau audio MP3 dari Facebook Server 2'
                                  : instantDownload
                                    ? 'Unduh Instan aktif · Pilih kualitas lalu unduh langsung ke perangkat'
                                    : 'Sesuaikan resolusi video atau bitrate audio yang ingin disimpan'}
              </p>
            </div>
            {!lockDismiss && (
              <button
                type="button"
                onClick={handleDismiss}
                className="w-8 h-8 rounded-full bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white flex items-center justify-center border border-slate-200 dark:border-white/10 active:scale-90 transition-transform duration-150 cursor-pointer shrink-0"
                aria-label="Tutup panel format"
              >
                <X className="w-4 h-4" />
              </button>
            )}
          </div>

          {activeStage === 'processing' ? (
            <div className="py-5 space-y-5">
              {/* Compact Media Summary */}
              <div className={`flex items-center gap-3 p-3 rounded-2xl border ${
                isNew
                  ? 'bg-slate-50 dark:bg-[#111827] border-slate-200 dark:border-slate-700'
                  : 'bg-slate-50 dark:bg-[#0c1e42] border-slate-200 dark:border-blue-500/25'
              }`}>
                <div className="relative w-20 h-14 rounded-xl overflow-hidden bg-slate-200 dark:bg-slate-900 shrink-0 border border-slate-200 dark:border-white/10">
                  {isSpotify && (!resolvedThumbnail || resolvedThumbnail.includes('favicon')) ? (
                    <div className="w-full h-full flex items-center justify-center bg-black">
                      <div className="w-8 h-8 rounded-full bg-[#1DB954] flex items-center justify-center shadow-md">
                        <svg className="w-4 h-4 fill-black" viewBox="0 0 24 24">
                          <path d="M12 0C5.373 0 0 5.373 0 12s5.373 12 12 12 12-5.373 12-12S18.627 0 12 0zm5.508 17.308a.747.747 0 01-1.03.248c-2.82-1.723-6.37-2.113-10.55-1.158a.75.75 0 11-.336-1.462c4.57-1.043 8.49-.597 11.668 1.342.348.213.46.666.248 1.03zm1.47-3.268a.936.936 0 01-1.288.309c-3.227-1.984-8.147-2.557-11.964-1.398a.937.937 0 11-.548-1.792c4.364-1.325 9.79-.684 13.49 1.593.407.25.539.78.31 1.288zm.126-3.41c-3.863-2.294-10.244-2.507-13.935-1.386a1.124 1.124 0 01-.655-2.152c4.24-1.288 11.288-1.042 15.74 1.602a1.125 1.125 0 01-1.15 1.936z" />
                        </svg>
                      </div>
                    </div>
                  ) : resolvedThumbnail ? (
                    <img
                      src={resolvedThumbnail}
                      alt={media.title}
                      decoding="async"
                      referrerPolicy="no-referrer"
                      crossOrigin="anonymous"
                      className="w-full h-full object-cover"
                    />
                  ) : (
                    <div className="w-full h-full flex items-center justify-center bg-slate-800">
                      <Film className={`w-6 h-6 ${isNew ? 'text-blue-400' : 'text-cyan-400'}`} />
                    </div>
                  )}
                  {displayDuration && (
                    <span className="absolute bottom-1 right-1 px-1.5 py-0.5 rounded bg-black/85 text-[10px] font-mono font-semibold text-white">
                      {displayDuration}
                    </span>
                  )}
                </div>
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-1.5 flex-wrap">
                    <span className={`text-[10px] font-bold uppercase tracking-wider ${
                      isNew ? 'text-blue-600 dark:text-blue-400' : 'text-sky-600 dark:text-cyan-400'
                    }`}>
                      {media.platform}
                    </span>
                    {instantSelectedLabel && (
                      <span className="text-[10px] font-bold px-1.5 py-0.5 rounded bg-emerald-100 dark:bg-emerald-500/20 text-emerald-700 dark:text-emerald-300">
                        {instantSelectedLabel}
                      </span>
                    )}
                  </div>
                  <p className="text-xs sm:text-sm font-semibold text-slate-900 dark:text-white truncate mt-0.5">
                    {media.title || 'Tautan Media'}
                  </p>
                  <p className={`text-[11px] truncate ${isNew ? 'text-slate-500 dark:text-slate-400' : 'text-slate-500 dark:text-blue-200/60'}`}>
                    {media.author || 'Sedang Memproses'}
                  </p>
                </div>
              </div>

              {/* In-Place Progress Indicator */}
              <div className={`p-4 rounded-2xl border space-y-3 ${
                isNew
                  ? 'bg-slate-50 dark:bg-[#111827] border-slate-200 dark:border-slate-700'
                  : 'bg-slate-50 dark:bg-[#050e24] border-slate-200 dark:border-blue-900/60'
              }`}>
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2.5 min-w-0">
                    <Loader2 className={`w-5 h-5 animate-spin shrink-0 ${isNew ? 'text-blue-600 dark:text-blue-400' : 'text-sky-600 dark:text-cyan-400'}`} />
                    <span className="text-xs sm:text-sm font-semibold text-slate-800 dark:text-slate-100 truncate">
                      {instantStatusText || 'Mengambil hasil dari server...'}
                    </span>
                  </div>
                  <span className={`text-xs sm:text-sm font-extrabold font-mono shrink-0 ${
                    isNew ? 'text-blue-600 dark:text-blue-400' : 'text-sky-600 dark:text-cyan-400'
                  }`}>
                    {Math.max(0, Math.min(100, Math.round(instantProgress)))}%
                  </span>
                </div>

                <div className="w-full h-3 rounded-full bg-slate-200 dark:bg-slate-800/90 overflow-hidden p-0.5">
                  <div
                    className={`h-full rounded-full transition-all duration-200 ${
                      isNew ? 'bg-blue-600 dark:bg-blue-500' : 'bg-gradient-to-r from-blue-600 via-cyan-500 to-emerald-400'
                    }`}
                    style={{ width: `${Math.max(4, Math.min(100, instantProgress))}%` }}
                  />
                </div>

                <p className="text-[11px] text-slate-500 dark:text-slate-400 text-center">
                  Berkas media asli diverifikasi lalu disimpan otomatis ke perangkat Anda.
                </p>
              </div>
            </div>
          ) : activeStage === 'completed' ? (
            (() => {
              const effectiveSong: SongInfo | null = instantSongInfo || media.songInfo || null;
              const statsExt = (instantFileStats?.extension || 'mp4').toUpperCase();
              const statsRes = instantFileStats?.resolution || instantSelectedLabel || '-';
              const statsSize = instantFileStats?.filesize || '-';
              const statsElapsed = instantFileStats?.elapsedSec ? `${instantFileStats.elapsedSec} dtk` : null;

              return (
                <div className="overflow-y-auto max-h-[75vh] pr-1 py-3 space-y-3.5">
                  {/* Completion Banner */}
                  <div className="flex items-center gap-3 p-3.5 rounded-2xl bg-emerald-50/90 dark:bg-emerald-500/10 border border-emerald-200 dark:border-emerald-400/30">
                    <div className="w-11 h-11 rounded-2xl bg-emerald-500/15 dark:bg-emerald-400/20 border border-emerald-300 dark:border-emerald-400/40 flex items-center justify-center text-emerald-600 dark:text-emerald-400 shrink-0">
                      <CheckCircle2 className="w-6 h-6 stroke-[2.3]" />
                    </div>
                    <div className="min-w-0 flex-1">
                      <h3 className="text-sm sm:text-base font-extrabold text-slate-900 dark:text-white leading-tight">
                        {instantCompletedLabel || 'Media Berhasil Diunduh!'}
                      </h3>
                      <p className="text-xs font-medium text-slate-600 dark:text-slate-300 truncate mt-0.5">
                        {media.title || 'Media berhasil disimpan ke perangkat'}
                      </p>
                      {media.author && (
                        <p className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
                          {media.author} · <span className="uppercase">{media.platform}</span>
                        </p>
                      )}
                    </div>
                  </div>

                  {/* Downloaded File Statistics */}
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                    <div className={`p-2.5 rounded-xl border text-center ${isNew ? 'bg-slate-50 dark:bg-[#111827] border-slate-200 dark:border-slate-700' : 'bg-slate-50 dark:bg-[#0c1e42] border-slate-200/80 dark:border-blue-500/20'}`}>
                      <span className="text-[10px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400 block">
                        Kualitas
                      </span>
                      <span className="text-xs font-extrabold text-slate-900 dark:text-white mt-0.5 block truncate">
                        {statsRes}
                      </span>
                    </div>
                    <div className={`p-2.5 rounded-xl border text-center ${isNew ? 'bg-slate-50 dark:bg-[#111827] border-slate-200 dark:border-slate-700' : 'bg-slate-50 dark:bg-[#0c1e42] border-slate-200/80 dark:border-blue-500/20'}`}>
                      <span className="text-[10px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400 block">
                        Ukuran File
                      </span>
                      <span className={`text-xs font-extrabold font-mono mt-0.5 block truncate ${isNew ? 'text-blue-600 dark:text-blue-400' : 'text-sky-600 dark:text-cyan-400'}`}>
                        {statsSize}
                      </span>
                    </div>
                    <div className={`p-2.5 rounded-xl border text-center ${isNew ? 'bg-slate-50 dark:bg-[#111827] border-slate-200 dark:border-slate-700' : 'bg-slate-50 dark:bg-[#0c1e42] border-slate-200/80 dark:border-blue-500/20'}`}>
                      <span className="text-[10px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400 block">
                        Format
                      </span>
                      <span className="text-xs font-extrabold font-mono text-slate-900 dark:text-white mt-0.5 inline-flex items-center gap-1">
                        <FileCheck className="w-3 h-3 text-emerald-500" />
                        {statsExt}
                      </span>
                    </div>
                    <div className={`p-2.5 rounded-xl border text-center ${isNew ? 'bg-slate-50 dark:bg-[#111827] border-slate-200 dark:border-slate-700' : 'bg-slate-50 dark:bg-[#0c1e42] border-slate-200/80 dark:border-blue-500/20'}`}>
                      <span className="text-[10px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400 block">
                        {statsElapsed ? 'Waktu Proses' : 'Durasi'}
                      </span>
                      <span className="text-xs font-extrabold font-mono text-slate-900 dark:text-white mt-0.5 inline-flex items-center gap-1">
                        <Clock className={`w-3 h-3 ${isNew ? 'text-blue-500 dark:text-blue-400' : 'text-sky-500 dark:text-cyan-400'}`} />
                        {statsElapsed || displayDuration || '-'}
                      </span>
                    </div>
                  </div>

                  {/* Media Engagement Statistics */}
                  <div className={`grid grid-cols-3 divide-x rounded-2xl border ${
                    isNew
                      ? 'divide-slate-200 dark:divide-slate-700 bg-slate-50 dark:bg-[#111827] border-slate-200 dark:border-slate-700'
                      : 'divide-slate-200 dark:divide-blue-800/60 bg-slate-50/90 dark:bg-[#091635]/90 border-slate-200 dark:border-blue-500/20'
                  }`}>
                    <div className="py-2.5 px-2 flex flex-col items-center text-center gap-0.5">
                      <span className="inline-flex items-center gap-1 text-[10px] font-semibold text-slate-500 dark:text-slate-400">
                        <Eye className={`w-3 h-3 ${isNew ? 'text-blue-600 dark:text-blue-400' : 'text-sky-600 dark:text-cyan-400'}`} />
                        Views
                      </span>
                      <span className="text-xs sm:text-sm font-extrabold tabular-nums text-slate-900 dark:text-white">
                        {formatCount(media.views)}
                      </span>
                    </div>
                    <div className="py-2.5 px-2 flex flex-col items-center text-center gap-0.5">
                      <span className="inline-flex items-center gap-1 text-[10px] font-semibold text-slate-500 dark:text-slate-400">
                        <Heart className="w-3 h-3 text-rose-500 dark:text-rose-400" />
                        Like
                      </span>
                      <span className="text-xs sm:text-sm font-extrabold tabular-nums text-slate-900 dark:text-white">
                        {formatCount(media.likes)}
                      </span>
                    </div>
                    <div className="py-2.5 px-2 flex flex-col items-center text-center gap-0.5">
                      <span className="inline-flex items-center gap-1 text-[10px] font-semibold text-slate-500 dark:text-slate-400">
                        <MessageCircle className="w-3 h-3 text-amber-500 dark:text-amber-400" />
                        Komen
                      </span>
                      <span className="text-xs sm:text-sm font-extrabold tabular-nums text-slate-900 dark:text-white">
                        {formatCount(media.comments)}
                      </span>
                    </div>
                  </div>

                  {/* Unified Video Audio Song Recognition Card */}
                  <div className={`p-3.5 rounded-2xl border space-y-2 ${
                    isNew
                      ? 'bg-slate-50 dark:bg-[#111827] border-slate-200 dark:border-slate-700'
                      : 'bg-gradient-to-br from-sky-50/90 via-indigo-50/60 to-cyan-50/80 dark:from-[#0c1e45] dark:via-[#0b193c] dark:to-[#081b38] border-sky-200/90 dark:border-cyan-500/25'
                  }`}>
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-1.5">
                        <Music className={`w-3.5 h-3.5 ${isNew ? 'text-blue-600 dark:text-blue-400' : 'text-sky-600 dark:text-cyan-400'}`} />
                        <span className={`text-[11px] font-extrabold uppercase tracking-wider ${isNew ? 'text-blue-600 dark:text-blue-400' : 'text-sky-700 dark:text-cyan-300'}`}>
                          Lagu dari Isi Video
                        </span>
                      </div>
                      {!instantSongLoading && onRetrySongDetect && (
                        <button
                          type="button"
                          onClick={onRetrySongDetect}
                          className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-lg border text-[10px] font-bold cursor-pointer transition-colors ${
                            isNew
                              ? 'bg-white dark:bg-[#1f2937] hover:bg-slate-100 dark:hover:bg-slate-800 border-slate-200 dark:border-slate-700 text-blue-600 dark:text-blue-400'
                              : 'bg-white/80 dark:bg-slate-900/60 hover:bg-white dark:hover:bg-slate-800 border-sky-200 dark:border-cyan-500/30 text-sky-700 dark:text-cyan-300'
                          }`}
                        >
                          <RefreshCw className="w-2.5 h-2.5" />
                          <span>Pindai Audio</span>
                        </button>
                      )}
                    </div>

                    {instantSongLoading ? (
                      <div className="flex items-center gap-2.5 py-1">
                        <Loader2 className={`w-4 h-4 animate-spin shrink-0 ${isNew ? 'text-blue-600 dark:text-blue-400' : 'text-sky-600 dark:text-cyan-400'}`} />
                        <span className="text-xs font-medium text-slate-600 dark:text-slate-300">
                          Mengenali judul lagu dari isi audio video...
                        </span>
                      </div>
                    ) : effectiveSong?.status === 'detected' && effectiveSong.title ? (
                      <div className="flex items-center gap-3">
                        {effectiveSong.cover ? (
                          <img
                            src={effectiveSong.cover}
                            alt={effectiveSong.title}
                            referrerPolicy="no-referrer"
                            className="w-11 h-11 rounded-xl object-cover border border-slate-200 dark:border-white/15 shrink-0"
                          />
                        ) : (
                          <div className={`w-11 h-11 rounded-xl flex items-center justify-center text-white shrink-0 shadow-sm ${
                            isNew ? 'bg-blue-600' : 'bg-gradient-to-br from-sky-500 to-cyan-500'
                          }`}>
                            <Disc className="w-5 h-5" />
                          </div>
                        )}
                        <div className="min-w-0 flex-1">
                          <p className="text-xs sm:text-sm font-extrabold text-slate-900 dark:text-white truncate">
                            {effectiveSong.title}
                          </p>
                          <p className="text-[11px] font-medium text-slate-600 dark:text-slate-300 truncate">
                            {effectiveSong.artist || 'Artis Tidak Diketahui'}
                            {effectiveSong.album ? ` · ${effectiveSong.album}` : ''}
                          </p>
                          <span className="inline-block mt-1 px-1.5 py-0.5 rounded bg-emerald-100/90 dark:bg-emerald-500/20 text-[10px] font-bold text-emerald-700 dark:text-emerald-300">
                            {effectiveSong.method === 'audio-content'
                              ? 'Terdeteksi dari Audio Video'
                              : effectiveSong.method === 'catalog'
                                ? 'Terverifikasi Katalog'
                                : 'Dari Metadata Lagu'}
                          </span>
                        </div>
                      </div>
                    ) : (
                      <p className="text-xs text-slate-600 dark:text-slate-300/90 leading-relaxed">
                        {effectiveSong?.status === 'no_song'
                          ? (effectiveSong.reason || 'Tidak ada lagu terdeteksi (audio original atau percakapan).')
                          : effectiveSong?.reason || 'Judul lagu belum terdeteksi. Klik "Pindai Audio" untuk memindai isi video.'}
                      </p>
                    )}
                  </div>

                  <button
                    type="button"
                    onClick={handleDismiss}
                    className={`w-full py-3.5 text-white font-bold text-sm active:scale-[0.98] transition-transform cursor-pointer ${
                      isNew
                        ? 'rounded-xl bg-emerald-600 hover:bg-emerald-500'
                        : 'rounded-full bg-gradient-to-r from-emerald-500 to-cyan-500 hover:from-emerald-400 hover:to-cyan-400 shadow-lg shadow-emerald-500/25'
                    }`}
                  >
                    Selesai &amp; Tutup
                  </button>
                </div>
              );
            })()
          ) : activeStage === 'error' ? (
            <div className="py-5 space-y-4">
              <div className="p-4 rounded-2xl bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-500/30 flex items-start gap-3">
                <AlertCircle className="w-5 h-5 text-red-600 dark:text-red-400 shrink-0 mt-0.5" />
                <div className="min-w-0 space-y-1">
                  <h3 className="text-sm font-bold text-red-800 dark:text-red-200">
                    Gagal Memproses Unduhan Instan
                  </h3>
                  <p className="text-xs text-red-700 dark:text-red-300/90 leading-relaxed break-words">
                    {instantError || 'Terjadi kesalahan saat mengunduh media. Silakan coba resolusi atau server lain.'}
                  </p>
                </div>
              </div>

              <div className="flex items-center gap-2.5">
                <button
                  type="button"
                  onClick={() => onBackToFormatSelect?.()}
                  className={`flex-1 py-3.5 px-4 text-white font-bold text-xs sm:text-sm flex items-center justify-center gap-2 active:scale-[0.98] transition-transform cursor-pointer ${
                    isNew
                      ? 'rounded-xl bg-blue-600 hover:bg-blue-700'
                      : 'rounded-full bg-gradient-to-r from-blue-600 to-cyan-500 hover:from-blue-500 hover:to-cyan-400 shadow-md shadow-blue-600/25'
                  }`}
                >
                  <RotateCcw className="w-4 h-4" />
                  <span>Pilih Kualitas Lain</span>
                </button>
                <button
                  type="button"
                  onClick={onClose}
                  className={`py-3.5 px-5 font-bold text-xs sm:text-sm border active:scale-[0.98] transition-transform cursor-pointer ${
                    isNew
                      ? 'rounded-xl bg-slate-100 hover:bg-slate-200 dark:bg-[#111827] dark:hover:bg-slate-800 text-slate-700 dark:text-slate-200 border-slate-200 dark:border-slate-700'
                      : 'rounded-full bg-slate-100 hover:bg-slate-200 dark:bg-[#0c1e42] dark:hover:bg-[#132a5c] text-slate-700 dark:text-slate-200 border-slate-200 dark:border-blue-500/30'
                  }`}
                >
                  Tutup
                </button>
              </div>
            </div>
          ) : (
          <>
          {/* Scrollable Content */}
          <div className="overflow-y-auto space-y-4 py-3.5 pr-1">
            {/* Media Preview Card */}
            <div className={`flex items-center gap-3 p-3 rounded-2xl border ${
              isNew
                ? 'bg-slate-50 dark:bg-[#111827] border-slate-200 dark:border-slate-700'
                : 'bg-slate-50 dark:bg-[#0c1e42] border-slate-200 dark:border-blue-500/25'
            }`}>
              <div className="relative w-20 h-14 rounded-xl overflow-hidden bg-slate-200 dark:bg-slate-900 shrink-0 border border-slate-200 dark:border-white/10">
                {isSpotify && (!resolvedThumbnail || resolvedThumbnail.includes('favicon')) ? (
                  <div className="w-full h-full flex items-center justify-center bg-black">
                    <div className="w-8 h-8 rounded-full bg-[#1DB954] flex items-center justify-center shadow-md">
                      <svg className="w-4 h-4 fill-black" viewBox="0 0 24 24">
                        <path d="M12 0C5.373 0 0 5.373 0 12s5.373 12 12 12 12-5.373 12-12S18.627 0 12 0zm5.508 17.308a.747.747 0 01-1.03.248c-2.82-1.723-6.37-2.113-10.55-1.158a.75.75 0 11-.336-1.462c4.57-1.043 8.49-.597 11.668 1.342.348.213.46.666.248 1.03zm1.47-3.268a.936.936 0 01-1.288.309c-3.227-1.984-8.147-2.557-11.964-1.398a.937.937 0 11-.548-1.792c4.364-1.325 9.79-.684 13.49 1.593.407.25.539.78.31 1.288zm.126-3.41c-3.863-2.294-10.244-2.507-13.935-1.386a1.124 1.124 0 01-.655-2.152c4.24-1.288 11.288-1.042 15.74 1.602a1.125 1.125 0 01-1.15 1.936z" />
                      </svg>
                    </div>
                  </div>
                ) : resolvedThumbnail ? (
                  <img
                    src={resolvedThumbnail}
                    alt={media.title}
                    decoding="async"
                    referrerPolicy="no-referrer"
                    crossOrigin="anonymous"
                    className="w-full h-full object-cover"
                    onError={(e) => {
                      const img = e.currentTarget;
                      if (ytMatch && !img.src.includes('mqdefault') && !img.dataset.ytMq) {
                        img.dataset.ytMq = '1';
                        img.src = `https://i.ytimg.com/vi/${ytMatch[1]}/mqdefault.jpg`;
                      } else if (!img.dataset.localFallback) {
                        img.dataset.localFallback = '1';
                        img.src = '/banner_dz.png';
                      } else if (!img.dataset.cdnFallback) {
                        img.dataset.cdnFallback = '1';
                        img.src = 'https://cdn.jsdelivr.net/gh/asahichanID/media@main/banner_dz.png';
                      }
                    }}
                  />
                ) : (
                  <div className="w-full h-full flex items-center justify-center bg-slate-800">
                    <Film className={`w-6 h-6 ${isNew ? 'text-blue-400' : 'text-cyan-400'}`} />
                  </div>
                )}
                {displayDuration && (
                  <span className="absolute bottom-1 right-1 px-1.5 py-0.5 rounded bg-black/85 text-[10px] font-mono font-semibold text-white shadow-xs">
                    {displayDuration}
                  </span>
                )}
              </div>
              <div className="min-w-0 flex-1">
                <span className={`text-[10px] font-bold uppercase tracking-wider block ${
                  isNew ? 'text-blue-600 dark:text-blue-400' : 'text-sky-600 dark:text-cyan-400'
                }`}>
                  {media.platform}
                </span>
                <p className="text-xs sm:text-sm font-semibold text-slate-900 dark:text-white truncate">
                  {media.title || 'Tautan Media'}
                </p>
                <p className={`text-[11px] truncate mt-0.5 ${isNew ? 'text-slate-500 dark:text-slate-400' : 'text-slate-500 dark:text-blue-200/60'}`}>
                  {media.author || 'Konten Siap Unduh'}
                </p>
              </div>
            </div>

            {/* Segmented Type Switcher: Hidden for TeraBox (files), Spotify (audio only), and silent videos */}
            {!isTerabox && !isSpotify && !hideAudioTab && (
              <div>
                <label className="text-xs font-semibold text-slate-700 dark:text-slate-300 mb-2 block">
                  Tipe Unduhan
                </label>
                <div className={`grid grid-cols-2 gap-2 p-1 rounded-xl border ${
                  isNew
                    ? 'bg-slate-100 dark:bg-[#111827] border-slate-200 dark:border-slate-700'
                    : 'rounded-2xl bg-slate-100 dark:bg-[#050e24] border-slate-200 dark:border-blue-900/60'
                }`}>
                  <button
                    type="button"
                    onClick={() => onChangeType('video')}
                    className={`py-2.5 px-3 rounded-lg flex items-center justify-center gap-2 text-xs sm:text-sm font-bold transition-colors duration-150 cursor-pointer ${
                      selectedType === 'video'
                        ? isNew
                          ? 'bg-blue-600 text-white'
                          : 'rounded-xl bg-blue-600 text-white shadow-md shadow-blue-600/30 ring-1 ring-cyan-400'
                        : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                    }`}
                  >
                    <Video className="w-4 h-4" />
                    <span>Video (MP4)</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => onChangeType('audio')}
                    className={`py-2.5 px-3 rounded-lg flex items-center justify-center gap-2 text-xs sm:text-sm font-bold transition-colors duration-150 cursor-pointer ${
                      selectedType === 'audio'
                        ? isNew
                          ? 'bg-emerald-600 text-white'
                          : 'rounded-xl bg-emerald-600 text-white shadow-md shadow-emerald-600/30 ring-1 ring-emerald-400'
                        : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                    }`}
                  >
                    <Music className="w-4 h-4" />
                    <span>Audio (MP3)</span>
                  </button>
                </div>
              </div>
            )}

            {/* Quality / File Info Content */}
            {isTerabox ? (
              <div className={`p-3.5 rounded-2xl border text-xs text-slate-600 dark:text-slate-300 ${
                isNew
                  ? 'bg-slate-50 dark:bg-[#111827] border-slate-200 dark:border-slate-700'
                  : 'bg-slate-50 dark:bg-[#0c1a3a]/70 border-slate-200 dark:border-blue-900/60'
              }`}>
                TeraBox mengunduh berkas asli langsung dari cloud tanpa opsi pemilihan resolusi.
              </div>
            ) : effectiveType === 'video' ? (
              <div>
                <label className="text-xs font-semibold text-slate-700 dark:text-slate-300 mb-2 block">
                  {isTwitter
                    ? 'Resolusi Asli Tersedia (Server 2)'
                    : isYouTubeServer2
                      ? 'Resolusi Tersedia (YouTube Server 2)'
                      : isInstagramServer2
                        ? 'Resolusi Tersedia (Instagram Server 2)'
                        : isPinterestServer2
                          ? 'Resolusi Tersedia (Pinterest Server 2)'
                          : isFacebookServer2
                            ? 'Resolusi Tersedia (Facebook Server 2)'
                            : 'Pilih Resolusi Video'}
                </label>
                <div className="grid grid-cols-2 gap-2">
                  {isTwitter
                    ? videoFormats.map((fmt) => {
                        const resLabel = fmt.resolution || 'HD';
                        const activeRes = isSelectedOriginal
                          ? 'Original'
                          : videoFormats.some(
                              (vf) => (vf.resolution || '').toLowerCase() === selectedVideoRes.toLowerCase()
                            )
                            ? selectedVideoRes
                            : (videoFormats[0]?.resolution || '');
                        const isSelected = !isSelectedOriginal && resLabel.toLowerCase() === activeRes.toLowerCase();
                        const dimMatch = fmt.quality.match(/\(([^)]+)\)/);
                        const estSz = estimateVideoSizeLabel(resLabel, fmt.filesizeBytes) || fmt.filesize;
                        const detailText = dimMatch
                          ? `${dimMatch[1]}${estSz ? ` · ${estSz}` : ''}`
                          : (estSz || 'Stream Asli MP4');
                        return (
                          <button
                            key={fmt.id}
                            type="button"
                            onClick={() => onSelectVideoRes(resLabel)}
                            className={`p-3 rounded-xl border text-left transition-colors duration-150 active:scale-[0.98] cursor-pointer relative ${
                              isSelected
                                ? isNew
                                  ? 'bg-blue-50 dark:bg-blue-900/30 border-blue-500 dark:border-blue-400'
                                  : 'rounded-2xl bg-sky-50 dark:bg-[#102450] border-sky-500 dark:border-cyan-400 ring-1 ring-sky-500/40 dark:ring-cyan-400/50 shadow-md shadow-sky-500/15 dark:shadow-cyan-500/20'
                                : isNew
                                  ? 'bg-slate-50 dark:bg-[#111827] border-slate-200 dark:border-slate-700 hover:border-slate-300 dark:hover:border-slate-600'
                                  : 'rounded-2xl bg-slate-50 dark:bg-[#0c1a3a]/70 border-slate-200 dark:border-blue-900/60 hover:border-sky-400 dark:hover:border-blue-600/60 hover:bg-slate-100 dark:hover:bg-[#0c1e42]'
                            }`}
                          >
                            <div className="flex items-center justify-between">
                              <span className="text-xs sm:text-sm font-bold text-slate-900 dark:text-white">
                                {resLabel}
                              </span>
                              {isSelected && (
                                <div className={`w-4 h-4 rounded-full flex items-center justify-center ${
                                  isNew ? 'bg-blue-600 text-white' : 'bg-sky-600 dark:bg-cyan-400 text-white dark:text-black'
                                }`}>
                                  <Check className="w-2.5 h-2.5 stroke-[3]" />
                                </div>
                              )}
                            </div>
                            <span className={`text-[11px] block mt-1 truncate ${isNew ? 'text-slate-500 dark:text-slate-400' : 'text-slate-500 dark:text-blue-200/70'}`}>
                              {detailText}
                            </span>
                          </button>
                        );
                      })
                    : (isYouTubeServer2 || isInstagramServer2 || isPinterestServer2 || isFacebookServer2)
                      ? videoFormats.map((fmt) => {
                          const resLabel = fmt.resolution || 'HD';
                          const activeResTarget = isInstagramServer2
                            ? activeInstagramRes
                            : isPinterestServer2
                              ? activePinterestRes
                              : isFacebookServer2
                                ? activeFacebookRes
                                : activeYoutubeRes;
                          const isSelected = !isSelectedOriginal && isSameResolution(resLabel, activeResTarget);
                          const baseTierText =
                            resLabel === '4K' ? 'Ultra 4K'
                              : resLabel === '2K' ? '2K QHD'
                              : resLabel === '1080p' ? 'Full HD'
                              : resLabel === '720p' ? 'HD'
                              : resLabel === '640p' ? 'HD'
                              : resLabel === '540p' ? 'qHD'
                              : resLabel === '480p' ? 'SD'
                              : resLabel === '360p' ? 'Ringan'
                              : resLabel === '240p' ? 'Hemat Data'
                              : (fmt.quality || 'MP4 Video');
                          const estSz = estimateVideoSizeLabel(resLabel, fmt.filesizeBytes) || fmt.filesize;
                          const badgeText = estSz ? `${baseTierText} · ${estSz}` : baseTierText;
                          return (
                            <button
                              key={fmt.id}
                              type="button"
                              onClick={() => onSelectVideoRes(resLabel)}
                              className={`p-3 rounded-xl border text-left transition-colors duration-150 active:scale-[0.98] cursor-pointer relative ${
                                isSelected
                                  ? isNew
                                    ? 'bg-blue-50 dark:bg-blue-900/30 border-blue-500 dark:border-blue-400'
                                    : 'rounded-2xl bg-sky-50 dark:bg-[#102450] border-sky-500 dark:border-cyan-400 ring-1 ring-sky-500/40 dark:ring-cyan-400/50 shadow-md shadow-sky-500/15 dark:shadow-cyan-500/20'
                                  : isNew
                                    ? 'bg-slate-50 dark:bg-[#111827] border-slate-200 dark:border-slate-700 hover:border-slate-300 dark:hover:border-slate-600'
                                    : 'rounded-2xl bg-slate-50 dark:bg-[#0c1a3a]/70 border-slate-200 dark:border-blue-900/60 hover:border-sky-400 dark:hover:border-blue-600/60 hover:bg-slate-100 dark:hover:bg-[#0c1e42]'
                              }`}
                            >
                              <div className="flex items-center justify-between">
                                <span className="text-xs sm:text-sm font-bold text-slate-900 dark:text-white">
                                  {resLabel}
                                </span>
                                {isSelected && (
                                  <div className={`w-4 h-4 rounded-full flex items-center justify-center ${
                                    isNew ? 'bg-blue-600 text-white' : 'bg-sky-600 dark:bg-cyan-400 text-white dark:text-black'
                                  }`}>
                                    <Check className="w-2.5 h-2.5 stroke-[3]" />
                                  </div>
                                )}
                              </div>
                              <span className={`text-[11px] block mt-1 truncate ${isNew ? 'text-slate-500 dark:text-slate-400' : 'text-slate-500 dark:text-blue-200/70'}`}>
                                {badgeText}
                              </span>
                            </button>
                          );
                        })
                    : videoPresets.map((preset) => {
                        const isSelected = selectedVideoRes === preset.resolution;
                        const matchedRaw = videoFormats.find((vf) => isSameResolution(vf.resolution || '', preset.resolution));
                        const estSz = estimateVideoSizeLabel(preset.resolution, matchedRaw?.filesizeBytes);
                        return (
                          <button
                            key={preset.id}
                            type="button"
                            onClick={() => onSelectVideoRes(preset.resolution)}
                            className={`p-3 rounded-xl border text-left transition-colors duration-150 active:scale-[0.98] cursor-pointer relative ${
                              isSelected
                                ? isNew
                                  ? 'bg-blue-50 dark:bg-blue-900/30 border-blue-500 dark:border-blue-400'
                                  : 'rounded-2xl bg-sky-50 dark:bg-[#102450] border-sky-500 dark:border-cyan-400 ring-1 ring-sky-500/40 dark:ring-cyan-400/50 shadow-md shadow-sky-500/15 dark:shadow-cyan-500/20'
                                : isNew
                                  ? 'bg-slate-50 dark:bg-[#111827] border-slate-200 dark:border-slate-700 hover:border-slate-300 dark:hover:border-slate-600'
                                  : 'rounded-2xl bg-slate-50 dark:bg-[#0c1a3a]/70 border-slate-200 dark:border-blue-900/60 hover:border-sky-400 dark:hover:border-blue-600/60 hover:bg-slate-100 dark:hover:bg-[#0c1e42]'
                            }`}
                          >
                            <div className="flex items-center justify-between">
                              <span className="text-xs sm:text-sm font-bold text-slate-900 dark:text-white">
                                {preset.resolution}
                              </span>
                              {isSelected && (
                                <div className={`w-4 h-4 rounded-full flex items-center justify-center ${
                                  isNew ? 'bg-blue-600 text-white' : 'bg-sky-600 dark:bg-cyan-400 text-white dark:text-black'
                                }`}>
                                  <Check className="w-2.5 h-2.5 stroke-[3]" />
                                </div>
                              )}
                            </div>
                            <span className={`text-[11px] block mt-1 truncate ${isNew ? 'text-slate-500 dark:text-slate-400' : 'text-slate-500 dark:text-blue-200/70'}`}>
                              {estSz ? `${preset.badge} · ${estSz}` : preset.badge}
                            </span>
                          </button>
                        );
                      })}

                  {/* Selectable "Original" Video Option (All Platforms — raw native source without re-encoding) */}
                  {(() => {
                    const usesNativeList = isTwitter || isYouTubeServer2 || isInstagramServer2 || isPinterestServer2 || isFacebookServer2;
                    const itemCount = usesNativeList ? videoFormats.length : videoPresets.length;
                    const spanFull = itemCount % 2 === 0;
                    const topFmt = videoFormats[0];
                    const origEstSz = topFmt
                      ? (estimateVideoSizeLabel(topFmt.resolution || '1080p', topFmt.filesizeBytes) || topFmt.filesize)
                      : undefined;
                    return (
                      <button
                        type="button"
                        onClick={() => onSelectVideoRes('Original')}
                        className={`${spanFull ? 'col-span-2 ' : ''}p-3 rounded-xl border text-left transition-colors duration-150 active:scale-[0.98] cursor-pointer relative ${
                          isSelectedOriginal
                            ? isNew
                              ? 'bg-emerald-50 dark:bg-emerald-950/40 border-emerald-500 dark:border-emerald-400'
                              : 'rounded-2xl bg-emerald-50 dark:bg-[#0d2b2a] border-emerald-500 dark:border-emerald-400 ring-1 ring-emerald-500/40 dark:ring-emerald-400/50 shadow-md shadow-emerald-500/15 dark:shadow-emerald-500/20'
                            : isNew
                              ? 'bg-slate-50 dark:bg-[#111827] border-slate-200 dark:border-slate-700 hover:border-slate-300 dark:hover:border-slate-600'
                              : 'rounded-2xl bg-slate-50 dark:bg-[#0c1a3a]/70 border-slate-200 dark:border-blue-900/60 hover:border-emerald-400 dark:hover:border-emerald-500/60 hover:bg-slate-100 dark:hover:bg-[#0c1e42]'
                        }`}
                      >
                        <div className="flex items-center justify-between gap-1.5">
                          <div className="flex items-center gap-1.5 min-w-0">
                            <ShieldCheck className={`w-3.5 h-3.5 shrink-0 ${isSelectedOriginal ? 'text-emerald-600 dark:text-emerald-400' : 'text-slate-500 dark:text-emerald-400/80'}`} />
                            <span className="text-xs sm:text-sm font-bold text-slate-900 dark:text-white truncate">
                              Original
                            </span>
                            <span className="text-[10px] font-semibold px-1.5 py-0.5 rounded bg-emerald-100 dark:bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-400/30 shrink-0">
                              Asli
                            </span>
                          </div>
                          {isSelectedOriginal && (
                            <div className="w-4 h-4 rounded-full bg-emerald-600 dark:bg-emerald-400 text-white dark:text-black flex items-center justify-center shrink-0">
                              <Check className="w-2.5 h-2.5 stroke-[3]" />
                            </div>
                          )}
                        </div>
                        <span className={`text-[11px] block mt-1 truncate ${isNew ? 'text-slate-500 dark:text-slate-400' : 'text-slate-500 dark:text-blue-200/70'}`}>
                          {`Tanpa encode · Kualitas & FPS asli${origEstSz ? ` · ${origEstSz}` : ''}`}
                        </span>
                      </button>
                    );
                  })()}
                </div>
              </div>
            ) : (
              <div>
                <label className="text-xs font-semibold text-slate-700 dark:text-slate-300 mb-2 block">
                  Pilih Bitrate Audio
                </label>
                <div className="space-y-2">
                  {audioPresets.map((preset) => {
                    const isSelected = selectedAudioQuality === preset.id;
                    const estSize = calcAudioMb(Number(preset.id));
                    return (
                      <button
                        key={preset.id}
                        type="button"
                        onClick={() => onSelectAudioQuality(preset.id)}
                        className={`w-full p-3 rounded-xl border text-left flex items-center justify-between transition-colors duration-150 active:scale-[0.98] cursor-pointer ${
                          isSelected
                            ? isNew
                              ? 'bg-emerald-50 dark:bg-emerald-950/40 border-emerald-500 dark:border-emerald-400'
                              : 'rounded-2xl bg-emerald-50 dark:bg-[#0f2d2b] border-emerald-500 dark:border-emerald-400 ring-1 ring-emerald-500/40 dark:ring-emerald-400/50 shadow-md shadow-emerald-500/15 dark:shadow-emerald-500/20'
                            : isNew
                              ? 'bg-slate-50 dark:bg-[#111827] border-slate-200 dark:border-slate-700 hover:border-slate-300 dark:hover:border-slate-600'
                              : 'rounded-2xl bg-slate-50 dark:bg-[#0c1a3a]/70 border-slate-200 dark:border-blue-900/60 hover:border-emerald-400 dark:hover:border-emerald-600/60 hover:bg-slate-100 dark:hover:bg-[#0c1e42]'
                        }`}
                      >
                        <div className="flex items-center gap-3">
                          <div className={`w-8 h-8 rounded-xl flex items-center justify-center ${isSelected ? 'bg-emerald-500 text-white dark:text-black' : 'bg-slate-200 dark:bg-slate-800 text-slate-600 dark:text-slate-300'}`}>
                            <Disc className="w-4 h-4" />
                          </div>
                          <div>
                            <span className="text-xs sm:text-sm font-bold text-slate-900 dark:text-white block">
                              {preset.label}
                            </span>
                            <span className="text-[11px] text-emerald-600 dark:text-emerald-400/90 block">
                              {preset.badge}{estSize ? ` · ${estSize}` : ''}
                            </span>
                          </div>
                        </div>
                        {isSelected && (
                          <div className="w-5 h-5 rounded-full bg-emerald-500 dark:bg-emerald-400 text-white dark:text-black flex items-center justify-center">
                            <Check className="w-3 h-3 stroke-[3]" />
                          </div>
                        )}
                      </button>
                    );
                  })}
                </div>
              </div>
            )}
          </div>

          {/* Confirm Button */}
          <div className={`pt-3 border-t ${isNew ? 'border-slate-200 dark:border-slate-700' : 'border-slate-200 dark:border-blue-900/60'}`}>
            <button
              type="button"
              disabled={isDownloading}
              onClick={handleStartDownload}
              className={`w-full text-white font-bold text-sm sm:text-base flex items-center justify-center gap-2 active:scale-[0.98] transition-colors duration-150 cursor-pointer disabled:opacity-50 ${
                isNew
                  ? instantDownload
                    ? 'py-3.5 rounded-xl bg-emerald-600 hover:bg-emerald-500'
                    : 'py-3.5 rounded-xl bg-blue-600 hover:bg-blue-700'
                  : instantDownload
                    ? 'py-4 rounded-full bg-gradient-to-r from-emerald-500 via-teal-500 to-cyan-500 hover:from-emerald-400 hover:via-teal-400 hover:to-cyan-400 shadow-lg shadow-emerald-600/30'
                    : 'py-4 rounded-full bg-gradient-to-r from-blue-600 to-cyan-500 hover:from-blue-500 hover:to-cyan-400 shadow-lg shadow-blue-600/30'
              }`}
            >
              {instantDownload ? (
                <Zap className="w-5 h-5 stroke-[2.5]" />
              ) : (
                <Download className="w-5 h-5 stroke-[2.5]" />
              )}
              <span>
                {isDownloading
                  ? 'Sedang Memproses...'
                  : instantDownload
                    ? 'Unduh Instan'
                    : 'Mulai Download'}
              </span>
            </button>
          </div>
          </>
          )}
      </div>
    </div>
  );
});
