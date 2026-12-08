import {
  cleanPlaylist,
  findFirstConvertvSample,
  isAllowedTargetUrl
} from './cleaner.js';
import { buildManifest, getStremioStreams, isYanPlayerHost } from './providers.js';
import {
  buildMetaFixManifest,
  fetchWrappedNuvioCatalogManifest,
  proxyNuvioCatalogPath,
  resolveSeriesMetaFix
} from './metafix.js';

const DEFAULT_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const MAX_PLAYLIST_BYTES = 2 * 1024 * 1024;
const KV_TTL_SECONDS = 24 * 60 * 60; // 24 hours auto-expiry
const CLEAN_CACHE_TTL_SECONDS = 10 * 60; // 10 minutes cache for /clean.m3u8
const YAN_CACHE_TTL_SECONDS = 30 * 60; // 30 minutes cache for /yan.m3u8 (exact BYTERANGE playlist)
const DIRECT_BYTERANGE_PROBE_LEN = 67108864; // Used only for 206 Range probe (never emitted to players!)
const HEAD_PROBER_URL = 'https://vietstream-head-prober.vietstream-adclean.workers.dev/head-batch';
const HEAD_BATCH_SIZE = 42;
const MAX_HEAD_BATCHES = 24; // up to 1,008 segments (~100 min compilation)

