import type { Request, Response, NextFunction } from 'express';

// ============================================================================
// GUARDIAN SECURITY CORE: Anti-Hack, Anti-SSRF, Anti-DDoS, Input Sanitizer
// ============================================================================

/**
 * Validates whether an IPv4 address string falls into a private or dangerous range.
 */
function isPrivateIPv4(ip: string): boolean {
  const parts = ip.split('.').map((p) => parseInt(p, 10));
  if (parts.length !== 4 || parts.some((p) => isNaN(p) || p < 0 || p > 255)) {
    return true; // Malformed IP is treated as unsafe
  }

  const [a, b] = parts;

  // 0.0.0.0/8 (Current network)
  if (a === 0) return true;
  // 10.0.0.0/8 (Private network)
  if (a === 10) return true;
  // 127.0.0.0/8 (Loopback localhost)
  if (a === 127) return true;
  // 169.254.0.0/16 (Link-local & Cloud Metadata 169.254.169.254)
  if (a === 169 && b === 254) return true;
  // 172.16.0.0/12 (Private network 172.16 - 172.31)
  if (a === 172 && b >= 16 && b <= 31) return true;
  // 192.168.0.0/16 (Private network)
  if (a === 192 && b === 168) return true;
  // 100.64.0.0/10 (Carrier-grade NAT)
  if (a === 100 && b >= 64 && b <= 127) return true;
  // 224.0.0.0/4 (Multicast) & 240.0.0.0/4 (Reserved)
  if (a >= 224) return true;

  return false;
}

/**
 * Checks if a string looks like an integer/hex encoded IP address (e.g., 2130706433 or 0x7f000001)
 */
function isEncodedIpTrick(host: string): boolean {
  // Pure integer hostname (DWORD IP representation)
  if (/^\d+$/.test(host)) {
    return true;
  }
  // Hex representation (e.g., 0x7f.0.0.1 or 0x7f000001)
  if (/^0x[0-9a-fA-F]+/i.test(host)) {
    return true;
  }
  // Octal representation (e.g., 0177.0.0.1)
  if (/^0[0-7]+(\.0[0-7]+)*$/.test(host)) {
    return true;
  }
  return false;
}

/**
 * SSRF (Server-Side Request Forgery) Guardian:
 * Blocks attempts to probe internal network services, loopback, cloud metadata endpoints,
 * or non-HTTP protocols.
 */
