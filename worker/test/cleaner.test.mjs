import test from 'node:test';
import assert from 'node:assert/strict';

import {
  cleanPlaylist,
  findFirstConvertvSample,
  isAllowedTargetUrl
} from '../src/cleaner.js';
import worker, {
  extractYanMediaUrl,
  findMpegTsOffset,
  pickStreamToWarm,
  resetPrefetchCooldownForTests
} from '../src/index.js';
import proberWorker from '../../prober/src/index.js';
import {
  canonicalStreamKey,
  computeAbsoluteEpisode,
  computeNextEpisodeId,
  extractArchiveOrgId,
  extractHhDragonEpisodeGroups,
  extractHhDragonPlayerUrl,
  extractHhhtqPlayerUrl,
  extractHhtqNetMediaUrl,
  extractYanMaxEpisode,
  findHhDragonEpisodeLinks,
  findHhhtqTeamEpisodeLinks,
  findHhtqNetEpisodeLinks,
  findYanFallbackEpisodeLink,
  isYanTrailerPage,
  parseHhDragonSearchResults,
  parseHhDragonSubServers,
  parseHhhtqTeamSearchResults,
  parseHhtqNetSearchResults,
  parseStremioId,
  parseYanButtons,
  parseYanSearchResults,
  pickArchiveMp4,
  resolveEffectiveEpisode,
  scoreItem,
  seasonRangeMarker,
  stripSeasonSuffix
} from '../src/providers.js';
import { extendSeriesVideosWithMaxEp } from '../src/metafix.js';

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

test('YanHH3D parsers, all 3 player extractors, MPEG-TS offset detection, and signed /seg.ts work cleanly', async () => {
  // 1. Search parser
  const searchHtml = `<ul class="limit-search"><li><a title="Mục Thần Ký" href="https://yanhh3d.you/muc-than-ky"></a></li></ul>`;
  const parsed = parseYanSearchResults(searchHtml, 'https://yanhh3d.you');
  assert.equal(parsed.length, 1);
  assert.equal(parsed[0].slug, 'muc-than-ky');
  assert.equal(parsed[0].name, 'Mục Thần Ký');

  // 2. Button parser keeps streamrpt2 4K/1080/embed, filters out dailymotion/abysscdn
  const epHtml = `
    <a class="btn3dsv" data-src="https://scontent-sin2-9-xx.streamrpt2.site/o2/v/t2/f2/m366/abc.m3u8">4K</a>
    <a class="btn3dsv" data-src="https://scontent-sin2-4-xx.streamrpt2.site/embed/def">1080+</a>
    <a class="btn3dsv" data-src="https://www.dailymotion.com/embed/video/k5Iapcjq8e1joGBNkfu">4K-</a>
    <a class="btn3dsv" data-src="https://abysscdn.com/zqt6PxEYf">Link10</a>
  `;
  const btns = parseYanButtons(epHtml, 'https://yanhh3d.you/muc-than-ky/tap-111');
  assert.equal(btns.length, 2);
  assert.equal(btns[0].label, '4K');
  assert.equal(btns[1].label, '1080+');

  // 3. All 3 player HTML extractors
  assert.equal(
    extractYanMediaUrl(
      '<div id="player" data-stream="https://scontent-sin2-9-xx.streamrpt2.site/o2/v/t2/f2/m366/abc.m3u8/stream"></div>',
      'https://scontent-sin2-9-xx.streamrpt2.site/o2/v/t2/f2/m366/abc.m3u8'
    ),
    'https://scontent-sin2-9-xx.streamrpt2.site/o2/v/t2/f2/m366/abc.m3u8/stream'
  );
  assert.equal(
    extractYanMediaUrl(
      'const m3u8Url = `https://scontent-sin2-4-xx.streamrpt2.site/file/def/master.m3u8?storage=${storage}`;',
      'https://scontent-sin2-4-xx.streamrpt2.site/embed/def'
    ),
    'https://scontent-sin2-4-xx.streamrpt2.site/file/def/master.m3u8?storage=drive'
  );
  assert.equal(
    extractYanMediaUrl(
      'var cccc = "https://scontent-sin2-3-xx.streamrpt2.site/stream/m3u8/xyz.m3u8"',
      'https://scontent-sin2-3-xx.streamrpt2.site/o1/v/t2/f2/m366/xyz.m3u8'
    ),
    'https://scontent-sin2-3-xx.streamrpt2.site/stream/m3u8/xyz.m3u8'
  );

  // 4. Fake PNG header + MPEG-TS sync offset detection
  const fakePngTs = new Uint8Array(900);
  fakePngTs[0] = 0x89;
  fakePngTs[1] = 0x50;
  fakePngTs[271] = 0x47;
  fakePngTs[271 + 188] = 0x47;
  fakePngTs[271 + 376] = 0x47;
  assert.equal(findMpegTsOffset(fakePngTs), 271);

  // 5. End-to-end /yan.m3u8 -> signed /seg.ts (and 403 on bad signature)
  const origFetch = globalThis.fetch;
  const env = { TMDB_API_KEY: 'unit-test-secret' };
  try {
    globalThis.fetch = async (url, init) => {
      const u = String(url);
      if (u.endsWith('/abc.m3u8')) {
        return new Response('<div id="player" data-stream="https://scontent-sin2-9-xx.streamrpt2.site/o2/abc.m3u8/stream"></div>', { status: 200 });
      }
      if (u.endsWith('/stream')) {
        return new Response('#EXTM3U\n#EXT-X-VERSION:3\n#EXTINF:6.0,\nhttps://m.defifa.com/file/1/seg-1.png\n#EXT-X-ENDLIST\n', { status: 200 });
      }
      if (u.includes('m.defifa.com')) {
        const range = init?.headers?.Range || '';
        if (range === 'bytes=0-4095') return new Response(fakePngTs, { status: 206 });
        if (range === 'bytes=271-') {
          const slice = fakePngTs.subarray(271);
          return new Response(slice, { status: 206, headers: { 'Content-Length': String(slice.byteLength) } });
        }
        return new Response(fakePngTs, { status: 200 });
      }
      return new Response('not found', { status: 404 });
    };

    const plRes = await worker.fetch(
      new Request(`${WORKER_ORIGIN}/yan.m3u8?src=${encodeURIComponent('https://scontent-sin2-9-xx.streamrpt2.site/o2/abc.m3u8')}`),
      env
    );
    assert.equal(plRes.status, 200);
    assert.equal(plRes.headers.get('X-Yan-Ts-Offset'), '271');
    const plBody = await plRes.text();
    const segLine = plBody.split('\n').find((l) => l.startsWith(`${WORKER_ORIGIN}/seg.ts?`));
    assert.ok(segLine && segLine.endsWith('&f=.ts'));

    // Valid signed segment returns clean video/mp2t starting at 0x47
    const segRes = await worker.fetch(new Request(segLine), env);
    assert.equal(segRes.status, 200);
    assert.equal(segRes.headers.get('Content-Type'), 'video/mp2t');
    const segBytes = new Uint8Array(await segRes.arrayBuffer());
    assert.equal(segBytes[0], 0x47);
    assert.equal(segBytes.byteLength, 900 - 271);

    // Tampered signature rejected with 403
    const badSegRes = await worker.fetch(new Request(segLine.replace(/sig=[a-f0-9]+/, 'sig=00000000000000000000')), env);
    assert.equal(badSegRes.status, 403);
  } finally {
    globalThis.fetch = origFetch;
  }

  // 6. Grouped compilation episode fallback (tap-6-10, tap-01-05, tap-1-10, tap-movie)
  const listHtml = `
    <a href="https://yanhh3d.you/tien-nghich/tap-1-5">1-5</a>
    <a href="https://yanhh3d.you/tien-nghich/tap-6-10">6-10</a>
    <a href="https://yanhh3d.you/sever2/tien-nghich/tap-10">10</a>
    <a href="https://yanhh3d.you/dau-la-dai-luc/tap-01-05">01-05</a>
    <a href="https://yanhh3d.you/gia-thien/tap-1-10">1-10</a>
    <a href="https://yanhh3d.you/dau-la-dai-luc/tap-movie">Movie</a>
  `;
  assert.deepEqual(findYanFallbackEpisodeLink(listHtml, 'tien-nghich', 10, false, false), {
    url: 'https://yanhh3d.you/tien-nghich/tap-6-10',
    label: 'Tập 6-10'
  });
  assert.deepEqual(findYanFallbackEpisodeLink(listHtml, 'tien-nghich', 10, true, false), {
    url: 'https://yanhh3d.you/sever2/tien-nghich/tap-10',
    label: 'Tập 10'
  });
  assert.deepEqual(findYanFallbackEpisodeLink(listHtml, 'dau-la-dai-luc', 3, false, false), {
    url: 'https://yanhh3d.you/dau-la-dai-luc/tap-01-05',
    label: 'Tập 1-5'
  });
  assert.deepEqual(findYanFallbackEpisodeLink(listHtml, 'gia-thien', 10, false, false), {
    url: 'https://yanhh3d.you/gia-thien/tap-1-10',
    label: 'Tập 1-10'
  });
  assert.deepEqual(findYanFallbackEpisodeLink(listHtml, 'dau-la-dai-luc', 1, false, true), {
    url: 'https://yanhh3d.you/dau-la-dai-luc/tap-movie',
    label: 'Full'
  });

  // 7. Suffixed single episodes (OVA, Part 2/3/4, Fix) match while trailers (-tl) are rejected
  const pnttHtml = `
    <a href="https://yanhh3d.you/pham-nhan-tu-tien/tap-19-ova">19 OVA</a>
    <a href="https://yanhh3d.you/pham-nhan-tu-tien/tap-20ova">20 OVA</a>
    <a href="https://yanhh3d.you/pham-nhan-tu-tien/tap-22-p2">22 P2</a>
    <a href="https://yanhh3d.you/pham-nhan-tu-tien/tap-189-fix">189 Fix</a>
    <a href="https://yanhh3d.you/pham-nhan-tu-tien/tap-205-tl">205 TL</a>
  `;
  assert.deepEqual(findYanFallbackEpisodeLink(pnttHtml, 'pham-nhan-tu-tien', 19, false, false), {
    url: 'https://yanhh3d.you/pham-nhan-tu-tien/tap-19-ova',
    label: 'Tập 19'
  });
  assert.deepEqual(findYanFallbackEpisodeLink(pnttHtml, 'pham-nhan-tu-tien', 20, false, false), {
    url: 'https://yanhh3d.you/pham-nhan-tu-tien/tap-20ova',
    label: 'Tập 20'
  });
  assert.deepEqual(findYanFallbackEpisodeLink(pnttHtml, 'pham-nhan-tu-tien', 22, false, false), {
    url: 'https://yanhh3d.you/pham-nhan-tu-tien/tap-22-p2',
    label: 'Tập 22'
  });
  assert.deepEqual(findYanFallbackEpisodeLink(pnttHtml, 'pham-nhan-tu-tien', 189, false, false), {
    url: 'https://yanhh3d.you/pham-nhan-tu-tien/tap-189-fix',
    label: 'Tập 189'
  });
  assert.equal(findYanFallbackEpisodeLink(pnttHtml, 'pham-nhan-tu-tien', 205, false, false), null);
});

