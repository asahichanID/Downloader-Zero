import type { PlatformType, ServerMode, MediaFormat, MediaMetadata, AudioTrack, SongInfo } from '../types/index.ts';
import * as cheerio from 'cheerio';
import { extractTikTokPreview, resolveTikTokDownload, collectTikTokCandidateUrls } from './previewEngines/tiktokPreview.ts';
import { scrapeTikTokServer2, resolveTikTokServer2, extractFirstHttpUrl } from './server2/tiktok-s2.ts';
import { scrapeTwitterServer2 } from './server2/twitter-s2.ts';
import {
  scrapeYouTubeServer2,
  resolveYouTubeServer2,
  scrapeYouTubePost,
  isYouTubePostUrl,
  fetchYouTubePageEnrichment,
  isYouTubeMusicUrl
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
import {
  scrapeTeraboxServer2,
  resolveTeraboxServer2,
  extractTeraboxSurl,
  fetchTeraboxShortUrlMeta,
  verifyTeraboxDirectUrl,
  buildTeraboxMediaMetadata,
  getConfiguredTeraboxCookie
} from './server2/terabox-s2.ts';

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
  resolveFacebookServer2,
  scrapeTeraboxServer2,
  resolveTeraboxServer2,
  getConfiguredTeraboxCookie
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
  if (/(?:terabox\.com|terabox\.app|1024tera\.com|1024terabox\.com|teraboxapp\.com|teraboxlink\.com|terasharelink\.com|freeterabox\.com|4funbox\.com|mirrobox\.com|nephobox\.com|tibibox\.com|momerybox\.com)/i.test(trimmed)) {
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
    let trimmed = val
      .trim()
      .replace(/\s*(?:views?|likes?|comments?|reactions?|plays?|replies?|tayangan|suka|komentar|ditonton|x\s*ditonton)\s*$/i, '')
      .trim();
    if (!trimmed) return '—';
    const compactMatch = trimmed.match(/^(\d+(?:[.,]\d+)?)\s*([KMB])$/i);
    if (compactMatch) {
      const unit = compactMatch[2].toUpperCase();
      const rawNum = compactMatch[1].replace(',', '.');
      const parsed = Number(rawNum);
      if (!isNaN(parsed) && parsed >= 0) {
        return `${parsed.toFixed(1).replace(/\.0$/, '')}${unit}`;
      }
      return `${compactMatch[1]}${unit}`;
    }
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

  // Prioritize Server 2 free Ultra-HD keyless engine in both server2 and auto mode (fails over to S1 only if S2 errors)
  if ((serverMode === 'server2' || serverMode === 'auto') && !skipS2Retry) {
    try {
      return await scrapeYouTubeServer2(target);
    } catch (s2Err) {
      if (skipS2Retry || serverMode === 'server2') throw s2Err;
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

  // Emit ONLY authentic resolutions returned by Server 1 (never fabricate fake 4K/2K/1080p pointing to 720p)
  const authenticS1Entries: Array<{ label: string; format: string; res: string; note: string; url: string }> = [];
  if (direct720Url) {
    authenticS1Entries.push({
      label: '720p HD (Unduhan Cepat)',
      format: '720',
      res: '720p',
      note: 'Resolusi HD 720p langsung dari Server 1',
      url: direct720Url
    });
  }
  if (direct480Url) {
    authenticS1Entries.push({
      label: '480p Standard',
      format: '480',
      res: '480p',
      note: 'Resolusi SD 480p langsung dari Server 1',
      url: direct480Url
    });
  }
  if (direct360Url) {
    authenticS1Entries.push({
      label: '360p Ringan',
      format: '360',
      res: '360p',
      note: 'Resolusi 360p langsung dari Server 1',
      url: direct360Url
    });
  }

  authenticS1Entries.forEach((q) => {
    formats.push({
      id: `yt-${q.format}`,
      quality: q.label,
      resolution: q.res,
      type: 'video',
      extension: 'mp4',
      url: q.url,
      isDirect: Boolean(q.url),
      needsResolution: !Boolean(q.url),
      note: q.note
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

  const isYtMusic = isYouTubeMusicUrl(target);

  return {
    id: videoId || `yt-${Date.now()}`,
    url: target,
    platform: 'youtube',
    ...(isYtMusic ? { isYoutubeMusic: true } : {}),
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

  const spotifyBitrates = [
    { kbps: 64, quality: '64 kbps (MP3 Paling Ringan • Hemat Kuota)', note: 'Ukuran paling kecil & super cepat' },
    { kbps: 128, quality: '128 kbps (Standar MP3 • Hemat Kuota)', note: 'Ukuran file ringan untuk mobile' },
    { kbps: 192, quality: '192 kbps (MP3 Seimbang Jernih)', note: 'Kualitas & ukuran file seimbang' },
    { kbps: 256, quality: '256 kbps (MP3 Kualitas Tinggi)', note: 'Bitrate tinggi 256 kbps jernih' },
    { kbps: 320, quality: '320 kbps (MP3 • Metadata & Cover Tertanam)', note: `Audio MP3 Asli dengan ID3 Cover & Genre ${genre}` }
  ];

  spotifyBitrates.forEach(({ kbps, quality, note }) => {
    formats.push({
      id: `sp-neo-mp3-${kbps}`,
      quality,
      resolution: `${kbps} kbps`,
      type: 'audio',
      extension: 'mp3',
      url: directMp3Url,
      isDirect: true,
      filesize: estSizeMb(kbps),
      note
    });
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

// ----------------- TERABOX SCRAPER (Delegated to modular keyless server2/terabox-s2.ts + S1 Failover) -----------------
const teraboxS1Cache = new Map<string, { data: MediaMetadata; expiresAt: number }>();
const TERABOX_S1_CACHE_TTL_MS = 90_000;

async function scrapeTeraboxServer1(url: string, apiKey?: string, forceRefresh = false): Promise<MediaMetadata> {
  const envKey = ((typeof process !== 'undefined' && process.env ? process.env.NEOXR_API_KEY : undefined) || DEFAULT_NEOXR_KEY).trim().replace(/^["']|["']$/g, '');
  const key = (apiKey || envKey || DEFAULT_NEOXR_KEY).trim().replace(/^["']|["']$/g, '');
  const { fullSurl, strippedSurl, canonicalShareUrl } = extractTeraboxSurl(url);

  if (!forceRefresh) {
    const cached = teraboxS1Cache.get(canonicalShareUrl);
    if (cached && Date.now() < cached.expiresAt) {
      return cached.data;
    }
  }

  const metaPromise = fetchTeraboxShortUrlMeta(fullSurl, strippedSurl, url).catch(() => null);
  const endpoint = `${NEOXR_BASE_URL}/terabox?url=${encodeURIComponent(url)}&apikey=${encodeURIComponent(key)}`;
  const response = await fetch(endpoint, {
    headers: {
      'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
      'Accept': 'application/json'
    },
    signal: AbortSignal.timeout(8000)
  });

  if (!response.ok) {
    if (response.status === 401 || response.status === 403) markNeoxrKeyLimited(apiKey, true);
    throw new Error(`Server 1 TeraBox HTTP ${response.status}`);
  }

  const json = await response.json();
  if (!json || (!json.status && !json.data)) {
    const msg = String(json?.msg || json?.message || '');
    if (isQuotaOrKeyMessage(msg)) markNeoxrKeyLimited(apiKey, true);
    throw new Error(msg || 'Server 1 gagal mengekstrak tautan TeraBox.');
  }

  const candidates = Array.isArray(json.data)
    ? json.data
    : Array.isArray(json.data?.data)
      ? json.data.data
      : Array.isArray(json.data?.list)
        ? json.data.list
        : Array.isArray(json.data?.files)
          ? json.data.files
          : [json.data];

  let rawItems = candidates.filter((it: any) => it && (it.dlink || it.url || it.download));
  if (rawItems.length === 0) {
    throw new Error('Server 1 tidak menghasilkan tautan unduh TeraBox.');
  }

  const firstCandidates = Array.from(
    new Set([rawItems[0].dlink, rawItems[0].url, rawItems[0].download].filter((v): v is string => typeof v === 'string' && /^https?:\/\//i.test(v)))
  );
  let verifiedFieldUrl = '';
  for (const cand of firstCandidates) {
    if (await verifyTeraboxDirectUrl(cand)) {
      verifiedFieldUrl = cand;
      break;
    }
  }
  if (!verifiedFieldUrl) {
    throw new Error('Link langsung Server 1 TeraBox tidak valid atau kedaluwarsa.');
  }
  rawItems[0] = { ...rawItems[0], dlink: verifiedFieldUrl };

  const metaInfo = await metaPromise;
  if (metaInfo?.files && metaInfo.files.length > 0) {
    if (metaInfo.files.length > rawItems.length && rawItems.length <= 1) {
      throw new Error('Tautan folder/multi-file terdeteksi; beralih ke Server 2 untuk ekstraksi rekursif.');
    }
    rawItems = rawItems.map((it: any, idx: number) => {
      const m =
        metaInfo.files.find((x: any) => x?.fs_id && it?.fs_id && String(x.fs_id) === String(it.fs_id)) ||
        metaInfo.files.find((x: any) => x?.server_filename && x.server_filename === it.server_filename) ||
        metaInfo.files[idx];
      if (!m) return it;
      return {
        ...it,
        fs_id: it.fs_id && !String(it.fs_id).startsWith('wd-') ? it.fs_id : (m.fs_id || it.fs_id),
        server_filename: m.server_filename || it.server_filename,
        _folderPath: it._folderPath || m._folderPath,
        bytes: it.bytes || (m.size ? Number(m.size) : undefined),
        thumbs: it.thumbs || m.thumbs
      };
    });
  }

  const result = buildTeraboxMediaMetadata(url, rawItems, 'Server 1 TeraBox Engine', metaInfo?.shareTitle || '');
  if (teraboxS1Cache.size >= 40) {
    const oldestKey = teraboxS1Cache.keys().next().value;
    if (oldestKey) teraboxS1Cache.delete(oldestKey);
  }
  teraboxS1Cache.set(canonicalShareUrl, { data: result, expiresAt: Date.now() + TERABOX_S1_CACHE_TTL_MS });
  return result;
}

async function scrapeTerabox(url: string, apiKey?: string, serverMode: ServerMode = 'auto', forceRefresh = false): Promise<MediaMetadata> {
  const keyLimited = isNeoxrKeyKnownLimited(apiKey);
  const preferS2 = serverMode === 'server2' || (serverMode === 'auto' && keyLimited);

  if (preferS2) {
    try {
      return await scrapeTeraboxServer2(url, forceRefresh);
    } catch (err2) {
      if (serverMode === 'auto' && keyLimited) throw err2;
      if (serverMode === 'server2') throw err2;
      return await scrapeTeraboxServer1(url, apiKey, forceRefresh);
    }
  }

  try {
    return await scrapeTeraboxServer1(url, apiKey, forceRefresh);
  } catch {
    return await scrapeTeraboxServer2(url, forceRefresh);
  }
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
    const fbFirst = Array.isArray(data) ? data[0] : data;
    views = fbFirst?.views ?? fbFirst?.view_count ?? fbFirst?.video_view_count ?? json.views;
    likes = fbFirst?.likes ?? fbFirst?.like_count ?? fbFirst?.reactions ?? json.likes;
    comments = fbFirst?.comments ?? fbFirst?.comment_count ?? json.comments;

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
    const igFirst = Array.isArray(data) ? data[0] : data;
    views = igFirst?.play_count ?? igFirst?.video_view_count ?? igFirst?.view_count ?? igFirst?.views ?? json.views;
    likes = igFirst?.like_count ?? igFirst?.likes ?? json.likes;
    comments = igFirst?.comment_count ?? igFirst?.comments ?? json.comments;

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
    views = data.views ?? data.view_count ?? json.views;
    likes = data.likes ?? data.like_count ?? data.reaction_counts?.['1'] ?? data.repin_count ?? json.likes;
    comments = data.comments ?? data.comment_count ?? json.comments;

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

