import {
  cleanPlaylist,
  findFirstConvertvSample,
  isAllowedTargetUrl
} from './cleaner.js';
import { buildManifest, getStremioStreams } from './providers.js';

const DEFAULT_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const MAX_PLAYLIST_BYTES = 2 * 1024 * 1024;
const KV_TTL_SECONDS = 24 * 60 * 60; // 24 hours auto-expiry
const CLEAN_CACHE_TTL_SECONDS = 10 * 60; // 10 minutes cache for /clean.m3u8

function corsHeaders(extra = {}) {
  return {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, HEAD, POST, OPTIONS',
    'Access-Control-Allow-Headers': '*',
    ...extra
  };
}

async function sha256Hex(input, length = 24) {
  const bytes = new TextEncoder().encode(input);
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return [...new Uint8Array(digest)]
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('')
    .slice(0, length);
}

async function checkUrlExists(url, headers) {
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 3500);
      try {
        const res = await fetch(url, {
          method: attempt === 0 ? 'HEAD' : 'GET',
          headers: attempt === 0 ? headers : { ...headers, Range: 'bytes=0-1' },
          redirect: 'follow',
          cf: { cacheTtl: 0 },
          signal: controller.signal
        });
        if (res.ok || res.status === 206) return true;
        if (res.status !== 404 && res.status !== 403 && res.status < 500) return false;
      } finally {
        clearTimeout(timer);
      }
    } catch {
      // retry
    }
  }
  return false;
}

const K20_RELAY = 'https://stremio-k20-1k.jteamsoft.workers.dev/proxy-playlist.m3u8';

function isKkphimHost(url) {
  return /phim1280\.tv|kkphimplayer/i.test(url);
}

async function fetchViaKkphimRelay(targetUrl, referer, workerOrigin) {
  const ref = referer || 'https://kkphim2.com/';
  const relayUrl = `${K20_RELAY}?url=${encodeURIComponent(targetUrl)}&referer=${encodeURIComponent(ref)}&directSeg=1`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 7000);
  try {
    const res = await fetch(relayUrl, {
      method: 'GET',
      headers: { 'User-Agent': DEFAULT_UA, Accept: '*/*' },
      redirect: 'follow',
      signal: controller.signal
    });
    if (!res.ok) return null;
    const text = await res.text();
    if (!text || !text.trimStart().startsWith('#EXTM3U')) return null;

    // Rewrite nested relay sub-playlist links back to our own Worker origin
    const rewritten = text
      .split(/\r?\n/)
      .map((raw) => {
        const line = raw.trim();
        if (line.startsWith(K20_RELAY)) {
          try {
            const u = new URL(line);
            const inner = u.searchParams.get('url');
            const innerRef = u.searchParams.get('referer') || ref;
            if (inner && isAllowedTargetUrl(inner)) {
              return `${workerOrigin}/clean.m3u8?url=${encodeURIComponent(inner)}&ref=${encodeURIComponent(innerRef)}`;
            }
          } catch {
            // keep original line
          }
        }
        return raw;
      })
      .join('\n');

    return rewritten.endsWith('\n') ? rewritten : `${rewritten}\n`;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

async function fetchPlaylistWithRetry(targetUrl, referer) {
  const refererCandidates = [];
  if (referer && isAllowedTargetUrl(referer)) refererCandidates.push(referer);
  if (isKkphimHost(targetUrl)) {
    if (!refererCandidates.includes('https://kkphim2.com/')) refererCandidates.push('https://kkphim2.com/');
    if (!refererCandidates.includes('https://phimapi.com/')) refererCandidates.push('https://phimapi.com/');
  }
  if (!refererCandidates.length) refererCandidates.push('');

  let lastRes = null;
  let lastErr = null;
  const maxAttempts = isKkphimHost(targetUrl) ? 2 : 3;

  for (let i = 0; i < maxAttempts; i++) {
    const ref = refererCandidates[i % refererCandidates.length];
    const headers = {
      'User-Agent': DEFAULT_UA,
      Accept: '*/*'
    };
    if (ref) headers.Referer = ref;

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 6000);
    try {
      const res = await fetch(targetUrl, {
        method: 'GET',
        headers,
        redirect: 'follow',
        cf: { cacheTtl: 0 },
        signal: controller.signal
      });
      if (res.ok) return { res, headers };
      lastRes = res;
      if (res.status !== 404 && res.status !== 403 && res.status < 500) {
        return { res, headers };
      }
    } catch (err) {
      lastErr = err;
    } finally {
      clearTimeout(timer);
    }
  }
  return { res: lastRes, err: lastErr, headers: { 'User-Agent': DEFAULT_UA, Accept: '*/*' } };
}

