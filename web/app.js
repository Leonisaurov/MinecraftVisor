import { buildEntityMesh, loadEntityImage } from './entity_models.js';
import { compileRotationClip, mixClips } from './entity_pose.js';
import { compileController } from './entity_controller.js';
// MinecraftVisor · aplicación web
import { Renderer } from './renderer.js';
import { LodStream, atlasColors } from './lod.js';
import { loadTextureAssets, atlasMeta, appearance } from './textures.js';
import { PITCH_MAX, lookDelta, moveAxes, moveVector, moveSpeed, integrateMotion } from './camera.js';

const $ = (id) => document.getElementById(id);
const glCanvas = $('gl');
const overlay = $('overlay');
const overlayCtx = overlay.getContext('2d');

const state = {
  status: null,
  dim: 0,
  cam: { x: 0, y: 80, z: 0, yaw: 0, pitch: -0.3 },
  speed: 2,
  sprintMult: 3,
  radius: 6,
  lodRadius: 0,
  lod: null,
  maxChunks: 220,
  keys: new Set(),
  chunks: new Map(), // key -> {cx,cz,dim,empty?}
  pending: new Map(), // key -> request identity and owner
  requests: new Map(), // includes displayed chunks for asynchronous remesh
  nextRequest: 0,
  streamCancelled: 0,
  streamRemeshed: 0,
  streamRemeshGenerated: 0,
  streamSkippedUploads: 0,
  streamHaloBytes: 0,
  streamHalos: 0,
  inflight: 0,
  gen: 0,
  entities: [],
  entityFetch:0, entityPreviewStart:null, entityResting:false,
  biomeProbe:null, biomeKey:'', biomeNext:0,
  showEntities: true,
  fog: true,
  biomeTint:false,
  animateTextures: false,
  lighting: false, // experimental local light reconstruction
  running: false,
  lastT: 0,
  lastDrewT: 0,
  fps: 60,
  resScale: 1,
  resGood: 0,
  resProbe: null,
  resLocked: false,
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
  uploadQueue: [],
  queued: new Set(),
  frameMs: 16,
  vel: [0, 0, 0],
  fov: 70,
  smooth: true,
  fineAim: false,
  zoom: false,
  hudVisible: true,
  suppressClick: false,
};

// ---------------------------------------------------------------- utilidades
function toast(message, ms = 3800) {
  const el = $('toast');
  el.textContent = message;
  el.classList.remove('hidden');
  clearTimeout(toast._t);
  toast._t = setTimeout(() => el.classList.add('hidden'), ms);
}

// Indicación discreta de captura del ratón: visible solo mientras el visor
// corre y el cursor está libre (en táctil no tiene sentido).
function updateLockHint() {
  const hint = $('lock-hint');
  if (!hint) return;
  const coarse = typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches;
  hint.classList.toggle('hidden', !state.running || state.pointerLocked || coarse);
}

function loading(on, text = 'Cargando…') {
  $('loading-text').textContent = text;
  $('loading').classList.toggle('hidden', !on);
}

function showStartError(message) {
  $('start-error').textContent = message || '';
}

function chunkKey(dim, cx, cz) { return dim + ':' + cx + ',' + cz; }

// Tope de mallas dibujadas según la distancia pedida: con 220 fijo, subir el
// radio a 12 no dibujaba más de lo que ya cabía en radio 6.
function maxChunksForRadius(radius) {
  return Math.max((2*radius+1)**2, Math.min(520,80+radius*radius*4));
}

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
  try {
    const manifest=await fetch('assets/atlas-animation.json').then(r=>{if(!r.ok)throw Error('atlas animation HTTP '+r.status);return r.json();});
    $('animate-textures').disabled=state.renderer.setAnimations(manifest)===0;
  } catch(e){console.warn('Texturas animadas no disponibles:',String(e));}
  // Optional pack models are loaded once; unsupported/missing actors retain the 2D overlay.
  try {
    const manifest=await fetch('assets/entity-models.json').then(r=>{if(!r.ok)throw Error('HTTP '+r.status);return r.json();});
    if(manifest.version!==1||!Array.isArray(manifest.models)||manifest.models.length>64)throw Error('invalid entity manifest');
    for(const model of manifest.models){
      try {
        let clip=null;
        if(model.previewAnimation||model.previewLayers)try{
          const names=model.geometry.bones.map(b=>b.name);
          const base=model.previewAnimation?compileRotationClip(model.previewAnimation.data,names):null;
          clip=model.previewLayers?mixClips([...(base?[{clip:base,weight:1}]:[]),...model.previewLayers.map(l=>({clip:compileRotationClip(l.data,names),weight:l.weight}))]):base;
        }catch(e){console.warn('Animación no soportada '+model.id+': '+String(e));}
        if(model.previewController)try{
          const names=model.geometry.bones.map(b=>b.name);
          const clips=new Map(Object.entries(model.previewController.clips).map(([alias,data])=>[alias,compileRotationClip(data,names)]));
          clip=compileController(model.previewController.data,clips);
        }catch(e){console.warn('Controlador no soportado '+model.id+': '+String(e));}
        const mesh=buildEntityMesh(model.geometry,model.twoSidedBones||[],!!clip),image=await loadEntityImage(model.texture);
        state.renderer.setEntityModel(model.id,mesh,image,clip);
      } catch(e){console.warn('Modelo no soportado '+model.id+': '+String(e));}
    }
  }catch(e){console.warn('Modelos de entidades no disponibles:',String(e));}
  $('entity-preview').disabled=state.renderer.entityModelStats().animatedModels===0;
  $('entity-resting').disabled=state.renderer.entityModelStats().controllers===0;
  const colors=atlasColors(state.atlasImage,atlasMeta(),appearance);
  state.lod=new LodStream(state.renderer,colors);
  state.resScale = state.renderer.resScale;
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
  $('hud').classList.toggle('hidden', !state.hudVisible);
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
  $('lod-distance').disabled=!status.lod;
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
  updateLockHint();
}

function switchDimension(dim) {
  if (dim === state.dim) return;
  state.dim = dim;
  resetChunks();
  loadEntities();
}

