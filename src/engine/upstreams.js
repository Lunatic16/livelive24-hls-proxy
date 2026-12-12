// Upstream ingestion: turns the livelive24 JSON feeds into normalized
// channels + events. All lifecycle math lives in events.js — this file
// only fetches, decodes and shapes raw upstream data.

import config from '../config.js';
import { registerHostReferer } from './proxy.js';

const UA = config.requestHeaders.userAgent;

function refererFor(url) {
  const host = new URL(url).hostname;
  for (const [suffix, ref] of Object.entries(config.requestHeaders.perHostReferer || {})) {
    if (host === suffix || host.endsWith('.' + suffix)) return ref;
  }
  return null;
}

export async function fetchText(url, { timeoutMs = 12000, headers = {} } = {}) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const h = { 'User-Agent': UA, 'Accept': '*/*', ...headers };
    const ref = refererFor(url);
    if (ref) h['Referer'] = ref;
    const res = await fetch(url, { signal: ctrl.signal, headers: h, redirect: 'follow' });
    if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
    return await res.text();
  } finally {
    clearTimeout(t);
  }
}

async function fetchJSON(url, opts = {}) {
  const text = await fetchText(url, opts);
  return JSON.parse(text);
}

// Extract the real M3U8 hidden behind "test.html?url=https%3A%2F%2F..." wrappers.
export function decodeStreamUrl(url) {
  if (!url) return null;
  try {
    if (url.includes('test.html?url=')) {
      const enc = url.split('test.html?url=')[1].split('&')[0];
      return decodeURIComponent(enc);
    }
    return url;
  } catch {
    return null;
  }
}

export function sourceKind(url) {
  if (!url) return 'unknown';
  const clean = url.split('?')[0].toLowerCase();
  if (clean.endsWith('.m3u8') || clean.endsWith('.m3u')) return 'hls';
  if (clean.includes('/embed/') || clean.endsWith('.html')) return 'embed';
  return 'unknown';
}

// ---------- 24/7 channels ----------

// tv.json rows look like:
// { channel_name, image, url: "https://livelive24.com/live24tv.html?id=SLUG", country, category }
export function normalizeChannels(tvRows) {
  const seen = new Set();
  const out = [];
  for (const row of tvRows || []) {
    if (!row || !row.channel_name) continue;
    const m = /[?&]id=([^&]+)/.exec(row.url || '');
    if (!m) continue;
    const slug = decodeURIComponent(m[1]).trim();
    if (!slug || seen.has(slug)) continue;
    seen.add(slug);
    const group = [row.category, row.country].filter(Boolean).join(' · ') || 'Channels';
    out.push({
      id: `tv_${slug}`,
      slug,
      name: row.channel_name.trim(),
      logo: row.image || '',
      group,
    });
  }
  out.sort((a, b) => a.name.localeCompare(b.name));
  return out;
}

// Resolve a channel slug to a token-signed M3U8 by scraping the wideiptv
// player page the way the site's own iframe does. Tokens expire (~5 min),
// so the caller caches with a short TTL and re-resolves as needed.
export async function resolveChannelStream(slug) {
  const page = await fetchText(config.channelPlayerBase + encodeURIComponent(slug), {
    headers: { 'Referer': 'https://livelive24.com/' },
  });
  const m = /streamUrl\s*:\s*"([^"]+)"/.exec(page);
  if (!m) throw new Error(`no streamUrl found for channel ${slug}`);
  let url = m[1].replace(/\\\//g, '/');
  const expiresInMatch = /tokenExpiresIn\s*:\s*(\d+)/.exec(page);
  return {
    url,
    expiresIn: expiresInMatch ? parseInt(expiresInMatch[1], 10) : 300,
  };
}

// ---------- events: primary source — all_sports M3U playlist ----------

// The livelive24 JSON feeds are unreliable, so the live-events pipeline is
// driven by https://livelive24.com/api/sports_data/all_sports.m3u8 instead.
// Format (verified): one #EXTINF per live event, followed by optional
// #EXTVLCOPT referrer/UA hints and the stream URL. Entries carry NO start
// times — the playlist is a "what is live right now" snapshot, so lifecycle
// is synthesized: first time we see an id counts as its start, and while it
// keeps appearing in the snapshot we keep pushing the estimated end forward.

// group-title → normalized category. The playlist labels soccer "Football",
// which collides with American football in the UI chips.
const CATEGORY_ALIASES = {
  football: 'Soccer',
  soccer: 'Soccer',
  futsal: 'Futsal',
  'short-soccer': 'Futsal',
};