export function isSafePublicUrl(urlString: string): { safe: boolean; reason?: string } {
  if (!urlString || typeof urlString !== 'string') {
    return { safe: false, reason: 'URL kosong atau tidak valid.' };
  }

  // Length limit to prevent buffer/regex DoS while permitting long signed CDN URLs
  if (urlString.length > 8192) {
    return { safe: false, reason: 'URL melebihi batas panjang maksimum (8192 karakter).' };
  }

  // Null byte injection check
  if (urlString.includes('\0')) {
    return { safe: false, reason: 'URL mengandung karakter ilegal (null byte).' };
  }

  let parsed: URL;
  try {
    parsed = new URL(urlString);
  } catch {
    return { safe: false, reason: 'Format URL tidak valid.' };
  }

  // Protocol check: strictly http or https only
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return { safe: false, reason: `Protokol '${parsed.protocol}' dilarang. Hanya http/https yang diizinkan.` };
  }

  // Block embedded credentials in URLs (common SSRF/phishing bypass)
  if (parsed.username || parsed.password) {
    return { safe: false, reason: 'URL dengan kredensial tertanam diblokir oleh sistem keamanan.' };
  }

  const hostname = parsed.hostname.toLowerCase().trim();

  // Strip brackets from IPv6
  const cleanHost = hostname.replace(/^\[|\]$/g, '');

  // 1. Direct blocked hostnames
  if (
    cleanHost === 'localhost' ||
    cleanHost.endsWith('.localhost') ||
    cleanHost.endsWith('.local') ||
    cleanHost.endsWith('.internal') ||
    cleanHost.endsWith('.arpa') ||
    cleanHost === 'metadata.google.internal' ||
    cleanHost === 'instance-data' ||
    cleanHost === 'metadata.azure.com'
  ) {
    return { safe: false, reason: 'Akses ke domain internal atau localhost diblokir oleh sistem keamanan.' };
  }

  // 2. Encoded IP tricks (hex, octal, dword)
  if (isEncodedIpTrick(cleanHost)) {
    return { safe: false, reason: 'Format IP hostname mencurigakan diblokir.' };
  }

  // 3. IPv4 standard dot-decimal check
  if (/^(\d{1,3}\.){3}\d{1,3}$/.test(cleanHost)) {
    if (isPrivateIPv4(cleanHost)) {
      return { safe: false, reason: 'Akses ke alamat IP lokal / privat diblokir oleh sistem keamanan.' };
    }
  }

  // 4. IPv6 check (unspecified ::, loopback ::1, unique-local fc00::/7, link-local fe80::/10, ipv4-mapped)
  if (
    cleanHost === '::' ||
    cleanHost === '::1' ||
    cleanHost === '0:0:0:0:0:0:0:0' ||
    cleanHost === '0:0:0:0:0:0:0:1' ||
    cleanHost.startsWith('fe80:') ||
    cleanHost.startsWith('fe90:') ||
    cleanHost.startsWith('fea0:') ||
    cleanHost.startsWith('feb0:') ||
    cleanHost.startsWith('fc') ||
    cleanHost.startsWith('fd') ||
    cleanHost.includes('::ffff:') ||
    cleanHost.includes(':ffff:')
  ) {
    return { safe: false, reason: 'Akses ke alamat IPv6 lokal / privat diblokir oleh sistem keamanan.' };
  }

  return { safe: true };
}

/**
 * Safely extracts client IP address, handling reverse proxies securely.
 */
export function getClientIp(req: Request): string {
  const forwarded = req.headers['x-forwarded-for'];
  if (typeof forwarded === 'string' && forwarded.length > 0) {
    return forwarded.split(',')[0].trim();
  }
  if (Array.isArray(forwarded) && forwarded.length > 0) {
    return forwarded[0].trim();
  }
  return req.socket.remoteAddress || '127.0.0.1';
}

/**
 * In-memory sliding-window Rate Limiter to stop flood attacks and DoS.
 */
interface RateLimitRecord {
  count: number;
  resetAt: number;
}

export function createRateLimiter(options: {
  windowMs: number;
  max: number;
  message?: string;
  name?: string;
}) {
  const store = new Map<string, RateLimitRecord>();

  // Periodic cleanup of expired IP keys every 2 minutes
  setInterval(() => {
    const now = Date.now();
    for (const [key, record] of store.entries()) {
      if (now > record.resetAt) {
        store.delete(key);
      }
    }
  }, 120000).unref();

  return (req: Request, res: Response, next: NextFunction) => {
    const ip = getClientIp(req);
    const now = Date.now();
    let record = store.get(ip);

    if (!record || now > record.resetAt) {
      record = { count: 1, resetAt: now + options.windowMs };
      store.set(ip, record);
    } else {
      record.count += 1;
    }

    const remaining = Math.max(0, options.max - record.count);
    const resetSeconds = Math.ceil((record.resetAt - now) / 1000);

    res.setHeader('X-RateLimit-Limit', options.max);
    res.setHeader('X-RateLimit-Remaining', remaining);
    res.setHeader('X-RateLimit-Reset', resetSeconds);

    if (record.count > options.max) {
      res.setHeader('Retry-After', resetSeconds);
      res.status(429).json({
        success: false,
        error: options.message || 'Terlalu banyak permintaan (Rate limit tercapai). Harap tunggu beberapa detik.'
      });
      return;
    }

    next();
  };
}

