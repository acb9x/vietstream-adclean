# Release checklist

Use this checklist before deploying a VietStream AdClean release.

## Before tagging

- [ ] Confirm the version in `package.json` matches the intended release.
- [ ] Review `wrangler.toml` for binding, route and environment changes.
- [ ] Test the Stremio addon and Nuvio plugin against sample streams.
- [ ] Confirm HLS playlists load and ad segments are removed as expected.
- [ ] Run the prober checks for the sources changed in the release.
- [ ] Deploy the Cloudflare Worker to a preview environment and smoke test it.

## After deploying

- [ ] Confirm the production manifest and stream endpoints respond.
- [ ] Check Worker logs for upstream fetch or playlist parsing errors.
- [ ] Publish release notes covering source, routing and configuration changes.
