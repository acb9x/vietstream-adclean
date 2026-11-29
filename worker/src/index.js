import {
  cleanPlaylist,
  findFirstConvertvSample,
  isAllowedTargetUrl
} from './cleaner.js';

const DEFAULT_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const MAX_PLAYLIST_BYTES = 2 * 1024 * 1024;
const KV_TTL_SECONDS = 24 * 60 * 60; // 24 hours auto-expiry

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
  try {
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
    } finally {
      clearTimeout(timer);
    }
  } catch {
    return false;
  }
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
          endpoints: ['POST /clean', 'GET /p/<id>.m3u8', 'GET /clean.m3u8?url=...&ref=...']
        }),
        {
          status: 200,
          headers: corsHeaders({ 'Content-Type': 'application/json; charset=utf-8' })
        }
      );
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

    const upstreamHeaders = {
      'User-Agent': DEFAULT_UA,
      Accept: '*/*'
    };
    if (referer && isAllowedTargetUrl(referer)) {
      upstreamHeaders.Referer = referer;
      try {
        upstreamHeaders.Origin = new URL(referer).origin;
      } catch {
        // ignore invalid origin
      }
    }

    let upstreamRes;
    try {
      upstreamRes = await fetch(targetUrl, {
        method: 'GET',
        headers: upstreamHeaders,
        redirect: 'follow'
      });
    } catch (err) {
      return new Response(`Upstream fetch failed: ${err?.message || err}`, {
        status: 502,
        headers: corsHeaders()
      });
    }

    if (!upstreamRes.ok) {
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

    return new Response(cleaned.body, {
      status: 200,
      headers: corsHeaders({
        'Content-Type': 'application/vnd.apple.mpegurl; charset=utf-8',
        'Cache-Control': 'public, max-age=300',
        'X-Content-Type-Options': 'nosniff',
        'X-AdClean-Is-Master': String(cleaned.isMaster),
        'X-AdClean-Removed-Ads': String(cleaned.removedAds),
        'X-AdClean-Restored-Banners': String(cleaned.restoredBanners)
      })
    });
  }
};
