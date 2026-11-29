import test from 'node:test';
import assert from 'node:assert/strict';

import {
  cleanPlaylist,
  findFirstConvertvSample,
  isAllowedTargetUrl
} from '../src/cleaner.js';
import worker from '../src/index.js';

const WORKER_ORIGIN = 'https://vietstream-adclean.example.workers.dev';
const MASTER_URL = 'https://s6.kkphimplayer6.com/20250527/FdiIoih4/index.m3u8';
const MEDIA_URL = 'https://s6.kkphimplayer6.com/20250527/FdiIoih4/3500kb/hls/index.m3u8';
const REFERER = 'https://phimapi.com/';

test('rewrites master playlist variants to proxy clean.m3u8 with resolved URLs', () => {
  const master = [
    '#EXTM3U',
    '#EXT-X-STREAM-INF:PROGRAM-ID=1,BANDWIDTH=3500000,RESOLUTION=1920x1440',
    '3500kb/hls/index.m3u8'
  ].join('\n');

  const res = cleanPlaylist(master, {
    playlistUrl: MASTER_URL,
    workerOrigin: WORKER_ORIGIN,
    referer: REFERER
  });

  assert.equal(res.isMaster, true);
  assert.match(
    res.body,
    new RegExp(
      `^${WORKER_ORIGIN.replace(/\./g, '\\.')}/clean\\.m3u8\\?url=${encodeURIComponent(MEDIA_URL).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}&ref=${encodeURIComponent(REFERER).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`,
      'm'
    )
  );
});

test('removes KKPhim /v9/ full-screen ad block and restores convertv9 banner segments to clean root', () => {
  const media = [
    '#EXTM3U',
    '#EXT-X-VERSION:3',
    '#EXT-X-TARGETDURATION:8',
    '#EXT-X-MEDIA-SEQUENCE:0',
    '#EXTINF:4.0,',
    'WXw93BlJ.ts',
    '#EXTINF:4.0,',
    'Rth0flSp.ts',
    '#EXT-X-DISCONTINUITY',
    '#EXTINF:4.96,',
    'convertv9/kiM7bczM.ts',
    '#EXT-X-DISCONTINUITY',
    '#EXT-X-DISCONTINUITY',
    '#EXTINF:5.48,',
    'convertv9/p2uL4xT9.ts',
    '#EXT-X-DISCONTINUITY',
    '#EXTINF:3.96,',
    'qKam0ubd.ts',
    '#EXTINF:5.44,',
    'k6yMX2WJ.ts',
    '#EXT-X-DISCONTINUITY',
    '#EXT-X-KEY:METHOD=NONE',
    '#EXTINF:5.833,',
    '/v9/d3b54219ece57fa7c8af6d2076384ce0/segment_0001.ts',
    '#EXTINF:2.733,',
    '/v9/d3b54219ece57fa7c8af6d2076384ce0/segment_0002.ts',
    '#EXT-X-DISCONTINUITY',
    '#EXTINF:5.64,',
    'zwRJOE3Y.ts',
    '#EXT-X-ENDLIST'
  ].join('\n');

  assert.equal(
    findFirstConvertvSample(media, MEDIA_URL),
    'https://s6.kkphimplayer6.com/20250527/FdiIoih4/3500kb/hls/kiM7bczM.ts'
  );

  const res = cleanPlaylist(media, {
    playlistUrl: MEDIA_URL,
    workerOrigin: WORKER_ORIGIN,
    referer: REFERER,
    canRestoreConvertv: true
  });

  assert.equal(res.isMaster, false);
  assert.equal(res.removedAds, 2);
  assert.equal(res.restoredBanners, 2);
  assert.equal(res.body.includes('/v9/'), false);
  assert.equal(res.body.includes('convertv9/'), false);
  assert.equal(res.body.includes('#EXT-X-DISCONTINUITY'), false);
  assert.equal(res.body.includes('#EXT-X-KEY:METHOD=NONE'), false);
  assert.equal(
    res.body.includes('https://s6.kkphimplayer6.com/20250527/FdiIoih4/3500kb/hls/kiM7bczM.ts'),
    true
  );
  assert.equal(
    res.body.includes('https://s6.kkphimplayer6.com/20250527/FdiIoih4/3500kb/hls/p2uL4xT9.ts'),
    true
  );
  assert.equal(
    res.body.includes('https://s6.kkphimplayer6.com/20250527/FdiIoih4/3500kb/hls/zwRJOE3Y.ts'),
    true
  );
});