/**
 * Anti-Prototype Pollution Middleware:
 * Sanitizes object keys in req.body, req.query, and req.params.
 */
function sanitizeObjectKeys(obj: any): void {
  if (!obj || typeof obj !== 'object') return;

  for (const key of Object.keys(obj)) {
    if (key === '__proto__' || key === 'constructor' || key === 'prototype') {
      delete obj[key];
      continue;
    }
    if (typeof obj[key] === 'object' && obj[key] !== null) {
      sanitizeObjectKeys(obj[key]);
    }
  }
}

export function antiPrototypePollution(req: Request, _res: Response, next: NextFunction) {
  if (req.body) sanitizeObjectKeys(req.body);
  if (req.query) sanitizeObjectKeys(req.query);
  if (req.params) sanitizeObjectKeys(req.params);
  next();
}

/**
 * Strict Security Headers Middleware:
 * Defends against XSS, clickjacking, MIME sniffing, plugin exploits, referrer leakage,
 * and unintended browser feature access while remaining compatible with embedded previews.
 */
export function applySecurityHeaders(_req: Request, res: Response, next: NextFunction) {
  // Prevent MIME-sniffing
  res.setHeader('X-Content-Type-Options', 'nosniff');

  // Prevent automatic execution of downloaded files in legacy IE/Edge
  res.setHeader('X-Download-Options', 'noopen');

  // Block Flash/PDF cross-domain policy abuse
  res.setHeader('X-Permitted-Cross-Domain-Policies', 'none');

  // Basic XSS defense for older browsers
  res.setHeader('X-XSS-Protection', '1; mode=block');

  // Send bare origin only on cross-origin HTTPS requests (never leak URL paths/queries)
  // so direct CDN attachment downloads that check for a non-empty Referer succeed.
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');

  // Restrict hardware/sensor/tracking API access from malicious injections
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), payment=(), usb=(), interest-cohort=()');

  // Safe baseline CSP that blocks plugin objects, base-tag hijack, and external form submission
  // without interfering with Google Fonts, Firebase Auth/Firestore, or blob:/data: media playback
  res.setHeader('Content-Security-Policy', "object-src 'none'; base-uri 'self'; form-action 'self';");

  // Cross-origin isolation header allowing media downloads to stream safely
  res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');

  next();
}

/**
 * Marks dynamic API responses as strictly private and non-cacheable by shared proxies/CDNs
 * so one user's requests or metadata can never leak to another user.
 */
export function applyPrivateNoStoreHeaders(res: any): void {
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, private');
  res.setHeader('Pragma', 'no-cache');
  res.setHeader('Expires', '0');
}

/**
 * Strict Origin-Checked CORS helper (replaces wildcard '*').
 * Permits same-origin requests, official production domains, AI Studio preview hosts,
 * and local development hosts; silently omits CORS headers for untrusted foreign origins.
 */
export function isAllowedOrigin(origin: string | undefined, req?: any): boolean {
  if (!origin || typeof origin !== 'string') return false;
  let parsed: URL;
  try {
    parsed = new URL(origin);
  } catch {
    return false;
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return false;

  const hostHeaderRaw = String(req?.headers?.['x-forwarded-host'] || req?.headers?.host || '').split(',')[0].trim().toLowerCase();
  const originHost = parsed.host.toLowerCase();
  const originHostname = parsed.hostname.toLowerCase();

  if (hostHeaderRaw && originHost === hostHeaderRaw) return true;
  if (originHostname === 'localhost' || originHostname === '127.0.0.1') return true;
  if (originHostname === 'downloader-zero.vercel.app' || originHostname.endsWith('.downloader-zero.vercel.app')) return true;
  if (parsed.protocol === 'https:' && originHostname.endsWith('.run.app')) return true;

  const extraOrigins = (typeof process !== 'undefined' && process.env?.ALLOWED_ORIGINS) || '';
  if (extraOrigins) {
    const allowedList = extraOrigins.split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);
    if (allowedList.includes(origin.toLowerCase()) || allowedList.includes(originHostname)) return true;
  }
  return false;
}

