import fs from 'node:fs';
import path from 'node:path';

export const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

const metaCache = new Map();
const detailCache = new Map();
const META_TTL_MS = 24 * 60 * 60 * 1000;
const DETAIL_TTL_MS = 10 * 60 * 1000;

function getCached(map, key, ttlMs) {
  const hit = map.get(key);
  if (!hit) return null;
  if (Date.now() - hit.ts > ttlMs) {
    map.delete(key);
    return null;
  }
  return hit.val;
}

function setCached(map, key, val, maxSize = 200) {
  if (map.size >= maxSize) {
    const firstKey = map.keys().next().value;
    map.delete(firstKey);
  }
  map.set(key, { ts: Date.now(), val });
}

function loadTmdbApiKey() {
  if (process.env.TMDB_API_KEY) return process.env.TMDB_API_KEY.trim();
  const candidates = [
    path.join(process.env.USERPROFILE || '', '.gemini', 'antigravity', 'scratch', 'nuvio-release-watcher', 'config.json')
  ];
  for (const p of candidates) {
    try {
      if (fs.existsSync(p)) {
        const cfg = JSON.parse(fs.readFileSync(p, 'utf8'));
        if (cfg?.tmdb_api_key) return String(cfg.tmdb_api_key).trim();
      }
    } catch {
      // ignore
    }
  }
  return '';
}

export function buildManifest() {
  return {
    id: 'org.acb9x.vietstream.adclean',
    version: '1.0.0',
    name: 'VietStream Sạch · Tự Nối Tập',
    description:
      'Nguồn phim Việt (KKphim, Phim4K, NguonC, VnStream) tự động xóa sạch 100% quảng cáo i999.ai bằng IP Việt Nam và hỗ trợ bingeGroup tự nối tập liên tiếp không hỏi chọn lại nguồn.',
    logo: 'https://raw.githubusercontent.com/acb9x/vietstream-adclean/main/nuvio-plugin/logo.svg',
    resources: ['stream'],
    types: ['movie', 'series'],
    idPrefixes: ['tt', 'tmdb:'],
    catalogs: []
  };
}

export function parseStremioId(rawId) {
  const decoded = decodeURIComponent(String(rawId || '')).replace(/\.json$/i, '');
  if (decoded.startsWith('tmdb:')) {
    const parts = decoded.slice(5).split(':');
    return {
      idType: 'tmdb',
      baseId: parts[0],
      season: parseInt(parts[1], 10) || 1,
      episode: parseInt(parts[2], 10) || 1
    };
  }
  const parts = decoded.split(':');
  return {
    idType: 'imdb',
    baseId: parts[0],
    season: parseInt(parts[1], 10) || 1,
    episode: parseInt(parts[2], 10) || 1
  };
}

export function normTitle(str) {
  if (!str) return '';
  return String(str)
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/g, 'd')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

function slugPart(str) {
  return normTitle(str).replace(/\s+/g, '-') || 'default';
}

export function makeBingeGroup(provName, audio, quality) {
  return `vietstream-sach-${slugPart(provName)}-${slugPart(audio)}-${slugPart(quality || 'hd')}`;
}

export function buildStremioStream({
  origin,
  provName,
  referer,
  movieName,
  epLabel,
  audio,
  quality,
  rawUrl
}) {
  const q = quality || 'HD';
  const a = audio || 'Vietsub';
  const isDirectVideo = /\.(?:mp4|mkv|webm)(?:$|\?)/i.test(rawUrl);
  const playUrl = isDirectVideo
    ? rawUrl
    : `${origin}/clean.m3u8?url=${encodeURIComponent(rawUrl)}${referer ? `&ref=${encodeURIComponent(referer)}` : ''}`;

  const reqHeaders = { 'User-Agent': UA };
  if (referer) reqHeaders.Referer = referer;

  return {
    name: `VietStream Sạch · ${provName}\n${q} · ${a}`,
    description: `${[epLabel, movieName].filter(Boolean).join(' • ')}\n🛡️ Sạch QC · Tự nối tập`,
    url: playUrl,
    behaviorHints: {
      bingeGroup: makeBingeGroup(provName, a, q),
      notWebReady: true,
      proxyHeaders: {
        request: reqHeaders
      }
    }
  };
}

