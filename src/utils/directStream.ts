import type { MediaFormat, MediaMetadata } from '../types/index.ts';

const PAGE_URL_PATTERNS: RegExp[] = [
  /^https?:\/\/(?:www\.|m\.|music\.)?youtube\.com\/(?:watch|shorts|live|embed|playlist)/i,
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

// Session-only memory of CDN hosts that failed/timed out direct browser streaming
// so subsequent previews skip straight past blocked hosts without spinning.
const slowOrBlockedHosts = new Set<string>();

function getHostSafely(rawUrl?: string | null): string | null {
  if (!rawUrl || typeof rawUrl !== 'string') return null;
  try {
    return new URL(rawUrl.trim()).hostname.toLowerCase();
  } catch {
    return null;
  }
}

export function markHostSlowForDirectPreview(rawUrl?: string | null): void {
  const host = getHostSafely(rawUrl);
  if (host) {
    slowOrBlockedHosts.add(host);
  }
}

export function clearHostSlowForDirectPreview(rawUrl?: string | null): void {
  const host = getHostSafely(rawUrl);
  if (host) {
    slowOrBlockedHosts.delete(host);
  }
}

export function isHostKnownSlowForDirectPreview(rawUrl?: string | null): boolean {
  const host = getHostSafely(rawUrl);
  return host ? slowOrBlockedHosts.has(host) : false;
}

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

    // Generic AWS/CloudFront Expires=<unix_seconds> or tunnel exp=<unix_seconds_or_ms>
    const genericExpires =
      parsed.searchParams.get('Expires') ||
      parsed.searchParams.get('expires') ||
      parsed.searchParams.get('exp');
    if (genericExpires && /^\d{9,14}$/.test(genericExpires)) {
      const rawNum = Number(genericExpires);
      const expSec = genericExpires.length >= 13 ? Math.floor(rawNum / 1000) : rawNum;
      if (Number.isFinite(expSec) && expSec > 1_500_000_000 && expSec <= nowSec) {
        return true;
      }
    }
  } catch {
    return false;
  }
  return false;
}

/**
 * Extracts approximate vertical height (e.g. 360, 480, 720, 1080) from a MediaFormat.
 * Returns null if unknown.
 */
function parseFormatHeight(fmt?: MediaFormat | null): number | null {
  if (!fmt) return null;
  const hay = `${fmt.resolution || ''} ${fmt.quality || ''} ${fmt.id || ''}`.toLowerCase();
  if (/2160|4k/.test(hay)) return 2160;
  if (/1440|2k|qhd/.test(hay)) return 1440;
  const match = hay.match(/\b(1080|720|540|480|360|240|144)p?\b/);
  if (match) return Number(match[1]);
  if (/\bhd\b/.test(hay)) return 720;
  if (/\bsd\b/.test(hay)) return 480;
  return null;
}

/**
 * Scores a muxed video format for fast, smooth preview startup.
 * Higher score = starts faster & decodes smoothly in hardware across mobile/desktop.
 * Preview only — the Download button always uses the user's selected resolution!
 */
function scorePreviewFormat(fmt: MediaFormat, isResolvedPrimary: boolean): number {
  let score = 0;
  const ext = (fmt.extension || 'mp4').toLowerCase();
  if (ext === 'mp4') score += 100;
  else if (ext === 'mov' || ext === 'm4v') score += 40;

  if (fmt.isDirect) score += 25;

  // Prefer sweet-spot progressive preview quality: 480p / 720p / 360p start far faster than huge 1080p/4K files
  const h = parseFormatHeight(fmt);
  if (h !== null) {
    if (h >= 360 && h <= 540) score += 60;
    else if (h === 720) score += 55;
    else if (h === 240) score += 35;
    else if (h === 1080) score += 25;
    else if (h >= 1440) score += 5;
  } else if (isResolvedPrimary) {
    score += 45;
  }

  // Prefer smaller declared file sizes when known
  if (fmt.filesizeBytes && fmt.filesizeBytes > 0) {
    const mb = fmt.filesizeBytes / (1024 * 1024);
    if (mb <= 15) score += 30;
    else if (mb <= 40) score += 18;
    else if (mb >= 100) score -= 25;
  }

  // Penalize URLs from hosts that already stalled/blocked direct playback in this session
  if (isHostKnownSlowForDirectPreview(fmt.url)) {
    score -= 500;
  }

  return score;
}

