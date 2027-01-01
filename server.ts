import 'dotenv/config';
import dns from 'dns';
import net from 'net';
import fs from 'fs';
import os from 'os';
import { spawn } from 'child_process';
import express from 'express';
import type { Request, Response, NextFunction } from 'express';
import path from 'path';
import { fileURLToPath } from 'url';

// Prevent Node Happy Eyeballs from hanging on broken IPv6 routes (e.g. tikcdn.io)
dns.setDefaultResultOrder?.('ipv4first');
net.setDefaultAutoSelectFamily?.(false);
import NodeID3 from 'node-id3';
import ffmpegStaticPath from 'ffmpeg-static';
import { extractMedia, detectPlatform, resolveTikTokDownload, collectTikTokCandidateUrls, resolveYouTubeServer2, resolveSpotifyFullAudioServer2, resolveInstagramServer2, resolvePinterestServer2, resolveFacebookServer2, resolveTeraboxServer2, checkNeoxrApiKeyStatus, isNeoxrKeyKnownLimited, getConfiguredTeraboxCookie } from './src/services/scraper.ts';
import { getTikTokCdnCookieForUrl } from './src/services/server2/tiktok-s2.ts';
import { detectSongFromAudioContent, getCachedSongResult, setCachedSongResult } from './src/services/songEngine.ts';
import ytmAudioStreamHandler from './api/ytm-audio-stream.ts';
import { buildMetadataSongHint } from './src/services/songHints.ts';
import type { PlatformType, SongInfo } from './src/types/index.ts';
import { inspectMp4HeaderBytes, inspectTailMoovBytes } from './src/utils/mp4Compat.ts';
import {
  isSafePublicUrl,
  createRateLimiter,
  antiPrototypePollution,
  applySecurityHeaders,
  applySafeCorsHeaders,
  applyPrivateNoStoreHeaders,
  isDangerousFileExtension,
  isDangerousContentType,
  detectMalwareSignature,
  sanitizeFilename,
  sanitizeJobId
} from './src/services/security.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// Guard against Vite standalone WS port conflicts and unhandled errors
process.on('uncaughtException', (err: any) => {
  if (err?.code === 'EADDRINUSE' && (err?.port === 24678 || String(err?.message || '').includes('24678'))) {
    console.warn('[Vite WS] Port 24678 is in use, ignoring since HMR is disabled in AI Studio.');
    return;
  }
  console.error('[server] Uncaught exception:', err);
});

process.on('unhandledRejection', (reason: any) => {
  console.warn('[server] Unhandled Promise Rejection:', reason?.message || reason);
});

const isProduction = process.env.NODE_ENV === 'production';

// Support CLI flags (--port 3000, --port=3000, --host 0.0.0.0, --host=0.0.0.0) or default to 3000 for AI Studio environment
const cliArgs = process.argv.slice(2);
let cliPort: number | null = null;
let cliHost: string | null = null;
for (let i = 0; i < cliArgs.length; i++) {
  const arg = cliArgs[i];
  if (arg === '--port' && cliArgs[i + 1]) {
    cliPort = parseInt(cliArgs[i + 1], 10);
  } else if (arg.startsWith('--port=')) {
    cliPort = parseInt(arg.split('=')[1], 10);
  }
  if (arg === '--host' && cliArgs[i + 1]) {
    cliHost = cliArgs[i + 1];
  } else if (arg.startsWith('--host=')) {
    cliHost = arg.split('=')[1];
  }
}
const HOST = cliHost || (process.env.HOST ? process.env.HOST : '0.0.0.0');
const PORT = cliPort || Number(process.env.PORT) || 3000;

