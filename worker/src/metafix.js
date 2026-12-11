import { lookupYanMaxEpisodeForSeries } from './providers.js';

const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const NUVIO_CATALOG_ORIGIN = 'https://catalog.nuvio.tv';
const CINEMETA_ORIGIN = 'https://v3-cinemeta.strem.io';
const TMDB_API_ORIGIN = 'https://api.themoviedb.org/3';
const KV_IDMAP_TTL_S = 7 * 24 * 60 * 60;
const KV_VNMAX_TTL_S = 60 * 60; // 60 minutes cache for live YanHH3D max episode check

export function buildMetaFixManifest() {
  return {
    id: 'org.acb9x.vietstream.metafix',
    version: '1.0.0',
    name: 'Meta Chuẩn Tập',
    description:
      'Tự động vá lỗi mất tập / thiếu tập từ Nuvio Catalog cho phim bộ & hoạt hình 3D (TMDB + Cinemeta fallback) — đồng bộ PC, Điện thoại & Google TV.',
    logo: 'https://raw.githubusercontent.com/acb9x/vietstream-adclean/main/nuvio-plugin/logo.svg',
    resources: [
      {
        name: 'meta',
        types: ['series'],
        idPrefixes: ['tt', 'tmdb:']
      }
    ],
    types: ['series'],
    idPrefixes: ['tt', 'tmdb:'],
    catalogs: []
  };
}

export async function fetchWrappedNuvioCatalogManifest() {
  const upstream = await fetchJson(`${NUVIO_CATALOG_ORIGIN}/manifest.json`, 6000);
  if (upstream && typeof upstream === 'object' && upstream.id) {
    return {
      ...upstream,
      name: 'Nuvio Catalog (Chuẩn Tập)'
    };
  }
  return {
    id: 'com.nuvio.tmdb.catalogs',
    version: '1.2.0',
    name: 'Nuvio Catalog (Chuẩn Tập)',
    description: 'Catalog addon for Nuvio powered by TMDB (with self-healing series episode rescue).',
    resources: [
      'catalog',
      { name: 'meta', types: ['movie', 'series'], idPrefixes: ['tt', 'tmdb:'] }
    ],
    types: ['movie', 'series'],
    catalogs: []
  };
}

export async function proxyNuvioCatalogPath(subPath, search = '') {
  const target = `${NUVIO_CATALOG_ORIGIN}${subPath}${search || ''}`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8000);
  try {
    const res = await fetch(target, {
      method: 'GET',
      headers: { 'User-Agent': UA, Accept: 'application/json' },
      redirect: 'follow',
      signal: controller.signal
    });
    const text = await res.text();
    return {
      status: res.status,
      contentType: res.headers.get('content-type') || 'application/json; charset=utf-8',
      body: text
    };
  } catch {
    return {
      status: 502,
      contentType: 'application/json; charset=utf-8',
      body: JSON.stringify({ metas: [] })
    };
  } finally {
    clearTimeout(timer);
  }
}

async function fetchJson(url, timeoutMs = 4500) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      method: 'GET',
      headers: { 'User-Agent': UA, Accept: 'application/json' },
      redirect: 'follow',
      signal: controller.signal
    });
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

export function normalizeVideosForCanonicalId(videos, canonicalId) {
  if (!Array.isArray(videos) || !canonicalId) return [];
  const out = [];
  for (const v of videos) {
    if (!v || typeof v !== 'object') continue;
    const season = Number.isInteger(v.season) ? v.season : parseInt(v.season, 10);
    const episode = Number.isInteger(v.episode)
      ? v.episode
      : Number.isInteger(v.number)
        ? v.number
        : parseInt(v.episode ?? v.number, 10);
    if (!Number.isFinite(season) || !Number.isFinite(episode)) {
      out.push(v);
      continue;
    }
    const normalizedId = `${canonicalId}:${season}:${episode}`;
    out.push({
      ...v,
      id: normalizedId,
      season,
      episode
    });
  }
  return out;
}

async function resolveTmdbIdFromImdb(imdbId, tmdbKey, kv) {
  if (!imdbId || !tmdbKey) return null;
  const kvKey = `mf_tt2tm:${imdbId}`;
  if (kv) {
    try {
      const hit = await kv.get(kvKey);
      if (hit && /^\d+$/.test(hit)) return hit;
    } catch {
      // ignore KV errors
    }
  }
  const data = await fetchJson(
    `${TMDB_API_ORIGIN}/find/${encodeURIComponent(imdbId)}?api_key=${encodeURIComponent(tmdbKey)}&external_source=imdb_id`,
    4500
  );
  const tv = data?.tv_results?.[0];
  const tmdbId = tv?.id ? String(tv.id) : null;
  if (tmdbId && kv) {
    try {
      await kv.put(kvKey, tmdbId, { expirationTtl: KV_IDMAP_TTL_S });
    } catch {
      // ignore KV errors
    }
  }
  return tmdbId;
}

