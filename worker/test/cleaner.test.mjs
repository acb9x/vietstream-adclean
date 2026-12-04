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

test('Worker exposes Stremio /manifest.json and retries/falls back cleanly on /clean.m3u8', async () => {
  const manRes = await worker.fetch(new Request(`${WORKER_ORIGIN}/manifest.json`));
  assert.equal(manRes.status, 200);
  const man = await manRes.json();
  assert.equal(man.id, 'org.acb9x.vietstream.adclean');
  assert.equal(man.name, 'Phim Việt');
  assert.deepEqual(man.resources, ['stream']);
  assert.deepEqual(man.types, ['movie', 'series']);

  const origFetch = globalThis.fetch;
  const kvStore = new Map();
  const env = {
    PLAYLIST_CACHE: {
      async put(k, v) { kvStore.set(k, v); },
      async get(k) { return kvStore.has(k) ? kvStore.get(k) : null; }
    }
  };

  try {
    // 1. Fails 1x with 404 then succeeds on 2nd try and populates KV cache
    let calls = 0;
    globalThis.fetch = async () => {
      calls++;
      if (calls <= 1) return new Response('Not Found', { status: 404 });
      return new Response('#EXTM3U\n#EXT-X-VERSION:3\n#EXTINF:4.0,\na.ts\n#EXT-X-ENDLIST\n', {
        status: 200,
        headers: { 'content-type': 'application/vnd.apple.mpegurl' }
      });
    };
    const r1 = await worker.fetch(
      new Request(`${WORKER_ORIGIN}/clean.m3u8?url=${encodeURIComponent(MEDIA_URL)}&ref=${encodeURIComponent('https://kkphim2.com/')}`),
      env
    );
    assert.equal(r1.status, 200);
    assert.equal(r1.headers.get('X-AdClean-Cache'), 'MISS');
    assert.equal(calls, 2);

    // Second fetch hits KV cache immediately without calling upstream
    const r2 = await worker.fetch(
      new Request(`${WORKER_ORIGIN}/clean.m3u8?url=${encodeURIComponent(MEDIA_URL)}&ref=${encodeURIComponent('https://kkphim2.com/')}`),
      env
    );
    assert.equal(r2.status, 200);
    assert.equal(r2.headers.get('X-AdClean-Cache'), 'HIT');
    assert.equal(calls, 2);

    // 2. When KKPhim direct returns 404, Tier 2 relay serves ad-free playlist and rewrites nested URL back to our worker
    globalThis.fetch = async (url) => {
      if (String(url).includes('stremio-k20-1k.jteamsoft.workers.dev')) {
        return new Response(
          '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=2000000\nhttps://stremio-k20-1k.jteamsoft.workers.dev/proxy-playlist.m3u8?url=https%3A%2F%2Fs6.kkphimplayer6.com%2Fsub%2Findex.m3u8&referer=https%3A%2F%2Fkkphim2.com%2F&directSeg=1\n',
          { status: 200, headers: { 'content-type': 'application/vnd.apple.mpegurl' } }
        );
      }
      return new Response('Not Found', { status: 404 });
    };
    const rRelay = await worker.fetch(
      new Request(`${WORKER_ORIGIN}/clean.m3u8?url=${encodeURIComponent('https://s6.kkphimplayer6.com/relay/index.m3u8')}`),
      env
    );
    assert.equal(rRelay.status, 200);
    assert.equal(rRelay.headers.get('X-AdClean-Mode'), 'relay');
    const relayText = await rRelay.text();
    assert.equal(relayText.includes(`${WORKER_ORIGIN}/clean.m3u8?url=https%3A%2F%2Fs6.kkphimplayer6.com%2Fsub%2Findex.m3u8`), true);

    // 3. If both direct and Tier 2 relay fail, Tier 3 gracefully 302 redirects to origin instead of breaking playback
    globalThis.fetch = async () => new Response('Not Found', { status: 404 });
    const r3 = await worker.fetch(
      new Request(`${WORKER_ORIGIN}/clean.m3u8?url=${encodeURIComponent('https://s6.kkphimplayer6.com/other/index.m3u8')}`),
      env
    );
    assert.equal(r3.status, 302);
    assert.equal(r3.headers.get('Location'), 'https://s6.kkphimplayer6.com/other/index.m3u8');
  } finally {
    globalThis.fetch = origFetch;
  }
});