async function startServer() {
  const app = express();

  // 1. Core Cyber-Defense: Security Headers & Signature Stripping
  app.disable('x-powered-by');
  app.use(applySecurityHeaders);
  app.use(antiPrototypePollution);
  app.use('/api', (req: Request, res: Response, next: NextFunction) => {
    if (!req.path.startsWith('/adapt-banner')) {
      applyPrivateNoStoreHeaders(res);
    }
    next();
  });

  // 2. Anti-DoS Payload Limiting (128KB max) & JSON Parse Error Interceptor
  app.use(express.json({ limit: '128kb' }));
  app.use((err: any, _req: Request, res: Response, next: NextFunction) => {
    if (err instanceof SyntaxError && 'body' in err) {
      res.status(400).json({ success: false, error: 'Format payload tidak valid.' });
      return;
    }
    next(err);
  });

  // 3. Rate Limiters (DDoS & Spam Guard)
  const extractLimiter = createRateLimiter({
    windowMs: 60 * 1000,
    max: 60,
    message: 'Terlalu banyak permintaan ekstrak konten. Harap tunggu beberapa detik.'
  });
  const jobLimiter = createRateLimiter({
    windowMs: 60 * 1000,
    max: 60,
    message: 'Terlalu banyak permintaan konversi format. Harap tunggu beberapa detik.'
  });
  const progressLimiter = createRateLimiter({
    windowMs: 60 * 1000,
    max: 180,
    message: 'Batas frekuensi pemeriksaan status tercapai.'
  });
  const proxyLimiter = createRateLimiter({
    windowMs: 60 * 1000,
    max: 180,
    message: 'Batas aliran unduhan per menit tercapai. Harap tunggu sebentar.'
  });

  // In-memory process cache for Spotify MP3 files (automatically purged 15 seconds after completion)
  const spotifyProcessCache = new Map<string, { buffer: Buffer; timestamp: number }>();
  // Short-lived cache for ffmpeg-extracted MP3 audio (preview -> download instant reuse)
  const mp3TranscodeCache = new Map<string, { buffer: Buffer; timestamp: number }>();
  // Short-lived cache for DASH video+audio muxed MP4 streams (preview -> download instant reuse)
  const dashMuxCache = new Map<string, { buffer: Buffer; timestamp: number }>();
  const inFlightDashMux = new Map<string, Promise<Buffer>>();
  // Short-lived cache for target-resolution normalized MP4 streams (download & replay reuse)
  const videoNormalizeCache = new Map<string, { buffer: Buffer; timestamp: number }>();
  const inFlightVideoNormalize = new Map<string, Promise<Buffer>>();
  const MAX_VIDEO_NORMALIZE_BYTES = 200 * 1024 * 1024;
  const storeBoundedCache = (
    cache: Map<string, { buffer: Buffer; timestamp: number }>,
    key: string,
    buffer: Buffer,
    ttlMs = 180000,
    maxEntries = 6
  ) => {
    if (cache.size >= maxEntries) {
      const oldestKey = cache.keys().next().value;
      if (oldestKey) cache.delete(oldestKey);
    }
    cache.set(key, { buffer, timestamp: Date.now() });
    setTimeout(() => {
      const entry = cache.get(key);
      if (entry && Date.now() - entry.timestamp >= ttlMs - 500) {
        cache.delete(key);
      }
    }, ttlMs);
  };
  // Per-host winning header strategy index so Range requests connect on the 1st try
  const winningStrategyByHost = new Map<string, number>();
  // Short-lived cache & in-flight deduplication for adapted horizontal animated banners
  const bannerAdaptCache = new Map<string, { buffer: Buffer; timestamp: number }>();
  const inFlightBannerAdapt = new Map<string, Promise<Buffer>>();

  const getPlatformRefererForUrl = (candidateUrl: string, platformHint = ''): string => {
    if (candidateUrl.includes('tikwm.com')) return 'https://www.tikwm.com/';
    if (candidateUrl.includes('tikcdn.io') || candidateUrl.includes('ssstik')) return 'https://ssstik.io/';
    if (candidateUrl.includes('tiktokcdn') || candidateUrl.includes('byteoversea') || candidateUrl.includes('ibyteimg')) return '';
    if (candidateUrl.includes('tiktok.com')) return 'https://www.tiktok.com/';
    if (platformHint === 'instagram' || candidateUrl.includes('instagram') || candidateUrl.includes('cdninstagram')) return 'https://www.instagram.com/';
    if (platformHint === 'facebook' || candidateUrl.includes('facebook') || candidateUrl.includes('fbcdn')) return 'https://www.facebook.com/';
    if (candidateUrl.includes('yt-dl.click') || candidateUrl.includes('mp3youtube.cc')) return 'https://iframe.y2meta-uk.com/';
    if (candidateUrl.includes('savetube')) return 'https://save-tube.com/';
    if (candidateUrl.includes('minecnv.com') || candidateUrl.includes('cnvmp3.com')) return 'https://cnvmp3.com/';
    if (
      candidateUrl.includes('youtube') ||
      candidateUrl.includes('googlevideo') ||
      candidateUrl.includes('yt3.ggpht.com') ||
      candidateUrl.includes('yt4.ggpht.com') ||
      candidateUrl.includes('lh3.googleusercontent.com')
    ) {
      return 'https://www.youtube.com/';
    }
    if (platformHint === 'pinterest' || candidateUrl.includes('pinterest') || candidateUrl.includes('pinimg')) return 'https://www.pinterest.com/';
    if (
      platformHint === 'terabox' ||
      candidateUrl.includes('terabox') ||
      candidateUrl.includes('1024tera') ||
      candidateUrl.includes('4funbox') ||
      candidateUrl.includes('nephobox') ||
      candidateUrl.includes('freeterabox') ||
      candidateUrl.includes('momerybox')
    ) {
      return 'https://www.terabox.app/';
    }
    if (candidateUrl.includes('snapcdn.app')) return 'https://dl.snapcdn.app/';
    if (platformHint === 'twitter' || candidateUrl.includes('twimg.com') || candidateUrl.includes('twitter.com') || candidateUrl.includes('x.com')) return 'https://x.com/';
    return '';
  };

  const buildFetchConfigsForUrl = (candidateUrl: string, platformHint = ''): Array<{ idx: number; headers: Record<string, string> }> => {
    const ref = getPlatformRefererForUrl(candidateUrl, platformHint);
    let origin = '';
    if (ref) {
      try {
        origin = new URL(ref).origin;
      } catch {}
    }
    const ttCookie = getTikTokCdnCookieForUrl(candidateUrl);
    const configs: Array<{ idx: number; headers: Record<string, string> }> = [];

    if (ttCookie) {
      configs.push({
        idx: 5,
        headers: {
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/133.0.0.0 Safari/537.36',
          'Accept': '*/*',
          'Accept-Language': 'en-US,en;q=0.9',
          'Referer': 'https://www.tiktok.com/',
          'Origin': 'https://www.tiktok.com',
          'Cookie': ttCookie
        }
      });
    }

    const envTeraboxCookie = getConfiguredTeraboxCookie();
    if (
      envTeraboxCookie &&
      /(terabox|1024tera|4funbox|nephobox|freeterabox|mirrobox|tibibox|momerybox)/i.test(candidateUrl)
    ) {
      const tbCookieHeader = /(?:^|;\s*)lang=/i.test(envTeraboxCookie)
        ? envTeraboxCookie
        : `${envTeraboxCookie}; lang=en`;
      const isDmRegion = /(?:^|;\s*)ri=dm(?:;|$)/i.test(envTeraboxCookie);
      const tbDefaultRef = isDmRegion
        ? 'https://dm.terabox.com/'
        : /terabox\.com/i.test(candidateUrl)
          ? 'https://www.terabox.com/'
          : 'https://www.1024terabox.com/';
      configs.unshift(
        {
          idx: 7,
          headers: {
            'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.0.0 Safari/537.36',
            'Accept': '*/*',
            'Accept-Language': 'en-US,en;q=0.9',
            'Referer': ref || tbDefaultRef,
            'Cookie': tbCookieHeader
          }
        },
        {
          idx: 8,
          headers: {
            'User-Agent': 'netdisk;1.0.0;PC;Windows;10',
            'Accept': '*/*',
            'Accept-Language': 'en-US,en;q=0.9',
            'Referer': ref || tbDefaultRef,
            'Cookie': tbCookieHeader
          }
        }
      );
    }

    const preferRefererFirst = Boolean(
      ref &&
      /(yt-dl\.click|mp3youtube|minecnv|cnvmp3|savetube|tikwm|tikcdn|ssstik|snapcdn|tokcdn|\/aweme\/v1\/play|terabox|1024tera)/i.test(candidateUrl)
    );

    const cleanConfig = {
      idx: 0,
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/133.0.0.0 Safari/537.36',
        'Accept': '*/*',
        'Accept-Language': 'en-US,en;q=0.9'
      }
    };

    const refWithOriginConfig = ref
      ? {
          idx: 1,
          headers: {
            'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/133.0.0.0 Safari/537.36',
            'Accept': '*/*',
            'Accept-Language': 'en-US,en;q=0.9',
            'Referer': ref,
            ...(origin ? { 'Origin': origin } : {})
          }
        }
      : null;

    const refOnlyConfig = ref
      ? {
          idx: 4,
          headers: {
            'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/133.0.0.0 Safari/537.36',
            'Accept': '*/*',
            'Referer': ref
          }
        }
      : null;

    if (preferRefererFirst && refOnlyConfig && refWithOriginConfig) {
      configs.push(refOnlyConfig, refWithOriginConfig, cleanConfig);
    } else {
      configs.push(cleanConfig);
      if (refWithOriginConfig) configs.push(refWithOriginConfig);
      if (refOnlyConfig) configs.push(refOnlyConfig);
    }

    configs.push({
      idx: 2,
      headers: {
        'User-Agent': 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Mobile/15E148 Safari/604.1',
        'Accept': '*/*',
        ...(ref ? { 'Referer': ref } : {})
      }
    });

    configs.push({
      idx: 3,
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/133.0.0.0 Safari/537.36',
        'Accept': '*/*',
        'Accept-Language': 'en-US,en;q=0.9',
        'Sec-Fetch-Mode': 'no-cors'
      }
    });

    if (!ref && (candidateUrl.includes('tiktokcdn') || candidateUrl.includes('byteoversea') || candidateUrl.includes('ibyteimg'))) {
      configs.push({
        idx: 6,
        headers: {
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/133.0.0.0 Safari/537.36',
          'Accept': '*/*',
          'Referer': 'https://www.tiktok.com/'
        }
      });
    }

    return configs;
  };

  const getHostKey = (u: string): string => {
    try {
      return new URL(u).hostname.toLowerCase();
    } catch {
      return '';
    }
  };

  const getOrderedFetchConfigs = (u: string, platformHint = '') => {
    const candidateConfigs = buildFetchConfigsForUrl(u, platformHint);
    const host = getHostKey(u);
    const preferredIdx = host ? winningStrategyByHost.get(host) : undefined;
    if (preferredIdx === undefined) return candidateConfigs;
    const preferred = candidateConfigs.find((c) => c.idx === preferredIdx);
    if (!preferred) return candidateConfigs;
    return [preferred, ...candidateConfigs.filter((c) => c.idx !== preferredIdx)];
  };

  const rememberWinningStrategy = (u: string, idx: number) => {
    const host = getHostKey(u);
    if (!host) return;
    if (winningStrategyByHost.size > 300) {
      const firstKey = winningStrategyByHost.keys().next().value;
      if (firstKey) winningStrategyByHost.delete(firstKey);
    }
    winningStrategyByHost.set(host, idx);
  };

  const clearWinningStrategy = (u: string) => {
    const host = getHostKey(u);
    if (host) winningStrategyByHost.delete(host);
  };

  const isNonMediaContentType = (ct: string): boolean => {
    const lower = ct.toLowerCase();
    return (
      lower.includes('text/html') ||
      lower.includes('application/xhtml+xml') ||
      lower.includes('application/json') ||
      lower.includes('text/xml') ||
      lower.includes('application/xml')
    );
  };

  const fetchWithHeaderTimeout = async (
    target: string,
    headers: Record<string, string>,
    headerTimeoutMs = 9000,
    method: 'GET' | 'HEAD' = 'GET',
    externalSignal?: AbortSignal
  ) => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), headerTimeoutMs);
    const onExternalAbort = () => controller.abort();
    if (externalSignal) {
      if (externalSignal.aborted) {
        clearTimeout(timer);
        controller.abort();
      } else {
        externalSignal.addEventListener('abort', onExternalAbort, { once: true });
      }
    }
    try {
      const isTeraboxHostUrl = (u: string) => {
        try {
          return /(?:terabox|1024tera|4funbox|nephobox|freeterabox|mirrobox|tibibox|momerybox)/i.test(new URL(u).hostname);
        } catch {
          return false;
        }
      };

      // Manually follow TeraBox redirects so Cookie header is preserved across CDN subdomains (never leaked outside TeraBox)
      if (headers.Cookie && isTeraboxHostUrl(target)) {
        let currentUrl = target;
        let lastRes: globalThis.Response | null = null;
        for (let hop = 0; hop < 6; hop++) {
          const hopHeaders: Record<string, string> = { ...headers };
          if (!isTeraboxHostUrl(currentUrl)) {
            delete hopHeaders.Cookie;
            delete hopHeaders.cookie;
          }
          lastRes = await fetch(currentUrl, {
            method,
            headers: hopHeaders,
            redirect: 'manual',
            signal: controller.signal
          });
          if (lastRes.status >= 300 && lastRes.status < 400) {
            const loc = lastRes.headers.get('location');
            try { await lastRes.body?.cancel(); } catch {}
            if (!loc) break;
            const nextUrl = new URL(loc, currentUrl).toString();
            if (!isSafePublicUrl(nextUrl).safe) {
              throw new Error('Blocked unsafe redirect target');
            }
            currentUrl = nextUrl;
            continue;
          }
          break;
        }
        clearTimeout(timer);
        if (externalSignal) externalSignal.removeEventListener('abort', onExternalAbort);
        if (!lastRes) throw new Error('No upstream response');
        return lastRes;
      }

      const upstreamRes = await fetch(target, {
        method,
        headers,
        redirect: 'follow',
        signal: controller.signal
      });
      clearTimeout(timer);
      if (externalSignal) externalSignal.removeEventListener('abort', onExternalAbort);
      return upstreamRes;
    } catch (err) {
      clearTimeout(timer);
      if (externalSignal) externalSignal.removeEventListener('abort', onExternalAbort);
      throw err;
    }
  };

  // Extracts a lightweight 14s 32kbps mono MP3 clip from any direct stream URL for fast audio-content song detection
  const extractAudioSnippetForSongRecognition = async (
    candidateUrls: string[],
    platformHint = ''
  ): Promise<Buffer | null> => {
    const safeUrls = Array.from(new Set(
      candidateUrls
        .map((u) => (typeof u === 'string' ? u.trim() : ''))
        .filter((u) => /^https?:\/\//i.test(u) && isSafePublicUrl(u).safe)
    ));
    if (safeUrls.length === 0) return null;

    const ffmpegBins = getFfmpegCandidates();
    const transcodeBufferToSnippet = async (rawBuf: Buffer): Promise<Buffer | null> => {
      if (!rawBuf || rawBuf.length < 4096) return null;
      const uid = `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
      const tmpIn = path.join(os.tmpdir(), `dz_song_in_${uid}.media`);
      const tmpOut = path.join(os.tmpdir(), `dz_song_out_${uid}.mp3`);
      try {
        fs.writeFileSync(tmpIn, rawBuf);
        const runTrim = (bin: string, startOffset: string) =>
          new Promise<Buffer | null>((resolve) => {
            const ff = spawn(bin, [
              '-y',
              '-ss', startOffset,
              '-t', '15',
              '-i', tmpIn,
              '-vn',
              '-ac', '1',
              '-ar', '44100',
              '-b:a', '64k',
              '-f', 'mp3',
              tmpOut
            ], { stdio: ['ignore', 'ignore', 'pipe'] });
            const timer = setTimeout(() => {
              try { ff.kill('SIGKILL'); } catch {}
              resolve(null);
            }, 6000);
            ff.on('error', () => {
              clearTimeout(timer);
              resolve(null);
            });
            ff.on('close', (code) => {
              clearTimeout(timer);
              if (code === 0 && fs.existsSync(tmpOut)) {
                const out = fs.readFileSync(tmpOut);
                if (out.length >= 1024) {
                  resolve(out);
                  return;
                }
              }
              resolve(null);
            });
          });

        for (const bin of ffmpegBins) {
          const from1s = await runTrim(bin, '1');
          if (from1s) return from1s;
          const from0s = await runTrim(bin, '0');
          if (from0s) return from0s;
        }
        return null;
      } finally {
        try { if (fs.existsSync(tmpIn)) fs.unlinkSync(tmpIn); } catch {}
        try { if (fs.existsSync(tmpOut)) fs.unlinkSync(tmpOut); } catch {}
      }
    };

    const transcodeDirectHttpUrl = async (targetUrl: string, headers: Record<string, string>): Promise<Buffer | null> => {
      const uid = `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
      const tmpOut = path.join(os.tmpdir(), `dz_song_http_${uid}.mp3`);
      const headerStr = Object.entries(headers)
        .map(([k, v]) => `${k}: ${v}`)
        .join('\r\n') + '\r\n';
      try {
        for (const bin of ffmpegBins) {
          const outBuf = await new Promise<Buffer | null>((resolve) => {
            const ff = spawn(bin, [
              '-y',
              '-headers', headerStr,
              '-ss', '0',
              '-t', '15',
              '-i', targetUrl,
              '-vn',
              '-ac', '1',
              '-ar', '44100',
              '-b:a', '64k',
              '-f', 'mp3',
              tmpOut
            ], { stdio: ['ignore', 'ignore', 'pipe'] });
            const timer = setTimeout(() => {
              try { ff.kill('SIGKILL'); } catch {}
              resolve(null);
            }, 8500);
            ff.on('error', () => {
              clearTimeout(timer);
              resolve(null);
            });
            ff.on('close', (code) => {
              clearTimeout(timer);
              if (code === 0 && fs.existsSync(tmpOut)) {
                const out = fs.readFileSync(tmpOut);
                if (out.length >= 1024) {
                  resolve(out);
                  return;
                }
              }
              resolve(null);
            });
          });
          if (outBuf) return outBuf;
        }
        return null;
      } finally {
        try { if (fs.existsSync(tmpOut)) fs.unlinkSync(tmpOut); } catch {}
      }
    };

    // 0. Check warm RAM caches first so already-transcoded MP3s skip remote CDN fetch completely
    for (const u of safeUrls) {
      for (const [k, entry] of mp3TranscodeCache.entries()) {
        if (k.startsWith(`${u}::`) && entry.buffer.length >= 4096) {
          const clipped = await transcodeBufferToSnippet(entry.buffer);
          if (clipped) return clipped;
        }
      }
    }

    const MAX_SNIPPET_FETCH_BYTES = 2621440; // ~2.5 MB partial fetch
    for (const targetUrl of safeUrls) {
      const configs = getOrderedFetchConfigs(targetUrl, platformHint);
      for (const cfg of configs) {
        try {
          const upstreamRes = await fetchWithHeaderTimeout(
            targetUrl,
            { ...cfg.headers, Range: `bytes=0-${MAX_SNIPPET_FETCH_BYTES - 1}` },
            6000,
            'GET'
          );
          if (!upstreamRes.ok) continue;
          const ct = (upstreamRes.headers.get('content-type') || '').toLowerCase();
          if (ct.includes('text/html') || ct.includes('application/json') || ct.includes('text/plain')) {
            try { await upstreamRes.body?.cancel(); } catch {}
            continue;
          }

          const reader = upstreamRes.body?.getReader();
          if (!reader) continue;

          const chunks: Buffer[] = [];
          let totalBytes = 0;
          while (totalBytes < MAX_SNIPPET_FETCH_BYTES) {
            const { done, value } = await reader.read();
            if (done || !value) break;
            const remaining = MAX_SNIPPET_FETCH_BYTES - totalBytes;
            const slice = value.byteLength > remaining ? value.subarray(0, remaining) : value;
            chunks.push(Buffer.from(slice));
            totalBytes += slice.byteLength;
            if (totalBytes >= MAX_SNIPPET_FETCH_BYTES) {
              try { await reader.cancel(); } catch {}
              break;
            }
          }

          const rawBuf = Buffer.concat(chunks);
          if (rawBuf.length < 4096) continue;
          const headText = rawBuf.subarray(0, 256).toString('utf8').trim().toLowerCase();
          if (headText.startsWith('<!doctype') || headText.startsWith('<html') || headText.startsWith('{')) {
            continue;
          }

          rememberWinningStrategy(targetUrl, cfg.idx);
          const snippet = await transcodeBufferToSnippet(rawBuf);
          if (snippet) return snippet;

          // Fallback for MP4 files with moov atom at the end: let ffmpeg seek over HTTP directly
          const httpSnippet = await transcodeDirectHttpUrl(targetUrl, cfg.headers);
          if (httpSnippet) return httpSnippet;
        } catch {
          // Try next header config or URL candidate
        }
      }
    }

    return null;
  };

  const ALLOWED_MP3_BITRATES = new Set(['320k', '256k', '192k', '128k', '64k']);
  const normalizeTargetBitrate = (raw: unknown, fallback = '192k'): string => {
    const cleaned = String(raw || fallback).toLowerCase().trim();
    const withSuffix = /^\d+$/.test(cleaned) ? `${cleaned}k` : cleaned;
    return ALLOWED_MP3_BITRATES.has(withSuffix) ? withSuffix : fallback;
  };

  const getFfmpegCandidates = (): string[] => {
    const list: string[] = [];
    if (typeof ffmpegStaticPath === 'string' && ffmpegStaticPath.trim()) {
      const staticBin = ffmpegStaticPath.trim();
      if (fs.existsSync(staticBin)) {
        try {
          fs.chmodSync(staticBin, 0o755);
        } catch {}
        list.push(staticBin);
      }
    }
    for (const sysPath of ['/usr/bin/ffmpeg', '/usr/local/bin/ffmpeg']) {
      if (fs.existsSync(sysPath) && !list.includes(sysPath)) {
        list.push(sysPath);
      }
    }
    if (!list.includes('ffmpeg')) {
      list.push('ffmpeg');
    }
    return list;
  };

  // Probes input audio buffer via ffmpeg and encodes genuine CBR MP3 at requested bitrate (e.g. 320k CBR)
  // so Android/desktop music players display exact bitrate badge (320kbps) & filesize.
  const ensureMp3TargetBitrate = async (inputBuffer: Buffer, targetBitrate: string): Promise<Buffer> => {
    const uid = `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    const tmpInPath = path.join(os.tmpdir(), `dz_in_${uid}.media`);
    const tmpOutPath = path.join(os.tmpdir(), `dz_out_${uid}.mp3`);
    const targetBps = parseInt(targetBitrate, 10) * 1000;
    const ffmpegBins = getFfmpegCandidates();

    const probeWithFfmpeg = async (bin: string): Promise<{ formatName?: string; codec?: string; bitRate?: number } | null> => {
      return await new Promise((resolve) => {
        const fp = spawn(bin, ['-hide_banner', '-i', tmpInPath], { stdio: ['ignore', 'ignore', 'pipe'] });
        let infoText = '';
        fp.stderr.on('data', (c: Buffer) => {
          if (infoText.length < 4000) infoText += c.toString('utf8');
        });
        fp.on('error', () => resolve(null));
        fp.on('close', () => {
          const fmtMatch = infoText.match(/Input #0,\s*([a-zA-Z0-9_,]+),/i);
          const audMatch = infoText.match(/Stream #\d+:\d+[^\n]*Audio:\s*([a-zA-Z0-9_]+)[^\n]*?(\d+)\s*kb\/s/i);
          if (!fmtMatch && !audMatch) {
            resolve(null);
            return;
          }
          const formatName = fmtMatch?.[1]?.toLowerCase().split(',')[0]?.trim();
          const codec = audMatch?.[1]?.toLowerCase();
          const kbps = audMatch?.[2] ? Number(audMatch[2]) : 0;
          resolve({
            formatName,
            codec,
            bitRate: !isNaN(kbps) && kbps > 0 ? kbps * 1000 : 0
          });
        });
      });
    };

    try {
      fs.writeFileSync(tmpInPath, inputBuffer);

      let probeResult: { formatName?: string; codec?: string; bitRate?: number } | null = null;
      for (const bin of ffmpegBins) {
        probeResult = await probeWithFfmpeg(bin);
        if (probeResult) break;
      }

      if (
        probeResult?.formatName === 'mp3' &&
        probeResult?.codec === 'mp3' &&
        probeResult.bitRate &&
        Math.abs(probeResult.bitRate - targetBps) <= 2000
      ) {
        return inputBuffer;
      }

      const bufsize = targetBps >= 256000 ? '640k' : '384k';
      const runFfmpegWithBin = (bin: string, useStrictMap: boolean) =>
        new Promise<Buffer>((resolve, reject) => {
          const args = [
            '-y',
            '-i', tmpInPath,
            ...(useStrictMap ? ['-map', '0:a:0'] : []),
            '-vn',
            '-map_metadata', '-1',
            '-c:a', 'libmp3lame',
            '-b:a', targetBitrate,
            '-minrate', targetBitrate,
            '-maxrate', targetBitrate,
            '-bufsize', bufsize,
            '-write_xing', '0',
            '-compression_level', '2',
            '-ar', '44100',
            '-ac', '2',
            '-f', 'mp3',
            tmpOutPath
          ];
          const ff = spawn(bin, args, { stdio: ['ignore', 'ignore', 'pipe'] });
          let errText = '';
          ff.stderr.on('data', (chunk: Buffer) => {
            if (errText.length < 800) errText += chunk.toString('utf8');
          });
          ff.on('error', (err) => reject(err));
          ff.on('close', (code) => {
            if (code === 0 && fs.existsSync(tmpOutPath)) {
              const out = fs.readFileSync(tmpOutPath);
              if (out.length > 0) {
                resolve(out);
                return;
              }
            }
            reject(new Error(`ffmpeg exited ${code}: ${errText.slice(-200)}`));
          });
        });

      let lastErr: any = null;
      for (const bin of ffmpegBins) {
        try {
          return await runFfmpegWithBin(bin, true);
        } catch (firstErr: any) {
          lastErr = firstErr;
          if (firstErr?.code === 'ENOENT' || firstErr?.code === 'EACCES') {
            continue;
          }
          try {
            return await runFfmpegWithBin(bin, false);
          } catch (secondErr: any) {
            lastErr = secondErr;
            continue;
          }
        }
      }

      throw lastErr || new Error('Gagal menjalankan encoder audio MP3.');
    } finally {
      try {
        if (fs.existsSync(tmpInPath)) fs.unlinkSync(tmpInPath);
      } catch {}
      try {
        if (fs.existsSync(tmpOutPath)) fs.unlinkSync(tmpOutPath);
      } catch {}
    }
  };

  // Remuxes separate DASH video + audio MP4 tracks (or a single fragmented .cmfv video track) cleanly without re-encoding (-c copy +faststart)
  const muxVideoAndAudioToMp4 = async (videoBuffer: Buffer, audioBuffer: Buffer | null): Promise<Buffer> => {
    const uid = `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    const tmpVidPath = path.join(os.tmpdir(), `dz_mux_v_${uid}.mp4`);
    const tmpAudPath = path.join(os.tmpdir(), `dz_mux_a_${uid}.m4a`);
    const tmpOutPath = path.join(os.tmpdir(), `dz_mux_o_${uid}.mp4`);
    const ffmpegBins = getFfmpegCandidates();

    try {
      fs.writeFileSync(tmpVidPath, videoBuffer);
      if (audioBuffer) {
        fs.writeFileSync(tmpAudPath, audioBuffer);
      }

      const muxArgs = audioBuffer
        ? ['-y', '-i', tmpVidPath, '-i', tmpAudPath, '-c', 'copy', '-movflags', '+faststart', '-avoid_negative_ts', 'make_zero', '-f', 'mp4', tmpOutPath]
        : ['-y', '-i', tmpVidPath, '-c', 'copy', '-movflags', '+faststart', '-avoid_negative_ts', 'make_zero', '-f', 'mp4', tmpOutPath];

      let lastErr: any = null;
      for (const bin of ffmpegBins) {
        try {
          return await new Promise<Buffer>((resolve, reject) => {
            const ff = spawn(bin, muxArgs, { stdio: ['ignore', 'ignore', 'pipe'] });
            let errText = '';
            ff.stderr.on('data', (chunk: Buffer) => {
              if (errText.length < 800) errText += chunk.toString('utf8');
            });
            ff.on('error', (err) => reject(err));
            ff.on('close', (code) => {
              if (code === 0 && fs.existsSync(tmpOutPath)) {
                const out = fs.readFileSync(tmpOutPath);
                if (out.length > 0) {
                  resolve(out);
                  return;
                }
              }
              reject(new Error(`ffmpeg mux exited ${code}: ${errText.slice(-200)}`));
            });
          });
        } catch (err: any) {
          lastErr = err;
          if (err?.code === 'ENOENT' || err?.code === 'EACCES') continue;
          continue;
        }
      }
      throw lastErr || new Error('Gagal menggabungkan trek video dan audio MP4.');
    } finally {
      try { if (fs.existsSync(tmpVidPath)) fs.unlinkSync(tmpVidPath); } catch {}
      try { if (fs.existsSync(tmpAudPath)) fs.unlinkSync(tmpAudPath); } catch {}
      try { if (fs.existsSync(tmpOutPath)) fs.unlinkSync(tmpOutPath); } catch {}
    }
  };

  const parseTargetShortSide = (rawRes: string): number | null => {
    const r = String(rawRes || '').toLowerCase().trim();
    if (!r || r === 'original' || r.includes('original')) return null;
    if (r.includes('4k') || r.includes('2160')) return 2160;
    if (r.includes('2k') || r.includes('1440') || r.includes('qhd')) return 1440;
    if (r.includes('1080') || r.includes('fhd')) return 1080;
    if (r.includes('720')) return 720;
    if (r.includes('640')) return 640;
    if (r.includes('540')) return 540;
    if (r.includes('480')) return 480;
    if (r.includes('360')) return 360;
    if (r.includes('240')) return 240;
    if (r.includes('144')) return 144;
    return null;
  };

  // Inspects top-level MP4 boxes: ensures non-fragmented container (no moof/mvex) with moov atom placed before mdat
  const hasCleanFaststartMp4Container = (buf: Buffer): boolean => {
    try {
      let offset = 0;
      let seenFtyp = false;
      let seenMoov = false;
      let seenMdat = false;
      let boxCount = 0;
      while (offset + 8 <= buf.length && boxCount < 128) {
        boxCount++;
        let size = buf.readUInt32BE(offset);
        const type = buf.toString('ascii', offset + 4, offset + 8);
        let headerLen = 8;
        if (size === 1) {
          if (offset + 16 > buf.length) return false;
          const hi = buf.readUInt32BE(offset + 8);
          const lo = buf.readUInt32BE(offset + 12);
          size = hi * 4294967296 + lo;
          headerLen = 16;
        } else if (size === 0) {
          size = buf.length - offset;
        }
        if (size < headerLen || offset + size > buf.length) return false;
        if (type === 'ftyp') seenFtyp = true;
        else if (type === 'moof' || type === 'mvex') return false;
        else if (type === 'moov') {
          if (seenMdat) return false;
          seenMoov = true;
        } else if (type === 'mdat') {
          seenMdat = true;
        }
        offset += size;
      }
      return seenFtyp && seenMoov && seenMdat;
    } catch {
      return false;
    }
  };

  // Enforces WhatsApp Status / Android universal H.264 (avc1) yuv420p + AAC + non-fragmented faststart MP4 compatibility
  // Works for BOTH explicit resolution targets AND "Original" (targetShortSide === null, preserving native resolution).
  const ensureCompatibleMp4 = async (inputBuffer: Buffer, targetShortSide: number | null): Promise<Buffer> => {
    const uid = `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    const tmpInPath = path.join(os.tmpdir(), `dz_vres_in_${uid}.mp4`);
    const tmpOutPath = path.join(os.tmpdir(), `dz_vres_out_${uid}.mp4`);
    const ffmpegBins = getFfmpegCandidates();

    type VideoProbeInfo = {
      fmtName: string;
      vcodec: string;
      vtag: string;
      pixFmt: string;
      acodec: string;
      width: number;
      height: number;
      bitrateKbps: number;
      hasAudio: boolean;
    };

    const probeVideoInfo = async (bin: string, filePath: string): Promise<VideoProbeInfo | null> => {
      return await new Promise((resolve) => {
        const fp = spawn(bin, ['-hide_banner', '-i', filePath], { stdio: ['ignore', 'ignore', 'pipe'] });
        let infoText = '';
        fp.stderr.on('data', (c: Buffer) => {
          if (infoText.length < 8000) infoText += c.toString('utf8');
        });
        fp.on('error', () => resolve(null));
        fp.on('close', () => {
          const fmtMatch = infoText.match(/Input #0,\s*([a-zA-Z0-9_,]+),/i);
          const vidLine = infoText.match(/Stream #\d+:\d+[^\n]*Video:[^\n]+/i)?.[0] || '';
          const vidMatch = vidLine.match(/Video:\s*([a-zA-Z0-9_]+)(?:\s*\(([^)]*)\))?[^,\n]*,\s*([a-zA-Z0-9_]+)(?:\([^)]*\))?,\s*(\d{2,5})x(\d{2,5})/i);
          const fallbackVidMatch = !vidMatch
            ? vidLine.match(/Video:\s*([a-zA-Z0-9_]+)[^\n]*?,\s*(\d{2,5})x(\d{2,5})/i)
            : null;
          const audMatch = infoText.match(/Stream #\d+:\d+[^\n]*Audio:\s*([a-zA-Z0-9_]+)/i);
          const vBitMatch =
            vidLine.match(/,\s*(\d+)\s*kb\/s/i) ||
            infoText.match(/bitrate:\s*(\d+)\s*kb\/s/i);
          if (!vidMatch && !fallbackVidMatch) {
            resolve(null);
            return;
          }
          const rawCodecParen = vidMatch?.[2] || '';
          const vtagMatch = rawCodecParen.match(/\b(avc1|avc3|hvc1|hev1|av01|vp09|mp4v)\b/i);
          resolve({
            fmtName: fmtMatch?.[1]?.toLowerCase() || '',
            vcodec: (vidMatch?.[1] || fallbackVidMatch?.[1] || '').toLowerCase(),
            vtag: vtagMatch ? vtagMatch[1].toLowerCase() : '',
            pixFmt: (vidMatch?.[3] || '').toLowerCase(),
            acodec: audMatch?.[1]?.toLowerCase() || '',
            width: Number(vidMatch?.[4] || fallbackVidMatch?.[2]) || 0,
            height: Number(vidMatch?.[5] || fallbackVidMatch?.[3]) || 0,
            bitrateKbps: Number(vBitMatch?.[1]) || 0,
            hasAudio: Boolean(audMatch)
          });
        });
      });
    };

    try {
      fs.writeFileSync(tmpInPath, inputBuffer);

      let probe: VideoProbeInfo | null = null;
      let activeProbeBin = ffmpegBins[0] || 'ffmpeg';
      for (const bin of ffmpegBins) {
        probe = await probeVideoInfo(bin, tmpInPath);
        if (probe) {
          activeProbeBin = bin;
          break;
        }
      }

      const w = probe?.width || 0;
      const h = probe?.height || 0;
      const shortSide = w > 0 && h > 0 ? Math.min(w, h) : 0;
      const effectiveTargetShortSide = targetShortSide ?? (shortSide > 0 ? shortSide : 1080);

      const isH264Standard =
        probe?.vcodec === 'h264' &&
        (probe.pixFmt === 'yuv420p' || !probe.pixFmt) &&
        (!probe.vtag || probe.vtag === 'avc1');
      const isAacOrSilent = !probe?.hasAudio || probe.acodec === 'aac';
      const isCleanMp4Container =
        Boolean(probe && (probe.fmtName.includes('mp4') || probe.fmtName.includes('mov'))) &&
        hasCleanFaststartMp4Container(inputBuffer);

      const minHealthyBitrateKbps =
        targetShortSide === null
          ? 0
          : targetShortSide >= 2160
            ? 5500
            : targetShortSide >= 1440
              ? 3200
              : targetShortSide >= 1080
                ? 1800
                : 750;
      const hasHealthyBitrate = !probe?.bitrateKbps || probe.bitrateKbps >= minHealthyBitrateKbps;
      const dimensionsMatch =
        targetShortSide === null ||
        (shortSide > 0 && Math.abs(shortSide - targetShortSide) <= 16);

      // Zero-loss fast path: already H.264 avc1 yuv420p + AAC/silent + matching resolution + clean non-fragmented faststart MP4
      if (isH264Standard && isAacOrSilent && dimensionsMatch && hasHealthyBitrate && isCleanMp4Container && (w % 2 === 0 && h % 2 === 0)) {
        return inputBuffer;
      }

      // Fast container/audio repair (~50-150ms) when video stream itself is already clean H.264 yuv420p at desired resolution
      if (isH264Standard && dimensionsMatch && hasHealthyBitrate && w > 0 && h > 0 && w % 2 === 0 && h % 2 === 0) {
        const audioRepairArgs = !probe?.hasAudio
          ? ['-an']
          : isAacOrSilent
            ? ['-map', '0:a:0', '-c:a', 'copy']
            : ['-map', '0:a:0', '-c:a', 'aac', '-b:a', '192k', '-ar', '44100', '-ac', '2'];

        for (const bin of ffmpegBins) {
          try {
            const remuxBuf = await new Promise<Buffer>((resolve, reject) => {
              try { if (fs.existsSync(tmpOutPath)) fs.unlinkSync(tmpOutPath); } catch {}
              const remuxArgs = [
                '-y', '-i', tmpInPath,
                '-map', '0:v:0',
                ...audioRepairArgs,
                '-c:v', 'copy',
                '-tag:v', 'avc1',
                '-movflags', '+faststart',
                '-avoid_negative_ts', 'make_zero',
                '-f', 'mp4',
                tmpOutPath
              ];
              const ff = spawn(bin, remuxArgs, { stdio: ['ignore', 'ignore', 'pipe'] });
              let errText = '';
              ff.stderr.on('data', (c: Buffer) => {
                if (errText.length < 800) errText += c.toString('utf8');
              });
              ff.on('error', (err) => reject(err));
              ff.on('close', (code) => {
                if (code === 0 && fs.existsSync(tmpOutPath)) {
                  const out = fs.readFileSync(tmpOutPath);
                  if (out.length > 0 && hasCleanFaststartMp4Container(out)) {
                    resolve(out);
                    return;
                  }
                }
                reject(new Error(`remux exited ${code}: ${errText.slice(-180)}`));
              });
            });
            return remuxBuf;
          } catch (remuxErr: any) {
            if (remuxErr?.code === 'ENOENT' || remuxErr?.code === 'EACCES') continue;
            break; // Fallback cleanly to full H.264 encode below
          }
        }
      }

      const even = (n: number) => Math.max(2, Math.round(n / 2) * 2);
      const isUpscaling = targetShortSide !== null && shortSide > 0 && targetShortSide > shortSide;
      const isSameResEnhance = targetShortSide !== null && shortSide > 0 && Math.abs(shortSide - targetShortSide) <= 16;
      const upscaleRatio = targetShortSide !== null && shortSide > 0 ? targetShortSide / shortSide : 1;
      const casStrength = isSameResEnhance ? '0.16' : (upscaleRatio >= 1.6 ? '0.24' : '0.20');
      const needsDeblockCleanup = isUpscaling || isSameResEnhance || (targetShortSide !== null && probe?.bitrateKbps ? probe.bitrateKbps < 2200 : false);

      let primaryVf: string;
      let safeFallbackVf: string;

      if (targetShortSide === null) {
        // Original codec/container repair (e.g. TikTok HEVC/ByteVC1 -> H.264 avc1): keep exact native even dimensions
        primaryVf = 'scale=trunc(iw/2)*2:trunc(ih/2)*2:flags=lanczos,setsar=1';
        safeFallbackVf = primaryVf;
      } else if (w > 0 && h > 0) {
        const targetW = w <= h ? even(targetShortSide) : even((w * targetShortSide) / h);
        const targetH = w <= h ? even((h * targetShortSide) / w) : even(targetShortSide);
        const scaleFilter = `scale=${targetW}:${targetH}:flags=${isUpscaling ? 'spline' : 'lanczos'}`;
        primaryVf = isUpscaling || isSameResEnhance
          ? `${needsDeblockCleanup ? 'deblock=filter=weak:block=4,' : ''}${scaleFilter},cas=strength=${casStrength},setsar=1`
          : `${scaleFilter},setsar=1`;
        safeFallbackVf = `scale=${targetW}:${targetH}:flags=lanczos,setsar=1`;
      } else {
        const scaleFilter = `scale=-2:${even(targetShortSide)}:flags=${isUpscaling ? 'spline' : 'lanczos'}`;
        primaryVf = isUpscaling
          ? `deblock=filter=weak:block=4,${scaleFilter},cas=strength=${casStrength},setsar=1`
          : `${scaleFilter},setsar=1`;
        safeFallbackVf = `scale=-2:${even(targetShortSide)}:flags=lanczos,setsar=1`;
      }

      // Universal WhatsApp Status & Android MP4 profile: H.264 High + CABAC + yuv420p + avc1 tag + CFR
      const encoderArgs: string[] =
        effectiveTargetShortSide >= 2160
          ? [
              '-c:v', 'libx264',
              '-preset', 'ultrafast',
              '-x264-params', 'cabac=1:deblock=-1,-1:8x8dct=1:ref=2',
              '-crf', '19',
              '-maxrate', '24M',
              '-bufsize', '48M',
              '-pix_fmt', 'yuv420p',
              '-profile:v', 'high',
              '-level:v', '5.1',
              '-tag:v', 'avc1',
              '-vsync', 'cfr'
            ]
          : effectiveTargetShortSide >= 1440
            ? [
                '-c:v', 'libx264',
                '-preset', 'superfast',
                '-x264-params', 'cabac=1:deblock=-1,-1',
                '-crf', '19',
                '-maxrate', '16M',
                '-bufsize', '32M',
                '-pix_fmt', 'yuv420p',
                '-profile:v', 'high',
                '-level:v', '5.0',
                '-tag:v', 'avc1',
                '-vsync', 'cfr'
              ]
            : [
                '-c:v', 'libx264',
                '-preset', 'veryfast',
                '-crf', effectiveTargetShortSide >= 1080 ? '18' : '19',
                ...(effectiveTargetShortSide >= 1080 ? ['-maxrate', '12M', '-bufsize', '24M'] : []),
                '-pix_fmt', 'yuv420p',
                '-profile:v', 'high',
                '-level:v', '4.1',
                '-tag:v', 'avc1',
                '-vsync', 'cfr'
              ];

      const runTranscode = (bin: string, audioMode: 'aac' | 'copy' | 'none', vfToUse: string) =>
        new Promise<Buffer>((resolve, reject) => {
          try { if (fs.existsSync(tmpOutPath)) fs.unlinkSync(tmpOutPath); } catch {}
          const audioArgs =
            audioMode === 'aac'
              ? ['-map', '0:a:0', '-c:a', 'aac', '-b:a', '192k', '-ar', '44100', '-ac', '2']
              : audioMode === 'copy'
                ? ['-map', '0:a:0', '-c:a', 'copy']
                : ['-an'];
          const args = [
            '-y', '-threads', '0', '-i', tmpInPath,
            '-map', '0:v:0',
            ...audioArgs,
            '-vf', vfToUse,
            ...encoderArgs,
            '-movflags', '+faststart',
            '-avoid_negative_ts', 'make_zero',
            '-f', 'mp4',
            tmpOutPath
          ];
          const ff = spawn(bin, args, { stdio: ['ignore', 'ignore', 'pipe'] });
          let errText = '';
          let settled = false;
          const killTimer = setTimeout(() => {
            if (!settled) {
              settled = true;
              try { ff.kill('SIGKILL'); } catch {}
              reject(new Error('ffmpeg video scale timed out'));
            }
          }, 180000);
          ff.stderr.on('data', (chunk: Buffer) => {
            if (errText.length < 1200) errText += chunk.toString('utf8');
          });
          ff.on('error', (err) => {
            clearTimeout(killTimer);
            if (!settled) {
              settled = true;
              reject(err);
            }
          });
          ff.on('close', (code) => {
            clearTimeout(killTimer);
            if (settled) return;
            settled = true;
            if (code === 0 && fs.existsSync(tmpOutPath)) {
              const out = fs.readFileSync(tmpOutPath);
              if (out.length > 0) {
                resolve(out);
                return;
              }
            }
            reject(new Error(`ffmpeg video scale exited ${code}: ${errText.slice(-260)}`));
          });
        });

      // Always prefer fresh standardized AAC-LC (44.1kHz stereo) so quirky TikTok AAC edit lists don't break WhatsApp Status
      const audioModes: Array<'aac' | 'copy' | 'none'> = !probe || probe.hasAudio
        ? (probe?.acodec === 'aac' ? ['aac', 'copy', 'none'] : ['aac', 'none'])
        : ['none'];
      const vfCandidates = primaryVf === safeFallbackVf ? [primaryVf] : [primaryVf, safeFallbackVf];

      let lastErr: Error | null = null;
      for (const bin of ffmpegBins) {
        let binUnavailable = false;
        for (const vfCandidate of vfCandidates) {
          for (const mode of audioModes) {
            try {
              const outBuf = await runTranscode(bin, mode, vfCandidate);
              const outProbe = await probeVideoInfo(bin || activeProbeBin, tmpOutPath);
              const outShort = outProbe && outProbe.width > 0 && outProbe.height > 0
                ? Math.min(outProbe.width, outProbe.height)
                : 0;
              if (targetShortSide !== null && outShort > 0 && Math.abs(outShort - targetShortSide) > 16) {
                lastErr = new Error(`Dimensi hasil (${outShort}p) tidak sesuai target (${targetShortSide}p)`);
                continue;
              }
              return outBuf;
            } catch (err: any) {
              lastErr = err instanceof Error ? err : new Error(String(err));
              if (err?.code === 'ENOENT' || err?.code === 'EACCES') {
                binUnavailable = true;
                break;
              }
            }
          }
          if (binUnavailable) break;
        }
      }

      if (targetShortSide === null) {
        console.warn('[proxy-download] Original MP4 compatibility check fallback:', lastErr?.message);
        return inputBuffer;
      }

      throw new Error(lastErr?.message || `Gagal memproses video ke resolusi ${targetShortSide}p.`);
    } finally {
      try { if (fs.existsSync(tmpInPath)) fs.unlinkSync(tmpInPath); } catch {}
      try { if (fs.existsSync(tmpOutPath)) fs.unlinkSync(tmpOutPath); } catch {}
    }
  };

  // 1. Health check & Security Shield status
  app.get('/api/health', (_req: Request, res: Response) => {
    res.json({
      status: 'online',
      securityShield: 'active',
      service: 'DownloaderZero (DZ) Media Engine',
      version: '2026.1',
      platforms: ['youtube', 'tiktok', 'twitter', 'facebook', 'instagram', 'pinterest', 'spotify', 'terabox']
    });
  });

  // 1b. Check Server 1 (Neoxr) quota/limit status without exposing server keys or dates
  app.all('/api/neoxr-status', extractLimiter, async (req: Request, res: Response) => {
    try {
      const apiKey = typeof req.query.apiKey === 'string'
        ? req.query.apiKey
        : (typeof req.body?.apiKey === 'string' ? req.body.apiKey : '');
      const force = req.query.force === '1' || req.body?.force === true || req.body?.force === '1';
      const status = await checkNeoxrApiKeyStatus(apiKey, force);
      res.json(status);
    } catch {
      res.json({ success: false, isLimited: false, hasCustomKey: false, checkedAt: Date.now() });
    }
  });

  // 2. Extract media metadata and formats (with anti-SSRF & rate limiter)
  app.post('/api/extract', extractLimiter, async (req: Request, res: Response) => {
    try {
      const { url: rawUrl, apiKey, server } = req.body || {};
      if (!rawUrl || typeof rawUrl !== 'string') {
        res.status(400).json({ success: false, error: 'Parameter URL wajib disertakan.' });
        return;
      }
      const extractedMatch = rawUrl.trim().match(/https?:\/\/[^\s<>"'`]+/i);
      const url = extractedMatch ? extractedMatch[0].replace(/[),.;!?]+$/, '') : rawUrl.trim();

      // SSRF & Malicious Target Verification
      const safetyCheck = isSafePublicUrl(url);
      if (!safetyCheck.safe) {
        res.status(400).json({ success: false, error: safetyCheck.reason || 'Tautan URL tidak diizinkan oleh sistem keamanan.' });
        return;
      }

      const media = await extractMedia(url, apiKey, server);
      res.json({ success: true, data: media });
    } catch (err: any) {
      console.warn('[api/extract] Notice:', err?.message || err);
      res.status(400).json({
        success: false,
        error: err.message || 'Terjadi kesalahan saat memproses URL. Silakan coba lagi.'
      });
    }
  });

  // 2a. Unified Cross-Platform Song Detection Engine (analyzes audio content inside videos across ALL platforms)
  app.post('/api/detect-song', extractLimiter, async (req: Request, res: Response) => {
    try {
      const body = req.body || {};
      const sourceUrl = typeof body.sourceUrl === 'string' ? body.sourceUrl.trim().slice(0, 2048) : '';
      const streamUrl = typeof body.streamUrl === 'string' ? body.streamUrl.trim().slice(0, 4096) : '';
      const audioUrl = typeof body.audioUrl === 'string' ? body.audioUrl.trim().slice(0, 4096) : '';
      const platform = (typeof body.platform === 'string' ? body.platform.toLowerCase().trim() : '') as PlatformType;
      const title = typeof body.title === 'string' ? body.title.trim().slice(0, 300) : '';
      const author = typeof body.author === 'string' ? body.author.trim().slice(0, 200) : '';
      const forceAudioScan = body.forceAudioScan === true;

      for (const candidate of [sourceUrl, streamUrl, audioUrl]) {
        if (candidate && (!/^https?:\/\//i.test(candidate) || !isSafePublicUrl(candidate).safe)) {
          res.status(400).json({ success: false, error: 'URL audio/video tidak valid atau diblokir.' });
          return;
        }
      }

      const rawHint = body.metadataSongHint && typeof body.metadataSongHint === 'object' ? body.metadataSongHint : undefined;
      const metadataSongHint: SongInfo | undefined =
        rawHint?.status === 'detected' && typeof rawHint.title === 'string' && rawHint.title.trim()
          ? buildMetadataSongHint({
              rawTitle: rawHint.title,
              rawArtist: typeof rawHint.artist === 'string' ? rawHint.artist : undefined,
              rawAlbum: typeof rawHint.album === 'string' ? rawHint.album : undefined,
              rawCover: typeof rawHint.cover === 'string' ? rawHint.cover : undefined,
              creatorHint: author
            })
          : undefined;

      // Spotify already carries canonical song/artist metadata
      if (platform === 'spotify') {
        const spotifyHint =
          metadataSongHint ||
          buildMetadataSongHint({ rawTitle: title, rawArtist: author }) ||
          ({ status: 'no_song', reason: 'Metadata lagu tidak ditemukan.' } as SongInfo);
        res.json({ success: true, songInfo: spotifyHint });
        return;
      }

      const cacheKey = (sourceUrl || streamUrl || audioUrl || '').trim();
      if (!forceAudioScan && cacheKey) {
        const cached = getCachedSongResult(cacheKey);
        if (cached) {
          res.json({ success: true, songInfo: cached, cached: true });
          return;
        }
      }

      // Fast return when reliable metadata attribution already exists unless user forces audio-content rescan
      if (!forceAudioScan && metadataSongHint?.status === 'detected' && metadataSongHint.confidence === 'high') {
        if (cacheKey) setCachedSongResult(cacheKey, metadataSongHint);
        res.json({ success: true, songInfo: metadataSongHint, cached: false });
        return;
      }

      const candidateStreamUrls: string[] = [];
      if (audioUrl) candidateStreamUrls.push(audioUrl);
      if (streamUrl) candidateStreamUrls.push(streamUrl);

      // If client did not supply direct stream URLs yet, attempt quick server-side lookup for TikTok/YouTube audio
      if (candidateStreamUrls.length === 0 && sourceUrl) {
        const effectivePlatform = platform || detectPlatform(sourceUrl);
        if (effectivePlatform === 'tiktok') {
          try {
            const tt = await resolveTikTokDownload(sourceUrl, 'tt-mp3', 'audio', 'audio', 'auto');
            if (tt?.downloadUrl) candidateStreamUrls.push(tt.downloadUrl);
          } catch {}
        } else if (effectivePlatform === 'youtube') {
          try {
            const yt = await resolveYouTubeServer2(sourceUrl, '', '128kbps', 'audio');
            if (yt?.downloadUrl) candidateStreamUrls.push(yt.downloadUrl);
          } catch {}
        }
      }

      const audioSnippet = await extractAudioSnippetForSongRecognition(candidateStreamUrls, platform);
      if (!audioSnippet) {
        if (metadataSongHint?.status === 'detected') {
          res.json({ success: true, songInfo: metadataSongHint });
          return;
        }
        res.json({
          success: true,
          songInfo: {
            status: 'unavailable',
            reason: 'Aliran audio video tidak tersedia untuk dipindai saat ini.'
          } satisfies SongInfo
        });
        return;
      }

      const songInfo = await detectSongFromAudioContent({
        audioBuffer: audioSnippet,
        mimeType: 'audio/mp3',
        videoTitle: title,
        videoAuthor: author,
        platform: platform || undefined,
        metadataSongHint
      });

      if (cacheKey && (songInfo.status === 'detected' || songInfo.status === 'no_song')) {
        setCachedSongResult(cacheKey, songInfo);
      }

      res.json({ success: true, songInfo });
    } catch (err: any) {
      console.error('[server /api/detect-song] Error:', err?.message || err);
      res.status(500).json({
        success: false,
        error: err?.message || 'Gagal mendeteksi judul lagu dari audio video.'
      });
    }
  });

  function normalizeLoaderFormat(raw: string | undefined): string {
    if (!raw) return '1080';
    const f = String(raw).toLowerCase().trim();
    if (f === 'original' || f.includes('original')) return 'original';
    if (f === '2k' || f === '1440' || f === '1440p' || f.includes('1440') || f.includes('2k') || f.includes('qhd')) return '1440';
    if (f === '4k' || f === '2160' || f === '2160p' || f.includes('2160') || f.includes('4k')) return '2160';
    if (f === '1080' || f === '1080p' || f.includes('1080')) return '1080';
    if (f === '720' || f === '720p' || f.includes('720')) return '720';
    if (f === '480' || f === '480p' || f.includes('480')) return '480';
    if (f === '360' || f === '360p' || f.includes('360')) return '360';
    if (f === '240' || f === '240p' || f.includes('240')) return '240';
    if (f === '144' || f === '144p' || f.includes('144')) return '144';
    if (f === 'mp3' || f === 'audio' || f.includes('mp3') || f.includes('audio')) return 'mp3';
    return f.replace(/p$/i, '');
  }

  // 2b. Start async job for YouTube conversion (with Anti-SSRF & rate limiter)
  app.post('/api/start-job', jobLimiter, async (req: Request, res: Response) => {
    try {
      const { format, url: rawUrl, server, apiKey, platform, formatId, resolution, type } = req.body || {};
      if (!rawUrl || typeof rawUrl !== 'string') {
        res.status(400).json({ success: false, error: 'URL target wajib disertakan.' });
        return;
      }
      const extractedMatch = rawUrl.trim().match(/https?:\/\/[^\s<>"'`]+/i);
      const url = extractedMatch ? extractedMatch[0].replace(/[),.;!?]+$/, '') : rawUrl.trim();

      // SSRF & Security inspection
      const safetyCheck = isSafePublicUrl(url);
      if (!safetyCheck.safe) {
        res.status(400).json({ success: false, error: safetyCheck.reason || 'URL tidak aman atau diblokir.' });
        return;
      }

      const serverMode = (server === 'server1' || server === 'server2' || server === 'auto') ? server : 'auto';

      // 1. TikTok on-demand resolution (Pemakaian API setelah pemilihan format)
      if (platform === 'tiktok' || detectPlatform(url) === 'tiktok') {
        try {
          const resolved = await resolveTikTokDownload(
            url,
            formatId || 'tt-1080',
            resolution || format || '1080p',
            type || (format === 'mp3' ? 'audio' : 'video'),
            serverMode,
            apiKey
          );
          res.json({
            success: true,
            id: null,
            downloadUrl: resolved.downloadUrl,
            format: resolution || format || '1080p',
            text: `Siap diunduh (${resolved.quality || 'Kualitas Tinggi'})!`
          });
          return;
        } catch (ttErr: any) {
          console.error('[server] TikTok resolution error:', ttErr.message);
          res.status(502).json({
            success: false,
            error: ttErr.message || 'Gagal menyiapkan unduhan TikTok dari server yang dipilih.'
          });
          return;
        }
      }

      // 1b. Instagram on-demand resolution (flexible S1 <-> S2 failover)
      if (platform === 'instagram' || detectPlatform(url) === 'instagram') {
        try {
          const igType = (type === 'audio' || type === 'photos' || type === 'video')
            ? type
            : (format === 'mp3' ? 'audio' : 'video');
          const tryIgS1 = async () => {
            const igMeta = await extractMedia(url, apiKey, 'server1');
            const picked =
              igMeta.formats.find((f) => f.type === igType && f.url) ||
              igMeta.formats.find((f) => f.type === 'video' && f.url) ||
              igMeta.formats[0];
            if (!picked?.url) {
              throw new Error('Server 1 tidak menghasilkan stream Instagram.');
            }
            return {
              success: true,
              id: null,
              downloadUrl: picked.url,
              dashAudioUrl: picked.dashAudioUrl,
              format: resolution || format || picked.resolution || '1080p',
              text: `Siap diunduh (${picked.quality || 'Kualitas Pilihan'})!`
            };
          };
          const tryIgS2 = async () => {
            const resolved = await resolveInstagramServer2(
              url,
              resolution || format || '1080p',
              igType
            );
            return {
              success: true,
              id: null,
              downloadUrl: resolved.downloadUrl,
              dashAudioUrl: resolved.dashAudioUrl,
              format: resolution || format || '1080p',
              text: `Siap diunduh (${resolved.quality || 'Kualitas Pilihan'})!`
            };
          };

          if (serverMode === 'server1') {
            try {
              res.json(await tryIgS1());
              return;
            } catch {
              res.json(await tryIgS2());
              return;
            }
          }
          try {
            res.json(await tryIgS2());
            return;
          } catch (s2Err) {
            try {
              res.json(await tryIgS1());
              return;
            } catch {
              throw s2Err;
            }
          }
        } catch (igErr: any) {
          console.error('[server] Instagram resolution error:', igErr.message);
          res.status(502).json({
            success: false,
            error: igErr.message || 'Gagal menyiapkan unduhan Instagram.'
          });
          return;
        }
      }

      // 1c. Pinterest on-demand resolution (all serverModes + flexible S1 <-> S2 failover)
      if (platform === 'pinterest' || detectPlatform(url) === 'pinterest') {
        try {
          const pinType = (type === 'audio' || type === 'photos' || type === 'video')
            ? type
            : (format === 'mp3' ? 'audio' : 'video');
          const tryPinS2 = async () => {
            const resolved = await resolvePinterestServer2(
              url,
              resolution || format || '720p',
              pinType
            );
            return {
              success: true,
              id: null,
              downloadUrl: resolved.downloadUrl,
              dashAudioUrl: resolved.dashAudioUrl,
              format: resolved.resolution || resolution || format || '720p',
              text: `Siap diunduh (${resolved.quality || 'Kualitas Pilihan'})!`
            };
          };
          const tryPinS1 = async () => {
            const pinMeta = await extractMedia(url, apiKey, 'server1');
            const picked =
              pinMeta.formats.find((f) => f.type === pinType && f.url) ||
              pinMeta.formats.find((f) => f.url) ||
              pinMeta.formats[0];
            if (!picked?.url) throw new Error('Server 1 tidak menghasilkan stream Pinterest.');
            return {
              success: true,
              id: null,
              downloadUrl: picked.url,
              dashAudioUrl: picked.dashAudioUrl,
              format: picked.resolution || resolution || format || '720p',
              text: `Siap diunduh (${picked.quality || 'Kualitas Pilihan'})!`
            };
          };

          if (serverMode === 'server1' && !String(formatId || '').startsWith('pin-s2-')) {
            try {
              res.json(await tryPinS1());
              return;
            } catch {
              res.json(await tryPinS2());
              return;
            }
          }
          try {
            res.json(await tryPinS2());
            return;
          } catch (s2Err) {
            try {
              res.json(await tryPinS1());
              return;
            } catch {
              throw s2Err;
            }
          }
        } catch (pinErr: any) {
          console.error('[server] Pinterest resolution error:', pinErr.message);
          res.status(502).json({
            success: false,
            error: pinErr.message || 'Gagal menyiapkan unduhan Pinterest.'
          });
          return;
        }
      }

      // 1d. Facebook on-demand resolution (all serverModes + flexible S1 <-> S2 failover)
      if (platform === 'facebook' || detectPlatform(url) === 'facebook') {
        try {
          const fbType = (type === 'audio' || type === 'video')
            ? type
            : (format === 'mp3' ? 'audio' : 'video');
          const tryFbS2 = async () => {
            const resolved = await resolveFacebookServer2(
              url,
              resolution || format || '720p',
              fbType
            );
            return {
              success: true,
              id: null,
              downloadUrl: resolved.downloadUrl,
              dashAudioUrl: resolved.dashAudioUrl,
              format: resolved.resolution || resolution || format || '720p',
              text: `Siap diunduh (${resolved.quality || 'Kualitas Pilihan'})!`
            };
          };
          const tryFbS1 = async () => {
            const fbMeta = await extractMedia(url, apiKey, 'server1');
            const picked =
              fbMeta.formats.find((f) => f.type === fbType && f.url) ||
              fbMeta.formats.find((f) => f.type === 'video' && f.url) ||
              fbMeta.formats[0];
            if (!picked?.url) throw new Error('Server 1 tidak menghasilkan stream Facebook.');
            return {
              success: true,
              id: null,
              downloadUrl: picked.url,
              dashAudioUrl: picked.dashAudioUrl,
              format: picked.resolution || resolution || format || '720p',
              text: `Siap diunduh (${picked.quality || 'Kualitas Pilihan'})!`
            };
          };

          if (serverMode === 'server1' && !String(formatId || '').startsWith('fb-s2-')) {
            try {
              res.json(await tryFbS1());
              return;
            } catch {
              res.json(await tryFbS2());
              return;
            }
          }
          try {
            res.json(await tryFbS2());
            return;
          } catch (s2Err) {
            try {
              res.json(await tryFbS1());
              return;
            } catch {
              throw s2Err;
            }
          }
        } catch (fbErr: any) {
          console.error('[server] Facebook resolution error:', fbErr.message);
          res.status(502).json({
            success: false,
            error: fbErr.message || 'Gagal menyiapkan unduhan Facebook.'
          });
          return;
        }
      }

      // 1e. Twitter / Spotify / TeraBox on-demand resolution (so all 8 platforms work seamlessly in both Preview & Instant modes)
      const detectedPlatform = (platform || detectPlatform(url)) as PlatformType;
      if (detectedPlatform === 'twitter' || detectedPlatform === 'spotify' || detectedPlatform === 'terabox') {
        try {
          const meta = await extractMedia(url, apiKey, serverMode);
          const reqType = (type === 'audio' || type === 'photos' || type === 'video')
            ? type
            : (format === 'mp3' ? 'audio' : 'video');
          const reqRes = String(resolution || format || '').toLowerCase().trim();
          const picked =
            (formatId ? meta.formats.find((f) => f.id === formatId && f.url) : undefined) ||
            (reqRes ? meta.formats.find((f) => f.type === reqType && f.url && (f.resolution || '').toLowerCase().includes(reqRes)) : undefined) ||
            meta.formats.find((f) => f.type === reqType && f.url) ||
            meta.formats.find((f) => Boolean(f.url)) ||
            meta.formats[0];

          const resolvedUrl = picked?.url || (detectedPlatform === 'spotify' ? url : '');
          if (!resolvedUrl) {
            throw new Error(`Format ${detectedPlatform} tidak ditemukan.`);
          }
          res.json({
            success: true,
            id: null,
            downloadUrl: resolvedUrl,
            dashAudioUrl: picked?.dashAudioUrl,
            format: picked?.resolution || resolution || format || (reqType === 'audio' ? '320 kbps' : 'HD'),
            text: `Siap diunduh (${picked?.quality || detectedPlatform.toUpperCase()})!`
          });
          return;
        } catch (platErr: any) {
          console.error(`[server] ${detectedPlatform} resolution error:`, platErr.message);
          res.status(502).json({
            success: false,
            error: platErr.message || `Gagal menyiapkan unduhan ${detectedPlatform}.`
          });
          return;
        }
      }

      const normalizedFormat = normalizeLoaderFormat(format);

      // Server 1 handler (Primary - Neoxr supports 720p, 480p, 360p video & 128kbps audio)
      const tryServer1 = async () => {
        const envKey = (process.env.NEOXR_API_KEY || 'j3i3mg').trim().replace(/^["']|["']$/g, '');
        const key = (typeof apiKey === 'string' && apiKey.trim() ? apiKey.trim() : envKey).replace(/^["']|["']$/g, '');
        const isAudio = normalizedFormat === 'mp3';
        const neoType = isAudio ? 'audio' : 'video';

        let neoQualities: string[];
        if (isAudio) {
          neoQualities = ['128kbps'];
        } else if (normalizedFormat === '360') {
          neoQualities = ['360p', '480p', '720p'];
        } else if (normalizedFormat === '480') {
          neoQualities = ['480p', '360p', '720p'];
        } else {
          // 720, 1080, 1440 (2K), 2160 (4K): Server 1 natively tops out at 720p and cascades down if absent
          neoQualities = ['720p', '480p', '360p'];
        }

        const vMatch = url.match(/(?:youtube\.com\/(?:watch\?[^#]*v=|shorts\/|embed\/|live\/)|youtu\.be\/)([A-Za-z0-9_-]{11})/i);
        const canonicalWatchUrl = vMatch ? `https://www.youtube.com/watch?v=${vMatch[1]}` : url;
        const urlCandidates = canonicalWatchUrl !== url ? [canonicalWatchUrl, url] : [url];

        let lastMsg = '';
        const queryNeo = async (candidateUrl: string, neoQ: string) => {
          const neoEp = `https://api.neoxr.eu/api/youtube?url=${encodeURIComponent(candidateUrl)}&type=${neoType}&quality=${encodeURIComponent(neoQ)}&apikey=${encodeURIComponent(key)}`;
          const neoRes = await fetch(neoEp, {
            headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36' },
            signal: AbortSignal.timeout(6500)
          });
          if (!neoRes.ok) {
            throw new Error(`HTTP ${neoRes.status}`);
          }
          const neoJson = await neoRes.json();
          if (neoJson && neoJson.status && neoJson.data?.url) {
            return {
              success: true,
              id: null,
              downloadUrl: neoJson.data.url,
              format: neoJson.data.quality || neoQ,
              text: `Siap diunduh (${neoJson.data.quality || neoQ} via Server 1)!`
            };
          }
          const msg = neoJson?.msg ? String(neoJson.msg) : 'No stream URL';
          const fatal = /limit|habis|quota|invalid\s*apikey|apikey/i.test(msg);
          const err: any = new Error(msg);
          err.fatal = fatal;
          throw err;
        };

        for (const candidateUrl of urlCandidates) {
          const [primaryQ, ...fallbackQs] = neoQualities;
          try {
            return await queryNeo(candidateUrl, primaryQ);
          } catch (primaryErr: any) {
            lastMsg = primaryErr?.message || 'Timeout';
            if (primaryErr?.fatal) {
              throw new Error(`Server 1 limit/apikey (${lastMsg}).`);
            }
            if (fallbackQs.length > 0) {
              try {
                return await Promise.any(fallbackQs.map((q) => queryNeo(candidateUrl, q)));
              } catch (aggErr: any) {
                const firstErr = aggErr?.errors?.[0];
                if (firstErr?.message) lastMsg = firstErr.message;
                if (aggErr?.errors?.some((e: any) => e?.fatal)) {
                  throw new Error(`Server 1 limit/apikey (${lastMsg}).`);
                }
              }
            }
          }
        }
        throw new Error(lastMsg ? `Server 1 tidak menghasilkan unduhan (${lastMsg}).` : 'Server 1 tidak menghasilkan unduhan.');
      };

      // Server 2 handler (Keyless Multi-Engine 4K/2K/1080p/MP3 YouTube Engine)
      const tryServer2 = async () => {
        const resolved = await resolveYouTubeServer2(
          url,
          formatId || '',
          resolution || format || '1080p',
          type || (normalizedFormat === 'mp3' ? 'audio' : 'video')
        );
        return {
          success: true,
          id: null,
          downloadUrl: resolved.downloadUrl,
          ...(resolved.extension ? { extension: resolved.extension } : {}),
          format: normalizedFormat,
          text: `Siap diunduh (${resolved.quality || normalizedFormat} via Server 2)!`
        };
      };

      const allowsS1ResolutionFallback =
        normalizedFormat === '720' ||
        normalizedFormat === '480' ||
        normalizedFormat === '360' ||
        normalizedFormat === 'mp3' ||
        normalizedFormat === 'original';

      if (serverMode === 'server1') {
        try {
          res.json(await tryServer1());
          return;
        } catch (err1) {
          console.warn('[server] YouTube Server 1 unavailable, failing over flexibly to Server 2:', err1);
          try {
            res.json(await tryServer2());
            return;
          } catch (err2) {
            console.warn('[server] YouTube Server 2 failover failed:', err2);
          }
        }
      } else if (serverMode === 'server2') {
        try {
          res.json(await tryServer2());
          return;
        } catch (err2) {
          if (allowsS1ResolutionFallback) {
            console.warn('[server] YouTube Server 2 unavailable, failing over flexibly to Server 1:', err2);
            try {
              res.json(await tryServer1());
              return;
            } catch (err1) {
              console.warn('[server] YouTube Server 1 failover failed:', err1);
            }
          }
        }
      } else {
        // Auto Mode: Prioritize Server 2 for ALL resolutions (authentic 4K/2K/1080p/720p/480p/360p/MP3);
        // fail over to Server 1 ONLY when requested resolution <= 720p, MP3, or Original (never silently downgrade 4K/2K/1080p to 720p!)
        try {
          res.json(await tryServer2());
          return;
        } catch (err2) {
          if (allowsS1ResolutionFallback && !isNeoxrKeyKnownLimited(apiKey)) {
            console.warn('[server] Server 2 start-job failed, falling back to Server 1:', err2);
            try {
              res.json(await tryServer1());
              return;
            } catch (err1) {
              console.warn('[server] Server 1 start-job also failed:', err1);
            }
          } else {
            console.warn('[server] Server 2 start-job failed for requested high-res YouTube format:', err2);
          }
        }
      }

      res.status(502).json({
        success: false,
        error: 'Gagal memproses media untuk resolusi ini. Silakan coba kembali.'
      });
      return;
    } catch (err: any) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // 3. Progress check for async processing (with rate limiter & sanitized job ID)
  app.get(['/api/progress', '/api/progress/:jobId'], progressLimiter, async (req: Request, res: Response) => {
    try {
      const rawJobId = (req.params.jobId || req.query.jobId || req.query.id || '') as string;
      const jobId = sanitizeJobId(rawJobId);
      if (!jobId) {
        res.status(400).json({ success: false, error: 'Job ID tidak valid.' });
        return;
      }

      const loaderRes = await fetch(`https://loader.to/ajax/progress.php?id=${encodeURIComponent(jobId)}`, {
        headers: {
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36'
        },
        signal: AbortSignal.timeout(8000)
      });

      if (!loaderRes.ok) {
        res.json({ success: false, progress: 0, statusText: 'Menunggu antrean...' });
        return;
      }

      const data = await loaderRes.json();
      const progress = typeof data.progress === 'number' ? Math.min(100, Math.round(data.progress / 10)) : 0;
      const isComplete = data.success === 1 && !!data.download_url;

      res.json({
        success: true,
        progress: isComplete ? 100 : progress,
        downloadUrl: data.download_url || undefined,
        statusText: data.text || (isComplete ? 'Selesai!' : 'Sedang memproses konversi...')
      });
    } catch (err: any) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // 3b. Adapt vertical CDN banner video into horizontal banner-sized H.264 MP4 (fast, cached, allowlisted)
  const BANNER_ADAPT_CATALOG: Record<string, { url: string; rotateMode: 'ccw90' | 'none' }> = {
    wuthering_waves: {
      url: 'https://cdn.jsdelivr.net/gh/asahichanID/media@main/banner_wuwa.mp4',
      rotateMode: 'ccw90'
    }
  };

  const adaptVerticalBannerToHorizontal = async (
    inputBuffer: Buffer,
    rotateMode: 'ccw90' | 'none'
  ): Promise<Buffer> => {
    const uid = `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    const tmpInPath = path.join(os.tmpdir(), `dz_srv_banner_in_${uid}.mp4`);
    const tmpOutPath = path.join(os.tmpdir(), `dz_srv_banner_out_${uid}.mp4`);
    const ffmpegBins = getFfmpegCandidates();

    const probeBannerVideo = async (bin: string): Promise<{ vcodec: string; width: number; height: number } | null> => {
      return await new Promise((resolve) => {
        const fp = spawn(bin, ['-hide_banner', '-i', tmpInPath], { stdio: ['ignore', 'ignore', 'pipe'] });
        let infoText = '';
        fp.stderr.on('data', (c: Buffer) => {
          if (infoText.length < 6000) infoText += c.toString('utf8');
        });
        fp.on('error', () => resolve(null));
        fp.on('close', () => {
          const vidMatch = infoText.match(/Stream #\d+:\d+[^\n]*Video:\s*([a-zA-Z0-9_]+)[^\n]*?,\s*(\d{2,5})x(\d{2,5})/i);
          if (!vidMatch) {
            resolve(null);
            return;
          }
          resolve({
            vcodec: vidMatch[1].toLowerCase(),
            width: Number(vidMatch[2]) || 0,
            height: Number(vidMatch[3]) || 0
          });
        });
      });
    };

    try {
      fs.writeFileSync(tmpInPath, inputBuffer);
      let probe: { vcodec: string; width: number; height: number } | null = null;
      for (const bin of ffmpegBins) {
        probe = await probeBannerVideo(bin);
        if (probe) break;
      }

      const w = probe?.width || 1080;
      const h = probe?.height || 1920;
      const isPortrait = w < h;

      if (!isPortrait && probe?.vcodec === 'h264' && w >= 960 && w <= 1920) {
        return inputBuffer;
      }

      const filterArgs = isPortrait
        ? (rotateMode === 'ccw90'
            ? ['-vf', 'fps=30,scale=720:1280:flags=fast_bilinear,transpose=2,setsar=1']
            : [
                '-filter_complex',
                '[0:v]fps=30,split=2[bg][fg];[bg]scale=320:180:force_original_aspect_ratio=increase,crop=320:180,boxblur=10:2,eq=brightness=-0.10:saturation=1.15,scale=1280:720:flags=fast_bilinear[bg2];[fg]crop=iw:trunc(iw*1.25/2)*2:0:trunc((ih-iw*1.25)*0.18),scale=-2:720:flags=bilinear[fg2];[bg2][fg2]overlay=(W-w)/2:0,setsar=1'
              ])
        : ['-vf', 'fps=30,scale=1280:720:flags=fast_bilinear,setsar=1'];

      let lastErr: any = null;
      for (const bin of ffmpegBins) {
        try {
          return await new Promise<Buffer>((resolve, reject) => {
            const ff = spawn(
              bin,
              [
                '-y',
                '-i', tmpInPath,
                '-an',
                ...filterArgs,
                '-c:v', 'libx264',
                '-preset', 'ultrafast',
                '-crf', '24',
                '-maxrate', '3200k',
                '-bufsize', '4800k',
                '-pix_fmt', 'yuv420p',
                '-movflags', '+faststart',
                '-f', 'mp4',
                tmpOutPath
              ],
              { stdio: ['ignore', 'ignore', 'pipe'] }
            );
            let errText = '';
            ff.stderr.on('data', (chunk: Buffer) => {
              if (errText.length < 1000) errText += chunk.toString('utf8');
            });
            ff.on('error', (err) => reject(err));
            ff.on('close', (code) => {
              if (code === 0 && fs.existsSync(tmpOutPath)) {
                const out = fs.readFileSync(tmpOutPath);
                if (out.length > 50000) {
                  resolve(out);
                  return;
                }
              }
              reject(new Error(`ffmpeg banner adapt exited ${code}: ${errText.slice(-240)}`));
            });
          });
        } catch (err: any) {
          lastErr = err;
          if (err?.code === 'ENOENT' || err?.code === 'EACCES') continue;
          break;
        }
      }
      throw lastErr || new Error('Gagal menyesuaikan orientasi banner menjadi horizontal.');
    } finally {
      try { if (fs.existsSync(tmpInPath)) fs.unlinkSync(tmpInPath); } catch {}
      try { if (fs.existsSync(tmpOutPath)) fs.unlinkSync(tmpOutPath); } catch {}
    }
  };

  app.all('/api/adapt-banner', proxyLimiter, async (req: Request, res: Response) => {
    try {
      const bannerId = String(req.query?.bannerId || req.body?.bannerId || '').trim();
      const spec = BANNER_ADAPT_CATALOG[bannerId];
      if (!spec) {
        res.status(400).json({ success: false, error: 'Banner tidak dikenal atau tidak memerlukan penyesuaian.' });
        return;
      }

      if (!isSafePublicUrl(spec.url).safe) {
        res.status(400).json({ success: false, error: 'URL sumber banner tidak diizinkan.' });
        return;
      }

      const cached = bannerAdaptCache.get(bannerId);
      let outputBuffer: Buffer;

      if (cached && Date.now() - cached.timestamp < 10 * 60 * 1000) {
        outputBuffer = cached.buffer;
      } else {
        let pending = inFlightBannerAdapt.get(bannerId);
        if (!pending) {
          pending = (async () => {
            const cdnRes = await fetch(spec.url, {
              headers: {
                'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
                'Accept': '*/*'
              },
              signal: AbortSignal.timeout(25000)
            });
            if (!cdnRes.ok) {
              throw new Error(`Gagal mengambil video banner dari CDN (HTTP ${cdnRes.status}).`);
            }
            const rawBuf = Buffer.from(await cdnRes.arrayBuffer());
            if (rawBuf.length < 100_000) {
              throw new Error('Berkas video banner dari CDN tidak lengkap.');
            }
            const adapted = await adaptVerticalBannerToHorizontal(rawBuf, spec.rotateMode);
            bannerAdaptCache.set(bannerId, { buffer: adapted, timestamp: Date.now() });
            setTimeout(() => {
              bannerAdaptCache.delete(bannerId);
            }, 10 * 60 * 1000);
            return adapted;
          })().finally(() => {
            inFlightBannerAdapt.delete(bannerId);
          });
          inFlightBannerAdapt.set(bannerId, pending);
        }
        outputBuffer = await pending;
      }

      res.setHeader('Content-Type', 'video/mp4');
      res.setHeader('Content-Length', outputBuffer.length);
      res.setHeader('Cache-Control', 'public, max-age=600');
      applySafeCorsHeaders(req, res, 'GET, POST, OPTIONS');
      res.setHeader('Access-Control-Expose-Headers', 'Content-Length, Content-Type, X-Banner-Adapted, X-Banner-Dimensions');
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('X-Banner-Adapted', 'horizontal');
      res.setHeader('X-Banner-Dimensions', '1280x720');
      res.status(200).send(outputBuffer);
    } catch (err: any) {
      console.error('[server /api/adapt-banner] Error:', err?.message || err);
      res.status(502).json({
        success: false,
        error: err?.message || 'Gagal menyesuaikan orientasi banner menjadi horizontal.'
      });
    }
  });

  // 4. Proxy stream for instant automatic download attachment with multi-platform resilience & SSRF shielding
  // 2d. Dedicated YouTube Music Audio progressive streaming fallback (zero full-file buffering)
  app.all('/api/ytm-audio-stream', proxyLimiter, async (req: Request, res: Response) => {
    await ytmAudioStreamHandler(req, res);
  });

  app.get('/api/proxy-download', proxyLimiter, async (req: Request, res: Response) => {
    try {
      // 1. Extract targetUrl reliably from query or raw URL, preserving all nested parameters
      let targetUrl = '';
      if (req.query?.url && typeof req.query.url === 'string') {
        targetUrl = req.query.url;
      } else if (Array.isArray(req.query?.url) && typeof req.query.url[0] === 'string') {
        targetUrl = req.query.url[0];
      }

      // Check raw request URL to avoid truncation by unencoded ampersands (anchored to ^, ?, or &)
      const rawReqUrl = req.url || '';
      const urlParamMatch = rawReqUrl.match(/(?:^|[?&])url=/);
      if (urlParamMatch && urlParamMatch.index !== undefined) {
        let extracted = rawReqUrl.slice(urlParamMatch.index + urlParamMatch[0].length);
        const nextParamMatch = extracted.match(/&(?:filename|platform|sourceUrl|title|artist|album|genre|year|cover|apiKey|server|inline|bitrate|duration|audioUrl|res|original|prepare|ext|type|dlToken|cb)=/);
        if (nextParamMatch && nextParamMatch.index !== undefined) {
          extracted = extracted.slice(0, nextParamMatch.index);
        }
        try {
          const decoded = decodeURIComponent(extracted);
          if (decoded.startsWith('http')) {
            targetUrl = decoded;
          }
        } catch {
          if (extracted.startsWith('http')) {
            targetUrl = extracted;
          }
        }
      }

      if (targetUrl) {
        targetUrl = targetUrl.trim().replace(/^["']|["']$/g, '');
        if (targetUrl.startsWith('//')) {
          targetUrl = 'https:' + targetUrl;
        }
        if (targetUrl.startsWith('http%3A') || targetUrl.startsWith('https%3A')) {
          try {
            targetUrl = decodeURIComponent(targetUrl);
          } catch {}
        }
      }

      const isInline = req.query.inline === '1' || req.query.inline === 'true';
      const isPrepareOnly = req.query.prepare === '1' || req.query.prepare === 'true';
      const rawDlToken = typeof req.query.dlToken === 'string' ? req.query.dlToken.trim() : '';
      const dlToken = /^[a-zA-Z0-9_-]{8,48}$/.test(rawDlToken) ? rawDlToken : '';
      const forwardedProto = String(req.headers?.['x-forwarded-proto'] || '').split(',')[0].trim().toLowerCase();
      const isHttpsReq = forwardedProto === 'https' || Boolean((req.socket as any)?.encrypted);
      const setDownloadTokenCookie = (statusValue: string) => {
        if (!dlToken || isInline || isPrepareOnly || res.headersSent) return;
        const safeVal = encodeURIComponent(String(statusValue || '').replace(/[\r\n;]+/g, ' ').slice(0, 120));
        const attrs = isHttpsReq
          ? 'Path=/; Max-Age=120; SameSite=None; Secure; Partitioned'
          : 'Path=/; Max-Age=120; SameSite=Lax';
        const cookieStr = `dz_dl_${dlToken}=${safeVal}; ${attrs}`;
        const existing = res.getHeader('Set-Cookie');
        if (Array.isArray(existing)) {
          res.setHeader('Set-Cookie', [...existing, cookieStr]);
        } else if (typeof existing === 'string' && existing) {
          res.setHeader('Set-Cookie', [existing, cookieStr]);
        } else {
          res.setHeader('Set-Cookie', cookieStr);
        }
      };
      const secFetchDest = String(req.headers?.['sec-fetch-dest'] || '').toLowerCase();
      const isBrowserDownloadNavigation =
        !isInline &&
        !isPrepareOnly &&
        (Boolean(dlToken) ||
          secFetchDest === 'document' ||
          secFetchDest === 'iframe' ||
          String(req.headers?.['sec-fetch-mode'] || '').toLowerCase() === 'navigate' ||
          String(req.headers?.accept || '').toLowerCase().includes('text/html'));
      const sendProxyError = (status: number, message: string) => {
        if (res.headersSent) return;
        setDownloadTokenCookie(`err:${message}`);
        if (isBrowserDownloadNavigation) {
          res.status(status);
          res.setHeader('Content-Type', 'text/plain; charset=utf-8');
          res.setHeader('Content-Disposition', 'inline');
          res.send(message);
          return;
        }
        res.status(status).json({ success: false, error: message });
      };

      // SSRF & Malicious Target Verification
      if (!targetUrl || !/^https?:\/\//i.test(targetUrl)) {
        sendProxyError(400, 'Target URL tidak valid.');
        return;
      }

      const targetSafety = isSafePublicUrl(targetUrl);
      if (!targetSafety.safe) {
        sendProxyError(400, targetSafety.reason || 'Target URL tidak diizinkan oleh sistem keamanan.');
        return;
      }

      // If targetUrl points to a loader.to ajax endpoint, resolve to real download URL
      if (targetUrl.includes('loader.to/ajax/download.php') || targetUrl.includes('loader.to')) {
        try {
          const lRes = await fetch(targetUrl, {
            headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36' },
            signal: AbortSignal.timeout(8000)
          });
          if (lRes.ok) {
            const lData = await lRes.json();
            if (lData.download_url && typeof lData.download_url === 'string' && lData.download_url.startsWith('http')) {
              targetUrl = lData.download_url;
            }
          }
        } catch (lErr) {
          console.warn('[proxy-download] loader.to direct resolution notice:', lErr);
        }
      }

      const rawFilename = (req.query.filename as string) || 'DownloaderZero_Media.mp4';
      if (isDangerousFileExtension(rawFilename)) {
        sendProxyError(403, 'Berkas diblokir: jenis file eksekutabel atau skrip berisiko tidak diizinkan.');
        return;
      }
      const sanitizedFilename = sanitizeFilename(rawFilename, 'DownloaderZero_Media.mp4');
      const platform = ((req.query.platform as string) || '').toLowerCase();
      const sourceUrl = (req.query.sourceUrl as string) || '';
      const rangeHeader = typeof req.headers.range === 'string' ? req.headers.range : undefined;

      if (sourceUrl && !isSafePublicUrl(sourceUrl).safe) {
        sendProxyError(400, 'Source URL tidak valid atau diblokir.');
        return;
      }

      let audioUrl = typeof req.query?.audioUrl === 'string' ? req.query.audioUrl.trim() : '';
      if (audioUrl && (audioUrl.startsWith('http%3A') || audioUrl.startsWith('https%3A'))) {
        try {
          audioUrl = decodeURIComponent(audioUrl);
        } catch {}
      }
      if (audioUrl) {
        if (!/^https?:\/\//i.test(audioUrl) || !isSafePublicUrl(audioUrl).safe) {
          sendProxyError(400, 'Audio URL tidak valid atau diblokir.');
          return;
        }
      }

      const isSpotify =
        platform === 'spotify' ||
        req.query.platform === 'spotify' ||
        targetUrl.includes('spotify.com') ||
        targetUrl.includes('spotify.link') ||
        (!platform && sanitizedFilename.endsWith('.mp3') && (Boolean(req.query.title) || Boolean(req.query.artist)));

      // Handle Spotify full-song audio download + embedded ID3 metadata & cover art
      if (isSpotify) {
        let directAudioUrl = targetUrl;
        const neoxrKey = ((req.query?.apiKey as string) || process.env.NEOXR_API_KEY || 'j3i3mg').trim();
        const reqServerMode = ((req.query?.server as string) || 'auto').toLowerCase();
        let metaTitle = (req.query.title as string) || '';
        let metaArtist = (req.query.artist as string) || '';
        let metaAlbum = (req.query.album as string) || '';
        let metaCover = (req.query.cover as string) || '';
        let metaYear = (req.query.year as string) || '';
        const metaDuration = Number(req.query.duration || 0) || 0;

        // If targetUrl is a Spotify web URL or accidentally points to a 30s preview URL, resolve to FULL song MP3
        const resolveViaServer2Spotify = async (spSource: string) => {
          const s2 = await resolveSpotifyFullAudioServer2(spSource, {
            title: metaTitle,
            artist: metaArtist,
            album: metaAlbum,
            coverUrl: metaCover,
            duration: metaDuration
          });
          directAudioUrl = s2.audioUrl;
          if (!metaTitle && s2.title) metaTitle = s2.title;
          if (!metaArtist && s2.artist) metaArtist = s2.artist;
          if (!metaAlbum && s2.album) metaAlbum = s2.album;
          if (!metaCover && s2.coverUrl) metaCover = s2.coverUrl;
          if (!metaYear && s2.releaseDate) metaYear = s2.releaseDate;
        };

        let resolvedViaServer1 = false;
        if (
          directAudioUrl.includes('spotify.com') ||
          directAudioUrl.includes('spotify.link') ||
          directAudioUrl.includes('mp3-preview') ||
          directAudioUrl.includes('mzstatic.com')
        ) {
          let resolvedOk = false;

          if (reqServerMode !== 'server2' && !(reqServerMode === 'auto' && isNeoxrKeyKnownLimited(neoxrKey))) {
            try {
              const neoRes = await fetch(
                `https://api.neoxr.eu/api/spotify?url=${encodeURIComponent(directAudioUrl)}&apikey=${encodeURIComponent(neoxrKey)}`,
                {
                  headers: { 'User-Agent': 'Mozilla/5.0' },
                  signal: AbortSignal.timeout(12000)
                }
              );
              if (neoRes.ok) {
                const neoJson = await neoRes.json();
                const fullSongUrl = neoJson.data?.url || neoJson.data?.download || neoJson.data?.link;
                if (
                  fullSongUrl &&
                  typeof fullSongUrl === 'string' &&
                  fullSongUrl.startsWith('http') &&
                  !fullSongUrl.includes('mp3-preview') &&
                  !fullSongUrl.includes('mzstatic.com')
                ) {
                  directAudioUrl = fullSongUrl;
                  resolvedOk = true;
                  resolvedViaServer1 = true;
                }
              }
            } catch (e) {
              console.warn('[Spotify Download] Server 1 resolve notice:', e);
            }
          }

          if (!resolvedOk) {
            try {
              await resolveViaServer2Spotify(directAudioUrl);
              resolvedOk = true;
            } catch (s2Err: any) {
              console.warn('[Spotify Download] Server 2 resolve error:', s2Err?.message || s2Err);
            }
          }

          if (!resolvedOk && reqServerMode === 'server2') {
            try {
              const neoRes = await fetch(
                `https://api.neoxr.eu/api/spotify?url=${encodeURIComponent(directAudioUrl)}&apikey=${encodeURIComponent(neoxrKey)}`,
                {
                  headers: { 'User-Agent': 'Mozilla/5.0' },
                  signal: AbortSignal.timeout(12000)
                }
              );
              if (neoRes.ok) {
                const neoJson = await neoRes.json();
                const fullSongUrl = neoJson.data?.url || neoJson.data?.download || neoJson.data?.link;
                if (
                  fullSongUrl &&
                  typeof fullSongUrl === 'string' &&
                  fullSongUrl.startsWith('http') &&
                  !fullSongUrl.includes('mp3-preview') &&
                  !fullSongUrl.includes('mzstatic.com')
                ) {
                  directAudioUrl = fullSongUrl;
                  resolvedOk = true;
                  resolvedViaServer1 = true;
                }
              }
            } catch {}
          }

          if (!resolvedOk || directAudioUrl.includes('spotify.com') || directAudioUrl.includes('spotify.link')) {
            sendProxyError(502, 'Gagal menyelesaikan tautan lagu penuh Spotify dari server sumber.');
            return;
          }
        }

        const fetchAudioBufferFromUrl = async (audioTarget: string): Promise<{ ok: boolean; status: number; buffer?: Buffer; errMsg?: string }> => {
          const ordered = getOrderedFetchConfigs(audioTarget, 'spotify');
          let lastFail: { ok: false; status: number; errMsg: string } = {
            ok: false,
            status: 502,
            errMsg: 'Gagal mengunduh audio Spotify dari server sumber.'
          };
          for (let attempt = 0; attempt < Math.min(ordered.length, 3); attempt++) {
            const cfg = ordered[attempt];
            try {
              const audioRes = await fetch(audioTarget, {
                headers: cfg.headers,
                signal: AbortSignal.timeout(45000)
              });
              if (!audioRes.ok) {
                clearWinningStrategy(audioTarget);
                lastFail = {
                  ok: false,
                  status: audioRes.status || 502,
                  errMsg: 'Gagal mengunduh audio Spotify dari server sumber.'
                };
                try { await audioRes.body?.cancel(); } catch {}
                if (audioRes.status >= 500 || audioRes.status === 429) {
                  await new Promise((r) => setTimeout(r, 300));
                }
                continue;
              }
              const audioCt = (audioRes.headers.get('content-type') || '').toLowerCase();
              if (isNonMediaContentType(audioCt)) {
                clearWinningStrategy(audioTarget);
                try { await audioRes.body?.cancel(); } catch {}
                lastFail = { ok: false, status: 502, errMsg: 'Respon audio Spotify tidak valid dari server sumber.' };
                continue;
              }
              const buf = Buffer.from(await audioRes.arrayBuffer());
              if (buf.length < 10000) {
                lastFail = { ok: false, status: 502, errMsg: 'File audio Spotify terlalu kecil atau korup.' };
                continue;
              }
              const headText = buf.subarray(0, 128).toString('utf8').trim();
              if (/^(?:<!doctype|<html|<head|<script|\{)/i.test(headText)) {
                lastFail = { ok: false, status: 502, errMsg: 'Respon audio Spotify tidak valid (bukan berkas audio).' };
                continue;
              }
              rememberWinningStrategy(audioTarget, cfg.idx);
              return { ok: true, status: 200, buffer: buf };
            } catch (e: any) {
              clearWinningStrategy(audioTarget);
              lastFail = { ok: false, status: 502, errMsg: 'Koneksi ke server audio Spotify terputus.' };
              if (attempt < 2) {
                await new Promise((r) => setTimeout(r, 300));
              }
            }
          }
          return lastFail;
        };

        let fetchedAudio = await fetchAudioBufferFromUrl(directAudioUrl);
        if (!fetchedAudio.ok && (resolvedViaServer1 || (sourceUrl && sourceUrl.includes('spotify')) || targetUrl.includes('spotify'))) {
          try {
            const fallbackSource = (sourceUrl && sourceUrl.includes('spotify')) ? sourceUrl : targetUrl;
            await resolveViaServer2Spotify(fallbackSource);
            fetchedAudio = await fetchAudioBufferFromUrl(directAudioUrl);
          } catch (fallbackErr: any) {
            console.warn('[Spotify Download] Fallback Server 2 after CDN failure:', fallbackErr?.message || fallbackErr);
          }
        }
        if (!fetchedAudio.ok && !resolvedViaServer1) {
          const spSource = (sourceUrl && sourceUrl.includes('spotify')) ? sourceUrl : targetUrl;
          if (spSource.includes('spotify.com') || spSource.includes('spotify.link')) {
            try {
              const neoRes = await fetch(
                `https://api.neoxr.eu/api/spotify?url=${encodeURIComponent(spSource)}&apikey=${encodeURIComponent(neoxrKey)}`,
                { headers: { 'User-Agent': 'Mozilla/5.0' }, signal: AbortSignal.timeout(12000) }
              );
              if (neoRes.ok) {
                const neoJson = await neoRes.json();
                const fullSongUrl = neoJson.data?.url || neoJson.data?.download || neoJson.data?.link;
                if (fullSongUrl && typeof fullSongUrl === 'string' && fullSongUrl.startsWith('http') && isSafePublicUrl(fullSongUrl).safe) {
                  directAudioUrl = fullSongUrl;
                  fetchedAudio = await fetchAudioBufferFromUrl(directAudioUrl);
                }
              }
            } catch {}
          }
        }

        if (!fetchedAudio.ok || !fetchedAudio.buffer) {
          sendProxyError(fetchedAudio.status || 502, fetchedAudio.errMsg || 'Gagal mengunduh audio Spotify dari server sumber.');
          return;
        }

        let rawAudioBuffer: Buffer = fetchedAudio.buffer;

        // Enforce exact requested MP3 bitrate (default 320k CBR) on downloads so filesize & music player bitrate badge match
        const targetSpotifyBitrate = normalizeTargetBitrate(req.query.bitrate, '320k');
        if (!isInline) {
          try {
            rawAudioBuffer = await ensureMp3TargetBitrate(rawAudioBuffer, targetSpotifyBitrate);
          } catch (encErr: any) {
            console.error('[Spotify Download] MP3 bitrate transcode failed:', encErr?.message || encErr);
            sendProxyError(502, `Gagal mengonversi audio Spotify ke ${targetSpotifyBitrate} CBR.`);
            return;
          }
        }

        // Fetch Cover Art buffer if cover URL is provided (with SSRF check)
        const coverUrl = metaCover;
        let coverBuffer: Buffer | null = null;
        let coverMime = 'image/jpeg';
        if (coverUrl && typeof coverUrl === 'string' && coverUrl.startsWith('http')) {
          if (isSafePublicUrl(coverUrl).safe) {
            try {
              const cRes = await fetch(coverUrl, { signal: AbortSignal.timeout(7000) });
              if (cRes.ok) {
                coverBuffer = Buffer.from(await cRes.arrayBuffer());
                coverMime = cRes.headers.get('content-type') || 'image/jpeg';
              }
            } catch (covErr) {
              console.warn('[Spotify Download] Cover image download notice:', covErr);
            }
          }
        }

        // Embed ID3 tags (Title, Artist, Album, Genre, Year, Cover Art)
        const tags: any = {
          title: metaTitle || 'Spotify Track',
          artist: metaArtist || 'Spotify Artist',
          album: metaAlbum || 'Spotify Music',
          genre: (req.query.genre as string) || 'Pop',
          year: (metaYear || new Date().getFullYear().toString()).slice(0, 4),
          comment: {
            language: 'eng',
            text: 'Downloaded with DownloaderZero'
          }
        };

        if (coverBuffer) {
          tags.image = {
            mime: coverMime,
            type: { id: 3, name: 'front cover' },
            description: 'Album Cover Art',
            imageBuffer: coverBuffer
          };
        }

        let finalMp3Buffer: Buffer = rawAudioBuffer;
        try {
          const tagged = NodeID3.write(tags, rawAudioBuffer);
          if (Buffer.isBuffer(tagged) && tagged.length > 0) {
            finalMp3Buffer = tagged;
            console.log(`[Spotify Download] ✅ ${targetSpotifyBitrate} MP3 + ID3 & Cover ready! Size: ${finalMp3Buffer.length} bytes`);
          }
        } catch (id3Err) {
          console.error('[Spotify Download] ID3 tagging failed, streaming raw audio:', id3Err);
        }

        // Store in process cache and schedule 15-second purge
        const processKey = `sp_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
        spotifyProcessCache.set(processKey, { buffer: finalMp3Buffer, timestamp: Date.now() });

        res.setHeader('Content-Type', 'audio/mpeg');
        res.setHeader('Accept-Ranges', 'bytes');
        res.setHeader(
          'Content-Disposition',
          isInline
            ? `inline; filename="${sanitizedFilename}"`
            : `attachment; filename="${sanitizedFilename}"; filename*=UTF-8''${encodeURIComponent(sanitizedFilename)}`
        );
        applySafeCorsHeaders(req, res, 'GET, OPTIONS');
        res.setHeader('Access-Control-Expose-Headers', 'Content-Disposition, Content-Length, Content-Type, Content-Range, Accept-Ranges, X-Process-Id, X-Cache-Lifetime, X-Audio-Bitrate');
        res.setHeader('X-Download-Options', 'noopen');
        res.setHeader('Cache-Control', isInline ? 'private, max-age=300' : 'no-store, no-cache, must-revalidate, private');
        res.setHeader('X-Process-Id', processKey);
        res.setHeader('X-Cache-Lifetime', '15s');
        res.setHeader('X-Audio-Bitrate', isInline ? 'preview' : targetSpotifyBitrate);
        if (!isInline) setDownloadTokenCookie('ok');

        if (rangeHeader) {
          const totalLen = finalMp3Buffer.length;
          const match = /bytes=(\d*)-(\d*)/.exec(rangeHeader);
          if (match) {
            const start = match[1] ? parseInt(match[1], 10) : 0;
            const end = match[2] ? Math.min(parseInt(match[2], 10), totalLen - 1) : totalLen - 1;
            if (!isNaN(start) && !isNaN(end) && start <= end && start < totalLen) {
              const sliced = finalMp3Buffer.subarray(start, end + 1);
              res.status(206);
              res.setHeader('Content-Range', `bytes ${start}-${end}/${totalLen}`);
              res.setHeader('Content-Length', sliced.length);
              res.send(sliced);
            } else {
              res.setHeader('Content-Length', totalLen);
              res.send(finalMp3Buffer);
            }
          } else {
            res.setHeader('Content-Length', totalLen);
            res.send(finalMp3Buffer);
          }
        } else {
          res.setHeader('Content-Length', finalMp3Buffer.length);
          res.send(finalMp3Buffer);
        }

        // Hapus cache proses 15 detik setelah selesai
        setTimeout(() => {
          if (spotifyProcessCache.has(processKey)) {
            spotifyProcessCache.delete(processKey);
            console.log(`[Spotify Process Cache] 🗑️ 15 seconds elapsed: Process cache ${processKey} removed successfully.`);
          }
        }, 15000);

        return;
      }

      // Multi-Platform CDN Fetch Cascade uses shared top-level CDN header helpers (hoisted in startServer)

      const wantsMp3Output =
        sanitizedFilename.toLowerCase().endsWith('.mp3') ||
        String(req.query.ext || '').toLowerCase() === 'mp3' ||
        String(req.query.type || '').toLowerCase() === 'audio';
      const resolvedTargetBitrate = normalizeTargetBitrate(req.query.bitrate, '192k');
      const mp3CacheKey = `${targetUrl}::${resolvedTargetBitrate}::${String(req.query.title || '')}::${String(req.query.artist || '')}`;

      const sendMp3BufferResponse = (mp3Buffer: Buffer) => {
        res.setHeader('Content-Type', 'audio/mpeg');
        res.setHeader('Accept-Ranges', 'bytes');
        res.setHeader(
          'Content-Disposition',
          isInline
            ? `inline; filename="${sanitizedFilename}"`
            : `attachment; filename="${sanitizedFilename}"; filename*=UTF-8''${encodeURIComponent(sanitizedFilename)}`
        );
        applySafeCorsHeaders(req, res, 'GET, OPTIONS');
        res.setHeader('Access-Control-Expose-Headers', 'Content-Disposition, Content-Length, Content-Type, Content-Range, Accept-Ranges, X-Audio-Bitrate');
        res.setHeader('X-Download-Options', 'noopen');
        res.setHeader('Cache-Control', isInline ? 'private, max-age=300' : 'no-store, no-cache, must-revalidate, private');
        res.setHeader('X-Content-Type-Options', 'nosniff');
        res.setHeader('X-Audio-Bitrate', resolvedTargetBitrate);
        if (!isInline) setDownloadTokenCookie('ok');

        if (rangeHeader) {
          const totalLen = mp3Buffer.length;
          const match = /bytes=(\d*)-(\d*)/.exec(rangeHeader);
          if (match) {
            const start = match[1] ? parseInt(match[1], 10) : 0;
            const end = match[2] ? Math.min(parseInt(match[2], 10), totalLen - 1) : totalLen - 1;
            if (!isNaN(start) && !isNaN(end) && start <= end && start < totalLen) {
              const sliced = mp3Buffer.subarray(start, end + 1);
              res.status(206);
              res.setHeader('Content-Range', `bytes ${start}-${end}/${totalLen}`);
              res.setHeader('Content-Length', sliced.length);
              res.send(sliced);
              return;
            }
          }
        }

        res.setHeader('Content-Length', mp3Buffer.length);
        res.send(mp3Buffer);
      };

      if (wantsMp3Output) {
        const cachedMp3 = mp3TranscodeCache.get(mp3CacheKey)?.buffer;
        if (cachedMp3) {
          sendMp3BufferResponse(cachedMp3);
          return;
        }
      }

      // Shared fetchWithHeaderTimeout is hoisted in startServer()

      const rawResParam = String(req.query.res || '').trim();
      const rawOriginalParam = String(req.query.original || '').toLowerCase().trim();
      const isOriginalRequest =
        rawOriginalParam === '1' ||
        rawOriginalParam === 'true' ||
        rawResParam.toLowerCase() === 'original';
      const rawResHint = `${rawResParam} ${sanitizedFilename}`.toLowerCase();
      const explicitTargetShortSide = parseTargetShortSide(rawResParam);
      const isYoutubeNativeStream = (u: string = targetUrl) =>
        platform === 'youtube' ||
        /(yt-dl\.click|mp3youtube\.cc|minecnv\.com|cnvmp3\.com|savetube|googlevideo\.com)/i.test(u);
      const targetShortSide =
        !isOriginalRequest && !wantsMp3Output && !isYoutubeNativeStream(targetUrl) && sanitizedFilename.toLowerCase().endsWith('.mp4')
          ? (explicitTargetShortSide ?? (!rawResParam ? parseTargetShortSide(sanitizedFilename) : null))
          : null;

      const sendMp4BufferResponse = (mp4Buffer: Buffer, resolvedShortSide?: number | null) => {
        res.setHeader('Content-Type', 'video/mp4');
        res.setHeader('Accept-Ranges', 'bytes');
        res.setHeader(
          'Content-Disposition',
          isInline
            ? `inline; filename="${sanitizedFilename}"`
            : `attachment; filename="${sanitizedFilename}"; filename*=UTF-8''${encodeURIComponent(sanitizedFilename)}`
        );
        applySafeCorsHeaders(req, res, 'GET, OPTIONS');
        res.setHeader('Access-Control-Expose-Headers', 'Content-Disposition, Content-Length, Content-Type, Content-Range, Accept-Ranges, X-Resolved-Resolution');
        res.setHeader('X-Download-Options', 'noopen');
        res.setHeader('Cache-Control', isInline ? 'private, max-age=300' : 'no-store, no-cache, must-revalidate, private');
        res.setHeader('X-Content-Type-Options', 'nosniff');
        if (resolvedShortSide) {
          res.setHeader('X-Resolved-Resolution', `${resolvedShortSide}p`);
        }
        if (!isInline) setDownloadTokenCookie('ok');

        if (rangeHeader) {
          const totalLen = mp4Buffer.length;
          const match = /bytes=(\d*)-(\d*)/.exec(rangeHeader);
          if (match) {
            const start = match[1] ? parseInt(match[1], 10) : 0;
            const end = match[2] ? Math.min(parseInt(match[2], 10), totalLen - 1) : totalLen - 1;
            if (!isNaN(start) && !isNaN(end) && start <= end && start < totalLen) {
              const sliced = mp4Buffer.subarray(start, end + 1);
              res.status(206);
              res.setHeader('Content-Range', `bytes ${start}-${end}/${totalLen}`);
              res.setHeader('Content-Length', sliced.length);
              res.send(sliced);
              return;
            }
          }
        }

        res.setHeader('Content-Length', mp4Buffer.length);
        res.send(mp4Buffer);
      };

      const collectReResolvedCandidates = async (failedUrl: string = targetUrl): Promise<Array<{ url: string; dashAudioUrl?: string }>> => {
        if (!sourceUrl || !/^https?:\/\//i.test(sourceUrl)) return [];
        const results: Array<{ url: string; dashAudioUrl?: string }> = [];
        const seenUrls = new Set<string>();

        const pushCandidate = (candidateUrl?: string, candidateDashAudio?: string) => {
          if (!candidateUrl || !/^https?:\/\//i.test(candidateUrl)) return;
          if (!isSafePublicUrl(candidateUrl).safe) return;
          if (candidateUrl === failedUrl && !getTikTokCdnCookieForUrl(candidateUrl)) return;
          if (seenUrls.has(candidateUrl)) return;
          seenUrls.add(candidateUrl);
          const safeDash = candidateDashAudio && /^https?:\/\//i.test(candidateDashAudio) && isSafePublicUrl(candidateDashAudio).safe
            ? candidateDashAudio
            : undefined;
          results.push({ url: candidateUrl, dashAudioUrl: safeDash });
        };

        const wantType: 'audio' | 'photos' | 'video' = wantsMp3Output
          ? 'audio'
          : (sanitizedFilename.match(/\.(jpg|jpeg|png|webp)$/i) ? 'photos' : 'video');

        const pushFormatsFromMedia = (formats?: any[]) => {
          if (!Array.isArray(formats) || formats.length === 0) return;
          const matchingType = formats.filter((f) => f?.type === wantType && typeof f?.url === 'string' && f.url.startsWith('http'));
          const exactRes = rawResParam
            ? matchingType.filter((f) => String(f.resolution || '').toLowerCase() === rawResParam.toLowerCase())
            : [];
          const ordered = [
            ...exactRes,
            ...matchingType.filter((f) => !exactRes.includes(f)),
            ...formats.filter((f) => !matchingType.includes(f) && typeof f?.url === 'string' && f.url.startsWith('http'))
          ];
          for (const f of ordered) {
            pushCandidate(f.url, f.dashAudioUrl);
            if (results.length >= 8) break;
          }
        };

        try {
          console.log(`[proxy-download] Attempting multi-candidate re-resolution for ${platform || 'media'} (${sourceUrl})...`);
          const reKey = typeof req.query.apiKey === 'string' && req.query.apiKey.trim() ? req.query.apiKey.trim() : undefined;
          const reServer = req.query.server === 'server1' || req.query.server === 'server2' || req.query.server === 'auto' ? req.query.server : 'auto';
          const detected = platform || detectPlatform(sourceUrl);

          // Run platform direct Server 2 resolution & Server 1 extract in parallel to minimize recovery latency
          const tasks: Array<Promise<void>> = [];

          if (detected === 'tiktok') {
            const resTag = isOriginalRequest
              ? 'Original'
              : rawResHint.includes('4k') || rawResHint.includes('2160')
                ? '4K'
                : rawResHint.includes('2k') || rawResHint.includes('1440')
                  ? '2K'
                  : rawResHint.includes('720')
                    ? '720p'
                    : rawResHint.includes('480')
                      ? '480p'
                      : rawResHint.includes('360')
                        ? '360p'
                        : '1080p';
            const ttFormatId = wantsMp3Output ? 'tt-audio' : (isOriginalRequest ? 'tt-original' : `tt-${resTag.toLowerCase()}`);
            tasks.push((async () => {
              try {
                const resolvedTt = await resolveTikTokDownload(
                  sourceUrl,
                  ttFormatId,
                  resTag,
                  wantsMp3Output ? 'audio' : 'video',
                  reServer,
                  reKey,
                  { forceRefresh: true, failedUrl }
                );
                pushCandidate(resolvedTt.downloadUrl);
              } catch {}
            })());

            tasks.push((async () => {
              try {
                const ttCandidates = await collectTikTokCandidateUrls(
                  sourceUrl,
                  ttFormatId,
                  resTag,
                  wantsMp3Output ? 'audio' : 'video',
                  failedUrl
                );
                for (const u of ttCandidates) {
                  pushCandidate(u);
                }
              } catch {}
            })());
          }

          if (detected === 'youtube') {
            tasks.push((async () => {
              const ytResHint = rawResParam || (wantsMp3Output ? '320 kbps' : '1080p');
              const ytTypeHint = wantsMp3Output ? 'audio' : 'video';
              let firstResolvedHost = '';
              try {
                const resolvedYt = await resolveYouTubeServer2(
                  sourceUrl,
                  '',
                  ytResHint,
                  ytTypeHint,
                  { forceRefresh: true, excludeCdnHost: getHostKey(failedUrl) }
                );
                firstResolvedHost = getHostKey(resolvedYt.downloadUrl);
                pushCandidate(resolvedYt.downloadUrl);
              } catch {}
              try {
                const retryYt = await resolveYouTubeServer2(
                  sourceUrl,
                  '',
                  ytResHint,
                  ytTypeHint,
                  firstResolvedHost ? { forceRefresh: true, excludeCdnHost: firstResolvedHost } : { forceRefresh: true }
                );
                pushCandidate(retryYt.downloadUrl);
              } catch {}
            })());
          }

          if (detected === 'facebook') {
            tasks.push((async () => {
              try {
                const resolvedFb = await resolveFacebookServer2(
                  sourceUrl,
                  rawResParam || (wantsMp3Output ? '320 kbps' : '720p'),
                  wantsMp3Output ? 'audio' : 'video'
                );
                pushCandidate(resolvedFb.downloadUrl, resolvedFb.dashAudioUrl);
              } catch {}
            })());
          }

          if (detected === 'instagram') {
            tasks.push((async () => {
              try {
                const resolvedIg = await resolveInstagramServer2(
                  sourceUrl,
                  rawResParam || (wantsMp3Output ? '320 kbps' : '1080p'),
                  wantsMp3Output ? 'audio' : 'video'
                );
                pushCandidate(resolvedIg.downloadUrl, resolvedIg.dashAudioUrl);
              } catch {}
            })());
          }

          if (detected === 'pinterest') {
            tasks.push((async () => {
              try {
                const resolvedPin = await resolvePinterestServer2(
                  sourceUrl,
                  rawResParam || (wantsMp3Output ? '320 kbps' : '720p'),
                  wantsMp3Output ? 'audio' : 'video'
                );
                pushCandidate(resolvedPin.downloadUrl, resolvedPin.dashAudioUrl);
              } catch {}
            })());
          }

          if (detected === 'terabox') {
            tasks.push((async () => {
              try {
                const resolvedTb = await resolveTeraboxServer2(sourceUrl, sanitizedFilename);
                pushCandidate(resolvedTb.downloadUrl);
              } catch {}
            })());
          }

          const hasDirectS2Resolver =
            detected === 'tiktok' || detected === 'youtube' || detected === 'facebook' || detected === 'instagram' || detected === 'pinterest' || detected === 'terabox';

          const extractModes: Array<'server1' | 'server2'> =
            reServer === 'server1'
              ? (hasDirectS2Resolver ? ['server1'] : ['server1', 'server2'])
              : hasDirectS2Resolver
                ? (isNeoxrKeyKnownLimited(reKey) ? [] : ['server1'])
                : ['server2', 'server1'];
          for (const mode of extractModes) {
            tasks.push((async () => {
              try {
                const freshMedia = await extractMedia(sourceUrl, reKey, mode, { forceRefresh: true });
                pushFormatsFromMedia(freshMedia?.formats);
              } catch {}
            })());
          }

          await Promise.allSettled(tasks);

          // Flexible sweep across full auto extractor if direct candidate recovery returned 0 new URLs
          if (results.length === 0) {
            try {
              const freshMedia = await extractMedia(sourceUrl, reKey, 'auto', { forceRefresh: true });
              pushFormatsFromMedia(freshMedia?.formats);
            } catch {}
          }
        } catch (reErr) {
          console.warn('[proxy-download] Multi-candidate re-resolution notice:', reErr);
        }

        return results.slice(0, 8);
      };

      // Handle paired DASH Video + Audio MP4 remuxing (fast -c copy for preview, exact target resolution on download)
      const isCmfvVideo = /\.cmfv(\?|$)/i.test(targetUrl);
      if ((audioUrl || isCmfvVideo) && !wantsMp3Output) {
        const muxResSuffix = !isInline && targetShortSide ? `${targetShortSide}p` : 'orig';
        const muxKey = `${targetUrl}::${audioUrl || 'silent'}::${muxResSuffix}`;
        let muxedMp4: Buffer | null = dashMuxCache.get(muxKey)?.buffer || null;

        if (!muxedMp4) {
          let pendingMux = inFlightDashMux.get(muxKey);
          if (!pendingMux) {
            pendingMux = (async () => {
              const fetchFullStreamBuffer = async (streamUrl: string): Promise<Buffer> => {
                const configs = getOrderedFetchConfigs(streamUrl, platform);
                for (let idx = 0; idx < configs.length; idx++) {
                  const cfg = configs[idx];
                  try {
                    const candidate = await fetchWithHeaderTimeout(streamUrl, { ...cfg.headers }, 15000);
                    const ct = (candidate.headers.get('content-type') || '').toLowerCase();
                    if (candidate.ok && candidate.body && !isNonMediaContentType(ct)) {
                      const buf = Buffer.from(await candidate.arrayBuffer());
                      if (buf.length > 200) {
                        const headStr = buf.subarray(0, 128).toString('utf8').trim();
                        if (!/^(?:<!doctype|<html|<head|<script|<\?xml|\{)/i.test(headStr)) {
                          rememberWinningStrategy(streamUrl, cfg.idx);
                          return buf;
                        }
                      }
                    } else {
                      clearWinningStrategy(streamUrl);
                      try { await candidate.body?.cancel(); } catch {}
                      if (candidate.status >= 500 || candidate.status === 429) {
                        await new Promise((r) => setTimeout(r, 250));
                      }
                    }
                  } catch {
                    clearWinningStrategy(streamUrl);
                  }
                }
                throw new Error('Gagal mengunduh stream media sumber untuk penggabungan resolusi.');
              };

              let vidBuf: Buffer | null = null;
              let audBuf: Buffer | null = null;
              let lastMuxFetchErr: any = null;
              try {
                [vidBuf, audBuf] = await Promise.all([
                  fetchFullStreamBuffer(targetUrl),
                  audioUrl ? fetchFullStreamBuffer(audioUrl) : Promise.resolve(null)
                ]);
              } catch (firstMuxErr) {
                lastMuxFetchErr = firstMuxErr;
                const candidates = await collectReResolvedCandidates(targetUrl);
                for (const cand of candidates) {
                  try {
                    targetUrl = cand.url;
                    if (cand.dashAudioUrl) audioUrl = cand.dashAudioUrl;
                    [vidBuf, audBuf] = await Promise.all([
                      fetchFullStreamBuffer(targetUrl),
                      audioUrl ? fetchFullStreamBuffer(audioUrl) : Promise.resolve(null)
                    ]);
                    break;
                  } catch (candErr) {
                    lastMuxFetchErr = candErr;
                    vidBuf = null;
                  }
                }
                if (!vidBuf) throw lastMuxFetchErr;
              }

              let resultBuf = await muxVideoAndAudioToMp4(vidBuf, audBuf);
              const muxCheck = inspectMp4HeaderBytes(resultBuf);
              const needsMuxPostProcess =
                !isInline &&
                (!muxCheck.isWhatsAppSafeCodec || targetShortSide !== null) &&
                resultBuf.length <= MAX_VIDEO_NORMALIZE_BYTES;
              if (needsMuxPostProcess) {
                if (targetShortSide && resultBuf.length > MAX_VIDEO_NORMALIZE_BYTES) {
                  throw Object.assign(new Error('Ukuran video gabungan melebihi batas konversi resolusi server. Silakan pilih opsi "Original".'), { statusCode: 413 });
                }
                resultBuf = await ensureCompatibleMp4(resultBuf, targetShortSide);
              }
              storeBoundedCache(dashMuxCache, muxKey, resultBuf, 180000, 6);
              return resultBuf;
            })().finally(() => {
              inFlightDashMux.delete(muxKey);
            });
            inFlightDashMux.set(muxKey, pendingMux);
          }
          try {
            muxedMp4 = await pendingMux;
          } catch (muxErr: any) {
            const status = typeof muxErr?.statusCode === 'number' ? muxErr.statusCode : 502;
            sendProxyError(status, muxErr?.message || 'Gagal memproses video ke resolusi yang dipilih.');
            return;
          }
        }

        if (isPrepareOnly) {
          res.setHeader('Cache-Control', 'no-store');
          res.json({
            success: true,
            ready: true,
            size: muxedMp4.length,
            resolution: rawResParam || undefined,
            original: true
          });
          return;
        }

        sendMp4BufferResponse(muxedMp4, !isInline ? targetShortSide : null);
        return;
      }

      // If normalized/verified MP4 is already cached (from download or prior request), serve immediately with Range
      const normCacheKey = !isInline ? `${targetUrl}::${targetShortSide || 'orig-wa'}` : '';
      if (normCacheKey && !isPrepareOnly) {
        const cachedNorm = videoNormalizeCache.get(normCacheKey)?.buffer;
        if (cachedNorm) {
          sendMp4BufferResponse(cachedNorm, targetShortSide);
          return;
        }
      }

      // Fast non-destructive Original / multi-res CDN prepare probe (HEAD + lightweight Range: bytes=0-1023 fallback)
      if (isPrepareOnly && !wantsMp3Output) {
        const probeOriginalStream = async (candidateTarget: string): Promise<{ ok: boolean; size?: number }> => {
          const isKnownSlowHost = /tikcdn\.io/i.test(candidateTarget);
          const headTimeoutMs = isKnownSlowHost ? 2500 : 5000;
          const rangeTimeoutMs = isKnownSlowHost ? 3000 : 6000;

          for (const cfg of getOrderedFetchConfigs(candidateTarget, platform)) {
            try {
              const headRes = await fetchWithHeaderTimeout(candidateTarget, { ...cfg.headers }, headTimeoutMs, 'HEAD');
              if (headRes.ok) {
                const ct = (headRes.headers.get('content-type') || '').toLowerCase();
                if (!isNonMediaContentType(ct)) {
                  const cl = Number(headRes.headers.get('content-length') || 0);
                  if (Number.isFinite(cl) && cl > 1024) {
                    rememberWinningStrategy(candidateTarget, cfg.idx);
                    return { ok: true, size: cl };
                  }
                }
              }
            } catch (err: any) {
              const msg = err?.message || String(err);
              if (/ENOTFOUND|EAI_AGAIN|ECONNREFUSED|CERT_|ERR_TLS|TimeoutError|AbortError|timed?\s*out|UND_ERR_CONNECT_TIMEOUT/i.test(msg)) {
                return { ok: false };
              }
            }
          }

          for (const cfg of getOrderedFetchConfigs(candidateTarget, platform)) {
            try {
              const rangeRes = await fetchWithHeaderTimeout(
                candidateTarget,
                { ...cfg.headers, Range: 'bytes=0-1023' },
                rangeTimeoutMs,
                'GET'
              );
              if (rangeRes.ok && rangeRes.body) {
                const ct = (rangeRes.headers.get('content-type') || '').toLowerCase();
                if (isNonMediaContentType(ct)) {
                  clearWinningStrategy(candidateTarget);
                  try { await rangeRes.body.cancel(); } catch {}
                  continue;
                }
                const sampleChunk = Buffer.from(await rangeRes.arrayBuffer());
                const headText = sampleChunk.subarray(0, 512).toString('utf8').trim();
                const looksLikeErr =
                  /^<!doctype\s+html/i.test(headText) ||
                  /^<html[\s>]/i.test(headText) ||
                  /^<\?xml\b/i.test(headText) ||
                  /^<Error>/i.test(headText) ||
                  headText.startsWith('{"docs_url"') ||
                  headText.startsWith('{"error_code"') ||
                  headText.startsWith('{"success":false') ||
                  (headText.startsWith('{') && (headText.includes('"status":false') || headText.includes('"error"')));
                if (looksLikeErr) {
                  clearWinningStrategy(candidateTarget);
                  continue;
                }
                rememberWinningStrategy(candidateTarget, cfg.idx);
                let totalSize = 0;
                const cr = rangeRes.headers.get('content-range') || '';
                const crMatch = cr.match(/bytes\s+\d+-\d+\/(\d+)/i);
                if (crMatch?.[1]) {
                  totalSize = Number(crMatch[1]) || 0;
                } else if (rangeRes.status === 200) {
                  const cl = Number(rangeRes.headers.get('content-length') || 0);
                  totalSize = Number.isFinite(cl) && cl > 1024 ? cl : 0;
                }
                return { ok: true, size: totalSize > 0 ? totalSize : undefined };
              } else {
                clearWinningStrategy(candidateTarget);
                try { await rangeRes.body?.cancel(); } catch {}
              }
            } catch (err: any) {
              clearWinningStrategy(candidateTarget);
              const msg = err?.message || String(err);
              if (/ENOTFOUND|EAI_AGAIN|ECONNREFUSED|CERT_|ERR_TLS|TimeoutError|AbortError|timed?\s*out|UND_ERR_CONNECT_TIMEOUT/i.test(msg)) {
                break;
              }
            }
          }
          return { ok: false };
        };

        let probeResult = await probeOriginalStream(targetUrl);
        if (!probeResult.ok && sourceUrl && /^https?:\/\//i.test(sourceUrl)) {
          const candidates = await collectReResolvedCandidates(targetUrl);
          for (const cand of candidates.slice(0, 4)) {
            targetUrl = cand.url;
            probeResult = await probeOriginalStream(targetUrl);
            if (probeResult.ok) break;
          }
        }

        if (!probeResult.ok) {
          sendProxyError(502, 'Gagal memverifikasi tautan media dari server sumber.');
          return;
        }

        res.setHeader('Cache-Control', 'no-store');
        res.json({
          success: true,
          ready: true,
          size: probeResult.size,
          resolution: rawResParam || undefined,
          original: true
        });
        return;
      }

      const streamAbortController = new AbortController();
      let clientAborted = false;
      let activeReader: ReadableStreamDefaultReader<Uint8Array> | null = null;

      res.on?.('close', () => {
        const finished = Boolean((res as any).writableFinished || (res as any).writableEnded);
        const hasEndFlags =
          typeof (res as any).writableFinished === 'boolean' ||
          typeof (res as any).writableEnded === 'boolean';
        if (!finished && (hasEndFlags || (res as any).destroyed || (req as any).destroyed)) {
          clientAborted = true;
          streamAbortController.abort();
          try {
            void activeReader?.cancel();
          } catch {}
        }
      });

      let response: globalThis.Response | null = null;
      let lastStatus = 0;
      let lastErrMsg = '';

      const tryFetchUpstream = async (candidateTarget: string): Promise<globalThis.Response | null> => {
        const orderedConfigs = getOrderedFetchConfigs(candidateTarget, platform);
        let consecutiveNetworkErrors = 0;

        const attemptSingleFetch = async (
          cfg: { idx: number; headers: Record<string, string> },
          includeRange: boolean,
          timeoutMs: number
        ): Promise<globalThis.Response | null> => {
          const reqHeaders: Record<string, string> = { ...cfg.headers };
          if (includeRange && rangeHeader && !wantsMp3Output && (isInline || !targetShortSide)) {
            reqHeaders['Range'] = rangeHeader;
          }
          const resCandidate = await fetchWithHeaderTimeout(
            candidateTarget,
            reqHeaders,
            timeoutMs,
            'GET',
            streamAbortController.signal
          );
          const candidateCt = (resCandidate.headers.get('content-type') || '').toLowerCase();
          const clHeader = resCandidate.headers.get('content-length');
          const isZeroLength = clHeader !== null && clHeader.trim() === '0';

          if (resCandidate.ok && resCandidate.body && !isNonMediaContentType(candidateCt) && !isZeroLength) {
            rememberWinningStrategy(candidateTarget, cfg.idx);
            return resCandidate;
          }

          clearWinningStrategy(candidateTarget);
          lastStatus = !resCandidate.ok
            ? resCandidate.status
            : (isNonMediaContentType(candidateCt) || isZeroLength ? 502 : resCandidate.status);
          lastErrMsg = `HTTP ${resCandidate.status} (${candidateCt || 'unknown'})`;
          try { await resCandidate.body?.cancel(); } catch {}
          return null;
        };

        const isKnownSlowHost = /tikcdn\.io/i.test(candidateTarget);
        const hasSourceFallback = Boolean(sourceUrl && /^https?:\/\//i.test(sourceUrl));
        const maxConfigsToTry = hasSourceFallback ? Math.min(3, orderedConfigs.length) : orderedConfigs.length;

        for (let attemptIdx = 0; attemptIdx < maxConfigsToTry; attemptIdx++) {
          const cfg = orderedConfigs[attemptIdx];
          if (clientAborted) return null;
          try {
            const timeoutMs = isKnownSlowHost ? 4000 : (attemptIdx === 0 ? 10000 : 6000);
            const okRes = await attemptSingleFetch(cfg, true, timeoutMs);
            consecutiveNetworkErrors = 0;
            if (okRes) return okRes;

            // If upstream rejected a ranged request (416/403/500), try once cleanly without Range when not doing mid-file seek
            if (
              rangeHeader &&
              (!isInline || rangeHeader === 'bytes=0-') &&
              (lastStatus === 416 || lastStatus === 403 || lastStatus >= 500)
            ) {
              const noRangeRes = await attemptSingleFetch(cfg, false, timeoutMs);
              if (noRangeRes) return noRangeRes;
            }

            if ((lastStatus === 429 || lastStatus >= 500) && attemptIdx < maxConfigsToTry - 1) {
              await new Promise((r) => setTimeout(r, 350));
            }
          } catch (e: any) {
            if (clientAborted) return null;
            clearWinningStrategy(candidateTarget);
            consecutiveNetworkErrors += 1;
            lastErrMsg = e?.message || String(e);
            console.warn('[proxy-download] Candidate fetch notice:', lastErrMsg);
            const isDnsOrConnectDead = /ENOTFOUND|EAI_AGAIN|ECONNREFUSED|CERT_|ERR_TLS/i.test(lastErrMsg);
            if (isDnsOrConnectDead || consecutiveNetworkErrors >= 2) {
              break;
            }
            if (attemptIdx < maxConfigsToTry - 1) {
              await new Promise((r) => setTimeout(r, 300));
            }
          }
        }
        return null;
      };

      const isInvalidMediaPayload = (chunk: Uint8Array, ctHeader: string): boolean => {
        if (isNonMediaContentType(ctHeader)) return true;
        const sampleText = Buffer.from(chunk.subarray(0, 512))
          .toString('utf-8')
          .replace(/^\uFEFF/, '')
          .trim();
        const isHtmlOrXmlDoc =
          /^<!doctype\s+html/i.test(sampleText) ||
          /^<html[\s>]/i.test(sampleText) ||
          /^<head[\s>]/i.test(sampleText) ||
          /^<script[\s>]/i.test(sampleText) ||
          /^<\?xml\b/i.test(sampleText) ||
          /^<Error>/i.test(sampleText) ||
          /^<!--/.test(sampleText) ||
          sampleText.includes('<title>Error') ||
          sampleText.includes('Just a moment...') ||
          sampleText.includes('Attention Required! | Cloudflare');
        const isJsonError =
          sampleText.startsWith('{"docs_url"') ||
          sampleText.startsWith('{"error_code"') ||
          sampleText.startsWith('{"success":false') ||
          (sampleText.startsWith('{') &&
            (sampleText.includes('"status":false') ||
              sampleText.includes('"error"') ||
              sampleText.includes('"message"')));
        return isHtmlOrXmlDoc || isJsonError;
      };

      const attemptedUrls = new Set<string>();
      const recordAttempted = (u: string) => attemptedUrls.add(u);
      recordAttempted(targetUrl);
      response = await tryFetchUpstream(targetUrl);

      let cachedCandidates: Array<{ url: string; dashAudioUrl?: string }> | null = null;
      const getNextCandidates = async (failed: string) => {
        if (!cachedCandidates) {
          cachedCandidates = await collectReResolvedCandidates(failed);
        }
        return cachedCandidates.filter((c) => !attemptedUrls.has(c.url) || Boolean(getTikTokCdnCookieForUrl(c.url)));
      };

      // If CDN link expired or returned 403/404/410/timeout/HTML/JSON, try all fresh re-resolved candidates
      if ((!response || !response.ok) && !clientAborted && sourceUrl && /^https?:\/\//i.test(sourceUrl)) {
        const candidates = await getNextCandidates(targetUrl);
        for (const cand of candidates) {
          if (clientAborted) break;
          recordAttempted(cand.url);
          targetUrl = cand.url;
          response = await tryFetchUpstream(targetUrl);
          if (response && response.ok && response.body) break;
        }
      }

      if (clientAborted) {
        return;
      }

      const formatSafeUpstreamReason = (status: number, errMsg: string): string => {
        if (status === 429) return ' (server sumber membatasi permintaan, HTTP 429)';
        if (status === 403) return ' (akses ditolak server sumber, HTTP 403)';
        if (status === 404 || status === 410) return ` (tautan sumber kedaluwarsa, HTTP ${status})`;
        if (/TimeoutError|AbortError|timed?\s*out|UND_ERR_HEADERS_TIMEOUT|UND_ERR_CONNECT_TIMEOUT/i.test(errMsg)) {
          return ' (waktu tunggu server sumber habis)';
        }
        if (/ENOTFOUND|EAI_AGAIN/i.test(errMsg)) return ' (domain server sumber tidak ditemukan)';
        if (/ECONNREFUSED|ECONNRESET|fetch failed|ERR_TLS|CERT_/i.test(errMsg)) return ' (koneksi ke server sumber terputus)';
        if (status >= 400) return ` (HTTP ${status})`;
        return ' (koneksi sumber gagal)';
      };

      if (!response || !response.ok || !response.body) {
        console.warn(`[proxy-download] Upstream exhausted for host=${getHostKey(targetUrl)} status=${lastStatus} err=${lastErrMsg}`);
        sendProxyError(
          lastStatus || 502,
          `Gagal mengunduh berkas dari tautan sumber.${formatSafeUpstreamReason(lastStatus, lastErrMsg)}`
        );
        return;
      }

      let reader = response.body.getReader();
      activeReader = reader;
      let { done: initialDone, value: firstChunk } = await reader.read();

      if (clientAborted) {
        try { await reader.cancel(); } catch {}
        return;
      }

      const needsFirstChunkRecovery =
        initialDone ||
        !firstChunk ||
        firstChunk.length === 0 ||
        isInvalidMediaPayload(firstChunk, response.headers.get('content-type') || '');

      // If upstream returned empty body or disguised HTML/JSON/XML error text, recover across re-resolved candidates
      if (needsFirstChunkRecovery) {
        try { await reader.cancel(); } catch {}
        let recovered = false;
        if (!clientAborted && sourceUrl && /^https?:\/\//i.test(sourceUrl)) {
          const candidates = await getNextCandidates(targetUrl);
          for (const cand of candidates) {
            if (clientAborted) break;
            recordAttempted(cand.url);
            targetUrl = cand.url;
            const retryRes = await tryFetchUpstream(targetUrl);
            if (retryRes && retryRes.ok && retryRes.body) {
              const retryReader = retryRes.body.getReader();
              activeReader = retryReader;
              try {
                const retryFirst = await retryReader.read();
                if (
                  !retryFirst.done &&
                  retryFirst.value &&
                  retryFirst.value.length > 0 &&
                  !isInvalidMediaPayload(retryFirst.value, retryRes.headers.get('content-type') || '')
                ) {
                  response = retryRes;
                  reader = retryReader;
                  firstChunk = retryFirst.value;
                  recovered = true;
                  break;
                } else {
                  try { await retryReader.cancel(); } catch {}
                }
              } catch {
                try { await retryReader.cancel(); } catch {}
              }
            }
          }
        }
        if (!recovered || !firstChunk) {
          console.warn('[proxy-download] Upstream served empty or invalid HTML/JSON/XML payload instead of binary media.');
          sendProxyError(502, 'Gagal mengunduh berkas dari tautan sumber. (respons bukan berkas media)');
          return;
        }
      }

      if (!firstChunk) {
        sendProxyError(502, 'Gagal mengunduh berkas dari tautan sumber. (berkas kosong)');
        return;
      }

      const rawContentType = response.headers.get('content-type') || '';

      // Anti-malware MIME & binary signature inspection before relaying any bytes to the client
      if (isDangerousContentType(rawContentType)) {
        try { await reader.cancel(); } catch {}
        sendProxyError(403, 'Berkas diblokir: tipe konten eksekutabel atau skrip berbahaya tidak diizinkan.');
        return;
      }
      const sigCheck = detectMalwareSignature(firstChunk, sanitizedFilename);
      if (sigCheck.blocked) {
        try { await reader.cancel(); } catch {}
        sendProxyError(403, sigCheck.reason || 'Berkas diblokir oleh sistem perlindungan keamanan.');
        return;
      }

      // Handle HLS (.m3u8) playlists (e.g. native keyless TeraBox video streams) by fetching TS segments & remuxing to seekable MP4/MP3
      const firstChunkText = Buffer.from(firstChunk.subarray(0, 64)).toString('utf8').replace(/^\uFEFF/, '').trim();
      const isHlsPlaylist =
        firstChunkText.startsWith('#EXTM3U') ||
        rawContentType.toLowerCase().includes('mpegurl');

      if (isHlsPlaylist) {
        const hlsCacheKey = `hls::${targetUrl}::${wantsMp3Output ? `mp3-${resolvedTargetBitrate}` : 'mp4'}`;
        if (!wantsMp3Output) {
          const cachedHlsMp4 = dashMuxCache.get(hlsCacheKey)?.buffer;
          if (cachedHlsMp4) {
            try { await reader.cancel(); } catch {}
            sendMp4BufferResponse(cachedHlsMp4, null);
            return;
          }
        } else {
          const cachedHlsMp3 = mp3TranscodeCache.get(hlsCacheKey)?.buffer;
          if (cachedHlsMp3) {
            try { await reader.cancel(); } catch {}
            sendMp3BufferResponse(cachedHlsMp3);
            return;
          }
        }

        const playlistChunks: Buffer[] = [Buffer.from(firstChunk)];
        let playlistBytes = firstChunk.length;
        while (playlistBytes < 2 * 1024 * 1024) {
          const { done, value } = await reader.read();
          if (done || clientAborted) break;
          if (value && value.length > 0) {
            playlistChunks.push(Buffer.from(value));
            playlistBytes += value.length;
          }
        }
        if (clientAborted) {
          try { await reader.cancel(); } catch {}
          return;
        }

        let m3u8Text = Buffer.concat(playlistChunks).toString('utf8');
        let playlistBaseUrl = response.url || targetUrl;
        const m3u8FetchHeaders: Record<string, string> = {
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
          ...(getPlatformRefererForUrl(playlistBaseUrl, platform)
            ? { Referer: getPlatformRefererForUrl(playlistBaseUrl, platform) }
            : {})
        };

        const extractMediaSegmentUrls = (manifest: string, base: string): string[] => {
          const out: string[] = [];
          for (const rawLine of manifest.split(/\r?\n/)) {
            const line = rawLine.trim();
            if (!line || line.startsWith('#')) continue;
            try {
              const abs = new URL(line, base).toString();
              if (/^https?:\/\//i.test(abs) && isSafePublicUrl(abs).safe) {
                out.push(abs);
              }
            } catch {}
          }
          return out;
        };

        // If Master Playlist (#EXT-X-STREAM-INF), resolve first variant playlist once
        if (m3u8Text.includes('#EXT-X-STREAM-INF')) {
          const variantUrls = extractMediaSegmentUrls(m3u8Text, playlistBaseUrl);
          if (variantUrls.length > 0) {
            try {
              const varRes = await fetchWithHeaderTimeout(variantUrls[0], m3u8FetchHeaders, 9000);
              if (varRes.ok) {
                const varTxt = await varRes.text();
                if (varTxt.includes('#EXTM3U')) {
                  m3u8Text = varTxt;
                  playlistBaseUrl = varRes.url || variantUrls[0];
                }
              }
            } catch {}
          }
        }

        const segUrls = extractMediaSegmentUrls(m3u8Text, playlistBaseUrl);
        if (segUrls.length === 0) {
          sendProxyError(502, 'Gagal memproses daftar segmen stream HLS.');
          return;
        }

        const segBuffers: Buffer[] = new Array(segUrls.length);
        let totalHlsBytes = 0;
        let nextSegIdx = 0;
        const concurrency = Math.min(4, segUrls.length);
        let segFetchFailed = false;

        await Promise.all(
          Array.from({ length: concurrency }, async () => {
            while (true) {
              if (clientAborted || segFetchFailed) break;
              const idx = nextSegIdx++;
              if (idx >= segUrls.length) break;
              const segRes = await fetchWithHeaderTimeout(segUrls[idx], m3u8FetchHeaders, 20000);
              if (!segRes.ok) {
                segFetchFailed = true;
                throw new Error(`Segment ${idx} HTTP ${segRes.status}`);
              }
              const sBuf = Buffer.from(await segRes.arrayBuffer());
              totalHlsBytes += sBuf.length;
              if (totalHlsBytes > MAX_VIDEO_NORMALIZE_BYTES) {
                segFetchFailed = true;
                throw Object.assign(new Error('Ukuran stream video melebihi batas server.'), { statusCode: 413 });
              }
              segBuffers[idx] = sBuf;
            }
          })
        ).catch((segErr: any) => {
          segFetchFailed = true;
          console.warn('[proxy-download] HLS segment fetch error:', segErr?.message || segErr);
        });

        if (clientAborted) return;
        if (segFetchFailed || segBuffers.some((b) => !b || b.length === 0)) {
          sendProxyError(502, 'Gagal mengunduh segmen video dari tautan sumber.');
          return;
        }

        const rawTsBuffer = Buffer.concat(segBuffers);

        // Remux MPEG-TS -> universal seekable MP4
        const remuxTsToMp4 = async (tsBuf: Buffer): Promise<Buffer> => {
          const uid = `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
          const tmpIn = path.join(os.tmpdir(), `dz_hls_in_${uid}.ts`);
          const tmpOut = path.join(os.tmpdir(), `dz_hls_out_${uid}.mp4`);
          const bins = getFfmpegCandidates();
          try {
            fs.writeFileSync(tmpIn, tsBuf);
            const runMux = (bin: string, reencode: boolean) =>
              new Promise<Buffer>((resolve, reject) => {
                const args = reencode
                  ? ['-y', '-i', tmpIn, '-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '22', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', '128k', '-movflags', '+faststart', '-f', 'mp4', tmpOut]
                  : ['-y', '-i', tmpIn, '-c', 'copy', '-bsf:a', 'aac_adtstoasc', '-movflags', '+faststart', '-f', 'mp4', tmpOut];
                const ff = spawn(bin, args, { stdio: ['ignore', 'ignore', 'pipe'] });
                let errTxt = '';
                ff.stderr.on('data', (c: Buffer) => { if (errTxt.length < 1000) errTxt += c.toString('utf8'); });
                ff.on('error', reject);
                ff.on('close', (code) => {
                  if (code === 0 && fs.existsSync(tmpOut)) {
                    const out = fs.readFileSync(tmpOut);
                    if (out.length > 0) { resolve(out); return; }
                  }
                  reject(new Error(`ffmpeg hls exit ${code}: ${errTxt.slice(-240)}`));
                });
              });

            let lastMuxErr: any = null;
            for (const bin of bins) {
              try {
                return await runMux(bin, false);
              } catch (copyErr: any) {
                if (copyErr?.code === 'ENOENT' || copyErr?.code === 'EACCES') { lastMuxErr = copyErr; continue; }
                try {
                  return await runMux(bin, true);
                } catch (reErr) {
                  lastMuxErr = reErr;
                }
              }
            }
            throw lastMuxErr || new Error('Gagal menggabungkan stream HLS ke MP4.');
          } finally {
            try { if (fs.existsSync(tmpIn)) fs.unlinkSync(tmpIn); } catch {}
            try { if (fs.existsSync(tmpOut)) fs.unlinkSync(tmpOut); } catch {}
          }
        };

        if (wantsMp3Output) {
          try {
            let hlsMp3: Buffer;
            try {
              hlsMp3 = await ensureMp3TargetBitrate(rawTsBuffer, resolvedTargetBitrate);
            } catch {
              const tmpMp4 = await remuxTsToMp4(rawTsBuffer);
              hlsMp3 = await ensureMp3TargetBitrate(tmpMp4, resolvedTargetBitrate);
            }
            const metaTitle = typeof req.query.title === 'string' ? req.query.title.trim() : '';
            const metaArtist = typeof req.query.artist === 'string' ? req.query.artist.trim() : '';
            if (metaTitle || metaArtist) {
              try {
                const tagged = NodeID3.write(
                  {
                    title: metaTitle || 'Audio DownloaderZero',
                    artist: metaArtist || (platform ? platform.toUpperCase() : 'DownloaderZero')
                  },
                  hlsMp3
                );
                if (tagged && tagged.length > 0) hlsMp3 = tagged;
              } catch {}
            }
            storeBoundedCache(mp3TranscodeCache, hlsCacheKey, hlsMp3, 90000, 6);
            sendMp3BufferResponse(hlsMp3);
            return;
          } catch (hlsMp3Err: any) {
            sendProxyError(422, hlsMp3Err?.message || 'Gagal mengekstrak audio MP3 dari stream HLS.');
            return;
          }
        }

        try {
          const hlsMp4 = await remuxTsToMp4(rawTsBuffer);
          storeBoundedCache(dashMuxCache, hlsCacheKey, hlsMp4, 180000, 6);
          sendMp4BufferResponse(hlsMp4, null);
          return;
        } catch (hlsErr: any) {
          console.warn('[proxy-download] HLS remux error:', hlsErr?.message || hlsErr);
          sendProxyError(502, hlsErr?.message || 'Gagal mengonversi stream video ke MP4.');
          return;
        }
      }

      // Transcode to genuine MP3 CBR at requested bitrate whenever downloading .mp3 OR upstream is not yet MP3
      const isUpstreamMp3 =
        rawContentType.includes('audio/mpeg') || rawContentType.includes('audio/mp3');
      const needsMp3Transcode =
        wantsMp3Output && (!isUpstreamMp3 || !isInline);

      if (needsMp3Transcode) {
        let mp3Buffer: Buffer | null = mp3TranscodeCache.get(mp3CacheKey)?.buffer || null;

        if (!mp3Buffer) {
          // Read remaining upstream bytes cleanly into buffer
          const chunks: Buffer[] = [Buffer.from(firstChunk)];
          while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            if (value) chunks.push(Buffer.from(value));
          }
          const inputBuffer = Buffer.concat(chunks);

          try {
            mp3Buffer = await ensureMp3TargetBitrate(inputBuffer, resolvedTargetBitrate);

            // Embed ID3 title/artist metadata if provided
            const metaTitle = typeof req.query.title === 'string' ? req.query.title.trim() : '';
            const metaArtist = typeof req.query.artist === 'string' ? req.query.artist.trim() : '';
            if (metaTitle || metaArtist) {
              try {
                const tagged = NodeID3.write(
                  {
                    title: metaTitle || 'Audio DownloaderZero',
                    artist: metaArtist || (platform ? platform.toUpperCase() : 'DownloaderZero')
                  },
                  mp3Buffer
                );
                if (tagged && tagged.length > 0) {
                  mp3Buffer = tagged;
                }
              } catch {}
            }

            mp3TranscodeCache.set(mp3CacheKey, { buffer: mp3Buffer, timestamp: Date.now() });
            setTimeout(() => {
              mp3TranscodeCache.delete(mp3CacheKey);
            }, 90000);
          } catch (ffErr: any) {
            console.warn('[proxy-download] MP3 transcode notice:', ffErr?.message || ffErr);
            sendProxyError(422, 'Media ini tidak memiliki trek audio yang dapat dikonversi ke MP3.');
            return;
          }
        } else {
          try {
            void reader.cancel();
          } catch {}
        }

        sendMp3BufferResponse(mp3Buffer);
        return;
      }

      const isNonVideoExtension = /\.(jpg|jpeg|png|webp|webm|zip|gif|mp3|m4a)$/i.test(sanitizedFilename);
      const isMp4DownloadTarget =
        !wantsMp3Output &&
        !isNonVideoExtension &&
        !isInline &&
        !rawContentType.startsWith('image/') &&
        (sanitizedFilename.toLowerCase().endsWith('.mp4') || rawContentType.includes('video/mp4'));

      const isVercelRuntime = process.env.VERCEL === '1' || Boolean(process.env.VERCEL_ENV);

      const inspectStreamMp4Codec = async (
        streamUrl: string,
        streamRes: globalThis.Response,
        streamReader: ReadableStreamDefaultReader<Uint8Array>,
        initialChunk: Uint8Array
      ): Promise<{
        headChunks: Uint8Array[];
        isUnsafeCodec: boolean;
        needsAudioRepair: boolean;
      }> => {
        const headChunks: Uint8Array[] = [initialChunk];
        let headBytes = initialChunk.byteLength;
        let combined = Buffer.from(initialChunk);
        let info = inspectMp4HeaderBytes(combined);

        // If `moov` started in the first chunk but didn't finish yet, buffer just enough (<= 256KB) to read `stsd`
        while (info.isMp4 && info.hasMoovHeader && !info.hasMoovComplete && headBytes < 256 * 1024 && !clientAborted) {
          const nextRead = await streamReader.read();
          if (nextRead.done || !nextRead.value || nextRead.value.byteLength === 0) break;
          headChunks.push(nextRead.value);
          headBytes += nextRead.value.byteLength;
          combined = Buffer.concat(headChunks);
          info = inspectMp4HeaderBytes(combined);
          if (info.videoCodec !== 'none' && info.videoCodec !== 'unknown') break;
        }

        let vCodec = info.videoCodec;
        let aCodec = info.audioCodec;
        let fragmented = info.isFragmented;

        // If `mdat` appeared before `moov`, probe trailing 128KB via single Range request (< 150ms) to check real codec
        const clHdr = streamRes.headers.get('content-length');
        const ceHdr = streamRes.headers.get('content-encoding');
        const totalLen = clHdr && !ceHdr && !isNaN(Number(clHdr)) ? Number(clHdr) : 0;
        if (info.isMp4 && info.hasMdat && !info.hasMoovHeader && totalLen > headBytes + 16384 && !clientAborted) {
          try {
            const tailStart = Math.max(0, totalLen - 131072);
            const cfg = getOrderedFetchConfigs(streamUrl, platform)[0];
            const tailRes = await fetchWithHeaderTimeout(
              streamUrl,
              { ...(cfg?.headers || {}), Range: `bytes=${tailStart}-${totalLen - 1}` },
              2200,
              'GET',
              streamAbortController.signal
            );
            if (tailRes.ok) {
              const tailBuf = new Uint8Array(await tailRes.arrayBuffer());
              const tailInfo = inspectTailMoovBytes(tailBuf);
              if (tailInfo.foundMoov) {
                fragmented = fragmented || tailInfo.isFragmented;
                if (tailInfo.videoCodec !== 'none' && tailInfo.videoCodec !== 'unknown') vCodec = tailInfo.videoCodec;
                if (tailInfo.audioCodec !== 'none') aCodec = tailInfo.audioCodec;
              }
            } else {
              try { await tailRes.body?.cancel(); } catch {}
            }
          } catch {}
        }

        const isUnsafeCodec =
          vCodec === 'hevc' ||
          vCodec === 'av1' ||
          vCodec === 'vp9' ||
          (fragmented && !isYoutubeNativeStream(streamUrl));
        const needsAudioRepair = aCodec === 'other';
        return { headChunks, isUnsafeCodec, needsAudioRepair };
      };

      let headChunksToWrite: Uint8Array[] = [firstChunk];
      let unsafeCodecDetected = false;
      let nonAacAudioDetected = false;

      if (isMp4DownloadTarget && !rangeHeader) {
        const primaryCheck = await inspectStreamMp4Codec(targetUrl, response, reader, firstChunk);
        headChunksToWrite = primaryCheck.headChunks;
        unsafeCodecDetected = primaryCheck.isUnsafeCodec;
        nonAacAudioDetected = primaryCheck.needsAudioRepair;

        // If source MP4 uses ByteVC1/HEVC/AV1 or fragmented layout, swap immediately to a clean H.264 candidate
        if (unsafeCodecDetected && !clientAborted && sourceUrl && /^https?:\/\//i.test(sourceUrl)) {
          const candidates = await getNextCandidates(targetUrl);
          for (const cand of candidates.slice(0, 4)) {
            if (clientAborted) break;
            recordAttempted(cand.url);
            const candRes = await tryFetchUpstream(cand.url);
            if (!candRes || !candRes.ok || !candRes.body) continue;
            const candReader = candRes.body.getReader();
            try {
              const candFirst = await candReader.read();
              if (
                candFirst.done ||
                !candFirst.value ||
                candFirst.value.byteLength === 0 ||
                isInvalidMediaPayload(candFirst.value, candRes.headers.get('content-type') || '')
              ) {
                try { await candReader.cancel(); } catch {}
                continue;
              }
              const candCheck = await inspectStreamMp4Codec(cand.url, candRes, candReader, candFirst.value);
              if (!candCheck.isUnsafeCodec) {
                try { await reader.cancel(); } catch {}
                targetUrl = cand.url;
                response = candRes;
                reader = candReader;
                activeReader = candReader;
                headChunksToWrite = candCheck.headChunks;
                unsafeCodecDetected = false;
                nonAacAudioDetected = candCheck.needsAudioRepair;
                break;
              }
              try { await candReader.cancel(); } catch {}
            } catch {
              try { await candReader.cancel(); } catch {}
            }
          }
        }
      }

      const activeContentType = response.headers.get('content-type') || rawContentType;
      const rawUpstreamLen = response.headers.get('content-length');
      const contentEncoding = response.headers.get('content-encoding');
      const upstreamLenNum = rawUpstreamLen && !contentEncoding && !isNaN(Number(rawUpstreamLen)) ? Number(rawUpstreamLen) : 0;

      // Never block/re-encode clean Original or H.264 MP4s: stream straight through for <1s TTFB.
      // Only normalize when an explicit target resolution was requested OR an unsafe codec/non-AAC stream has no clean candidate.
      const vercelTinyTranscodeLimit = 3.5 * 1024 * 1024;
      const canNormalizeMp4 =
        isMp4DownloadTarget &&
        (isVercelRuntime
          ? (unsafeCodecDetected || nonAacAudioDetected) && upstreamLenNum > 0 && upstreamLenNum <= vercelTinyTranscodeLimit
          : (unsafeCodecDetected || nonAacAudioDetected || (targetShortSide !== null && (!upstreamLenNum || upstreamLenNum <= MAX_VIDEO_NORMALIZE_BYTES))));

      if (canNormalizeMp4) {
        if (upstreamLenNum > MAX_VIDEO_NORMALIZE_BYTES) {
          try { await reader.cancel(); } catch {}
          sendProxyError(413, 'Ukuran video sumber melebihi batas konversi resolusi server. Silakan pilih opsi "Original" untuk unduhan langsung.');
          return;
        }

        const effNormKey = `${targetUrl}::${targetShortSide || 'orig-wa'}`;
        let normalizedBuffer: Buffer | null = videoNormalizeCache.get(effNormKey)?.buffer || null;

        if (!normalizedBuffer) {
          let totalReadBytes = 0;
          const chunks: Buffer[] = [];
          for (const hc of headChunksToWrite) {
            const b = Buffer.from(hc);
            chunks.push(b);
            totalReadBytes += b.length;
          }
          let exceededLimit = totalReadBytes > MAX_VIDEO_NORMALIZE_BYTES;

          while (!exceededLimit) {
            const { done, value } = await reader.read();
            if (done || clientAborted) break;
            if (value && value.length > 0) {
              totalReadBytes += value.length;
              chunks.push(Buffer.from(value));
              if (totalReadBytes > MAX_VIDEO_NORMALIZE_BYTES) {
                exceededLimit = true;
                break;
              }
            }
          }

          if (clientAborted) {
            try { await reader.cancel(); } catch {}
            return;
          }

          if (exceededLimit) {
            try { await reader.cancel(); } catch {}
            sendProxyError(413, 'Ukuran video sumber melebihi batas konversi resolusi server. Silakan pilih opsi "Original" untuk unduhan langsung.');
            return;
          }

          const rawVideoBuffer = Buffer.concat(chunks);
          let pendingNorm = inFlightVideoNormalize.get(effNormKey);
          if (!pendingNorm) {
            pendingNorm = (async () => {
              const processed = await ensureCompatibleMp4(rawVideoBuffer, targetShortSide);
              storeBoundedCache(videoNormalizeCache, effNormKey, processed, 180000, 6);
              return processed;
            })().finally(() => {
              inFlightVideoNormalize.delete(effNormKey);
            });
            inFlightVideoNormalize.set(effNormKey, pendingNorm);
          }
          try {
            normalizedBuffer = await pendingNorm;
          } catch (normErr: any) {
            console.warn('[proxy-download] MP4 compatibility normalization error:', normErr?.message || normErr);
            sendProxyError(502, normErr?.message || `Gagal memproses video ke resolusi ${targetShortSide || 'Original'}. Silakan coba kembali.`);
            return;
          }
          sendMp4BufferResponse(normalizedBuffer, targetShortSide);
          return;
        } else {
          try { void reader.cancel(); } catch {}
          sendMp4BufferResponse(normalizedBuffer, targetShortSide);
          return;
        }
      }

      // Determine proper MIME type instead of generic octet-stream (prefer upstream image/* when filename had default .mp4)
      let mimeType = 'application/octet-stream';
      const hasExplicitImageType = req.query.type === 'photos' || activeContentType.startsWith('image/');
      if (activeContentType.startsWith('image/') && !/\.(jpg|jpeg|png|webp|gif)$/i.test(sanitizedFilename)) {
        mimeType = activeContentType.split(';')[0].trim();
      } else if (sanitizedFilename.endsWith('.jpg') || sanitizedFilename.endsWith('.jpeg')) mimeType = 'image/jpeg';
      else if (sanitizedFilename.endsWith('.png')) mimeType = 'image/png';
      else if (sanitizedFilename.endsWith('.webp')) mimeType = 'image/webp';
      else if (sanitizedFilename.endsWith('.mp3')) mimeType = 'audio/mpeg';
      else if (sanitizedFilename.endsWith('.zip')) mimeType = 'application/zip';
      else if (sanitizedFilename.endsWith('.webm') && !hasExplicitImageType) mimeType = 'video/webm';
      else if (sanitizedFilename.endsWith('.mp4') && !hasExplicitImageType) mimeType = 'video/mp4';
      else if (activeContentType && !activeContentType.includes('text/')) mimeType = activeContentType.split(';')[0].trim();

      // Support Range byte-skipping if upstream ignored Range (returned 200) on a non-zero seek request
      let skipBytesRemaining = 0;
      let limitOutputBytes: number | null = null;
      const requestedRangeMatch = rangeHeader ? /bytes=(\d*)-(\d*)/.exec(rangeHeader) : null;

      if (response.status === 206) {
        res.status(206);
        const contentRange = response.headers.get('content-range');
        if (contentRange) {
          res.setHeader('Content-Range', contentRange);
        }
        if (upstreamLenNum > 0) {
          res.setHeader('Content-Length', String(upstreamLenNum));
        }
      } else if (requestedRangeMatch && upstreamLenNum > 0) {
        const reqStart = requestedRangeMatch[1] ? parseInt(requestedRangeMatch[1], 10) : 0;
        const reqEnd = requestedRangeMatch[2] ? Math.min(parseInt(requestedRangeMatch[2], 10), upstreamLenNum - 1) : upstreamLenNum - 1;
        if (!isNaN(reqStart) && !isNaN(reqEnd) && reqStart <= reqEnd && reqStart < upstreamLenNum) {
          skipBytesRemaining = reqStart;
          limitOutputBytes = reqEnd - reqStart + 1;
          res.status(206);
          res.setHeader('Content-Range', `bytes ${reqStart}-${reqEnd}/${upstreamLenNum}`);
          res.setHeader('Content-Length', String(limitOutputBytes));
        } else {
          res.setHeader('Content-Length', String(upstreamLenNum));
        }
      } else if (upstreamLenNum > 0) {
        res.setHeader('Content-Length', String(upstreamLenNum));
      }

      res.setHeader('Content-Type', mimeType);
      res.setHeader('Accept-Ranges', 'bytes');
      res.setHeader(
        'Content-Disposition',
        isInline
          ? `inline; filename="${sanitizedFilename}"`
          : `attachment; filename="${sanitizedFilename}"; filename*=UTF-8''${encodeURIComponent(sanitizedFilename)}`
      );
      applySafeCorsHeaders(req, res, 'GET, OPTIONS');
      res.setHeader('Access-Control-Expose-Headers', 'Content-Disposition, Content-Length, Content-Type, Content-Range, Accept-Ranges');
      res.setHeader('Cache-Control', isInline ? 'private, max-age=300, no-transform' : 'no-store, no-cache, must-revalidate, private, no-transform');
      res.setHeader('X-Accel-Buffering', 'no');
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('X-Download-Options', 'noopen');
      if (!isInline) setDownloadTokenCookie('ok');
      res.flushHeaders?.();

      const waitForDrain = () =>
        new Promise<void>((resolve) => {
          if (clientAborted || res.destroyed || res.writableEnded) {
            resolve();
            return;
          }
          const cleanup = () => {
            res.off('drain', onDone);
            res.off('close', onDone);
          };
          const onDone = () => {
            cleanup();
            resolve();
          };
          res.once('drain', onDone);
          res.once('close', onDone);
        });

      const writeStreamSlice = async (chunk: Uint8Array): Promise<boolean> => {
        if (clientAborted || res.destroyed || res.writableEnded) return false;
        let slice = chunk;
        if (skipBytesRemaining > 0) {
          if (slice.byteLength <= skipBytesRemaining) {
            skipBytesRemaining -= slice.byteLength;
            return true;
          }
          slice = slice.subarray(skipBytesRemaining);
          skipBytesRemaining = 0;
        }
        if (limitOutputBytes !== null) {
          if (limitOutputBytes <= 0) return false;
          if (slice.byteLength > limitOutputBytes) {
            slice = slice.subarray(0, limitOutputBytes);
          }
          limitOutputBytes -= slice.byteLength;
        }
        if (slice.byteLength > 0) {
          const ok = res.write(slice);
          if (!ok) {
            await waitForDrain();
          }
        }
        return limitOutputBytes === null || limitOutputBytes > 0;
      };

      let keepReading = true;
      for (const hc of headChunksToWrite) {
        if (!(await writeStreamSlice(hc))) {
          keepReading = false;
          break;
        }
      }
      if (keepReading && !clientAborted) {
        while (true) {
          const { done, value } = await reader.read();
          if (done || clientAborted || res.destroyed || res.writableEnded) break;
          if (value && !(await writeStreamSlice(value))) {
            try { await reader.cancel(); } catch {}
            break;
          }
        }
      } else {
        try { await reader.cancel(); } catch {}
      }

      if (!res.writableEnded && !res.destroyed) {
        res.end();
      }
    } catch (err: any) {
      if (err?.name === 'AbortError') return;
      console.error('Proxy download stream error:', err);
      if (!res.headersSent) {
        const msg = `Download gagal: ${err.message}`;
        const rawTok = typeof req.query?.dlToken === 'string' ? req.query.dlToken.trim() : '';
        if (/^[a-zA-Z0-9_-]{8,48}$/.test(rawTok) && req.query?.inline !== '1' && req.query?.inline !== 'true') {
          const proto = String(req.headers?.['x-forwarded-proto'] || '').split(',')[0].trim().toLowerCase();
          const isSec = proto === 'https' || Boolean((req.socket as any)?.encrypted);
          const attrs = isSec ? 'Path=/; Max-Age=120; SameSite=None; Secure; Partitioned' : 'Path=/; Max-Age=120; SameSite=Lax';
          const safeVal = encodeURIComponent(`err:${msg}`.replace(/[\r\n;]+/g, ' ').slice(0, 120));
          res.setHeader('Set-Cookie', `dz_dl_${rawTok}=${safeVal}; ${attrs}`);
          res.status(500);
          res.setHeader('Content-Type', 'text/plain; charset=utf-8');
          res.setHeader('Content-Disposition', 'inline');
          res.send(msg);
          return;
        }
        res.status(500).json({ success: false, error: msg });
      }
    }
  });

  const staticVideoCacheOptions = {
    setHeaders: (res: Response, filePath: string) => {
      if (filePath.endsWith('.mp4')) {
        // Cache banner videos in browser disk cache for 30 days (2592000s)
        res.setHeader('Cache-Control', 'public, max-age=2592000, immutable');
      } else if (filePath.endsWith('.html') || filePath.endsWith('version.json')) {
        res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
      }
    }
  };

  // Serve public static assets (videos, images, icons)
  app.use(express.static(path.resolve(__dirname, 'public'), staticVideoCacheOptions));

  // 5. Mount Vite in dev, or serve dist in production
  if (!isProduction) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      configFile: path.resolve(__dirname, 'vite.config.ts'),
      server: {
        middlewareMode: true,
        hmr: false,
        ws: false
      },
      appType: 'spa'
    });
    app.use(vite.middlewares);
  } else {
    app.use(express.static(path.resolve(__dirname, 'dist'), staticVideoCacheOptions));
    app.get('*', (_req: Request, res: Response) => {
      res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
      res.sendFile(path.resolve(__dirname, 'dist', 'index.html'));
    });
  }

  let server: any;
  let retryCount = 0;

  function listen() {
    server = app.listen(PORT, HOST, () => {
      console.log(`[DownloaderZero] Server running at http://${HOST}:${PORT}`);
    });

    server.on('clientError', (err: any, socket: any) => {
      if (err?.code === 'ECONNRESET' || !socket.writable) {
        return;
      }
      try {
        socket.end('HTTP/1.1 400 Bad Request\r\n\r\n');
      } catch {}
    });

    server.on('error', (err: any) => {
      if (err?.code === 'EADDRINUSE') {
        if (retryCount < 10) {
          retryCount++;
          console.warn(`[DownloaderZero] Port ${PORT} already in use, retrying in 500ms (attempt ${retryCount}/10)...`);
          setTimeout(() => {
            try {
              server?.close();
            } catch {}
            listen();
          }, 500);
        } else {
          console.error(`[DownloaderZero] Port ${PORT} still in use after 10 attempts.`);
        }
      } else {
        console.error('[DownloaderZero] Server notice:', err?.message || err);
      }
    });
  }

  listen();
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
});

