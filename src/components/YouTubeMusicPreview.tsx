import React, { useState, useEffect, useRef, useMemo, useCallback } from 'react';
import {
  ArrowLeft,
  Download,
  MoreVertical,
  Eye,
  Heart,
  MessageCircle,
  Play,
  Pause,
  Volume2,
  Volume1,
  VolumeX,
  RotateCcw,
  RotateCw,
  Maximize2,
  Music,
  Film,
  Image as ImageIcon,
  Loader2,
  AlertCircle,
  Clock
} from 'lucide-react';
import type { MediaMetadata, MediaFormat, ServerMode } from '../types/index.ts';
import { formatCount } from '../services/scraper.ts';
import {
  isDirectCdnVideoUrl,
  isSignedUrlExpired,
  getDirectPreviewCandidates,
  getDirectAudioPreviewCandidates,
  getAudioMimeType,
  shouldSendOriginReferrer,
  markHostSlowForDirectPreview,
  getOriginForPreconnect,
  getFiniteMediaDuration,
  parseDurationString,
  formatPlayerTime
} from '../utils/directStream.ts';
import { useAudioBeatVisualizer, EqualizerBars, unlockSharedAudioContext } from './AudioBeatVisualizer.tsx';

interface YouTubeMusicPreviewProps {
  media: MediaMetadata;
  format: MediaFormat;
  resolvedUrl: string;
  previewProxyUrl: string;
  serverMode: ServerMode;
  errorMessage: string | null;
  resolvingFormatKey: string | null;
  onSelectFormat: (format: MediaFormat) => void;
  onBackToHome: () => void;
  onRefreshPreviewUrl?: () => Promise<string | null>;
  onResolveVideoUrl?: () => Promise<string | null>;
  nextUrlComposer?: React.ReactNode;
}

const formatSecs = formatPlayerTime;

const YT_MUSIC_BITRATE_TIERS: Array<{ kbps: number; subtitle: string; badge?: string }> = [
  { kbps: 64, subtitle: 'Hemat Kuota · Paling Ringan' },
  { kbps: 128, subtitle: 'Standar Cepat · Mobile' },
  { kbps: 192, subtitle: 'Seimbang · Jernih' },
  { kbps: 256, subtitle: 'Kualitas Tinggi · Detail' },
  { kbps: 320, subtitle: 'Kualitas Terbaik · Master', badge: 'HQ' }
];

function stripLeadingId3v2(buf: Uint8Array): { data: Uint8Array<ArrayBuffer>; pending: boolean } {
  const safeCopy = (view: Uint8Array): Uint8Array<ArrayBuffer> => {
    const out = new Uint8Array(view.byteLength);
    out.set(view);
    return out;
  };
  if (buf.length < 10) return { data: safeCopy(buf), pending: true };
  if (buf[0] === 0x49 && buf[1] === 0x44 && buf[2] === 0x33) {
    const size =
      ((buf[6] & 0x7f) << 21) |
      ((buf[7] & 0x7f) << 14) |
      ((buf[8] & 0x7f) << 7) |
      (buf[9] & 0x7f);
    const hasFooter = (buf[5] & 0x10) !== 0;
    const totalHeader = 10 + size + (hasFooter ? 10 : 0);
    if (buf.length < totalHeader) {
      return { data: safeCopy(buf), pending: true };
    }
    return { data: safeCopy(buf.subarray(totalHeader)), pending: false };
  }
  return { data: safeCopy(buf), pending: false };
}

function findFirstMpegFrameOffset(buf: Uint8Array): number {
  const limit = Math.min(buf.length - 3, 4096);
  for (let i = 0; i < limit; i++) {
    if (buf[i] === 0xff && (buf[i + 1] & 0xe0) === 0xe0) {
      const versionBits = (buf[i + 1] >> 3) & 0x03;
      const layerBits = (buf[i + 1] >> 1) & 0x03;
      const bitrateIdx = (buf[i + 2] >> 4) & 0x0f;
      const sampleRateIdx = (buf[i + 2] >> 2) & 0x03;
      // Reject reserved version (01), reserved layer (00), free/bad bitrate (0000/1111), reserved sample rate (11)
      if (versionBits !== 1 && layerBits !== 0 && bitrateIdx !== 0 && bitrateIdx !== 15 && sampleRateIdx !== 3) {
        return i;
      }
    }
  }
  return 0;
}

function concatBytes(a: Uint8Array, b: Uint8Array): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(a.length + b.length);
  out.set(a, 0);
  out.set(b, a.length);
  return out;
}

function toArrayBuffer(view: Uint8Array): ArrayBuffer {
  const copy = new Uint8Array(view.byteLength);
  copy.set(view);
  return copy.buffer;
}

function describeFetchError(err: unknown, mode: 'foto' | 'video'): string {
  const label = mode === 'video' ? 'video' : 'audio';
  if (err instanceof TypeError) {
    return `Tidak dapat terhubung ke server CDN ${label} (jaringan atau CORS diblokir). Tekan Coba Lagi.`;
  }
  return `Gagal memuat ${label} langsung dari CDN. Tekan Coba Lagi.`;
}

function getFriendlyMediaError(el: HTMLMediaElement | null, mode: 'foto' | 'video'): string {
  const label = mode === 'video' ? 'video' : 'audio';
  const code = el?.error?.code;
  if (code === MediaError.MEDIA_ERR_NETWORK) {
    return `Koneksi ke server CDN ${label} terputus. Tekan Coba Lagi.`;
  }
  if (code === MediaError.MEDIA_ERR_DECODE) {
    return `Format atau codec ${label} gagal didekode browser. Tekan Coba Lagi.`;
  }
  if (code === MediaError.MEDIA_ERR_SRC_NOT_SUPPORTED) {
    return `Sumber CDN ${label} tidak dapat diakses atau tautan telah kedaluwarsa.`;
  }
  return `Gagal memutar ${label} langsung dari CDN. Tekan Coba Lagi.`;
}

function getBufferedEnd(el: HTMLMediaElement | null): number {
  if (!el) return 0;
  try {
    if (el.buffered && el.buffered.length > 0) {
      const end = el.buffered.end(el.buffered.length - 1);
      if (Number.isFinite(end) && end > 0) return end;
    }
  } catch {}
  return 0;
}

function getSeekableEnd(el: HTMLMediaElement | null): number {
  if (!el) return 0;
  try {
    if (el.seekable && el.seekable.length > 0) {
      const end = el.seekable.end(el.seekable.length - 1);
      if (Number.isFinite(end) && end > 0) return end;
    }
  } catch {}
  return 0;
}