async function fetchJson(url, headers = { 'User-Agent': UA }, timeoutMs = 8000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, { method: 'GET', headers, redirect: 'follow', signal: controller.signal });
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

async function fetchText(url, headers = { 'User-Agent': UA }, timeoutMs = 8000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, { method: 'GET', headers, redirect: 'follow', signal: controller.signal });
    if (!res.ok) return null;
    return await res.text();
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

async function resolveMetadata(stremioType, parsed) {
  const cacheKey = `${stremioType}:${parsed.idType}:${parsed.baseId}`;
  const cached = getCached(metaCache, cacheKey, META_TTL_MS);
  if (cached) return cached;

  const tmdbType = stremioType === 'series' ? 'tv' : 'movie';
  const tmdbKey = loadTmdbApiKey();
  const titles = [];
  let year = null;
  let tmdbId = parsed.idType === 'tmdb' ? parsed.baseId : null;

  const pushTitle = (t) => {
    if (t && normTitle(t) && !titles.includes(t)) titles.push(t);
  };

  if (tmdbKey) {
    let rec = null;
    if (parsed.idType === 'imdb') {
      const found = await fetchJson(
        `https://api.themoviedb.org/3/find/${encodeURIComponent(parsed.baseId)}?api_key=${tmdbKey}&external_source=imdb_id&language=vi-VN`,
        { 'User-Agent': UA },
        7000
      );
      const list = tmdbType === 'tv' ? found?.tv_results : found?.movie_results;
      rec = list?.[0] || null;
      if (rec?.id) tmdbId = String(rec.id);
    } else {
      rec = await fetchJson(
        `https://api.themoviedb.org/3/${tmdbType}/${encodeURIComponent(parsed.baseId)}?api_key=${tmdbKey}&language=vi-VN`,
        { 'User-Agent': UA },
        7000
      );
    }
    if (rec) {
      pushTitle(rec.title || rec.name);
      pushTitle(rec.original_title || rec.original_name);
      const ds = rec.release_date || rec.first_air_date || '';
      year = parseInt(String(ds).slice(0, 4), 10) || null;
    }
  }

  // Fallback to Cinemeta if TMDB missing/empty
  if (!titles.length && parsed.idType === 'imdb') {
    const cm = await fetchJson(
      `https://v3-cinemeta.strem.io/meta/${stremioType}/${encodeURIComponent(parsed.baseId)}.json`,
      { 'User-Agent': UA },
      6000
    );
    const meta = cm?.meta;
    if (meta) {
      pushTitle(meta.name);
      year = parseInt(String(meta.year || meta.releaseInfo || '').slice(0, 4), 10) || null;
    }
  }

  const info = { titles, year, mediaType: tmdbType, tmdbId };
  if (titles.length) setCached(metaCache, cacheKey, info);
  return info;
}

function parseEpNum(v) {
  const m = String(v == null ? '' : v).match(/\d+/);
  return m ? parseInt(m[0], 10) : null;
}

function detectAudio(text, fallback = 'Vietsub') {
  const s = String(text || '').toLowerCase();
  if (!s) return fallback;
  if (/song\s*ng[ữu]/.test(s)) return 'Song Ngữ';
  if (/thuy[ếe]t\s*minh|\btm\b/.test(s)) return 'Thuyết Minh';
  if (/l[ồo]ng\s*ti[ếe]ng/.test(s)) return 'Lồng Tiếng';
  if (/vietsub|ph[ụu]\s*[dđ][êe]|\bvs\b/.test(s)) return 'Vietsub';
  return fallback;
}