async function buildDirectTmdbSeriesMeta(tmdbId, canonicalId, tmdbKey, baseMeta) {
  if (!tmdbId || !tmdbKey) return null;
  const tv = await fetchJson(
    `${TMDB_API_ORIGIN}/tv/${encodeURIComponent(tmdbId)}?api_key=${encodeURIComponent(tmdbKey)}&language=en-US`,
    4500
  );
  if (!tv || !Array.isArray(tv.seasons)) return null;

  const activeSeasons = tv.seasons
    .filter((s) => Number.isInteger(s.season_number) && s.season_number > 0 && (s.episode_count || 0) > 0)
    .slice(0, 15);
  if (activeSeasons.length === 0) return null;

  const videos = [];
  for (let i = 0; i < activeSeasons.length; i += 6) {
    const batch = activeSeasons.slice(i, i + 6);
    const seasonResults = await Promise.all(
      batch.map((s) =>
        fetchJson(
          `${TMDB_API_ORIGIN}/tv/${encodeURIComponent(tmdbId)}/season/${s.season_number}?api_key=${encodeURIComponent(tmdbKey)}&language=en-US`,
          4500
        )
      )
    );
    for (let j = 0; j < batch.length; j++) {
      const sInfo = batch[j];
      const sd = seasonResults[j];
      const seasonPoster = sInfo.poster_path ? `https://image.tmdb.org/t/p/w500${sInfo.poster_path}` : undefined;
      for (const ep of sd?.episodes || []) {
        const sn = ep.season_number ?? sInfo.season_number;
        const en = ep.episode_number;
        if (!Number.isFinite(sn) || !Number.isFinite(en)) continue;
        const item = {
          id: `${canonicalId}:${sn}:${en}`,
          title: ep.name || `Episode ${en}`,
          season: sn,
          episode: en,
          available: true
        };
        if (ep.overview) item.overview = ep.overview;
        if (ep.air_date) item.released = `${ep.air_date}T00:00:00.000Z`;
        if (ep.still_path) item.thumbnail = `https://image.tmdb.org/t/p/w500${ep.still_path}`;
        if (seasonPoster) item.seasonPoster = seasonPoster;
        if (ep.runtime) item.runtime = `${ep.runtime}min`;
        if (typeof ep.vote_average === 'number' && ep.vote_average > 0) {
          item.rating = ep.vote_average.toFixed(1);
        }
        videos.push(item);
      }
    }
  }

  if (videos.length === 0) return null;

  if (baseMeta && typeof baseMeta === 'object') {
    return {
      ...baseMeta,
      id: canonicalId,
      videos
    };
  }

  const firstYear = tv.first_air_date ? tv.first_air_date.slice(0, 4) : '';
  return {
    id: canonicalId,
    type: 'series',
    name: tv.name || tv.original_name || canonicalId,
    poster: tv.poster_path ? `https://image.tmdb.org/t/p/w500${tv.poster_path}` : undefined,
    posterShape: 'poster',
    background: tv.backdrop_path ? `https://image.tmdb.org/t/p/w1280${tv.backdrop_path}` : undefined,
    description: tv.overview || undefined,
    genres: (tv.genres || []).map((g) => g.name).filter(Boolean),
    status: tv.status || undefined,
    releaseInfo: firstYear ? `${firstYear}-` : undefined,
    released: tv.first_air_date ? `${tv.first_air_date}T00:00:00.000Z` : undefined,
    imdbRating: typeof tv.vote_average === 'number' && tv.vote_average > 0 ? tv.vote_average.toFixed(1) : undefined,
    videos
  };
}

