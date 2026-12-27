# FAQ and troubleshooting

Common questions for VietStream AdClean, the Stremio and Nuvio add-on for Vietnamese sources with HLS ad cleaning on Cloudflare Workers.

## FAQ

### What does the add-on do?

It provides streams from supported Vietnamese sources and cleans advertising segments from HLS playlists where the source format allows it.

### Where does it run?

The main service runs on Cloudflare Workers. The repository also contains local add-on, Nuvio plugin and prober components, so check which part you are deploying before changing configuration.

### Why can a source work in one player and not another?

Stremio, Nuvio and local players differ in stream handling, headers and HLS support. Test the same title and episode in each client and note the client version.

### Does ad cleaning remove every advert?

No. Results depend on how the source marks segments in the playlist. Some adverts are part of the stream itself and cannot be separated safely.

## Troubleshooting

### The add-on does not install or load

Check the manifest URL, confirm the Worker deployment is live, and open the manifest in a browser to verify it returns valid JSON. Remove and reinstall the add-on after a manifest change.

### No streams are returned

Try another title, check whether the source site is reachable, and look at Worker logs for upstream errors. Include the title, episode, client and time in a report.

### Playback starts but stalls or loops

Test a lower quality stream if available, check network speed, and note whether the stall happens at an advert boundary. A short description of the timestamp helps reproduce playlist issues.

### Adverts still appear

Record the source, title, episode and approximate timestamp. Playlist based cleaning cannot remove adverts baked into the video segments.

### Deployment fails

Check wrangler.toml, Cloudflare account access, Worker name and required secrets. Run the local checks from package.json before deploying again.

## Reporting a problem

Include the client and version, deployment type, title and episode, source selected, expected behaviour, actual behaviour, timestamps and relevant Worker log lines with secrets removed.
