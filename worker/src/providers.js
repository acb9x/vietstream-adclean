export const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

const metaCache = new Map();
const detailCache = new Map();
const META_TTL_MS = 6 * 60 * 60 * 1000;
const DETAIL_TTL_MS = 15 * 60 * 1000;
const KV_META_TTL_S = 12 * 60 * 60;
const KV_DETAIL_TTL_S = 20 * 60;
const KV_NOTFOUND_TTL_S = 30 * 60;

function withTimeout(promise, timeoutMs, fallback = []) {
  let timer;
  const timeoutPromise = new Promise((resolve) => {
    timer = setTimeout(() => resolve(fallback), timeoutMs);
  });
  return Promise.race([
    Promise.resolve(promise).catch(() => fallback),
    timeoutPromise
  ]).finally(() => clearTimeout(timer));
}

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

async function getCacheLayered(map, key, ttlMs, kv, kvKey) {
  const mem = getCached(map, key, ttlMs);
  if (mem) return mem;
  if (kv && kvKey) {
    try {
      const raw = await kv.get(kvKey);
      if (raw) {
        const parsed = JSON.parse(raw);
        setCached(map, key, parsed);
        return parsed;
      }
    } catch {
      // ignore KV errors
    }
  }
  return null;
}

async function setCacheLayered(map, key, val, kv, kvKey, kvTtlS) {
  setCached(map, key, val);
  if (kv && kvKey) {
    try {
      await kv.put(kvKey, JSON.stringify(val), { expirationTtl: kvTtlS });
    } catch {
      // ignore KV write errors
    }
  }
}

export function buildManifest() {
  return {
    id: 'org.acb9x.vietstream.adclean',
    version: '1.10.0',
    name: 'Phim Việt',
    description:
      'Nguồn phim Việt 100% Cloud cho cả PC, Điện thoại & Google TV (YanHH3D 4K + Sv2 đa CDN, HHDragon 4K/FHD Thuyết Minh dự phòng, KKphim, HHTQ.net, HHHTQ, Phim4K) — tự động nạp ẩn tập tiếp theo siêu tốc, tự quy đổi tập liên tục khi phim dài chia mùa (không quay về Tập 1), tải trực tiếp BYTERANGE, lọc sạch QC và tự nối tập.',
    logo: 'https://raw.githubusercontent.com/acb9x/vietstream-adclean/main/nuvio-plugin/logo.svg',
    resources: ['stream'],
    types: ['movie', 'series'],
    idPrefixes: ['tt', 'tmdb:', 'kitsu:'],
    catalogs: []
  };
}

export function normalizeStremioId(rawId) {
  try {
    return decodeURIComponent(String(rawId || '')).replace(/\.json$/i, '').trim();
  } catch {
    return String(rawId || '').replace(/\.json$/i, '').trim();
  }
}

