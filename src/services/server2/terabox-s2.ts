/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import type { MediaFormat, MediaMetadata, TeraboxFile } from '../../types/index.ts';
import { isSafePublicUrl } from '../security.ts';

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

function formatBytes(bytes?: number): string {
  if (!bytes || isNaN(bytes) || bytes <= 0) return '';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let val = bytes;
  let idx = 0;
  while (val >= 1024 && idx < units.length - 1) {
    val /= 1024;
    idx++;
  }
  return `${val.toFixed(1)} ${units[idx]}`;
}

export function detectTeraboxFileType(filename: string): 'video' | 'audio' | 'photos' | 'file' {
  const ext = (filename.split('.').pop() || '').toLowerCase();
  if (['mp4', 'mkv', 'mov', 'webm', 'avi', 'm4v', '3gp', 'flv', 'ts'].includes(ext)) return 'video';
  if (['mp3', 'm4a', 'wav', 'aac', 'ogg', 'flac', 'opus'].includes(ext)) return 'audio';
  if (['jpg', 'jpeg', 'png', 'webp', 'gif', 'bmp', 'heic'].includes(ext)) return 'photos';
  return 'file';
}

const DEFAULT_TERABOX_HOSTS = [
  'https://www.1024terabox.com',
  'https://www.terabox.app',
  'https://www.terabox.com'
];

const DESKTOP_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.0.0 Safari/537.36';

const SHARE_LIST_PAGE_SIZE = 100;
const MAX_SHARE_FOLDERS = 60;
const MAX_SHARE_DEPTH = 6;
const MAX_SHARE_FILES = 250;
const BFS_CONCURRENCY = 10;
const BFS_TIME_BUDGET_MS = 4500;
const DOWNLOAD_FID_BATCH_SIZE = 20;

interface ShortUrlInfoResult {
  host: string;
  surl: string;
  cookieHeader: string;
  jsToken: string;
  uk: string;
  shareid: string;
  sign: string;
  timestamp: string;
  randsk: string;
  shareTitle: string;
  folderCount: number;
  files: any[];
}

const teraboxS2Cache = new Map<string, { data: MediaMetadata; expiresAt: number }>();
const inFlightTeraboxS2 = new Map<string, Promise<MediaMetadata>>();
const TERABOX_S2_CACHE_TTL_MS = 90_000;

function getConfiguredTeraboxCookie(): string {
  if (typeof process === 'undefined' || !process.env) return '';
  const fullCookie = (process.env.TERABOX_COOKIE || '').trim();
  if (fullCookie) return fullCookie;
  const ndus = (process.env.TERABOX_NDUS || '').trim();
  if (ndus) return ndus.includes('=') ? ndus : `ndus=${ndus}`;
  return '';
}

function getPreferredTeraboxHosts(rawUrl: string): string[] {
  const ordered: string[] = [];
  // Prefer 1024terabox.com / terabox.app first since they respond fastest with jsToken + shorturlinfo
  try {
    const parsed = new URL(rawUrl);
    const hostname = parsed.hostname.toLowerCase();
    if (
      /(?:1024terabox\.com|terabox\.app|1024tera\.com|freeterabox\.com)$/i.test(hostname)
    ) {
      const normalized = hostname.startsWith('www.') ? hostname : `www.${hostname}`;
      ordered.push(`https://${normalized}`);
    }
  } catch {}
  for (const h of DEFAULT_TERABOX_HOSTS) {
    if (!ordered.includes(h)) ordered.push(h);
  }
  return ordered;
}

function getFolderPathFromItemPath(itemPath: unknown, parentFolderPath = ''): string {
  if (typeof itemPath === 'string' && itemPath.trim()) {
    const normalized = itemPath.replace(/\\/g, '/').replace(/^\/+/, '');
    const slashIdx = normalized.lastIndexOf('/');
    if (slashIdx > 0) {
      return normalized.slice(0, slashIdx);
    }
  }
  return parentFolderPath;
}

function isDirectoryItem(item: any): boolean {
  return item?.isdir === 1 || item?.isdir === '1' || item?.isdir === true;
}

function getItemUniqueKey(item: any): string {
  if (item?.fs_id !== undefined && item?.fs_id !== null && String(item.fs_id).trim() !== '') {
    return `id:${String(item.fs_id)}`;
  }
  if (item?.path) {
    return `path:${String(item.path)}`;
  }
  return `name:${String(item?.server_filename || item?.filename || '')}:${String(item?.size || '')}`;
}

function mergeCookies(existing: string, setCookieHeaders: string[]): string {
  const jar = new Map<string, string>();
  const ingest = (raw: string) => {
    const pair = raw.split(';')[0]?.trim();
    if (!pair) return;
    const eq = pair.indexOf('=');
    if (eq <= 0) return;
    const k = pair.slice(0, eq).trim();
    const v = pair.slice(eq + 1).trim();
    if (k && v) jar.set(k, v);
  };
  if (existing) {
    existing.split(';').forEach(ingest);
  }
  setCookieHeaders.forEach(ingest);
  return Array.from(jar.entries())
    .map(([k, v]) => `${k}=${v}`)
    .join('; ');
}

