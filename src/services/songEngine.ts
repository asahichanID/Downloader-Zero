import crypto from 'crypto';
import { createRequire } from 'module';
import type { SongInfo } from '../types/index.ts';
import { isGenericOriginalSoundTitle } from './songHints.ts';

export interface UnifiedSongDetectInput {
  audioBuffer: Buffer;
  mimeType?: string;
  platform?: string;
  videoTitle?: string;
  videoAuthor?: string;
  metadataSongHint?: SongInfo;
}

interface CatalogMatch {
  title?: string;
  artist?: string;
  album?: string;
  cover?: string;
}

interface ShazamSignature {
  uri: string;
  samplems: number;
  free?: () => void;
}

interface ShazamCoreModule {
  start?: () => void;
  recognizeBytes: (bytes: Uint8Array, offset?: number, seconds?: number) => ShazamSignature[];
}

const require = createRequire(import.meta.url);
let cachedShazamCore: ShazamCoreModule | null = null;
let shazamCoreInitTried = false;

function getShazamCore(): ShazamCoreModule | null {
  if (shazamCoreInitTried) return cachedShazamCore;
  shazamCoreInitTried = true;
  try {
    const mod = require('shazamio-core/node/shazamio-core.js') as ShazamCoreModule;
    if (typeof mod?.start === 'function') {
      mod.start();
    }
    if (typeof mod?.recognizeBytes === 'function') {
      cachedShazamCore = mod;
    }
  } catch (err: any) {
    console.warn('[Unified Song Engine] Failed to load shazamio-core WASM:', err?.message || err);
    cachedShazamCore = null;
  }
  return cachedShazamCore;
}

const songCache = new Map<string, { result: SongInfo; expiresAt: number }>();
const SONG_CACHE_TTL_MS = 15 * 60 * 1000;

export function getCachedSongResult(cacheKey: string): SongInfo | null {
  if (!cacheKey) return null;
  const entry = songCache.get(cacheKey);
  if (!entry) return null;
  if (Date.now() > entry.expiresAt) {
    songCache.delete(cacheKey);
    return null;
  }
  return entry.result;
}

export function setCachedSongResult(cacheKey: string, result: SongInfo): void {
  if (!cacheKey) return;
  if (songCache.size > 200) {
    const firstKey = songCache.keys().next().value;
    if (firstKey) songCache.delete(firstKey);
  }
  songCache.set(cacheKey, { result, expiresAt: Date.now() + SONG_CACHE_TTL_MS });
}

async function enrichSongFromItunesCatalog(title: string, artist?: string): Promise<CatalogMatch | null> {
  const query = [artist, title].filter(Boolean).join(' ').trim();
  if (!query || query.length < 2) return null;

  try {
    const res = await fetch(
      `https://itunes.apple.com/search?term=${encodeURIComponent(query)}&entity=song&limit=3`,
      { signal: AbortSignal.timeout(2200) }
    );
    if (!res.ok) return null;
    const json = await res.json();
    const results: any[] = Array.isArray(json?.results) ? json.results : [];
    if (results.length === 0) return null;

    const normTitle = title.toLowerCase().replace(/[^a-z0-9]/g, '');
    const normArtist = (artist || '').toLowerCase().replace(/[^a-z0-9]/g, '');

    const best =
      results.find((r) => {
        const rt = String(r.trackName || '').toLowerCase().replace(/[^a-z0-9]/g, '');
        const ra = String(r.artistName || '').toLowerCase().replace(/[^a-z0-9]/g, '');
        const titleOk = rt.includes(normTitle) || normTitle.includes(rt);
        const artistOk = !normArtist || ra.includes(normArtist) || normArtist.includes(ra);
        return titleOk && artistOk;
      }) || results[0];

    if (!best?.trackName) return null;
    const rawCover = String(best.artworkUrl100 || best.artworkUrl60 || '');
    const cover = rawCover ? rawCover.replace(/100x100bb/i, '300x300bb') : undefined;

    return {
      title: String(best.trackName).trim(),
      artist: best.artistName ? String(best.artistName).trim() : undefined,
      album: best.collectionName ? String(best.collectionName).trim() : undefined,
      cover
    };
  } catch {
    return null;
  }
}

const SHAZAM_USER_AGENTS = [
  'Dalvik/2.1.0 (Linux; U; Android 13; Pixel 7 Build/TQ3A.230901.001)',
  'Dalvik/2.1.0 (Linux; U; Android 14; SM-S918B Build/UP1A.231005.007)',
  'Shazam/14.18.0 (iPhone; iOS 17.4; Scale/3.00)'
];