export function computeNextEpisodeId(rawId) {
  const canonical = normalizeStremioId(rawId);
  if (!canonical) return null;
  if (canonical.startsWith('tmdb:')) {
    const parts = canonical.slice(5).split(':');
    if (parts.length < 3) return null;
    const ep = parseInt(parts[2], 10);
    if (!Number.isFinite(ep) || ep < 1 || ep >= 5000) return null;
    return `tmdb:${parts[0]}:${parts[1]}:${ep + 1}`;
  }
  if (canonical.startsWith('kitsu:')) {
    const parts = canonical.slice(6).split(':');
    if (parts.length >= 3) {
      const ep = parseInt(parts[2], 10);
      if (!Number.isFinite(ep) || ep < 1 || ep >= 5000) return null;
      return `kitsu:${parts[0]}:${parts[1]}:${ep + 1}`;
    }
    if (parts.length === 2) {
      const ep = parseInt(parts[1], 10);
      if (!Number.isFinite(ep) || ep < 1 || ep >= 5000) return null;
      return `kitsu:${parts[0]}:${ep + 1}`;
    }
    return null;
  }
  const parts = canonical.split(':');
  if (parts.length < 3) return null;
  const ep = parseInt(parts[2], 10);
  if (!Number.isFinite(ep) || ep < 1 || ep >= 5000) return null;
  return `${parts[0]}:${parts[1]}:${ep + 1}`;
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
  if (decoded.startsWith('kitsu:')) {
    const parts = decoded.slice(6).split(':');
    if (parts.length >= 3) {
      return {
        idType: 'kitsu',
        baseId: parts[0],
        season: parseInt(parts[1], 10) || 1,
        episode: parseInt(parts[2], 10) || 1
      };
    }
    return {
      idType: 'kitsu',
      baseId: parts[0],
      season: 1,
      episode: parseInt(parts[1], 10) || 1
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

export function stripSeasonSuffix(str) {
  if (!str) return '';
  const cleaned = String(str)
    .replace(/\(\s*(?:ph[ầa]n|season|part|s)\s*\d+\s*\)/gi, ' ')
    .replace(/(?:[-–—:]\s*|\s+)(?:ph[ầa]n|season|part)\s*\d+\s*$/gi, ' ')
    .replace(/\s+\bs\s*\d{1,2}\s*$/gi, ' ');
  return normTitle(cleaned);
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
  rawUrl,
  serverNote = '',
  seriesId = ''
}) {
  const q = quality || 'HD';
  const a = audio || 'Vietsub';
  const bg = makeBingeGroup(provName, a, q);
  const sidParam = seriesId ? `&sid=${encodeURIComponent(seriesId)}&bg=${encodeURIComponent(bg)}` : '';
  const isDirectVideo = /\.(?:mp4|mkv|webm)(?:$|\?)/i.test(rawUrl);
  const playUrl = isDirectVideo
    ? rawUrl
    : `${origin}/clean.m3u8?url=${encodeURIComponent(rawUrl)}${referer ? `&ref=${encodeURIComponent(referer)}` : ''}${sidParam}`;

  const reqHeaders = { 'User-Agent': UA };
  if (referer) reqHeaders.Referer = referer;

  const titleLine = [epLabel, movieName].filter(Boolean).join(' • ') + (serverNote ? ` (${serverNote})` : '');

  return {
    name: `${provName}\n${q} · ${a}`,
    description: `${titleLine}\n🛡️ Sạch QC · Tự nối tập`,
    url: playUrl,
    behaviorHints: {
      bingeGroup: bg,
      notWebReady: true,
      proxyHeaders: {
        request: reqHeaders
      }
    }
  };
}

async function fetchJson(url, headers = { 'User-Agent': UA }, timeoutMs = 7000) {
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

async function fetchText(url, headers = { 'User-Agent': UA }, timeoutMs = 7000) {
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

function detectAnimationFromTmdb(rec) {
  if (!rec) return null;
  if (Array.isArray(rec.genre_ids) && rec.genre_ids.length) {
    return rec.genre_ids.includes(16);
  }
  if (Array.isArray(rec.genres) && rec.genres.length) {
    return rec.genres.some((g) => g?.id === 16 || /animation/i.test(String(g?.name || '')));
  }
  return null;
}

async function resolveMetadata(stremioType, parsed, tmdbApiKey = '', kv = null) {
  const cacheKey = `${stremioType}:${parsed.idType}:${parsed.baseId}`;
  const kvKey = `m2:${cacheKey}`;
  const cached = await getCacheLayered(metaCache, cacheKey, META_TTL_MS, kv, kvKey);
  if (cached) return cached;

  const tmdbType = stremioType === 'series' ? 'tv' : 'movie';
  const tmdbKey = String(tmdbApiKey || '').trim();
  const titles = [];
  let year = null;
  let tmdbId = parsed.idType === 'tmdb' ? parsed.baseId : null;
  let imdbId = parsed.idType === 'imdb' ? parsed.baseId : null;
  let isAnimation = parsed.idType === 'kitsu' ? true : null;

  const pushTitle = (t) => {
    if (!t) return;
    const nt = normTitle(t);
    if (!nt) return;
    if (!titles.some((existing) => normTitle(existing) === nt)) {
      titles.push(String(t).trim());
    }
  };

  if (parsed.idType === 'kitsu') {
    const km = await fetchJson(
      `https://anime-kitsu.strem.fun/meta/anime/kitsu:${encodeURIComponent(parsed.baseId)}.json`,
      { 'User-Agent': UA },
      5500
    );
    const meta = km?.meta;
    if (meta) {
      pushTitle(meta.name);
      for (const al of meta.aliases || []) pushTitle(al);
      if (meta.imdb_id && /^tt\d+$/i.test(meta.imdb_id)) imdbId = meta.imdb_id;
      year = parseInt(String(meta.year || meta.releaseInfo || '').slice(0, 4), 10) || null;
    } else {
      const ka = await fetchJson(
        `https://kitsu.io/api/edge/anime/${encodeURIComponent(parsed.baseId)}`,
        { 'User-Agent': UA, Accept: 'application/vnd.api+json' },
        5500
      );
      const attr = ka?.data?.attributes;
      if (attr) {
        pushTitle(attr.canonicalTitle);
        pushTitle(attr.titles?.en);
        pushTitle(attr.titles?.en_jp);
        year = parseInt(String(attr.startDate || '').slice(0, 4), 10) || null;
      }
    }
    // Enrich Kitsu anime with Vietnamese title + tmdbId via IMDb -> TMDB when available
    if (imdbId && tmdbKey) {
      const found = await fetchJson(
        `https://api.themoviedb.org/3/find/${encodeURIComponent(imdbId)}?api_key=${encodeURIComponent(tmdbKey)}&external_source=imdb_id&language=vi-VN`,
        { 'User-Agent': UA },
        5500
      );
      const rec = found?.tv_results?.[0] || found?.movie_results?.[0] || null;
      if (rec) {
        if (rec.id) tmdbId = String(rec.id);
        const viName = rec.name || rec.title;
        if (viName && normTitle(viName)) {
          // Put Vietnamese title first for better VN site search matching
          const existingIdx = titles.findIndex((x) => normTitle(x) === normTitle(viName));
          if (existingIdx >= 0) titles.splice(existingIdx, 1);
          titles.unshift(viName.trim());
        }
      }
    }
  } else {
    let needsEnglishTitle = false;
    if (tmdbKey) {
      let rec = null;
      if (parsed.idType === 'imdb') {
        const found = await fetchJson(
          `https://api.themoviedb.org/3/find/${encodeURIComponent(parsed.baseId)}?api_key=${encodeURIComponent(tmdbKey)}&external_source=imdb_id&language=vi-VN`,
          { 'User-Agent': UA },
          6000
        );
        const list = tmdbType === 'tv' ? found?.tv_results : found?.movie_results;
        rec = list?.[0] || null;
        if (rec?.id) tmdbId = String(rec.id);
      } else {
        rec = await fetchJson(
          `https://api.themoviedb.org/3/${tmdbType}/${encodeURIComponent(parsed.baseId)}?api_key=${encodeURIComponent(tmdbKey)}&language=vi-VN&append_to_response=external_ids`,
          { 'User-Agent': UA },
          6000
        );
        if (rec?.external_ids?.imdb_id) imdbId = rec.external_ids.imdb_id;
      }
      if (rec) {
        pushTitle(rec.title || rec.name);
        const orig = rec.original_title || rec.original_name;
        pushTitle(orig);
        // Non-Latin originals (Chinese/Korean/Japanese) normalize to empty; fetch English title too
        if (!orig || !normTitle(orig)) needsEnglishTitle = true;
        const ds = rec.release_date || rec.first_air_date || '';
        year = parseInt(String(ds).slice(0, 4), 10) || null;
        const anim = detectAnimationFromTmdb(rec);
        if (anim !== null) isAnimation = anim;
      }
    }

    // Fetch English title via TMDB en-US (works for both tmdb: and imdb:) or Cinemeta fallback
    if ((needsEnglishTitle || titles.length < 2) && tmdbId && tmdbKey) {
      const enRec = await fetchJson(
        `https://api.themoviedb.org/3/${tmdbType}/${encodeURIComponent(tmdbId)}?api_key=${encodeURIComponent(tmdbKey)}&language=en-US`,
        { 'User-Agent': UA },
        5000
      );
      if (enRec) {
        pushTitle(enRec.title || enRec.name);
        if (isAnimation === null) {
          const anim = detectAnimationFromTmdb(enRec);
          if (anim !== null) isAnimation = anim;
        }
      }
    }

    if (parsed.idType === 'imdb' && titles.length < 2) {
      const cm = await fetchJson(
        `https://v3-cinemeta.strem.io/meta/${stremioType}/${encodeURIComponent(parsed.baseId)}.json`,
        { 'User-Agent': UA },
        5000
      );
      const meta = cm?.meta;
      if (meta) {
        pushTitle(meta.name);
        if (!year) {
          year = parseInt(String(meta.year || meta.releaseInfo || '').slice(0, 4), 10) || null;
        }
        if (isAnimation === null && Array.isArray(meta.genres) && meta.genres.length) {
          isAnimation = meta.genres.some((g) => /animation|anime/i.test(String(g)));
        }
      }
    }
  }

  const info = {
    titles: titles.slice(0, 4),
    year,
    mediaType: tmdbType,
    tmdbId,
    imdbId,
    isAnimation
  };
  if (info.titles.length) {
    await setCacheLayered(metaCache, cacheKey, info, kv, kvKey, KV_META_TTL_S);
  }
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
  if (/\bfhd\b|1080p?/i.test(s)) return 'FHD';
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

export function seasonMarker(item) {
  if (item?.tmdbSeason != null && item.tmdbSeason !== '' && !Number.isNaN(Number(item.tmdbSeason))) {
    return parseInt(item.tmdbSeason, 10);
  }
  const hay = `${item?.name || ''} ${item?.originalName || ''}`.toLowerCase();
  let m = hay.match(/(?:ph[ầa]n|season|part)\s*(\d+)/i);
  if (m) return parseInt(m[1], 10);
  m = hay.match(/\bs\s*(\d{1,2})\b/i);
  return m ? parseInt(m[1], 10) : null;
}

export function seasonRangeMarker(item) {
  const hay = `${item?.name || ''} ${item?.originalName || ''}`.toLowerCase();
  const rangeM = hay.match(/(?:ph[ầa]n|season|part)\s*(\d+)\s*[-–—]\s*(\d+)/i);
  if (rangeM) {
    const start = parseInt(rangeM[1], 10);
    const end = parseInt(rangeM[2], 10);
    if (Number.isFinite(start) && Number.isFinite(end) && end >= start) {
      return { start, end };
    }
  }
  const single = seasonMarker(item);
  return single != null ? { start: single, end: single } : null;
}

export function computeAbsoluteEpisode(season, episode, seasonCounts, startSeason = 1) {
  const sn = parseInt(season, 10) || 1;
  const ep = parseInt(episode, 10) || 1;
  const start = parseInt(startSeason, 10) || 1;
  if (sn <= start || !seasonCounts || typeof seasonCounts !== 'object') return ep;
  let offset = 0;
  for (let s = start; s < sn; s++) {
    const cnt = parseInt(seasonCounts[s] ?? seasonCounts[String(s)], 10);
    if (!Number.isFinite(cnt) || cnt <= 0) return ep;
    offset += cnt;
  }
  return offset + ep;
}

export function resolveEffectiveEpisode(item, season, episode, seasonCounts) {
  const sn = parseInt(season, 10) || 1;
  const ep = parseInt(episode, 10) || 1;
  if (sn <= 1) return ep;
  const sr = seasonRangeMarker(item);
  if (!sr) {
    // Continuous single-slug series hosting all seasons sequentially (tap-1..tap-N)
    return computeAbsoluteEpisode(sn, ep, seasonCounts, 1);
  }
  if (sr.end > sr.start && sn > sr.start && sn <= sr.end) {
    // Combined season range (e.g. "Phần 5-6" when requesting Season 6)
    return computeAbsoluteEpisode(sn, ep, seasonCounts, sr.start);
  }
  return ep;
}

function hasSeasonMapCoverage(map, targetSeason) {
  if (!map || typeof map !== 'object') return false;
  for (let s = 1; s < targetSeason; s++) {
    const cnt = parseInt(map[s] ?? map[String(s)], 10);
    if (!Number.isFinite(cnt) || cnt <= 0) return false;
  }
  return true;
}

async function resolveSeasonCounts(parsed, info, tmdbApiKey = '', kv = null) {
  const targetSeason = parseInt(parsed?.season, 10) || 1;
  if (targetSeason <= 1) return null;

  const cacheKey = `sc2:${parsed.idType}:${parsed.baseId}:${targetSeason}`;
  const kvKey = `sc2:${parsed.idType}:${parsed.baseId}:${targetSeason}`;
  const cached = await getCacheLayered(metaCache, cacheKey, META_TTL_MS, kv, kvKey);
  if (cached) return cached.__empty ? null : cached;

  let tmdbMap = null;
  const tmdbKey = String(tmdbApiKey || '').trim();
  if (info?.tmdbId && tmdbKey) {
    const tv = await fetchJson(
      `https://api.themoviedb.org/3/tv/${encodeURIComponent(info.tmdbId)}?api_key=${encodeURIComponent(tmdbKey)}&language=en-US`,
      { 'User-Agent': UA },
      4500
    );
    if (Array.isArray(tv?.seasons)) {
      const m = {};
      for (const s of tv.seasons) {
        if (Number.isInteger(s.season_number) && s.season_number > 0 && (s.episode_count || 0) > 0) {
          m[s.season_number] = s.episode_count;
        }
      }
      if (Object.keys(m).length > 0) tmdbMap = m;
    }
  }

  // If TMDB covers seasons 1..targetSeason (e.g. Battle Through the Heavens S1..S5), use TMDB
  if (tmdbMap && hasSeasonMapCoverage(tmdbMap, targetSeason) && tmdbMap[targetSeason]) {
    await setCacheLayered(metaCache, cacheKey, tmdbMap, kv, kvKey, KV_META_TTL_S);
    return tmdbMap;
  }

  // Otherwise (e.g. TMDB uses 1 continuous season while Cinemeta split into S1..S8 like PNTT / Swallowed Star),
  // read Cinemeta's per-season counts so S2E1 / S6E1 accurately translates to the true continuous episode number!
  if (info?.imdbId) {
    const cm = await fetchJson(
      `https://v3-cinemeta.strem.io/meta/series/${encodeURIComponent(info.imdbId)}.json`,
      { 'User-Agent': UA },
      4500
    );
    const vids = cm?.meta?.videos;
    if (Array.isArray(vids) && vids.length > 0) {
      const cmMap = {};
      for (const v of vids) {
        const sn = Number.isInteger(v?.season) ? v.season : parseInt(v?.season, 10);
        if (Number.isFinite(sn) && sn > 0) {
          cmMap[sn] = (cmMap[sn] || 0) + 1;
        }
      }
      if (hasSeasonMapCoverage(cmMap, targetSeason)) {
        await setCacheLayered(metaCache, cacheKey, cmMap, kv, kvKey, KV_META_TTL_S);
        return cmMap;
      }
    }
  }

  const chosen = tmdbMap && hasSeasonMapCoverage(tmdbMap, targetSeason) ? tmdbMap : null;
  await setCacheLayered(metaCache, cacheKey, chosen || { __empty: true }, kv, kvKey, KV_META_TTL_S);
  return chosen;
}

export function isYanTrailerPage(html) {
  const src = String(html || '');
  if (!src) return false;
  const titleM = src.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  const h1M = src.match(/<h1[^>]*>([\s\S]*?)<\/h1>/i);
  const heading = `${titleM ? titleM[1] : ''} ${h1M ? h1M[1] : ''}`.replace(/<[^>]+>/g, ' ');
  return /\b(?:t[ậa]p\s*\d+\s*tl|tl\s*(?:thuy[ếe]t\s*minh|vietsub)|trailer|preview)\b/i.test(heading);
}

export function extractYanMaxEpisode(html, slug) {
  const escapedSlug = String(slug || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  if (!escapedSlug) return 0;
  const re = new RegExp(
    `<a\\b[^>]*href="(?:https?:\\/\\/[^"]+)?\\/${escapedSlug}\\/tap-([^"#?]+)"[^>]*>([\\s\\S]*?)<\\/a>`,
    'gi'
  );
  let maxEp = 0;
  let m;
  while ((m = re.exec(String(html || '')))) {
    const tail = (m[1] || '').replace(/\/+$/, '').toLowerCase();
    const label = (m[2] || '').replace(/<[^>]+>/g, ' ');
    if (/\b(?:tl|trailer|preview)\b/i.test(label) || /(?:^|-)tl(?:-|\d|$)|trailer|preview/i.test(tail)) {
      continue;
    }
    const rangeM = tail.match(/^0*(\d+)-0*(\d+)(?:-[a-z0-9-]+)?$/);
    if (rangeM) {
      const end = parseInt(rangeM[2], 10);
      if (Number.isFinite(end) && end > maxEp && end < 5000) maxEp = end;
      continue;
    }
    const numM = tail.match(/^0*(\d+)(?:-(?:ova|p\d+|fix|remake|end|full|v\d+)|ova)?$/);
    if (numM) {
      const ep = parseInt(numM[1], 10);
      if (Number.isFinite(ep) && ep > maxEp && ep < 5000) maxEp = ep;
    }
  }
  return maxEp;
}

export function scoreItem(item, titlesOrInfo, yearOrSeason, seasonOrIsSeries, maybeIsSeries) {
  let titles;
  let year;
  let season;
  let isSeries;
  let targetTmdbId = null;
  let targetImdbId = null;

  if (titlesOrInfo && !Array.isArray(titlesOrInfo) && typeof titlesOrInfo === 'object') {
    titles = titlesOrInfo.titles || [];
    year = titlesOrInfo.year ?? null;
    targetTmdbId = titlesOrInfo.tmdbId ? String(titlesOrInfo.tmdbId) : null;
    targetImdbId = titlesOrInfo.imdbId ? String(titlesOrInfo.imdbId).toLowerCase() : null;
    season = parseInt(yearOrSeason, 10) || 1;
    isSeries = Boolean(seasonOrIsSeries);
  } else {
    titles = Array.isArray(titlesOrInfo) ? titlesOrInfo : [];
    year = yearOrSeason;
    season = parseInt(seasonOrIsSeries, 10) || 1;
    isSeries = Boolean(maybeIsSeries);
  }

  const sr = seasonRangeMarker(item);
  const sn = sr ? sr.start : null;
  const seasonMatches = sr != null && season >= sr.start && season <= sr.end;
  const itemHay = `${item?.name || ''} ${item?.originalName || ''}`;
  const isSpinoffItem = /\b(?:ova|movie|special|đ[ặa]c\s*bi[ệe]t)\b/i.test(itemHay);
  const queryWantsSpinoff = titles.some((t) => /\b(?:ova|movie|special|đ[ặa]c\s*bi[ệe]t)\b/i.test(String(t || '')));

  // Tier A: Exact TMDB ID or IMDb ID match (immune to multi-season release-year drift!)
  const itemTmdbId = item?.tmdbId ? String(item.tmdbId) : null;
  const itemImdbId = item?.imdbId ? String(item.imdbId).toLowerCase() : null;
  if ((targetTmdbId && itemTmdbId && itemTmdbId === targetTmdbId) || (targetImdbId && itemImdbId && itemImdbId === targetImdbId)) {
    let idScore = targetTmdbId && itemTmdbId === targetTmdbId ? 200 : 190;
    if (isSeries) {
      if (sr != null) {
        if (!seasonMatches) return -300;
        idScore += 60;
      } else if (season > 1) {
        idScore += 5;
      } else {
        idScore += 20;
      }
      if (isSpinoffItem && !queryWantsSpinoff) idScore -= 80;
    } else if (sn != null) {
      idScore -= 80;
    }
    return idScore;
  }

  // Tier B: Normalized title & season-stripped base title match
  let best = -Infinity;
  const origKey = normTitle(item.originalName || item.name);
  const origBase = stripSeasonSuffix(item.originalName || item.name);
  const nameKey = normTitle(item.name);
  const nameBase = stripSeasonSuffix(item.name);

  for (const t of titles) {
    const q = normTitle(t);
    const qBase = stripSeasonSuffix(t);
    if (!q) continue;

    let score = 0;
    if ((origKey && origKey === q) || (origBase && qBase && origBase === qBase)) {
      score += 100;
    } else if ((nameKey && nameKey === q) || (nameBase && qBase && nameBase === qBase)) {
      score += 95;
    } else if (origKey && Math.min(q.length, origKey.length) > 6 && (q.includes(origKey) || origKey.includes(q))) {
      score += 10;
    } else if (nameKey && Math.min(q.length, nameKey.length) > 6 && (q.includes(nameKey) || nameKey.includes(q))) {
      score += 10;
    } else {
      continue;
    }

    const yr = parseInt(year, 10);
    const itY = parseInt(item.year, 10);
    if (itY && yr) {
      if (isSeries && season > 1) {
        // Later seasons air in or after the show's first_air_date year
        if (itY >= yr - 1 && itY <= yr + 20) score += 10;
        else score -= 50;
      } else {
        score += Math.abs(itY - yr) <= 1 ? 20 : -50;
      }
    }

    if (sr != null) {
      if (isSeries && !seasonMatches) return -300;
      score += isSeries && seasonMatches ? 35 : -200;
    }
    if (isSeries && isSpinoffItem && !queryWantsSpinoff) {
      score -= 80;
    }

    if (score > best) best = score;
  }
  return best;
}

function rankCandidates(items, infoOrTitles, yearOrSeason, seasonOrIsSeries, maybeIsSeries) {
  const isInfoObj = infoOrTitles && !Array.isArray(infoOrTitles) && typeof infoOrTitles === 'object';
  const cands = [];
  const seenSlugs = new Set();
  for (const it of items || []) {
    if (!it?.slug || seenSlugs.has(it.slug)) continue;
    seenSlugs.add(it.slug);
    const score = isInfoObj
      ? scoreItem(it, infoOrTitles, yearOrSeason, seasonOrIsSeries)
      : scoreItem(it, infoOrTitles, yearOrSeason, seasonOrIsSeries, maybeIsSeries);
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

function parseKkphimDetail(d) {
  if (!d?.status || !d?.movie) return null;
  const m = d.movie;
  return {
    name: m.name,
    lang: m.lang,
    quality: m.quality,
    tmdbId: m.tmdb?.id ? String(m.tmdb.id) : null,
    tmdbSeason: m.tmdb?.season != null ? Number(m.tmdb.season) : null,
    type: ['series', 'hoathinh', 'tvshows'].includes(m.type) ? 'series' : 'movie',
    servers: (d.episodes || []).map((s) => ({
      serverName: String(s.server_name || 'Vietsub').replace(/\s+/g, ' ').trim(),
      items: (s.server_data || []).map((e) => ({
        name: e.name,
        slug: e.slug,
        filename: e.filename,
        m3u8: e.link_m3u8 || null,
        embed: e.link_embed || null
      }))
    }))
  };
}

async function kkphimStreams(info, season, episode, origin, kv = null, seriesId = '', seasonCounts = null) {
  const api = 'https://phimapi.com';
  const referer = 'https://kkphim2.com/';
  const headers = { 'User-Agent': UA, Referer: 'https://phimapi.com/' };
  const isSeries = info.mediaType === 'tv';
  const targetSeason = parseInt(season, 10) || 1;

  const seriesCacheKey = `kkphim:${info.tmdbId || info.titles[0]}:${info.year}:${targetSeason}:${isSeries}`;
  const kvKey = `d3:${seriesCacheKey}`;
  let detail = await getCacheLayered(detailCache, seriesCacheKey, DETAIL_TTL_MS, kv, kvKey);
  if (detail?.__notFound) return [];

  if (!detail) {
    const searchTitles = info.titles.slice(0, 2);
    const searchResults = await Promise.all(
      searchTitles.map((t) =>
        fetchJson(`${api}/v1/api/tim-kiem?keyword=${encodeURIComponent(t)}&page=1&limit=30`, headers, 5000)
      )
    );
    const anyResponded = searchResults.some(Boolean);
    const items = [];
    for (const d of searchResults) {
      for (const i of d?.data?.items || []) {
        if (i?.slug) {
          items.push({
            slug: i.slug,
            name: i.name,
            originalName: i.origin_name,
            year: i.year,
            tmdbId: i.tmdb?.id || null,
            tmdbSeason: i.tmdb?.season ?? null,
            imdbId: i.imdb?.id || null
          });
        }
      }
    }
    const cands = rankCandidates(items, info, targetSeason, isSeries);
    for (const cand of cands) {
      const d = await fetchJson(`${api}/phim/${encodeURIComponent(cand.slug)}`, headers, 5000);
      const parsed = parseKkphimDetail(d);
      if (!parsed) continue;
      detail = parsed;
      await setCacheLayered(detailCache, seriesCacheKey, detail, kv, kvKey, KV_DETAIL_TTL_S);
      break;
    }

    // Fallback: Direct KKphim TMDB lookup when search missed
    if (!detail && info.tmdbId) {
      const direct = await fetchJson(`${api}/tmdb/${info.mediaType}/${encodeURIComponent(info.tmdbId)}`, headers, 4500);
      const parsed = parseKkphimDetail(direct);
      if (parsed && (!isSeries || parsed.tmdbSeason == null || parsed.tmdbSeason === targetSeason)) {
        detail = parsed;
        await setCacheLayered(detailCache, seriesCacheKey, detail, kv, kvKey, KV_DETAIL_TTL_S);
      }
    }

    if (!detail && anyResponded) {
      await setCacheLayered(detailCache, seriesCacheKey, { __notFound: true }, kv, kvKey, KV_NOTFOUND_TTL_S);
    }
  }

  if (!detail || detail.__notFound) return [];
  const isMovie = detail.type !== 'series';
  const epNum = isMovie ? null : resolveEffectiveEpisode(detail, targetSeason, episode, seasonCounts);
  const out = [];
  for (const server of detail.servers) {
    const ep = pickEpisode(server.items, epNum, isMovie);
    if (!ep) continue;
    const rawUrl = ep.m3u8 || extractUrlParam(ep.embed);
    if (!rawUrl) continue;
    out.push(
      buildStremioStream({
        origin,
        provName: 'KKphim',
        referer,
        movieName: detail.name,
        epLabel: isMovie ? ep.name || 'Full' : `Tập ${epNum}`,
        audio: detectAudio(server.serverName, detectAudio(detail.lang, 'Vietsub')),
        quality: qualityFromText(ep.filename || ep.name, detail.quality),
        rawUrl,
        seriesId
      })
    );
  }
  return out;
}

async function resolveVsmovEmbed(embedUrl, referer) {
  const html = await fetchText(embedUrl, { 'User-Agent': UA, Referer: referer }, 6000);
  if (!html) return null;
  const bm = html.match(/baseUrl\s*=\s*"([^"]+)"/);
  const vh = html.match(/videoHash\s*=\s*"([^"]+)"/);
  if (bm && vh) return `${bm[1]}/stream/${vh[1]}/master.m3u8`;
  const m = html.match(/https?:\/\/[^"'\s]+\.m3u8[^"'\s]*/i);
  return m ? m[0] : null;
}

async function phim4kStreams(info, season, episode, origin, kv = null, seriesId = '', seasonCounts = null) {
  const api = 'https://vsmov.com/api';
  const referer = 'https://vsmov.com/';
  const headers = { 'User-Agent': UA, Referer: referer };
  const isSeries = info.mediaType === 'tv';
  const targetSeason = parseInt(season, 10) || 1;

  const cacheKey = `phim4k:${info.tmdbId || info.titles[0]}:${info.year}:${targetSeason}:${isSeries}`;
  const kvKey = `d3:${cacheKey}`;
  let detail = await getCacheLayered(detailCache, cacheKey, DETAIL_TTL_MS, kv, kvKey);
  if (detail?.__notFound) return [];

  if (!detail) {
    const searchResults = await Promise.all(
      info.titles.slice(0, 2).map((t) =>
        fetchJson(`${api}/tim-kiem?keyword=${encodeURIComponent(t)}&page=1`, headers, 5000)
      )
    );
    const anyResponded = searchResults.some(Boolean);
    const items = [];
    for (const d of searchResults) {
      for (const i of d?.items || d?.data?.items || []) {
        if (i?.slug) {
          items.push({
            slug: i.slug,
            name: i.name,
            originalName: i.origin_name,
            year: i.year,
            tmdbId: i.tmdb?.id || null,
            tmdbSeason: i.tmdb?.season ?? null,
            imdbId: i.imdb?.id || null
          });
        }
      }
    }
    const cands = rankCandidates(items, info, targetSeason, isSeries);
    for (const cand of cands) {
      const d = await fetchJson(`${api}/phim/${encodeURIComponent(cand.slug)}`, headers, 5000);
      const m = d?.movie || d?.data?.movie;
      if (!m) continue;
      const eps = d.episodes || d?.data?.episodes || [];
      detail = {
        name: m.name,
        lang: m.lang,
        quality: m.quality,
        type: ['series', 'hoathinh', 'tvshows'].includes(m.type) ? 'series' : 'movie',
        servers: eps.map((s) => ({
          serverName: String(s.server_name || 'Vietsub').replace(/\s+/g, ' ').trim(),
          items: (s.server_data || s.items || []).map((e) => ({
            name: e.name,
            slug: e.slug,
            filename: e.filename,
            m3u8: e.link_m3u8 || e.m3u8 || null,
            embed: e.link_embed || e.embed || null
          }))
        }))
      };
      await setCacheLayered(detailCache, cacheKey, detail, kv, kvKey, KV_DETAIL_TTL_S);
      break;
    }
    if (!detail && anyResponded) {
      await setCacheLayered(detailCache, cacheKey, { __notFound: true }, kv, kvKey, KV_NOTFOUND_TTL_S);
    }
  }

  if (!detail || detail.__notFound) return [];
  const isMovie = detail.type !== 'series';
  const epNum = isMovie ? null : resolveEffectiveEpisode(detail, targetSeason, episode, seasonCounts);
  const hasDedicated4k = detail.servers.some((s) => /\b4k\b|2160/i.test(s.serverName));
  const labelCounts = new Map();

  const resolved = await Promise.all(
    detail.servers.map(async (server) => {
      const ep = pickEpisode(server.items, epNum, isMovie);
      if (!ep) return null;
      let rawUrl = ep.m3u8 || null;
      if (!rawUrl && ep.embed) {
        rawUrl = extractUrlParam(ep.embed) || (await resolveVsmovEmbed(ep.embed, referer));
      }
      if (!rawUrl) return null;
      const audio = detectAudio(server.serverName, detectAudio(detail.lang, 'Vietsub'));
      const srvIs4k = /\b4k\b|2160/i.test(server.serverName);
      const fallbackQ = hasDedicated4k && !srvIs4k ? 'FHD' : detail.quality;
      const quality = qualityFromText(`${server.serverName} ${ep.filename || ''} ${ep.name || ''}`, fallbackQ);
      return { server, ep, rawUrl, audio, quality };
    })
  );

  // Put 4K servers ahead of FHD/HD
  const valid = resolved.filter(Boolean).sort((a, b) => (b.quality === '4K' ? 1 : 0) - (a.quality === '4K' ? 1 : 0));

  const out = [];
  for (const r of valid) {
    const sig = `${r.quality}|${r.audio}`;
    const count = (labelCounts.get(sig) || 0) + 1;
    labelCounts.set(sig, count);
    const serverNote = count > 1 ? `Sv${count}` : '';
    out.push(
      buildStremioStream({
        origin,
        provName: 'Phim4K',
        referer,
        movieName: detail.name,
        epLabel: isMovie ? r.ep.name || 'Full' : `Tập ${epNum}`,
        audio: r.audio,
        quality: r.quality,
        rawUrl: r.rawUrl,
        serverNote,
        seriesId
      })
    );
  }
  return out;
}

const YAN_ROOTS = ['https://yanhh3d.you', 'https://yanhh3d.im'];
const YAN_PLAYER_HOST_RE = /(?:^|\.)(?:streamrpt2\.site|streamrpt1\.site|streamrpt\.xyz|rptcdn\.site)$/i;

export function isYanPlayerHost(rawUrl) {
  try {
    return YAN_PLAYER_HOST_RE.test(new URL(rawUrl).hostname);
  } catch {
    return false;
  }
}

export function parseYanSearchResults(html, baseRoot) {
  const items = [];
  const seen = new Set();
  const re = /<a\b[^>]*\btitle="([^"]+)"[^>]*\bhref="([^"]+)"[^>]*>|<a\b[^>]*\bhref="([^"]+)"[^>]*\btitle="([^"]+)"[^>]*>/gi;
  let m;
  while ((m = re.exec(String(html || '')))) {
    const title = (m[1] || m[4] || '').trim();
    const rawHref = (m[2] || m[3] || '').trim();
    if (!title || !rawHref) continue;
    let abs;
    try {
      abs = new URL(rawHref, baseRoot).href;
    } catch {
      continue;
    }
    const slug = new URL(abs).pathname.replace(/^\/+|\/+$/g, '');
    if (!slug || slug.includes('/') || seen.has(slug)) continue;
    seen.add(slug);
    items.push({ slug, name: title, originalName: title, year: null, root: new URL(abs).origin });
  }
  return items;
}

export function parseYanButtons(html, baseUrl) {
  const out = [];
  const seen = new Set();
  const re = /<a\b(?=[^>]*\bbtn3dsv\b)[^>]*>([\s\S]*?)<\/a>/gi;
  let m;
  while ((m = re.exec(String(html || '')))) {
    const tag = m[0];
    const srcM = tag.match(/\bdata-src="([^"]+)"/i);
    if (!srcM) continue;
    let abs;
    try {
      abs = new URL(srcM[1], baseUrl).href;
    } catch {
      continue;
    }
    if (!isYanPlayerHost(abs)) continue;
    if (!/\.m3u8(?:[?#]|$)|\/embed\//i.test(abs)) continue;
    if (seen.has(abs)) continue;
    seen.add(abs);
    const label = m[1].replace(/<[^>]+>/g, '').trim() || '1080p';
    out.push({ url: abs, label });
  }
  return out;
}

function yanButtonRank(btn) {
  const l = String(btn.label || '').toUpperCase();
  if (l === '4K') return 100;
  if (l.startsWith('4K')) return 95;
  if (l === '1080') return 80;
  if (l === '1080-') return 75;
  if (l === '1080+') return 70;
  if (l.includes('1080')) return 65;
  return 40;
}

function yanButtonQuality(label) {
  const l = String(label || '').toUpperCase();
  if (l.includes('4K')) return '4K';
  if (l.includes('1080')) return 'FHD';
  return 'HD';
}

function matchSuffixedEpisodeTail(tail, epNum) {
  // Exact numeric (e.g. "19") or suffixed single episode (e.g. "19-ova", "20ova", "22-p2", "189-fix", "19-end", "19-remake")
  // Excludes ranges ("19-25") and trailer/preview tags ("171-tl", "171-trailer").
  const pureM = tail.match(/^0*(\d+)$/);
  if (pureM && parseInt(pureM[1], 10) === epNum) return { exact: true, suffix: '' };
  const sufM = tail.match(/^0*(\d+)(?:-([a-z][a-z0-9-]*)|([a-z][a-z0-9]*))$/);
  if (!sufM || parseInt(sufM[1], 10) !== epNum) return null;
  const suffix = (sufM[2] || sufM[3] || '').toLowerCase();
  if (/^(?:tl|trailer|preview)(?:-|\d|$)/i.test(suffix)) return null;
  return { exact: false, suffix };
}

export function findYanFallbackEpisodeLink(html, slug, epNum, isVietsub, isMovie = false) {
  const escapedSlug = String(slug || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  if (!escapedSlug) return null;
  const prefix = isVietsub ? `/sever2/${escapedSlug}/` : `/${escapedSlug}/`;
  const re = new RegExp(`href="(https?://[^"]+${escapedSlug}/tap-[^"#?]+|${isVietsub ? '/sever2' : ''}/${escapedSlug}/tap-[^"#?]+)"`, 'gi');
  const seen = new Set();
  let suffixedMatch = null;
  let rangeMatch = null;
  let movieMatch = null;
  let m;
  while ((m = re.exec(String(html || '')))) {
    const raw = m[1];
    let pathname;
    try {
      pathname = new URL(raw, 'https://yanhh3d.you').pathname;
    } catch {
      continue;
    }
    if (!pathname.toLowerCase().startsWith(prefix.toLowerCase())) continue;
    if (seen.has(pathname)) continue;
    seen.add(pathname);

    const tail = pathname.slice(prefix.length).replace(/\/+$/, '').toLowerCase();
    if (isMovie) {
      if (/^tap-(?:full|movie)(?:[-_]|$)/.test(tail)) {
        return { url: raw, label: 'Full' };
      }
      if (/^tap-0*1(?:-(?:end|full))?$/.test(tail) && !movieMatch) {
        movieMatch = { url: raw, label: 'Full' };
      }
      continue;
    }
    if (!tail.startsWith('tap-')) continue;
    const epTail = tail.slice(4);
    const matched = matchSuffixedEpisodeTail(epTail, epNum);
    if (matched) {
      if (matched.exact) return { url: raw, label: `Tập ${epNum}` };
      if (!suffixedMatch) suffixedMatch = { url: raw, label: `Tập ${epNum}` };
      continue;
    }
    const rangeM = epTail.match(/^0*(\d+)-0*(\d+)(?:-(?:end|full|ova|p\d+|fix|remake))?$/);
    if (rangeM) {
      const start = parseInt(rangeM[1], 10);
      const end = parseInt(rangeM[2], 10);
      if (epNum >= start && epNum <= end && !rangeMatch) {
        rangeMatch = { url: raw, label: `Tập ${start}-${end}` };
      }
    }
  }
  return movieMatch || suffixedMatch || rangeMatch || null;
}

async function yanhh3dStreams(info, season, episode, origin, kv = null, seriesId = '', seasonCounts = null) {
  const isSeries = info.mediaType === 'tv';
  const cacheKey = `yanhh3d:${info.tmdbId || info.titles[0]}:${season}:${isSeries}`;
  const kvKey = `d3:${cacheKey}`;
  let matched = await getCacheLayered(detailCache, cacheKey, META_TTL_MS, kv, kvKey);
  if (matched?.__notFound) return [];

  if (!matched) {
    let found = null;
    let anyResponded = false;
    for (const root of YAN_ROOTS) {
      const headers = {
        'User-Agent': UA,
        Referer: `${root}/`,
        'X-Requested-With': 'XMLHttpRequest'
      };
      const results = await Promise.all(
        info.titles.slice(0, 2).map((t) =>
          fetchJson(
            `${root}/ajax/search/suggest?ajaxSearch=1&keysearch=${encodeURIComponent(t)}`,
            headers,
            5000
          )
        )
      );
      if (results.some(Boolean)) anyResponded = true;
      const items = [];
      for (const r of results) {
        if (r?.data) items.push(...parseYanSearchResults(r.data, root));
      }
      if (!items.length) continue;
      const cands = rankCandidates(items, info.titles, null, season, isSeries);
      if (cands.length) {
        found = cands[0];
        break;
      }
    }
    if (!found) {
      if (anyResponded) {
        await setCacheLayered(detailCache, cacheKey, { __notFound: true }, kv, kvKey, KV_NOTFOUND_TTL_S);
      }
      return [];
    }
    matched = found;
    await setCacheLayered(detailCache, cacheKey, matched, kv, kvKey, KV_META_TTL_S);
  }

  const root = matched.root || YAN_ROOTS[0];
  const epNum = isSeries ? resolveEffectiveEpisode(matched, season, episode, seasonCounts) : 1;
  const editionSpecs = [
    { audio: 'Thuyết Minh', isVietsub: false, path: `/${matched.slug}/tap-${epNum}` },
    { audio: 'Vietsub', isVietsub: true, path: `/sever2/${matched.slug}/tap-${epNum}` }
  ];

  const pages = await Promise.all(
    editionSpecs.map(async (ed) => {
      const epUrl = `${root}${ed.path}`;
      const html = await fetchText(epUrl, { 'User-Agent': UA, Referer: `${root}/` }, 6000);
      if (!html) return { ...ed, epUrl, html: '', epLabel: isSeries ? `Tập ${epNum}` : 'Full', btns: [] };
      if (isSeries && isYanTrailerPage(html)) {
        return { ...ed, epUrl, html, epLabel: `Tập ${epNum}`, btns: [], isTrailer: true };
      }
      const btns = parseYanButtons(html, epUrl).sort((a, b) => yanButtonRank(b) - yanButtonRank(a));
      return { ...ed, epUrl, html, epLabel: isSeries ? `Tập ${epNum}` : 'Full', btns };
    })
  );

  // Fallback for grouped compilation episodes (e.g. /tap-1-5) or suffixed episodes (/tap-19-ova, /tap-20ova, /tap-22-p2)
  const missing = pages.filter((p) => !p.btns.length && !p.isTrailer);
  if (missing.length) {
    let listHtml = pages.find((p) => p.html)?.html || '';
    if (!listHtml) {
      const overviewHtml =
        (await fetchText(`${root}/${matched.slug}`, { 'User-Agent': UA, Referer: `${root}/` }, 5500)) || '';
      // Series overview only links the latest episode; follow it 1 hop to read the full episode list if needed
      const esc = matched.slug.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const anyEpM = overviewHtml.match(new RegExp(`href="(https?://[^"]+${esc}/tap-[^"#?]+|/${esc}/tap-[^"#?]+)"`, 'i'));
      listHtml = anyEpM
        ? (await fetchText(new URL(anyEpM[1], root).href, { 'User-Agent': UA, Referer: `${root}/` }, 5500)) || overviewHtml
        : overviewHtml;
    }
    if (listHtml) {
      await Promise.all(
        missing.map(async (page) => {
          const fb = findYanFallbackEpisodeLink(listHtml, matched.slug, epNum, page.isVietsub, !isSeries);
          if (!fb) return;
          const fbUrl = new URL(fb.url, root).href;
          if (fbUrl === page.epUrl) return;
          const fbHtml = await fetchText(fbUrl, { 'User-Agent': UA, Referer: `${root}/` }, 6000);
          if (!fbHtml || (isSeries && isYanTrailerPage(fbHtml))) return;
          const btns = parseYanButtons(fbHtml, fbUrl).sort((a, b) => yanButtonRank(b) - yanButtonRank(a));
          if (btns.length) {
            page.epUrl = fbUrl;
            page.epLabel = fb.label;
            page.btns = btns;
          }
        })
      );
    }
  }

  const out = [];
  for (const page of pages) {
    const tierCounts = new Map();
    for (const btn of page.btns) {
      if (/\b(?:trailer|preview|tl)\b/i.test(String(btn.label || ''))) continue;
      const q = yanButtonQuality(btn.label);
      if (q === 'HD') continue;
      const count = (tierCounts.get(q) || 0) + 1;
      if (count > 2) continue;
      tierCounts.set(q, count);
      const isBackup = count > 1;
      const bg = makeBingeGroup(isBackup ? 'YanHH3D-Sv2' : 'YanHH3D', page.audio, q);
      const sidParam = seriesId ? `&sid=${encodeURIComponent(seriesId)}&bg=${encodeURIComponent(bg)}` : '';
      const playUrl = `${origin}/yan.m3u8?src=${encodeURIComponent(btn.url)}&ref=${encodeURIComponent(page.epUrl)}${sidParam}`;
      out.push({
        name: `${isBackup ? 'YanHH3D Sv2' : 'YanHH3D'}\n${q} · ${page.audio}`,
        description: `${page.epLabel} • ${matched.name} (${btn.label}${isBackup ? ' · Dự phòng CDN' : ''})\n🛡️ Sạch QC · Tự nối tập`,
        url: playUrl,
        behaviorHints: {
          bingeGroup: bg,
          notWebReady: true
        }
      });
    }
  }
  return out;
}

const HHDRAGON_ORIGIN = 'https://hhdragon.mom';

export function parseHhDragonSearchResults(html) {
  const items = [];
  const seen = new Set();
  const artRe = /<article\b[\s\S]*?<\/article>/gi;
  let am;
  while ((am = artRe.exec(String(html || '')))) {
    const block = am[0];
    let href = null;
    let name = null;
    const m1 = block.match(/<a\b[^>]*\bhref="(https?:\/\/hhdragon\.mom\/[^"]+)"[^>]*\btitle="([^"]+)"/i);
    const m2 = block.match(/<a\b[^>]*\btitle="([^"]+)"[^>]*\bhref="(https?:\/\/hhdragon\.mom\/[^"]+)"/i);
    if (m1) {
      href = m1[1];
      name = m1[2];
    } else if (m2) {
      name = m2[1];
      href = m2[2];
    }
    if (!href || !name) continue;
    let slug;
    try {
      slug = new URL(href).pathname.replace(/^\/+|\/+$/g, '');
    } catch {
      continue;
    }
    if (!slug || slug.includes('/') || seen.has(slug)) continue;
    seen.add(slug);
    items.push({ slug, name: name.trim(), originalName: name.trim(), year: null });
  }
  return items;
}

export function extractHhDragonEpisodeGroups(html) {
  const groups = [];
  const blockRe =
    /<span[^>]*class="[^"]*halim-server-name[^"]*"[^>]*>([\s\S]*?)<\/span>[\s\S]*?<ul[^>]*class="[^"]*halim-list-eps[^"]*"[^>]*>([\s\S]*?)<\/ul>/gi;
  let bm;
  while ((bm = blockRe.exec(String(html || '')))) {
    const serverLabel = bm[1].replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
    const audio = detectAudio(serverLabel, 'Thuyết Minh');
    const eps = [];
    const seen = new Set();
    const liRe = /<li\b[^>]*>([\s\S]*?)<\/li>/gi;
    let lm;
    while ((lm = liRe.exec(bm[2]))) {
      const li = lm[0];
      const numAttr = (li.match(/\bdata-number="([^"]*)"/i) || [])[1] || '';
      const aM = li.match(/<a\b[^>]*\bhref="(https?:\/\/hhdragon\.mom\/xem-phim-[^"]+)"[^>]*>/i);
      if (!aM) continue;
      const url = aM[1];
      if (seen.has(url)) continue;
      const titleAttr = (li.match(/\btitle="([^"]*)"/i) || [])[1] || '';
      const label = (numAttr || titleAttr || lm[1].replace(/<[^>]+>/g, '')).replace(/\s+/g, ' ').trim();
      if (/\b(?:tl|trailer|preview)\b/i.test(label)) continue;
      seen.add(url);
      eps.push({ url, label });
    }
    if (eps.length) groups.push({ audio, eps });
  }
  return groups;
}

export function findHhDragonEpisodeLinks(htmlOrGroups, epNum, isMovie = false) {
  const groups = Array.isArray(htmlOrGroups) ? htmlOrGroups : extractHhDragonEpisodeGroups(htmlOrGroups);
  const out = [];
  const seenAudio = new Set();
  for (const g of groups) {
    if (seenAudio.has(g.audio)) continue;
    let exact = null;
    let suffixed = null;
    let ranged = null;
    let moviePick = null;
    for (const ep of g.eps) {
      const slugM = ep.url.match(/\/tap-([^/?#]+)/i);
      const tail = (slugM ? slugM[1] : ep.label).toLowerCase();
      if (isMovie) {
        if (/^(?:full|movie|hd)(?:[-_]|$)/i.test(tail)) {
          moviePick = { url: ep.url, audio: g.audio, epLabel: 'Full' };
          break;
        }
        if (!moviePick) moviePick = { url: ep.url, audio: g.audio, epLabel: 'Full' };
        continue;
      }
      const matched = matchSuffixedEpisodeTail(tail, epNum);
      if (matched) {
        if (matched.exact) {
          exact = { url: ep.url, audio: g.audio, epLabel: `Tập ${epNum}` };
          break;
        }
        if (!suffixed) suffixed = { url: ep.url, audio: g.audio, epLabel: `Tập ${epNum}` };
        continue;
      }
      const rangeM = tail.match(/^0*(\d+)-0*(\d+)(?:-(?:end|full|ova|p\d+|fix|remake))?$/);
      if (rangeM && !ranged) {
        const start = parseInt(rangeM[1], 10);
        const end = parseInt(rangeM[2], 10);
        if (epNum >= start && epNum <= end) {
          ranged = { url: ep.url, audio: g.audio, epLabel: `Tập ${start}-${end}` };
        }
      }
    }
    const chosen = isMovie ? moviePick : exact || suffixed || ranged;
    if (chosen) {
      seenAudio.add(g.audio);
      out.push(chosen);
    }
  }
  return out;
}

export function extractHhDragonPlayerUrl(raw) {
  const text = String(raw || '').replace(/\\\//g, '/');
  // 1. halim_hls proxy URL wrapping a direct streamrpt master.m3u8?storage=drive
  const hlsProxyM = text.match(/action=halim_hls&(?:amp;)?u=([^"'&\s<>]+)/i);
  if (hlsProxyM) {
    try {
      const inner = decodeURIComponent(hlsProxyM[1]);
      if (isYanPlayerHost(inner)) return inner;
    } catch {
      // ignore
    }
  }
  // 2. Direct iframe/player URL on streamrpt1.site / streamrpt2.site
  const m = text.match(/https?:\/\/[^"'\s<>\\]*(?:streamrpt2\.site|streamrpt1\.site|streamrpt\.xyz|rptcdn\.site)[^"'\s<>\\]*/i);
  if (m && /\.m3u8(?:[?#]|$)|\/embed\//i.test(m[0])) {
    return m[0];
  }
  return null;
}

export function parseHhDragonSubServers(html) {
  const out = [];
  const seen = new Set();
  const re = /data-subsv-id="(\d+)"[^>]*>([\s\S]*?)<\/span>/gi;
  let m;
  while ((m = re.exec(String(html || '')))) {
    const id = m[1];
    if (seen.has(id)) continue;
    const label = m[2].replace(/<[^>]+>/g, '').trim();
    if (!label) continue;
    if (!/^(?:4k|1080)/i.test(label)) continue;
    seen.add(id);
    out.push({ id, label });
  }
  return out;
}

export async function lookupYanMaxEpisodeForSeries(titles, tmdbId = null, kv = null) {
  const cleanTitles = (Array.isArray(titles) ? titles : [titles]).filter(Boolean).slice(0, 2);
  if (!cleanTitles.length) return 0;
  const cacheKey = `yanhh3d:${tmdbId || cleanTitles[0]}:1:true`;
  const kvKey = `d3:${cacheKey}`;
  let matched = await getCacheLayered(detailCache, cacheKey, META_TTL_MS, kv, kvKey);
  if (matched?.__notFound) return 0;

  if (!matched) {
    const root = YAN_ROOTS[0];
    const headers = {
      'User-Agent': UA,
      Referer: `${root}/`,
      'X-Requested-With': 'XMLHttpRequest'
    };
    const results = await Promise.all(
      cleanTitles.map((t) =>
        fetchJson(`${root}/ajax/search/suggest?ajaxSearch=1&keysearch=${encodeURIComponent(t)}`, headers, 1800)
      )
    );
    const items = [];
    for (const r of results) {
      if (r?.data) items.push(...parseYanSearchResults(r.data, root));
    }
    const cands = rankCandidates(items, cleanTitles, null, 1, true);
    if (!cands.length) return 0;
    matched = cands[0];
    await setCacheLayered(detailCache, cacheKey, matched, kv, kvKey, KV_META_TTL_S);
  }
  if (!matched?.slug) return 0;
  const root = matched.root || YAN_ROOTS[0];
  const html = await fetchText(`${root}/${matched.slug}`, { 'User-Agent': UA, Referer: `${root}/` }, 2000);
  if (!html) return 0;
  return extractYanMaxEpisode(html, matched.slug);
}

async function hhdragonStreams(info, season, episode, origin, kv = null, seriesId = '', seasonCounts = null) {
  const isSeries = info.mediaType === 'tv';
  const headers = { 'User-Agent': UA, Referer: `${HHDRAGON_ORIGIN}/` };
  const cacheKey = `hhdragon:${info.tmdbId || info.titles[0]}:${season}:${isSeries}`;
  const kvKey = `d3:${cacheKey}`;
  let cached = await getCacheLayered(detailCache, cacheKey, DETAIL_TTL_MS, kv, kvKey);
  if (cached?.__notFound) return [];

  if (!cached) {
    const pages = await Promise.all(
      info.titles.slice(0, 2).map((t) =>
        fetchText(`${HHDRAGON_ORIGIN}/?s=${encodeURIComponent(t)}`, headers, 5000)
      )
    );
    const anyResponded = pages.some(Boolean);
    const items = [];
    for (const html of pages) {
      if (html) items.push(...parseHhDragonSearchResults(html));
    }
    const cands = rankCandidates(items, info.titles, null, season, isSeries);
    if (!cands.length) {
      if (anyResponded) {
        await setCacheLayered(detailCache, cacheKey, { __notFound: true }, kv, kvKey, KV_NOTFOUND_TTL_S);
      }
      return [];
    }
    const matched = cands[0];
    const detailHtml = await fetchText(`${HHDRAGON_ORIGIN}/${matched.slug}/`, headers, 5000);
    if (!detailHtml) return [];
    const groups = extractHhDragonEpisodeGroups(detailHtml);
    if (!groups.length) {
      await setCacheLayered(detailCache, cacheKey, { __notFound: true }, kv, kvKey, KV_NOTFOUND_TTL_S);
      return [];
    }
    cached = { matched, groups };
    await setCacheLayered(detailCache, cacheKey, cached, kv, kvKey, KV_DETAIL_TTL_S);
  }

  const { matched, groups } = cached;
  const epNum = isSeries ? resolveEffectiveEpisode(matched, season, episode, seasonCounts) : 1;
  const epLinks = findHhDragonEpisodeLinks(groups, epNum, !isSeries);
  if (!epLinks.length) return [];

  const resolvedPages = await Promise.all(
    epLinks.map(async (ep) => {
      const watchHtml = await fetchText(ep.url, headers, 4500);
      if (!watchHtml) return [];
      const btns = [];
      const seenUrls = new Set();

      const defUrl = extractHhDragonPlayerUrl(watchHtml);
      if (defUrl && !seenUrls.has(defUrl)) {
        seenUrls.add(defUrl);
        btns.push({ url: defUrl, label: '1080' });
      }

      const postIdM = watchHtml.match(/"post_id"\s*:\s*(\d+)/);
      const epSlugM = watchHtml.match(/"episode_slug"\s*:\s*"([^"]+)"/);
      const svM = watchHtml.match(/"server"\s*:\s*"?(\d+)"?/);
      const subsvs = parseHhDragonSubServers(watchHtml);

      // Avoid redundant WordPress admin-ajax calls: if default 1080 URL is already present,
      // only query 4K sub-servers (if any); otherwise query at most 1x 4K + 1x 1080.
      const subsvsToQuery = [];
      const first4k = subsvs.find((sv) => /4k/i.test(sv.label));
      if (first4k) subsvsToQuery.push(first4k);
      if (!defUrl) {
        const first1080 = subsvs.find((sv) => /1080/i.test(sv.label));
        if (first1080) subsvsToQuery.push(first1080);
      }

      if (postIdM && epSlugM && subsvsToQuery.length) {
        const postId = postIdM[1];
        const epSlug = epSlugM[1];
        const serverId = svM ? svM[1] : '0';
        const subResults = await Promise.all(
          subsvsToQuery.map(async (sv) => {
            const ajaxUrl =
              `${HHDRAGON_ORIGIN}/wp-admin/admin-ajax.php?action=halim_player` +
              `&episode_slug=${encodeURIComponent(epSlug)}&server_id=${encodeURIComponent(serverId)}` +
              `&subsv_id=${encodeURIComponent(sv.id)}&post_id=${encodeURIComponent(postId)}&custom_var=`;
            const body = await fetchText(
              ajaxUrl,
              { 'User-Agent': UA, Referer: ep.url, 'X-Requested-With': 'XMLHttpRequest' },
              4000
            );
            const url = extractHhDragonPlayerUrl(body);
            return url ? { url, label: sv.label } : null;
          })
        );
        for (const r of subResults) {
          if (r && !seenUrls.has(r.url)) {
            seenUrls.add(r.url);
            btns.push(r);
          }
        }
      }

      btns.sort((a, b) => yanButtonRank(b) - yanButtonRank(a));
      const picked = new Set();
      const pageStreams = [];
      for (const btn of btns) {
        const q = yanButtonQuality(btn.label);
        if (q === 'HD' || picked.has(q)) continue;
        picked.add(q);
        const bg = makeBingeGroup('HHDragon', ep.audio, q);
        const sidParam = seriesId ? `&sid=${encodeURIComponent(seriesId)}&bg=${encodeURIComponent(bg)}` : '';
        const playUrl = `${origin}/yan.m3u8?src=${encodeURIComponent(btn.url)}&ref=${encodeURIComponent(ep.url)}${sidParam}`;
        pageStreams.push({
          name: `HHDragon\n${q} · ${ep.audio}`,
          description: `${ep.epLabel} • ${matched.name} (${btn.label} · Dự phòng)\n🛡️ Sạch QC · Tự nối tập`,
          url: playUrl,
          behaviorHints: {
            bingeGroup: bg,
            notWebReady: true
          }
        });
      }
      return pageStreams;
    })
  );

  return resolvedPages.flat();
}

const HHTQ_NET_ORIGIN = 'https://hoathinhtrungquoc.net';

export function parseHhtqNetSearchResults(html) {
  const items = [];
  const seen = new Set();
  const artRe = /<article\b[\s\S]*?<\/article>/gi;
  let am;
  while ((am = artRe.exec(String(html || '')))) {
    const block = am[0];
    let href = null;
    let name = null;
    const m1 = block.match(/<a\b[^>]*\bhref="(https?:\/\/hoathinhtrungquoc\.net\/[^"]+)"[^>]*\btitle="([^"]+)"/i);
    const m2 = block.match(/<a\b[^>]*\btitle="([^"]+)"[^>]*\bhref="(https?:\/\/hoathinhtrungquoc\.net\/[^"]+)"/i);
    if (m1) {
      href = m1[1];
      name = m1[2];
    } else if (m2) {
      name = m2[1];
      href = m2[2];
    }
    if (!href || !name) continue;
    let slug;
    try {
      slug = new URL(href).pathname.replace(/^\/+|\/+$/g, '');
    } catch {
      continue;
    }
    if (!slug || slug.includes('/') || seen.has(slug)) continue;
    seen.add(slug);
    const origM = block.match(/class="[^"]*original_title[^"]*"[^>]*>([^<]+)</i);
    const originalName = origM ? origM[1].trim() : name.trim();
    items.push({ slug, name: name.trim(), originalName, year: null });
  }
  return items;
}

function extractAllHhtqNetEpisodeLinks(html) {
  const re = /href="(https?:\/\/hoathinhtrungquoc\.net\/watch-[^"]+\/tap-([^"/]+)-sv(\d+)\.html)"/gi;
  const list = [];
  const seen = new Set();
  let m;
  while ((m = re.exec(String(html || '')))) {
    const url = m[1];
    if (seen.has(url)) continue;
    seen.add(url);
    list.push({ url, epPart: m[2].toLowerCase(), server: parseInt(m[3], 10) || 1 });
  }
  return list;
}

export function findHhtqNetEpisodeLinks(htmlOrLinks, epNum, isMovie = false) {
  const all = Array.isArray(htmlOrLinks) ? htmlOrLinks : extractAllHhtqNetEpisodeLinks(htmlOrLinks);
  const byServer = new Map();
  for (const item of all) {
    const { url, epPart, server } = item;
    if (byServer.has(server)) continue;
    if (isMovie) {
      if (/^(?:full|movie|0*1)(?:[-_]|$)/.test(epPart)) {
        byServer.set(server, {
          url,
          server,
          epSlug: `tap-${epPart}`,
          audio: server === 2 ? 'Thuyết Minh' : 'Vietsub',
          epLabel: 'Full'
        });
      }
      continue;
    }
    const numM = epPart.match(/^0*(\d+)$/);
    if (numM && parseInt(numM[1], 10) === epNum) {
      byServer.set(server, {
        url,
        server,
        epSlug: `tap-${epPart}`,
        audio: server === 2 ? 'Thuyết Minh' : 'Vietsub',
        epLabel: `Tập ${epNum}`
      });
    }
  }
  return Array.from(byServer.values()).sort((a, b) => a.server - b.server);
}

export function extractHhtqNetMediaUrl(rawResponse) {
  if (!rawResponse) return null;
  let text = String(rawResponse);
  try {
    const parsed = JSON.parse(text);
    if (parsed?.data?.sources) text = String(parsed.data.sources);
  } catch {
    // fallback to raw text scan
  }
  const m = text.match(/https?(?::\\\/\\\/|:\/\/)[^"'\s<>]+?\.m3u8(?:[^"'\s<>]*)?/i);
  return m ? m[0].replace(/\\\//g, '/') : null;
}

async function hoathinhtqStreams(info, season, episode, origin, kv = null, seriesId = '', seasonCounts = null) {
  const isSeries = info.mediaType === 'tv';
  const headers = { 'User-Agent': UA, Referer: `${HHTQ_NET_ORIGIN}/` };
  const cacheKey = `hhtqnet:${info.tmdbId || info.titles[0]}:${season}:${isSeries}`;
  const kvKey = `d3:${cacheKey}`;
  let cached = await getCacheLayered(detailCache, cacheKey, DETAIL_TTL_MS, kv, kvKey);
  if (cached?.__notFound) return [];

  if (!cached) {
    const pages = await Promise.all(
      info.titles.slice(0, 2).map((t) =>
        fetchText(`${HHTQ_NET_ORIGIN}/?s=${encodeURIComponent(t)}`, headers, 5500)
      )
    );
    const anyResponded = pages.some(Boolean);
    const items = [];
    for (const html of pages) {
      if (html) items.push(...parseHhtqNetSearchResults(html));
    }
    const cands = rankCandidates(items, info.titles, null, season, isSeries);
    if (!cands.length) {
      if (anyResponded) {
        await setCacheLayered(detailCache, cacheKey, { __notFound: true }, kv, kvKey, KV_NOTFOUND_TTL_S);
      }
      return [];
    }
    const matched = cands[0];
    const detailHtml = await fetchText(`${HHTQ_NET_ORIGIN}/${matched.slug}`, headers, 5500);
    if (!detailHtml) return [];
    const allLinks = extractAllHhtqNetEpisodeLinks(detailHtml);
    cached = { matched, allLinks };
    await setCacheLayered(detailCache, cacheKey, cached, kv, kvKey, KV_DETAIL_TTL_S);
  }

  const { matched, allLinks } = cached;
  const epNum = isSeries ? resolveEffectiveEpisode(matched, season, episode, seasonCounts) : 1;
  const epLinks = findHhtqNetEpisodeLinks(allLinks, epNum, !isSeries);
  if (!epLinks.length) return [];

  const resolved = await Promise.all(
    epLinks.slice(0, 2).map(async (ep) => {
      const watchHtml = await fetchText(ep.url, headers, 5000);
      if (!watchHtml) return null;
      const nonceM = watchHtml.match(/ajax_player\s*=\s*\{[^}]*"nonce"\s*:\s*"([^"]+)"/);
      const postIdM = watchHtml.match(/"post_id"\s*:\s*(\d+)/);
      const epSlugM = watchHtml.match(/"episode_slug"\s*:\s*"([^"]+)"/);
      if (!nonceM || !postIdM) return null;
      const epSlug = epSlugM ? epSlugM[1] : ep.epSlug;
      const playerUrl =
        `${HHTQ_NET_ORIGIN}/wp-content/themes/haunmovies/player.php` +
        `?episode_slug=${encodeURIComponent(epSlug)}&server_id=${ep.server}&subsv_id=&post_id=${postIdM[1]}&nonce=${encodeURIComponent(nonceM[1])}&custom_var=`;
      const playerRes = await fetchText(
        playerUrl,
        { 'User-Agent': UA, Referer: ep.url, 'X-Requested-With': 'XMLHttpRequest' },
        5000
      );
      const rawUrl = extractHhtqNetMediaUrl(playerRes);
      if (!rawUrl) return null;
      const quality = /kvp\d+\.com/i.test(rawUrl) ? 'FHD' : 'HD';
      return buildStremioStream({
        origin,
        provName: 'HHTQ.net',
        referer: `${HHTQ_NET_ORIGIN}/`,
        movieName: matched.name,
        epLabel: ep.epLabel,
        audio: ep.audio,
        quality,
        rawUrl,
        seriesId
      });
    })
  );

  return resolved.filter(Boolean);
}

const HHHTQ_TEAM_ORIGIN = 'https://hhhtq.team';

export function parseHhhtqTeamSearchResults(html) {
  const src = String(html || '');
  const listM = src.match(/<ul\b[^>]*\bid=["']searchList["'][^>]*>([\s\S]*?)<\/ul>/i);
  if (!listM) return [];
  const items = [];
  const seen = new Set();
  const liRe = /<li\b[\s\S]*?<\/li>/gi;
  let lm;
  while ((lm = liRe.exec(listM[1]))) {
    const block = lm[0];
    const idM = block.match(/href="\/phim\/(\d+)\/?"/i);
    if (!idM) continue;
    const slug = idM[1];
    if (seen.has(slug)) continue;
    const titleAttr =
      block.match(/href="\/phim\/\d+\/?"[^>]*title="([^"]+)"/i) ||
      block.match(/title="([^"]+)"[^>]*href="\/phim\/\d+\/?"/i);
    const h4M = block.match(/<h4[^>]*>([\s\S]*?)<\/h4>/i);
    const rawName = (titleAttr ? titleAttr[1] : h4M ? h4M[1].replace(/<[^>]+>/g, '') : '').trim();
    if (!rawName) continue;
    const yearM = rawName.match(/\((\d{4})\)\s*$/);
    const year = yearM ? parseInt(yearM[1], 10) : null;
    const cleanName = rawName.replace(/\s*\(\d{4}\)\s*$/, '').trim();
    const isMovieTag = /^\[movie\]/i.test(cleanName);
    seen.add(slug);
    items.push({ slug, name: cleanName, originalName: cleanName, year, isMovieTag });
  }
  return items;
}

function extractHhhtqTeamLists(html) {
  const ulRe = /<ul\b[^>]*class="[^"]*myui-content__list[^"]*"[^>]*>([\s\S]*?)<\/ul>/gi;
  const lists = [];
  let um;
  while ((um = ulRe.exec(String(html || '')))) {
    const aRe = /<a\b[^>]*href="(\/xem\/\d+-sv\d+-ep\d+\/?)"[^>]*>([\s\S]*?)<\/a>/gi;
    const eps = [];
    let am;
    while ((am = aRe.exec(um[1]))) {
      eps.push({ href: am[1], label: am[2].replace(/<[^>]+>/g, '').trim() });
    }
    if (eps.length) lists.push(eps);
  }
  return lists;
}

export function findHhhtqTeamEpisodeLinks(htmlOrLists, epNum, isMovie = false) {
  const lists = Array.isArray(htmlOrLists) ? htmlOrLists : extractHhhtqTeamLists(htmlOrLists);
  const out = [];
  const seen = new Set();
  for (const eps of lists) {
    let match = null;
    let fallback = null;
    for (const { href, label } of eps) {
      if (isMovie) {
        if (/full|movie/i.test(label) || !fallback) {
          if (/full|movie/i.test(label)) {
            match = href;
            break;
          }
          fallback = href;
        }
        continue;
      }
      const labelNum = parseEpNum(label);
      if (labelNum === epNum) {
        match = href;
        break;
      }
      if (!fallback) {
        const urlNumM = href.match(/-ep(\d+)\/?$/i);
        if (urlNumM && parseInt(urlNumM[1], 10) === epNum && labelNum == null) {
          fallback = href;
        }
      }
    }
    const chosen = match || fallback;
    if (chosen && !seen.has(chosen)) {
      seen.add(chosen);
      out.push(chosen);
    }
  }
  return out;
}

export function extractHhhtqPlayerUrl(html) {
  const pm = String(html || '').match(/var\s+player_aaaa\s*=\s*(\{[^}]+\})/);
  if (!pm) return null;
  const um = pm[1].match(/"url"\s*:\s*"([^"]+)"/);
  return um ? um[1].replace(/\\\//g, '/') : null;
}

export function extractArchiveOrgId(rawUrl) {
  if (!rawUrl) return null;
  try {
    const u = new URL(rawUrl);
    if (!/(?:^|\.)archive\.org$/i.test(u.hostname)) return null;
    const m = u.pathname.match(/^\/(?:embed|details|download)\/([^/?#]+)/i);
    return m ? decodeURIComponent(m[1]) : null;
  } catch {
    return null;
  }
}

export function pickArchiveMp4(itemId, files) {
  if (!itemId || !Array.isArray(files)) return null;
  const mp4s = files.filter((f) => typeof f?.name === 'string' && /\.mp4$/i.test(f.name));
  if (!mp4s.length) return null;
  mp4s.sort((a, b) => {
    const aDer = /\.ia\.mp4$/i.test(a.name) ? 1 : 0;
    const bDer = /\.ia\.mp4$/i.test(b.name) ? 1 : 0;
    if (aDer !== bDer) return aDer - bDer;
    const ah = parseInt(a.height, 10) || 0;
    const bh = parseInt(b.height, 10) || 0;
    if (ah !== bh) return bh - ah;
    return (parseInt(b.size, 10) || 0) - (parseInt(a.size, 10) || 0);
  });
  const best = mp4s[0];
  const w = parseInt(best.width, 10) || 0;
  const h = parseInt(best.height, 10) || 0;
  const quality = w >= 3600 || h >= 2000 ? '4K' : w >= 1800 || h >= 1000 ? 'FHD' : 'HD';
  const encodedPath = best.name
    .split('/')
    .map((seg) => encodeURIComponent(seg))
    .join('/');
  return {
    url: `https://archive.org/download/${encodeURIComponent(itemId)}/${encodedPath}`,
    quality
  };
}

async function hhhtqTeamStreams(info, season, episode, kv = null, seasonCounts = null) {
  const isSeries = info.mediaType === 'tv';
  const headers = { 'User-Agent': UA, Referer: `${HHHTQ_TEAM_ORIGIN}/` };
  const cacheKey = `hhhtqteam:${info.tmdbId || info.titles[0]}:${season}:${isSeries}`;
  const kvKey = `d3:${cacheKey}`;
  let cached = await getCacheLayered(detailCache, cacheKey, DETAIL_TTL_MS, kv, kvKey);
  if (cached?.__notFound) return [];

  if (!cached) {
    const pages = await Promise.all(
      info.titles.slice(0, 2).map((t) =>
        fetchText(`${HHHTQ_TEAM_ORIGIN}/vod/search/?wd=${encodeURIComponent(t)}`, headers, 5000)
      )
    );
    const anyResponded = pages.some(Boolean);
    const items = [];
    for (const html of pages) {
      if (html) items.push(...parseHhhtqTeamSearchResults(html));
    }
    const filtered = isSeries ? items.filter((i) => !i.isMovieTag) : items;
    const cands = rankCandidates(filtered, info.titles, info.year, season, isSeries);
    if (!cands.length) {
      if (anyResponded) {
        await setCacheLayered(detailCache, cacheKey, { __notFound: true }, kv, kvKey, KV_NOTFOUND_TTL_S);
      }
      return [];
    }
    const matched = cands[0];
    const detailUrl = `${HHHTQ_TEAM_ORIGIN}/phim/${matched.slug}/`;
    const detailHtml = await fetchText(detailUrl, headers, 5000);
    if (!detailHtml) return [];
    const epLists = extractHhhtqTeamLists(detailHtml);
    cached = { matched, detailUrl, epLists };
    await setCacheLayered(detailCache, cacheKey, cached, kv, kvKey, KV_DETAIL_TTL_S);
  }

  const { matched, detailUrl, epLists } = cached;
  const epNum = isSeries ? resolveEffectiveEpisode(matched, season, episode, seasonCounts) : 1;
  const epPaths = findHhhtqTeamEpisodeLinks(epLists, epNum, !isSeries);
  if (!epPaths.length) return [];

  const epLabel = isSeries ? `Tập ${epNum}` : 'Full';
  const watchPages = await Promise.all(
    epPaths.slice(0, 3).map((p) => fetchText(`${HHHTQ_TEAM_ORIGIN}${p}`, { 'User-Agent': UA, Referer: detailUrl }, 6500))
  );

  for (const wh of watchPages) {
    const embedUrl = extractHhhtqPlayerUrl(wh);
    if (!embedUrl) continue;
    const archId = extractArchiveOrgId(embedUrl);
    if (!archId) continue;
    const meta = await fetchJson(`https://archive.org/metadata/${encodeURIComponent(archId)}`, { 'User-Agent': UA }, 6500);
    const picked = pickArchiveMp4(archId, meta?.files);
    if (picked) {
      return [
        {
          name: `HHHTQ\n${picked.quality} · Vietsub`,
          description: `${epLabel} • ${matched.name} (Archive MP4)\n🛡️ Sạch QC · Tự nối tập`,
          url: picked.url,
          behaviorHints: {
            bingeGroup: makeBingeGroup('HHHTQ', 'Vietsub', picked.quality),
            notWebReady: true
          }
        }
      ];
    }
  }
  return [];
}

export function canonicalStreamKey(rawUrl) {
  try {
    const u = new URL(rawUrl);
    if (u.pathname === '/clean.m3u8' && u.searchParams.has('url')) {
      return `hls:${u.searchParams.get('url')}`;
    }
    if (u.pathname === '/yan.m3u8' && u.searchParams.has('src')) {
      return `yan:${u.searchParams.get('src')}`;
    }
  } catch {
    // ignore
  }
  return String(rawUrl || '');
}

export async function getStremioStreams(
  stremioType,
  rawId,
  origin,
  tmdbApiKey = '',
  kv = null,
  options = {}
) {
  const canonicalId = normalizeStremioId(rawId);
  const seriesId = stremioType === 'series' ? canonicalId : '';
  const parsed = parseStremioId(canonicalId);
  const info = await resolveMetadata(stremioType, parsed, tmdbApiKey, kv);
  if (!info?.titles?.length) return [];

  const isPrefetch = Boolean(options?.isPrefetch);
  const primaryMs = isPrefetch ? 6500 : 4500;
  const backupMs = isPrefetch ? 6500 : 3500;

  // When a multi-season client (e.g. Cinemeta / TMDB split seasons) asks for Season > 1,
  // resolve prior season episode counts so continuous single-slug VN sites play the true episode
  // instead of wrapping back to Episode 1!
  const seasonCounts =
    stremioType === 'series' && parsed.season > 1
      ? await resolveSeasonCounts(parsed, info, tmdbApiKey, kv)
      : null;

  const runDonghua = info.isAnimation !== false;
  const tasks = [];
  if (runDonghua) {
    tasks.push(withTimeout(yanhh3dStreams(info, parsed.season, parsed.episode, origin, kv, seriesId, seasonCounts), primaryMs));
    tasks.push(withTimeout(hhdragonStreams(info, parsed.season, parsed.episode, origin, kv, seriesId, seasonCounts), backupMs));
  }
  tasks.push(withTimeout(kkphimStreams(info, parsed.season, parsed.episode, origin, kv, seriesId, seasonCounts), primaryMs));
  if (runDonghua) {
    tasks.push(withTimeout(hoathinhtqStreams(info, parsed.season, parsed.episode, origin, kv, seriesId, seasonCounts), backupMs));
    tasks.push(withTimeout(hhhtqTeamStreams(info, parsed.season, parsed.episode, kv, seasonCounts), backupMs));
  }
  tasks.push(withTimeout(phim4kStreams(info, parsed.season, parsed.episode, origin, kv, seriesId, seasonCounts), backupMs));

  const results = await Promise.allSettled(tasks);

  const seen = new Set();
  const streams = [];
  for (const r of results) {
    if (r.status !== 'fulfilled' || !Array.isArray(r.value)) continue;
    for (const s of r.value) {
      if (!s?.url) continue;
      const key = canonicalStreamKey(s.url);
      if (seen.has(key)) continue;
      seen.add(key);
      streams.push(s);
    }
  }
  return streams;
}