function extractResponseCookies(res: Response): string[] {
  if (typeof res.headers.getSetCookie === 'function') {
    return res.headers.getSetCookie();
  }
  const single = res.headers.get('set-cookie');
  return single ? [single] : [];
}

async function resolveTeraboxRedirect(rawUrl: string): Promise<string> {
  const trimmed = rawUrl.trim();
  if (!isSafePublicUrl(trimmed).safe) {
    throw new Error('Tautan TeraBox tidak valid atau diblokir oleh sistem keamanan.');
  }

  // Skip redirect probe if URL already has a clear surl or /s/ code (saves 500-2000ms)
  if (/(?:surl=|shorturl=|\/s\/)[a-zA-Z0-9_-]{8,}/i.test(trimmed)) {
    return trimmed;
  }

  try {
    const res = await fetch(trimmed, {
      method: 'GET',
      redirect: 'follow',
      headers: {
        'User-Agent': DESKTOP_UA,
        'Accept': 'text/html,application/xhtml+xml'
      },
      signal: AbortSignal.timeout(4500)
    });
    try {
      await res.body?.cancel();
    } catch {}
    if (res.url && res.url.startsWith('http') && isSafePublicUrl(res.url).safe) {
      return res.url;
    }
  } catch {}
  return trimmed;
}

export function extractTeraboxSurl(url: string): {
  fullSurl: string;
  strippedSurl: string;
  canonicalShareUrl: string;
  altShareUrl: string;
} {
  let fullSurl = '';
  try {
    const parsed = new URL(url);
    const qpSurl = parsed.searchParams.get('surl') || parsed.searchParams.get('shorturl');
    if (qpSurl) {
      fullSurl = qpSurl.trim();
    }
  } catch {}

  if (!fullSurl) {
    const surlMatch = url.match(/(?:surl=|shorturl=|\/s\/|\/sharing\/link\?surl=)([a-zA-Z0-9_-]+)/i);
    fullSurl = surlMatch ? surlMatch[1] : '';
  }

  const strippedSurl = fullSurl.replace(/^1(?=[A-Za-z0-9_-]{8,})/, '');
  const canonicalShareUrl = strippedSurl ? `https://terabox.com/s/1${strippedSurl}` : url;
  const altShareUrl = strippedSurl ? `https://www.1024terabox.com/sharing/link?surl=${strippedSurl}` : '';
  return { fullSurl, strippedSurl, canonicalShareUrl, altShareUrl };
}

function isTeraboxDomainUrl(candidateUrl: string): boolean {
  try {
    const hostname = new URL(candidateUrl).hostname.toLowerCase();
    return /(?:terabox|1024tera|4funbox|nephobox|freeterabox|mirrobox|tibibox|momerybox)/i.test(hostname);
  } catch {
    return false;
  }
}

export async function probeTeraboxDirectUrl(
  candidateUrl: string,
  cookieHeader = '',
  referer?: string
): Promise<{ ok: boolean; errorCode?: number; errorMsg?: string }> {
  if (!candidateUrl || typeof candidateUrl !== 'string' || !/^https?:\/\//i.test(candidateUrl)) {
    return { ok: false, errorMsg: 'invalid_url' };
  }
  if (!isSafePublicUrl(candidateUrl).safe) {
    return { ok: false, errorMsg: 'blocked_url' };
  }
  const isTeraHost = isTeraboxDomainUrl(candidateUrl);
  const envCookie = isTeraHost ? getConfiguredTeraboxCookie() : '';
  const effectiveCookie = isTeraHost
    ? mergeCookies(cookieHeader, envCookie ? envCookie.split(';').map((c) => c.trim()) : [])
    : '';
  const effectiveReferer = referer || (isTeraHost ? 'https://www.1024terabox.com/' : '');

  const buildHeaders = (withRange: boolean): Record<string, string> => ({
    'User-Agent': DESKTOP_UA,
    ...(effectiveReferer ? { Referer: effectiveReferer } : {}),
    ...(effectiveCookie ? { Cookie: effectiveCookie } : {}),
    ...(withRange ? { Range: 'bytes=0-15' } : {})
  });

  try {
    let probeRes = await fetch(candidateUrl, {
      headers: buildHeaders(true),
      signal: AbortSignal.timeout(3500)
    });

    // Some proxy/CDN hosts reject Range probes (405/416/501) even when direct download works.
    if (probeRes.status === 405 || probeRes.status === 416 || probeRes.status === 501) {
      try {
        await probeRes.body?.cancel();
      } catch {}
      probeRes = await fetch(candidateUrl, {
        method: 'HEAD',
        headers: buildHeaders(false),
        signal: AbortSignal.timeout(3500)
      });
    }

    if (probeRes.ok) {
      const ct = (probeRes.headers.get('content-type') || '').toLowerCase();
      if (ct.includes('text/html') || ct.includes('application/json')) {
        try {
          await probeRes.body?.cancel();
        } catch {}
        return { ok: false, errorMsg: `non_binary_${ct}` };
      }
      if (ct.includes('text/plain')) {
        const snippet = (await probeRes.text().catch(() => '')).trimStart();
        if (snippet.startsWith('{') || snippet.startsWith('<')) {
          return { ok: false, errorMsg: `non_binary_${ct}` };
        }
        return { ok: true };
      }
      try {
        await probeRes.body?.cancel();
      } catch {}
      return { ok: true };
    }

    const errText = await probeRes.text().catch(() => '');
    try {
      const parsed = JSON.parse(errText);
      return {
        ok: false,
        errorCode: typeof parsed?.error_code === 'number' ? parsed.error_code : probeRes.status,
        errorMsg: String(parsed?.error_msg || '')
      };
    } catch {
      return { ok: false, errorCode: probeRes.status, errorMsg: errText.slice(0, 120) };
    }
  } catch (e: any) {
    return { ok: false, errorMsg: e?.message || 'probe_timeout' };
  }
}