async function queryShazamDiscovery(sigUri: string, samplems: number): Promise<CatalogMatch | null> {
  if (!sigUri || !samplems || samplems < 500) return null;

  const uuid1 = crypto.randomUUID().toUpperCase();
  const uuid2 = crypto.randomUUID().toUpperCase();
  const endpoint = `https://amp.shazam.com/discovery/v5/en-US/US/iphone/-/tag/${uuid1}/${uuid2}?sync=true&webv3=true&sampling=true&connected=&shazamapiversion=v3&sharehub=true&hubv5minorversion=v5.1&hidelb=true&video=v3`;
  const ua = SHAZAM_USER_AGENTS[Math.floor(Math.random() * SHAZAM_USER_AGENTS.length)];
  const now = Date.now();

  const res = await fetch(endpoint, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Accept': 'application/json',
      'Accept-Language': 'en-US,en;q=0.9',
      'User-Agent': ua
    },
    body: JSON.stringify({
      geolocation: {
        altitude: 300,
        latitude: 45,
        longitude: 2
      },
      signature: {
        samplems: Math.round(samplems),
        timestamp: now,
        uri: sigUri
      },
      timestamp: now,
      timezone: 'Asia/Jakarta'
    }),
    signal: AbortSignal.timeout(5500)
  });

  if (!res.ok) {
    throw new Error(`Shazam discovery HTTP ${res.status}`);
  }

  const json = await res.json();
  const track = json?.track;
  if (!track || typeof track.title !== 'string' || !track.title.trim()) {
    return null;
  }

  let album: string | undefined;
  if (Array.isArray(track.sections)) {
    for (const sec of track.sections) {
      if (Array.isArray(sec?.metadata)) {
        const albumRow = sec.metadata.find((m: any) => /album/i.test(String(m?.title || '')));
        if (albumRow?.text) {
          album = String(albumRow.text).trim();
          break;
        }
        if (!album && sec.metadata[0]?.text && String(sec.type || '').toUpperCase() === 'SONG') {
          album = String(sec.metadata[0].text).trim();
        }
      }
    }
  }

  const rawCover = track.images?.coverarthq || track.images?.coverart || track.share?.image || undefined;

  return {
    title: track.title.trim(),
    artist: typeof track.subtitle === 'string' && track.subtitle.trim() ? track.subtitle.trim() : undefined,
    album,
    cover: typeof rawCover === 'string' && rawCover.startsWith('http') ? rawCover : undefined
  };
}

/**
 * Unified 100% Free & Keyless Cross-Platform Song Recognition Engine.
 * Extracts acoustic constellation fingerprints locally via WebAssembly (`shazamio-core`)
 * directly from any platform's audio clip and queries Shazam's public discovery endpoint
 * without requiring any API key.
 */
export async function detectSongFromAudioContent(input: UnifiedSongDetectInput): Promise<SongInfo> {
  if (!input.audioBuffer || input.audioBuffer.length < 1500) {
    if (input.metadataSongHint?.status === 'detected' && input.metadataSongHint.title) {
      return input.metadataSongHint;
    }
    return {
      status: 'no_song',
      reason: 'Video tidak memiliki trek audio yang dapat dianalisis.'
    };
  }

  const shazamCore = getShazamCore();
  if (!shazamCore) {
    if (input.metadataSongHint?.status === 'detected' && input.metadataSongHint.title) {
      return input.metadataSongHint;
    }
    return {
      status: 'unavailable',
      reason: 'Mesin sidik jari audio lokal belum tersedia.'
    };
  }

  const audioBytes = new Uint8Array(input.audioBuffer);
  const windows: Array<{ offset: number; seconds: number }> = [
    { offset: 0, seconds: 12 },
    { offset: 3, seconds: 12 }
  ];

  try {
    for (const win of windows) {
      let sigs: ShazamSignature[] = [];
      try {
        sigs = shazamCore.recognizeBytes(audioBytes, win.offset, win.seconds) || [];
      } catch {
        sigs = [];
      }

      if (sigs.length === 0) continue;

      const sig = sigs[0];
      let sigUri = '';
      let sigMs = 0;
      try {
        sigUri = sig.uri;
        sigMs = sig.samplems;
      } finally {
        for (const s of sigs) {
          try {
            s.free?.();
          } catch {}
        }
      }

      if (!sigUri || sigMs < 1000) continue;

      const match = await queryShazamDiscovery(sigUri, sigMs);
      if (match?.title && !isGenericOriginalSoundTitle(match.title, input.videoAuthor)) {
        // Fill missing album/cover via free iTunes Search if needed
        let album = match.album;
        let cover = match.cover;
        if (!album || !cover) {
          const itunes = await enrichSongFromItunesCatalog(match.title, match.artist);
          if (itunes) {
            album = album || itunes.album;
            cover = cover || itunes.cover;
          }
        }

        return {
          status: 'detected',
          title: match.title,
          artist: match.artist,
          album,
          cover: cover || input.metadataSongHint?.cover,
          confidence: 'high',
          method: 'audio-content'
        };
      }
    }

    // No acoustic fingerprint match: fall back to clean non-generic metadata hint + free catalog enrichment if present
    if (input.metadataSongHint?.status === 'detected' && input.metadataSongHint.title) {
      const itunes = await enrichSongFromItunesCatalog(input.metadataSongHint.title, input.metadataSongHint.artist);
      if (itunes?.title) {
        return {
          status: 'detected',
          title: itunes.title,
          artist: itunes.artist || input.metadataSongHint.artist,
          album: itunes.album || input.metadataSongHint.album,
          cover: itunes.cover || input.metadataSongHint.cover,
          confidence: 'medium',
          method: 'catalog'
        };
      }
      return input.metadataSongHint;
    }

    return {
      status: 'no_song',
      method: 'audio-content',
      reason: 'Tidak ditemukan lagu yang dikenali pada audio video (kemungkinan suara asli atau percakapan).'
    };
  } catch (err: any) {
    console.warn('[Unified Song Engine] Keyless recognition error:', err?.message || err);
    if (input.metadataSongHint?.status === 'detected' && input.metadataSongHint.title) {
      return {
        ...input.metadataSongHint,
        reason: 'Menggunakan judul lagu dari metadata video.'
      };
    }
    return {
      status: 'error',
      reason: err?.message || 'Gagal menganalisis lagu dari isi audio video.'
    };
  }
}
