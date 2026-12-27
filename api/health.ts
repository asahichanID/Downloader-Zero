import { applySafeCorsHeaders, applyPrivateNoStoreHeaders } from '../src/services/security.ts';

export default function handler(req: any, res: any) {
  applySafeCorsHeaders(req, res, 'GET, OPTIONS', 'Content-Type');
  applyPrivateNoStoreHeaders(res);
  res.setHeader('Content-Type', 'application/json');

  if (req.method === 'OPTIONS') {
    res.status(200).end();
    return;
  }

  res.status(200).json({
    status: 'online',
    service: 'DownloaderZero (DZ) Media Engine',
    version: '2026.1',
    platforms: ['youtube', 'tiktok', 'twitter', 'facebook', 'instagram', 'pinterest', 'spotify', 'terabox'],
    environment: 'vercel-serverless'
  });
}
