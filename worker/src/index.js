import {
  cleanPlaylist,
  findFirstConvertvSample,
  isAllowedTargetUrl
} from './cleaner.js';

const DEFAULT_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const MAX_PLAYLIST_BYTES = 5 * 1024 * 1024;

function corsHeaders(extra = {}) {
  return {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, HEAD, OPTIONS',
    'Access-Control-Allow-Headers': '*',
    ...extra
  };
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

export default {
  async fetch(request) {
    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: corsHeaders() });
    }

    const reqUrl = new URL(request.url);

    if (reqUrl.pathname === '/' || reqUrl.pathname === '/health') {
      return new Response(
        JSON.stringify({
          ok: true,
          service: 'vietstream-adclean',
          usage: '/clean.m3u8?url=<encoded_m3u8_url>&ref=<encoded_referer>'
        }),
        {
          status: 200,
          headers: corsHeaders({ 'Content-Type': 'application/json; charset=utf-8' })
        }
      );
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
        'X-AdClean-Is-Master': String(cleaned.isMaster),
        'X-AdClean-Removed-Ads': String(cleaned.removedAds),
        'X-AdClean-Restored-Banners': String(cleaned.restoredBanners)
      })
    });
  }
};