test('keeps convertv9 movie segments intact when clean root fallback is false', () => {
  const media = [
    '#EXTM3U',
    '#EXT-X-VERSION:3',
    '#EXTINF:4.0,',
    'a.ts',
    '#EXT-X-DISCONTINUITY',
    '#EXTINF:4.96,',
    'convertv9/kiM7bczM.ts',
    '#EXT-X-DISCONTINUITY',
    '#EXTINF:4.0,',
    'b.ts',
    '#EXT-X-ENDLIST'
  ].join('\n');

  const res = cleanPlaylist(media, {
    playlistUrl: MEDIA_URL,
    workerOrigin: WORKER_ORIGIN,
    referer: REFERER,
    canRestoreConvertv: false
  });

  assert.equal(res.restoredBanners, 0);
  assert.equal(res.removedAds, 0);
  assert.equal(
    res.body.includes('https://s6.kkphimplayer6.com/20250527/FdiIoih4/3500kb/hls/convertv9/kiM7bczM.ts'),
    true
  );
});

test('strips unknown short discontinuity-wrapped foreign-directory ad block (future-proof)', () => {
  const lines = [
    '#EXTM3U',
    '#EXT-X-VERSION:3',
    '#EXT-X-TARGETDURATION:6'
  ];
  for (let i = 1; i <= 50; i++) {
    lines.push('#EXTINF:5.0,', `movie_${i}.ts`);
  }
  lines.push(
    '#EXT-X-DISCONTINUITY',
    '#EXTINF:5.0,',
    '/promo_2027/abc999/ad_1.ts',
    '#EXTINF:5.0,',
    '/promo_2027/abc999/ad_2.ts',
    '#EXT-X-DISCONTINUITY',
    '#EXTINF:5.0,',
    'movie_51.ts',
    '#EXT-X-ENDLIST'
  );

  const res = cleanPlaylist(lines.join('\n'), {
    playlistUrl: MEDIA_URL,
    workerOrigin: WORKER_ORIGIN,
    referer: REFERER,
    canRestoreConvertv: true
  });

  assert.equal(res.removedAds, 2);
  assert.equal(res.body.includes('promo_2027'), false);
  assert.equal(res.body.includes('movie_50.ts'), true);
  assert.equal(res.body.includes('movie_51.ts'), true);
  assert.equal(res.body.includes('#EXT-X-DISCONTINUITY'), false);
});

test('leaves clean Phim4K-style playlist untouched and resolves AES-128 key URI', () => {
  const media = [
    '#EXTM3U',
    '#EXT-X-VERSION:3',
    '#EXT-X-TARGETDURATION:6',
    '#EXT-X-KEY:METHOD=AES-128,URI="enc.key",IV=0x00000000000000000000000000000001',
    '#EXTINF:6.006000,',
    'https://p25.streamvsmov.com/file/abc/file-tiktok_1.png',
    '#EXTINF:6.006000,',
    'https://p25.streamvsmov.com/file/abc/file-tiktok_2.png',
    '#EXT-X-ENDLIST'
  ].join('\n');

  const res = cleanPlaylist(media, {
    playlistUrl: 'https://v3.streamvsmov.com/stream/abc/master.m3u8',
    workerOrigin: WORKER_ORIGIN,
    referer: 'https://vsmov.com/'
  });

  assert.equal(res.removedAds, 0);
  assert.equal(res.body.includes('URI="https://v3.streamvsmov.com/stream/abc/enc.key"'), true);
  assert.equal(res.body.includes('file-tiktok_1.png'), true);
  assert.equal(res.body.includes('file-tiktok_2.png'), true);
});

test('blocks SSRF / private / non-HTTP URLs and allows public HTTPS URLs', () => {
  assert.equal(isAllowedTargetUrl('https://s6.kkphimplayer6.com/a/index.m3u8'), true);
  assert.equal(isAllowedTargetUrl('http://127.0.0.1/index.m3u8'), false);
  assert.equal(isAllowedTargetUrl('http://localhost:8080/index.m3u8'), false);
  assert.equal(isAllowedTargetUrl('http://192.168.1.1/index.m3u8'), false);
  assert.equal(isAllowedTargetUrl('http://10.0.0.5/index.m3u8'), false);
  assert.equal(isAllowedTargetUrl('http://169.254.169.254/latest/meta-data/'), false);
  assert.equal(isAllowedTargetUrl('http://[::1]/index.m3u8'), false);
  assert.equal(isAllowedTargetUrl('file:///etc/passwd'), false);
});