test('HoathinhTrungQuoc.net & HHHTQ.team parsers and canonical dedup work cleanly', () => {
  // 1. HoathinhTrungQuoc.net search, episode matching & media extraction
  const hhtqSearch = `
    <div class="sidebar"><a href="https://hoathinhtrungquoc.net/phim-rac" title="Phim Rác"></a></div>
    <article class="col-md-3"><a href="https://hoathinhtrungquoc.net/muc-than-ky" title="Mục Thần Ký"></a><p class="original_title">Tales of Herding Gods</p></article>
  `;
  const hhtqItems = parseHhtqNetSearchResults(hhtqSearch);
  assert.equal(hhtqItems.length, 1);
  assert.equal(hhtqItems[0].slug, 'muc-than-ky');
  assert.equal(hhtqItems[0].originalName, 'Tales of Herding Gods');

  const hhtqDetail = `
    <a href="https://hoathinhtrungquoc.net/watch-muc-than-ky/tap-03-sv1.html">03</a>
    <a href="https://hoathinhtrungquoc.net/watch-muc-than-ky/tap-3-sv2.html">3</a>
    <a href="https://hoathinhtrungquoc.net/watch-muc-than-ky/tap-110-sv1.html">110</a>
  `;
  const ep3Links = findHhtqNetEpisodeLinks(hhtqDetail, 3, false);
  assert.equal(ep3Links.length, 2);
  assert.equal(ep3Links[0].server, 1);
  assert.equal(ep3Links[0].audio, 'Vietsub');
  assert.equal(ep3Links[1].server, 2);
  assert.equal(ep3Links[1].audio, 'Thuyết Minh');

  const playerJson = JSON.stringify({
    data: {
      status: true,
      sources: 'playerInstance.setup({ sources: [{"file":"https:\\/\\/a.kvp726.com\\/20261122\\/hxZHrS72\\/index.m3u8","type":"hls"}] });'
    }
  });
  assert.equal(extractHhtqNetMediaUrl(playerJson), 'https://a.kvp726.com/20261122/hxZHrS72/index.m3u8');

  // 2. HHHTQ.team search (ignores sidebar outside #searchList), episode text matching & Archive.org picker
  const teamSearch = `
    <ul class="myui-vodlist__media clearfix" id="searchList">
      <li><a href="/phim/203/" title="Tiên Nghịch"></a><h4 class="title"><a href="/phim/203/">Tiên Nghịch (2023)</a></h4></li>
    </ul>
    <div class="sidebar"><a href="/phim/145/" title="Thiên Quan Tứ Phúc"></a></div>
  `;
  const teamItems = parseHhhtqTeamSearchResults(teamSearch);
  assert.equal(teamItems.length, 1);
  assert.equal(teamItems[0].slug, '203');
  assert.equal(teamItems[0].name, 'Tiên Nghịch');

  const teamDetail = `
    <ul class="myui-content__list">
      <li><a href="/xem/164-sv1-ep220/">Tập 218</a></li>
      <li><a href="/xem/164-sv1-ep221/">Tập 219</a></li>
    </ul>
    <ul class="myui-content__list">
      <li><a href="/xem/164-sv2-ep221/">Tập 219</a></li>
    </ul>
  `;
  const teamEps = findHhhtqTeamEpisodeLinks(teamDetail, 219, false);
  assert.deepEqual(teamEps, ['/xem/164-sv1-ep221/', '/xem/164-sv2-ep221/']);

  const playerHtml = `<script>var player_aaaa={"flag":"play","url":"https:\\/\\/archive.org\\/embed\\/tn-169.mp4-muxed-muxed","from":"iframe"}</script>`;
  const pUrl = extractHhhtqPlayerUrl(playerHtml);
  assert.equal(pUrl, 'https://archive.org/embed/tn-169.mp4-muxed-muxed');
  assert.equal(extractArchiveOrgId(pUrl), 'tn-169.mp4-muxed-muxed');

  const bestMp4 = pickArchiveMp4('tn-169.mp4-muxed-muxed', [
    { name: 'tn-169.mp4-muxed-muxed.ia.mp4', width: '854', height: '480', size: '120000000' },
    { name: 'tn-169.mp4-muxed-muxed.mp4', width: '1920', height: '816', size: '982199814' }
  ]);
  assert.deepEqual(bestMp4, {
    url: 'https://archive.org/download/tn-169.mp4-muxed-muxed/tn-169.mp4-muxed-muxed.mp4',
    quality: 'FHD'
  });

  // 3. Canonical stream deduplication merges identical upstream URLs regardless of proxy referer
  const k1 = canonicalStreamKey(`${WORKER_ORIGIN}/clean.m3u8?url=${encodeURIComponent(MASTER_URL)}&ref=${encodeURIComponent('https://kkphim2.com/')}`);
  const k2 = canonicalStreamKey(`${WORKER_ORIGIN}/clean.m3u8?url=${encodeURIComponent(MASTER_URL)}&ref=${encodeURIComponent('https://hoathinhtrungquoc.net/')}`);
  assert.equal(k1, k2);
});

