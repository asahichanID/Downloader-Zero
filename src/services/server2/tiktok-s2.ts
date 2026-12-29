/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import type { MediaMetadata, MediaFormat } from '../../types/index.ts';
import { buildMetadataSongHint } from '../songHints.ts';
import { inspectMp4HeaderBytes, inspectTailMoovBytes } from '../../utils/mp4Compat.ts';

const tiktokShortUrlCache = new Map<string, { resolved: string; expiresAt: number }>();

// Helper formatting utilities
function formatBytes(bytes?: number): string {
  if (!bytes || bytes <= 0) return '';
  const k = 1024;
  const sizes = ['Bytes', 'KB', 'MB', 'GB'];
  const i = Math.floor(Math.log(bytes) / Math.log(k));
  return `${parseFloat((bytes / Math.pow(k, i)).toFixed(1))} ${sizes[i]}`;
}

function formatDuration(seconds?: number): string {
  if (!seconds || seconds <= 0) return '00:00';
  const s = Math.round(seconds);
  const hrs = Math.floor(s / 3600);
  const mins = Math.floor((s % 3600) / 60);
  const secs = s % 60;
  if (hrs > 0) {
    return `${hrs.toString().padStart(2, '0')}:${mins.toString().padStart(2, '0')}:${secs.toString().padStart(2, '0')}`;
  }
  return `${mins.toString().padStart(2, '0')}:${secs.toString().padStart(2, '0')}`;
}

export function extractFirstHttpUrl(rawInput: string): string {
  const trimmed = (rawInput || '').trim();
  const match = trimmed.match(/https?:\/\/[^\s<>"'`]+/i);
  if (!match) return trimmed;
  return match[0].replace(/[),.;!?]+$/, '');
}

export function cleanTikTokUrl(rawUrl: string): string {
  const extracted = extractFirstHttpUrl(rawUrl);
  try {
    const parsed = new URL(extracted);
    const cleanPath = parsed.pathname.replace(/\/+$/, '');
    return `${parsed.protocol}//${parsed.host}${cleanPath}`;
  } catch {
    return extracted.split('?')[0].split('#')[0];
  }
}

export function extractTikTokAwemeId(url: string): string {
  const match = url.match(/\/(?:video|photo)\/(\d{15,22})/i) || url.match(/[?&](?:item_id|aweme_id)=(\d{15,22})/i);
  return match?.[1] || '';
}

/**
 * Resolves shortlinks (vt.tiktok.com, vm.tiktok.com, /t/) to full canonical URLs with in-memory caching.
 */
export async function resolveTikTokShortUrl(rawUrl: string): Promise<string> {
  const extracted = extractFirstHttpUrl(rawUrl);
  if (!/(?:vt\.tiktok\.com|vm\.tiktok\.com|tiktok\.com\/t\/)/i.test(extracted)) {
    return extracted;
  }

  const cached = tiktokShortUrlCache.get(extracted);
  if (cached && Date.now() < cached.expiresAt) {
    return cached.resolved;
  }

  const storeShort = (resolved: string) => {
    if (tiktokShortUrlCache.size > 200) {
      const firstKey = tiktokShortUrlCache.keys().next().value;
      if (firstKey) tiktokShortUrlCache.delete(firstKey);
    }
    tiktokShortUrlCache.set(extracted, { resolved, expiresAt: Date.now() + 15 * 60 * 1000 });
    return resolved;
  };

  const mobileHeaders = {
    'User-Agent': 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Mobile/15E148 Safari/604.1',
    'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8'
  };

  try {
    const headRes = await fetch(extracted, {
      method: 'HEAD',
      redirect: 'follow',
      headers: mobileHeaders,
      signal: AbortSignal.timeout(3500)
    });
    if (headRes.url && headRes.url.startsWith('http') && !headRes.url.includes('/login')) {
      const cleaned = cleanTikTokUrl(headRes.url);
      if (cleaned.includes('tiktok.com') && !/(?:vt|vm)\.tiktok\.com/i.test(cleaned)) {
        return storeShort(cleaned);
      }
    }
  } catch {}

  try {
    const res = await fetch(extracted, {
      method: 'GET',
      redirect: 'follow',
      headers: { ...mobileHeaders, 'Range': 'bytes=0-0' },
      signal: AbortSignal.timeout(4500)
    });
    if (res.url && res.url.startsWith('http') && !res.url.includes('/login')) {
      const cleaned = cleanTikTokUrl(res.url);
      if (cleaned.includes('tiktok.com') && !/(?:vt|vm)\.tiktok\.com/i.test(cleaned)) {
        return storeShort(cleaned);
      }
    }
  } catch {}

  try {
    const manRes = await fetch(extracted, {
      method: 'GET',
      redirect: 'manual',
      headers: mobileHeaders,
      signal: AbortSignal.timeout(4000)
    });
    const loc = manRes.headers.get('location') || '';
    if (loc && loc.startsWith('http') && !loc.includes('/login')) {
      const cleaned = cleanTikTokUrl(loc);
      if (cleaned.includes('tiktok.com') && !/(?:vt|vm)\.tiktok\.com/i.test(cleaned)) {
        return storeShort(cleaned);
      }
    }
  } catch {}

  return extracted;
}

export interface TikTokVideoGear {
  bucket: number;
  resolution: string;
  width: number;
  height: number;
  url: string;
  size?: number;
  bitRate?: number;
  isH264: boolean;
  isCookieFree: boolean;
}

export interface TikWMData {
  id: string;
  title: string;
  cover?: string;
  origin_cover?: string;
  ai_dynamic_cover?: string;
  duration: number;
  play: string;        // 720p / SD no watermark
  hdplay?: string;     // 1080p / High-bitrate master no watermark
  wmplay?: string;     // with watermark
  size?: number;
  hd_size?: number;
  wm_size?: number;
  music?: string;      // MP3 audio
  music_info?: {
    id: string;
    title: string;
    author: string;
    play: string;
    cover?: string;
    duration?: number;
  };
  images?: string[];
  gears?: TikTokVideoGear[];
  play_count?: number;
  digg_count?: number;
  comment_count?: number;
  share_count?: number;
  author?: {
    id: string;
    unique_id: string;
    nickname: string;
    avatar: string;
  };
  _sourceEngine?: string;
}

interface TikWMResponse {
  code: number;
  msg: string;
  data?: TikWMData;
}

export interface TikTokResolveOptions {
  forceRefresh?: boolean;
  failedUrl?: string;
}

// Shared short-lived cache + global 1.15s pacer to eliminate TikWM "Free Api Limit: 1 request/second" failures
const TIKWM_CACHE_TTL_MS = 3 * 60 * 1000;
const TIKWM_MIN_INTERVAL_MS = 1150;
const TIKTOK_COOKIE_TTL_MS = 15 * 60 * 1000;
const tikwmDataCache = new Map<string, { data: TikWMData; expiresAt: number }>();
const inflightTikTokLookups = new Map<string, Promise<TikWMData>>();
const tiktokCdnCookieCache = new Map<string, { cookie: string; expiresAt: number }>();
const mp4CodecProbeCache = new Map<string, { verdict: 'h264' | 'unsafe' | 'unknown'; expiresAt: number }>();
let tikwmPaceChain: Promise<void> = Promise.resolve();
let lastTikwmRequestAt = 0;

function extractCookieHeaderFromResponse(res: globalThis.Response): string {
  const rawList: string[] = [];
  const headersAny = res.headers as any;
  if (typeof headersAny?.getSetCookie === 'function') {
    const arr = headersAny.getSetCookie();
    if (Array.isArray(arr)) rawList.push(...arr);
  }
  if (rawList.length === 0) {
    const single = res.headers.get('set-cookie');
    if (single) {
      rawList.push(...single.split(/,(?=\s*[A-Za-z0-9_.-]+=)/));
    }
  }
  const pairs: string[] = [];
  const seenNames = new Set<string>();
  for (const item of rawList) {
    const firstPart = String(item || '').split(';')[0]?.trim();
    if (!firstPart || !firstPart.includes('=')) continue;
    const eqIdx = firstPart.indexOf('=');
    const name = firstPart.slice(0, eqIdx).trim();
    if (!name || seenNames.has(name)) continue;
    seenNames.add(name);
    pairs.push(firstPart);
  }
  return pairs.join('; ');
}

function registerTikTokCdnCookies(targetUrl: string, cookieHeader: string): void {
  if (!targetUrl || !cookieHeader || !targetUrl.includes('webapp-prime.tiktok.com')) return;
  const expiresAt = Date.now() + TIKTOK_COOKIE_TTL_MS;
  tiktokCdnCookieCache.set(`url:${targetUrl}`, { cookie: cookieHeader, expiresAt });
  try {
    const parsed = new URL(targetUrl);
    tiktokCdnCookieCache.set(`host:${parsed.hostname.toLowerCase()}`, { cookie: cookieHeader, expiresAt });
  } catch {}
  if (tiktokCdnCookieCache.size > 120) {
    const now = Date.now();
    for (const [k, v] of tiktokCdnCookieCache.entries()) {
      if (now > v.expiresAt) tiktokCdnCookieCache.delete(k);
    }
  }
}

export function getTikTokCdnCookieForUrl(targetUrl: string): string {
  if (!targetUrl || !targetUrl.includes('webapp-prime.tiktok.com')) return '';
  const now = Date.now();
  const exact = tiktokCdnCookieCache.get(`url:${targetUrl}`);
  if (exact && now < exact.expiresAt) return exact.cookie;
  try {
    const host = new URL(targetUrl).hostname.toLowerCase();
    const byHost = tiktokCdnCookieCache.get(`host:${host}`);
    if (byHost && now < byHost.expiresAt) return byHost.cookie;
  } catch {}
  return '';
}

async function probeRemoteMp4CodecVerdict(targetUrl: string): Promise<'h264' | 'unsafe' | 'unknown'> {
  if (!targetUrl || !targetUrl.startsWith('http')) return 'unknown';
  const now = Date.now();
  const cached = mp4CodecProbeCache.get(targetUrl);
  if (cached && now < cached.expiresAt) return cached.verdict;

  const saveVerdict = (verdict: 'h264' | 'unsafe' | 'unknown'): 'h264' | 'unsafe' | 'unknown' => {
    if (mp4CodecProbeCache.size > 150) {
      const oldest = mp4CodecProbeCache.keys().next().value;
      if (oldest) mp4CodecProbeCache.delete(oldest);
    }
    mp4CodecProbeCache.set(targetUrl, { verdict, expiresAt: Date.now() + 5 * 60 * 1000 });
    return verdict;
  };

  try {
    const ttCookie = getTikTokCdnCookieForUrl(targetUrl);
    const headers: Record<string, string> = {
      'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/133.0.0.0 Safari/537.36',
      'Accept': '*/*',
      'Range': 'bytes=0-65535',
      ...(targetUrl.includes('tikwm.com') ? { Referer: 'https://www.tikwm.com/' } : {}),
      ...(targetUrl.includes('tikcdn.io') || targetUrl.includes('ssstik') ? { Referer: 'https://ssstik.io/' } : {}),
      ...(ttCookie ? { Cookie: ttCookie, Referer: 'https://www.tiktok.com/' } : {})
    };
    const res = await fetch(targetUrl, {
      headers,
      redirect: 'follow',
      signal: AbortSignal.timeout(2200)
    });
    if (!res.ok || !res.body) return 'unknown';
    const ct = (res.headers.get('content-type') || '').toLowerCase();
    if (ct.includes('text/html') || ct.includes('application/json')) return saveVerdict('unsafe');

    const headBuf = new Uint8Array(await res.arrayBuffer());
    if (headBuf.byteLength < 12) return 'unknown';
    const info = inspectMp4HeaderBytes(headBuf);
    if (!info.isMp4) return 'unknown';
    if (info.isFragmented || info.videoCodec === 'hevc' || info.videoCodec === 'av1' || info.videoCodec === 'vp9') {
      return saveVerdict('unsafe');
    }
    if (info.videoCodec === 'h264') {
      return saveVerdict('h264');
    }

    // moov is at EOF (`mdat` before `moov`); probe last 128KB if total size known
    const cr = res.headers.get('content-range') || '';
    const totalMatch = cr.match(/bytes\s+\d+-\d+\/(\d+)/i);
    const totalLen = totalMatch?.[1] ? Number(totalMatch[1]) : 0;
    if (totalLen > 65536) {
      const tailStart = Math.max(0, totalLen - 131072);
      const tailRes = await fetch(targetUrl, {
        headers: { ...headers, Range: `bytes=${tailStart}-${totalLen - 1}` },
        redirect: 'follow',
        signal: AbortSignal.timeout(2200)
      });
      if (tailRes.ok) {
        const tailBuf = new Uint8Array(await tailRes.arrayBuffer());
        const tailInfo = inspectTailMoovBytes(tailBuf);
        if (tailInfo.foundMoov) {
          if (tailInfo.isFragmented || tailInfo.videoCodec === 'hevc' || tailInfo.videoCodec === 'av1' || tailInfo.videoCodec === 'vp9') {
            return saveVerdict('unsafe');
          }
          if (tailInfo.videoCodec === 'h264') {
            return saveVerdict('h264');
          }
        }
      }
    }
  } catch {}
  return 'unknown';
}

function getCachedTikTokEntry(key: string): TikWMData | null {
  if (!key) return null;
  const entry = tikwmDataCache.get(key);
  if (!entry) return null;
  if (Date.now() > entry.expiresAt) {
    tikwmDataCache.delete(key);
    return null;
  }
  return entry.data;
}

function storeCachedTikTokEntry(keys: string[], data: TikWMData): void {
  const expiresAt = Date.now() + TIKWM_CACHE_TTL_MS;
  for (const k of keys) {
    if (k) {
      tikwmDataCache.set(k, { data, expiresAt });
    }
  }
  if (tikwmDataCache.size > 80) {
    const now = Date.now();
    for (const [k, v] of tikwmDataCache.entries()) {
      if (now > v.expiresAt) tikwmDataCache.delete(k);
    }
  }
}

async function waitForTikwmSlot(): Promise<void> {
  const prev = tikwmPaceChain;
  let release!: () => void;
  tikwmPaceChain = new Promise<void>((r) => {
    release = r;
  });
  await prev;
  try {
    const elapsed = Date.now() - lastTikwmRequestAt;
    if (elapsed < TIKWM_MIN_INTERVAL_MS) {
      await new Promise((r) => setTimeout(r, TIKWM_MIN_INTERVAL_MS - elapsed));
    }
    lastTikwmRequestAt = Date.now();
  } finally {
    release();
  }
}

async function queryTikWMPaced(urlItem: string, host = 'https://www.tikwm.com'): Promise<TikWMResponse> {
  await waitForTikwmSlot();
  const res = await fetch(`${host}/api/?url=${encodeURIComponent(urlItem)}&hd=1`, {
    headers: {
      'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/133.0.0.0 Safari/537.36',
      'Accept': 'application/json, text/plain, */*'
    },
    signal: AbortSignal.timeout(4000)
  });
  if (!res.ok) {
    return { code: -res.status, msg: `TikWM HTTP ${res.status}` };
  }
  return (await res.json()) as TikWMResponse;
}

interface TikTokOEmbedMeta {
  title?: string;
  author_name?: string;
  author_url?: string;
  thumbnail_url?: string;
}

async function fetchTikTokOEmbedMeta(targetUrl: string): Promise<TikTokOEmbedMeta | null> {
  try {
    const res = await fetch(`https://www.tiktok.com/oembed?url=${encodeURIComponent(targetUrl)}`, {
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/133.0.0.0 Safari/537.36',
        'Accept': 'application/json'
      },
      signal: AbortSignal.timeout(2500)
    });
    if (!res.ok) return null;
    const json = await res.json();
    if (json && (json.title || json.author_name || json.thumbnail_url)) {
      return json as TikTokOEmbedMeta;
    }
  } catch {}
  return null;
}