test('Worker HTTP endpoint serves health check and rejects non-HLS responses with 415', async () => {
  const health = await worker.fetch(new Request(`${WORKER_ORIGIN}/`));
  assert.equal(health.status, 200);
  const body = await health.json();
  assert.equal(body.ok, true);

  const badUrl = await worker.fetch(
    new Request(`${WORKER_ORIGIN}/clean.m3u8?url=${encodeURIComponent('http://127.0.0.1/secret')}`)
  );
  assert.equal(badUrl.status, 400);

  const origFetch = globalThis.fetch;
  try {
    globalThis.fetch = async () =>
      new Response('<html>not an m3u8</html>', {
        status: 200,
        headers: { 'content-type': 'text/html' }
      });
    const nonHls = await worker.fetch(
      new Request(`${WORKER_ORIGIN}/clean.m3u8?url=${encodeURIComponent(MASTER_URL)}`)
    );
    assert.equal(nonHls.status, 415);
  } finally {
    globalThis.fetch = origFetch;
  }
});

test('POST /clean strips ads, stores clean playlist in KV, and serves it at GET /p/<id>.m3u8', async () => {
  const store = new Map();
  const env = {
    PLAYLIST_CACHE: {
      async put(k, v) {
        store.set(k, v);
      },
      async get(k) {
        return store.has(k) ? store.get(k) : null;
      }
    }
  };

  const dirtyMedia = [
    '#EXTM3U',
    '#EXT-X-VERSION:3',
    '#EXTINF:4.0,',
    'a.ts',
    '#EXT-X-DISCONTINUITY',
    '#EXTINF:5.0,',
    'convertv9/b.ts',
    '#EXT-X-DISCONTINUITY',
    '#EXT-X-KEY:METHOD=NONE',
    '#EXTINF:5.0,',
    '/v9/d3b54219ece57fa7c8af6d2076384ce0/segment_0001.ts',
    '#EXT-X-DISCONTINUITY',
    '#EXTINF:4.0,',
    'c.ts',
    '#EXT-X-ENDLIST'
  ].join('\n');

  const postRes = await worker.fetch(
    new Request(`${WORKER_ORIGIN}/clean`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        url: MEDIA_URL,
        ref: REFERER,
        body: dirtyMedia,
        canRestoreConvertv: true
      })
    }),
    env
  );
  assert.equal(postRes.status, 200);
  const data = await postRes.json();
  assert.equal(data.ok, true);
  assert.equal(data.removedAds, 1);
  assert.equal(data.restoredBanners, 1);
  assert.match(data.playUrl, /^https:\/\/vietstream-adclean\.example\.workers\.dev\/p\/[a-f0-9]{16,32}\.m3u8$/);

  const getRes = await worker.fetch(new Request(data.playUrl), env);
  assert.equal(getRes.status, 200);
  assert.match(getRes.headers.get('Content-Type') || '', /application\/vnd\.apple\.mpegurl/i);
  assert.equal(getRes.headers.get('X-Content-Type-Options'), 'nosniff');
  const body = await getRes.text();
  assert.equal(body.includes('/v9/'), false);
  assert.equal(body.includes('convertv9/'), false);
  assert.equal(body.includes('#EXT-X-DISCONTINUITY'), false);
  assert.equal(body.includes('https://s6.kkphimplayer6.com/20250527/FdiIoih4/3500kb/hls/b.ts'), true);

  // Reject non-HLS payload on POST /clean
  const badPost = await worker.fetch(
    new Request(`${WORKER_ORIGIN}/clean`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url: MEDIA_URL, body: '<script>alert(1)</script>' })
    }),
    env
  );
  assert.equal(badPost.status, 415);

  // Missing key returns 404
  const miss = await worker.fetch(new Request(`${WORKER_ORIGIN}/p/0000000000000000.m3u8`), env);
  assert.equal(miss.status, 404);
});