function resetChunks() {
  state.biomeProbe?.abort();state.biomeProbe=null;state.biomeKey='';state.biomeNext=0;
  $('biome-info').textContent='';
  state.gen++;
  state.chunks.clear();
  state.pending.clear();
  state.requests.clear();
  state.streamCancelled = state.streamRemeshed = state.streamHaloBytes = state.streamHalos = 0;
  state.streamRemeshGenerated = state.streamSkippedUploads = 0;
  state.queued.clear();
  state.inflight = 0;
  state.uploadQueue.length = 0;
  state.lod?.reset();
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
  if (msg.gen !== undefined && msg.gen !== state.gen) return;
  const request = msg.key && state.requests.get(msg.key);
  // A late result for a cancelled/reissued coordinate must never release
  // the slot or overwrite the mesh of its replacement.
  if (msg.key && (!request || msg.requestId !== request.id)) return;
  if (msg.type === 'halo') {
    const targets = neighborWorkers(msg.cx,msg.cz,request.worker);
    for(const worker of targets) {
      worker.postMessage({type:'halo',gen:msg.gen,cx:msg.cx,cz:msg.cz,dim:msg.dim,halo:msg.halo});
      state.streamHalos++;
      state.streamHaloBytes += msg.halo?.codes?.byteLength || 0;
    }
    return;
  }
  const releaseSlot = () => {
    if (!request || !request.inflight) return;
    request.inflight = false;
    state.inflight--;
  };
  if (msg.type === 'mesh') {
    releaseSlot();
    state.queued.delete(msg.key);
    if (!state.renderer) return;
    if(msg.remesh) state.streamRemeshGenerated++;
    // Keep the newest geometry for a coordinate if its previous upload has
    // not happened yet. Initial loads retain their original queue position.
    const old=state.uploadQueue.findIndex(m=>m.key===msg.key&&m.requestId===msg.requestId);
    if(old>=0) {state.uploadQueue[old]=msg;state.streamSkippedUploads++;}
    else state.uploadQueue.push(msg);
    state.scanT = 0;
  } else if (msg.type === 'queued') {
    state.queued.add(msg.key);
    releaseSlot();
  } else if (msg.type === 'empty') {
    state.renderer?.setChunk(msg.key, msg.cx, msg.cz, null, null, -64, 320, new Uint8Array(24));
    state.chunks.set(msg.key, { cx: msg.cx, cz: msg.cz, dim: msg.dim, empty: true, decodeErrors:msg.decodeErrors || 0 });
    state.pending.delete(msg.key);
    state.queued.delete(msg.key);
    releaseSlot();
  } else if (msg.type === 'error') {
    if (msg.key) {
      releaseSlot();
      state.pending.delete(msg.key);
      state.queued.delete(msg.key);
      if (!state.chunks.has(msg.key)) state.requests.delete(msg.key);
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
    worker.postMessage({type:'clear',gen:state.gen});
  }
}

function nextWorker(cx, cz) {
  const workers = state.workers;
  if (workers.length === 1) return workers[0];
  // mismos tiles 4x4 al mismo worker: conserva el culling entre chunks vecinos
  const tile = (cx >> 2) + (cz >> 2);
  return workers[((tile % workers.length) + workers.length) % workers.length];
}

function neighborWorkers(cx,cz,owner) {
  const targets=new Set();
  for(let dx=-1;dx<=1;dx++) for(let dz=-1;dz<=1;dz++) {
    if(!dx&&!dz) continue;
    const worker=nextWorker(cx+dx,cz+dz);
    if(worker!==owner) targets.add(worker);
  }
  return targets;
}

async function loadEntities() {
  const request=++state.entityFetch,dim=state.dim;
  state.entities=[];
  try {
    const res=await fetch('/api/entities?dim='+dim).then(r=>{if(!r.ok)throw Error('HTTP '+r.status);return r.json();});
    if(state.entityFetch===request&&state.dim===dim)state.entities=res.entities||[];
  }catch {
    if(state.entityFetch===request)state.entities=[];
  }
}

function dropChunk(key) {
  const request = state.requests.get(key);
  if (request) {
    if (request.inflight) state.inflight--;
    if (state.pending.has(key)) state.streamCancelled++;
    request.worker.postMessage({type:'remove',key,gen:state.gen,requestId:request.id});
  }
  state.requests.delete(key);
  state.pending.delete(key);
  state.queued.delete(key);
  state.chunks.delete(key);
  state.renderer?.removeChunk(key);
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
  // Cancel obsolete network/mesh work before the pending cap blocks nearby terrain.
  for (const [key, request] of state.pending) {
    if (Math.max(Math.abs(request.cx-cx),Math.abs(request.cz-cz)) > radius + 2) dropChunk(key);
  }
  // Drop obsolete GPU uploads immediately rather than retaining their buffers.
  state.uploadQueue = state.uploadQueue.filter(msg => state.requests.get(msg.key)?.id === msg.requestId);
  // primero se desalojan los lejanos: si no, el tope de chunks bloquea
  // las peticiones nuevas durante un escaneo entero al ir rápido
  for (const [key, entry] of state.chunks) {
    if (Math.max(Math.abs(entry.cx - cx), Math.abs(entry.cz - cz)) > radius + 2) {
      dropChunk(key);
    }
  }
  // con el tope lleno, se sacrifica lo más lejano que ya quedó fuera del radio
  // pedido en vez de dejar de pedir chunks cercanos
  if (state.chunks.size + state.pending.size >= state.maxChunks) {
    const candidates = [];
    for (const [key, entry] of state.chunks) {
      const d = Math.max(Math.abs(entry.cx - cx), Math.abs(entry.cz - cz));
      if (d > radius) candidates.push([d, key]);
    }
    candidates.sort((a, b) => b[0] - a[0]);
    for (const [, key] of candidates) {
      if (state.chunks.size + state.pending.size < state.maxChunks) break;
      dropChunk(key);
    }
  }
  const maxInflight = 8 * Math.max(1, state.workers.length);
  const offsets = spiralOffsets(radius);
  const order = scanOrder(offsets);
  for (let k = 0; k < order.length; k++) {
    if (state.inflight >= maxInflight) break;
    if (state.chunks.size + state.pending.size >= state.maxChunks) break;
    const i = order[k];
    const x = cx + offsets[i * 2], z = cz + offsets[i * 2 + 1];
    const key = chunkKey(state.dim, x, z);
    if (state.chunks.has(key) || state.pending.has(key)) continue;
    fetchChunk(x, z, key, state.gen);
  }
}

let spiralCache = { radius: -1, offsets: [] };
function spiralOffsets(radius) {
  if (spiralCache.radius === radius) return spiralCache.offsets;
  const offsets = [];
  for (let r = 0; r <= radius; r++) {
    for (let dx = -r; dx <= r; dx++) {
      for (let dz = -r; dz <= r; dz++) {
        if (Math.max(Math.abs(dx), Math.abs(dz)) !== r) continue;
        offsets.push(dx, dz);
      }
    }
  }
  spiralCache = { radius, offsets };
  return offsets;
}

// Orden de petición: lo cercano primero, pero penalizando lo que queda a la
// espalda de la cámara (al volar se llena antes lo que se está mirando).
let scanScores = new Float32Array(0);
let scanIdx = new Int32Array(0);
function scanOrder(offsets) {
  const n = offsets.length >> 1;
  if (scanScores.length !== n) {
    scanScores = new Float32Array(n);
    scanIdx = new Int32Array(n);
  }
  const fx = Math.sin(state.cam.yaw);
  const fz = -Math.cos(state.cam.yaw);
  for (let i = 0; i < n; i++) {
    const dx = offsets[i * 2], dz = offsets[i * 2 + 1];
    const dist = Math.sqrt(dx * dx + dz * dz);
    const ahead = dist ? (dx * fx + dz * fz) / dist : 1;
    scanScores[i] = dist - ahead * 2.5;
    scanIdx[i] = i;
  }
  return scanIdx.sort((a, b) => scanScores[a] - scanScores[b]);
}

// Sube mallas a la GPU con un presupuesto por frame: el resto espera al
// siguiente. El presupuesto se adapta al ritmo real (más margen si los frames
// ya son largos, menos si van a 60 fps) para no añadir tirones.
function processUploads() {
  const queue = state.uploadQueue;
  if (!queue.length || !state.renderer) return;
  const t0 = performance.now();
  const budget = Math.max(2, Math.min(8, state.frameMs * 0.15));
  const meshData = (m, secQuads) => (m && m.quads
    ? {
      vertices: new Uint32Array(m.vertices),
      quads: m.quads,
      cutout: m.cutout || 0,
      secQuads: secQuads ? new Uint32Array(secQuads) : null,
      indexType: m.it ? 'u32' : 'u16',
    }
    : null);
  while (queue.length) {
    const msg = queue.shift();
    const request = state.requests.get(msg.key);
    if (msg.gen !== state.gen || !request || request.id !== msg.requestId) continue;
    if (!state.pending.has(msg.key) && !state.chunks.has(msg.key)) continue;
    if (msg.remesh) state.streamRemeshed++;
    state.renderer.setChunk(msg.key, msg.cx, msg.cz,
      meshData(msg.solid, msg.secO), meshData(msg.liquid, msg.secL),
      msg.minY, msg.maxY, msg.sec, msg.secC, msg.links);
    state.chunks.set(msg.key, { cx: msg.cx, cz: msg.cz, dim: msg.dim, unsupportedLayers: msg.unsupportedLayers || 0, decodeErrors:msg.decodeErrors || 0 });
    state.pending.delete(msg.key);
    if (performance.now() - t0 > budget) break;
  }
}

// Vecinos laterales que caen en el mismo tile 4x4 (y por tanto worker):
// 1 +x, 2 -x, 4 +z, 8 -z.
function waitMaskOf(cx, cz) {
  let mask = 0;
  if ((cx & 3) !== 3) mask |= 1;
  if ((cx & 3) !== 0) mask |= 2;
  if ((cz & 3) !== 3) mask |= 4;
  if ((cz & 3) !== 0) mask |= 8;
  return mask;
}

function fetchChunk(cx, cz, key, gen) {
  const worker = nextWorker(cx, cz);
  const request = {id: ++state.nextRequest, cx, cz, worker, inflight:true};
  state.pending.set(key, request);
  state.requests.set(key, request);
  state.inflight++;
  worker.postMessage({
    type: 'load', cx, cz, dim: state.dim, key, gen, requestId: request.id, waitMask: waitMaskOf(cx, cz), shareHalo: neighborWorkers(cx,cz,worker).size>0, lighting:state.lighting, biomeTint:state.biomeTint,
  });
}

// ---------------------------------------------------------------- bucle
function renderOpts(force = false) {
  const nearFar = state.radius * 16 + 40;
  const lodRadius=state.status?.lod&&state.dim===0&&state.lodRadius>state.radius?state.lodRadius:0;
  const far = lodRadius ? lodRadius*16+40 : nearFar;
  const fogColor = [0.62, 0.78, 0.95];
  return { fov: state.fov, far, nearFar, lodRadius, nearRadius:state.radius, fogColor, fog: state.fog, maxChunks: state.maxChunks, entities:state.showEntities?state.entities:null, entityPreview:state.entityPreviewStart===null?null:(performance.now()-state.entityPreviewStart)/1000, entityResting:state.entityResting, force };
}

// Captura en el mismo tick que el render: no hace falta preserveDrawingBuffer.
function captureView() {
  if (!state.renderer) return null;
  const prev = state.renderer.resScale;
  state.renderer.resScale = 1; // la captura siempre a resolución completa
  state.renderer.render(state.cam, renderOpts(true));
  const url = glCanvas.toDataURL('image/png');
  state.renderer.resScale = prev;
  return url;
}

function loop(t) {
  if (!state.running) return;
  if (!state.renderer) { state.running = false; return; }
  // el tiempo real alimenta los fps; el acotado, la física (evita saltos tras
  // pestañas en segundo plano o tirones largos)
  const rawDt = state.lastT ? (t - state.lastT) / 1000 : 0.016;
  const dt = Math.min(0.12, rawDt);
  state.lastT = t;
  state.frameMs = state.frameMs * 0.9 + Math.min(200, dt * 1000) * 0.1;

  // el ratón se acumula entre eventos y se aplica una vez por frame, ya
  // filtrado (ver queueLook/applyPendingLook)
  applyPendingLook(rawDt * 1000);
  moveCamera(dt);
  ensureChunks();
  processUploads();
  if(state.animateTextures)state.renderer.animateAtlas(t);
  const lodOpts=renderOpts();
  const lodBounds=state.status?.mode==='world'?state.status.dimensions?.find(d=>d.id===state.dim)?.bounds:null;
  state.lod?.update(Math.floor(state.cam.x/16),Math.floor(state.cam.z/16),
    state.radius,lodOpts.lodRadius,state.pending.size===0,lodBounds);

  const info = state.renderer.render(state.cam, renderOpts());
  // el renderer reutiliza el frame anterior si nada cambió; se recuerda
  // cuándo se dibujó de verdad para no adaptar la resolución estando parado
  const drew = info !== state.lastInfo;
  state.lastInfo = info;
  if (drew) state.lastDrewT = t;

  drawEntities();
  updateHud(info, rawDt);
  requestAnimationFrame(loop);
}

// ---------------------------------------------------------------- ajustes
const SETTINGS_KEY = 'minecraftvisor.settings';
const SETTINGS_VERSION = 3; // v3: sensibilidad en rad/px (0.002) y multiplicador de correr

function saveSettings() {
  try {
    localStorage.setItem(SETTINGS_KEY, JSON.stringify({
      v: SETTINGS_VERSION,
      sens: state.sens, speed: state.speed, radius: state.radius,
      sprintMult: state.sprintMult,
      invertY: state.invertY, showEntities: state.showEntities,
      fog: state.fog, smooth: state.smooth, lodRadius:state.lodRadius, lighting:state.lighting, animateTextures:state.animateTextures, biomeTint:state.biomeTint,
    }));
  } catch { /* almacenamiento no disponible (modo privado) */ }
}

function loadSettings() {
  try {
    const s = JSON.parse(localStorage.getItem(SETTINGS_KEY) || '{}');
    // la sensibilidad solo se hereda entre versiones con la misma escala
    if (s.v === SETTINGS_VERSION && Number.isFinite(s.sens)) {
      state.sens = Math.max(0.1, Math.min(2, s.sens));
    }
    if (Number.isFinite(s.speed)) state.speed = Math.max(1, Math.min(20, s.speed));
    if (Number.isFinite(s.sprintMult)) state.sprintMult = Math.max(1, Math.min(5, s.sprintMult));
    if (Number.isFinite(s.radius)) state.radius = Math.max(2, Math.min(12, s.radius));
    state.maxChunks = maxChunksForRadius(state.radius);
    if (typeof s.invertY === 'boolean') state.invertY = s.invertY;
    if (typeof s.showEntities === 'boolean') state.showEntities = s.showEntities;
    if ([0,16,24,32].includes(s.lodRadius)) state.lodRadius=s.lodRadius;
    if(typeof s.biomeTint==='boolean')state.biomeTint=s.biomeTint;
    if (typeof s.animateTextures === 'boolean') state.animateTextures=s.animateTextures;
    if (typeof s.lighting === 'boolean') state.lighting=s.lighting;
    if (typeof s.fog === 'boolean') state.fog = s.fog;
    if (typeof s.smooth === 'boolean') state.smooth = s.smooth;
  } catch { /* json inválido: se usan los valores por defecto */ }
}

loadSettings();

function moveCamera(dt) {
  const keys = state.keys;
  const { forward, right } = moveAxes(state.cam.yaw, state.cam.pitch);
  const dir = moveVector({
    forward: keys.has('w'), backward: keys.has('s'),
    left: keys.has('a'), right: keys.has('d'),
    up: keys.has(' ') || keys.has('e'), down: keys.has('q'),
  });
  const speed = moveSpeed(state.speed, state.sprintMult, state.sprint);
  // la intención del teclado es velocidad (bloques/s), no desplazamiento: se
  // integra con dt, así que el resultado no depende de los fps
  const target = [
    (forward[0] * dir[2] + right[0] * dir[0]) * speed,
    (forward[1] * dir[2] + dir[1]) * speed,
    (forward[2] * dir[2] + right[1] * dir[0]) * speed,
  ];
  // integración con dt (suelo y techo de altura incluidos): la distancia no
  // depende de los fps
  const v = state.vel;
  const pos = [state.cam.x, state.cam.y, state.cam.z];
  integrateMotion(pos, v, target, dt, state.smooth);
  if (Math.abs(v[0]) + Math.abs(v[1]) + Math.abs(v[2]) > 1e-4) {
    state.cam.x = pos[0];
    state.cam.y = Math.max(-80, Math.min(340, pos[1]));
    state.cam.z = pos[2];
  } else {
    v[0] = 0; v[1] = 0; v[2] = 0;
  }
  if (keys.has('arrowleft')) state.cam.yaw -= dt * 1.8;
  if (keys.has('arrowright')) state.cam.yaw += dt * 1.8;
  if (keys.has('arrowup')) state.cam.pitch = Math.min(PITCH_MAX, state.cam.pitch + dt * 1.3);
  if (keys.has('arrowdown')) state.cam.pitch = Math.max(-PITCH_MAX, state.cam.pitch - dt * 1.3);
  // fov dinámico: se abre al correr y se cierra al hacer zoom (Z)
  const moving = dir[0] !== 0 || dir[1] !== 0 || dir[2] !== 0;
  const fovTarget = state.zoom ? 24 : 70 + (state.sprint && moving ? 7 : 0);
  state.fov += (fovTarget - state.fov) * (1 - Math.exp(-dt * (state.zoom ? 14 : 8)));
}

function compass(yaw) {
  const deg = ((yaw * 180 / Math.PI) % 360 + 360) % 360;
  const names = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];
  return names[Math.round(deg / 45) % 8] + ' ' + deg.toFixed(0) + '°';
}