async function handleStoreClean(request, reqUrl, env) {
  if (!env?.PLAYLIST_CACHE) {
    return new Response(JSON.stringify({ ok: false, error: 'KV store not configured' }), {
      status: 503,
      headers: corsHeaders({ 'Content-Type': 'application/json; charset=utf-8' })
    });
  }

  let payload;
  try {
    payload = await request.json();
  } catch {
    return new Response(JSON.stringify({ ok: false, error: 'Invalid JSON body' }), {
      status: 400,
      headers: corsHeaders({ 'Content-Type': 'application/json; charset=utf-8' })
    });
  }

  const targetUrl = typeof payload?.url === 'string' ? payload.url : '';
  const referer = typeof payload?.ref === 'string' ? payload.ref : '';
  const rawBody = typeof payload?.body === 'string' ? payload.body : '';
  const canRestoreConvertv = Boolean(payload?.canRestoreConvertv);

  if (!isAllowedTargetUrl(targetUrl)) {
    return new Response(JSON.stringify({ ok: false, error: 'Invalid target URL' }), {
      status: 400,
      headers: corsHeaders({ 'Content-Type': 'application/json; charset=utf-8' })
    });
  }

  if (rawBody.length > MAX_PLAYLIST_BYTES) {
    return new Response(JSON.stringify({ ok: false, error: 'Playlist too large' }), {
      status: 413,
      headers: corsHeaders({ 'Content-Type': 'application/json; charset=utf-8' })
    });
  }

  if (!rawBody.trimStart().startsWith('#EXTM3U')) {
    return new Response(JSON.stringify({ ok: false, error: 'Body is not an HLS playlist (#EXTM3U)' }), {
      status: 415,
      headers: corsHeaders({ 'Content-Type': 'application/json; charset=utf-8' })
    });
  }

  const cleaned = cleanPlaylist(rawBody, {
    playlistUrl: targetUrl,
    workerOrigin: reqUrl.origin,
    referer,
    canRestoreConvertv
  });

  const id = await sha256Hex(`${targetUrl}|${canRestoreConvertv ? '1' : '0'}`, 24);
  await env.PLAYLIST_CACHE.put(`p:${id}`, cleaned.body, {
    expirationTtl: KV_TTL_SECONDS
  });

  return new Response(
    JSON.stringify({
      ok: true,
      id,
      playUrl: `${reqUrl.origin}/p/${id}.m3u8`,
      removedAds: cleaned.removedAds,
      restoredBanners: cleaned.restoredBanners
    }),
    {
      status: 200,
      headers: corsHeaders({ 'Content-Type': 'application/json; charset=utf-8' })
    }
  );
}

async function handleServeStored(id, env) {
  if (!env?.PLAYLIST_CACHE || !/^[a-f0-9]{16,32}$/.test(id)) {
    return new Response('Not Found', { status: 404, headers: corsHeaders() });
  }
  const body = await env.PLAYLIST_CACHE.get(`p:${id}`);
  if (!body) {
    return new Response('Playlist expired or not found', {
      status: 404,
      headers: corsHeaders()
    });
  }
  return new Response(body, {
    status: 200,
    headers: corsHeaders({
      'Content-Type': 'application/vnd.apple.mpegurl; charset=utf-8',
      'Cache-Control': 'public, max-age=3600',
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': 'sandbox'
    })
  });
}

