import http from 'node:http';
import test from 'node:test';
import assert from 'node:assert/strict';

import {
  buildManifest,
  buildStremioStream,
  makeBingeGroup,
  parseStremioId
} from '../src/providers.js';
import { handleAddonHttp, startServer } from '../src/server.js';

const ORIGIN = 'http://127.0.0.1:8788';

test('parseStremioId parses IMDb and TMDB movie/series IDs accurately', () => {
  assert.deepEqual(parseStremioId('tt0168366:1:3'), {
    idType: 'imdb',
    baseId: 'tt0168366',
    season: 1,
    episode: 3
  });
  assert.deepEqual(parseStremioId('tt1147517'), {
    idType: 'imdb',
    baseId: 'tt1147517',
    season: 1,
    episode: 1
  });
  assert.deepEqual(parseStremioId('tmdb:60572:2:14'), {
    idType: 'tmdb',
    baseId: '60572',
    season: 2,
    episode: 14
  });
  assert.deepEqual(parseStremioId('tmdb:12345'), {
    idType: 'tmdb',
    baseId: '12345',
    season: 1,
    episode: 1
  });
});

test('makeBingeGroup produces identical deterministic ID across episodes of same provider/audio/quality', () => {
  const g1 = makeBingeGroup('KKphim', 'Thuyết Minh', 'FHD');
  const g2 = makeBingeGroup('KKphim', 'Thuyết Minh', 'FHD');
  const g3 = makeBingeGroup('KKphim', 'Vietsub', 'FHD');

  assert.equal(g1, 'vietstream-sach-kkphim-thuyet-minh-fhd');
  assert.equal(g1, g2);
  assert.notEqual(g1, g3);
});

test('buildStremioStream wraps HLS URL through local clean.m3u8 and includes bingeGroup + proxyHeaders', () => {
  const s1 = buildStremioStream({
    origin: ORIGIN,
    provName: 'KKphim',
    referer: 'https://phimapi.com/',
    movieName: 'Pokémon',
    epLabel: 'Tập 1',
    audio: 'Thuyết Minh',
    quality: 'FHD',
    rawUrl: 'https://s6.kkphimplayer6.com/20250527/HRNZj7ZV/index.m3u8'
  });
  const s2 = buildStremioStream({
    origin: ORIGIN,
    provName: 'KKphim',
    referer: 'https://phimapi.com/',
    movieName: 'Pokémon',
    epLabel: 'Tập 2',
    audio: 'Thuyết Minh',
    quality: 'FHD',
    rawUrl: 'https://s6.kkphimplayer6.com/20250527/FdiIoih4/index.m3u8'
  });

  assert.equal(s1.behaviorHints.bingeGroup, 'vietstream-sach-kkphim-thuyet-minh-fhd');
  assert.equal(s1.behaviorHints.bingeGroup, s2.behaviorHints.bingeGroup);
  assert.equal(s1.behaviorHints.notWebReady, true);
  assert.equal(s1.behaviorHints.proxyHeaders.request.Referer, 'https://phimapi.com/');
  assert.match(s1.url, /^http:\/\/127\.0\.0\.1:8788\/clean\.m3u8\?url=/);
});

test('buildManifest exposes valid Stremio stream addon manifest', () => {
  const m = buildManifest();
  assert.equal(m.id, 'org.acb9x.vietstream.adclean');
  assert.deepEqual(m.resources, ['stream']);
  assert.deepEqual(m.types, ['movie', 'series']);
  assert.deepEqual(m.idPrefixes, ['tt', 'tmdb:']);
});

test('HTTP handler serves manifest.json, health, and blocks SSRF on /clean.m3u8', async () => {
  const rMan = await handleAddonHttp({ method: 'GET', url: '/manifest.json', origin: ORIGIN });
  assert.equal(rMan.status, 200);
  const man = JSON.parse(rMan.body);
  assert.equal(man.id, 'org.acb9x.vietstream.adclean');

  const rHealth = await handleAddonHttp({ method: 'GET', url: '/health', origin: ORIGIN });
  assert.equal(rHealth.status, 200);
  assert.equal(JSON.parse(rHealth.body).ok, true);

  const rSsrf = await handleAddonHttp({
    method: 'GET',
    url: '/clean.m3u8?url=' + encodeURIComponent('http://127.0.0.1:8788/secret'),
    origin: ORIGIN
  });
  assert.equal(rSsrf.status, 400);
});

function rawHttpRequest(port, path, method = 'GET') {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path, method }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        resolve({
          status: res.statusCode,
          headers: res.headers,
          body: Buffer.concat(chunks)
        });
      });
    });
    req.on('error', reject);
    req.end();
  });
}

test('HTTP server sends explicit Content-Length (never chunked) so libmpv reconnect_streamed=1 does not hang', async () => {
  const bigLines = ['#EXTM3U', '#EXT-X-VERSION:3', '#EXT-X-TARGETDURATION:6', '#EXT-X-MEDIA-SEQUENCE:0'];
  for (let i = 0; i < 400; i++) {
    bigLines.push('#EXTINF:4.0,', `seg_${String(i).padStart(4, '0')}.ts`);
  }
  bigLines.push('#EXT-X-ENDLIST');
  const fakePlaylist = bigLines.join('\n') + '\n';

  const origFetch = globalThis.fetch;
  globalThis.fetch = async (url) => {
    if (String(url).includes('example.invalid')) {
      return new Response(fakePlaylist, {
        status: 200,
        headers: { 'Content-Type': 'application/vnd.apple.mpegurl' }
      });
    }
    return origFetch(url);
  };

  const srv = startServer('127.0.0.1', 0);
  await new Promise((r) => srv.once('listening', r));
  const { port } = srv.address();

  try {
    const cleanPath = '/clean.m3u8?url=' + encodeURIComponent('https://cdn.example.invalid/hls/index.m3u8');
    const res = await rawHttpRequest(port, cleanPath, 'GET');
    assert.equal(res.status, 200);
    assert.equal(res.headers['transfer-encoding'], undefined);
    assert.equal(res.headers['content-length'], String(res.body.length));
    assert.ok(res.body.length > 20000);

    const headRes = await rawHttpRequest(port, cleanPath, 'HEAD');
    assert.equal(headRes.status, 200);
    assert.equal(headRes.headers['transfer-encoding'], undefined);
    assert.equal(headRes.headers['content-length'], String(res.body.length));
    assert.equal(headRes.body.length, 0);

    const optRes = await rawHttpRequest(port, cleanPath, 'OPTIONS');
    assert.equal(optRes.status, 204);
    assert.equal(optRes.headers['content-length'], undefined);
  } finally {
    globalThis.fetch = origFetch;
    await new Promise((r) => srv.close(r));
  }
});
