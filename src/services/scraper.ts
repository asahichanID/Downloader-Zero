import type { PlatformType, ServerMode, MediaFormat, MediaMetadata, AudioTrack, TeraboxFile, SongInfo } from '../types/index.ts';
import * as cheerio from 'cheerio';
import { extractTikTokPreview, resolveTikTokDownload, collectTikTokCandidateUrls } from './previewEngines/tiktokPreview.ts';
import { scrapeTikTokServer2, resolveTikTokServer2, extractFirstHttpUrl } from './server2/tiktok-s2.ts';
import { scrapeTwitterServer2 } from './server2/twitter-s2.ts';
import {
  scrapeYouTubeServer2,
  resolveYouTubeServer2,
  scrapeYouTubePost,
  isYouTubePostUrl,
  fetchYouTubePageEnrichment
} from './server2/youtube-s2.ts';
import { buildMetadataSongHint } from './songHints.ts';
import {
  scrapeSpotifyServer2,
  resolveSpotifyFullAudioServer2
} from './server2/spotify-s2.ts';
import {
  scrapeInstagramServer2,
  resolveInstagramServer2
} from './server2/instagram-s2.ts';
import {
  scrapePinterestServer2,
  resolvePinterestServer2
} from './server2/pinterest-s2.ts';
import {
  scrapeFacebookServer2,
  resolveFacebookServer2
} from './server2/facebook-s2.ts';

export {
  resolveTikTokDownload,
  resolveTikTokServer2,
  collectTikTokCandidateUrls,
  scrapeTikTokServer2,
  scrapeTwitterServer2,
  scrapeYouTubeServer2,
  resolveYouTubeServer2,
  scrapeYouTubePost,
  isYouTubePostUrl,
  scrapeSpotifyServer2,
  resolveSpotifyFullAudioServer2,
  scrapeInstagramServer2,
  resolveInstagramServer2,
  scrapePinterestServer2,
  resolvePinterestServer2,
  scrapeFacebookServer2,
  resolveFacebookServer2
};


export function detectPlatform(url: string): PlatformType {
  const trimmed = extractFirstHttpUrl(url);
  if (/(?:youtube\.com\/(?:watch|shorts|embed|live|post\/|channel\/[^/]+\/community|@[^/]+\/(?:community|posts))|youtu\.be\/)/i.test(trimmed)) {
    return 'youtube';
  }
  if (/(?:tiktok\.com|vt\.tiktok\.com|vm\.tiktok\.com)/i.test(trimmed)) {
    return 'tiktok';
  }
  if (/(?:facebook\.com|fb\.watch|fb\.com)/i.test(trimmed)) {
    return 'facebook';
  }
  if (/(?:instagram\.com)/i.test(trimmed)) {
    return 'instagram';
  }
  if (/(?:pinterest\.com|pin\.it)/i.test(trimmed)) {
    return 'pinterest';
  }
  if (/(?:spotify\.com|spotify\.link)/i.test(trimmed)) {
    return 'spotify';
  }
  if (/(?:terabox\.com|1024tera\.com|teraboxapp\.com|terasharelink\.com|freeterabox\.com|4funbox\.com|mirrobox\.com|nephobox\.com|tibibox\.com)/i.test(trimmed)) {
    return 'terabox';
  }
  if (/(?:twitter\.com|x\.com|fxtwitter\.com|vxtwitter\.com|fixupx\.com|twittpr\.com|^https?:\/\/(?:www\.)?t\.co\/)/i.test(trimmed)) {
    return 'twitter';
  }
  return 'unknown';
}

export function formatDuration(seconds?: number): string {
  if (!seconds || isNaN(seconds) || seconds <= 0) return '00:00';
  const mins = Math.floor(seconds / 60);
  const secs = Math.floor(seconds % 60);
  if (mins >= 60) {
    const hrs = Math.floor(mins / 60);
    const remMins = mins % 60;
    return `${hrs.toString().padStart(2, '0')}:${remMins.toString().padStart(2, '0')}:${secs.toString().padStart(2, '0')}`;
  }
  return `${mins.toString().padStart(2, '0')}:${secs.toString().padStart(2, '0')}`;
}

export function formatBytes(bytes?: number): string {
  if (!bytes || isNaN(bytes) || bytes <= 0) return '';
  const units = ['B', 'KB', 'MB', 'GB'];
  let val = bytes;
  let idx = 0;
  while (val >= 1024 && idx < units.length - 1) {
    val /= 1024;
    idx++;
  }
  return `${val.toFixed(1)} ${units[idx]}`;
}

export function formatCount(val?: number | string | null): string {
  if (val === undefined || val === null || val === '') return '—';
  if (typeof val === 'string') {
    const trimmed = val.trim();
    if (!trimmed) return '—';
    const numericOnly = Number(trimmed.replace(/[,.\s]/g, ''));
    if (!isNaN(numericOnly) && /^\d[\d,.\s]*$/.test(trimmed)) {
      val = numericOnly;
    } else {
      return trimmed;
    }
  }
  const num = Number(val);
  if (isNaN(num) || num < 0) return '—';
  if (num >= 1_000_000_000) return `${(num / 1_000_000_000).toFixed(1).replace(/\.0$/, '')}B`;
  if (num >= 1_000_000) return `${(num / 1_000_000).toFixed(1).replace(/\.0$/, '')}M`;
  if (num >= 1_000) return `${(num / 1_000).toFixed(1).replace(/\.0$/, '')}K`;
  return num.toLocaleString('id-ID');
}

function detectTeraboxFileType(filename: string): 'video' | 'audio' | 'photos' | 'file' {
  const lower = filename.toLowerCase();
  if (/\.(mp4|mkv|webm|mov|avi|flv|m4v|3gp|ts)$/i.test(lower)) return 'video';
  if (/\.(mp3|m4a|aac|wav|ogg|flac|opus)$/i.test(lower)) return 'audio';
  if (/\.(jpg|jpeg|png|webp|gif|bmp|heic)$/i.test(lower)) return 'photos';
  return 'file';
}

// ----------------- SHORT LINK REDIRECT RESOLVER (CACHED) -----------------
const redirectUrlCache = new Map<string, { resolved: string; expiresAt: number }>();

export async function resolveRedirectUrl(url: string): Promise<string> {
  if (/(?:vt\.tiktok\.com|vm\.tiktok\.com|fb\.watch|fb\.com|instagram\.com\/share|youtu\.be|pin\.it|spotify\.link|^https?:\/\/(?:www\.)?t\.co\/)/i.test(url)) {
    const cached = redirectUrlCache.get(url);
    if (cached && Date.now() < cached.expiresAt) {
      return cached.resolved;
    }
    const cacheAndReturn = (resolved: string) => {
      if (redirectUrlCache.size > 200) {
        const firstKey = redirectUrlCache.keys().next().value;
        if (firstKey) redirectUrlCache.delete(firstKey);
      }
      redirectUrlCache.set(url, { resolved, expiresAt: Date.now() + 15 * 60 * 1000 });
      return resolved;
    };
    try {
      const headRes = await fetch(url, {
        method: 'HEAD',
        redirect: 'follow',
        headers: {
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36'
        },
        signal: AbortSignal.timeout(3500)
      });
      if (headRes.url && headRes.url !== url && headRes.url.startsWith('http') && !headRes.url.includes('/login')) {
        return cacheAndReturn(headRes.url);
      }
    } catch {
      // Fallback: try GET with small byte range if HEAD is blocked
      try {
        const getRes = await fetch(url, {
          method: 'GET',
          redirect: 'follow',
          headers: {
            'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36',
            'Range': 'bytes=0-0'
          },
          signal: AbortSignal.timeout(3500)
        });
        if (getRes.url && getRes.url !== url && getRes.url.startsWith('http') && !getRes.url.includes('/login')) {
          return cacheAndReturn(getRes.url);
        }
      } catch {}
    }
  }
  return url;
}

// ----------------- DEEP MEDIA URL FINDER -----------------
function extractAllMediaUrls(data: any): { videos: string[]; audios: string[]; images: string[] } {
  const videos: string[] = [];
  const audios: string[] = [];
  const images: string[] = [];

  function walk(val: any, depth = 0) {
    if (!val || depth > 5) return;
    if (typeof val === 'string') {
      const trimmed = val.trim();
      if (trimmed.startsWith('http://') || trimmed.startsWith('https://')) {
        if (
          /\.(mp4|m4v|mkv|webm|mov)(\?|$)/i.test(trimmed) ||
          /googlevideo\.com|tiktokcdn\.com\/video|fbcdn\.net\/v\/|cdninstagram\.com\/v\//i.test(trimmed)
        ) {
          videos.push(trimmed);
        } else if (
          /\.(mp3|m4a|aac|wav|ogg)(\?|$)/i.test(trimmed) ||
          /tiktokcdn\.com\/music/i.test(trimmed)
        ) {
          audios.push(trimmed);
        } else if (
          /\.(jpg|jpeg|png|webp)(\?|$)/i.test(trimmed) ||
          /fbcdn\.net\/p|cdninstagram\.com\/p/i.test(trimmed)
        ) {
          images.push(trimmed);
        }
      }
    } else if (Array.isArray(val)) {
      for (const item of val) walk(item, depth + 1);
    } else if (typeof val === 'object') {
      for (const item of Object.values(val)) walk(item, depth + 1);
    }
  }

  walk(data);
  return {
    videos: [...new Set(videos)],
    audios: [...new Set(audios)],
    images: [...new Set(images)]
  };
}

// ----------------- CONSTANTS & CONFIG -----------------
const NEOXR_BASE_URL = 'https://api.neoxr.eu/api';
const DEFAULT_NEOXR_KEY = 'j3i3mg';

const neoxrStatusCache = new Map<string, { isLimited: boolean; hasCustomKey: boolean; checkedAt: number }>();

const NEOXR_STATUS_TTL_MS = 120_000;

