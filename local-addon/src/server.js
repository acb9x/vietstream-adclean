import http from 'node:http';
import { pathToFileURL } from 'node:url';

import {
  cleanPlaylist,
  findFirstConvertvSample,
  isAllowedTargetUrl
} from '../../worker/src/cleaner.js';
import { buildManifest, getStremioStreams, UA } from './providers.js';

const MAX_PLAYLIST_BYTES = 5 * 1024 * 1024;
const PLAYLIST_CACHE_TTL_MS = 10 * 60 * 1000;
const playlistCache = new Map();

function corsHeaders(extra = {}) {
  return {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, HEAD, OPTIONS',
    'Access-Control-Allow-Headers': '*',
    ...extra
  };
}

async function checkUrlExists(url, headers) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 4000);
  try {
    const res = await fetch(url, {
      method: 'HEAD',
      headers,
      redirect: 'follow',
      signal: controller.signal
    });
    return res.ok;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

async function handleCleanM3u8(reqUrl, origin) {
  const targetUrl = reqUrl.searchParams.get('url') || '';
  const referer = reqUrl.searchParams.get('ref') || '';

  if (!isAllowedTargetUrl(targetUrl)) {
    return {
      status: 400,
      headers: corsHeaders({ 'Content-Type': 'text/plain; charset=utf-8' }),
      body: 'Invalid or disallowed target URL'
    };
  }

  const cacheKey = `${origin}|${targetUrl}|${referer}`;
  const cached = playlistCache.get(cacheKey);
  if (cached && Date.now() - cached.ts < PLAYLIST_CACHE_TTL_MS) {
    return cached.resp;
  }

  const upstreamHeaders = { 'User-Agent': UA, Accept: '*/*' };
  if (referer && isAllowedTargetUrl(referer)) {
    upstreamHeaders.Referer = referer;
  }

  let upstreamRes;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 12000);
  try {
    upstreamRes = await fetch(targetUrl, {
      method: 'GET',
      headers: upstreamHeaders,
      redirect: 'follow',
      signal: controller.signal
    });
  } catch (err) {
    return {
      status: 502,
      headers: corsHeaders({ 'Content-Type': 'text/plain; charset=utf-8' }),
      body: `Upstream fetch failed: ${err?.message || err}`
    };
  } finally {
    clearTimeout(timer);
  }

  if (!upstreamRes.ok) {
    return {
      status: upstreamRes.status,
      headers: corsHeaders({ 'Content-Type': 'text/plain; charset=utf-8' }),
      body: `Upstream returned HTTP ${upstreamRes.status}`
    };
  }

  const rawText = await upstreamRes.text();
  if (rawText.length > MAX_PLAYLIST_BYTES) {
    return {
      status: 413,
      headers: corsHeaders({ 'Content-Type': 'text/plain; charset=utf-8' }),
      body: 'Payload too large'
    };
  }

  if (!rawText.trimStart().startsWith('#EXTM3U')) {
    return {
      status: 415,
      headers: corsHeaders({ 'Content-Type': 'text/plain; charset=utf-8' }),
      body: 'Upstream response is not an HLS playlist (#EXTM3U)'
    };
  }

  const effectiveUrl = upstreamRes.url || targetUrl;
  const convertvSample = findFirstConvertvSample(rawText, effectiveUrl);
  const canRestoreConvertv = convertvSample
    ? await checkUrlExists(convertvSample, upstreamHeaders)
    : false;

  const cleaned = cleanPlaylist(rawText, {
    playlistUrl: effectiveUrl,
    workerOrigin: origin,
    referer,
    canRestoreConvertv
  });

  const resp = {
    status: 200,
    headers: corsHeaders({
      'Content-Type': 'application/vnd.apple.mpegurl; charset=utf-8',
      'Cache-Control': 'public, max-age=300',
      'X-Content-Type-Options': 'nosniff',
      'X-AdClean-Removed-Ads': String(cleaned.removedAds),
      'X-AdClean-Restored-Banners': String(cleaned.restoredBanners)
    }),
    body: cleaned.body
  };

  if (playlistCache.size >= 200) {
    const firstKey = playlistCache.keys().next().value;
    playlistCache.delete(firstKey);
  }
  playlistCache.set(cacheKey, { ts: Date.now(), resp });
  return resp;
}

export async function handleAddonHttp({ method = 'GET', url = '/', origin = 'http://127.0.0.1:8788' }) {
  if (method === 'OPTIONS') {
    return { status: 204, headers: corsHeaders(), body: '' };
  }

  const reqUrl = new URL(url, origin);
  const p = reqUrl.pathname;

  if (p === '/' || p === '/health') {
    return {
      status: 200,
      headers: corsHeaders({ 'Content-Type': 'application/json; charset=utf-8' }),
      body: JSON.stringify({ ok: true, service: 'vietstream-local-addon', manifest: `${origin}/manifest.json` })
    };
  }

  if (p === '/manifest.json') {
    return {
      status: 200,
      headers: corsHeaders({ 'Content-Type': 'application/json; charset=utf-8' }),
      body: JSON.stringify(buildManifest())
    };
  }

  if (p === '/clean.m3u8') {
    return handleCleanM3u8(reqUrl, origin);
  }

  const streamMatch = p.match(/^\/stream\/(movie|series)\/(.+)\.json$/i);
  if (streamMatch) {
    const type = streamMatch[1].toLowerCase();
    const rawId = streamMatch[2];
    const streams = await getStremioStreams(type, rawId, origin);
    return {
      status: 200,
      headers: corsHeaders({
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'public, max-age=120'
      }),
      body: JSON.stringify({ streams })
    };
  }

  return {
    status: 404,
    headers: corsHeaders({ 'Content-Type': 'text/plain; charset=utf-8' }),
    body: 'Not Found'
  };
}

export function startServer(host = process.env.HOST || '127.0.0.1', port = Number(process.env.PORT || 8788)) {
  const server = http.createServer(async (req, res) => {
    try {
      const reqHost = req.headers.host || `${host}:${port}`;
      const origin = `http://${reqHost}`;
      const out = await handleAddonHttp({ method: req.method, url: req.url, origin });
      const bodyBuf = Buffer.isBuffer(out.body) ? out.body : Buffer.from(String(out.body ?? ''), 'utf8');
      const headers = { ...out.headers };
      if (out.status !== 204 && out.status !== 304) {
        headers['Content-Length'] = String(bodyBuf.length);
      }
      res.writeHead(out.status, headers);
      if (req.method === 'HEAD' || out.status === 204 || out.status === 304) {
        res.end();
      } else {
        res.end(bodyBuf);
      }
    } catch (err) {
      const errBuf = Buffer.from(`Internal error: ${err?.message || err}`, 'utf8');
      res.writeHead(
        500,
        corsHeaders({
          'Content-Type': 'text/plain; charset=utf-8',
          'Content-Length': String(errBuf.length)
        })
      );
      res.end(req.method === 'HEAD' ? undefined : errBuf);
    }
  });

  server.listen(port, host, () => {
    console.log(`[vietstream-local-addon] Listening on http://${host}:${port}/manifest.json`);
  });
  return server;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  startServer();
}