function decodeBase64Safe(b64: string): string {
  try {
    const normalized = b64.replace(/-/g, '+').replace(/_/g, '/');
    const pad = normalized.length % 4;
    const padded = pad ? normalized + '='.repeat(4 - pad) : normalized;
    if (typeof atob === 'function') {
      return atob(padded);
    }
    if (typeof Buffer !== 'undefined') {
      return Buffer.from(padded, 'base64').toString('utf8');
    }
  } catch {}
  return '';
}

function extractDirectPlayUrlFromSSSTikLink(linkUrl: string): string {
  if (!linkUrl) return '';
  const m = linkUrl.match(/tikcdn\.io\/ssstik\/[^/]+\/([A-Za-z0-9+/_-]+=*)/i);
  if (m?.[1]) {
    const decoded = decodeBase64Safe(m[1]).trim();
    if (/^https?:\/\/[^/]*tiktok/i.test(decoded) && !decoded.includes('tikcdn.io')) {
      return decoded;
    }
  }
  return '';
}

/**
 * Tier 1b: Parse TikTok web page HTML (__UNIVERSAL_DATA_FOR_REHYDRATION__)
 * Works reliably for both standard videos and /photo/ carousels without API rate limits.
 */
async function fetchTikTokWebHtmlData(targetUrl: string, awemeId: string): Promise<TikWMData | null> {
  const candidateUrls = [targetUrl];
  if (awemeId && !targetUrl.includes(`/video/${awemeId}`) && !targetUrl.includes(`/photo/${awemeId}`)) {
    candidateUrls.push(`https://www.tiktok.com/@tiktok/video/${awemeId}`);
  }

  const uaProfiles = [
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/133.0.0.0 Safari/537.36',
    'Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Mobile/15E148 Safari/604.1'
  ];

  for (const pageUrl of candidateUrls) {
    for (const ua of uaProfiles) {
      try {
        const res = await fetch(pageUrl, {
          headers: {
            'User-Agent': ua,
            'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
            'Accept-Language': 'en-US,en;q=0.9'
          },
          signal: AbortSignal.timeout(5000)
        });
        if (!res.ok) continue;

        const pageCookies = extractCookieHeaderFromResponse(res);
        const html = await res.text();
        const match = html.match(/<script id="__UNIVERSAL_DATA_FOR_REHYDRATION__"[^>]*>([\s\S]*?)<\/script>/);
        if (!match?.[1]) continue;

      const parsed = JSON.parse(match[1]);
      const item = parsed?.__DEFAULT_SCOPE__?.['webapp.video-detail']?.itemInfo?.itemStruct;
      if (!item || (!item.video && !item.imagePost)) continue;

      const imgs: string[] = Array.isArray(item.imagePost?.images)
        ? item.imagePost.images
            .map((im: any) => im?.imageURL?.urlList?.[0] || im?.displayImage?.urlList?.[0] || '')
            .filter((u: string) => typeof u === 'string' && u.startsWith('http'))
        : [];

      const isBytevc1OrHevc = (codecType?: string, gearName?: string): boolean => {
        const sig = `${codecType || ''} ${gearName || ''}`.toLowerCase();
        if (/h265|hevc|hvc1|hev1|bytevc1|av1|av01/.test(sig)) return true;
        if (/h264|avc/.test(sig)) return false;
        return /_\d*1$/.test((gearName || '').trim());
      };

      const bitrateGears: Array<{ bitRate: number; url: string; fallbackUrl: string; size?: number; width: number; height: number; isH264: boolean; isCookieFree: boolean }> = Array.isArray(item.video?.bitrateInfo)
        ? item.video.bitrateInfo
            .map((g: any) => {
              const urlList: string[] = Array.isArray(g?.PlayAddr?.UrlList) ? g.PlayAddr.UrlList : [];
              const trueCdnUrl =
                urlList.find(
                  (u: string) =>
                    typeof u === 'string' &&
                    u.startsWith('http') &&
                    !u.includes('webapp-prime.tiktok.com') &&
                    !u.includes('/aweme/v1/play')
                ) || '';
              const cookieFreeUrl =
                trueCdnUrl ||
                urlList.find((u: string) => typeof u === 'string' && u.startsWith('http') && !u.includes('webapp-prime.tiktok.com')) ||
                '';
              const anyValidUrl =
                cookieFreeUrl ||
                urlList.find((u: string) => typeof u === 'string' && u.startsWith('http')) ||
                '';
              return {
                bitRate: Number(g?.Bitrate || 0),
                url: anyValidUrl,
                fallbackUrl: anyValidUrl,
                size: Number(g?.PlayAddr?.DataSize || 0) || undefined,
                width: Number(g?.PlayAddr?.Width || 0),
                height: Number(g?.PlayAddr?.Height || 0),
                isH264: !isBytevc1OrHevc(g?.CodecType, g?.GearName),
                isCookieFree: Boolean(cookieFreeUrl)
              };
            })
            .filter((g: any) => Boolean(g.url))
            .sort((a: any, b: any) => {
              if (a.isCookieFree !== b.isCookieFree) return a.isCookieFree ? -1 : 1;
              if (a.isH264 !== b.isH264) return a.isH264 ? -1 : 1;
              if (b.height !== a.height) return b.height - a.height;
              return b.bitRate - a.bitRate;
            })
        : [];

      const cookieFreeGears = bitrateGears.filter((g) => g.isCookieFree);
      const gearPool = cookieFreeGears.length > 0 ? cookieFreeGears : bitrateGears;
      const h264Gears = gearPool.filter((g) => g.isH264);
      const allH264Gears = bitrateGears.filter((g) => g.isH264);
      const topH264 = h264Gears[0] || allH264Gears[0];
      const topAny = gearPool[0];
      // Strictly prefer H.264 (avc1) over ByteVC1/HEVC so WhatsApp & Android never reject video
      const hdGear = topH264 || topAny;
      const sdGear = h264Gears[h264Gears.length - 1] || allH264Gears[allH264Gears.length - 1] || gearPool[gearPool.length - 1];

      const hdUrl = hdGear?.url || item.video?.playAddr || item.video?.downloadAddr || '';
      const sdUrl = sdGear?.url || item.video?.playAddr || hdUrl;
      const musicUrl = item.music?.playUrl || '';

      if (pageCookies) {
        if (hdUrl) registerTikTokCdnCookies(hdUrl, pageCookies);
        if (sdUrl) registerTikTokCdnCookies(sdUrl, pageCookies);
        for (const bg of bitrateGears) {
          if (bg.url) registerTikTokCdnCookies(bg.url, pageCookies);
        }
      } else if (
        hdUrl.includes('webapp-prime.tiktok.com') &&
        sdUrl.includes('webapp-prime.tiktok.com') &&
        imgs.length === 0
      ) {
        // Without session cookies, webapp-prime URLs fail with 403; continue checking other candidates
        continue;
      }

      if (!hdUrl && !sdUrl && imgs.length === 0 && !musicUrl) continue;

      const normalizedGearList = deduplicateTikTokGears(
        bitrateGears.map((g) => toTikTokVideoGear(g.width, g.height, g.url, g.size, g.bitRate, g.isH264, g.isCookieFree))
      );

        return {
          id: String(item.id || awemeId || `tt-${Date.now()}`),
          title: item.desc || (imgs.length > 0 ? 'TikTok Photo Slideshow' : 'Video TikTok'),
          cover: item.video?.cover || imgs[0] || '',
          origin_cover: item.video?.originCover || item.video?.dynamicCover || imgs[0] || '',
          ai_dynamic_cover: item.video?.dynamicCover || '',
          duration: Number(item.video?.duration || 0),
          play: sdUrl,
          hdplay: hdUrl,
          size: sdGear?.size,
          hd_size: hdGear?.size,
          music: musicUrl,
          music_info: item.music
            ? {
                id: String(item.music.id || ''),
                title: item.music.title || 'Original Sound',
                author: item.music.authorName || '',
                play: musicUrl,
                cover: item.music.coverLarge || item.music.coverMedium || ''
              }
            : undefined,
          images: imgs.length > 0 ? imgs : undefined,
          ...(normalizedGearList.length > 0 ? { gears: normalizedGearList } : {}),
          play_count: (item.stats?.playCount ?? item.statsV2?.playCount) !== undefined && (item.stats?.playCount ?? item.statsV2?.playCount) !== ''
            ? Number(item.stats?.playCount ?? item.statsV2?.playCount)
            : undefined,
          digg_count: (item.stats?.diggCount ?? item.statsV2?.diggCount) !== undefined && (item.stats?.diggCount ?? item.statsV2?.diggCount) !== ''
            ? Number(item.stats?.diggCount ?? item.statsV2?.diggCount)
            : undefined,
          comment_count: (item.stats?.commentCount ?? item.statsV2?.commentCount) !== undefined && (item.stats?.commentCount ?? item.statsV2?.commentCount) !== ''
            ? Number(item.stats?.commentCount ?? item.statsV2?.commentCount)
            : undefined,
          share_count: (item.stats?.shareCount ?? item.statsV2?.shareCount) !== undefined && (item.stats?.shareCount ?? item.statsV2?.shareCount) !== ''
            ? Number(item.stats?.shareCount ?? item.statsV2?.shareCount)
            : undefined,
          author: item.author
            ? {
                id: String(item.author.id || ''),
                unique_id: item.author.uniqueId || '',
                nickname: item.author.nickname || item.author.uniqueId || 'Kreator TikTok',
                avatar: item.author.avatarThumb || ''
              }
            : undefined,
          _sourceEngine: 'TikTok Web HTML'
        };
      } catch {}
    }
  }
  return null;
}

