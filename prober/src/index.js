import { isAllowedTargetUrl } from '../../worker/src/cleaner.js';

const DEFAULT_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const MAX_BATCH = 45;
const CONCURRENCY = 6;

function parseTotalFromContentRange(cr) {
  const m = String(cr || '').match(/\/(\d+)\s*$/);
  return m ? parseInt(m[1], 10) || 0 : 0;
}

async function probeSizeOne(url) {
  if (!isAllowedTargetUrl(url)) return 0;
  // Fast path: HTTP HEAD
  {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 4500);
    try {
      const res = await fetch(url, {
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
      // fall through to Range 0-0 fallback
    } finally {
      clearTimeout(timer);
    }
  }

  // Fallback: 1-byte Range GET to read total size from Content-Range
  {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 4500);
    try {
      const res = await fetch(url, {
        method: 'GET',
        headers: { 'User-Agent': DEFAULT_UA, Accept: '*/*', Range: 'bytes=0-0' },
        redirect: 'follow',
        signal: controller.signal
      });
      const total = parseTotalFromContentRange(res.headers.get('content-range'));
      try {
        await res.body?.cancel();
      } catch {
        // ignore
      }
      if (total > 0) return total;
    } catch {
      // ignore
    } finally {
      clearTimeout(timer);
    }
  }
  return 0;
}

export async function probeBatchSizes(urls) {
  const list = Array.isArray(urls) ? urls.slice(0, MAX_BATCH) : [];
  const results = new Array(list.length).fill(0);
  let cursor = 0;

  async function worker() {
    while (cursor < list.length) {
      const idx = cursor++;
      results[idx] = await probeSizeOne(String(list[idx] || ''));
    }
  }

  const slots = Math.min(CONCURRENCY, list.length);
  await Promise.all(Array.from({ length: slots }, () => worker()));
  return results;
}

export default {
  async fetch(request, env) {
    const reqUrl = new URL(request.url);
    if (reqUrl.pathname === '/health') {
      return new Response(JSON.stringify({ ok: true, service: 'vietstream-head-prober' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' }
      });
    }
    if (request.method !== 'POST' || reqUrl.pathname !== '/head-batch') {
      return new Response('Not Found', { status: 404 });
    }
    const expected = String(env?.PROBER_TOKEN || '');
    const got = request.headers.get('x-prober-token') || '';
    if (!expected || got !== expected) {
      return new Response('Forbidden', { status: 403 });
    }
    let payload;
    try {
      payload = await request.json();
    } catch {
      return new Response('Bad Request', { status: 400 });
    }
    if (!Array.isArray(payload?.urls) || payload.urls.length > MAX_BATCH) {
      return new Response('Invalid urls batch', { status: 400 });
    }
    const sizes = await probeBatchSizes(payload.urls);
    return new Response(JSON.stringify({ sizes }), {
      status: 200,
      headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }
    });
  }
};