export function extractYanMediaUrl(html, playerUrl) {
  const text = String(html || '');
  if (text.trimStart().startsWith('#EXTM3U')) return playerUrl;

  // Type 3 (o2 4K/1080): <div id="player" data-stream="https://.../stream">
  const ds = text.match(/\bdata-stream="([^"]+)"/i);
  if (ds) {
    try {
      return new URL(ds[1], playerUrl).href;
    } catch {
      return ds[1];
    }
  }

  // Type 2 (/embed/<uuid> 1080+): `https://.../file/<uuid>/master.m3u8?storage=${storage}`
  const tpl = text.match(/`([^`]+\/file\/[^`]+\/master\.m3u8[^`]*)`/i);
  if (tpl) {
    return tpl[1].replace(/\$\{storage\}/g, 'drive');
  }

  // Type 1 (o1 1080-): var cccc = "https://.../stream/m3u8/<uuid>.m3u8"
  const direct = text.match(/["'](https?:\/\/[^"'\s${}]+\.m3u8(?:\?[^"'\s${}]*)?)["']/i);
  if (direct) return direct[1];

  return null;
}

export function findMpegTsOffsetStrict(bytes) {
  if (!bytes || bytes.length < 377) return -1;
  for (let i = 0; i <= bytes.length - 377; i++) {
    if (bytes[i] === 0x47 && bytes[i + 188] === 0x47 && bytes[i + 376] === 0x47) {
      return i;
    }
  }
  return -1;
}

export function findMpegTsOffset(bytes) {
  const idx = findMpegTsOffsetStrict(bytes);
  return idx >= 0 ? idx : 0;
}

async function signSegUrl(segUrl, off, env) {
  const secret = String(env?.TMDB_API_KEY || 'vietstream-yan-sig');
  return sha256Hex(`${secret}|${off}|${segUrl}`, 20);
}

async function probeYanSegmentOffset(segUrl, referer) {
  const headers = { 'User-Agent': DEFAULT_UA, Range: 'bytes=0-4095' };
  if (referer) headers.Referer = referer;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 6000);
  try {
    const res = await fetch(segUrl, { method: 'GET', headers, redirect: 'follow', signal: controller.signal });
    if (!res.ok && res.status !== 206) return 0;
    const buf = new Uint8Array(await res.arrayBuffer());
    return findMpegTsOffset(buf);
  } catch {
    return 0;
  } finally {
    clearTimeout(timer);
  }
}

async function probeYanDirectByterange(segUrls, tsOffset) {
  if (!tsOffset || tsOffset <= 0 || !Array.isArray(segUrls) || !segUrls.length) return false;
  const firstSeg = segUrls[0];
  const extraSamples = [];
  if (segUrls.length >= 2 && segUrls[1] !== firstSeg) extraSamples.push(segUrls[1]);
  const lastSeg = segUrls[segUrls.length - 1];
  if (segUrls.length >= 3 && lastSeg !== firstSeg && !extraSamples.includes(lastSeg)) {
    extraSamples.push(lastSeg);
  }

  // 1. Verify upstream honors direct (Referer-less) RFC 8216 BYTERANGE 206 request
  const checkRange = async () => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5000);
    try {
      const endByte = tsOffset + DIRECT_BYTERANGE_PROBE_LEN - 1;
      const res = await fetch(firstSeg, {
        method: 'GET',
        headers: { 'User-Agent': DEFAULT_UA, Range: `bytes=${tsOffset}-${endByte}` },
        redirect: 'follow',
        signal: controller.signal
      });
      const cr = res.headers.get('content-range') || '';
      const ok = res.status === 206 && new RegExp(`^bytes\\s+${tsOffset}-`, 'i').test(cr);
      try {
        await res.body?.cancel();
      } catch {
        // ignore cancel errors
      }
      return ok;
    } catch {
      return false;
    } finally {
      clearTimeout(timer);
    }
  };

  // 2. Verify sampled segments share the exact same fake-PNG header offset (Referer-less)
  const checkSameOffset = async (u) => (await probeYanSegmentOffset(u, '')) === tsOffset;

  const results = await Promise.all([checkRange(), ...extraSamples.map(checkSameOffset)]);
  return results.every(Boolean);
}

async function probeSingleHeadSize(segUrl) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 4500);
  try {
    const res = await fetch(segUrl, {
      method: 'HEAD',
      headers: { 'User-Agent': DEFAULT_UA, Accept: '*/*' },
      redirect: 'follow',
      signal: controller.signal
    });
    if (res.ok) {
      const cl = parseInt(res.headers.get('content-length') || '0', 10);
      if (cl > 0) return cl;
    }
  } catch {
    // ignore
  } finally {
    clearTimeout(timer);
  }
  return 0;
}

async function probeAllSegmentSizes(segUrls, env) {
  if (!Array.isArray(segUrls) || !segUrls.length) return [];
  const proberToken = String(env?.PROBER_TOKEN || '');
  const proberUrl = String(env?.PROBER_URL || HEAD_PROBER_URL);

  // Use companion head-prober worker via Service Binding (avoids Cloudflare 1042 same-account workers.dev block)
  if ((env?.HEAD_PROBER || proberToken) && segUrls.length > 0 && segUrls.length <= HEAD_BATCH_SIZE * MAX_HEAD_BATCHES) {
    const batches = [];
    for (let i = 0; i < segUrls.length; i += HEAD_BATCH_SIZE) {
      batches.push(segUrls.slice(i, i + HEAD_BATCH_SIZE));
    }
    const batchResults = await Promise.all(
      batches.map(async (chunk) => {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 9000);
        try {
          const fetcher = env?.HEAD_PROBER ? env.HEAD_PROBER.fetch.bind(env.HEAD_PROBER) : fetch;
          const res = await fetcher(proberUrl, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'X-Prober-Token': proberToken
            },
            body: JSON.stringify({ urls: chunk }),
            signal: controller.signal
          });
          if (!res.ok) return new Array(chunk.length).fill(0);
          const data = await res.json();
          if (Array.isArray(data?.sizes) && data.sizes.length === chunk.length) {
            return data.sizes.map((n) => (Number.isFinite(n) && n > 0 ? Math.trunc(n) : 0));
          }
          return new Array(chunk.length).fill(0);
        } catch {
          return new Array(chunk.length).fill(0);
        } finally {
          clearTimeout(timer);
        }
      })
    );
    return batchResults.flat();
  }

  // Fallback for small playlists (e.g. unit tests or <= 35 segments) without companion prober
  if (segUrls.length <= 35) {
    const out = new Array(segUrls.length).fill(0);
    let cursor = 0;
    async function runSlot() {
      while (cursor < segUrls.length) {
        const idx = cursor++;
        out[idx] = await probeSingleHeadSize(segUrls[idx]);
      }
    }
    await Promise.all(Array.from({ length: Math.min(6, segUrls.length) }, () => runSlot()));
    return out;
  }

  return new Array(segUrls.length).fill(0);
}

async function handleYanPlaylist(reqUrl, env) {
  const srcUrl = reqUrl.searchParams.get('src') || '';
  const referer = reqUrl.searchParams.get('ref') || 'https://yanhh3d.you/';
  if (!isAllowedTargetUrl(srcUrl) || !isYanPlayerHost(srcUrl)) {
    return new Response('Invalid YanHH3D player URL', { status: 400, headers: corsHeaders() });
  }

  let kvKey = null;
  const bypassCache = reqUrl.searchParams.get('nocache') === '1';
  if (env?.PLAYLIST_CACHE && !bypassCache) {
    kvKey = `y3:${await sha256Hex(`${reqUrl.origin}|${srcUrl}`, 24)}`;
    const cached = await env.PLAYLIST_CACHE.get(kvKey);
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

  const pHeaders = { 'User-Agent': DEFAULT_UA, Accept: 'text/html,*/*' };
  if (referer && isAllowedTargetUrl(referer)) pHeaders.Referer = referer;

  const pRes = await fetch(srcUrl, { method: 'GET', headers: pHeaders, redirect: 'follow' });
  if (!pRes.ok) {
    return new Response(`YanHH3D player returned HTTP ${pRes.status}`, { status: 502, headers: corsHeaders() });
  }
  const pText = await pRes.text();
  const effectivePlayerUrl = pRes.url || srcUrl;
  const mediaUrl = extractYanMediaUrl(pText, effectivePlayerUrl);
  if (!mediaUrl || !isAllowedTargetUrl(mediaUrl)) {
    return new Response('Could not extract YanHH3D HLS stream', { status: 502, headers: corsHeaders() });
  }

  let mediaText = pText;
  let effectiveMediaUrl = mediaUrl;
  if (!pText.trimStart().startsWith('#EXTM3U')) {
    const mHeaders = { 'User-Agent': DEFAULT_UA, Accept: '*/*', Referer: `${new URL(effectivePlayerUrl).origin}/` };
    const mRes = await fetch(mediaUrl, { method: 'GET', headers: mHeaders, redirect: 'follow' });
    if (!mRes.ok) {
      return new Response(`YanHH3D playlist returned HTTP ${mRes.status}`, { status: 502, headers: corsHeaders() });
    }
    mediaText = await mRes.text();
    effectiveMediaUrl = mRes.url || mediaUrl;
  }

  if (!mediaText.trimStart().startsWith('#EXTM3U')) {
    return new Response('YanHH3D upstream is not #EXTM3U', { status: 415, headers: corsHeaders() });
  }

  const lines = mediaText.split(/\r?\n/);
  const mediaOriginRef = `${new URL(effectiveMediaUrl).origin}/`;
  const allSegUrls = [];
  for (const raw of lines) {
    const ln = raw.trim();
    if (ln && !ln.startsWith('#')) {
      try {
        allSegUrls.push(new URL(ln, effectiveMediaUrl).href);
      } catch {
        allSegUrls.push(ln);
      }
    }
  }
  const firstSegAbs = allSegUrls[0] || null;

  const tsOffset = firstSegAbs ? await probeYanSegmentOffset(firstSegAbs, mediaOriginRef) : 0;
  const canDirectByterange =
    tsOffset > 0 ? await probeYanDirectByterange(allSegUrls, tsOffset) : false;
  // IMPORTANT: FFmpeg/libmpv hangs across segments if #EXT-X-BYTERANGE length exceeds actual file size.
  // Always resolve exact Content-Length per segment and emit exact (Content-Length - tsOffset)@tsOffset!
  const segSizes = canDirectByterange ? await probeAllSegmentSizes(allSegUrls, env) : [];
  let exactCount = 0;
  for (const sz of segSizes) {
    if (sz > tsOffset) exactCount++;
  }
  const hasAnyExactByterange = exactCount > 0;

  const outLines = [];
  let hasVersionTag = false;
  let segIdx = 0;
  for (const raw of lines) {
    const ln = raw.trim();
    if (!ln) continue;
    if (ln.startsWith('#')) {
      if (hasAnyExactByterange && /^#EXT-X-VERSION:/i.test(ln)) {
        hasVersionTag = true;
        const ver = parseInt(ln.split(':')[1] || '3', 10) || 3;
        outLines.push(`#EXT-X-VERSION:${Math.max(4, ver)}`);
      } else {
        outLines.push(ln);
      }
    } else {
      let absSeg = ln;
      try {
        absSeg = new URL(ln, effectiveMediaUrl).href;
      } catch {
        // keep
      }
      const totalSize = segSizes[segIdx] || 0;
      segIdx++;
      if (canDirectByterange && totalSize > tsOffset) {
        outLines.push(`#EXT-X-BYTERANGE:${totalSize - tsOffset}@${tsOffset}`);
        outLines.push(absSeg);
      } else if (tsOffset > 0 || /\.png(?:[?#]|$)/i.test(absSeg)) {
        const sig = await signSegUrl(absSeg, tsOffset, env);
        outLines.push(
          `${reqUrl.origin}/seg.ts?u=${encodeURIComponent(absSeg)}&off=${tsOffset}&sig=${sig}&f=.ts`
        );
      } else {
        outLines.push(absSeg);
      }
    }
  }
  if (hasAnyExactByterange && !hasVersionTag && outLines[0] === '#EXTM3U') {
    outLines.splice(1, 0, '#EXT-X-VERSION:4');
  }

  const yanMode = hasAnyExactByterange
    ? 'direct-byterange-exact'
    : tsOffset > 0
      ? 'proxy-seg'
      : 'direct-clean';

  const finalBody = outLines.join('\n') + '\n';
  if (env?.PLAYLIST_CACHE && !kvKey) {
    kvKey = `y3:${await sha256Hex(`${reqUrl.origin}|${srcUrl}`, 24)}`;
  }
  if (env?.PLAYLIST_CACHE && kvKey) {
    await env.PLAYLIST_CACHE.put(kvKey, finalBody, { expirationTtl: YAN_CACHE_TTL_SECONDS });
  }

  return new Response(finalBody, {
    status: 200,
    headers: corsHeaders({
      'Content-Type': 'application/vnd.apple.mpegurl; charset=utf-8',
      'Cache-Control': 'public, max-age=300',
      'X-Content-Type-Options': 'nosniff',
      'X-AdClean-Cache': 'MISS',
      'X-Yan-Ts-Offset': String(tsOffset),
      'X-Yan-Mode': yanMode,
      'X-Yan-Exact-Count': `${exactCount}/${allSegUrls.length}`
    })
  });
}