let ssstikTtCache: { token: string; expiresAt: number } | null = null;

async function getSsstikToken(forceRefresh = false): Promise<string | null> {
  if (!forceRefresh && ssstikTtCache && Date.now() < ssstikTtCache.expiresAt) {
    return ssstikTtCache.token;
  }
  const homeRes = await fetch('https://ssstik.io/en-1', {
    headers: {
      'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/133.0.0.0 Safari/537.36'
    },
    signal: AbortSignal.timeout(4500)
  });
  if (!homeRes.ok) return null;
  const homeHtml = await homeRes.text();
  const ttMatch =
    homeHtml.match(/name="tt"\s+value="([^"]+)"/i) ||
    homeHtml.match(/s_tt\s*=\s*['"]([^'"]+)['"]/i);
  const ttToken = ttMatch?.[1];
  if (!ttToken) return null;
  ssstikTtCache = { token: ttToken, expiresAt: Date.now() + 10 * 60 * 1000 };
  return ttToken;
}

/**
 * Tier 1c: SSSTik scraper with cached `tt` token + base64 direct-stream decoding + oEmbed enrichment
 */
async function fetchSSSTikData(targetUrl: string): Promise<TikWMData | null> {
  try {
    const oembedPromise = fetchTikTokOEmbedMeta(targetUrl);

    const postSSSTik = async (ttToken: string) => {
      return await fetch('https://ssstik.io/abc?url=dl', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/133.0.0.0 Safari/537.36',
          'HX-Request': 'true',
          'HX-Trigger': '_gcaptcha_pt',
          'HX-Target': 'target',
          'HX-Current-URL': 'https://ssstik.io/en-1',
          'Origin': 'https://ssstik.io',
          'Referer': 'https://ssstik.io/en-1'
        },
        body: `id=${encodeURIComponent(targetUrl)}&locale=en&tt=${encodeURIComponent(ttToken)}`,
        signal: AbortSignal.timeout(5500)
      });
    };

    let ttToken = await getSsstikToken(false);
    if (!ttToken) return null;
    let sssRes = await postSSSTik(ttToken);
    if (!sssRes.ok) {
      ttToken = await getSsstikToken(true);
      if (!ttToken) return null;
      sssRes = await postSSSTik(ttToken);
    }

    if (!sssRes.ok) return null;
    let html = await sssRes.text();

    const extractFromSssHtml = (rawHtml: string) => {
      const mHd =
        rawHtml.match(/href="(https?:\/\/[^"]+)"[^>]*class="[^"]*without_watermark_hd[^"]*"/i) ||
        rawHtml.match(/href="(https?:\/\/[^"]+)"[^>]*class="[^"]*download_link[^"]*"/i) ||
        rawHtml.match(/href="(https?:\/\/[^"]+)"[^>]*>Download without watermark/i);
      const mSd = rawHtml.match(/href="(https?:\/\/[^"]+)"[^>]*>Without watermark/i);
      const mAudio = rawHtml.match(/href="(https?:\/\/[^"]+)"[^>]*>(?:Download )?MP3/i);
      const mTitle = rawHtml.match(/<p class="maintext">([\s\S]*?)<\/p>/i);
      const mAuthor = rawHtml.match(/<h2>([\s\S]*?)<\/h2>/i);
      const mThumb = rawHtml.match(/<img[^>]*class="[^"]*result_author[^"]*"[^>]*src="([^"]+)"/i);
      const slideImgs = [...rawHtml.matchAll(/<a[^>]+href="(https?:\/\/[^"]+)"[^>]*class="[^"]*download_link[^"]*slide[^"]*"/gi)]
        .map((m) => m[1].replace(/&amp;/g, '&'))
        .filter((u) => u.startsWith('http'));
      return { mHd, mSd, mAudio, mTitle, mAuthor, mThumb, slideImgs };
    };

    let parsed = extractFromSssHtml(html);
    if (!parsed.mHd && !parsed.mSd && !parsed.mAudio && parsed.slideImgs.length === 0) {
      const refreshedToken = await getSsstikToken(true);
      if (refreshedToken && refreshedToken !== ttToken) {
        const retryRes = await postSSSTik(refreshedToken);
        if (retryRes.ok) {
          html = await retryRes.text();
          parsed = extractFromSssHtml(html);
        }
      }
    }

    const rawPlay = (parsed.mSd?.[1] || parsed.mHd?.[1] || '').replace(/&amp;/g, '&');
    const rawHd = (parsed.mHd?.[1] || parsed.mSd?.[1] || '').replace(/&amp;/g, '&');
    const rawAudio = (parsed.mAudio?.[1] || '').replace(/&amp;/g, '&');
    const decodedDirectAudio = extractDirectPlayUrlFromSSSTikLink(rawAudio);
    const decodedDirectVideo = extractDirectPlayUrlFromSSSTikLink(rawHd) || extractDirectPlayUrlFromSSSTikLink(rawPlay);

    const verifyUrlReachable = async (candidate: string): Promise<boolean> => {
      if (!candidate) return false;
      if (!candidate.includes('tikcdn.io')) return true;
      try {
        const probe = await fetch(candidate, {
          method: 'GET',
          headers: {
            'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/133.0.0.0 Safari/537.36',
            'Referer': 'https://ssstik.io/',
            'Range': 'bytes=0-15'
          },
          signal: AbortSignal.timeout(1800)
        });
        const ok = probe.ok || probe.status === 206;
        try { await probe.body?.cancel(); } catch {}
        return ok;
      } catch {
        return false;
      }
    };

    let playUrl = decodedDirectVideo || '';
    let hdUrl = decodedDirectVideo || '';
    const candidateVid = rawHd || rawPlay;
    if (!playUrl && candidateVid && (await verifyUrlReachable(candidateVid))) {
      playUrl = rawPlay || candidateVid;
      hdUrl = rawHd || candidateVid;
    }

    let audioUrl = decodedDirectAudio || '';
    if (!audioUrl && rawAudio && (await verifyUrlReachable(rawAudio))) {
      audioUrl = rawAudio;
    }

    if (hdUrl || playUrl || parsed.slideImgs.length > 0 || audioUrl) {
      const oembed = await oembedPromise;
      const authorHandleMatch = oembed?.author_url?.match(/@([A-Za-z0-9._-]+)/);
      const parsedAuthorText = parsed.mAuthor ? parsed.mAuthor[1].replace(/<[^>]+>/g, '').trim() : '';
      const authorNickname = oembed?.author_name || parsedAuthorText || 'Kreator TikTok';
      const parsedTitleText = parsed.mTitle ? parsed.mTitle[1].replace(/<[^>]+>/g, '').trim() : '';

      return {
        id: extractTikTokAwemeId(targetUrl) || `tt-${Date.now()}`,
        title: parsedTitleText || oembed?.title || (parsed.slideImgs.length > 0 ? 'TikTok Photo Slideshow' : 'Video TikTok'),
        duration: 0,
        play: playUrl || hdUrl,
        hdplay: hdUrl || playUrl,
        music: audioUrl || undefined,
        cover: oembed?.thumbnail_url || (parsed.mThumb ? parsed.mThumb[1] : undefined) || parsed.slideImgs[0] || undefined,
        images: parsed.slideImgs.length > 0 ? parsed.slideImgs : undefined,
        author: {
          id: '',
          unique_id: authorHandleMatch?.[1] || '',
          nickname: authorNickname,
          avatar: parsed.mThumb ? parsed.mThumb[1] : ''
        },
        _sourceEngine: 'SSSTik'
      };
    }
  } catch (e) {
    console.warn('[Server 2 TikTok] SSSTik fallback notice:', e);
  }
  return null;
}

