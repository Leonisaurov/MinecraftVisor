// MinecraftVisor · aplicación web
import { Renderer } from './renderer.js';
import { loadTextureAssets, atlasMeta } from './textures.js';

const $ = (id) => document.getElementById(id);
const glCanvas = $('gl');
const overlay = $('overlay');
const overlayCtx = overlay.getContext('2d');

const state = {
  status: null,
  dim: 0,
  cam: { x: 0, y: 80, z: 0, yaw: 0, pitch: -0.3 },
  speed: 12,
  radius: 6,
  maxChunks: 220,
  keys: new Set(),
  chunks: new Map(), // key -> {cx,cz,dim,empty?}
  pending: new Set(),
  inflight: 0,
  gen: 0,
  entities: [],
  showEntities: true,
  fog: true,
  running: false,
  lastT: 0,
  fps: 60,
  resScale: 1,
  frames: 0,
  fpsT: 0,
  worker: null,
  workers: [],
  workerIdx: 0,
  sens: 1,
  invertY: false,
  sprint: false,
  hudAcc: 0,
  scanT: 0,
  lastCx: null,
  lastCz: null,
  renderer: null,
  atlasImage: null,
  pointerLocked: false,
};

// ---------------------------------------------------------------- utilidades
function toast(message) {
  const el = $('toast');
  el.textContent = message;
  el.classList.remove('hidden');
  clearTimeout(toast._t);
  toast._t = setTimeout(() => el.classList.add('hidden'), 3800);
}

function loading(on, text = 'Cargando…') {
  $('loading-text').textContent = text;
  $('loading').classList.toggle('hidden', !on);
}

function showStartError(message) {
  $('start-error').textContent = message || '';
}

function chunkKey(dim, cx, cz) { return dim + ':' + cx + ',' + cz; }

function dimensionName(dim) {
  const found = (state.status?.dimensions || []).find((d) => d.id === dim);
  return found ? found.name : 'Overworld';
}

// ---------------------------------------------------------------- inicio
async function boot() {
  $('server-addr').textContent = location.host;
  bindStartUI();
  try {
    await initRenderer();
  } catch (err) {
    showStartError('No se pudo inicializar WebGL: ' + err.message);
  }
  const status = await fetch('/api/status').then((r) => r.json());
  if (status.mode) {
    await startViewer(status);
  }
}

async function initRenderer() {
  if (state.renderer) return;
  await loadTextureAssets('assets/');
  state.atlasImage = await new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('no se pudo cargar el atlas'));
    img.src = 'assets/atlas.png';
  });
  state.renderer = new Renderer(glCanvas, null);
  state.renderer.setAtlas(state.atlasImage, atlasMeta());
}

function bindStartUI() {
  document.querySelectorAll('.tab').forEach((tab) => {
    tab.addEventListener('click', () => {
      document.querySelectorAll('.tab').forEach((t) => t.classList.toggle('active', t === tab));
      $('tab-world').classList.toggle('hidden', tab.dataset.tab !== 'world');
      $('tab-seed').classList.toggle('hidden', tab.dataset.tab !== 'seed');
    });
  });

  $('btn-open-world').addEventListener('click', () => openWorld($('world-path').value.trim()));
  $('world-path').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') openWorld($('world-path').value.trim());
  });
  $('btn-open-seed').addEventListener('click', () => openSeed($('seed-input').value.trim()));
  $('seed-input').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') openSeed($('seed-input').value.trim());
  });
  $('btn-browse').addEventListener('click', () => {
    const el = $('browse');
    el.classList.toggle('hidden');
    if (!el.classList.contains('hidden')) browsePath($('world-path').value.trim() || '~');
  });
  $('browse-up').addEventListener('click', () => {
    if (browseState.parent) browsePath(browseState.parent);
  });
}

async function openWorld(path) {
  if (!path) { showStartError('Indica la carpeta del mundo o un .mcworld'); return; }
  showStartError('');
  loading(true, 'Abriendo mundo…');
  try {
    const res = await fetch('/api/open', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ world: path }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || res.statusText);
    await startViewer(data);
  } catch (err) {
    showStartError(err.message);
  } finally {
    loading(false);
  }
}

async function openSeed(seed) {
  if (!seed) { showStartError('Escribe una semilla'); return; }
  showStartError('');
  loading(true, 'Generando vista previa…');
  try {
    const res = await fetch('/api/open', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ seed }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || res.statusText);
    await startViewer(data);
  } catch (err) {
    showStartError(err.message);
  } finally {
    loading(false);
  }
}