/**
 * Returns an ordered list of directly-streamable muxed CDN video URLs,
 * prioritized for instant startup (lightest compatible MP4 with audio first).
 */
export function getDirectPreviewCandidates(
  media?: MediaMetadata | null,
  format?: MediaFormat | null,
  resolvedUrl?: string | null
): string[] {
  const scored: Array<{ url: string; score: number }> = [];
  const seen = new Set<string>();

  const pushCandidate = (url: string, score: number) => {
    const trimmed = url.trim();
    if (!trimmed || seen.has(trimmed)) return;
    seen.add(trimmed);
    scored.push({ url: trimmed, score });
  };

  // Add all muxed progressive video formats from media.formats
  if (media?.formats && Array.isArray(media.formats)) {
    for (const f of media.formats) {
      if (f.type !== 'video' || f.dashAudioUrl) continue;
      if (!isDirectCdnVideoUrl(f.url) || isSignedUrlExpired(f.url)) continue;
      const isPrimary = Boolean(resolvedUrl && f.url.trim() === resolvedUrl.trim());
      pushCandidate(f.url, scorePreviewFormat(f, isPrimary));
    }
  }

  // Ensure primary resolvedUrl is included if it's muxed and valid
  if (
    !format?.dashAudioUrl &&
    resolvedUrl &&
    isDirectCdnVideoUrl(resolvedUrl) &&
    !isSignedUrlExpired(resolvedUrl)
  ) {
    const primaryScore = format
      ? scorePreviewFormat({ ...format, url: resolvedUrl }, true)
      : isHostKnownSlowForDirectPreview(resolvedUrl)
        ? -400
        : 120;
    pushCandidate(resolvedUrl, primaryScore);
  }

  return scored
    .filter((entry) => entry.score > -200)
    .sort((a, b) => b.score - a.score)
    .map((entry) => entry.url);
}

/**
 * Picks the best directly-streamable CDN video URL for instant browser preview
 * with zero Vercel proxy bandwidth.
 */
export function pickBestDirectPreviewUrl(
  media?: MediaMetadata | null,
  format?: MediaFormat | null,
  resolvedUrl?: string | null
): string {
  return getDirectPreviewCandidates(media, format, resolvedUrl)[0] || '';
}

/**
 * Picks the best lightweight muxed progressive video URL to pass to the inline
 * proxy fallback (avoiding split video-only DASH formats that force server ffmpeg
 * muxing before the first byte can stream).
 */
