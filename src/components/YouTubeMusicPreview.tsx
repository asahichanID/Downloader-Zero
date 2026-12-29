import React, { useState, useEffect, useRef, useMemo } from 'react';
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
  VolumeX,
  RotateCcw,
  RotateCw,
  Maximize2,
  Music,
  Film,
  Image as ImageIcon,
  Loader2,
  AlertCircle,
  Zap,
  Clock
} from 'lucide-react';
import type { MediaMetadata, MediaFormat, ServerMode } from '../types/index.ts';
import { formatCount } from '../services/scraper.ts';
import {
  isDirectCdnVideoUrl,
  isSignedUrlExpired,
  getDirectPreviewCandidates,
  pickBestMuxedProxySourceUrl,
  isHostKnownSlowForDirectPreview,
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

export const YouTubeMusicPreview: React.FC<YouTubeMusicPreviewProps> = React.memo(({
  media,
  format,
  resolvedUrl,
  previewProxyUrl,
  serverMode,
  errorMessage,
  resolvingFormatKey,
  onSelectFormat,
  onBackToHome,
  onRefreshPreviewUrl,
  nextUrlComposer
}) => {
  const [viewMode, setViewMode] = useState<'foto' | 'video'>('foto');
  const [statsMenuOpen, setStatsMenuOpen] = useState<boolean>(false);

  // Unified playback state (controls <audio> in Foto mode, <video> in Video mode)
  const [isPlaying, setIsPlaying] = useState<boolean>(false);
  const [isBuffering, setIsBuffering] = useState<boolean>(false);
  const [currentTime, setCurrentTime] = useState<number>(0);
  const metaDurationSec =
    typeof media.duration === 'number' && Number.isFinite(media.duration) && media.duration > 0
      ? media.duration
      : parseDurationString(media.durationFormatted);

  const [duration, setDuration] = useState<number>(metaDurationSec);
  const [isMuted, setIsMuted] = useState<boolean>(false);
  const [playbackError, setPlaybackError] = useState<boolean>(false);
  const [showFastHint, setShowFastHint] = useState<boolean>(false);

  // Stream failover state for Video mode
  const [videoStreamMode, setVideoStreamMode] = useState<'direct' | 'refreshed' | 'proxy'>('direct');
  const [directCandidateIdx, setDirectCandidateIdx] = useState<number>(0);
  const [refreshedDirectUrl, setRefreshedDirectUrl] = useState<string>('');
  const [videoRetryCount, setVideoRetryCount] = useState<number>(0);

  // Stream failover state for Foto-mode standalone audio
  const [audioStreamMode, setAudioStreamMode] = useState<'direct' | 'refreshed' | 'proxy'>('direct');
  const [audioCandidateIdx, setAudioCandidateIdx] = useState<number>(0);
  const [audioRetryCount, setAudioRetryCount] = useState<number>(0);

  const audioRef = useRef<HTMLAudioElement | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const menuContainerRef = useRef<HTMLDivElement | null>(null);
  const stallTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const hintTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const savedTimeRef = useRef<number>(0);
  const shouldResumeRef = useRef<boolean>(false);
  const isRefreshingRef = useRef<boolean>(false);
  const lastMediaIdRef = useRef<string>('');

  const clearTimers = () => {
    if (stallTimerRef.current) {
      clearTimeout(stallTimerRef.current);
      stallTimerRef.current = null;
    }
    if (hintTimerRef.current) {
      clearTimeout(hintTimerRef.current);
      hintTimerRef.current = null;
    }
  };

  // Ordered progressive CDN candidates (shared fast-start pool for video & audio preview)
  const directCandidates = useMemo(
    () => getDirectPreviewCandidates(media, format, resolvedUrl),
    [media, format, resolvedUrl]
  );

  const buildInlineProxyUrl = (rawUrl: string, filename: string) => {
    if (!rawUrl || !rawUrl.startsWith('http')) return '';
    return `/api/proxy-download?url=${encodeURIComponent(rawUrl)}&filename=${encodeURIComponent(filename)}&platform=${encodeURIComponent(media.platform)}&sourceUrl=${encodeURIComponent(media.url)}&server=${encodeURIComponent(serverMode)}&inline=1`;
  };

  const proxyFallbackUrl = useMemo(() => {
    const fastMuxedUrl = pickBestMuxedProxySourceUrl(media, format, resolvedUrl);
    if (fastMuxedUrl && fastMuxedUrl !== resolvedUrl) {
      const fastHref = buildInlineProxyUrl(fastMuxedUrl, 'preview.mp4');
      if (fastHref) return fastHref;
    }
    return previewProxyUrl || (resolvedUrl?.startsWith('http') ? buildInlineProxyUrl(resolvedUrl, 'preview.mp4') : '');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [media, format, resolvedUrl, previewProxyUrl, serverMode]);

  const activeVideoUrl = (() => {
    if (videoStreamMode === 'direct' && directCandidates[directCandidateIdx]) {
      return directCandidates[directCandidateIdx];
    }
    if (videoStreamMode === 'refreshed' && refreshedDirectUrl) {
      return refreshedDirectUrl;
    }
    return proxyFallbackUrl;
  })();

  const activeAudioUrl = (() => {
    if (audioStreamMode === 'direct' && directCandidates[audioCandidateIdx]) {
      return directCandidates[audioCandidateIdx];
    }
    if (audioStreamMode === 'refreshed' && refreshedDirectUrl) {
      return refreshedDirectUrl;
    }
    return proxyFallbackUrl;
  })();

  const beatViz = useAudioBeatVisualizer(
    viewMode === 'video' ? videoRef : audioRef,
    isPlaying,
    viewMode === 'video' ? activeVideoUrl : activeAudioUrl,
    7,
    5
  );

  // Reset state cleanly when switching to a new track
  useEffect(() => {
    const trackKey = `${media.id}|${media.url}`;
    if (lastMediaIdRef.current === trackKey) return;
    lastMediaIdRef.current = trackKey;
    clearTimers();
    savedTimeRef.current = 0;
    shouldResumeRef.current = false;
    isRefreshingRef.current = false;
    setViewMode('foto');
    setStatsMenuOpen(false);
    setIsPlaying(false);
    setIsBuffering(false);
    setCurrentTime(0);
    setDuration(metaDurationSec);
    setPlaybackError(false);
    setShowFastHint(false);
    setDirectCandidateIdx(0);
    setAudioCandidateIdx(0);
    setAudioRetryCount(0);
    setRefreshedDirectUrl('');
    setVideoRetryCount(0);
    setVideoStreamMode(directCandidates.length > 0 ? 'direct' : 'proxy');
    setAudioStreamMode(directCandidates.length > 0 ? 'direct' : 'proxy');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [media.id, media.url]);

  // Preconnect CDN origins for instant audio/video startup
  useEffect(() => {
    if (typeof document === 'undefined') return;
    const origins = new Set<string>();
    for (const c of directCandidates.slice(0, 3)) {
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
  }, [directCandidates]);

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

  useEffect(() => {
    return () => clearTimers();
  }, []);

  // Keep muted state synced to both media elements
  useEffect(() => {
    if (audioRef.current) audioRef.current.muted = isMuted;
    if (videoRef.current) videoRef.current.muted = isMuted;
  }, [isMuted]);

  const getActiveMediaEl = (): HTMLMediaElement | null =>
    viewMode === 'video' ? videoRef.current : audioRef.current;

  // Seamless switch between Foto (standalone audio) and Video (video+its own sound)
  const handleModeSwitch = (nextMode: 'foto' | 'video') => {
    if (nextMode === viewMode) return;
    clearTimers();
    setShowFastHint(false);
    setPlaybackError(false);

    const prevEl = viewMode === 'video' ? videoRef.current : audioRef.current;
    if (prevEl) {
      if (!isNaN(prevEl.currentTime) && prevEl.currentTime > 0) {
        savedTimeRef.current = prevEl.currentTime;
        setCurrentTime(prevEl.currentTime);
      }
      shouldResumeRef.current = !prevEl.paused;
      prevEl.pause();
    } else {
      shouldResumeRef.current = false;
    }

    setIsPlaying(false);
    setIsBuffering(shouldResumeRef.current);
    setViewMode(nextMode);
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

    const applySavedAndMaybePlay = () => {
      const safeDur = getFiniteMediaDuration(activeEl, metaDurationSec);
      if (savedTimeRef.current > 0.3 && safeDur > 0 && savedTimeRef.current < safeDur - 0.5) {
        try {
          activeEl.currentTime = savedTimeRef.current;
        } catch {}
      }
      if (shouldResumeRef.current) {
        shouldResumeRef.current = false;
        setIsBuffering(true);
        activeEl.play().catch(() => {
          setIsBuffering(false);
          setIsPlaying(false);
        });
      }
    };

    if (activeEl.readyState >= 1) {
      applySavedAndMaybePlay();
    } else if (shouldResumeRef.current) {
      // Wait for loadedmetadata handler to restore time & start playing
      const onMeta = () => {
        activeEl.removeEventListener('loadedmetadata', onMeta);
        applySavedAndMaybePlay();
      };
      activeEl.addEventListener('loadedmetadata', onMeta);
      return () => {
        activeEl.removeEventListener('loadedmetadata', onMeta);
      };
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [viewMode]);

  const advanceVideoFallback = (reason: 'error' | 'timeout' | 'manual' = 'error') => {
    clearTimers();
    setShowFastHint(false);
    const vEl = videoRef.current;
    if (vEl && vEl.currentTime > 0 && !isNaN(vEl.currentTime)) {
      savedTimeRef.current = vEl.currentTime;
    }
    if (vEl && !vEl.paused) {
      shouldResumeRef.current = true;
    }

    if (reason === 'timeout' && activeVideoUrl && videoStreamMode !== 'proxy') {
      markHostSlowForDirectPreview(activeVideoUrl);
    }

    if (videoStreamMode === 'direct' && directCandidateIdx + 1 < directCandidates.length) {
      setIsBuffering(true);
      setDirectCandidateIdx((i) => i + 1);
      setVideoRetryCount(0);
      return;
    }

    if (videoStreamMode !== 'proxy' && proxyFallbackUrl && (reason === 'timeout' || reason === 'manual' || !onRefreshPreviewUrl)) {
      setIsBuffering(true);
      setVideoStreamMode('proxy');
      setVideoRetryCount(0);
      return;
    }

    if (videoStreamMode === 'direct' && onRefreshPreviewUrl && !isRefreshingRef.current) {
      isRefreshingRef.current = true;
      setIsBuffering(true);
      void onRefreshPreviewUrl()
        .then((fresh) => {
          if (
            fresh &&
            isDirectCdnVideoUrl(fresh) &&
            !isSignedUrlExpired(fresh) &&
            !isHostKnownSlowForDirectPreview(fresh)
          ) {
            setRefreshedDirectUrl(fresh.trim());
            setVideoStreamMode('refreshed');
          } else if (proxyFallbackUrl) {
            setVideoStreamMode('proxy');
          } else {
            setIsBuffering(false);
            setPlaybackError(true);
          }
        })
        .catch(() => {
          if (proxyFallbackUrl) {
            setVideoStreamMode('proxy');
          } else {
            setIsBuffering(false);
            setPlaybackError(true);
          }
        })
        .finally(() => {
          isRefreshingRef.current = false;
        });
      return;
    }

    if (videoStreamMode !== 'proxy' && proxyFallbackUrl) {
      setIsBuffering(true);
      setVideoStreamMode('proxy');
      return;
    }

    if (videoRetryCount < 1 && activeVideoUrl) {
      setIsBuffering(true);
      setVideoRetryCount((c) => c + 1);
      return;
    }

    setIsBuffering(false);
    setPlaybackError(true);
  };

  const advanceAudioFallback = (reason: 'error' | 'timeout' = 'error') => {
    clearTimers();
    const aEl = audioRef.current;
    if (aEl && aEl.currentTime > 0 && Number.isFinite(aEl.currentTime)) {
      savedTimeRef.current = aEl.currentTime;
    }
    // Always preserve resume intent if user had tried to play
    if (reason === 'timeout' || isBuffering || isPlaying || (aEl && !aEl.paused)) {
      shouldResumeRef.current = true;
    }
    if (reason === 'timeout' && activeAudioUrl && audioStreamMode !== 'proxy') {
      markHostSlowForDirectPreview(activeAudioUrl);
    }
    if (audioStreamMode === 'direct' && audioCandidateIdx + 1 < directCandidates.length) {
      setIsBuffering(true);
      setAudioCandidateIdx((i) => i + 1);
      setAudioRetryCount(0);
      return;
    }
    if (audioStreamMode === 'direct' && onRefreshPreviewUrl && !isRefreshingRef.current && reason === 'error') {
      isRefreshingRef.current = true;
      setIsBuffering(true);
      void onRefreshPreviewUrl()
        .then((fresh) => {
          if (
            fresh &&
            isDirectCdnVideoUrl(fresh) &&
            !isSignedUrlExpired(fresh) &&
            !isHostKnownSlowForDirectPreview(fresh)
          ) {
            setRefreshedDirectUrl(fresh.trim());
            setAudioStreamMode('refreshed');
            setAudioRetryCount(0);
          } else if (proxyFallbackUrl) {
            setAudioStreamMode('proxy');
            setAudioRetryCount(0);
          } else {
            shouldResumeRef.current = false;
            setIsBuffering(false);
            setIsPlaying(false);
            setPlaybackError(true);
          }
        })
        .catch(() => {
          if (proxyFallbackUrl) {
            setAudioStreamMode('proxy');
            setAudioRetryCount(0);
          } else {
            shouldResumeRef.current = false;
            setIsBuffering(false);
            setIsPlaying(false);
            setPlaybackError(true);
          }
        })
        .finally(() => {
          isRefreshingRef.current = false;
        });
      return;
    }
    if (audioStreamMode !== 'proxy' && proxyFallbackUrl) {
      setIsBuffering(true);
      setAudioStreamMode('proxy');
      setAudioRetryCount(0);
      return;
    }
    if (audioRetryCount < 1 && activeAudioUrl) {
      setIsBuffering(true);
      setAudioRetryCount((c) => c + 1);
      return;
    }
    shouldResumeRef.current = false;
    setIsBuffering(false);
    setIsPlaying(false);
    setPlaybackError(true);
  };

  // Playback control handlers
  const handleTogglePlay = () => {
    // Unlock AudioContext synchronously on user tap so audio is NEVER muted
    unlockSharedAudioContext();
    const el = getActiveMediaEl();
    if (!el) return;

    // Ignore spam taps while already actively loading/buffering (failover timer handles stalls)
    if (isBuffering && !isPlaying) {
      return;
    }

    setPlaybackError(false);

    if (el.paused) {
      // ALWAYS show spinner immediately until onPlaying fires (never sit dead on Play click)
      shouldResumeRef.current = true;
      setIsBuffering(true);
      clearTimers();

      // If previous attempt failed or nothing loaded, kick the loader cleanly
      if (el.networkState === HTMLMediaElement.NETWORK_EMPTY || el.error) {
        try {
          el.load();
        } catch {}
      }

      // Fast 3.5s stall guard so slow/blocked streams auto-switch to fallback immediately
      stallTimerRef.current = setTimeout(() => {
        const activeEl = getActiveMediaEl();
        if (activeEl && activeEl.paused && shouldResumeRef.current) {
          if (viewMode === 'video') {
            advanceVideoFallback('timeout');
          } else {
            advanceAudioFallback('timeout');
          }
        } else if (activeEl && activeEl.readyState < 2 && shouldResumeRef.current) {
          if (viewMode === 'video') {
            advanceVideoFallback('timeout');
          } else {
            advanceAudioFallback('timeout');
          }
        }
      }, 3500);

      el.play().catch((err: any) => {
        // Ignore AbortError caused by rapid source swap
        if (err?.name === 'AbortError') return;
        if (viewMode === 'video') {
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

  const handleSeek = (e: React.ChangeEvent<HTMLInputElement>) => {
    const val = Number(e.target.value);
    setCurrentTime(val);
    savedTimeRef.current = val;
    const el = getActiveMediaEl();
    if (el) {
      try {
        el.currentTime = val;
      } catch {}
    }
  };

  const handleSkip = (deltaSec: number) => {
    const el = getActiveMediaEl();
    if (!el) return;
    const maxDur = getFiniteMediaDuration(el, Math.max(duration, metaDurationSec));
    const baseTime = Number.isFinite(el.currentTime) ? el.currentTime : 0;
    const rawNext = baseTime + deltaSec;
    const nextTime = maxDur > 0 ? Math.max(0, Math.min(maxDur, rawNext)) : Math.max(0, rawNext);
    setCurrentTime(nextTime);
    savedTimeRef.current = nextTime;
    try {
      el.currentTime = nextTime;
    } catch {}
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

              {/* VIDEO layer (own audio track; controlled by the separate player bar below) */}
              <div
                className={`absolute inset-0 bg-black transition-all duration-300 ease-out ${
                  viewMode === 'video'
                    ? 'opacity-100 scale-100 pointer-events-auto z-10'
                    : 'opacity-0 scale-105 pointer-events-none z-0'
                }`}
              >
                {viewMode === 'video' && activeVideoUrl && (
                  <video
                    key={`${videoStreamMode}-${directCandidateIdx}-${videoRetryCount}-${activeVideoUrl.slice(-18)}`}
                    ref={videoRef}
                    src={activeVideoUrl}
                    poster={media.thumbnail || undefined}
                    playsInline
                    preload="metadata"
                    onClick={handleTogglePlay}
                    onLoadStart={() => {
                      if (viewMode !== 'video') return;
                      setIsBuffering(true);
                      setShowFastHint(false);
                      clearTimers();
                      if (videoStreamMode === 'direct' || videoStreamMode === 'refreshed') {
                        stallTimerRef.current = setTimeout(() => {
                          const el = videoRef.current;
                          if (el && el.readyState < 2) {
                            advanceVideoFallback('timeout');
                          }
                        }, 3200);
                      }
                    }}
                    onLoadedMetadata={(e) => {
                      const v = e.currentTarget;
                      const safeDur = getFiniteMediaDuration(v, metaDurationSec);
                      if (safeDur > 0) setDuration(safeDur);
                      if (v.readyState >= 2) {
                        clearTimers();
                        setIsBuffering(false);
                        setShowFastHint(false);
                      }
                      if (savedTimeRef.current > 0.3 && safeDur > 0 && savedTimeRef.current < safeDur - 0.5) {
                        try {
                          v.currentTime = savedTimeRef.current;
                        } catch {}
                      }
                      if (shouldResumeRef.current) {
                        shouldResumeRef.current = false;
                        v.play().catch(() => {
                          setIsBuffering(false);
                          setIsPlaying(false);
                        });
                      }
                    }}
                    onCanPlay={() => {
                      if (viewMode !== 'video') return;
                      clearTimers();
                      setIsBuffering(false);
                      setShowFastHint(false);
                    }}
                    onPlaying={() => {
                      if (viewMode !== 'video') return;
                      clearTimers();
                      setIsBuffering(false);
                      setShowFastHint(false);
                      setPlaybackError(false);
                      setIsPlaying(true);
                    }}
                    onPause={() => {
                      if (viewMode === 'video') setIsPlaying(false);
                    }}
                    onEnded={() => {
                      if (viewMode === 'video') {
                        setIsPlaying(false);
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
                      const safeDur = getFiniteMediaDuration(v, 0);
                      if (safeDur > 0 && Math.abs(safeDur - duration) > 1) {
                        setDuration(safeDur);
                      }
                    }}
                    onWaiting={(e) => {
                      if (viewMode !== 'video') return;
                      const v = e.currentTarget;
                      if (v.paused || v.readyState >= 3) return;
                      setIsBuffering(true);
                      if (hintTimerRef.current) clearTimeout(hintTimerRef.current);
                      hintTimerRef.current = setTimeout(() => {
                        if (videoRef.current && videoRef.current.readyState < 3 && !videoRef.current.paused) {
                          setShowFastHint(true);
                        }
                      }, 3200);
                    }}
                    onError={() => {
                      if (viewMode === 'video') {
                        advanceVideoFallback('error');
                      }
                    }}
                    className="w-full h-full object-contain cursor-pointer"
                  />
                )}

                {/* Buffering indicator for video */}
                {viewMode === 'video' && isBuffering && !playbackError && (
                  <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center gap-2 bg-black/30">
                    <Loader2 className="w-7 h-7 text-red-500 animate-spin" />
                    {showFastHint && proxyFallbackUrl && videoStreamMode !== 'proxy' && (
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          advanceVideoFallback('manual');
                        }}
                        className="pointer-events-auto inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-red-600 hover:bg-red-500 text-white text-[11px] font-semibold cursor-pointer shadow-lg transition-colors"
                      >
                        <Zap className="w-3 h-3" />
                        <span>Jalur Cepat</span>
                      </button>
                    )}
                  </div>
                )}

                {/* Video error fallback */}
                {viewMode === 'video' && playbackError && (
                  <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 p-4 text-center bg-neutral-950/90">
                    <AlertCircle className="w-6 h-6 text-red-500" />
                    <p className="text-xs text-neutral-200 font-medium">
                      Video tidak dapat diputar. Gunakan mode Foto atau unduh MP3.
                    </p>
                    <button
                      type="button"
                      onClick={() => {
                        setPlaybackError(false);
                        setVideoRetryCount(0);
                        setDirectCandidateIdx(0);
                        setVideoStreamMode(directCandidates.length > 0 ? 'direct' : 'proxy');
                      }}
                      className="px-3 py-1 rounded-full bg-red-600 hover:bg-red-500 text-white text-xs font-semibold cursor-pointer"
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

      {/* Hidden standalone <audio> element used strictly in Foto mode */}
      <audio
        key={`${audioStreamMode}-${audioCandidateIdx}-${audioRetryCount}-${activeAudioUrl.slice(-18)}`}
        ref={audioRef}
        src={activeAudioUrl || undefined}
        preload="auto"
        className="hidden"
        onLoadStart={() => {
          if (viewMode === 'foto' && shouldResumeRef.current) {
            setIsBuffering(true);
          }
        }}
        onLoadedMetadata={(e) => {
          const a = e.currentTarget;
          const safeDur = getFiniteMediaDuration(a, metaDurationSec);
          if (safeDur > 0) setDuration(safeDur);
          if (viewMode === 'foto' && savedTimeRef.current > 0.3 && safeDur > 0 && savedTimeRef.current < safeDur - 0.5) {
            try {
              a.currentTime = savedTimeRef.current;
            } catch {}
          }
          if (viewMode === 'foto' && shouldResumeRef.current) {
            a.play().catch((err: any) => {
              if (err?.name === 'AbortError') return;
              advanceAudioFallback('error');
            });
          }
        }}
        onCanPlay={(e) => {
          if (viewMode !== 'foto') return;
          clearTimers();
          if (shouldResumeRef.current && e.currentTarget.paused) {
            e.currentTarget.play().catch((err: any) => {
              if (err?.name === 'AbortError') return;
              advanceAudioFallback('error');
            });
          } else {
            setIsBuffering(false);
          }
        }}
        onPlaying={() => {
          if (viewMode === 'foto') {
            clearTimers();
            shouldResumeRef.current = false;
            setIsBuffering(false);
            setPlaybackError(false);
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
        onError={() => {
          if (viewMode === 'foto' && activeAudioUrl && (shouldResumeRef.current || isPlaying || isBuffering)) {
            advanceAudioFallback('error');
          } else if (viewMode === 'foto') {
            // Silently switch to next candidate in background before user even clicks Play
            if (audioStreamMode === 'direct' && audioCandidateIdx + 1 < directCandidates.length) {
              setAudioCandidateIdx((i) => i + 1);
            } else if (audioStreamMode !== 'proxy' && proxyFallbackUrl) {
              setAudioStreamMode('proxy');
            }
          }
        }}
      />

      {/* 4. SEPARATE PLAYBACK CONTROLLER CARD — Below the Foto/Video toggle row */}
      <div className="rounded-2xl bg-white dark:bg-[#141414] border border-neutral-200 dark:border-neutral-800/90 p-4 shadow-sm space-y-3 transition-colors duration-200">
        {/* Progress Scrubber Bar */}
        <div className="space-y-1.5">
          <div className="relative flex items-center h-4 group">
            <div className="w-full h-1 rounded-full bg-neutral-200 dark:bg-neutral-700/80 overflow-hidden transition-all duration-150 group-hover:h-1.5">
              <div
                className="h-full bg-red-600 dark:bg-[#ff0000] transition-[width] duration-150 ease-linear"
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
            <span className="font-sans text-[10px] font-semibold tracking-wide text-neutral-400 dark:text-neutral-500 uppercase">
              {viewMode === 'video' ? 'Memutar Video' : 'Memutar Audio'}
            </span>
            <span>{formatSecs(effectiveDuration)}</span>
          </div>
        </div>

        {/* Transport Controls */}
        <div className="flex items-center justify-between gap-2">
          <button
            type="button"
            onClick={() => setIsMuted((m) => !m)}
            aria-label={isMuted ? 'Nyalakan suara' : 'Bisukan suara'}
            className="w-9 h-9 rounded-full flex items-center justify-center text-neutral-600 dark:text-neutral-300 hover:text-neutral-950 dark:hover:text-white hover:bg-neutral-100 dark:hover:bg-neutral-800 transition-colors cursor-pointer active:scale-95"
          >
            {isMuted ? <VolumeX className="w-4 h-4 text-red-500" /> : <Volume2 className="w-4 h-4" />}
          </button>

          <div className="flex items-center gap-3">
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
              disabled={!activeAudioUrl && !activeVideoUrl}
              aria-label={isPlaying ? 'Jeda' : 'Putar'}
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
