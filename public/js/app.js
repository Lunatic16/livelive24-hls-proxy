/* LiveLive viewer — channels, events, player, favorites, playlists dialog */
(() => {
  'use strict';

  const $ = (s) => document.querySelector(s);
  const $$ = (s) => [...document.querySelectorAll(s)];

  // ---------- persistence ----------
  const store = {
    get(k, d) { try { const v = localStorage.getItem('ll.' + k); return v == null ? d : JSON.parse(v); } catch { return d; } },
    set(k, v) { try { localStorage.setItem('ll.' + k, JSON.stringify(v)); } catch { /* full */ } },
  };

  const state = {
    tab: store.get('tab', '247'),
    group: store.get('group', ''),
    category: store.get('category', ''),
    favOnly: store.get('favOnly', false),
    liveOnly: false,
    search: '',
    favorites: new Set(store.get('favorites', [])),
    channels: [],
    events: [],
    lastChannel: store.get('lastChannel', null),   // slug
    lastEvent: store.get('lastEvent', null),       // {id, src}
    current: null,        // {kind:'ch'|'ev', id, title}
    sources: [],          // [{label,url,kind}]
    srcIdx: 0,
    hls: null,
    retryAttempt: 0,
    retryTimer: null,
    listScroll: 0,
    lastRenderKey: '',
  };

  const video = $('#video');
  const listEl = $('#list');
  const emptyEl = $('#empty-state');

  // ---------- toasts ----------
  function toast(msg, kind = 'ok', ms = 2600) {
    const t = document.createElement('div');
    t.className = `toast ${kind}`;
    t.textContent = msg;
    $('#toasts').appendChild(t);
    setTimeout(() => { t.style.opacity = '0'; t.style.transition = 'opacity .3s'; setTimeout(() => t.remove(), 320); }, ms);
  }

  // ---------- helpers ----------
  const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const isFav = (id) => state.favorites.has(id);
  function toggleFav(id, name) {
    if (state.favorites.has(id)) { state.favorites.delete(id); toast(`Removed "${name}" from favorites`); }
    else { state.favorites.add(id); toast(`Added "${name}" to favorites`); }
    store.set('favorites', [...state.favorites]);
    render();
    if (state.current && state.current.id === id) updateFavStar();
  }

  function fmtCountdown(ms) {
    if (ms <= 0) return '00:00';
    const s = Math.floor(ms / 1000);
    const d = Math.floor(s / 86400);
    const h = String(Math.floor((s % 86400) / 3600)).padStart(2, '0');
    const m = String(Math.floor((s % 3600) / 60)).padStart(2, '0');
    const sec = String(s % 60).padStart(2, '0');
    return d > 0 ? `${d}d ${h}:${m}` : `${h}:${m}:${sec}`;
  }

  function eventSection(ev) {
    if (ev.state === 'live') return ['Live Now', 'live'];
    const H = 3600 * 1000;
    const d = new Date(ev.startMs), now = new Date(ev.now || Date.now());
    if (ev.startMs - now.getTime() <= H && d.toDateString() === now.toDateString()) return ['Starting Soon', 'soon'];
    if (d.toDateString() === now.toDateString()) return ['Later Today', 'today'];
    const tm = new Date(now.getTime() + 24 * H);
    if (d.toDateString() === tm.toDateString()) return ['Tomorrow', 'tomorrow'];
    return ['Upcoming', 'upcoming'];
  }

  // ---------- data ----------
  async function loadChannels() {
    try {
      const r = await fetch('/api/channels');
      const j = await r.json();
      state.channels = j.channels || [];
      $('#count-247').textContent = state.channels.length;
    } catch {
      toast('Could not load channels', 'err');
    }
  }

  async function loadEvents() {
    try {
      const r = await fetch('/api/events');
      const j = await r.json();
      j.events.forEach((e) => (e.now = j.now));
      state.events = j.events || [];
      $('#count-live').textContent = j.sections?.live ?? state.events.filter((e) => e.state === 'live').length;
    } catch {
      toast('Could not load events', 'err');
    }
  }

  // ---------- filtering ----------
  function filteredChannels() {
    const q = state.search.trim().toLowerCase();
    return state.channels.filter((ch) =>
      (!state.favOnly || isFav(ch.id)) &&
      (!state.group || ch.group === state.group) &&
      (!q || ch.name.toLowerCase().includes(q))
    );
  }

  function filteredEvents() {
    const q = state.search.trim().toLowerCase();
    return state.events.filter((ev) =>
      (!state.favOnly || isFav(ev.id)) &&
      (!state.category || ev.category === state.category) &&
      (!state.liveOnly || ev.state === 'live') &&
      (!q || ev.title.toLowerCase().includes(q))
    );
  }

  // ---------- rendering ----------
  function renderChips() {
    const wrap = $('#chips');
    const chipLive = $('#chip-live');
    chipLive.classList.toggle('hidden', state.tab !== 'events');
    if (state.tab === '247') {
      const counts = new Map();
      for (const ch of state.channels) counts.set(ch.group, (counts.get(ch.group) || 0) + 1);
      const items = [['', state.channels.length], ...[...counts.entries()].sort((a, b) => a[0].localeCompare(b[0]))];
      wrap.innerHTML = items.map(([name, count]) =>
        `<button class="chip ${state.group === name ? 'active' : ''}" data-group="${esc(name)}">${esc(name || 'All')} <span class="n">${count}</span></button>`).join('');
      wrap.querySelectorAll('.chip').forEach((c) => c.onclick = () => {
        state.group = c.dataset.group; store.set('group', state.group); render();
      });
    } else {
      const counts = new Map();
      for (const ev of state.events) counts.set(ev.category, (counts.get(ev.category) || 0) + 1);
      const items = [['', state.events.length], ...[...counts.entries()].sort((a, b) => a[0].localeCompare(b[0]))];
      wrap.innerHTML = items.map(([name, count]) =>
        `<button class="chip ${state.category === name ? 'active' : ''}" data-cat="${esc(name)}">${esc(name || 'All')} <span class="n">${count}</span></button>`).join('');
      wrap.querySelectorAll('.chip').forEach((c) => c.onclick = () => {
        state.category = c.dataset.cat; store.set('category', state.category); render();
      });
    }
    $('#chip-favs').classList.toggle('on', state.favOnly);
    chipLive.classList.toggle('on', state.liveOnly);
  }

  function channelRow(ch, i, idx) {
    const playing = state.current?.kind === 'ch' && state.current.id === ch.id;
    return `<div class="row ch ${playing ? 'playing' : ''}" data-id="${esc(ch.id)}" tabindex="0" role="button" aria-label="Play ${esc(ch.name)}">
      <span class="idx">${idx}</span>
      ${ch.logo ? `<img class="thumb" src="${esc(ch.logo)}" loading="lazy" onerror="this.outerHTML='<span class=thumb-ph>TV</span>'">` : '<span class="thumb-ph">TV</span>'}
      <span class="meta">
        <span class="name">${esc(ch.name)}</span>
        <span class="sub">${esc(ch.group)}</span>
      </span>
      <span class="right">
        <button class="star ${isFav(ch.id) ? 'on' : ''}" data-fav="${esc(ch.id)}" data-name="${esc(ch.name)}" title="Favorite">&#9733;</button>
      </span>
    </div>`;
  }

  function eventRow(ev) {
    const playing = state.current?.kind === 'ev' && state.current.id === ev.id;
    const live = ev.state === 'live';
    const badge = live
      ? '<span class="live-badge">LIVE</span>'
      : `<span class="countdown" data-start="${ev.startMs}" data-state="${ev.state}">${ev.state === 'upcoming' ? '▶ ' + fmtCountdown(ev.startMs - Date.now()) : 'ending ' + fmtCountdown((ev.endsAtMs || ev.startMs) - Date.now())}</span>`;
    return `<div class="row ev ${playing ? 'playing' : ''}" data-id="${esc(ev.id)}" tabindex="0" role="button" aria-label="Play ${esc(ev.title)}">
      ${ev.image ? `<img class="thumb" src="${esc(ev.image)}" loading="lazy" onerror="this.outerHTML='<span class=thumb-ph>${esc(ev.category.slice(0, 3).toUpperCase())}</span>'">` : `<span class="thumb-ph">${esc(ev.category.slice(0, 3).toUpperCase())}</span>`}
      <span class="meta">
        <span class="name">${esc(ev.title)}</span>
        <span class="sub">${esc(ev.tournament || ev.category)}</span>
      </span>
      <span class="right">
        <span class="src-count">${ev.sources.length} src</span>
        ${badge}
        <button class="star ${isFav(ev.id) ? 'on' : ''}" data-fav="${esc(ev.id)}" data-name="${esc(ev.title)}" title="Favorite">&#9733;</button>
      </span>
    </div>`;
  }

  function render() {
    const key = JSON.stringify([state.tab, state.group, state.category, state.favOnly, state.liveOnly]);
    const structuralChange = key !== state.lastRenderKey;
    const prevScroll = structuralChange ? 0 : listEl.scrollTop;

    renderChips();
    const rows = [];

    if (state.tab === '247') {
      const items = filteredChannels();
      rows.push(...items.map((ch, i) => channelRow(ch, i, i + 1)));
      showEmpty(items.length === 0,
        state.favOnly ? 'No favorites yet.<br>Tap the ★ on any channel row to pin it here.'
          : state.search ? `No channels match “${esc(state.search)}”.`
          : 'No channels available right now.');
    } else {
      const items = filteredEvents();
      if (state.liveOnly || !structuralChange) {
        rows.push(...items.map((ev) => eventRow(ev)));
      } else {
        const sections = new Map();
        for (const ev of items) {
          const [label] = eventSection(ev);
          if (!sections.has(label)) sections.set(label, []);
          sections.get(label).push(ev);
        }
        for (const [label, evs] of sections) {
          rows.push(`<div class="sec-head">${esc(label)}<span class="n">${evs.length}</span></div>`);
          rows.push(...evs.map(eventRow));
        }
      }
      showEmpty(items.length === 0,
        state.liveOnly ? 'Nothing is live right now — check Starting Soon below.'
          : state.search ? `No events match “${esc(state.search)}”.`
          : 'No events scheduled. Try again in a few minutes.');
    }

    listEl.innerHTML = rows.join('');
    listEl.scrollTop = structuralChange ? 0 : prevScroll;
    state.lastRenderKey = key;
    bindRows();
  }

  function showEmpty(show, html) {
    emptyEl.classList.toggle('hidden', !show);
    if (show) emptyEl.innerHTML = html;
  }

  function bindRows() {
    listEl.querySelectorAll('.row').forEach((row) => {
      row.addEventListener('click', (e) => {
        if (e.target.closest('.star')) return;
        playItem(row.dataset.id);
      });
      row.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); playItem(row.dataset.id); }
      });
    });
    listEl.querySelectorAll('.star').forEach((btn) => {
      btn.addEventListener('click', (e) => { e.stopPropagation(); toggleFav(btn.dataset.fav, btn.dataset.name); });
    });
  }

  // highlight the playing row and scroll it into view
  function highlightPlaying() {
    if (!state.current) return;
    const row = listEl.querySelector(`.row[data-id="${CSS.escape(state.current.id)}"]`);
    if (row) {
      row.classList.add('playing');
      row.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    }
  }

  // ---------- playback ----------
  function hlsUrlFor(item) {
    if (item.kind === 'ch') return `/stream/channel/${encodeURIComponent(item.id.replace(/^tv_/, ''))}`;
    const ev = state.events.find((e) => e.id === item.id);
    if (!ev) return null;
    const src = ev.sources[item.src ?? 0] || ev.sources[0];
    return src?.kind === 'hls' ? `/stream?url=${encodeURIComponent(src.url)}` : null;
  }

  function setControlsTitle() {
    $('#now-title').textContent = state.current ? state.current.title : 'No stream selected';
    updateFavStar();
  }

  function updateFavStar() {
    const star = $('#ctl-fav');
    const on = state.current && isFav(state.current.id);
    star.innerHTML = on ? '&#9733;' : '&#9734;';
    star.classList.toggle('on', !!on);
  }

  function populateQualitySelect() {
    const sel = $('#ctl-quality');
    if (state.current?.kind === 'ev' && state.sources.length > 1) {
      sel.classList.remove('hidden');
      sel.innerHTML = state.sources.map((s, i) =>
        `<option value="${i}" ${i === state.srcIdx ? 'selected' : ''}>${esc(s.label || s.name)}</option>`).join('');
    } else {
      sel.classList.add('hidden');
      sel.innerHTML = '<option>Auto</option>';
    }
  }

  function clearHls() {
    if (state.hls) { try { state.hls.destroy(); } catch { /* */ } state.hls = null; }
    video.removeAttribute('src');
    video.load();
  }

  function nextSourceIndex() {
    return (state.srcIdx + 1) % Math.max(1, state.sources.length);
  }

  function selectSource(idx) {
    state.srcIdx = idx;
    populateQualitySelect();
    if (state.current?.kind === 'ev') {
      state.lastEvent.src = idx;
      store.set('lastEvent', state.lastEvent);
      attachStream(hlsUrlFor({ kind: 'ev', id: state.current.id }));
    }
  }

  function showOverlay(which) {
    ['idle-overlay', 'error-overlay', 'loading-overlay'].forEach((id) => {
      $(`#${id}`).classList.toggle('hidden', id !== which);
      $(`#${id}`).classList.toggle('visible', id === which);
    });
  }

  function scheduleRetry(url) {
    const delays = [1000, 2000, 4000, 8000];
    if (state.retryAttempt >= delays.length) {
      // retries exhausted — if this event has more sources, rotate automatically
      if (state.current?.kind === 'ev' && state.sources.length > 1 && nextSourceIndex() !== state.srcIdx) {
        const next = nextSourceIndex();
        state.retryAttempt = 0;
        toast(`Source failed — switching to source ${next + 1}`, 'err');
        selectSource(next);
        return;
      }
      showError('Stream unavailable', 'All retry attempts failed. Try another source or channel.');
      return;
    }
    const wait = delays[state.retryAttempt];
    state.retryAttempt++;
    showOverlay('loading-overlay');
    toast(`Retrying in ${wait / 1000}s (attempt ${state.retryAttempt})…`, 'err', 1800);
    clearTimeout(state.retryTimer);
    state.retryTimer = setTimeout(() => attachStream(url, null), wait);
  }

  function showError(title, detail) {
    $('#error-title').textContent = title;
    $('#error-detail').textContent = detail || '';
    showOverlay('error-overlay');
  }

  // Shared hls.js tuning (also used by the multiview tiles).
  // These are ordinary (non-LL-HLS) live streams fetched through the proxy, so
  // favour a healthy buffer over minimum latency: sit ~5 segments behind the
  // live edge, never speed up to "catch up", buffer 40s ahead and be patient
  // with slow segments instead of stalling/seeking.
  function hlsConfig(overrides = {}) {
    return {
      enableWorker: true,
      lowLatencyMode: false,
      backBufferLength: 60,
      liveSyncDurationCount: 5,
      liveMaxLatencyDurationCount: 20,
      maxLiveSyncPlaybackRate: 1,
      maxBufferLength: 40,
      maxMaxBufferLength: 90,
      maxBufferHole: 0.5,
      nudgeMaxRetry: 10,
      startFragPrefetch: true,
      manifestLoadingTimeOut: 12000, manifestLoadingMaxRetry: 2,
      levelLoadingTimeOut: 15000, levelLoadingMaxRetry: 4,
      fragLoadingTimeOut: 30000, fragLoadingMaxRetry: 6, fragLoadingRetryDelay: 500,
      ...overrides,
    };
  }

  function attachStream(url, label) {
    clearTimeout(state.retryTimer);
    if (!url) {
      showError('No playable source', 'This event has no direct HLS stream yet. Try again closer to start time.');
      return;
    }
    clearHls();
    showOverlay('loading-overlay');
    if (window.Hls && Hls.isSupported()) {
      const hls = new Hls(hlsConfig());
      state.hls = hls;
      hls.loadSource(url);
      hls.attachMedia(video);
      hls.on(Hls.Events.MANIFEST_PARSED, () => {
        state.retryAttempt = 0;
        showOverlay(null);
        video.play().catch(() => {});
      });
      hls.on(Hls.Events.ERROR, (_, data) => {
        if (!data.fatal) return;
        if (data.type === Hls.ErrorTypes.MEDIA_ERROR) { hls.recoverMediaError(); return; }
        if (data.type === Hls.ErrorTypes.NETWORK_ERROR && state.retryAttempt < 4) scheduleRetry(url);
        else if (data.type === Hls.ErrorTypes.NETWORK_ERROR) scheduleRetry(url); // rotates sources when retries exhausted
        else showError('Playback error', data.details || 'Stream could not be loaded');
      });
    } else if (video.canPlayType('application/vnd.apple.mpegurl')) {
      video.src = url;
      video.addEventListener('loadedmetadata', () => { showOverlay(null); video.play().catch(() => {}); }, { once: true });
      video.addEventListener('error', () => scheduleRetry(url), { once: true });
    } else {
      showError('Unsupported browser', 'HLS is not supported in this browser.');
    }
    setControlsTitle();
  }

  function playItem(id) {
    if (id.startsWith('tv_')) {
      const ch = state.channels.find((c) => c.id === id);
      if (!ch) return;
      state.current = { kind: 'ch', id: ch.id, title: ch.name };
      state.sources = [{ label: 'Auto', url: hlsUrlFor({ kind: 'ch', id: ch.id }), kind: 'hls' }];
      state.srcIdx = 0;
      state.lastChannel = ch.id;
      store.set('lastChannel', ch.id);
      attachStream(state.sources[0].url, ch.name);
    } else {
      const ev = state.events.find((e) => e.id === id);
      if (!ev) return;
      state.current = { kind: 'ev', id: ev.id, title: ev.title, src: 0 };
      state.sources = ev.sources;
      state.srcIdx = 0;
      state.lastEvent = { id: ev.id, src: 0 };
      store.set('lastEvent', state.lastEvent);
      attachStream(hlsUrlFor({ kind: 'ev', id: ev.id }), ev.title);
    }
    showOverlay(null);
    populateQualitySelect();
    render();      // re-render to highlight row (keeps scroll)
    highlightPlaying();
  }

  function stopPlayback() {
    clearHls();
    state.current = null;
    showOverlay('idle-overlay');
    setControlsTitle();
    render();
  }

  function step(dir) {
    const items = state.tab === '247' ? filteredChannels() : filteredEvents();
    if (!items.length) return;
    let idx = items.findIndex((x) => state.current && x.id === state.current.id);
    idx = idx === -1 ? 0 : (idx + dir + items.length) % items.length;
    playItem(items[idx].id);
  }

  function resumeLast() {
    if (state.lastEvent && state.events.some((e) => e.id === state.lastEvent.id && e.state === 'live')) {
      playItem(state.lastEvent.id); state.srcIdx = state.lastEvent.src || 0;
      return;
    }
    if (state.lastChannel) playItem(state.lastChannel);
    else if (state.lastEvent) playItem(state.lastEvent.id);
  }

  // ---------- idle overlay / resume ----------
  function refreshIdleOverlay() {
    const idle = $('#idle-overlay');
    if (!idle.classList.contains('visible')) return;
    const hasLast = !!(state.lastChannel || state.lastEvent);
    $('#btn-resume').classList.toggle('hidden', !hasLast);
    if (hasLast) {
      const ch = state.channels.find((c) => c.id === state.lastChannel);
      const ev = state.events.find((e) => e.id === state.lastEvent?.id);
      const label = ch?.name || ev?.title || 'last channel';
      $('#idle-title').textContent = 'Nothing playing';
      $('#idle-sub').textContent = `Pick something from the browser, or resume ${label}`;
    }
  }

  // ---------- controls wiring ----------
  function bindControls() {
    const updatePlayIcon = () => {
      $('#ic-play').innerHTML = video.paused
        ? '<path fill="currentColor" d="M8 5v14l11-7L8 5z"/>'
        : '<path fill="currentColor" d="M6 19h4V5H6v14zm8-14v14h4V5h-4z"/>';
    };
    video.addEventListener('play', updatePlayIcon);
    video.addEventListener('pause', updatePlayIcon);

    $('#ctl-play').onclick = () => (state.current ? (video.paused ? video.play() : video.pause()) : resumeLast());
    $('#ctl-stop').onclick = stopPlayback;
    $('#ctl-prev').onclick = () => step(-1);
    $('#ctl-next').onclick = () => step(1);

    const vol = $('#volume');
    vol.value = store.get('volume', 80);
    video.volume = vol.value / 100;
    vol.oninput = () => { video.volume = vol.value / 100; store.set('volume', +vol.value); };
    $('#ctl-mute').onclick = () => { video.muted = !video.muted; $('#ctl-mute').style.color = video.muted ? '#f87171' : ''; };

    $('#ctl-fs').onclick = () => {
      if (document.fullscreenElement) document.exitFullscreen();
      else $('#player-shell').requestFullscreen().catch(() => {});
    };
    $('#ctl-pip').onclick = async () => {
      try {
        if (document.pictureInPictureElement) await document.exitPictureInPicture();
        else await video.requestPictureInPicture();
      } catch { toast('Picture-in-picture unavailable', 'err'); }
    };

    $('#ctl-quality').onchange = (e) => selectSource(+e.target.value);

    $('#ctl-fav').onclick = () => { if (state.current) toggleFav(state.current.id, state.current.title); };

    // click = pause toggle, double-click = fullscreen (timer-disambiguated)
    let clickTimer = null;
    video.addEventListener('click', () => {
      clearTimeout(clickTimer);
      clickTimer = setTimeout(() => {
        if (state.current) video.paused ? video.play() : video.pause();
      }, 220);
    });
    video.addEventListener('dblclick', () => { clearTimeout(clickTimer); $('#ctl-fs').click(); });

    $('#btn-resume').onclick = resumeLast;
    $('#btn-retry').onclick = () => { state.retryAttempt = 0; if (state.current) attachStream(hlsUrlFor(state.current.kind === 'ch' ? { kind: 'ch', id: state.current.id } : { kind: 'ev', id: state.current.id })); };
    $('#btn-next-source').onclick = () => {
      if (state.current?.kind === 'ev' && state.sources.length > 1) {
        state.retryAttempt = 0;
        const next = (state.srcIdx + 1) % state.sources.length;
        selectSource(next);
      } else toast('No alternative source for this stream', 'err');
    };

    // Controls auto-fade — the bar is always overlaid on the video and
    // fades out after 3s without mouse movement or touch over the player.
    const shell = $('#player-shell');
    let fadeTimer = null;
    const controlsActive = () => !video.paused || !!document.fullscreenElement;
    const wakeControls = () => {
      shell.classList.remove('controls-hidden');
      clearTimeout(fadeTimer);
      if (controlsActive()) {
        fadeTimer = setTimeout(() => shell.classList.add('controls-hidden'), 3000);
      }
    };
    ['mousemove', 'mouseenter', 'touchstart'].forEach((evName) =>
      shell.addEventListener(evName, wakeControls, { passive: true }));
    // Mouse left the player: the 3s countdown runs regardless.
    shell.addEventListener('mouseleave', () => {
      clearTimeout(fadeTimer);
      if (controlsActive()) fadeTimer = setTimeout(() => shell.classList.add('controls-hidden'), 3000);
    });
    // Keyboard users: any keypress outside inputs brings controls back.
    document.addEventListener('keydown', (e) => {
      if (e.target.matches('input, select, textarea')) return;
      wakeControls();
    });
    video.addEventListener('play', wakeControls);
    video.addEventListener('pause', wakeControls);
    document.addEventListener('fullscreenchange', wakeControls);
  }

  // ---------- top bar wiring ----------
  function bindTop() {
    $$('.tab').forEach((t) => t.onclick = () => {
      state.tab = t.dataset.tab;
      store.set('tab', state.tab);
      state.liveOnly = false;
      $$('.tab').forEach((x) => x.classList.toggle('active', x === t));
      render();
    });
    $$('.tab').forEach((t) => t.classList.toggle('active', t.dataset.tab === state.tab));

    $('#chip-favs').onclick = () => { state.favOnly = !state.favOnly; store.set('favOnly', state.favOnly); render(); };
    $('#chip-live').onclick = () => { state.liveOnly = !state.liveOnly; render(); };

    const search = $('#search');
    search.value = state.search;
    search.addEventListener('input', () => { state.search = search.value; render(); });
    search.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter') return;
      const items = state.tab === '247' ? filteredChannels() : filteredEvents();
      if (items.length) { playItem(items[0].id); search.blur(); toast(`Playing ${items[0].title || items[0].name}`); }
      else toast('No match', 'err');
    });

    $('#btn-collapse').onclick = () => {
      document.body.classList.toggle('collapsed');
      toast(document.body.classList.contains('collapsed') ? 'Browser collapsed — bigger video' : 'Browser restored');
    };
    $('#btn-playlists').onclick = openPlaylists;
    $('#dlg-close').onclick = closePlaylists;
    $('#dialog-backdrop').addEventListener('click', (e) => { if (e.target.id === 'dialog-backdrop') closePlaylists(); });
    $('#btn-wall').onclick = () => window.Wall?.open();
    document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closePlaylists(); });
  }

  // ---------- playlists dialog ----------
  function openPlaylists() {
    const origin = location.origin;
    const setUrl = (id, path) => { $(`#${id}`).textContent = origin + path; };
    const groupQ = state.group ? `?group=${encodeURIComponent(state.group)}` : '';
    const catQ = state.category ? `?category=${encodeURIComponent(state.category)}` : '';
    setUrl('url-all', `/playlist/all.m3u8`);
    setUrl('url-247', `/playlist/247.m3u8${groupQ}`);
    setUrl('url-events', `/playlist/events.m3u8${catQ}`);
    setUrl('url-epg', `/epg.xml`);

    fetch('/api/groups').then((r) => r.json()).then((groups) => {
      const sel = $('#plf-group');
      const cur = sel.value;
      sel.innerHTML = '<option value="">All groups</option>' + groups.map((g) => `<option value="${esc(g.name)}">${esc(g.name)} (${g.count})</option>`).join('');
      if (cur) sel.value = cur;
    }).catch(() => {});
    fetch('/api/categories').then((r) => r.json()).then((cats) => {
      const sel = $('#plf-category');
      const cur = sel.value;
      sel.innerHTML = '<option value="">All categories</option>' + cats.map((c) => `<option value="${esc(c.name)}">${esc(c.name)} (${c.count})</option>`).join('');
      if (cur) sel.value = cur;
    }).catch(() => {});

    $('#plf-group').onchange = () => { state.group = $('#plf-group').value; store.set('group', state.group); setUrl('url-247', `/playlist/247.m3u8${state.group ? '?group=' + encodeURIComponent(state.group) : ''}`); render(); };
    $('#plf-category').onchange = () => { state.category = $('#plf-category').value; store.set('category', state.category); setUrl('url-events', `/playlist/events.m3u8${state.category ? '?category=' + encodeURIComponent(state.category) : ''}`); render(); };

    $$('.copy').forEach((b) => b.onclick = () => {
      navigator.clipboard.writeText($(`#${b.dataset.target}`).textContent)
        .then(() => toast('URL copied'))
        .catch(() => toast('Copy failed', 'err'));
    });
    $$('.qr').forEach((b) => b.onclick = () => {
      const url = $(`#${b.dataset.target}`).textContent;
      $('#qr-img').src = `/api/qr?text=${encodeURIComponent(url)}`;
      $('#qr-caption').textContent = url;
      $('#qr-box').classList.remove('hidden');
      $('#qr-box').scrollIntoView({ block: 'nearest' });
    });

    $('#dialog-backdrop').classList.remove('hidden');
  }
  function closePlaylists() { $('#dialog-backdrop').classList.add('hidden'); $('#qr-box').classList.add('hidden'); }

  // ---------- countdown ticker ----------
  setInterval(() => {
    const now = Date.now();
    listEl.querySelectorAll('.countdown').forEach((el) => {
      const start = +el.dataset.start;
      const st = el.dataset.state;
      const diff = st === 'upcoming' ? start - now : (start + 2 * 3600 * 1000) - now; // endsAt approx
      el.textContent = (st === 'upcoming' ? '▶ ' : 'ending ') + fmtCountdown(diff);
    });
    // live section membership may have changed (e.g. event went live)
    if (state.tab === 'events' && state.events.length) {
      const changed = state.events.some((e) => e.state === 'upcoming' && e.startMs - now <= 60 * 1000 && e.startMs - now > -2000);
      if (changed) { loadEvents().then(render); }
    }
  }, 1000);

  // ---------- background refresh (keeps scroll + filters) ----------
  setInterval(async () => {
    await loadEvents();
    render();               // render() preserves scrollTop when filters unchanged
    highlightPlaying();
    refreshIdleOverlay();
  }, 30000);

  // ---------- shared API for multiview ----------
  window.Viewer = {
    get channels() { return state.channels; },
    get events() { return state.events; },
    hlsUrlFor,
    hlsConfig,
    toast,
  };

  // ---------- boot ----------
  (async function boot() {
    bindControls();
    bindTop();
    await Promise.all([loadChannels(), loadEvents()]);
    render();
    refreshIdleOverlay();
    showOverlay('idle-overlay');

    // shared URL -> multiview wall
    const q = new URLSearchParams(location.search);
    if (q.get('wall') || q.get('t')) window.Wall?.openFromQuery(q);

    if (location.pathname === '/multiview' && !q.get('wall')) {
      // /multiview shortcut: open wall with saved preset or default 2 tiles
      window.Wall?.open({ count: 2 });
    }
  })();
})();