export function pickBestMuxedProxySourceUrl(
  media?: MediaMetadata | null,
  format?: MediaFormat | null,
  resolvedUrl?: string | null
): string {
  if (media?.formats && Array.isArray(media.formats)) {
    const muxed = media.formats
      .filter((f) => f.type === 'video' && !f.dashAudioUrl && isDirectCdnVideoUrl(f.url) && !isSignedUrlExpired(f.url))
      .sort((a, b) => scorePreviewFormat(b, false) - scorePreviewFormat(a, false));
    if (muxed[0]?.url) {
      return muxed[0].url.trim();
    }
  }
  if (!format?.dashAudioUrl && resolvedUrl && resolvedUrl.startsWith('http')) {
    return resolvedUrl.trim();
  }
  return '';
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

/**
 * Checks whether a remote CDN URL already instructs the browser to download
 * as an attachment (so triggering it directly won't hijack the tab with an inline video player).
 */
export function canTriggerDirectCdnAttachment(rawUrl?: string | null): boolean {
  if (!isDirectCdnVideoUrl(rawUrl) || isSignedUrlExpired(rawUrl)) return false;
  try {
    const parsed = new URL(rawUrl!.trim());
    const disp = (parsed.searchParams.get('response-content-disposition') || '').toLowerCase();
    if (disp.includes('attachment')) return true;
    const dl = (
      parsed.searchParams.get('dl') ||
      parsed.searchParams.get('download') ||
      parsed.searchParams.get('force_download') ||
      parsed.searchParams.get('attachment') ||
      ''
    ).toLowerCase();
    if (dl === '1' || dl === 'true') return true;
    const host = parsed.hostname.toLowerCase();
    if (host.includes('yt-dl.click') && parsed.pathname.includes('/tunnel')) {
      return true;
    }
    if (host.includes('pcs.baidu.com') || host.includes('1024tera.com') || host.includes('terabox')) {
      return parsed.pathname.includes('/file/') || parsed.searchParams.has('fin');
    }
  } catch {
    return false;
  }
  return false;
}

export interface DirectCdnProbeResult {
  ok: boolean;
  isAttachment: boolean;
  referrerPolicy: ReferrerPolicy;
  status?: number;
  reason?: string;
}

/**
 * Performs a lightweight direct browser simple-GET probe against a CDN URL to confirm
 * it is reachable from the user's own IP/browser, returns genuine binary media
 * (not an HTML/JSON/XML error page), and will download as an attachment without
 * hijacking the tab. Uses a CORS simple GET (no custom Range header) so CDNs that
 * reject OPTIONS preflight still pass, and immediately cancels after the first chunk.
 */
export async function probeDirectCdnAttachment(
  rawUrl: string,
  timeoutMs = 4500
): Promise<DirectCdnProbeResult> {
  const refPolicy: ReferrerPolicy = shouldSendOriginReferrer(rawUrl) ? 'origin' : 'no-referrer';
  if (!isDirectCdnVideoUrl(rawUrl) || isSignedUrlExpired(rawUrl)) {
    return { ok: false, isAttachment: false, referrerPolicy: refPolicy, reason: 'not-direct-or-expired' };
  }
  const knownAttachment = canTriggerDirectCdnAttachment(rawUrl);
  const controller = new AbortController();
  const timer = typeof window !== 'undefined' ? window.setTimeout(() => controller.abort(), timeoutMs) : null;

  try {
    const res = await fetch(rawUrl.trim(), {
      method: 'GET',
      mode: 'cors',
      credentials: 'omit',
      referrerPolicy: refPolicy,
      signal: controller.signal
    });

    if (!res.ok) {
      try { await res.body?.cancel(); } catch {}
      return { ok: false, isAttachment: false, referrerPolicy: refPolicy, status: res.status, reason: `http-${res.status}` };
    }

    const ct = (res.headers.get('content-type') || '').toLowerCase();
    if (
      ct.includes('text/html') ||
      ct.includes('application/xhtml+xml') ||
      ct.includes('application/json') ||
      ct.includes('text/xml') ||
      ct.includes('application/xml')
    ) {
      try { await res.body?.cancel(); } catch {}
      return { ok: false, isAttachment: false, referrerPolicy: refPolicy, status: res.status, reason: `non-media-${ct}` };
    }

    const exposedDisp = (res.headers.get('content-disposition') || '').toLowerCase();
    const isAttachment = exposedDisp.includes('attachment') || knownAttachment;

    if (res.body && typeof res.body.getReader === 'function') {
      const reader = res.body.getReader();
      const { done, value } = await reader.read();
      try { await reader.cancel(); } catch {}
      if (done || !value || value.length === 0) {
        return { ok: false, isAttachment: false, referrerPolicy: refPolicy, status: res.status, reason: 'empty-body' };
      }
      const sample = new TextDecoder('utf-8', { fatal: false })
        .decode(value.subarray(0, 512))
        .replace(/^\uFEFF/, '')
        .trim();
      const looksLikeError =
        /^<!doctype\s+html/i.test(sample) ||
        /^<html[\s>]/i.test(sample) ||
        /^<head[\s>]/i.test(sample) ||
        /^<\?xml\b/i.test(sample) ||
        /^<Error>/i.test(sample) ||
        sample.startsWith('{"success":false') ||
        sample.startsWith('{"error_code"') ||
        sample.startsWith('{"docs_url"') ||
        (sample.startsWith('{') && (sample.includes('"status":false') || sample.includes('"error"')));
      if (looksLikeError) {
        return { ok: false, isAttachment: false, referrerPolicy: refPolicy, status: res.status, reason: 'disguised-error' };
      }
    }

    return { ok: true, isAttachment, referrerPolicy: refPolicy, status: res.status };
  } catch (err: any) {
    return {
      ok: false,
      isAttachment: false,
      referrerPolicy: refPolicy,
      reason: err?.name === 'AbortError' ? 'timeout' : (err?.message || 'cors-or-network')
    };
  } finally {
    if (timer !== null && typeof window !== 'undefined') {
      window.clearTimeout(timer);
    }
  }
}

/**
 * Generates a URL- and cookie-safe token matching /^[a-zA-Z0-9_-]{8,48}$/
 * so /api/proxy-download can confirm a real binary attachment response.
 */
export function createDownloadToken(): string {
  const alphabet = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
  let out = '';
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    const bytes = new Uint8Array(18);
    crypto.getRandomValues(bytes);
    for (let i = 0; i < bytes.length; i += 1) {
      out += alphabet[bytes[i] % alphabet.length];
    }
    return out;
  }
  return `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 12)}`;
}