function qualityFromText(text, fallback = 'HD') {
  const s = String(text || '');
  if (/2160|4k/i.test(s)) return '4K';
  const m = s.match(/(\d{3,4})p/i);
  if (m) return `${m[1]}p`;
  return fallback || 'HD';
}

function extractUrlParam(embedUrl) {
  if (!embedUrl) return null;
  try {
    const u = new URL(embedUrl);
    for (const k of ['url', 'v', 'id']) {
      const v = u.searchParams.get(k);
      if (v && /^https?:/i.test(v)) return v;
    }
  } catch {
    // ignore
  }
  return null;
}

function seasonMarker(item) {
  const hay = `${item.name || ''} ${item.originalName || ''}`.toLowerCase();
  let m = hay.match(/(?:phần|season|part)\s*(\d+)/);
  if (m) return parseInt(m[1], 10);
  m = hay.match(/\bs\s*(\d{1,2})\b/);
  return m ? parseInt(m[1], 10) : null;
}

function scoreItem(item, titles, year, season, isSeries) {
  let best = -Infinity;
  for (const t of titles) {
    const q = normTitle(t);
    if (!q) continue;
    let score = 0;
    const key = normTitle(item.originalName || item.name);
    const nameKey = normTitle(item.name);
    if (key && key === q) score += 100;
    else if (nameKey && nameKey === q) score += 90;
    else if (key && Math.min(q.length, key.length) > 6 && (q.includes(key) || key.includes(q))) score += 10;
    else continue;

    const yr = parseInt(year, 10);
    const itY = parseInt(item.year, 10);
    if (itY && yr) score += Math.abs(itY - yr) <= 1 ? 20 : -50;

    const sn = seasonMarker(item);
    if (sn != null) score += isSeries && sn === (parseInt(season, 10) || 1) ? 25 : -40;

    if (score > best) best = score;
  }
  return best;
}

function rankCandidates(items, titles, year, season, isSeries) {
  const cands = [];
  for (const it of items || []) {
    if (!it?.slug) continue;
    const score = scoreItem(it, titles, year, season, isSeries);
    if (score >= 10) cands.push({ it, score });
  }
  cands.sort((a, b) => b.score - a.score);
  return cands.slice(0, 2).map((c) => c.it);
}

function pickEpisode(items, epNum, isMovie) {
  if (!items?.length) return null;
  if (isMovie) {
    return items.find((x) => /full/i.test(`${x.name || ''} ${x.slug || ''}`)) || items[0];
  }
  const target = parseInt(epNum, 10) || 1;
  const matched = items.find((e) => parseEpNum(e.name) === target || parseEpNum(e.slug) === target);
  if (matched) return matched;
  if (target >= 1 && target <= items.length) return items[target - 1];
  return null;
}

