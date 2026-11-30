import type { SongInfo } from '../types/index.ts';

const GENERIC_SOUND_PATTERNS = [
  /^original\s+sound(?:\s*[-–—|•].*)?$/i,
  /^suara\s+asli(?:\s*[-–—|•].*)?$/i,
  /^audio\s+asli(?:\s*[-–—|•].*)?$/i,
  /^son\s+original(?:\s*[-–—|•].*)?$/i,
  /^som\s+original(?:\s*[-–—|•].*)?$/i,
  /^suono\s+originale(?:\s*[-–—|•].*)?$/i,
  /^originalton(?:\s*[-–—|•].*)?$/i,
  /^sonido\s+original(?:\s*[-–—|•].*)?$/i,
  /^nh[aạ]c\s+n[eề]n(?:\s*[-–—|•].*)?$/i,
  /^оригинальный\s+звук/i,
  /^オリジナル楽曲/i,
  /^원본\s*사운드/i,
  /^原声(?:\s*[-–—|•].*)?$/i
];

export function isGenericOriginalSoundTitle(
  rawTitle?: string | null,
  authorHint?: string | null
): boolean {
  const title = (rawTitle || '').trim();
  if (!title || title.length < 2) return true;

  for (const re of GENERIC_SOUND_PATTERNS) {
    if (re.test(title)) return true;
  }

  const lower = title.toLowerCase();
  if (
    lower === 'unknown' ||
    lower === 'original' ||
    lower === 'untitled' ||
    lower === 'tiktok' ||
    lower === 'video tiktok'
  ) {
    return true;
  }

  // Filter patterns like "original sound - username" or "suara asli - username" even with punctuation
  if (/^(?:original\s*sound|suara\s*asli|audio\s*asli|son\s*original|som\s*original|sonido\s*original)\b/i.test(title)) {
    return true;
  }

  if (authorHint) {
    const normAuthor = authorHint.toLowerCase().replace(/^@/, '').trim();
    const normTitle = lower.replace(/^@/, '').trim();
    if (normAuthor && (normTitle === normAuthor || normTitle === `${normAuthor}'s sound` || normTitle === `suara ${normAuthor}`)) {
      return true;
    }
  }

  return false;
}

export function buildMetadataSongHint(options: {
  rawTitle?: string | null;
  rawArtist?: string | null;
  rawAlbum?: string | null;
  rawCover?: string | null;
  creatorHint?: string | null;
}): SongInfo | undefined {
  const cleanTitle = (options.rawTitle || '').trim();
  if (!cleanTitle || isGenericOriginalSoundTitle(cleanTitle, options.creatorHint)) {
    return undefined;
  }

  let title = cleanTitle;
  let artist = (options.rawArtist || '').trim();

  // Split "Artist - Title" if artist wasn't separated yet
  if (!artist && /\s[-–—]\s/.test(cleanTitle)) {
    const parts = cleanTitle.split(/\s[-–—]\s/);
    if (parts.length === 2 && parts[0].trim().length >= 2 && parts[1].trim().length >= 2) {
      artist = parts[0].trim();
      title = parts[1].trim();
    }
  }

  // Filter out creator handle falsely stored as song artist unless distinct
  if (artist && options.creatorHint && artist.toLowerCase() === options.creatorHint.toLowerCase().trim() && !cleanTitle.includes('-')) {
    // Still keep if song title itself is valid & distinct
  }

  return {
    status: 'detected',
    title,
    ...(artist ? { artist } : {}),
    ...(options.rawAlbum?.trim() ? { album: options.rawAlbum.trim() } : {}),
    ...(options.rawCover?.trim() ? { cover: options.rawCover.trim() } : {}),
    method: 'metadata',
    confidence: artist ? 'high' : 'medium'
  };
}