test('v1.7.0 multi-season TMDB/IMDb matching, stripSeasonSuffix, and Kitsu ID parsing work accurately', () => {
  // 1. Kitsu, TMDB & IMDb ID parsing
  assert.deepEqual(parseStremioId('kitsu:41370:19'), { idType: 'kitsu', baseId: '41370', season: 1, episode: 19 });
  assert.deepEqual(parseStremioId('kitsu:41370:2:5'), { idType: 'kitsu', baseId: '41370', season: 2, episode: 5 });
  assert.deepEqual(parseStremioId('tmdb:93405:2:1'), { idType: 'tmdb', baseId: '93405', season: 2, episode: 1 });
  assert.deepEqual(parseStremioId('tt10919420:3:1'), { idType: 'imdb', baseId: 'tt10919420', season: 3, episode: 1 });

  // 2. Season suffix stripping
  assert.equal(stripSeasonSuffix('Trò Chơi Con Mực (Phần 2)'), 'tro choi con muc');
  assert.equal(stripSeasonSuffix('Squid Game - Season 3'), 'squid game');
  assert.equal(stripSeasonSuffix('The Last of Us (Season 2)'), 'the last of us');

  // 3. Multi-season scoring with TMDB/IMDb IDs & release-year drift (2024/2025 vs 2021)
  const squidInfo = {
    titles: ['Trò Chơi Con Mực', 'Squid Game'],
    year: 2021,
    tmdbId: '93405',
    imdbId: 'tt10919420',
    mediaType: 'tv',
    isAnimation: false
  };
  const sgChallengeS2 = {
    slug: 'thu-thach-s2',
    name: 'Thử Thách Trò Chơi Con Mực (Phần 2)',
    originalName: 'Squid Game: The Challenge (Season 2)',
    year: 2025,
    tmdbId: '204082',
    tmdbSeason: 2,
    imdbId: 'tt28104766'
  };
  const sgS1NoId = {
    slug: 'tro-choi-con-muc-phan-1',
    name: 'Trò Chơi Con Mực (Phần 1)',
    originalName: 'Squid Game (Season 1)',
    year: 2021,
    tmdbId: null,
    tmdbSeason: null,
    imdbId: null
  };
  const sgS2 = {
    slug: 'tro-choi-con-muc-phan-2',
    name: 'Trò Chơi Con Mực (Phần 2)',
    originalName: 'Squid Game (Season 2)',
    year: 2024,
    tmdbId: '93405',
    tmdbSeason: 2,
    imdbId: 'tt10919420'
  };
  const sgS3 = {
    slug: 'tro-choi-con-muc-phan-3',
    name: 'Trò Chơi Con Mực (Phần 3)',
    originalName: 'Squid Game (Season 3)',
    year: 2025,
    tmdbId: '93405',
    tmdbSeason: 3,
    imdbId: 'tt10919420'
  };

  // Asking for Season 2: sgS2 wins cleanly (>200), sgS3 & sgS1 rejected (<0), Challenge rejected
  assert.ok(scoreItem(sgS2, squidInfo, 2, true) >= 250);
  assert.ok(scoreItem(sgS3, squidInfo, 2, true) < 0);
  assert.ok(scoreItem(sgS1NoId, squidInfo, 2, true) < 0);
  assert.ok(scoreItem(sgChallengeS2, squidInfo, 2, true) < scoreItem(sgS2, squidInfo, 2, true));

  // Asking for Season 1: sgS1NoId (no tmdbId on KKphim!) still matches cleanly via base title!
  assert.ok(scoreItem(sgS1NoId, squidInfo, 1, true) >= 140);
  assert.ok(scoreItem(sgS2, squidInfo, 1, true) < 0);

  // Asking for Season 3: sgS3 wins cleanly
  assert.ok(scoreItem(sgS3, squidInfo, 3, true) >= 250);
});

test('v1.7.0 /clean.m3u8 auto-unwraps variable-size fake-PNG MPEG-TS segments via /seg.ts?off=auto', async () => {
  const makeFakePngTs = (offset) => {
    const buf = new Uint8Array(offset + 600);
    buf[0] = 0x89;
    buf[1] = 0x50;
    buf[offset] = 0x47;
    buf[offset + 188] = 0x47;
    buf[offset + 376] = 0x47;
    return buf;
  };
  const seg1 = makeFakePngTs(495);
  const seg2 = makeFakePngTs(452);

  const origFetch = globalThis.fetch;
  const env = { TMDB_API_KEY: 'unit-test-secret' };
  try {
    globalThis.fetch = async (url) => {
      const u = String(url);
      if (u.endsWith('/master.m3u8')) {
        return new Response(
          [
            '#EXTM3U',
            '#EXT-X-VERSION:3',
            '#EXTINF:6.0,',
            'https://p25.streamvsmov.com/file/x/file-tiktok_1.png',
            '#EXTINF:6.0,',
            'https://p25.streamvsmov.com/file/x/file-tiktok_2.png',
            '#EXT-X-ENDLIST'
          ].join('\n'),
          { status: 200, headers: { 'content-type': 'application/vnd.apple.mpegurl' } }
        );
      }
      if (u.endsWith('file-tiktok_1.png')) return new Response(seg1, { status: 200 });
      if (u.endsWith('file-tiktok_2.png')) return new Response(seg2, { status: 200 });
      return new Response('Not Found', { status: 404 });
    };

    const plRes = await worker.fetch(
      new Request(`${WORKER_ORIGIN}/clean.m3u8?url=${encodeURIComponent('https://v13.streamvsmov.com/stream/x/master.m3u8')}&ref=${encodeURIComponent('https://vsmov.com/')}`),
      env
    );
    assert.equal(plRes.status, 200);
    assert.equal(plRes.headers.get('X-AdClean-Unwrap-Png'), 'true');
    const segUrls = (await plRes.text()).split('\n').filter((l) => l.startsWith(`${WORKER_ORIGIN}/seg.ts?`));
    assert.equal(segUrls.length, 2);
    assert.ok(segUrls[0].includes('off=auto'));

    // Both segments with DIFFERENT fake-PNG headers (495 vs 452) decode cleanly to 0x47 MPEG-TS
    const b1 = new Uint8Array(await (await worker.fetch(new Request(segUrls[0]), env)).arrayBuffer());
    const b2 = new Uint8Array(await (await worker.fetch(new Request(segUrls[1]), env)).arrayBuffer());
    assert.equal(b1[0], 0x47);
    assert.equal(b1.byteLength, 600);
    assert.equal(b2[0], 0x47);
    assert.equal(b2.byteLength, 600);
  } finally {
    globalThis.fetch = origFetch;
  }
});

