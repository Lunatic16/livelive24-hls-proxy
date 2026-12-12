// M3U generation. Everything is regenerated on every request — nothing is
// cached at this layer. Filter params: type (247|events|all), group,
// category, search.

import config from '../config.js';
import { getChannels, getEventById } from './events.js';

function esc(s) {
  return String(s ?? '').replace(/"/g, "'");
}

// External players (TiviMate, IPTVnator, …) pass entry URLs straight to
// their loaders — relative paths like /stream?url=… fail there. Always
// emit absolute URLs; the browser viewer works with those too.
function proxied(url, origin) {
  return `${origin}/stream?url=${encodeURIComponent(url)}`;
}

function extinf(attrs, name) {
  return `#EXTINF:-1 ${Object.entries(attrs).map(([k, v]) => `${k}="${esc(v)}"`).join(' ')},${name}`;
}

// 24/7 playlist entries. Stream URLs are NOT pre-signed here; instead we
// point at /stream/channel/<slug>, which resolves a fresh upstream token at
// request time — so a playlist fetched now stays playable much longer.
function channelEntry(ch, origin) {
  const attrs = {
    'tvg-id': ch.id,
    'tvg-name': ch.name,
    'group-title': ch.group,
  };
  if (ch.logo) attrs['tvg-logo'] = ch.logo;
  return [extinf(attrs, ch.name), `${origin}/stream/channel/${encodeURIComponent(ch.slug)}`].join('\n');
}

function eventEntry(ev, epgBase, origin) {
  const attrs = {
    'tvg-id': ev.id,
    'tvg-name': ev.title,
    'group-title': `Events · ${ev.category}`,
  };
  if (ev.image) attrs['tvg-logo'] = ev.image;
  if (epgBase) attrs['x-tvg-url'] = epgBase;
  const best = ev.sources.find((s) => s.kind === 'hls') || ev.sources[0];
  const lines = [extinf(attrs, ev.title)];
  lines.push(`#EXTGRP:${esc(`Events · ${ev.category}`)}`);
  lines.push(proxied(best.url, origin));
  return lines.join('\n');
}

export async function generateM3U({ type = 'all', group = '', category = '', search = '', origin = '' } = {}) {
  const epgBase = `${origin}/epg.xml`;
  const lines = [`#EXTM3U x-tvg-url="${esc(epgBase)}"`];
  const wantChannels = type === 'all' || type === '247';
  const wantEvents = type === 'all' || type === 'events';

  if (wantChannels) {
    const channels = await getChannels();
    const q = search.trim().toLowerCase();
    for (const ch of channels) {
      if (group && ch.group !== group) continue;
      if (q && !ch.name.toLowerCase().includes(q)) continue;
      lines.push(channelEntry(ch, origin));
    }
  }

  if (wantEvents) {
    // include live + upcoming (ended events never appear — lifecycle is
    // computed at request time and ended ones are excluded by default)
    const { getEvents } = await import('./events.js');
    const events = await getEvents();
    const q = search.trim().toLowerCase();
    for (const ev of events) {
      if (category && ev.category !== category) continue;
      if (q && !ev.title.toLowerCase().includes(q)) continue;
      lines.push(eventEntry(ev, epgBase, origin));
    }
  }

  return lines.join('\n') + '\n';
}

export async function listGroups() {
  const channels = await getChannels();
  const counts = new Map();
  for (const ch of channels) counts.set(ch.group, (counts.get(ch.group) || 0) + 1);
  return [...counts.entries()].map(([name, count]) => ({ name, count })).sort((a, b) => a.name.localeCompare(b.name));
}

export async function listCategories() {
  const { getEvents } = await import('./events.js');
  const events = await getEvents();
  const counts = new Map();
  for (const ev of events) counts.set(ev.category, (counts.get(ev.category) || 0) + 1);
  return [...counts.entries()].map(([name, count]) => ({ name, count })).sort((a, b) => a.name.localeCompare(b.name));
}
