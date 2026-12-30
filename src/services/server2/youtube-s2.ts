/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import type { MediaMetadata, MediaFormat, SongInfo } from '../../types/index.ts';
import { buildMetadataSongHint } from '../songHints.ts';

const SAVETUBE_SECRET_HEX = 'C5D58EF67A7584E4A29F6C35BBC4EB12';
const FALLBACK_CDNS = ['cdn403.savetube.vip', 'cdn400.savetube.vip', 'cdn406.savetube.vip', 'cdn401.savetube.vip'];

interface SaveTubeVideoFormat {
  quality: number;
  label?: string;
  width?: number;
  height?: number;
  url?: string | null;
  default_selected?: number;
}

interface SaveTubeAudioFormat {
  quality: number;
  label?: string;
  url?: string | null;
}

interface SaveTubeInfo {
  id?: string;
  key: string;
  url?: string;
  title?: string;
  thumbnail?: string;
  duration?: number;
  durationLabel?: string;
  video_formats?: SaveTubeVideoFormat[];
  audio_formats?: SaveTubeAudioFormat[];
  thumbnail_formats?: Array<{ url?: string }>;
}

// Short-lived in-memory caches for speed (zero redundant /random-cdn or /v2/info calls)
let cachedCdnHost: { host: string; expiresAt: number } | null = null;
const infoCache = new Map<string, { cdn: string; info: SaveTubeInfo; expiresAt: number }>();

function formatDuration(seconds?: number): string {
  if (!seconds || isNaN(seconds) || seconds <= 0) return '00:00';
  const s = Math.round(seconds);
  const hrs = Math.floor(s / 3600);
  const mins = Math.floor((s % 3600) / 60);
  const secs = s % 60;
  if (hrs > 0) {
    return `${hrs.toString().padStart(2, '0')}:${mins.toString().padStart(2, '0')}:${secs.toString().padStart(2, '0')}`;
  }
  return `${mins.toString().padStart(2, '0')}:${secs.toString().padStart(2, '0')}`;
}

/**
 * Detects whether a YouTube URL points to a Community Post / Photo Post.
 */
export function isYouTubePostUrl(url: string): boolean {
  const trimmed = url.trim();
  return (
    /youtube\.com\/post\/[A-Za-z0-9_-]+/i.test(trimmed) ||
    (/youtube\.com\/.*\/(?:community|posts)/i.test(trimmed) && /[?&]lb=[A-Za-z0-9_-]+/i.test(trimmed)) ||
    /youtube\.com\/channel\/[^/]+\/community/i.test(trimmed) ||
    /youtube\.com\/@[^/]+\/(?:community|posts)/i.test(trimmed)
  );
}

/**
 * Extracts YouTube post ID (e.g. Ugkx...) from /post/<id> or ?lb=<id>.
 */
export function extractYouTubePostId(url: string): string {
  const postMatch = url.match(/youtube\.com\/post\/([A-Za-z0-9_-]+)/i);
  if (postMatch?.[1]) return postMatch[1];
  const lbMatch = url.match(/[?&]lb=([A-Za-z0-9_-]+)/i);
  if (lbMatch?.[1]) return lbMatch[1];
  return '';
}

/**
 * Extracts the 11-character YouTube video ID from watch, shorts, embed, live, or youtu.be URLs.
 */
