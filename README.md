<div align="center">

# 📡 LiveLive24 IPTV

**A self-hosted playlist & EPG engine with a built-in web viewer and multiview wall for live sports IPTV.**

![Node.js](https://img.shields.io/badge/Node.js-%E2%89%A5%2022-5FA04E?logo=nodedotjs&logoColor=white)
![Express](https://img.shields.io/badge/Express-4.x-000000?logo=express&logoColor=white)
![Docker](https://img.shields.io/badge/Docker-ready-2496ED?logo=docker&logoColor=white)
![HLS](https://img.shields.io/badge/HLS-hls.js-38bdf8)
![TiviMate](https://img.shields.io/badge/TiviMate-compatible-7c3aed)
![Self-hosted](https://img.shields.io/badge/self--hosted-%F0%9F%8F%A0-lightgrey)

[Features](#-features) · [Screenshots](#-screenshots) · [Quick start](#-quick-start) · [Configuration](#%EF%B8%8F-configuration) · [API](#-api-reference) · [How it works](#-how-it-works)

<br>

<img src="docs/viewer-events.png" alt="LiveLive web viewer playing a live event" width="900">

<sub>Screenshots use fictional demo data and generated test streams.</sub>

</div>

---

## ✨ Features

### 📺 Playlist & EPG engine
- 🎞️ **Three M3U playlists**, regenerated on *every* request (nothing cached on output):
  - `/playlist/247.m3u8` — 24/7 TV channels (optional `?group=`)
  - `/playlist/events.m3u8` — live + upcoming events (optional `?category=`)
  - `/playlist/all.m3u8` — everything combined
  - `/playlist.m3u8?type=247|events|all` — parametric alias
- 🗓️ **XMLTV EPG** at `/epg.xml`. Events carry real start/stop times so **TiviMate** shows programme countdowns; 24/7 channels get a rolling "24/7 Live Stream" programme.
- ⏱️ **Event lifecycle computed at request time, never stored**:
  `upcoming → live → ended`, with configurable pre-start and post-end windows. A background sweep prunes ended events after the retention period.
- 🔁 **Smart event ingestion** — the primary source is a live "now playing" M3U snapshot; legacy category/match/TV JSON feeds remain as an automatic fallback.
- 🛡️ **Built-in stream proxy** — injects the required `Referer` / `User-Agent` per upstream host, rewrites nested playlist URIs, resolves fresh channel tokens on demand and serves extension-bearing URLs (`play.m3u8`, `segment.ts`) that strict players such as ExoPlayer/TiviMate expect.

### 🖥️ Web viewer
- 🌑 Dark, single-accent layout: player on the left (on top on phones/tablets), browsing sidebar on the right (collapsible for a bigger video)
- 📐 Player always **fits the browser window** and keeps the stream's aspect ratio
- 🗂️ **24/7** and **Events** tabs with live counts (the Events badge = live now)
- 🏷️ Group / category chips with counts, ⭐ favorites filter, **Live only** filter
- 🔍 Live search — press <kbd>Enter</kbd> to play the first match
- 🧭 Sticky event sections: **Live Now · Starting Soon · Later Today · Tomorrow · Upcoming**, with countdowns and `LIVE` badges
- 🎛️ Full control bar: prev/next, play/pause, stop, volume, quality/source picker, PiP, fullscreen
- 🖱️ Click to pause, double-click for fullscreen, auto-fading controls
- ♻️ Resilient playback with retry/backoff and an error overlay; scroll and filter state survive background refreshes
- ⏯️ No autoplay — a **Resume last** button instead
- ♿ Keyboard-focusable rows

### 🧱 Multiview wall
- 🔢 **2 / 4 / 6 tiles** in **grid** or **featured** layout
- 💾 Named **presets**
- 🔗 **Shareable URLs**, e.g. `/?wall=4&layout=featured&t=tv:SLUG,ev:ID`
- 🔊 Per-tile audio (several streams can sound at once) and per-tile zoom
- 🧲 Drag-and-drop to swap tiles
- ➕ Picker offering live events + all 24/7 channels

### 🐳 Deployment
- One Node process, two runtime dependencies (`express`, `qrcode`)
- Multi-stage Alpine Docker image, non-root user, `tini` as PID 1, built-in healthcheck
- 📱 QR codes for every playlist URL, so you can set up a TV from your phone

---

## 📸 Screenshots

<table>
  <tr>
    <td width="50%"><b>📡 24/7 channels</b><br><img src="docs/viewer-channels.png" alt="24/7 channels tab"></td>
    <td width="50%"><b>🏟️ Events by section</b><br><img src="docs/event-sections.png" alt="Event sections sidebar"></td>
  </tr>
  <tr>
    <td width="50%"><b>🧱 Multiview — grid</b><br><img src="docs/multiview-grid.png" alt="Multiview grid with four tiles"></td>
    <td width="50%"><b>🧱 Multiview — featured (6 tiles)</b><br><img src="docs/multiview-featured.png" alt="Multiview featured layout with six tiles"></td>
  </tr>
  <tr>
    <td width="50%"><b>📋 Playlists &amp; EPG dialog</b><br><img src="docs/playlists-dialog.png" alt="Playlists and EPG dialog"></td>
    <td width="50%"><b>📱 Mobile</b><br><img src="docs/mobile.png" alt="Mobile layout" width="260"></td>
  </tr>
</table>

---

## 🚀 Quick start

### Option A — Docker (recommended) 🐳

```bash
git clone https://github.com/Lunatic16/livelive24-hls-proxy.git
cd livelive24-hls-proxy
docker compose up -d --build
```

Open **http://localhost:3004** (the compose file maps host port `3004` → container port `3000`).

`config.json` is mounted read-only into the container, so you can tweak settings and just run `docker compose restart`.

### Option B — Node.js 🟢

Requires **Node.js 22 or newer**.

```bash
npm install
npm start            # http://localhost:3000
npm run dev          # same, with auto-reload (node --watch)
```

Set a different port with `PORT=8080 npm start` (the `PORT` environment variable overrides `config.json`).

### 📺 Use it in TiviMate (or any IPTV player)

1. **Add playlist** → `http://<host>:<port>/playlist/all.m3u8`
2. **EPG** → `http://<host>:<port>/epg.xml`
3. Done — event channels show live countdowns in the guide.

> 💡 Open the **Playlists** dialog in the web UI to copy any URL, apply group/category filters, or scan a **QR code**. Use your machine's LAN IP (not `localhost`) when configuring a TV or phone.

---

## ⚙️ Configuration

Everything lives in [`config.json`](config.json).

| Key | Default | Meaning |
|---|---|---|
| `port` | `3000` | HTTP port (overridden by the `PORT` env var) |
| `preStartMinutes` | `15` | Events turn "live" this long before kickoff |
| `postEndGraceMinutes` | `20` | Events stay "live" this long past the estimated end |
| `retentionHours` | `24` | How long ended events stay cached before the sweep prunes them |
| `sweepIntervalSeconds` | `60` | Background sweep cadence |
| `cacheTtlSeconds` | `120` | Upstream refetch interval |
| `channelResolveTtlSeconds` | `240` | Per-channel stream token TTL |
| `defaultDurationMinutes` | per sport | Estimated event length used to compute end times (Soccer 115, Basketball 135, Ice Hockey 155, …) |
| `upstreams` | see file | `tv`, `eventsM3u8` (primary event source), plus legacy `categories`, `matches`, `boxing`, `ntv` JSON feeds used as fallback |
| `channelPlayerBase` / `channelTokenRefresh` | see file | Where 24/7 channel stream tokens are resolved |
| `requestHeaders.userAgent` | Chrome UA | User-Agent sent to upstreams |
| `requestHeaders.perHostReferer` | map | `Referer`/`Origin` injected by the proxy per upstream host |

---

## 🔌 API reference

| Route | Purpose |
|---|---|
| `GET /playlist.m3u8?type=247\|events\|all` | Parametric M3U playlist (`group`, `category`, `search` filters) |
| `GET /playlist/247.m3u8` · `/events.m3u8` · `/all.m3u8` | Fixed-type M3U playlists |
| `GET /epg.xml` | XMLTV guide data |
| `GET /api/channels` | Normalized 24/7 channel list |
| `GET /api/events` | Events with computed lifecycle (`?include=ended` to keep ended ones) |
| `GET /api/event/:id` | Single event with its sources |
| `GET /api/groups` · `/api/categories` | Chip / filter data with counts |
| `GET /api/resolve?channel=SLUG` | Fresh token-signed URL for a 24/7 channel |
| `GET /stream?url=…` | Proxied + rewritten HLS playlist |
| `GET /stream/seg?url=…` | Proxied segments and keys |
| `GET /stream/channel/:slug` | Resolve + proxy a 24/7 channel |
| `GET /api/qr?text=…` | QR code PNG (used by the Playlists dialog) |
| `GET /api/stats` | Cache stats, lifecycle config and uptime (also the Docker healthcheck) |
| `GET /` · `/multiview` | Web viewer / multiview wall |

Example:

```bash
curl http://localhost:3000/api/events | jq '.sections, .events[0].title'
curl "http://localhost:3000/playlist/events.m3u8?category=Soccer"
```

---

## 🧠 How it works

```mermaid
flowchart LR
    U1[(Events M3U<br/>live snapshot)] --> I
    U2[(tv.json<br/>24/7 channels)] --> I
    U3[(Legacy JSON feeds<br/>fallback)] -.-> I
    I[Ingest & normalize<br/>upstreams.js] --> C[(TTL cache)]
    C --> L[Lifecycle engine<br/>events.js]
    L --> M3U[M3U generator]
    L --> EPG[XMLTV generator]
    L --> API[JSON API]
    API --> W[Web viewer<br/>+ multiview]
    M3U --> T[TiviMate / IPTV apps]
    EPG --> T
    W --> P[Stream proxy<br/>proxy.js]
    T --> P
    P --> S[(Upstream HLS)]
```

**Event lifecycle.** The primary events source is a "what is live right now" snapshot with no start times. The engine records the first time it sees each `tvg-id` as the start and keeps pushing the estimated end forward while the entry stays in the snapshot; events that vanish are dropped. State is always derived at request time:

```
upcoming : now <  start − preStartMinutes
live     : start − preStartMinutes ≤ now < end + postEndGraceMinutes
ended    : now ≥ end + postEndGraceMinutes
```

**Embed resolution.** Entries that point at `/embed/?s=<id>` pages are resolved to the real `<origin>/hls/<id>/master.m3u8`, and any `#EXTVLCOPT` referrer hints are registered with the proxy automatically.

**Proxy.** All playback — in the browser and in external players — goes through the proxy, which adds the right headers per host, rewrites every nested URI to an absolute, extension-bearing proxy URL, and re-resolves expiring channel tokens on request. No extra client configuration is needed.

---

## 🗂️ Project structure

```
.
├── src/
│   ├── server.js            # Express app & routes
│   ├── config.js            # Loads config.json
│   └── engine/
│       ├── upstreams.js     # Fetch + normalize feeds, resolve channel tokens
│       ├── events.js        # Caches + request-time lifecycle
│       ├── cache.js         # TTL cache with background sweeper
│       ├── m3u.js           # Playlist generation
│       ├── epg.js           # XMLTV generation
│       └── proxy.js         # HLS proxy (playlist rewrite + segment passthrough)
├── public/
│   ├── index.html           # Viewer, playlists dialog, multiview markup
│   ├── css/app.css
│   ├── js/app.js            # Viewer logic
│   ├── js/multiview.js      # Multiview wall
│   └── vendor/hls.min.js
├── docs/                    # README screenshots
├── config.json
├── Dockerfile
└── docker-compose.yml
```

---

## 🛠️ Tech stack

| | |
|---|---|
| **Runtime** | Node.js ≥ 22 (ES modules) |
| **Server** | Express 4 |
| **QR codes** | `qrcode` |
| **Player** | [hls.js](https://github.com/video-dev/hls.js) + plain HTML/CSS/JS (no build step) |
| **Packaging** | Docker (Alpine, multi-stage, `tini`, healthcheck) |

---

## 🩺 Troubleshooting

- **Empty Events tab** — the upstream snapshot may be empty or unreachable; check the server log and `GET /api/stats`. The engine falls back to the legacy JSON feeds automatically.
- **Playback errors in an external player** — make sure the player is using the engine's URLs (not the raw upstream ones) and that the engine can reach the upstream host.
- **TiviMate can't reach the playlist** — use the host's LAN IP rather than `localhost`, and make sure the port is open on your firewall.
- **Container health** — `docker inspect --format '{{.State.Health.Status}}' livelive-iptv`

---

## ⚖️ Disclaimer

This project is a generic playlist/EPG engine and stream proxy. It does not host, create or distribute any content. You are responsible for ensuring that the sources you configure are ones you are entitled to access, and for complying with the laws and terms of service that apply to you.

---

<div align="center">

Made with ☕ and a lot of live sports.

</div>
