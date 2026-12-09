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
  if (['mp4', 'mkv', 'mov', 'webm', 'avi', 'm4v', '3gp', 'flv'].includes(ext)) return 'video';
  if (['mp3', 'm4a', 'wav', 'aac', 'ogg', 'flac', 'opus'].includes(ext)) return 'audio';
  if (['jpg', 'jpeg', 'png', 'webp', 'gif', 'bmp', 'heic'].includes(ext)) return 'photos';
  return 'file';
}

const TERABOX_HOSTS = [
  'https://www.1024terabox.com',
  'https://www.terabox.app',
  'https://www.terabox.com',
  'https://www.freeterabox.com'
];

const DESKTOP_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.0.0 Safari/537.36';

interface ShortUrlInfoResult {
  host: string;
  cookieHeader: string;
  jsToken: string;
  uk: string;
  shareid: string;
  sign: string;
  timestamp: string;
  files: any[];
}

const teraboxS2Cache = new Map<string, { data: MediaMetadata; expiresAt: number }>();
const inFlightTeraboxS2 = new Map<string, Promise<MediaMetadata>>();
const TERABOX_S2_CACHE_TTL_MS = 90_000;

async function resolveTeraboxRedirect(rawUrl: string): Promise<string> {
  const trimmed = rawUrl.trim();
  if (!isSafePublicUrl(trimmed).safe) {
    throw new Error('Tautan TeraBox tidak valid atau diblokir oleh sistem keamanan.');
  }

  try {
    const res = await fetch(trimmed, {
      method: 'GET',
      redirect: 'follow',
      headers: {
        'User-Agent': DESKTOP_UA,
        'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8'
      },
      signal: AbortSignal.timeout(7000)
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
  const surlMatch = url.match(/(?:surl=|\/s\/)([a-zA-Z0-9_-]+)/i);
  const fullSurl = surlMatch ? surlMatch[1] : '';
  const strippedSurl = fullSurl.replace(/^1(?=[A-Za-z0-9_-]{8,})/, '');
  const canonicalShareUrl = fullSurl ? `https://terabox.com/s/${fullSurl}` : url;
  const altShareUrl = fullSurl ? `https://www.1024terabox.com/sharing/link?surl=${fullSurl}` : '';
  return { fullSurl, strippedSurl, canonicalShareUrl, altShareUrl };
}

export async function verifyTeraboxDirectUrl(candidateUrl: string): Promise<boolean> {
  if (!candidateUrl || typeof candidateUrl !== 'string' || !/^https?:\/\//i.test(candidateUrl)) {
    return false;
  }
  if (!isSafePublicUrl(candidateUrl).safe) return false;
  try {
    const probeRes = await fetch(candidateUrl, {
      headers: {
        'User-Agent': DESKTOP_UA,
        'Referer': 'https://www.terabox.app/',
        'Range': 'bytes=0-15'
      },
      signal: AbortSignal.timeout(4000)
    });
    if (probeRes.ok) {
      const ct = (probeRes.headers.get('content-type') || '').toLowerCase();
      try {
        await probeRes.body?.cancel();
      } catch {}
      if (!ct.includes('text/html') && !ct.includes('text/plain') && !ct.includes('application/json')) {
        return true;
      }
    } else {
      try {
        await probeRes.body?.cancel();
      } catch {}
    }
  } catch {}
  return false;
}

function extractCookiesAndToken(pageRes: Response, html: string): { cookieHeader: string; jsToken: string } {
  const setCookies =
    typeof pageRes.headers.getSetCookie === 'function'
      ? pageRes.headers.getSetCookie()
      : [pageRes.headers.get('set-cookie')].filter((c): c is string => Boolean(c));
  const cookieHeader = setCookies.map((c) => c.split(';')[0]).filter(Boolean).join('; ');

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
    html.match(/"jsToken"\s*:\s*"([A-F0-9]{32,})"/i)?.[1] ||
    '';

  return { cookieHeader, jsToken };
}

/**
 * Fetches official keyless TeraBox share metadata (`shorturlinfo`) + expands 1 folder level if needed.
 */
export async function fetchTeraboxShortUrlMeta(fullSurl: string, strippedSurl: string): Promise<ShortUrlInfoResult | null> {
  if (!fullSurl) return null;
  const surlVariants = strippedSurl && strippedSurl !== fullSurl ? [fullSurl, strippedSurl] : [fullSurl];

  for (const host of TERABOX_HOSTS) {
    let cookieHeader = '';
    let jsToken = '';

    try {
      const pageRes = await fetch(`${host}/sharing/link?surl=${encodeURIComponent(fullSurl)}`, {
        headers: {
          'User-Agent': DESKTOP_UA,
          'Accept': 'text/html,application/xhtml+xml'
        },
        signal: AbortSignal.timeout(6000)
      });
      if (pageRes.ok) {
        const html = await pageRes.text();
        const extracted = extractCookiesAndToken(pageRes, html);
        cookieHeader = extracted.cookieHeader;
        jsToken = extracted.jsToken;
      }
    } catch {}

    for (const s of surlVariants) {
      try {
        const infoRes = await fetch(
          `${host}/api/shorturlinfo?app_id=250528&shorturl=${encodeURIComponent(s)}&root=1`,
          {
            headers: {
              'User-Agent': DESKTOP_UA,
              ...(cookieHeader ? { Cookie: cookieHeader } : {}),
              'Referer': `${host}/`
            },
            signal: AbortSignal.timeout(5500)
          }
        );
        if (!infoRes.ok) continue;
        const infoJson = await infoRes.json();
        if (infoJson?.errno !== 0 || !Array.isArray(infoJson.list) || infoJson.list.length === 0) {
          continue;
        }

        let files = infoJson.list.filter((it: any) => it && it.isdir !== 1 && it.isdir !== '1');

        // If share root only contains folders, expand up to 2 folders to extract files inside
        if (files.length === 0) {
          const dirs = infoJson.list
            .filter((it: any) => it && (it.isdir === 1 || it.isdir === '1') && it.path)
            .slice(0, 2);
          for (const dir of dirs) {
            try {
              const subRes = await fetch(
                `${host}/share/list?app_id=250528&shorturl=${encodeURIComponent(s)}&dir=${encodeURIComponent(String(dir.path))}&root=0`,
                {
                  headers: {
                    'User-Agent': DESKTOP_UA,
                    ...(cookieHeader ? { Cookie: cookieHeader } : {}),
                    'Referer': `${host}/`
                  },
                  signal: AbortSignal.timeout(5500)
                }
              );
              if (subRes.ok) {
                const subJson = await subRes.json();
                if (subJson?.errno === 0 && Array.isArray(subJson.list)) {
                  const subFiles = subJson.list.filter((it: any) => it && it.isdir !== 1 && it.isdir !== '1');
                  files = files.concat(subFiles);
                }
              }
            } catch {}
          }
        }

        if (files.length > 0) {
          return {
            host,
            cookieHeader,
            jsToken,
            uk: String(infoJson.uk || ''),
            shareid: String(infoJson.shareid || ''),
            sign: String(infoJson.sign || ''),
            timestamp: String(infoJson.timestamp || ''),
            files
          };
        }
      } catch {}
    }
  }

  return null;
}

/**
 * Tier 1: Native TeraBox `/share/download` & HLS `/share/streaming` resolution using `shorturlinfo` signature.
 */
async function tryNativeTeraboxCloud(meta: ShortUrlInfoResult | null, fullSurl: string): Promise<any[]> {
  if (!meta || meta.files.length === 0) return [];

  const resolvedItems: any[] = [];
  const { host, cookieHeader, jsToken, uk, shareid, sign, timestamp, files } = meta;

  // 1A. Direct `dlink` present directly on file objects
  for (const item of files) {
    if (item.dlink && typeof item.dlink === 'string' && item.dlink.startsWith('http')) {
      if (await verifyTeraboxDirectUrl(item.dlink)) {
        resolvedItems.push(item);
      }
    }
  }
  if (resolvedItems.length > 0) return resolvedItems;

  // 1B. Native `/share/download` signed dlink endpoint (supports videos, photos, audio, and generic files)
  if (uk && shareid && sign && timestamp) {
    const fids = files.map((f) => Number(f.fs_id)).filter((n) => Number.isFinite(n) && n > 0);
    if (fids.length > 0) {
      try {
        const dlUrl =
          `${host}/share/download?app_id=250528&channel=dubox&clienttype=0&web=1` +
          `&uk=${encodeURIComponent(uk)}` +
          `&shareid=${encodeURIComponent(shareid)}` +
          `&sign=${encodeURIComponent(sign)}` +
          `&timestamp=${encodeURIComponent(timestamp)}` +
          `&fid_list=${encodeURIComponent(JSON.stringify(fids))}` +
          (jsToken ? `&jsToken=${encodeURIComponent(jsToken)}` : '');

        const dlRes = await fetch(dlUrl, {
          headers: {
            'User-Agent': DESKTOP_UA,
            ...(cookieHeader ? { Cookie: cookieHeader } : {}),
            'Referer': `${host}/sharing/link?surl=${encodeURIComponent(fullSurl)}`
          },
          signal: AbortSignal.timeout(6500)
        });
        if (dlRes.ok) {
          const dlJson = await dlRes.json();
          const list = Array.isArray(dlJson?.list) ? dlJson.list : [];
          if (dlJson?.errno === 0 && list.length > 0) {
            const itemsWithLinks: any[] = [];
            for (let i = 0; i < list.length; i++) {
              const entry = list[i];
              const dlink = entry?.dlink || entry?.url;
              if (typeof dlink === 'string' && dlink.startsWith('http')) {
                const orig = files.find((f) => String(f.fs_id) === String(entry.fs_id)) || files[i] || {};
                itemsWithLinks.push({
                  ...orig,
                  ...entry,
                  dlink,
                  bytes: orig.size ? Number(orig.size) : (entry.size ? Number(entry.size) : undefined)
                });
              }
            }
            if (itemsWithLinks.length > 0 && (await verifyTeraboxDirectUrl(itemsWithLinks[0].dlink))) {
              return itemsWithLinks;
            }
          }
        }
      } catch {}
    }
  }

  // 1C. Native HLS M3U8 streaming fallback for video files
  if (uk && shareid && sign && timestamp) {
    for (const item of files) {
      const filename = String(item.server_filename || item.filename || '');
      if (detectTeraboxFileType(filename) !== 'video' || !item.fs_id) continue;

      for (const streamType of ['M3U8_AUTO_720', 'M3U8_AUTO_480', 'M3U8_AUTO_360']) {
        try {
          const streamUrl =
            `${host}/share/streaming?app_id=250528` +
            `&uk=${encodeURIComponent(uk)}` +
            `&shareid=${encodeURIComponent(shareid)}` +
            `&type=${streamType}` +
            `&fid=${encodeURIComponent(String(item.fs_id))}` +
            `&sign=${encodeURIComponent(sign)}` +
            `&timestamp=${encodeURIComponent(timestamp)}` +
            (jsToken ? `&jsToken=${encodeURIComponent(jsToken)}` : '') +
            `&esl=1&isplayer=1&ehps=1&clienttype=0&channel=dubox&web=1`;

          const sRes = await fetch(streamUrl, {
            headers: {
              'User-Agent': DESKTOP_UA,
              ...(cookieHeader ? { Cookie: cookieHeader } : {}),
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
  }

  return resolvedItems;
}

/**
 * Tier 2: Keyless community TeraBox resolver (`wdzone-terabox-api`) with multi-attempt backoff & verification.
 */
async function tryWdzoneTeraboxMirror(shareUrls: string[]): Promise<any[]> {
  const uniqueUrls = Array.from(new Set(shareUrls.filter((u) => /^https?:\/\//i.test(u))));
  if (uniqueUrls.length === 0) return [];

  for (let attempt = 0; attempt < 4; attempt++) {
    const shareUrl = uniqueUrls[attempt % uniqueUrls.length];
    try {
      const wdRes = await fetch(`https://wdzone-terabox-api.vercel.app/api?url=${encodeURIComponent(shareUrl)}`, {
        headers: {
          'User-Agent': DESKTOP_UA,
          'Accept': 'application/json'
        },
        signal: AbortSignal.timeout(8500)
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
                (typeof thumbObj === 'object' &&
                  (thumbObj['850x580'] ||
                    thumbObj['360x270'] ||
                    Object.values(thumbObj).find((v) => typeof v === 'string'))) ||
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

          if (mapped.length > 0 && (await verifyTeraboxDirectUrl(mapped[0]!.dlink))) {
            return mapped;
          }
        }
      }
    } catch {}
    if (attempt < 3) {
      await new Promise((r) => setTimeout(r, 350 + attempt * 150));
    }
  }
  return [];
}

/**
 * Tier 3: Public `/share/list` fallback across TeraBox mirror domains.
 */
async function tryPublicShareList(fullSurl: string, strippedSurl: string): Promise<any[]> {
  if (!fullSurl) return [];
  const surlVariants = strippedSurl && strippedSurl !== fullSurl ? [fullSurl, strippedSurl] : [fullSurl];
  for (const host of TERABOX_HOSTS) {
    for (const s of surlVariants) {
      try {
        const cloudRes = await fetch(`${host}/share/list?shorturl=${encodeURIComponent(s)}&root=1`, {
          headers: {
            'User-Agent': DESKTOP_UA,
            'Referer': `${host}/`
          },
          signal: AbortSignal.timeout(6500)
        });
        if (cloudRes.ok) {
          const cJson = await cloudRes.json();
          if (cJson?.errno === 0 && Array.isArray(cJson.list)) {
            const found = cJson.list.filter(
              (it: any) => it && (it.dlink || it.url || it.download) && it.isdir !== 1 && it.isdir !== '1'
            );
            if (found.length > 0) return found;
          }
        }
      } catch {}
    }
  }
  return [];
}

export function buildTeraboxMediaMetadata(
  targetUrl: string,
  rawItems: any[],
  sourceEngine: string
): MediaMetadata {
  const files: TeraboxFile[] = rawItems
    .map((item: any, idx: number) => {
      const filename =
        item.server_filename ||
        item.filename ||
        item.name ||
        item.path?.replace(/^\//, '') ||
        `TeraBox_File_${idx + 1}.mp4`;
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
    .filter((f) => Boolean(f.url));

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

  return {
    id: `tb_${primaryFile.id}`,
    url: targetUrl,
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
}

/**
 * TeraBox Server 2 — 100% Free & Keyless Multi-Source Scraper (No API key required).
 */
export async function scrapeTeraboxServer2(
  rawUrl: string,
  forceRefresh = false
): Promise<MediaMetadata> {
  const target = await resolveTeraboxRedirect(rawUrl);
  const { fullSurl, strippedSurl, canonicalShareUrl, altShareUrl } = extractTeraboxSurl(target);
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
    const metaInfo = await fetchTeraboxShortUrlMeta(fullSurl, strippedSurl);
    let rawItems: any[] = [];
    let sourceEngine = 'Server 2 TeraBox Engine (Tanpa API Key)';

    // Tier 1: Native TeraBox Cloud (/share/download + HLS streaming)
    rawItems = await tryNativeTeraboxCloud(metaInfo, fullSurl);
    if (rawItems.length > 0) {
      sourceEngine = 'Server 2 TeraBox Engine (Native Cloud)';
    }

    // Tier 2: Keyless community TeraBox mirror
    if (rawItems.length === 0) {
      rawItems = await tryWdzoneTeraboxMirror([canonicalShareUrl, altShareUrl, target]);
      if (rawItems.length > 0) {
        sourceEngine = 'Server 2 TeraBox Engine (Keyless Mirror)';
      }
    }

    // Tier 3: Public /share/list fallback
    if (rawItems.length === 0) {
      rawItems = await tryPublicShareList(fullSurl, strippedSurl);
      if (rawItems.length > 0) {
        sourceEngine = 'Server 2 TeraBox Engine (Share List)';
      }
    }

    // Enrich filename, exact byte size & thumbnail from shorturlinfo metadata
    if (metaInfo?.files && metaInfo.files.length > 0 && rawItems.length > 0) {
      rawItems = rawItems.map((it, idx) => {
        const m =
          metaInfo.files[idx] ||
          metaInfo.files.find((x: any) => x?.server_filename && x.server_filename === it.server_filename);
        if (!m) return it;
        return {
          ...it,
          fs_id: it.fs_id && !String(it.fs_id).startsWith('wd-') ? it.fs_id : m.fs_id || it.fs_id,
          server_filename: m.server_filename || it.server_filename,
          bytes: it.bytes || (m.size ? Number(m.size) : undefined),
          thumbs: it.thumbs || m.thumbs
        };
      });
    }

    if (rawItems.length === 0) {
      throw new Error(
        'Server 2 tidak dapat mengekstrak berkas dari tautan TeraBox ini. Pastikan tautan masih aktif dan tidak dikunci kata sandi.'
      );
    }

    const result = buildTeraboxMediaMetadata(target, rawItems, sourceEngine);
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
      ? files.find((f) => f.id === targetFileIdOrName || f.filename === targetFileIdOrName)
      : undefined) || files[0];

  if (!picked?.url) {
    throw new Error('Link download TeraBox Server 2 tidak tersedia.');
  }

  return {
    downloadUrl: picked.url,
    filename: picked.filename
  };
}