/**
 * Reads the server-issued confirmation cookie for a specific download token.
 */
export function readDownloadTokenCookie(token: string): string | null {
  if (typeof document === 'undefined' || !token) return null;
  const target = `dz_dl_${token}=`;
  const parts = (document.cookie || '').split(';');
  for (let i = 0; i < parts.length; i += 1) {
    const item = parts[i].trim();
    if (item.startsWith(target)) {
      const rawVal = item.slice(target.length);
      try {
        return decodeURIComponent(rawVal);
      } catch {
        return rawVal;
      }
    }
  }
  return null;
}

/**
 * Removes a consumed download confirmation cookie from the browser jar.
 */
export function clearDownloadTokenCookie(token: string): void {
  if (typeof document === 'undefined' || !token) return;
  try {
    document.cookie = `dz_dl_${token}=; Path=/; Max-Age=0; SameSite=Lax`;
    if (typeof window !== 'undefined' && window.location?.protocol === 'https:') {
      document.cookie = `dz_dl_${token}=; Path=/; Max-Age=0; SameSite=None; Secure; Partitioned`;
    }
  } catch {}
}

/**
 * Hands a download URL straight to Chrome / the browser's native download manager
 * without buffering bytes into JavaScript memory or navigating away from the app.
 * Uses a hidden same-origin iframe on non-iOS browsers so downloads still trigger
 * reliably after async format resolution (when transient user activation expires)
 * and inside embedded preview iframes, without rel="noopener noreferrer" issues.
 */
export function triggerNativeBrowserDownload(
  href: string,
  filename: string,
  options?: { referrerPolicy?: ReferrerPolicy; allowDirectIframe?: boolean }
): void {
  if (typeof document === 'undefined' || !href) return;

  const isSameOriginProxy = (() => {
    if (href.startsWith('/api/proxy-download')) return true;
    try {
      if (typeof window !== 'undefined' && window.location?.origin) {
        const parsed = new URL(href, window.location.origin);
        return parsed.origin === window.location.origin && parsed.pathname.startsWith('/api/proxy-download');
      }
    } catch {}
    return false;
  })();

  const ua = typeof navigator !== 'undefined' ? navigator.userAgent || '' : '';
  const isIos =
    /iPad|iPhone|iPod/i.test(ua) ||
    (typeof navigator !== 'undefined' && navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);

  const refPolicy = options?.referrerPolicy;

  if ((isSameOriginProxy || options?.allowDirectIframe) && !isIos) {
    try {
      const iframe = document.createElement('iframe');
      iframe.setAttribute('aria-hidden', 'true');
      iframe.setAttribute('tabindex', '-1');
      if (refPolicy) {
        iframe.referrerPolicy = refPolicy;
      }
      iframe.style.position = 'fixed';
      iframe.style.width = '0';
      iframe.style.height = '0';
      iframe.style.border = '0';
      iframe.style.opacity = '0';
      iframe.style.visibility = 'hidden';
      iframe.style.pointerEvents = 'none';
      document.body.appendChild(iframe);
      iframe.src = href;
      window.setTimeout(() => {
        try {
          iframe.remove();
        } catch {}
      }, 65000);
      return;
    } catch {}
  }

  const link = document.createElement('a');
  link.style.display = 'none';
  link.href = href;
  if (refPolicy) {
    link.referrerPolicy = refPolicy;
  }
  if (filename) {
    link.download = filename;
  }
  document.body.appendChild(link);
  link.click();
  window.setTimeout(() => {
    try {
      link.remove();
    } catch {}
  }, 15000);
}

/**
 * Detects whether a URL belongs to YouTube Music (music.youtube.com).
 */
export function isYouTubeMusicUrl(rawUrl?: string | null): boolean {
  if (!rawUrl || typeof rawUrl !== 'string') return false;
  return /^https?:\/\/(?:www\.)?music\.youtube\.com\//i.test(rawUrl.trim()) || /(?:^|\s|\/\/)music\.youtube\.com\//i.test(rawUrl.trim());
}

