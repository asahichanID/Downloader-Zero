import { resolveYouTubeServer2 } from './_utils/scraper.ts';
import {
  isSafePublicUrl,
  applySafeCorsHeaders,
  applyPrivateNoStoreHeaders
} from '../src/services/security.ts';

const ALLOWED_YT_SOURCE_HOST_RE = /(?:^|\.)(?:youtube\.com|youtu\.be)$/i;
const MAX_REDIRECT_HOPS = 3;
const MAX_ALT_NODE_ATTEMPTS = 2;
const UPSTREAM_TIMEOUT_MS = 12_000;

function isAllowedYouTubeSourceUrl(rawUrl: string): boolean {
  if (!rawUrl || !/^https?:\/\//i.test(rawUrl)) return false;
  try {
    const parsed = new URL(rawUrl);
    return ALLOWED_YT_SOURCE_HOST_RE.test(parsed.hostname) && isSafePublicUrl(rawUrl).safe;
  } catch {
    return false;
  }
}

function isUrlExpiredByQuery(rawUrl: string, bufferSec = 10): boolean {
  try {
    const parsed = new URL(rawUrl);
    const nowSec = Math.floor(Date.now() / 1000) + bufferSec;
    const raw =
      parsed.searchParams.get('exp') ||
      parsed.searchParams.get('expire') ||
      parsed.searchParams.get('expires') ||
      parsed.searchParams.get('Expires');
    if (raw && /^\d{9,14}$/.test(raw)) {
      const n = Number(raw);
      const sec = raw.length >= 13 ? Math.floor(n / 1000) : n;
      if (Number.isFinite(sec) && sec > 1_500_000_000 && sec <= nowSec) {
        return true;
      }
    }
  } catch {
    return false;
  }
  return false;
}

function getHostLower(rawUrl: string): string {
  try {
    return new URL(rawUrl).hostname.toLowerCase();
  } catch {
    return '';
  }
}

function getAudioContentType(upstreamCt: string | null, targetUrl: string): string {
  const ct = (upstreamCt || '').split(';')[0].trim().toLowerCase();
  if (ct.startsWith('audio/')) return ct;
  if (ct === 'video/mp4') return 'audio/mp4';
  if (/\.m4a(?:[?#]|$)/i.test(targetUrl)) return 'audio/mp4';
  if (/\.webm(?:[?#]|$)/i.test(targetUrl)) return 'audio/webm';
  if (/\.ogg(?:[?#]|$)/i.test(targetUrl)) return 'audio/ogg';
  return 'audio/mpeg';
}

function buildRequestOrigin(req: any): string {
  const protoHeader = req?.headers?.['x-forwarded-proto'];
  const proto =
    typeof protoHeader === 'string' && protoHeader.trim()
      ? protoHeader.split(',')[0].trim()
      : 'https';
  const hostHeader = req?.headers?.['x-forwarded-host'] || req?.headers?.host;
  const host = typeof hostHeader === 'string' ? hostHeader.split(',')[0].trim() : '';
  if (host && /^[a-z0-9.:-]+$/i.test(host)) {
    return `${proto === 'http' ? 'http' : 'https'}://${host}/`;
  }
  return '';
}

async function fetchUpstreamWithSafeRedirects(
  initialUrl: string,
  headers: Record<string, string>,
  signal: AbortSignal
): Promise<{ response: Response; finalUrl: string } | null> {
  let currentUrl = initialUrl;
  for (let hop = 0; hop <= MAX_REDIRECT_HOPS; hop++) {
    if (!isSafePublicUrl(currentUrl).safe) {
      return null;
    }
    const resp = await fetch(currentUrl, {
      method: 'GET',
      headers,
      redirect: 'manual',
      signal
    });
    if (resp.status >= 300 && resp.status < 400) {
      const loc = resp.headers.get('location');
      try {
        await resp.body?.cancel();
      } catch {}
      if (!loc) return null;
      const nextUrl = new URL(loc, currentUrl).toString();
      if (!/^https?:\/\//i.test(nextUrl) || !isSafePublicUrl(nextUrl).safe) {
        return null;
      }
      currentUrl = nextUrl;
      continue;
    }
    return { response: resp, finalUrl: currentUrl };
  }
  return null;
}

export default async function handler(req: any, res: any) {
  applySafeCorsHeaders(req, res, 'GET, HEAD, OPTIONS', 'Range, Content-Type');
  applyPrivateNoStoreHeaders(res);

  if (req.method === 'OPTIONS') {
    res.status(200).end();
    return;
  }
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.status(405).json({ success: false, error: 'Method tidak didukung.' });
    return;
  }

  const rawTargetUrl = typeof req.query?.url === 'string' ? req.query.url.trim() : '';
  const rawSourceUrl = typeof req.query?.sourceUrl === 'string' ? req.query.sourceUrl.trim() : '';
  const rawFormatId = typeof req.query?.formatId === 'string' ? req.query.formatId.trim().slice(0, 64) : '';
  const rawResolution = typeof req.query?.resolution === 'string' ? req.query.resolution.trim().slice(0, 32) : '128 kbps';

  if (rawSourceUrl && !isAllowedYouTubeSourceUrl(rawSourceUrl)) {
    res.status(400).json({ success: false, error: 'Source URL YouTube Music tidak valid.' });
    return;
  }

  if (rawTargetUrl && (!/^https?:\/\//i.test(rawTargetUrl) || !isSafePublicUrl(rawTargetUrl).safe)) {
    res.status(400).json({ success: false, error: 'Target URL audio tidak valid.' });
    return;
  }

  if (!rawTargetUrl && !rawSourceUrl) {
    res.status(400).json({ success: false, error: 'Parameter url atau sourceUrl wajib diisi.' });
    return;
  }

  const upstreamAbort = new AbortController();
  let clientClosed = false;
  let activeReader: ReadableStreamDefaultReader<Uint8Array> | null = null;

  const cleanupUpstream = () => {
    if (clientClosed) return;
    clientClosed = true;
    try {
      upstreamAbort.abort();
    } catch {}
    if (activeReader) {
      activeReader.cancel().catch(() => {});
      activeReader = null;
    }
  };

  const onResClose = () => {
    if (!res.writableEnded) {
      cleanupUpstream();
    }
  };

  req.on('aborted', cleanupUpstream);
  res.on('close', onResClose);

  const reqOrigin = buildRequestOrigin(req);
  const rangeHeader = typeof req.headers?.range === 'string' ? req.headers.range : undefined;

  const makeUpstreamHeaders = (): Record<string, string> => {
    const h: Record<string, string> = {
      'User-Agent':
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
      Accept: 'audio/*,*/*;q=0.8'
    };
    if (reqOrigin) {
      h.Referer = reqOrigin;
    }
    if (rangeHeader && /^bytes=\d*-\d*$/i.test(rangeHeader.trim())) {
      h.Range = rangeHeader.trim();
    }
    return h;
  };

  const failedHosts = new Set<string>();
  const triedUrls = new Set<string>();

  const tryOpenCandidate = async (candidateUrl: string): Promise<{ response: Response; finalUrl: string } | null> => {
    if (!candidateUrl || triedUrls.has(candidateUrl) || clientClosed) return null;
    triedUrls.add(candidateUrl);

    const perAttemptController = new AbortController();
    const timer = setTimeout(() => perAttemptController.abort(), UPSTREAM_TIMEOUT_MS);
    const onOuterAbort = () => perAttemptController.abort();
    upstreamAbort.signal.addEventListener('abort', onOuterAbort, { once: true });

    try {
      const result = await fetchUpstreamWithSafeRedirects(
        candidateUrl,
        makeUpstreamHeaders(),
        perAttemptController.signal
      );
      clearTimeout(timer);
      upstreamAbort.signal.removeEventListener('abort', onOuterAbort);

      if (!result) return null;
      const { response } = result;
      const ct = (response.headers.get('content-type') || '').toLowerCase();

      if (
        (response.status === 200 || response.status === 206) &&
        !ct.includes('text/html') &&
        !ct.includes('application/json') &&
        response.body
      ) {
        return result;
      }

      try {
        await response.body?.cancel();
      } catch {}
      const host = getHostLower(result.finalUrl);
      if (host) failedHosts.add(host);
      return null;
    } catch {
      clearTimeout(timer);
      upstreamAbort.signal.removeEventListener('abort', onOuterAbort);
      const host = getHostLower(candidateUrl);
      if (host) failedHosts.add(host);
      return null;
    }
  };

  try {
    let opened: { response: Response; finalUrl: string } | null = null;

    if (rawTargetUrl && !isUrlExpiredByQuery(rawTargetUrl)) {
      opened = await tryOpenCandidate(rawTargetUrl);
    }

    // On 403/410/429/expiry/network error, regenerate URL via existing scraper to reach an alternate node
    if (!opened && rawSourceUrl && !clientClosed) {
      for (let attempt = 0; attempt < MAX_ALT_NODE_ATTEMPTS && !opened && !clientClosed; attempt++) {
        try {
          const resolved = await resolveYouTubeServer2(
            rawSourceUrl,
            rawFormatId || 'yt-s2-audio-128',
            rawResolution || '128 kbps',
            'audio'
          );
          const freshUrl = resolved?.downloadUrl?.trim() || '';
          if (!freshUrl || !/^https?:\/\//i.test(freshUrl) || !isSafePublicUrl(freshUrl).safe) {
            continue;
          }
          // Skip nodes already known to have rejected with 403 if we still have another retry
          const freshHost = getHostLower(freshUrl);
          if (attempt === 0 && freshHost && failedHosts.has(freshHost) && MAX_ALT_NODE_ATTEMPTS > 1) {
            continue;
          }
          opened = await tryOpenCandidate(freshUrl);
        } catch {
          // Continue to next retry attempt cleanly
        }
      }
    }

    if (clientClosed) {
      try {
        await opened?.response?.body?.cancel();
      } catch {}
      return;
    }

    if (!opened) {
      res.status(502).json({
        success: false,
        error: 'Sumber audio YouTube Music sedang menolak akses atau sibuk. Silakan coba lagi.'
      });
      return;
    }

    const { response: upstreamRes, finalUrl } = opened;
    const statusToSend = upstreamRes.status === 206 ? 206 : 200;
    const contentType = getAudioContentType(upstreamRes.headers.get('content-type'), finalUrl);
    const contentLength = upstreamRes.headers.get('content-length');
    const contentRange = upstreamRes.headers.get('content-range');
    const acceptRanges = upstreamRes.headers.get('accept-ranges');

    res.status(statusToSend);
    res.setHeader('Content-Type', contentType);
    res.setHeader('Content-Disposition', 'inline');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');

    if (contentLength && /^\d+$/.test(contentLength)) {
      res.setHeader('Content-Length', contentLength);
    }
    if (statusToSend === 206 && contentRange) {
      res.setHeader('Content-Range', contentRange);
      res.setHeader('Accept-Ranges', 'bytes');
    } else if (acceptRanges && acceptRanges.toLowerCase().includes('bytes')) {
      res.setHeader('Accept-Ranges', 'bytes');
    } else {
      res.setHeader('Accept-Ranges', 'none');
    }

    if (req.method === 'HEAD') {
      try {
        await upstreamRes.body?.cancel();
      } catch {}
      res.end();
      return;
    }

    const reader = upstreamRes.body?.getReader();
    if (!reader) {
      res.end();
      return;
    }
    activeReader = reader;

    while (!clientClosed) {
      const { done, value } = await reader.read();
      if (done || clientClosed) break;
      if (!value || value.byteLength === 0) continue;

      const ok = res.write(Buffer.from(value.buffer, value.byteOffset, value.byteLength));
      if (!ok && !clientClosed) {
        await new Promise<void>((resolve) => {
          const done = () => {
            res.off?.('drain', done);
            res.off?.('close', done);
            res.off?.('error', done);
            resolve();
          };
          res.once?.('drain', done);
          res.once?.('close', done);
          res.once?.('error', done);
          if (!res.once) resolve();
        });
      }
    }

    if (!clientClosed && !res.writableEnded) {
      res.end();
    }
  } catch {
    if (!res.headersSent && !clientClosed) {
      res.status(502).json({
        success: false,
        error: 'Koneksi streaming audio terputus. Tekan Coba Lagi.'
      });
    } else if (!res.writableEnded) {
      try {
        res.end();
      } catch {}
    }
  } finally {
    activeReader = null;
    req.off?.('aborted', cleanupUpstream);
    res.off?.('close', onResClose);
  }
}