export function extendSeriesVideosWithMaxEp(videos, canonicalId, vnMaxEp, todayIso = new Date().toISOString().slice(0, 10)) {
  if (!Array.isArray(videos) || !videos.length || !canonicalId) return { videos, changed: false };
  const targetMax = parseInt(vnMaxEp, 10) || 0;
  if (targetMax <= 0) return { videos, changed: false };

  const mainSeasons = new Set();
  let maxEp = 0;
  let seasonPoster;
  for (const v of videos) {
    const sn = Number.isInteger(v?.season) ? v.season : parseInt(v?.season, 10);
    const ep = Number.isInteger(v?.episode) ? v.episode : parseInt(v?.episode, 10);
    if (Number.isFinite(sn) && sn > 0) {
      mainSeasons.add(sn);
      if (sn === 1 && Number.isFinite(ep) && ep > maxEp) maxEp = ep;
      if (sn === 1 && !seasonPoster && v?.seasonPoster) seasonPoster = v.seasonPoster;
    }
  }

  // Only extend / un-block continuous single-season (Season 1) series so multi-season numbering is never distorted
  if (mainSeasons.size !== 1 || !mainSeasons.has(1)) {
    return { videos, changed: false };
  }

  const releasedIso = `${todayIso}T00:00:00.000Z`;
  let changed = false;
  const out = videos.map((v) => {
    const sn = Number.isInteger(v?.season) ? v.season : parseInt(v?.season, 10);
    const ep = Number.isInteger(v?.episode) ? v.episode : parseInt(v?.episode, 10);
    if (sn === 1 && Number.isFinite(ep) && ep >= 1 && ep <= targetMax) {
      const relDate = typeof v.released === 'string' ? v.released.slice(0, 10) : '';
      if (!relDate || relDate > todayIso || v.available === false) {
        changed = true;
        return {
          ...v,
          available: true,
          released: releasedIso
        };
      }
    }
    return v;
  });

  if (targetMax > maxEp) {
    const cappedMax = Math.min(targetMax, maxEp + 200);
    for (let ep = maxEp + 1; ep <= cappedMax; ep++) {
      const item = {
        id: `${canonicalId}:1:${ep}`,
        title: `Tập ${ep}`,
        season: 1,
        episode: ep,
        available: true,
        released: releasedIso
      };
      if (seasonPoster) item.seasonPoster = seasonPoster;
      out.push(item);
      changed = true;
    }
  }

  return { videos: out, changed };
}

function isEligibleForVnMaxSync(meta) {
  if (!meta || !Array.isArray(meta.videos) || meta.videos.length < 20) return false;
  const mainSeasons = new Set();
  for (const v of meta.videos) {
    const sn = Number.isInteger(v?.season) ? v.season : parseInt(v?.season, 10);
    if (Number.isFinite(sn) && sn > 0) mainSeasons.add(sn);
    if (mainSeasons.size > 1) return false;
  }
  if (!mainSeasons.has(1)) return false;
  const genres = Array.isArray(meta.genres) ? meta.genres.join(' ') : '';
  const isAnim = /animation|anime|hoạt hình/i.test(genres);
  const isOngoing = !/ended|canceled/i.test(String(meta.status || ''));
  return isAnim || (isOngoing && meta.videos.length >= 40);
}

async function syncOngoingDonghuaMeta(meta, canonicalId, tmdbId, kv) {
  if (!isEligibleForVnMaxSync(meta)) return { meta, synced: false };
  const vnCacheKey = `mf_vnmax:${canonicalId}`;
  let vnMaxEp = 0;
  if (kv) {
    try {
      const cached = await kv.get(vnCacheKey);
      if (cached !== null && cached !== undefined) {
        vnMaxEp = parseInt(cached, 10) || 0;
        const ext = extendSeriesVideosWithMaxEp(meta.videos, canonicalId, vnMaxEp);
        return ext.changed ? { meta: { ...meta, videos: ext.videos }, synced: true } : { meta, synced: false };
      }
    } catch {
      // ignore KV read errors
    }
  }

  const titles = [];
  let effectiveTmdbId = tmdbId;
  if (kv) {
    try {
      const m2Key = canonicalId.startsWith('tmdb:')
        ? `m2:series:tmdb:${canonicalId.slice(5)}`
        : `m2:series:imdb:${canonicalId}`;
      const rawInfo = await kv.get(m2Key);
      if (rawInfo) {
        const parsedInfo = JSON.parse(rawInfo);
        if (!effectiveTmdbId && parsedInfo?.tmdbId) effectiveTmdbId = String(parsedInfo.tmdbId);
        for (const t of parsedInfo?.titles || []) {
          if (t && !titles.includes(t)) titles.push(t);
        }
      }
    } catch {
      // ignore
    }
  }
  for (const t of [meta.name, meta.originalName]) {
    if (t && !titles.includes(t)) titles.push(t);
  }
  if (!titles.length) return { meta, synced: false };

  try {
    vnMaxEp = await lookupYanMaxEpisodeForSeries(titles, effectiveTmdbId, kv);
  } catch {
    vnMaxEp = 0;
  }

  if (kv) {
    try {
      await kv.put(vnCacheKey, String(vnMaxEp), { expirationTtl: KV_VNMAX_TTL_S });
    } catch {
      // ignore KV write errors
    }
  }

  const ext = extendSeriesVideosWithMaxEp(meta.videos, canonicalId, vnMaxEp);
  return ext.changed ? { meta: { ...meta, videos: ext.videos }, synced: true } : { meta, synced: false };
}

