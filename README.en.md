[Tiếng Việt](README.md)

# VietStream AdClean — Vietnamese streaming add-on for Cloudflare Workers

[![CI](https://github.com/acb9x/vietstream-adclean/actions/workflows/ci.yml/badge.svg)](https://github.com/acb9x/vietstream-adclean/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)

VietStream AdClean (`v1.10.0`) runs entirely on Cloudflare Workers. This Stremio and Nuvio add-on brings together Vietnamese films and 3D animation from **YanHH3D 4K**, **KKPhim**, **HHTQ.net 1080p**, **HHHTQ Archive MP4** and **Phim4K**. It filters full-screen ads out of HLS (`.m3u8`) playlists while preserving the film segments.

- Supports `tt` (IMDb), `tmdb:` and `kitsu:` identifiers. For multi-season series, it matches later seasons using `tmdb.id + season` and `imdb.id`.
- Queries three extra 3D sources for `Animation` and skips them for live action. Cloudflare Edge Cache and KV Cache help streams start faster.
- Supports YanHH3D 4K and 1080p with Vietnamese narration or subtitles, combined episodes and automatic removal of false PNG headers from MPEG-TS segments. HHTQ.net uses its own 1080p CDN (`kvp*.com`), while HHHTQ.team offers Full HD MP4 files on `Archive.org`.
- Identifies full-screen ad blocks using patterns including `/v9/<hash>/segment_XXXX.ts`, `i999.ai` and `#EXT-X-DISCONTINUITY` paired with `#EXT-X-KEY:METHOD=NONE`.
- Restores the original `xxx.ts` segment when `convertv9/xxx.ts` carries a sponsor overlay, preserving the running time.
- Uses `bingeGroup` for consecutive episodes. Nuvio works across desktop, mobile and Google TV without a PC running in the background.

## Install in Stremio or Nuvio

**Vietnamese streams**

```
https://vietstream-adclean.vietstream-adclean.workers.dev/manifest.json
```

**Nuvio Catalog** replaces `catalog.nuvio.tv`, keeps all 27 home categories and fixes empty `videos: []` results for series and 3D animation.

```
https://vietstream-adclean.vietstream-adclean.workers.dev/nuvio-catalog/manifest.json
```

## Development

Use Node.js 20 or later.

```bash
npm ci
npm test
```

## Redeploy the Worker

```bash
npx wrangler deploy
```

## Contributing

Issues and pull requests are welcome. See `CONTRIBUTING.md`.

## License

MIT — see `LICENSE`.