function updateBiome(){
  const label=$('biome-info');
  if(!state.status?.biomes){label.textContent='';return;}
  const now=performance.now(),c=state.cam,x=Math.floor(c.x),y=Math.floor(c.y),z=Math.floor(c.z),dim=state.dim;
  const key=[state.gen,dim,x,y,z].join(',');
  if(key===state.biomeKey||now<state.biomeNext)return;
  state.biomeNext=now+500;state.biomeKey=key;
  state.biomeProbe?.abort();
  const ctl=new AbortController();state.biomeProbe=ctl;
  label.textContent='Bioma guardado: consultando…';
  fetch('/api/biome?'+new URLSearchParams({x,y,z,dim}),{signal:ctl.signal})
    .then(r=>{if(!r.ok)throw Error('HTTP '+r.status);return r.json();})
    .then(b=>{
      if(state.biomeProbe!==ctl||state.biomeKey!==key)return;
      if([Math.floor(state.cam.x),Math.floor(state.cam.y),Math.floor(state.cam.z),state.dim].join(',')!==[x,y,z,dim].join(',')){
        state.biomeKey='';return;
      }
      label.textContent=b.status==='ok'?'Bioma guardado: ID '+b.id+' ('+b.format+')':
        'Bioma guardado: '+(b.status==='error'?'error de lectura':'sin datos');
      label.title=b.error||'Identificador de bioma almacenado, sin reinterpretar';
    }).catch(e=>{
      if(state.biomeProbe===ctl&&!ctl.signal.aborted){label.textContent='Bioma guardado: error de consulta';state.biomeKey='';}
    });
}