async function kkphimStreams(info, season, episode, origin) {
  const api = 'https://phimapi.com';
  const referer = 'https://phimapi.com/';
  const headers = { 'User-Agent': UA, Referer: referer };
  const isSeries = info.mediaType === 'tv';

  const seriesCacheKey = `kkphim:${info.titles[0]}:${info.year}:${season}:${isSeries}`;
  let detail = getCached(detailCache, seriesCacheKey, DETAIL_TTL_MS);

  if (!detail) {
    const searchResults = await Promise.all(
      info.titles.map((t) =>
        fetchJson(`${api}/v1/api/tim-kiem?keyword=${encodeURIComponent(t)}&page=1&limit=20`, headers)
      )
    );
    const items = [];
    for (const d of searchResults) {
      for (const i of d?.data?.items || []) {
        if (i?.slug) {
          items.push({ slug: i.slug, name: i.name, originalName: i.origin_name, year: i.year });
        }
      }
    }
    const cands = rankCandidates(items, info.titles, info.year, season, isSeries);
    for (const cand of cands) {
      const d = await fetchJson(`${api}/phim/${encodeURIComponent(cand.slug)}`, headers);
      if (!d?.status || !d?.movie) continue;
      const m = d.movie;
      detail = {
        name: m.name,
        lang: m.lang,
        quality: m.quality,
        type: ['series', 'hoathinh', 'tvshows'].includes(m.type) ? 'series' : 'movie',
        servers: (d.episodes || []).map((s) => ({
          serverName: s.server_name || 'Vietsub',
          items: (s.server_data || []).map((e) => ({
            name: e.name,
            slug: e.slug,
            filename: e.filename,
            m3u8: e.link_m3u8 || null,
            embed: e.link_embed || null
          }))
        }))
      };
      setCached(detailCache, seriesCacheKey, detail);
      break;
    }
  }

  if (!detail) return [];
  const isMovie = detail.type !== 'series';
  const out = [];
  for (const server of detail.servers) {
    const ep = pickEpisode(server.items, isMovie ? null : episode, isMovie);
    if (!ep) continue;
    const rawUrl = ep.m3u8 || extractUrlParam(ep.embed);
    if (!rawUrl) continue;
    out.push(
      buildStremioStream({
        origin,
        provName: 'KKphim',
        referer,
        movieName: detail.name,
        epLabel: isMovie ? ep.name || 'Full' : `Tập ${episode}`,
        audio: detectAudio(server.serverName, detectAudio(detail.lang, 'Vietsub')),
        quality: qualityFromText(ep.filename || ep.name, detail.quality),
        rawUrl
      })
    );
  }
  return out;
}

