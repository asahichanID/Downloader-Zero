import React, { useState, useEffect, useRef, useMemo } from 'react';
import {
  ArrowLeft,
  Download,
  Play,
  Pause,
  Volume2,
  VolumeX,
  RotateCcw,
  RotateCw,
  Music,
  Loader2,
  AlertCircle,
  Check,
  FileArchive,
  Disc3
} from 'lucide-react';
import type { MediaMetadata, MediaFormat, AudioTrack, ServerMode } from '../types/index.ts';
import { useAudioBeatVisualizer, EqualizerBars, unlockSharedAudioContext } from './AudioBeatVisualizer.tsx';
import { getFiniteMediaDuration, parseDurationString, formatPlayerTime } from '../utils/directStream.ts';

interface SpotifyMusicPreviewProps {
  media: MediaMetadata;
  format: MediaFormat;
  resolvedUrl: string;
  previewProxyUrl: string;
  serverMode: ServerMode;
  errorMessage: string | null;
  resolvingFormatKey: string | null;
  selectedSpotifyTrackId: string | null;
  spotifyPlayTrigger?: number;
  spotifyTrackStatuses?: Record<string, 'downloading' | 'done' | 'error'>;
  onSelectSpotifyTrack: (track: AudioTrack) => void;
  onDownloadSingleSpotifyTrack?: (track: AudioTrack) => void;
  onDownloadAllSpotifyZip?: () => void;
  onSelectFormat: (format: MediaFormat) => void;
  onBackToHome: () => void;
  nextUrlComposer?: React.ReactNode;
}

const formatSecs = formatPlayerTime;

const SPOTIFY_BITRATE_TIERS: Array<{ kbps: number; subtitle: string; badge?: string }> = [
  { kbps: 64, subtitle: 'Paling Ringan · Hemat Kuota' },
  { kbps: 128, subtitle: 'Standar Cepat · Mobile' },
  { kbps: 192, subtitle: 'Seimbang · Jernih' },
  { kbps: 256, subtitle: 'Kualitas Tinggi · Detail' },
  { kbps: 320, subtitle: 'Master Terbaik · ID3 & Cover', badge: 'HQ' }
];