export async function verifyTeraboxDirectUrl(candidateUrl: string): Promise<boolean> {
  return (await probeTeraboxDirectUrl(candidateUrl)).ok;
}

function extractCookiesAndToken(pageRes: Response, html: string, prevCookie = ''): { cookieHeader: string; jsToken: string } {
  const cookieHeader = mergeCookies(prevCookie, extractResponseCookies(pageRes));

  let decodedEval = html;
  const evalM = html.match(/decodeURIComponent\(`([^`]+)`\)/);
  if (evalM?.[1]) {
    try {
      decodedEval = decodeURIComponent(evalM[1]);
    } catch {}
  }

  const jsToken =
    decodedEval.match(/fn\("([A-F0-9]{32,})"\)/i)?.[1] ||
    html.match(/fn\(%22([A-F0-9]{32,})%22\)/i)?.[1] ||
    html.match(/fn\('([A-F0-9]{32,})'\)/i)?.[1] ||
    html.match(/"jsToken"\s*:\s*"([A-F0-9]{32,})"/i)?.[1] ||
    html.match(/jsToken\s*=\s*["']([A-F0-9]{32,})["']/i)?.[1] ||
    '';

  return { cookieHeader, jsToken };
}

async function fetchShareListPage(
  host: string,
  shorturl: string,
  dir: string,
  page: number,
  cookieHeader: string,
  jsToken: string,
  rootFlag: 0 | 1
): Promise<{ list: any[]; hasMore: boolean; title?: string; errno: number; uk?: string; shareid?: string }> {
  const params = new URLSearchParams({
    app_id: '250528',
    web: '1',
    channel: 'dubox',
    clienttype: '0',
    shorturl,
    root: String(rootFlag),
    page: String(page),
    num: String(SHARE_LIST_PAGE_SIZE),
    by: 'name',
    order: 'asc'
  });
  if (dir && rootFlag === 0) {
    params.set('dir', dir);
  }
  if (jsToken) {
    params.set('jsToken', jsToken);
  }

  const res = await fetch(`${host}/share/list?${params.toString()}`, {
    headers: {
      'User-Agent': DESKTOP_UA,
      'Accept': 'application/json, text/plain, */*',
      ...(cookieHeader ? { Cookie: cookieHeader } : {}),
      'Referer': `${host}/sharing/link?surl=${encodeURIComponent(shorturl)}`
    },
    signal: AbortSignal.timeout(4500)
  });

  if (!res.ok) {
    return { list: [], hasMore: false, errno: res.status };
  }

  const json = await res.json();
  const errno = typeof json?.errno === 'number' ? json.errno : -1;
  const list = errno === 0 && Array.isArray(json?.list) ? json.list : [];
  const hasMore = json?.has_more === 1 || json?.has_more === true || list.length >= SHARE_LIST_PAGE_SIZE;
  return {
    list,
    hasMore,
    title: typeof json?.title === 'string' ? json.title : undefined,
    errno,
    uk: json?.uk ? String(json.uk) : undefined,
    shareid: json?.share_id ? String(json.share_id) : json?.shareid ? String(json.shareid) : undefined
  };
}

/**
 * Parallel BFS traversal of TeraBox share folders & paginated file lists with strict time budget.
 */
async function collectAllShareFilesRecursive(
  host: string,
  surl: string,
  cookieHeader: string,
  jsToken: string,
  initialRootList: any[],
  rootHasMore = false
): Promise<{ files: any[]; folderCount: number }> {
  const startedAt = Date.now();
  const files: any[] = [];
  const seenFiles = new Set<string>();
  const visitedDirs = new Set<string>();
  const dirQueue: Array<{ path: string; depth: number; folderLabel: string }> = [];

  const pushEntry = (item: any, currentFolderLabel: string, currentDepth: number) => {
    if (!item || typeof item !== 'object') return;
    if (isDirectoryItem(item)) {
      const dirPath = typeof item.path === 'string' ? item.path.trim() : '';
      if (
        dirPath &&
        !visitedDirs.has(dirPath) &&
        currentDepth < MAX_SHARE_DEPTH &&
        visitedDirs.size + dirQueue.length < MAX_SHARE_FOLDERS
      ) {
        const dirName = String(item.server_filename || item.filename || dirPath.split('/').filter(Boolean).pop() || '');
        const nextLabel = currentFolderLabel ? `${currentFolderLabel}/${dirName}` : dirName;
        dirQueue.push({ path: dirPath, depth: currentDepth + 1, folderLabel: nextLabel });
      }
      return;
    }

    if (files.length >= MAX_SHARE_FILES) return;
    const key = getItemUniqueKey(item);
    if (seenFiles.has(key)) return;
    seenFiles.add(key);

    const folderPath = getFolderPathFromItemPath(item.path, currentFolderLabel);
    files.push({
      ...item,
      _folderPath: folderPath || undefined
    });
  };

  for (const item of initialRootList) {
    pushEntry(item, '', 0);
  }

  // Paginate root if there are more than 100 direct entries
  if (rootHasMore && files.length < MAX_SHARE_FILES && Date.now() - startedAt < BFS_TIME_BUDGET_MS) {
    for (let page = 2; page <= 4 && files.length < MAX_SHARE_FILES; page++) {
      if (Date.now() - startedAt >= BFS_TIME_BUDGET_MS) break;
      try {
        const pageData = await fetchShareListPage(host, surl, '', page, cookieHeader, jsToken, 1);
        if (pageData.errno !== 0 || pageData.list.length === 0) break;
        for (const item of pageData.list) {
          pushEntry(item, '', 0);
        }
        if (!pageData.hasMore) break;
      } catch {
        break;
      }
    }
  }

  // Parallel BFS waves across nested folders (10 folders concurrently per wave)
  while (
    dirQueue.length > 0 &&
    files.length < MAX_SHARE_FILES &&
    visitedDirs.size < MAX_SHARE_FOLDERS &&
    Date.now() - startedAt < BFS_TIME_BUDGET_MS
  ) {
    const wave = dirQueue.splice(0, BFS_CONCURRENCY).filter((d) => {
      if (visitedDirs.has(d.path)) return false;
      visitedDirs.add(d.path);
      return true;
    });
    if (wave.length === 0) break;

    const waveResults = await Promise.all(
      wave.map(async (current) => {
        const collected: any[] = [];
        for (let page = 1; page <= 3; page++) {
          if (Date.now() - startedAt >= BFS_TIME_BUDGET_MS) break;
          try {
            const sub = await fetchShareListPage(host, surl, current.path, page, cookieHeader, jsToken, 0);
            if (sub.errno !== 0 || sub.list.length === 0) break;
            collected.push(...sub.list);
            if (!sub.hasMore) break;
          } catch {
            break;
          }
        }
        return { current, collected };
      })
    );

    for (const { current, collected } of waveResults) {
      for (const item of collected) {
        pushEntry(item, current.folderLabel, current.depth);
      }
    }
  }

  return { files, folderCount: visitedDirs.size };
}

/**
 * Fast keyless TeraBox share metadata fetcher:
 * 1) Fetches session cookies + jsToken from `/sharing/link?surl=...` (~600ms)
 * 2) Queries `/api/shorturlinfo?shorturl=1${strippedSurl}&jsToken=...` (~130ms) for uk/shareid/sign/timestamp/randsk
 * 3) Expands nested folders & paginated lists in parallel BFS (~1–2.5s even for dozens of folders!)
 */
export async function fetchTeraboxShortUrlMeta(
  fullSurl: string,
  strippedSurl: string,
  sourceUrl = ''
): Promise<ShortUrlInfoResult | null> {
  if (!fullSurl && !strippedSurl) return null;
  const baseSurl = strippedSurl || fullSurl.replace(/^1(?=[A-Za-z0-9_-]{8,})/, '');
  const infoSurl = baseSurl ? `1${baseSurl}` : fullSurl;
  const hosts = getPreferredTeraboxHosts(sourceUrl);
  const envCookie = getConfiguredTeraboxCookie();

  for (const host of hosts) {
    let cookieHeader = envCookie;
    let jsToken = '';

    try {
      const pageRes = await fetch(`${host}/sharing/link?surl=${encodeURIComponent(baseSurl)}`, {
        redirect: 'follow',
        headers: {
          'User-Agent': DESKTOP_UA,
          'Accept': 'text/html,application/xhtml+xml',
          'Accept-Language': 'en-US,en;q=0.9',
          ...(cookieHeader ? { Cookie: cookieHeader } : {})
        },
        signal: AbortSignal.timeout(4500)
      });
      if (pageRes.ok) {
        const html = await pageRes.text();
        const extracted = extractCookiesAndToken(pageRes, html, cookieHeader);
        cookieHeader = extracted.cookieHeader;
        jsToken = extracted.jsToken;
      }
    } catch {}

    try {
      const infoParams = new URLSearchParams({
        app_id: '250528',
        web: '1',
        channel: 'dubox',
        clienttype: '0',
        shorturl: infoSurl,
        root: '1'
      });
      if (jsToken) {
        infoParams.set('jsToken', jsToken);
      }

      const infoRes = await fetch(`${host}/api/shorturlinfo?${infoParams.toString()}`, {
        headers: {
          'User-Agent': DESKTOP_UA,
          'Accept': 'application/json, text/plain, */*',
          ...(cookieHeader ? { Cookie: cookieHeader } : {}),
          'Referer': `${host}/sharing/link?surl=${encodeURIComponent(baseSurl)}`
        },
        signal: AbortSignal.timeout(4500)
      });

      let rootList: any[] = [];
      let rootHasMore = false;
      let uk = '';
      let shareid = '';
      let sign = '';
      let timestamp = '';
      let randsk = '';
      let shareTitle = '';

      if (infoRes.ok) {
        const infoJson = await infoRes.json();
        if (infoJson?.errno === 0 && Array.isArray(infoJson.list) && infoJson.list.length > 0) {
          rootList = infoJson.list;
          rootHasMore =
            infoJson.has_more === 1 || infoJson.has_more === true || infoJson.list.length >= SHARE_LIST_PAGE_SIZE;
          uk = String(infoJson.uk || '');
          shareid = String(infoJson.shareid || '');
          sign = String(infoJson.sign || '');
          timestamp = String(infoJson.timestamp || '');
          randsk = String(infoJson.randsk || '');
          shareTitle = String(infoJson.title || '');
          if (randsk) {
            cookieHeader = mergeCookies(cookieHeader, [`randsk=${encodeURIComponent(randsk)}`]);
          }
        }
      }

      // Fast fallback to /share/list?root=1 using unprefixed surl if shorturlinfo returned empty/error
      if (rootList.length === 0) {
        const listRoot = await fetchShareListPage(host, baseSurl, '', 1, cookieHeader, jsToken, 1);
        if (listRoot.errno === 0 && listRoot.list.length > 0) {
          rootList = listRoot.list;
          rootHasMore = listRoot.hasMore;
          shareTitle = listRoot.title || '';
          uk = uk || listRoot.uk || '';
          shareid = shareid || listRoot.shareid || '';
        }
      }

      if (rootList.length === 0) continue;

      const { files: allFiles, folderCount } = await collectAllShareFilesRecursive(
        host,
        baseSurl,
        cookieHeader,
        jsToken,
        rootList,
        rootHasMore
      );

      if (allFiles.length > 0) {
        return {
          host,
          surl: baseSurl,
          cookieHeader,
          jsToken,
          uk,
          shareid,
          sign,
          timestamp,
          randsk,
          shareTitle,
          folderCount,
          files: allFiles
        };
      }
    } catch {}
  }

  return null;
}

/**
 * Tier 1: Native TeraBox `/api/sharedownload` (uses `primaryid`, `uk`, `sign`, `timestamp`, `extra.sekey` from `randsk`).
 * Batched in groups of 20 and executed rapidly with strict CDN probe check.
 */
async function tryNativeTeraboxCloud(
  meta: ShortUrlInfoResult | null
): Promise<{ items: any[]; authRequiredError?: boolean }> {
  if (!meta || meta.files.length === 0) return { items: [] };

  const { host, surl, cookieHeader, jsToken, uk, shareid, sign, timestamp, randsk, files } = meta;
  const referer = `${host}/sharing/link?surl=${encodeURIComponent(surl)}`;
  const resolvedByKey = new Map<string, any>();

  // 1A. Direct `dlink` already present on file entries
  const directCandidates = files.filter(
    (item) => item?.dlink && typeof item.dlink === 'string' && item.dlink.startsWith('http')
  );
  if (directCandidates.length > 0) {
    const probe = await probeTeraboxDirectUrl(directCandidates[0].dlink, cookieHeader, referer);
    if (probe.ok) {
      for (const item of directCandidates) {
        resolvedByKey.set(getItemUniqueKey(item), item);
      }
      if (resolvedByKey.size >= files.length) {
        return { items: Array.from(resolvedByKey.values()) };
      }
    }
  }

  // 1B. Native `/api/sharedownload` endpoint with `sekey` derived from `randsk`
  let authRequiredError = false;
  if (uk && shareid && sign && timestamp) {
    let sekey = '';
    if (randsk) {
      try {
        sekey = decodeURIComponent(randsk);
      } catch {
        sekey = randsk;
      }
    }

    const pendingFiles = files.filter((f) => !resolvedByKey.has(getItemUniqueKey(f)));
    const fids = pendingFiles
      .map((f) => Number(f.fs_id))
      .filter((n) => Number.isFinite(n) && n > 0);

    const chunks: number[][] = [];
    for (let i = 0; i < fids.length; i += DOWNLOAD_FID_BATCH_SIZE) {
      chunks.push(fids.slice(i, i + DOWNLOAD_FID_BATCH_SIZE));
    }

    // Fetch first batch and probe it BEFORE issuing remaining batches (fast-fail!)
    if (chunks.length > 0) {
      const fetchBatch = async (fidChunk: number[]) => {
        const dlUrl =
          `${host}/api/sharedownload?app_id=250528&web=1&channel=dubox&clienttype=0` +
          `&sign=${encodeURIComponent(sign)}` +
          `&timestamp=${encodeURIComponent(timestamp)}` +
          (jsToken ? `&jsToken=${encodeURIComponent(jsToken)}` : '');
        const body = new URLSearchParams({
          encrypt: '0',
          product: 'share',
          uk,
          primaryid: shareid,
          fid_list: JSON.stringify(fidChunk),
          ...(sekey ? { extra: JSON.stringify({ sekey }) } : {})
        });
        const dlRes = await fetch(dlUrl, {
          method: 'POST',
          headers: {
            'User-Agent': DESKTOP_UA,
            ...(cookieHeader ? { Cookie: cookieHeader } : {}),
            'Referer': referer,
            'Content-Type': 'application/x-www-form-urlencoded'
          },
          body: body.toString(),
          signal: AbortSignal.timeout(5000)
        });
        if (!dlRes.ok) return [];
        const dlJson = await dlRes.json();
        const list = Array.isArray(dlJson?.list) ? dlJson.list : [];
        if (dlJson?.errno !== 0 || list.length === 0) return [];
        return list
          .map((entry: any) => {
            const dlink = entry?.dlink || entry?.url;
            if (typeof dlink !== 'string' || !dlink.startsWith('http')) return null;
            const orig = files.find((f) => String(f.fs_id) === String(entry.fs_id)) || {};
            return {
              ...orig,
              ...entry,
              dlink,
              _folderPath: orig._folderPath,
              bytes: orig.size ? Number(orig.size) : entry.size ? Number(entry.size) : undefined
            };
          })
          .filter(Boolean);
      };

      try {
        const firstBatch = await fetchBatch(chunks[0]);
        if (firstBatch.length > 0) {
          const probe = await probeTeraboxDirectUrl(firstBatch[0].dlink, cookieHeader, referer);
          if (probe.ok) {
            for (const bi of firstBatch) {
              resolvedByKey.set(getItemUniqueKey(bi), bi);
            }
            // Fetch remaining batches concurrently (up to 4 at once)
            const restChunks = chunks.slice(1);
            for (let i = 0; i < restChunks.length; i += 4) {
              const batchResults = await Promise.all(
                restChunks.slice(i, i + 4).map((c) => fetchBatch(c).catch(() => []))
              );
              for (const br of batchResults) {
                for (const bi of br) {
                  resolvedByKey.set(getItemUniqueKey(bi), bi);
                }
              }
            }
          } else if (probe.errorCode === 31045 || probe.errorCode === 403 || /user not exists/i.test(probe.errorMsg || '')) {
            authRequiredError = true;
          }
        }
      } catch {}
    }
  }

  return { items: Array.from(resolvedByKey.values()), authRequiredError };
}

function flattenMirrorItems(entries: any[], parentFolder = ''): any[] {
  const out: any[] = [];
  for (const entry of entries) {
    if (!entry || typeof entry !== 'object') continue;
    const nested = entry.children || entry.files || entry.list;
    const isFolder = entry.is_dir === 1 || entry.isdir === 1 || entry.isdir === '1' || entry.type === 'folder';
    if (
      Array.isArray(nested) &&
      nested.length > 0 &&
      (isFolder || !(entry['🔽 Direct Download Link'] || entry.direct_link || entry.dlink || entry.download_link || entry.url))
    ) {
      const folderName = String(entry['📂 Title'] || entry.title || entry.server_filename || entry.name || '').trim();
      const nextFolder = folderName ? (parentFolder ? `${parentFolder}/${folderName}` : folderName) : parentFolder;
      out.push(...flattenMirrorItems(nested, nextFolder));
      continue;
    }

    const direct =
      entry?.['🔽 Direct Download Link'] ||
      entry?.direct_link ||
      entry?.dlink ||
      entry?.download_link ||
      entry?.url;
    if (typeof direct !== 'string' || !direct.startsWith('http')) continue;

    const thumbObj = entry?.['🖼️ Thumbnails'] || entry?.thumbnails || {};
    const thumbUrl =
      (typeof entry?.['🖼️ Thumbnail'] === 'string' && entry['🖼️ Thumbnail']) ||
      (typeof thumbObj === 'object' &&
        (thumbObj['850x580'] ||
          thumbObj['360x270'] ||
          Object.values(thumbObj).find((v) => typeof v === 'string'))) ||
      '';

    const filename =
      entry?.['📂 Title'] ||
      entry?.title ||
      entry?.server_filename ||
      entry?.file_name ||
      entry?.filename ||
      `TeraBox_File_${out.length + 1}.mp4`;

    out.push({
      fs_id: entry?.fs_id ? String(entry.fs_id) : `wd-${out.length}`,
      server_filename: filename,
      _folderPath: entry?.folderPath || parentFolder || getFolderPathFromItemPath(entry?.path),
      size: entry?.['📏 Size'] || entry?.size || undefined,
      dlink: direct,
      thumbnail: typeof thumbUrl === 'string' ? thumbUrl : ''
    });
  }
  return out;
}

/**
 * Tier 2: Fast single-attempt keyless mirror (`wdzone-terabox-api`) — never wastes 9s retrying errors.
 */
async function tryWdzoneTeraboxMirror(shareUrl: string): Promise<any[]> {
  if (!shareUrl || !/^https?:\/\//i.test(shareUrl)) return [];
  try {
    const wdRes = await fetch(`https://wdzone-terabox-api.vercel.app/api?url=${encodeURIComponent(shareUrl)}`, {
      headers: {
        'User-Agent': DESKTOP_UA,
        'Accept': 'application/json'
      },
      signal: AbortSignal.timeout(4500)
    });
    if (!wdRes.ok) return [];
    const wdJson = await wdRes.json();
    const infoArr = wdJson?.['📜 Extracted Info'] || wdJson?.extracted_info || wdJson?.data || wdJson?.list;
    if (!Array.isArray(infoArr) || infoArr.length === 0) return [];
    const mapped = flattenMirrorItems(infoArr);
    if (mapped.length > 0 && (await verifyTeraboxDirectUrl(mapped[0]!.dlink))) {
      return mapped;
    }
  } catch {}
  return [];
}

