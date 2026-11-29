const CONVERTV_RE = /(^|\/)convertv\d+\/([^/?#]+\.[a-z0-9]{2,5}(?:[?#].*)?)$/i;
const KNOWN_AD_PATH_RE =
  /(?:^|\/)(?:v\d+\/[0-9a-f]{12,}\/segment_\d+\.|adjump|quangcao|qc_|_ad_|ads\/|ad\/|banner|sponsor|i999)/i;

const IPV4_RE = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/;

export function isAllowedTargetUrl(rawUrl) {
  if (!rawUrl || typeof rawUrl !== 'string' || rawUrl.length > 2048) return false;
  let u;
  try {
    u = new URL(rawUrl);
  } catch {
    return false;
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return false;
  const host = u.hostname.toLowerCase();
  if (!host || host === 'localhost' || host.endsWith('.local') || host.endsWith('.internal')) {
    return false;
  }
  if (host.startsWith('[') || host.includes(':')) {
    // Reject loopback/private IPv6 literals
    const bare = host.replace(/^\[|\]$/g, '');
    if (
      bare === '::1' ||
      bare === '::' ||
      bare.startsWith('fc') ||
      bare.startsWith('fd') ||
      bare.startsWith('fe80') ||
      bare.startsWith('::ffff:')
    ) {
      return false;
    }
  }
  const m = host.match(IPV4_RE);
  if (m) {
    const a = Number(m[1]);
    const b = Number(m[2]);
    if (
      a === 0 ||
      a === 10 ||
      a === 127 ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      (a === 100 && b >= 64 && b <= 127)
    ) {
      return false;
    }
  }
  return true;
}

export function buildProxyUrl(workerOrigin, targetUrl, referer) {
  let out = `${workerOrigin}/clean.m3u8?url=${encodeURIComponent(targetUrl)}`;
  if (referer) out += `&ref=${encodeURIComponent(referer)}`;
  return out;
}

function resolveUrl(uri, baseUrl) {
  try {
    return new URL(uri, baseUrl).href;
  } catch {
    return uri;
  }
}

function resolveTagUri(line, baseUrl, wrapIfM3u8) {
  return line.replace(/URI="([^"]+)"/i, (_, rawUri) => {
    const abs = resolveUrl(rawUri, baseUrl);
    const finalUri = wrapIfM3u8 && /\.m3u8(?:$|\?)/i.test(abs) ? wrapIfM3u8(abs) : abs;
    return `URI="${finalUri}"`;
  });
}

function dirSignature(absUrl) {
  try {
    const u = new URL(absUrl);
    const dir = u.pathname.slice(0, u.pathname.lastIndexOf('/') + 1);
    return `${u.origin}${dir}`;
  } catch {
    return absUrl;
  }
}

function parseExtinfDuration(extinfLine) {
  const m = extinfLine.match(/^#EXTINF:\s*([0-9.]+)/i);
  return m ? parseFloat(m[1]) || 0 : 0;
}

export function findFirstConvertvSample(playlistText, playlistUrl) {
  const lines = playlistText.split(/\r?\n/);
  for (const raw of lines) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    if (CONVERTV_RE.test(line)) {
      const stripped = line.replace(CONVERTV_RE, '$1$2');
      return resolveUrl(stripped, playlistUrl);
    }
  }
  return null;
}

function cleanMasterPlaylist(lines, { playlistUrl, workerOrigin, referer }) {
  const out = [];
  const wrap = (abs) => buildProxyUrl(workerOrigin, abs, referer);

  for (const raw of lines) {
    const line = raw.trim();
    if (!line) continue;
    if (line.startsWith('#')) {
      if (/^#EXT-X-MEDIA:/i.test(line) && /URI="/i.test(line)) {
        out.push(resolveTagUri(line, playlistUrl, wrap));
      } else {
        out.push(line);
      }
    } else {
      const abs = resolveUrl(line, playlistUrl);
      out.push(wrap(abs));
    }
  }

  return {
    isMaster: true,
    removedAds: 0,
    restoredBanners: 0,
    body: out.join('\n') + '\n'
  };
}