export const SpotifyMusicPreview: React.FC<SpotifyMusicPreviewProps> = React.memo(({
  media,
  format,
  resolvedUrl,
  previewProxyUrl,
  serverMode,
  errorMessage,
  resolvingFormatKey,
  selectedSpotifyTrackId,
  spotifyPlayTrigger = 0,
  spotifyTrackStatuses = {},
  onSelectSpotifyTrack,
  onDownloadSingleSpotifyTrack,
  onDownloadAllSpotifyZip,
  onSelectFormat,
  onBackToHome,
  nextUrlComposer
}) => {
  const spotifyTracks: AudioTrack[] = media.tracks || [];
  const isPlaylist = spotifyTracks.length > 1;
  const activeTrack: AudioTrack | undefined =
    spotifyTracks.find((t) => t.id === selectedSpotifyTrackId) || spotifyTracks[0];

  const displayTitle = activeTrack?.title || media.title || 'Spotify Track';
  const displayAuthor = activeTrack?.artist || media.author || 'Spotify';
  const displayAlbum = activeTrack?.album || media.album || '';
  const displayThumbnail = activeTrack?.thumbnail || media.thumbnail || '';
  const displayDurationSec = activeTrack?.duration || media.duration || 0;
  const isPreviewClip = Boolean(activeTrack?.previewUrl || media.previewUrl);

  const [isPlaying, setIsPlaying] = useState<boolean>(false);
  const [isBuffering, setIsBuffering] = useState<boolean>(false);
  const [currentTime, setCurrentTime] = useState<number>(0);
  const rawMetaDur = activeTrack?.duration ?? media.duration;
  const safeMetaDur =
    typeof rawMetaDur === 'number' && Number.isFinite(rawMetaDur) && rawMetaDur > 0
      ? rawMetaDur
      : parseDurationString(activeTrack?.durationFormatted || media.durationFormatted);

  const [duration, setDuration] = useState<number>(isPreviewClip ? 30 : safeMetaDur);
  const [isMuted, setIsMuted] = useState<boolean>(false);
  const [playbackError, setPlaybackError] = useState<boolean>(false);
  const [useProxyFallback, setUseProxyFallback] = useState<boolean>(false);
  const [audioRetryCount, setAudioRetryCount] = useState<number>(0);

  const audioRef = useRef<HTMLAudioElement | null>(null);
  const lastTriggerRef = useRef<number>(spotifyPlayTrigger);
  const pendingAutoPlayRef = useRef<boolean>(false);
  const stallTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const clearStallTimer = () => {
    if (stallTimerRef.current) {
      clearTimeout(stallTimerRef.current);
      stallTimerRef.current = null;
    }
  };

  useEffect(() => () => clearStallTimer(), []);

  const buildInlineProxyUrl = (rawUrl: string, filename: string, track?: AudioTrack) => {
    if (!rawUrl || !rawUrl.startsWith('http')) return '';
    let customKey = '';
    try {
      customKey = localStorage.getItem('dz_neoxr_api_key') || '';
    } catch {}
    const tTitle = track?.title || media.title || '';
    const tArtist = track?.artist || media.author || '';
    const tAlbum = track?.album || media.album || '';
    const tCover = track?.thumbnail || media.thumbnail || '';
    const tDuration = track?.duration || media.duration || 0;
    return `/api/proxy-download?url=${encodeURIComponent(rawUrl)}&filename=${encodeURIComponent(filename)}&platform=spotify&sourceUrl=${encodeURIComponent(media.url)}&server=${encodeURIComponent(serverMode)}&inline=1&title=${encodeURIComponent(tTitle)}&artist=${encodeURIComponent(tArtist)}&album=${encodeURIComponent(tAlbum)}&cover=${encodeURIComponent(tCover)}&duration=${tDuration}&apiKey=${encodeURIComponent(customKey)}`;
  };

  const canonicalTrackProxyUrl = useMemo(() => {
    if (activeTrack) {
      const trackId = activeTrack.id?.replace(/^sp-track-/, '') || '';
      const spUrl =
        activeTrack.url?.startsWith('http') && !activeTrack.url.includes('mp3-preview')
          ? activeTrack.url
          : trackId
            ? `https://open.spotify.com/track/${trackId}`
            : resolvedUrl || media.url;
      if (spUrl && spUrl.startsWith('http')) {
        return buildInlineProxyUrl(spUrl, `${activeTrack.title || media.title || 'audio'}.mp3`, activeTrack);
      }
    }
    return previewProxyUrl || (resolvedUrl?.startsWith('http') ? buildInlineProxyUrl(resolvedUrl, `${media.title || 'audio'}.mp3`) : '');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeTrack?.id, activeTrack?.url, activeTrack?.title, media.id, media.url, resolvedUrl, previewProxyUrl, serverMode]);

  const directPreviewUrl = activeTrack?.previewUrl || media.previewUrl || '';
  const activeAudioUrl =
    !useProxyFallback && directPreviewUrl && directPreviewUrl.startsWith('http')
      ? directPreviewUrl
      : canonicalTrackProxyUrl;

  const beatViz = useAudioBeatVisualizer(audioRef, isPlaying, activeAudioUrl, 7, 5);

  // Reset playback cleanly when active track changes
  useEffect(() => {
    clearStallTimer();
    pendingAutoPlayRef.current = false;
    setUseProxyFallback(false);
    setAudioRetryCount(0);
    setPlaybackError(false);
    setCurrentTime(0);
    setDuration(isPreviewClip ? 30 : safeMetaDur);
    setIsPlaying(false);
    setIsBuffering(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [media.id, activeTrack?.id]);

  // Keep mute synced to audio element
  useEffect(() => {
    if (audioRef.current) {
      audioRef.current.muted = isMuted;
    }
  }, [isMuted]);

  // Handle playlist row tap triggering play/pause toggle
  useEffect(() => {
    if (!isPlaylist || spotifyPlayTrigger === 0 || spotifyPlayTrigger === lastTriggerRef.current) return;
    lastTriggerRef.current = spotifyPlayTrigger;
    const el = audioRef.current;
    if (!el) return;
    if (el.readyState >= 2) {
      if (el.paused) {
        setIsBuffering(true);
        el.play().catch(() => {
          setIsBuffering(false);
          setIsPlaying(false);
        });
      } else {
        el.pause();
      }
    } else {
      pendingAutoPlayRef.current = true;
      setIsBuffering(true);
      el.play().catch(() => {
        // Wait for canplay / loadedmetadata to start
      });
    }
  }, [isPlaylist, spotifyPlayTrigger]);

  const triggerFallbackOrFail = () => {
    clearStallTimer();
    if (!useProxyFallback && canonicalTrackProxyUrl && canonicalTrackProxyUrl !== activeAudioUrl) {
      pendingAutoPlayRef.current = true;
      setIsBuffering(true);
      setUseProxyFallback(true);
      setAudioRetryCount(0);
      return;
    }
    if (audioRetryCount < 1 && activeAudioUrl) {
      pendingAutoPlayRef.current = true;
      setIsBuffering(true);
      setAudioRetryCount((c) => c + 1);
      return;
    }
    pendingAutoPlayRef.current = false;
    setIsBuffering(false);
    setIsPlaying(false);
    setPlaybackError(true);
  };

  const handleTogglePlay = () => {
    // Unlock AudioContext synchronously on user tap so audio is NEVER muted
    unlockSharedAudioContext();
    const el = audioRef.current;
    if (!el || !activeAudioUrl) return;

    // Ignore spam taps while already loading/buffering (failover timer handles stalls)
    if (isBuffering && !isPlaying) {
      return;
    }

    setPlaybackError(false);

    if (el.paused) {
      // ALWAYS show spinner immediately on Play click until onPlaying fires
      pendingAutoPlayRef.current = true;
      setIsBuffering(true);
      clearStallTimer();

      if (el.networkState === HTMLMediaElement.NETWORK_EMPTY || el.error) {
        try {
          el.load();
        } catch {}
      }

      // Fast failover timer (3.5s on direct clip, 14s on full proxy stream)
      stallTimerRef.current = setTimeout(() => {
        const cur = audioRef.current;
        if (cur && (cur.paused || cur.readyState < 2) && pendingAutoPlayRef.current) {
          if (!useProxyFallback && canonicalTrackProxyUrl && canonicalTrackProxyUrl !== activeAudioUrl) {
            triggerFallbackOrFail();
          }
        }
      }, !useProxyFallback && directPreviewUrl ? 3500 : 14000);

      el.play().catch((err: any) => {
        if (err?.name === 'AbortError') return;
        triggerFallbackOrFail();
      });
    } else {
      clearStallTimer();
      pendingAutoPlayRef.current = false;
      setIsBuffering(false);
      el.pause();
    }
  };

  const handleSeek = (e: React.ChangeEvent<HTMLInputElement>) => {
    const val = Number(e.target.value);
    setCurrentTime(val);
    if (audioRef.current) {
      try {
        audioRef.current.currentTime = val;
      } catch {}
    }
  };

  const handleSkip = (deltaSec: number) => {
    const el = audioRef.current;
    if (!el) return;
    const maxDur = getFiniteMediaDuration(el, Math.max(duration, isPreviewClip ? 30 : safeMetaDur));
    const baseTime = Number.isFinite(el.currentTime) ? el.currentTime : 0;
    const rawNext = baseTime + deltaSec;
    const nextTime = maxDur > 0 ? Math.max(0, Math.min(maxDur, rawNext)) : Math.max(0, rawNext);
    setCurrentTime(nextTime);
    try {
      el.currentTime = nextTime;
    } catch {}
  };

  // Build MP3 bitrate options strictly sorted from lowest (64 kbps) to highest (320 kbps)
  const mp3Options = useMemo(() => {
    const baseAudio = media.formats.find((f) => f.type === 'audio') || format;
    const trackDur = activeTrack?.duration || media.duration || 0;

    return SPOTIFY_BITRATE_TIERS.map(({ kbps, subtitle, badge }) => {
      const estMb =
        trackDur > 0
          ? `~ ${Math.max(0.2, +((trackDur * kbps) / 8 / 1024).toFixed(1))} MB`
          : '';
      const fmtObj: MediaFormat = {
        ...baseAudio,
        id: `sp-mp3-${kbps}`,
        quality: `${kbps} kbps (MP3 Lagu Penuh)`,
        resolution: `${kbps} kbps`,
        type: 'audio',
        extension: 'mp3',
        filesize: estMb || baseAudio?.filesize
      };
      return {
        key: `sp-${kbps}`,
        label: `MP3 · ${kbps} kbps`,
        subtitle: `${subtitle}${estMb ? ` · ${estMb}` : ''}`,
        badge,
        format: fmtObj
      };
    });
  }, [media.formats, media.duration, activeTrack?.duration, format]);

  const fallbackDur = isPreviewClip ? 30 : safeMetaDur;
  const effectiveDuration =
    Number.isFinite(duration) && duration > 0
      ? duration
      : fallbackDur > 0
        ? fallbackDur
        : Number.isFinite(currentTime) && currentTime > 0
          ? currentTime
          : 0;
  const progressPct =
    effectiveDuration > 0 && Number.isFinite(currentTime)
      ? Math.min(100, Math.max(0, (currentTime / effectiveDuration) * 100))
      : 0;

  return (
    <div className="w-full max-w-[520px] mx-auto space-y-3.5 dz-animate-enter">
      {/* Top Bar: Minimal Back + Spotify Brand Label */}
      <div className="flex items-center justify-between gap-3">
        <button
          type="button"
          onClick={onBackToHome}
          className="h-9 inline-flex items-center gap-1.5 px-3 rounded-lg bg-white dark:bg-[#181818] border border-neutral-200 dark:border-neutral-800 hover:border-[#1DB954]/70 dark:hover:border-[#1DB954]/60 text-neutral-800 dark:text-neutral-100 hover:text-[#169c46] dark:hover:text-[#1DB954] text-xs sm:text-sm font-semibold transition-colors cursor-pointer active:scale-[0.98]"
          aria-label="Kembali ke Beranda"
        >
          <ArrowLeft className="w-4 h-4" />
          <span>Kembali</span>
        </button>

        <div className="flex items-center gap-2 text-xs font-semibold tabular-nums truncate">
          <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-[#1DB954] text-black font-bold tracking-tight">
            <Disc3 className={`w-3.5 h-3.5 ${isPlaying ? 'animate-spin' : ''}`} style={isPlaying ? { animationDuration: '4s' } : undefined} />
            <span>Spotify</span>
          </span>
          <span className="text-neutral-400 dark:text-neutral-600" aria-hidden="true">·</span>
          <span className="text-neutral-600 dark:text-neutral-400">
            {isPlaylist ? `${spotifyTracks.length} Lagu` : 'MP3'}
          </span>
          {displayDurationSec > 0 && !isPlaylist && (
            <>
              <span className="text-neutral-400 dark:text-neutral-600" aria-hidden="true">·</span>
              <span className="text-neutral-600 dark:text-neutral-400 font-mono">{formatSecs(displayDurationSec)}</span>
            </>
          )}
        </div>
      </div>

      {/* Main Spotify Stage Card (same clean structure as YouTube Music, authentic Spotify theme) */}
      <div className="relative rounded-2xl bg-white dark:bg-[#121212] border border-neutral-200 dark:border-[#282828] overflow-hidden shadow-lg shadow-neutral-900/5 dark:shadow-black/50">
        {/* Subtle Spotify green ambient top wash */}
        <div
          className={`pointer-events-none absolute inset-x-0 top-0 h-44 bg-gradient-to-b from-[#1DB954]/18 via-[#1DB954]/6 to-transparent dark:from-[#1DB954]/25 dark:via-[#1DB954]/8 dark:to-transparent transition-opacity duration-500 ${
            isPlaying ? 'opacity-100' : 'opacity-75'
          }`}
          aria-hidden="true"
        />

        <div className="relative p-4 sm:p-5 space-y-4">
          {/* 1. TITLE & ARTIST — Positioned ABOVE the artwork box */}
          <div className="space-y-1 text-center sm:text-left px-0.5">
            <h1 className="text-base sm:text-lg font-extrabold tracking-tight text-neutral-950 dark:text-white leading-snug line-clamp-2 text-balance">
              {displayTitle}
            </h1>
            <p className="text-xs sm:text-sm font-medium text-neutral-600 dark:text-[#b3b3b3] truncate flex items-center justify-center sm:justify-start gap-1.5">
              <span className="text-neutral-900 dark:text-white/90 font-semibold truncate">
                {displayAuthor}
              </span>
              {displayAlbum && (
                <>
                  <span className="text-neutral-400 dark:text-neutral-600" aria-hidden="true">·</span>
                  <span className="truncate">{displayAlbum}</span>
                </>
              )}
            </p>
          </div>

          {/* 2. ALBUM ARTWORK STAGE (no stats / no video toggle for Spotify) */}
          <div className="relative w-full">
            {/* Soft NCS-style beat-reactive Spotify green aura behind artwork */}
            <div
              ref={beatViz.beatGlowRef}
              aria-hidden="true"
              className={`pointer-events-none mx-auto rounded-2xl absolute inset-0 max-w-[300px] sm:max-w-[320px] blur-xl bg-gradient-to-tr from-[#0f8a3c]/50 via-[#1DB954]/30 to-[#5ef58c]/35 transition-opacity duration-300 ${
                isPlaying ? '' : '!opacity-0'
              }`}
              style={{ opacity: 0 }}
            />

            <div
              onClick={handleTogglePlay}
              className={`relative w-full aspect-square max-w-[300px] sm:max-w-[320px] mx-auto rounded-xl overflow-hidden bg-neutral-950 border border-neutral-200/80 dark:border-[#282828] cursor-pointer transition-all duration-300 ease-out ${
                isPlaying
                  ? 'shadow-2xl shadow-[#1DB954]/30 ring-1 ring-[#1DB954]/45'
                  : 'shadow-md shadow-black/20'
              }`}
            >
              <div
                ref={beatViz.beatScaleRef}
                className="w-full h-full will-change-transform"
              >
                {displayThumbnail ? (
                  <img
                    src={displayThumbnail}
                    alt={displayTitle}
                    decoding="async"
                    referrerPolicy="no-referrer"
                    className="w-full h-full object-cover"
                  />
                ) : (
                  <div className="w-full h-full bg-gradient-to-br from-[#181818] via-[#12301e] to-black flex items-center justify-center">
                    <Music className="w-16 h-16 text-[#1DB954]/85" />
                  </div>
                )}
              </div>

              {/* Subtle bottom vignette & 7-bar beat-reactive Spotify equalizer */}
              <div className="pointer-events-none absolute inset-x-0 bottom-0 h-24 bg-gradient-to-t from-black/75 via-black/20 to-transparent" />
              <div className="pointer-events-none absolute bottom-3 left-3 z-20">
                <EqualizerBars
                  barsRef={beatViz.stageBarsRef}
                  count={7}
                  theme="spotify"
                  variant="stage"
                  isPlaying={isPlaying}
                />
              </div>

            {/* Subtle hover play overlay when paused */}
            <div
              className={`pointer-events-none absolute inset-0 flex items-center justify-center transition-opacity duration-200 ${
                !isPlaying && !isBuffering ? 'opacity-0 hover:opacity-100' : 'opacity-0'
              }`}
            >
              <span className="w-12 h-12 rounded-full bg-black/60 backdrop-blur-sm border border-white/20 flex items-center justify-center text-[#1DB954]">
                <Play className="w-5 h-5 fill-current ml-0.5" />
              </span>
            </div>

            {/* Subtle error notice inside artwork if audio fails */}
            {playbackError && (
              <div className="absolute inset-x-3 bottom-3 px-3 py-2 rounded-lg bg-black/80 backdrop-blur-sm border border-white/15 flex items-center gap-2 text-[11px] text-neutral-100">
                <AlertCircle className="w-3.5 h-3.5 text-[#1DB954] shrink-0" />
                <span className="truncate">Pratinjau tidak tersedia, langsung unduh MP3 di bawah</span>
              </div>
            )}
            </div>
          </div>
        </div>
      </div>

      {/* Hidden standalone <audio> element */}
      <audio
        key={`${activeTrack?.id || media.id}-${useProxyFallback ? 'proxy' : 'direct'}-${audioRetryCount}`}
        ref={audioRef}
        src={activeAudioUrl || undefined}
        preload="auto"
        className="hidden"
        onLoadStart={() => {
          if (pendingAutoPlayRef.current) {
            setIsBuffering(true);
          }
        }}
        onLoadedMetadata={(e) => {
          const safeDur = getFiniteMediaDuration(e.currentTarget, isPreviewClip ? 30 : safeMetaDur);
          if (safeDur > 0) setDuration(safeDur);
          if (pendingAutoPlayRef.current && e.currentTarget.paused) {
            e.currentTarget.play().catch((err: any) => {
              if (err?.name === 'AbortError') return;
              triggerFallbackOrFail();
            });
          }
        }}
        onDurationChange={(e) => {
          const safeDur = getFiniteMediaDuration(e.currentTarget, 0);
          if (safeDur > 0) setDuration(safeDur);
        }}
        onCanPlay={(e) => {
          clearStallTimer();
          if (pendingAutoPlayRef.current && e.currentTarget.paused) {
            e.currentTarget.play().catch((err: any) => {
              if (err?.name === 'AbortError') return;
              triggerFallbackOrFail();
            });
          } else {
            setIsBuffering(false);
          }
        }}
        onPlaying={() => {
          clearStallTimer();
          pendingAutoPlayRef.current = false;
          setIsBuffering(false);
          setPlaybackError(false);
          setIsPlaying(true);
        }}
        onPause={() => {
          setIsPlaying(false);
          if (!pendingAutoPlayRef.current) {
            setIsBuffering(false);
          }
        }}
        onEnded={() => {
          clearStallTimer();
          pendingAutoPlayRef.current = false;
          setIsPlaying(false);
          setIsBuffering(false);
          setCurrentTime(0);
        }}
        onTimeUpdate={(e) => {
          const a = e.currentTarget;
          const t = Number.isFinite(a.currentTime) ? a.currentTime : 0;
          setCurrentTime(t);
          const safeDur = getFiniteMediaDuration(a, 0);
          if (safeDur > 0 && Math.abs(safeDur - duration) > 1) {
            setDuration(safeDur);
          }
        }}
        onWaiting={() => {
          if (isPlaying || pendingAutoPlayRef.current) {
            setIsBuffering(true);
          }
        }}
        onError={() => {
          if (pendingAutoPlayRef.current || isPlaying || isBuffering) {
            triggerFallbackOrFail();
          } else if (!useProxyFallback && canonicalTrackProxyUrl && canonicalTrackProxyUrl !== activeAudioUrl) {
            setUseProxyFallback(true);
          }
        }}
      />

      {/* 3. SEPARATE PLAYBACK CONTROLLER CARD — Spotify theme */}
      <div className="rounded-2xl bg-white dark:bg-[#181818] border border-neutral-200 dark:border-[#282828] p-4 shadow-sm space-y-3 transition-colors duration-200">
        {/* Progress Scrubber Bar */}
        <div className="space-y-1.5">
          <div className="relative flex items-center h-4 group">
            <div className="w-full h-1 rounded-full bg-neutral-200 dark:bg-[#404040] overflow-hidden transition-all duration-150 group-hover:h-1.5">
              <div
                className="h-full bg-[#1DB954] transition-[width] duration-150 ease-linear"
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
              className="pointer-events-none absolute w-3 h-3 rounded-full bg-[#1DB954] shadow-md shadow-[#1DB954]/40 -ml-1.5 scale-90 group-hover:scale-110 transition-transform duration-150"
              style={{ left: `${progressPct}%` }}
              aria-hidden="true"
            />
          </div>

          <div className="flex items-center justify-between text-[11px] font-mono tabular-nums text-neutral-500 dark:text-[#b3b3b3]">
            <span>{formatSecs(currentTime)}</span>
            <span className="font-sans text-[10px] font-semibold tracking-wide text-neutral-400 dark:text-neutral-500 uppercase">
              {useProxyFallback ? 'Audio Penuh' : isPreviewClip ? 'Pratinjau Audio' : 'Memutar Audio'}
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
            className="w-9 h-9 rounded-full flex items-center justify-center text-neutral-600 dark:text-[#b3b3b3] hover:text-neutral-950 dark:hover:text-white hover:bg-neutral-100 dark:hover:bg-[#282828] transition-colors cursor-pointer active:scale-95"
          >
            {isMuted ? <VolumeX className="w-4 h-4 text-[#1DB954]" /> : <Volume2 className="w-4 h-4" />}
          </button>

          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={() => handleSkip(-10)}
              aria-label="Mundur 10 detik"
              className="w-9 h-9 rounded-full flex items-center justify-center text-neutral-600 dark:text-[#b3b3b3] hover:text-neutral-950 dark:hover:text-white hover:bg-neutral-100 dark:hover:bg-[#282828] transition-colors cursor-pointer active:scale-90"
            >
              <RotateCcw className="w-4 h-4" />
            </button>

            <button
              type="button"
              onClick={handleTogglePlay}
              disabled={!activeAudioUrl}
              aria-label={isPlaying ? 'Jeda' : 'Putar'}
              className="w-12 h-12 rounded-full bg-[#1DB954] hover:bg-[#1ed760] active:bg-[#169c46] text-black shadow-lg shadow-[#1DB954]/30 flex items-center justify-center transition-all duration-150 cursor-pointer active:scale-92 disabled:opacity-50"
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
              className="w-9 h-9 rounded-full flex items-center justify-center text-neutral-600 dark:text-[#b3b3b3] hover:text-neutral-950 dark:hover:text-white hover:bg-neutral-100 dark:hover:bg-[#282828] transition-colors cursor-pointer active:scale-90"
            >
              <RotateCw className="w-4 h-4" />
            </button>
          </div>

          <div className="w-11 h-8 flex items-center justify-end shrink-0">
            <EqualizerBars
              barsRef={beatViz.playerBarsRef}
              count={5}
              theme="spotify"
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

      {/* 4A. PLAYLIST TRACKS (when URL is a Spotify playlist/album with >1 track) */}
      {isPlaylist && (
        <section aria-label="Daftar Lagu Spotify" className="space-y-2 pt-1">
          <div className="flex items-end justify-between gap-2 px-0.5">
            <div>
              <h2 className="text-sm font-bold text-neutral-950 dark:text-white">
                Daftar Lagu Playlist
              </h2>
              <p className="text-[11px] text-neutral-500 dark:text-[#b3b3b3]">
                Ketuk lagu untuk putar pratinjau · Ketuk ikon unduh untuk 1 lagu
              </p>
            </div>
            <span className="text-[11px] font-mono font-bold text-[#169c46] dark:text-[#1DB954] shrink-0">
              {spotifyTracks.length} Lagu
            </span>
          </div>

          <div className="rounded-2xl bg-white dark:bg-[#181818] border border-neutral-200 dark:border-[#282828] divide-y divide-neutral-100 dark:divide-[#242424] overflow-hidden shadow-sm max-h-[380px] overflow-y-auto">
            {spotifyTracks.map((trk, idx) => {
              const isSelected = activeTrack?.id === trk.id;
              const isTrackPlaying = isSelected && isPlaying;
              const trkStatus = spotifyTrackStatuses[trk.id];

              return (
                <div
                  key={trk.id || idx}
                  className={`w-full min-h-[60px] px-3.5 py-2.5 flex items-center justify-between gap-2.5 transition-colors ${
                    isSelected
                      ? 'bg-[#1DB954]/10 dark:bg-[#1DB954]/15'
                      : 'hover:bg-neutral-50 dark:hover:bg-[#222222]'
                  }`}
                >
                  <button
                    type="button"
                    onClick={() => onSelectSpotifyTrack(trk)}
                    className="flex-1 min-w-0 flex items-center gap-3 text-left cursor-pointer py-0.5"
                    aria-label={isTrackPlaying ? `Jeda ${trk.title}` : `Putar ${trk.title}`}
                  >
                    <span className="w-5 flex items-center justify-center shrink-0 text-xs font-mono tabular-nums font-bold text-neutral-400 dark:text-neutral-500">
                      {isSelected ? (
                        isTrackPlaying ? (
                          <Pause className="w-3.5 h-3.5 text-[#169c46] dark:text-[#1DB954] fill-current" />
                        ) : (
                          <Play className="w-3.5 h-3.5 text-[#169c46] dark:text-[#1DB954] fill-current" />
                        )
                      ) : (
                        String(idx + 1).padStart(2, '0')
                      )}
                    </span>

                    <div className="relative w-10 h-10 rounded-lg overflow-hidden shrink-0 border border-neutral-200 dark:border-[#282828] bg-neutral-900 flex items-center justify-center">
                      {trk.thumbnail || media.thumbnail ? (
                        <img
                          src={trk.thumbnail || media.thumbnail}
                          alt={trk.title}
                          loading="lazy"
                          decoding="async"
                          referrerPolicy="no-referrer"
                          className="w-full h-full object-cover"
                        />
                      ) : (
                        <Music className="w-4 h-4 text-[#1DB954]" />
                      )}
                    </div>

                    <div className="min-w-0 flex-1">
                      <p className={`text-xs sm:text-sm font-bold truncate ${
                        isSelected ? 'text-[#169c46] dark:text-[#1DB954]' : 'text-neutral-950 dark:text-white'
                      }`}>
                        {trk.title}
                      </p>
                      <p className="text-[11px] text-neutral-500 dark:text-[#b3b3b3] truncate mt-0.5 flex items-center gap-1.5">
                        <span className="truncate">{trk.artist}</span>
                        {trk.durationFormatted && (
                          <>
                            <span aria-hidden="true">·</span>
                            <span className="font-mono tabular-nums shrink-0">{trk.durationFormatted}</span>
                          </>
                        )}
                      </p>
                    </div>
                  </button>

                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      if (trkStatus !== 'downloading') {
                        onDownloadSingleSpotifyTrack?.(trk);
                      }
                    }}
                    disabled={trkStatus === 'downloading'}
                    title={`Unduh lagu penuh: ${trk.title}`}
                    aria-label={`Unduh lagu penuh ${trk.title}`}
                    className={`min-h-[38px] min-w-[38px] rounded-lg flex items-center justify-center border shrink-0 transition-colors cursor-pointer active:scale-95 ${
                      trkStatus === 'done'
                        ? 'bg-[#1DB954]/15 border-[#1DB954]/50 text-[#169c46] dark:text-[#1DB954]'
                        : trkStatus === 'error'
                          ? 'bg-red-500/10 border-red-400/40 text-red-600 dark:text-red-400'
                          : 'bg-neutral-100 hover:bg-[#1DB954] hover:text-black dark:bg-[#242424] dark:hover:bg-[#1DB954] dark:hover:text-black border-neutral-200 dark:border-[#333333] text-neutral-700 dark:text-neutral-200'
                    }`}
                  >
                    {trkStatus === 'downloading' ? (
                      <Loader2 className="w-4 h-4 animate-spin text-[#1DB954]" />
                    ) : trkStatus === 'done' ? (
                      <Check className="w-4 h-4 stroke-[2.5]" />
                    ) : trkStatus === 'error' ? (
                      <AlertCircle className="w-4 h-4" />
                    ) : (
                      <Download className="w-4 h-4 stroke-[2.2]" />
                    )}
                  </button>
                </div>
              );
            })}
          </div>
        </section>
      )}

      {/* 4B. DOWNLOAD SECTION — Playlist ZIP OR Single Track MP3 Bitrate Picker (64–320 kbps) */}
      {isPlaylist ? (
        <section aria-label="Unduh Playlist Spotify" className="space-y-2 pt-1">
          <button
            type="button"
            onClick={() => onDownloadAllSpotifyZip?.()}
            className="w-full h-13 sm:h-14 rounded-full bg-[#1DB954] hover:bg-[#1ed760] active:bg-[#169c46] text-black font-bold flex items-center justify-center gap-2.5 shadow-lg shadow-[#1DB954]/20 transition-all duration-150 text-sm sm:text-base cursor-pointer active:scale-[0.985]"
          >
            <FileArchive className="w-5 h-5 stroke-[2.2]" />
            <span className="whitespace-nowrap">
              Unduh Semua ({spotifyTracks.length} Lagu · ZIP)
            </span>
          </button>
          <p className="text-center text-[11px] font-medium text-neutral-500 dark:text-[#b3b3b3]">
            {spotifyTracks.length > 10
              ? `Semua ${spotifyTracks.length} lagu penuh MP3 dikemas ke 1 ZIP (maks 10 paralel)`
              : `Semua ${spotifyTracks.length} lagu penuh MP3 dikemas menjadi 1 file ZIP`}
          </p>
        </section>
      ) : (
        <section aria-label="Pilih Kualitas Audio MP3 Spotify" className="space-y-2 pt-1">
          <div className="flex items-end justify-between gap-2 px-0.5">
            <div>
              <h2 className="text-sm font-bold text-neutral-950 dark:text-white">
                Pilih Kualitas Audio (MP3)
              </h2>
              <p className="text-[11px] text-neutral-500 dark:text-[#b3b3b3]">
                Diurutkan dari bitrate terendah hingga tertinggi
              </p>
            </div>
            <span className="text-[11px] font-mono font-semibold text-[#169c46] dark:text-[#1DB954] shrink-0">
              64–320 kbps
            </span>
          </div>

          <div className="rounded-2xl bg-white dark:bg-[#181818] border border-neutral-200 dark:border-[#282828] divide-y divide-neutral-100 dark:divide-[#242424] overflow-hidden shadow-sm">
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
                  className="w-full min-h-[56px] px-4 py-3 flex items-center justify-between gap-3 hover:bg-neutral-50 dark:hover:bg-[#222222] active:bg-neutral-100 dark:active:bg-[#2a2a2a] transition-colors cursor-pointer text-left group disabled:opacity-70"
                >
                  <div className="flex items-center gap-3 min-w-0">
                    <span className="w-9 h-9 rounded-xl bg-[#1DB954]/12 dark:bg-[#1DB954]/15 text-[#169c46] dark:text-[#1DB954] flex items-center justify-center shrink-0">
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
                          <span className="text-[10px] font-bold px-1.5 py-0.5 rounded bg-[#1DB954] text-black leading-none shrink-0">
                            {opt.badge}
                          </span>
                        )}
                      </div>
                      <span className="text-[11px] text-neutral-500 dark:text-[#b3b3b3] block truncate tabular-nums">
                        {isResolvingThis ? 'Menyiapkan tautan unduhan...' : opt.subtitle}
                      </span>
                    </div>
                  </div>

                  <span className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#1DB954] group-hover:bg-[#1ed760] text-black text-xs font-bold shrink-0 whitespace-nowrap transition-colors">
                    {isResolvingThis ? (
                      <>
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        <span>Siap...</span>
                      </>
                    ) : (
                      <>
                        <Download className="w-3.5 h-3.5 stroke-[2.4]" />
                        <span>Unduh</span>
                      </>
                    )}
                  </span>
                </button>
              );
            })}
          </div>
        </section>
      )}
    </div>
  );
});