async function handleYanSegment(request, reqUrl, env) {
  const segUrl = reqUrl.searchParams.get('u') || '';
  const rawOff = reqUrl.searchParams.get('off') || '0';
  const isAuto = rawOff === 'auto';
  const off = isAuto ? 0 : Math.max(0, Math.min(8192, parseInt(rawOff, 10) || 0));
  const sigOffKey = isAuto ? 'auto' : off;
  const sig = reqUrl.searchParams.get('sig') || '';

  if (!isAllowedTargetUrl(segUrl)) {
    return new Response('Invalid segment URL', { status: 400, headers: corsHeaders() });
  }
  const expectedSig = await signSegUrl(segUrl, sigOffKey, env);
  if (!sig || sig !== expectedSig) {
    return new Response('Forbidden', { status: 403, headers: corsHeaders() });
  }

  const upstreamHeaders = { 'User-Agent': DEFAULT_UA, Accept: '*/*' };
  if (!isAuto && off > 0) upstreamHeaders.Range = `bytes=${off}-`;

  const res = await fetch(segUrl, {
    method: request.method === 'HEAD' ? 'HEAD' : 'GET',
    headers: upstreamHeaders,
    redirect: 'follow'
  });

  if (!res.ok && res.status !== 206) {
    return new Response(`Segment upstream HTTP ${res.status}`, { status: 502, headers: corsHeaders() });
  }

  const respHeaders = corsHeaders({
    'Content-Type': 'video/mp2t',
    'Cache-Control': 'public, max-age=3600',
    'X-Content-Type-Options': 'nosniff'
  });

  if (isAuto) {
    if (request.method === 'HEAD') {
      return new Response(null, { status: 200, headers: respHeaders });
    }
    let synced = false;
    let buf = new Uint8Array(0);
    const autoStripper = new TransformStream({
      transform(chunk, controller) {
        if (synced) {
          controller.enqueue(chunk);
          return;
        }
        const merged = new Uint8Array(buf.byteLength + chunk.byteLength);
        merged.set(buf, 0);
        merged.set(chunk, buf.byteLength);
        buf = merged;
        const found = findMpegTsOffsetStrict(buf);
        if (found >= 0) {
          synced = true;
          controller.enqueue(buf.subarray(found));
          buf = null;
        } else if (buf.byteLength >= 8192) {
          synced = true;
          controller.enqueue(buf);
          buf = null;
        }
      },
      flush(controller) {
        if (!synced && buf && buf.byteLength) {
          controller.enqueue(buf);
        }
      }
    });
    return new Response(res.body.pipeThrough(autoStripper), {
      status: 200,
      headers: respHeaders
    });
  }

  const cl = res.headers.get('content-length');
  if (res.status === 206 || off === 0) {
    if (cl) respHeaders['Content-Length'] = cl;
    return new Response(request.method === 'HEAD' ? null : res.body, {
      status: 200,
      headers: respHeaders
    });
  }

  // Upstream ignored Range and returned 200 OK: strip leading fake-PNG bytes via TransformStream
  if (cl) {
    const rem = Math.max(0, Number(cl) - off);
    respHeaders['Content-Length'] = String(rem);
  }
  if (request.method === 'HEAD') {
    return new Response(null, { status: 200, headers: respHeaders });
  }

  let skipped = 0;
  const stripper = new TransformStream({
    transform(chunk, controller) {
      if (skipped >= off) {
        controller.enqueue(chunk);
        return;
      }
      const need = off - skipped;
      if (chunk.byteLength <= need) {
        skipped += chunk.byteLength;
        return;
      }
      skipped = off;
      controller.enqueue(chunk.subarray(need));
    }
  });

  return new Response(res.body.pipeThrough(stripper), {
    status: 200,
    headers: respHeaders
  });
}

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
  async fetch(request, env, ctx) {
    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: corsHeaders() });
    }

    const reqUrl = new URL(request.url);

    if (reqUrl.pathname === '/' || reqUrl.pathname === '/health') {
      return new Response(
        JSON.stringify({
          ok: true,
          service: 'vietstream-adclean',
          version: buildManifest().version,
          manifest: `${reqUrl.origin}/manifest.json`,
          endpoints: [
            'GET /manifest.json',
            'GET /stream/:type/:id.json',
            'GET /meta-fix/manifest.json',
            'GET /meta-fix/meta/series/:id.json',
            'GET /nuvio-catalog/manifest.json',
            'GET /nuvio-catalog/catalog/:type/:id.json',
            'GET /nuvio-catalog/meta/:type/:id.json',
            'POST /clean',
            'GET /p/<id>.m3u8',
            'GET /clean.m3u8?url=...&ref=...',
            'GET /yan.m3u8?src=...&ref=...'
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

    if (reqUrl.pathname === '/nuvio-catalog/manifest.json') {
      const bypassCache = reqUrl.searchParams.get('nocache') === '1';
      const edgeCache = typeof caches !== 'undefined' ? caches.default : null;
      const cacheKey = new Request(`${reqUrl.origin}/nuvio-catalog/manifest.json`, { method: 'GET' });
      if (edgeCache && !bypassCache) {
        try {
          const hit = await edgeCache.match(cacheKey);
          if (hit) return new Response(hit.body, { status: hit.status, headers: hit.headers });
        } catch {
          // ignore
        }
      }
      const manifest = await fetchWrappedNuvioCatalogManifest();
      const resp = new Response(JSON.stringify(manifest), {
        status: 200,
        headers: corsHeaders({
          'Content-Type': 'application/json; charset=utf-8',
          'Cache-Control': 'public, max-age=3600'
        })
      });
      if (edgeCache && !bypassCache && Array.isArray(manifest.catalogs) && manifest.catalogs.length > 0) {
        try {
          const putPromise = edgeCache.put(cacheKey, resp.clone());
          if (ctx?.waitUntil) ctx.waitUntil(putPromise);
          else await putPromise;
        } catch {
          // ignore
        }
      }
      return resp;
    }

    if (reqUrl.pathname.startsWith('/nuvio-catalog/catalog/') || reqUrl.pathname.startsWith('/nuvio-catalog/meta/movie/')) {
      const subPath = reqUrl.pathname.slice('/nuvio-catalog'.length);
      const bypassCache = reqUrl.searchParams.get('nocache') === '1';
      const edgeCache = typeof caches !== 'undefined' ? caches.default : null;
      const cacheKey = new Request(`${reqUrl.origin}${reqUrl.pathname}${reqUrl.search}`, { method: 'GET' });
      if (edgeCache && !bypassCache) {
        try {
          const hit = await edgeCache.match(cacheKey);
          if (hit) {
            const headers = new Headers(hit.headers);
            headers.set('X-NuvioCat-Cache', 'HIT');
            return new Response(hit.body, { status: hit.status, headers });
          }
        } catch {
          // ignore
        }
      }
      const proxied = await proxyNuvioCatalogPath(subPath, reqUrl.search);
      const ttl = proxied.status === 200 ? (subPath.startsWith('/meta/') ? 3600 : 600) : 30;
      const resp = new Response(proxied.body, {
        status: proxied.status,
        headers: corsHeaders({
          'Content-Type': proxied.contentType,
          'Cache-Control': `public, max-age=${ttl}`,
          'X-NuvioCat-Cache': 'MISS'
        })
      });
      if (edgeCache && !bypassCache && proxied.status === 200) {
        try {
          const putPromise = edgeCache.put(cacheKey, resp.clone());
          if (ctx?.waitUntil) ctx.waitUntil(putPromise);
          else await putPromise;
        } catch {
          // ignore
        }
      }
      return resp;
    }

    if (reqUrl.pathname === '/meta-fix/manifest.json') {
      return new Response(JSON.stringify(buildMetaFixManifest()), {
        status: 200,
        headers: corsHeaders({
          'Content-Type': 'application/json; charset=utf-8',
          'Cache-Control': 'public, max-age=300'
        })
      });
    }

    const metaFixMatch = reqUrl.pathname.match(/^\/(?:meta-fix|nuvio-catalog)\/meta\/series\/(.+)\.json$/i);
    if (metaFixMatch) {
      const rawId = metaFixMatch[1];
      const bypassCache = reqUrl.searchParams.get('nocache') === '1';
      const edgeCache = typeof caches !== 'undefined' ? caches.default : null;
      const cacheKey = new Request(`${reqUrl.origin}/meta-fix/meta/series/${rawId}.json`, { method: 'GET' });

      if (edgeCache && !bypassCache) {
        try {
          const hit = await edgeCache.match(cacheKey);
          if (hit) {
            const headers = new Headers(hit.headers);
            headers.set('X-MetaFix-Cache', 'HIT');
            return new Response(hit.body, { status: hit.status, headers });
          }
        } catch {
          // ignore edge cache errors
        }
      }

      const { meta, mode } = await resolveSeriesMetaFix(
        rawId,
        env?.TMDB_API_KEY || '',
        env?.PLAYLIST_CACHE || null
      );
      if (!meta) {
        return new Response(JSON.stringify({ meta: null }), {
          status: 404,
          headers: corsHeaders({
            'Content-Type': 'application/json; charset=utf-8',
            'Cache-Control': 'public, max-age=60',
            'X-MetaFix-Cache': 'MISS',
            'X-MetaFix-Mode': mode
          })
        });
      }

      const videoCount = Array.isArray(meta.videos) ? meta.videos.length : 0;
      const ttl = videoCount > 0 ? 3600 : 120;
      const resp = new Response(JSON.stringify({ meta }), {
        status: 200,
        headers: corsHeaders({
          'Content-Type': 'application/json; charset=utf-8',
          'Cache-Control': `public, max-age=${ttl}`,
          'X-MetaFix-Cache': 'MISS',
          'X-MetaFix-Mode': mode,
          'X-MetaFix-Videos': String(videoCount)
        })
      });

      if (edgeCache && !bypassCache && videoCount > 0) {
        try {
          const putPromise = edgeCache.put(cacheKey, resp.clone());
          if (ctx?.waitUntil) ctx.waitUntil(putPromise);
          else await putPromise;
        } catch {
          // ignore edge cache write errors
        }
      }

      return resp;
    }

    const streamMatch = reqUrl.pathname.match(/^\/stream\/(movie|series)\/(.+)\.json$/i);
    if (streamMatch) {
      const type = streamMatch[1].toLowerCase();
      const rawId = streamMatch[2];
      const bypassCache = reqUrl.searchParams.get('nocache') === '1';
      const edgeCache = typeof caches !== 'undefined' ? caches.default : null;
      const cacheKey = new Request(`${reqUrl.origin}/stream/${type}/${rawId}.json`, { method: 'GET' });

      if (edgeCache && !bypassCache) {
        try {
          const hit = await edgeCache.match(cacheKey);
          if (hit) {
            const headers = new Headers(hit.headers);
            headers.set('X-Stream-Cache', 'HIT');
            return new Response(hit.body, { status: hit.status, headers });
          }
        } catch {
          // ignore edge cache errors
        }
      }

      const streams = await getStremioStreams(
        type,
        rawId,
        reqUrl.origin,
        env?.TMDB_API_KEY || '',
        env?.PLAYLIST_CACHE || null
      );
      const ttl = streams.length > 0 ? 600 : 30;
      const resp = new Response(JSON.stringify({ streams }), {
        status: 200,
        headers: corsHeaders({
          'Content-Type': 'application/json; charset=utf-8',
          'Cache-Control': `public, max-age=${ttl}`,
          'X-Stream-Cache': 'MISS'
        })
      });

      if (edgeCache && !bypassCache && streams.length > 0) {
        try {
          const putPromise = edgeCache.put(cacheKey, resp.clone());
          if (ctx?.waitUntil) ctx.waitUntil(putPromise);
          else await putPromise;
        } catch {
          // ignore edge cache write errors
        }
      }

      return resp;
    }

    if (reqUrl.pathname === '/clean' && request.method === 'POST') {
      return handleStoreClean(request, reqUrl, env);
    }

    const storedMatch = reqUrl.pathname.match(/^\/p\/([a-f0-9]{16,32})\.m3u8$/);
    if (storedMatch && (request.method === 'GET' || request.method === 'HEAD')) {
      return handleServeStored(storedMatch[1], env);
    }

    if (reqUrl.pathname === '/yan.m3u8') {
      return handleYanPlaylist(reqUrl, env);
    }

    if (reqUrl.pathname === '/seg.ts') {
      return handleYanSegment(request, reqUrl, env);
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
      kvCacheKey = `c2:${await sha256Hex(`${reqUrl.origin}|${targetUrl}|${referer}`, 24)}`;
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

    // Auto-unwrap fake-PNG disguised MPEG-TS segments (e.g. Phim4K / streamvsmov.com variable PNG header)
    let finalBody = cleaned.body;
    let fakePngStripped = false;
    if (!cleaned.isMaster) {
      const cleanedLines = cleaned.body.split(/\r?\n/);
      const firstSeg = cleanedLines.find((l) => l && !l.startsWith('#'));
      if (firstSeg && /\.(?:png|jpe?g|gif|webp|bmp)(?:[?#]|$)/i.test(firstSeg)) {
        const tsOff = await probeYanSegmentOffset(firstSeg, referer || `${new URL(effectiveUrl).origin}/`);
        if (tsOff > 0) {
          fakePngStripped = true;
          const rewrittenLines = [];
          for (const ln of cleanedLines) {
            if (!ln) continue;
            if (!ln.startsWith('#') && /\.(?:png|jpe?g|gif|webp|bmp)(?:[?#]|$)/i.test(ln)) {
              const sig = await signSegUrl(ln, 'auto', env);
              rewrittenLines.push(`${reqUrl.origin}/seg.ts?u=${encodeURIComponent(ln)}&off=auto&sig=${sig}&f=.ts`);
            } else {
              rewrittenLines.push(ln);
            }
          }
          finalBody = rewrittenLines.join('\n') + '\n';
        }
      }
    }

    if (env?.PLAYLIST_CACHE && kvCacheKey) {
      await env.PLAYLIST_CACHE.put(kvCacheKey, finalBody, {
        expirationTtl: CLEAN_CACHE_TTL_SECONDS
      });
    }

    return new Response(finalBody, {
      status: 200,
      headers: corsHeaders({
        'Content-Type': 'application/vnd.apple.mpegurl; charset=utf-8',
        'Cache-Control': 'public, max-age=300',
        'X-Content-Type-Options': 'nosniff',
        'X-AdClean-Cache': 'MISS',
        'X-AdClean-Is-Master': String(cleaned.isMaster),
        'X-AdClean-Removed-Ads': String(cleaned.removedAds),
        'X-AdClean-Restored-Banners': String(cleaned.restoredBanners),
        'X-AdClean-Unwrap-Png': String(fakePngStripped)
      })
    });
  }
};
