import React, { useState, useEffect, useRef, useMemo } from 'react';
import {
  ArrowLeft,
  Download,
  User,
  Eye,
  Heart,
  MessageCircle,
  Play,
  Pause,
  Volume2,
  VolumeX,
  ChevronLeft,
  ChevronRight,
  CheckCircle2,
  Loader2,
  FileArchive,
  Film,
  Music,
  Image as ImageIcon,
  FileText,
  Check,
  Clock,
  AlertCircle,
  Disc3,
  Folder,
  X,
  Link2,
  Clipboard,
  ScanSearch
} from 'lucide-react';
import type { MediaMetadata, MediaFormat, TeraboxFile, AudioTrack, ServerMode, UiMode } from '../types/index.ts';
import { formatCount } from '../services/scraper.ts';
import {
  isDirectCdnVideoUrl,
  isSignedUrlExpired,
  getDirectPreviewCandidates,
  pickBestMuxedProxySourceUrl,
  isHostKnownSlowForDirectPreview,
  markHostSlowForDirectPreview,
  getOriginForPreconnect,
  isYouTubeMusicUrl
} from '../utils/directStream.ts';
import { YouTubeMusicPreview } from './YouTubeMusicPreview.tsx';
import { SpotifyMusicPreview } from './SpotifyMusicPreview.tsx';

export type BerandaStage = 'idle' | 'preparing' | 'preview' | 'downloading' | 'completed';

export interface PreparedDownloadPayload {
  media: MediaMetadata;
  format: MediaFormat;
  resolvedUrl: string;
  previewProxyUrl: string;
}

interface BerandaResultViewProps {
  stage: Exclude<BerandaStage, 'idle'>;
  prepared: PreparedDownloadPayload | null;
  progress: number;
  statusText: string;
  errorMessage: string | null;
  completedCountdown: number;
  completedLabel?: string;
  serverMode?: ServerMode;
  selectedTeraboxFileIds: string[];
  onToggleTeraboxFile: (fileId: string) => void;
  onToggleAllTeraboxFiles?: () => void;
  teraboxFileStatuses?: Record<string, 'downloading' | 'done' | 'error'>;
  onDownloadSingleTeraboxFile?: (file: TeraboxFile) => void;
  onDownloadSelectedTeraboxFiles?: () => void;
  selectedSpotifyTrackId: string | null;
  spotifyPlayTrigger?: number;
  spotifyTrackStatuses?: Record<string, 'downloading' | 'done' | 'error'>;
  photoDownloadStatuses?: Record<number, 'downloading' | 'done' | 'error'>;
  onOpenVideoFormatModal?: () => void;
  onSelectSpotifyTrack: (track: AudioTrack) => void;
  onDownloadSingleSpotifyTrack?: (track: AudioTrack) => void;
  onDownloadAllSpotifyZip?: () => void;
  onDownloadSinglePhoto?: (photoUrl: string, slideIndex: number) => void;
  onClickDownload: () => void;
  onSelectNewUiFormat?: (format: MediaFormat) => void;
  onDownloadAllPhotosZip?: () => void;
  chromeDownloadHref?: string | null;
  chromeDownloadFilename?: string | null;
  chromeDownloadReferrerPolicy?: ReferrerPolicy;
  onFinishNow?: () => void;
  onCancelDownload?: () => void;
  onBackToHome: () => void;
  onRefreshPreviewUrl?: () => Promise<string | null>;
  onResolveYoutubeMusicVideoUrl?: () => Promise<string | null>;
  hasTriggeredDownload?: boolean;
  directDownloadNotice?: string | null;
  directDownloadState?: 'idle' | 'pending' | 'confirmed' | 'timeout';
  resolvingFormatKey?: string | null;
  onAnalyzeNextUrl?: (nextUrl: string) => void;
  isAnalyzingNextUrl?: boolean;
  uiMode?: UiMode;
}

const formatSecs = (s: number) => {
  if (typeof s !== 'number' || !Number.isFinite(s) || s < 0) return '00:00';
  const m = Math.floor(s / 60);
  const sec = Math.floor(s % 60);
  return `${String(m).padStart(2, '0')}:${String(sec).padStart(2, '0')}`;
};

interface AudioPreviewCardProps {
  audioUrl: string;
  title?: string;
  author?: string;
  genre?: string;
  thumbnail?: string;
  fallbackDuration?: number;
  playTrigger?: number;
  isPreviewClip?: boolean;
  onPlayingStateChange?: (playing: boolean) => void;
  isNew?: boolean;
}

const AudioPreviewCard: React.FC<AudioPreviewCardProps> = React.memo(({
  audioUrl,
  title,
  author,
  genre,
  thumbnail,
  fallbackDuration,
  playTrigger = 0,
  isPreviewClip = false,
  onPlayingStateChange,
  isNew = true
}) => {
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const lastTickRef = useRef<number>(0);
  const lastTriggerRef = useRef<number>(playTrigger);
  const [isAudioPlaying, setIsAudioPlaying] = useState<boolean>(false);
  const [audioCurrentTime, setAudioCurrentTime] = useState<number>(0);
  const [audioDuration, setAudioDuration] = useState<number>(fallbackDuration || 30);
  const [isAudioMuted, setIsAudioMuted] = useState<boolean>(false);
  const [isAudioLoading, setIsAudioLoading] = useState<boolean>(false);

  useEffect(() => {
    onPlayingStateChange?.(isAudioPlaying);
  }, [isAudioPlaying, onPlayingStateChange]);

  useEffect(() => {
    if (audioRef.current) {
      audioRef.current.pause();
      audioRef.current = null;
    }
    setIsAudioPlaying(false);
    setAudioCurrentTime(0);

    if (!audioUrl) return;

    const shouldAutoPlay = playTrigger > 0 && playTrigger !== lastTriggerRef.current;
    lastTriggerRef.current = playTrigger;

    const audio = new Audio();
    audio.src = audioUrl;
    audio.preload = 'metadata';

    audio.onloadedmetadata = () => {
      if (typeof audio.duration === 'number' && Number.isFinite(audio.duration) && audio.duration > 0) {
        setAudioDuration(audio.duration);
      } else if (fallbackDuration && Number.isFinite(fallbackDuration) && fallbackDuration > 0) {
        setAudioDuration(fallbackDuration);
      } else {
        setAudioDuration(30);
      }
    };
    audio.ontimeupdate = () => {
      const now = performance.now();
      if (now - lastTickRef.current < 240) return;
      lastTickRef.current = now;
      setAudioCurrentTime(audio.currentTime);
    };
    audio.onwaiting = () => setIsAudioLoading(true);
    audio.onplaying = () => {
      setIsAudioLoading(false);
      setIsAudioPlaying(true);
    };
    audio.onpause = () => setIsAudioPlaying(false);
    audio.onended = () => {
      setIsAudioPlaying(false);
      setAudioCurrentTime(0);
    };
    audio.onerror = () => {
      setIsAudioLoading(false);
      setIsAudioPlaying(false);
    };

    audioRef.current = audio;

    if (shouldAutoPlay) {
      setIsAudioLoading(true);
      audio.play().catch(() => setIsAudioLoading(false));
    }

    return () => {
      audio.pause();
      audio.src = '';
      audioRef.current = null;
    };
  }, [audioUrl, fallbackDuration]);

  // Toggle play/pause when user taps the currently active track row again
  useEffect(() => {
    if (playTrigger === 0 || playTrigger === lastTriggerRef.current) return;
    lastTriggerRef.current = playTrigger;
    const audio = audioRef.current;
    if (!audio) return;
    if (audio.paused) {
      audio.play().catch(() => {});
    } else {
      audio.pause();
    }
  }, [playTrigger]);

  const toggleAudioPlay = () => {
    if (!audioRef.current) return;
    if (isAudioPlaying) {
      audioRef.current.pause();
    } else {
      audioRef.current.play().catch(() => {});
    }
  };

  const toggleAudioMute = () => {
    if (!audioRef.current) return;
    audioRef.current.muted = !isAudioMuted;
    setIsAudioMuted(!isAudioMuted);
  };

  const handleAudioSeek = (e: React.ChangeEvent<HTMLInputElement>) => {
    const val = Number(e.target.value);
    setAudioCurrentTime(val);
    if (audioRef.current) {
      audioRef.current.currentTime = val;
    }
  };

  if (isNew) {
    return (
      <div className="relative rounded-2xl overflow-hidden bg-slate-900 dark:bg-[#111827] border border-slate-700/90 shadow-lg dz-contain-card">
        <div className="p-4 sm:p-5 space-y-4">
          {/* Cassette Shell */}
          <div className="relative rounded-2xl bg-gradient-to-b from-[#1f2633] via-[#171c26] to-[#12161f] border border-slate-700/90 p-3.5 sm:p-4 shadow-inner">
            {/* Corner Screw Rivets */}
            <span className="absolute top-2.5 left-2.5 w-2 h-2 rounded-full bg-slate-600/80 border border-slate-800" aria-hidden="true" />
            <span className="absolute top-2.5 right-2.5 w-2 h-2 rounded-full bg-slate-600/80 border border-slate-800" aria-hidden="true" />
            <span className="absolute bottom-2.5 left-2.5 w-2 h-2 rounded-full bg-slate-600/80 border border-slate-800" aria-hidden="true" />
            <span className="absolute bottom-2.5 right-2.5 w-2 h-2 rounded-full bg-slate-600/80 border border-slate-800" aria-hidden="true" />

            {/* Cassette Sticker Label + Thumbnail */}
            <div className="rounded-xl bg-[#f8fafc] dark:bg-[#e2e8f0] text-slate-900 p-3 sm:p-3.5 shadow-sm border border-slate-300/80 space-y-3">
              {/* Top Label Strip */}
              <div className="flex items-center justify-between gap-2 pb-2 border-b border-slate-300">
                <div className="flex items-center gap-1.5 text-[11px] font-bold text-slate-600 min-w-0">
                  <span className="font-mono font-extrabold text-blue-700 shrink-0">SIDE A</span>
                  <span aria-hidden="true">·</span>
                  <span className="truncate">{isPreviewClip ? 'Pratinjau Audio' : 'Kaset Audio MP3'}</span>
                  {genre && (
                    <>
                      <span aria-hidden="true">·</span>
                      <span className="truncate">{genre}</span>
                    </>
                  )}
                </div>
                <span className="text-[10px] font-mono tabular-nums font-bold text-slate-500 shrink-0">
                  {formatSecs(audioDuration || fallbackDuration || 30)}
                </span>
              </div>

              {/* Thumbnail + Track Info */}
              <div className="flex items-center gap-3.5">
                <div className="relative w-16 h-16 sm:w-20 sm:h-20 rounded-xl overflow-hidden bg-slate-900 border border-slate-300 shrink-0 shadow-sm">
                  {thumbnail ? (
                    <img
                      src={thumbnail}
                      alt={title || 'Cover audio'}
                      decoding="async"
                      referrerPolicy="no-referrer"
                      className="w-full h-full object-cover"
                    />
                  ) : (
                    <div className="w-full h-full flex items-center justify-center text-blue-400 bg-slate-900">
                      <Disc3 className={`w-8 h-8 ${isAudioPlaying ? 'animate-spin' : ''}`} />
                    </div>
                  )}
                </div>

                <div className="flex-1 min-w-0 space-y-1">
                  <p className="text-sm sm:text-base font-extrabold text-slate-900 truncate leading-snug">
                    {title || 'Audio Media'}
                  </p>
                  <p className="text-xs sm:text-sm font-medium text-slate-600 truncate">
                    {author || 'Creator'}
                  </p>
                </div>
              </div>

              {/* Dark Cassette Tape Bridge & Dual Spinning Reels */}
              <div className="rounded-lg bg-slate-900 px-3 py-2.5 flex items-center justify-between gap-3 border border-slate-800">
                {/* Left Supply Reel */}
                <div className="relative w-9 h-9 rounded-full bg-slate-800 border-2 border-slate-500 flex items-center justify-center shrink-0">
                  <div
                    className={`w-5 h-5 rounded-full border-2 border-dashed border-slate-200 flex items-center justify-center ${
                      isAudioPlaying ? 'animate-spin' : ''
                    }`}
                    style={isAudioPlaying ? { animationDuration: '3.2s' } : undefined}
                  >
                    <span className="w-1.5 h-1.5 rounded-full bg-slate-300" />
                  </div>
                </div>

                {/* Magnetic Tape Strip Window */}
                <div className="flex-1 h-6 rounded bg-slate-950 border border-slate-800 px-2 flex items-center gap-2 overflow-hidden">
                  <div className="flex-1 h-1.5 rounded-full bg-slate-800 overflow-hidden">
                    <div
                      className="h-full bg-blue-500 transition-[width] duration-200"
                      style={{
                        width: `${audioDuration > 0 ? Math.min(100, Math.round((audioCurrentTime / audioDuration) * 100)) : 0}%`
                      }}
                    />
                  </div>
                  <span className="text-[10px] font-mono tabular-nums text-slate-400 shrink-0">
                    {isAudioPlaying ? 'PLAY' : 'READY'}
                  </span>
                </div>

                {/* Right Take-up Reel */}
                <div className="relative w-9 h-9 rounded-full bg-slate-800 border-2 border-slate-500 flex items-center justify-center shrink-0">
                  <div
                    className={`w-5 h-5 rounded-full border-2 border-dashed border-slate-200 flex items-center justify-center ${
                      isAudioPlaying ? 'animate-spin' : ''
                    }`}
                    style={isAudioPlaying ? { animationDuration: '3.2s' } : undefined}
                  >
                    <span className="w-1.5 h-1.5 rounded-full bg-slate-300" />
                  </div>
                </div>
              </div>
            </div>

            {/* Bottom Trapezoid Cassette Bridge Groove */}
            <div className="mt-2.5 mx-auto w-3/5 h-2 rounded-full bg-slate-950/90 border border-slate-800/80" aria-hidden="true" />
          </div>

          {/* Deck Transport Controls */}
          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={toggleAudioPlay}
              disabled={!audioUrl}
              className="w-12 h-12 min-w-[44px] min-h-[44px] rounded-xl bg-blue-600 hover:bg-blue-500 text-white flex items-center justify-center shadow-md shrink-0 cursor-pointer disabled:opacity-50 transition-transform duration-150 active:scale-95"
              aria-label={isAudioPlaying ? 'Jeda audio' : 'Putar audio'}
            >
              {isAudioLoading ? (
                <Loader2 className="w-5 h-5 animate-spin" />
              ) : isAudioPlaying ? (
                <Pause className="w-5 h-5 fill-current" />
              ) : (
                <Play className="w-5 h-5 fill-current ml-0.5" />
              )}
            </button>

            <div className="flex-1 space-y-1.5">
              <input
                type="range"
                min={0}
                max={audioDuration || 30}
                step={0.2}
                value={audioCurrentTime}
                onChange={handleAudioSeek}
                className="w-full h-1.5 bg-slate-700 rounded-lg appearance-none cursor-pointer accent-blue-500"
              />
              <div className="flex items-center justify-between text-[11px] font-mono tabular-nums text-slate-400">
                <span>{formatSecs(audioCurrentTime)}</span>
                <span>{formatSecs(audioDuration || fallbackDuration || 30)}</span>
              </div>
            </div>

            <button
              type="button"
              onClick={toggleAudioMute}
              className="w-11 h-11 min-w-[44px] min-h-[44px] rounded-xl bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-200 flex items-center justify-center cursor-pointer transition-colors duration-150"
              aria-label={isAudioMuted ? 'Batal bisukan' : 'Bisukan'}
            >
              {isAudioMuted ? <VolumeX className="w-4 h-4 text-rose-400" /> : <Volume2 className="w-4 h-4" />}
            </button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="relative rounded-2xl sm:rounded-3xl overflow-hidden border dz-contain-card bg-white dark:bg-[#091738] border-slate-200 dark:border-blue-500/25 shadow-xl shadow-slate-900/10 dark:shadow-black/60">
      <div className="relative z-10 p-4 sm:p-6 space-y-5 bg-gradient-to-br from-emerald-50/60 via-white to-sky-50/60 dark:from-[#0b1f48] dark:via-[#091738] dark:to-[#07132e]">
        <div className="flex items-center gap-4">
          <div className="relative w-20 h-20 sm:w-24 sm:h-24 rounded-2xl overflow-hidden bg-slate-200 dark:bg-slate-900 ring-1 ring-black/10 dark:ring-white/15 shrink-0 shadow-lg">
            {thumbnail ? (
              <img
                src={thumbnail}
                alt={title || 'Cover audio'}
                decoding="async"
                referrerPolicy="no-referrer"
                className="w-full h-full object-cover"
              />
            ) : (
              <div className="w-full h-full flex items-center justify-center text-emerald-500 bg-slate-900">
                <Disc3 className={`w-10 h-10 ${isAudioPlaying ? 'animate-spin' : ''}`} />
              </div>
            )}
          </div>

          <div className="flex-1 min-w-0 space-y-1">
            <p className="text-xs font-semibold text-emerald-600 dark:text-emerald-400 truncate">
              {isPreviewClip ? 'Pratinjau Audio' : 'Audio MP3'} {genre ? `· ${genre}` : ''}
            </p>
            <p className="text-base sm:text-lg font-extrabold text-slate-900 dark:text-white truncate">
              {title}
            </p>
            <p className="text-xs sm:text-sm font-medium text-slate-600 dark:text-slate-300 truncate">
              {author}
            </p>
          </div>
        </div>

        <div className="flex items-center gap-3 pt-1">
          <button
            type="button"
            onClick={toggleAudioPlay}
            disabled={!audioUrl}
            className="w-12 h-12 rounded-full bg-emerald-500 hover:bg-emerald-400 text-slate-950 flex items-center justify-center shadow-lg shadow-emerald-500/25 shrink-0 cursor-pointer disabled:opacity-50 transition-transform duration-150 active:scale-95"
            aria-label={isAudioPlaying ? 'Jeda audio' : 'Putar audio'}
          >
            {isAudioLoading ? (
              <Loader2 className="w-5 h-5 animate-spin" />
            ) : isAudioPlaying ? (
              <Pause className="w-5 h-5 fill-current" />
            ) : (
              <Play className="w-5 h-5 fill-current ml-0.5" />
            )}
          </button>

          <div className="flex-1 space-y-1.5">
            <input
              type="range"
              min={0}
              max={audioDuration || 30}
              step={0.2}
              value={audioCurrentTime}
              onChange={handleAudioSeek}
              className="w-full h-1.5 bg-slate-300 dark:bg-slate-700 rounded-lg appearance-none cursor-pointer accent-emerald-500"
            />
            <div className="flex items-center justify-between text-[11px] font-mono tabular-nums text-slate-500 dark:text-slate-400">
              <span>{formatSecs(audioCurrentTime)}</span>
              <span>{formatSecs(audioDuration || fallbackDuration || 30)}</span>
            </div>
          </div>

          <button
            type="button"
            onClick={toggleAudioMute}
            className="w-11 h-11 rounded-full bg-slate-100 hover:bg-slate-200 dark:bg-slate-900/90 dark:hover:bg-slate-800 border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 flex items-center justify-center cursor-pointer transition-colors duration-150"
            aria-label={isAudioMuted ? 'Batal bisukan' : 'Bisukan'}
          >
            {isAudioMuted ? <VolumeX className="w-4 h-4 text-red-500" /> : <Volume2 className="w-4 h-4" />}
          </button>
        </div>
      </div>
    </div>
  );
});

interface NextUrlComposerCardProps {
  onSubmitUrl: (url: string) => void;
  isAnalyzing?: boolean;
  noticeText?: string | null;
  noticeState?: 'idle' | 'pending' | 'confirmed' | 'timeout';
  downloadHref?: string | null;
  downloadFilename?: string | null;
  downloadReferrerPolicy?: ReferrerPolicy;
}

const NextUrlComposerCard: React.FC<NextUrlComposerCardProps> = React.memo(({
  onSubmitUrl,
  isAnalyzing = false,
  noticeText = null,
  noticeState = 'idle',
  downloadHref = null,
  downloadFilename = null,
  downloadReferrerPolicy
}) => {
  const [nextUrl, setNextUrl] = useState<string>('');
  const [localError, setLocalError] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);

  const hasUrl = Boolean(nextUrl.trim());
  const detectedName = (() => {
    const u = nextUrl.trim().toLowerCase();
    if (!u) return '';
    if (u.includes('music.youtube.com')) return 'YouTube Music';
    if (u.includes('youtube.com') || u.includes('youtu.be')) return 'YouTube';
    if (u.includes('tiktok.com')) return 'TikTok';
    if (u.includes('instagram.com') || u.includes('instagr.am')) return 'Instagram';
    if (u.includes('facebook.com') || u.includes('fb.watch') || u.includes('fb.com')) return 'Facebook';
    if (u.includes('twitter.com') || u.includes('x.com')) return 'Twitter (X)';
    if (u.includes('pinterest.') || u.includes('pin.it')) return 'Pinterest';
    if (u.includes('spotify.com') || u.includes('spotify.link')) return 'Spotify';
    if (u.includes('terabox') || u.includes('1024terabox') || u.includes('4funbox') || u.includes('nephobox') || u.includes('mirrobox') || u.includes('tibibox')) return 'TeraBox';
    return '';
  })();

  const handlePaste = async () => {
    if (typeof navigator === 'undefined' || !navigator.clipboard || typeof navigator.clipboard.readText !== 'function') {
      inputRef.current?.focus();
      return;
    }
    try {
      const text = await navigator.clipboard.readText();
      const trimmed = (text || '').trim();
      if (trimmed) {
        const match = trimmed.match(/https?:\/\/[^\s<>"'`]+/i);
        setNextUrl(match ? match[0].replace(/[),.;!?]+$/, '') : trimmed);
        setLocalError(null);
      }
    } catch {
      inputRef.current?.focus();
    }
  };

  const handleSubmit = () => {
    const trimmed = nextUrl.trim();
    if (!trimmed) {
      setLocalError('Tempel tautan terlebih dahulu.');
      inputRef.current?.focus();
      return;
    }
    setLocalError(null);
    onSubmitUrl(trimmed);
  };

  return (
    <div className="w-full space-y-2 dz-animate-enter-fast">
      {noticeText && (
        <div
          className={`px-3.5 py-2.5 rounded-xl border text-xs flex items-center justify-between gap-2.5 ${
            noticeState === 'pending'
              ? 'bg-blue-50 dark:bg-blue-950/40 border-blue-200 dark:border-blue-900/60 text-blue-700 dark:text-blue-300'
              : noticeState === 'timeout'
                ? 'bg-amber-50 dark:bg-amber-950/40 border-amber-200 dark:border-amber-900/60 text-amber-800 dark:text-amber-200'
                : 'bg-emerald-50 dark:bg-emerald-950/40 border-emerald-200 dark:border-emerald-900/60 text-emerald-700 dark:text-emerald-300'
          }`}
        >
          <div className="flex items-center gap-2 min-w-0">
            {noticeState === 'pending' ? (
              <Loader2 className="w-4 h-4 shrink-0 animate-spin text-blue-600 dark:text-blue-400" />
            ) : noticeState === 'timeout' ? (
              <AlertCircle className="w-4 h-4 shrink-0 text-amber-600 dark:text-amber-400" />
            ) : (
              <CheckCircle2 className="w-4 h-4 shrink-0 text-emerald-600 dark:text-emerald-400" />
            )}
            <span className="truncate font-medium">{noticeText}</span>
          </div>
          {downloadHref && (
            <a
              href={downloadHref}
              download={downloadFilename || undefined}
              referrerPolicy={downloadReferrerPolicy}
              className={`shrink-0 inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11px] font-bold whitespace-nowrap transition-colors ${
                noticeState === 'timeout'
                  ? 'bg-amber-600 hover:bg-amber-700 text-white'
                  : noticeState === 'pending'
                    ? 'bg-blue-600/10 hover:bg-blue-600/20 text-blue-700 dark:text-blue-300'
                    : 'bg-emerald-600/10 hover:bg-emerald-600/20 text-emerald-700 dark:text-emerald-300'
              }`}
            >
              <Download className="w-3 h-3 shrink-0" />
              <span>Unduh manual</span>
            </a>
          )}
        </div>
      )}

      <div className="w-full rounded-xl bg-white dark:bg-[#151e2e] border border-slate-200 dark:border-slate-800 focus-within:border-blue-500 dark:focus-within:border-blue-400 focus-within:ring-2 focus-within:ring-blue-500/15 shadow-sm shadow-slate-900/5 dark:shadow-black/25 overflow-hidden transition-[border-color,box-shadow] duration-150">
        <div className="px-3.5 sm:px-4 h-14 sm:h-[58px] flex items-center gap-3">
          <Link2
            className={`w-[18px] h-[18px] shrink-0 transition-colors duration-150 ${
              hasUrl ? 'text-blue-600 dark:text-blue-400' : 'text-slate-400 dark:text-slate-500'
            }`}
          />
          <input
            ref={inputRef}
            type="url"
            value={nextUrl}
            onChange={(e) => {
              setNextUrl(e.target.value);
              if (localError) setLocalError(null);
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                handleSubmit();
              }
            }}
            placeholder="Tempel link video, audio, atau foto lain..."
            className="flex-1 bg-transparent text-slate-900 dark:text-slate-100 placeholder-slate-400 dark:placeholder-slate-500 text-sm sm:text-[15px] focus:outline-none min-w-0"
          />
          {nextUrl ? (
            <button
              type="button"
              onClick={() => {
                setNextUrl('');
                setLocalError(null);
              }}
              className="w-10 h-10 sm:w-9 sm:h-9 rounded-lg bg-slate-100 hover:bg-slate-200 dark:bg-slate-800 dark:hover:bg-slate-700 text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white flex items-center justify-center shrink-0 cursor-pointer active:scale-95 transition-all duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500"
              title="Hapus tautan"
              aria-label="Hapus tautan"
            >
              <X className="w-4 h-4" />
            </button>
          ) : (
            <button
              type="button"
              onClick={handlePaste}
              className="h-10 sm:h-9 px-3.5 sm:px-3 rounded-lg bg-slate-100 hover:bg-blue-50 dark:bg-slate-800 dark:hover:bg-blue-950/60 text-slate-700 hover:text-blue-700 dark:text-slate-200 dark:hover:text-blue-300 text-xs font-semibold flex items-center gap-1.5 shrink-0 cursor-pointer active:scale-95 transition-all duration-150 whitespace-nowrap focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500"
              title="Tempel tautan dari papan klip"
              aria-label="Tempel tautan dari papan klip"
            >
              <Clipboard className="w-3.5 h-3.5" />
              <span>Tempel</span>
            </button>
          )}
        </div>

        <div className="px-3 sm:px-3.5 py-2.5 bg-slate-50/80 dark:bg-slate-900/40 border-t border-slate-100 dark:border-slate-800/80 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2.5">
          <div className="text-[11px] sm:text-xs text-slate-500 dark:text-slate-400 px-0.5 truncate leading-snug">
            {localError ? (
              <span className="text-red-600 dark:text-red-400 font-medium">{localError}</span>
            ) : detectedName ? (
              <span className="inline-flex items-center gap-1.5">
                <span className="font-semibold text-blue-600 dark:text-blue-400">{detectedName}</span>
                <span className="text-slate-300 dark:text-slate-600" aria-hidden="true">·</span>
                <span>Tekan Enter atau ketuk Analisis</span>
              </span>
            ) : (
              <span>Ingin unduh lainnya? Tempel tautan di sini</span>
            )}
          </div>

          <button
            type="button"
            disabled={isAnalyzing}
            onClick={handleSubmit}
            className="group w-full sm:w-auto sm:min-w-[136px] h-10 px-4 rounded-lg bg-blue-600 hover:bg-blue-700 active:bg-blue-800 active:scale-[0.98] text-white font-semibold text-sm flex items-center justify-center gap-2 transition-all duration-150 cursor-pointer disabled:opacity-65 whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 focus-visible:ring-offset-2 dark:focus-visible:ring-offset-[#151e2e]"
          >
            {isAnalyzing ? (
              <>
                <Loader2 className="w-4 h-4 animate-spin shrink-0" />
                <span>Menganalisis...</span>
              </>
            ) : (
              <>
                <ScanSearch className="w-4 h-4 stroke-[2.25] shrink-0 transition-transform duration-150 group-hover:scale-105" />
                <span>Analisis</span>
              </>
            )}
          </button>
        </div>
      </div>
    </div>
  );
});

