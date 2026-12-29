import type { MediaFormat, MediaMetadata } from '../types/index.ts';

const PAGE_URL_PATTERNS: RegExp[] = [
  /^https?:\/\/(?:www\.|m\.)?youtube\.com\/(?:watch|shorts|live|embed|playlist)/i,
  /^https?:\/\/youtu\.be\//i,
  /^https?:\/\/(?:www\.|vm\.|vt\.)?tiktok\.com\/(?:@|t\/|v\/|photo\/)?[^/?#]*$/i,
  /^https?:\/\/(?:www\.)?instagram\.com\/(?:p|reel|reels|tv|stories)\//i,
  /^https?:\/\/(?:www\.|m\.|mbasic\.)?facebook\.com\/(?:watch|reel|share|video\.php|[^/]+\/videos\/)/i,
  /^https?:\/\/fb\.watch\//i,
  /^https?:\/\/(?:www\.|mobile\.)?(?:twitter|x)\.com\/[^/]+\/status\//i,
  /^https?:\/\/(?:www\.|[a-z]{2}\.)?pinterest\.[a-z.]+\/pin\//i,
  /^https?:\/\/pin\.it\//i,
  /^https?:\/\/open\.spotify\.com\//i
];

const MANIFEST_PATTERN = /\.(?:m3u8|mpd)(?:[?#]|$)/i;

/**
 * Checks whether a URL is safe and directly playable as an HTML5 <video src>
 * from the remote CDN without passing through the Vercel proxy.
 */
export function isDirectCdnVideoUrl(rawUrl?: string | null): boolean {
  if (!rawUrl || typeof rawUrl !== 'string') return false;
  const trimmed = rawUrl.trim();
  if (!trimmed || trimmed.startsWith('/') || trimmed.startsWith('blob:') || trimmed.startsWith('data:')) {
    return false;
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return false;
  }

  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    return false;
  }

  // Avoid browser mixed-content blocking when app is served over HTTPS
  if (typeof window !== 'undefined' && window.location?.protocol === 'https:' && parsed.protocol === 'http:') {
    return false;
  }

  // Never treat our own API proxy endpoints as direct CDN URLs
  if (parsed.pathname.startsWith('/api/')) {
    return false;
  }

  // Native <video src> cannot play raw HLS/DASH manifests cross-browser (except Safari HLS)
  if (MANIFEST_PATTERN.test(trimmed)) {
    return false;
  }

  // Reject HTML social media watch/post pages
  if (PAGE_URL_PATTERNS.some((re) => re.test(trimmed))) {
    return false;
  }

  return true;
}

/**
 * Detects whether a signed CDN URL is already expired (or expires within 10s)
 * based on common provider query parameters (YouTube expire, Meta oe, TikTok x-expires).
 */
export function isSignedUrlExpired(rawUrl?: string | null, bufferSec = 10): boolean {
  if (!rawUrl || typeof rawUrl !== 'string') return false;
  try {
    const parsed = new URL(rawUrl.trim());
    const nowSec = Math.floor(Date.now() / 1000) + bufferSec;

    // YouTube googlevideo.com: expire=<unix_seconds>
    const ytExpire = parsed.searchParams.get('expire');
    if (ytExpire && /^\d{9,12}$/.test(ytExpire)) {
      if (Number(ytExpire) <= nowSec) return true;
    }

    // TikTok CDN: x-expires=<unix_seconds>
    const ttExpire = parsed.searchParams.get('x-expires');
    if (ttExpire && /^\d{9,12}$/.test(ttExpire)) {
      if (Number(ttExpire) <= nowSec) return true;
    }

    // Meta (Facebook / Instagram) fbcdn.net / cdninstagram.com: oe=<hex_unix_seconds>
    const metaOe = parsed.searchParams.get('oe');
    if (metaOe && /^[0-9a-f]{8}$/i.test(metaOe)) {
      const oeSec = parseInt(metaOe, 16);
      if (!isNaN(oeSec) && oeSec > 1_500_000_000 && oeSec <= nowSec) {
        return true;
      }
    }

    // Generic AWS/CloudFront Expires=<unix_seconds>
    const genericExpires = parsed.searchParams.get('Expires') || parsed.searchParams.get('expires');
    if (genericExpires && /^\d{9,12}$/.test(genericExpires)) {
      if (Number(genericExpires) <= nowSec) return true;
    }
  } catch {
    return false;
  }
  return false;
}

/**
 * Picks the best directly-streamable CDN video URL for instant browser preview
 * with zero Vercel proxy bandwidth.
 *
 * If the primary format is video-only DASH (has `dashAudioUrl`), it prefers an
 * authentic muxed MP4 progressive format from `media.formats` so audio plays directly too.
 */
export function pickBestDirectPreviewUrl(
  media?: MediaMetadata | null,
  format?: MediaFormat | null,
  resolvedUrl?: string | null
): string {
  const candidates: string[] = [];

  const primaryIsMuxed = !format?.dashAudioUrl;
  if (primaryIsMuxed && resolvedUrl && isDirectCdnVideoUrl(resolvedUrl) && !isSignedUrlExpired(resolvedUrl)) {
    candidates.push(resolvedUrl.trim());
  }

  // Look for a direct progressive/muxed MP4 video format with audio in media.formats
  if (media?.formats && Array.isArray(media.formats)) {
    const muxedVideos = media.formats
      .filter((f) => f.type === 'video' && !f.dashAudioUrl && isDirectCdnVideoUrl(f.url) && !isSignedUrlExpired(f.url))
      .sort((a, b) => {
        // Prefer MP4 over WebM for universal mobile/desktop playback & hardware decode
        const aMp4 = (a.extension || 'mp4').toLowerCase() === 'mp4' ? 1 : 0;
        const bMp4 = (b.extension || 'mp4').toLowerCase() === 'mp4' ? 1 : 0;
        if (aMp4 !== bMp4) return bMp4 - aMp4;
        // Prefer direct ready-to-stream URLs
        const aDir = a.isDirect ? 1 : 0;
        const bDir = b.isDirect ? 1 : 0;
        return bDir - aDir;
      });

    for (const vf of muxedVideos) {
      const u = vf.url.trim();
      if (!candidates.includes(u)) {
        candidates.push(u);
      }
    }
  }

  return candidates[0] || '';
}

/**
 * Returns the origin (e.g. https://cdn.example.com) for preconnecting DNS/TLS
 * before <video> begins its Range Request directly against the CDN.
 */
export function getOriginForPreconnect(rawUrl?: string | null): string | null {
  if (!isDirectCdnVideoUrl(rawUrl)) return null;
  try {
    return new URL(rawUrl!.trim()).origin;
  } catch {
    return null;
  }
}