export function buildTeraboxMediaMetadata(
  targetUrl: string,
  rawItems: any[],
  sourceEngine: string,
  shareTitleHint = ''
): MediaMetadata {
  const seenUrls = new Set<string>();
  const files: TeraboxFile[] = rawItems
    .map((item: any, idx: number) => {
      const filename = String(
        item.server_filename ||
          item.filename ||
          item.name ||
          (typeof item.path === 'string' ? item.path.split('/').filter(Boolean).pop() : '') ||
          `TeraBox_File_${idx + 1}.mp4`
      ).trim();
      const folderPath = String(
        item._folderPath || item.folderPath || getFolderPathFromItemPath(item.path) || ''
      ).trim();
      const ext = (filename.split('.').pop() || 'mp4').toLowerCase();
      const directUrl = item.dlink || item.url || item.download;
      const thumb =
        item.thumbs?.url3 ||
        item.thumbs?.url2 ||
        item.thumbs?.url1 ||
        item.thumbs?.icon ||
        item.thumbnail ||
        '';
      const dur = typeof item.duration === 'number' ? item.duration : undefined;
      const sizeBytes = item.bytes
        ? Number(item.bytes)
        : typeof item.size === 'number'
          ? item.size
          : undefined;
      const sizeLabel =
        typeof item.size === 'string' ? item.size : sizeBytes ? formatBytes(sizeBytes) : undefined;

      return {
        id: String(item.fs_id || `tb-file-${idx}-${Date.now()}`),
        filename,
        ...(folderPath ? { folderPath } : {}),
        size: sizeLabel,
        sizeBytes,
        extension: ext,
        thumbnail: thumb,
        duration: dur,
        durationFormatted: dur ? formatDuration(dur) : undefined,
        url: directUrl,
        mediaType: detectTeraboxFileType(filename)
      };
    })
    .filter((f) => {
      if (!f.url || seenUrls.has(f.url)) return false;
      seenUrls.add(f.url);
      return true;
    });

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

  const cleanedTitle = shareTitleHint?.replace(/^\/+/, '').trim();
  const displayTitle =
    files.length > 1 && cleanedTitle
      ? cleanedTitle
      : primaryFile.filename;

  return {
    id: `tb_${primaryFile.id}`,
    url: targetUrl,
    platform: 'terabox',
    title: displayTitle,
    author: 'TeraBox Cloud',
    thumbnail: primaryFile.thumbnail || files.find((f) => f.thumbnail)?.thumbnail || '',
    duration: primaryFile.duration,
    durationFormatted: primaryFile.durationFormatted,
    formats,
    files,
    source: sourceEngine,
    createdAt: new Date().toISOString()
  };
}