function resolveActiveNeoxrKey(customApiKey?: string): { activeKey: string; hasCustomKey: boolean } {
  const envKey = ((typeof process !== 'undefined' && process.env ? process.env.NEOXR_API_KEY : undefined) || DEFAULT_NEOXR_KEY)
    .trim()
    .replace(/^["']|["']$/g, '');
  const cleanedCustom = typeof customApiKey === 'string' ? customApiKey.trim().replace(/^["']|["']$/g, '') : '';
  return {
    activeKey: cleanedCustom || envKey || DEFAULT_NEOXR_KEY,
    hasCustomKey: Boolean(cleanedCustom)
  };
}

function markNeoxrKeyLimited(customApiKey?: string, isLimited = true): void {
  const { activeKey, hasCustomKey } = resolveActiveNeoxrKey(customApiKey);
  neoxrStatusCache.set(activeKey, { isLimited, hasCustomKey, checkedAt: Date.now() });
}

function isQuotaOrKeyMessage(msg?: string): boolean {
  if (!msg) return false;
  return /apikey|api\s*key|limit|quota|habis|expired|invalid|unauthorized|forbidden/i.test(msg);
}

export function isNeoxrKeyKnownLimited(customApiKey?: string): boolean {
  const { activeKey } = resolveActiveNeoxrKey(customApiKey);
  const cached = neoxrStatusCache.get(activeKey);
  if (!cached) return false;
  if (Date.now() - cached.checkedAt >= NEOXR_STATUS_TTL_MS) return false;
  return cached.isLimited;
}

/**
 * Checks whether the active Neoxr API key for Server 1 is out of limit/expired.
 * Never returns the server key or date/day counts to the client.
 */
export async function checkNeoxrApiKeyStatus(
  customApiKey?: string,
  force = false
): Promise<{ success: boolean; isLimited: boolean; hasCustomKey: boolean; checkedAt: number }> {
  const { activeKey, hasCustomKey } = resolveActiveNeoxrKey(customApiKey);

  const cached = neoxrStatusCache.get(activeKey);
  if (!force && cached && Date.now() - cached.checkedAt < NEOXR_STATUS_TTL_MS) {
    return { success: true, ...cached };
  }

  try {
    const res = await fetch(`${NEOXR_BASE_URL}/check?apikey=${encodeURIComponent(activeKey)}`, {
      headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36' },
      signal: AbortSignal.timeout(6000)
    });
    if (!res.ok) {
      return { success: false, isLimited: false, hasCustomKey, checkedAt: Date.now() };
    }
    const json = await res.json();
    if (!json || json.status === false) {
      const result = { isLimited: true, hasCustomKey, checkedAt: Date.now() };
      neoxrStatusCache.set(activeKey, result);
      return { success: true, ...result };
    }
    const limitVal = Number(json.data?.limit ?? 0);
    const isLimited = !Number.isFinite(limitVal) || limitVal <= 0;
    const result = { isLimited, hasCustomKey, checkedAt: Date.now() };
    neoxrStatusCache.set(activeKey, result);
    return { success: true, ...result };
  } catch {
    return { success: false, isLimited: false, hasCustomKey, checkedAt: Date.now() };
  }
}

// ----------------- TIKTOK SCRAPER (Delegated to dedicated modular server2/tiktok-s2.ts) -----------------
async function scrapeTikTok(url: string, apiKey?: string, serverMode: ServerMode = 'auto'): Promise<MediaMetadata> {
  if (serverMode === 'server2') {
    try {
      return await scrapeTikTokServer2(url);
    } catch (s2Err) {
      console.warn('[TikTok] Server 2 unavailable, failing over flexibly to Server 1:', s2Err);
      return await scrapeNeoxr(url, 'tiktok', apiKey);
    }
  }
  if (serverMode === 'server1') {
    try {
      return await scrapeNeoxr(url, 'tiktok', apiKey);
    } catch (s1Err) {
      console.warn('[TikTok] Server 1 unavailable, failing over flexibly to Server 2:', s1Err);
      return await scrapeTikTokServer2(url);
    }
  }
  // Auto mode: preview engine uses shared cache & multi-tier fallback (TikWM -> TikTok Web HTML -> Official Feed -> SSSTik)
  try {
    return await extractTikTokPreview(url);
  } catch (previewErr: any) {
    console.warn('[TikTok] Preview engine failed in auto mode, falling back to Server 1:', previewErr);
    try {
      return await scrapeNeoxr(url, 'tiktok', apiKey);
    } catch (neoErr: any) {
      const neoMsg = String(neoErr?.message || '');
      if (isQuotaOrKeyMessage(neoMsg) && previewErr instanceof Error) {
        throw previewErr;
      }
      throw neoErr;
    }
  }
}

// ----------------- FACEBOOK SCRAPER -----------------
async function scrapeFacebookServer1(target: string, apiKey?: string): Promise<MediaMetadata> {
  const envKey = ((typeof process !== 'undefined' && process.env ? process.env.NEOXR_API_KEY : undefined) || DEFAULT_NEOXR_KEY).trim().replace(/^["']|["']$/g, '');
  const neoKey = (apiKey || envKey || DEFAULT_NEOXR_KEY).trim().replace(/^["']|["']$/g, '');
  const formats: MediaFormat[] = [];
  const neoRes = await fetch(`${NEOXR_BASE_URL}/fb?url=${encodeURIComponent(target)}&apikey=${encodeURIComponent(neoKey)}`, {
    headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36' },
    signal: AbortSignal.timeout(8000)
  });
  if (!neoRes.ok) {
    if (neoRes.status === 401 || neoRes.status === 403) markNeoxrKeyLimited(apiKey, true);
    throw new Error(`Server 1 Facebook HTTP ${neoRes.status}`);
  }
  const neoJson = await neoRes.json();
  if (!neoJson || !neoJson.status || !Array.isArray(neoJson.data) || neoJson.data.length === 0) {
    const msg = String(neoJson?.msg || neoJson?.message || '');
    if (isQuotaOrKeyMessage(msg)) markNeoxrKeyLimited(apiKey, true);
    throw new Error(msg || 'Server 1 tidak dapat menemukan media Facebook.');
  }
  neoJson.data.forEach((item: any, idx: number) => {
    const itemUrl = item.url || item.link || item.download;
    if (typeof itemUrl === 'string' && itemUrl.startsWith('http')) {
      const isHd = /hd|1080|720/i.test(item.quality || '');
      formats.push({
        id: `nx-fb-${idx}`,
        quality: isHd ? '720p / 1080p HD Video' : '360p / 480p SD Video',
        resolution: isHd ? '720p' : '360p',
        type: 'video',
        extension: 'mp4',
        url: itemUrl,
        isDirect: true,
        note: isHd ? 'High Definition Video' : 'Standard Definition'
      });
    }
  });
  if (formats.length === 0) throw new Error('Format video tidak ditemukan di Server 1.');
  formats.push({
    id: 'fb-audio-mp3',
    quality: '192 kbps (Ekstrak Audio MP3)',
    resolution: 'Audio',
    type: 'audio',
    extension: 'mp3',
    url: formats[0].url,
    isDirect: false,
    note: 'Dikonversi ke audio MP3 jernih'
  });
  return {
    id: `fb-${Date.now()}`,
    url: target,
    platform: 'facebook',
    title: neoJson.title || neoJson.data[0]?.title || 'Facebook Video',
    author: neoJson.author || neoJson.data[0]?.author || 'Facebook Creator',
    thumbnail: neoJson.thumbnail || neoJson.data[0]?.thumbnail || '',
    duration: 60,
    durationFormatted: '01:00',
    views: neoJson.views ?? neoJson.view ?? neoJson.data[0]?.views,
    likes: neoJson.likes ?? neoJson.like ?? neoJson.data[0]?.likes,
    comments: neoJson.comments ?? neoJson.comment ?? neoJson.data[0]?.comments,
    formats,
    source: 'Server 1 Engine',
    createdAt: new Date().toISOString()
  };
}

async function scrapeFacebook(url: string, apiKey?: string, serverMode: ServerMode = 'auto'): Promise<MediaMetadata> {
  const target = await resolveRedirectUrl(url);
  const keyLimited = isNeoxrKeyKnownLimited(apiKey);
  const preferS2 = serverMode === 'server2' || (serverMode === 'auto' && keyLimited);
  if (preferS2) {
    try {
      return await scrapeFacebookServer2(target);
    } catch (err2) {
      if (serverMode === 'auto' && keyLimited) throw err2;
      console.warn('[Facebook] Server 2 unavailable, failing over flexibly to Server 1:', err2);
      try {
        return await scrapeFacebookServer1(target, apiKey);
      } catch (err1: any) {
        if (isQuotaOrKeyMessage(err1?.message)) throw err2;
        throw err1;
      }
    }
  }
  try {
    return await scrapeFacebookServer1(target, apiKey);
  } catch (err) {
    console.warn('[Facebook] Server 1 unavailable, failing over flexibly to Server 2:', err);
    return await scrapeFacebookServer2(target);
  }
}


// ----------------- YOUTUBE SCRAPER (PARALLELIZED & ENRICHED) -----------------
async function scrapeYouTube(url: string, apiKey?: string, serverMode: ServerMode = 'auto', skipS2Retry = false): Promise<MediaMetadata> {
  const target = await resolveRedirectUrl(url);

  // YouTube Community Posts & Photo Slides (single or multi-photo carousel)
  if (isYouTubePostUrl(target)) {
    return await scrapeYouTubePost(target);
  }

  // Dedicated Server 2 fast free scraper (or auto mode when Server 1 quota is already known exhausted)
  if (serverMode === 'server2' || (serverMode === 'auto' && isNeoxrKeyKnownLimited(apiKey) && !skipS2Retry)) {
    try {
      return await scrapeYouTubeServer2(target);
    } catch (s2Err) {
      if (skipS2Retry) throw s2Err;
      console.warn('[YouTube] Server 2 unavailable, failing over flexibly to Server 1:', s2Err);
      return await scrapeYouTube(target, apiKey, 'server1', true);
    }
  }

  let title = 'YouTube Video';
  let author = 'YouTube Channel';
  let thumbnail = '';
  let authorUrl = '';
  let duration = 0;
  let durationFormatted = '';
  let views: number | string | undefined = undefined;
  let likes: number | string | undefined = undefined;
  let comments: number | string | undefined = undefined;
  let songInfo: SongInfo | undefined = undefined;

  // Extract video ID
  const vMatch = target.match(/(?:youtube\.com\/(?:watch\?[^#]*v=|shorts\/|embed\/|live\/)|youtu\.be\/)([A-Za-z0-9_-]{11})/i);
  const videoId = vMatch ? vMatch[1] : '';
  const canonicalWatchUrl = videoId ? `https://www.youtube.com/watch?v=${videoId}` : target;

  if (videoId) {
    thumbnail = `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`;
  }

  const formats: MediaFormat[] = [];
  const envKey = ((typeof process !== 'undefined' && process.env ? process.env.NEOXR_API_KEY : undefined) || DEFAULT_NEOXR_KEY).trim().replace(/^["']|["']$/g, '');
  const neoKey = (apiKey || envKey || DEFAULT_NEOXR_KEY).trim().replace(/^["']|["']$/g, '');

  let direct720Url = '';
  let direct480Url = '';
  let direct360Url = '';
  let directAudioUrl = '';
  let lastNeoxrError = '';

  const applyNeoxrMetadata = (j: any) => {
    if (!j || !j.status) return;
    if (j.thumbnail) thumbnail = j.thumbnail;
    if (j.title && (!title || title === 'YouTube Video')) title = j.title;
    if (j.channel && (!author || author === 'YouTube Channel')) author = j.channel;
    if (!duration) {
      if (j.duration_seconds && !isNaN(Number(j.duration_seconds))) {
        duration = Number(j.duration_seconds);
      } else if (typeof j.duration === 'number' && !isNaN(j.duration)) {
        duration = j.duration;
      } else if (typeof j.duration === 'string') {
        const parts = j.duration.split(':').map((p: string) => Number(p.trim()));
        if (parts.length === 2 && !isNaN(parts[0]) && !isNaN(parts[1])) {
          duration = parts[0] * 60 + parts[1];
        } else if (parts.length === 3 && !isNaN(parts[0]) && !isNaN(parts[1]) && !isNaN(parts[2])) {
          duration = parts[0] * 3600 + parts[1] * 60 + parts[2];
        }
      }
    }
    if (!durationFormatted && j.duration && typeof j.duration === 'string') {
      durationFormatted = j.duration;
    }
    if (views === undefined && j.views !== undefined) views = j.views;
    if (likes === undefined && j.likes !== undefined) likes = j.likes;
    if (comments === undefined && j.comments !== undefined) comments = j.comments;
  };

  const queryNeoxrYouTube = async (ytUrl: string, type: 'video' | 'audio', quality: string): Promise<any | null> => {
    try {
      const endpoint = `${NEOXR_BASE_URL}/youtube?url=${encodeURIComponent(ytUrl)}&type=${type}&quality=${encodeURIComponent(quality)}&apikey=${encodeURIComponent(neoKey)}`;
      const res = await fetch(endpoint, {
        headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36' },
        signal: AbortSignal.timeout(6500)
      });
      if (!res.ok) {
        lastNeoxrError = `HTTP ${res.status}`;
        return null;
      }
      const j = await res.json();
      if (j && j.status && j.data?.url) {
        applyNeoxrMetadata(j);
        return j;
      }
      if (j?.msg) {
        lastNeoxrError = String(j.msg);
        if (isQuotaOrKeyMessage(lastNeoxrError)) markNeoxrKeyLimited(apiKey, true);
      }
      return null;
    } catch (e: any) {
      lastNeoxrError = e?.message || 'Koneksi Server 1 timeout';
      return null;
    }
  };

  // Run PageEnrichment (cached oEmbed + Watch HTML stats + Music attribution) IN PARALLEL with Neoxr Server 1
  const pageMetaPromise = fetchYouTubePageEnrichment(canonicalWatchUrl, videoId).catch(() => ({} as any));

  if (serverMode === 'server1' || serverMode === 'auto') {
    const queryUrlCandidates = canonicalWatchUrl !== target ? [canonicalWatchUrl, target] : [canonicalWatchUrl];

    const runNeoxrBatch = async () => {
      for (const candidateUrl of queryUrlCandidates) {
        const [j720, jAudio] = await Promise.all([
          direct720Url ? Promise.resolve(null) : queryNeoxrYouTube(candidateUrl, 'video', '720p'),
          directAudioUrl ? Promise.resolve(null) : queryNeoxrYouTube(candidateUrl, 'audio', '128kbps')
        ]);

        if (j720?.data?.url) direct720Url = j720.data.url;
        if (jAudio?.data?.url) directAudioUrl = jAudio.data.url;

        const isQuotaOrKeyFailure = isQuotaOrKeyMessage(lastNeoxrError);

        // Cascade to 480p and 360p in parallel if 720p was unavailable
        if (!direct720Url && !isQuotaOrKeyFailure) {
          const [j480, j360] = await Promise.all([
            queryNeoxrYouTube(candidateUrl, 'video', '480p'),
            queryNeoxrYouTube(candidateUrl, 'video', '360p')
          ]);
          if (j480?.data?.url) direct480Url = j480.data.url;
          if (j360?.data?.url) direct360Url = j360.data.url;
        }

        if (direct720Url || direct480Url || direct360Url || directAudioUrl || isQuotaOrKeyFailure) {
          break;
        }
      }
    };

    const [pageMeta] = await Promise.all([pageMetaPromise, runNeoxrBatch()]);

    if (pageMeta.title) title = pageMeta.title;
    if (pageMeta.author) author = pageMeta.author;
    if (pageMeta.authorUrl) authorUrl = pageMeta.authorUrl;
    if (pageMeta.thumbnail && !thumbnail) thumbnail = pageMeta.thumbnail;
    if (pageMeta.duration && !duration) {
      duration = pageMeta.duration;
      durationFormatted = formatDuration(pageMeta.duration);
    }
    if (pageMeta.views !== undefined && views === undefined) views = pageMeta.views;
    if (pageMeta.likes !== undefined && likes === undefined) likes = pageMeta.likes;
    if (pageMeta.comments !== undefined && comments === undefined) comments = pageMeta.comments;
    if (pageMeta.songInfo) songInfo = pageMeta.songInfo;

    // Flexibly fail over to Server 2 YouTube Engine whenever Server 1 returns no streams (in both Auto & Server 1 priority mode)
    if (!direct720Url && !direct480Url && !direct360Url && !directAudioUrl) {
      if (skipS2Retry) {
        const detail = lastNeoxrError ? ` (${lastNeoxrError})` : '';
        throw new Error(`Gagal mengekstrak video YouTube${detail}.`);
      }
      try {
        console.warn('[YouTube] Server 1 returned no streams, failing over flexibly to Server 2...');
        return await scrapeYouTubeServer2(target);
      } catch (s2Err: any) {
        const s1Note = lastNeoxrError ? `Server 1: ${lastNeoxrError}` : 'Server 1 tidak tersedia';
        const s2Note = s2Err?.message || 'Server 2 gagal mengambil stream';
        throw new Error(`Gagal mengekstrak video YouTube (${s1Note}; ${s2Note}).`);
      }
    }
  } else {
    const pageMeta = await pageMetaPromise;
    if (pageMeta.title) title = pageMeta.title;
    if (pageMeta.author) author = pageMeta.author;
    if (pageMeta.authorUrl) authorUrl = pageMeta.authorUrl;
    if (pageMeta.thumbnail) thumbnail = pageMeta.thumbnail;
    if (pageMeta.duration) {
      duration = pageMeta.duration;
      durationFormatted = formatDuration(pageMeta.duration);
    }
    views = pageMeta.views;
    likes = pageMeta.likes;
    comments = pageMeta.comments;
    songInfo = pageMeta.songInfo;
  }

  if (!durationFormatted) {
    durationFormatted = duration > 0 ? formatDuration(duration) : '03:30';
  }
  if (!duration) {
    duration = 210;
  }

  // Determine working video and audio URLs from Server 1
  const bestVideoUrl = direct720Url || direct480Url || direct360Url || '';
  const bestAudioUrl = directAudioUrl || bestVideoUrl;

  const videoResolutions = [
    {
      label: '4K (2160p Ultra HD)',
      format: '2160',
      res: '4K',
      note: 'Kualitas sinematik 4K UHD tertinggi',
      url: bestVideoUrl,
      needsResolution: serverMode !== 'server1'
    },
    {
      label: '2K (1440p Quad HD)',
      format: '1440',
      res: '2K',
      note: 'Super tajam 2K Quad HD (1440p)',
      url: bestVideoUrl,
      needsResolution: serverMode !== 'server1'
    },
    {
      label: '1080p Full HD',
      format: '1080',
      res: '1080p',
      note: 'Standar kualitas Full HD jernih',
      url: bestVideoUrl,
      needsResolution: serverMode !== 'server1'
    },
    {
      label: '720p HD (Unduhan Cepat)',
      format: '720',
      res: '720p',
      note: 'Resolusi HD siap unduh langsung',
      url: direct720Url || bestVideoUrl,
      needsResolution: !direct720Url && !bestVideoUrl
    },
    {
      label: '480p Standard',
      format: '480',
      res: '480p',
      note: 'Hemat kuota dan cepat diunduh',
      url: direct480Url || bestVideoUrl,
      needsResolution: !direct480Url
    },
    {
      label: '360p Ringan',
      format: '360',
      res: '360p',
      note: 'Ukuran paling hemat untuk ponsel',
      url: direct360Url || bestVideoUrl,
      needsResolution: !direct360Url
    }
  ];

  videoResolutions.forEach((q) => {
    formats.push({
      id: `yt-${q.format}`,
      quality: q.label,
      resolution: q.res,
      type: 'video',
      extension: 'mp4',
      url: q.url || bestVideoUrl,
      isDirect: Boolean(q.url || bestVideoUrl) && !q.needsResolution,
      needsResolution: q.needsResolution || !Boolean(q.url || bestVideoUrl),
      note: q.url && !q.needsResolution ? 'Unduhan langsung instan siap simpan' : q.note
    });
  });

  // Audio formats (64 - 320 kbps) with verified audio stream
  const audioQualities = [
    { kbps: 320, label: '320 kbps (Lossless Studio Fidelity)', note: 'Bitrate audio MP3 studio tertinggi' },
    { kbps: 256, label: '256 kbps (High Quality Audio)', note: 'Audio jernih kualitas mantap' },
    { kbps: 192, label: '192 kbps (Standard Audio)', note: 'Kualitas standar streaming' },
    { kbps: 128, label: '128 kbps (Audio Langsung)', note: 'Audio MP3 siap unduh instan' },
    { kbps: 64, label: '64 kbps (Voice / Low Data)', note: 'Hemat penyimpanan dan kuota' }
  ];

  audioQualities.forEach((aq) => {
    formats.push({
      id: `yt-audio-${aq.kbps}`,
      quality: aq.label,
      resolution: `${aq.kbps} kbps`,
      type: 'audio',
      extension: 'mp3',
      filesize: duration > 0 ? `~ ${Math.max(0.2, +((duration * aq.kbps) / 8 / 1024).toFixed(1))} MB` : undefined,
      url: bestAudioUrl,
      isDirect: Boolean(bestAudioUrl),
      needsResolution: !Boolean(bestAudioUrl),
      note: bestAudioUrl ? `Audio ${aq.kbps} kbps siap dikonversi` : aq.note
    });
  });

  return {
    id: videoId || `yt-${Date.now()}`,
    url: target,
    platform: 'youtube',
    title,
    author,
    authorUrl,
    thumbnail: thumbnail || `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`,
    duration,
    durationFormatted,
    views,
    likes,
    comments,
    ...(songInfo ? { songInfo } : {}),
    formats,
    source: bestVideoUrl || directAudioUrl ? 'Server 1 YouTube Engine' : 'DownloaderZero Cloud Stream Engine',
    createdAt: new Date().toISOString()
  };
}

// ----------------- INSTAGRAM SCRAPER -----------------
async function scrapeInstagramServer1(target: string, apiKey?: string): Promise<MediaMetadata> {
  const envKey = ((typeof process !== 'undefined' && process.env ? process.env.NEOXR_API_KEY : undefined) || DEFAULT_NEOXR_KEY).trim().replace(/^["']|["']$/g, '');
  const neoKey = (apiKey || envKey || DEFAULT_NEOXR_KEY).trim().replace(/^["']|["']$/g, '');
  const formats: MediaFormat[] = [];
  const images: string[] = [];
  const title = 'Instagram Reel / Post';
  const thumbnail = '';

  const neoRes = await fetch(`${NEOXR_BASE_URL}/ig?url=${encodeURIComponent(target)}&apikey=${encodeURIComponent(neoKey)}`, {
    headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36' },
    signal: AbortSignal.timeout(8000)
  });
  if (!neoRes.ok) {
    if (neoRes.status === 401 || neoRes.status === 403) markNeoxrKeyLimited(apiKey, true);
    throw new Error(`Server 1 Instagram HTTP ${neoRes.status}`);
  }
  const neoJson = await neoRes.json();
  if (!neoJson || !neoJson.status || !neoJson.data) {
    const msg = String(neoJson?.msg || neoJson?.message || '');
    if (isQuotaOrKeyMessage(msg)) markNeoxrKeyLimited(apiKey, true);
    throw new Error(msg || 'Server 1 tidak dapat menemukan media Instagram.');
  }

  const rawData = neoJson.data;
  const items = Array.isArray(rawData) ? rawData : (Array.isArray(rawData.data) ? rawData.data : [rawData]);
  items.forEach((item: any, idx: number) => {
    const itemUrl = item.url || item.video || item.photo || item.image || item.download || item;
    if (typeof itemUrl === 'string' && itemUrl.startsWith('http')) {
      const isAudio = /\.(mp3|m4a)(\?|$)/i.test(itemUrl);
      const isImage = /\.(jpg|jpeg|png|webp)(\?|$)/i.test(itemUrl) || item.type === 'image';
      if (isImage) {
        images.push(itemUrl);
        formats.push({
          id: `ig-photo-${idx}`,
          quality: `HD Foto Instagram #${idx + 1}`,
          resolution: 'HD Foto',
          type: 'photos',
          extension: 'jpg',
          url: itemUrl,
          isDirect: true,
          note: 'Foto Instagram Resolusi Penuh'
        });
      } else if (isAudio) {
        formats.push({
          id: `ig-audio-${idx}`,
          quality: 'MP3 Audio Instagram',
          resolution: 'Audio',
          type: 'audio',
          extension: 'mp3',
          url: itemUrl,
          isDirect: true,
          note: 'Audio asli postingan Instagram'
        });
      } else {
        formats.push({
          id: `ig-vid-${idx}`,
          quality: 'Video HD Instagram (MP4)',
          resolution: 'HD',
          type: 'video',
          extension: 'mp4',
          url: itemUrl,
          isDirect: true,
          note: 'Video Instagram MP4 (Server 1)'
        });
      }
    }
  });

  if (formats.length === 0) throw new Error('Format media tidak ditemukan di Server 1.');

  const videoFmt = formats.find((f) => f.type === 'video');
  if (videoFmt && !formats.some((f) => f.type === 'audio')) {
    formats.push({
      id: 'ig-audio',
      quality: '320 kbps MP3 Audio',
      resolution: 'Audio',
      type: 'audio',
      extension: 'mp3',
      url: videoFmt.url,
      isDirect: false,
      note: 'Ekstrak audio dari video Instagram'
    });
  }

  const rawMeta = Array.isArray(rawData) ? rawData[0] : rawData;
  const igTitle = neoJson.caption || rawMeta?.caption || rawMeta?.title || title;
  const igAuthor = neoJson.author || rawMeta?.username || rawMeta?.author || 'Instagram Creator';

  return {
    id: `ig-${Date.now()}`,
    url: target,
    platform: 'instagram',
    title: igTitle,
    author: igAuthor,
    thumbnail: thumbnail || (images[0] || 'https://images.unsplash.com/photo-1611162617213-7d7a39e9b1d7?w=800'),
    duration: 30,
    durationFormatted: '00:30',
    views: neoJson.views ?? rawMeta?.play_count ?? rawMeta?.video_view_count ?? rawMeta?.views,
    likes: neoJson.likes ?? rawMeta?.like_count ?? rawMeta?.likes,
    comments: neoJson.comments ?? rawMeta?.comment_count ?? rawMeta?.comments,
    formats,
    images: images.length > 0 ? images : undefined,
    isPhotoSlide: images.length > 1,
    source: 'Server 1 Engine',
    createdAt: new Date().toISOString()
  };
}

async function scrapeInstagram(url: string, apiKey?: string, serverMode: ServerMode = 'auto'): Promise<MediaMetadata> {
  const target = await resolveRedirectUrl(url);
  const keyLimited = isNeoxrKeyKnownLimited(apiKey);
  const preferS2 = serverMode === 'server2' || (serverMode === 'auto' && keyLimited);
  if (preferS2) {
    try {
      return await scrapeInstagramServer2(target);
    } catch (err2) {
      if (serverMode === 'auto' && keyLimited) throw err2;
      console.warn('[Instagram] Server 2 unavailable, failing over flexibly to Server 1:', err2);
      try {
        return await scrapeInstagramServer1(target, apiKey);
      } catch (err1: any) {
        if (isQuotaOrKeyMessage(err1?.message)) throw err2;
        throw err1;
      }
    }
  }
  try {
    return await scrapeInstagramServer1(target, apiKey);
  } catch (err) {
    console.warn('[Instagram] Server 1 unavailable, failing over flexibly to Server 2:', err);
    return await scrapeInstagramServer2(target);
  }
}


// ----------------- PINTEREST SCRAPER -----------------
async function scrapePinterestServer1(url: string, apiKey?: string): Promise<MediaMetadata> {
  let title = 'Pinterest Media';
  let author = 'Pinterest Creator';
  let thumbnail = '';
  const formats: MediaFormat[] = [];
  let images: string[] = [];

  const envKey = ((typeof process !== 'undefined' && process.env ? process.env.NEOXR_API_KEY : undefined) || DEFAULT_NEOXR_KEY).trim().replace(/^["']|["']$/g, '');
  const neoKey = (apiKey || envKey || DEFAULT_NEOXR_KEY).trim().replace(/^["']|["']$/g, '');

  const neoRes = await fetch(`${NEOXR_BASE_URL}/pin?url=${encodeURIComponent(url)}&apikey=${encodeURIComponent(neoKey)}`, {
    headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36' },
    signal: AbortSignal.timeout(8000)
  });
  if (!neoRes.ok) {
    if (neoRes.status === 401 || neoRes.status === 403) markNeoxrKeyLimited(apiKey, true);
    throw new Error(`Server 1 Pinterest HTTP ${neoRes.status}`);
  }
  const neoJson = await neoRes.json();
  if (!neoJson || !neoJson.status || !neoJson.data) {
    const msg = String(neoJson?.msg || neoJson?.message || '');
    if (isQuotaOrKeyMessage(msg)) markNeoxrKeyLimited(apiKey, true);
    throw new Error(msg || 'Server 1 tidak dapat menemukan media Pinterest.');
  }

  const d = neoJson.data;
  if (d.title) title = d.title;
  if (d.author) author = d.author;
  if (d.thumbnail || d.cover) thumbnail = d.thumbnail || d.cover;

  const vidUrl = d.url || d.video || d.video_url || d.download;
  const isVid = vidUrl && (/\.mp4/i.test(vidUrl) || d.type === 'video');

  if (isVid && typeof vidUrl === 'string') {
    formats.push({
      id: 'nx-pin-vid-hd',
      quality: 'Video HD Pinterest (MP4)',
      resolution: 'HD',
      type: 'video',
      extension: 'mp4',
      url: vidUrl,
      isDirect: true,
      note: 'Video Pinterest MP4 (Server 1)'
    });
    formats.push({
      id: 'nx-pin-audio',
      quality: '320 kbps (Ekstrak Audio MP3)',
      resolution: 'Audio',
      type: 'audio',
      extension: 'mp3',
      url: vidUrl,
      isDirect: false,
      note: 'Audio musik pin'
    });
  }

  const photoUrl = d.image || d.photo || (!isVid ? d.url : undefined);
  if (photoUrl && typeof photoUrl === 'string' && photoUrl.startsWith('http')) {
    const origPhoto = photoUrl.replace(/\/(?:236x|474x|564x|736x)\//i, '/originals/');
    images = [origPhoto];
    formats.push({
      id: 'nx-pin-photo',
      quality: 'Ultra HD 4K Original (Resolusi Asli)',
      resolution: '4K Foto',
      type: 'photos',
      extension: origPhoto.endsWith('.png') ? 'png' : 'jpg',
      url: origPhoto,
      isDirect: true,
      note: 'Foto asli tanpa kompresi'
    });
    if (!thumbnail) thumbnail = origPhoto;
  }

  if (formats.length === 0) throw new Error('Format media tidak ditemukan di Server 1.');

  return {
    id: `pin-${Date.now()}`,
    url,
    platform: 'pinterest',
    title,
    author,
    thumbnail: thumbnail || (images[0] || ''),
    duration: 15,
    durationFormatted: '00:15',
    views: d.views ?? d.view_count,
    likes: d.likes ?? d.like_count ?? d.reaction_counts,
    comments: d.comments ?? d.comment_count,
    formats,
    images: images.length > 0 ? images : undefined,
    isPhotoSlide: images.length > 1,
    source: 'Server 1 Engine',
    createdAt: new Date().toISOString()
  };
}

async function scrapePinterest(rawUrl: string, apiKey?: string, serverMode: ServerMode = 'auto'): Promise<MediaMetadata> {
  const url = await resolveRedirectUrl(rawUrl);
  const keyLimited = isNeoxrKeyKnownLimited(apiKey);
  const preferS2 = serverMode === 'server2' || (serverMode === 'auto' && keyLimited);
  if (preferS2) {
    try {
      return await scrapePinterestServer2(url);
    } catch (err2) {
      if (serverMode === 'auto' && keyLimited) throw err2;
      console.warn('[Pinterest] Server 2 unavailable, failing over flexibly to Server 1:', err2);
      try {
        return await scrapePinterestServer1(url, apiKey);
      } catch (err1: any) {
        if (isQuotaOrKeyMessage(err1?.message)) throw err2;
        throw err1;
      }
    }
  }
  try {
    return await scrapePinterestServer1(url, apiKey);
  } catch (err) {
    console.warn('[Pinterest] Server 1 unavailable, failing over flexibly to Server 2:', err);
    return await scrapePinterestServer2(url);
  }
}


// ----------------- SPOTIFY METADATA & GENRE ENRICHER -----------------
async function enrichSpotifyMetadata(
  trackId: string,
  title: string,
  artist: string
): Promise<{ genre: string; album: string; releaseDate: string; highResCover?: string; embedPreview?: string; durationSec?: number }> {
  let genre = 'Pop';
  let album = '';
  let releaseDate = '';
  let highResCover: string | undefined = undefined;
  let embedPreview: string | undefined = undefined;
  let durationSec: number | undefined = undefined;

  // 1. Fetch official iTunes / Apple Music catalog API for accurate genre, album, and track duration info (real, non-mock data)
  try {
    const cleanSearchTitle = title.replace(/\s*-\s*.*$/, '').replace(/[\(\[].*?[\)\]]/g, '').trim();
    const query = encodeURIComponent(`${cleanSearchTitle} ${artist}`.trim());
    const res = await fetch(`https://itunes.apple.com/search?term=${query}&media=music&entity=song&limit=1`, {
      signal: AbortSignal.timeout(6000)
    });
    if (res.ok) {
      const data = await res.json();
      if (data.results && data.results[0]) {
        const item = data.results[0];
        if (item.primaryGenreName) genre = item.primaryGenreName;
        if (item.collectionName) album = item.collectionName;
        if (item.releaseDate) releaseDate = item.releaseDate.slice(0, 10);
        if (typeof item.trackTimeMillis === 'number' && item.trackTimeMillis > 0) {
          durationSec = Math.round(item.trackTimeMillis / 1000);
        }
      }
    }
  } catch (e) {
    console.warn('[Spotify] Genre lookup notice:', e);
  }

  // 2. Fetch Spotify Embed for official high-res cover, audio preview, duration, and track metadata
  if (trackId) {
    try {
      const embedUrl = `https://open.spotify.com/embed/track/${trackId}`;
      const embedRes = await fetch(embedUrl, {
        headers: {
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36',
          'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8'
        },
        signal: AbortSignal.timeout(7000)
      });
      if (embedRes.ok) {
        const html = await embedRes.text();
        const $ = cheerio.load(html);
        const nextDataJson = $('#__NEXT_DATA__').html();
        if (nextDataJson) {
          const nextData = JSON.parse(nextDataJson);
          const entity = nextData?.props?.pageProps?.state?.data?.entity;
          if (entity) {
            if (entity.coverArt?.sources?.[0]?.url) {
              highResCover = entity.coverArt.sources[0].url;
            }
            if (entity.audioPreview?.url) {
              embedPreview = entity.audioPreview.url;
            }
            if (!album && entity.album?.name) {
              album = entity.album.name;
            }
            if (!releaseDate && entity.releaseDate) {
              releaseDate = typeof entity.releaseDate === 'string'
                ? entity.releaseDate.slice(0, 10)
                : (entity.releaseDate?.isoString?.slice(0, 10) || '');
            }
            if (entity.duration && Number(entity.duration) > 0) {
              durationSec = Math.round(Number(entity.duration) / 1000);
            }
          }
        }
      }
    } catch (e) {
      console.warn('[Spotify] Embed metadata notice:', e);
    }
  }

  return { genre, album, releaseDate, highResCover, embedPreview, durationSec };
}

// ----------------- SPOTIFY SCRAPER -----------------
async function scrapeSpotify(rawUrl: string, apiKey?: string, serverMode: ServerMode = 'auto', skipS2Retry = false): Promise<MediaMetadata> {
  const trimmed = rawUrl.trim();

  // Extract entity type and ID: track, playlist, album, episode
  const match = trimmed.match(/(?:spotify\.com\/(?:intl-[a-z]+\/)?(track|playlist|album|episode)\/([a-zA-Z0-9]+)|spotify\.link\/([a-zA-Z0-9]+))/i);
  let entityType = match?.[1]?.toLowerCase() || 'track';
  let entityId = match?.[2] || '';

  // If short spotify.link, resolve it first
  if (trimmed.includes('spotify.link')) {
    try {
      const resolved = await resolveRedirectUrl(trimmed);
      const subMatch = resolved.match(/(?:spotify\.com\/(?:intl-[a-z]+\/)?(track|playlist|album|episode)\/([a-zA-Z0-9]+))/i);
      if (subMatch) {
        entityType = subMatch[1].toLowerCase();
        entityId = subMatch[2];
      }
    } catch {}
  }

  const isPlaylist = entityType === 'playlist' || entityType === 'album';

  // Server 2 mode (or Auto when Playlist or Server 1 quota exhausted): use keyless Server 2 first, with flexible S1 fallback
  if (serverMode === 'server2' || (serverMode === 'auto' && !skipS2Retry && (isPlaylist || isNeoxrKeyKnownLimited(apiKey)))) {
    try {
      return await scrapeSpotifyServer2(trimmed);
    } catch (s2Err) {
      if (skipS2Retry || isPlaylist) throw s2Err;
      console.warn('[Spotify] Server 2 unavailable, failing over flexibly to Server 1:', s2Err);
      return await scrapeSpotify(trimmed, apiKey, 'server1', true);
    }
  }

  const envKey = ((typeof process !== 'undefined' && process.env ? process.env.NEOXR_API_KEY : undefined) || DEFAULT_NEOXR_KEY).trim().replace(/^["']|["']$/g, '');
  const neoKey = (apiKey || envKey || DEFAULT_NEOXR_KEY).trim().replace(/^["']|["']$/g, '');

  let title = 'Spotify Music';
  let author = 'Spotify Artist';
  let thumbnail = '';
  let duration = 0;
  let previewUrl = '';
  let fullDownloadUrl = '';
  const tracks: AudioTrack[] = [];
  const formats: MediaFormat[] = [];

  // =========================================================================
  // STEP 1: Cek Server 1 (jika mode server1 atau auto)
  // =========================================================================
  let neoSucceeded = false;
  try {
    const neoEndpoint = `https://api.neoxr.eu/api/spotify?url=${encodeURIComponent(trimmed)}&apikey=${encodeURIComponent(neoKey)}`;
    const neoRes = await fetch(neoEndpoint, {
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
        'Accept': 'application/json'
      },
      signal: AbortSignal.timeout(10000)
    });

    if (neoRes.ok) {
      const neoJson = await neoRes.json();
      if (neoJson && (neoJson.status === true || neoJson.data)) {
        const d = neoJson.data?.data || neoJson.data;
        if (d && typeof d === 'object') {
          neoSucceeded = true;

          if (d.title) title = d.title;
          if (d.artist || d.author) author = d.artist || d.author;
          if (d.thumbnail || d.cover) thumbnail = d.thumbnail || d.cover;
          if (d.preview || d.preview_url) previewUrl = d.preview || d.preview_url;
          const candidateFullUrl = d.url || d.download || d.link;
          if (
            typeof candidateFullUrl === 'string' &&
            candidateFullUrl.startsWith('http') &&
            !candidateFullUrl.includes('mp3-preview') &&
            !candidateFullUrl.includes('mzstatic.com')
          ) {
            fullDownloadUrl = candidateFullUrl;
          }

          // Parse duration
          if (typeof d.duration === 'string' && d.duration.includes(':')) {
            const parts = d.duration.split(':').map((p: string) => Number(p.trim()));
            if (parts.length === 2 && !isNaN(parts[0]) && !isNaN(parts[1])) {
              duration = parts[0] * 60 + parts[1];
            } else if (parts.length === 3 && !isNaN(parts[0]) && !isNaN(parts[1]) && !isNaN(parts[2])) {
              duration = parts[0] * 3600 + parts[1] * 60 + parts[2];
            }
          } else if (typeof d.duration === 'number') {
            duration = d.duration > 1000 ? Math.round(d.duration / 1000) : d.duration;
          }

          // Clean title if Neo returns "Song Title - Artist"
          if (title.includes(' - ') && author && title.toLowerCase().includes(author.toLowerCase())) {
            const parts = title.split(' - ');
            if (parts[1].trim().toLowerCase() === author.trim().toLowerCase()) {
              title = parts[0].trim();
            }
          }
        }
      } else if (neoJson?.msg && isQuotaOrKeyMessage(String(neoJson.msg))) {
        markNeoxrKeyLimited(apiKey, true);
      }
    } else if (neoRes.status === 401 || neoRes.status === 403) {
      markNeoxrKeyLimited(apiKey, true);
    }
  } catch (neoErr: any) {
    console.warn('[Spotify Engine] Server 1 API check notice:', neoErr?.message || neoErr);
  }

  // Flexibly fail over to Server 2 whenever Server 1 did not yield a full track URL (or playlist/album)
  if (!neoSucceeded || !fullDownloadUrl || isPlaylist) {
    if (!skipS2Retry) {
      return await scrapeSpotifyServer2(trimmed);
    }
    throw new Error('Gagal mengekstrak media Spotify.');
  }


  // =========================================================================
  // STEP 2: Lengkapi Metadata Resmi (Genre, Album, Cover HD, Pratinjau Audio, Durasi Asli)
  // =========================================================================
  const { genre, album, releaseDate, highResCover, embedPreview, durationSec: enrichedDuration } = await enrichSpotifyMetadata(
    entityId,
    title,
    author
  );

  if ((!duration || duration <= 35) && enrichedDuration && enrichedDuration > 0) {
    duration = enrichedDuration;
  }
  if (highResCover && (!thumbnail || thumbnail.includes('b273'))) {
    thumbnail = highResCover;
  }
  if (!previewUrl && embedPreview) {
    previewUrl = embedPreview;
  }

  // =========================================================================
  // STEP 3: Fallback ke Spotify Web API resmi jika Neo gagal atau tidak ada data
  // =========================================================================
  if (!neoSucceeded || !thumbnail || !title || title === 'Spotify Music') {
    try {
      const embedUrl = `https://open.spotify.com/embed/${entityType}/${entityId}`;
      const response = await fetch(embedUrl, {
        headers: {
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
          'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8'
        },
        signal: AbortSignal.timeout(8000)
      });

      if (response.ok) {
        const html = await response.text();
        const $ = cheerio.load(html);
        const nextDataJson = $('#__NEXT_DATA__').html();

        if (nextDataJson) {
          const nextData = JSON.parse(nextDataJson);
          const entity = nextData?.props?.pageProps?.state?.data?.entity;

          if (entity) {
            title = entity.title || entity.name || title;
            author = entity.subtitle || entity.authors || entity.artist || author;
            thumbnail = entity.coverArt?.sources?.[0]?.url || thumbnail;
            if (!previewUrl && entity.audioPreview?.url) {
              previewUrl = entity.audioPreview.url;
            }
            if (entity.duration) {
              duration = Math.round(Number(entity.duration) / 1000);
            }

            // If playlist
            if (Array.isArray(entity.trackList) && entity.trackList.length > 0) {
              entity.trackList.forEach((t: any, idx: number) => {
                const tTitle = t.title || `Track ${idx + 1}`;
                const tArtist = t.subtitle || author;
                const durMs = Number(t.duration) || 0;
                const durSecs = Math.round(durMs / 1000);
                const tPreview = t.audioPreview?.url || '';
                const tId = t.uri?.replace('spotify:track:', '') || t.id || '';
                const cUrl = tId ? `https://open.spotify.com/track/${tId}` : trimmed;

                tracks.push({
                  id: tId || `sp-${idx}`,
                  title: tTitle,
                  artist: tArtist,
                  album: album || title,
                  genre,
                  releaseDate,
                  thumbnail: entity.coverArt?.sources?.[0]?.url || thumbnail,
                  duration: durSecs,
                  durationFormatted: formatDuration(durSecs),
                  url: cUrl,
                  previewUrl: tPreview || undefined,
                  filesize: '~ 8.5 MB'
                });
              });
            }
          }
        }
      }
    } catch (fbErr: any) {
      console.warn('[Spotify Engine] Fallback embed notice:', fbErr?.message || fbErr);
    }
  }

  // Fallback oEmbed jika masih belum ada thumbnail
  if (!thumbnail) {
    try {
      const oRes = await fetch(`https://open.spotify.com/oembed?url=${encodeURIComponent(trimmed)}`, {
        signal: AbortSignal.timeout(5000)
      });
      if (oRes.ok) {
        const odata = await oRes.json();
        if (odata.title && (!title || title === 'Spotify Music')) title = odata.title;
        if (odata.thumbnail_url) thumbnail = odata.thumbnail_url;
      }
    } catch {}
  }

  const finalDurationSec = duration || 210;
  const estSizeMb = (kbps: number) => `~ ${Math.max(0.8, +((finalDurationSec * kbps) / 8 / 1024).toFixed(1))} MB`;

  // Track item single
  if (tracks.length === 0) {
    tracks.push({
      id: entityId || `sp-${Date.now()}`,
      title,
      artist: author,
      album: album || title,
      genre,
      releaseDate,
      thumbnail,
      duration: finalDurationSec,
      durationFormatted: formatDuration(finalDurationSec),
      url: (fullDownloadUrl && !fullDownloadUrl.includes('mp3-preview') && !fullDownloadUrl.includes('mzstatic.com')) ? fullDownloadUrl : trimmed,
      previewUrl: previewUrl || undefined,
      filesize: estSizeMb(320)
    });
  }

  // =========================================================================
  // STEP 4: Bangun Format Unduhan MP3 melalui Neo/Server 2 dengan ID3 Metadata & Cover
  // =========================================================================
  const directMp3Url =
    fullDownloadUrl && !fullDownloadUrl.includes('mp3-preview') && !fullDownloadUrl.includes('mzstatic.com')
      ? fullDownloadUrl
      : trimmed;

  formats.push({
    id: 'sp-neo-mp3-320',
    quality: '320 kbps (MP3 • Metadata & Cover Tertanam)',
    resolution: '320 kbps',
    type: 'audio',
    extension: 'mp3',
    url: directMp3Url,
    isDirect: true,
    filesize: estSizeMb(320),
    note: `Audio MP3 Asli dengan ID3 Cover & Genre ${genre}`
  });

  formats.push({
    id: 'sp-neo-mp3-256',
    quality: '256 kbps (MP3 Kualitas Tinggi)',
    resolution: '256 kbps',
    type: 'audio',
    extension: 'mp3',
    url: directMp3Url,
    isDirect: true,
    filesize: estSizeMb(256),
    note: 'Bitrate tinggi 256 kbps jernih'
  });

  formats.push({
    id: 'sp-neo-mp3-128',
    quality: '128 kbps (Standar MP3 • Hemat Kuota)',
    resolution: '128 kbps',
    type: 'audio',
    extension: 'mp3',
    url: directMp3Url,
    isDirect: true,
    filesize: estSizeMb(128),
    note: 'Ukuran file lebih ringan'
  });

  return {
    id: `spotify-${entityId || Date.now()}`,
    url: trimmed,
    platform: 'spotify',
    title: isPlaylist ? (title.toLowerCase().includes('playlist') || title.toLowerCase().includes('album') ? title : `Playlist - ${title}`) : title,
    author,
    thumbnail: thumbnail || (tracks[0]?.thumbnail || ''),
    genre,
    album: album || 'Spotify Single',
    releaseDate,
    previewUrl: previewUrl || tracks[0]?.previewUrl || '',
    duration: duration || tracks[0]?.duration || 210,
    durationFormatted: formatDuration(duration || tracks[0]?.duration || 210),
    formats,
    tracks,
    isAudioPlaylist: isPlaylist && tracks.length > 1,
    source: neoSucceeded ? 'Server 1 Spotify Engine' : 'Spotify Official Web Engine',
    createdAt: new Date().toISOString()
  };
}

// ----------------- TERABOX SCRAPER (Flexible S1 <-> Keyless S2 Multi-Source + Cache) -----------------
const teraboxResultCache = new Map<string, { data: MediaMetadata; expiresAt: number }>();
const inFlightTerabox = new Map<string, Promise<MediaMetadata>>();
const TERABOX_CACHE_TTL_MS = 90_000;

async function scrapeTerabox(url: string, apiKey?: string, serverMode: ServerMode = 'auto', forceRefresh = false): Promise<MediaMetadata> {
  const target = await resolveRedirectUrl(url);
  const envKey = ((typeof process !== 'undefined' && process.env ? process.env.NEOXR_API_KEY : undefined) || DEFAULT_NEOXR_KEY).trim().replace(/^["']|["']$/g, '');
  const key = (apiKey || envKey || DEFAULT_NEOXR_KEY).trim().replace(/^["']|["']$/g, '');

  const surlMatch = target.match(/(?:surl=|\/s\/)([a-zA-Z0-9_-]+)/i);
  const fullSurl = surlMatch ? surlMatch[1] : '';
  const strippedSurl = fullSurl.replace(/^1(?=[A-Za-z0-9_-]{8,})/, '');
  const canonicalShareUrl = fullSurl ? `https://terabox.com/s/${fullSurl}` : target;
  const altShareUrl = fullSurl ? `https://www.1024terabox.com/sharing/link?surl=${fullSurl}` : '';

  const cacheKey = canonicalShareUrl;
  const cachedEntry = !forceRefresh ? teraboxResultCache.get(cacheKey) : undefined;
  if (cachedEntry && Date.now() < cachedEntry.expiresAt) {
    return cachedEntry.data;
  }

  const pendingReq = !forceRefresh ? inFlightTerabox.get(cacheKey) : undefined;
  if (pendingReq) {
    return pendingReq;
  }

  const runExtraction = async (): Promise<MediaMetadata> => {
    let rawItems: any[] = [];
    let sourceEngine = 'TeraBox Cloud Engine';

    // Background metadata lookup from TeraBox official shorturlinfo (fast & reliable for thumbnail/size/filename)
    const metaPromise = (async (): Promise<any[]> => {
      if (!fullSurl) return [];
      const surlVariants = strippedSurl && strippedSurl !== fullSurl ? [fullSurl, strippedSurl] : [fullSurl];
      const infoHosts = ['https://www.1024terabox.com', 'https://www.terabox.app'];
      for (const host of infoHosts) {
        for (const s of surlVariants) {
          try {
            const infoRes = await fetch(`${host}/api/shorturlinfo?app_id=250528&shorturl=${encodeURIComponent(s)}&root=1`, {
              headers: {
                'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
                'Referer': `${host}/`
              },
              signal: AbortSignal.timeout(5000)
            });
            if (infoRes.ok) {
              const infoJson = await infoRes.json();
              if (infoJson?.errno === 0 && Array.isArray(infoJson.list) && infoJson.list.length > 0) {
                return infoJson.list.filter((it: any) => it && it.isdir !== 1 && it.isdir !== '1');
              }
            }
          } catch {}
        }
      }
      return [];
    })();

    const tryNeoxrTerabox = async (): Promise<any[]> => {
      try {
        const endpoint = `${NEOXR_BASE_URL}/terabox?url=${encodeURIComponent(target)}&apikey=${encodeURIComponent(key)}`;
        const response = await fetch(endpoint, {
          headers: {
            'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
            'Accept': 'application/json'
          },
          signal: AbortSignal.timeout(8000)
        });

        if (response.ok) {
          const json = await response.json();
          if (json && (json.status || json.data)) {
            const candidates = Array.isArray(json.data)
              ? json.data
              : Array.isArray(json.data?.data)
                ? json.data.data
                : Array.isArray(json.data?.list)
                  ? json.data.list
                  : Array.isArray(json.data?.files)
                    ? json.data.files
                    : [json.data];
            const found = candidates.filter((it: any) => it && (it.dlink || it.url || it.download));
            if (found.length > 0) return found;
          } else if (json?.msg && isQuotaOrKeyMessage(String(json.msg))) {
            markNeoxrKeyLimited(apiKey, true);
          }
        } else if (response.status === 401 || response.status === 403) {
          markNeoxrKeyLimited(apiKey, true);
        }
      } catch (neoErr) {
        console.warn('[TeraBox] Server 1 attempt skipped:', neoErr);
      }
      return [];
    };

    const tryWdzoneTerabox = async (): Promise<any[]> => {
      const shareUrls = Array.from(new Set([canonicalShareUrl, altShareUrl, target].filter((u) => /^https?:\/\//i.test(u))));
      for (let attempt = 0; attempt < 5; attempt++) {
        const shareUrl = shareUrls[attempt % shareUrls.length];
        try {
          const wdRes = await fetch(`https://wdzone-terabox-api.vercel.app/api?url=${encodeURIComponent(shareUrl)}`, {
            headers: {
              'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
              'Accept': 'application/json'
            },
            signal: AbortSignal.timeout(9000)
          });
          if (wdRes.ok) {
            const wdJson = await wdRes.json();
            const infoArr = wdJson?.['📜 Extracted Info'] || wdJson?.extracted_info || wdJson?.data;
            if (Array.isArray(infoArr) && infoArr.length > 0) {
              const mapped = infoArr
                .map((entry: any, i: number) => {
                  const direct =
                    entry?.['🔽 Direct Download Link'] ||
                    entry?.direct_link ||
                    entry?.dlink ||
                    entry?.download_link ||
                    entry?.url;
                  if (typeof direct !== 'string' || !direct.startsWith('http')) return null;
                  const thumbObj = entry?.['🖼️ Thumbnails'] || entry?.thumbnails || {};
                  const thumbUrl =
                    (typeof entry?.['🖼️ Thumbnail'] === 'string' && entry['🖼️ Thumbnail']) ||
                    (typeof thumbObj === 'object' && (thumbObj['850x580'] || thumbObj['360x270'] || Object.values(thumbObj).find((v) => typeof v === 'string'))) ||
                    '';
                  return {
                    fs_id: `wd-${i}`,
                    server_filename: entry?.['📂 Title'] || entry?.title || entry?.file_name || `TeraBox_File_${i + 1}.mp4`,
                    size: entry?.['📏 Size'] || entry?.size || undefined,
                    dlink: direct,
                    thumbnail: typeof thumbUrl === 'string' ? thumbUrl : ''
                  };
                })
                .filter(Boolean);
              if (mapped.length > 0) return mapped;
            }
          }
        } catch {}
        if (attempt < 4) {
          await new Promise((r) => setTimeout(r, 350 + attempt * 150));
        }
      }
      return [];
    };

    const tryPublicShareList = async (): Promise<any[]> => {
      if (!fullSurl) return [];
      const surlVariants = strippedSurl && strippedSurl !== fullSurl ? [fullSurl, strippedSurl] : [fullSurl];
      const hosts = ['https://www.1024terabox.com', 'https://www.terabox.app'];
      for (const host of hosts) {
        for (const s of surlVariants) {
          try {
            const cloudRes = await fetch(`${host}/share/list?shorturl=${encodeURIComponent(s)}&root=1`, {
              headers: {
                'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
                'Referer': `${host}/`
              },
              signal: AbortSignal.timeout(7000)
            });
            if (cloudRes.ok) {
              const cJson = await cloudRes.json();
              if (cJson.errno === 0 && Array.isArray(cJson.list)) {
                const found = cJson.list.filter((it: any) => it && (it.dlink || it.url || it.download) && it.isdir !== 1 && it.isdir !== '1');
                if (found.length > 0) return found;
              }
            }
          } catch {}
        }
      }
      return [];
    };

    const verifyDirectDlink = async (dlinkUrl: string): Promise<boolean> => {
      try {
        const probeRes = await fetch(dlinkUrl, {
          headers: {
            'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
            'Range': 'bytes=0-15'
          },
          signal: AbortSignal.timeout(3500)
        });
        if (probeRes.ok) {
          const ct = (probeRes.headers.get('content-type') || '').toLowerCase();
          try { await probeRes.body?.cancel(); } catch {}
          if (!ct.includes('text/html') && !ct.includes('text/plain') && !ct.includes('application/json')) {
            return true;
          }
        } else {
          try { await probeRes.body?.cancel(); } catch {}
        }
      } catch {}
      return false;
    };

    const tryNativeTeraboxHls = async (): Promise<any[]> => {
      if (!fullSurl) return [];
      const surlVariants = strippedSurl && strippedSurl !== fullSurl ? [fullSurl, strippedSurl] : [fullSurl];
      const hosts = ['https://www.1024terabox.com', 'https://www.terabox.app', 'https://www.freeterabox.com'];

      for (const host of hosts) {
        try {
          const pageRes = await fetch(`${host}/sharing/link?surl=${encodeURIComponent(fullSurl)}`, {
            headers: {
              'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.0.0 Safari/537.36',
              'Accept': 'text/html,application/xhtml+xml'
            },
            signal: AbortSignal.timeout(6500)
          });
          if (!pageRes.ok) continue;
          const setCookies = typeof pageRes.headers.getSetCookie === 'function'
            ? pageRes.headers.getSetCookie()
            : [pageRes.headers.get('set-cookie')].filter((c): c is string => Boolean(c));
          const cookieHeader = setCookies.map((c) => c.split(';')[0]).filter(Boolean).join('; ');
          const html = await pageRes.text();
          let decodedEval = html;
          const evalM = html.match(/decodeURIComponent\(`([^`]+)`\)/);
          if (evalM?.[1]) {
            try { decodedEval = decodeURIComponent(evalM[1]); } catch {}
          }
          const jsToken =
            decodedEval.match(/fn\("([A-F0-9]{32,})"\)/i)?.[1] ||
            html.match(/fn\(%22([A-F0-9]{32,})%22\)/i)?.[1] ||
            '';

          for (const s of surlVariants) {
            try {
              const infoRes = await fetch(`${host}/api/shorturlinfo?app_id=250528&shorturl=${encodeURIComponent(s)}&root=1`, {
                headers: {
                  'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
                  ...(cookieHeader ? { 'Cookie': cookieHeader } : {}),
                  'Referer': `${host}/`
                },
                signal: AbortSignal.timeout(6000)
              });
              if (!infoRes.ok) continue;
              const infoJson = await infoRes.json();
              if (
                infoJson?.errno !== 0 ||
                !infoJson.uk ||
                !infoJson.shareid ||
                !infoJson.sign ||
                !infoJson.timestamp ||
                !Array.isArray(infoJson.list)
              ) {
                continue;
              }

              const filesList = infoJson.list.filter((it: any) => it && it.isdir !== 1 && it.isdir !== '1');
              const resolvedItems: any[] = [];
              for (const item of filesList) {
                const filename = String(item.server_filename || item.filename || '');
                if (item.dlink && typeof item.dlink === 'string' && item.dlink.startsWith('http')) {
                  resolvedItems.push(item);
                  continue;
                }
                if (detectTeraboxFileType(filename) !== 'video' || !item.fs_id) continue;

                for (const streamType of ['M3U8_AUTO_720', 'M3U8_AUTO_480', 'M3U8_AUTO_360']) {
                  try {
                    const streamUrl =
                      `${host}/share/streaming?app_id=250528` +
                      `&uk=${encodeURIComponent(String(infoJson.uk))}` +
                      `&shareid=${encodeURIComponent(String(infoJson.shareid))}` +
                      `&type=${streamType}` +
                      `&fid=${encodeURIComponent(String(item.fs_id))}` +
                      `&sign=${encodeURIComponent(String(infoJson.sign))}` +
                      `&timestamp=${encodeURIComponent(String(infoJson.timestamp))}` +
                      (jsToken ? `&jsToken=${encodeURIComponent(jsToken)}` : '') +
                      `&esl=1&isplayer=1&ehps=1&clienttype=0&channel=dubox&web=1`;
                    const sRes = await fetch(streamUrl, {
                      headers: {
                        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
                        ...(cookieHeader ? { 'Cookie': cookieHeader } : {}),
                        'Referer': `${host}/sharing/link?surl=${encodeURIComponent(fullSurl)}`
                      },
                      signal: AbortSignal.timeout(6000)
                    });
                    if (!sRes.ok) continue;
                    const m3u8Text = await sRes.text();
                    if (m3u8Text.includes('#EXTM3U')) {
                      resolvedItems.push({
                        ...item,
                        dlink: streamUrl,
                        bytes: item.size ? Number(item.size) : undefined
                      });
                      break;
                    }
                  } catch {}
                }
              }
              if (resolvedItems.length > 0) return resolvedItems;
            } catch {}
          }
        } catch {}
      }
      return [];
    };

    const keyLimited = isNeoxrKeyKnownLimited(apiKey);
    const shouldTryS1First = serverMode === 'server1' || (serverMode === 'auto' && !keyLimited);
    let triedS1 = false;

    if (shouldTryS1First) {
      const s1Items = await tryNeoxrTerabox();
      triedS1 = true;
      if (s1Items.length > 0 && (await verifyDirectDlink(s1Items[0].dlink || s1Items[0].url || s1Items[0].download))) {
        rawItems = s1Items;
        sourceEngine = 'Server 1 TeraBox Engine';
      }
    }

    if (rawItems.length === 0) {
      rawItems = await tryNativeTeraboxHls();
      if (rawItems.length > 0) sourceEngine = 'Server 2 TeraBox Engine (Native Cloud)';
    }

    if (rawItems.length === 0) {
      const wdItems = await tryWdzoneTerabox();
      if (wdItems.length > 0 && (await verifyDirectDlink(wdItems[0].dlink))) {
        rawItems = wdItems;
        sourceEngine = 'Server 2 TeraBox Engine';
      }
    }

    if (rawItems.length === 0) {
      rawItems = await tryPublicShareList();
      if (rawItems.length > 0) sourceEngine = 'TeraBox Cloud Engine';
    }

    if (rawItems.length === 0 && !triedS1 && !keyLimited) {
      rawItems = await tryNeoxrTerabox();
      if (rawItems.length > 0) sourceEngine = 'Server 1 TeraBox Engine';
    }

    // Enrich thumbnail, exact byte size & filename from official shorturlinfo when available
    const metaList = await metaPromise;
    if (metaList.length > 0 && rawItems.length > 0) {
      rawItems = rawItems.map((it, idx) => {
        const m = metaList[idx] || metaList.find((x: any) => x?.server_filename && x.server_filename === it.server_filename);
        if (!m) return it;
        return {
          ...it,
          fs_id: it.fs_id && !String(it.fs_id).startsWith('wd-') ? it.fs_id : (m.fs_id || it.fs_id),
          server_filename: m.server_filename || it.server_filename,
          bytes: it.bytes || (m.size ? Number(m.size) : undefined),
          thumbs: it.thumbs || m.thumbs
        };
      });
    }

    if (rawItems.length === 0) {
      throw new Error('Gagal mengekstrak berkas dari link TeraBox. Pastikan tautan masih aktif dan tidak diberi proteksi kata sandi.');
    }

    const files: TeraboxFile[] = rawItems.map((item: any, idx: number) => {
      const filename = item.server_filename || item.filename || item.name || item.path?.replace(/^\//, '') || `TeraBox_File_${idx + 1}.mp4`;
      const ext = (filename.split('.').pop() || 'mp4').toLowerCase();
      const directUrl = item.dlink || item.url || item.download;
      const thumb = item.thumbs?.url3 || item.thumbs?.url2 || item.thumbs?.url1 || item.thumbs?.icon || item.thumbnail || '';
      const dur = typeof item.duration === 'number' ? item.duration : undefined;
      const sizeBytes = item.bytes ? Number(item.bytes) : (typeof item.size === 'number' ? item.size : undefined);
      const sizeLabel = typeof item.size === 'string' ? item.size : (sizeBytes ? formatBytes(sizeBytes) : undefined);

      return {
        id: String(item.fs_id || `tb-file-${idx}-${Date.now()}`),
        filename,
        size: sizeLabel,
        sizeBytes,
        extension: ext,
        thumbnail: thumb,
        duration: dur,
        durationFormatted: dur ? formatDuration(dur) : undefined,
        url: directUrl,
        mediaType: detectTeraboxFileType(filename)
      };
    }).filter((f) => Boolean(f.url));

    if (files.length === 0) {
      throw new Error('Link download langsung dari TeraBox tidak tersedia.');
    }

    const primaryFile = files[0];
    const formats: MediaFormat[] = files.map((file) => ({
      id: `tb-${file.id}`,
      quality: file.size ? `${file.filename} (${file.size})` : file.filename,
      resolution: file.extension.toUpperCase(),
      type: file.mediaType === 'audio' ? 'audio' : file.mediaType === 'photos' ? 'photos' : 'video',
      extension: (file.extension as any) || 'mp4',
      filesize: file.size,
      filesizeBytes: file.sizeBytes,
      url: file.url,
      isDirect: true,
      note: 'Unduh Langsung TeraBox (Direct Cloud)'
    }));

    const result: MediaMetadata = {
      id: `tb_${primaryFile.id}`,
      url: target,
      platform: 'terabox',
      title: primaryFile.filename,
      author: 'TeraBox Cloud',
      thumbnail: primaryFile.thumbnail || '',
      duration: primaryFile.duration,
      durationFormatted: primaryFile.durationFormatted,
      formats,
      files,
      source: sourceEngine,
      createdAt: new Date().toISOString()
    };

    if (teraboxResultCache.size >= 40) {
      const oldestKey = teraboxResultCache.keys().next().value;
      if (oldestKey) teraboxResultCache.delete(oldestKey);
    }
    teraboxResultCache.set(cacheKey, { data: result, expiresAt: Date.now() + TERABOX_CACHE_TTL_MS });
    return result;
  };

  const promise = runExtraction().finally(() => {
    inFlightTerabox.delete(cacheKey);
  });
  inFlightTerabox.set(cacheKey, promise);
  return promise;
}

// ----------------- NEOXR API SCRAPER (PRIMARY ENGINE) -----------------
async function scrapeNeoxr(targetUrl: string, platform: PlatformType, apiKey?: string): Promise<MediaMetadata> {
  const envKey = ((typeof process !== 'undefined' && process.env ? process.env.NEOXR_API_KEY : undefined) || DEFAULT_NEOXR_KEY).trim().replace(/^["']|["']$/g, '');
  const key = (apiKey || envKey || DEFAULT_NEOXR_KEY).trim().replace(/^["']|["']$/g, '');
  const keyParam = `&apikey=${encodeURIComponent(key)}`;
  const formats: MediaFormat[] = [];
  let title = `${platform.toUpperCase()} Media`;
  let author = 'Creator';
  let thumbnail = '';
  let duration = 0;
  let views: number | string | undefined = undefined;
  let likes: number | string | undefined = undefined;
  let comments: number | string | undefined = undefined;
  let songInfo: SongInfo | undefined = undefined;
  let images: string[] = [];
  let isPhotoSlide = false;
  let tracks: AudioTrack[] = [];
  let isAudioPlaylist = false;

  // Build exact endpoints verified on Neoxr
  const endpoints: string[] = [];
  switch (platform) {
    case 'youtube':
      endpoints.push(`${NEOXR_BASE_URL}/youtube?url=${encodeURIComponent(targetUrl)}&type=video&quality=720p${keyParam}`);
      endpoints.push(`${NEOXR_BASE_URL}/youtube?url=${encodeURIComponent(targetUrl)}&type=video&quality=480p${keyParam}`);
      endpoints.push(`${NEOXR_BASE_URL}/youtube?url=${encodeURIComponent(targetUrl)}&type=video&quality=360p${keyParam}`);
      break;
    case 'tiktok':
      endpoints.push(`${NEOXR_BASE_URL}/tiktok?url=${encodeURIComponent(targetUrl)}${keyParam}`);
      break;
    case 'facebook':
      endpoints.push(`${NEOXR_BASE_URL}/fb?url=${encodeURIComponent(targetUrl)}${keyParam}`);
      break;
    case 'instagram':
      endpoints.push(`${NEOXR_BASE_URL}/ig?url=${encodeURIComponent(targetUrl)}${keyParam}`);
      break;
    case 'pinterest':
      endpoints.push(`${NEOXR_BASE_URL}/pin?url=${encodeURIComponent(targetUrl)}${keyParam}`);
      break;
    case 'spotify':
      endpoints.push(`${NEOXR_BASE_URL}/spotify?url=${encodeURIComponent(targetUrl)}${keyParam}`);
      break;
    case 'terabox':
      endpoints.push(`${NEOXR_BASE_URL}/terabox?url=${encodeURIComponent(targetUrl)}${keyParam}`);
      break;
    default:
      throw new Error(`Platform ${platform} tidak didukung.`);
  }

  let json: any = null;
  let lastErr = '';

  for (const ep of endpoints) {
    try {
      const response = await fetch(ep, {
        headers: {
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
          'Accept': 'application/json'
        },
        signal: AbortSignal.timeout(5000)
      });

      if (!response.ok) {
        if (response.status === 401 || response.status === 403) markNeoxrKeyLimited(apiKey, true);
        lastErr = `HTTP ${response.status}`;
        continue;
      }

      const resText = await response.text();
      try {
        const parsed = JSON.parse(resText);
        if (parsed && (parsed.status === true || parsed.data)) {
          json = parsed;
          break;
        } else {
          lastErr = parsed?.msg || parsed?.message || 'Status respons Server 1 tidak valid';
          if (isQuotaOrKeyMessage(lastErr)) markNeoxrKeyLimited(apiKey, true);
        }
      } catch (parseErr: any) {
        lastErr = `JSON parse error: ${parseErr.message}`;
      }
    } catch (err: any) {
      lastErr = err.message || 'Gagal menghubungi Server 1';
    }
  }

  if (!json || !json.data) {
    throw new Error(json?.msg || json?.message || lastErr || 'Gagal mengekstrak dari Server 1.');
  }

  const rawData = json.data;
  const data = (typeof rawData === 'object' && rawData !== null && 'data' in rawData && typeof rawData.data === 'object' && !Array.isArray(rawData))
    ? rawData.data
    : rawData;

  // 1. YouTube handling
  if (platform === 'youtube') {
    title = data.filename?.replace(/\.[^/.]+$/, '') || data.title || 'YouTube Video';
    author = data.author || data.channel || 'YouTube Creator';
    thumbnail = data.thumbnail || data.cover || '';
    duration = Number(data.duration) || 0;

    const vidUrl = data.url || data.video || data.download || data.link || data.stream || data.mp4;
    const vidQuality = data.quality || '720p';
    if (vidUrl && typeof vidUrl === 'string') {
      formats.push({
        id: `nx-yt-video-${vidQuality}`,
        quality: `${vidQuality} HD (Unduhan Langsung Super Cepat)`,
        resolution: vidQuality,
        type: 'video',
        extension: 'mp4',
        filesize: data.size || data.filesize || undefined,
        url: vidUrl,
        isDirect: true,
        note: 'Streaming langsung Server 1 tanpa antrean'
      });
    }

    // Audio format from response or dedicated audio query
    try {
      const audioRes = await fetch(`${NEOXR_BASE_URL}/youtube?url=${encodeURIComponent(targetUrl)}&type=audio&quality=128kbps${keyParam}`, {
        signal: AbortSignal.timeout(5000)
      });
      if (audioRes.ok) {
        const aJson = await audioRes.json();
        const aData = aJson?.data?.data || aJson?.data;
        const aUrl = aData?.url || aData?.audio || aData?.download || aData?.link;
        if (aUrl && typeof aUrl === 'string') {
          formats.push({
            id: 'nx-yt-audio-128',
            quality: '128 kbps (Audio MP3 Langsung)',
            resolution: 'Audio',
            type: 'audio',
            extension: 'mp3',
            filesize: aData?.size || undefined,
            url: aUrl,
            isDirect: true,
            note: 'Audio MP3 Server 1 langsung tanpa antrean'
          });
        }
      }
    } catch {}
  }

  // 2. TikTok handling
  else if (platform === 'tiktok') {
    const d = Array.isArray(data) ? data[0] : data;
    title = d.caption || d.title || d.desc || 'TikTok Video';
    author = d.author?.nickname || d.author?.unique_id || d.author || 'TikTok Creator';
    thumbnail = d.thumbnail || d.cover || d.origin_cover || '';
    duration = Number(d.duration) || 0;
    views = d.play_count ?? d.views ?? d.stats?.playCount ?? json.views;
    likes = d.digg_count ?? d.likes ?? d.stats?.diggCount ?? json.likes;
    comments = d.comment_count ?? d.comments ?? d.stats?.commentCount ?? json.comments;
    songInfo = buildMetadataSongHint({
      rawTitle: d.music_info?.title || d.music_title,
      rawArtist: d.music_info?.author || d.music_author,
      rawCover: d.music_info?.cover,
      creatorHint: author
    });

    const rawImgs = d.photo || d.images || d.photos || d.slides;
    if (Array.isArray(rawImgs)) {
      images = rawImgs.filter((img: any) => typeof img === 'string' && img.startsWith('http'));
    }
    isPhotoSlide = images.length > 0;

    if (isPhotoSlide) {
      formats.push({
        id: 'nx-tt-photos-all',
        quality: images.length > 1 ? `Koleksi Foto (${images.length} Slide Gambar HD)` : 'Foto TikTok HD (Resolusi Asli)',
        resolution: 'HD Foto',
        type: 'photos',
        extension: 'jpg',
        url: images[0],
        isDirect: true,
        note: images.length > 1 ? `${images.length} foto resolusi penuh siap unduh` : 'Foto resolusi penuh siap unduh'
      });
      if (!thumbnail && images.length > 0) {
        thumbnail = images[0];
      }
    }

    const hdUrl = d.video_hd || d.hd || d.hdplay || d.video || d.nowm || d.play || d.url || d.download || d.link;
    const sdNoWmUrl = d.video || d.nowm || d.play || d.sd;
    const wmFallbackUrl = d.videoWM || d.video_wm || d.wm || d.watermark;
    const sdUrl = (sdNoWmUrl && sdNoWmUrl !== hdUrl) ? sdNoWmUrl : wmFallbackUrl;
    const isSdWatermarked = Boolean(sdUrl && sdUrl === wmFallbackUrl && sdUrl !== sdNoWmUrl);
    const audioUrl = d.audio || d.music || d.sound || d.audio_url || d.mp3;

    if (hdUrl && typeof hdUrl === 'string') {
      formats.push({
        id: 'nx-tt-hd',
        quality: '1080p FHD (Tanpa Watermark)',
        resolution: '1080p',
        type: 'video',
        extension: 'mp4',
        url: hdUrl,
        isDirect: true,
        note: 'Kualitas tertinggi tanpa watermark'
      });
    }

    if (sdUrl && typeof sdUrl === 'string' && sdUrl !== hdUrl) {
      formats.push({
        id: 'nx-tt-sd',
        quality: isSdWatermarked ? '720p HD (Dengan Watermark)' : '720p HD (Tanpa Watermark)',
        resolution: '720p',
        type: 'video',
        extension: 'mp4',
        url: sdUrl,
        isDirect: true,
        note: isSdWatermarked ? 'Format cadangan TikTok' : 'Format HD tanpa watermark'
      });
    }

    const audioSourceUrl = audioUrl && typeof audioUrl === 'string' ? audioUrl : (hdUrl || sdUrl || '');
    if (audioSourceUrl && typeof audioSourceUrl === 'string') {
      [
        { kbps: 320, id: 'nx-tt-audio', label: '320 kbps (Original Sound MP3)' },
        { kbps: 256, id: 'nx-tt-audio-256', label: '256 kbps (MP3 Kualitas Tinggi)' },
        { kbps: 128, id: 'nx-tt-audio-128', label: '128 kbps (MP3 Standar)' }
      ].forEach((aq) => {
        formats.push({
          id: aq.id,
          quality: aq.label,
          resolution: `${aq.kbps} kbps`,
          type: 'audio',
          extension: 'mp3',
          url: audioSourceUrl,
          isDirect: true,
          note: 'Audio musik TikTok'
        });
      });
    }
  }

  // 3. Facebook handling
  else if (platform === 'facebook') {
    title = data.title || 'Facebook Video';
    thumbnail = data.thumbnail || data.cover || '';

    if (Array.isArray(data)) {
      data.forEach((item: any, idx: number) => {
        const itemUrl = item.url || item.link || item.download || item;
        if (typeof itemUrl === 'string' && itemUrl.startsWith('http')) {
          const isHd = /hd|1080|720/i.test(item.quality || item.resolution || '');
          formats.push({
            id: `nx-fb-${idx}`,
            quality: isHd ? '720p / 1080p HD Video' : '360p / 480p SD Video',
            resolution: isHd ? '720p' : '360p',
            type: 'video',
            extension: 'mp4',
            url: itemUrl,
            isDirect: true,
            note: item.quality || (isHd ? 'High Definition' : 'Standard Definition')
          });
        }
      });
    } else if (typeof data === 'object') {
      const hd = data.video_hd || data.hd;
      const sd = data.video_sd || data.sd || data.video || data.url || data.download || data.link;

      if (hd && typeof hd === 'string') {
        formats.push({
          id: 'nx-fb-hd',
          quality: '1080p / 720p HD Video',
          resolution: '720p',
          type: 'video',
          extension: 'mp4',
          url: hd,
          isDirect: true,
          note: 'High Definition'
        });
      }
      if (sd && typeof sd === 'string' && sd !== hd) {
        formats.push({
          id: 'nx-fb-sd',
          quality: '360p / 480p SD Video',
          resolution: '360p',
          type: 'video',
          extension: 'mp4',
          url: sd,
          isDirect: true,
          note: 'Standard Definition'
        });
      }
    }

    if (formats.length > 0) {
      formats.push({
        id: 'nx-fb-audio',
        quality: '192 kbps (Ekstrak Audio MP3)',
        resolution: 'Audio',
        type: 'audio',
        extension: 'mp3',
        url: formats[0].url,
        isDirect: false,
        note: 'Dikonversi ke audio MP3'
      });
    }
  }

  // 4. Instagram handling
  else if (platform === 'instagram') {
    title = data.title || data.caption || 'Instagram Reel / Post';
    thumbnail = data.thumbnail || data.cover || '';

    const items = Array.isArray(data) ? data : [data];
    items.forEach((item: any, idx: number) => {
      const itemUrl = item.url || item.video || item.photo || item.image || item.download || item.link || item;
      if (typeof itemUrl === 'string' && itemUrl.startsWith('http')) {
        const isAudio = /\.(mp3|m4a)(\?|$)/i.test(itemUrl);
        const isImage = /\.(jpg|jpeg|png|webp)(\?|$)/i.test(itemUrl) || item.type === 'image';

        if (isImage) {
          images.push(itemUrl);
          formats.push({
            id: `nx-ig-photo-${idx}`,
            quality: `HD Foto Instagram #${idx + 1}`,
            resolution: 'HD Foto',
            type: 'photos',
            extension: 'jpg',
            url: itemUrl,
            isDirect: true,
            note: 'Foto Instagram Resolusi Penuh'
          });
        } else if (isAudio) {
          formats.push({
            id: `nx-ig-audio-${idx}`,
            quality: 'MP3 Audio Instagram',
            resolution: 'Audio',
            type: 'audio',
            extension: 'mp3',
            url: itemUrl,
            isDirect: true,
            note: 'Audio asli postingan'
          });
        } else {
          formats.push({
            id: `nx-ig-vid-${idx}`,
            quality: 'Video HD Instagram (MP4)',
            resolution: 'HD',
            type: 'video',
            extension: 'mp4',
            url: itemUrl,
            isDirect: true,
            note: 'Video Instagram MP4 (Server 1)'
          });
        }
      }
    });

    isPhotoSlide = images.length > 0;
    if (images.length > 0 && !thumbnail) {
      thumbnail = images[0];
    }

    if (formats.length > 0 && !formats.some((f) => f.type === 'audio')) {
      const vidFmt = formats.find((f) => f.type === 'video');
      if (vidFmt) {
        formats.push({
          id: 'nx-ig-audio',
          quality: '320 kbps (Ekstrak Audio MP3)',
          resolution: 'Audio',
          type: 'audio',
          extension: 'mp3',
          url: vidFmt.url,
          isDirect: false,
          note: 'Ekstrak audio dari video'
        });
      }
    }
  }

  // 5. Pinterest handling
  else if (platform === 'pinterest') {
    title = data.title || 'Pinterest Media';
    author = data.author || data.creator || 'Pinterest Creator';
    thumbnail = data.thumbnail || data.cover || '';

    const vidUrl = data.url || data.video || data.video_url || data.download || data.link;
    const isVid = vidUrl && (/\.mp4/i.test(vidUrl) || data.type === 'video');

    if (isVid && typeof vidUrl === 'string') {
      formats.push({
        id: 'nx-pin-video-hd',
        quality: 'Video HD Pinterest (MP4)',
        resolution: 'HD',
        type: 'video',
        extension: 'mp4',
        url: vidUrl,
        isDirect: true,
        note: 'Video Pinterest MP4 (Server 1)'
      });
      formats.push({
        id: 'nx-pin-audio',
        quality: '320 kbps (Ekstrak Audio MP3)',
        resolution: 'Audio',
        type: 'audio',
        extension: 'mp3',
        url: vidUrl,
        isDirect: false,
        note: 'Ekstrak audio pin'
      });
    }

    const photoUrl = data.image || data.photo || (!isVid ? data.url : undefined);
    if (photoUrl && typeof photoUrl === 'string' && photoUrl.startsWith('http')) {
      const origPhoto = photoUrl.replace(/\/(?:236x|474x|564x|736x)\//i, '/originals/');
      images = [origPhoto];
      formats.push({
        id: 'nx-pin-photo',
        quality: 'Ultra HD 4K Original (Resolusi Asli)',
        resolution: '4K Foto',
        type: 'photos',
        extension: origPhoto.endsWith('.png') ? 'png' : 'jpg',
        url: origPhoto,
        isDirect: true,
        note: 'Foto asli tanpa kompresi'
      });
      if (!thumbnail) thumbnail = origPhoto;
    }
  }

  // 6. TeraBox handling
  else if (platform === 'terabox') {
    const rawItems = Array.isArray(data) ? data : (data && Array.isArray(data.data) ? data.data : [data]);
    const fileItem = rawItems[0] || {};
    title = fileItem.server_filename || fileItem.filename || fileItem.path?.replace(/^\//, '') || 'TeraBox Media File';
    author = 'TeraBox Cloud';
    thumbnail = fileItem.thumbs?.url3 || fileItem.thumbs?.url2 || fileItem.thumbs?.url1 || fileItem.thumbs?.icon || '';
    duration = typeof fileItem.duration === 'number' ? fileItem.duration : 0;

    const directDownloadUrl = fileItem.dlink || fileItem.url || fileItem.download;
    const filename = fileItem.server_filename || fileItem.filename || 'file.mp4';
    const ext = (filename.split('.').pop() || 'mp4').toLowerCase();

    if (directDownloadUrl && typeof directDownloadUrl === 'string') {
      formats.push({
        id: `nx-tb-${fileItem.fs_id || Date.now()}`,
        quality: fileItem.size ? `Original (${fileItem.size})` : 'Download Langsung',
        resolution: fileItem.width && fileItem.height ? `${fileItem.width}x${fileItem.height}` : undefined,
        type: 'video',
        extension: (ext as any) || 'mp4',
        filesize: fileItem.size,
        filesizeBytes: fileItem.bytes ? Number(fileItem.bytes) : undefined,
        url: directDownloadUrl,
        isDirect: true,
        note: 'Tautan unduh langsung TeraBox'
      });
    }
  }

  // Fallback URL finder if specific fields were in a nested shape
  if (formats.length === 0) {
    const extracted = extractAllMediaUrls(data);
    if (extracted.videos.length > 0) {
      extracted.videos.forEach((vUrl, i) => {
        formats.push({
          id: `nx-deep-vid-${i}`,
          quality: 'HD Video',
          resolution: '720p',
          type: 'video',
          extension: 'mp4',
          url: vUrl,
          isDirect: true,
          note: 'Media stream Server 1'
        });
      });
    }
    if (extracted.audios.length > 0) {
      extracted.audios.forEach((aUrl, i) => {
        formats.push({
          id: `nx-deep-aud-${i}`,
          quality: 'Audio MP3',
          resolution: 'Audio',
          type: 'audio',
          extension: 'mp3',
          url: aUrl,
          isDirect: true,
          note: 'Audio stream Server 1'
        });
      });
    }
    if (extracted.images.length > 0 && formats.length === 0) {
      images = extracted.images;
      isPhotoSlide = true;
      formats.push({
        id: 'nx-deep-img-0',
        quality: `Koleksi Gambar (${images.length} Foto)`,
        resolution: 'HD Foto',
        type: 'photos',
        extension: 'jpg',
        url: images[0],
        isDirect: true,
        note: 'Foto resolusi tinggi'
      });
    }
  }

  if (formats.length === 0) {
    throw new Error('Server 1 tidak menghasilkan format unduhan yang valid.');
  }

  return {
    id: `server1-${Date.now()}`,
    url: targetUrl,
    platform,
    title,
    author,
    thumbnail: thumbnail || (images[0] || ''),
    duration,
    durationFormatted: formatDuration(duration),
    ...(views !== undefined ? { views } : {}),
    ...(likes !== undefined ? { likes } : {}),
    ...(comments !== undefined ? { comments } : {}),
    ...(songInfo ? { songInfo } : {}),
    formats,
    images: images.length > 0 ? images : undefined,
    isPhotoSlide,
    tracks,
    isAudioPlaylist,
    source: 'Server 1 Engine',
    createdAt: new Date().toISOString()
  };
}

// ----------------- MAIN EXTRACTOR DISPATCHER -----------------
export async function extractMedia(
  rawUrl: string,
  apiKey?: string,
  serverMode: ServerMode = 'auto',
  options?: { forceRefresh?: boolean }
): Promise<MediaMetadata> {
  let url = extractFirstHttpUrl(rawUrl);
  if (!url) {
    throw new Error('Masukkan URL video atau audio yang ingin diunduh.');
  }

  if (!/^https?:\/\//i.test(url)) {
    throw new Error('URL tidak valid. Pastikan tautan diawali dengan http:// atau https://');
  }

  // 1. Resolve short URLs to canonical URLs
  try {
    url = await resolveRedirectUrl(url);
  } catch (redirErr) {
    console.warn('[Engine] Redirect resolve notice:', redirErr);
  }

  const platform = detectPlatform(url);
  if (platform === 'unknown') {
    throw new Error('Platform tidak didukung. DownloaderZero mendukung YouTube, TikTok, Twitter (X), Facebook, Instagram, Pinterest, Spotify, dan TeraBox.');
  }

  const mode: ServerMode = serverMode || 'auto';

  // Twitter (X) uses free keyless Server 2 exclusively (Server 1 ignored for Twitter/X)
  const effectiveMode: ServerMode = platform === 'twitter' ? 'server2' : mode;

  switch (platform) {
    case 'youtube':
      return await scrapeYouTube(url, apiKey, effectiveMode);
    case 'tiktok':
      return await scrapeTikTok(url, apiKey, effectiveMode);
    case 'twitter':
      return await scrapeTwitterServer2(url);
    case 'facebook':
      return await scrapeFacebook(url, apiKey, effectiveMode);
    case 'instagram':
      return await scrapeInstagram(url, apiKey, effectiveMode);
    case 'pinterest':
      return await scrapePinterest(url, apiKey, effectiveMode);
    case 'spotify':
      return await scrapeSpotify(url, apiKey, effectiveMode);
    case 'terabox':
      return await scrapeTerabox(url, apiKey, effectiveMode, Boolean(options?.forceRefresh));
    default:
      throw new Error('Platform tidak didukung.');
  }
}

