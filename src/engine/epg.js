// Minimal XMLTV EPG, generated on request.
// Events carry real start/stop (estimated end + grace) so players such as
// TiviMate show programme countdowns. 24/7 channels get a rolling "Live"
// programme block so they stay valid EPG-wise.

import { getChannels, getEvents, sectionOf } from './events.js';

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

function xmlEsc(s) {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

// XMLTV date: 20261212143000 +0000
function xmltvTime(ms) {
  const d = new Date(ms);
  const p = (n, w = 2) => String(n).padStart(w, '0');
  return `${d.getUTCFullYear()}${p(d.getUTCMonth() + 1)}${p(d.getUTCDate())}${p(d.getUTCHours())}${p(d.getUTCMinutes())}${p(d.getUTCSeconds())} +0000`;
}

function humanStart(ms, now) {
  const d = new Date(ms);
  const h = String(d.getHours()).padStart(2, '0');
  const m = String(d.getMinutes()).padStart(2, '0');
  const day = d.toDateString() === new Date(now).toDateString() ? 'Today' : `${d.getDate()} ${MONTHS[d.getMonth()]}`;
  return `${day} ${h}:${m}`;
}

export async function generateEPG() {
  const now = Date.now();
  const [channels, events] = await Promise.all([getChannels(), getEvents()]);

  const out = [];
  out.push('<?xml version="1.0" encoding="UTF-8"?>');
  out.push('<!DOCTYPE tv SYSTEM "xmltv.dtd">');
  out.push('<tv generator-info-name="livelive-iptv-engine">');

  // channel declarations: one per event (programmes attach by tvg-id) ...
  for (const ev of events) {
    out.push(`  <channel id="${xmlEsc(ev.id)}">`);
    out.push(`    <display-name>${xmlEsc(ev.title)}</display-name>`);
    if (ev.image) out.push(`    <icon src="${xmlEsc(ev.image)}" />`);
    out.push('  </channel>');
  }
  // ... and one per 24/7 channel
  for (const ch of channels) {
    out.push(`  <channel id="${xmlEsc(ch.id)}">`);
    out.push(`    <display-name>${xmlEsc(ch.name)}</display-name>`);
    if (ch.logo) out.push(`    <icon src="${xmlEsc(ch.logo)}" />`);
    out.push('  </channel>');
  }

  // event programmes: real start / estimated end (pre-start & grace windows
  // are part of the lifecycle, but EPG times are the true programme window)
  for (const ev of events) {
    const state = ev.state;
    const prefix = state === 'live' ? '[LIVE] ' : state === 'upcoming' ? `[${humanStart(ev.startMs, now)}] ` : '';
    const title = `${prefix}${ev.title}`;
    out.push(`  <programme start="${xmltvTime(ev.startMs)}" stop="${xmltvTime(ev.endsAtMs)}" channel="${xmlEsc(ev.id)}">`);
    out.push(`    <title lang="en">${xmlEsc(title)}</title>`);
    const descBits = [];
    if (ev.tournament) descBits.push(ev.tournament);
    descBits.push(`${ev.sources.length} source${ev.sources.length === 1 ? '' : 's'}`);
    if (state === 'live') descBits.push('Live now');
    out.push(`    <desc lang="en">${xmlEsc(descBits.join(' — '))}</desc>`);
    out.push(`    <category lang="en">${xmlEsc(ev.category)}</category>`);
    if (ev.image) out.push(`    <icon src="${xmlEsc(ev.image)}" />`);
    out.push('  </programme>');
  }

  // rolling 24/7 programme so channel rows always have "now playing" data
  const blockStart = now - 6 * 60 * 60 * 1000;
  const blockEnd = now + 18 * 60 * 60 * 1000;
  for (const ch of channels) {
    out.push(`  <programme start="${xmltvTime(blockStart)}" stop="${xmltvTime(blockEnd)}" channel="${xmlEsc(ch.id)}">`);
    out.push(`    <title lang="en">${xmlEsc('24/7 Live Stream')}</title>`);
    out.push(`    <desc lang="en">${xmlEsc(ch.name)} — continuous stream</desc>`);
    out.push(`    <category lang="en">${xmlEsc(ch.group)}</category>`);
    out.push('  </programme>');
  }

  out.push('</tv>');
  return out.join('\n') + '\n';
}

export function countdownLabel(ev, now = Date.now()) {
  const diff = ev.startMs - now;
  const s = Math.max(0, Math.floor(diff / 1000));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  if (h > 0) return `${h}h ${String(m).padStart(2, '0')}m`;
  return `${m}m ${String(s % 60).padStart(2, '0')}s`;
}