/**
 * TeraBox Server 2 — Fast multi-source share & nested-folder scraper (no API key required).
 */
export async function scrapeTeraboxServer2(
  rawUrl: string,
  forceRefresh = false
): Promise<MediaMetadata> {
  const target = await resolveTeraboxRedirect(rawUrl);
  const { fullSurl, strippedSurl, canonicalShareUrl } = extractTeraboxSurl(target);
  const cacheKey = canonicalShareUrl;

  if (!forceRefresh) {
    const cached = teraboxS2Cache.get(cacheKey);
    if (cached && Date.now() < cached.expiresAt) {
      return cached.data;
    }
    const pending = inFlightTeraboxS2.get(cacheKey);
    if (pending) {
      return pending;
    }
  }

  const runS2 = async (): Promise<MediaMetadata> => {
    // Run fast native share metadata & mirror in parallel when helpful
    const wdzonePromise = tryWdzoneTeraboxMirror(canonicalShareUrl).catch(() => []);
    const metaInfo = await fetchTeraboxShortUrlMeta(fullSurl, strippedSurl, target);
    let rawItems: any[] = [];
    let sourceEngine = 'Server 2 TeraBox Engine (Tanpa API Key)';
    let authRequired = false;

    // Tier 1: Native `/api/sharedownload` with `sekey` (`randsk`)
    const nativeRes = await tryNativeTeraboxCloud(metaInfo);
    rawItems = nativeRes.items;
    authRequired = Boolean(nativeRes.authRequiredError);
    if (rawItems.length > 0) {
      sourceEngine = 'Server 2 TeraBox Engine (Native Cloud)';
    }

    // Tier 2: Check parallel keyless mirror result (already running, zero extra wait if finished!)
    if (rawItems.length === 0) {
      const wdItems = await wdzonePromise;
      if (wdItems.length > 0) {
        rawItems = wdItems;
        sourceEngine = 'Server 2 TeraBox Engine (Keyless Mirror)';
      }
    }

    // Enrich filename, folderPath, exact byte size & thumbnail from shorturlinfo/share/list metadata
    if (metaInfo?.files && metaInfo.files.length > 0 && rawItems.length > 0) {
      rawItems = rawItems.map((it, idx) => {
        const m =
          metaInfo.files.find((x: any) => x?.fs_id && it?.fs_id && String(x.fs_id) === String(it.fs_id)) ||
          metaInfo.files.find((x: any) => x?.server_filename && x.server_filename === it.server_filename) ||
          metaInfo.files[idx];
        if (!m) return it;
        return {
          ...it,
          fs_id: it.fs_id && !String(it.fs_id).startsWith('wd-') ? it.fs_id : m.fs_id || it.fs_id,
          server_filename: m.server_filename || it.server_filename,
          _folderPath: it._folderPath || m._folderPath || getFolderPathFromItemPath(m.path),
          bytes: it.bytes || (m.size ? Number(m.size) : undefined),
          thumbs: it.thumbs || m.thumbs
        };
      });
    }

    if (rawItems.length === 0) {
      if (metaInfo && metaInfo.files.length > 0 && authRequired) {
        throw new Error(
          `Ditemukan ${metaInfo.files.length} file${metaInfo.folderCount > 0 ? ` dalam ${metaInfo.folderCount} folder` : ''}, tetapi server unduh TeraBox mewajibkan cookie sesi akun (TERABOX_COOKIE / ndus) untuk mengunduh file ini secara langsung.`
        );
      }
      throw new Error(
        'Server 2 tidak dapat mengekstrak berkas dari tautan TeraBox ini. Pastikan tautan share masih aktif dan tidak dikunci kata sandi.'
      );
    }

    const result = buildTeraboxMediaMetadata(target, rawItems, sourceEngine, metaInfo?.shareTitle || '');
    if (teraboxS2Cache.size >= 40) {
      const oldestKey = teraboxS2Cache.keys().next().value;
      if (oldestKey) teraboxS2Cache.delete(oldestKey);
    }
    teraboxS2Cache.set(cacheKey, { data: result, expiresAt: Date.now() + TERABOX_S2_CACHE_TTL_MS });
    return result;
  };

  const promise = runS2().finally(() => {
    inFlightTeraboxS2.delete(cacheKey);
  });
  inFlightTeraboxS2.set(cacheKey, promise);
  return promise;
}

/**
 * On-demand link refresh helper for expired TeraBox CDN links.
 */
export async function resolveTeraboxServer2(
  rawUrl: string,
  targetFileIdOrName?: string
): Promise<{
  downloadUrl: string;
  filename: string;
}> {
  const meta = await scrapeTeraboxServer2(rawUrl, true);
  const files = meta.files || [];
  const picked =
    (targetFileIdOrName
      ? files.find(
          (f) =>
            f.id === targetFileIdOrName ||
            f.filename === targetFileIdOrName ||
            (f.folderPath && `${f.folderPath}/${f.filename}` === targetFileIdOrName)
        )
      : undefined) || files[0];

  if (!picked?.url) {
    throw new Error('Link download TeraBox Server 2 tidak tersedia.');
  }

  return {
    downloadUrl: picked.url,
    filename: picked.filename
  };
}