export function applySafeCorsHeaders(
  req: any,
  res: any,
  methods = 'GET, POST, OPTIONS',
  headers = 'Content-Type'
): void {
  res.setHeader('Vary', 'Origin');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');

  const origin = typeof req?.headers?.origin === 'string' ? req.headers.origin : undefined;
  if (origin && isAllowedOrigin(origin, req)) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Access-Control-Allow-Methods', methods);
    res.setHeader('Access-Control-Allow-Headers', headers);
  }
}

// ============================================================================
// ANTI-VIRUS / ANTI-MALWARE FILE & STREAM SHIELD
// ============================================================================

const DANGEROUS_EXTENSIONS = new Set([
  'exe', 'scr', 'bat', 'cmd', 'vbs', 'vbe', 'js', 'jse', 'wsf', 'wsh',
  'ps1', 'psm1', 'psd1', 'hta', 'jar', 'msi', 'msp', 'mst', 'com', 'pif',
  'cpl', 'reg', 'dll', 'sys', 'drv', 'ocx', 'sh', 'bash', 'zsh', 'elf',
  'lnk', 'inf', 'sct', 'chm', 'vb', 'msc', 'appimage', 'run', 'scf', 'gadget'
]);

const DANGEROUS_CONTENT_TYPES = [
  'application/x-msdownload',
  'application/x-msdos-program',
  'application/x-dosexec',
  'application/x-executable',
  'application/x-elf',
  'application/x-mach-binary',
  'application/x-sh',
  'application/x-shellscript',
  'application/x-bat',
  'application/x-csh',
  'application/x-msi',
  'application/x-ms-shortcut',
  'application/java-archive',
  'application/vnd.microsoft.portable-executable',
  'application/x-silverlight-app',
  'application/hta',
  'text/javascript',
  'application/javascript',
  'image/svg+xml'
];

/**
 * Checks if a filename carries a dangerous executable/script extension (including double-extension disguises).
 */
export function isDangerousFileExtension(filename?: string): boolean {
  if (!filename || typeof filename !== 'string') return false;
  const clean = filename.replace(/[\0\x00-\x1f]/g, '').split(/[\\/]/).pop()?.toLowerCase().trim() || '';
  if (!clean) return false;
  const parts = clean.split('.');
  if (parts.length < 2) return false;
  const lastExt = parts[parts.length - 1];
  if (DANGEROUS_EXTENSIONS.has(lastExt)) return true;
  // Also catch double-extension tricks like "video.exe.mp4" or "song.bat.zip"
  if (parts.length >= 3) {
    const prevExt = parts[parts.length - 2];
    if (DANGEROUS_EXTENSIONS.has(prevExt) && !['zip', 'rar', '7z', 'gz'].includes(lastExt)) {
      return true;
    }
  }
  return false;
}

/**
 * Checks if an upstream HTTP Content-Type indicates an executable, script, or active XSS payload.
 */
export function isDangerousContentType(contentType?: string): boolean {
  if (!contentType || typeof contentType !== 'string') return false;
  const ct = contentType.split(';')[0].trim().toLowerCase();
  if (!ct) return false;
  return DANGEROUS_CONTENT_TYPES.some((bad) => ct === bad || ct.startsWith(bad));
}

/**
 * Inspects the opening bytes of a streamed file for native executable/script malware signatures.
 */