/**
 * Tier 1d: TikVideo / SnapCDN fast keyless scraper (returns direct cookie-free tiktokcdn-us.com + tokcdn.com HD + snapcdn.app MP3/MP4)
 */
async function fetchTikVideoAppData(targetUrl: string): Promise<TikWMData | null> {
  try {
    const oembedPromise = fetchTikTokOEmbedMeta(targetUrl);
    const res = await fetch('https://tikvideo.app/api/ajaxSearch', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/133.0.0.0 Safari/537.36',
        'X-Requested-With': 'XMLHttpRequest',
        'Referer': 'https://tikvideo.app/en'
      },
      body: `q=${encodeURIComponent(targetUrl)}&lang=en`,
      signal: AbortSignal.timeout(5000)
    });
    if (!res.ok) return null;
    const json = await res.json();
    if (!json || json.status !== 'ok' || typeof json.data !== 'string') return null;

    const html = json.data;
    const anchors = [...html.matchAll(/<a[^>]+href="(https?:\/\/[^"]+)"[^>]*>([\s\S]*?)<\/a>/gi)].map((m) => ({
      url: m[1].replace(/&amp;/g, '&'),
      label: m[2].replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim().toLowerCase()
    }));

    let hdUrl = '';
    let playUrl = '';
    let audioUrl = '';
    const slideImgs: string[] = [];

    const decodeSnapJwtUrl = (u: string): string => {
      try {
        const parsed = new URL(u);
        const token = parsed.searchParams.get('token');
        if (!token) return '';
        const parts = token.split('.');
        if (parts.length < 2) return '';
        const payload = JSON.parse(decodeBase64Safe(parts[1]));
        if (typeof payload?.url === 'string' && payload.url.startsWith('http')) {
          return payload.url;
        }
      } catch {}
      return '';
    };

    for (const a of anchors) {
      if (!a.url || a.url.includes('tikvideo.app')) continue;
      if (a.label.includes('mp3') || a.label.includes('audio')) {
        if (!audioUrl) audioUrl = decodeSnapJwtUrl(a.url) || a.url;
      } else if (a.label.includes('download image') || a.label.includes('photo')) {
        slideImgs.push(a.url);
      } else if (a.label.includes('mp4 hd') || a.label.includes('hd')) {
        if (!hdUrl) hdUrl = a.url;
      } else if (a.label.includes('mp4') || a.label.includes('download')) {
        if (!playUrl || (!a.url.includes('dl.snapcdn.app') && playUrl.includes('dl.snapcdn.app'))) {
          playUrl = a.url;
        }
      }
    }

    const vidAttr = html.match(/data-src="(https?:\/\/[^"]+)"/i)?.[1]?.replace(/&amp;/g, '&') || '';
    if (!playUrl && vidAttr) playUrl = vidAttr;
    if (!hdUrl) hdUrl = playUrl;
    if (!playUrl) playUrl = hdUrl;

    if (!hdUrl && !playUrl && !audioUrl && slideImgs.length === 0) return null;

    const idMatch = html.match(/id="TikTokId"[^>]*value="(\d+)"/i)?.[1];
    const titleRaw = html.match(/<h3>([\s\S]*?)<\/h3>/i)?.[1]?.replace(/<[^>]+>/g, '').trim() || '';
    const coverRaw = html.match(/<div class="image-tik[^"]*">\s*<img[^>]+src="([^"]+)"/i)?.[1]?.replace(/&amp;/g, '&') || '';
    const oembed = await oembedPromise;
    const authorHandleMatch = oembed?.author_url?.match(/@([A-Za-z0-9._-]+)/);

    return {
      id: idMatch || extractTikTokAwemeId(targetUrl) || `tt-${Date.now()}`,
      title: titleRaw || oembed?.title || (slideImgs.length > 0 ? 'TikTok Photo Slideshow' : 'Video TikTok'),
      duration: 0,
      play: playUrl || hdUrl,
      hdplay: hdUrl || playUrl,
      music: audioUrl || undefined,
      cover: oembed?.thumbnail_url || coverRaw || slideImgs[0] || undefined,
      images: slideImgs.length > 0 ? slideImgs : undefined,
      author: {
        id: '',
        unique_id: authorHandleMatch?.[1] || '',
        nickname: oembed?.author_name || 'Kreator TikTok',
        avatar: ''
      },
      _sourceEngine: 'TikVideoApp'
    };
  } catch (e) {
    console.warn('[Server 2 TikTok] TikVideoApp notice:', e);
    return null;
  }
}

/**
 * Tier 2: Query official TikTok mobile app gateway in parallel (fastest cookie-free path).
 */
