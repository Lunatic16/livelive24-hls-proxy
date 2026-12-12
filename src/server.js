import express from 'express';
import path from 'path';
import { fileURLToPath } from 'url';
import QRCode from 'qrcode';

import config from './config.js';
import { getEvents, getEventById, getChannels, getChannelStream, cacheStats, stateOf } from './engine/events.js';
import { generateM3U, listGroups, listCategories } from './engine/m3u.js';
import { generateEPG } from './engine/epg.js';
import { handleStream, handleSegment, handleChannelStream } from './engine/proxy.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const app = express();
app.disable('x-powered-by');
app.use(express.static(path.join(__dirname, '..', 'public'), { index: false, maxAge: 0, etag: true }));

const ORIGIN = (req) => `${req.protocol}://${req.get('host')}`;

// ---------- playlist & EPG (regenerated on every request) ----------

function playlistParams(req) {
  return {
    type: ['247', 'events', 'all'].includes(req.query.type) ? req.query.type : 'all',
    group: String(req.query.group || ''),
    category: String(req.query.category || ''),
    search: String(req.query.search || ''),
    origin: ORIGIN(req),
  };
}

const sendM3U = (req, res) => {
  generateM3U(playlistParams(req))
    .then((body) => {
      res.setHeader('Content-Type', 'audio/x-mpegurl; charset=utf-8');
      res.setHeader('Content-Disposition', 'inline; filename="playlist.m3u8"');
      res.setHeader('Cache-Control', 'no-store');
      res.send(body);
    })
    .catch((err) => res.status(500).json({ error: 'playlist_failed', detail: err.message }));
};

app.get('/playlist.m3u8', sendM3U);
app.get('/playlist/247.m3u8', (req, res) => { req.query.type = '247'; sendM3U(req, res); });
app.get('/playlist/events.m3u8', (req, res) => { req.query.type = 'events'; sendM3U(req, res); });
app.get('/playlist/all.m3u8', (req, res) => { req.query.type = 'all'; sendM3U(req, res); });

app.get('/epg.xml', (req, res) => {
  generateEPG()
    .then((body) => {
      res.setHeader('Content-Type', 'application/xml; charset=utf-8');
      res.setHeader('Cache-Control', 'no-store');
      res.send(body);
    })
    .catch((err) => res.status(500).json({ error: 'epg_failed', detail: err.message }));
});
app.get('/epg', (req, res) => res.redirect('/epg.xml'));

// ---------- JSON API ----------

app.get('/api/channels', async (req, res) => {
  try {
    const channels = await getChannels();
    res.json({ count: channels.length, channels });
  } catch (err) {
    res.status(502).json({ error: 'upstream_failed', detail: err.message });
  }
});

app.get('/api/events', async (req, res) => {
  try {
    const includeEnded = req.query.include === 'ended';
    const events = await getEvents({ includeEnded });
    const now = Date.now();
    const sections = { live: 0, soon: 0, today: 0, tomorrow: 0, upcoming: 0 };
    for (const ev of events) {
      if (ev.state === 'live') sections.live++;
    }
    res.json({ now, count: events.length, sections, events });
  } catch (err) {
    res.status(502).json({ error: 'upstream_failed', detail: err.message });
  }
});

app.get('/api/event/:id', async (req, res) => {
  const ev = await getEventById(req.params.id);
  if (!ev) return res.status(404).json({ error: 'not_found' });
  res.json(ev);
});

app.get('/api/groups', async (req, res) => { res.json(await listGroups()); });
app.get('/api/categories', async (req, res) => { res.json(await listCategories()); });

app.get('/api/resolve', async (req, res) => {
  const slug = String(req.query.channel || '');
  if (!slug) return res.status(400).json({ error: 'channel required' });
  try {
    const r = await getChannelStream(slug);
    res.json({ slug, url: `/stream?url=${encodeURIComponent(r.url)}`, expiresIn: r.expiresIn, resolvedAt: r.resolvedAt });
  } catch (err) {
    res.status(502).json({ error: 'resolve_failed', detail: err.message });
  }
});

app.get('/api/stats', (req, res) => res.json({ uptimeSec: Math.round(process.uptime()), ...cacheStats() }));

app.get('/api/qr', async (req, res) => {
  const text = String(req.query.text || '');
  if (!text || text.length > 800) return res.status(400).json({ error: 'text required (max 800 chars)' });
  try {
    const buf = await QRCode.toBuffer(text, { width: 360, margin: 1, color: { dark: '#0b1420', light: '#ffffff' } });
    res.setHeader('Content-Type', 'image/png');
    res.setHeader('Cache-Control', 'public, max-age=3600');
    res.send(buf);
  } catch (err) {
    res.status(500).json({ error: 'qr_failed', detail: err.message });
  }
});

// ---------- stream proxy ----------

app.get('/stream', (req, res) => {
  const url = String(req.query.url || '');
  if (!/^https?:\/\//i.test(url)) return res.status(400).json({ error: 'url required' });
  handleStream(req, res, url);
});

// Extension-bearing aliases: strict HLS clients (ExoPlayer/TiviMate,
// ffprobe, IPTVnator) whitelist playlists/segments by file extension, so
// rewritten URIs point at /stream/play.m3u8 and /stream/seg/segment.<ext>.
app.get('/stream/play.m3u8', (req, res) => {
  const url = String(req.query.url || '');
  if (!/^https?:\/\//i.test(url)) return res.status(400).json({ error: 'url required' });
  handleStream(req, res, url);
});

app.get('/stream/seg', (req, res) => {
  const url = String(req.query.url || '');
  if (!/^https?:\/\//i.test(url)) return res.status(400).json({ error: 'url required' });
  handleSegment(req, res, url);
});

app.get('/stream/seg/:file', (req, res) => {
  const url = String(req.query.url || '');
  if (!/^https?:\/\//i.test(url)) return res.status(400).json({ error: 'url required' });
  handleSegment(req, res, url);
});

app.get('/stream/channel/:slug', (req, res) => handleChannelStream(req, res, req.params.slug));

// ---------- viewer ----------

app.get('/', (req, res) => res.sendFile(path.join(__dirname, '..', 'public', 'index.html')));
app.get('/multiview', (req, res) => res.sendFile(path.join(__dirname, '..', 'public', 'index.html')));

app.use((req, res) => {
  if (req.path.startsWith('/api/') || req.path.startsWith('/stream')) {
    return res.status(404).json({ error: 'not_found' });
  }
  res.status(404).sendFile(path.join(__dirname, '..', 'public', 'index.html'));
});

const port = Number(process.env.PORT) || config.port || 3000;
app.listen(port, '0.0.0.0', () => {
  console.log(`livelive-iptv-engine listening on 0.0.0.0:${port}`);
  console.log(`  playlists : /playlist.m3u8?type=247|events|all`);
  console.log(`  epg       : /epg.xml`);
  console.log(`  lifecycle : preStart=${config.preStartMinutes}m grace=${config.postEndGraceMinutes}m retention=${config.retentionHours}h sweep=${config.sweepIntervalSeconds}s`);
});