function normalizeCategory(group) {
  const g = String(group || '').trim();
  if (!g) return 'Mixed';
  const key = g.toLowerCase().replace(/_/g, '-');
  return CATEGORY_ALIASES[key]
    || g.split(/[\s_-]+/).map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join(' ');
}

// "Real Betis vs R. Santander | Spanish La Liga" → { title, tournament }
function splitTitle(text) {
  const t = String(text || '').trim();
  const idx = t.lastIndexOf('|');
  if (idx > 0) {
    const left = t.slice(0, idx).trim();
    const right = t.slice(idx + 1).trim();
    if (left && right) return { title: left, tournament: right };
  }
  return { title: t, tournament: '' };
}

// Embed players hide the real playlist behind /embed/?s=<id> pages: the
// player script builds '<origin>/hls/<id>/master.m3u8' and plays that.
function resolvePlaylistUrl(url) {
  if (!url) return null;
  if (/\/embed\/\?s=/.test(url)) {
    try {
      const u = new URL(url);
      const id = u.searchParams.get('s');
      if (id) return `${u.origin}/hls/${id}/master.m3u8`;
    } catch { /* fall through */ }
  }
  return url;
}

function parseExtInfAttrs(line) {
  const attrs = {};
  for (const m of line.matchAll(/([\w-]+)="([^"]*)"/g)) attrs[m[1]] = m[2];
  const title = line.replace(/^#EXTINF:[^,]*/, '').split(',').slice(1).join(',').trim()
    || (line.match(/,([^,]*)$/) || [])[1]?.trim()
    || '';
  // EXTINF title is everything after the LAST comma of the tag body is not
  // reliable (names contain commas); use text after the first comma instead.
  const afterFirst = line.slice(line.indexOf(',') + 1).trim();
  return { attrs, title: afterFirst || title };
}

// id → { firstSeenMs, lastSeenMs } so lifecycle survives cache refreshes.
const seenEvents = new Map();
const SEEN_MAX = 500; // guard against unbounded growth across long uptimes

function lifecycleFor(id, category, now) {
  const rec = seenEvents.get(id);
  if (rec) {
    rec.lastSeenMs = now;
    return { startMs: rec.firstSeenMs, endMsEstimate: now + estimateEndMs(now, category) };
  }
  if (seenEvents.size >= SEEN_MAX) seenEvents.clear();
  const rec2 = { firstSeenMs: now, lastSeenMs: now };
  seenEvents.set(id, rec2);
  return { startMs: now, endMsEstimate: now + estimateEndMs(now, category) };
}

export async function fetchEventsM3U() {
  const url = config.upstreams.eventsM3u8;
  if (!url) return [];
  const text = await fetchText(url, { headers: { Referer: 'https://livelive24.com/' } });
  if (!text.includes('#EXTINF')) return [];

  const now = Date.now();
  const events = [];
  let cur = null; // { attrs, title, referrer, ua, url }
  const flush = () => {
    if (!cur || !cur.url) { cur = null; return; }
    const real = resolvePlaylistUrl(cur.url);
    const clean = real.split('?')[0].toLowerCase();
    if (!clean.endsWith('.m3u8') && !clean.endsWith('.m3u')) { cur = null; return; }

    const { title, tournament } = splitTitle(cur.title || cur.attrs['tvg-name'] || '');
    if (!title) { cur = null; return; }

    const rawId = (cur.attrs['tvg-id'] || '').trim();
    const id = rawId
      ? `ev_${rawId.replace(/^ic_/, '')}`
      : `ev_${Buffer.from(real).toString('base64url').slice(0, 16)}`;

    const category = normalizeCategory(cur.attrs['group-title']);
    const { startMs, endMsEstimate } = lifecycleFor(id, category, now);

    // Honor the playlist's own header hints for this stream's host.
    if (cur.referrer) {
      try { registerHostReferer(new URL(real).hostname, cur.referrer); } catch { /* ignore */ }
    }

    events.push({
      id,
      title,
      category,
      tournament,
      image: cur.attrs['tvg-logo'] || '',
      startMs,
      endMsEstimate,
      startedHint: true, // the playlist only lists currently-live events
      sources: [{ id: 's0', name: 'Live', label: '', quality: '', language: '', url: real, kind: 'hls' }],
    });
    cur = null;
  };

  for (const line of text.split(/\r?\n/)) {
    const t = line.trim();
    if (!t) continue;
    if (t.startsWith('#EXTINF')) {
      flush();
      const { attrs, title } = parseExtInfAttrs(t);
      cur = { attrs, title, referrer: '', ua: '', url: '' };
    } else if (t.startsWith('#EXTVLCOPT')) {
      if (!cur) continue;
      const rm = /:(?:http-)?referrer=(.+)/i.exec(t);
      const um = /:http-user-agent=(.+)/i.exec(t);
      if (rm) cur.referrer = rm[1].trim();
      if (um) cur.ua = um[1].trim();
    } else if (!t.startsWith('#')) {
      if (cur && !cur.url) cur.url = t;
      flush();
    }
  }
  flush();

  return events;
}

function estimateEndMs(startMs, category) {
  const mins = (config.defaultDurationMinutes || {})[category]
    || config.defaultDurationMinutes?.Mixed
    || 120;
  return startMs + mins * 60 * 1000;
}

function num(v) {
  if (v == null) return null;
  if (typeof v === 'number') return v > 1e12 ? v : v * 1000; // sec vs ms
  if (typeof v === 'string' && /^\d+$/.test(v)) { const n = Number(v); return n > 1e12 ? n : n * 1000; }
  return null;
}

function normalizeEventSources(rawStreams) {
  const sources = [];
  let i = 0;
  for (const s of rawStreams || []) {
    const raw = s.url || s.src || '';
    const real = decodeStreamUrl(raw);
    if (!real) continue;
    const kind = sourceKind(real);
    if (kind === 'unknown') continue;
    const labelBits = [];
    if (s.quality) labelBits.push(s.quality);
    if (s.language) labelBits.push(String(s.language).toUpperCase());
    sources.push({
      id: `s${i++}`,
      name: s.name || s.channelName || s.source || `Source ${sources.length + 1}`,
      label: labelBits.length ? labelBits.join(' · ') : '',
      quality: s.quality || '',
      language: s.language || '',
      url: real,
      kind,
    });
  }
  return sources;
}

// Normalize the four upstream event shapes into one object:
// { id, title, category, tournament, image, startMs, endMsEstimate, sources }
function normalizeRawEvent(raw, fallbackCategory) {
  const title = (raw.title || raw.name || '').trim();
  if (!title) return null;
  const startMs = num(raw.date ?? raw.timestamp);
  if (startMs == null) return null;
  const category = (raw.category || fallbackCategory || 'Mixed').replace(/_/g, ' ');
  const sources = normalizeEventSources(raw.sources || raw.streams);
  const ev = {
    id: raw.id || raw.match_id || null,
    title,
    category,
    tournament: raw.tournament || raw.playing || '',
    image: raw.image || '',
    startMs,
    endMsEstimate: estimateEndMs(startMs, raw.category || fallbackCategory || 'Mixed'),
    startedHint: /In Progress|Live/i.test(raw.time || raw.status || '') || raw.live === true,
    sources,
  };
  return ev;
}

export async function fetchAllEvents() {
  const jobs = [];
  const push = (p) => jobs.push(p.catch(() => []));

  for (const url of config.upstreams.categories || []) {
    push(fetchJSON(url).then((rows) => {
      const cat = decodeURIComponent(url.split('/').pop() || '').replace('.json', '');
      return (rows || []).map((r) => ({ raw: r, cat }));
    }));
  }
  if (config.upstreams.matches) {
    push(fetchJSON(config.upstreams.matches).then((rows) => (rows || []).map((r) => ({ raw: r, cat: 'Mixed' }))));
  }
  if (config.upstreams.boxing) {
    push(fetchJSON(config.upstreams.boxing).then((rows) => (rows || []).map((r) => ({ raw: r, cat: 'Boxing' }))));
  }
  if (config.upstreams.ntv) {
    push(fetchJSON(config.upstreams.ntv).then((rows) => (rows || []).map((r) => ({ raw: r, cat: r.category || 'Mixed' }))));
  }

  const results = await Promise.all(jobs);
  const byKey = new Map();
  let idSeq = 0;
  for (const group of results) {
    for (const { raw, cat } of group) {
      const ev = normalizeRawEvent(raw, cat);
      if (!ev) continue;
      if (!ev.sources.length) continue;
      if (!ev.id) ev.id = `ev_${(idSeq++).toString(36)}`;
      const key = `${ev.title.toLowerCase()}@${Math.round(ev.startMs / 300000)}`; // 5-min bucket dedupe
      const existing = byKey.get(key);
      if (existing) {
        // merge sources, keep richer metadata
        const have = new Set(existing.sources.map((s) => s.url));
        for (const s of ev.sources) if (!have.has(s.url)) existing.sources.push(s);
        if (!existing.image && ev.image) existing.image = ev.image;
        if (!existing.tournament && ev.tournament) existing.tournament = ev.tournament;
      } else {
        byKey.set(key, ev);
      }
    }
  }
  return [...byKey.values()];
}

export async function fetchChannels() {
  const rows = await fetchJSON(config.upstreams.tv);
  return normalizeChannels(rows);
}