function parseMediaBlocks(lines) {
  const header = [];
  const footer = [];
  const blocks = [];

  let started = false;
  let currentBlock = null;
  let pendingTags = [];

  const ensureBlock = (hadDiscontinuity) => {
    if (!currentBlock) {
      currentBlock = {
        hadDiscontinuity,
        hasKeyNone: false,
        segments: []
      };
      blocks.push(currentBlock);
    }
  };

  for (const raw of lines) {
    const line = raw.trim();
    if (!line) continue;

    if (/^#EXT-X-ENDLIST$/i.test(line)) {
      footer.push(line);
      continue;
    }

    if (/^#EXT-X-DISCONTINUITY$/i.test(line)) {
      started = true;
      // Start a new discontinuity block (ignore consecutive duplicate discontinuity tags)
      if (!currentBlock || currentBlock.segments.length > 0 || pendingTags.length > 0) {
        currentBlock = {
          hadDiscontinuity: true,
          hasKeyNone: false,
          segments: []
        };
        blocks.push(currentBlock);
      }
      continue;
    }

    if (!started) {
      if (/^#(?:EXTINF|EXT-X-KEY|EXT-X-BYTERANGE|EXT-X-PROGRAM-DATE-TIME|EXT-X-MAP):/i.test(line)) {
        started = true;
        ensureBlock(false);
        if (/^#EXT-X-KEY:METHOD=NONE\b/i.test(line)) currentBlock.hasKeyNone = true;
        pendingTags.push(line);
      } else if (!line.startsWith('#')) {
        started = true;
        ensureBlock(false);
        currentBlock.segments.push({ tags: pendingTags, uri: line, duration: 0 });
        pendingTags = [];
      } else {
        header.push(line);
      }
      continue;
    }

    ensureBlock(false);

    if (line.startsWith('#')) {
      if (/^#EXT-X-KEY:METHOD=NONE\b/i.test(line)) currentBlock.hasKeyNone = true;
      pendingTags.push(line);
    } else {
      let dur = 0;
      for (const t of pendingTags) {
        if (/^#EXTINF:/i.test(t)) dur = parseExtinfDuration(t);
      }
      currentBlock.segments.push({
        tags: pendingTags,
        uri: line,
        duration: dur
      });
      pendingTags = [];
    }
  }

  return {
    header,
    blocks: blocks.filter((b) => b.segments.length > 0),
    footer
  };
}

export function cleanPlaylist(
  playlistText,
  { playlistUrl, workerOrigin, referer = '', canRestoreConvertv = false }
) {
  const lines = playlistText.split(/\r?\n/);
  const isMaster = lines.some((l) => /^#EXT-X-STREAM-INF:/i.test(l.trim()));

  if (isMaster) {
    return cleanMasterPlaylist(lines, { playlistUrl, workerOrigin, referer });
  }

  const { header, blocks, footer } = parseMediaBlocks(lines);

  // Measure duration per directory signature across movie segments (excluding known ads)
  const dirDurations = new Map();
  let movieDuration = 0;

  for (const block of blocks) {
    let blockDur = 0;
    let convertvCount = 0;
    let knownAdCount = 0;
    const rawDirs = new Set();
    const effectiveDirs = new Set();

    for (const seg of block.segments) {
      blockDur += seg.duration;
      const isConv = CONVERTV_RE.test(seg.uri);
      if (isConv) convertvCount++;
      if (KNOWN_AD_PATH_RE.test(seg.uri)) knownAdCount++;

      const abs = resolveUrl(seg.uri, playlistUrl);
      seg.absUrl = abs;
      seg.isConvertv = isConv;

      const rawSig = dirSignature(abs);
      rawDirs.add(rawSig);

      const effUrl = isConv
        ? resolveUrl(seg.uri.replace(CONVERTV_RE, '$1$2'), playlistUrl)
        : abs;
      const effSig = dirSignature(effUrl);
      effectiveDirs.add(effSig);
    }

    block.duration = blockDur;
    block.allConvertv = convertvCount === block.segments.length && convertvCount > 0;
    block.hasKnownAd = knownAdCount > 0;
    block.primaryDir = rawDirs.size === 1 ? [...rawDirs][0] : null;
    block.effectiveDir = effectiveDirs.size === 1 ? [...effectiveDirs][0] : null;

    if (!block.hasKnownAd) {
      movieDuration += blockDur;
      if (block.effectiveDir) {
        dirDurations.set(
          block.effectiveDir,
          (dirDurations.get(block.effectiveDir) || 0) + blockDur
        );
      }
    }
  }

  // Find dominant movie directory (>= 60% of non-ad duration)
  let dominantDir = null;
  let dominantDur = 0;
  for (const [sig, dur] of dirDurations.entries()) {
    if (dur > dominantDur) {
      dominantDur = dur;
      dominantDir = sig;
    }
  }
  const hasStrongDominant = movieDuration > 0 && dominantDur / movieDuration >= 0.6;

  let removedAds = 0;
  let restoredBanners = 0;
  const keptBlocks = [];

  for (const block of blocks) {
    // 1. Handle convertv9/ watermark banner movie segments
    if (block.allConvertv) {
      if (canRestoreConvertv) {
        for (const seg of block.segments) {
          const stripped = seg.uri.replace(CONVERTV_RE, '$1$2');
          seg.absUrl = resolveUrl(stripped, playlistUrl);
          restoredBanners++;
        }
        block.finalDir = block.effectiveDir;
        block.unrestoredConvertv = false;
      } else {
        block.finalDir = block.primaryDir;
        block.unrestoredConvertv = true;
      }
      keptBlocks.push(block);
      continue;
    }

    // 2. Drop known stitched commercial ad blocks (/v9/<hash>/segment_XXXX.ts, adjump, etc.)
    if (block.hasKnownAd) {
      removedAds += block.segments.length;
      continue;
    }

    // 3. Future-proof heuristic: short discontinuity-wrapped foreign-directory block inside a VOD movie
    const isForeignDir =
      hasStrongDominant && block.primaryDir && block.primaryDir !== dominantDir;
    const isShortMinority =
      block.hadDiscontinuity &&
      isForeignDir &&
      block.duration > 0 &&
      block.duration <= 90 &&
      block.duration / movieDuration < 0.2;

    if (isShortMinority || (block.hadDiscontinuity && block.hasKeyNone && isForeignDir)) {
      removedAds += block.segments.length;
      continue;
    }

    block.finalDir = block.primaryDir;
    block.unrestoredConvertv = false;
    keptBlocks.push(block);
  }

  // Reconstruct clean media playlist with resolved absolute direct CDN URLs
  const out = [...header];
  let prevBlock = null;

  for (const block of keptBlocks) {
    const sameContinuousEncode =
      prevBlock &&
      !prevBlock.unrestoredConvertv &&
      !block.unrestoredConvertv &&
      prevBlock.finalDir &&
      block.finalDir &&
      prevBlock.finalDir === block.finalDir;

    const needDiscontinuity =
      Boolean(prevBlock) && block.hadDiscontinuity && !sameContinuousEncode;

    if (needDiscontinuity) {
      out.push('#EXT-X-DISCONTINUITY');
    }

    for (const seg of block.segments) {
      for (const tag of seg.tags) {
        if (/^#EXT-X-KEY:/i.test(tag)) {
          if (/METHOD=NONE\b/i.test(tag) && sameContinuousEncode) {
            continue;
          }
          out.push(resolveTagUri(tag, playlistUrl, null));
        } else if (/^#EXT-X-MAP:/i.test(tag)) {
          out.push(resolveTagUri(tag, playlistUrl, null));
        } else {
          out.push(tag);
        }
      }
      out.push(seg.absUrl);
    }

    prevBlock = block;
  }

  for (const f of footer) out.push(f);

  return {
    isMaster: false,
    removedAds,
    restoredBanners,
    body: out.join('\n') + '\n'
  };
}
