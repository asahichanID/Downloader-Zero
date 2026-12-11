import { detectPlatform, extractMedia, resolveTikTokDownload, resolveYouTubeServer2, resolveInstagramServer2, resolvePinterestServer2, resolveFacebookServer2, isNeoxrKeyKnownLimited } from './_utils/scraper.ts';
import { isSafePublicUrl } from '../src/services/security.ts';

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

export default async function handler(req: any, res: any) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');

  if (req.method === 'OPTIONS') {
    res.status(200).end();
    return;
  }

  try {
    let body = req.body;
    if (typeof body === 'string') {
      try {
        body = JSON.parse(body);
      } catch {}
    }

    const { format, url: rawUrl, server, apiKey, platform, formatId, resolution, type } = body || {};
    if (!rawUrl || typeof rawUrl !== 'string') {
      res.status(400).json({ success: false, error: 'URL target wajib disertakan.' });
      return;
    }
    const extractedMatch = rawUrl.trim().match(/https?:\/\/[^\s<>"'`]+/i);
    const url = extractedMatch ? extractedMatch[0].replace(/[),.;!?]+$/, '') : rawUrl.trim();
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
        console.error('[api/start-job] TikTok resolution error:', ttErr.message);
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
        console.error('[api/start-job] Instagram resolution error:', igErr.message);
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
        console.error('[api/start-job] Pinterest resolution error:', pinErr.message);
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
        console.error('[api/start-job] Facebook resolution error:', fbErr.message);
        res.status(502).json({
          success: false,
          error: fbErr.message || 'Gagal menyiapkan unduhan Facebook.'
        });
        return;
      }
    }

    // 1e. Twitter / Spotify / TeraBox on-demand resolution (all 8 platforms supported seamlessly)
    const detectedPlatform = platform || detectPlatform(url);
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
        console.error(`[api/start-job] ${detectedPlatform} resolution error:`, platErr.message);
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
        console.warn('[api/start-job] YouTube Server 1 unavailable, failing over flexibly to Server 2:', err1);
        try {
          res.json(await tryServer2());
          return;
        } catch (err2) {
          console.warn('[api/start-job] YouTube Server 2 failover failed:', err2);
        }
      }
    } else if (serverMode === 'server2') {
      try {
        res.json(await tryServer2());
        return;
      } catch (err2) {
        if (allowsS1ResolutionFallback) {
          console.warn('[api/start-job] YouTube Server 2 unavailable, failing over flexibly to Server 1:', err2);
          try {
            res.json(await tryServer1());
            return;
          } catch (err1) {
            console.warn('[api/start-job] YouTube Server 1 failover failed:', err1);
          }
        }
      }
    } else {
      // Auto mode: Prioritize Server 2 for ALL resolutions (authentic 4K/2K/1080p/720p/480p/360p/MP3);
      // fail over to Server 1 ONLY when requested resolution <= 720p, MP3, or Original (never silently downgrade 4K/2K/1080p to 720p!)
      try {
        res.json(await tryServer2());
        return;
      } catch (err2) {
        if (allowsS1ResolutionFallback && !isNeoxrKeyKnownLimited(apiKey)) {
          console.warn('[api/start-job] Server 2 failed, falling back to Server 1:', err2);
          try {
            res.json(await tryServer1());
            return;
          } catch (err1) {
            console.warn('[api/start-job] Server 1 also failed:', err1);
          }
        } else {
          console.warn('[api/start-job] Server 2 failed for requested high-res YouTube format:', err2);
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
}