test('/meta-fix/manifest.json serves series-only meta manifest with zero catalogs', async () => {
  const res = await worker.fetch(new Request(`${WORKER_ORIGIN}/meta-fix/manifest.json`));
  assert.equal(res.status, 200);
  const manifest = await res.json();
  assert.equal(manifest.id, 'org.acb9x.vietstream.metafix');
  assert.deepEqual(manifest.types, ['series']);
  assert.deepEqual(manifest.catalogs, []);
  assert.equal(manifest.resources[0].name, 'meta');
  assert.deepEqual(manifest.resources[0].idPrefixes, ['tt', 'tmdb:']);
});

test('/meta-fix/meta/series rescues empty videos from Nuvio Catalog via TMDB tmdb:<id> lookup', async () => {
  const origFetch = globalThis.fetch;
  const env = { TMDB_API_KEY: 'unit-test-tmdb' };
  try {
    globalThis.fetch = async (url) => {
      const u = String(url);
      if (u === 'https://catalog.nuvio.tv/meta/series/tt33501934.json') {
        return new Response(
          JSON.stringify({ meta: { id: 'tt33501934', type: 'series', name: 'Tales of Herding Gods', videos: [] } }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      if (u.includes('api.themoviedb.org/3/find/tt33501934')) {
        return new Response(JSON.stringify({ tv_results: [{ id: 236534 }] }), { status: 200 });
      }
      if (u === 'https://catalog.nuvio.tv/meta/series/tmdb%3A236534.json') {
        return new Response(
          JSON.stringify({
            meta: {
              id: 'tmdb:236534',
              type: 'series',
              name: 'Tales of Herding Gods',
              videos: [
                { id: 'tmdb:236534:1:1', season: 1, episode: 1, title: 'Episode 1' },
                { id: 'tmdb:236534:1:87', season: 1, episode: 87, title: 'Episode 87' },
                { id: 'tmdb:236534:1:112', season: 1, episode: 112, title: 'Episode 112' }
              ]
            }
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      return new Response('Not Found', { status: 404 });
    };

    const res = await worker.fetch(new Request(`${WORKER_ORIGIN}/meta-fix/meta/series/tt33501934.json`), env);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('X-MetaFix-Mode'), 'nuvio-tmdb-rescue');
    assert.equal(res.headers.get('X-MetaFix-Videos'), '3');
    const body = await res.json();
    assert.equal(body.meta.id, 'tt33501934');
    assert.equal(body.meta.videos.length, 3);
    assert.equal(body.meta.videos[1].id, 'tt33501934:1:87');
    assert.equal(body.meta.videos[2].id, 'tt33501934:1:112');
  } finally {
    globalThis.fetch = origFetch;
  }
});

test('/meta-fix/meta/series passes through healthy Nuvio Catalog series untouched and falls back to Cinemeta when TMDB fails', async () => {
  const origFetch = globalThis.fetch;
  try {
    // 1. Passthrough case
    globalThis.fetch = async (url) => {
      const u = String(url);
      if (u === 'https://catalog.nuvio.tv/meta/series/tt27432264.json') {
        return new Response(
          JSON.stringify({
            meta: {
              id: 'tt27432264',
              type: 'series',
              name: 'Renegade Immortal',
              videos: [{ id: 'tt27432264:1:1', season: 1, episode: 1 }]
            }
          }),
          { status: 200 }
        );
      }
      throw new Error('Unexpected upstream call: ' + u);
    };
    const passRes = await worker.fetch(new Request(`${WORKER_ORIGIN}/meta-fix/meta/series/tt27432264.json`), {});
    assert.equal(passRes.status, 200);
    assert.equal(passRes.headers.get('X-MetaFix-Mode'), 'passthrough');

    // 2. Cinemeta fallback when Nuvio Catalog returns empty videos and no TMDB key
    globalThis.fetch = async (url) => {
      const u = String(url);
      if (u === 'https://catalog.nuvio.tv/meta/series/tt99999999.json') {
        return new Response(JSON.stringify({ meta: { id: 'tt99999999', type: 'series', name: 'Test', videos: [] } }), { status: 200 });
      }
      if (u === 'https://v3-cinemeta.strem.io/meta/series/tt99999999.json') {
        return new Response(
          JSON.stringify({
            meta: {
              id: 'tt99999999',
              type: 'series',
              name: 'Test',
              videos: [{ id: 'tt99999999:1:10', season: 1, episode: 10, name: 'Ep 10' }]
            }
          }),
          { status: 200 }
        );
      }
      return new Response('Not Found', { status: 404 });
    };
    const cmRes = await worker.fetch(new Request(`${WORKER_ORIGIN}/meta-fix/meta/series/tt99999999.json`), {});
    assert.equal(cmRes.status, 200);
    assert.equal(cmRes.headers.get('X-MetaFix-Mode'), 'cinemeta-rescue');
    const cmBody = await cmRes.json();
    assert.equal(cmBody.meta.videos.length, 1);
    assert.equal(cmBody.meta.videos[0].id, 'tt99999999:1:10');
  } finally {
    globalThis.fetch = origFetch;
  }
});

test('/nuvio-catalog/ wraps catalog.nuvio.tv manifest, proxies catalogs & movie meta, and self-heals series meta', async () => {
  const origFetch = globalThis.fetch;
  const env = { TMDB_API_KEY: 'unit-test-tmdb' };
  try {
    globalThis.fetch = async (url) => {
      const u = String(url);
      if (u === 'https://catalog.nuvio.tv/manifest.json') {
        return new Response(
          JSON.stringify({
            id: 'com.nuvio.tmdb.catalogs',
            version: '1.2.0',
            name: 'Nuvio Catalog Addon',
            resources: ['catalog', { name: 'meta', types: ['movie', 'series'], idPrefixes: ['tt', 'tmdb:'] }],
            types: ['movie', 'series'],
            catalogs: [{ type: 'movie', id: 'trending-movies', name: 'Trending Movies' }]
          }),
          { status: 200 }
        );
      }
      if (u === 'https://catalog.nuvio.tv/catalog/movie/trending-movies.json') {
        return new Response(JSON.stringify({ metas: [{ id: 'tt15239678', name: 'Dune 2' }] }), { status: 200 });
      }
      if (u === 'https://catalog.nuvio.tv/meta/series/tt33501934.json') {
        return new Response(JSON.stringify({ meta: { id: 'tt33501934', type: 'series', name: 'Tales', videos: [] } }), { status: 200 });
      }
      if (u.includes('api.themoviedb.org/3/find/tt33501934')) {
        return new Response(JSON.stringify({ tv_results: [{ id: 236534 }] }), { status: 200 });
      }
      if (u === 'https://catalog.nuvio.tv/meta/series/tmdb%3A236534.json') {
        return new Response(
          JSON.stringify({
            meta: { id: 'tt33501934', type: 'series', name: 'Tales', videos: [{ id: 'tt33501934:1:87', season: 1, episode: 87 }] }
          }),
          { status: 200 }
        );
      }
      return new Response('Not Found', { status: 404 });
    };

    const mfRes = await worker.fetch(new Request(`${WORKER_ORIGIN}/nuvio-catalog/manifest.json`), env);
    assert.equal(mfRes.status, 200);
    const mf = await mfRes.json();
    assert.equal(mf.id, 'com.nuvio.tmdb.catalogs');
    assert.equal(mf.name, 'Nuvio Catalog (Chuẩn Tập)');
    assert.equal(mf.catalogs.length, 1);

    const catRes = await worker.fetch(new Request(`${WORKER_ORIGIN}/nuvio-catalog/catalog/movie/trending-movies.json`), env);
    assert.equal(catRes.status, 200);
    const cat = await catRes.json();
    assert.equal(cat.metas[0].id, 'tt15239678');

    const metaRes = await worker.fetch(new Request(`${WORKER_ORIGIN}/nuvio-catalog/meta/series/tt33501934.json`), env);
    assert.equal(metaRes.status, 200);
    assert.equal(metaRes.headers.get('X-MetaFix-Mode'), 'nuvio-tmdb-rescue');
    const meta = await metaRes.json();
    assert.equal(meta.meta.videos[0].id, 'tt33501934:1:87');
  } finally {
    globalThis.fetch = origFetch;
  }
});

test('/yan.m3u8 emits EXACT RFC 8216 #EXT-X-BYTERANGE lengths (Content-Length - offset) and falls back per-segment to /seg.ts when size is unknown or offsets vary', async () => {
  const makeFakePngTs = (offset) => {
    const buf = new Uint8Array(offset + 600);
    buf[0] = 0x89;
    buf[1] = 0x50;
    buf[offset] = 0x47;
    buf[offset + 188] = 0x47;
    buf[offset + 376] = 0x47;
    return buf;
  };
  const seg265 = makeFakePngTs(265);
  const seg310 = makeFakePngTs(310);

  const origFetch = globalThis.fetch;
  const env = { TMDB_API_KEY: 'unit-test-secret' };
  try {
    // 1. Consistent 265-byte fake-PNG + HTTP 206 + exact HEAD Content-Lengths -> direct-byterange-exact!
    globalThis.fetch = async (url, init) => {
      const u = String(url);
      if (u.endsWith('/direct.m3u8')) {
        return new Response(
          [
            '#EXTM3U',
            '#EXT-X-VERSION:3',
            '#EXTINF:6.0,',
            'https://sf16-ads-format-sign.tiktokcdn.com/obj/seg0',
            '#EXTINF:6.0,',
            'https://sf16-ads-format-sign.tiktokcdn.com/obj/seg1',
            '#EXTINF:6.0,',
            'https://sf16-ads-format-sign.tiktokcdn.com/obj/seg2',
            '#EXT-X-ENDLIST'
          ].join('\n'),
          { status: 200 }
        );
      }
      if (u.includes('tiktokcdn.com')) {
        if (init?.method === 'HEAD') {
          const cl = u.endsWith('seg0') ? 4651009 : u.endsWith('seg1') ? 8739069 : 4752717;
          return new Response(null, { status: 200, headers: { 'Content-Length': String(cl) } });
        }
        const range = init?.headers?.Range || '';
        if (range === 'bytes=0-4095') return new Response(seg265, { status: 206 });
        if (range.startsWith('bytes=265-')) {
          return new Response(seg265.subarray(265), {
            status: 206,
            headers: { 'Content-Range': 'bytes 265-864/865' }
          });
        }
      }
      return new Response('Not Found', { status: 404 });
    };

    const directRes = await worker.fetch(
      new Request(`${WORKER_ORIGIN}/yan.m3u8?src=${encodeURIComponent('https://scontent-sin2-3-xx.streamrpt2.site/o1/direct.m3u8')}`),
      env
    );
    assert.equal(directRes.status, 200);
    assert.equal(directRes.headers.get('X-Yan-Ts-Offset'), '265');
    assert.equal(directRes.headers.get('X-Yan-Mode'), 'direct-byterange-exact');
    assert.equal(directRes.headers.get('X-Yan-Exact-Count'), '3/3');
    const directText = await directRes.text();
    assert.ok(directText.includes('#EXT-X-VERSION:4'));
    assert.ok(directText.includes('#EXT-X-BYTERANGE:4650744@265\nhttps://sf16-ads-format-sign.tiktokcdn.com/obj/seg0'));
    assert.ok(directText.includes('#EXT-X-BYTERANGE:8738804@265\nhttps://sf16-ads-format-sign.tiktokcdn.com/obj/seg1'));
    assert.ok(directText.includes('#EXT-X-BYTERANGE:4752452@265\nhttps://sf16-ads-format-sign.tiktokcdn.com/obj/seg2'));
    assert.equal(directText.includes('/seg.ts?'), false);

    // 2. Variable offset across segments -> safely falls back to /seg.ts proxy
    globalThis.fetch = async (url, init) => {
      const u = String(url);
      if (u.endsWith('/vary.m3u8')) {
        return new Response(
          [
            '#EXTM3U',
            '#EXT-X-VERSION:3',
            '#EXTINF:6.0,',
            'https://sf16-ads-format-sign.tiktokcdn.com/obj/v0',
            '#EXTINF:6.0,',
            'https://sf16-ads-format-sign.tiktokcdn.com/obj/v1',
            '#EXT-X-ENDLIST'
          ].join('\n'),
          { status: 200 }
        );
      }
      if (u.endsWith('/v0')) {
        const range = init?.headers?.Range || '';
        if (range === 'bytes=0-4095') return new Response(seg265, { status: 206 });
        if (range.startsWith('bytes=265-')) {
          return new Response(seg265.subarray(265), { status: 206, headers: { 'Content-Range': 'bytes 265-864/865' } });
        }
      }
      if (u.endsWith('/v1')) return new Response(seg310, { status: 206 });
      return new Response('Not Found', { status: 404 });
    };

    const varyRes = await worker.fetch(
      new Request(`${WORKER_ORIGIN}/yan.m3u8?src=${encodeURIComponent('https://scontent-sin2-3-xx.streamrpt2.site/o1/vary.m3u8')}`),
      env
    );
    assert.equal(varyRes.status, 200);
    assert.equal(varyRes.headers.get('X-Yan-Mode'), 'proxy-seg');
    const varyText = await varyRes.text();
    assert.ok(varyText.includes(`${WORKER_ORIGIN}/seg.ts?`));
    assert.equal(varyText.includes('#EXT-X-BYTERANGE:'), false);
  } finally {
    globalThis.fetch = origFetch;
  }
});

test('HHDragon parsers (search, TM/Vietsub groups, trailer skip, grouped eps, subsv & halim_hls unwrap) and yan canonical dedup work cleanly', () => {
  // 1. Search parser ignores non-article noise
  const searchHtml = `
    <div class="sidebar"><a href="https://hhdragon.mom/phim-rac/" title="Phim Rác"></a></div>
    <article class="item"><a href="https://hhdragon.mom/tien-nghich/" title="Tiên Nghịch"></a></article>
    <article class="item"><a href="https://hhdragon.mom/the-gioi-hoan-my-thuyet-minh-tieng-viet/" title="Thế Giới Hoàn Mỹ"></a></article>
  `;
  const items = parseHhDragonSearchResults(searchHtml);
  assert.equal(items.length, 2);
  assert.equal(items[0].slug, 'tien-nghich');
  assert.equal(items[1].slug, 'the-gioi-hoan-my-thuyet-minh-tieng-viet');

  // 2. Episode groups skip trailers ("171 TL") and resolve exact + grouped episodes
  const detailHtml = `
    <div class="halim-server">
      <span class="halim-server-name"><i class="hl-server"></i> Thuyết Minh</span>
      <ul class="halim-list-eps">
        <li class="halim-episode" data-number="171 tl"><a href="https://hhdragon.mom/xem-phim-tien-nghich/tap-171/" title="171 TL">171 TL</a></li>
        <li class="halim-episode" data-number="76"><a href="https://hhdragon.mom/xem-phim-tien-nghich/tap-76/" title="76">76</a></li>
        <li class="halim-episode" data-number="19 ova"><a href="https://hhdragon.mom/xem-phim-tien-nghich/tap-19-ova/" title="19 OVA">19 OVA</a></li>
        <li class="halim-episode" data-number="20 ova"><a href="https://hhdragon.mom/xem-phim-tien-nghich/tap-20ova/" title="20 OVA">20 OVA</a></li>
        <li class="halim-episode" data-number="1-5"><a href="https://hhdragon.mom/xem-phim-tien-nghich/tap-1-5/" title="1-5">1-5</a></li>
      </ul>
    </div>
    <div class="halim-server">
      <span class="halim-server-name"><i class="hl-server"></i> Vietsub</span>
      <ul class="halim-list-eps">
        <li class="halim-episode" data-number="76"><a href="https://hhdragon.mom/xem-phim-tien-nghich/tap-76/sv-1/" title="76">76</a></li>
        <li class="halim-episode" data-number="3"><a href="https://hhdragon.mom/xem-phim-tien-nghich/tap-3/sv-1/" title="3">3</a></li>
      </ul>
    </div>
  `;
  const groups = extractHhDragonEpisodeGroups(detailHtml);
  assert.equal(groups.length, 2);
  assert.equal(groups[0].audio, 'Thuyết Minh');
  assert.equal(groups[0].eps.length, 4); // 171 TL filtered out!

  const ep19 = findHhDragonEpisodeLinks(groups, 19, false);
  assert.equal(ep19[0].url, 'https://hhdragon.mom/xem-phim-tien-nghich/tap-19-ova/');
  const ep20 = findHhDragonEpisodeLinks(groups, 20, false);
  assert.equal(ep20[0].url, 'https://hhdragon.mom/xem-phim-tien-nghich/tap-20ova/');

  const ep76 = findHhDragonEpisodeLinks(groups, 76, false);
  assert.equal(ep76.length, 2);
  assert.equal(ep76[0].url, 'https://hhdragon.mom/xem-phim-tien-nghich/tap-76/');
  assert.equal(ep76[1].url, 'https://hhdragon.mom/xem-phim-tien-nghich/tap-76/sv-1/');

  const ep3 = findHhDragonEpisodeLinks(groups, 3, false);
  assert.equal(ep3[0].epLabel, 'Tập 1-5');
  assert.equal(ep3[1].epLabel, 'Tập 3');

  // 3. Sub-server parser keeps 4K/1080 and skips HD/Link10
  const watchHtml = `
    <span data-subsv-id="0"><i></i> HD</span>
    <span data-subsv-id="1"><i></i> 1080+</span>
    <span data-subsv-id="2"><i></i> 4K</span>
    <span data-subsv-id="3"><i></i> 4K-</span>
    <span data-subsv-id="4"><i></i> Link10</span>
  `;
  assert.deepEqual(parseHhDragonSubServers(watchHtml), [
    { id: '1', label: '1080+' },
    { id: '2', label: '4K' },
    { id: '3', label: '4K-' }
  ]);

  // 4. Player URL extractor unwraps halim_hls & extracts streamrpt1 iframe
  const halimHlsResp = `sources: [{"file":"https:\\/\\/hhdragon.mom\\/wp-admin\\/admin-ajax.php?action=halim_hls&u=https%3A%2F%2Fscontent-sin2-4-xx.streamrpt1.site%2Ffile%2F1da22ee1%2Fmaster.m3u8%3Fstorage%3Ddrive&s=abc"}]`;
  assert.equal(
    extractHhDragonPlayerUrl(halimHlsResp),
    'https://scontent-sin2-4-xx.streamrpt1.site/file/1da22ee1/master.m3u8?storage=drive'
  );
  const iframeResp = `<iframe src="https://scontent-sin2-3-xx.streamrpt1.site/o1/v/t2/f2/m366/2c2d.m3u8"></iframe>`;
  assert.equal(
    extractHhDragonPlayerUrl(iframeResp),
    'https://scontent-sin2-3-xx.streamrpt1.site/o1/v/t2/f2/m366/2c2d.m3u8'
  );

  // 5. Canonical stream key merges identical /yan.m3u8 src regardless of ref, but preserves streamrpt1 vs streamrpt2
  const y1 = canonicalStreamKey(`${WORKER_ORIGIN}/yan.m3u8?src=${encodeURIComponent('https://scontent-sin2-9-xx.streamrpt2.site/o2/a.m3u8')}&ref=https%3A%2F%2Fyanhh3d.you%2Fa`);
  const y2 = canonicalStreamKey(`${WORKER_ORIGIN}/yan.m3u8?src=${encodeURIComponent('https://scontent-sin2-9-xx.streamrpt2.site/o2/a.m3u8')}&ref=https%3A%2F%2Fhhdragon.mom%2Fa`);
  const y3 = canonicalStreamKey(`${WORKER_ORIGIN}/yan.m3u8?src=${encodeURIComponent('https://scontent-sin2-3-xx.streamrpt1.site/o1/a.m3u8')}&ref=https%3A%2F%2Fhhdragon.mom%2Fa`);
  assert.equal(y1, y2);
  assert.notEqual(y1, y3);
});

test('Companion vietstream-head-prober enforces X-Prober-Token, blocks SSRF, and resolves HEAD + Range 0-0 sizes', async () => {
  const env = { PROBER_TOKEN: 'secret-prober-test' };

  // 1. Rejects missing or wrong token with 403
  const noTok = await proberWorker.fetch(
    new Request('https://prober.local/head-batch', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ urls: ['https://m.defifa.com/a.png'] })
    }),
    env
  );
  assert.equal(noTok.status, 403);

  // 2. Resolves HEAD Content-Length, falls back to Range 0-0 Content-Range, and returns 0 for blocked SSRF IP
  const origFetch = globalThis.fetch;
  try {
    globalThis.fetch = async (url, init) => {
      const u = String(url);
      if (u.endsWith('/head-ok.png') && init?.method === 'HEAD') {
        return new Response(null, { status: 200, headers: { 'Content-Length': '4651009' } });
      }
      if (u.endsWith('/range-fallback.png')) {
        if (init?.method === 'HEAD') return new Response(null, { status: 405 });
        if (init?.headers?.Range === 'bytes=0-0') {
          return new Response(new Uint8Array([0x89]), {
            status: 206,
            headers: { 'Content-Range': 'bytes 0-0/18257703' }
          });
        }
      }
      return new Response('Not Found', { status: 404 });
    };

    const res = await proberWorker.fetch(
      new Request('https://prober.local/head-batch', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Prober-Token': 'secret-prober-test'
        },
        body: JSON.stringify({
          urls: [
            'https://m.defifa.com/head-ok.png',
            'https://m.defifa.com/range-fallback.png',
            'http://127.0.0.1/secret'
          ]
        })
      }),
      env
    );
    assert.equal(res.status, 200);
    const data = await res.json();
    assert.deepEqual(data.sizes, [4651009, 18257703, 0]);
  } finally {
    globalThis.fetch = origFetch;
  }
});

test('computeNextEpisodeId and pickStreamToWarm handle all Stremio ID formats and bingeGroup matching', () => {
  assert.equal(computeNextEpisodeId('tt12879782:1:47'), 'tt12879782:1:48');
  assert.equal(computeNextEpisodeId('tt12879782%3A1%3A47.json'), 'tt12879782:1:48');
  assert.equal(computeNextEpisodeId('tmdb:107962:2:19'), 'tmdb:107962:2:20');
  assert.equal(computeNextEpisodeId('kitsu:43210:12'), 'kitsu:43210:13');
  assert.equal(computeNextEpisodeId('kitsu:43210:1:12'), 'kitsu:43210:1:13');
  assert.equal(computeNextEpisodeId('tt12879782'), null);
  assert.equal(computeNextEpisodeId('tt12879782:1:5000'), null);

  const streams = [
    {
      name: 'YanHH3D\n4K · Thuyết Minh',
      url: `${WORKER_ORIGIN}/yan.m3u8?src=https%3A%2F%2Fscontent-sin2-9-xx.streamrpt2.site%2Fo2%2Fa.m3u8`,
      behaviorHints: { bingeGroup: 'vietstream-sach-yanhh3d-thuyet-minh-4k' }
    },
    {
      name: 'YanHH3D\nFHD · Thuyết Minh',
      url: `${WORKER_ORIGIN}/yan.m3u8?src=https%3A%2F%2Fscontent-sin2-3-xx.streamrpt2.site%2Fo1%2Fb.m3u8`,
      behaviorHints: { bingeGroup: 'vietstream-sach-yanhh3d-thuyet-minh-fhd' }
    },
    {
      name: 'YanHH3D\nFHD · Vietsub',
      url: `${WORKER_ORIGIN}/yan.m3u8?src=https%3A%2F%2Fscontent-sin2-3-xx.streamrpt2.site%2Fo1%2Fc.m3u8`,
      behaviorHints: { bingeGroup: 'vietstream-sach-yanhh3d-vietsub-fhd' }
    }
  ];

  // Exact bingeGroup match
  assert.equal(
    pickStreamToWarm(streams, 'vietstream-sach-yanhh3d-thuyet-minh-fhd')?.name,
    'YanHH3D\nFHD · Thuyết Minh'
  );
  // Audio fallback when requested quality tier is unavailable on next ep
  assert.equal(
    pickStreamToWarm(streams.slice(1), 'vietstream-sach-yanhh3d-thuyet-minh-4k')?.name,
    'YanHH3D\nFHD · Thuyết Minh'
  );
  // Default prefers first /yan.m3u8
  assert.equal(pickStreamToWarm(streams)?.name, 'YanHH3D\n4K · Thuyết Minh');
});

test('Background ctx.waitUntil pre-warms next episode /stream and exact bingeGroup /yan.m3u8 into KV without cascading to E+2', async () => {
  resetPrefetchCooldownForTests();
  const kvStore = new Map();
  const mockKv = {
    async get(k) {
      return kvStore.has(k) ? kvStore.get(k) : null;
    },
    async put(k, v) {
      kvStore.set(k, v);
    }
  };
  // Pre-seed metadata + YanHH3D slug + notFound for other providers so test focuses cleanly on Ep 47 -> Ep 48 prefetch
  kvStore.set(
    'm2:series:imdb:tt9999999',
    JSON.stringify({
      titles: ['Phàm Nhân Tu Tiên'],
      year: 2020,
      mediaType: 'tv',
      tmdbId: '999999',
      imdbId: 'tt9999999',
      isAnimation: true
    })
  );
  kvStore.set(
    'd3:yanhh3d:999999:1:true',
    JSON.stringify({ slug: 'pham-nhan-tu-tien', name: 'Phàm Nhân Tu Tiên', root: 'https://yanhh3d.you' })
  );
  for (const p of ['hhdragon:999999:1:true', 'hhtqnet:999999:1:true', 'hhhtqteam:999999:1:true']) {
    kvStore.set(`d3:${p}`, JSON.stringify({ __notFound: true }));
  }
  for (const p of ['kkphim:999999:2020:1:true', 'phim4k:999999:2020:1:true']) {
    kvStore.set(`d3:${p}`, JSON.stringify({ __notFound: true }));
  }

  const makeFakePngTs = (offset) => {
    const buf = new Uint8Array(offset + 600);
    buf[0] = 0x89;
    buf[1] = 0x50;
    buf[offset] = 0x47;
    buf[offset + 188] = 0x47;
    buf[offset + 376] = 0x47;
    return buf;
  };
  const seg265 = makeFakePngTs(265);
  const fetchedUrls = [];

  const origFetch = globalThis.fetch;
  try {
    globalThis.fetch = async (url, init) => {
      const u = String(url);
      fetchedUrls.push(u);
      if (u === 'https://yanhh3d.you/pham-nhan-tu-tien/tap-47') {
        return new Response(
          '<a class="btn3dsv" data-src="https://scontent-sin2-3-xx.streamrpt2.site/o1/ep47-tm.m3u8">1080-</a>',
          { status: 200 }
        );
      }
      if (u === 'https://yanhh3d.you/sever2/pham-nhan-tu-tien/tap-47') {
        return new Response(
          '<a class="btn3dsv" data-src="https://scontent-sin2-3-xx.streamrpt2.site/o1/ep47-vs.m3u8">1080-</a>',
          { status: 200 }
        );
      }
      if (u === 'https://yanhh3d.you/pham-nhan-tu-tien/tap-48') {
        return new Response(
          '<a class="btn3dsv" data-src="https://scontent-sin2-3-xx.streamrpt2.site/o1/ep48-tm.m3u8">1080-</a>',
          { status: 200 }
        );
      }
      if (u === 'https://yanhh3d.you/sever2/pham-nhan-tu-tien/tap-48') {
        return new Response(
          '<a class="btn3dsv" data-src="https://scontent-sin2-3-xx.streamrpt2.site/o1/ep48-vs.m3u8">1080-</a>',
          { status: 200 }
        );
      }
      if (u.includes('streamrpt2.site/o1/ep47-tm.m3u8')) {
        return new Response('#EXTM3U\n#EXT-X-VERSION:3\n#EXTINF:6.0,\nhttps://sf16-ads-format-sign.tiktokcdn.com/obj/ep47_0\n#EXT-X-ENDLIST\n', { status: 200 });
      }
      if (u.includes('streamrpt2.site/o1/ep48-tm.m3u8')) {
        return new Response('#EXTM3U\n#EXT-X-VERSION:3\n#EXTINF:6.0,\nhttps://sf16-ads-format-sign.tiktokcdn.com/obj/ep48_0\n#EXT-X-ENDLIST\n', { status: 200 });
      }
      if (u.includes('tiktokcdn.com')) {
        if (init?.method === 'HEAD') return new Response(null, { status: 200, headers: { 'Content-Length': '5000265' } });
        const range = init?.headers?.Range || '';
        if (range === 'bytes=0-4095') return new Response(seg265, { status: 206 });
        if (range.startsWith('bytes=265-')) {
          return new Response(seg265.subarray(265), { status: 206, headers: { 'Content-Range': 'bytes 265-864/865' } });
        }
      }
      return new Response('Not Found', { status: 404 });
    };

    const env = { TMDB_API_KEY: 'unit-test-secret', PLAYLIST_CACHE: mockKv };
    const bgTasks = [];
    const ctx = { waitUntil(p) { bgTasks.push(p); } };

    // 1. User opens Ep 47 /stream -> returns immediately & schedules background prefetch
    const r47 = await worker.fetch(new Request(`${WORKER_ORIGIN}/stream/series/tt9999999%3A1%3A47.json`), env, ctx);
    assert.equal(r47.status, 200);
    assert.equal(r47.headers.get('X-Stream-Cache'), 'MISS');
    assert.equal(r47.headers.get('X-Prefetch-Next'), 'scheduled');
    const d47 = await r47.json();
    assert.equal(d47.streams.length, 2);
    assert.ok(d47.streams[0].url.includes('sid=tt9999999%3A1%3A47'));
    assert.ok(d47.streams[0].url.includes('bg=vietstream-sach-yanhh3d-thuyet-minh-fhd'));

    await Promise.all(bgTasks.splice(0));

    // Verify Ep 47 & Ep 48 /stream are in KV, and Ep 49 was NOT cascaded
    assert.ok(kvStore.has('s4:series:tt9999999:1:47'));
    assert.ok(kvStore.has('s4:series:tt9999999:1:48'));
    assert.equal(kvStore.has('s4:series:tt9999999:1:49'), false);

    // 2. User plays Ep 47 /yan.m3u8 -> INSTANT KV HIT (pre-warmed in step 1!) & triggers Ep 48 /yan.m3u8 warm
    const fetchesBeforePlay47 = fetchedUrls.length;
    const play47 = await worker.fetch(new Request(d47.streams[0].url), env, ctx);
    assert.equal(play47.status, 200);
    assert.equal(play47.headers.get('X-AdClean-Cache'), 'HIT');
    assert.equal(fetchedUrls.length, fetchesBeforePlay47); // 0 upstream fetches for Ep 47 playback!

    await Promise.all(bgTasks.splice(0));

    // 3. User reaches credits & clicks Next Episode (Ep 48, unencoded ':' ID) -> BOTH /stream AND /yan.m3u8 are INSTANT KV HITs!
    const fetchesBefore48 = fetchedUrls.length;
    const r48 = await worker.fetch(new Request(`${WORKER_ORIGIN}/stream/series/tt9999999:1:48.json?noprefetch=1`), env, ctx);
    assert.equal(r48.status, 200);
    assert.equal(r48.headers.get('X-Stream-Cache'), 'KV-HIT');
    const d48 = await r48.json();
    assert.equal(d48.streams.length, 2);

    const play48 = await worker.fetch(new Request(`${d48.streams[0].url}&noprefetch=1`), env, ctx);
    assert.equal(play48.status, 200);
    assert.equal(play48.headers.get('X-AdClean-Cache'), 'HIT');
    const m3u8_48 = await play48.text();
    assert.ok(m3u8_48.includes('#EXT-X-BYTERANGE:5000000@265'));
    assert.equal(fetchedUrls.length, fetchesBefore48); // ZERO upstream network calls for Ep 48!
  } finally {
    globalThis.fetch = origFetch;
  }
});

test('v1.10.0 multi-season continuous episode translation prevents wrap-to-Ep1, skips TL trailers, penalizes OVAs, and auto-extends stale catalogs', () => {
  // 1. Season -> continuous absolute episode calculation
  const pnttSeasons = { 1: 17, 2: 25, 3: 14, 4: 12, 5: 52, 6: 28 };
  assert.equal(computeAbsoluteEpisode(1, 5, pnttSeasons), 5);
  assert.equal(computeAbsoluteEpisode(2, 1, pnttSeasons), 18);
  assert.equal(computeAbsoluteEpisode(2, 4, pnttSeasons), 21);
  assert.equal(computeAbsoluteEpisode(6, 1, pnttSeasons), 121);
  assert.equal(computeAbsoluteEpisode(2, 1, null), 1);

  // Continuous single-slug site uses absolute episode; separate-season site keeps relative episode; combined Phần 5-6 offsets from S5
  assert.equal(resolveEffectiveEpisode({ name: 'Phàm Nhân Tu Tiên' }, 2, 1, pnttSeasons), 18);
  assert.equal(resolveEffectiveEpisode({ name: 'Phàm Nhân Tu Tiên' }, 6, 1, pnttSeasons), 121);
  assert.equal(resolveEffectiveEpisode({ name: 'Phàm Nhân Tu Tiên (Phần 2)' }, 2, 1, pnttSeasons), 1);
  assert.deepEqual(seasonRangeMarker({ name: 'Đấu Phá Thương Khung Phần 5-6' }), { start: 5, end: 6 });
  assert.equal(
    resolveEffectiveEpisode({ name: 'Đấu Phá Thương Khung Phần 5-6' }, 5, 1, { 1: 12, 2: 12, 3: 12, 4: 24, 5: 52 }),
    1
  );
  assert.equal(
    resolveEffectiveEpisode({ name: 'Đấu Phá Thương Khung Phần 5-6' }, 6, 1, { 1: 12, 2: 12, 3: 12, 4: 24, 5: 52 }),
    53
  );

  // 2. OVA / Movie spinoff penalized when querying a series
  const ovaScore = scoreItem(
    { name: 'Đấu Phá Thương Khung OVA: Song Đế Chi Chiến', originalName: 'Đấu Phá Thương Khung OVA: Song Đế Chi Chiến' },
    ['Đấu Phá Thương Khung'],
    null,
    2,
    true
  );
  assert.ok(ovaScore < 10, `Expected OVA spinoff to score < 10 for series query, got ${ovaScore}`);

  // 3. Trailer detection & YanHH3D max episode extraction
  assert.equal(isYanTrailerPage('<title>Tiên Nghịch Tập 171 TL Thuyết Minh</title>'), true);
  assert.equal(isYanTrailerPage('<title>Tiên Nghịch Tập 170 Thuyết Minh</title>'), false);
  const overviewHtml = `
    <a href="https://yanhh3d.you/tien-nghich/tap-171">Tập 171 TL</a>
    <a href="https://yanhh3d.you/tien-nghich/tap-170">Tập 170</a>
    <a href="https://yanhh3d.you/tien-nghich/tap-121-130">Tập 121-130</a>
  `;
  assert.equal(extractYanMaxEpisode(overviewHtml, 'tien-nghich'), 170);

  // 4. MetaFix extendSeriesVideosWithMaxEp extends stale 130-ep catalog to 135 & un-blocks wrongly future-dated aired episodes
  const staleVideos = [
    { id: 'tt27432264:1:129', season: 1, episode: 129, title: 'Episode 129', released: '2026-02-22T00:00:00.000Z' },
    { id: 'tt27432264:1:130', season: 1, episode: 130, title: 'Episode 130', released: '2026-12-25T00:00:00.000Z', available: false }
  ];
  const ext = extendSeriesVideosWithMaxEp(staleVideos, 'tt27432264', 133, '2026-12-11');
  assert.equal(ext.changed, true);
  assert.equal(ext.videos.length, 5);
  assert.equal(ext.videos[1].released, '2026-12-11T00:00:00.000Z');
  assert.equal(ext.videos[1].available, true);
  assert.equal(ext.videos[2].id, 'tt27432264:1:131');
  assert.equal(ext.videos[4].id, 'tt27432264:1:133');

  // Multi-season shows are NOT modified by single-season auto-extender
  const multiSeason = [
    { id: 'tt12409194:1:12', season: 1, episode: 12 },
    { id: 'tt12409194:2:1', season: 2, episode: 1 }
  ];
  assert.equal(extendSeriesVideosWithMaxEp(multiSeason, 'tt12409194', 200, '2026-12-11').changed, false);
});