/**
 * Parses a duration label like "3:45" or "1:02:15" into seconds safely.
 */
export function parseDurationString(text?: string | null): number {
  if (!text || typeof text !== 'string') return 0;
  const parts = text.trim().split(':').map((p) => Number(p.trim()));
  if (parts.length < 2 || parts.length > 3 || parts.some((n) => !Number.isFinite(n) || n < 0)) {
    return 0;
  }
  if (parts.length === 2) return parts[0] * 60 + parts[1];
  return parts[0] * 3600 + parts[1] * 60 + parts[2];
}

/**
 * Returns a strictly finite, positive duration in seconds from an HTMLMediaElement.
 * Protects against Infinity / NaN reported on chunked or proxied streams.
 */
export function getFiniteMediaDuration(
  el?: HTMLMediaElement | null,
  fallbackSec = 0
): number {
  const safeFallback = Number.isFinite(fallbackSec) && fallbackSec > 0 ? fallbackSec : 0;
  if (el) {
    if (typeof el.duration === 'number' && Number.isFinite(el.duration) && el.duration > 0) {
      return el.duration;
    }
    try {
      if (el.seekable && el.seekable.length > 0) {
        const end = el.seekable.end(el.seekable.length - 1);
        if (typeof end === 'number' && Number.isFinite(end) && end > 0) {
          return safeFallback > 0 ? Math.max(end, safeFallback) : end;
        }
      }
    } catch {}
  }
  return safeFallback;
}

/**
 * Formats seconds into M:SS or H:MM:SS, guaranteeing Infinity/NaN never appear.
 */
export function formatPlayerTime(seconds?: number | null): string {
  if (typeof seconds !== 'number' || !Number.isFinite(seconds) || seconds <= 0) {
    return '0:00';
  }
  const total = Math.floor(seconds);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const sec = total % 60;
  if (h > 0) {
    return `${h}:${String(m).padStart(2, '0')}:${String(sec).padStart(2, '0')}`;
  }
  return `${m}:${String(sec).padStart(2, '0')}`;
}

/**
 * Checks whether a remote CDN host requires a non-empty Referer header
 * (our app's own real origin via standard W3C 'strict-origin-when-cross-origin'
 * policy) instead of the document-level 'no-referrer' meta tag.
 * Empirically, yt-dl.click returns HTTP 403 when Referer is omitted and HTTP 200
 * with Access-Control-Allow-Origin: * when Referer contains the app origin.
 */
export function shouldSendOriginReferrer(rawUrl?: string | null): boolean {
  const host = getHostSafely(rawUrl);
  if (!host) return false;
  return (
    host.includes('yt-dl.click') ||
    host.includes('mp3youtube.cc') ||
    host.includes('minecnv.com') ||
    host.includes('cnvmp3.com') ||
    host.includes('savetube.vip')
  );
}

/**
 * Infers an accurate HTML5 media MIME type hint for <source type="...">,
 * critical when a CDN omits the Content-Type header (e.g. yt-dl.click tunnels).
 */
export function getAudioMimeType(rawUrl?: string | null, fallbackExt?: string | null): string {
  const ext = (fallbackExt || '').toLowerCase().replace(/^\./, '');
  const lowerUrl = (rawUrl || '').toLowerCase();

  let urlPathExt = '';
  if (rawUrl) {
    try {
      const parsed = new URL(rawUrl);
      const pathMatch = parsed.pathname.match(/\.([a-z0-9]{2,5})$/i);
      if (pathMatch?.[1]) {
        urlPathExt = pathMatch[1].toLowerCase();
      }
      const mimeParam = parsed.searchParams.get('mime');
      if (mimeParam && /^(audio|video)\//i.test(mimeParam)) {
        return mimeParam.split(';')[0].trim().toLowerCase();
      }
    } catch {}
  }

  const effectiveExt = urlPathExt || ext;
  if (effectiveExt === 'mp3' || lowerUrl.includes('.mp3')) return 'audio/mpeg';
  if (effectiveExt === 'm4a' || lowerUrl.includes('.m4a')) return 'audio/mp4';
  if (effectiveExt === 'aac' || lowerUrl.includes('.aac')) return 'audio/aac';
  if (effectiveExt === 'opus') return 'audio/webm; codecs="opus"';
  if (effectiveExt === 'ogg' || effectiveExt === 'oga') return 'audio/ogg';
  if (effectiveExt === 'wav') return 'audio/wav';
  if (effectiveExt === 'webm') return 'audio/webm';
  if (effectiveExt === 'mp4' || effectiveExt === 'm4v') return 'video/mp4';
  if (effectiveExt === 'mov') return 'video/mp4';
  // Default for yt-dl.click / MP3 audio tunnels when extension hints are absent
  return 'audio/mpeg';
}