export function extractYouTubeVideoId(url: string): string {
  const m = url.match(/(?:youtube\.com\/(?:watch\?[^#]*v=|shorts\/|embed\/|live\/|v\/)|youtu\.be\/)([A-Za-z0-9_-]{11})/i);
  return m?.[1] || '';
}

/**
 * Normalizes any YouTube video/shorts/youtu.be link to canonical watch URL.
 */
export function canonicalizeYouTubeUrl(url: string): string {
  const vid = extractYouTubeVideoId(url);
  return vid ? `https://www.youtube.com/watch?v=${vid}` : url.trim();
}

export function isYouTubeMusicUrl(url?: string | null): boolean {
  if (!url || typeof url !== 'string') return false;
  return /(?:^|\/\/)music\.youtube\.com\//i.test(url.trim());
}

/**
 * Upgrades yt3.ggpht.com / lh3.googleusercontent.com community post image URLs
 * to original full lossless resolution without square crop.
 */
function upgradeYouTubeImageUrl(rawUrl: string): string {
  const cleaned = rawUrl.replace(/\\u0026/g, '&').replace(/\\/g, '').trim();
  if (!cleaned.startsWith('http')) return '';
  if (/(?:yt3\.ggpht\.com|lh3\.googleusercontent\.com|yt4\.ggpht\.com)/i.test(cleaned)) {
    const eqIdx = cleaned.indexOf('=');
    if (eqIdx !== -1) {
      return `${cleaned.slice(0, eqIdx)}=s0-nd-v1`;
    }
    return `${cleaned}=s0-nd-v1`;
  }
  return cleaned;
}

function pickLargestThumbnail(thumbnails?: Array<{ url?: string; width?: number; height?: number }>): string {
  if (!Array.isArray(thumbnails) || thumbnails.length === 0) return '';
  const sorted = [...thumbnails]
    .filter((t) => typeof t?.url === 'string' && t.url.startsWith('http'))
    .sort((a, b) => ((b.width || 0) * (b.height || 0)) - ((a.width || 0) * (a.height || 0)));
  return sorted[0]?.url ? upgradeYouTubeImageUrl(sorted[0].url) : '';
}

function findBackstagePost(node: any): any | null {
  if (!node || typeof node !== 'object') return null;
  if (node.backstagePostRenderer) return node.backstagePostRenderer;
  if (node.sharedPostRenderer?.originalPost?.backstagePostRenderer) {
    return node.sharedPostRenderer.originalPost.backstagePostRenderer;
  }
  if (Array.isArray(node)) {
    for (const item of node) {
      const found = findBackstagePost(item);
      if (found) return found;
    }
  } else {
    for (const val of Object.values(node)) {
      if (val && typeof val === 'object') {
        const found = findBackstagePost(val);
        if (found) return found;
      }
    }
  }
  return null;
}

function extractRunsText(runsObj: any): string {
  if (!runsObj) return '';
  if (typeof runsObj.simpleText === 'string') return runsObj.simpleText.trim();
  if (Array.isArray(runsObj.runs)) {
    return runsObj.runs.map((r: any) => r?.text || '').join('').trim();
  }
  return '';
}

/**
 * =========================================================================
 * YOUTUBE COMMUNITY POST / PHOTO SLIDE SCRAPER
 * =========================================================================
 * Supports single image posts, multi-image carousel slideshows (foto slide),
 * poll images, and community posts sharing a YouTube video.
 */
export async function scrapeYouTubePost(rawUrl: string): Promise<MediaMetadata> {
  const postId = extractYouTubePostId(rawUrl);
  const fetchUrl = postId ? `https://www.youtube.com/post/${encodeURIComponent(postId)}` : rawUrl.trim();

  const res = await fetch(fetchUrl, {
    headers: {
      'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/133.0.0.0 Safari/537.36',
      'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
      'Accept-Language': 'en-US,en;q=0.9',
      'Cookie': 'CONSENT=YES+1; SOCS=CAI'
    },
    signal: AbortSignal.timeout(9000)
  });

  if (!res.ok) {
    throw new Error(`Gagal memuat postingan YouTube (HTTP ${res.status}).`);
  }

  const html = await res.text();
  const dataMatch =
    html.match(/var\s+ytInitialData\s*=\s*(\{.+?\})\s*;\s*<\/script>/s) ||
    html.match(/window\["ytInitialData"\]\s*=\s*(\{.+?\})\s*;/s);

  if (!dataMatch?.[1]) {
    throw new Error('Data postingan YouTube tidak ditemukan pada halaman.');
  }

  let initialData: any;
  try {
    initialData = JSON.parse(dataMatch[1]);
  } catch {
    throw new Error('Gagal mengurai struktur data postingan YouTube.');
  }

  const post = findBackstagePost(initialData);
  if (!post) {
    throw new Error('Postingan Komunitas YouTube tidak ditemukan atau bersifat privat.');
  }

  const author = extractRunsText(post.authorText) || 'YouTube Creator';
  const authorNav = post.authorEndpoint?.browseEndpoint?.canonicalBaseUrl;
  const authorUrl = authorNav ? `https://www.youtube.com${authorNav}` : undefined;
  const caption = extractRunsText(post.contentText);
  const title = caption ? caption.slice(0, 140) : `Postingan Komunitas ${author}`;

  const likes =
    extractRunsText(post.voteCount) ||
    post.actionButtons?.commentActionButtonsRenderer?.likeButton?.toggleButtonRenderer?.accessibilityData?.accessibilityData?.label?.match(/([\d,.KMB]+)/i)?.[1];
  const comments =
    extractRunsText(post.actionButtons?.commentActionButtonsRenderer?.replyButton?.buttonRenderer?.text);

  const images: string[] = [];
  const att = post.backstageAttachment;

  // 1. Multi-image carousel (YouTube Photo Slide)
  if (att?.postMultiImageRenderer?.images && Array.isArray(att.postMultiImageRenderer.images)) {
    for (const item of att.postMultiImageRenderer.images) {
      const thumbs = item?.backstageImageRenderer?.image?.thumbnails;
      const imgUrl = pickLargestThumbnail(thumbs);
      if (imgUrl && !images.includes(imgUrl)) {
        images.push(imgUrl);
      }
    }
  }

  // 2. Single image attachment
  if (att?.backstageImageRenderer?.image?.thumbnails) {
    const imgUrl = pickLargestThumbnail(att.backstageImageRenderer.image.thumbnails);
    if (imgUrl && !images.includes(imgUrl)) {
      images.push(imgUrl);
    }
  }

  // 3. Poll choices with images
  if (Array.isArray(att?.pollRenderer?.choices)) {
    for (const ch of att.pollRenderer.choices) {
      const imgUrl = pickLargestThumbnail(ch?.image?.thumbnails);
      if (imgUrl && !images.includes(imgUrl)) {
        images.push(imgUrl);
      }
    }
  }

  // 4. If post shares a YouTube video without images, delegate to video scraper
  const attachedVideoId = att?.videoRenderer?.videoId;
  if (images.length === 0 && typeof attachedVideoId === 'string' && attachedVideoId.length === 11) {
    return await scrapeYouTubeServer2(`https://www.youtube.com/watch?v=${attachedVideoId}`);
  }

  if (images.length === 0) {
    throw new Error('Postingan Komunitas YouTube ini hanya berisi teks tanpa foto atau video.');
  }

  const isPhotoSlide = images.length > 1;
  const formats: MediaFormat[] = [];

  if (isPhotoSlide) {
    formats.push({
      id: 'yt-photos-all',
      quality: `Koleksi Foto YouTube (${images.length} Slide HD)`,
      resolution: 'HD Foto',
      type: 'photos',
      extension: 'jpg',
      url: images[0],
      isDirect: true,
      needsResolution: false,
      note: `${images.length} foto resolusi asli siap unduh (ZIP)`
    });

    images.forEach((imgUrl, idx) => {
      formats.push({
        id: `yt-photo-${idx + 1}`,
        quality: `Foto Slide #${idx + 1} (Resolusi Asli)`,
        resolution: 'HD Foto',
        type: 'photos',
        extension: 'jpg',
        url: imgUrl,
        isDirect: true,
        needsResolution: false,
        note: `Gambar slide ke-${idx + 1} tanpa crop`
      });
    });
  } else {
    formats.push({
      id: 'yt-photo-1',
      quality: 'Foto YouTube HD (Resolusi Asli)',
      resolution: 'HD Foto',
      type: 'photos',
      extension: 'jpg',
      url: images[0],
      isDirect: true,
      needsResolution: false,
      note: 'Foto postingan YouTube resolusi penuh tanpa kompresi'
    });
  }

  return {
    id: postId || `yt-post-${Date.now()}`,
    url: fetchUrl,
    platform: 'youtube',
    title,
    author,
    authorUrl,
    thumbnail: images[0],
    duration: 0,
    durationFormatted: `${images.length} Foto`,
    likes,
    comments,
    formats,
    images,
    isPhotoSlide,
    source: 'Server 2 YouTube Post Engine',
    createdAt: new Date().toISOString()
  };
}

/**
 * Decrypts SaveTube AES-128-CBC encrypted info payload using Web Crypto API
 * (works natively in both Node.js 22+ and modern browsers with zero Node-only imports).
 */
async function decryptSaveTubePayload(base64Payload: string): Promise<SaveTubeInfo> {
  const keyBytes = new Uint8Array(
    (SAVETUBE_SECRET_HEX.match(/.{1,2}/g) || []).map((b) => parseInt(b, 16))
  );
  const rawBinaryStr = atob(base64Payload);
  const rawBytes = new Uint8Array(rawBinaryStr.length);
  for (let i = 0; i < rawBinaryStr.length; i++) {
    rawBytes[i] = rawBinaryStr.charCodeAt(i);
  }
  const iv = rawBytes.slice(0, 16);
  const ciphertext = rawBytes.slice(16);

  const cryptoKey = await globalThis.crypto.subtle.importKey(
    'raw',
    keyBytes,
    { name: 'AES-CBC' },
    false,
    ['decrypt']
  );
  const decryptedBuffer = await globalThis.crypto.subtle.decrypt(
    { name: 'AES-CBC', iv },
    cryptoKey,
    ciphertext
  );
  const jsonStr = new TextDecoder().decode(decryptedBuffer);
  return JSON.parse(jsonStr) as SaveTubeInfo;
}

let saveTubeCooldownUntil = 0;
const cnvInfoCache = new Map<string, { title: string; expiresAt: number }>();
const cliptoInfoCache = new Map<string, { info: CliptoYouTubeInfo; expiresAt: number }>();

interface CliptoMediaItem {
  type?: string;
  quality?: string;
  width?: number;
  height?: number;
  bitrate?: number;
  size?: number;
  contentLength?: number | string;
  extension?: string;
  is_audio?: boolean;
  url?: string;
}

interface CliptoYouTubeInfo {
  success?: boolean;
  title?: string;
  author?: string;
  thumbnail?: string;
  duration?: number;
  medias?: CliptoMediaItem[];
}

const CNV_HEADERS: Record<string, string> = {
  'Content-Type': 'application/json',
  'Accept': '*/*',
  'Accept-Language': 'en-US,en;q=0.9',
  'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/133.0.0.0 Safari/537.36',
  'Origin': 'https://cnvmp3.com',
  'Referer': 'https://cnvmp3.com/v55',
  'Sec-Fetch-Dest': 'empty',
  'Sec-Fetch-Mode': 'cors',
  'Sec-Fetch-Site': 'same-origin'
};

function isPublicHttpUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;
    const host = parsed.hostname.toLowerCase();
    if (
      host === 'localhost' ||
      host === '127.0.0.1' ||
      host === '0.0.0.0' ||
      host === '::1' ||
      host.startsWith('10.') ||
      host.startsWith('192.168.') ||
      host.startsWith('169.254.') ||
      /^172\.(1[6-9]|2\d|3[01])\./.test(host) ||
      host.endsWith('.local') ||
      host.endsWith('.internal')
    ) {
      return false;
    }
    return true;
  } catch {
    return false;
  }
}

function encodeCnvDownloadLink(rawLink: string): string {
  const trimmed = rawLink.trim();
  const fileMarker = '?file=';
  const idx = trimmed.indexOf(fileMarker);
  if (idx !== -1) {
    const prefix = trimmed.slice(0, idx + fileMarker.length);
    const fileVal = trimmed.slice(idx + fileMarker.length);
    const safeVal = encodeURI(fileVal)
      .replace(/&/g, '%26')
      .replace(/#/g, '%23')
      .replace(/\+/g, '%2B');
    return `${prefix}${safeVal}`;
  }
  return encodeURI(trimmed);
}

function sanitizeCnvTitle(title?: string): string {
  const cleaned = String(title || '')
    .replace(/[^a-zA-Z0-9 _-]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 60);
  return cleaned || 'youtube_video';
}

async function fetchCnvVideoData(canonicalUrl: string, videoId: string, forceRefresh = false): Promise<{ title: string }> {
  if (!forceRefresh && videoId) {
    const cached = cnvInfoCache.get(videoId);
    if (cached && Date.now() < cached.expiresAt) {
      return { title: cached.title };
    }
  }

  const res = await fetch('https://cnvmp3.com/get_video_data.php', {
    method: 'POST',
    headers: CNV_HEADERS,
    body: JSON.stringify({ url: canonicalUrl, token: '1234' }),
    signal: AbortSignal.timeout(9000)
  });

  if (!res.ok) {
    throw new Error(`CNV YouTube info HTTP ${res.status}`);
  }

  const json = await res.json();
  if (!json?.success || json?.error) {
    throw new Error(json?.error || 'CNV YouTube tidak dapat memproses tautan ini.');
  }

  const title = typeof json.title === 'string' && json.title.trim() ? json.title.trim() : 'YouTube Video';
  if (videoId) {
    cnvInfoCache.set(videoId, { title, expiresAt: Date.now() + 10 * 60 * 1000 });
  }
  return { title };
}

async function fetchCliptoYouTubeInfo(canonicalUrl: string, videoId: string): Promise<CliptoYouTubeInfo | null> {
  if (videoId) {
    const cached = cliptoInfoCache.get(videoId);
    if (cached && Date.now() < cached.expiresAt) {
      return cached.info;
    }
  }

  try {
    const res = await fetch('https://www.clipto.com/api/youtube', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Accept': 'application/json, text/plain, */*',
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/133.0.0.0 Safari/537.36',
        'Origin': 'https://www.clipto.com',
        'Referer': 'https://www.clipto.com/id/media-downloader/youtube-downloader'
      },
      body: JSON.stringify({ url: canonicalUrl }),
      signal: AbortSignal.timeout(10000)
    });
    if (!res.ok) return null;
    const json = (await res.json()) as CliptoYouTubeInfo;
    if (json?.success && Array.isArray(json.medias) && json.medias.length > 0) {
      if (videoId) {
        cliptoInfoCache.set(videoId, { info: json, expiresAt: Date.now() + 5 * 60 * 1000 });
      }
      return json;
    }
    return null;
  } catch {
    return null;
  }
}

async function checkCnvDatabase(videoId: string, cnvQuality: number, formatValue: 0 | 1): Promise<string | null> {
  if (!videoId) return null;
  try {
    const res = await fetch('https://cnvmp3.com/check_database.php', {
      method: 'POST',
      headers: CNV_HEADERS,
      body: JSON.stringify({ youtube_id: videoId, quality: cnvQuality, formatValue }),
      signal: AbortSignal.timeout(4500)
    });
    if (!res.ok) return null;
    const json = await res.json();
    const rawPath = json?.data?.server_path;
    if (!json?.error && typeof rawPath === 'string' && rawPath.startsWith('http')) {
      const encoded = encodeCnvDownloadLink(rawPath);
      return isPublicHttpUrl(encoded) ? encoded : null;
    }
    return null;
  } catch {
    return null;
  }
}

async function callCnvConvert(
  canonicalUrl: string,
  cnvQuality: number,
  cleanTitle: string,
  formatValue: 0 | 1
): Promise<string | null> {
  try {
    const res = await fetch('https://cnvmp3.com/download_video_ucep.php', {
      method: 'POST',
      headers: CNV_HEADERS,
      body: JSON.stringify({
        url: canonicalUrl,
        quality: cnvQuality,
        title: cleanTitle,
        formatValue
      }),
      signal: AbortSignal.timeout(45000)
    });
    if (!res.ok) return null;
    const json = await res.json();
    if (json?.error || !json?.success) return null;
    const rawLink = json?.download_link;
    if (typeof rawLink === 'string' && rawLink.startsWith('http')) {
      const encoded = encodeCnvDownloadLink(rawLink);
      return isPublicHttpUrl(encoded) ? encoded : null;
    }
    return null;
  } catch {
    return null;
  }
}

function mapKbpsToCnvAudioQuality(kbps: number): number {
  if (kbps >= 320) return 0;
  if (kbps >= 192) return 1; // 256 kbps in cnvmp3
  if (kbps >= 112) return 4; // 128 kbps in cnvmp3
  return 5; // 96 kbps in cnvmp3
}

async function resolveCnvmp3Download(
  canonicalUrl: string,
  videoId: string,
  requestedHeight: number,
  isAudio: boolean,
  requestedKbps: number,
  forceRefresh = false
): Promise<{ downloadUrl: string; quality: string }> {
  const { title } = await fetchCnvVideoData(canonicalUrl, videoId, forceRefresh);
  const cleanTitle = sanitizeCnvTitle(title);

  if (isAudio) {
    const primaryCode = mapKbpsToCnvAudioQuality(requestedKbps);
    const audioCodes = primaryCode === 4 ? [4, 1, 0] : [primaryCode, 4, 1];
    for (const code of audioCodes) {
      if (!forceRefresh) {
        const dbUrl = await checkCnvDatabase(videoId, code, 1);
        if (dbUrl) {
          return {
            downloadUrl: dbUrl,
            quality: `MP3 Audio (${requestedKbps || 128} kbps)`
          };
        }
      }
      const dlUrl = await callCnvConvert(canonicalUrl, code, cleanTitle, 1);
      if (dlUrl) {
        return {
          downloadUrl: dlUrl,
          quality: `MP3 Audio (${requestedKbps || 128} kbps)`
        };
      }
    }
    throw new Error('Server 2 YouTube: Gagal mengonversi audio MP3.');
  }

  // cnvmp3 natively supports 1080, 720, 480, 360, 240 (higher targets like 2K/4K fetch 1080p here and proxy-download encodes exact target height)
  const clampedStart =
    requestedHeight >= 1080 ? 1080 :
    requestedHeight >= 720 ? 720 :
    requestedHeight >= 480 ? 480 :
    requestedHeight >= 360 ? 360 : 240;

  const candidateQualities = [...new Set([clampedStart, 720, 480, 360])];

  for (const q of candidateQualities) {
    if (!forceRefresh) {
      const dbUrl = await checkCnvDatabase(videoId, q, 0);
      if (dbUrl) {
        const meta = mapNumericQualityToMeta(q);
        return {
          downloadUrl: dbUrl,
          quality: `${meta.res} MP4`
        };
      }
    }
    const dlUrl = await callCnvConvert(canonicalUrl, q, cleanTitle, 0);
    if (dlUrl) {
      const meta = mapNumericQualityToMeta(q);
      return {
        downloadUrl: dlUrl,
        quality: `${meta.res} MP4`
      };
    }
  }

  throw new Error('Server 2 YouTube: Gagal menyiapkan stream video untuk resolusi ini.');
}

const MP3YT_HEADERS_BASE: Record<string, string> = {
  'Accept': '*/*',
  'Accept-Language': 'en-US,en;q=0.9',
  'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/133.0.0.0 Safari/537.36',
  'Origin': 'https://iframe.y2meta-uk.com',
  'Referer': 'https://iframe.y2meta-uk.com/'
};

function formatApproxBytes(bytes?: number): string | undefined {
  if (!bytes || !Number.isFinite(bytes) || bytes <= 0) return undefined;
  const k = 1024;
  const sizes = ['Bytes', 'KB', 'MB', 'GB'];
  const i = Math.min(sizes.length - 1, Math.floor(Math.log(bytes) / Math.log(k)));
  return `~ ${parseFloat((bytes / Math.pow(k, i)).toFixed(1))} ${sizes[i]}`;
}

async function resolveMp3YouTubeDownload(
  canonicalUrl: string,
  requestedHeight: number,
  isAudio: boolean,
  requestedKbps: number
): Promise<{ downloadUrl: string; quality: string; extension: 'mp4' | 'webm' | 'mp3' } | null> {
  try {
    const keyRes = await fetch(`https://api.mp3youtube.cc/v2/sanity/key?link=${encodeURIComponent(canonicalUrl)}`, {
      method: 'GET',
      headers: MP3YT_HEADERS_BASE,
      signal: AbortSignal.timeout(8000)
    });
    if (!keyRes.ok) return null;
    const keyJson = await keyRes.json();
    const token = typeof keyJson?.key === 'string' ? keyJson.key.trim() : '';
    if (!token) return null;

    if (isAudio) {
      const bitrateNum = requestedKbps >= 320 ? 320 : requestedKbps >= 256 ? 256 : requestedKbps >= 192 ? 192 : requestedKbps >= 128 ? 128 : 64;
      const formBody = new URLSearchParams({
        link: canonicalUrl,
        format: 'mp3',
        audioBitrate: String(bitrateNum),
        videoQuality: '720',
        vCodec: 'h264'
      }).toString();

      const convRes = await fetch('https://api.mp3youtube.cc/v2/converter', {
        method: 'POST',
        headers: {
          ...MP3YT_HEADERS_BASE,
          'Content-Type': 'application/x-www-form-urlencoded',
          'key': token
        },
        body: formBody,
        signal: AbortSignal.timeout(25000)
      });
      if (!convRes.ok) return null;
      const convJson = await convRes.json();
      const dlUrl = typeof convJson?.url === 'string' ? convJson.url.trim() : '';
      if (dlUrl && isPublicHttpUrl(dlUrl)) {
        return {
          downloadUrl: dlUrl,
          quality: `MP3 Audio (${bitrateNum} kbps)`,
          extension: 'mp3'
        };
      }
      return null;
    }

    // 4K (2160) & 2K (1440) require vCodec=vp9 (outputs genuine VP9+Opus .webm); <= 1080p uses h264 (.mp4)
    const targetQ =
      requestedHeight >= 2160 ? 2160 :
      requestedHeight >= 1440 ? 1440 :
      requestedHeight >= 1080 ? 1080 :
      requestedHeight >= 720 ? 720 :
      requestedHeight >= 480 ? 480 :
      requestedHeight >= 360 ? 360 :
      requestedHeight >= 240 ? 240 : 144;

    const vCodec = targetQ >= 1440 ? 'vp9' : 'h264';
    const formBody = new URLSearchParams({
      link: canonicalUrl,
      format: 'mp4',
      audioBitrate: '128',
      videoQuality: String(targetQ),
      vCodec
    }).toString();

    const convRes = await fetch('https://api.mp3youtube.cc/v2/converter', {
      method: 'POST',
      headers: {
        ...MP3YT_HEADERS_BASE,
        'Content-Type': 'application/x-www-form-urlencoded',
        'key': token
      },
      body: formBody,
      signal: AbortSignal.timeout(30000)
    });
    if (!convRes.ok) return null;
    const convJson = await convRes.json();
    const dlUrl = typeof convJson?.url === 'string' ? convJson.url.trim() : '';
    const filenameHint = typeof convJson?.filename === 'string' ? convJson.filename.toLowerCase() : '';
    if (dlUrl && isPublicHttpUrl(dlUrl)) {
      const ext: 'webm' | 'mp4' = (vCodec === 'vp9' || filenameHint.endsWith('.webm')) ? 'webm' : 'mp4';
      const meta = mapNumericQualityToMeta(targetQ);
      return {
        downloadUrl: dlUrl,
        quality: `${meta.res} ${ext.toUpperCase()}`,
        extension: ext
      };
    }
    return null;
  } catch {
    return null;
  }
}

async function getSaveTubeCdnHost(forceRefresh = false): Promise<string> {
  if (!forceRefresh && cachedCdnHost && Date.now() < cachedCdnHost.expiresAt) {
    return cachedCdnHost.host;
  }
  try {
    const res = await fetch('https://media.savetube.vip/api/random-cdn', {
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
        'Accept': 'application/json'
      },
      signal: AbortSignal.timeout(4000)
    });
    if (res.ok) {
      const data = await res.json();
      if (data?.cdn && typeof data.cdn === 'string') {
        cachedCdnHost = { host: data.cdn.trim(), expiresAt: Date.now() + 5 * 60 * 1000 };
        return cachedCdnHost.host;
      }
    }
  } catch (e) {
    console.warn('[Server 2 YouTube] random-cdn notice:', e);
  }
  const fallback = FALLBACK_CDNS[Math.floor(Math.random() * FALLBACK_CDNS.length)];
  cachedCdnHost = { host: fallback, expiresAt: Date.now() + 60 * 1000 };
  return fallback;
}

async function fetchSaveTubeInfo(
  canonicalUrl: string,
  videoId: string,
  options?: { forceRefresh?: boolean; excludeCdnHost?: string }
): Promise<{ cdn: string; info: SaveTubeInfo }> {
  const forceRefresh = Boolean(options?.forceRefresh);
  const excludeCdnHost = (options?.excludeCdnHost || '').toLowerCase().trim();

  if (!forceRefresh && Date.now() < saveTubeCooldownUntil) {
    throw new Error('Server 2 SaveTube sedang cooldown.');
  }

  if (forceRefresh && videoId) {
    infoCache.delete(videoId);
  } else {
    const cached = videoId ? infoCache.get(videoId) : undefined;
    if (cached && Date.now() < cached.expiresAt && cached.cdn.toLowerCase() !== excludeCdnHost) {
      return { cdn: cached.cdn, info: cached.info };
    }
  }

  const primaryCdn = await getSaveTubeCdnHost(forceRefresh);
  const rawCandidates = [
    primaryCdn,
    ...FALLBACK_CDNS.filter((c) => c !== primaryCdn)
  ];
  const cdnCandidates = (excludeCdnHost
    ? [
        ...rawCandidates.filter((c) => c.toLowerCase() !== excludeCdnHost),
        ...rawCandidates.filter((c) => c.toLowerCase() === excludeCdnHost)
      ]
    : rawCandidates
  ).slice(0, 3);

  const queryCdn = async (cdn: string): Promise<{ cdn: string; info: SaveTubeInfo }> => {
    const res = await fetch(`https://${cdn}/v2/info`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'User-Agent': 'Mozilla/5.0 (Linux; Android 12; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/133.0.0.0 Mobile Safari/537.36',
        'Referer': 'https://save-tube.com/',
        'Origin': 'https://save-tube.com'
      },
      body: JSON.stringify({ url: canonicalUrl }),
      signal: AbortSignal.timeout(4500)
    });

    if (!res.ok) {
      throw new Error(`HTTP ${res.status} (${cdn})`);
    }

    const json = await res.json();
    if (json?.status && typeof json?.data === 'string' && json.data.length > 16) {
      const info = await decryptSaveTubePayload(json.data);
      if (info?.key) {
        return { cdn, info };
      }
    }
    throw new Error(json?.message || `Payload invalid (${cdn})`);
  };

  try {
    const winner = await Promise.any(cdnCandidates.map((cdn) => queryCdn(cdn)));
    saveTubeCooldownUntil = 0;
    cachedCdnHost = { host: winner.cdn, expiresAt: Date.now() + 5 * 60 * 1000 };
    if (videoId) {
      infoCache.set(videoId, { cdn: winner.cdn, info: winner.info, expiresAt: Date.now() + 4 * 60 * 1000 });
    }
    return winner;
  } catch (aggErr: any) {
    saveTubeCooldownUntil = Date.now() + 2 * 60 * 1000;
    const firstMsg = aggErr?.errors?.[0]?.message || aggErr?.message || '';
    throw new Error(firstMsg ? `Server 2 YouTube gagal mengambil info video (${firstMsg}).` : 'Server 2 YouTube tidak tersedia.');
  }
}

export interface YouTubePageEnrichment {
  title?: string;
  author?: string;
  authorUrl?: string;
  thumbnail?: string;
  duration?: number;
  views?: string;
  likes?: string;
  comments?: string;
  songInfo?: SongInfo;
}

const ytPageEnrichmentCache = new Map<string, { data: YouTubePageEnrichment; expiresAt: number }>();

export async function fetchYouTubePageEnrichment(canonicalUrl: string, videoId: string): Promise<YouTubePageEnrichment> {
  if (videoId) {
    const cached = ytPageEnrichmentCache.get(videoId);
    if (cached && Date.now() < cached.expiresAt) {
      return cached.data;
    }
  }

  const result: YouTubePageEnrichment = {};

  await Promise.allSettled([
    (async () => {
      const oeRes = await fetch(
        `https://www.youtube.com/oembed?url=${encodeURIComponent(canonicalUrl)}&format=json`,
        { signal: AbortSignal.timeout(4000) }
      );
      if (oeRes.ok) {
        const oe = await oeRes.json();
        if (oe.title) result.title = oe.title;
        if (oe.author_name) result.author = oe.author_name;
        if (oe.author_url) result.authorUrl = oe.author_url;
        if (oe.thumbnail_url) result.thumbnail = oe.thumbnail_url;
      }
    })(),
    (async () => {
      if (!videoId) return;
      const watchRes = await fetch(`https://www.youtube.com/watch?v=${videoId}`, {
        headers: {
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/133.0.0.0 Safari/537.36',
          'Accept-Language': 'en-US,en;q=0.9'
        },
        signal: AbortSignal.timeout(4500)
      });
      if (watchRes.ok) {
        const html = await watchRes.text();
        const lenMatch = html.match(/"lengthSeconds":"(\d+)"/) || html.match(/"approxDurationMs":"(\d+)"/);
        if (lenMatch?.[1]) {
          const secs = lenMatch[0].includes('approxDurationMs')
            ? Math.round(Number(lenMatch[1]) / 1000)
            : Number(lenMatch[1]);
          if (secs > 0) result.duration = secs;
        }
        const vMatch =
          html.match(/"viewCount":"(\d+)"/) ||
          html.match(/"viewCount":(\d+)/) ||
          html.match(/"videoViewCountRenderer":\{[^}]*?"simpleText":"([\d,.\sKMB]+)/i) ||
          html.match(/"viewCount":\{"simpleText":"([\d,.\sKMB]+)/i) ||
          html.match(/"shortViewCount":\{"simpleText":"([\d,.\sKMB]+)/i) ||
          html.match(/"viewCountText":\{"simpleText":"([\d,.\sKMB]+)/i);
        if (vMatch?.[1]) result.views = vMatch[1].trim();

        const lMatch =
          html.match(/"accessibilityText":"like this video along with ([\d,.\s]+) other people"/i) ||
          html.match(/"likeCount":"(\d+)"/) ||
          html.match(/"likeCount":(\d+)/) ||
          html.match(/"factoidRenderer":\{"value":\{"simpleText":"([^"]+)"\},"label":\{"simpleText":"(?:Likes|Suka)"\}/i) ||
          html.match(/"likeButtonViewModel":\{[^}]*?"toggleButtonViewModel":\{.*?"title":"([\d,.\sKMB]+)"/s) ||
          html.match(/"segmentedLikeDislikeButtonViewModel":\{.*?"accessibilityText":"like this video along with ([\d,.\s]+) other people"/is) ||
          html.match(/"likeCountText":\{"simpleText":"([\d,.\sKMB]+)/i);
        if (lMatch?.[1]) result.likes = lMatch[1].trim();

        const cMatch =
          html.match(/"commentCount":\{"simpleText":"([^"]+)"\}/) ||
          html.match(/"commentCount":\{"runs":\[\{"text":"([^"]+)"\}/) ||
          html.match(/"commentsEntryPointHeaderRenderer":\{.*?"commentCount":\{"simpleText":"([^"]+)"\}/s) ||
          html.match(/"commentsEntryPointHeaderRenderer":\{.*?"commentCount":\{"runs":\[\{"text":"([^"]+)"\}/s) ||
          html.match(/"engagementPanelTitleHeaderRenderer":\{"title":\{"runs":\[\{"text":"(?:Comments|Komentar)"\}\]\},"contextualInfo":\{"runs":\[\{"text":"([^"]+)"\}/i) ||
          html.match(/"commentCount":"(\d+)"/) ||
          html.match(/"commentCount":(\d+)/);
        if (cMatch?.[1]) result.comments = cMatch[1].trim();

        // Extract official YouTube Music attribute card ("Music in this video") if embedded in watch HTML
        const attrMatch = html.match(
          /"videoAttributeViewModel":\{[^}]*?"title":"([^"\\]{2,120})","subtitle":"([^"\\]{1,100})"/
        );
        const songMetaMatch =
          html.match(/"title":\{"simpleText":"Song"\},"contents":\[\{"simpleText":"([^"\\]{2,120})"\}\].*?"title":\{"simpleText":"Artist"\},"contents":\[\{"simpleText":"([^"\\]{1,100})"\}\]/s) ||
          html.match(/"title":\{"simpleText":"Music"\},"contents":\[\{"simpleText":"([^"\\]{2,120})"\}\]/);

        const rawSongTitle = attrMatch?.[1] || songMetaMatch?.[1];
        const rawSongArtist = attrMatch?.[2] || songMetaMatch?.[2];
        if (rawSongTitle) {
          const hint = buildMetadataSongHint({
            rawTitle: rawSongTitle,
            rawArtist: rawSongArtist,
            creatorHint: result.author
          });
          if (hint) {
            result.songInfo = hint;
          }
        }
      }
    })()
  ]);

  if (videoId && (result.title || result.views || result.duration)) {
    if (ytPageEnrichmentCache.size > 120) {
      const firstKey = ytPageEnrichmentCache.keys().next().value;
      if (firstKey) ytPageEnrichmentCache.delete(firstKey);
    }
    ytPageEnrichmentCache.set(videoId, { data: result, expiresAt: Date.now() + 4 * 60 * 1000 });
  }

  return result;
}

function mapNumericQualityToMeta(qNum: number): { res: string; label: string; note: string } {
  if (qNum >= 2160) return { res: '4K', label: '4K (2160p Ultra HD)', note: 'Ultra HD 4K 2160p dengan audio (Server 2)' };
  if (qNum >= 1440) return { res: '2K', label: '2K (1440p Quad HD)', note: 'Quad HD 2K 1440p tajam dengan audio (Server 2)' };
  if (qNum >= 1080) return { res: '1080p', label: '1080p Full HD', note: 'Full HD 1080p jernih dengan audio (Server 2)' };
  if (qNum >= 720) return { res: '720p', label: '720p HD', note: 'HD 720p cepat & jernih (Server 2)' };
  if (qNum >= 480) return { res: '480p', label: '480p Standard', note: 'SD 480p hemat kuota (Server 2)' };
  if (qNum >= 360) return { res: '360p', label: '360p Ringan', note: 'SD 360p ringan & cepat (Server 2)' };
  if (qNum >= 240) return { res: '240p', label: '240p Mobile', note: 'Resolusi ringan 240p (Server 2)' };
  return { res: `${qNum}p`, label: `${qNum}p Hemat`, note: `Resolusi ${qNum}p super hemat` };
}

function buildAudioFormats(): MediaFormat[] {
  const audioOptions = [
    { kbps: 320, label: '320 kbps (Ultra HQ MP3)', note: 'Audio MP3 jernih bitrate tertinggi' },
    { kbps: 256, label: '256 kbps (High Quality MP3)', note: 'Audio MP3 kualitas tinggi' },
    { kbps: 192, label: '192 kbps (Standard MP3)', note: 'Audio MP3 standar jernih' },
    { kbps: 128, label: '128 kbps (Fast MP3)', note: 'Audio MP3 cepat & hemat kuota' },
    { kbps: 64, label: '64 kbps (Voice / Low Data)', note: 'Ukuran paling ringan' }
  ];

  return audioOptions.map((ao) => ({
    id: `yt-s2-audio-${ao.kbps}`,
    quality: ao.label,
    resolution: `${ao.kbps} kbps`,
    type: 'audio',
    extension: 'mp3',
    url: '',
    isDirect: true,
    needsResolution: true,
    note: ao.note
  }));
}

/**
 * =========================================================================
 * SERVER 2 YOUTUBE METADATA & FORMAT SCRAPER
 * =========================================================================
 * Free keyless scraper supporting:
 * - YouTube Community Posts & Photo Slides (single & multi-image)
 * - Video resolutions from 4K (2160p), 2K (1440p), 1080p, 720p, 480p, 360p, 240p, 144p
 * - MP3 Audio (320 / 256 / 192 / 128 / 64 kbps)
 */
export async function scrapeYouTubeServer2(rawUrl: string): Promise<MediaMetadata> {
  if (isYouTubePostUrl(rawUrl)) {
    return await scrapeYouTubePost(rawUrl);
  }

  const videoId = extractYouTubeVideoId(rawUrl);
  const canonicalUrl = canonicalizeYouTubeUrl(rawUrl);

  if (!videoId) {
    throw new Error('Link YouTube tidak valid. Gunakan link video, Shorts, youtu.be, atau Postingan Komunitas YouTube.');
  }

  // Primary discovery: Clipto (accurate per-video heights & sizes up to 4K) + PageEnrichment + CNV metadata
  const [cliptoOutcome, pageMeta, cnvOutcome] = await Promise.all([
    fetchCliptoYouTubeInfo(canonicalUrl, videoId).catch(() => null),
    fetchYouTubePageEnrichment(canonicalUrl, videoId),
    fetchCnvVideoData(canonicalUrl, videoId).catch(() => null)
  ]);

  const discoveredHeightBytes = new Map<number, number>();
  const buckets = [2160, 1440, 1080, 720, 480, 360, 240, 144];
  const normalizeHeightBucket = (h: number): number => {
    if (h >= 2160) return 2160;
    if (h >= 1440) return 1440;
    if (h >= 1080) return 1080;
    if (h >= 720) return 720;
    if (h >= 480) return 480;
    if (h >= 360) return 360;
    if (h >= 240) return 240;
    if (h >= 144) return 144;
    return 0;
  };

  const durationSec = Number(cliptoOutcome?.duration) || pageMeta.duration || 0;

  if (cliptoOutcome?.medias && Array.isArray(cliptoOutcome.medias)) {
    for (const m of cliptoOutcome.medias) {
      if (m.type !== 'video') continue;
      let rawH = Number(m.height) || 0;
      if (!rawH && typeof m.quality === 'string') {
        const qm = m.quality.match(/(\d{3,4})p/i);
        if (qm?.[1]) rawH = Number(qm[1]);
      }
      const bucket = normalizeHeightBucket(rawH);
      if (!bucket) continue;

      let bytes = Number(m.contentLength || m.size || 0);
      if ((!bytes || isNaN(bytes)) && m.bitrate && durationSec > 0) {
        bytes = Math.round(((Number(m.bitrate) * 1000) / 8) * durationSec);
      }
      const prev = discoveredHeightBytes.get(bucket) || 0;
      if (bytes > prev || !discoveredHeightBytes.has(bucket)) {
        discoveredHeightBytes.set(bucket, bytes > 0 ? bytes : prev);
      }
    }
  }

  // Only consult SaveTube if Clipto missed height discovery
  let saveTubeFallbackInfo: SaveTubeInfo | null = null;
  if (discoveredHeightBytes.size === 0) {
    const stRes = await fetchSaveTubeInfo(canonicalUrl, videoId).catch(() => null);
    if (stRes?.info) {
      saveTubeFallbackInfo = stRes.info;
      for (const vf of stRes.info.video_formats || []) {
        const bucket = normalizeHeightBucket(Number(vf?.quality) || 0);
        if (bucket && !discoveredHeightBytes.has(bucket)) {
          discoveredHeightBytes.set(bucket, 0);
        }
      }
    }
  }

  // Ensure we confirm the video actually exists via at least one metadata source
  const resolvedTitle =
    pageMeta.title ||
    cliptoOutcome?.title ||
    saveTubeFallbackInfo?.title ||
    cnvOutcome?.title;

  if (!resolvedTitle && discoveredHeightBytes.size === 0) {
    throw new Error('Server 2 YouTube gagal mengambil info video. Pastikan tautan video publik dan valid.');
  }

  // Use ONLY confirmed authentic heights; if neither Clipto nor SaveTube returned heights, fall back conservatively to 1080p..360p (never fake 4K/2K)
  const heightList =
    discoveredHeightBytes.size > 0
      ? buckets.filter((b) => discoveredHeightBytes.has(b))
      : [1080, 720, 480, 360];

  const formats: MediaFormat[] = heightList.map((qNum) => {
    const meta = mapNumericQualityToMeta(qNum);
    const bytes = discoveredHeightBytes.get(qNum) || 0;
    const isUhdWebm = qNum >= 1440;
    return {
      id: `yt-s2-${qNum}`,
      quality: meta.label,
      resolution: meta.res,
      type: 'video',
      extension: isUhdWebm ? 'webm' : 'mp4',
      ...(bytes > 0 ? { filesize: formatApproxBytes(bytes), filesizeBytes: bytes } : {}),
      url: '',
      isDirect: true,
      needsResolution: true,
      note: isUhdWebm ? `${meta.note} · WebM VP9` : meta.note
    };
  });

  formats.push(...buildAudioFormats());

  const finalDurationSec = Number(saveTubeFallbackInfo?.duration) || durationSec || 0;
  const durationFormatted =
    saveTubeFallbackInfo?.durationLabel || (finalDurationSec > 0 ? formatDuration(finalDurationSec) : '03:30');

  const isYtMusic = isYouTubeMusicUrl(rawUrl);

  return {
    id: videoId,
    url: isYtMusic ? `https://music.youtube.com/watch?v=${videoId}` : canonicalUrl,
    platform: 'youtube',
    ...(isYtMusic ? { isYoutubeMusic: true } : {}),
    title: resolvedTitle || (isYtMusic ? 'YouTube Music Track' : 'YouTube Video'),
    author: pageMeta.author || cliptoOutcome?.author || (isYtMusic ? 'YouTube Music' : 'YouTube Channel'),
    authorUrl: pageMeta.authorUrl,
    thumbnail:
      pageMeta.thumbnail ||
      cliptoOutcome?.thumbnail ||
      saveTubeFallbackInfo?.thumbnail ||
      `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`,
    duration: finalDurationSec || 210,
    durationFormatted,
    views: pageMeta.views,
    likes: pageMeta.likes,
    comments: pageMeta.comments,
    ...(pageMeta.songInfo ? { songInfo: pageMeta.songInfo } : {}),
    formats,
    source: 'Server 2 YouTube Scraper',
    createdAt: new Date().toISOString()
  };
}

/**
 * =========================================================================
 * SERVER 2 YOUTUBE ON-DEMAND STREAM RESOLVER
 * =========================================================================
 * Resolves exact requested video resolution (2160/1440/1080/720/480/360/240/144)
 * or MP3 audio directly to a verified downloadable CDN stream URL.
 */
export async function resolveYouTubeServer2(
  rawUrl: string,
  formatId: string,
  resolution: string,
  type: string,
  options?: { forceRefresh?: boolean; excludeCdnHost?: string }
): Promise<{ downloadUrl: string; quality?: string; extension?: 'mp4' | 'webm' | 'mp3' }> {
  const videoId = extractYouTubeVideoId(rawUrl);
  const canonicalUrl = canonicalizeYouTubeUrl(rawUrl);

  if (!videoId) {
    throw new Error('Server 2 YouTube: ID video tidak valid.');
  }

  const isAudio =
    type === 'audio' ||
    (formatId || '').toLowerCase().includes('audio') ||
    /mp3|audio|kbps|320|256|192|128|64/i.test(resolution || '');

  // Parse requested numeric resolution / bitrate
  const combinedHint = `${resolution || ''} ${formatId || ''}`.toLowerCase();
  const isOriginal = !isAudio && combinedHint.includes('original');
  let requestedHeight = 1080;
  if (isOriginal) {
    // Original keeps universal H.264 MP4 up to 1080p (explicit 4K/2K uses VP9 WebM)
    const cachedClipto = cliptoInfoCache.get(videoId)?.info;
    const maxMp4Height = cachedClipto?.medias
      ?.filter((m) => m.type === 'video' && Number(m.height || 0) <= 1080)
      .reduce((max, m) => Math.max(max, Number(m.height || 0)), 0) || 0;
    requestedHeight = maxMp4Height >= 1080 ? 1080 : maxMp4Height >= 720 ? 720 : 1080;
  }
  else if (combinedHint.includes('2160') || combinedHint.includes('4k')) requestedHeight = 2160;
  else if (combinedHint.includes('1440') || combinedHint.includes('2k')) requestedHeight = 1440;
  else if (combinedHint.includes('1080')) requestedHeight = 1080;
  else if (combinedHint.includes('720')) requestedHeight = 720;
  else if (combinedHint.includes('480')) requestedHeight = 480;
  else if (combinedHint.includes('360')) requestedHeight = 360;
  else if (combinedHint.includes('240')) requestedHeight = 240;
  else if (combinedHint.includes('144')) requestedHeight = 144;

  const kbpsMatch = combinedHint.match(/(\d{2,3})\s*(?:kbps)?/);
  const requestedKbps = kbpsMatch?.[1] ? Number(kbpsMatch[1]) : 128;

  const excludeHost = (options?.excludeCdnHost || '').toLowerCase();
  const isFromMp3Yt = excludeHost.includes('yt-dl.click') || excludeHost.includes('mp3youtube');
  const isFromMineCnv = excludeHost.includes('minecnv') || excludeHost.includes('cnvmp3');
  const isFromSaveTube = excludeHost.includes('savetube');

  const trySaveTubeEngine = async (forceStRefresh: boolean): Promise<{ downloadUrl: string; quality?: string; extension?: 'mp4' | 'webm' | 'mp3' } | null> => {
    try {
      const { cdn, info } = await fetchSaveTubeInfo(canonicalUrl, videoId, {
        forceRefresh: forceStRefresh,
        excludeCdnHost: isFromSaveTube ? excludeHost : options?.excludeCdnHost
      });

      const callSaveTubeDownload = async (
        downloadType: 'video' | 'audio',
        qualityNum: number,
        activeCdn: string,
        activeKey: string
      ): Promise<string | null> => {
        const res = await fetch(`https://${activeCdn}/download`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'User-Agent': 'Mozilla/5.0 (Linux; Android 12; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/133.0.0.0 Mobile Safari/537.36',
            'Referer': 'https://save-tube.com/',
            'Origin': 'https://save-tube.com'
          },
          body: JSON.stringify({
            downloadType,
            quality: String(qualityNum),
            key: activeKey
          }),
          signal: AbortSignal.timeout(12000)
        });

        if (!res.ok) return null;
        const json = await res.json();
        const dlUrl = json?.data?.downloadUrl;
        if (typeof dlUrl === 'string' && isPublicHttpUrl(dlUrl)) {
          return dlUrl;
        }
        return null;
      };

      if (isAudio) {
        const availableAudioQualities = [...new Set(
          (info.audio_formats || [])
            .map((a) => Number(a.quality))
            .filter((n) => !isNaN(n) && n > 0)
        )].sort((a, b) => b - a);
        const candidateAudioQs = availableAudioQualities.length > 0 ? availableAudioQualities : [128];

        let activeAudioCdn = cdn;
        let activeAudioKey = info.key;

        for (let i = 0; i < candidateAudioQs.length; i++) {
          const q = candidateAudioQs[i];
          let dlUrl = await callSaveTubeDownload('audio', q, activeAudioCdn, activeAudioKey).catch(() => null);
          if (!dlUrl && i === 0) {
            try {
              const fresh = await fetchSaveTubeInfo(canonicalUrl, videoId, { forceRefresh: true, excludeCdnHost: activeAudioCdn });
              activeAudioCdn = fresh.cdn;
              activeAudioKey = fresh.info.key;
              dlUrl = await callSaveTubeDownload('audio', q, activeAudioCdn, activeAudioKey).catch(() => null);
            } catch {}
          }
          if (dlUrl) {
            return {
              downloadUrl: dlUrl,
              quality: `MP3 Audio (${resolution || `${q} kbps`})`,
              extension: 'mp3'
            };
          }
        }
      } else {
        const availableHeights = [...new Set(
          (info.video_formats || [])
            .map((v) => Number(v.quality))
            .filter((n) => !isNaN(n) && n > 0)
        )].sort((a, b) => b - a);

        const candidateHeights: number[] = [];
        if (availableHeights.length > 0) {
          const exact = availableHeights.find((h) => h === requestedHeight);
          if (exact) candidateHeights.push(exact);
          const lowerOrEqual = availableHeights.filter((h) => h <= requestedHeight && h !== exact);
          candidateHeights.push(...lowerOrEqual);
          const higher = availableHeights.filter((h) => h > requestedHeight).sort((a, b) => a - b);
          candidateHeights.push(...higher);
        } else {
          candidateHeights.push(requestedHeight, 720, 360);
        }

        let activeCdn = cdn;
        let activeKey = info.key;

        for (let i = 0; i < Math.min(candidateHeights.length, 2); i++) {
          const q = candidateHeights[i];
          let dlUrl = await callSaveTubeDownload('video', q, activeCdn, activeKey).catch(() => null);
          if (!dlUrl && i === 0) {
            try {
              const fresh = await fetchSaveTubeInfo(canonicalUrl, videoId, { forceRefresh: true, excludeCdnHost: activeCdn });
              activeCdn = fresh.cdn;
              activeKey = fresh.info.key;
              dlUrl = await callSaveTubeDownload('video', q, activeCdn, activeKey).catch(() => null);
            } catch {}
          }
          if (dlUrl) {
            const meta = mapNumericQualityToMeta(q);
            return {
              downloadUrl: dlUrl,
              quality: `${meta.res} MP4`,
              extension: 'mp4'
            };
          }
        }
      }
    } catch {}
    return null;
  };

  // Prioritize mp3youtube.cc first (genuine 4K/2K VP9 WebM + 1080p..144p H.264 MP4 + MP3),
  // falling back cleanly to cnvmp3 and savetube while rotating engines on retries without
  // permanently dropping healthy fallback engines (e.g. fresh yt-dl.click tunnel nodes).
  const engineOrder: Array<'mp3youtube' | 'cnvmp3' | 'savetube'> = isFromMp3Yt
    ? ['cnvmp3', 'savetube', 'mp3youtube']
    : isFromMineCnv
      ? ['mp3youtube', 'savetube', 'cnvmp3']
      : isFromSaveTube
        ? ['mp3youtube', 'cnvmp3', 'savetube']
        : ['mp3youtube', 'cnvmp3', 'savetube'];

  let lastErr: any = null;
  for (const engine of engineOrder) {
    if (engine === 'mp3youtube') {
      let mp3YtRes = await resolveMp3YouTubeDownload(
        canonicalUrl,
        requestedHeight,
        isAudio,
        requestedKbps
      );
      if (mp3YtRes?.downloadUrl && isFromMp3Yt) {
        try {
          if (new URL(mp3YtRes.downloadUrl).hostname.toLowerCase() === excludeHost) {
            const altRes = await resolveMp3YouTubeDownload(
              canonicalUrl,
              requestedHeight,
              isAudio,
              requestedKbps
            );
            if (altRes?.downloadUrl) {
              mp3YtRes = altRes;
            }
          }
        } catch {}
      }
      if (mp3YtRes?.downloadUrl) return mp3YtRes;
    } else if (engine === 'cnvmp3') {
      try {
        const cnvRes = await resolveCnvmp3Download(
          canonicalUrl,
          videoId,
          requestedHeight,
          isAudio,
          requestedKbps,
          Boolean(options?.forceRefresh) || isFromMineCnv
        );
        if (cnvRes?.downloadUrl) {
          return {
            ...cnvRes,
            extension: isAudio ? 'mp3' : 'mp4'
          };
        }
      } catch (e) {
        lastErr = e;
      }
    } else if (engine === 'savetube') {
      const stRes = await trySaveTubeEngine(Boolean(options?.forceRefresh) || isFromMineCnv || isFromMp3Yt);
      if (stRes?.downloadUrl) return stRes;
    }
  }

  throw lastErr || new Error('Server 2 YouTube gagal menyiapkan tautan unduhan.');
}

