// Event lifecycle engine.
//
// Rule from the spec: lifecycle is computed AT REQUEST TIME and never stored.
// The cache only holds raw upstream event data (start time, sources...).
// state(event, now):
//   upcoming : now < start - preStartMinutes
//   live     : start - preStartMinutes <= now < end + postEndGraceMinutes
//   ended    : now >= end + postEndGraceMinutes
// The background sweep (in cache.js, driven by retentionHours) deletes
// raw events that have been ended for longer than retentionHours.

import config from '../config.js';
import { TTLCache } from './cache.js';
import { fetchAllEvents, fetchEventsM3U, fetchChannels, resolveChannelStream } from './upstreams.js';

const PRE_START_MS = config.preStartMinutes * 60 * 1000;
const POST_GRACE_MS = config.postEndGraceMinutes * 60 * 1000;
const RETENTION_MS = config.retentionHours * 60 * 60 * 1000;

// Cache of raw events + channels. Sweeper logs pruning for observability.
const eventsCache = new TTLCache({
  ttlMs: config.cacheTtlSeconds * 1000,
  pruneMs: RETENTION_MS,
  sweepIntervalMs: config.sweepIntervalSeconds * 1000,
  sweeper: (key) => {
    if (String(key).startsWith('events_all')) {
      console.log(`[sweep] pruned raw event snapshot ${key} (older than retention ${config.retentionHours}h)`);
    }
  },
});

const channelCache = new TTLCache({
  ttlMs: config.cacheTtlSeconds * 1000,
  sweepIntervalMs: config.sweepIntervalSeconds * 1000,
});

// Per-channel resolved stream URLs, short TTL because upstream tokens expire (~5 min).
const streamCache = new TTLCache({
  ttlMs: config.channelResolveTtlSeconds * 1000,
  pruneMs: 30 * 60 * 1000,
  sweepIntervalMs: config.sweepIntervalSeconds * 1000,
});

export function stateOf(ev, now = Date.now()) {
  const liveFrom = ev.startMs - PRE_START_MS;
  const liveTo = (ev.endMsEstimate || ev.startMs) + POST_GRACE_MS;
  if (now < liveFrom) return 'upcoming';
  if (now < liveTo) return 'live';
  return 'ended';
}

// Decorate raw events with computed lifecycle fields (never persisted).
function withLifecycle(ev, now) {
  const state = stateOf(ev, now);
  return {
    ...ev,
    state,
    liveFromMs: ev.startMs - PRE_START_MS,
    endsAtMs: ev.endMsEstimate,
    startsInMs: ev.startMs - now,
    endsInMs: (ev.endMsEstimate || ev.startMs) - now,
  };
}

async function loadRawEvents() {
  return eventsCache.getOrUpdate('events_all', async () => {
    // Primary: the all_sports M3U playlist (a live "now playing" snapshot —
    // always playable). Legacy JSON feeds stay as a fallback if it ever
    // breaks or returns nothing.
    try {
      const fromM3U = await fetchEventsM3U();
      if (fromM3U.length) return fromM3U;
      console.warn('[events] events M3U returned 0 entries, falling back to JSON feeds');
    } catch (err) {
      console.warn(`[events] events M3U failed (${err.message}), falling back to JSON feeds`);
    }
    return fetchAllEvents();
  });
}

export async function getEvents({ includeEnded = false } = {}) {
  const now = Date.now();
  const raw = await loadRawEvents();
  const decorated = raw.map((e) => withLifecycle(e, now));
  const filtered = includeEnded ? decorated : decorated.filter((e) => e.state !== 'ended');
  filtered.sort((a, b) => a.startMs - b.startMs);
  return filtered;
}

export async function getEventById(id) {
  const now = Date.now();
  const raw = await loadRawEvents();
  const ev = raw.find((e) => e.id === id);
  return ev ? withLifecycle(ev, now) : null;
}

export function sectionOf(ev, now = Date.now()) {
  if (ev.state === 'live') return 'live';
  const H = 60 * 60 * 1000;
  const start = new Date(ev.startMs);
  const nowD = new Date(now);
  const sameDay = start.toDateString() === nowD.toDateString();
  if (ev.startMs - now <= H && sameDay) return 'soon';
  if (sameDay) return 'today';
  const tomorrow = new Date(now + 24 * H);
  if (start.toDateString() === tomorrow.toDateString()) return 'tomorrow';
  return 'upcoming';
}

export async function getChannels() {
  return channelCache.getOrUpdate('channels_all', fetchChannels);
}

export async function getChannelStream(slug) {
  const cached = streamCache.get(slug);
  if (cached) return cached;
  const resolved = await resolveChannelStream(slug);
  const value = { ...resolved, resolvedAt: Date.now() };
  streamCache.set(slug, value, { ttlMs: Math.max(30, value.expiresIn - 45) * 1000 });
  return value;
}

export function cacheStats() {
  return {
    events: eventsCache.stats(),
    channels: channelCache.stats(),
    streams: streamCache.stats(),
    config: {
      preStartMinutes: config.preStartMinutes,
      postEndGraceMinutes: config.postEndGraceMinutes,
      retentionHours: config.retentionHours,
      sweepIntervalSeconds: config.sweepIntervalSeconds,
    },
  };
}