function scoreDirectAudioFormat(fmt: MediaFormat, isResolvedPrimary: boolean): number {
  let score = 0;
  const ext = (fmt.extension || '').toLowerCase();

  if (fmt.type === 'audio') {
    score += 200;
    if (ext === 'mp3') score += 80;
    else if (ext === 'm4a' || ext === 'aac') score += 65;
    else if (ext === 'opus' || ext === 'ogg' || ext === 'webm') score += 45;

    const hay = `${fmt.resolution || ''} ${fmt.quality || ''} ${fmt.id || ''}`.toLowerCase();
    if (/\b128\b/.test(hay)) score += 30;
    else if (/\b192\b/.test(hay)) score += 24;
    else if (/\b96\b/.test(hay)) score += 18;
    else if (/\b256\b/.test(hay)) score += 14;
    else if (/\b320\b/.test(hay)) score += 10;
    else if (/\b64\b/.test(hay)) score += 8;
  } else if (fmt.type === 'video' && !fmt.dashAudioUrl) {
    // Fallback to lightweight muxed video only if no standalone audio CDN URL exists
    score += 40;
    if (ext === 'mp4') score += 25;
    const h = parseFormatHeight(fmt);
    if (h !== null) {
      if (h <= 360) score += 20;
      else if (h <= 480) score += 16;
      else if (h === 720) score += 10;
    }
  } else {
    return -999;
  }

  if (isResolvedPrimary) score += 35;
  if (isHostKnownSlowForDirectPreview(fmt.url)) score -= 500;
  return score;
}

/**
 * Returns an ordered list of directly-streamable CDN URLs for audio playback
 * (standalone MP3/M4A audio streams first, lightweight muxed video fallback last).
 * Never returns /api/ proxy URLs.
 */
export function getDirectAudioPreviewCandidates(
  media?: MediaMetadata | null,
  format?: MediaFormat | null,
  resolvedUrl?: string | null
): Array<{ url: string; mimeType: string; isAudioFormat: boolean }> {
  const scored: Array<{ url: string; mimeType: string; isAudioFormat: boolean; score: number }> = [];
  const seen = new Set<string>();

  const pushCandidate = (rawUrl: string, fmt?: MediaFormat | null, isPrimary = false) => {
    const trimmed = rawUrl.trim();
    if (!trimmed || seen.has(trimmed)) return;
    if (!isDirectCdnVideoUrl(trimmed) || isSignedUrlExpired(trimmed)) return;
    const effectiveFmt: MediaFormat = fmt || {
      id: 'primary',
      quality: '',
      type: 'audio',
      extension: 'mp3',
      url: trimmed,
      isDirect: true
    };
    const score = scoreDirectAudioFormat({ ...effectiveFmt, url: trimmed }, isPrimary);
    if (score <= -200) return;
    seen.add(trimmed);
    const isAudioFormat = effectiveFmt.type === 'audio' || /\.(mp3|m4a|aac|opus|ogg|wav)(?:[?#]|$)/i.test(trimmed);
    scored.push({
      url: trimmed,
      mimeType: getAudioMimeType(trimmed, effectiveFmt.extension || (isAudioFormat ? 'mp3' : 'mp4')),
      isAudioFormat,
      score
    });
  };

  if (resolvedUrl) {
    pushCandidate(resolvedUrl, format, true);
  }

  if (media?.formats && Array.isArray(media.formats)) {
    for (const f of media.formats) {
      if (!f.url) continue;
      if (f.type === 'audio' || (f.type === 'video' && !f.dashAudioUrl)) {
        const isPrimary = Boolean(resolvedUrl && f.url.trim() === resolvedUrl.trim());
        pushCandidate(f.url, f, isPrimary);
      }
    }
  }

  return scored
    .sort((a, b) => b.score - a.score)
    .map(({ url, mimeType, isAudioFormat }) => ({ url, mimeType, isAudioFormat }));
}

