/* Multiview wall — 2/4/6 tiles, grid & featured layouts, presets,
   drag-and-drop swap, shareable URLs, per-tile audio. */
(() => {
  'use strict';

  const $ = (s) => document.querySelector(s);
  const $$ = (s) => [...document.querySelectorAll(s)];

  const store = {
    get(k, d) { try { const v = localStorage.getItem('ll.' + k); return v == null ? d : JSON.parse(v); } catch { return d; } },
    set(k, v) { try { localStorage.setItem('ll.' + k, JSON.stringify(v)); } catch { /* */ } },
  };

  const wall = $('#wall');
  const grid = $('#wall-grid');

  const state = {
    open: false,
    count: 4,
    layout: 'grid',
    tiles: [null, null, null, null],   // item descriptors {kind:'ch'|'ev', id, title, logo} | null
    hls: [],                            // hls.js instance per tile
    presets: store.get('mvPresets', {}),
  };

  // ---------- tiles ----------
  function tileCount(n) {
    state.count = n;
    while (state.tiles.length < n) state.tiles.push(null);
    state.tiles.length = Math.max(n, state.tiles.filter(Boolean).length);
    render();
  }

  function setLayout(l) { state.layout = l; render(); }

  function findItem(id) {
    const V = window.Viewer;
    if (id.startsWith('tv:')) {
      const ch = V.channels.find((c) => c.id === 'tv_' + id.slice(3));
      return ch ? { kind: 'ch', id: ch.id, title: ch.name, logo: ch.logo, slug: ch.slug } : null;
    }
    if (id.startsWith('ev:')) {
      const ev = V.events.find((e) => e.id === id.slice(3));
      return ev ? { kind: 'ev', id: ev.id, title: ev.title, logo: ev.image } : null;
    }
    return null;
  }

  function attachTile(i) {
    const item = state.tiles[i];
    const el = grid.querySelector(`.tile[data-i="${i}"]`);
    if (!el) return;
    const vid = el.querySelector('video');
    // destroy old instance
    if (state.hls[i]) { try { state.hls[i].destroy(); } catch { /* */ } state.hls[i] = null; }
    if (!item) { vid.removeAttribute('src'); return; }
    const url = window.Viewer.hlsUrlFor({ kind: item.kind === 'ch' ? 'ch' : 'ev', id: item.id });
    if (!url) { el.querySelector('.tile-name').textContent = item.title + ' — no HLS source'; return; }
    vid.muted = !el.dataset.audioOn;
    if (window.Hls && Hls.isSupported()) {
      // lighter buffers than the main player: up to 6 streams play at once
      const hls = new Hls(window.Viewer.hlsConfig({ maxBufferLength: 20, maxMaxBufferLength: 40, backBufferLength: 20 }));
      state.hls[i] = hls;
      hls.loadSource(url);
      hls.attachMedia(vid);
      hls.on(Hls.Events.MANIFEST_PARSED, () => vid.play().catch(() => {}));
      hls.on(Hls.Events.ERROR, (_, d) => {
        if (d.fatal && d.type === Hls.ErrorTypes.MEDIA_ERROR) hls.recoverMediaError();
        else if (d.fatal) el.querySelector('.tile-name').textContent = item.title + ' — retrying…';
      });
    } else if (vid.canPlayType('application/vnd.apple.mpegurl')) {
      vid.src = url; vid.play().catch(() => {});
    }
    el.dataset.audioOn = el.dataset.audioOn || '0';
    vid.muted = el.dataset.audioOn !== '1';
  }

  function render() {
    grid.className = `wall-grid layout-${state.layout} grid-${state.count}`;
    // draw exactly `count` tiles; tiles beyond it stay in state (so raising the
    // count again restores them) but are not rendered or played
    const n = state.count;
    let html = '';
    for (let i = 0; i < n; i++) {
      const item = state.tiles[i];
      const big = state.layout === 'featured' && i === 0;
      html += item
        ? `<div class="tile ${big ? 'big' : ''}" data-i="${i}" draggable="true">
             <video playsinline muted></video>
             <div class="tile-bar">
               <span class="drag-handle" title="Drag to swap">⋮⋮</span>
               <span class="tile-name" title="${item.title}">${item.title}</span>
               <button class="tile-btn audio" data-audio="${i}" title="Toggle audio">${el2audio(i)}</button>
               <button class="tile-btn zoom" data-zoom="${i}" title="Toggle zoom">&#8689;</button>
               <button class="tile-btn close" data-clear="${i}" title="Clear tile">&#10005;</button>
             </div>
           </div>`
        : `<div class="tile empty-tile" data-i="${i}" data-empty="${i}" draggable="true">
             <div style="font-size:22px">+</div><div>Add channel / event</div>
           </div>`;
    }
    grid.innerHTML = html;
    bindTiles();
    for (let i = 0; i < n; i++) if (state.tiles[i]) attachTile(i);
  }

  function el2audio(i) {
    return state.tiles[i] && grid.querySelector(`.tile[data-i="${i}"]`)?.dataset.audioOn === '1' ? '🔊' : '🔇';
  }

  function bindTiles() {
    // audio (multiple tiles may play sound at once)
    grid.querySelectorAll('.audio').forEach((b) => b.onclick = () => {
      const i = +b.dataset.audio;
      const tile = grid.querySelector(`.tile[data-i="${i}"]`);
      const on = tile.dataset.audioOn !== '1';
      tile.dataset.audioOn = on ? '1' : '0';
      const vid = tile.querySelector('video');
      if (vid) vid.muted = !on;
      b.textContent = on ? '🔊' : '🔇';
      b.classList.toggle('audio-on', on);
    });
    // clear
    grid.querySelectorAll('.close').forEach((b) => b.onclick = () => { state.tiles[+b.dataset.clear] = null; render(); });
    // zoom
    grid.querySelectorAll('.zoom').forEach((b) => b.onclick = () => {
      grid.querySelector(`.tile[data-i="${b.dataset.zoom}"]`)?.classList.toggle('zoomed');
    });
    // empty tile -> picker
    grid.querySelectorAll('.empty-tile').forEach((t) => t.onclick = () => openPicker(+t.dataset.empty));
    // drag & drop swap
    let dragIdx = null;
    grid.querySelectorAll('.tile').forEach((t) => {
      t.addEventListener('dragstart', () => { dragIdx = +t.dataset.i; t.classList.add('dragging'); });
      t.addEventListener('dragend', () => t.classList.remove('dragging'));
      t.addEventListener('dragover', (e) => { e.preventDefault(); if (+t.dataset.i !== dragIdx) t.classList.add('drag-over'); });
      t.addEventListener('dragleave', () => t.classList.remove('drag-over'));
      t.addEventListener('drop', (e) => {
        e.preventDefault();
        t.classList.remove('drag-over');
        const to = +t.dataset.i;
        if (dragIdx == null || dragIdx === to) return;
        [state.tiles[dragIdx], state.tiles[to]] = [state.tiles[to], state.tiles[dragIdx]];
        render();
        dragIdx = null;
      });
    });
  }

  // ---------- picker ----------
  function openPicker(slot) {
    const V = window.Viewer;
    const backdrop = document.createElement('div');
    backdrop.style.cssText = 'position:fixed;inset:0;z-index:90;background:#050a14dd;display:flex;align-items:center;justify-content:center;';
    const box = document.createElement('div');
    box.style.cssText = 'background:var(--surface);border:1px solid var(--line);border-radius:14px;width:min(480px,92vw);max-height:70vh;display:flex;flex-direction:column;overflow:hidden;';
    box.innerHTML = `
      <div style="padding:14px 16px;border-bottom:1px solid var(--line);display:flex;gap:10px;align-items:center;">
        <b style="font-size:14px">Tile ${slot + 1}</b>
        <input id="pk-search" placeholder="Search…" style="flex:1;background:var(--surface-2);border:1px solid var(--line);color:var(--text);border-radius:8px;padding:7px 10px;font-size:13px;outline:none">
        <button id="pk-close" class="ghost-btn">Close</button>
      </div>
      <div id="pk-list" style="overflow-y:auto;padding:6px 0;"></div>`;
    backdrop.appendChild(box);
    document.body.appendChild(backdrop);

    const list = box.querySelector('#pk-list');
    const renderList = (q = '') => {
      q = q.toLowerCase();
      const chs = V.channels.filter((c) => !q || c.name.toLowerCase().includes(q)).slice(0, 60);
      const evs = V.events.filter((e) => e.state === 'live' && (!q || e.title.toLowerCase().includes(q))).slice(0, 30);
      list.innerHTML =
        (evs.length ? '<div class="sec-head" style="background:var(--surface)">Live events</div>' + evs.map((e) => `<div class="row" data-pick="ev:${e.id}"><span class="thumb-ph">EV</span><span class="meta"><span class="name">${e.title}</span><span class="sub">${e.category}</span></span></div>`).join('') : '') +
        '<div class="sec-head" style="background:var(--surface)">24/7 channels</div>' +
        chs.map((c) => `<div class="row" data-pick="tv:${c.slug}"><span class="idx">TV</span><span class="meta"><span class="name">${c.name}</span><span class="sub">${c.group}</span></span></div>`).join('');
      list.querySelectorAll('.row').forEach((r) => r.onclick = () => {
        const item = findItem(r.dataset.pick);
        if (item) { state.tiles[slot] = item; render(); backdrop.remove(); }
      });
    };
    renderList();
    box.querySelector('#pk-search').oninput = (e) => renderList(e.target.value);
    box.querySelector('#pk-close').onclick = () => backdrop.remove();
    backdrop.onclick = (e) => { if (e.target === backdrop) backdrop.remove(); };
  }

  // ---------- presets ----------
  function refreshPresetSelect() {
    const sel = $('#wall-preset');
    sel.innerHTML = '<option value="">Presets…</option>' +
      Object.keys(state.presets).map((n) => `<option value="${n}">${n}</option>`).join('');
  }

  function savePreset() {
    const name = prompt('Preset name:', `My wall ${Object.keys(state.presets).length + 1}`);
    if (!name) return;
    state.presets[name] = { count: state.count, layout: state.layout, tiles: state.tiles };
    store.set('mvPresets', state.presets);
    refreshPresetSelect();
    $('#wall-preset').value = name;
    window.Viewer?.toast(`Preset "${name}" saved`);
  }

  function loadPreset(name) {
    const p = state.presets[name];
    if (!p) return;
    state.count = p.count; state.layout = p.layout; state.tiles = [...p.tiles];
    while (state.tiles.length < state.count) state.tiles.push(null);
    syncSegButtons();
    render();
    refreshPresetSelect();
    $('#wall-preset').value = name;
  }

  // ---------- shareable URL ----------
  function tileQuery() {
    return state.tiles.slice(0, state.count).map((t) =>
      t ? (t.kind === 'ch' ? 'tv:' + t.id.replace(/^tv_/, '') : 'ev:' + t.id) : '-').join(',');
  }

  function shareUrl() {
    const u = new URL(location.origin + '/');
    u.searchParams.set('wall', state.count);
    u.searchParams.set('layout', state.layout);
    u.searchParams.set('t', tileQuery());
    navigator.clipboard.writeText(u.toString())
      .then(() => window.Viewer?.toast('Wall URL copied — tiles restore for anyone who opens it'))
      .catch(() => prompt('Wall URL:', u.toString()));
  }

  function openFromQuery(q) {
    const n = +q.get('wall') || 4;
    const layout = q.get('layout') === 'featured' ? 'featured' : 'grid';
    const tiles = (q.get('t') || '').split(',').map((id) => (id && id !== '-' ? findItem(id) : null));
    state.count = n; state.layout = layout;
    state.tiles = tiles;
    while (state.tiles.length < n) state.tiles.push(null);
    syncSegButtons();
    open();
  }

  // ---------- chrome ----------
  function syncSegButtons() {
    $$('#wall-count button').forEach((b) => b.classList.toggle('active', +b.dataset.n === state.count));
    $$('#wall-layout button').forEach((b) => b.classList.toggle('active', b.dataset.layout === state.layout));
  }

  function open(opts = {}) {
    if (opts.count) { state.count = opts.count; while (state.tiles.length < state.count) state.tiles.push(null); }
    syncSegButtons();
    refreshPresetSelect();
    state.open = true;
    wall.classList.remove('hidden');
    document.body.classList.add('wall-open');
    render();
  }

  function close() {
    state.hls.forEach((h) => { try { h?.destroy(); } catch { /* */ } });
    state.hls = [];
    state.open = false;
    wall.classList.add('hidden');
    document.body.classList.remove('wall-open');
  }

  function bindChrome() {
    $('#wall-close').onclick = close;
    $('#wall-count').onclick = (e) => { const b = e.target.closest('button'); if (b) { tileCount(+b.dataset.n); syncSegButtons(); } };
    $('#wall-layout').onclick = (e) => { const b = e.target.closest('button'); if (b) { setLayout(b.dataset.layout); syncSegButtons(); } };
    $('#wall-save').onclick = savePreset;
    $('#wall-del').onclick = () => {
      const name = $('#wall-preset').value;
      if (name && state.presets[name]) { delete state.presets[name]; store.set('mvPresets', state.presets); refreshPresetSelect(); window.Viewer?.toast(`Preset "${name}" deleted`); }
      else window.Viewer?.toast('Select a preset to delete', 'err');
    };
    $('#wall-preset').onchange = (e) => loadPreset(e.target.value);
    $('#wall-share').onclick = shareUrl;
  }

  window.Wall = { open, close, openFromQuery };
  bindChrome();
})();