export default {
  async fetch(request, env) {
    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: corsHeaders() });
    }

    const reqUrl = new URL(request.url);

    if (reqUrl.pathname === '/' || reqUrl.pathname === '/health') {
      return new Response(
        JSON.stringify({
          ok: true,
          service: 'vietstream-adclean',
          manifest: `${reqUrl.origin}/manifest.json`,
          endpoints: [
            'GET /manifest.json',
            'GET /stream/:type/:id.json',
            'POST /clean',
            'GET /p/<id>.m3u8',
            'GET /clean.m3u8?url=...&ref=...'
          ]
        }),
        {
          status: 200,
          headers: corsHeaders({ 'Content-Type': 'application/json; charset=utf-8' })
        }
      );
    }

    if (reqUrl.pathname === '/manifest.json') {
      return new Response(JSON.stringify(buildManifest()), {
        status: 200,
        headers: corsHeaders({
          'Content-Type': 'application/json; charset=utf-8',
          'Cache-Control': 'public, max-age=300'
        })
      });
    }

    const streamMatch = reqUrl.pathname.match(/^\/stream\/(movie|series)\/(.+)\.json$/i);
    if (streamMatch) {
      const type = streamMatch[1].toLowerCase();
      const rawId = streamMatch[2];
      const streams = await getStremioStreams(type, rawId, reqUrl.origin, env?.TMDB_API_KEY || '');
      return new Response(JSON.stringify({ streams }), {
        status: 200,
        headers: corsHeaders({
          'Content-Type': 'application/json; charset=utf-8',
          'Cache-Control': 'public, max-age=120'
        })
      });
    }

    if (reqUrl.pathname === '/clean' && request.method === 'POST') {
      return handleStoreClean(request, reqUrl, env);
    }

    const storedMatch = reqUrl.pathname.match(/^\/p\/([a-f0-9]{16,32})\.m3u8$/);
    if (storedMatch && (request.method === 'GET' || request.method === 'HEAD')) {
      return handleServeStored(storedMatch[1], env);
    }

    if (reqUrl.pathname !== '/clean.m3u8') {
      return new Response('Not Found', { status: 404, headers: corsHeaders() });
    }

    const targetUrl = reqUrl.searchParams.get('url') || '';
    const referer = reqUrl.searchParams.get('ref') || '';

    if (!isAllowedTargetUrl(targetUrl)) {
      return new Response('Invalid or disallowed target URL', {
        status: 400,
        headers: corsHeaders()
      });
    }

    // Check KV cache for previously cleaned playlist
    let kvCacheKey = null;
    if (env?.PLAYLIST_CACHE) {
      kvCacheKey = `c:${await sha256Hex(`${reqUrl.origin}|${targetUrl}|${referer}`, 24)}`;
      const cached = await env.PLAYLIST_CACHE.get(kvCacheKey);
      if (cached) {
        return new Response(cached, {
          status: 200,
          headers: corsHeaders({
            'Content-Type': 'application/vnd.apple.mpegurl; charset=utf-8',
            'Cache-Control': 'public, max-age=300',
            'X-Content-Type-Options': 'nosniff',
            'X-AdClean-Cache': 'HIT'
          })
        });
      }
    }

    const { res: upstreamRes, err: upstreamErr, headers: upstreamHeaders } =
      await fetchPlaylistWithRetry(targetUrl, referer);

    if (!upstreamRes) {
      // Network failure from edge: redirect client directly to origin stream so playback still works
      return new Response(null, {
        status: 302,
        headers: corsHeaders({
          Location: targetUrl,
          'X-AdClean-Fallback': `network:${upstreamErr?.message || 'error'}`
        })
      });
    }

    if (!upstreamRes.ok) {
      // Tier 2: When KKPhim geo-blocks edge IP (403/404), fetch ad-free playlist via relay & cache in KV
      if ((upstreamRes.status === 403 || upstreamRes.status === 404) && isKkphimHost(targetUrl)) {
        const relayBody = await fetchViaKkphimRelay(targetUrl, referer, reqUrl.origin);
        if (relayBody) {
          if (env?.PLAYLIST_CACHE && kvCacheKey) {
            await env.PLAYLIST_CACHE.put(kvCacheKey, relayBody, {
              expirationTtl: CLEAN_CACHE_TTL_SECONDS
            });
          }
          return new Response(relayBody, {
            status: 200,
            headers: corsHeaders({
              'Content-Type': 'application/vnd.apple.mpegurl; charset=utf-8',
              'Cache-Control': 'public, max-age=300',
              'X-Content-Type-Options': 'nosniff',
              'X-AdClean-Cache': 'MISS',
              'X-AdClean-Mode': 'relay'
            })
          });
        }
      }
      // Tier 3: Redirect client directly so playback never breaks
      if (upstreamRes.status === 403 || upstreamRes.status === 404) {
        return new Response(null, {
          status: 302,
          headers: corsHeaders({
            Location: targetUrl,
            'X-AdClean-Fallback': `upstream-${upstreamRes.status}`
          })
        });
      }
      return new Response(`Upstream returned HTTP ${upstreamRes.status}`, {
        status: upstreamRes.status,
        headers: corsHeaders()
      });
    }

    const contentLength = Number(upstreamRes.headers.get('content-length') || '0');
    if (contentLength > MAX_PLAYLIST_BYTES) {
      return new Response('Payload too large for HLS playlist', {
        status: 413,
        headers: corsHeaders()
      });
    }

    const rawText = await upstreamRes.text();
    if (rawText.length > MAX_PLAYLIST_BYTES) {
      return new Response('Payload too large for HLS playlist', {
        status: 413,
        headers: corsHeaders()
      });
    }

    if (!rawText.trimStart().startsWith('#EXTM3U')) {
      return new Response('Upstream response is not an HLS playlist (#EXTM3U)', {
        status: 415,
        headers: corsHeaders()
      });
    }

    const effectiveUrl = upstreamRes.url || targetUrl;
    const convertvSample = findFirstConvertvSample(rawText, effectiveUrl);
    const canRestoreConvertv = convertvSample
      ? await checkUrlExists(convertvSample, upstreamHeaders)
      : false;

    const cleaned = cleanPlaylist(rawText, {
      playlistUrl: effectiveUrl,
      workerOrigin: reqUrl.origin,
      referer,
      canRestoreConvertv
    });

    if (env?.PLAYLIST_CACHE && kvCacheKey) {
      await env.PLAYLIST_CACHE.put(kvCacheKey, cleaned.body, {
        expirationTtl: CLEAN_CACHE_TTL_SECONDS
      });
    }

    return new Response(cleaned.body, {
      status: 200,
      headers: corsHeaders({
        'Content-Type': 'application/vnd.apple.mpegurl; charset=utf-8',
        'Cache-Control': 'public, max-age=300',
        'X-Content-Type-Options': 'nosniff',
        'X-AdClean-Cache': 'MISS',
        'X-AdClean-Is-Master': String(cleaned.isMaster),
        'X-AdClean-Removed-Ads': String(cleaned.removedAds),
        'X-AdClean-Restored-Banners': String(cleaned.restoredBanners)
      })
    });
  }
};
