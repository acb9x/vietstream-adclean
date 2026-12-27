# Deployment checklist

This project is a Stremio and Nuvio addon for Vietnamese sources with HLS ad cleaning, running on Cloudflare Workers. Use this checklist before and after a deploy.

## Before you deploy

- Confirm the Worker name, routes, and environment variables match the target environment.
- Keep tokens and private source URLs in Worker secrets, not in the repository.
- Test with one known title and one title with no results, so empty responses stay graceful.

## After you deploy

1. Open the addon manifest URL and confirm it loads without an error.
2. Install or refresh the addon in Stremio or Nuvio and run the same two titles again.
3. Play a stream long enough to cross an ad segment boundary and confirm playback continues.

## If playback fails

- Check whether the source itself is reachable before changing the cleaning logic. 
- Compare the cleaned playlist with the original for missing segments or broken relative URLs.
- Check Worker logs for the request time, but redact tokens and private URLs before sharing them.

## Reporting an issue

Include the client name and version, the title type, whether the manifest loaded, and the smallest steps that reproduce the failure.
