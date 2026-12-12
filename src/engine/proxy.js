// Stream proxy: the upstream HLS servers either require specific
// Referer/User-Agent headers or lack CORS headers, so both TiviMate-style
// clients and the browser player go through here.
//
//   /stream?url=<m3u8>          → playlist fetch + rewrite of every nested URI
//   /stream/seg?url=<segment>   → binary passthrough (segments, keys)
//   /stream/channel/<slug>      → resolve fresh wideiptv token, then proxy

import config from '../config.js';
import { getChannelStream } from './events.js';

const UA = config.requestHeaders.userAgent;

// Referer hints discovered at runtime (e.g. parsed from #EXTVLCOPT lines
// in upstream M3U playlists). Merged with the static perHostReferer map.
const dynamicReferers = new Map();

export function registerHostReferer(hostSuffix, referer) {
  if (!hostSuffix || !referer) return;
  if (dynamicReferers.get(hostSuffix) === referer) return;
  dynamicReferers.set(hostSuffix, referer);
  console.log(`[proxy] registered dynamic referer for *.${hostSuffix}`);
}

function refererFor(url) {
  let host = null;
  try { host = new URL(url).hostname; } catch { return null; }
  const maps = [dynamicReferers, config.requestHeaders.perHostReferer || {}];
  for (const map of maps) {
    for (const [suffix, ref] of Object.entries(map)) {
      if (host === suffix || host.endsWith('.' + suffix)) return ref;
    }
  }
  return null;
}

function upstreamHeaders(url, extra = {}) {
  const h = { 'User-Agent': UA, 'Accept': '*/*', ...extra };
  const ref = refererFor(url);
  if (ref) {
    h['Referer'] = ref;
    try { h['Origin'] = new URL(ref).origin; } catch { /* keep default */ }
  }
  return h;
}

function resolveUrl(base, rel) {
  try {
    return new URL(rel, base).toString();
  } catch {
    return rel;
  }
}

// Route a rewritten URL: playlists come back through /stream (so nested
// playlists get rewritten too), segments/keys go through /stream/seg.
// Rewritten URIs are ABSOLUTE and keep a FILE EXTENSION (play.m3u8 /
// segment.ts / …) because ExoPlayer-based players (TiviMate) and other
// strict HLS clients whitelist playlist/segment URLs by extension — a bare
// /stream?url=… path gets rejected even though the bytes are fine.
function proxyUrl(base, rel, selfOrigin = '') {
  const abs = resolveUrl(base, rel);
  const clean = abs.split('?')[0].toLowerCase();
  const isPlaylist = clean.endsWith('.m3u8') || clean.endsWith('.m3u');
  let ext = 'ts';
  if (isPlaylist) {
    ext = 'm3u8';
  } else {
    const m = /\.([a-z0-9]{2,4})$/.exec(clean);
    if (m) ext = m[1];
  }
  const ep = isPlaylist ? '/stream/play.m3u8' : `/stream/seg/segment.${ext}`;
  return `${selfOrigin}${ep}?url=${encodeURIComponent(abs)}`;
}

function rewritePlaylist(text, baseUrl, selfOrigin = '') {
  return text
    .split(/\r?\n/)
    .map((line) => {
      const t = line.trim();
      if (!t) return line;
      if (t.startsWith('#')) {
        // rewrite URI="..." attributes (EXT-X-KEY, EXT-X-MAP, ...)
        return line.replace(/URI="([^"]+)"/g, (_, uri) => {
          if (/^\/?\/?(stream|stream\/seg)\?url=/.test(uri)) return `URI="${uri}"`;
          return `URI="${proxyUrl(baseUrl, uri, selfOrigin)}"`;
        });
      }
      if (/^\/?\/?(stream|stream\/seg)\?url=/.test(t)) return line;
      return proxyUrl(baseUrl, t, selfOrigin);
    })
    .join('\n');
}

async function fetchUpstream(url, extraHeaders, isBinary) {
  const res = await fetch(url, { headers: upstreamHeaders(url, extraHeaders), redirect: 'follow' });
  if (!res.ok) {
    const err = new Error(`upstream HTTP ${res.status}`);
    err.status = res.status;
    throw err;
  }
  if (isBinary) return res; // caller streams res.body
  return await res.text();
}

export async function handleStream(req, res, targetUrl) {
  try {
    const selfOrigin = `${req.protocol}://${req.get('host')}`;
    const text = await fetchUpstream(targetUrl, {}, false);
    const ct = text.trim().startsWith('#EXTM3U') ? 'application/vnd.apple.mpegurl' : 'application/octet-stream';
    res.setHeader('Content-Type', ct);
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.send(rewritePlaylist(text, targetUrl, selfOrigin));
  } catch (err) {
    console.error(`[proxy] playlist failed: ${err.message}`);
    res.status(err.status && err.status < 500 ? err.status : 502).json({ error: 'upstream_unreachable', detail: err.message });
  }
}

export async function handleSegment(req, res, targetUrl) {
  try {
    const extra = {};
    if (req.headers.range) extra['Range'] = req.headers.range;
    const upstream = await fetchUpstream(targetUrl, extra, true);
    const headers = {
      'Content-Type': upstream.headers.get('content-type') || 'application/octet-stream',
      'Access-Control-Allow-Origin': '*',
      'Cache-Control': 'no-store',
    };
    const len = upstream.headers.get('content-length');
    if (len) headers['Content-Length'] = len;
    const cr = upstream.headers.get('content-range');
    if (cr) headers['Content-Range'] = cr;
    const ar = upstream.headers.get('accept-ranges');
    if (ar) headers['Accept-Ranges'] = ar;
    res.status(upstream.status);
    for (const [k, v] of Object.entries(headers)) res.setHeader(k, v);
    if (!upstream.body) { res.end(); return; }
    // Node 18+/26: ReadableStream → pipe manually for max compatibility
    const reader = upstream.body.getReader();
    const pump = async () => {
      try {
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          if (!res.write(value)) {
            await new Promise((r) => res.once('drain', r));
          }
        }
        res.end();
      } catch {
        res.destroy();
      }
    };
    req.on('close', () => reader.cancel().catch(() => {}));
    pump();
  } catch (err) {
    console.error(`[proxy] segment failed: ${err.message}`);
    res.status(err.status && err.status < 500 ? err.status : 502).json({ error: 'upstream_unreachable', detail: err.message });
  }
}

export async function handleChannelStream(req, res, slug) {
  try {
    const resolved = await getChannelStream(slug);
    return handleStream(req, res, resolved.url);
  } catch (err) {
    console.error(`[proxy] channel resolve failed for ${slug}: ${err.message}`);
    res.status(502).json({ error: 'channel_unresolvable', detail: err.message });
  }
}