export const BerandaResultView: React.FC<BerandaResultViewProps> = React.memo(({
  stage,
  prepared,
  progress,
  statusText,
  errorMessage,
  completedCountdown,
  completedLabel,
  serverMode = 'auto',
  selectedTeraboxFileIds,
  onToggleTeraboxFile,
  onToggleAllTeraboxFiles,
  teraboxFileStatuses = {},
  onDownloadSingleTeraboxFile,
  onDownloadSelectedTeraboxFiles,
  selectedSpotifyTrackId,
  spotifyPlayTrigger = 0,
  spotifyTrackStatuses = {},
  photoDownloadStatuses = {},
  onOpenVideoFormatModal,
  onSelectSpotifyTrack,
  onDownloadSingleSpotifyTrack,
  onDownloadAllSpotifyZip,
  onDownloadSinglePhoto,
  onClickDownload,
  onSelectNewUiFormat,
  onDownloadAllPhotosZip,
  chromeDownloadHref = null,
  chromeDownloadFilename = null,
  chromeDownloadReferrerPolicy,
  onFinishNow,
  onCancelDownload,
  onBackToHome,
  onRefreshPreviewUrl,
  onResolveYoutubeMusicVideoUrl,
  hasTriggeredDownload = false,
  directDownloadNotice = null,
  directDownloadState = 'idle',
  resolvingFormatKey = null,
  onAnalyzeNextUrl,
  isAnalyzingNextUrl = false,
  uiMode = 'new'
}) => {
  const isNew = uiMode === 'new';
  const media = prepared?.media;
  const format = prepared?.format;

  const [photoIndex, setPhotoIndex] = useState<number>(0);
  const [localDownloadTriggered, setLocalDownloadTriggered] = useState<boolean>(false);
  const [videoError, setVideoError] = useState<boolean>(false);
  const [isVideoBuffering, setIsVideoBuffering] = useState<boolean>(true);
  const [showFastSwitchHint, setShowFastSwitchHint] = useState<boolean>(false);
  const [videoStreamMode, setVideoStreamMode] = useState<'direct' | 'refreshed' | 'proxy'>('direct');
  const [directCandidateIdx, setDirectCandidateIdx] = useState<number>(0);
  const [refreshedDirectUrl, setRefreshedDirectUrl] = useState<string>('');
  const [videoRetryCount, setVideoRetryCount] = useState<number>(0);
  const [isPreviewPlaying, setIsPreviewPlaying] = useState<boolean>(false);
  const [videoDimensions, setVideoDimensions] = useState<{ w: number; h: number } | null>(null);
  const [thumbHintDimensions, setThumbHintDimensions] = useState<{ w: number; h: number } | null>(null);
  const [photoDimensions, setPhotoDimensions] = useState<Record<number, { w: number; h: number }>>({});
  const videoElRef = useRef<HTMLVideoElement | null>(null);
  const savedPlaybackTimeRef = useRef<number>(0);
  const wasPlayingRef = useRef<boolean>(false);
  const isRefreshingUrlRef = useRef<boolean>(false);
  const stallTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const hintTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Active TeraBox file being previewed (defaults to first selected or first file)
  const teraboxFiles: TeraboxFile[] = media?.files && media.files.length > 0
    ? media.files
    : media?.platform === 'terabox'
      ? [{
          id: media.id,
          filename: media.title || 'TeraBox_File.mp4',
          size: format?.filesize,
          sizeBytes: format?.filesizeBytes,
          extension: format?.extension || 'mp4',
          thumbnail: media.thumbnail,
          duration: media.duration,
          durationFormatted: media.durationFormatted,
          url: prepared?.resolvedUrl || format?.url || '',
          mediaType: format?.type === 'audio' ? 'audio' : format?.type === 'photos' ? 'photos' : 'video'
        }]
      : [];

  const [activeTeraboxPreviewId, setActiveTeraboxPreviewId] = useState<string>(
    teraboxFiles[0]?.id || ''
  );

  useEffect(() => {
    setVideoError(false);
    setIsVideoBuffering(true);
    setVideoRetryCount(0);
    setPhotoIndex(0);
    setVideoDimensions(null);
    setThumbHintDimensions(null);
    setPhotoDimensions({});
    setLocalDownloadTriggered(false);
    if (teraboxFiles.length > 0) {
      setActiveTeraboxPreviewId(teraboxFiles[0].id);
    }
  }, [media?.id, prepared?.previewProxyUrl]);

  const showNextUrlComposer = Boolean(onAnalyzeNextUrl && (hasTriggeredDownload || localDownloadTriggered));

  // Determine active Spotify track if playlist
  const spotifyTracks: AudioTrack[] = media?.tracks || [];
  const activeSpotifyTrack: AudioTrack | undefined =
    spotifyTracks.find((t) => t.id === selectedSpotifyTrackId) || spotifyTracks[0];

  const activeTeraboxFile: TeraboxFile | undefined =
    teraboxFiles.find((f) => f.id === activeTeraboxPreviewId) ||
    teraboxFiles.find((f) => selectedTeraboxFileIds.includes(f.id)) ||
    teraboxFiles[0];

  const isTerabox = media?.platform === 'terabox';
  const isSpotify = media?.platform === 'spotify';
  const isYoutubeMusic =
    media?.platform === 'youtube' && Boolean(media?.isYoutubeMusic || isYouTubeMusicUrl(media?.url));

  const effectiveMediaType: 'video' | 'audio' | 'photos' | 'file' = (() => {
    if (isTerabox && activeTeraboxFile) {
      return activeTeraboxFile.mediaType;
    }
    if (isSpotify) return 'audio';
    if (format?.type === 'audio') return 'audio';
    if (format?.type === 'photos' || (media?.isPhotoSlide && format?.type !== 'video')) return 'photos';
    return 'video';
  })();

  const buildInlineProxyUrl = (rawUrl: string, filename: string, track?: AudioTrack) => {
    if (!rawUrl || !rawUrl.startsWith('http')) return '';
    let href = `/api/proxy-download?url=${encodeURIComponent(rawUrl)}&filename=${encodeURIComponent(filename)}&platform=${encodeURIComponent(media?.platform || '')}&sourceUrl=${encodeURIComponent(media?.url || '')}&server=${encodeURIComponent(serverMode)}&inline=1`;
    if (media?.platform === 'spotify') {
      let customKey = '';
      try {
        customKey = localStorage.getItem('dz_neoxr_api_key') || '';
      } catch {}
      const tTitle = track?.title || media.title || '';
      const tArtist = track?.artist || media.author || '';
      const tAlbum = track?.album || media.album || '';
      const tCover = track?.thumbnail || media.thumbnail || '';
      const tDuration = track?.duration || media.duration || 0;
      href += `&title=${encodeURIComponent(tTitle)}&artist=${encodeURIComponent(tArtist)}&album=${encodeURIComponent(tAlbum)}&cover=${encodeURIComponent(tCover)}&duration=${tDuration}&apiKey=${encodeURIComponent(customKey)}`;
    }
    return href;
  };

  const directCandidates = useMemo(() => {
    if (isTerabox && activeTeraboxFile) {
      if (
        isDirectCdnVideoUrl(activeTeraboxFile.url) &&
        !isSignedUrlExpired(activeTeraboxFile.url) &&
        !isHostKnownSlowForDirectPreview(activeTeraboxFile.url)
      ) {
        return [activeTeraboxFile.url.trim()];
      }
      return [];
    }
    return getDirectPreviewCandidates(media, format, prepared?.resolvedUrl);
  }, [isTerabox, activeTeraboxFile?.url, media, format, prepared?.resolvedUrl]);

  const directVideoUrl = directCandidates[directCandidateIdx] || directCandidates[0] || '';

  const proxyFallbackVideoUrl = useMemo(() => {
    if (isTerabox && activeTeraboxFile) {
      return buildInlineProxyUrl(activeTeraboxFile.url, activeTeraboxFile.filename);
    }
    // Prefer a lightweight muxed progressive MP4 for instant HTTP 206 Range fallback (avoids server ffmpeg DASH mux delay)
    const fastMuxedUrl = pickBestMuxedProxySourceUrl(media, format, prepared?.resolvedUrl);
    if (fastMuxedUrl && fastMuxedUrl !== prepared?.resolvedUrl) {
      const fastHref = buildInlineProxyUrl(fastMuxedUrl, 'preview.mp4');
      if (fastHref) return fastHref;
    }
    return prepared?.previewProxyUrl || '';
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isTerabox, activeTeraboxFile?.url, activeTeraboxFile?.filename, media, format, prepared?.resolvedUrl, prepared?.previewProxyUrl, serverMode]);

  // Always prefer Direct CDN Streaming first; only use Vercel proxy as last-resort fallback
  const activeVideoUrl = (() => {
    if (videoStreamMode === 'direct' && directVideoUrl) {
      return directVideoUrl;
    }
    if (videoStreamMode === 'refreshed' && refreshedDirectUrl) {
      return refreshedDirectUrl;
    }
    return proxyFallbackVideoUrl;
  })();

  const lastStreamKeyRef = useRef<string>('');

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

  // Reset stream state cleanly whenever the selected media or TeraBox file changes
  useEffect(() => {
    const streamKey = `${media?.id || ''}|${activeTeraboxPreviewId || ''}`;
    if (lastStreamKeyRef.current === streamKey) {
      // Same media updated via silent URL refresh — keep playback position & refreshed stream intact
      return;
    }
    lastStreamKeyRef.current = streamKey;
    clearTimers();
    savedPlaybackTimeRef.current = 0;
    wasPlayingRef.current = false;
    isRefreshingUrlRef.current = false;
    setDirectCandidateIdx(0);
    setRefreshedDirectUrl('');
    setVideoError(false);
    setShowFastSwitchHint(false);
    setVideoRetryCount(0);
    setIsVideoBuffering(true);
    if (directCandidates.length > 0) {
      setVideoStreamMode('direct');
    } else if (
      !isTerabox &&
      prepared?.resolvedUrl &&
      isSignedUrlExpired(prepared.resolvedUrl) &&
      onRefreshPreviewUrl
    ) {
      setVideoStreamMode('refreshed');
      isRefreshingUrlRef.current = true;
      void onRefreshPreviewUrl()
        .then((fresh) => {
          if (fresh && isDirectCdnVideoUrl(fresh) && !isSignedUrlExpired(fresh)) {
            setRefreshedDirectUrl(fresh.trim());
          } else {
            setVideoStreamMode('proxy');
          }
        })
        .catch(() => setVideoStreamMode('proxy'))
        .finally(() => {
          isRefreshingUrlRef.current = false;
        });
    } else {
      setVideoStreamMode('proxy');
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [media?.id, prepared?.resolvedUrl, activeTeraboxPreviewId]);

  // Preconnect & DNS-prefetch top direct CDN origins to slash TLS handshake & startup latency
  useEffect(() => {
    if (isYoutubeMusic || effectiveMediaType !== 'video' || typeof document === 'undefined') return;
    const origins = new Set<string>();
    for (const candidate of directCandidates.slice(0, 3)) {
      const origin = getOriginForPreconnect(candidate);
      if (origin) origins.add(origin);
    }
    if (refreshedDirectUrl) {
      const refreshedOrigin = getOriginForPreconnect(refreshedDirectUrl);
      if (refreshedOrigin) origins.add(refreshedOrigin);
    }
    const created: HTMLLinkElement[] = [];
    origins.forEach((origin) => {
      if (!document.head.querySelector(`link[rel="dns-prefetch"][data-dz-cdn="${origin}"]`)) {
        const dns = document.createElement('link');
        dns.rel = 'dns-prefetch';
        dns.href = origin;
        dns.dataset.dzCdn = origin;
        document.head.appendChild(dns);
        created.push(dns);
      }
      if (!document.head.querySelector(`link[rel="preconnect"][data-dz-cdn="${origin}"]`)) {
        const link = document.createElement('link');
        link.rel = 'preconnect';
        link.href = origin;
        link.dataset.dzCdn = origin;
        document.head.appendChild(link);
        created.push(link);
      }
    });
    return () => {
      created.forEach((el) => el.remove());
    };
  }, [effectiveMediaType, directCandidates, refreshedDirectUrl]);

  useEffect(() => {
    return () => clearTimers();
  }, []);

  const preservePlaybackState = () => {
    const el = videoElRef.current;
    if (el) {
      if (el.currentTime > 0 && !isNaN(el.currentTime)) {
        savedPlaybackTimeRef.current = el.currentTime;
      }
      if (!el.paused) {
        wasPlayingRef.current = true;
      }
    }
  };

  const advanceVideoStreamFallback = (reason: 'error' | 'timeout' | 'manual' = 'error') => {
    clearTimers();
    setShowFastSwitchHint(false);
    preservePlaybackState();

    // Mark slow/blocked CDN host for this session so subsequent previews skip straight past it
    if (reason === 'timeout' && activeVideoUrl && videoStreamMode !== 'proxy') {
      markHostSlowForDirectPreview(activeVideoUrl);
    }

    // Tier 1a: If another direct progressive CDN candidate exists, try it immediately (zero server roundtrip!)
    if (videoStreamMode === 'direct' && directCandidateIdx + 1 < directCandidates.length) {
      setIsVideoBuffering(true);
      setDirectCandidateIdx((idx) => idx + 1);
      setVideoRetryCount(0);
      return;
    }

    // Tier 1b: Manual jump or timeout -> go straight to fast muxed proxy fallback without waiting on scraper refresh
    if (videoStreamMode !== 'proxy' && proxyFallbackVideoUrl && (reason === 'timeout' || reason === 'manual' || isTerabox || !onRefreshPreviewUrl)) {
      setIsVideoBuffering(true);
      setVideoStreamMode('proxy');
      setVideoRetryCount(0);
      return;
    }

    // Tier 2: Direct URL returned an immediate error (e.g. expired signed token) -> refresh signed URL once
    if (videoStreamMode === 'direct' && !isTerabox && onRefreshPreviewUrl && !isRefreshingUrlRef.current) {
      isRefreshingUrlRef.current = true;
      setIsVideoBuffering(true);
      void onRefreshPreviewUrl()
        .then((fresh) => {
          if (
            fresh &&
            isDirectCdnVideoUrl(fresh) &&
            !isSignedUrlExpired(fresh) &&
            fresh.trim() !== directVideoUrl &&
            !isHostKnownSlowForDirectPreview(fresh)
          ) {
            setRefreshedDirectUrl(fresh.trim());
            setVideoStreamMode('refreshed');
            setVideoRetryCount(0);
          } else if (proxyFallbackVideoUrl) {
            setVideoStreamMode('proxy');
            setVideoRetryCount(0);
          } else {
            setIsVideoBuffering(false);
            setVideoError(true);
          }
        })
        .catch(() => {
          if (proxyFallbackVideoUrl) {
            setVideoStreamMode('proxy');
            setVideoRetryCount(0);
          } else {
            setIsVideoBuffering(false);
            setVideoError(true);
          }
        })
        .finally(() => {
          isRefreshingUrlRef.current = false;
        });
      return;
    }

    // Tier 2 failed -> fall back to server proxy inline stream if available
    if (videoStreamMode !== 'proxy' && proxyFallbackVideoUrl) {
      setIsVideoBuffering(true);
      setVideoStreamMode('proxy');
      setVideoRetryCount(0);
      return;
    }

    // Final tier (proxy): retry once with cache-busting before displaying error fallback
    if (videoRetryCount < 1 && activeVideoUrl) {
      setIsVideoBuffering(true);
      setVideoRetryCount((c) => c + 1);
      return;
    }

    setIsVideoBuffering(false);
    setVideoError(true);
  };

  const handleVideoLoadStart = () => {
    setIsVideoBuffering(true);
    setShowFastSwitchHint(false);
    clearTimers();
    // Fast 3.2s guard against blocked/throttled/CORS-hanging direct CDN URLs
    if (videoStreamMode === 'direct' || videoStreamMode === 'refreshed') {
      stallTimerRef.current = setTimeout(() => {
        const el = videoElRef.current;
        if (el && el.readyState < 2 && !videoError) {
          advanceVideoStreamFallback('timeout');
        }
      }, 3200);
    }
  };

  const handleVideoWaiting = (e: React.SyntheticEvent<HTMLVideoElement>) => {
    const v = e.currentTarget;
    if (v.paused || v.readyState >= 3) return;
    setIsVideoBuffering(true);
    if (hintTimerRef.current) clearTimeout(hintTimerRef.current);
    hintTimerRef.current = setTimeout(() => {
      if (videoElRef.current && videoElRef.current.readyState < 3 && !videoElRef.current.paused) {
        setShowFastSwitchHint(true);
      }
    }, 3500);
  };

  const handleVideoMetadataLoaded = (e: React.SyntheticEvent<HTMLVideoElement>) => {
    const v = e.currentTarget;
    if (v.videoWidth > 0 && v.videoHeight > 0) {
      setVideoDimensions({ w: v.videoWidth, h: v.videoHeight });
    }
    if (v.readyState >= 2) {
      clearTimers();
      setIsVideoBuffering(false);
      setShowFastSwitchHint(false);
    }
    if (savedPlaybackTimeRef.current > 0.5 && v.duration && savedPlaybackTimeRef.current < v.duration - 0.5) {
      try {
        v.currentTime = savedPlaybackTimeRef.current;
      } catch {}
    }
    if (wasPlayingRef.current) {
      wasPlayingRef.current = false;
      v.play().catch(() => {});
    }
  };

  const handleVideoReady = () => {
    clearTimers();
    setIsVideoBuffering(false);
    setShowFastSwitchHint(false);
  };

  const handleVideoProgressOrSuspend = (e: React.SyntheticEvent<HTMLVideoElement>) => {
    const v = e.currentTarget;
    if (v.readyState >= 2) {
      clearTimers();
      setIsVideoBuffering(false);
      setShowFastSwitchHint(false);
    }
  };

  const handleManualVideoRetry = () => {
    clearTimers();
    setVideoError(false);
    setShowFastSwitchHint(false);
    setIsVideoBuffering(true);
    setDirectCandidateIdx(0);
    setVideoRetryCount(0);
    if (directCandidates.length > 0) {
      setVideoStreamMode('direct');
    } else {
      setVideoStreamMode('proxy');
    }
  };

  const activeAudioUrl = (() => {
    if (isTerabox && activeTeraboxFile && activeTeraboxFile.mediaType === 'audio') {
      return buildInlineProxyUrl(activeTeraboxFile.url, activeTeraboxFile.filename);
    }
    if (isSpotify) {
      const spPreview = activeSpotifyTrack?.previewUrl || media?.previewUrl;
      if (spPreview && spPreview.startsWith('http')) {
        return spPreview;
      }
      if (activeSpotifyTrack) {
        const trackId = activeSpotifyTrack.id?.replace(/^sp-track-/, '') || '';
        const spUrl =
          activeSpotifyTrack.url?.startsWith('http') && !activeSpotifyTrack.url.includes('mp3-preview')
            ? activeSpotifyTrack.url
            : trackId
              ? `https://open.spotify.com/track/${trackId}`
              : (prepared?.resolvedUrl || '');
        if (spUrl.startsWith('http')) {
          return buildInlineProxyUrl(spUrl, `${activeSpotifyTrack.title || media?.title || 'audio'}.mp3`, activeSpotifyTrack);
        }
      }
      if (prepared?.previewProxyUrl) {
        return prepared.previewProxyUrl;
      }
    }
    return prepared?.previewProxyUrl || '';
  })();

  const activePhotos: string[] = (() => {
    if (isTerabox && activeTeraboxFile && activeTeraboxFile.mediaType === 'photos') {
      return [activeTeraboxFile.url];
    }
    if (media?.images && media.images.length > 0) return media.images;
    if (media?.thumbnail) return [media.thumbnail];
    return [];
  })();

  const platformLabel =
    media?.platform === 'twitter'
      ? 'Twitter (X)'
      : media?.platform
        ? media.platform.charAt(0).toUpperCase() + media.platform.slice(1)
        : 'Media';

  const displayTitle = isSpotify && activeSpotifyTrack
    ? activeSpotifyTrack.title
    : isTerabox && activeTeraboxFile
      ? activeTeraboxFile.filename
      : media?.title;

  const displayAuthor = isSpotify && activeSpotifyTrack
    ? activeSpotifyTrack.artist
    : media?.author;

  const displayThumbnail = isSpotify && activeSpotifyTrack
    ? (activeSpotifyTrack.thumbnail || media?.thumbnail)
    : isTerabox && activeTeraboxFile
      ? (activeTeraboxFile.thumbnail || media?.thumbnail)
      : media?.thumbnail;

  const displayDuration = isSpotify && activeSpotifyTrack
    ? activeSpotifyTrack.durationFormatted
    : isTerabox && activeTeraboxFile
      ? activeTeraboxFile.durationFormatted
      : media?.durationFormatted;

  const isGeneralNewLayout = isNew && !isSpotify && !isTerabox && !isYoutubeMusic;

  // ==================== STAGE 1: PREPARING ====================
  if (stage === 'preparing') {
    if (isGeneralNewLayout) {
      return (
        <div className="w-full py-4 sm:py-8 dz-animate-enter">
          <div className="max-w-md mx-auto rounded-xl bg-white dark:bg-[#151e2e] border border-slate-200 dark:border-slate-800 p-5 sm:p-7 space-y-5 text-center">
            {displayThumbnail ? (
              <div className="relative w-28 h-20 mx-auto rounded-xl overflow-hidden border border-slate-200 dark:border-slate-700 bg-slate-900">
                <img
                  src={displayThumbnail}
                  alt={displayTitle || 'Media'}
                  decoding="async"
                  referrerPolicy="no-referrer"
                  className="w-full h-full object-cover opacity-80"
                />
                <div className="absolute inset-0 bg-slate-950/45 flex items-center justify-center">
                  <Loader2 className="w-6 h-6 animate-spin text-blue-400" />
                </div>
              </div>
            ) : (
              <div className="w-12 h-12 mx-auto rounded-xl bg-blue-50 dark:bg-blue-950/50 border border-blue-200 dark:border-blue-900/60 flex items-center justify-center">
                <Loader2 className="w-6 h-6 animate-spin text-blue-600 dark:text-blue-400" />
              </div>
            )}

            <div className="space-y-1">
              <p className="text-[11px] font-semibold text-blue-600 dark:text-blue-400">
                {platformLabel} · {format?.resolution || format?.quality || 'Memproses'}
              </p>
              <h2 className="text-base font-bold text-slate-900 dark:text-slate-100 line-clamp-2 leading-snug">
                {displayTitle || 'Menyiapkan pratinjau media...'}
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                {statusText || 'Menghubungkan ke server media untuk menyiapkan pratinjau...'}
              </p>
            </div>

            <div className="w-full space-y-1.5 pt-1">
              <div className="flex items-center justify-between text-xs font-medium text-slate-600 dark:text-slate-300">
                <span>Progres persiapan</span>
                <span className="font-mono tabular-nums font-semibold text-blue-600 dark:text-blue-400">{progress}%</span>
              </div>
              <div className="w-full h-1.5 rounded-full bg-slate-200 dark:bg-slate-800 overflow-hidden">
                <div
                  className="h-full transition-[width] duration-200 rounded-full bg-blue-600 dark:bg-blue-500"
                  style={{ width: `${Math.max(8, progress)}%` }}
                />
              </div>
            </div>
          </div>
        </div>
      );
    }

    return (
      <div className="w-full py-6 sm:py-10 space-y-6 dz-animate-enter">
        <div className="flex flex-col items-center text-center space-y-5 max-w-md mx-auto">
          {displayThumbnail ? (
            <div className="relative w-28 h-20 rounded-2xl overflow-hidden shadow-lg ring-1 ring-slate-900/10 dark:ring-white/15">
              <img
                src={displayThumbnail}
                alt={displayTitle || 'Media'}
                decoding="async"
                referrerPolicy="no-referrer"
                className="w-full h-full object-cover opacity-80"
              />
              <div className="absolute inset-0 bg-slate-950/45 flex items-center justify-center">
                <Loader2 className={`w-7 h-7 animate-spin ${isNew ? 'text-blue-400' : 'text-cyan-400'}`} />
              </div>
            </div>
          ) : (
            <div className={`w-16 h-16 rounded-2xl border flex items-center justify-center ${
              isNew
                ? 'bg-blue-50 dark:bg-blue-900/30 border-blue-200 dark:border-blue-800'
                : 'bg-sky-100 dark:bg-blue-600/20 border-sky-300 dark:border-cyan-400/40'
            }`}>
              <Loader2 className={`w-8 h-8 animate-spin ${isNew ? 'text-blue-600 dark:text-blue-400' : 'text-sky-600 dark:text-cyan-400'}`} />
            </div>
          )}

          <div className="space-y-1.5">
            <p className={`text-xs font-semibold ${isNew ? 'text-blue-600 dark:text-blue-400' : 'text-sky-600 dark:text-cyan-400'}`}>
              {platformLabel} · {format?.resolution || format?.quality || 'Memproses'}
            </p>
            <h2 className="text-base sm:text-lg font-extrabold text-slate-900 dark:text-white line-clamp-2 text-balance">
              {displayTitle || 'Menyiapkan pratinjau media...'}
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              {statusText || 'Menghubungkan ke server media untuk menyiapkan pratinjau...'}
            </p>
          </div>

          <div className="w-full space-y-2 pt-1">
            <div className="flex items-center justify-between text-xs font-semibold text-slate-700 dark:text-slate-300">
              <span>Progres Persiapan</span>
              <span className={`font-mono tabular-nums ${isNew ? 'text-blue-600 dark:text-blue-400' : 'text-sky-600 dark:text-cyan-400'}`}>{progress}%</span>
            </div>
            <div className="w-full h-2 rounded-full bg-slate-200 dark:bg-slate-800/90 overflow-hidden">
              <div
                className={`h-full transition-[width] duration-200 rounded-full ${
                  isNew ? 'bg-blue-600 dark:bg-blue-500' : 'bg-gradient-to-r from-blue-600 via-sky-500 to-cyan-400'
                }`}
                style={{ width: `${Math.max(8, progress)}%` }}
              />
            </div>
          </div>
        </div>
      </div>
    );
  }

  // ==================== STAGE 3: DOWNLOADING ====================
  if (stage === 'downloading') {
    if (isGeneralNewLayout) {
      return (
        <div className="w-full py-4 sm:py-8 dz-animate-enter">
          <div className="max-w-md mx-auto rounded-xl bg-white dark:bg-[#151e2e] border border-slate-200 dark:border-slate-800 p-5 sm:p-7 space-y-5 text-center">
            {displayThumbnail ? (
              <div className="relative w-28 h-20 mx-auto rounded-xl overflow-hidden border border-slate-200 dark:border-slate-700 bg-slate-900">
                <img
                  src={displayThumbnail}
                  alt={displayTitle || 'Media'}
                  decoding="async"
                  referrerPolicy="no-referrer"
                  className="w-full h-full object-cover opacity-80"
                />
                <div className="absolute inset-0 bg-slate-950/45 flex items-center justify-center">
                  <Loader2 className="w-6 h-6 animate-spin text-blue-400" />
                </div>
              </div>
            ) : (
              <div className="w-12 h-12 mx-auto rounded-xl bg-blue-50 dark:bg-blue-950/50 border border-blue-200 dark:border-blue-900/60 flex items-center justify-center">
                <Loader2 className="w-6 h-6 animate-spin text-blue-600 dark:text-blue-400" />
              </div>
            )}

            <div className="space-y-1">
              <p className="text-[11px] font-semibold text-blue-600 dark:text-blue-400">
                Sedang mengunduh · {platformLabel}
              </p>
              <h2 className="text-base font-bold text-slate-900 dark:text-slate-100 line-clamp-2 leading-snug">
                {displayTitle || 'Media'}
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                {statusText || 'Mengunduh berkas ke penyimpanan perangkat...'}
              </p>
              <p className="text-[11px] text-slate-500 dark:text-slate-400 pt-0.5">
                Aman ditinggal ke aplikasi lain saat proses berjalan
              </p>
            </div>

            <div className="w-full space-y-1.5 pt-1">
              <div className="flex items-center justify-between text-xs font-medium text-slate-600 dark:text-slate-300">
                <span>Mengunduh berkas</span>
                <span className="font-mono tabular-nums font-semibold text-blue-600 dark:text-blue-400">{progress}%</span>
              </div>
              <div className="w-full h-1.5 rounded-full bg-slate-200 dark:bg-slate-800 overflow-hidden">
                <div
                  className="h-full transition-[width] duration-150 rounded-full bg-blue-600 dark:bg-blue-500"
                  style={{ width: `${Math.max(5, progress)}%` }}
                />
              </div>
            </div>

            {onCancelDownload && (
              <div className="pt-1">
                <button
                  type="button"
                  onClick={onCancelDownload}
                  className="min-h-[42px] w-full sm:w-auto px-5 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800/70 hover:bg-red-50 hover:border-red-200 hover:text-red-600 dark:hover:bg-red-950/30 dark:hover:border-red-900/60 dark:hover:text-red-400 text-slate-700 dark:text-slate-200 text-xs sm:text-sm font-medium inline-flex items-center justify-center gap-1.5 cursor-pointer transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-500/40"
                >
                  <X className="w-4 h-4" />
                  <span>Batalkan Unduhan</span>
                </button>
              </div>
            )}
          </div>
        </div>
      );
    }

    return (
      <div className="w-full py-6 sm:py-10 space-y-6 dz-animate-enter">
        <div className="flex flex-col items-center text-center space-y-5 max-w-md mx-auto">
          {displayThumbnail ? (
            <div className={`relative w-28 h-20 rounded-2xl overflow-hidden shadow-lg ring-1 ${
              isNew ? 'ring-slate-300 dark:ring-slate-600' : 'ring-sky-500/30 dark:ring-cyan-400/30'
            }`}>
              <img
                src={displayThumbnail}
                alt={displayTitle || 'Media'}
                decoding="async"
                referrerPolicy="no-referrer"
                className="w-full h-full object-cover opacity-80"
              />
              <div className="absolute inset-0 bg-slate-950/45 flex items-center justify-center">
                <Loader2 className={`w-7 h-7 animate-spin ${isNew ? 'text-blue-400' : 'text-cyan-400'}`} />
              </div>
            </div>
          ) : (
            <div className={`w-16 h-16 rounded-2xl border flex items-center justify-center ${
              isNew
                ? 'bg-blue-50 dark:bg-blue-900/30 border-blue-200 dark:border-blue-800'
                : 'bg-sky-100 dark:bg-blue-600/25 border-sky-300 dark:border-cyan-400/50'
            }`}>
              <Loader2 className={`w-8 h-8 animate-spin ${isNew ? 'text-blue-600 dark:text-blue-400' : 'text-sky-600 dark:text-cyan-400'}`} />
            </div>
          )}

          <div className="space-y-1.5">
            <p className={`text-xs font-semibold ${isNew ? 'text-blue-600 dark:text-blue-400' : 'text-sky-600 dark:text-cyan-400'}`}>
              Sedang Mengunduh · {platformLabel}
            </p>
            <h2 className="text-base sm:text-lg font-extrabold text-slate-900 dark:text-white line-clamp-2 text-balance">
              {displayTitle || 'Media'}
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              {statusText || 'Mengunduh berkas ke penyimpanan perangkat...'}
            </p>
            {isNew && (
              <p className="text-[11px] font-medium text-blue-600/90 dark:text-blue-300/90">
                Aman ditinggal ke aplikasi lain — notifikasi akan muncul saat selesai
              </p>
            )}
          </div>

          <div className="w-full space-y-2 pt-1">
            <div className="flex items-center justify-between text-xs font-semibold text-slate-700 dark:text-slate-300">
              <span>Mengunduh Berkas</span>
              <span className={`font-mono tabular-nums ${isNew ? 'text-blue-600 dark:text-blue-400' : 'text-sky-600 dark:text-cyan-400'}`}>{progress}%</span>
            </div>
            <div className="w-full h-2.5 rounded-full bg-slate-200 dark:bg-slate-800/90 overflow-hidden">
              <div
                className={`h-full transition-[width] duration-150 rounded-full ${
                  isNew ? 'bg-blue-600 dark:bg-blue-500' : 'bg-gradient-to-r from-blue-600 via-sky-500 to-cyan-400'
                }`}
                style={{ width: `${Math.max(5, progress)}%` }}
              />
            </div>
          </div>

          {onCancelDownload && (
            <button
              type="button"
              onClick={onCancelDownload}
              className="min-h-[42px] px-5 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800/70 hover:bg-red-50 hover:border-red-200 hover:text-red-600 dark:hover:bg-red-950/30 dark:hover:border-red-900/60 dark:hover:text-red-400 text-slate-700 dark:text-slate-200 text-xs sm:text-sm font-semibold inline-flex items-center justify-center gap-1.5 cursor-pointer transition-colors"
            >
              <X className="w-4 h-4" />
              <span>Batalkan Unduhan</span>
            </button>
          )}
        </div>
      </div>
    );
  }

  // ==================== STAGE 4: COMPLETED (CHECKMARK + 3s AUTO RETURN) ====================
  if (stage === 'completed') {
    if (isGeneralNewLayout) {
      return (
        <div className="w-full py-4 sm:py-8 dz-animate-scale">
          <div className="max-w-md mx-auto rounded-xl bg-white dark:bg-[#151e2e] border border-slate-200 dark:border-slate-800 p-6 sm:p-8 flex flex-col items-center text-center space-y-4">
            <div className="w-14 h-14 rounded-xl bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-900/60 flex items-center justify-center">
              <CheckCircle2 className="w-8 h-8 text-emerald-600 dark:text-emerald-400" />
            </div>

            <div className="space-y-1">
              <h2 className="text-lg sm:text-xl font-bold text-slate-900 dark:text-slate-100 tracking-tight">
                {completedLabel || (effectiveMediaType === 'audio' ? 'Audio Terunduh!' : effectiveMediaType === 'photos' ? 'Foto Terunduh!' : 'Video Terunduh!')}
              </h2>
              <p className="text-xs sm:text-sm text-slate-500 dark:text-slate-400 line-clamp-2">
                {displayTitle || 'Berkas berhasil disimpan ke perangkat Anda.'}
              </p>
            </div>

            {onFinishNow && (
              <button
                type="button"
                onClick={onFinishNow}
                className="min-h-[44px] w-full sm:w-auto px-6 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-sm font-semibold cursor-pointer transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500"
              >
                Unduh Media Lain
              </button>
            )}

            <div className="inline-flex items-center gap-1.5 text-[11px] font-medium text-slate-500 dark:text-slate-400 tabular-nums">
              <Clock className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
              <span>Kembali ke Beranda dalam {completedCountdown} detik...</span>
            </div>
          </div>
        </div>
      );
    }

    return (
      <div className="w-full py-8 sm:py-12 dz-animate-scale">
        <div className="flex flex-col items-center text-center space-y-4 max-w-md mx-auto">
          <div className="w-20 h-20 rounded-full bg-emerald-100 dark:bg-emerald-500/20 border-2 border-emerald-500 dark:border-emerald-400 flex items-center justify-center shadow-lg shadow-emerald-500/20">
            <CheckCircle2 className="w-11 h-11 text-emerald-600 dark:text-emerald-400" />
          </div>

          <div className="space-y-1.5">
            <h2 className="text-xl sm:text-2xl font-extrabold text-slate-900 dark:text-white tracking-tight">
              {completedLabel || (effectiveMediaType === 'audio' ? 'Audio Terunduh!' : effectiveMediaType === 'photos' ? 'Foto Terunduh!' : 'Video Terunduh!')}
            </h2>
            <p className="text-xs sm:text-sm text-slate-600 dark:text-slate-300 line-clamp-2">
              {displayTitle || 'Berkas berhasil disimpan ke perangkat Anda.'}
            </p>
          </div>

          {isNew && onFinishNow && (
            <div className="flex flex-wrap items-center justify-center gap-2.5 pt-1">
              <button
                type="button"
                onClick={onFinishNow}
                className="min-h-[44px] px-5 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-xs sm:text-sm font-bold cursor-pointer transition-colors"
              >
                Unduh Media Lain
              </button>
            </div>
          )}

          <div className="inline-flex items-center gap-2 pt-1 text-xs font-semibold text-slate-500 dark:text-slate-400 tabular-nums">
            <Clock className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
            <span>Kembali ke Beranda dalam {completedCountdown} detik...</span>
          </div>
        </div>
      </div>
    );
  }

  // ==================== STAGE 2: MULTI-SECTION PREMIUM PREVIEW RESULT VIEW ====================
  if (!media || !format) return null;

  const qualitySummary = isTerabox
    ? `${teraboxFiles.length} File · ${selectedTeraboxFileIds.length} Dipilih`
    : effectiveMediaType === 'photos'
      ? `Ultra HD${activePhotos.length > 1 ? ` · ${activePhotos.length} Foto` : ''}`
      : `${format.resolution || format.quality}${format.filesize ? ` · ${format.filesize}` : ''}`;

  const topBarFormatLabel = isTerabox
    ? `${teraboxFiles.length} File`
    : effectiveMediaType === 'photos'
      ? 'Ultra HD'
      : `${format.resolution || format.quality}`;

  // ==================== STAGE 2-YTM: DEDICATED YOUTUBE MUSIC PREVIEW ====================
  if (isYoutubeMusic) {
    return (
      <YouTubeMusicPreview
        media={media}
        format={format}
        resolvedUrl={prepared?.resolvedUrl || ''}
        previewProxyUrl={prepared?.previewProxyUrl || ''}
        serverMode={serverMode}
        errorMessage={errorMessage}
        resolvingFormatKey={resolvingFormatKey || null}
        onSelectFormat={(fmt) => {
          setLocalDownloadTriggered(true);
          onSelectNewUiFormat?.(fmt);
        }}
        onBackToHome={onBackToHome}
        onRefreshPreviewUrl={onRefreshPreviewUrl}
        onResolveVideoUrl={onResolveYoutubeMusicVideoUrl}
        nextUrlComposer={
          showNextUrlComposer && onAnalyzeNextUrl ? (
            <NextUrlComposerCard
              onSubmitUrl={onAnalyzeNextUrl}
              isAnalyzing={isAnalyzingNextUrl}
              noticeText={directDownloadNotice}
              noticeState={directDownloadState}
              downloadHref={chromeDownloadHref}
              downloadFilename={chromeDownloadFilename}
              downloadReferrerPolicy={chromeDownloadReferrerPolicy}
            />
          ) : undefined
        }
      />
    );
  }

  // ==================== STAGE 2-SPOTIFY: DEDICATED SPOTIFY PREVIEW (YT MUSIC LAYOUT, SPOTIFY THEME) ====================
  if (isSpotify) {
    return (
      <SpotifyMusicPreview
        media={media}
        format={format}
        resolvedUrl={prepared?.resolvedUrl || ''}
        previewProxyUrl={prepared?.previewProxyUrl || ''}
        serverMode={serverMode}
        errorMessage={errorMessage}
        resolvingFormatKey={resolvingFormatKey || null}
        selectedSpotifyTrackId={selectedSpotifyTrackId}
        spotifyPlayTrigger={spotifyPlayTrigger}
        spotifyTrackStatuses={spotifyTrackStatuses}
        onSelectSpotifyTrack={onSelectSpotifyTrack}
        onDownloadSingleSpotifyTrack={(trk) => {
          setLocalDownloadTriggered(true);
          onDownloadSingleSpotifyTrack?.(trk);
        }}
        onDownloadAllSpotifyZip={onDownloadAllSpotifyZip ? () => onDownloadAllSpotifyZip() : undefined}
        onSelectFormat={(fmt) => {
          setLocalDownloadTriggered(true);
          onSelectNewUiFormat?.(fmt);
        }}
        onBackToHome={onBackToHome}
        nextUrlComposer={
          showNextUrlComposer && onAnalyzeNextUrl ? (
            <NextUrlComposerCard
              onSubmitUrl={onAnalyzeNextUrl}
              isAnalyzing={isAnalyzingNextUrl}
              noticeText={directDownloadNotice}
              noticeState={directDownloadState}
              downloadHref={chromeDownloadHref}
              downloadFilename={chromeDownloadFilename}
              downloadReferrerPolicy={chromeDownloadReferrerPolicy}
            />
          ) : undefined
        }
      />
    );
  }

  // ==================== STAGE 2A: GENERAL PLATFORM PREVIEW (YOUTUBE, TIKTOK, IG, FB, X, PINTEREST, ETC.) ====================
  if (isGeneralNewLayout) {
    const buildGeneralPickerOptions = () => {
      const normalizeResKey = (raw: string): string => {
        const s = raw.toLowerCase().trim();
        if (s === 'original') return 'original';
        if (s === '4k' || s.includes('2160')) return '2160p';
        if (s === '2k' || s.includes('1440')) return '1440p';
        const m = s.match(/(\d{3,4})p?/);
        return m ? `${m[1]}p` : s;
      };

      const resOrderWeight = (key: string): number => {
        if (key === 'original') return 10000;
        if (key === '2160p') return 2160;
        if (key === '1440p') return 1440;
        const n = parseInt(key.replace(/[^0-9]/g, ''), 10);
        return Number.isFinite(n) ? n : 0;
      };

      const formatDisplayLabel = (key: string, fallbackLabel?: string): string => {
        if (key === 'original') return 'Original';
        if (key === '2160p') return '2160p (4K)';
        if (key === '1440p') return '1440p';
        if (key === '1080p') return '1080p';
        if (key === '720p') return '720p';
        if (key === '540p') return '540p';
        if (key === '480p') return '480p';
        if (key === '360p') return '360p';
        if (key === '240p') return '240p';
        if (key === '144p') return '144p';
        return fallbackLabel || key;
      };

      type PickerOption = {
        key: string;
        label: string;
        subtitle: string;
        kind: 'video' | 'audio' | 'photos';
        format: MediaFormat;
      };

      const options: PickerOption[] = [];

      if (effectiveMediaType === 'photos') {
        const photoFmt = media.formats.find((f) => f.type === 'photos') || format;
        const isPng = /\.(png)(?:[?#]|$)/i.test(activePhotos[0] || photoFmt.url || '');
        options.push({
          key: 'photo-uhd',
          label: 'Ultra HD',
          subtitle: `Foto Resolusi Asli · ${isPng ? 'PNG' : 'JPG'}`,
          kind: 'photos',
          format: {
            ...photoFmt,
            resolution: 'Ultra HD',
            quality: 'Foto Ultra HD',
            type: 'photos',
            extension: isPng ? 'png' : 'jpg'
          }
        });
      } else {
        const videoFormats = media.formats.filter((f) => f.type === 'video');
        const audioFormats = media.formats.filter((f) => f.type === 'audio');
        const seenRes = new Set<string>();

        if (videoFormats.length > 0) {
          const nativeEntries: Array<{ key: string; weight: number; fmt: MediaFormat }> = [];

          for (const vf of videoFormats) {
            const key = normalizeResKey(vf.resolution || '');
            if (!key || key === 'original' || /^\s*hd\s*$/i.test(key)) continue;
            const weight = resOrderWeight(key);
            if (weight > 0 && !seenRes.has(key)) {
              seenRes.add(key);
              nativeEntries.push({ key, weight, fmt: vf });
            }
          }

          nativeEntries.sort((a, b) => b.weight - a.weight);

          const topMp4Vid =
            videoFormats.find((vf) => (vf.extension || 'mp4').toLowerCase() === 'mp4') ||
            videoFormats[0];
          const topOrigUrl = prepared?.resolvedUrl || topMp4Vid.url || '';
          const origDimLabel =
            videoDimensions && videoDimensions.w > 0 && videoDimensions.h > 0
              ? `${videoDimensions.w}×${videoDimensions.h}`
              : (topMp4Vid.resolution && !/^original$/i.test(topMp4Vid.resolution) ? topMp4Vid.resolution : 'MP4');

          options.push({
            key: 'original',
            label: 'Original',
            subtitle: `Kualitas Asli (${origDimLabel})${format?.filesize ? ` · ${format.filesize}` : ''}`,
            kind: 'video',
            format: {
              ...topMp4Vid,
              id: media.platform === 'tiktok' ? 'tt-original' : `${topMp4Vid.id || 'video'}-original`,
              resolution: 'Original',
              quality: `Original (${origDimLabel})`,
              type: 'video',
              extension: 'mp4',
              url: topOrigUrl,
              dashAudioUrl: format?.dashAudioUrl || topMp4Vid.dashAudioUrl,
              isDirect: Boolean(topOrigUrl && topOrigUrl.startsWith('http')),
              needsResolution: !Boolean(topOrigUrl && topOrigUrl.startsWith('http'))
            }
          });

          const getTierSubtitle = (key: string, fmtItem: MediaFormat): string => {
            const extLabel = (fmtItem.extension || 'mp4').toUpperCase();
            const tag =
              key === '2160p'
                ? 'Ultra HD 4K'
                : key === '1440p'
                  ? '2K Quad HD'
                  : key === '1080p'
                    ? 'Full HD'
                    : key === '720p'
                      ? 'HD'
                      : key === '540p'
                        ? 'qHD'
                        : key === '480p'
                          ? 'SD'
                          : resOrderWeight(key) <= 360
                            ? 'Hemat Kuota'
                            : '';
            const parts = [`Video ${extLabel}${tag ? ` · ${tag}` : ''}`, fmtItem.filesize].filter(Boolean);
            return parts.join(' · ');
          };

          for (const entry of nativeEntries) {
            const { key, fmt } = entry;
            const normalizedTargetRes = key === '2160p' ? '4K' : key === '1440p' ? '2K' : key;
            options.push({
              key,
              label: formatDisplayLabel(key, fmt.resolution),
              subtitle: getTierSubtitle(key, fmt),
              kind: 'video',
              format: {
                ...fmt,
                resolution: normalizedTargetRes,
                type: 'video',
                extension: fmt.extension || 'mp4'
              }
            });
          }
        }

        const bestAudio =
          audioFormats.find((a) => (a.resolution || a.quality || '').includes('320')) ||
          audioFormats[0];
        const estAudioMb =
          media.duration && media.duration > 0
            ? `~ ${Math.max(0.2, +((media.duration * 320) / 8 / 1024).toFixed(1))} MB`
            : bestAudio?.filesize;
        options.push({
          key: 'mp3',
          label: 'MP3',
          subtitle: `Audio MP3 · 320 kbps${estAudioMb ? ` · ${estAudioMb}` : ''}`,
          kind: 'audio',
          format: bestAudio
            ? {
                ...bestAudio,
                id: bestAudio.id || 'audio-320',
                quality: '320 kbps (Audio MP3)',
                resolution: '320 kbps',
                type: 'audio',
                extension: 'mp3',
                filesize: estAudioMb || bestAudio.filesize
              }
            : {
                id: media.platform === 'tiktok' ? 'tt-audio' : 'audio-320',
                quality: '320 kbps (Audio MP3)',
                resolution: '320 kbps',
                type: 'audio',
                extension: 'mp3',
                url: media.platform === 'youtube' || media.platform === 'tiktok' ? '' : (prepared?.resolvedUrl || ''),
                isDirect: !(media.platform === 'youtube' || media.platform === 'tiktok'),
                needsResolution: media.platform === 'youtube' || media.platform === 'tiktok',
                filesize: estAudioMb
              }
        });
      }

      return options;
    };

    const defaultVideoDims =
      media.platform === 'youtube'
        ? (/shorts\//i.test(media.url || '') ? { w: 9, h: 16 } : { w: 16, h: 9 })
        : media.platform === 'tiktok'
          ? { w: 9, h: 16 }
          : { w: 16, h: 9 };
    const activeVideoDims = videoDimensions || thumbHintDimensions || defaultVideoDims;
    const safeW = Math.max(1, activeVideoDims.w);
    const safeH = Math.max(1, activeVideoDims.h);
    const videoRatio = safeW / safeH;

    const activePhotoDims = photoDimensions[photoIndex] || { w: 1, h: 1 };
    const safePW = Math.max(1, activePhotoDims.w);
    const safePH = Math.max(1, activePhotoDims.h);
    const photoRatio = safePW / safePH;

    const generalOptions =
      effectiveMediaType === 'photos' && activePhotos.length > 1 ? [] : buildGeneralPickerOptions();

    return (
      <div className="w-full space-y-4 dz-animate-enter">
        {/* Top Bar: Clean Back Button + Unboxed Metadata */}
        <div className="flex items-center justify-between gap-3">
          <button
            type="button"
            onClick={onBackToHome}
            className="min-h-[44px] inline-flex items-center gap-2 pr-2 rounded-lg text-slate-700 dark:text-slate-200 hover:text-blue-600 dark:hover:text-blue-400 active:scale-[0.985] transition-colors cursor-pointer group focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500"
            aria-label="Kembali ke Beranda"
          >
            <span className="w-9 h-9 rounded-lg bg-white dark:bg-[#151e2e] border border-slate-200 dark:border-slate-800 group-hover:border-blue-500 flex items-center justify-center transition-colors">
              <ArrowLeft className="w-4 h-4" />
            </span>
            <span className="text-sm font-semibold whitespace-nowrap">Kembali</span>
          </button>

          <div className="flex items-center gap-1.5 text-[11px] sm:text-xs font-medium text-slate-500 dark:text-slate-400 tabular-nums truncate">
            <span className="font-semibold text-blue-600 dark:text-blue-400">{platformLabel}</span>
            <span aria-hidden="true">·</span>
            <span className="truncate">{topBarFormatLabel}</span>
            {displayDuration && displayDuration !== '00:00' && (
              <>
                <span aria-hidden="true">·</span>
                <span>{displayDuration}</span>
              </>
            )}
          </div>
        </div>

        {/* Main Responsive Grid: Desktop 2-Column / Mobile Clean Vertical Stack */}
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 lg:gap-5 items-start">
          {/* LEFT COLUMN: Media Showcase + Carousel Strip */}
          <div className="lg:col-span-7 space-y-3 min-w-0">
            {effectiveMediaType === 'video' && (
              <div className="w-full flex justify-center">
                {!videoDimensions && displayThumbnail && media.platform !== 'youtube' && (
                  <img
                    src={displayThumbnail}
                    alt=""
                    aria-hidden="true"
                    referrerPolicy="no-referrer"
                    onLoad={(e) => {
                      const img = e.currentTarget;
                      if (img.naturalWidth > 0 && img.naturalHeight > 0) {
                        setThumbHintDimensions({ w: img.naturalWidth, h: img.naturalHeight });
                      }
                    }}
                    className="hidden"
                  />
                )}
                <div
                  style={{
                    aspectRatio: `${safeW} / ${safeH}`,
                    width:
                      videoRatio >= 1.25
                        ? '100%'
                        : `min(100%, ${Math.round(540 * videoRatio)}px, calc(100vh * ${(0.64 * videoRatio).toFixed(4)}))`,
                    maxHeight: '64vh'
                  }}
                  className="relative rounded-xl overflow-hidden bg-slate-950 border border-slate-200 dark:border-slate-800 transition-[width] duration-200"
                >
                  {activeVideoUrl && !videoError ? (
                    <>
                      <video
                        ref={videoElRef}
                        key={`${videoStreamMode}_${activeVideoUrl}_${videoRetryCount}`}
                        src={
                          videoStreamMode === 'proxy' && videoRetryCount > 0
                            ? `${activeVideoUrl}${activeVideoUrl.includes('?') ? '&' : '?'}cb=${videoRetryCount}`
                            : activeVideoUrl
                        }
                        poster={displayThumbnail || undefined}
                        controls
                        playsInline
                        preload="auto"
                        onLoadStart={handleVideoLoadStart}
                        onWaiting={handleVideoWaiting}
                        onLoadedMetadata={handleVideoMetadataLoaded}
                        onLoadedData={handleVideoReady}
                        onCanPlay={handleVideoReady}
                        onCanPlayThrough={handleVideoReady}
                        onPlaying={handleVideoReady}
                        onSeeked={handleVideoReady}
                        onProgress={handleVideoProgressOrSuspend}
                        onSuspend={handleVideoProgressOrSuspend}
                        onPause={handleVideoProgressOrSuspend}
                        onTimeUpdate={(e) => {
                          const v = e.currentTarget;
                          if (v.currentTime > 0 && !isNaN(v.currentTime)) {
                            savedPlaybackTimeRef.current = v.currentTime;
                            if (isVideoBuffering) handleVideoReady();
                          }
                        }}
                        onError={() => advanceVideoStreamFallback('error')}
                        className="w-full h-full object-contain bg-black"
                      />
                      {isVideoBuffering && (
                        <div className="absolute top-2.5 left-2.5 z-10 flex items-center gap-1.5">
                          <div className="pointer-events-none inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-slate-950/80 border border-slate-700 text-white text-[11px] font-medium">
                            <Loader2 className="w-3.5 h-3.5 animate-spin text-blue-400" />
                            <span>Memuat pratinjau...</span>
                          </div>
                          {showFastSwitchHint && videoStreamMode !== 'proxy' && proxyFallbackVideoUrl && (
                            <button
                              type="button"
                              onClick={() => advanceVideoStreamFallback('manual')}
                              className="px-2.5 py-1 rounded-lg bg-blue-600/90 hover:bg-blue-600 text-white text-[11px] font-medium cursor-pointer transition-colors"
                            >
                              Jalur Cepat
                            </button>
                          )}
                        </div>
                      )}
                    </>
                  ) : (
                    <div className="relative w-full h-full flex flex-col items-center justify-center bg-slate-900 text-slate-200">
                      {displayThumbnail && (
                        <img
                          src={displayThumbnail}
                          alt={displayTitle || 'Preview video'}
                          referrerPolicy="no-referrer"
                          className="absolute inset-0 w-full h-full object-cover opacity-50"
                        />
                      )}
                      <div className="absolute inset-0 bg-gradient-to-t from-black/85 via-black/40 to-black/25" />
                      <div className="relative z-10 flex flex-col items-center gap-2.5 p-5 text-center max-w-xs">
                        <div className="w-11 h-11 rounded-xl bg-white/15 border border-white/25 flex items-center justify-center">
                          <Film className="w-5 h-5 text-blue-300" />
                        </div>
                        <p className="text-xs sm:text-sm font-medium text-white leading-relaxed">
                          Pratinjau streaming tidak tersedia, media siap langsung diunduh
                        </p>
                        <button
                          type="button"
                          onClick={handleManualVideoRetry}
                          className="min-h-[36px] px-3.5 rounded-lg bg-white/15 hover:bg-white/25 border border-white/25 text-white text-xs font-semibold cursor-pointer transition-colors"
                        >
                          Coba Putar Lagi
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              </div>
            )}

            {effectiveMediaType === 'audio' && (
              <AudioPreviewCard
                audioUrl={activeAudioUrl}
                title={displayTitle}
                author={displayAuthor}
                genre={media.genre}
                thumbnail={displayThumbnail}
                fallbackDuration={media.duration}
                playTrigger={0}
                isPreviewClip={false}
                onPlayingStateChange={setIsPreviewPlaying}
                isNew={true}
              />
            )}

            {effectiveMediaType === 'photos' && (
              <div className="space-y-3">
                <div className="w-full flex justify-center">
                  <div
                    style={{
                      aspectRatio: `${safePW} / ${safePH}`,
                      width:
                        photoRatio >= 1.25
                          ? '100%'
                          : `min(100%, ${Math.round(540 * photoRatio)}px, calc(100vh * ${(0.64 * photoRatio).toFixed(4)}))`,
                      maxHeight: '64vh'
                    }}
                    className="relative rounded-xl overflow-hidden bg-slate-950 border border-slate-200 dark:border-slate-800 transition-[width] duration-200"
                  >
                    {activePhotos[photoIndex] ? (
                      <img
                        src={activePhotos[photoIndex]}
                        alt={`${displayTitle} (${photoIndex + 1})`}
                        decoding="async"
                        referrerPolicy="no-referrer"
                        onLoad={(e) => {
                          const img = e.currentTarget;
                          if (img.naturalWidth > 0 && img.naturalHeight > 0) {
                            setPhotoDimensions((prev) => ({
                              ...prev,
                              [photoIndex]: { w: img.naturalWidth, h: img.naturalHeight }
                            }));
                          }
                        }}
                        className="w-full h-full object-contain"
                      />
                    ) : (
                      <div className="w-full h-full flex items-center justify-center text-slate-400">
                        <ImageIcon className="w-10 h-10" />
                      </div>
                    )}

                    {activePhotos.length > 1 && (
                      <>
                        <button
                          type="button"
                          onClick={() => setPhotoIndex((p) => (p > 0 ? p - 1 : activePhotos.length - 1))}
                          className="absolute left-2.5 top-1/2 -translate-y-1/2 w-10 h-10 rounded-lg bg-black/70 hover:bg-black/90 text-white flex items-center justify-center border border-white/15 cursor-pointer transition-colors active:scale-95"
                          aria-label="Foto sebelumnya"
                        >
                          <ChevronLeft className="w-5 h-5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => setPhotoIndex((p) => (p < activePhotos.length - 1 ? p + 1 : 0))}
                          className="absolute right-2.5 top-1/2 -translate-y-1/2 w-10 h-10 rounded-lg bg-black/70 hover:bg-black/90 text-white flex items-center justify-center border border-white/15 cursor-pointer transition-colors active:scale-95"
                          aria-label="Foto berikutnya"
                        >
                          <ChevronRight className="w-5 h-5" />
                        </button>
                        <div className="absolute bottom-2.5 right-2.5 px-2 py-0.5 rounded-md bg-black/75 text-white text-[11px] font-mono tabular-nums font-semibold">
                          {photoIndex + 1} / {activePhotos.length}
                        </div>
                      </>
                    )}
                  </div>
                </div>

                {activePhotos.length > 1 && (
                  <>
                    <div className="flex items-center gap-2 overflow-x-auto pb-0.5">
                      {activePhotos.map((imgUrl, idx) => {
                        const active = idx === photoIndex;
                        return (
                          <button
                            key={idx}
                            type="button"
                            onClick={() => setPhotoIndex(idx)}
                            className={`relative w-12 h-12 sm:w-14 sm:h-14 rounded-lg overflow-hidden shrink-0 cursor-pointer transition-opacity ${
                              active
                                ? 'ring-2 ring-blue-500 opacity-100'
                                : 'opacity-65 hover:opacity-95 ring-1 ring-slate-300 dark:ring-slate-700'
                            }`}
                            aria-label={`Pilih foto ${idx + 1}`}
                          >
                            <img
                              src={imgUrl}
                              alt={`Slide ${idx + 1}`}
                              loading="lazy"
                              decoding="async"
                              referrerPolicy="no-referrer"
                              className="w-full h-full object-cover"
                            />
                            <span className="absolute bottom-0.5 left-0.5 px-1 py-0.5 rounded bg-black/75 text-white text-[9px] font-mono tabular-nums font-bold leading-none">
                              {idx + 1}
                            </span>
                          </button>
                        );
                      })}
                    </div>

                    {(() => {
                      const currentPhotoUrl = activePhotos[photoIndex];
                      const singleStatus = photoDownloadStatuses[photoIndex];
                      return (
                        <div className="flex items-center justify-between gap-3 px-3.5 py-2.5 rounded-xl bg-white dark:bg-[#151e2e] border border-slate-200 dark:border-slate-800">
                          <div className="min-w-0">
                            <p className="text-xs sm:text-sm font-semibold text-slate-900 dark:text-slate-100 truncate">
                              Foto #{photoIndex + 1} dari {activePhotos.length}
                            </p>
                            <p className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
                              Simpan satu gambar ini saja
                            </p>
                          </div>

                          <button
                            type="button"
                            onClick={() => {
                              if (currentPhotoUrl && singleStatus !== 'downloading') {
                                onDownloadSinglePhoto?.(currentPhotoUrl, photoIndex);
                              }
                            }}
                            disabled={!currentPhotoUrl || singleStatus === 'downloading'}
                            aria-label={`Unduh Foto #${photoIndex + 1}`}
                            className={`min-h-[40px] px-3.5 rounded-lg font-semibold text-xs flex items-center justify-center gap-1.5 shrink-0 transition-colors cursor-pointer active:scale-[0.98] disabled:opacity-60 ${
                              singleStatus === 'done'
                                ? 'bg-teal-700 hover:bg-teal-600 text-white'
                                : singleStatus === 'error'
                                  ? 'bg-rose-600 hover:bg-rose-500 text-white'
                                  : 'bg-emerald-600 hover:bg-emerald-700 text-white'
                            }`}
                          >
                            {singleStatus === 'downloading' ? (
                              <>
                                <Loader2 className="w-3.5 h-3.5 animate-spin" />
                                <span>Mengunduh...</span>
                              </>
                            ) : singleStatus === 'done' ? (
                              <>
                                <Check className="w-3.5 h-3.5 stroke-[2.5]" />
                                <span>Terunduh</span>
                              </>
                            ) : singleStatus === 'error' ? (
                              <>
                                <AlertCircle className="w-3.5 h-3.5" />
                                <span>Coba Lagi</span>
                              </>
                            ) : (
                              <>
                                <Download className="w-3.5 h-3.5 stroke-[2.2]" />
                                <span>Unduh #{photoIndex + 1}</span>
                              </>
                            )}
                          </button>
                        </div>
                      );
                    })()}
                  </>
                )}

                {media.formats.some((f) => f.type === 'video') && onOpenVideoFormatModal && (
                  <div className="flex items-center justify-between gap-3 px-3.5 py-2.5 rounded-xl bg-white dark:bg-[#151e2e] border border-slate-200 dark:border-slate-800">
                    <span className="text-xs text-slate-600 dark:text-slate-300">
                      Postingan ini juga memuat video slide
                    </span>
                    <button
                      type="button"
                      onClick={onOpenVideoFormatModal}
                      className="min-h-[36px] px-3 rounded-lg bg-blue-50 hover:bg-blue-100 dark:bg-blue-950/50 dark:hover:bg-blue-900/60 border border-blue-200 dark:border-blue-900/60 text-blue-700 dark:text-blue-300 text-xs font-semibold flex items-center gap-1.5 cursor-pointer transition-colors shrink-0"
                    >
                      <Film className="w-3.5 h-3.5" />
                      <span>Pilih Video</span>
                    </button>
                  </div>
                )}
              </div>
            )}
          </div>

          {/* RIGHT COLUMN: Info + Stats Card & Resolution/Format Download Picker */}
          <div className="lg:col-span-5 space-y-4 min-w-0">
            {/* Grouped Info & Metric Card */}
            <div className="bg-white dark:bg-[#151e2e] border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden divide-y divide-slate-100 dark:divide-slate-800/80">
              <div className="p-3.5 sm:p-4 space-y-2">
                <p className="text-[11px] font-semibold text-blue-600 dark:text-blue-400 tabular-nums">
                  {platformLabel} · {effectiveMediaType === 'photos' ? 'Foto' : effectiveMediaType === 'audio' ? 'Audio' : 'Video'}
                  {displayDuration && displayDuration !== '00:00' ? ` · ${displayDuration}` : ''}
                </p>

                <h1 className="text-[15px] sm:text-base font-bold text-slate-900 dark:text-slate-100 leading-snug line-clamp-3">
                  {displayTitle || 'Media DownloaderZero'}
                </h1>

                <div className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-xs text-slate-500 dark:text-slate-400">
                  <span className="inline-flex items-center gap-1.5 min-w-0">
                    <User className="w-3.5 h-3.5 shrink-0 text-slate-400 dark:text-slate-500" />
                    <span className="font-medium text-slate-700 dark:text-slate-200 truncate">
                      {displayAuthor || 'Creator'}
                    </span>
                  </span>
                  {media.album && (
                    <>
                      <span aria-hidden="true">·</span>
                      <span className="truncate">{media.album}</span>
                    </>
                  )}
                </div>
              </div>

              {/* Compact 3-Column Metric Strip */}
              <div className="grid grid-cols-3 divide-x divide-slate-100 dark:divide-slate-800/80">
                <div className="py-2.5 px-2 flex flex-col items-center text-center gap-0.5">
                  <span className="inline-flex items-center gap-1 text-[11px] font-medium text-slate-500 dark:text-slate-400">
                    <Eye className="w-3 h-3 text-blue-600 dark:text-blue-400" />
                    <span>Views</span>
                  </span>
                  <span className="text-[13px] sm:text-sm font-bold tabular-nums text-slate-900 dark:text-slate-100">
                    {formatCount(media.views)}
                  </span>
                </div>

                <div className="py-2.5 px-2 flex flex-col items-center text-center gap-0.5">
                  <span className="inline-flex items-center gap-1 text-[11px] font-medium text-slate-500 dark:text-slate-400">
                    <Heart className="w-3 h-3 text-rose-500 dark:text-rose-400" />
                    <span>Like</span>
                  </span>
                  <span className="text-[13px] sm:text-sm font-bold tabular-nums text-slate-900 dark:text-slate-100">
                    {formatCount(media.likes)}
                  </span>
                </div>

                <div className="py-2.5 px-2 flex flex-col items-center text-center gap-0.5">
                  <span className="inline-flex items-center gap-1 text-[11px] font-medium text-slate-500 dark:text-slate-400">
                    <MessageCircle className="w-3 h-3 text-amber-500 dark:text-amber-400" />
                    <span>Komen</span>
                  </span>
                  <span className="text-[13px] sm:text-sm font-bold tabular-nums text-slate-900 dark:text-slate-100">
                    {formatCount(media.comments)}
                  </span>
                </div>
              </div>
            </div>

            {/* Inline URL composer below stats (appears only after user taps Download) */}
            {showNextUrlComposer && onAnalyzeNextUrl && (
              <NextUrlComposerCard
                onSubmitUrl={onAnalyzeNextUrl}
                isAnalyzing={isAnalyzingNextUrl}
                noticeText={directDownloadNotice}
                noticeState={directDownloadState}
                downloadHref={chromeDownloadHref}
                downloadFilename={chromeDownloadFilename}
                downloadReferrerPolicy={chromeDownloadReferrerPolicy}
              />
            )}

            {/* Error Notice */}
            {errorMessage && (
              <div className="px-3.5 py-3 rounded-xl bg-red-50 dark:bg-red-950/50 border border-red-200 dark:border-red-900/60 text-red-700 dark:text-red-200 text-xs flex items-start gap-2">
                <AlertCircle className="w-4 h-4 text-red-500 dark:text-red-400 shrink-0 mt-0.5" />
                <span className="leading-relaxed">{errorMessage}</span>
              </div>
            )}

            {/* Resolution & Format Download Picker */}
            <section aria-label="Pilih Resolusi atau Format Unduhan" className="space-y-2">
              <div className="flex items-baseline justify-between gap-2 px-0.5">
                <div className="flex items-baseline gap-1.5 min-w-0">
                  <h2 className="text-xs font-semibold text-slate-900 dark:text-slate-100 tracking-wide whitespace-nowrap">
                    {effectiveMediaType === 'photos' && activePhotos.length > 1
                      ? 'Pilih Format Unduhan'
                      : 'Pilih Resolusi & Format'}
                  </h2>
                  <span className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
                    {effectiveMediaType === 'photos' && activePhotos.length > 1
                      ? `· ${activePhotos.length} foto`
                      : '· Ketuk untuk mengunduh'}
                  </span>
                </div>
              </div>

              <div className="bg-white dark:bg-[#151e2e] border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden divide-y divide-slate-100 dark:divide-slate-800/80">
                {effectiveMediaType === 'photos' && activePhotos.length > 1 ? (
                  <>
                    {activePhotos[photoIndex] && (
                      <button
                        type="button"
                        onClick={() => {
                          setLocalDownloadTriggered(true);
                          onDownloadSinglePhoto?.(activePhotos[photoIndex], photoIndex);
                        }}
                        className="w-full min-h-[54px] px-3.5 py-2.5 flex items-center justify-between gap-3 hover:bg-slate-50 dark:hover:bg-slate-800/50 active:bg-slate-100 dark:active:bg-slate-800/70 transition-colors cursor-pointer text-left group focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-blue-500"
                      >
                        <div className="flex items-center gap-3 min-w-0">
                          <span className="w-9 h-9 rounded-lg bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 flex items-center justify-center shrink-0">
                            <ImageIcon className="w-4 h-4" />
                          </span>
                          <div className="min-w-0">
                            <span className="text-sm font-semibold text-slate-900 dark:text-slate-100 block truncate">
                              Foto #{photoIndex + 1} (Ultra HD)
                            </span>
                            <span className="text-[11px] text-slate-500 dark:text-slate-400 block truncate">
                              Simpan foto ini saja ke perangkat
                            </span>
                          </div>
                        </div>
                        <span className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-blue-600 group-hover:bg-blue-700 text-white text-xs font-semibold whitespace-nowrap shrink-0 transition-colors">
                          <Download className="w-3.5 h-3.5 stroke-[2.2]" />
                          <span>Unduh</span>
                        </span>
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => (onDownloadAllPhotosZip ? onDownloadAllPhotosZip() : onClickDownload())}
                      className="w-full min-h-[54px] px-3.5 py-2.5 flex items-center justify-between gap-3 hover:bg-slate-50 dark:hover:bg-slate-800/50 active:bg-slate-100 dark:active:bg-slate-800/70 transition-colors cursor-pointer text-left group focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-blue-500"
                    >
                      <div className="flex items-center gap-3 min-w-0">
                        <span className="w-9 h-9 rounded-lg bg-blue-50 dark:bg-blue-950/50 text-blue-600 dark:text-blue-400 flex items-center justify-center shrink-0">
                          <FileArchive className="w-4 h-4" />
                        </span>
                        <div className="min-w-0">
                          <span className="text-sm font-semibold text-slate-900 dark:text-slate-100 block truncate">
                            Semua Foto ({activePhotos.length} · ZIP)
                          </span>
                          <span className="text-[11px] text-slate-500 dark:text-slate-400 block truncate">
                            Kemasan arsip ZIP resolusi Ultra HD
                          </span>
                        </div>
                      </div>
                      <span className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-blue-600 group-hover:bg-blue-700 text-white text-xs font-semibold whitespace-nowrap shrink-0 transition-colors">
                        <FileArchive className="w-3.5 h-3.5" />
                        <span>Unduh ZIP</span>
                      </span>
                    </button>
                  </>
                ) : (
                  generalOptions.map((opt) => {
                    const IconComp = opt.kind === 'audio' ? Music : opt.kind === 'photos' ? ImageIcon : Film;
                    const optResolveId = opt.format.id || opt.format.resolution || opt.key;
                    const isResolvingThis = Boolean(
                      resolvingFormatKey &&
                      (resolvingFormatKey === optResolveId || resolvingFormatKey === opt.format.resolution || resolvingFormatKey === opt.key)
                    );
                    return (
                      <button
                        key={opt.key}
                        type="button"
                        disabled={Boolean(resolvingFormatKey)}
                        onClick={() => {
                          setLocalDownloadTriggered(true);
                          onSelectNewUiFormat?.(opt.format);
                        }}
                        className="w-full min-h-[54px] px-3.5 py-2.5 flex items-center justify-between gap-3 hover:bg-slate-50 dark:hover:bg-slate-800/50 active:bg-slate-100 dark:active:bg-slate-800/70 transition-colors cursor-pointer text-left group focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-blue-500 disabled:opacity-65 disabled:cursor-wait"
                      >
                        <div className="flex items-center gap-3 min-w-0">
                          <span className={`w-9 h-9 rounded-lg flex items-center justify-center shrink-0 ${
                            opt.kind === 'audio'
                              ? 'bg-emerald-50 dark:bg-emerald-950/45 text-emerald-600 dark:text-emerald-400'
                              : opt.key === 'original'
                                ? 'bg-blue-50 dark:bg-blue-950/50 text-blue-600 dark:text-blue-400'
                                : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300'
                          }`}>
                            <IconComp className="w-4 h-4" />
                          </span>
                          <div className="min-w-0">
                            <span className="text-sm font-semibold text-slate-900 dark:text-slate-100 block truncate">
                              {opt.label}
                            </span>
                            <span className="text-[11px] text-slate-500 dark:text-slate-400 block truncate tabular-nums">
                              {isResolvingThis ? 'Menyiapkan tautan unduhan...' : opt.subtitle}
                            </span>
                          </div>
                        </div>

                        <span className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold shrink-0 whitespace-nowrap transition-colors ${
                          opt.kind === 'audio'
                            ? 'bg-emerald-600 group-hover:bg-emerald-700 text-white'
                            : 'bg-blue-600 group-hover:bg-blue-700 text-white'
                        }`}>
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
                  })
                )}
              </div>
            </section>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="w-full space-y-5 sm:space-y-6 dz-animate-enter">
      {/* ZONE 1: Minimal Floating Top Bar (Back Button + Clean Unboxed Metadata) */}
      <div className="flex items-center justify-between gap-3">
        <button
          type="button"
          onClick={onBackToHome}
          className={`min-h-[44px] inline-flex items-center gap-2 pr-3 rounded-full text-slate-700 dark:text-slate-200 active:scale-[0.98] transition-colors duration-150 cursor-pointer group ${
            isNew ? 'hover:text-blue-600 dark:hover:text-blue-400' : 'hover:text-sky-600 dark:hover:text-cyan-400'
          }`}
          aria-label="Kembali ke Beranda"
        >
          <span className={`w-9 h-9 rounded-full border flex items-center justify-center shadow-xs transition-colors ${
            isNew
              ? 'bg-white dark:bg-[#1f2937] border-slate-200 dark:border-slate-700 group-hover:border-blue-500'
              : 'bg-white dark:bg-[#0a1838] border-slate-200 dark:border-blue-500/25 group-hover:border-sky-400 dark:group-hover:border-cyan-400/60'
          }`}>
            <ArrowLeft className="w-4 h-4" />
          </span>
          <span className="text-sm font-bold whitespace-nowrap">Kembali</span>
        </button>

        <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-500 dark:text-slate-400 tabular-nums truncate">
          <span className={`font-bold ${isNew ? 'text-blue-600 dark:text-blue-400' : 'text-sky-600 dark:text-cyan-400'}`}>{platformLabel}</span>
          <span aria-hidden="true">·</span>
          <span className="truncate">{topBarFormatLabel}</span>
          {displayDuration && displayDuration !== '00:00' && (
            <>
              <span aria-hidden="true">·</span>
              <span>{displayDuration}</span>
            </>
          )}
        </div>
      </div>

      {/* ZONE 2: Standalone Hero Media Showcase (Edge-to-Edge Cinema Frame, NOT inside an info box) */}
      {effectiveMediaType === 'video' && (() => {
        const defaultVideoDims =
          media.platform === 'youtube'
            ? (/shorts\//i.test(media.url || '') ? { w: 9, h: 16 } : { w: 16, h: 9 })
            : media.platform === 'tiktok'
              ? { w: 9, h: 16 }
              : { w: 16, h: 9 };
        const activeVideoDims = videoDimensions || thumbHintDimensions || defaultVideoDims;
        const safeW = Math.max(1, activeVideoDims.w);
        const safeH = Math.max(1, activeVideoDims.h);
        const ratio = safeW / safeH;
        const newVideoFrameStyle: React.CSSProperties | undefined = isNew
          ? {
              aspectRatio: `${safeW} / ${safeH}`,
              width:
                ratio >= 1.35
                  ? `min(100%, calc(100vh * ${(0.72 * ratio).toFixed(4)}))`
                  : `min(100%, ${Math.round(580 * ratio)}px, calc(100vh * ${(0.72 * ratio).toFixed(4)}))`,
              maxHeight: '72vh'
            }
          : undefined;

        return (
          <div className={isNew ? 'w-full flex justify-center' : 'w-full'}>
            {isNew && !videoDimensions && displayThumbnail && media.platform !== 'youtube' && (
              <img
                src={displayThumbnail}
                alt=""
                aria-hidden="true"
                referrerPolicy="no-referrer"
                onLoad={(e) => {
                  const img = e.currentTarget;
                  if (img.naturalWidth > 0 && img.naturalHeight > 0) {
                    setThumbHintDimensions({ w: img.naturalWidth, h: img.naturalHeight });
                  }
                }}
                className="hidden"
              />
            )}
            <div
              style={newVideoFrameStyle}
              className={
                isNew
                  ? 'relative rounded-2xl overflow-hidden bg-slate-950 ring-1 ring-slate-900/10 dark:ring-white/10 shadow-xl transition-[width] duration-200'
                  : 'relative w-full aspect-video max-h-[440px] rounded-2xl overflow-hidden bg-slate-950 ring-1 ring-slate-900/10 dark:ring-white/10 shadow-xl'
              }
            >
              {activeVideoUrl && !videoError ? (
                <>
                  <video
                    ref={videoElRef}
                    key={`${videoStreamMode}_${activeVideoUrl}_${videoRetryCount}`}
                    src={
                      videoStreamMode === 'proxy' && videoRetryCount > 0
                        ? `${activeVideoUrl}${activeVideoUrl.includes('?') ? '&' : '?'}cb=${videoRetryCount}`
                        : activeVideoUrl
                    }
                    poster={displayThumbnail || undefined}
                    controls
                    playsInline
                    preload="auto"
                    onLoadStart={handleVideoLoadStart}
                    onWaiting={handleVideoWaiting}
                    onLoadedMetadata={handleVideoMetadataLoaded}
                    onLoadedData={handleVideoReady}
                    onCanPlay={handleVideoReady}
                    onCanPlayThrough={handleVideoReady}
                    onPlaying={handleVideoReady}
                    onSeeked={handleVideoReady}
                    onProgress={handleVideoProgressOrSuspend}
                    onSuspend={handleVideoProgressOrSuspend}
                    onPause={handleVideoProgressOrSuspend}
                    onTimeUpdate={(e) => {
                      const v = e.currentTarget;
                      if (v.currentTime > 0 && !isNaN(v.currentTime)) {
                        savedPlaybackTimeRef.current = v.currentTime;
                        if (isVideoBuffering) handleVideoReady();
                      }
                    }}
                    onError={() => advanceVideoStreamFallback('error')}
                    className="w-full h-full object-contain bg-black"
                  />
                  {isVideoBuffering && (
                    <div className="absolute top-3 left-3 z-10 flex items-center gap-1.5">
                      <div className={`pointer-events-none inline-flex items-center gap-2 px-3 py-1.5 rounded-full bg-slate-950/80 border text-white text-[11px] font-semibold shadow-lg ${
                        isNew ? 'border-slate-700' : 'border-cyan-400/35'
                      }`}>
                        <Loader2 className={`w-3.5 h-3.5 animate-spin ${isNew ? 'text-blue-400' : 'text-cyan-400'}`} />
                        <span>Memuat stream video...</span>
                      </div>
                      {showFastSwitchHint && videoStreamMode !== 'proxy' && proxyFallbackVideoUrl && (
                        <button
                          type="button"
                          onClick={() => advanceVideoStreamFallback('manual')}
                          className="px-2.5 py-1.5 rounded-full bg-blue-600/90 hover:bg-blue-600 text-white text-[11px] font-semibold cursor-pointer transition-colors"
                        >
                          Jalur Cepat
                        </button>
                      )}
                    </div>
                  )}
                </>
              ) : (
                <div className="relative w-full h-full flex flex-col items-center justify-center bg-slate-900 text-slate-200">
                  {displayThumbnail && (
                    <img
                      src={displayThumbnail}
                      alt={displayTitle || 'Preview video'}
                      referrerPolicy="no-referrer"
                      className="absolute inset-0 w-full h-full object-cover opacity-55"
                    />
                  )}
                  <div className="absolute inset-0 bg-gradient-to-t from-black/85 via-black/35 to-black/20" />
                  <div className="relative z-10 flex flex-col items-center gap-2.5 p-5 text-center max-w-xs">
                    <div className="w-12 h-12 rounded-full bg-white/15 border border-white/25 flex items-center justify-center">
                      <Film className={`w-6 h-6 ${isNew ? 'text-blue-300' : 'text-cyan-300'}`} />
                    </div>
                    <p className="text-xs sm:text-sm font-semibold text-white leading-relaxed">
                      Pratinjau streaming tidak tersedia, media siap langsung diunduh
                    </p>
                    <button
                      type="button"
                      onClick={handleManualVideoRetry}
                      className="min-h-[36px] px-3.5 rounded-full bg-white/15 hover:bg-white/25 border border-white/25 text-white text-xs font-semibold cursor-pointer transition-colors"
                    >
                      Coba Putar Lagi
                    </button>
                  </div>
                </div>
              )}
            </div>
          </div>
        );
      })()}

      {effectiveMediaType === 'audio' && (
        <AudioPreviewCard
          audioUrl={activeAudioUrl}
          title={displayTitle}
          author={displayAuthor}
          genre={media.genre}
          thumbnail={displayThumbnail}
          fallbackDuration={activeSpotifyTrack?.previewUrl ? 30 : (activeSpotifyTrack?.duration || media.duration)}
          playTrigger={isSpotify && spotifyTracks.length > 1 ? spotifyPlayTrigger : 0}
          isPreviewClip={isSpotify && Boolean(activeSpotifyTrack?.previewUrl || media.previewUrl)}
          onPlayingStateChange={setIsPreviewPlaying}
          isNew={isNew}
        />
      )}

      {effectiveMediaType === 'photos' && (() => {
        const activePhotoDims = photoDimensions[photoIndex] || { w: 1, h: 1 };
        const safePW = Math.max(1, activePhotoDims.w);
        const safePH = Math.max(1, activePhotoDims.h);
        const photoRatio = safePW / safePH;
        const newPhotoFrameStyle: React.CSSProperties | undefined = isNew
          ? {
              aspectRatio: `${safePW} / ${safePH}`,
              width:
                photoRatio >= 1.35
                  ? `min(100%, calc(100vh * ${(0.72 * photoRatio).toFixed(4)}))`
                  : `min(100%, ${Math.round(580 * photoRatio)}px, calc(100vh * ${(0.72 * photoRatio).toFixed(4)}))`,
              maxHeight: '72vh'
            }
          : undefined;

        return (
          <div className="space-y-3">
            <div className={isNew ? 'w-full flex justify-center' : 'w-full'}>
              <div
                style={newPhotoFrameStyle}
                className={
                  isNew
                    ? 'relative rounded-2xl overflow-hidden bg-slate-950 ring-1 ring-slate-900/10 dark:ring-white/10 shadow-xl transition-[width] duration-200'
                    : 'relative w-full aspect-square sm:aspect-[16/10] max-h-[420px] mx-auto rounded-2xl sm:rounded-3xl overflow-hidden bg-slate-950 ring-1 ring-slate-900/10 dark:ring-white/10 shadow-2xl shadow-slate-900/20 dark:shadow-black/80'
                }
              >
                {activePhotos[photoIndex] ? (
                  <img
                    src={activePhotos[photoIndex]}
                    alt={`${displayTitle} (${photoIndex + 1})`}
                    decoding="async"
                    referrerPolicy="no-referrer"
                    onLoad={(e) => {
                      const img = e.currentTarget;
                      if (img.naturalWidth > 0 && img.naturalHeight > 0) {
                        setPhotoDimensions((prev) => ({
                          ...prev,
                          [photoIndex]: { w: img.naturalWidth, h: img.naturalHeight }
                        }));
                      }
                    }}
                    className="w-full h-full object-contain"
                  />
                ) : (
                  <div className="w-full h-full flex items-center justify-center text-slate-400">
                    <ImageIcon className="w-12 h-12" />
                  </div>
                )}

                {activePhotos.length > 1 && (
                  <>
                    <button
                      type="button"
                      onClick={() => setPhotoIndex((p) => (p > 0 ? p - 1 : activePhotos.length - 1))}
                      className="absolute left-3 top-1/2 -translate-y-1/2 w-11 h-11 rounded-full bg-black/75 hover:bg-black/90 text-white flex items-center justify-center border border-white/20 cursor-pointer transition-transform duration-150 active:scale-95"
                      aria-label="Foto sebelumnya"
                    >
                      <ChevronLeft className="w-5 h-5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => setPhotoIndex((p) => (p < activePhotos.length - 1 ? p + 1 : 0))}
                      className="absolute right-3 top-1/2 -translate-y-1/2 w-11 h-11 rounded-full bg-black/75 hover:bg-black/90 text-white flex items-center justify-center border border-white/20 cursor-pointer transition-transform duration-150 active:scale-95"
                      aria-label="Foto berikutnya"
                    >
                      <ChevronRight className="w-5 h-5" />
                    </button>
                    <div className="absolute bottom-3 right-3 px-2.5 py-1 rounded-lg bg-black/80 text-white text-xs font-mono tabular-nums font-bold">
                      {photoIndex + 1} / {activePhotos.length}
                    </div>
                  </>
                )}
              </div>
            </div>

          {/* Direct Thumbnail Strip & Single-Photo Serial Download for Multi-Photo Slides ONLY */}
          {activePhotos.length > 1 && (
            <>
              <div className="flex items-center gap-2 overflow-x-auto pb-1">
                {activePhotos.map((imgUrl, idx) => {
                  const active = idx === photoIndex;
                  return (
                    <button
                      key={idx}
                      type="button"
                      onClick={() => setPhotoIndex(idx)}
                      className={`relative w-14 h-14 rounded-xl overflow-hidden shrink-0 cursor-pointer transition-opacity duration-150 ${
                        active
                          ? `${isNew ? 'ring-2 ring-blue-500' : 'ring-2 ring-sky-500 dark:ring-cyan-400'} opacity-100 scale-[1.03]`
                          : 'opacity-65 hover:opacity-95 ring-1 ring-slate-300 dark:ring-slate-700'
                      }`}
                      aria-label={`Pilih foto ${idx + 1}`}
                    >
                      <img
                        src={imgUrl}
                        alt={`Slide ${idx + 1}`}
                        loading="lazy"
                        decoding="async"
                        referrerPolicy="no-referrer"
                        className="w-full h-full object-cover"
                      />
                      <span className="absolute bottom-1 left-1 px-1 py-0.5 rounded bg-black/80 text-white text-[10px] font-mono tabular-nums font-bold leading-none">
                        {idx + 1}
                      </span>
                    </button>
                  );
                })}
              </div>

              {(() => {
                const currentPhotoUrl = activePhotos[photoIndex];
                const singleStatus = photoDownloadStatuses[photoIndex];
                return (
                  <div className={`flex items-center justify-between gap-3 px-3.5 py-2.5 rounded-2xl border shadow-sm ${
                    isNew
                      ? 'bg-white dark:bg-[#1f2937] border-slate-200 dark:border-slate-700'
                      : 'bg-white/95 dark:bg-[#091635]/95 border-slate-200 dark:border-blue-500/20'
                  }`}>
                    <div className="min-w-0">
                      <p className="text-xs sm:text-sm font-bold text-slate-900 dark:text-white truncate">
                        Foto #{photoIndex + 1} dari {activePhotos.length}
                      </p>
                      <p className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
                        Simpan 1 gambar ini saja
                      </p>
                    </div>

                    <button
                      type="button"
                      onClick={() => {
                        if (currentPhotoUrl && singleStatus !== 'downloading') {
                          onDownloadSinglePhoto?.(currentPhotoUrl, photoIndex);
                        }
                      }}
                      disabled={!currentPhotoUrl || singleStatus === 'downloading'}
                      aria-label={`Unduh Foto #${photoIndex + 1}`}
                      className={`min-h-[44px] px-4 rounded-xl font-bold text-xs sm:text-sm flex items-center justify-center gap-2 shrink-0 transition-colors duration-150 cursor-pointer active:scale-[0.98] disabled:opacity-60 ${
                        singleStatus === 'done'
                          ? 'bg-teal-700 hover:bg-teal-600 text-white'
                          : singleStatus === 'error'
                            ? 'bg-rose-600 hover:bg-rose-500 text-white'
                            : 'bg-emerald-600 hover:bg-emerald-500 text-white shadow-sm'
                      }`}
                    >
                      {singleStatus === 'downloading' ? (
                        <>
                          <Loader2 className="w-4 h-4 animate-spin" />
                          <span>Mengunduh #{photoIndex + 1}...</span>
                        </>
                      ) : singleStatus === 'done' ? (
                        <>
                          <Check className="w-4 h-4 stroke-[2.5]" />
                          <span>Foto #{photoIndex + 1} Terunduh</span>
                        </>
                      ) : singleStatus === 'error' ? (
                        <>
                          <AlertCircle className="w-4 h-4" />
                          <span>Coba Foto #{photoIndex + 1}</span>
                        </>
                      ) : (
                        <>
                          <Download className="w-4 h-4 stroke-[2.2]" />
                          <span>Unduh Foto #{photoIndex + 1}</span>
                        </>
                      )}
                    </button>
                  </div>
                );
              })()}
            </>
          )}

          {/* Optional Mixed Carousel Video Selector */}
          {media.formats.some((f) => f.type === 'video') && onOpenVideoFormatModal && (
            <div className={`flex flex-wrap items-center justify-end gap-2.5 px-3.5 py-2.5 rounded-2xl border shadow-sm ${
              isNew
                ? 'bg-white dark:bg-[#1f2937] border-slate-200 dark:border-slate-700'
                : 'bg-white/95 dark:bg-[#091635]/95 border-slate-200 dark:border-blue-500/20'
            }`}>
              <button
                type="button"
                onClick={onOpenVideoFormatModal}
                className={`px-3 py-1.5 rounded-xl border text-xs font-bold flex items-center gap-1.5 cursor-pointer transition-colors ${
                  isNew
                    ? 'bg-blue-50 hover:bg-blue-100 dark:bg-blue-900/30 dark:hover:bg-blue-900/50 border-blue-200 dark:border-blue-800 text-blue-700 dark:text-blue-300'
                    : 'bg-blue-600/10 hover:bg-blue-600/20 dark:bg-cyan-500/15 dark:hover:bg-cyan-500/25 border-blue-500/30 dark:border-cyan-400/30 text-blue-700 dark:text-cyan-300'
                }`}
              >
                <Film className="w-3.5 h-3.5" />
                <span>Pilih Video Slide</span>
              </button>
            </div>
          )}
          </div>
        );
      })()}

      {effectiveMediaType === 'file' && activeTeraboxFile && (
        <div className={`p-5 sm:p-6 rounded-2xl border flex items-center gap-4 ${
          isNew
            ? 'bg-white dark:bg-[#1f2937] border-slate-200 dark:border-slate-700 shadow-sm'
            : 'sm:rounded-3xl bg-white dark:bg-[#0a1838] border-slate-200 dark:border-blue-500/25 shadow-lg shadow-slate-900/5 dark:shadow-black/50'
        }`}>
          <div className={`w-16 h-16 rounded-2xl border flex items-center justify-center shrink-0 ${
            isNew
              ? 'bg-blue-50 dark:bg-blue-900/30 border-blue-200 dark:border-blue-800 text-blue-600 dark:text-blue-400'
              : 'bg-sky-100 dark:bg-blue-600/20 border-sky-200 dark:border-cyan-400/30 text-sky-600 dark:text-cyan-400'
          }`}>
            <FileArchive className="w-8 h-8" />
          </div>
          <div className="min-w-0 flex-1 space-y-1">
            <p className="text-base font-bold text-slate-900 dark:text-white truncate">
              {activeTeraboxFile.filename}
            </p>
            <p className="text-xs text-slate-500 dark:text-slate-400 uppercase font-mono">
              {activeTeraboxFile.extension} {activeTeraboxFile.size ? `· ${activeTeraboxFile.size}` : ''}
            </p>
          </div>
        </div>
      )}

      {/* ZONE 3: Open Editorial Title, Author & Unified Metric Strip (NOT boxed inside the player!) */}
      <div className="space-y-4 px-0.5">
        <div className="space-y-2">
          <h1 className="text-lg sm:text-2xl font-extrabold tracking-tight text-slate-900 dark:text-white leading-snug text-balance">
            {displayTitle || 'Media DownloaderZero'}
          </h1>

          <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs sm:text-sm font-medium text-slate-600 dark:text-slate-300">
            <span className="inline-flex items-center gap-1.5">
              <User className={`w-4 h-4 shrink-0 ${isNew ? 'text-blue-600 dark:text-blue-400' : 'text-sky-600 dark:text-cyan-400'}`} />
              <span className="font-semibold text-slate-800 dark:text-slate-100">
                {displayAuthor || 'Creator'}
              </span>
            </span>
            {media.album && (
              <>
                <span aria-hidden="true" className="text-slate-400">·</span>
                <span className="text-slate-500 dark:text-slate-400 truncate">{media.album}</span>
              </>
            )}
          </div>
        </div>

        {/* Sleek Unified Metric Strip with Hairline Dividers (excluded for Spotify & TeraBox) */}
        {!isSpotify && !isTerabox && (
          <div className={`grid grid-cols-3 divide-x rounded-2xl border shadow-sm ${
            isNew
              ? 'divide-slate-200 dark:divide-slate-700 bg-white dark:bg-[#1f2937] border-slate-200 dark:border-slate-700'
              : 'divide-slate-200 dark:divide-blue-800/60 bg-white/90 dark:bg-[#091635]/90 border-slate-200/90 dark:border-blue-500/20'
          }`}>
            <div className="py-3.5 px-3 flex flex-col items-center text-center gap-1">
              <span className="inline-flex items-center gap-1.5 text-[11px] font-semibold text-slate-500 dark:text-slate-400">
                <Eye className={`w-3.5 h-3.5 ${isNew ? 'text-blue-600 dark:text-blue-400' : 'text-sky-600 dark:text-cyan-400'}`} />
                <span>Views</span>
              </span>
              <span className="text-sm sm:text-base font-extrabold tabular-nums text-slate-900 dark:text-white">
                {formatCount(media.views)}
              </span>
            </div>

            <div className="py-3.5 px-3 flex flex-col items-center text-center gap-1">
              <span className="inline-flex items-center gap-1.5 text-[11px] font-semibold text-slate-500 dark:text-slate-400">
                <Heart className="w-3.5 h-3.5 text-rose-500 dark:text-rose-400" />
                <span>Like</span>
              </span>
              <span className="text-sm sm:text-base font-extrabold tabular-nums text-slate-900 dark:text-white">
                {formatCount(media.likes)}
              </span>
            </div>

            <div className="py-3.5 px-3 flex flex-col items-center text-center gap-1">
              <span className="inline-flex items-center gap-1.5 text-[11px] font-semibold text-slate-500 dark:text-slate-400">
                <MessageCircle className="w-3.5 h-3.5 text-amber-500 dark:text-amber-400" />
                <span>Komen</span>
              </span>
              <span className="text-sm sm:text-base font-extrabold tabular-nums text-slate-900 dark:text-white">
                {formatCount(media.comments)}
              </span>
            </div>
          </div>
        )}

        {/* Inline URL composer below stats / info (appears only after user taps Download) */}
        {showNextUrlComposer && onAnalyzeNextUrl && (
          <NextUrlComposerCard
            onSubmitUrl={onAnalyzeNextUrl}
            isAnalyzing={isAnalyzingNextUrl}
            noticeText={directDownloadNotice}
            noticeState={directDownloadState}
            downloadHref={chromeDownloadHref}
            downloadFilename={chromeDownloadFilename}
            downloadReferrerPolicy={chromeDownloadReferrerPolicy}
          />
        )}
      </div>

      {/* ZONE 4: Standalone File / Track Selector Section (TeraBox unlimited checkboxes + per-file download, Spotify 1 track) */}
      {isTerabox && teraboxFiles.length > 0 && (
        <section aria-label="Pilih File TeraBox" className="space-y-2.5">
          <div className="flex items-end justify-between gap-2 px-0.5">
            <div className="min-w-0">
              <h2 className="text-sm sm:text-base font-bold text-slate-900 dark:text-white">
                Daftar File TeraBox
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Centang file untuk unduhan pilihan atau ketuk ikon unduh per file
              </p>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              {teraboxFiles.length > 1 && onToggleAllTeraboxFiles && (
                <button
                  type="button"
                  onClick={onToggleAllTeraboxFiles}
                  className={`text-[11px] font-bold px-2.5 py-1 rounded-lg border transition-colors cursor-pointer ${
                    isNew
                      ? 'bg-white dark:bg-[#1f2937] border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800'
                      : 'bg-white/90 dark:bg-[#091635] border-slate-200 dark:border-blue-500/30 text-sky-700 dark:text-cyan-300 hover:bg-sky-50 dark:hover:bg-blue-900/40'
                  }`}
                >
                  {selectedTeraboxFileIds.length === teraboxFiles.length ? 'Hapus Pilihan' : 'Pilih Semua'}
                </button>
              )}
              <span className={`text-xs font-mono tabular-nums font-bold shrink-0 ${
                isNew ? 'text-blue-600 dark:text-blue-400' : 'text-sky-600 dark:text-cyan-400'
              }`}>
                {selectedTeraboxFileIds.length} / {teraboxFiles.length}
              </span>
            </div>
          </div>

          <div className={`rounded-2xl border divide-y overflow-hidden shadow-sm max-h-[420px] overflow-y-auto ${
            isNew
              ? 'bg-white dark:bg-[#1f2937] border-slate-200 dark:border-slate-700 divide-slate-100 dark:divide-slate-700'
              : 'bg-white/95 dark:bg-[#091635]/95 border-slate-200 dark:border-blue-500/25 divide-slate-100 dark:divide-blue-900/50'
          }`}>
            {teraboxFiles.map((file, idx) => {
              const isSelected = selectedTeraboxFileIds.includes(file.id);
              const isPreviewing = activeTeraboxFile?.id === file.id;
              const fileStatus = teraboxFileStatuses[file.id];
              const FileIcon =
                file.mediaType === 'video'
                  ? Film
                  : file.mediaType === 'audio'
                    ? Music
                    : file.mediaType === 'photos'
                      ? ImageIcon
                      : FileText;

              return (
                <div
                  key={file.id}
                  className={`w-full min-h-[64px] px-3 sm:px-4 py-2.5 flex items-center justify-between gap-2.5 transition-colors ${
                    isSelected
                      ? isNew ? 'bg-blue-50/80 dark:bg-blue-900/25' : 'bg-sky-50/90 dark:bg-blue-900/30'
                      : 'hover:bg-slate-50 dark:hover:bg-white/5'
                  }`}
                >
                  <button
                    type="button"
                    onClick={() => onToggleTeraboxFile(file.id)}
                    aria-pressed={isSelected}
                    aria-label={isSelected ? `Batal pilih ${file.filename}` : `Pilih ${file.filename}`}
                    className={`w-6 h-6 rounded-lg flex items-center justify-center border shrink-0 transition-colors cursor-pointer ${
                      isSelected
                        ? isNew
                          ? 'bg-blue-600 border-blue-600 text-white'
                          : 'bg-sky-600 dark:bg-cyan-400 border-sky-600 dark:border-cyan-400 text-white dark:text-slate-950'
                        : 'bg-white dark:bg-slate-900 border-slate-300 dark:border-slate-600 text-transparent hover:border-blue-400'
                    }`}
                  >
                    <Check className="w-3.5 h-3.5 stroke-[3]" />
                  </button>

                  <button
                    type="button"
                    onClick={() => {
                      setActiveTeraboxPreviewId(file.id);
                      setVideoError(false);
                    }}
                    className="flex-1 min-w-0 flex items-center gap-3 text-left cursor-pointer py-0.5"
                  >
                    <span className="text-[11px] font-mono tabular-nums font-bold text-slate-400 dark:text-slate-500 w-5 text-center shrink-0 hidden sm:inline">
                      {String(idx + 1).padStart(2, '0')}
                    </span>

                    <div className={`w-10 h-10 rounded-xl overflow-hidden border flex items-center justify-center shrink-0 ${
                      isNew
                        ? 'bg-slate-100 dark:bg-slate-800 border-slate-200 dark:border-slate-700'
                        : 'bg-slate-100 dark:bg-slate-900 border-slate-200 dark:border-blue-800/50'
                    }`}>
                      {file.thumbnail ? (
                        <img
                          src={file.thumbnail}
                          alt={file.filename}
                          loading="lazy"
                          decoding="async"
                          referrerPolicy="no-referrer"
                          className="w-full h-full object-cover"
                        />
                      ) : (
                        <FileIcon className={`w-5 h-5 ${isNew ? 'text-blue-600 dark:text-blue-400' : 'text-sky-600 dark:text-cyan-400'}`} />
                      )}
                    </div>

                    <div className="min-w-0 flex-1">
                      <p className="text-xs sm:text-sm font-bold text-slate-900 dark:text-white truncate">
                        {file.filename}
                      </p>
                      {file.folderPath && (
                        <p className="text-[10px] text-slate-500 dark:text-slate-400 mt-0.5 flex items-center gap-1 truncate">
                          <Folder className="w-3 h-3 shrink-0 opacity-75" />
                          <span className="truncate">{file.folderPath}</span>
                        </p>
                      )}
                      <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5 flex items-center gap-1.5 truncate">
                        <span className="uppercase font-mono">{file.extension}</span>
                        {file.size && (
                          <>
                            <span aria-hidden="true">·</span>
                            <span>{file.size}</span>
                          </>
                        )}
                        {isPreviewing && (
                          <>
                            <span aria-hidden="true">·</span>
                            <span className={`font-semibold ${isNew ? 'text-blue-600 dark:text-blue-400' : 'text-sky-600 dark:text-cyan-400'}`}>Sedang dipratinjau</span>
                          </>
                        )}
                      </p>
                    </div>
                  </button>

                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      if (fileStatus !== 'downloading') {
                        onDownloadSingleTeraboxFile?.(file);
                      }
                    }}
                    disabled={fileStatus === 'downloading'}
                    title={`Unduh ${file.filename}`}
                    aria-label={`Unduh ${file.filename}`}
                    className={`min-h-[42px] min-w-[42px] rounded-xl flex items-center justify-center border shrink-0 transition-colors cursor-pointer active:scale-95 ${
                      fileStatus === 'done'
                        ? 'bg-emerald-500/15 border-emerald-500/40 text-emerald-600 dark:text-emerald-400'
                        : fileStatus === 'error'
                          ? 'bg-red-500/10 border-red-400/40 text-red-600 dark:text-red-400'
                          : isNew
                            ? 'bg-slate-100 hover:bg-blue-600 hover:text-white dark:bg-slate-800 dark:hover:bg-blue-600 border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200'
                            : 'bg-slate-100 hover:bg-sky-600 hover:text-white dark:bg-slate-900/90 dark:hover:bg-cyan-500 dark:hover:text-slate-950 border-slate-200 dark:border-blue-500/25 text-slate-700 dark:text-slate-200'
                    }`}
                  >
                    {fileStatus === 'downloading' ? (
                      <Loader2 className="w-4 h-4 animate-spin text-blue-500" />
                    ) : fileStatus === 'done' ? (
                      <Check className="w-4 h-4 stroke-[2.5]" />
                    ) : fileStatus === 'error' ? (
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

      {isSpotify && spotifyTracks.length > 1 && (
        <section aria-label="Daftar Lagu Spotify" className="space-y-2.5">
          <div className="flex items-end justify-between gap-2 px-0.5">
            <div>
              <h2 className="text-sm sm:text-base font-bold text-slate-900 dark:text-white">
                Daftar Lagu Playlist
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Ketuk lagu untuk memutar pratinjau • Ketuk ikon unduh untuk 1 lagu
              </p>
            </div>
            <span className="text-xs font-mono tabular-nums font-bold text-emerald-600 dark:text-emerald-400 shrink-0">
              {spotifyTracks.length} Lagu
            </span>
          </div>

          <div className={`rounded-2xl border divide-y overflow-hidden shadow-sm max-h-[400px] overflow-y-auto ${
            isNew
              ? 'bg-white dark:bg-[#1f2937] border-slate-200 dark:border-slate-700 divide-slate-100 dark:divide-slate-700'
              : 'bg-white/95 dark:bg-[#091635]/95 border-slate-200 dark:border-blue-500/25 divide-slate-100 dark:divide-blue-900/50'
          }`}>
            {spotifyTracks.map((trk, idx) => {
              const isSelected = activeSpotifyTrack?.id === trk.id;
              const isTrackPlaying = isSelected && isPreviewPlaying;
              const trkStatus = spotifyTrackStatuses[trk.id];

              return (
                <div
                  key={trk.id || idx}
                  className={`w-full min-h-[64px] px-3 sm:px-4 py-2.5 flex items-center justify-between gap-2.5 transition-colors ${
                    isSelected
                      ? 'bg-emerald-50/90 dark:bg-emerald-950/35'
                      : 'hover:bg-slate-50 dark:hover:bg-white/5'
                  }`}
                >
                  <button
                    type="button"
                    onClick={() => onSelectSpotifyTrack(trk)}
                    className="flex-1 min-w-0 flex items-center gap-3 text-left cursor-pointer py-0.5"
                    aria-label={isTrackPlaying ? `Jeda pratinjau ${trk.title}` : `Putar pratinjau ${trk.title}`}
                  >
                    <span className="w-6 flex items-center justify-center shrink-0 text-xs font-mono tabular-nums font-bold text-slate-400 dark:text-slate-500">
                      {isSelected ? (
                        isTrackPlaying ? (
                          <Pause className="w-4 h-4 text-emerald-600 dark:text-emerald-400 fill-current" />
                        ) : (
                          <Play className="w-4 h-4 text-emerald-600 dark:text-emerald-400 fill-current" />
                        )
                      ) : (
                        String(idx + 1).padStart(2, '0')
                      )}
                    </span>

                    <div className="relative w-11 h-11 rounded-xl overflow-hidden shrink-0 border border-slate-200 dark:border-slate-700 bg-slate-100 dark:bg-slate-900 flex items-center justify-center">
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
                        <Music className="w-5 h-5 text-emerald-500" />
                      )}
                    </div>

                    <div className="min-w-0 flex-1">
                      <p className={`text-xs sm:text-sm font-bold truncate ${
                        isSelected ? 'text-emerald-700 dark:text-emerald-300' : 'text-slate-900 dark:text-white'
                      }`}>
                        {trk.title}
                      </p>
                      <p className="text-[11px] text-slate-500 dark:text-slate-400 truncate mt-0.5 flex items-center gap-1.5">
                        <span className="truncate">{trk.artist}</span>
                        {trk.durationFormatted && (
                          <>
                            <span aria-hidden="true">·</span>
                            <span className="font-mono tabular-nums shrink-0">{trk.durationFormatted}</span>
                          </>
                        )}
                        {isTrackPlaying && (
                          <>
                            <span aria-hidden="true">·</span>
                            <span className="text-emerald-600 dark:text-emerald-400 font-semibold shrink-0">Memutar pratinjau</span>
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
                    className={`min-h-[44px] min-w-[44px] rounded-xl flex items-center justify-center border shrink-0 transition-colors cursor-pointer active:scale-95 ${
                      trkStatus === 'done'
                        ? 'bg-emerald-500/15 border-emerald-500/40 text-emerald-600 dark:text-emerald-400'
                        : trkStatus === 'error'
                          ? 'bg-red-500/10 border-red-400/40 text-red-600 dark:text-red-400'
                          : 'bg-slate-100 hover:bg-emerald-500 hover:text-white dark:bg-slate-900/90 dark:hover:bg-emerald-500 dark:hover:text-slate-950 border-slate-200 dark:border-blue-500/25 text-slate-700 dark:text-slate-200'
                    }`}
                  >
                    {trkStatus === 'downloading' ? (
                      <Loader2 className="w-4 h-4 animate-spin text-emerald-500" />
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

      {/* Error notice if download attempt failed */}
      {errorMessage && (
        <div className="p-3.5 rounded-2xl bg-red-50 dark:bg-red-950/80 border border-red-200 dark:border-red-800/80 text-red-700 dark:text-red-200 text-xs flex items-start gap-2.5">
          <AlertCircle className="w-4 h-4 text-red-500 dark:text-red-400 shrink-0 mt-0.5" />
          <span className="leading-relaxed">{errorMessage}</span>
        </div>
      )}

      {/* ZONE 5: New UI -> Combined Resolution & MP3 Picker (Chrome-handled); Old UI -> Classic Download CTA */}
      {isNew ? (
        <section aria-label="Pilih Resolusi atau Audio MP3" className="space-y-2.5 pt-1">
          {isSpotify && spotifyTracks.length > 1 ? (
            <>
              <button
                type="button"
                onClick={() => (onDownloadAllSpotifyZip ? onDownloadAllSpotifyZip() : onClickDownload())}
                className="w-full h-13 sm:h-14 rounded-xl bg-blue-600 hover:bg-blue-700 text-white font-bold flex items-center justify-center gap-2.5 transition-transform duration-150 text-sm sm:text-base cursor-pointer active:scale-[0.985]"
              >
                <FileArchive className="w-5 h-5 stroke-[2.2]" />
                <span className="whitespace-nowrap">
                  Unduh Semua ({spotifyTracks.length} Lagu · ZIP)
                </span>
              </button>
              <p className="text-center text-[11px] font-medium text-slate-500 dark:text-slate-400">
                {spotifyTracks.length > 10
                  ? `Semua ${spotifyTracks.length} lagu penuh MP3 dikemas ke 1 ZIP (maks 10 paralel)`
                  : `Semua ${spotifyTracks.length} lagu penuh MP3 dikemas menjadi 1 file ZIP`}
              </p>
            </>
          ) : isTerabox ? (
            <div className="space-y-2.5">
              <button
                type="button"
                onClick={() => {
                  setLocalDownloadTriggered(true);
                  onClickDownload();
                }}
                className="w-full min-h-[54px] px-4 py-3 rounded-xl bg-blue-600 hover:bg-blue-700 text-white font-bold flex items-center justify-between gap-3 transition-colors duration-150 text-sm sm:text-base cursor-pointer disabled:opacity-50"
              >
                <span className="inline-flex items-center gap-2.5 min-w-0">
                  <Download className="w-5 h-5 stroke-[2.4] shrink-0" />
                  <span className="truncate">
                    {`Unduh ${activeTeraboxFile?.filename || 'File TeraBox'}`}
                  </span>
                </span>
                <span className="text-xs font-semibold text-blue-100 whitespace-nowrap shrink-0">
                  MP4 / File
                </span>
              </button>
              {teraboxFiles.length > 1 && (
                <button
                  type="button"
                  onClick={() => onDownloadSelectedTeraboxFiles?.()}
                  disabled={selectedTeraboxFileIds.length === 0}
                  className="w-full min-h-[46px] px-4 py-2.5 rounded-xl border border-slate-300 dark:border-slate-600 bg-white dark:bg-[#1f2937] hover:bg-slate-50 dark:hover:bg-slate-800 text-slate-800 dark:text-slate-100 font-semibold flex items-center justify-center gap-2 transition-colors duration-150 text-sm cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
                >
                  <Download className="w-4 h-4 stroke-[2.2] shrink-0" />
                  <span className="whitespace-nowrap">
                    {`Unduh File (${selectedTeraboxFileIds.length})`}
                  </span>
                </button>
              )}
              <p className="text-center text-[11px] font-medium text-slate-500 dark:text-slate-400">
                {qualitySummary} · Unduhan web terverifikasi &amp; aman ditinggal
              </p>
            </div>
          ) : effectiveMediaType === 'photos' && activePhotos.length > 1 ? (
            <div className="space-y-2">
              <div className="flex items-end justify-between gap-2 px-0.5">
                <h2 className="text-sm sm:text-base font-bold text-slate-900 dark:text-white">
                  Pilih Format Unduhan
                </h2>
                <span className="text-xs text-slate-500 dark:text-slate-400">
                  {activePhotos.length} Foto Ultra HD
                </span>
              </div>
              <div className="rounded-2xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#1f2937] divide-y divide-slate-100 dark:divide-slate-700 overflow-hidden shadow-sm">
                {activePhotos[photoIndex] && (
                  <button
                    type="button"
                    onClick={() => onDownloadSinglePhoto?.(activePhotos[photoIndex], photoIndex)}
                    className="w-full min-h-[54px] px-4 py-3 flex items-center justify-between gap-3 hover:bg-slate-50 dark:hover:bg-white/5 transition-colors cursor-pointer text-left"
                  >
                    <div className="min-w-0">
                      <span className="text-sm sm:text-base font-bold text-slate-900 dark:text-white block">
                        Foto #{photoIndex + 1} (Ultra HD)
                      </span>
                      <span className="text-xs text-slate-500 dark:text-slate-400 block">
                        Simpan foto ini saja ke perangkat
                      </span>
                    </div>
                    <span className="inline-flex items-center gap-1.5 text-xs font-bold text-blue-600 dark:text-blue-400 whitespace-nowrap shrink-0">
                      <Download className="w-4 h-4" />
                      <span>Unduh</span>
                    </span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => (onDownloadAllPhotosZip ? onDownloadAllPhotosZip() : onClickDownload())}
                  className="w-full min-h-[54px] px-4 py-3 flex items-center justify-between gap-3 hover:bg-slate-50 dark:hover:bg-white/5 transition-colors cursor-pointer text-left"
                >
                  <div className="min-w-0">
                    <span className="text-sm sm:text-base font-bold text-slate-900 dark:text-white block">
                      Semua Foto ({activePhotos.length} · ZIP)
                    </span>
                    <span className="text-xs text-slate-500 dark:text-slate-400 block">
                      Kemasan arsip ZIP resolusi Ultra HD
                    </span>
                  </div>
                  <span className="inline-flex items-center gap-1.5 text-xs font-bold text-blue-600 dark:text-blue-400 whitespace-nowrap shrink-0">
                    <FileArchive className="w-4 h-4" />
                    <span>Unduh ZIP</span>
                  </span>
                </button>
              </div>
            </div>
          ) : (() => {
            // Build combined available Video Resolutions + Audio MP3 options
            const normalizeResKey = (raw: string): string => {
              const s = raw.toLowerCase().trim();
              if (s === 'original') return 'original';
              if (s === '4k' || s.includes('2160')) return '2160p';
              if (s === '2k' || s.includes('1440')) return '1440p';
              const m = s.match(/(\d{3,4})p?/);
              return m ? `${m[1]}p` : s;
            };

            const resOrderWeight = (key: string): number => {
              if (key === 'original') return 10000;
              if (key === '2160p') return 2160;
              if (key === '1440p') return 1440;
              const n = parseInt(key.replace(/[^0-9]/g, ''), 10);
              return Number.isFinite(n) ? n : 0;
            };

            const formatDisplayLabel = (key: string, fallbackLabel?: string): string => {
              if (key === 'original') return 'Original';
              if (key === '2160p') return '2160p (4K)';
              if (key === '1440p') return '1440p';
              if (key === '1080p') return '1080p';
              if (key === '720p') return '720p';
              if (key === '540p') return '540p';
              if (key === '480p') return '480p';
              if (key === '360p') return '360p';
              if (key === '240p') return '240p';
              if (key === '144p') return '144p';
              return fallbackLabel || key;
            };

            type PickerOption = {
              key: string;
              label: string;
              subtitle: string;
              kind: 'video' | 'audio' | 'photos';
              format: MediaFormat;
            };

            const options: PickerOption[] = [];

            if (isSpotify) {
              const trackDur = activeSpotifyTrack?.duration || media.duration || 0;
              const baseAudio = media.formats.find((f) => f.type === 'audio') || format;
              [
                { kbps: '64', note: 'Paling Ringan · Hemat Kuota' },
                { kbps: '128', note: 'Standar Cepat · Mobile' },
                { kbps: '192', note: 'Seimbang · Jernih' },
                { kbps: '256', note: 'Kualitas Tinggi' },
                { kbps: '320', note: 'Master Terbaik · ID3 & Cover' }
              ].forEach(({ kbps, note }) => {
                const estMb = trackDur > 0 ? `~ ${Math.max(0.2, +((trackDur * Number(kbps)) / 8 / 1024).toFixed(1))} MB` : '';
                options.push({
                  key: `sp-${kbps}`,
                  label: `MP3 · ${kbps} kbps`,
                  subtitle: `${note}${estMb ? ` · ${estMb}` : ''}`,
                  kind: 'audio',
                  format: {
                    ...baseAudio,
                    id: `sp-mp3-${kbps}`,
                    quality: `${kbps} kbps (MP3 Lagu Penuh)`,
                    resolution: `${kbps} kbps`,
                    type: 'audio',
                    extension: 'mp3',
                    filesize: estMb || baseAudio?.filesize
                  }
                });
              });
            } else if (effectiveMediaType === 'photos') {
              const photoFmt = media.formats.find((f) => f.type === 'photos') || format;
              const isPng = /\.(png)(?:[?#]|$)/i.test(activePhotos[0] || photoFmt.url || '');
              options.push({
                key: 'photo-uhd',
                label: 'Ultra HD',
                subtitle: `Foto Resolusi Asli · ${isPng ? 'PNG' : 'JPG'}`,
                kind: 'photos',
                format: {
                  ...photoFmt,
                  resolution: 'Ultra HD',
                  quality: 'Foto Ultra HD',
                  type: 'photos',
                  extension: isPng ? 'png' : 'jpg'
                }
              });
            } else {
              const videoFormats = media.formats.filter((f) => f.type === 'video');
              const audioFormats = media.formats.filter((f) => f.type === 'audio');
              const seenRes = new Set<string>();

              if (videoFormats.length > 0) {
                // Collect ONLY authentic video resolutions extracted for this video
                const nativeEntries: Array<{ key: string; weight: number; fmt: MediaFormat }> = [];

                for (const vf of videoFormats) {
                  const key = normalizeResKey(vf.resolution || '');
                  if (!key || key === 'original' || /^\s*hd\s*$/i.test(key)) continue;
                  const weight = resOrderWeight(key);
                  if (weight > 0 && !seenRes.has(key)) {
                    seenRes.add(key);
                    nativeEntries.push({ key, weight, fmt: vf });
                  }
                }

                nativeEntries.sort((a, b) => b.weight - a.weight);

                const topMp4Vid =
                  videoFormats.find((vf) => (vf.extension || 'mp4').toLowerCase() === 'mp4') ||
                  videoFormats[0];
                const topOrigUrl = prepared?.resolvedUrl || topMp4Vid.url || '';
                const origDimLabel =
                  videoDimensions && videoDimensions.w > 0 && videoDimensions.h > 0
                    ? `${videoDimensions.w}×${videoDimensions.h}`
                    : (topMp4Vid.resolution && !/^original$/i.test(topMp4Vid.resolution) ? topMp4Vid.resolution : 'MP4');

                // 1. Original native MP4 quality (universal browser & WhatsApp Status compatibility)
                options.push({
                  key: 'original',
                  label: 'Original',
                  subtitle: `Kualitas Asli (${origDimLabel})${format?.filesize ? ` · ${format.filesize}` : ''}`,
                  kind: 'video',
                  format: {
                    ...topMp4Vid,
                    id: media.platform === 'tiktok' ? 'tt-original' : `${topMp4Vid.id || 'video'}-original`,
                    resolution: 'Original',
                    quality: `Original (${origDimLabel})`,
                    type: 'video',
                    extension: 'mp4',
                    url: topOrigUrl,
                    dashAudioUrl: format?.dashAudioUrl || topMp4Vid.dashAudioUrl,
                    isDirect: Boolean(topOrigUrl && topOrigUrl.startsWith('http')),
                    needsResolution: !Boolean(topOrigUrl && topOrigUrl.startsWith('http'))
                  }
                });

                const getTierSubtitle = (key: string, fmtItem: MediaFormat): string => {
                  const extLabel = (fmtItem.extension || 'mp4').toUpperCase();
                  const tag =
                    key === '2160p'
                      ? 'Ultra HD 4K'
                      : key === '1440p'
                        ? '2K Quad HD'
                        : key === '1080p'
                          ? 'Full HD'
                          : key === '720p'
                            ? 'HD'
                            : key === '540p'
                              ? 'qHD'
                              : key === '480p'
                                ? 'SD'
                                : resOrderWeight(key) <= 360
                                  ? 'Hemat Kuota'
                                  : '';
                  const parts = [`Video ${extLabel}${tag ? ` · ${tag}` : ''}`, fmtItem.filesize].filter(Boolean);
                  return parts.join(' · ');
                };

                // 2. Authentic extracted resolutions only (never synthesize fake 4K/2K buttons)
                for (const entry of nativeEntries) {
                  const { key, fmt } = entry;
                  const normalizedTargetRes = key === '2160p' ? '4K' : key === '1440p' ? '2K' : key;
                  options.push({
                    key,
                    label: formatDisplayLabel(key, fmt.resolution),
                    subtitle: getTierSubtitle(key, fmt),
                    kind: 'video',
                    format: {
                      ...fmt,
                      resolution: normalizedTargetRes,
                      type: 'video',
                      extension: fmt.extension || 'mp4'
                    }
                  });
                }
              }

              // Always combine Audio MP3 option into the same list
              const bestAudio =
                audioFormats.find((a) => (a.resolution || a.quality || '').includes('320')) ||
                audioFormats[0];
              const estAudioMb =
                media.duration && media.duration > 0
                  ? `~ ${Math.max(0.2, +((media.duration * 320) / 8 / 1024).toFixed(1))} MB`
                  : bestAudio?.filesize;
              options.push({
                key: 'mp3',
                label: 'MP3',
                subtitle: `Audio MP3 · 320 kbps${estAudioMb ? ` · ${estAudioMb}` : ''}`,
                kind: 'audio',
                format: bestAudio
                  ? {
                      ...bestAudio,
                      id: bestAudio.id || 'audio-320',
                      quality: '320 kbps (Audio MP3)',
                      resolution: '320 kbps',
                      type: 'audio',
                      extension: 'mp3',
                      filesize: estAudioMb || bestAudio.filesize
                    }
                  : {
                      id: media.platform === 'tiktok' ? 'tt-audio' : 'audio-320',
                      quality: '320 kbps (Audio MP3)',
                      resolution: '320 kbps',
                      type: 'audio',
                      extension: 'mp3',
                      url: media.platform === 'youtube' || media.platform === 'tiktok' ? '' : (prepared?.resolvedUrl || ''),
                      isDirect: !(media.platform === 'youtube' || media.platform === 'tiktok'),
                      needsResolution: media.platform === 'youtube' || media.platform === 'tiktok',
                      filesize: estAudioMb
                    }
              });
            }

            return (
              <>
                <div className="flex items-end justify-between gap-2 px-0.5">
                  <div>
                    <h2 className="text-sm sm:text-base font-bold text-slate-900 dark:text-white">
                      Pilih Resolusi &amp; Format Unduhan
                    </h2>
                    <p className="text-xs text-slate-500 dark:text-slate-400">
                      Ketuk pilihan di bawah untuk mengunduh langsung dengan aman
                    </p>
                  </div>
                </div>

                <div className="rounded-2xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#1f2937] divide-y divide-slate-100 dark:divide-slate-700 overflow-hidden shadow-sm">
                  {options.map((opt) => {
                    const IconComp = opt.kind === 'audio' ? Music : opt.kind === 'photos' ? ImageIcon : Film;
                    return (
                      <button
                        key={opt.key}
                        type="button"
                        onClick={() => onSelectNewUiFormat?.(opt.format)}
                        className="w-full min-h-[56px] px-4 py-3 flex items-center justify-between gap-3 hover:bg-slate-50 dark:hover:bg-white/5 active:bg-slate-100 dark:active:bg-white/10 transition-colors cursor-pointer text-left group"
                      >
                        <div className="flex items-center gap-3 min-w-0">
                          <span className={`w-9 h-9 rounded-xl flex items-center justify-center shrink-0 ${
                            opt.kind === 'audio'
                              ? 'bg-emerald-50 dark:bg-emerald-500/15 text-emerald-600 dark:text-emerald-400'
                              : opt.key === 'original'
                                ? 'bg-blue-50 dark:bg-blue-500/15 text-blue-600 dark:text-blue-400'
                                : 'bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200'
                          }`}>
                            <IconComp className="w-4 h-4" />
                          </span>
                          <div className="min-w-0">
                            <span className="text-sm sm:text-base font-bold text-slate-900 dark:text-white block truncate">
                              {opt.label}
                            </span>
                            <span className="text-xs text-slate-500 dark:text-slate-400 block truncate">
                              {opt.subtitle}
                            </span>
                          </div>
                        </div>

                        <span className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-bold shrink-0 whitespace-nowrap transition-colors ${
                          opt.kind === 'audio'
                            ? 'bg-emerald-600 group-hover:bg-emerald-500 text-white'
                            : 'bg-blue-600 group-hover:bg-blue-700 text-white'
                        }`}>
                          <Download className="w-3.5 h-3.5 stroke-[2.4]" />
                          <span>Unduh</span>
                        </span>
                      </button>
                    );
                  })}
                </div>
              </>
            );
          })()}

          {errorMessage && (
            <p className="text-xs text-center text-rose-600 dark:text-rose-400 font-medium pt-1">
              {errorMessage}
            </p>
          )}
        </section>
      ) : (
        <div className="space-y-2 pt-1">
          {isSpotify && spotifyTracks.length > 1 ? (
            <>
              <button
                type="button"
                onClick={() => (onDownloadAllSpotifyZip ? onDownloadAllSpotifyZip() : onClickDownload())}
                className="w-full h-13 sm:h-14 rounded-full bg-gradient-to-r from-[#1864f7] via-[#1d74fe] to-[#00b4d8] hover:from-[#1354d4] hover:to-[#009ec0] shadow-xl shadow-blue-600/25 text-white font-bold flex items-center justify-center gap-2.5 transition-transform duration-150 text-sm sm:text-base cursor-pointer active:scale-[0.985]"
              >
                <FileArchive className="w-5 h-5 stroke-[2.2]" />
                <span className="whitespace-nowrap">
                  Unduh Semua ({spotifyTracks.length} Lagu · ZIP)
                </span>
              </button>
              <p className="text-center text-[11px] font-medium text-slate-500 dark:text-slate-400">
                {spotifyTracks.length > 10
                  ? `Semua ${spotifyTracks.length} lagu penuh MP3 dikemas ke 1 ZIP (maks 10 paralel, sisanya mengantri)`
                  : `Semua ${spotifyTracks.length} lagu penuh MP3 dikemas menjadi 1 file ZIP`}
              </p>
            </>
          ) : (
            <>
              <button
                type="button"
                onClick={onClickDownload}
                className="w-full h-13 sm:h-14 rounded-full bg-gradient-to-r from-[#1864f7] via-[#1d74fe] to-[#00b4d8] hover:from-[#1354d4] hover:to-[#009ec0] shadow-xl shadow-blue-600/25 text-white font-bold flex items-center justify-center gap-2.5 transition-transform duration-150 text-sm sm:text-base cursor-pointer disabled:opacity-50 active:scale-[0.985]"
              >
                <Download className="w-5 h-5 stroke-[2.5]" />
                <span className="whitespace-nowrap">
                  Download
                </span>
              </button>

              {isTerabox && teraboxFiles.length > 1 && (
                <button
                  type="button"
                  onClick={() => onDownloadSelectedTeraboxFiles?.()}
                  disabled={selectedTeraboxFileIds.length === 0}
                  className="w-full h-11 sm:h-12 rounded-full border border-slate-300 dark:border-blue-500/35 bg-white/95 dark:bg-[#091635] hover:bg-sky-50 dark:hover:bg-blue-900/40 text-slate-800 dark:text-slate-100 font-semibold flex items-center justify-center gap-2 transition-colors duration-150 text-sm cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
                >
                  <Download className="w-4 h-4 stroke-[2.2]" />
                  <span className="whitespace-nowrap">
                    {`Unduh File (${selectedTeraboxFileIds.length})`}
                  </span>
                </button>
              )}

              <p className="text-center text-[11px] font-medium text-slate-500 dark:text-slate-400">
                Siap disimpan · {qualitySummary}
              </p>
            </>
          )}
        </div>
      )}
    </div>
  );
});