export const YouTubeMusicPreview: React.FC<YouTubeMusicPreviewProps> = React.memo(({
  media,
  format,
  resolvedUrl,
  errorMessage,
  resolvingFormatKey,
  onSelectFormat,
  onBackToHome,
  onRefreshPreviewUrl,
  onResolveVideoUrl,
  nextUrlComposer
}) => {
  const [viewMode, setViewMode] = useState<'foto' | 'video'>('foto');
  const [statsMenuOpen, setStatsMenuOpen] = useState<boolean>(false);

  // Unified playback state (controls <audio> in Foto mode, <video> in Video mode)
  const [isPlaying, setIsPlaying] = useState<boolean>(false);
  const [isBuffering, setIsBuffering] = useState<boolean>(false);
  const [currentTime, setCurrentTime] = useState<number>(0);
  const [bufferedTime, setBufferedTime] = useState<number>(0);
  const [streamProgressPct, setStreamProgressPct] = useState<number | null>(null);

  const metaDurationSec =
    typeof media.duration === 'number' && Number.isFinite(media.duration) && media.duration > 0
      ? media.duration
      : parseDurationString(media.durationFormatted);

  const [duration, setDuration] = useState<number>(metaDurationSec);
  const [volume, setVolume] = useState<number>(1);
  const [isMuted, setIsMuted] = useState<boolean>(false);
  const [playbackError, setPlaybackError] = useState<string | null>(null);
  const [seekNotice, setSeekNotice] = useState<string | null>(null);

  // Direct CDN failover state for Audio (Foto mode) with automatic progressive proxy fallback
  const [audioCandidateIdx, setAudioCandidateIdx] = useState<number>(0);
  const [refreshedAudioUrl, setRefreshedAudioUrl] = useState<string>('');
  const [audioRetryCount, setAudioRetryCount] = useState<number>(0);
  const [useAudioProxyFallback, setUseAudioProxyFallback] = useState<boolean>(false);

  // Direct CDN failover state for Video mode — 100% direct browser <-> CDN
  const [videoCandidateIdx, setVideoCandidateIdx] = useState<number>(0);
  const [resolvedVideoUrl, setResolvedVideoUrl] = useState<string>('');
  const [videoRetryCount, setVideoRetryCount] = useState<number>(0);
  const [isResolvingVideo, setIsResolvingVideo] = useState<boolean>(false);

  const audioRef = useRef<HTMLAudioElement | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const menuContainerRef = useRef<HTMLDivElement | null>(null);
  const stallTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const seekNoticeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const audioPrefetchTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const audioFetchAbortRef = useRef<AbortController | null>(null);
  const videoFetchAbortRef = useRef<AbortController | null>(null);
  const audioBlobUrlRef = useRef<string | null>(null);
  const videoBlobUrlRef = useRef<string | null>(null);
  const audioMseActiveRef = useRef<boolean>(false);
  const loadedAudioUrlRef = useRef<string>('');
  const loadedVideoUrlRef = useRef<string>('');
  const audioFetchInFlightUrlRef = useRef<string>('');
  const videoFetchInFlightUrlRef = useRef<string>('');
  const audioStreamReadyRef = useRef<boolean>(false);
  const videoStreamReadyRef = useRef<boolean>(false);
  const savedTimeRef = useRef<number>(0);
  const lastNonZeroVolumeRef = useRef<number>(1);
  const shouldResumeRef = useRef<boolean>(false);
  const isRefreshingAudioRef = useRef<boolean>(false);
  const isRefreshingVideoRef = useRef<boolean>(false);
  const audioProxyModeRef = useRef<boolean>(false);
  const audioRefreshAttemptsRef = useRef<number>(0);
  const audioProxyRetryCountRef = useRef<number>(0);
  const lastMediaIdRef = useRef<string>('');
  const mountedRef = useRef<boolean>(true);
  const latestRef = useRef({
    viewMode: 'foto' as 'foto' | 'video',
    isPlaying: false,
    isBuffering: false,
    volume: 1,
    isMuted: false,
    metaDurationSec: 0,
    activeAudioUrl: '',
    activeAudioMime: 'audio/mpeg',
    audioProxyStreamUrl: '',
    activeVideoUrl: '',
    activeVideoMime: 'video/mp4',
    refreshedAudioUrl: '',
    audioCandidateIdx: 0,
    audioCandidatesLength: 0,
    audioRetryCount: 0,
    useAudioProxyFallback: false,
    resolvedVideoUrl: '',
    videoCandidateIdx: 0,
    directVideoCandidatesLength: 0,
    videoRetryCount: 0,
    onRefreshPreviewUrl: undefined as (() => Promise<string | null>) | undefined,
    onResolveVideoUrl: undefined as (() => Promise<string | null>) | undefined
  });

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const clearTimers = useCallback(() => {
    if (stallTimerRef.current) {
      clearTimeout(stallTimerRef.current);
      stallTimerRef.current = null;
    }
  }, []);

  const revokeAudioBlobUrl = useCallback(() => {
    if (audioBlobUrlRef.current) {
      try {
        URL.revokeObjectURL(audioBlobUrlRef.current);
      } catch {}
      audioBlobUrlRef.current = null;
    }
  }, []);

  const revokeVideoBlobUrl = useCallback(() => {
    if (videoBlobUrlRef.current) {
      try {
        URL.revokeObjectURL(videoBlobUrlRef.current);
      } catch {}
      videoBlobUrlRef.current = null;
    }
  }, []);

  const showTransientSeekNotice = useCallback((msg: string) => {
    setSeekNotice(msg);
    if (seekNoticeTimerRef.current) clearTimeout(seekNoticeTimerRef.current);
    seekNoticeTimerRef.current = setTimeout(() => {
      setSeekNotice(null);
      seekNoticeTimerRef.current = null;
    }, 2600);
  }, []);

  // Direct CDN audio candidates (MP3/M4A audio formats first, lightweight muxed video last)
  const audioCandidates = useMemo(
    () => getDirectAudioPreviewCandidates(media, format, resolvedUrl),
    [media, format, resolvedUrl]
  );

  // Direct CDN video candidates (muxed video formats only)
  const directVideoCandidates = useMemo(
    () => getDirectPreviewCandidates(media, format, resolvedUrl),
    [media, format, resolvedUrl]
  );

  const activeAudioEntry = useMemo(() => {
    if (refreshedAudioUrl && isDirectCdnVideoUrl(refreshedAudioUrl) && !isSignedUrlExpired(refreshedAudioUrl)) {
      return {
        url: refreshedAudioUrl,
        mimeType: getAudioMimeType(refreshedAudioUrl, 'mp3')
      };
    }
    const candidate = audioCandidates[audioCandidateIdx] || audioCandidates[0];
    if (candidate) {
      return { url: candidate.url, mimeType: candidate.mimeType };
    }
    return { url: '', mimeType: 'audio/mpeg' };
  }, [refreshedAudioUrl, audioCandidates, audioCandidateIdx]);

  const activeVideoEntry = useMemo(() => {
    if (resolvedVideoUrl && isDirectCdnVideoUrl(resolvedVideoUrl) && !isSignedUrlExpired(resolvedVideoUrl)) {
      return {
        url: resolvedVideoUrl,
        mimeType: getAudioMimeType(resolvedVideoUrl, 'mp4')
      };
    }
    const candidate = directVideoCandidates[videoCandidateIdx] || directVideoCandidates[0];
    if (candidate) {
      return {
        url: candidate,
        mimeType: getAudioMimeType(candidate, 'mp4')
      };
    }
    return { url: '', mimeType: 'video/mp4' };
  }, [resolvedVideoUrl, directVideoCandidates, videoCandidateIdx]);

  const activeAudioUrl = activeAudioEntry.url;
  const activeVideoUrl = activeVideoEntry.url;

  // Dedicated progressive streaming fallback URL for YouTube Music Audio (never buffers full file into RAM)
  const audioProxyStreamUrl = useMemo(() => {
    if (!media?.url && !activeAudioUrl) return '';
    const params = new URLSearchParams();
    if (activeAudioUrl && isDirectCdnVideoUrl(activeAudioUrl) && !isSignedUrlExpired(activeAudioUrl)) {
      params.set('url', activeAudioUrl);
    }
    if (media?.url) {
      params.set('sourceUrl', media.url);
    }
    params.set('formatId', format?.id || 'yt-s2-audio-128');
    params.set('resolution', format?.resolution || '128 kbps');
    return `/api/ytm-audio-stream?${params.toString()}`;
  }, [activeAudioUrl, media?.url, format?.id, format?.resolution]);

  latestRef.current = {
    viewMode,
    isPlaying,
    isBuffering,
    volume,
    isMuted,
    metaDurationSec,
    activeAudioUrl,
    activeAudioMime: activeAudioEntry.mimeType,
    audioProxyStreamUrl,
    activeVideoUrl,
    activeVideoMime: activeVideoEntry.mimeType,
    refreshedAudioUrl,
    audioCandidateIdx,
    audioCandidatesLength: audioCandidates.length,
    audioRetryCount,
    useAudioProxyFallback,
    resolvedVideoUrl,
    videoCandidateIdx,
    directVideoCandidatesLength: directVideoCandidates.length,
    videoRetryCount,
    onRefreshPreviewUrl,
    onResolveVideoUrl
  };

  const beatViz = useAudioBeatVisualizer(
    viewMode === 'video' ? videoRef : audioRef,
    isPlaying,
    viewMode === 'video'
      ? activeVideoUrl
      : useAudioProxyFallback
        ? audioProxyStreamUrl
        : activeAudioUrl,
    7,
    5
  );

  // Reset state cleanly when switching to a new track
  useEffect(() => {
    const trackKey = `${media.id}|${media.url}`;
    if (lastMediaIdRef.current === trackKey) return;
    lastMediaIdRef.current = trackKey;
    clearTimers();
    if (audioPrefetchTimerRef.current) {
      clearTimeout(audioPrefetchTimerRef.current);
      audioPrefetchTimerRef.current = null;
    }
    if (seekNoticeTimerRef.current) {
      clearTimeout(seekNoticeTimerRef.current);
      seekNoticeTimerRef.current = null;
    }
    audioFetchAbortRef.current?.abort();
    videoFetchAbortRef.current?.abort();
    audioFetchAbortRef.current = null;
    videoFetchAbortRef.current = null;
    revokeAudioBlobUrl();
    revokeVideoBlobUrl();
    loadedAudioUrlRef.current = '';
    loadedVideoUrlRef.current = '';
    audioFetchInFlightUrlRef.current = '';
    videoFetchInFlightUrlRef.current = '';
    audioMseActiveRef.current = false;
    audioStreamReadyRef.current = false;
    videoStreamReadyRef.current = false;
    savedTimeRef.current = 0;
    shouldResumeRef.current = false;
    isRefreshingAudioRef.current = false;
    isRefreshingVideoRef.current = false;
    audioProxyModeRef.current = false;
    audioRefreshAttemptsRef.current = 0;
    audioProxyRetryCountRef.current = 0;
    setViewMode('foto');
    setStatsMenuOpen(false);
    setIsPlaying(false);
    setIsBuffering(false);
    setCurrentTime(0);
    setBufferedTime(0);
    setStreamProgressPct(null);
    setDuration(metaDurationSec);
    setPlaybackError(null);
    setSeekNotice(null);
    setAudioCandidateIdx(0);
    setRefreshedAudioUrl('');
    setAudioRetryCount(0);
    setUseAudioProxyFallback(false);
    setVideoCandidateIdx(0);
    setResolvedVideoUrl('');
    setVideoRetryCount(0);
    setIsResolvingVideo(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [media.id, media.url]);

  const estimateTotalBytes = useCallback((mimeType: string): number => {
    const dur = latestRef.current.metaDurationSec > 0 ? latestRef.current.metaDurationSec : 240;
    if (mimeType.startsWith('video/')) {
      return Math.round(dur * 65000); // ~520 kbps rough 360p estimate
    }
    return Math.round((dur * 128 * 1000) / 8); // ~128 kbps MP3
  }, []);

  const activateAudioProxyFallback = useCallback((resumePlayback: boolean) => {
    const el = audioRef.current;
    const proxyUrl = latestRef.current.audioProxyStreamUrl;
    if (!el || !proxyUrl || !mountedRef.current) return false;

    clearTimers();
    audioFetchAbortRef.current?.abort();
    audioFetchInFlightUrlRef.current = '';
    audioMseActiveRef.current = false;
    revokeAudioBlobUrl();

    audioProxyModeRef.current = true;
    setUseAudioProxyFallback(true);
    setPlaybackError(null);
    setStreamProgressPct(null);
    setBufferedTime(0);

    const cacheBustUrl =
      audioProxyRetryCountRef.current > 0
        ? `${proxyUrl}${proxyUrl.includes('?') ? '&' : '?'}r=${audioProxyRetryCountRef.current}`
        : proxyUrl;

    loadedAudioUrlRef.current = cacheBustUrl;
    audioStreamReadyRef.current = true;
    shouldResumeRef.current = resumePlayback;
    setIsBuffering(resumePlayback);

    const { isMuted: mutedNow, volume: volNow } = latestRef.current;
    el.removeAttribute('crossorigin');
    el.muted = mutedNow;
    el.volume = mutedNow ? 0 : Math.max(0, Math.min(1, volNow));
    el.src = cacheBustUrl;
    try {
      el.load();
    } catch {}

    if (resumePlayback && latestRef.current.viewMode === 'foto') {
      stallTimerRef.current = setTimeout(() => {
        const activeEl = audioRef.current;
        if (activeEl && shouldResumeRef.current && (activeEl.paused || activeEl.readyState < 2)) {
          shouldResumeRef.current = false;
          setIsBuffering(false);
          setIsPlaying(false);
          setPlaybackError('Aliran audio proxy terlalu lama merespons. Tekan Coba Lagi.');
        }
      }, 16000);

      el.play().catch((err: any) => {
        if (err?.name === 'AbortError') return;
        if (err?.name === 'NotAllowedError') {
          clearTimers();
          shouldResumeRef.current = false;
          setIsBuffering(false);
          setIsPlaying(false);
          setPlaybackError('Browser memblokir putar otomatis. Tekan tombol Putar sekali lagi.');
        }
      });
    }
    return true;
  }, [clearTimers, revokeAudioBlobUrl]);

  const requestFreshDirectAudioUrl = useCallback(async (forceOnFailure = false) => {
    const refreshFn = latestRef.current.onRefreshPreviewUrl;
    if (!refreshFn || isRefreshingAudioRef.current) {
      if (forceOnFailure && mountedRef.current) {
        if (activateAudioProxyFallback(shouldResumeRef.current)) return;
        shouldResumeRef.current = false;
        setIsBuffering(false);
        setIsPlaying(false);
        setStreamProgressPct(null);
        setPlaybackError(getFriendlyMediaError(audioRef.current, 'foto'));
      }
      return;
    }
    isRefreshingAudioRef.current = true;
    audioRefreshAttemptsRef.current += 1;
    setIsBuffering(true);
    setPlaybackError(null);
    try {
      const fresh = await refreshFn();
      if (!mountedRef.current) return;
      if (fresh && isDirectCdnVideoUrl(fresh) && !isSignedUrlExpired(fresh)) {
        const cleanFresh = fresh.trim();
        loadedAudioUrlRef.current = '';
        audioFetchInFlightUrlRef.current = '';
        audioStreamReadyRef.current = false;
        audioProxyModeRef.current = false;
        setUseAudioProxyFallback(false);
        setRefreshedAudioUrl(cleanFresh);
        setAudioRetryCount((c) => c + 1);
      } else if (!activateAudioProxyFallback(shouldResumeRef.current)) {
        shouldResumeRef.current = false;
        setIsBuffering(false);
        setIsPlaying(false);
        setStreamProgressPct(null);
        setPlaybackError('Tautan audio CDN tidak tersedia saat ini. Tekan Coba Lagi.');
      }
    } catch {
      if (!mountedRef.current) return;
      if (!activateAudioProxyFallback(shouldResumeRef.current)) {
        shouldResumeRef.current = false;
        setIsBuffering(false);
        setIsPlaying(false);
        setStreamProgressPct(null);
        setPlaybackError('Gagal memperbarui tautan audio CDN. Tekan Coba Lagi.');
      }
    } finally {
      isRefreshingAudioRef.current = false;
    }
  }, [activateAudioProxyFallback]);

  const requestFreshDirectVideoUrl = useCallback(async () => {
    const resolver = latestRef.current.onResolveVideoUrl || latestRef.current.onRefreshPreviewUrl;
    if (!resolver || isRefreshingVideoRef.current) return;
    isRefreshingVideoRef.current = true;
    setIsResolvingVideo(true);
    setIsBuffering(true);
    setPlaybackError(null);
    try {
      const fresh = await resolver();
      if (!mountedRef.current) return;
      if (fresh && isDirectCdnVideoUrl(fresh) && !isSignedUrlExpired(fresh)) {
        const cleanFresh = fresh.trim();
        loadedVideoUrlRef.current = '';
        videoFetchInFlightUrlRef.current = '';
        videoStreamReadyRef.current = false;
        setResolvedVideoUrl(cleanFresh);
      } else {
        shouldResumeRef.current = false;
        setIsBuffering(false);
        setIsPlaying(false);
        setStreamProgressPct(null);
        setPlaybackError('Video tidak dapat dimuat dari CDN. Gunakan mode Foto atau unduh MP3.');
      }
    } catch {
      if (!mountedRef.current) return;
      shouldResumeRef.current = false;
      setIsBuffering(false);
      setIsPlaying(false);
      setStreamProgressPct(null);
      setPlaybackError('Gagal mengambil tautan video CDN. Gunakan mode Foto atau unduh MP3.');
    } finally {
      isRefreshingVideoRef.current = false;
      if (mountedRef.current) setIsResolvingVideo(false);
    }
  }, []);

  const advanceAudioFallback = useCallback((reason: 'error' | 'timeout' = 'error', customMsg?: string) => {
    clearTimers();
    audioFetchInFlightUrlRef.current = '';
    const s = latestRef.current;
    const aEl = audioRef.current;
    if (aEl && Number.isFinite(aEl.currentTime) && aEl.currentTime > 0) {
      savedTimeRef.current = aEl.currentTime;
    }
    const wantsResume = reason === 'timeout' || s.isBuffering || s.isPlaying || Boolean(aEl && !aEl.paused);
    if (wantsResume) {
      shouldResumeRef.current = true;
    }

    // Already on progressive streaming proxy fallback: allow 1 clean proxy retry, then show clear error
    if (audioProxyModeRef.current) {
      if (audioProxyRetryCountRef.current < 1) {
        audioProxyRetryCountRef.current += 1;
        if (activateAudioProxyFallback(wantsResume)) return;
      }
      shouldResumeRef.current = false;
      setIsBuffering(false);
      setIsPlaying(false);
      setStreamProgressPct(null);
      setPlaybackError(
        customMsg ||
          (reason === 'timeout'
            ? 'Aliran audio terlalu lambat merespons. Tekan Coba Lagi.'
            : 'Gagal memutar audio dari CDN maupun stream cadangan. Tekan Coba Lagi.')
      );
      return;
    }

    if (reason === 'timeout' && s.activeAudioUrl) {
      markHostSlowForDirectPreview(s.activeAudioUrl);
    }

    // 1. Try remaining direct audio candidate URLs from the extractor
    if (!s.refreshedAudioUrl && s.audioCandidateIdx + 1 < s.audioCandidatesLength) {
      setIsBuffering(true);
      loadedAudioUrlRef.current = '';
      audioStreamReadyRef.current = false;
      setAudioCandidateIdx((i) => i + 1);
      setAudioRetryCount(0);
      return;
    }

    // 2. On HTTP 403/expiry/node error, regenerate fresh URL via existing scraper (up to 2 alternate-node attempts)
    if (s.onRefreshPreviewUrl && !isRefreshingAudioRef.current && audioRefreshAttemptsRef.current < 2) {
      void requestFreshDirectAudioUrl(true);
      return;
    }

    // 3. Direct CDN remains unreachable / 403 across nodes -> fall back seamlessly to progressive streaming proxy
    if (s.audioProxyStreamUrl) {
      if (activateAudioProxyFallback(wantsResume)) return;
    }

    shouldResumeRef.current = false;
    setIsBuffering(false);
    setIsPlaying(false);
    setStreamProgressPct(null);
    setPlaybackError(
      customMsg ||
        (reason === 'timeout'
          ? 'Koneksi audio CDN terlalu lambat atau tidak merespons. Tekan Coba Lagi.'
          : getFriendlyMediaError(aEl, 'foto'))
    );
  }, [activateAudioProxyFallback, clearTimers, requestFreshDirectAudioUrl]);

  const advanceVideoFallback = useCallback((reason: 'error' | 'timeout' = 'error', customMsg?: string) => {
    clearTimers();
    videoFetchInFlightUrlRef.current = '';
    const s = latestRef.current;
    const vEl = videoRef.current;
    if (vEl && Number.isFinite(vEl.currentTime) && vEl.currentTime > 0) {
      savedTimeRef.current = vEl.currentTime;
    }
    if (reason === 'timeout' || s.isBuffering || s.isPlaying || (vEl && !vEl.paused)) {
      shouldResumeRef.current = true;
    }
    if (reason === 'timeout' && s.activeVideoUrl) {
      markHostSlowForDirectPreview(s.activeVideoUrl);
    }

    if (!s.resolvedVideoUrl && s.videoCandidateIdx + 1 < s.directVideoCandidatesLength) {
      setIsBuffering(true);
      loadedVideoUrlRef.current = '';
      videoStreamReadyRef.current = false;
      setVideoCandidateIdx((i) => i + 1);
      setVideoRetryCount(0);
      return;
    }

    if ((s.onResolveVideoUrl || s.onRefreshPreviewUrl) && !isRefreshingVideoRef.current && !s.resolvedVideoUrl) {
      void requestFreshDirectVideoUrl();
      return;
    }

    if (s.videoRetryCount < 1 && s.activeVideoUrl && !customMsg?.includes('429')) {
      setIsBuffering(true);
      loadedVideoUrlRef.current = '';
      videoStreamReadyRef.current = false;
      setVideoRetryCount((c) => c + 1);
      return;
    }

    shouldResumeRef.current = false;
    setIsBuffering(false);
    setIsPlaying(false);
    setStreamProgressPct(null);
    setPlaybackError(
      customMsg ||
        (reason === 'timeout'
          ? 'Video CDN terlalu lambat merespons. Gunakan mode Foto atau tekan Coba Lagi.'
          : getFriendlyMediaError(vEl, 'video'))
    );
  }, [clearTimers, requestFreshDirectVideoUrl]);

  // Streams a direct CDN audio URL straight into the browser via CORS fetch() with
  // referrerPolicy: 'strict-origin-when-cross-origin' (HTML <audio> ignores referrerPolicy!).
  // Batches chunks cleanly into MediaSource('audio/mpeg') for fast playback startup,
  // with a zero-extra-request Blob fallback if MSE fails or isn't supported.
  const startDirectAudioStream = useCallback(async (url: string, mimeType: string, force = false) => {
    const el = audioRef.current;
    if (!el || !url) return;

    // Proactively regenerate expired signed CDN URLs before attempting playback
    if (isSignedUrlExpired(url)) {
      advanceAudioFallback('error', 'Tautan audio CDN sudah kedaluwarsa.');
      return;
    }

    // Never double-fetch an URL that is already streaming or loaded
    if (!force && (audioFetchInFlightUrlRef.current === url || (loadedAudioUrlRef.current === url && audioStreamReadyRef.current))) {
      return;
    }

    audioFetchAbortRef.current?.abort();
    const controller = new AbortController();
    audioFetchAbortRef.current = controller;
    audioFetchInFlightUrlRef.current = url;
    loadedAudioUrlRef.current = url;
    audioStreamReadyRef.current = false;
    audioMseActiveRef.current = false;
    revokeAudioBlobUrl();

    setBufferedTime(0);
    setStreamProgressPct(null);

    const applyAudioVolume = () => {
      const { isMuted: mutedNow, volume: volNow } = latestRef.current;
      el.muted = mutedNow;
      el.volume = mutedNow ? 0 : Math.max(0, Math.min(1, volNow));
    };

    const playBlobFallback = (chunks: ArrayBuffer[], effectiveMime: string) => {
      if (controller.signal.aborted || !mountedRef.current) return;
      audioMseActiveRef.current = false;
      const fallbackBlob = new Blob(chunks, { type: effectiveMime });
      const fallbackUrl = URL.createObjectURL(fallbackBlob);
      revokeAudioBlobUrl();
      audioBlobUrlRef.current = fallbackUrl;
      el.src = fallbackUrl;
      applyAudioVolume();
      try {
        el.load();
      } catch {}
      audioStreamReadyRef.current = true;
      audioFetchInFlightUrlRef.current = '';
      setStreamProgressPct(null);

      if (savedTimeRef.current > 0.3 && latestRef.current.metaDurationSec > 0 && savedTimeRef.current < latestRef.current.metaDurationSec - 0.5) {
        try {
          el.currentTime = savedTimeRef.current;
        } catch {}
      }

      if (shouldResumeRef.current && latestRef.current.viewMode === 'foto') {
        el.play().catch((err: any) => {
          if (err?.name === 'AbortError') return;
          if (err?.name === 'NotAllowedError') {
            shouldResumeRef.current = false;
            setIsBuffering(false);
            setIsPlaying(false);
            setPlaybackError('Browser memblokir putar otomatis. Tekan tombol Putar sekali lagi.');
            return;
          }
          advanceAudioFallback('error');
        });
      } else {
        setIsBuffering(false);
      }
    };

    // Classic direct <audio src> ONLY for CDN hosts that don't require an origin Referer header
    if (!shouldSendOriginReferrer(url)) {
      el.removeAttribute('crossorigin');
      el.src = url;
      applyAudioVolume();
      try {
        el.load();
      } catch {}
      audioStreamReadyRef.current = true;
      audioFetchInFlightUrlRef.current = '';
      return;
    }

    let watchdog: ReturnType<typeof setTimeout> | null = null;
    const armWatchdog = (ms: number) => {
      if (watchdog) clearTimeout(watchdog);
      watchdog = setTimeout(() => {
        if (!controller.signal.aborted && !audioStreamReadyRef.current) {
          controller.abort();
          advanceAudioFallback('timeout');
        }
      }, ms);
    };
    const clearWatchdog = () => {
      if (watchdog) {
        clearTimeout(watchdog);
        watchdog = null;
      }
    };

    armWatchdog(12000);

    try {
      const res = await fetch(url, {
        method: 'GET',
        mode: 'cors',
        credentials: 'omit',
        referrerPolicy: 'strict-origin-when-cross-origin',
        signal: controller.signal
      });
      clearWatchdog();

      if (controller.signal.aborted || !mountedRef.current) return;

      if (!res.ok) {
        const msg =
          res.status === 403 || res.status === 401
            ? 'Tautan audio CDN ditolak atau kedaluwarsa. Tekan Coba Lagi.'
            : res.status === 429
              ? 'Server CDN sedang sibuk (HTTP 429). Tunggu beberapa detik lalu tekan Coba Lagi.'
              : `Server CDN audio merespons HTTP ${res.status}.`;
        advanceAudioFallback('error', msg);
        return;
      }

      const contentType = (res.headers.get('content-type') || '').toLowerCase();
      if (contentType.includes('text/html') || contentType.includes('application/json')) {
        try { await res.body?.cancel(); } catch {}
        advanceAudioFallback('error', 'Respons CDN bukan berkas audio yang valid.');
        return;
      }

      const declaredTotal = Number(res.headers.get('content-length') || 0);
      const effectiveTotal =
        Number.isFinite(declaredTotal) && declaredTotal > 0 ? declaredTotal : estimateTotalBytes(mimeType);
      const effectiveMime = mimeType === 'audio/mp4' || mimeType === 'video/mp4' ? 'audio/mp4' : 'audio/mpeg';

      const reader = res.body?.getReader();
      if (!reader) {
        const fullBlob = await res.blob();
        if (controller.signal.aborted || !mountedRef.current) return;
        const buf = await fullBlob.arrayBuffer();
        playBlobFallback([buf], effectiveMime);
        return;
      }

      const canUseMseMp3 =
        effectiveMime === 'audio/mpeg' &&
        typeof window !== 'undefined' &&
        typeof window.MediaSource !== 'undefined' &&
        window.MediaSource.isTypeSupported('audio/mpeg');

      if (!canUseMseMp3) {
        const chunks: ArrayBuffer[] = [];
        let receivedBytes = 0;
        armWatchdog(15000);
        while (true) {
          const { done, value } = await reader.read();
          if (controller.signal.aborted || !mountedRef.current) {
            clearWatchdog();
            try { await reader.cancel(); } catch {}
            return;
          }
          if (done) break;
          if (!value || value.length === 0) continue;
          receivedBytes += value.length;
          armWatchdog(15000);
          chunks.push(toArrayBuffer(value));
          if (effectiveTotal > 0) {
            setStreamProgressPct(Math.min(99, Math.round((receivedBytes / effectiveTotal) * 100)));
          }
        }
        clearWatchdog();
        if (receivedBytes < 2048) {
          advanceAudioFallback('error', 'Berkas audio dari CDN kosong atau tidak lengkap.');
          return;
        }
        playBlobFallback(chunks, effectiveMime);
        return;
      }

      // === MediaSource('audio/mpeg') progressive streaming ===
      const mediaSource = new window.MediaSource();
      const mseUrl = URL.createObjectURL(mediaSource);
      audioBlobUrlRef.current = mseUrl;
      audioMseActiveRef.current = true;
      el.src = mseUrl;
      applyAudioVolume();
      try {
        el.load();
      } catch {}

      let mseFailed = false;
      let receivedBytes = 0;
      let headerResolved = false;
      let headerPending = new Uint8Array(0);
      let batchBuf = new Uint8Array(0);
      let firstAppendDone = false;
      let playAttemptInFlight = false;
      let sb: SourceBuffer | null = null;
      const appendQueue: ArrayBuffer[] = [];
      const cleanChunksForBlob: ArrayBuffer[] = [];

      const markMseFailed = () => {
        mseFailed = true;
        audioMseActiveRef.current = false;
      };

      const waitSourceOpen = (): Promise<SourceBuffer | null> =>
        new Promise((resolve) => {
          let settled = false;
          const finish = (result: SourceBuffer | null) => {
            if (settled) return;
            settled = true;
            clearTimeout(openTimer);
            mediaSource.removeEventListener('sourceopen', onOpen);
            mediaSource.removeEventListener('sourceclose', onClose);
            resolve(result);
          };
          const onClose = () => finish(null);
          const onOpen = () => {
            try {
              const buffer = mediaSource.addSourceBuffer('audio/mpeg');
              buffer.mode = 'sequence';
              const dur = latestRef.current.metaDurationSec;
              if (dur > 0 && Number.isFinite(dur)) {
                try {
                  mediaSource.duration = dur;
                } catch {}
              }
              finish(buffer);
            } catch {
              finish(null);
            }
          };
          const openTimer = setTimeout(() => finish(null), 3000);
          if (mediaSource.readyState === 'open') {
            onOpen();
            return;
          }
          mediaSource.addEventListener('sourceopen', onOpen, { once: true });
          mediaSource.addEventListener('sourceclose', onClose, { once: true });
        });

      const waitForIdle = (targetSb: SourceBuffer): Promise<void> =>
        new Promise((resolve) => {
          if (!targetSb.updating || mseFailed || mediaSource.readyState !== 'open' || controller.signal.aborted) {
            resolve();
            return;
          }
          let done = false;
          const finish = () => {
            if (done) return;
            done = true;
            clearTimeout(idleTimer);
            targetSb.removeEventListener('updateend', finish);
            targetSb.removeEventListener('abort', finish);
            targetSb.removeEventListener('error', finish);
            mediaSource.removeEventListener('sourceclose', finish);
            controller.signal.removeEventListener('abort', finish);
            resolve();
          };
          const idleTimer = setTimeout(finish, 4000);
          targetSb.addEventListener('updateend', finish, { once: true });
          targetSb.addEventListener('abort', finish, { once: true });
          targetSb.addEventListener('error', finish, { once: true });
          mediaSource.addEventListener('sourceclose', finish, { once: true });
          controller.signal.addEventListener('abort', finish, { once: true });
        });

      const flushQueue = () => {
        if (!sb || sb.updating || mseFailed || mediaSource.readyState !== 'open') return;
        const next = appendQueue.shift();
        if (!next) return;
        try {
          sb.appendBuffer(next);
        } catch {
          markMseFailed();
        }
      };

      const tryKickPlayIfReady = () => {
        if (
          playAttemptInFlight ||
          !mountedRef.current ||
          controller.signal.aborted ||
          !shouldResumeRef.current ||
          latestRef.current.viewMode !== 'foto'
        ) {
          return;
        }
        if (!el.paused || el.readyState < 2) return;
        playAttemptInFlight = true;
        applyAudioVolume();
        el.play()
          .then(() => {
            playAttemptInFlight = false;
          })
          .catch((err: any) => {
            playAttemptInFlight = false;
            if (err?.name === 'AbortError') return;
            if (err?.name === 'NotAllowedError') {
              shouldResumeRef.current = false;
              setIsBuffering(false);
              setIsPlaying(false);
              setPlaybackError('Browser memblokir putar otomatis. Tekan tombol Putar sekali lagi.');
              return;
            }
            // Any decode/not-supported error during MSE falls back to clean Blob once the stream ends
            if (audioMseActiveRef.current) {
              markMseFailed();
            }
          });
      };

      sb = await waitSourceOpen();
      if (controller.signal.aborted || !mountedRef.current) {
        try { await reader.cancel(); } catch {}
        return;
      }

      if (sb) {
        sb.addEventListener('error', markMseFailed);
        sb.addEventListener('abort', () => {
          if (mediaSource.readyState !== 'open') markMseFailed();
        });
        sb.addEventListener('updateend', () => {
          if (!mountedRef.current || controller.signal.aborted) return;
          setBufferedTime(getBufferedEnd(el));
          if (el.readyState >= 2) {
            audioStreamReadyRef.current = true;
            clearTimers();
            if (shouldResumeRef.current && latestRef.current.viewMode === 'foto') {
              tryKickPlayIfReady();
            } else {
              setIsBuffering(false);
            }
          }
          flushQueue();
        });
      } else {
        markMseFailed();
      }

      armWatchdog(12000);
      let lastPct = -1;

      while (true) {
        const { done, value } = await reader.read();
        if (controller.signal.aborted || !mountedRef.current) {
          clearWatchdog();
          try { await reader.cancel(); } catch {}
          return;
        }
        if (done) break;
        if (!value || value.length === 0) continue;

        receivedBytes += value.length;
        armWatchdog(12000);

        if (effectiveTotal > 0) {
          const pct = Math.min(99, Math.round((receivedBytes / effectiveTotal) * 100));
          if (pct !== lastPct) {
            lastPct = pct;
            setStreamProgressPct(pct);
          }
        }

        // Strip leading ID3v2 tag and sync directly to the first valid MPEG audio frame
        let cleanChunk: Uint8Array = value;
        if (!headerResolved) {
          headerPending = concatBytes(headerPending, value);
          const stripped = stripLeadingId3v2(headerPending);
          if (stripped.pending && headerPending.length < 65536) {
            continue;
          }
          const frameOffset = findFirstMpegFrameOffset(stripped.data);
          cleanChunk = stripped.data.subarray(frameOffset);
          headerPending = new Uint8Array(0);
          headerResolved = true;
          if (cleanChunk.length === 0) continue;
        }

        cleanChunksForBlob.push(toArrayBuffer(cleanChunk));

        if (!mseFailed && sb && mediaSource.readyState === 'open') {
          const minBatchBytes = firstAppendDone ? 65536 : 28672;
          batchBuf = concatBytes(batchBuf, cleanChunk);
          if (batchBuf.length >= minBatchBytes) {
            firstAppendDone = true;
            appendQueue.push(toArrayBuffer(batchBuf));
            batchBuf = new Uint8Array(0);
            if (appendQueue.length >= 4 && sb.updating) {
              await waitForIdle(sb);
            }
            flushQueue();
          }
        }
      }

      clearWatchdog();

      if (controller.signal.aborted || !mountedRef.current) return;

      if (receivedBytes < 2048 || cleanChunksForBlob.length === 0) {
        advanceAudioFallback('error', 'Berkas audio dari CDN kosong atau tidak lengkap.');
        return;
      }

      // Flush remaining buffered bytes into MediaSource
      if (!mseFailed && sb && mediaSource.readyState === 'open') {
        if (batchBuf.length > 0) {
          appendQueue.push(toArrayBuffer(batchBuf));
          batchBuf = new Uint8Array(0);
        }
        while (appendQueue.length > 0 && !mseFailed && mediaSource.readyState === 'open') {
          flushQueue();
          await waitForIdle(sb);
        }
        if (!mseFailed && mediaSource.readyState === 'open') {
          try {
            mediaSource.endOfStream();
          } catch {}
          audioFetchInFlightUrlRef.current = '';
          setStreamProgressPct(null);
          setBufferedTime(getBufferedEnd(el));
          if (el.readyState >= 1) {
            audioStreamReadyRef.current = true;
            if (shouldResumeRef.current && latestRef.current.viewMode === 'foto') {
              tryKickPlayIfReady();
            } else {
              setIsBuffering(false);
            }
            return;
          }
        }
      }

      // Seamless zero-extra-request Blob fallback if MediaSource errored or stayed unready
      playBlobFallback(cleanChunksForBlob, effectiveMime);
    } catch (err: any) {
      clearWatchdog();
      if (err?.name === 'AbortError' || controller.signal.aborted || !mountedRef.current) return;
      advanceAudioFallback('error', describeFetchError(err, 'foto'));
    }
  }, [advanceAudioFallback, clearTimers, estimateTotalBytes, revokeAudioBlobUrl]);

  // Streams a direct CDN video URL (360p/480p MP4) for Video mode via CORS fetch() with
  // referrerPolicy: 'strict-origin-when-cross-origin' so yt-dl.click never returns 403.
  const startDirectVideoStream = useCallback(async (url: string, mimeType: string, force = false) => {
    const el = videoRef.current;
    if (!el || !url) return;

    if (!force && (videoFetchInFlightUrlRef.current === url || (loadedVideoUrlRef.current === url && videoStreamReadyRef.current))) {
      return;
    }

    videoFetchAbortRef.current?.abort();
    const controller = new AbortController();
    videoFetchAbortRef.current = controller;
    videoFetchInFlightUrlRef.current = url;
    loadedVideoUrlRef.current = url;
    videoStreamReadyRef.current = false;
    revokeVideoBlobUrl();

    setBufferedTime(0);
    setStreamProgressPct(null);

    const applyVideoVolume = () => {
      const { isMuted: mutedNow, volume: volNow } = latestRef.current;
      el.muted = mutedNow;
      el.volume = mutedNow ? 0 : Math.max(0, Math.min(1, volNow));
    };

    if (!shouldSendOriginReferrer(url)) {
      el.removeAttribute('crossorigin');
      el.src = url;
      applyVideoVolume();
      try {
        el.load();
      } catch {}
      videoStreamReadyRef.current = true;
      videoFetchInFlightUrlRef.current = '';
      return;
    }

    setIsBuffering(true);
    let watchdog: ReturnType<typeof setTimeout> | null = null;
    const armWatchdog = (ms: number) => {
      if (watchdog) clearTimeout(watchdog);
      watchdog = setTimeout(() => {
        if (!controller.signal.aborted && !videoStreamReadyRef.current) {
          controller.abort();
          advanceVideoFallback('timeout');
        }
      }, ms);
    };
    const clearWatchdog = () => {
      if (watchdog) {
        clearTimeout(watchdog);
        watchdog = null;
      }
    };
    armWatchdog(15000);

    try {
      const res = await fetch(url, {
        method: 'GET',
        mode: 'cors',
        credentials: 'omit',
        referrerPolicy: 'strict-origin-when-cross-origin',
        signal: controller.signal
      });
      clearWatchdog();

      if (controller.signal.aborted || !mountedRef.current) return;

      if (!res.ok) {
        const msg =
          res.status === 403 || res.status === 401
            ? 'Tautan video CDN ditolak atau kedaluwarsa. Tekan Coba Lagi.'
            : res.status === 429
              ? 'Server CDN video sedang sibuk (HTTP 429). Coba lagi sebentar.'
              : `Server CDN video merespons HTTP ${res.status}.`;
        advanceVideoFallback('error', msg);
        return;
      }

      const contentType = (res.headers.get('content-type') || '').toLowerCase();
      if (contentType.includes('text/html') || contentType.includes('application/json')) {
        try { await res.body?.cancel(); } catch {}
        advanceVideoFallback('error', 'Respons CDN bukan berkas video yang valid.');
        return;
      }

      const declaredTotal = Number(res.headers.get('content-length') || 0);
      const effectiveTotal =
        Number.isFinite(declaredTotal) && declaredTotal > 0 ? declaredTotal : estimateTotalBytes('video/mp4');
      const reader = res.body?.getReader();
      let chunks: ArrayBuffer[] = [];
      let receivedBytes = 0;

      if (!reader) {
        const rawBlob = await res.blob();
        if (controller.signal.aborted || !mountedRef.current) return;
        chunks = [await rawBlob.arrayBuffer()];
        receivedBytes = chunks[0].byteLength;
      } else {
        armWatchdog(15000);
        let lastPct = -1;
        while (true) {
          const { done, value } = await reader.read();
          if (controller.signal.aborted || !mountedRef.current) {
            clearWatchdog();
            try { await reader.cancel(); } catch {}
            return;
          }
          if (done) break;
          if (!value || value.length === 0) continue;
          receivedBytes += value.length;
          armWatchdog(15000);
          chunks.push(toArrayBuffer(value));
          if (effectiveTotal > 0) {
            const pct = Math.min(99, Math.round((receivedBytes / effectiveTotal) * 100));
            if (pct !== lastPct) {
              lastPct = pct;
              setStreamProgressPct(pct);
            }
          }
        }
        clearWatchdog();
      }

      if (receivedBytes < 4096) {
        advanceVideoFallback('error', 'Berkas video dari CDN kosong atau tidak lengkap.');
        return;
      }

      const vBlob = new Blob(chunks, { type: mimeType || 'video/mp4' });
      const vBlobUrl = URL.createObjectURL(vBlob);
      videoBlobUrlRef.current = vBlobUrl;
      el.src = vBlobUrl;
      applyVideoVolume();
      try {
        el.load();
      } catch {}
      videoStreamReadyRef.current = true;
      videoFetchInFlightUrlRef.current = '';
      setStreamProgressPct(null);
      if (savedTimeRef.current > 0.3 && latestRef.current.metaDurationSec > 0 && savedTimeRef.current < latestRef.current.metaDurationSec - 0.5) {
        try {
          el.currentTime = savedTimeRef.current;
        } catch {}
      }
      if (shouldResumeRef.current && latestRef.current.viewMode === 'video') {
        el.play().catch((err: any) => {
          if (err?.name === 'AbortError') return;
          if (err?.name === 'NotAllowedError') {
            shouldResumeRef.current = false;
            setIsBuffering(false);
            setIsPlaying(false);
            setPlaybackError('Browser memblokir putar otomatis. Tekan tombol Putar sekali lagi.');
            return;
          }
          advanceVideoFallback('error');
        });
      } else {
        setIsBuffering(false);
      }
    } catch (err: any) {
      clearWatchdog();
      if (err?.name === 'AbortError' || controller.signal.aborted || !mountedRef.current) return;
      advanceVideoFallback('error', describeFetchError(err, 'video'));
    }
  }, [advanceVideoFallback, estimateTotalBytes, revokeVideoBlobUrl]);

  // Pre-warm direct audio stream shortly after mount (debounced 150ms to prevent StrictMode double-fetch -> 429)
  useEffect(() => {
    if (useAudioProxyFallback) return;
    if (!activeAudioUrl) return;
    if (audioPrefetchTimerRef.current) clearTimeout(audioPrefetchTimerRef.current);
    audioPrefetchTimerRef.current = setTimeout(() => {
      audioPrefetchTimerRef.current = null;
      if (!audioProxyModeRef.current) {
        void startDirectAudioStream(activeAudioUrl, activeAudioEntry.mimeType, false);
      }
    }, 150);
    return () => {
      if (audioPrefetchTimerRef.current) {
        clearTimeout(audioPrefetchTimerRef.current);
        audioPrefetchTimerRef.current = null;
      }
    };
  }, [activeAudioUrl, activeAudioEntry.mimeType, audioRetryCount, useAudioProxyFallback, startDirectAudioStream]);

  // Start direct video stream when switching into Video mode with a resolved MP4 URL
  useEffect(() => {
    if (viewMode !== 'video' || !activeVideoUrl) return;
    void startDirectVideoStream(activeVideoUrl, activeVideoEntry.mimeType, false);
  }, [viewMode, activeVideoUrl, activeVideoEntry.mimeType, videoRetryCount, startDirectVideoStream]);

  // Preconnect direct CDN origins for instant startup
  useEffect(() => {
    if (typeof document === 'undefined') return;
    const origins = new Set<string>();
    for (const c of audioCandidates.slice(0, 2)) {
      const origin = getOriginForPreconnect(c.url);
      if (origin) origins.add(origin);
    }
    for (const c of directVideoCandidates.slice(0, 2)) {
      const origin = getOriginForPreconnect(c);
      if (origin) origins.add(origin);
    }
    const created: HTMLLinkElement[] = [];
    origins.forEach((origin) => {
      if (!document.head.querySelector(`link[rel="preconnect"][data-dz-ytm="${origin}"]`)) {
        const link = document.createElement('link');
        link.rel = 'preconnect';
        link.href = origin;
        link.dataset.dzYtm = origin;
        document.head.appendChild(link);
        created.push(link);
      }
    });
    return () => {
      created.forEach((el) => el.remove());
    };
  }, [audioCandidates, directVideoCandidates]);

  // Close three-dot stats popover on outside click / Escape
  useEffect(() => {
    if (!statsMenuOpen) return;
    const handleOutside = (e: MouseEvent | TouchEvent) => {
      if (menuContainerRef.current && !menuContainerRef.current.contains(e.target as Node)) {
        setStatsMenuOpen(false);
      }
    };
    const handleEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setStatsMenuOpen(false);
    };
    document.addEventListener('mousedown', handleOutside);
    document.addEventListener('touchstart', handleOutside);
    document.addEventListener('keydown', handleEsc);
    return () => {
      document.removeEventListener('mousedown', handleOutside);
      document.removeEventListener('touchstart', handleOutside);
      document.removeEventListener('keydown', handleEsc);
    };
  }, [statsMenuOpen]);

  // Cleanup aborts, timers, and blob URLs on unmount
  useEffect(() => {
    return () => {
      clearTimers();
      if (audioPrefetchTimerRef.current) clearTimeout(audioPrefetchTimerRef.current);
      if (seekNoticeTimerRef.current) clearTimeout(seekNoticeTimerRef.current);
      audioFetchAbortRef.current?.abort();
      videoFetchAbortRef.current?.abort();
      revokeAudioBlobUrl();
      revokeVideoBlobUrl();
    };
  }, [clearTimers, revokeAudioBlobUrl, revokeVideoBlobUrl]);

  // Keep muted & volume state synced to both media elements
  useEffect(() => {
    const effectiveVol = isMuted ? 0 : Math.max(0, Math.min(1, volume));
    if (audioRef.current) {
      audioRef.current.muted = isMuted;
      audioRef.current.volume = effectiveVol;
    }
    if (videoRef.current) {
      videoRef.current.muted = isMuted;
      videoRef.current.volume = effectiveVol;
    }
  }, [isMuted, volume]);

  const getActiveMediaEl = (): HTMLMediaElement | null =>
    viewMode === 'video' ? videoRef.current : audioRef.current;

  // Seamless switch between Foto (direct MP3 audio) and Video (direct MP4 video)
  const handleModeSwitch = (nextMode: 'foto' | 'video') => {
    if (nextMode === viewMode) return;
    clearTimers();
    setPlaybackError(null);
    setSeekNotice(null);

    const prevEl = viewMode === 'video' ? videoRef.current : audioRef.current;
    if (prevEl) {
      if (Number.isFinite(prevEl.currentTime) && prevEl.currentTime > 0) {
        savedTimeRef.current = prevEl.currentTime;
        setCurrentTime(prevEl.currentTime);
      }
      shouldResumeRef.current = !prevEl.paused || isPlaying;
      prevEl.pause();
    } else {
      shouldResumeRef.current = false;
    }

    setIsPlaying(false);
    setBufferedTime(0);
    setIsBuffering(shouldResumeRef.current);
    setViewMode(nextMode);

    if (nextMode === 'video' && !activeVideoUrl) {
      void requestFreshDirectVideoUrl();
    }
  };

  // Sync newly active element when viewMode switches
  useEffect(() => {
    const inactiveEl = viewMode === 'video' ? audioRef.current : videoRef.current;
    if (inactiveEl && !inactiveEl.paused) {
      inactiveEl.pause();
    }

    const activeEl = viewMode === 'video' ? videoRef.current : audioRef.current;
    if (!activeEl) return;

    activeEl.muted = isMuted;
    activeEl.volume = isMuted ? 0 : volume;
    setBufferedTime(getBufferedEnd(activeEl));

    if (shouldResumeRef.current && activeEl.readyState >= 1) {
      const safeDur = getFiniteMediaDuration(activeEl, metaDurationSec);
      const seekEnd = getSeekableEnd(activeEl);
      if (savedTimeRef.current > 0.3 && safeDur > 0 && savedTimeRef.current < safeDur - 0.5 && seekEnd >= savedTimeRef.current) {
        try {
          activeEl.currentTime = savedTimeRef.current;
        } catch {}
      }
      setIsBuffering(true);
      activeEl.play().catch((err: any) => {
        if (err?.name === 'AbortError') return;
        setIsBuffering(false);
        setIsPlaying(false);
      });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [viewMode]);

  const handleTogglePlay = () => {
    unlockSharedAudioContext();

    if (viewMode === 'video' && !activeVideoUrl) {
      shouldResumeRef.current = true;
      setPlaybackError(null);
      void requestFreshDirectVideoUrl();
      return;
    }

    if (viewMode === 'foto' && !activeAudioUrl) {
      shouldResumeRef.current = true;
      setPlaybackError(null);
      void requestFreshDirectAudioUrl(true);
      return;
    }

    const el = getActiveMediaEl();
    if (!el) return;

    setPlaybackError(null);
    setSeekNotice(null);

    if (el.paused) {
      shouldResumeRef.current = true;
      setIsBuffering(true);
      el.muted = isMuted;
      el.volume = isMuted ? 0 : Math.max(0, Math.min(1, volume));

      // Cancel debounce timer and kick direct CDN stream immediately on user tap (if not already in flight)
      if (viewMode === 'foto' && !audioProxyModeRef.current && !audioStreamReadyRef.current) {
        if (audioPrefetchTimerRef.current) {
          clearTimeout(audioPrefetchTimerRef.current);
          audioPrefetchTimerRef.current = null;
        }
        if (el.readyState >= 2) {
          el.play().catch((err: any) => {
            if (err?.name === 'AbortError') return;
            if (err?.name === 'NotAllowedError') {
              shouldResumeRef.current = false;
              setIsBuffering(false);
              setIsPlaying(false);
              setPlaybackError('Browser memblokir pemutaran otomatis. Tekan tombol Putar sekali lagi.');
            }
          });
          return;
        }
        if (audioFetchInFlightUrlRef.current !== activeAudioUrl) {
          void startDirectAudioStream(activeAudioUrl, activeAudioEntry.mimeType, false);
        }
        return;
      }

      // Ensure streaming proxy src is attached if retrying after a proxy error
      if (viewMode === 'foto' && audioProxyModeRef.current && !el.getAttribute('src') && audioProxyStreamUrl) {
        activateAudioProxyFallback(true);
        return;
      }

      if (viewMode === 'video' && !videoStreamReadyRef.current) {
        if (videoFetchInFlightUrlRef.current !== activeVideoUrl) {
          void startDirectVideoStream(activeVideoUrl, activeVideoEntry.mimeType, false);
        }
        return;
      }

      clearTimers();
      stallTimerRef.current = setTimeout(() => {
        const activeEl = getActiveMediaEl();
        if (activeEl && shouldResumeRef.current && (activeEl.paused || activeEl.readyState < 2)) {
          if (latestRef.current.viewMode === 'video') {
            advanceVideoFallback('timeout');
          } else {
            advanceAudioFallback('timeout');
          }
        }
      }, 9000);

      el.play().catch((err: any) => {
        if (err?.name === 'AbortError') return;
        if (err?.name === 'NotAllowedError') {
          clearTimers();
          shouldResumeRef.current = false;
          setIsBuffering(false);
          setIsPlaying(false);
          setPlaybackError('Browser memblokir pemutaran otomatis. Tekan tombol Putar sekali lagi.');
          return;
        }
        if (latestRef.current.viewMode === 'video') {
          advanceVideoFallback('error');
        } else {
          advanceAudioFallback('error');
        }
      });
    } else {
      clearTimers();
      shouldResumeRef.current = false;
      setIsBuffering(false);
      el.pause();
    }
  };

  const handleRetryPlayback = () => {
    clearTimers();
    setPlaybackError(null);
    setSeekNotice(null);
    setStreamProgressPct(null);
    shouldResumeRef.current = true;
    setIsBuffering(true);
    if (viewMode === 'video') {
      videoFetchAbortRef.current?.abort();
      loadedVideoUrlRef.current = '';
      videoFetchInFlightUrlRef.current = '';
      videoStreamReadyRef.current = false;
      setResolvedVideoUrl('');
      setVideoCandidateIdx(0);
      setVideoRetryCount(0);
      if (onResolveVideoUrl || onRefreshPreviewUrl) {
        void requestFreshDirectVideoUrl();
      } else if (activeVideoUrl) {
        void startDirectVideoStream(activeVideoUrl, activeVideoEntry.mimeType, true);
      }
    } else {
      audioFetchAbortRef.current?.abort();
      loadedAudioUrlRef.current = '';
      audioFetchInFlightUrlRef.current = '';
      audioStreamReadyRef.current = false;
      audioMseActiveRef.current = false;
      audioProxyModeRef.current = false;
      audioRefreshAttemptsRef.current = 0;
      audioProxyRetryCountRef.current = 0;
      setUseAudioProxyFallback(false);
      setRefreshedAudioUrl('');
      setAudioCandidateIdx(0);
      setAudioRetryCount(0);
      if (onRefreshPreviewUrl) {
        void requestFreshDirectAudioUrl(true);
      } else if (activeAudioUrl) {
        void startDirectAudioStream(activeAudioUrl, activeAudioEntry.mimeType, true);
      }
    }
  };

  const handleSeek = (e: React.ChangeEvent<HTMLInputElement>) => {
    const requested = Number(e.target.value);
    if (!Number.isFinite(requested) || requested < 0) return;

    const el = getActiveMediaEl();
    if (!el) {
      setCurrentTime(requested);
      savedTimeRef.current = requested;
      return;
    }

    const seekEnd = getSeekableEnd(el);
    const bufEnd = getBufferedEnd(el);
    const maxReachable = seekEnd > 0 ? seekEnd : bufEnd;

    if (maxReachable > 0 && requested > maxReachable + 0.5 && el.readyState < 4) {
      const clamped = Math.max(0, maxReachable - 0.3);
      try {
        el.currentTime = clamped;
      } catch {}
      setCurrentTime(clamped);
      savedTimeRef.current = clamped;
      showTransientSeekNotice(`Baru termuat hingga ${formatSecs(maxReachable)} — sedang mengalir...`);
      return;
    }

    try {
      el.currentTime = requested;
      setCurrentTime(requested);
      savedTimeRef.current = requested;
    } catch {
      showTransientSeekNotice('Menunggu aliran CDN siap untuk digeser...');
    }
  };

  const handleSkip = (deltaSec: number) => {
    const el = getActiveMediaEl();
    if (!el) return;
    const maxDur = getFiniteMediaDuration(el, Math.max(duration, metaDurationSec));
    const baseTime = Number.isFinite(el.currentTime) ? el.currentTime : 0;
    const rawNext = baseTime + deltaSec;
    let nextTime = maxDur > 0 ? Math.max(0, Math.min(maxDur, rawNext)) : Math.max(0, rawNext);

    const seekEnd = getSeekableEnd(el);
    const bufEnd = getBufferedEnd(el);
    const maxReachable = seekEnd > 0 ? seekEnd : bufEnd;
    if (deltaSec > 0 && maxReachable > 0 && nextTime > maxReachable + 0.5 && el.readyState < 4) {
      nextTime = Math.max(0, maxReachable - 0.25);
      showTransientSeekNotice(`Baru termuat hingga ${formatSecs(maxReachable)}...`);
    }

    try {
      el.currentTime = nextTime;
      setCurrentTime(nextTime);
      savedTimeRef.current = nextTime;
    } catch {}
  };

  const handleVolumeChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const nextVol = Math.max(0, Math.min(1, Number(e.target.value)));
    if (!Number.isFinite(nextVol)) return;
    setVolume(nextVol);
    if (nextVol > 0) {
      lastNonZeroVolumeRef.current = nextVol;
      if (isMuted) setIsMuted(false);
    } else {
      setIsMuted(true);
    }
  };

  const handleToggleMute = () => {
    if (isMuted || volume === 0) {
      const restoreVol = lastNonZeroVolumeRef.current > 0 ? lastNonZeroVolumeRef.current : 1;
      setVolume(restoreVol);
      setIsMuted(false);
    } else {
      if (volume > 0) lastNonZeroVolumeRef.current = volume;
      setIsMuted(true);
    }
  };

  const handleFullscreen = () => {
    const v = videoRef.current;
    if (!v) return;
    if (typeof document !== 'undefined' && document.fullscreenElement) {
      document.exitFullscreen?.().catch(() => {});
    } else if (v.requestFullscreen) {
      v.requestFullscreen().catch(() => {});
    } else if ((v as any).webkitEnterFullscreen) {
      try {
        (v as any).webkitEnterFullscreen();
      } catch {}
    }
  };

  // Build MP3 bitrate options strictly sorted from lowest (64 kbps) to highest (320 kbps)
  const mp3Options = useMemo(() => {
    const existingAudioFormats = media.formats.filter((f) => f.type === 'audio');
    const trackDur = media.duration || duration || 0;

    return YT_MUSIC_BITRATE_TIERS.map(({ kbps, subtitle, badge }) => {
      const matched = existingAudioFormats.find((f) =>
        new RegExp(`\\b${kbps}\\b`).test(`${f.resolution || ''} ${f.quality || ''} ${f.id || ''}`)
      );
      const estMb =
        trackDur > 0
          ? `~ ${Math.max(0.2, +((trackDur * kbps) / 8 / 1024).toFixed(1))} MB`
          : matched?.filesize || '';

      const fmtObj: MediaFormat = matched
        ? {
            ...matched,
            id: matched.id || `ytm-audio-${kbps}`,
            quality: `${kbps} kbps (MP3)`,
            resolution: `${kbps} kbps`,
            type: 'audio',
            extension: 'mp3',
            filesize: estMb || matched.filesize,
            needsResolution: matched.needsResolution ?? !Boolean(matched.url && matched.url.startsWith('http'))
          }
        : {
            id: `ytm-audio-${kbps}`,
            quality: `${kbps} kbps (MP3)`,
            resolution: `${kbps} kbps`,
            type: 'audio',
            extension: 'mp3',
            url: '',
            isDirect: false,
            needsResolution: true,
            filesize: estMb || undefined
          };

      return {
        key: fmtObj.id || `ytm-audio-${kbps}`,
        kbps,
        label: `MP3 · ${kbps} kbps`,
        subtitle: `${subtitle}${estMb ? ` · ${estMb}` : ''}`,
        badge,
        format: fmtObj
      };
    });
  }, [media.formats, media.duration, duration]);

  const effectiveDuration =
    Number.isFinite(duration) && duration > 0
      ? duration
      : metaDurationSec > 0
        ? metaDurationSec
        : Number.isFinite(currentTime) && currentTime > 0
          ? currentTime
          : 0;
  const progressPct =
    effectiveDuration > 0 && Number.isFinite(currentTime)
      ? Math.min(100, Math.max(0, (currentTime / effectiveDuration) * 100))
      : 0;
  const bufferedPct =
    streamProgressPct !== null
      ? Math.max(progressPct, streamProgressPct)
      : effectiveDuration > 0 && Number.isFinite(bufferedTime)
        ? Math.min(100, Math.max(progressPct, (bufferedTime / effectiveDuration) * 100))
        : 0;

  const volumePercent = isMuted ? 0 : Math.round(volume * 100);
  const canClickPlay = Boolean(
    viewMode === 'video'
      ? (activeVideoUrl || onResolveVideoUrl || onRefreshPreviewUrl)
      : (activeAudioUrl || onRefreshPreviewUrl)
  );

  const statusCenterLabel = (() => {
    if (seekNotice) return seekNotice;
    if (isBuffering) {
      return streamProgressPct !== null && streamProgressPct > 0 && streamProgressPct < 100
        ? `Memuat ${streamProgressPct}%`
        : 'Memuat CDN...';
    }
    return viewMode === 'video' ? 'Memutar Video' : 'Memutar Audio';
  })();

  return (
    <div className="w-full max-w-[520px] mx-auto space-y-3.5 dz-animate-enter">
      {/* Top Bar: Minimal Back + YouTube Music Brand Label */}
      <div className="flex items-center justify-between gap-3">
        <button
          type="button"
          onClick={onBackToHome}
          className="h-9 inline-flex items-center gap-1.5 px-3 rounded-lg bg-white dark:bg-[#181818] border border-neutral-200 dark:border-neutral-800 hover:border-red-400/70 dark:hover:border-red-500/50 text-neutral-800 dark:text-neutral-100 hover:text-red-600 dark:hover:text-red-400 text-xs sm:text-sm font-semibold transition-colors cursor-pointer active:scale-[0.98]"
          aria-label="Kembali ke Beranda"
        >
          <ArrowLeft className="w-4 h-4" />
          <span>Kembali</span>
        </button>

        <div className="flex items-center gap-2 text-xs font-semibold tabular-nums truncate">
          <span className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-md bg-red-600 text-white font-bold tracking-tight">
            <span className="w-3.5 h-3.5 rounded-full bg-white/20 flex items-center justify-center">
              <Play className="w-2 h-2 fill-current ml-0.5" />
            </span>
            <span>YT Music</span>
          </span>
          <span className="text-neutral-400 dark:text-neutral-600" aria-hidden="true">·</span>
          <span className="text-neutral-600 dark:text-neutral-400">MP3</span>
          {effectiveDuration > 0 && (
            <>
              <span className="text-neutral-400 dark:text-neutral-600" aria-hidden="true">·</span>
              <span className="text-neutral-600 dark:text-neutral-400 font-mono">{formatSecs(effectiveDuration)}</span>
            </>
          )}
        </div>
      </div>

      {/* Main YouTube Music Stage Card */}
      <div className="relative rounded-2xl bg-white dark:bg-[#0f0f0f] border border-neutral-200 dark:border-neutral-800/90 overflow-hidden shadow-lg shadow-neutral-900/5 dark:shadow-black/50">
        {/* Subtle YT Music ambient red glow at top */}
        <div
          className={`pointer-events-none absolute inset-x-0 top-0 h-44 bg-gradient-to-b from-red-600/12 via-red-500/5 to-transparent dark:from-red-600/20 dark:via-red-900/10 dark:to-transparent transition-opacity duration-500 ${
            isPlaying ? 'opacity-100' : 'opacity-70'
          }`}
          aria-hidden="true"
        />

        <div className="relative p-4 sm:p-5 space-y-3.5">
          {/* 1. TITLE & ARTIST — Positioned ABOVE the Foto/Video box */}
          <div className="space-y-1 text-center sm:text-left px-0.5">
            <h1 className="text-base sm:text-lg font-extrabold tracking-tight text-neutral-950 dark:text-white leading-snug line-clamp-2 text-balance">
              {media.title || 'YouTube Music Track'}
            </h1>
            <p className="text-xs sm:text-sm font-medium text-neutral-600 dark:text-neutral-400 truncate flex items-center justify-center sm:justify-start gap-1.5">
              <span className="text-neutral-800 dark:text-neutral-200 font-semibold truncate">
                {media.author || 'YouTube Music'}
              </span>
              {media.album && (
                <>
                  <span className="text-neutral-400 dark:text-neutral-600" aria-hidden="true">·</span>
                  <span className="truncate">{media.album}</span>
                </>
              )}
            </p>
          </div>

          {/* 2. FOTO / VIDEO STAGE — with Three-Dot Stats Menu in top-right corner */}
          <div className="relative w-full">
            {/* Three-Dot Stats Button & Popover (top-right inside media area) */}
            <div ref={menuContainerRef} className="absolute top-2.5 right-2.5 z-30">
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  setStatsMenuOpen((o) => !o);
                }}
                aria-label="Lihat statistik lagu"
                aria-expanded={statsMenuOpen}
                aria-haspopup="menu"
                className="w-8 h-8 rounded-full bg-black/60 hover:bg-black/80 text-white border border-white/15 backdrop-blur-md flex items-center justify-center transition-all duration-150 cursor-pointer active:scale-95 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-500"
              >
                <MoreVertical className="w-4 h-4" />
              </button>

              {statsMenuOpen && (
                <div
                  role="menu"
                  className="absolute right-0 mt-2 w-52 rounded-xl bg-white/95 dark:bg-[#212121]/95 backdrop-blur-xl border border-neutral-200 dark:border-neutral-700/80 shadow-2xl shadow-black/30 p-3 space-y-2.5 dz-animate-enter-fast"
                >
                  <div className="flex items-center justify-between text-[11px] font-bold uppercase tracking-wider text-neutral-500 dark:text-neutral-400 pb-1.5 border-b border-neutral-200 dark:border-neutral-700/80">
                    <span>Statistik</span>
                    <span className="text-red-600 dark:text-red-400 normal-case font-semibold">YT Music</span>
                  </div>

                  <div className="space-y-2 text-xs">
                    <div className="flex items-center justify-between gap-3">
                      <span className="inline-flex items-center gap-1.5 text-neutral-600 dark:text-neutral-300">
                        <Eye className="w-3.5 h-3.5 text-neutral-400" />
                        <span>Views</span>
                      </span>
                      <span className="font-bold tabular-nums text-neutral-950 dark:text-white">
                        {formatCount(media.views)}
                      </span>
                    </div>

                    <div className="flex items-center justify-between gap-3">
                      <span className="inline-flex items-center gap-1.5 text-neutral-600 dark:text-neutral-300">
                        <Heart className="w-3.5 h-3.5 text-red-500" />
                        <span>Like</span>
                      </span>
                      <span className="font-bold tabular-nums text-neutral-950 dark:text-white">
                        {formatCount(media.likes)}
                      </span>
                    </div>

                    <div className="flex items-center justify-between gap-3">
                      <span className="inline-flex items-center gap-1.5 text-neutral-600 dark:text-neutral-300">
                        <MessageCircle className="w-3.5 h-3.5 text-amber-500" />
                        <span>Komen</span>
                      </span>
                      <span className="font-bold tabular-nums text-neutral-950 dark:text-white">
                        {formatCount(media.comments)}
                      </span>
                    </div>
                  </div>

                  {effectiveDuration > 0 && (
                    <div className="pt-1.5 border-t border-neutral-200 dark:border-neutral-700/80 flex items-center justify-between text-[11px] text-neutral-500 dark:text-neutral-400">
                      <span className="inline-flex items-center gap-1">
                        <Clock className="w-3 h-3" />
                        <span>Durasi</span>
                      </span>
                      <span className="font-mono tabular-nums font-semibold text-neutral-800 dark:text-neutral-200">
                        {formatSecs(effectiveDuration)}
                      </span>
                    </div>
                  )}
                </div>
              )}
            </div>

            {/* Soft NCS-style beat-reactive crimson aura behind media box */}
            <div
              ref={beatViz.beatGlowRef}
              aria-hidden="true"
              className={`pointer-events-none mx-auto rounded-2xl absolute inset-0 blur-xl bg-gradient-to-tr from-red-600/45 via-rose-500/25 to-orange-500/35 dark:from-red-600/55 dark:via-red-500/30 dark:to-rose-600/40 transition-opacity duration-300 ${
                viewMode === 'video' ? 'max-w-full' : 'max-w-[300px] sm:max-w-[320px]'
              } ${isPlaying ? '' : '!opacity-0'}`}
              style={{ opacity: 0 }}
            />

            {/* Smooth Morphing Stage Container */}
            <div
              className={`relative w-full mx-auto rounded-xl overflow-hidden bg-neutral-950 border border-neutral-200/80 dark:border-neutral-800 transition-all duration-300 ease-out ${
                viewMode === 'video' ? 'aspect-video' : 'aspect-square max-w-[300px] sm:max-w-[320px]'
              } ${
                isPlaying
                  ? 'shadow-2xl shadow-red-600/25 dark:shadow-red-900/50 ring-1 ring-red-500/40'
                  : 'shadow-md shadow-black/20'
              }`}
            >
              {/* FOTO layer (artwork + beat-reactive thump scale & 7-bar visualizer) */}
              <div
                onClick={() => viewMode === 'foto' && handleTogglePlay()}
                className={`absolute inset-0 flex items-center justify-center transition-all duration-300 ease-out cursor-pointer ${
                  viewMode === 'foto'
                    ? 'opacity-100 scale-100 pointer-events-auto z-10'
                    : 'opacity-0 scale-95 pointer-events-none z-0'
                }`}
              >
                <div
                  ref={beatViz.beatScaleRef}
                  className="w-full h-full will-change-transform"
                >
                  {media.thumbnail ? (
                    <img
                      src={media.thumbnail}
                      alt={media.title || 'Cover YouTube Music'}
                      decoding="async"
                      referrerPolicy="no-referrer"
                      className="w-full h-full object-cover"
                    />
                  ) : (
                    <div className="w-full h-full bg-gradient-to-br from-neutral-900 via-red-950/60 to-black flex items-center justify-center">
                      <Music className="w-16 h-16 text-red-500/80" />
                    </div>
                  )}
                </div>

                {/* Subtle bottom gradient for crisp equalizer contrast */}
                <div className="pointer-events-none absolute inset-x-0 bottom-0 h-24 bg-gradient-to-t from-black/75 via-black/20 to-transparent" />

                {/* Play hint overlay when paused */}
                <div
                  className={`pointer-events-none absolute inset-0 flex items-center justify-center transition-opacity duration-200 ${
                    !isPlaying && !isBuffering && viewMode === 'foto' ? 'opacity-0 hover:opacity-100' : 'opacity-0'
                  }`}
                >
                  <span className="w-12 h-12 rounded-full bg-black/55 backdrop-blur-sm border border-white/20 flex items-center justify-center text-white">
                    <Play className="w-5 h-5 fill-current ml-0.5" />
                  </span>
                </div>
              </div>

              {/* VIDEO layer (direct CDN MP4 stream; controlled by the separate player bar below) */}
              <div
                className={`absolute inset-0 bg-black transition-all duration-300 ease-out ${
                  viewMode === 'video'
                    ? 'opacity-100 scale-100 pointer-events-auto z-10'
                    : 'opacity-0 scale-105 pointer-events-none z-0'
                }`}
              >
                {viewMode === 'video' && (
                  <video
                    ref={videoRef}
                    poster={media.thumbnail || undefined}
                    playsInline
                    preload="auto"
                    onClick={handleTogglePlay}
                    onLoadedMetadata={(e) => {
                      const v = e.currentTarget;
                      const safeDur = getFiniteMediaDuration(v, metaDurationSec);
                      if (safeDur > 0) setDuration(safeDur);
                      setBufferedTime(getBufferedEnd(v));
                      const seekEnd = getSeekableEnd(v);
                      if (savedTimeRef.current > 0.3 && safeDur > 0 && savedTimeRef.current < safeDur - 0.5 && seekEnd >= savedTimeRef.current) {
                        try {
                          v.currentTime = savedTimeRef.current;
                        } catch {}
                      }
                      if (viewMode === 'video' && shouldResumeRef.current) {
                        v.play().catch((err: any) => {
                          if (err?.name === 'AbortError') return;
                          if (err?.name === 'NotAllowedError') {
                            shouldResumeRef.current = false;
                            setIsBuffering(false);
                            setIsPlaying(false);
                            setPlaybackError('Browser memblokir putar otomatis. Tekan tombol Putar sekali lagi.');
                            return;
                          }
                          if (!videoFetchInFlightUrlRef.current) advanceVideoFallback('error');
                        });
                      }
                    }}
                    onCanPlay={(e) => {
                      if (viewMode !== 'video') return;
                      clearTimers();
                      setBufferedTime(getBufferedEnd(e.currentTarget));
                      if (shouldResumeRef.current && e.currentTarget.paused) {
                        e.currentTarget.play().catch((err: any) => {
                          if (err?.name === 'AbortError') return;
                          if (err?.name === 'NotAllowedError') {
                            shouldResumeRef.current = false;
                            setIsBuffering(false);
                            setIsPlaying(false);
                            setPlaybackError('Browser memblokir putar otomatis. Tekan tombol Putar sekali lagi.');
                            return;
                          }
                          advanceVideoFallback('error');
                        });
                      } else {
                        setIsBuffering(false);
                      }
                    }}
                    onProgress={(e) => {
                      if (viewMode !== 'video') return;
                      setBufferedTime(getBufferedEnd(e.currentTarget));
                    }}
                    onPlaying={() => {
                      if (viewMode !== 'video') return;
                      clearTimers();
                      shouldResumeRef.current = false;
                      setIsBuffering(false);
                      setPlaybackError(null);
                      setIsPlaying(true);
                    }}
                    onPause={() => {
                      if (viewMode === 'video') {
                        setIsPlaying(false);
                        if (!shouldResumeRef.current) {
                          setIsBuffering(false);
                        }
                      }
                    }}
                    onEnded={() => {
                      if (viewMode === 'video') {
                        clearTimers();
                        shouldResumeRef.current = false;
                        setIsPlaying(false);
                        setIsBuffering(false);
                        setCurrentTime(0);
                        savedTimeRef.current = 0;
                      }
                    }}
                    onDurationChange={(e) => {
                      if (viewMode !== 'video') return;
                      const safeDur = getFiniteMediaDuration(e.currentTarget, 0);
                      if (safeDur > 0) setDuration(safeDur);
                    }}
                    onTimeUpdate={(e) => {
                      if (viewMode !== 'video') return;
                      const v = e.currentTarget;
                      const t = Number.isFinite(v.currentTime) ? v.currentTime : 0;
                      setCurrentTime(t);
                      savedTimeRef.current = t;
                      setBufferedTime(getBufferedEnd(v));
                      const safeDur = getFiniteMediaDuration(v, 0);
                      if (safeDur > 0 && Math.abs(safeDur - duration) > 1) {
                        setDuration(safeDur);
                      }
                    }}
                    onWaiting={() => {
                      if (viewMode === 'video' && (isPlaying || shouldResumeRef.current)) {
                        setIsBuffering(true);
                      }
                    }}
                    onVolumeChange={(e) => {
                      if (viewMode !== 'video') return;
                      const v = e.currentTarget;
                      setIsMuted(v.muted || v.volume === 0);
                      if (!v.muted && v.volume > 0) setVolume(v.volume);
                    }}
                    onError={() => {
                      if (viewMode !== 'video' || !videoStreamReadyRef.current) return;
                      if (shouldResumeRef.current || isPlaying || isBuffering) {
                        advanceVideoFallback('error');
                      }
                    }}
                    className="w-full h-full object-contain cursor-pointer"
                  />
                )}

                {/* Buffering indicator for video */}
                {viewMode === 'video' && (isBuffering || isResolvingVideo) && !playbackError && (
                  <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center gap-2 bg-black/40">
                    <Loader2 className="w-7 h-7 text-red-500 animate-spin" />
                    <span className="text-[11px] font-medium text-neutral-200 tabular-nums">
                      {isResolvingVideo
                        ? 'Menyiapkan stream video CDN...'
                        : streamProgressPct !== null && streamProgressPct < 100
                          ? `Memuat video... ${streamProgressPct}%`
                          : 'Memuat video CDN...'}
                    </span>
                  </div>
                )}

                {/* Video error fallback */}
                {viewMode === 'video' && playbackError && (
                  <div className="absolute inset-0 flex flex-col items-center justify-center gap-2.5 p-4 text-center bg-neutral-950/92">
                    <AlertCircle className="w-6 h-6 text-red-500" />
                    <p className="text-xs text-neutral-200 font-medium max-w-xs leading-relaxed">
                      {playbackError}
                    </p>
                    <button
                      type="button"
                      onClick={handleRetryPlayback}
                      className="px-3.5 py-1.5 rounded-full bg-red-600 hover:bg-red-500 text-white text-xs font-semibold cursor-pointer transition-colors"
                    >
                      Coba Lagi
                    </button>
                  </div>
                )}
              </div>

              {/* 7-bar beat-reactive audio visualizer inside the Foto / Video stage */}
              <div className="pointer-events-none absolute bottom-3 left-3 z-20">
                <EqualizerBars
                  barsRef={beatViz.stageBarsRef}
                  count={7}
                  theme="ytm"
                  variant="stage"
                  isPlaying={isPlaying}
                />
              </div>
            </div>
          </div>

          {/* 3. COMPACT FOTO / VIDEO SWITCH — Positioned BELOW media box, LEFT side */}
          <div className="flex items-center justify-between gap-2 pt-0.5">
            <div
              role="tablist"
              aria-label="Pilih mode pratinjau"
              className="inline-flex items-center p-0.5 rounded-lg bg-neutral-100 dark:bg-[#1a1a1a] border border-neutral-200 dark:border-neutral-800"
            >
              <button
                type="button"
                role="tab"
                aria-selected={viewMode === 'foto'}
                onClick={() => handleModeSwitch('foto')}
                className={`h-7 px-2.5 rounded-md inline-flex items-center gap-1.5 text-[11px] font-semibold transition-all duration-200 cursor-pointer ${
                  viewMode === 'foto'
                    ? 'bg-red-600 text-white shadow-sm'
                    : 'text-neutral-600 dark:text-neutral-400 hover:text-neutral-950 dark:hover:text-white'
                }`}
              >
                <ImageIcon className="w-3 h-3" />
                <span>Foto</span>
              </button>

              <button
                type="button"
                role="tab"
                aria-selected={viewMode === 'video'}
                onClick={() => handleModeSwitch('video')}
                className={`h-7 px-2.5 rounded-md inline-flex items-center gap-1.5 text-[11px] font-semibold transition-all duration-200 cursor-pointer ${
                  viewMode === 'video'
                    ? 'bg-red-600 text-white shadow-sm'
                    : 'text-neutral-600 dark:text-neutral-400 hover:text-neutral-950 dark:hover:text-white'
                }`}
              >
                <Film className="w-3 h-3" />
                <span>Video</span>
              </button>
            </div>

            {viewMode === 'video' && (
              <button
                type="button"
                onClick={handleFullscreen}
                title="Layar penuh"
                aria-label="Layar penuh video"
                className="h-7 px-2 rounded-md text-neutral-500 dark:text-neutral-400 hover:text-neutral-900 dark:hover:text-white hover:bg-neutral-100 dark:hover:bg-neutral-800 inline-flex items-center gap-1 text-[11px] font-medium transition-colors cursor-pointer"
              >
                <Maximize2 className="w-3.5 h-3.5" />
                <span className="hidden sm:inline">Penuh</span>
              </button>
            )}
          </div>
        </div>
      </div>

      {/* Hidden standalone <audio> element used strictly in Foto mode (direct CDN via CORS fetch/MSE, zero proxy) */}
      <audio
        ref={audioRef}
        preload="auto"
        className="hidden"
        onLoadedMetadata={(e) => {
          const a = e.currentTarget;
          const safeDur = getFiniteMediaDuration(a, metaDurationSec);
          if (safeDur > 0) setDuration(safeDur);
          setBufferedTime(getBufferedEnd(a));
          const seekEnd = getSeekableEnd(a);
          if (viewMode === 'foto' && savedTimeRef.current > 0.3 && safeDur > 0 && savedTimeRef.current < safeDur - 0.5 && seekEnd >= savedTimeRef.current) {
            try {
              a.currentTime = savedTimeRef.current;
            } catch {}
          }
          if (viewMode === 'foto' && shouldResumeRef.current && a.readyState >= 2) {
            a.play().catch((err: any) => {
              if (err?.name === 'AbortError') return;
              if (err?.name === 'NotAllowedError') {
                shouldResumeRef.current = false;
                setIsBuffering(false);
                setIsPlaying(false);
                setPlaybackError('Browser memblokir putar otomatis. Tekan tombol Putar sekali lagi.');
                return;
              }
              if (!audioMseActiveRef.current && !audioFetchInFlightUrlRef.current) {
                advanceAudioFallback('error');
              }
            });
          }
        }}
        onCanPlay={(e) => {
          if (viewMode !== 'foto') return;
          clearTimers();
          setBufferedTime(getBufferedEnd(e.currentTarget));
          if (shouldResumeRef.current && e.currentTarget.paused) {
            e.currentTarget.play().catch((err: any) => {
              if (err?.name === 'AbortError') return;
              if (err?.name === 'NotAllowedError') {
                shouldResumeRef.current = false;
                setIsBuffering(false);
                setIsPlaying(false);
                setPlaybackError('Browser memblokir putar otomatis. Tekan tombol Putar sekali lagi.');
                return;
              }
              if (!audioMseActiveRef.current && !audioFetchInFlightUrlRef.current) {
                advanceAudioFallback('error');
              }
            });
          } else {
            setIsBuffering(false);
          }
        }}
        onProgress={(e) => {
          if (viewMode !== 'foto') return;
          setBufferedTime(getBufferedEnd(e.currentTarget));
        }}
        onPlaying={() => {
          if (viewMode === 'foto') {
            clearTimers();
            shouldResumeRef.current = false;
            setIsBuffering(false);
            setPlaybackError(null);
            setIsPlaying(true);
          }
        }}
        onPause={() => {
          if (viewMode === 'foto') {
            setIsPlaying(false);
            if (!shouldResumeRef.current) {
              setIsBuffering(false);
            }
          }
        }}
        onEnded={() => {
          if (viewMode === 'foto') {
            clearTimers();
            shouldResumeRef.current = false;
            setIsPlaying(false);
            setIsBuffering(false);
            setCurrentTime(0);
            savedTimeRef.current = 0;
          }
        }}
        onDurationChange={(e) => {
          if (viewMode !== 'foto') return;
          const safeDur = getFiniteMediaDuration(e.currentTarget, 0);
          if (safeDur > 0) setDuration(safeDur);
        }}
        onTimeUpdate={(e) => {
          if (viewMode === 'foto') {
            const a = e.currentTarget;
            const t = Number.isFinite(a.currentTime) ? a.currentTime : 0;
            setCurrentTime(t);
            savedTimeRef.current = t;
            setBufferedTime(getBufferedEnd(a));
            const safeDur = getFiniteMediaDuration(a, 0);
            if (safeDur > 0 && Math.abs(safeDur - duration) > 1) {
              setDuration(safeDur);
            }
          }
        }}
        onWaiting={() => {
          if (viewMode === 'foto' && (isPlaying || shouldResumeRef.current)) {
            setIsBuffering(true);
          }
        }}
        onVolumeChange={(e) => {
          if (viewMode !== 'foto') return;
          const a = e.currentTarget;
          setIsMuted(a.muted || a.volume === 0);
          if (!a.muted && a.volume > 0) setVolume(a.volume);
        }}
        onError={() => {
          if (viewMode !== 'foto') return;
          // While MSE is actively downloading, let the in-flight reader finish and switch cleanly to Blob fallback
          if (audioMseActiveRef.current && audioFetchInFlightUrlRef.current) {
            audioMseActiveRef.current = false;
            return;
          }
          if (!audioStreamReadyRef.current) return;
          if (shouldResumeRef.current || isPlaying || isBuffering) {
            advanceAudioFallback('error');
          }
        }}
      />

      {/* 4. SEPARATE PLAYBACK CONTROLLER CARD — Below the Foto/Video toggle row */}
      <div className="rounded-2xl bg-white dark:bg-[#141414] border border-neutral-200 dark:border-neutral-800/90 p-4 shadow-sm space-y-3 transition-colors duration-200">
        {/* Progress Scrubber Bar (with buffered indicator) */}
        <div className="space-y-1.5">
          <div className="relative flex items-center h-4 group">
            <div className="relative w-full h-1 rounded-full bg-neutral-200 dark:bg-neutral-700/80 overflow-hidden transition-all duration-150 group-hover:h-1.5">
              {/* Buffered / stream download progress bar */}
              <div
                className="absolute inset-y-0 left-0 bg-neutral-300 dark:bg-neutral-500/70 transition-[width] duration-200 ease-out"
                style={{ width: `${bufferedPct}%` }}
              />
              {/* Played bar */}
              <div
                className="relative h-full bg-red-600 dark:bg-[#ff0000] transition-[width] duration-150 ease-linear"
                style={{ width: `${progressPct}%` }}
              />
            </div>
            <input
              type="range"
              min={0}
              max={effectiveDuration || 1}
              step={0.1}
              value={Math.min(currentTime, effectiveDuration || 1)}
              onChange={handleSeek}
              aria-label="Geser posisi pemutaran"
              className="absolute inset-0 w-full h-full opacity-0 cursor-pointer"
            />
            <span
              className="pointer-events-none absolute w-3 h-3 rounded-full bg-red-600 dark:bg-[#ff0000] shadow-md shadow-red-600/40 -ml-1.5 scale-90 group-hover:scale-110 transition-transform duration-150"
              style={{ left: `${progressPct}%` }}
              aria-hidden="true"
            />
          </div>

          <div className="flex items-center justify-between text-[11px] font-mono tabular-nums text-neutral-500 dark:text-neutral-400">
            <span>{formatSecs(currentTime)}</span>
            <span className="font-sans text-[10px] font-semibold tracking-wide text-neutral-400 dark:text-neutral-500 uppercase truncate px-2">
              {statusCenterLabel}
            </span>
            <span>{formatSecs(effectiveDuration)}</span>
          </div>
        </div>

        {/* Transport Controls */}
        <div className="flex items-center justify-between gap-2">
          {/* Mute + Compact Volume Slider */}
          <div className="flex items-center gap-1.5 min-w-0">
            <button
              type="button"
              onClick={handleToggleMute}
              aria-label={isMuted || volume === 0 ? 'Nyalakan suara' : 'Bisukan suara'}
              className="w-8 h-8 rounded-full flex items-center justify-center text-neutral-600 dark:text-neutral-300 hover:text-neutral-950 dark:hover:text-white hover:bg-neutral-100 dark:hover:bg-neutral-800 transition-colors cursor-pointer active:scale-95 shrink-0"
            >
              {isMuted || volume === 0 ? (
                <VolumeX className="w-4 h-4 text-red-500" />
              ) : volume < 0.5 ? (
                <Volume1 className="w-4 h-4" />
              ) : (
                <Volume2 className="w-4 h-4" />
              )}
            </button>
            <div className="relative flex items-center w-14 sm:w-16 h-4 group">
              <div className="w-full h-1 rounded-full bg-neutral-200 dark:bg-neutral-700 overflow-hidden">
                <div
                  className="h-full bg-red-600 dark:bg-[#ff0000]"
                  style={{ width: `${volumePercent}%` }}
                />
              </div>
              <input
                type="range"
                min={0}
                max={1}
                step={0.05}
                value={isMuted ? 0 : volume}
                onChange={handleVolumeChange}
                aria-label="Atur volume"
                className="absolute inset-0 w-full h-full opacity-0 cursor-pointer"
              />
              <span
                className="pointer-events-none absolute w-2.5 h-2.5 rounded-full bg-red-600 dark:bg-[#ff0000] -ml-1 scale-90 group-hover:scale-110 transition-transform duration-150"
                style={{ left: `${volumePercent}%` }}
                aria-hidden="true"
              />
            </div>
          </div>

          <div className="flex items-center gap-2 sm:gap-3 shrink-0">
            <button
              type="button"
              onClick={() => handleSkip(-10)}
              aria-label="Mundur 10 detik"
              className="w-9 h-9 rounded-full flex items-center justify-center text-neutral-600 dark:text-neutral-300 hover:text-neutral-950 dark:hover:text-white hover:bg-neutral-100 dark:hover:bg-neutral-800 transition-colors cursor-pointer active:scale-90"
            >
              <RotateCcw className="w-4 h-4" />
            </button>

            <button
              type="button"
              onClick={handleTogglePlay}
              disabled={!canClickPlay}
              aria-label={isBuffering ? 'Memuat' : isPlaying ? 'Jeda' : 'Putar'}
              className="w-12 h-12 rounded-full bg-red-600 hover:bg-red-500 active:bg-red-700 text-white shadow-lg shadow-red-600/30 flex items-center justify-center transition-all duration-150 cursor-pointer active:scale-92 disabled:opacity-50"
            >
              {isBuffering ? (
                <Loader2 className="w-5 h-5 animate-spin" />
              ) : isPlaying ? (
                <Pause className="w-5 h-5 fill-current" />
              ) : (
                <Play className="w-5 h-5 fill-current ml-0.5" />
              )}
            </button>

            <button
              type="button"
              onClick={() => handleSkip(10)}
              aria-label="Maju 10 detik"
              className="w-9 h-9 rounded-full flex items-center justify-center text-neutral-600 dark:text-neutral-300 hover:text-neutral-950 dark:hover:text-white hover:bg-neutral-100 dark:hover:bg-neutral-800 transition-colors cursor-pointer active:scale-90"
            >
              <RotateCw className="w-4 h-4" />
            </button>
          </div>

          <div className="w-11 h-8 flex items-center justify-end shrink-0">
            <EqualizerBars
              barsRef={beatViz.playerBarsRef}
              count={5}
              theme="ytm"
              variant="player"
              isPlaying={isPlaying}
            />
          </div>
        </div>

        {/* Inline playback error banner with retry (Foto / Audio mode) */}
        {viewMode === 'foto' && playbackError && (
          <div className="p-2.5 rounded-xl bg-red-50 dark:bg-red-950/60 border border-red-200 dark:border-red-900/70 text-red-700 dark:text-red-200 text-xs flex items-center justify-between gap-2">
            <div className="flex items-start gap-2 min-w-0">
              <AlertCircle className="w-4 h-4 text-red-500 shrink-0 mt-0.5" />
              <span className="leading-snug">{playbackError}</span>
            </div>
            <button
              type="button"
              onClick={handleRetryPlayback}
              className="px-2.5 py-1 rounded-lg bg-red-600 hover:bg-red-500 text-white text-[11px] font-semibold shrink-0 cursor-pointer transition-colors"
            >
              Coba Lagi
            </button>
          </div>
        )}
      </div>

      {/* Optional Post-Download Inline URL Composer */}
      {nextUrlComposer}

      {/* Error notice if download failed */}
      {errorMessage && (
        <div className="p-3 rounded-xl bg-red-50 dark:bg-red-950/60 border border-red-200 dark:border-red-900/70 text-red-700 dark:text-red-200 text-xs flex items-start gap-2">
          <AlertCircle className="w-4 h-4 text-red-500 shrink-0 mt-0.5" />
          <span className="leading-relaxed">{errorMessage}</span>
        </div>
      )}

      {/* 5. AUDIO (MP3) BITRATE PICKER — Lowest (64 kbps) to Highest (320 kbps) */}
      <section aria-label="Pilih Kualitas Audio MP3 YouTube Music" className="space-y-2 pt-1">
        <div className="flex items-end justify-between gap-2 px-0.5">
          <div>
            <h2 className="text-sm font-bold text-neutral-950 dark:text-white">
              Pilih Kualitas Audio (MP3)
            </h2>
            <p className="text-[11px] text-neutral-500 dark:text-neutral-400">
              Diurutkan dari bitrate terendah hingga tertinggi
            </p>
          </div>
          <span className="text-[11px] font-mono font-semibold text-red-600 dark:text-red-400 shrink-0">
            64–320 kbps
          </span>
        </div>

        <div className="rounded-2xl bg-white dark:bg-[#141414] border border-neutral-200 dark:border-neutral-800/90 divide-y divide-neutral-100 dark:divide-neutral-800/80 overflow-hidden shadow-sm">
          {mp3Options.map((opt) => {
            const isResolvingThis = Boolean(
              resolvingFormatKey &&
              (resolvingFormatKey === opt.format.id || resolvingFormatKey === opt.format.resolution)
            );
            return (
              <button
                key={opt.key}
                type="button"
                disabled={Boolean(resolvingFormatKey)}
                onClick={() => onSelectFormat(opt.format)}
                className="w-full min-h-[56px] px-4 py-3 flex items-center justify-between gap-3 hover:bg-neutral-50 dark:hover:bg-[#1d1d1d] active:bg-neutral-100 dark:active:bg-[#242424] transition-colors cursor-pointer text-left group disabled:opacity-70"
              >
                <div className="flex items-center gap-3 min-w-0">
                  <span className="w-9 h-9 rounded-xl bg-red-50 dark:bg-red-500/15 text-red-600 dark:text-red-400 flex items-center justify-center shrink-0">
                    {isResolvingThis ? (
                      <Loader2 className="w-4 h-4 animate-spin" />
                    ) : (
                      <Music className="w-4 h-4" />
                    )}
                  </span>
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <span className="text-sm font-bold text-neutral-950 dark:text-white truncate">
                        {opt.label}
                      </span>
                      {opt.badge && (
                        <span className="text-[10px] font-bold px-1.5 py-0.5 rounded bg-red-600 text-white leading-none shrink-0">
                          {opt.badge}
                        </span>
                      )}
                    </div>
                    <span className="text-[11px] text-neutral-500 dark:text-neutral-400 block truncate tabular-nums">
                      {isResolvingThis ? 'Menyiapkan tautan unduhan...' : opt.subtitle}
                    </span>
                  </div>
                </div>

                <span className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-red-600 group-hover:bg-red-500 text-white text-xs font-semibold shrink-0 whitespace-nowrap transition-colors">
                  {isResolvingThis ? (
                    <>
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      <span>Siap...</span>
                    </>
                  ) : (
                    <>
                      <Download className="w-3.5 h-3.5 stroke-[2.2]" />
                      <span>Unduh</span>
                    </>
                  )}
                </span>
              </button>
            );
          })}
        </div>
      </section>
    </div>
  );
});