export async function resolveSeriesMetaFix(rawId, tmdbKey = '', kv = null) {
  const id = decodeURIComponent(String(rawId || '')).replace(/\.json$/i, '').trim();
  const isImdb = /^tt\d+$/i.test(id);
  const isTmdb = /^tmdb:\d+$/i.test(id);
  if (!isImdb && !isTmdb) {
    return { meta: null, mode: 'unsupported-id' };
  }

  // Step 1: Primary Nuvio Catalog lookup (fast passthrough when healthy, + auto-extend ongoing donghua)
  const primaryRes = await fetchJson(`${NUVIO_CATALOG_ORIGIN}/meta/series/${encodeURIComponent(id)}.json`, 4500);
  const primaryMeta = primaryRes?.meta && typeof primaryRes.meta === 'object' ? primaryRes.meta : null;
  if (primaryMeta && Array.isArray(primaryMeta.videos) && primaryMeta.videos.length > 0) {
    const tmdbIdHint = isTmdb ? id.slice(5) : null;
    const { meta: syncedMeta, synced } = await syncOngoingDonghuaMeta(primaryMeta, id, tmdbIdHint, kv);
    return { meta: syncedMeta, mode: synced ? 'passthrough+vn-sync' : 'passthrough' };
  }

  // Step 2: Self-healing rescue when Nuvio Catalog returns 0 episodes (e.g. tt33501934 Muc Than Ky)
  const tmdbId = isTmdb ? id.slice(5) : await resolveTmdbIdFromImdb(id, tmdbKey, kv);

  // Step 2A: Query Nuvio Catalog via tmdb:<id> (preserves single-season TMDB numbering & rich artwork)
  if (isImdb && tmdbId) {
    const tmdbCatRes = await fetchJson(
      `${NUVIO_CATALOG_ORIGIN}/meta/series/${encodeURIComponent(`tmdb:${tmdbId}`)}.json`,
      4500
    );
    const tmdbCatMeta = tmdbCatRes?.meta && typeof tmdbCatRes.meta === 'object' ? tmdbCatRes.meta : null;
    if (tmdbCatMeta && Array.isArray(tmdbCatMeta.videos) && tmdbCatMeta.videos.length > 0) {
      const merged = {
        ...(primaryMeta || {}),
        ...tmdbCatMeta,
        id,
        videos: normalizeVideosForCanonicalId(tmdbCatMeta.videos, id)
      };
      const { meta: syncedMeta, synced } = await syncOngoingDonghuaMeta(merged, id, tmdbId, kv);
      return { meta: syncedMeta, mode: synced ? 'nuvio-tmdb-rescue+vn-sync' : 'nuvio-tmdb-rescue' };
    }
  }

  // Step 2B: Direct TMDB API season/episode build if Nuvio Catalog lacked videos on both endpoints
  if (tmdbId && tmdbKey) {
    const directMeta = await buildDirectTmdbSeriesMeta(tmdbId, id, tmdbKey, primaryMeta);
    if (directMeta && directMeta.videos.length > 0) {
      const { meta: syncedMeta, synced } = await syncOngoingDonghuaMeta(directMeta, id, tmdbId, kv);
      return { meta: syncedMeta, mode: synced ? 'tmdb-direct-rescue+vn-sync' : 'tmdb-direct-rescue' };
    }
  }

  // Step 2C: Cinemeta fallback for IMDb IDs
  if (isImdb) {
    const cmRes = await fetchJson(`${CINEMETA_ORIGIN}/meta/series/${encodeURIComponent(id)}.json`, 4500);
    const cmMeta = cmRes?.meta && typeof cmRes.meta === 'object' ? cmRes.meta : null;
    if (cmMeta && Array.isArray(cmMeta.videos) && cmMeta.videos.length > 0) {
      const merged = {
        ...(primaryMeta || cmMeta),
        id,
        videos: normalizeVideosForCanonicalId(cmMeta.videos, id)
      };
      return { meta: merged, mode: 'cinemeta-rescue' };
    }
  }

  return { meta: primaryMeta, mode: primaryMeta ? 'empty-videos' : 'not-found' };
}