// ---------------------------------------------------------------- explorador
const browseState = { path: null, parent: null };

async function browsePath(path, retried = false) {
  try {
    const data = await fetch('/api/browse?path=' + encodeURIComponent(path)).then((r) => r.json());
    if (data.error) throw new Error(data.error);
    browseState.path = data.path;
    browseState.parent = data.parent;
    $('browse-path').textContent = data.path;
    const list = $('browse-list');
    list.innerHTML = '';
    for (const entry of data.entries) {
      const li = document.createElement('li');
      const isWorld = entry.type === 'world' || entry.type === 'mcworld';
      li.className = entry.type === 'dir' ? '' : isWorld ? 'world' : 'file';
      const icon = entry.type === 'dir' ? '📁' : isWorld ? '🌍' : '📄';
      li.innerHTML = `<span class="icon">${icon}</span><span>${escapeHtml(entry.name)}</span>`;
      li.title = entry.path;
      li.addEventListener('click', () => {
        if (entry.type === 'dir') browsePath(entry.path);
        else if (isWorld) {
          $('world-path').value = entry.path;
          $('browse').classList.add('hidden');
          openWorld(entry.path);
        }
      });
      list.appendChild(li);
    }
  } catch (err) {
    if (!retried && path && path !== '~') {
      const parent = path.replace(/\/[^/]+\/?$/, '') || '~';
      return browsePath(parent, true);
    }
    toast(err.message);
  }
}