async function fetchOfficialTikTokFeed(awemeId: string): Promise<any | null> {
  if (!awemeId || !/^\d+$/.test(awemeId)) return null;
  const feedHosts = [
    `https://api16-normal-useast5.tiktokv.us/aweme/v1/feed/?aweme_id=${encodeURIComponent(awemeId)}`,
    `https://api22-normal-c-useast1a.tiktokv.com/aweme/v1/feed/?aweme_id=${encodeURIComponent(awemeId)}`
  ];

  const queryOne = async (feedUrl: string): Promise<any> => {
    const res = await fetch(feedUrl, {
      method: 'GET',
      headers: {
        'User-Agent': 'com.zhiliaoapp.musically/300904 (2018111632; U; Android 10; en_US; Pixel 4; Build/QQ3A.200805.001; Cronet/58.0.2991.0)',
        'Accept-Encoding': 'identity'
      },
      signal: AbortSignal.timeout(4500)
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const rawBuf = new Uint8Array(await res.arrayBuffer());
    if (rawBuf.length < 10) throw new Error('Empty feed payload');

    let jsonStr = '';
    if (rawBuf[0] === 0x1f && rawBuf[1] === 0x8b && typeof DecompressionStream !== 'undefined') {
      const ds = new DecompressionStream('gzip');
      jsonStr = await new Response(new Blob([rawBuf]).stream().pipeThrough(ds)).text();
    } else {
      jsonStr = new TextDecoder().decode(rawBuf);
    }
    const json = JSON.parse(jsonStr);
    if (json && json.status_code === 0 && Array.isArray(json.aweme_list) && json.aweme_list[0]) {
      const item = json.aweme_list[0];
      if (!item.aweme_id || String(item.aweme_id) === awemeId) {
        return item;
      }
    }
    throw new Error('Item absent');
  };

  try {
    return await Promise.any(feedHosts.map((u) => queryOne(u)));
  } catch {
    return null;
  }
}

function mapShortSideToTikTokBucket(width: number, height: number): { bucket: number; res: string } {
  const shortSide = width > 0 && height > 0 ? Math.min(width, height) : (height || width || 0);
  if (shortSide >= 2000) return { bucket: 2160, res: '4K' };
  if (shortSide >= 1350) return { bucket: 1440, res: '2K' };
  if (shortSide >= 1000) return { bucket: 1080, res: '1080p' };
  if (shortSide >= 680) return { bucket: 720, res: '720p' };
  if (shortSide >= 500) return { bucket: 540, res: '540p' };
  if (shortSide >= 420) return { bucket: 480, res: '480p' };
  if (shortSide > 0) return { bucket: 360, res: '360p' };
  return { bucket: 720, res: '720p' };
}

function toTikTokVideoGear(
  width: number,
  height: number,
  url: string,
  size: number | undefined,
  bitRate: number | undefined,
  isH264: boolean,
  isCookieFree: boolean
): TikTokVideoGear {
  const { bucket, res } = mapShortSideToTikTokBucket(width, height);
  return {
    bucket,
    resolution: res,
    width,
    height,
    url,
    size: size && size > 0 ? size : undefined,
    bitRate: bitRate && bitRate > 0 ? bitRate : undefined,
    isH264,
    isCookieFree
  };
}

function deduplicateTikTokGears(list: TikTokVideoGear[]): TikTokVideoGear[] {
  const sorted = [...list]
    .filter((g) => Boolean(g.url))
    .sort((a, b) => {
      if (b.bucket !== a.bucket) return b.bucket - a.bucket;
      if (a.isCookieFree !== b.isCookieFree) return a.isCookieFree ? -1 : 1;
      if (a.isH264 !== b.isH264) return a.isH264 ? -1 : 1;
      return (b.bitRate || 0) - (a.bitRate || 0);
    });
  const byBucket = new Map<number, TikTokVideoGear>();
  for (const g of sorted) {
    if (!byBucket.has(g.bucket)) {
      byBucket.set(g.bucket, g);
    }
  }
  return [...byBucket.values()].sort((a, b) => b.bucket - a.bucket);
}

function convertOfficialFeedToTikWMData(item: any, awemeId: string): TikWMData | null {
  if (!item) return null;
  const imgs: string[] = Array.isArray(item.image_post_info?.images)
    ? item.image_post_info.images
        .map((im: any) => im?.display_image?.url_list?.[0] || im?.owner_watermark_image?.url_list?.[0] || '')
        .filter((u: string) => typeof u === 'string' && u.startsWith('http'))
    : [];
  const gears: any[] = Array.isArray(item.video?.bit_rate) ? item.video.bit_rate : [];
  const normalizedGears = gears
    .map((g: any) => ({
      bitRate: Number(g?.bit_rate || 0),
      width: Number(g?.play_addr?.width || 0),
      height: Number(g?.play_addr?.height || 0),
      size: Number(g?.play_addr?.data_size || 0) || undefined,
      url: g?.play_addr?.url_list?.find((u: string) => typeof u === 'string' && u.startsWith('http')) || '',
      isH264:
        Number(g?.is_bytevc1 || 0) === 0 &&
        !/h265|hevc|hvc1|hev1|bytevc1|av1|av01/i.test(`${g?.codec_type || ''} ${g?.gear_name || ''}`)
    }))
    .filter((g: any) => Boolean(g.url))
    .sort((a: any, b: any) => {
      if (a.isH264 !== b.isH264) return a.isH264 ? -1 : 1;
      if (b.height !== a.height) return b.height - a.height;
      return b.bitRate - a.bitRate;
    });
  const h264Gears = normalizedGears.filter((g) => g.isH264);
  const topH264 = h264Gears[0];
  const topAny = normalizedGears[0];
  const sdGear = h264Gears[h264Gears.length - 1] || normalizedGears[normalizedGears.length - 1];
  const hdUrl = topH264?.url || topAny?.url || item.video?.play_addr?.url_list?.[0] || '';
  const sdUrl = sdGear?.url || hdUrl;
  const musicUrl = item.music?.play_url?.url_list?.[0] || '';

  if (!hdUrl && !sdUrl && imgs.length === 0 && !musicUrl) return null;

  const dedupedGears = deduplicateTikTokGears(
    normalizedGears.map((g) => toTikTokVideoGear(g.width, g.height, g.url, g.size, g.bitRate, g.isH264, true))
  );

  return {
    id: String(item.aweme_id || awemeId || `tt-${Date.now()}`),
    title: item.desc || (imgs.length > 0 ? 'TikTok Photo Slideshow' : 'Video TikTok'),
    cover: item.video?.cover?.url_list?.[0] || imgs[0] || '',
    origin_cover: item.video?.origin_cover?.url_list?.[0] || imgs[0] || '',
    ai_dynamic_cover: item.video?.dynamic_cover?.url_list?.[0] || '',
    duration: item.video?.duration ? Math.round(Number(item.video.duration) / 1000) : 0,
    play: sdUrl,
    hdplay: hdUrl,
    size: sdGear?.size,
    hd_size: topH264?.size || topAny?.size,
    music: musicUrl,
    music_info: item.music
      ? {
          id: String(item.music.id || ''),
          title: item.music.title || 'Original Sound',
          author: item.music.author || '',
          play: musicUrl
        }
      : undefined,
    images: imgs.length > 0 ? imgs : undefined,
    ...(dedupedGears.length > 0 ? { gears: dedupedGears } : {}),
    play_count: item.statistics?.play_count,
    digg_count: item.statistics?.digg_count,
    comment_count: item.statistics?.comment_count,
    share_count: item.statistics?.share_count,
    author: item.author
      ? {
          id: String(item.author.uid || ''),
          unique_id: item.author.unique_id || '',
          nickname: item.author.nickname || item.author.unique_id || 'Kreator TikTok',
          avatar: item.author.avatar_thumb?.url_list?.[0] || ''
        }
      : undefined,
    _sourceEngine: 'TikTok Official Feed'
  };
}

/**
 * Unified cached + rate-limit-safe TikTok data fetcher used by both Preview and Resolver.
 */
export async function getCachedOrFetchTikTokData(
  rawUrl: string,
  options?: TikTokResolveOptions
): Promise<TikWMData> {
  const target = await resolveTikTokShortUrl(rawUrl);
  const cleanedUrl = cleanTikTokUrl(target);
  const awemeId = extractTikTokAwemeId(cleanedUrl) || extractTikTokAwemeId(target);
  const forceRefresh = Boolean(options?.forceRefresh);
  const failedUrl = options?.failedUrl || '';

  if (forceRefresh) {
    if (awemeId) tikwmDataCache.delete(`id:${awemeId}`);
    tikwmDataCache.delete(`url:${cleanedUrl}`);
    tikwmDataCache.delete(`url:${target}`);
  } else {
    const cached =
      (awemeId ? getCachedTikTokEntry(`id:${awemeId}`) : null) ||
      getCachedTikTokEntry(`url:${cleanedUrl}`) ||
      getCachedTikTokEntry(`url:${target}`);
    if (cached) {
      return cached;
    }
  }

  const inflightKey = `${forceRefresh ? 'refresh:' : ''}${awemeId ? `id:${awemeId}` : `url:${cleanedUrl}`}`;
  const existingInflight = inflightTikTokLookups.get(inflightKey);
  if (existingInflight) {
    return existingInflight;
  }

  const lookupPromise = (async (): Promise<TikWMData> => {
    let lastError = '';
    let hadTimeout = false;
    const skipSsstik = failedUrl.includes('tikcdn.io') || failedUrl.includes('ssstik');
    const skipTikwmInitially = failedUrl.includes('tikwm.com');

    const tryTikWM = async (): Promise<TikWMData | null> => {
      try {
        let json = await queryTikWMPaced(cleanedUrl, 'https://www.tikwm.com');
        if (json.code !== 0 && /limit|second|too many|429/i.test(json.msg || '')) {
          await new Promise((r) => setTimeout(r, 1250));
          json = await queryTikWMPaced(cleanedUrl, 'https://tikwm.com');
        }
        if (json.code === 0 && json.data) {
          const result = { ...json.data, _sourceEngine: 'TikWM' };
          storeCachedTikTokEntry(
            [
              result.id ? `id:${result.id}` : '',
              awemeId ? `id:${awemeId}` : '',
              `url:${cleanedUrl}`,
              `url:${target}`
            ],
            result
          );
          return result;
        }
        if (json.msg) lastError = json.msg;
      } catch (e: any) {
        const msg = String(e?.message || '');
        if (/timeout|aborted|abort/i.test(msg)) {
          hadTimeout = true;
        } else if (msg) {
          lastError = msg;
        }
      }
      return null;
    };

    const tryOfficialFeed = async (): Promise<TikWMData | null> => {
      if (!awemeId) return null;
      const feedItem = await fetchOfficialTikTokFeed(awemeId);
      const converted = convertOfficialFeedToTikWMData(feedItem, awemeId);
      if (converted) {
        storeCachedTikTokEntry(
          [
            `id:${converted.id}`,
            `id:${awemeId}`,
            `url:${cleanedUrl}`,
            `url:${target}`
          ],
          converted
        );
        return converted;
      }
      return null;
    };

    const isUsableResult = (res: TikWMData | null): res is TikWMData => {
      if (!res) return false;
      if (failedUrl && res.hdplay === failedUrl && res.play === failedUrl) {
        if (!getTikTokCdnCookieForUrl(res.hdplay || res.play)) return false;
      }
      return Boolean(res.hdplay || res.play || res.music || (Array.isArray(res.images) && res.images.length > 0));
    };

    const tryWebHtml = async (): Promise<TikWMData | null> => {
      const webData = await fetchTikTokWebHtmlData(cleanedUrl, awemeId).catch(() => null);
      if (webData) {
        const onlyReturnedFailedUnCookied =
          Boolean(failedUrl) &&
          webData.hdplay === failedUrl &&
          webData.play === failedUrl &&
          !getTikTokCdnCookieForUrl(webData.hdplay || webData.play);
        if (!onlyReturnedFailedUnCookied) {
          storeCachedTikTokEntry(
            [
              webData.id ? `id:${webData.id}` : '',
              awemeId ? `id:${awemeId}` : '',
              `url:${cleanedUrl}`,
              `url:${target}`
            ],
            webData
          );
          return webData;
        }
      }
      return null;
    };

    const trySSSTik = async (): Promise<TikWMData | null> => {
      const sssData = await fetchSSSTikData(cleanedUrl);
      if (isUsableResult(sssData)) {
        storeCachedTikTokEntry(
          [
            sssData.id ? `id:${sssData.id}` : '',
            awemeId ? `id:${awemeId}` : '',
            `url:${cleanedUrl}`,
            `url:${target}`
          ],
          sssData
        );
        return sssData;
      }
      return null;
    };

    const tryTikVideoApp = async (): Promise<TikWMData | null> => {
      const tvData = await fetchTikVideoAppData(cleanedUrl);
      if (isUsableResult(tvData)) {
        storeCachedTikTokEntry(
          [
            tvData.id ? `id:${tvData.id}` : '',
            awemeId ? `id:${awemeId}` : '',
            `url:${cleanedUrl}`,
            `url:${target}`
          ],
          tvData
        );
        return tvData;
      }
      return null;
    };

    const skipTikVideoApp = failedUrl.includes('dl.snapcdn.app') || failedUrl.includes('tokcdn.com');

    // 1. Race cookie-free primary engines concurrently (TikWM + TikVideoApp + Official Feed),
    //    and wake up WebHTML (after 750ms) & SSSTik (after 1150ms) so fast cookie-free CDNs always lead.
    const fastRacers: Array<Promise<TikWMData>> = [];
    let notifyPrimaryMissed: (() => void) | null = null;
    const primaryMissedPromise = new Promise<void>((resolve) => {
      notifyPrimaryMissed = resolve;
    });

    const primaryEngines: Array<Promise<TikWMData>> = [];

    if (!skipTikwmInitially) {
      const tikwmP = tryTikWM().then((r) => {
        if (isUsableResult(r)) return r;
        throw new Error('TikWM unavailable');
      });
      fastRacers.push(tikwmP);
      primaryEngines.push(tikwmP);
    }

    if (!skipTikVideoApp) {
      const tvP = tryTikVideoApp().then((r) => {
        if (isUsableResult(r)) return r;
        throw new Error('TikVideoApp unavailable');
      });
      fastRacers.push(tvP);
      primaryEngines.push(tvP);
    }

    let officialFeedPromise: Promise<TikWMData | null> | null = null;
    if (awemeId) {
      officialFeedPromise = tryOfficialFeed();
      const offP = officialFeedPromise.then((r) => {
        if (isUsableResult(r)) return r;
        throw new Error('Official feed unavailable');
      });
      fastRacers.push(offP);
      primaryEngines.push(offP);
    }

    void Promise.allSettled(primaryEngines).then(() => {
      notifyPrimaryMissed?.();
    });

    fastRacers.push(
      Promise.race([
        primaryMissedPromise,
        new Promise<void>((r) => setTimeout(r, 750))
      ]).then(async () => {
        const w = await tryWebHtml();
        if (isUsableResult(w)) return w;
        throw new Error('Web HTML unavailable');
      })
    );

    if (!skipSsstik) {
      fastRacers.push(
        Promise.race([
          primaryMissedPromise,
          new Promise<void>((r) => setTimeout(r, 1150))
        ]).then(async () => {
          const sss = await trySSSTik();
          if (sss) return sss;
          throw new Error('SSSTik unavailable');
        })
      );
    }

    if (fastRacers.length > 0) {
      try {
        const winner = await Promise.any(fastRacers);
        // If fast winner (e.g. TikWM/TikVideoApp) lacked per-resolution gears, enrich briefly from parallel OfficialFeed
        if ((!winner.gears || winner.gears.length === 0) && officialFeedPromise) {
          const offData = await Promise.race([
            officialFeedPromise.catch(() => null),
            new Promise<null>((r) => setTimeout(() => r(null), 650))
          ]);
          if (offData?.gears && offData.gears.length > 0) {
            winner.gears = offData.gears;
            if (!winner.hd_size && offData.hd_size) winner.hd_size = offData.hd_size;
            if (!winner.size && offData.size) winner.size = offData.size;
            storeCachedTikTokEntry(
              [
                winner.id ? `id:${winner.id}` : '',
                awemeId ? `id:${awemeId}` : '',
                `url:${cleanedUrl}`,
                `url:${target}`
              ],
              winner
            );
          }
        }
        return winner;
      } catch {}
    }

    // 2. Retry skipped fallback engines if primary racers all missed
    if (skipTikwmInitially) {
      const tikwmRes = await tryTikWM();
      if (isUsableResult(tikwmRes)) return tikwmRes;
    }
    if (skipTikVideoApp) {
      const tvRes = await tryTikVideoApp();
      if (isUsableResult(tvRes)) return tvRes;
    }

    if (lastError && !/Url parsing is failed|timeout|aborted/i.test(lastError)) {
      throw new Error(`Server 2 TikTok: ${lastError}`);
    }
    if (hadTimeout && !lastError) {
      throw new Error('Server 2 TikTok: Koneksi ke sumber TikTok timeout. Coba lagi atau gunakan mode Auto / Server 1.');
    }
    throw new Error('Konten TikTok tidak ditemukan, sudah dihapus, atau bersifat privat.');
  })();

  inflightTikTokLookups.set(inflightKey, lookupPromise);
  try {
    return await lookupPromise;
  } finally {
    inflightTikTokLookups.delete(inflightKey);
  }
}

function ensureAbsoluteUrl(url?: string): string {
  if (!url) return '';
  const trimmed = url.trim();
  if (trimmed.startsWith('http://') || trimmed.startsWith('https://')) return trimmed;
  if (trimmed.startsWith('//')) return `https:${trimmed}`;
  return `https://www.tikwm.com${trimmed.startsWith('/') ? '' : '/'}${trimmed}`;
}

/**
 * =========================================================================
 * SERVER 2 TIKTOK DOWNLOAD RESOLVER (ON-DEMAND)
 * =========================================================================
 */
export async function resolveTikTokServer2(
  url: string,
  formatId: string,
  resolution: string,
  type: string,
  options?: TikTokResolveOptions
): Promise<{ downloadUrl: string; quality?: string }> {
  const target = await resolveTikTokShortUrl(url);
  const data = await getCachedOrFetchTikTokData(target, options);
  const failedUrl = options?.failedUrl || '';
  const pickFresh = (candidate?: string): string => {
    const abs = ensureAbsoluteUrl(candidate);
    if (!abs || !abs.startsWith('http')) return '';
    if (failedUrl && abs === failedUrl && !getTikTokCdnCookieForUrl(abs)) {
      return '';
    }
    return abs;
  };

  const isAudio =
    type === 'audio' ||
    formatId.includes('audio') ||
    /audio|mp3/i.test(resolution) ||
    /320|256|128/i.test(resolution);

  // -------------------------------------------------------------
  // RESOLUTION CASE 1: AUDIO (MP3 - 320/256/128 kbps / Original Sound)
  // -------------------------------------------------------------
  if (isAudio) {
    const kbpsMatch = `${resolution} ${formatId}`.match(/(320|256|192|128|64)/);
    const kbpsLabel = kbpsMatch ? `${kbpsMatch[1]} kbps` : '320 kbps';
    const audioCandidate = pickFresh(data.music || data.music_info?.play);
    if (audioCandidate && audioCandidate.startsWith('http')) {
      const audioTitle = data.music_info?.title ? ` - ${data.music_info.title}` : '';
      return {
        downloadUrl: audioCandidate,
        quality: `${kbpsLabel} MP3 (Original Sound${audioTitle})`
      };
    }

    // Try Tier 2 official music stream if available
    const awemeId = extractTikTokAwemeId(target) || (data.id && /^\d+$/.test(String(data.id)) ? String(data.id) : '');
    if (awemeId) {
      const officialItem = await fetchOfficialTikTokFeed(awemeId);
      const officialAudio = pickFresh(officialItem?.music?.play_url?.url_list?.[0]);
      if (officialAudio && officialAudio.startsWith('http')) {
        return {
          downloadUrl: officialAudio,
          quality: `${kbpsLabel} MP3 (Official Audio Master)`
        };
      }
    }

    // Fallback: Return HD/SD video stream so proxy-download extracts clean MP3 at exact bitrate via ffmpeg
    const fallbackVideoForAudio = pickFresh(data.hdplay) || pickFresh(data.play);
    if (fallbackVideoForAudio && fallbackVideoForAudio.startsWith('http')) {
      return {
        downloadUrl: fallbackVideoForAudio,
        quality: `${kbpsLabel} MP3 (Ekstrak Audio)`
      };
    }

    throw new Error('Server 2: Tautan audio MP3 tidak ditemukan untuk konten ini.');
  }

  // -------------------------------------------------------------
  // RESOLUTION CASE 2: PHOTO SLIDESHOW (JPG)
  // -------------------------------------------------------------
  const isPhotos = type === 'photos' || formatId.startsWith('tt-photo');
  if (isPhotos && Array.isArray(data.images) && data.images.length > 0) {
    // If specific photo requested, e.g. tt-photo-3
    const indexMatch = formatId.match(/tt-photo-(\d+)/);
    if (indexMatch) {
      const idx = parseInt(indexMatch[1], 10) - 1;
      const targetImg = data.images[idx] || data.images[0];
      return {
        downloadUrl: ensureAbsoluteUrl(targetImg),
        quality: `Foto Slide #${idx + 1} (HD)`
      };
    }
    return {
      downloadUrl: ensureAbsoluteUrl(data.images[0]),
      quality: `Foto Slide HD (${data.images.length} Gambar)`
    };
  }

  // -------------------------------------------------------------
  // RESOLUTION CASE 3: AUTHENTIC VIDEO TIERS (Matched to real gears or distinct HD/SD streams)
  // -------------------------------------------------------------
  const normalizedRes = (resolution || '').toLowerCase().trim();
  const formatIdLower = (formatId || '').toLowerCase().trim();

  const isOriginal = normalizedRes === 'original' || formatIdLower.includes('original');
  let requestedBucket = 1080;
  if (!isOriginal) {
    if (normalizedRes.includes('4k') || normalizedRes.includes('2160') || formatIdLower.includes('4k') || formatIdLower.includes('2160')) requestedBucket = 2160;
    else if (normalizedRes.includes('2k') || normalizedRes.includes('1440') || formatIdLower.includes('2k') || formatIdLower.includes('1440')) requestedBucket = 1440;
    else if (normalizedRes.includes('1080') || formatIdLower.includes('1080')) requestedBucket = 1080;
    else if (normalizedRes.includes('720') || formatIdLower.includes('720')) requestedBucket = 720;
    else if (normalizedRes.includes('540') || formatIdLower.includes('540')) requestedBucket = 540;
    else if (normalizedRes.includes('480') || formatIdLower.includes('480')) requestedBucket = 480;
    else if (normalizedRes.includes('360') || formatIdLower.includes('360')) requestedBucket = 360;
  }

  const hdPlayUrl = pickFresh(data.hdplay);
  const standardPlayUrl = pickFresh(data.play);
  const wmPlayUrl = pickFresh(data.wmplay);

  const pickOfficialFeedStream = async (awemeIdStr: string, targetBucket: number | null): Promise<string> => {
    if (!awemeIdStr) return '';
    const officialItem = await fetchOfficialTikTokFeed(awemeIdStr);
    const gears: any[] = Array.isArray(officialItem?.video?.bit_rate) ? officialItem.video.bit_rate : [];
    const mapped = gears
      .map((g: any) => {
        const w = Number(g?.play_addr?.width || 0);
        const h = Number(g?.play_addr?.height || 0);
        const { bucket } = mapShortSideToTikTokBucket(w, h);
        return {
          bitRate: Number(g?.bit_rate || 0),
          bucket,
          url: g?.play_addr?.url_list?.find((u: string) => typeof u === 'string' && u.startsWith('http')) || '',
          isH264:
            Number(g?.is_bytevc1 || 0) === 0 &&
            !/h265|hevc|hvc1|hev1|bytevc1|av1|av01/i.test(`${g?.codec_type || ''} ${g?.gear_name || ''}`)
        };
      })
      .filter((g: any) => Boolean(g.url));
    if (mapped.length === 0) {
      return officialItem?.video?.play_addr?.url_list?.[0] || '';
    }
    const h264Only = mapped.filter((g) => g.isH264);
    const pool = h264Only.length > 0 ? h264Only : mapped;
    if (targetBucket !== null) {
      const exact = pool.find((g) => g.bucket === targetBucket);
      if (exact) return exact.url;
      const nearestLower = [...pool].filter((g) => g.bucket <= targetBucket).sort((a, b) => b.bucket - a.bucket);
      if (nearestLower[0]) return nearestLower[0].url;
    }
    const desc = [...pool].sort((a, b) => b.bucket - a.bucket || b.bitRate - a.bitRate);
    return desc[0]?.url || '';
  };

  // Ensure TikWM/third-party HD URLs that encode as ByteVC1/HEVC are automatically swapped to clean H.264 (avc1)
  const ensureSafeH264VideoCandidate = async (primaryCandidate: string, targetBucket: number | null): Promise<string> => {
    if (primaryCandidate && primaryCandidate.startsWith('http')) {
      const verdict = await probeRemoteMp4CodecVerdict(primaryCandidate);
      if (verdict !== 'unsafe') {
        return primaryCandidate;
      }
    }

    const awemeId = extractTikTokAwemeId(target) || (data.id && /^\d+$/.test(String(data.id)) ? String(data.id) : '');
    const fallbacks: string[] = [];
    if (standardPlayUrl && standardPlayUrl !== primaryCandidate) fallbacks.push(standardPlayUrl);

    const [offUrl, webData] = await Promise.all([
      awemeId ? pickOfficialFeedStream(awemeId, targetBucket).catch(() => '') : Promise.resolve(''),
      data._sourceEngine !== 'TikTok Web HTML' ? fetchTikTokWebHtmlData(cleanTikTokUrl(target), awemeId).catch(() => null) : Promise.resolve(null)
    ]);
    if (offUrl && offUrl !== primaryCandidate) fallbacks.unshift(offUrl);
    if (webData?.gears?.length && targetBucket !== null) {
      const matchedWebGear =
        webData.gears.find((g) => g.bucket === targetBucket) ||
        webData.gears.find((g) => g.bucket <= targetBucket);
      if (matchedWebGear?.url && matchedWebGear.url !== primaryCandidate) fallbacks.unshift(matchedWebGear.url);
    }
    if (webData?.hdplay && webData.hdplay !== primaryCandidate && (targetBucket === null || targetBucket >= 1080)) {
      fallbacks.push(webData.hdplay);
    }
    if (webData?.play && webData.play !== primaryCandidate) fallbacks.push(webData.play);

    const uniqueCandidates = Array.from(new Set(fallbacks))
      .map((c) => pickFresh(c))
      .filter((c): c is string => Boolean(c));

    if (uniqueCandidates.length > 0) {
      const probed = await Promise.all(
        uniqueCandidates.map(async (cleanCand) => ({
          url: cleanCand,
          verdict: await probeRemoteMp4CodecVerdict(cleanCand)
        }))
      );
      const exactH264 = probed.find((p) => p.verdict === 'h264');
      if (exactH264) return exactH264.url;
      const nonUnsafe = probed.find((p) => p.verdict !== 'unsafe');
      if (nonUnsafe) return nonUnsafe.url;
    }

    return primaryCandidate || standardPlayUrl || wmPlayUrl || '';
  };

  // Strategy A: Original -> Highest native H.264 master stream untouched without encode
  if (isOriginal) {
    const chosen = await ensureSafeH264VideoCandidate(hdPlayUrl || standardPlayUrl, null);
    if (chosen && chosen.startsWith('http')) {
      return {
        downloadUrl: chosen,
        quality: 'Original (Stream Asli H.264)'
      };
    }
  }

  // Strategy B: Match authentic gear bucket if extracted from bitrateInfo / OfficialFeed
  const gearsList = Array.isArray(data.gears) ? data.gears : [];
  if (gearsList.length > 0) {
    const exactGear =
      gearsList.find((g) => g.bucket === requestedBucket) ||
      gearsList.find((g) => g.bucket <= requestedBucket) ||
      gearsList[gearsList.length - 1];
    const gearUrl = pickFresh(exactGear?.url);
    if (gearUrl) {
      const chosen = await ensureSafeH264VideoCandidate(gearUrl, exactGear.bucket);
      if (chosen && chosen.startsWith('http')) {
        return {
          downloadUrl: chosen,
          quality: `${exactGear.resolution} (Tanpa Watermark)`
        };
      }
    }
  }

  // Strategy C: Distinct HD vs SD stream fallback when provider only gave hdplay & play
  const preferLower = requestedBucket <= 720;
  const candidatePoolUrl = preferLower
    ? (standardPlayUrl || hdPlayUrl)
    : (hdPlayUrl || standardPlayUrl);
  const chosen = await ensureSafeH264VideoCandidate(candidatePoolUrl || wmPlayUrl, requestedBucket);
  if (chosen && chosen.startsWith('http')) {
    const actualRes =
      preferLower && standardPlayUrl
        ? (requestedBucket <= 540 ? '540p' : '720p')
        : (hdPlayUrl ? '1080p' : '720p');
    return {
      downloadUrl: chosen,
      quality: `${actualRes} (Tanpa Watermark)`
    };
  }

  throw new Error('Server 2: Tidak dapat menemukan tautan unduhan video untuk resolusi yang dipilih.');
}

/**
 * Multi-engine candidate URL collector for proxy CDN expiry & error recovery.
 * Queries TikWM, TikVideoApp, WebHTML, OfficialFeed, and SSSTik concurrently and returns
 * ordered distinct stream URLs (cookie-free CDNs prioritized first).
 */
export async function collectTikTokCandidateUrls(
  url: string,
  _formatId: string,
  resolution: string,
  type: string,
  failedUrl = ''
): Promise<string[]> {
  const target = await resolveTikTokShortUrl(url);
  const cleaned = cleanTikTokUrl(target);
  const awemeId = extractTikTokAwemeId(cleaned) || extractTikTokAwemeId(target);
  const isAudio = type === 'audio' || /audio|mp3/i.test(resolution);
  const isPhotos = type === 'photos';
  const preferSd = /720|480|360/i.test(resolution);

  const settled = await Promise.allSettled([
    fetchTikVideoAppData(cleaned),
    queryTikWMPaced(cleaned, 'https://www.tikwm.com').then((j) => (j.code === 0 && j.data ? j.data : null)),
    fetchTikTokWebHtmlData(cleaned, awemeId),
    fetchSSSTikData(cleaned),
    awemeId ? fetchOfficialTikTokFeed(awemeId).then((it) => convertOfficialFeedToTikWMData(it, awemeId)) : Promise.resolve(null)
  ]);

  const rawUrls: string[] = [];
  const push = (u?: string) => {
    const abs = ensureAbsoluteUrl(u);
    if (!abs || !abs.startsWith('http')) return;
    if (failedUrl && abs === failedUrl && !getTikTokCdnCookieForUrl(abs)) return;
    rawUrls.push(abs);
  };

  for (const r of settled) {
    if (r.status !== 'fulfilled' || !r.value) continue;
    const d = r.value;
    if (isPhotos && Array.isArray(d.images) && d.images.length > 0) {
      d.images.forEach((im) => push(im));
    } else if (isAudio) {
      push(d.music);
      push(d.music_info?.play);
      push(d.play);
      push(d.hdplay);
    } else if (preferSd) {
      push(d.play);
      push(d.hdplay);
      push(d.wmplay);
    } else {
      push(d.hdplay);
      push(d.play);
      push(d.wmplay);
    }
  }

  const deduped = Array.from(new Set(rawUrls));
  // Rank truly cookie-free CDN links ahead of aweme/v1/play and webapp-prime
  const scoreUrl = (u: string): number => {
    if (u.includes('webapp-prime.tiktok.com')) return 4;
    if (u.includes('/aweme/v1/play')) return 3;
    if (u.includes('dl.snapcdn.app')) return 2;
    return 1;
  };
  return deduped.sort((a, b) => scoreUrl(a) - scoreUrl(b)).slice(0, 8);
}

export function buildAuthenticTikTokVideoFormats(data: TikWMData, sourceLabel = 'Server 2'): MediaFormat[] {
  const out: MediaFormat[] = [];
  if (Array.isArray(data.gears) && data.gears.length > 0) {
    for (const gear of data.gears) {
      const idSlug = gear.resolution.toLowerCase().replace(/[^a-z0-9]/g, '');
      const label =
        gear.resolution === '4K' ? '4K Ultra HD (2160p Tanpa Watermark)'
          : gear.resolution === '2K' ? '2K Quad HD (1440p Tanpa Watermark)'
            : gear.resolution === '1080p' ? '1080p Full HD (Tanpa Watermark)'
              : gear.resolution === '720p' ? '720p HD (Tanpa Watermark)'
                : gear.resolution === '540p' ? '540p qHD (Tanpa Watermark)'
                  : gear.resolution === '480p' ? '480p SD (Hemat Data)'
                    : '360p Ringan';
      out.push({
        id: `tt-${idSlug}`,
        quality: label,
        resolution: gear.resolution,
        type: 'video',
        extension: 'mp4',
        ...(gear.size ? { filesize: formatBytes(gear.size), filesizeBytes: gear.size } : {}),
        url: '',
        isDirect: true,
        needsResolution: true,
        note: `Stream asli ${gear.width && gear.height ? `${gear.width}×${gear.height}` : gear.resolution} tanpa watermark (${sourceLabel})`
      });
    }
    return out;
  }

  const hasDistinctHdAndSd = Boolean(data.hdplay && data.play && data.hdplay !== data.play);
  if (data.hdplay) {
    out.push({
      id: 'tt-1080',
      quality: '1080p Full HD (Tanpa Watermark)',
      resolution: '1080p',
      type: 'video',
      extension: 'mp4',
      filesize: data.hd_size ? formatBytes(data.hd_size) : (data.size ? formatBytes(data.size) : undefined),
      filesizeBytes: data.hd_size || data.size,
      url: '',
      isDirect: true,
      needsResolution: true,
      note: `Stream HD tertinggi asli tanpa watermark (${sourceLabel})`
    });
  }
  if (data.play && (hasDistinctHdAndSd || !data.hdplay)) {
    out.push({
      id: 'tt-720',
      quality: '720p HD (Tanpa Watermark)',
      resolution: '720p',
      type: 'video',
      extension: 'mp4',
      filesize: data.size ? formatBytes(data.size) : undefined,
      filesizeBytes: data.size,
      url: '',
      isDirect: true,
      needsResolution: true,
      note: `Stream standar tanpa watermark (${sourceLabel})`
    });
  }
  if (out.length === 0 && (data.wmplay || !data.images?.length)) {
    out.push({
      id: 'tt-720',
      quality: '720p HD (Tanpa Watermark)',
      resolution: '720p',
      type: 'video',
      extension: 'mp4',
      filesize: data.size ? formatBytes(data.size) : undefined,
      filesizeBytes: data.size,
      url: '',
      isDirect: true,
      needsResolution: true,
      note: `Stream standar TikTok (${sourceLabel})`
    });
  }
  return out;
}

/**
 * =========================================================================
 * SERVER 2 TIKTOK METADATA SCRAPER
 * =========================================================================
 * Scrapes metadata and builds only authentic formats matching real streams.
 */
export async function scrapeTikTokServer2(rawUrl: string): Promise<MediaMetadata> {
  const target = await resolveTikTokShortUrl(rawUrl);
  const data = await getCachedOrFetchTikTokData(target);

  const rawImages: string[] = Array.isArray(data.images)
    ? data.images.map((img) => ensureAbsoluteUrl(img)).filter((img) => img.startsWith('http'))
    : [];
  const isPhotoSlide = rawImages.length > 0;

  const thumbnail =
    ensureAbsoluteUrl(data.ai_dynamic_cover) ||
    ensureAbsoluteUrl(data.origin_cover) ||
    ensureAbsoluteUrl(data.cover) ||
    (rawImages[0] || '');

  const durationSec = typeof data.duration === 'number' ? data.duration : 0;
  const durationFormatted = formatDuration(durationSec);
  const title = data.title || (isPhotoSlide ? 'TikTok Photo Slideshow' : 'Video TikTok');
  const author = data.author?.nickname || data.author?.unique_id || 'Kreator TikTok';
  const authorUrl = data.author?.unique_id ? `https://www.tiktok.com/@${data.author.unique_id}` : undefined;

  const formats: MediaFormat[] = [];

  // Photo slide collection formats
  if (isPhotoSlide) {
    formats.push({
      id: 'tt-photos-all',
      quality: rawImages.length > 1 ? `Koleksi Foto (${rawImages.length} Slide HD)` : 'Foto TikTok HD (Resolusi Asli)',
      resolution: 'HD Foto',
      type: 'photos',
      extension: 'jpg',
      url: rawImages[0],
      isDirect: true,
      needsResolution: false,
      note: rawImages.length > 1 ? `${rawImages.length} foto resolusi penuh siap unduh` : 'Foto resolusi penuh siap unduh'
    });

    rawImages.slice(0, 10).forEach((imgUrl, i) => {
      formats.push({
        id: `tt-photo-${i + 1}`,
        quality: `Foto Slide #${i + 1}`,
        resolution: 'HD Foto',
        type: 'photos',
        extension: 'jpg',
        url: imgUrl,
        isDirect: true,
        needsResolution: false,
        note: `Gambar ke-${i + 1}`
      });
    });
  }

  if (!isPhotoSlide || data.hdplay || data.play || data.wmplay) {
    formats.push(...buildAuthenticTikTokVideoFormats(data, 'Server 2'));
  }

  // Audio MP3 (320 / 256 / 128 kbps)
  const audioDur = durationSec > 0 ? durationSec : 30;
  [
    { kbps: 320, id: 'tt-audio', label: '320 kbps (Original Sound MP3 • Jernih)', note: data.music_info?.title ? `Audio: ${data.music_info.title}` : 'Audio musik MP3 320 kbps jernih' },
    { kbps: 256, id: 'tt-audio-256', label: '256 kbps (MP3 Kualitas Tinggi)', note: 'Audio MP3 256 kbps jernih' },
    { kbps: 128, id: 'tt-audio-128', label: '128 kbps (MP3 Standar • Ringan)', note: 'Ukuran file lebih ringan' }
  ].forEach((opt) => {
    formats.push({
      id: opt.id,
      quality: opt.label,
      resolution: `${opt.kbps} kbps`,
      type: 'audio',
      extension: 'mp3',
      filesize: durationSec > 0 ? `~ ${Math.max(0.2, +((audioDur * opt.kbps) / 8 / 1024).toFixed(1))} MB` : undefined,
      url: '',
      isDirect: true,
      needsResolution: true,
      note: opt.note
    });
  });

  const songInfo = buildMetadataSongHint({
    rawTitle: data.music_info?.title,
    rawArtist: data.music_info?.author,
    rawCover: data.music_info?.cover,
    creatorHint: author
  });

  return {
    id: data.id ? String(data.id) : `tt-${Date.now()}`,
    url: target,
    platform: 'tiktok',
    title,
    author,
    authorUrl,
    thumbnail,
    duration: durationSec,
    durationFormatted,
    views: data.play_count,
    likes: data.digg_count,
    comments: data.comment_count,
    ...(songInfo ? { songInfo } : {}),
    formats,
    images: rawImages.length > 0 ? rawImages : undefined,
    isPhotoSlide,
    source: 'Server 2 TikTok Scraper',
    createdAt: new Date().toISOString()
  };
}