function updateHud(info, dt) {
  // los fps miden el ritmo real del bucle: reutilizar el frame no cuenta como
  // parón (el rAF sigue a 60 Hz aunque no se repinte)
  state.frames++;
  state.fpsT += dt;
  if (state.fpsT >= 0.5) {
    const measured = state.frames ? Math.round(state.frames / state.fpsT) : 0;
    if (measured) state.fps = measured;
    state.frames = 0;
    state.fpsT = 0;
    // resolución dinámica: solo se adapta si de verdad se estuvo dibujando
    // (parado, el bucle va a 60 Hz sin gastar GPU y no dice nada del coste).
    // Baja en cuanto empeora y sube tras dos medidas buenas seguidas; si
    // bajar la resolución no mejoró los fps, el límite no era el fill-rate
    // (vsync/presentación/CPU): se revierte y se deja de bajar, porque solo
    // empeoraría la nitidez sin ganar fluidez.
    const active = performance.now() - state.lastDrewT < 1200;
    if (measured && active && state.renderer) {
      let scale = state.resScale;
      if (state.resProbe) {
        const gain = measured - state.resProbe.fps;
        if (gain < 4 && scale < state.resProbe.scale) {
          scale = state.resProbe.scale;
          state.resLocked = true;
        }
        state.resProbe = null;
      }
      if (state.resLocked) {
        // no se baja más; solo se intenta recuperar nitidez si va sobrado
        if (state.fps > 52) {
          state.resGood += 1;
          if (state.resGood >= 2) { scale = Math.min(1, scale + 0.1); state.resGood = 0; }
        } else {
          state.resGood = 0;
        }
      } else if (state.fps < 25) {
        state.resProbe = { scale, fps: measured };
        scale -= 0.15;
        state.resGood = 0;
      } else if (state.fps < 38) {
        state.resProbe = { scale, fps: measured };
        scale -= 0.08;
        state.resGood = 0;
      } else if (state.fps > 52) {
        state.resGood += 1;
        if (state.resGood >= 2) { scale += 0.1; state.resGood = 0; }
      } else {
        state.resGood = 0;
      }
      scale = Math.max(0.5, Math.min(1, Math.round(scale * 20) / 20));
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
  updateBiome();
  $('coords').textContent =
    `XYZ ${c.x.toFixed(1)} / ${c.y.toFixed(1)} / ${c.z.toFixed(1)} · ` +
    `${dimensionName(state.dim)} · ${compass(c.yaw)}`;
  const chunk = `${Math.floor(c.x / 16)}, ${Math.floor(c.z / 16)}`;
  const res = state.resScale < 1 ? ` · res ${Math.round(state.resScale * 100)}%` : '';
  const unsupported = [...state.chunks.values()].reduce((n,c) => n + (c.unsupportedLayers || 0),0);
  const decodeErrors = [...state.chunks.values()].reduce((n,c) => n + (c.decodeErrors || 0),0);
  const layerWarning = (unsupported ? ` · capas no representadas: ${unsupported}` : '') + (decodeErrors ? ` · errores de lectura: ${decodeErrors}` : '');
  $('stats').textContent =
    `${state.fps} fps · vel ${state.speed} · chunk ${chunk} · ` +
    `${info.visible}/${info.total} mallas · ${state.entities.length} ent.${res}${layerWarning}${info.lodTriangles?' · LOD aproximado '+info.lodTriangles+' tris':''}`;
}

function drawEntities() {
  // el overlay 2D no necesita 60 fps: rotular entidades es caro en CPU
  const now = performance.now();
  if (now - drawEntities._t < 250) return;
  drawEntities._t = now;
  const width = window.innerWidth;
  const height = window.innerHeight;
  if (!width || !height) return;
  if (overlay.width !== width || overlay.height !== height) {
    overlay.width = width;
    overlay.height = height;
  }
  overlayCtx.clearRect(0, 0, width, height);
  if (!state.showEntities || !state.renderer) {
    if (!overlay.classList.contains('hidden')) overlay.classList.add('hidden');
    return;
  }
  const cam = state.cam;
  const near = [];
  const maxD2 = 60 * 60;
  for (const e of state.entities) {
    if (e.dim !== null && e.dim !== undefined && e.dim !== state.dim) continue;
    const dx = e.x - cam.x, dy = e.y - cam.y, dz = e.z - cam.z;
    const d2 = dx * dx + dy * dy + dz * dz;
    if (d2 > maxD2) continue;
    near.push([Math.sqrt(d2), e]);
  }
  if (!near.length) {
    overlay.classList.add('hidden');
    return;
  }
  near.sort((a, b) => a[0] - b[0]);
  overlayCtx.font = '10px system-ui, sans-serif';
  overlayCtx.textBaseline = 'middle';
  let drawn = 0;
  for (const [dist, e] of near) {
    if (drawn >= 60) break;
    if(state.renderer.entityModelFor(e))continue;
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
  overlay.classList.toggle('hidden', drawn === 0);
}

function resizeOverlay() {
  overlay.width = window.innerWidth;
  overlay.height = window.innerHeight;
  state.renderer?.markResized();
}

// ---------------------------------------------------------------- controles
// Radianes por píxel de movimiento del ratón con sensibilidad 1.0 (0.002 es el
// valor inicial pedido; el deslizador de ajustes lo multiplica de 0.1 a 2).
const MOUSE_SENS = 0.002;
const FINE_AIM = 0.3; // multiplicador con Alt o botón derecho (puntería fina)
let lockSkip = 0;

function lockPointer() {
  const canvas = glCanvas;
  let p;
  // movimiento crudo cuando el navegador lo admite: sin aceleración del
  // sistema, la puntería es idéntica a cualquier velocidad del ratón
  try {
    p = canvas.requestPointerLock({ unadjustedMovement: true });
  } catch {
    p = canvas.requestPointerLock();
  }
  if (p && p.catch) {
    p.catch(() => {
      const fallback = canvas.requestPointerLock();
      if (fallback && fallback.catch) {
        fallback.catch(() => toast('No se pudo capturar el ratón'));
      }
    });
  }
}

function isTyping(el) {
  if (!el) return false;
  const tag = (el.tagName || '').toLowerCase();
  return tag === 'input' || tag === 'textarea' || tag === 'select' || el.isContentEditable;
}

function applyLook(dx, dy, scale = 1) {
  // con zoom el campo de visión se estrecha: la misma sensación exige menos
  // radianes por píxel (si no, apuntar de cerca se vuelve incontrolable)
  const fovScale = Math.max(0.35, Math.tan(state.fov * Math.PI / 360) /
    Math.tan(35 * Math.PI / 180));
  const fine = state.fineAim && !state.zoom ? FINE_AIM : 1;
  const sens = MOUSE_SENS * state.sens * fine * fovScale * scale;
  const next = lookDelta(state.cam.yaw, state.cam.pitch, dx, dy, sens, state.invertY);
  state.cam.yaw = next.yaw; // sin límite: puede dar más de una vuelta
  state.cam.pitch = next.pitch; // acotado justo antes de la vertical
}

// ---------------------------------------------------------- filtro del ratón
// En pointer lock sobre X11, cuando el cursor oculto choca con el borde de la
// ventana el sistema lo recoloca de golpe: llegan deltas enormes (cientos de
// píxeles), sobre todo en las esquinas, que giran la cámara media vuelta. Se
// descartan esos saltos (van en dirección contraria al movimiento real) y se
// acota el total por frame; el movimiento legítimo rápido no se toca.
let pendingLookX = 0;
let pendingLookY = 0;
let moveAvgX = 0;
let moveAvgY = 0;
let moveLastT = 0;

function queueLook(dx, dy, t = performance.now()) {
  if (!dx && !dy) return;
  const dt = moveLastT ? Math.max(1, Math.min(40, t - moveLastT)) : 8;
  moveLastT = t;
  const m = Math.sqrt(dx * dx + dy * dy);
  // un salto mayor que un tercio de la ventana en un solo evento es
  // imposible moviendo la mano: si además va contra la dirección reciente,
  // es la recolocación del cursor y se descarta entero
  const warpMin = Math.max(120, Math.min(innerWidth, innerHeight) * 0.3);
  if (m > warpMin) {
    if (dx * moveAvgX < 0) dx = 0;
    if (dy * moveAvgY < 0) dy = 0;
    if (!dx && !dy) return;
  }
  // tope físico por evento (~20 px/ms es ya un latigazo exagerado)
  const velCap = 20 * dt + 8;
  const m2 = Math.sqrt(dx * dx + dy * dy);
  if (m2 > velCap) { const k = velCap / m2; dx *= k; dy *= k; }
  moveAvgX = moveAvgX * 0.7 + dx * 0.3;
  moveAvgY = moveAvgY * 0.7 + dy * 0.3;
  pendingLookX += dx;
  pendingLookY += dy;
}

function applyPendingLook(dtMs) {
  if (!pendingLookX && !pendingLookY) return;
  let dx = pendingLookX, dy = pendingLookY;
  pendingLookX = 0;
  pendingLookY = 0;
  // tope por frame: una ráfaga de picos no puede girar la cámara en bloque
  const m = Math.sqrt(dx * dx + dy * dy);
  const cap = 12 * Math.max(4, Math.min(50, dtMs)) + 16;
  if (m > cap) { const k = cap / m; dx *= k; dy *= k; }
  applyLook(dx, dy);
}

function resetLookFilter() {
  pendingLookX = 0;
  pendingLookY = 0;
  moveAvgX = 0;
  moveAvgY = 0;
  moveLastT = 0;
}

function setSensitivity(value) {
  state.sens = Math.round(Math.max(0.1, Math.min(2, value)) * 100) / 100;
  const slider = $('mouse-sens');
  if (slider) slider.value = String(Math.round(state.sens * 10));
  const label = $('mouse-sens-val');
  if (label) label.textContent = state.sens.toFixed(1);
  saveSettings();
}

function syncSettingsUI() {
  $('lod-distance').value=String(state.lodRadius);
  $('render-distance').value = String(state.radius);
  $('render-distance-val').textContent = String(state.radius);
  $('move-speed').value = String(state.speed);
  $('move-speed-val').textContent = String(state.speed);
  $('sprint-mult').value = String(state.sprintMult);
  $('sprint-mult-val').textContent = String(state.sprintMult);
  $('mouse-sens').value = String(Math.round(state.sens * 10));
  $('mouse-sens-val').textContent = state.sens.toFixed(1);
  $('move-smooth').checked = state.smooth;
  $('invert-y').checked = state.invertY;
  $('show-entities').checked = state.showEntities;
  $('show-fog').checked = state.fog;
  $('world-lighting').checked=state.lighting;
  $('animate-textures').checked=state.animateTextures;
  $('biome-tint').checked=state.biomeTint;
}

function resetSettings() {
  state.sens = 1;
  state.speed = 2;
  state.sprintMult = 3;
  state.radius = 6;
  state.lodRadius=0;
  state.invertY = false;
  state.smooth = true;
  state.showEntities = true;
  state.entityPreviewStart=null;$('entity-preview').checked=false;state.entityResting=false;$('entity-resting').checked=false;
  state.fog = true;
  if(state.lighting||state.biomeTint){state.lighting=false;state.biomeTint=false;resetChunks();}
  state.animateTextures=false;state.renderer?.stopAnimations();
  state.maxChunks = maxChunksForRadius(state.radius);
  state.scanT = 0;
  saveSettings();
  syncSettingsUI();
  toast('Ajustes restaurados');
}

function resetCamera() {
  if (!state.status) return;
  const spawn = state.status.spawn || { x: 0, y: 80, z: 0 };
  state.cam.x = Number(spawn.x) + 0.5;
  state.cam.y = Number(spawn.y) + 2;
  state.cam.z = Number(spawn.z) + 0.5;
  state.cam.yaw = 0;
  state.cam.pitch = -0.25;
  state.vel[0] = state.vel[1] = state.vel[2] = 0;
  state.fov = 70;
}

function bindViewerUI() {
  const canvas = glCanvas;
  let lastPointerType = 'mouse';
  // contexto WebGL perdido (drivers móviles, memoria): no se puede recuperar
  // sin reinicializar todos los recursos, así que se avisa y se para el bucle
  canvas.addEventListener('webglcontextlost', (e) => {
    e.preventDefault();
    state.running = false;
    toast('Se perdió el contexto WebGL: recarga la página para continuar', 12000);
  });

  canvas.addEventListener('click', () => {
    if (state.pointerLocked) return;
    // en táctil no hay pointer-lock útil: se mira arrastrando
    if (lastPointerType === 'touch') return;
    // tras arrastrar para mirar no se captura el ratón por accidente
    if (state.suppressClick) { state.suppressClick = false; return; }
    lockPointer();
  });
  document.addEventListener('pointerlockchange', () => {
    state.pointerLocked = document.pointerLockElement === canvas;
    canvas.style.cursor = state.pointerLocked ? 'none' : '';
    // oculta también el cursor del sistema sobre el HUD mientras hay captura
    document.body.classList.toggle('locked', state.pointerLocked);
    // los primeros eventos tras capturar suelen traer un salto acumulado
    lockSkip = state.pointerLocked ? 2 : 0;
    resetLookFilter();
    // al liberar (Escape) no deben quedar teclas ni inercia residuales
    if (!state.pointerLocked) releaseKeys();
    updateLockHint();
  });
  document.addEventListener('pointerlockerror', () => {
    // puede ser el primer intento (unadjustedMovement no soportado) y que el
    // fallback sí funcione: solo se avisa si al final no hay captura
    setTimeout(() => {
      if (!document.pointerLockElement) {
        toast('El navegador rechazó la captura del ratón · haz clic de nuevo');
      }
    }, 400);
    updateLockHint();
  });

  // pointerrawupdate llega antes que mousemove (menos latencia) cuando existe
  const lookEvent = ('onpointerrawupdate' in window) ? 'pointerrawupdate' : 'mousemove';
  document.addEventListener(lookEvent, (e) => {
    if (!state.pointerLocked) return;
    if (e.pointerType && e.pointerType !== 'mouse') return;
    if (lockSkip > 0) { lockSkip--; return; }
    // se acumula y filtra; se aplica una vez por frame en el bucle
    queueLook(e.movementX || 0, e.movementY || 0);
  }, { passive: true });

  // mirar arrastrando (táctil o sin pointer lock)
  let dragging = false, dragId = null, lastX = 0, lastY = 0, dragDist = 0;
  canvas.addEventListener('pointerdown', (e) => {
    if (state.pointerLocked) return;
    lastPointerType = e.pointerType || 'mouse';
    dragging = true; dragId = e.pointerId;
    lastX = e.clientX; lastY = e.clientY; dragDist = 0;
    try { canvas.setPointerCapture(e.pointerId); } catch { /* ya liberado */ }
  });
  canvas.addEventListener('pointermove', (e) => {
    if (!dragging || state.pointerLocked) return;
    // si se soltó el botón fuera de la ventana, el arrastre se corta solo
    if (e.pointerId === dragId && e.buttons === 0) { endDrag(); return; }
    const dx = e.clientX - lastX;
    const dy = e.clientY - lastY;
    lastX = e.clientX; lastY = e.clientY;
    dragDist += Math.abs(dx) + Math.abs(dy);
    if (dragDist > 4) state.suppressClick = true;
    // el dedo es menos preciso que el ratón: un poco más de sensibilidad
    applyLook(dx, dy, e.pointerType === 'touch' ? 1.25 : 1);
  });
  function endDrag() {
    dragging = false;
    dragId = null;
    // el clic que sigue al arrastre no debe capturar el ratón; se limpia solo
    // por si el navegador no llega a emitir el clic (cancelación táctil)
    if (state.suppressClick) setTimeout(() => { state.suppressClick = false; }, 300);
  }
  canvas.addEventListener('pointerup', endDrag);
  canvas.addEventListener('pointercancel', endDrag);
  canvas.addEventListener('lostpointercapture', endDrag);

  // botón derecho = puntería fina mientras se mantiene; a nivel de ventana
  // para que soltarlo fuera del canvas no la deje activada
  canvas.addEventListener('contextmenu', (e) => e.preventDefault());
  addEventListener('pointerdown', (e) => { if (e.button === 2) state.fineAim = true; });
  addEventListener('pointerup', (e) => { if (e.button === 2) state.fineAim = false; });

  addEventListener('keydown', (e) => {
    if (isTyping(e.target)) return;
    const key = e.key.toLowerCase();
    if (key === 'control' || key === 'shift') state.sprint = true;
    if (key === 'alt') { state.fineAim = true; e.preventDefault(); }
    if (key === 'z') state.zoom = true;
    if (key === '[' || key === ']') {
      setSensitivity(state.sens + (key === ']' ? 0.05 : -0.05));
      toast(`Sensibilidad ${state.sens.toFixed(2)}`);
    }
    if (['w', 'a', 's', 'd', ' ', 'e', 'q', 'arrowup', 'arrowdown', 'arrowleft', 'arrowright'].includes(key)) {
      state.keys.add(key);
      if (key === ' ' || key.startsWith('arrow')) e.preventDefault();
    }
    if (key === 'r') resetCamera();
    if (e.repeat) return; // los atajos de alternancia no se repiten al mantener
    if (key === 'f') {
      state.fog = !state.fog;
      $('show-fog').checked = state.fog;
      saveSettings();
      toast(state.fog ? 'Niebla activada' : 'Niebla desactivada');
    }
    if (key === 'h' && state.running) {
      state.hudVisible = !state.hudVisible;
      $('hud').classList.toggle('hidden', !state.hudVisible);
      toast(state.hudVisible ? 'HUD visible' : 'HUD oculto · H para mostrarlo');
    }
    if (key === 'escape') {
      $('settings-panel').classList.add('hidden');
      $('goto-panel').classList.add('hidden');
    }
  });
  addEventListener('keyup', (e) => {
    const key = e.key.toLowerCase();
    if (key === 'control' || key === 'shift') state.sprint = false;
    if (key === 'alt') state.fineAim = false;
    if (key === 'z') state.zoom = false;
    if (!isTyping(e.target)) state.keys.delete(key);
  });
  const releaseKeys = () => {
    state.keys.clear();
    state.sprint = false;
    state.fineAim = false;
    state.zoom = false;
    // evita el salto de dt al recuperar el foco tras una pausa
    state.lastT = 0;
  };
  addEventListener('blur', () => { releaseKeys(); resetLookFilter(); });
  addEventListener('focusin', (e) => { if (isTyping(e.target)) releaseKeys(); });
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) { releaseKeys(); resetLookFilter(); }
  });
  // los botones del HUD no deben quedarse con el foco (Space los activaría)
  document.addEventListener('click', (e) => {
    const btn = e.target && e.target.closest && e.target.closest('button');
    if (btn) btn.blur();
  });

  addEventListener('wheel', (e) => {
    if (!state.running) return;
    if (e.target && e.target.closest && e.target.closest('#settings-panel, #goto-panel, #hud-right')) return;
    // sobre el visor la rueda es nuestra: sin esto Ctrl+rueda hace zoom de página
    e.preventDefault();
    if (e.ctrlKey) {
      const radius = Math.max(2, Math.min(12, state.radius + (e.deltaY < 0 ? 1 : -1)));
      if (radius !== state.radius) {
        state.radius = radius;
        state.maxChunks = maxChunksForRadius(radius);
        state.scanT = 0;
        $('render-distance').value = String(radius);
        $('render-distance-val').textContent = String(radius);
        saveSettings();
      }
      return;
    }
    const factor = e.deltaY < 0 ? 1.15 : 1 / 1.15;
    state.speed = Math.round(Math.max(1, Math.min(20, state.speed * factor)) * 10) / 10;
    $('move-speed').value = String(state.speed);
    $('move-speed-val').textContent = String(state.speed);
    saveSettings();
  }, { passive: false });

  $('lod-distance').addEventListener('change',e=>{
    state.lodRadius=Number(e.target.value);saveSettings();
  });
  $('render-distance').addEventListener('input', (e) => {
    state.radius = Number(e.target.value);
    state.maxChunks = maxChunksForRadius(state.radius);
    state.scanT = 0; // fuerza un escaneo con el nuevo radio
    $('render-distance-val').textContent = String(state.radius);
    saveSettings();
  });
  $('move-speed').addEventListener('input', (e) => {
    state.speed = Number(e.target.value);
    $('move-speed-val').textContent = String(state.speed);
    saveSettings();
  });
  $('sprint-mult').addEventListener('input', (e) => {
    state.sprintMult = Number(e.target.value);
    $('sprint-mult-val').textContent = String(state.sprintMult);
    saveSettings();
  });
  $('mouse-sens').addEventListener('input', (e) => {
    state.sens = Number(e.target.value) / 10;
    $('mouse-sens-val').textContent = state.sens.toFixed(1);
    saveSettings();
  });
  $('move-smooth').addEventListener('change', (e) => {
    state.smooth = e.target.checked;
    saveSettings();
  });
  $('invert-y').addEventListener('change', (e) => { state.invertY = e.target.checked; saveSettings(); });
  $('show-entities').addEventListener('change', (e) => { state.showEntities = e.target.checked; saveSettings(); });
  $('entity-preview').addEventListener('change',e=>{state.entityPreviewStart=e.target.checked?performance.now():null;});
  $('entity-resting').addEventListener('change',e=>{state.entityResting=e.target.checked;});
  $('btn-snap').addEventListener('click', () => {
    const url = captureView();
    if (!url) return;
    const a = document.createElement('a');
    a.download = `minecraftvisor-${new Date().toISOString().replace(/[:.]/g, '-')}.png`;
    a.href = url;
    a.click();
  });
  $('animate-textures').addEventListener('change',e=>{state.animateTextures=e.target.checked;if(!state.animateTextures)state.renderer?.stopAnimations();saveSettings();});
  $('biome-tint').addEventListener('change',e=>{state.biomeTint=e.target.checked;saveSettings();resetChunks();});
  $('world-lighting').addEventListener('change',e=>{state.lighting=e.target.checked;saveSettings();resetChunks();});
  $('show-fog').addEventListener('change', (e) => { state.fog = e.target.checked; saveSettings(); });
  $('btn-reset-settings').addEventListener('click', resetSettings);

  // refleja los ajustes guardados en los controles
  syncSettingsUI();

  $('btn-settings').addEventListener('click', () => {
    document.exitPointerLock?.(); // el menú necesita el cursor libre
    $('settings-panel').classList.toggle('hidden');
  });
  $('btn-goto').addEventListener('click', () => {
    document.exitPointerLock?.();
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
    updateLockHint();
  });

  // táctil: d-pad
  const coarse = matchMedia('(pointer: coarse)').matches || 'ontouchstart' in window;
  if (coarse) {
    $('touch-controls').classList.remove('hidden');
    for (const btn of document.querySelectorAll('#touch-controls button')) {
      const key = btn.dataset.key;
      const press = (e) => {
        e.preventDefault();
        // captura del puntero: el botón sigue pulsado aunque el dedo se
        // desplace fuera (antes se soltaba solo con salir del borde)
        try { btn.setPointerCapture(e.pointerId); } catch { /* sin captura */ }
        state.keys.add(key);
        btn.classList.add('on');
      };
      const release = (e) => {
        e.preventDefault();
        state.keys.delete(key);
        btn.classList.remove('on');
      };
      btn.addEventListener('pointerdown', press);
      btn.addEventListener('pointerup', release);
      btn.addEventListener('pointercancel', release);
    }
  }
  addEventListener('resize', resizeOverlay);
  // en móvil la barra del navegador cambia el alto útil sin disparar resize
  window.visualViewport?.addEventListener('resize', resizeOverlay);
}

// ---------------------------------------------------------------- arranque
bindViewerUI();

// API para pruebas automatizadas (CDP) y depuración.
window.__visor = {
  state,
  openWorld,
  openSeed,
  capture: captureView,
  lookFilter: { queue: queueLook, apply: applyPendingLook, reset: resetLookFilter },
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
      stream: {cancelled:state.streamCancelled,remeshed:state.streamRemeshed,remeshGenerated:state.streamRemeshGenerated,skippedUploads:state.streamSkippedUploads,halos:state.streamHalos,haloWordBytes:state.streamHaloBytes,inflight:state.inflight,uploads:state.uploadQueue.length},
      meshes: state.renderer ? state.renderer.chunks.size : 0,
      mesh: state.renderer ? state.renderer.meshStats() : null,
      lod: state.lod?.stats() || null,
      animation:state.renderer?.animationStats()||null,
      render: state.lastInfo,
      unsupportedLayers: [...state.chunks.values()].reduce((n, c) => n + (c.unsupportedLayers || 0), 0),
      decodeErrors: [...state.chunks.values()].reduce((n,c) => n + (c.decodeErrors || 0),0),
      entityModels:state.renderer?.entityModelStats()||null,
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