function escapeHtml(text) {
  return String(text).replace(/[&<>"']/g, (c) => (
    { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

// ---------------------------------------------------------------- visor
async function startViewer(status) {
  if (!state.renderer) {
    showStartError('WebGL no disponible en este navegador: no se puede mostrar el mundo');
    return;
  }
  state.status = status;
  $('start').classList.add('hidden');
  $('hud').classList.remove('hidden');
  $('world-name').textContent = status.world || 'Mundo';
  document.title = (status.world || 'Mundo') + ' · MinecraftVisor';

  const dims = status.dimensions && status.dimensions.length
    ? status.dimensions : [{ id: 0, name: 'Overworld' }];
  state.dim = dims.some((d) => d.id === 0) ? 0 : dims[0].id;
  const select = $('dim-select');
  select.innerHTML = '';
  for (const d of dims) {
    const opt = document.createElement('option');
    opt.value = String(d.id);
    opt.textContent = d.name;
    select.appendChild(opt);
  }
  select.value = String(state.dim);
  select.onchange = () => switchDimension(Number(select.value));

  state.status = status;
  resetCamera();

  resetChunks();
  ensureWorker();
  await loadEntities();

  if (!state.running) {
    state.running = true;
    state.lastT = 0;
    requestAnimationFrame(loop);
  }
  resizeOverlay();
}

function switchDimension(dim) {
  if (dim === state.dim) return;
  state.dim = dim;
  resetChunks();
  loadEntities();
}

function resetChunks() {
  state.gen++;
  state.chunks.clear();
  state.pending.clear();
  state.inflight = 0;
  if (state.renderer) state.renderer.clear();
  for (const worker of state.workers) worker.postMessage({ type: 'clear', gen: state.gen });
  state.lastCx = null;
  state.lastCz = null;
}

function workerCount() {
  const hc = navigator.hardwareConcurrency || 4;
  return Math.max(1, Math.min(3, hc - 1));
}

function onWorkerMessage(msg) {
  if (msg.key && msg.gen !== undefined && msg.gen !== state.gen) return;
  if (msg.type === 'mesh') {
    if (!state.renderer) return;
    const meshData = (m) => (m && m.quads
      ? {
        vertices: new Uint32Array(m.vertices),
        quads: m.quads,
        indexType: m.it ? 'u32' : 'u16',
      }
      : null);
    state.renderer.setChunk(msg.key, msg.cx, msg.cz,
      meshData(msg.solid), meshData(msg.liquid), msg.minY, msg.maxY, msg.sec);
    state.chunks.set(msg.key, { cx: msg.cx, cz: msg.cz, dim: msg.dim });
    state.pending.delete(msg.key);
    state.inflight--;
    state.scanT = 0; // rellena el pipeline cuanto antes
  } else if (msg.type === 'empty') {
    state.chunks.set(msg.key, { cx: msg.cx, cz: msg.cz, dim: msg.dim, empty: true });
    state.pending.delete(msg.key);
    state.inflight--;
  } else if (msg.type === 'error') {
    if (msg.key) {
      state.pending.delete(msg.key);
      state.chunks.delete(msg.key);
      state.inflight--;
    }
    toast('Error del mesher: ' + msg.message);
  }
}

function ensureWorker() {
  if (state.workers.length) return;
  const count = workerCount();
  for (let i = 0; i < count; i++) {
    const worker = new Worker('mesher.js', { type: 'module' });
    worker.onmessage = (event) => onWorkerMessage(event.data);
    worker.onerror = (err) => toast('Error del worker: ' + (err.message || err));
    state.workers.push(worker);
  }
}

function nextWorker(cx, cz) {
  const workers = state.workers;
  if (workers.length === 1) return workers[0];
  // mismos tiles 4x4 al mismo worker: conserva el culling entre chunks vecinos
  const tile = (cx >> 2) + (cz >> 2);
  return workers[((tile % workers.length) + workers.length) % workers.length];
}

async function loadEntities() {
  try {
    const dim = state.dim;
    const res = await fetch('/api/entities?dim=' + dim).then((r) => r.json());
    state.entities = res.entities || [];
  } catch {
    state.entities = [];
  }
}

function ensureChunks() {
  const cx = Math.floor(state.cam.x / 16);
  const cz = Math.floor(state.cam.z / 16);
  const now = performance.now();
  if (cx === state.lastCx && cz === state.lastCz && now - state.scanT < 200) return;
  state.lastCx = cx;
  state.lastCz = cz;
  state.scanT = now;
  const radius = state.radius;
  const maxInflight = 8 * Math.max(1, state.workers.length);
  // espiral: primero lo cercano
  outer:
  for (let r = 0; r <= radius; r++) {
    for (let dx = -r; dx <= r; dx++) {
      for (let dz = -r; dz <= r; dz++) {
        if (Math.max(Math.abs(dx), Math.abs(dz)) !== r) continue;
        const x = cx + dx, z = cz + dz;
        const key = chunkKey(state.dim, x, z);
        if (state.chunks.has(key) || state.pending.has(key)) continue;
        fetchChunk(x, z, key, state.gen);
        if (state.inflight >= maxInflight) break outer;
      }
    }
  }
  // descargar lejanos
  for (const [key, entry] of state.chunks) {
    if (Math.max(Math.abs(entry.cx - cx), Math.abs(entry.cz - cz)) > radius + 2) {
      state.chunks.delete(key);
      state.renderer?.removeChunk(key);
      for (const worker of state.workers) worker.postMessage({ type: 'remove', key });
    }
  }
}

function fetchChunk(cx, cz, key, gen) {
  state.pending.add(key);
  state.inflight++;
  nextWorker(cx, cz).postMessage({
    type: 'load', cx, cz, dim: state.dim, key, gen,
  });
}

// ---------------------------------------------------------------- bucle
function renderOpts() {
  const far = state.radius * 16 + 40;
  const fogColor = state.fog ? [0.62, 0.78, 0.95] : [0.62, 0.78, 0.95];
  return { fov: 70, far, fogColor, maxChunks: state.maxChunks };
}

// Captura en el mismo tick que el render: no hace falta preserveDrawingBuffer.
function captureView() {
  if (!state.renderer) return null;
  const prev = state.renderer.resScale;
  state.renderer.resScale = 1; // la captura siempre a resolución completa
  state.renderer.render(state.cam, renderOpts());
  const url = glCanvas.toDataURL('image/png');
  state.renderer.resScale = prev;
  return url;
}

function loop(t) {
  if (!state.running) return;
  if (!state.renderer) { state.running = false; return; }
  const dt = state.lastT ? Math.min(0.12, (t - state.lastT) / 1000) : 0.016;
  state.lastT = t;

  moveCamera(dt);
  ensureChunks();

  const info = state.renderer.render(state.cam, renderOpts());
  state.lastInfo = info;

  drawEntities();
  updateHud(info, dt);
  requestAnimationFrame(loop);
}

function moveCamera(dt) {
  const keys = state.keys;
  const speed = state.speed * dt * (state.sprint ? 2.6 : 1);
  const cp = Math.cos(state.cam.pitch);
  const forward = [Math.sin(state.cam.yaw) * cp, Math.sin(state.cam.pitch),
    -Math.cos(state.cam.yaw) * cp];
  const right = [Math.cos(state.cam.yaw), 0, Math.sin(state.cam.yaw)];
  let moved = false;
  const add = (v, s) => {
    state.cam.x += v[0] * s; state.cam.y += v[1] * s; state.cam.z += v[2] * s;
    moved = true;
  };
  if (keys.has('w')) add(forward, speed);
  if (keys.has('s')) add(forward, -speed);
  if (keys.has('d')) add(right, speed);
  if (keys.has('a')) add(right, -speed);
  if (keys.has(' ') || keys.has('e')) { state.cam.y += speed; moved = true; }
  if (keys.has('shift') || keys.has('q')) { state.cam.y -= speed; moved = true; }
  if (keys.has('arrowleft')) state.cam.yaw -= dt * 1.6;
  if (keys.has('arrowright')) state.cam.yaw += dt * 1.6;
  if (keys.has('arrowup')) state.cam.pitch = Math.min(1.55, state.cam.pitch + dt * 1.2);
  if (keys.has('arrowdown')) state.cam.pitch = Math.max(-1.55, state.cam.pitch - dt * 1.2);
  if (moved) state.cam.y = Math.max(-80, Math.min(340, state.cam.y));
}

function updateHud(info, dt) {
  state.frames++;
  state.fpsT += dt;
  if (state.fpsT >= 0.5) {
    state.fps = Math.round(state.frames / state.fpsT);
    state.frames = 0;
    state.fpsT = 0;
    // resolución dinámica: baja si no llega a 28 fps, sube si sobran
    if (state.renderer) {
      let scale = state.resScale;
      if (state.fps < 26) scale = Math.max(0.7, Math.round((scale - 0.1) * 10) / 10);
      else if (state.fps > 48) scale = Math.min(1, Math.round((scale + 0.1) * 10) / 10);
      if (scale !== state.resScale) {
        state.resScale = scale;
        state.renderer.resScale = scale;
      }
    }
  }
  const c = state.cam;
  state.hudAcc += dt;
  if (state.hudAcc < 0.15) return; // no reescribir el DOM en cada frame
  state.hudAcc = 0;
  $('coords').textContent =
    `XYZ ${c.x.toFixed(1)} / ${c.y.toFixed(1)} / ${c.z.toFixed(1)} · ${dimensionName(state.dim)}`;
  const chunk = `${Math.floor(c.x / 16)}, ${Math.floor(c.z / 16)}`;
  const res = state.resScale < 1 ? ` · res ${Math.round(state.resScale * 100)}%` : '';
  $('stats').textContent =
    `${state.fps} fps · chunk ${chunk} · ${info.visible}/${info.total} mallas visibles · ` +
    `${state.entities.length} entidades${res}`;
}

function drawEntities() {
  // el overlay 2D no necesita 60 fps: rotular entidades es caro en CPU
  const now = performance.now();
  if (now - drawEntities._t < 110) return;
  drawEntities._t = now;
  const width = overlay.clientWidth;
  const height = overlay.clientHeight;
  if (overlay.width !== width || overlay.height !== height) {
    overlay.width = width;
    overlay.height = height;
  }
  overlayCtx.clearRect(0, 0, width, height);
  if (!state.showEntities || !state.renderer) return;
  overlayCtx.font = '10px system-ui, sans-serif';
  overlayCtx.textBaseline = 'middle';
  let drawn = 0;
  for (const e of state.entities) {
    if (drawn >= 120) break;
    if (e.dim !== null && e.dim !== undefined && e.dim !== state.dim) continue;
    const dx = e.x - state.cam.x, dy = e.y - state.cam.y, dz = e.z - state.cam.z;
    const dist = Math.hypot(dx, dy, dz);
    if (dist > 60) continue;
    if (!state.renderer.sectionVisible(e.x, e.y, e.z)) continue; // tras el terreno
    const p = state.renderer.project(state.cam, e.x, e.y + 0.5, e.z, width, height);
    if (!p || p.x < 0 || p.x > width || p.y < 0 || p.y > height) continue;
    const id = String(e.id).replace('minecraft:', '');
    const hostile = /zombie|skeleton|creeper|spider|witch|enderman|pillager|vindicator|blaze|ghast|slime|phantom|drowned|husk|stray|wither|piglin|hoglin|guardian|shulker|ravager|vex|evoker|magma|silverfish|endermite|breeze|bogged/.test(id);
    const passive = /cow|pig|sheep|chicken|horse|wolf|cat|fox|rabbit|villager|llama|parrot|bee|turtle|panda|polar_bear|axolotl|goat|frog|camel|sniffer|allay|bat|squid|dolphin/.test(id);
    const color = hostile ? '#ff7b7b' : passive ? '#9de28b' : '#ffd166';
    overlayCtx.fillStyle = color;
    overlayCtx.beginPath();
    overlayCtx.arc(p.x, p.y, 3, 0, Math.PI * 2);
    overlayCtx.fill();
    overlayCtx.fillStyle = 'rgba(0,0,0,.65)';
    const label = `${id} ${dist.toFixed(0)}m`;
    const w = overlayCtx.measureText(label).width;
    overlayCtx.fillRect(p.x + 5, p.y - 7, w + 4, 13);
    overlayCtx.fillStyle = color;
    overlayCtx.fillText(label, p.x + 7, p.y);
    drawn++;
  }
}

function resizeOverlay() {
  overlay.width = overlay.clientWidth;
  overlay.height = overlay.clientHeight;
}

// ---------------------------------------------------------------- controles
function isTyping(el) {
  if (!el) return false;
  const tag = (el.tagName || '').toLowerCase();
  return tag === 'input' || tag === 'textarea' || tag === 'select' || el.isContentEditable;
}

function resetCamera() {
  if (!state.status) return;
  const spawn = state.status.spawn || { x: 0, y: 80, z: 0 };
  state.cam.x = Number(spawn.x) + 0.5;
  state.cam.y = Number(spawn.y) + 2;
  state.cam.z = Number(spawn.z) + 0.5;
  state.cam.yaw = 0;
  state.cam.pitch = -0.25;
}

function bindViewerUI() {
  const canvas = glCanvas;

  canvas.addEventListener('click', () => {
    if (!state.pointerLocked) canvas.requestPointerLock?.();
  });
  document.addEventListener('pointerlockchange', () => {
    state.pointerLocked = document.pointerLockElement === canvas;
  });
  document.addEventListener('mousemove', (e) => {
    if (!state.pointerLocked) return;
    const sens = 0.0026 * state.sens;
    state.cam.yaw += e.movementX * sens;
    state.cam.pitch = Math.max(-1.55, Math.min(1.55,
      state.cam.pitch - e.movementY * sens * (state.invertY ? -1 : 1)));
  });

  // mirar arrastrando (táctil o sin pointer lock)
  let dragging = false, lastX = 0, lastY = 0;
  canvas.addEventListener('pointerdown', (e) => {
    if (state.pointerLocked) return;
    dragging = true; lastX = e.clientX; lastY = e.clientY;
    canvas.setPointerCapture(e.pointerId);
  });
  canvas.addEventListener('pointermove', (e) => {
    if (!dragging || state.pointerLocked) return;
    const sens = 0.005 * state.sens;
    state.cam.yaw += (e.clientX - lastX) * sens;
    state.cam.pitch = Math.max(-1.55, Math.min(1.55,
      state.cam.pitch - (e.clientY - lastY) * sens * (state.invertY ? -1 : 1)));
    lastX = e.clientX; lastY = e.clientY;
  });
  const endDrag = () => { dragging = false; };
  canvas.addEventListener('pointerup', endDrag);
  canvas.addEventListener('pointercancel', endDrag);

  addEventListener('keydown', (e) => {
    if (isTyping(e.target)) return;
    const key = e.key.toLowerCase();
    if (key === 'control') state.sprint = true;
    if (['w', 'a', 's', 'd', ' ', 'shift', 'e', 'q', 'arrowup', 'arrowdown', 'arrowleft', 'arrowright'].includes(key)) {
      state.keys.add(key);
      if (key === ' ' || key.startsWith('arrow')) e.preventDefault();
    }
    if (key === 'r') resetCamera();
  });
  addEventListener('keyup', (e) => {
    const key = e.key.toLowerCase();
    if (key === 'control') state.sprint = false;
    if (!isTyping(e.target)) state.keys.delete(key);
  });
  addEventListener('blur', () => { state.keys.clear(); state.sprint = false; });

  addEventListener('wheel', (e) => {
    if (e.target && e.target.closest && e.target.closest('#settings-panel, #goto-panel, #hud-right')) return;
    state.speed = Math.max(2, Math.min(30, state.speed + (e.deltaY < 0 ? 1 : -1)));
    $('move-speed').value = String(state.speed);
    $('move-speed-val').textContent = String(state.speed);
  }, { passive: true });

  $('render-distance').addEventListener('input', (e) => {
    state.radius = Number(e.target.value);
    $('render-distance-val').textContent = String(state.radius);
  });
  $('move-speed').addEventListener('input', (e) => {
    state.speed = Number(e.target.value);
    $('move-speed-val').textContent = String(state.speed);
  });
  $('mouse-sens').addEventListener('input', (e) => {
    state.sens = Number(e.target.value) / 10;
    $('mouse-sens-val').textContent = state.sens.toFixed(1);
  });
  $('invert-y').addEventListener('change', (e) => { state.invertY = e.target.checked; });
  $('show-entities').addEventListener('change', (e) => { state.showEntities = e.target.checked; });
  $('btn-snap').addEventListener('click', () => {
    const url = captureView();
    if (!url) return;
    const a = document.createElement('a');
    a.download = `minecraftvisor-${new Date().toISOString().replace(/[:.]/g, '-')}.png`;
    a.href = url;
    a.click();
  });
  $('show-fog').addEventListener('change', (e) => { state.fog = e.target.checked; });

  $('btn-settings').addEventListener('click', () => $('settings-panel').classList.toggle('hidden'));
  $('btn-goto').addEventListener('click', () => {
    const panel = $('goto-panel');
    panel.classList.toggle('hidden');
    if (!panel.classList.contains('hidden')) {
      $('goto-x').value = state.cam.x.toFixed(0);
      $('goto-y').value = state.cam.y.toFixed(0);
      $('goto-z').value = state.cam.z.toFixed(0);
      $('goto-x').focus();
    }
  });
  $('goto-go').addEventListener('click', () => {
    const x = Number($('goto-x').value);
    const y = Number($('goto-y').value);
    const z = Number($('goto-z').value);
    if (Number.isFinite(x)) state.cam.x = x;
    if (Number.isFinite(y)) state.cam.y = y;
    if (Number.isFinite(z)) state.cam.z = z;
    $('goto-panel').classList.add('hidden');
  });
  $('btn-close').addEventListener('click', async () => {
    await fetch('/api/close', { method: 'POST', body: '{}' });
    state.running = false;
    state.status = null;
    resetChunks();
    $('hud').classList.add('hidden');
    $('start').classList.remove('hidden');
    document.title = 'MinecraftVisor · mundos Bedrock';
  });

  // táctil: d-pad
  const coarse = matchMedia('(pointer: coarse)').matches || 'ontouchstart' in window;
  if (coarse) {
    $('touch-controls').classList.remove('hidden');
    for (const btn of document.querySelectorAll('#touch-controls button')) {
      const key = btn.dataset.key;
      const press = (e) => { e.preventDefault(); state.keys.add(key); btn.classList.add('on'); };
      const release = (e) => { e.preventDefault(); state.keys.delete(key); btn.classList.remove('on'); };
      btn.addEventListener('pointerdown', press);
      btn.addEventListener('pointerup', release);
      btn.addEventListener('pointercancel', release);
      btn.addEventListener('pointerleave', release);
    }
  }
  addEventListener('resize', resizeOverlay);
}

// ---------------------------------------------------------------- arranque
bindViewerUI();

// API para pruebas automatizadas (CDP) y depuración.
window.__visor = {
  state,
  openWorld,
  openSeed,
  capture: captureView,
  setPose(x, y, z, yaw, pitch) {
    if (Number.isFinite(x)) state.cam.x = x;
    if (Number.isFinite(y)) state.cam.y = y;
    if (Number.isFinite(z)) state.cam.z = z;
    if (Number.isFinite(yaw)) state.cam.yaw = yaw;
    if (Number.isFinite(pitch)) state.cam.pitch = pitch;
  },
  stats() {
    return {
      running: state.running,
      fps: state.fps,
      visible: state.lastInfo ? state.lastInfo.visible : null,
      total: state.lastInfo ? state.lastInfo.total : null,
      chunks: state.chunks.size,
      pending: state.pending.size,
      meshes: state.renderer ? state.renderer.chunks.size : 0,
      mesh: state.renderer ? state.renderer.meshStats() : null,
      entities: state.entities.length,
      cam: { ...state.cam },
      dim: state.dim,
      hasRenderer: !!state.renderer,
    };
  },
};

boot().catch((err) => {
  console.error(err);
  showStartError(err.message || String(err));
});