export function detectMalwareSignature(chunk: Uint8Array, filename?: string): { blocked: boolean; reason?: string } {
  if (!chunk || chunk.length < 2) return { blocked: false };

  // 1. Windows PE executable ("MZ")
  if (chunk[0] === 0x4d && chunk[1] === 0x5a) {
    return { blocked: true, reason: 'Berkas diblokir: terdeteksi signature eksekutabel berbahaya (PE/EXE).' };
  }

  if (chunk.length >= 4) {
    // 2. Linux ELF executable (0x7F 'E' 'L' 'F')
    if (chunk[0] === 0x7f && chunk[1] === 0x45 && chunk[2] === 0x4c && chunk[3] === 0x46) {
      return { blocked: true, reason: 'Berkas diblokir: terdeteksi signature eksekutabel berbahaya (ELF).' };
    }
    // 3. macOS Mach-O / Java Class binary headers
    const b0 = chunk[0], b1 = chunk[1], b2 = chunk[2], b3 = chunk[3];
    const isMachO =
      (b0 === 0xfe && b1 === 0xed && b2 === 0xfa && (b3 === 0xce || b3 === 0xcf)) ||
      ((b0 === 0xce || b0 === 0xcf) && b1 === 0xfa && b2 === 0xed && b3 === 0xfe) ||
      (b0 === 0xca && b1 === 0xfe && b2 === 0xba && b3 === 0xbe);
    if (isMachO) {
      return { blocked: true, reason: 'Berkas diblokir: terdeteksi signature biner eksekutabel/kelas berbahaya.' };
    }
  }

  // 4. Shell shebang script ("#!") masquerading as media/document
  const ext = (filename?.split('.').pop() || '').toLowerCase();
  if (chunk[0] === 0x23 && chunk[1] === 0x21 && !['txt', 'md', 'srt'].includes(ext)) {
    return { blocked: true, reason: 'Berkas diblokir: terdeteksi skrip eksekutabel.' };
  }

  return { blocked: false };
}

/**
 * Validates that a URL written to activity logs is strictly http/https and free of control chars.
 */
export function sanitizePublicLogUrl(input?: string): string {
  if (!input || typeof input !== 'string') return '-';
  const clean = input.replace(/[\x00-\x1f\x7f]/g, '').trim().slice(0, 1000);
  if (!clean) return '-';
  if (!/^https?:\/\//i.test(clean)) return '-';
  return clean;
}

/**
 * Filename Sanitizer:
 * Completely neutralizes path traversal (../, ..\), null-bytes, command injection chars,
 * and preserves valid extensions.
 */
export function sanitizeFilename(input?: string, fallback = 'DownloaderZero_Media.mp4'): string {
  if (!input || typeof input !== 'string') return fallback;

  // 1. Remove null bytes and control chars
  let clean = input.replace(/\0/g, '').replace(/[\x00-\x1f\x7f-\x9f]/g, '');

  // 2. Strip path separators & traversal attempts
  clean = clean.replace(/\\/g, '/');
  clean = clean.split('/').pop() || fallback;
  clean = clean.replace(/\.\.+/g, '.');

  // 3. Keep only safe alphanumeric, dashes, dots, underscores
  clean = clean.replace(/[^a-zA-Z0-9._-]/g, '_');

  // 4. Prevent hidden file tricks (.bashrc, etc.)
  clean = clean.replace(/^\.+/, '');

  // 5. Neutralize dangerous executable/script extensions if ever passed through
  if (isDangerousFileExtension(clean)) {
    clean = `${clean}.blocked`;
  }

  // 6. Length limit (max 100 characters)
  if (clean.length > 100) {
    const dotIdx = clean.lastIndexOf('.');
    if (dotIdx > 0) {
      const ext = clean.slice(dotIdx);
      clean = clean.slice(0, 90) + ext;
    } else {
      clean = clean.slice(0, 100);
    }
  }

  return clean || fallback;
}

/**
 * Job ID Sanitizer:
 * Allows only alphanumeric and hyphens/underscores to prevent injection in third-party API calls.
 */
export function sanitizeJobId(id: string): string {
  if (!id || typeof id !== 'string') return '';
  return id.replace(/[^a-zA-Z0-9_\-]/g, '').slice(0, 80);
}
