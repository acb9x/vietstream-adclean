# Architecture

VietStream AdClean has three parts: a Cloudflare Worker, a local addon, and a prober. They share the goal of serving a clean HLS playlist for Vietnamese films and shows, with the ad segments removed.

## Worker (`worker/`)

The Worker is the public Stremio addon. It runs on Cloudflare Workers and is deployed with `npm run deploy` from the repository root.

- It serves the addon manifest and stream responses for the catalogue.
- It fetches the upstream HLS playlist, removes the SCTE-35 ad markers and the ad segments, and returns a clean playlist.
- It needs no local setup for end users, who install it from the deployed manifest URL.

## Local addon (`local-addon/`)

The local addon is an alternative way to run the same cleaning logic on your own machine instead of on Cloudflare.

- Run it with `cd local-addon && npm install && npm start`.
- Use it when you want to test changes locally or host the addon yourself.
- It exposes the same kind of manifest and stream endpoints as the Worker, so a Stremio client can be pointed at the local address instead.

## Prober (`prober/`)

The prober is a maintenance tool, not part of serving streams.

- It checks upstream sources to see whether playlists are still reachable and still contain the expected markers.
- Use it to spot broken or changed upstreams before users report them.
- It is run manually by maintainers and contributors, rather than by end users.

## How the parts fit together

1. A Stremio client asks the Worker, or the local addon, for streams.
2. The addon returns a stream whose playlist has been cleaned of ad segments.
3. The prober runs separately to verify that the upstream playlists the addon depends on are still healthy.

## Where to make changes

- Playlist cleaning or manifest changes for the deployed addon: `worker/`.
- The same behaviour for self-hosting: `local-addon/`.
- Upstream health checks: `prober/`.