async function resolveVsmovEmbed(embedUrl, referer) {
  const html = await fetchText(embedUrl, { 'User-Agent': UA, Referer: referer });
  if (!html) return null;
  const bm = html.match(/baseUrl\s*=\s*"([^"]+)"/);
  const vh = html.match(/videoHash\s*=\s*"([^"]+)"/);
  if (bm && vh) return `${bm[1]}/stream/${vh[1]}/master.m3u8`;
  const m = html.match(/https?:\/\/[^"'\s]+\.m3u8[^"'\s]*/i);
  return m ? m[0] : null;
}

async function phim4kStreams(info, season, episode, origin) {
  const api = 'https://vsmov.com/api';
  const referer = 'https://vsmov.com/';
  const headers = { 'User-Agent': UA, Referer: referer };
  const isSeries = info.mediaType === 'tv';

  const cacheKey = `phim4k:${info.titles[0]}:${info.year}:${season}:${isSeries}`;
  let detail = getCached(detailCache, cacheKey, DETAIL_TTL_MS);

  if (!detail) {
    const searchResults = await Promise.all(
      info.titles.map((t) =>
        fetchJson(`${api}/tim-kiem?keyword=${encodeURIComponent(t)}&page=1`, headers)
      )
    );
    const items = [];
    for (const d of searchResults) {
      for (const i of d?.items || d?.data?.items || []) {
        if (i?.slug) items.push({ slug: i.slug, name: i.name, originalName: i.origin_name, year: i.year });
      }
    }
    const cands = rankCandidates(items, info.titles, info.year, season, isSeries);
    for (const cand of cands) {
      const d = await fetchJson(`${api}/phim/${encodeURIComponent(cand.slug)}`, headers);
      const m = d?.movie || d?.data?.movie;
      if (!m) continue;
      const eps = d.episodes || d?.data?.episodes || [];
      detail = {
        name: m.name,
        lang: m.lang,
        quality: m.quality,
        type: ['series', 'hoathinh', 'tvshows'].includes(m.type) ? 'series' : 'movie',
        servers: eps.map((s) => ({
          serverName: s.server_name || 'Vietsub',
          items: (s.server_data || s.items || []).map((e) => ({
            name: e.name,
            slug: e.slug,
            filename: e.filename,
            m3u8: e.link_m3u8 || e.m3u8 || null,
            embed: e.link_embed || e.embed || null
          }))
        }))
      };
      setCached(detailCache, cacheKey, detail);
      break;
    }
  }

  if (!detail) return [];
  const isMovie = detail.type !== 'series';
  const out = [];
  for (const server of detail.servers) {
    const ep = pickEpisode(server.items, isMovie ? null : episode, isMovie);
    if (!ep) continue;
    let rawUrl = ep.m3u8 || null;
    if (!rawUrl && ep.embed) {
      rawUrl = extractUrlParam(ep.embed) || (await resolveVsmovEmbed(ep.embed, referer));
    }
    if (!rawUrl) continue;
    out.push(
      buildStremioStream({
        origin,
        provName: 'Phim4K',
        referer,
        movieName: detail.name,
        epLabel: isMovie ? ep.name || 'Full' : `Tập ${episode}`,
        audio: detectAudio(server.serverName, detectAudio(detail.lang, 'Vietsub')),
        quality: qualityFromText(ep.filename || ep.name, detail.quality),
        rawUrl
      })
    );
  }
  return out;
}

async function nguoncStreams(info, season, episode, origin) {
  const api = 'https://phim.nguonc.com/api';
  const referer = 'https://phim.nguonc.com/';
  const headers = { 'User-Agent': UA, Referer: referer };
  const isSeries = info.mediaType === 'tv';

  const cacheKey = `nguonc:${info.titles[0]}:${info.year}:${season}:${isSeries}`;
  let m = getCached(detailCache, cacheKey, DETAIL_TTL_MS);

  if (!m) {
    const searchResults = await Promise.all(
      info.titles.map((t) =>
        fetchJson(`${api}/films/search?keyword=${encodeURIComponent(t)}&page=1`, headers)
      )
    );
    const items = [];
    for (const d of searchResults) {
      for (const i of d?.items || []) {
        if (i?.slug) items.push({ slug: i.slug, name: i.name, originalName: i.original_name, year: i.year });
      }
    }
    const cands = rankCandidates(items, info.titles, info.year, season, isSeries);
    for (const cand of cands) {
      const d = await fetchJson(`${api}/film/${encodeURIComponent(cand.slug)}`, headers);
      const mv = d?.movie || d;
      if (!mv?.name && !mv?.slug) continue;
      m = mv;
      setCached(detailCache, cacheKey, m);
      break;
    }
  }

  if (!m) return [];
  const isMovie = !(parseInt(m.total_episodes, 10) > 1 || (m.current_episode && !/full/i.test(String(m.current_episode))));
  const out = [];
  for (const server of m.episodes || []) {
    const ep = pickEpisode(server.items || [], isMovie ? null : episode, isMovie);
    if (!ep?.m3u8) continue;
    out.push(
      buildStremioStream({
        origin,
        provName: 'NguonC',
        referer,
        movieName: m.name,
        epLabel: isMovie ? ep.name || 'Full' : `Tập ${episode}`,
        audio: detectAudio(server.server_name, detectAudio(m.language, 'Vietsub')),
        quality: m.quality || 'HD',
        rawUrl: ep.m3u8
      })
    );
  }
  return out;
}

export async function getStremioStreams(stremioType, rawId, origin) {
  const parsed = parseStremioId(rawId);
  const info = await resolveMetadata(stremioType, parsed);
  if (!info?.titles?.length) return [];

  const results = await Promise.allSettled([
    kkphimStreams(info, parsed.season, parsed.episode, origin),
    phim4kStreams(info, parsed.season, parsed.episode, origin),
    nguoncStreams(info, parsed.season, parsed.episode, origin)
  ]);

  const seen = new Set();
  const streams = [];
  for (const r of results) {
    if (r.status !== 'fulfilled' || !Array.isArray(r.value)) continue;
    for (const s of r.value) {
      if (!s?.url || seen.has(s.url)) continue;
      seen.add(s.url);
      streams.push(s);
    }
  }
  return streams;
}
