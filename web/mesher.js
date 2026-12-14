// Worker de meshing: convierte subchunks Bedrock en mallas de vértices.
import { loadTextureAssets, appearance, voxelShape, variantKey, blockGeometry } from './textures.js';
import { sectionLinks } from './visibility.js';
import { decodeBiomeSampler, decodeColorTable, makeTintSampler } from './biome_tint.js';
import { decodeBinaryChunk } from './chunk_binary.js';
import { makeHalo, haloAt } from './halo.js';
import { blockEmission, buildLightField, lightMultiplier, lightShade } from './lighting.js';

const Y_MIN = -64;
const Y_MAX = 319;
const SECTIONS = (Y_MAX - Y_MIN + 1) / 16; // 24
const CHUNK_VOL = 256 * (Y_MAX - Y_MIN + 1);

// Grupos de material empaquetados en el código de 16 bits: (grupo << 12) | idx
const G_SOLID = 1, G_WATER = 2, G_LAVA = 3, G_LEAVES = 4, G_GLASS = 5, G_ICE = 6,
  G_GEL = 7, G_CROSS = 8;

const chunks = new Map(); // key -> {cx, cz, dim, names, codes, occupied, tiles, tints}
const MAX_CHUNKS = 72; // caché LRU: al volver a una zona no se re-descarga ni re-decodifica
// Espera corta a los vecinos laterales del mismo worker antes de mallar: sin
// ella las caras del borde se emiten por duplicado y nunca se vuelven a cullar.
const WAIT_MS = 300;
const waiting = new Map(); // key -> {ch, gen, waitMask, timer}
const active = new Map(); // requested coordinates, including visible meshes
const halos = new Map(); // perimeter data from other workers, immutable per world generation
const empty = new Set(); // known empty columns satisfy waiting neighbors
const dirty = new Set();
let dirtyTimer = null;
let dirtySince = 0;
const DIRTY_QUIET_MS=60, DIRTY_MAX_MS=180;
function current(key, request) { return active.get(key) === request && request.gen === gen; }
function scheduleNeighbors(cx, cz, dim) {
  // Includes diagonals because ambient occlusion samples corner neighbors.
  for(let dx=-1;dx<=1;dx++) for(let dz=-1;dz<=1;dz++) {
    if (!dx && !dz) continue;
    const key=chunkKey(dim,cx+dx,cz+dz), req=active.get(key);
    if(req?.meshed && chunks.has(key)) dirty.add(key);
  }
  if(!dirty.size) return;
  const now=performance.now();
  if(!dirtySince) dirtySince=now;
  // Debounce arrivals, but never postpone a dirty batch indefinitely.
  const delay=Math.max(0,Math.min(DIRTY_QUIET_MS,DIRTY_MAX_MS-(now-dirtySince)));
  if(dirtyTimer!==null) clearTimeout(dirtyTimer);
  dirtyTimer=setTimeout(flushDirty,delay);
}
function flushDirty() {
  dirtyTimer=null;
  // One remesh per task lets streaming/network events interleave.
  const key=dirty.values().next().value;
  if(key===undefined) {dirtySince=0;return;}
  dirty.delete(key);
  const req=active.get(key), ch=chunks.get(key);
  if(req?.meshed && ch && current(key,req)) meshChunk(ch,req.gen,req.id,true,req.lighting,req.biomeTint);
  if(dirty.size) dirtyTimer=setTimeout(flushDirty,0);
  else dirtySince=0;
}
function trimChunks() {
  // Never evict data underneath an active mesh; it would invalidate border AO
  // and make its neighbors' geometry depend on LRU ordering.
  for(const key of chunks.keys()) {
    if(chunks.size<=MAX_CHUNKS) break;
    if(!active.has(key)) {
      const ch=chunks.get(key);
      let needed=false;
      for(let dx=-1;dx<=1;dx++) for(let dz=-1;dz<=1;dz++)
        if(active.has(chunkKey(ch.dim,ch.cx+dx,ch.cz+dz))) needed=true;
      if(!needed) chunks.delete(key);
    }
  }
  // Prefer to retain any halo referenced by a currently active coordinate.
  for(const [key,h] of halos) {
    if(halos.size<=MAX_CHUNKS*2) break;
    let needed=false;
    for(let dx=-1;dx<=1;dx++) for(let dz=-1;dz<=1;dz++) {
      if(active.has(chunkKey(h.dim,h.cx+dx,h.cz+dz))) needed=true;
    }
    if(!needed) halos.delete(key);
  }
  while(empty.size>MAX_CHUNKS*2) {
    const key=[...empty].find(k=>!active.has(k));
    if(key===undefined) break;
    empty.delete(key);
  }
}

let biomeColors=new Map();
const assetsReady = Promise.all([loadTextureAssets(),fetch('assets/biome-colors.json').then(r=>{if(!r.ok)throw Error('HTTP '+r.status);return r.json();}).then(m=>{biomeColors=decodeColorTable(m);}).catch(()=>{})]).catch((err) => {
  self.postMessage({ type: 'error', message: 'texturas: ' + err.message });
});

function b64ToBuffer(text) {
  const bin = atob(text);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out.buffer;
}

function groupNumber(info) {
  if (info.air) return 0;
  if (info.cross) return G_CROSS;
  if (info.group === 'water') return G_WATER;
  if (info.group === 'lava') return G_LAVA;
  if (info.group === 'leaves') return G_LEAVES;
  if (info.group === 'glass') return G_GLASS;
  if (info.group === 'ice') return G_ICE;
  if (info.group === 'gel') return G_GEL;
  return G_SOLID;
}

// Tablas del orden Bedrock (x·256 + z·16 + y) al orden interno (y·256 + z·16 + x)
// y de desempaquetado de palabras, por número de bits. Se crean una vez.
const CODE_OFF = new Uint16Array(4096);
for (let pos = 0; pos < 4096; pos++) {
  CODE_OFF[pos] = ((pos & 15) << 8) | (((pos >> 4) & 15) << 4) | ((pos >> 8) & 15);
}
const WORD_IDX = [];
const WORD_SHIFT = [];
function unpackTables(bits) {
  let wi = WORD_IDX[bits];
  if (wi) return [wi, WORD_SHIFT[bits]];
  const perWord = Math.floor(32 / bits);
  wi = new Uint16Array(4096);
  const sh = new Uint8Array(4096);
  for (let pos = 0; pos < 4096; pos++) {
    wi[pos] = (pos / perWord) | 0;
    sh[pos] = (pos % perWord) * bits;
  }
  WORD_IDX[bits] = wi;
  WORD_SHIFT[bits] = sh;
  return [wi, sh];
}

// --------------------------------------------------------- estados de bloque
// Bedrock mezcla nombres antiguos (weirdo_direction, direction) y nuevos
// (minecraft:cardinal_direction, minecraft:vertical_half) según la versión.
function stateNum(s, ...keys) {
  for (const k of keys) {
    const v = s[k];
    if (v === undefined || v === null || v === '') continue;
    if (v === true) return 1;
    if (v === false) return 0;
    const n = Number(v);
    if (Number.isFinite(n)) return n;
  }
  return -1;
}

function stateStr(s, ...keys) {
  for (const k of keys) {
    const v = s[k];
    if (typeof v === 'string' && v) return v.toLowerCase();
  }
  return '';
}

// Dirección propia: 0 +x (este), 1 -x (oeste), 2 +z (sur), 3 -z (norte).
const CARDINAL_DIR = { east: 0, west: 1, south: 2, north: 3 };
function cardinalDir(s) {
  const v = stateStr(s, 'minecraft:cardinal_direction', 'cardinal_direction');
  return v in CARDINAL_DIR ? CARDINAL_DIR[v] : -1;
}

// `direction` genérico de Bedrock: 0 sur, 1 oeste, 2 norte, 3 este.
const GENERIC_DIR = [2, 1, 3, 0];
function genericDir(s) {
  const n = stateNum(s, 'direction');
  return n >= 0 ? GENERIC_DIR[n & 3] : -1;
}

// `facing_direction`: 0 abajo, 1 arriba, 2 norte, 3 sur, 4 oeste, 5 este.
// Es la dirección hacia la que MIRA el bloque, así que se adhiere al lado
// contrario (una escalera de mano que mira al norte está en una pared al sur).
// Devuelve el lado de adhesión (0-3 lateral, 4 abajo, 5 arriba).
const FACING_SIDE = [5, 4, 2, 3, 0, 1];
function facingSide(s, key) {
  const n = stateNum(s, key || 'facing_direction');
  return n >= 0 && n < 6 ? FACING_SIDE[n] : -1;
}

function dirAxis(d) { return d === 0 || d === 1 ? 0 : d === 2 || d === 3 ? 2 : -1; }
function dirSign(d) { return d === 0 || d === 2 ? 1 : -1; }

function mkShape(kind, extra) {
  const shape = { k: kind };
  if (extra) Object.assign(shape, extra);
  shape.key = kind + ':' + Object.keys(shape).filter((k) => k !== 'key' && k !== 'k')
    .map((k) => shape[k]).join(',');
  return shape;
}

// Geometría oficial (JSON del resource pack) de un bloque, si existe. El
// estado elige la variante conocida: cama (cabecera/pies) y seta (grande/
// pequeña); el carámbano usa siempre la base.
function geometryForBlock(key, s) {
  if (key === 'icicle') {
    const id = 'minecraft:geometry.icicle_base';
    return blockGeometry(id) ? id : null;
  }
  if (key === 'straw_bed') {
    const head = stateNum(s, 'head_piece_bit') === 1 ||
      stateNum(s, 'upper_block_bit') === 1;
    const id = head ? 'minecraft:geometry.straw_bed_head'
      : 'minecraft:geometry.straw_bed_foot';
    return blockGeometry(id) ? id : null;
  }
  if (key === 'shelf_mushroom') {
    const large = stateStr(s, 'size') === 'large' || stateNum(s, 'large') === 1;
    const id = large ? 'minecraft:geometry.shelf_mushroom_large'
      : 'minecraft:geometry.shelf_mushroom_small';
    return blockGeometry(id) ? id : null;
  }
  return null;
}

// Formas parciales: null = cubo completo; el resto, un descriptor con los
// estados que necesita el emisor (dirección, apertura, mitad, conexiones...).
function shapeOf(name, states) {
  const key = name.replace(/^minecraft:/, '');
  const s = states || {};
  // Los pocos bloques cuya geometría oficial viene como JSON en el resource
  // pack (el resto de modelos del juego están compilados en el binario).
  const geo = geometryForBlock(key, s);
  if (geo) return mkShape('geo', { id: geo });
  if (key.includes('slab')) {
    const half = stateStr(s, 'minecraft:vertical_half', 'vertical_half');
    if (key.includes('double') || half === 'double') return null; // losa doble = cubo
    const top = half === 'top' || stateNum(s, 'top_slot_bit') === 1;
    return mkShape(top ? 'slab_top' : 'slab_bottom');
  }
  if (key.includes('stairs')) {
    const up = stateNum(s, 'upside_down_bit', 'minecraft:upside_down_bit') === 1;
    let dir = stateNum(s, 'weirdo_direction');
    if (dir < 0) dir = cardinalDir(s);
    if (dir < 0) dir = genericDir(s);
    if (dir < 0) dir = 0;
    const corner = stateStr(s, 'corner', 'minecraft:corner') || 'none';
    return mkShape(up ? 'stairs_top' : 'stairs_bottom', { dir: dir & 3, corner });
  }
  if (/(^|_)door$/.test(key)) {
    const upper = stateNum(s, 'upper_block_bit') === 1;
    const open = stateNum(s, 'open_bit') === 1;
    const hinge = stateNum(s, 'door_hinge_bit') === 1;
    let dir = cardinalDir(s);
    if (dir < 0) dir = genericDir(s);
    if (dir < 0) dir = 2;
    return mkShape('door', { upper, open, hinge, dir });
  }
  if (/_trapdoor$/.test(key) || key === 'trapdoor') {
    const open = stateNum(s, 'open_bit') === 1;
    const top = stateNum(s, 'upside_down_bit') === 1;
    let dir = cardinalDir(s);
    if (dir < 0) dir = genericDir(s);
    if (dir < 0) dir = 0;
    return mkShape('trapdoor', { open, top, dir });
  }
  if (/_fence_gate$/.test(key) || key === 'fence_gate') {
    const open = stateNum(s, 'open_bit') === 1;
    let dir = cardinalDir(s);
    if (dir < 0) dir = genericDir(s);
    if (dir < 0) dir = 0;
    return mkShape('gate', { open, dir });
  }
  if (/_fence$/.test(key) || key === 'fence' || key === 'nether_brick_fence') {
    return mkShape('fence');
  }
  if (/_wall$/.test(key) || key === 'cobblestone_wall') {
    const names = ['east', 'west', 'south', 'north'];
    const conn = [-1, -1, -1, -1];
    for (let i = 0; i < 4; i++) {
      const v = stateStr(s, 'wall_connection_type_' + names[i]);
      conn[i] = v === 'tall' ? 2 : v === 'short' ? 1 : v === 'none' ? 0 : -1;
    }
    const post = stateNum(s, 'wall_post_bit') === 1;
    return mkShape('wall', { conn, post });
  }
  if (/_pane$/.test(key) || key === 'glass_pane') return mkShape('pane');
  if (/_bars$/.test(key) || key === 'iron_bars') return mkShape('bars');
  if (/(^|_)torch$/.test(key)) {
    const f = stateStr(s, 'torch_facing_direction');
    const side = f && f !== 'top' && f !== 'unknown' && f in CARDINAL_DIR
      ? CARDINAL_DIR[f] : -1;
    return mkShape('torch', { side });
  }
  if (key === 'ladder') return mkShape('ladder', { side: facingSide(s) });
  if (/_button$/.test(key) || key === 'button') {
    return mkShape('button', { side: facingSide(s),
      pressed: stateNum(s, 'button_pressed_bit') === 1 });
  }
  if (key === 'lever') {
    let side = facingSide(s);
    if (side < 0) {
      // versiones nuevas: lever_direction = "up_east_west", "north", ...
      const ld = stateStr(s, 'lever_direction');
      if (ld.startsWith('up')) side = 4;
      else if (ld.startsWith('down')) side = 5;
      else if (ld.startsWith('north')) side = 2;
      else if (ld.startsWith('south')) side = 3;
      else if (ld.startsWith('east')) side = 1;
      else if (ld.startsWith('west')) side = 0;
    }
    return mkShape('lever', { side, on: stateNum(s, 'open_bit') === 1 });
  }
  if (/_pressure_plate$/.test(key) || key === 'pressure_plate') return mkShape('plate');
  if (key === 'snow_layer') {
    const h = Math.max(0, Math.min(7, stateNum(s, 'height')));
    return mkShape('snow', { h: (h + 1) / 8 });
  }
  if (/_carpet$/.test(key) || key === 'carpet') return mkShape('carpet');
  if (/_rail$/.test(key) || key === 'rail') return mkShape('rail');
  if (/(^|_)bed$/.test(key)) {
    let dir = cardinalDir(s);
    if (dir < 0) dir = genericDir(s);
    return mkShape('bed', { dir, head: stateNum(s, 'head_piece_bit') === 1 });
  }
  if (/(^|_)chest$/.test(key)) {
    let dir = cardinalDir(s);
    if (dir < 0) dir = facingSide(s);
    return mkShape('chest', { dir });
  }
  if (key === 'cactus') return mkShape('cactus');
  if (/(^|_)shulker_box$/.test(key)) return mkShape('shulker');
  if (key === 'frame' || key === 'glow_frame') {
    return mkShape('frame', { side: facingSide(s) });
  }
  if (key === 'dragon_egg') return mkShape('dragon_egg');
  if (key === 'slime' || key === 'honey_block') {
    return mkShape('inset', { amount: key === 'honey_block' ? 1 : 3 });
  }
  if (key === 'chiseled_bookshelf') {
    return mkShape('bookshelf', { books: stateNum(s, 'books_stored') });
  }
  if (key === 'beacon') return mkShape('beacon');
  if (key === 'dried_ghast') return mkShape('ghast');
  if (key === 'end_portal') return mkShape('end_portal');
  if (key === 'portal') {
    return mkShape('portal', { axis: stateStr(s, 'portal_axis') || stateStr(s, 'axis') || 'x' });
  }
  if (key === 'enchanting_table') return mkShape('enchant');
  if (/_hanging_sign$/.test(key)) {
    return mkShape('hanging_sign', {
      wall: /_wall_hanging_sign$/.test(key),
      dir: facingSide(s, 'facing_direction'),
      attached: stateNum(s, 'attached_bit') === 1,
      hanging: stateNum(s, 'hanging') === 1,
    });
  }
  if (/_sign$/.test(key) || key === 'sign') {
    return mkShape('sign', {
      wall: /_wall_sign$/.test(key) || key === 'wall_sign',
      dir: facingSide(s, 'facing_direction'),
    });
  }
  if (key === 'flower_pot') return mkShape('pot');
  if (/(^|_)candle_cake$/.test(key)) {
    return mkShape('voxel', { name: 'minecraft:candle_cake' });
  }
  if (key === 'cake') {
    const bite = Math.max(0, Math.min(6, stateNum(s, 'bite_counter')));
    return mkShape('voxel', { name: `minecraft:cake_bites_${bite}` });
  }
  if (key === 'lily_pad' || key === 'waterlily') return mkShape('pad');
  if (key === 'redstone_wire') return mkShape('wire');  if (/_repeater$/.test(key) || /_comparator$/.test(key) ||
    key === 'repeater' || key === 'comparator') {
    const dir = cardinalDir(s);
    if (/comparator/.test(key)) {
      return mkShape('comparator', { dir: dir < 0 ? 0 : dir,
        subtract: stateNum(s, 'output_subtract_bit') === 1 });
    }
    return mkShape('repeater', { dir: dir < 0 ? 0 : dir,
      delay: Math.max(0, Math.min(3, stateNum(s, 'repeater_delay'))) });
  }
  if (/^daylight_detector/.test(key)) return mkShape('daylight');
  // --- piezas decorativas, mobiliario y utilidades
  if (key === 'vine' || key === 'glow_lichen' || key === 'sculk_vein' ||
    /_coral_fan$/.test(key) || key === 'coral_fan' || /_wall_fan$/.test(key) ||
    key === 'coral_fan_dead' || /^coral_fan_hang/.test(key)) {
    return mkShape('wall_plant');
  }
  if (key === 'bamboo') {
    return mkShape('bamboo', {
      thick: stateStr(s, 'bamboo_stalk_thickness') === 'thick',
    });
  }
  if (key === 'chain' || /_chain$/.test(key)) return mkShape('post', { w: 2 / 16 });
  if (key === 'end_rod') {
    return mkShape('rod', { facing: stateNum(s, 'facing_direction'), light: 0 });
  }
  if (/(^|_)lightning_rod$/.test(key)) {
    return mkShape('rod', { facing: stateNum(s, 'facing_direction'), light: 1 });
  }
  if (key === 'lantern' || key === 'soul_lantern' || /_lantern$/.test(key)) return mkShape('lantern');
  if (key === 'hopper') return mkShape('hopper');
  if (key.includes('cauldron')) return mkShape('basin');
  if (key === 'composter') {
    const level = stateNum(s, 'composter_fill_level');
    return mkShape('voxel', {
      name: level >= 1 ? `minecraft:composter_level_${Math.min(7, level)}` : 'minecraft:composter',
    });
  }
  if (key === 'anvil' || /_anvil$/.test(key)) return mkShape('voxel', { name: 'minecraft:anvil' });
  if (key === 'brewing_stand') return mkShape('brewing');
  if (key === 'bell') {
    const att = stateStr(s, 'attachment');
    return att ? mkShape('voxel', { name: 'minecraft:bell_attachment_' + att }) : mkShape('bell');
  }
  if (key === 'grindstone') return mkShape('voxel', { name: 'minecraft:grindstone' });
  if (key === 'stonecutter') return mkShape('stonecutter');
  if (key === 'loom') return mkShape('loom');
  if (key === 'campfire' || key === 'soul_campfire' || /_campfire$/.test(key)) return mkShape('campfire');
  if (key === 'candle' || /_candle$/.test(key)) {
    const n = stateNum(s, 'candles');
    return mkShape('candle', { count: n >= 0 ? n : stateNum(s, 'cluster_count') });
  }
  if (key === 'sea_pickle') return mkShape('pickle', { count: stateNum(s, 'cluster_count') });
  if (key === 'turtle_egg') {
    const v = stateStr(s, 'turtle_egg_count');
    const count = { one_egg: 1, two_egg: 2, three_egg: 3, four_egg: 4 }[v] || 1;
    return mkShape('egg', { h: 7 / 16, w: 6 / 16, count });
  }
  if (key === 'sniffer_egg') return mkShape('egg', { h: 14 / 16, w: 8 / 16 });
  if (key === 'frog_spawn') return mkShape('pad');
  if (key === 'pointed_dripstone') return mkShape('dripstone', { thick: stateStr(s, 'dripstone_thickness') });
  if (key === 'piston_head') return mkShape('piston_head');
  if (key === 'tripwire_hook') return mkShape('hook');
  if (key === 'lectern') return mkShape('voxel', { name: 'minecraft:lectern' });
  if (key === 'big_dripleaf') {
    const tiltName = stateStr(s, 'big_dripleaf_tilt');
    const tilt = tiltName === 'full' ? 2 : tiltName === 'partial' ? 1 : stateNum(s, 'big_dripleaf_tilt');
    const suffix = tilt === 2 ? '_tilt_full' : tilt === 1 ? '_tilt_partial' : '';
    return mkShape('voxel', { name: 'minecraft:big_dripleaf' + suffix });
  }
  if (key === 'heavy_core') return mkShape('voxel', { name: 'minecraft:heavy_core' });
  if (/(^|_)shelf$/.test(key)) {
    const dir = cardinalDir(s);
    return mkShape('voxel', { name: 'minecraft:shelf_facing_' + ['east', 'west', 'south', 'north'][dir < 0 ? 3 : dir] });
  }
  if (key === 'end_portal_frame') {
    const eye = stateNum(s, 'end_portal_eye_bit') === 1;
    return mkShape('voxel', { name: eye ? 'minecraft:end_portal_frame_eye' : 'minecraft:box_16x13x16' });
  }
  if (key === 'farmland' || key === 'dirt_path' || key === 'grass_path') {
    return mkShape('voxel', { name: 'minecraft:box_16x15x16' });
  }
  if (key === 'soul_sand') return mkShape('voxel', { name: 'minecraft:box_16x14x16' });
  if (key === 'decorated_pot') return mkShape('pot_block');
  if (key === 'scaffolding') return mkShape('scaffold');
  if (key === 'banner' || /_banner$/.test(key)) return mkShape('banner', { side: facingSide(s) });
  if (key === 'head' || key === 'skull' || /_head$/.test(key) || /_skull$/.test(key)) {
    const card = { 2: 'north', 3: 'south', 4: 'west', 5: 'east' }[stateNum(s, 'facing_direction')];
    if (card) {
      const nm = (key.includes('piglin') ? 'minecraft:piglin_wall_head_facing_'
        : 'minecraft:wall_head_facing_') + card;
      if (voxelShape(nm)) return mkShape('voxel', { name: nm });
    }
    return mkShape('head');
  }
  if (key === 'conduit') return mkShape('conduit');
  if (/_amethyst_cluster$/.test(key) || key === 'amethyst_cluster' ||
    /_amethyst_bud$/.test(key)) return mkShape('cross');
  if (key === 'pink_petals' || key === 'leaf_litter') {
    return mkShape('ground', { count: stateNum(s, 'growth') });
  }
  if (key === 'azalea' || key === 'flowering_azalea') return mkShape('bush');
  if (key === 'cocoa') {
    return mkShape('cocoa', { age: stateNum(s, 'age'), dir: cardinalDir(s) });
  }
  if (/^cave_vines/.test(key) || key === 'web' || key === 'fire' ||
    key === 'soul_fire' || key === 'reeds' || key === 'coral') {
    return mkShape('cross');
  }
  const upper = stateNum(s, 'upper_block_bit');
  if (upper >= 0) return mkShape('cross', { upper });
  return null;
}

// Eje de un tronco (0 ninguna, 1 X, 2 Y, 3 Z): los anillos van en las caras
// perpendiculares a su eje, no siempre arriba.
function axisOf(name, states) {
  const key = name.replace(/^minecraft:/, '');
  if (!/(_log$|_wood$|_stem$|_hyphae$|bamboo_block$)/.test(key)) return 0;
  const s = states || {};
  const axis = s.pillar_axis || s['minecraft:pillar_axis'];
  return axis === 'x' ? 1 : axis === 'z' ? 3 : 2;
}

// Categoría de conexión (vallas, muros, paneles): solo importa entre iguales.
function categoryOf(key) {
  if (/_fence_gate$/.test(key)) return 5;
  if (/_fence$/.test(key) || key === 'fence') return 1;
  if (/_wall$/.test(key) || key === 'cobblestone_wall') return 2;
  if (/_pane$/.test(key) || key === 'glass_pane') return 3;
  if (/_bars$/.test(key) || key === 'iron_bars') return 4;
  if (key === 'vine' || key === 'glow_lichen') return 6;
  if (/_coral_fan$/.test(key) || key === 'coral_fan') return 7;
  if (key === 'sculk_vein') return 8;
  return 0;
}

// Máscara de caras que un bloque tapa por completo (para cullear al vecino):
// un cubo tapa las 6, una losa inferior solo su cara de abajo, etc.
const FACE_OPPOSITE = [1, 0, 3, 2, 5, 4];
function coverOf(shape, info) {
  if (!info.opaque) return 0;
  if (!shape) return 63;
  if (shape.k === 'slab_bottom' || shape.k === 'stairs_bottom') return 1 << 3;
  if (shape.k === 'slab_top' || shape.k === 'stairs_top') return 1 << 2;
  return 0;
}

function decodeChunk(msg) {
  const names = ['minecraft:air'];
  const nameIndex = new Map([['minecraft:air', 0]]);
  const paletteCode = [0];
  const keys = ['air'];
  const shapes = [null];
  const axes = [0];
  const emission = [0];
  const liquidHeights = [16]; // fixed-point sixteenths; state-less procedural water remains full
  const full = [0]; // 1 = cubo opaco completo (para el grafo de visibilidad)
  const cover = [0]; // máscara de caras tapadas por completo
  const cat = [0]; // categoría de conexión (valla, muro, panel...)
  const cut = [0]; // 1 = su textura necesita descarte alfa (cutout)
  const airFlag = [1];
  const infos = []; // info de apariencia por índice de paleta
  const codes = new Uint16Array(CHUNK_VOL);
  const occupied = new Uint8Array(SECTIONS);
  const overlays = new Map(); // overlapping non-air storage layers, by section
  for (const sec of msg.sections || []) {
    const cy = sec.cy | 0;
    if (cy < -4 || cy > 19) continue;
    const storages = Array.isArray(sec.storages) && sec.storages.length ? sec.storages : [sec];
    for (let layer = 0; layer < storages.length; layer++) {
      const storage = storages[layer];
      const palette = storage.palette || [];
      const local = new Array(palette.length);
      let hasSolid = false;
      for (let i = 0; i < palette.length; i++) {
        const nm = palette[i].name || 'minecraft:air';
        const shape = shapeOf(nm, palette[i].states);
        const orient = axisOf(nm, palette[i].states);
        const depth = /^(minecraft:)?(water|flowing_water|lava|flowing_lava|bubble_column)$/.test(nm)
          ? stateNum(palette[i].states || {},'liquid_depth','minecraft:liquid_depth') : -1;
        const emitted=blockEmission(nm,palette[i].states);
        const cacheKey = nm + '#' + (shape ? shape.key : '') + '#' + orient +
          '#' + variantKey(nm, palette[i].states) + '#' + depth + '#' + emitted;
        let idx = nameIndex.get(cacheKey);
        if (idx === undefined) {
          idx = names.length;
          if (idx >= 4096) throw Error("chunk palette exceeds packed index capacity");
          names.push(nm);
          keys[idx] = nm.replace(/^minecraft:/, '');
          nameIndex.set(cacheKey, idx);
          shapes[idx] = shape;
          axes[idx] = orient;
          emission[idx]=emitted;
          liquidHeights[idx] = depth >= 0 && depth < 8 ? Math.max(1,Math.round((8-depth)*16/9)) : 16;
          const info = appearance(nm, palette[i].states);
          infos[idx] = info;
          full[idx] = info.opaque && !shape ? 1 : 0;
          cover[idx] = coverOf(shape, info);
          cat[idx] = categoryOf(nm.replace(/^minecraft:/, ''));
          cut[idx] = (!info.air && (info.cross || info.alpha < 1 ||
            info.group === 'leaves' || info.group === 'glass' ||
            info.group === 'ice' || info.group === 'gel')) ? 1 : 0;
          airFlag[idx] = info.air ? 1 : 0;
          paletteCode[idx] = info.air ? 0 : (groupNumber(info) << 12) | idx;
        }
        local[i] = idx;
        if (!airFlag[idx]) hasSolid = true;
      }
      if (!hasSolid) continue;
      occupied[cy + 4] = 1;
      const base = layer === 0 ? (cy + 4) * 4096 : 0;
      const output = layer === 0 ? codes : new Uint16Array(4096);
      const bits = storage.bits | 0;
      if (bits === 0 || palette.length <= 1) {
        const code = paletteCode[local[0]];
        if (code) for (let pos = 0; pos < 4096; pos++) output[base + CODE_OFF[pos]] = code;
      } else {
        const words = storage.words instanceof Uint32Array ? storage.words : new Uint32Array(b64ToBuffer(storage.words));
        const [wi, sh] = unpackTables(bits);
        const mask = (1 << bits) - 1;
        for (let pos = 0; pos < 4096; pos++) {
          const p = (words[wi[pos]] >>> sh[pos]) & mask;
          // Bedrock indexa con Y como componente rápida: pos = x·256 + z·16 + y.
          output[base + CODE_OFF[pos]] = paletteCode[local[p] || 0];
        }
      }
      if (layer > 0) {
        const target = (cy + 4) * 4096;
        let overlap = false;
        for (let pos = 0; pos < 4096; pos++) {
          if (!output[pos]) continue;
          if (!codes[target + pos]) { codes[target + pos] = output[pos]; output[pos] = 0; }
          else overlap = true;
        }
        if (overlap) {
          if (!overlays.has(cy + 4)) overlays.set(cy + 4, []);
          overlays.get(cy + 4).push(output);
        }
      }
    }
  }
  // tablas por índice de paleta: tiles (top, side, bottom) y tints (9 floats)
  const n = names.length;
  const tiles = new Int16Array(n * 3);
  const tints = new Float32Array(n * 9);
  const tintPacked = new Uint32Array(n * 3);
  const biomeKinds=new Array(n),biomeMasks=new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    const info = infos[i] || appearance(names[i]);
    biomeKinds[i]=info.biomeKind;biomeMasks[i]=info.tintMask;
    tiles[i * 3] = Math.max(0, info.tiles[0]);
    tiles[i * 3 + 1] = Math.max(0, info.tiles[1]);
    tiles[i * 3 + 2] = Math.max(0, info.tiles[2]);
    for (let f = 0; f < 3; f++) {
      const tint = info.tints[f] || [1, 1, 1];
      tints[i * 9 + f * 3] = tint[0];
      tints[i * 9 + f * 3 + 1] = tint[1];
      tints[i * 9 + f * 3 + 2] = tint[2];
      const r = Math.round(tint[0] * 255) & 255;
      const g = Math.round(tint[1] * 255) & 255;
      const b = Math.round(tint[2] * 255) & 255;
      tintPacked[i * 3 + f] = r | (g << 8) | (b << 16);
    }
  }
  return { cx: msg.cx, cz: msg.cz, dim: msg.dim | 0, decodeErrors: msg.decode_errors || [], names, keys, codes, occupied, overlays, tiles, tints, tintPacked, biomeKinds,biomeMasks,biomeAt:decodeBiomeSampler(msg.biomes), shapes, axes, full, cover, cat, cut, liquidHeights, emission };
}

function chunkKey(dim, cx, cz) { return dim + ':' + cx + ',' + cz; }

// Contexto de lectura de un chunk para mallar: acceso rápido dentro del chunk
// y a través de sus 8 vecinos (ya resueltos, sin concatenar claves por acceso).
function makeReadCtx(ch) {
  const codes = ch.codes;
  const nbr = new Array(9);
  for (let ix = -1; ix <= 1; ix++) {
    for (let iz = -1; iz <= 1; iz++) {
      nbr[(ix + 1) * 3 + (iz + 1)] = ix === 0 && iz === 0
        ? ch : (() => {
          const key=chunkKey(ch.dim,ch.cx+ix,ch.cz+iz);
          return chunks.get(key) || halos.get(key)?.halo || null;
        })();
    }
  }
  // Palettes belong to their chunk. Translate neighbor codes into a temporary
  // context namespace; keep the compact 16-bit on-disk/cache representation.
  const fields = ['full', 'cover', 'cat', 'shapes', 'keys', 'liquidHeights','emission'];
  const meta = Object.fromEntries(fields.map(f => [f, Array.from(ch[f])]));
  const offsets = nbr.map(t => {
    if (!t || t === ch) return 0;
    const offset = meta.keys.length;
    for (const f of fields) for (const value of t[f]) meta[f].push(value);
    return offset;
  });
  const translate = (code, offset) => code ? ((code >>> 12) << 16) | (offset + (code & 4095)) : 0;
  const at = (ax, ay, az) => {
    if (ay < Y_MIN || ay > Y_MAX) return 0;
    if (ax >= 0 && ax < 16 && az >= 0 && az < 16) {
      return translate(codes[(ay - Y_MIN) * 256 + (az << 4) + ax], 0);
    }
    const i = (ax < 0 ? 0 : ax > 15 ? 2 : 1) * 3 + (az < 0 ? 0 : az > 15 ? 2 : 1);
    const t = nbr[i];
    if(!t) return 0;
    const lx=(ax+16)&15, lz=(az+16)&15, ly=ay-Y_MIN;
    return translate(t.perimeter ? haloAt(t,lx,ly,lz) : t.codes[ly*256+(lz<<4)+lx],offsets[i]);
  };
  return { at, tiles: ch.tiles, tintPacked: ch.tintPacked, cut: ch.cut,
    ...meta, axes: ch.axes };
}

// ---------------------------------------------------------------- buffers
// Vértice empaquetado en 3 uint32 (12 bytes):
//   [0] posición: x+1 (9 bits, 1/16 bloque) | z+1 (9 bits) | y+64 (13 bits)
//   [1] uv: tile (12 bits) | u (4) | v (4) | shade (8)
//   [2] tinte rgb (8 bits por canal)
// Los índices no se guardan: todo quad usa 0,1,2, 0,2,3 sobre su base, así que
// un único buffer de índices compartido sirve para todos los chunks.
class MeshBuf {
  constructor(capacity = 8192) {
    this.verts = new Uint32Array(capacity * 3);
    this.nv = 0;
  }

  _growV() {
    const next = new Uint32Array(this.verts.length * 2);
    next.set(this.verts);
    this.verts = next;
  }

  vertex(x, y, z, tile, u, v, shade, r, g, b) {
    let p = this.nv * 3;
    if (p + 3 > this.verts.length) this._growV();
    const a = this.verts;
    const xi = Math.round(x * 16);
    const yi = Math.round((y + 64) * 16);
    const zi = Math.round(z * 16);
    const shadeB = Math.max(0, Math.min(255, Math.round(shade * 255)));
    a[p] = (xi + 16) | ((zi + 16) << 9) | (yi << 18);
    a[p + 1] = (tile < 0 ? 0 : tile) | (Math.round(u * 15) << 12) |
      (Math.round(v * 15) << 16) | (shadeB << 20);
    a[p + 2] = (Math.round(r * 255) & 255) | ((Math.round(g * 255) & 255) << 8) |
      ((Math.round(b * 255) & 255) << 16);
    this.nv++;
  }

  // Ruta rápida: coordenadas ya en 1/16 de bloque, uv+sombra y color empaquetados.
  vertexP(xi, yi, zi, uvShade, color) {
    let p = this.nv * 3;
    if (p + 3 > this.verts.length) this._growV();
    const a = this.verts;
    a[p] = (xi + 16) | ((zi + 16) << 9) | (yi << 18);
    a[p + 1] = uvShade;
    a[p + 2] = color;
    this.nv++;
  }

  finish() {
    const vertices = this.verts.slice(0, this.nv * 3);
    return { vertices, quads: this.nv / 4, it: this.nv <= 65536 ? 0 : 1 };
  }
}

// Une la geometría opaca y la de recorte en un único buffer: primero los
// quads opacos y al final los cutout, para dibujar cada rango con su shader.
function finishPair(opaque, cut) {
  const ov = opaque.nv * 3;
  const cv = cut.nv * 3;
  const total = ov + cv;
  const vertices = new Uint32Array(total);
  vertices.set(opaque.verts.subarray(0, ov));
  vertices.set(cut.verts.subarray(0, cv), ov);
  return { vertices, quads: total / 12, cutout: cut.nv / 4, it: total / 3 <= 65536 ? 0 : 1 };
}

// Un worker malla un chunk cada vez: estos buffers crecen al máximo necesario
// y se reutilizan, en vez de reservar tres arrays grandes por chunk.
const POOL_SOLID = new MeshBuf(16384);
const POOL_CUT = new MeshBuf(4096);
const POOL_LIQUID = new MeshBuf(4096);

// ---------------------------------------------------------------- caras
const FACES = [
  { axis: 0, sign: 1, shade: 0.72, kind: 1 },
  { axis: 0, sign: -1, shade: 0.72, kind: 1 },
  { axis: 1, sign: 1, shade: 1.0, kind: 0 },
  { axis: 1, sign: -1, shade: 0.48, kind: 2 },
  { axis: 2, sign: 1, shade: 0.86, kind: 1 },
  { axis: 2, sign: -1, shade: 0.86, kind: 1 },
];
const TANGENTS = [[1, 2], [0, 2], [0, 1]];
const AO_LEVELS = [0.55, 0.7, 0.85, 1.0];
// esquinas en orden CCW visto desde fuera: [o1, o2] por vértice
const CORNERS_CCW = [0, 0, 1, 0, 1, 1, 0, 1];
const CORNERS_CW = [0, 1, 1, 1, 1, 0, 0, 0];

// Tablas precalculadas por cara: offsets de esquina (1/16 de bloque), bits de
// uv, sombra por nivel de AO, posición de las 8 muestras de AO y qué muestra
// usa cada esquina. El bucle por bloque solo indexa tablas, sin ramas.
const FACE_OFF = new Int16Array(6 * 4 * 3);
const FACE_UV = new Uint32Array(6 * 4);
const FACE_SHADE = new Uint8Array(6 * 4);
const FACE_AO_OFF = new Int8Array(6 * 9 * 3);
const FACE_AO_IDX = new Uint16Array(6 * 4);
const AO_SCRATCH = new Uint8Array(9);

for (let f = 0; f < 6; f++) {
  const { axis, sign, shade } = FACES[f];
  const ta = TANGENTS[axis][0];
  const tb = TANGENTS[axis][1];
  const flip = axis === 0 ? sign < 0 : axis === 1 ? sign > 0 : sign < 0;
  const corners = flip ? CORNERS_CW : CORNERS_CCW;
  for (let ao = 0; ao < 4; ao++) {
    FACE_SHADE[f * 4 + ao] = Math.round(shade * AO_LEVELS[ao] * 255);
  }
  const nx = axis === 0 ? sign : 0;
  const ny = axis === 1 ? sign : 0;
  const nz = axis === 2 ? sign : 0;
  for (let a = -1; a <= 1; a++) {
    for (let b = -1; b <= 1; b++) {
      const k = (a + 1) * 3 + (b + 1);
      FACE_AO_OFF[f * 27 + k * 3] = nx + (ta === 0 ? a : tb === 0 ? b : 0);
      FACE_AO_OFF[f * 27 + k * 3 + 1] = ny + (ta === 1 ? a : tb === 1 ? b : 0);
      FACE_AO_OFF[f * 27 + k * 3 + 2] = nz + (ta === 2 ? a : tb === 2 ? b : 0);
    }
  }
  for (let c = 0; c < 4; c++) {
    const o1 = corners[c * 2];
    const o2 = corners[c * 2 + 1];
    const d1 = o1 ? 1 : -1;
    const d2 = o2 ? 1 : -1;
    const k1 = (d1 + 1) * 3 + 1;
    const k2 = 3 + (d2 + 1);
    const kc = (d1 + 1) * 3 + (d2 + 1);
    FACE_AO_IDX[f * 4 + c] = (k1 << 8) | (k2 << 4) | kc;
    FACE_OFF[f * 12 + c * 3 + axis] = sign > 0 ? 16 : 0;
    FACE_OFF[f * 12 + c * 3 + ta] += o1 * 16;
    FACE_OFF[f * 12 + c * 3 + tb] += o2 * 16;
    let u = o1, v = o2;
    if (axis === 0) { u = o2; v = 1 - o1; }
    else if (axis === 2) { u = o1; v = 1 - o2; }
    else if (sign < 0) { v = 1 - o2; }
    if ((axis === 0 && sign > 0) || (axis === 2 && sign < 0)) u = 1 - u;
    FACE_UV[f * 4 + c] = ((u ? 15 : 0) << 12) | ((v ? 15 : 0) << 16);
  }
}

// ---------------------------------------------------------------- greedy
// Caras coplanares iguales (tile, tinte, AO) se fusionan en un solo quad con
// repetición de textura. Clave por cara empaquetada en dos uint32.
const G_A = new Uint32Array(6 * 4096);
const G_B = new Uint32Array(6 * 4096);
const G_USED = new Uint8Array(256);
// Celdas escritas por la sección actual: limpiar solo esas evita el memset de
// 192 KB por sección ocupada.
const G_WRITTEN = new Int32Array(6 * 4096);
let gWritten = 0;

function greedySection(solid, cutouts, baseY) {
  for (let f = 0; f < 6; f++) {
    for (let slice = 0; slice < 16; slice++) {
      const base = f * 4096 + slice * 256;
      G_USED.fill(0);
      for (let i = 0; i < 256; i++) {
        const ai = G_A[base + i];
        if (!ai || G_USED[i]) continue;
        const bi = G_B[base + i];
        let w = 1; // extensión en tb
        while ((i & 15) + w < 16) {
          const k = i + w;
          if (G_USED[k] || G_A[base + k] !== ai || G_B[base + k] !== bi) break;
          w++;
        }
        let h = 1; // extensión en ta
        merge:
        while ((i >> 4) + h < 16) {
          const row = i + h * 16;
          for (let k = 0; k < w; k++) {
            if (G_USED[row + k] || G_A[base + row + k] !== ai || G_B[base + row + k] !== bi) break merge;
          }
          h++;
        }
        for (let dy = 0; dy < h; dy++) {
          for (let dx = 0; dx < w; dx++) G_USED[i + dy * 16 + dx] = 1;
        }
        emitGreedy(solid, cutouts, f, slice, i >> 4, i & 15, h, w, ai, bi, baseY);
      }
    }
  }
}

function emitGreedy(solid, cutouts, f, slice, ta0, tb0, ea, eb, keyA, keyB, baseY) {
  const face = FACES[f];
  const axis = face.axis;
  const sign = face.sign;
  const ta = TANGENTS[axis][0];
  const tb = TANGENTS[axis][1];
  const tile = keyA & 4095;
  const aoPacked = (keyA >> 12) & 255;
  const level=(keyA>>>21)&15;
  const mesh = ((keyA >> 20) & 1) ? cutouts : solid;
  const color = keyB;
  const uRep = axis === 0 ? eb : ea;
  const vRep = axis === 0 ? ea : eb;
  const plane = slice + (sign > 0 ? 1 : 0);
  const flip = axis === 0 ? sign < 0 : axis === 1 ? sign > 0 : sign < 0;
  const corners = flip ? CORNERS_CW : CORNERS_CCW;
  const p = GREEDY_POS;
  for (let c = 0; c < 4; c++) {
    const o1 = corners[c * 2];
    const o2 = corners[c * 2 + 1];
    p[axis] = plane;
    p[ta] = ta0 + (o1 ? ea : 0);
    p[tb] = tb0 + (o2 ? eb : 0);
    const ao = (aoPacked >> (c * 2)) & 3;
    mesh.vertexP(p[0] * 16, (baseY + p[1] + 64) * 16, p[2] * 16,
      tile | FACE_UV[f * 4 + c] | (lightShade(FACE_SHADE[f * 4 + ao],level) << 20) |
      ((uRep - 1) << 28), color | ((vRep - 1) << 24));
  }
}
const GREEDY_POS = [0, 0, 0];

// ¿La cara f queda tapada por el bloque vecino? Solo un cubo completo tapa
// todas; una losa tapa la mitad exacta que ocupa (su cara plana).
function faceHidden(ctx, ncode, group, f) {
  const ng = ncode >>> 16;
  if (ng === group && group !== G_SOLID) return true;
  if (ng !== G_SOLID) return false;
  return (ctx.cover[ncode & 0xFFFF] & (1 << FACE_OPPOSITE[f])) !== 0;
}

// A common corner samples the same four world cells from either side of
// a shared edge. Quantized heights are an initial approximation of Bedrock.
function liquidCornerHeight(ctx,x,y,z,group) {
  let sum=0,count=0;
  for(let dx=-1;dx<=0;dx++) for(let dz=-1;dz<=0;dz++) {
    const c=ctx.at(x+dx,y,z+dz);
    if((c>>>16)!==group) continue;
    if((ctx.at(x+dx,y+1,z+dz)>>>16)===group) return 16;
    sum+=ctx.liquidHeights[c&65535] || 16;
    count++;
  }
  return count ? Math.round(sum/count) : 16;
}

function emitCube(ctx, mesh, x, y, z, idx, group, orient = 0) {
  const at = ctx.at, tiles = ctx.tiles, tintPacked = ctx.tintPacked;
  const bx16 = x * 16, wy16 = (y + 64) * 16, bz16 = z * 16;
  let packedHeights=0;
  for (let f = 0; f < 6; f++) {
    const face = FACES[f];
    const axis = face.axis;
    const sign = face.sign;
    const nx = axis === 0 ? sign : 0;
    const ny = axis === 1 ? sign : 0;
    const nz = axis === 2 ? sign : 0;
    const ncode = at(x + nx, y + ny, z + nz);
    if (ncode && faceHidden(ctx, ncode, group, f)) continue;
    // tronco orientado: los anillos van en las caras perpendiculares a su eje
    const kind = orient ? (axis === orient - 1 ? 0 : 1) : face.kind;
    const tile = tiles[idx * 3 + kind];
    const color = ctx.tintAt(idx,kind,x,y,z);
    const aoOff = f * 27;
    for (let k = 0; k < 9; k++) {
      if (k === 4) continue;
      const o = aoOff + k * 3;
      AO_SCRATCH[k] = (at(x + FACE_AO_OFF[o], y + FACE_AO_OFF[o + 1],
        z + FACE_AO_OFF[o + 2]) >>> 16) === G_SOLID ? 1 : 0;
    }
    for (let c = 0; c < 4; c++) {
      const packed = FACE_AO_IDX[f * 4 + c];
      const a1 = AO_SCRATCH[(packed >> 8) & 15];
      const a2 = AO_SCRATCH[(packed >> 4) & 15];
      const ac = AO_SCRATCH[packed & 15];
      const ao = (a1 && a2) ? 0 : 3 - (a1 + a2 + ac);
      const o = f * 12 + c * 3;
      let height=FACE_OFF[o+1];
      if(height) {
        const dx=FACE_OFF[o]>>4, dz=FACE_OFF[o+2]>>4;
        const shift=(dx+2*dz)*5;
        height=(packedHeights>>>shift)&31;
        if(!height) {
          height=liquidCornerHeight(ctx,x+dx,y,z+dz,group);
          packedHeights|=height<<shift;
        }
      }
      mesh.vertexP(bx16 + FACE_OFF[o], wy16 + height, bz16 + FACE_OFF[o + 2],
        tile | FACE_UV[f * 4 + c] | (FACE_SHADE[f * 4 + ao] << 20), color);
    }
  }
}

// Registra las caras visibles de un cubo completo para fusionarlas después
// (greedy) en vez de emitir un quad por bloque.
function recordCube(ctx, x, y, z, idx, group, orient, baseY) {
  const at = ctx.at, tiles = ctx.tiles, tintPacked = ctx.tintPacked;
  const cut = ctx.cut[idx] ? 1 : 0;
  const ly = y - baseY;
  for (let f = 0; f < 6; f++) {
    const face = FACES[f];
    const axis = face.axis;
    const sign = face.sign;
    const nx = axis === 0 ? sign : 0;
    const ny = axis === 1 ? sign : 0;
    const nz = axis === 2 ? sign : 0;
    const ncode = at(x + nx, y + ny, z + nz);
    if (ncode && faceHidden(ctx, ncode, group, f)) continue;
    const kind = orient ? (axis === orient - 1 ? 0 : 1) : face.kind;
    const aoOff = f * 27;
    for (let k = 0; k < 9; k++) {
      if (k === 4) continue;
      const o = aoOff + k * 3;
      AO_SCRATCH[k] = (at(x + FACE_AO_OFF[o], y + FACE_AO_OFF[o + 1],
        z + FACE_AO_OFF[o + 2]) >>> 16) === G_SOLID ? 1 : 0;
    }
    let aoPacked = 0;
    for (let c = 0; c < 4; c++) {
      const packed = FACE_AO_IDX[f * 4 + c];
      const a1 = AO_SCRATCH[(packed >> 8) & 15];
      const a2 = AO_SCRATCH[(packed >> 4) & 15];
      const ac = AO_SCRATCH[packed & 15];
      const ao = (a1 && a2) ? 0 : 3 - (a1 + a2 + ac);
      aoPacked |= ao << (c * 2);
    }
    const ta = TANGENTS[axis][0];
    const tb = TANGENTS[axis][1];
    const slice = axis === 0 ? x : axis === 1 ? ly : z;
    const ca = ta === 0 ? x : ta === 1 ? ly : z;
    const cb = tb === 0 ? x : tb === 1 ? ly : z;
    const gi = f * 4096 + slice * 256 + ca * 16 + cb;
    const level=ctx.lightAt?Math.max(ctx.emission[idx]||0,ctx.lightAt(x+nx,y+ny,z+nz)):15;
    G_A[gi] = 0x80000000 | (tiles[idx * 3 + kind] & 4095) | (aoPacked << 12) | (cut << 20) | (level<<21);
    G_B[gi] = ctx.tintAt(idx,kind,x,y,z);
    G_WRITTEN[gWritten++] = gi;
  }
}

// Caja parcial con UV automático: cada cara muestra la parte de la textura que
// le corresponde según los límites de la caja (una losa inferior, la mitad de
// abajo; una puerta de 3 px, una franja de 3 px). Así no se estiran.
function emitFaceQuad(ctx, mesh, x, y, z, idx, group, f, b0, b1, tileOverride, uvSwap) {
  const face = FACES[f];
  const axis = face.axis;
  const sign = face.sign;
  const plane = sign > 0 ? b1[axis] : b0[axis];
  const kind = face.kind;
  const tile = tileOverride ? tileOverride[kind] : ctx.tiles[idx * 3 + kind];
  const color = ctx.tintAt(idx,kind,x,y,z);
  const ta = TANGENTS[axis][0];
  const tb = TANGENTS[axis][1];
  const flip = axis === 0 ? sign < 0 : axis === 1 ? sign > 0 : sign < 0;
  const corners = flip ? CORNERS_CW : CORNERS_CCW;
  const p = [0, 0, 0];
  for (let c = 0; c < 4; c++) {
    const o1 = corners[c * 2];
    const o2 = corners[c * 2 + 1];
    p[axis] = plane;
    p[ta] = o1 ? b1[ta] : b0[ta];
    p[tb] = o2 ? b1[tb] : b0[tb];
    // UV automático con la misma orientación que las caras del cubo.
    const a = p[ta], b = p[tb];
    let u, v;
    if (axis === 0) { u = b; v = 1 - a; }
    else if (axis === 2) { u = a; v = 1 - b; }
    else { u = a; v = b; if (sign < 0) v = 1 - b; }
    if ((axis === 0 && sign > 0) || (axis === 2 && sign < 0)) u = 1 - u;
    if (uvSwap) { const tmp = u; u = v; v = tmp; }
    mesh.vertexP(Math.round((x + p[0]) * 16), Math.round((y + p[1] + 64) * 16),
      Math.round((z + p[2]) * 16),
      tile | (Math.round(u * 15) << 12) | (Math.round(v * 15) << 16) |
      (FACE_SHADE[f * 4 + 3] << 20), color);
  }
}

function emitBox(ctx, mesh, x, y, z, idx, group, b0, b1, tileOverride) {
  for (let f = 0; f < 6; f++) {
    const face = FACES[f];
    const axis = face.axis;
    const sign = face.sign;
    // una caja plana no dibuja la cara (ni las laterales) sin área
    if (b0[axis] === b1[axis]) continue;
    let skip = false;
    for (let a = 0; a < 3; a++) {
      if (a !== axis && b0[a] === b1[a]) skip = true;
    }
    if (skip) continue;
    const plane = sign > 0 ? b1[axis] : b0[axis];
    const nx = axis === 0 ? sign : 0;
    const ny = axis === 1 ? sign : 0;
    const nz = axis === 2 ? sign : 0;
    if (plane === 0 || plane === 1) {
      const ncode = ctx.at(x + nx, y + ny, z + nz);
      if (ncode && faceHidden(ctx, ncode, group, f)) continue;
    }
    emitFaceQuad(ctx, mesh, x, y, z, idx, group, f, b0, b1, tileOverride);
  }
}

// A secondary liquid in a slab occupies only the complementary half-cell.
// The solid/liquid interface is internal; do not emit it as an exposed face.
function emitSlabLiquid(ctx, mesh, x, y, z, idx, group, shape) {
  const bottom = shape.k === 'slab_bottom';
  const b0 = [0, bottom ? 0.5 : 0, 0];
  const b1 = [1, bottom ? 1 : 0.5, 1];
  for (let f = 0; f < 6; f++) {
    if (f === (bottom ? 3 : 2)) continue;
    const face = FACES[f];
    const nx = face.axis === 0 ? face.sign : 0;
    const ny = face.axis === 1 ? face.sign : 0;
    const nz = face.axis === 2 ? face.sign : 0;
    const n = ctx.at(x + nx, y + ny, z + nz);
    if (n && faceHidden(ctx, n, group, f)) continue;
    emitFaceQuad(ctx, mesh, x, y, z, idx, group, f, b0, b1);
  }
}

// Complement of the same 2x2x2 occupancy used by the stair emitter.
// Only faces on the outer block boundary are visible; the water/stair
// interface and interfaces between free quarters must not be emitted.
function emitStairLiquid(ctx,mesh,x,y,z,idx,group,shape) {
  const up=shape.k==='stairs_top', corner=shape.corner||'none', d=shape.dir;
  const other=corner.includes('left') ? LEFT_OF[d] : RIGHT_OF[d];
  const high=(side,qx,qz)=>side===0?qx===1:side===1?qx===0:side===2?qz===1:qz===0;
  const qy=up?0:1;
  for(let qx=0;qx<2;qx++) for(let qz=0;qz<2;qz++) {
    const a=high(d,qx,qz), b=high(other,qx,qz);
    const occupied=corner.startsWith('inner')?a||b:corner.startsWith('outer')?a&&b:a;
    if(occupied) continue;
    const q=[qx,qy,qz], b0=q.map(v=>v/2), b1=q.map(v=>(v+1)/2);
    for(let f=0;f<6;f++) {
      const face=FACES[f], axis=face.axis, sign=face.sign;
      if(q[axis] !== (sign>0?1:0)) continue;
      const n=ctx.at(x+(axis===0?sign:0),y+(axis===1?sign:0),z+(axis===2?sign:0));
      if(n && faceHidden(ctx,n,group,f)) continue;
      emitFaceQuad(ctx,mesh,x,y,z,idx,group,f,b0,b1);
    }
  }
}

// Un único quad plano (sin grosor), útil para redstone, portales y similares.
function emitPlane(ctx, mesh, x, y, z, idx, group, f, b0, b1, tileOverride, uvSwap) {
  emitFaceQuad(ctx, mesh, x, y, z, idx, group, f, b0, b1, tileOverride, uvSwap);
}

// -------------------------------------------------------- geometría oficial
// Modelo JSON de Bedrock: huesos con cubos en 1/16 (x/z centrados en 0, y
// desde 0), UV explícita por cara (admite tamaños negativos = espejado) y
// rotación alrededor de un pivote.
const GEO_FACES = [
  { f: 0, name: 'east' }, { f: 1, name: 'west' },
  { f: 2, name: 'up' }, { f: 3, name: 'down' },
  { f: 4, name: 'south' }, { f: 5, name: 'north' },
];

function rotateAround(p, pivot, rot) {
  if (!rot || (!rot[0] && !rot[1] && !rot[2])) return p;
  const rad = Math.PI / 180;
  let x = p[0] - pivot[0], y = p[1] - pivot[1], z = p[2] - pivot[2];
  // Bedrock gira primero X, luego Y, luego Z (extrínsecas)
  let a = rot[0] * rad;
  if (a) { const c = Math.cos(a), s = Math.sin(a); [y, z] = [y * c - z * s, y * s + z * c]; }
  a = rot[1] * rad;
  if (a) { const c = Math.cos(a), s = Math.sin(a); [x, z] = [x * c + z * s, -x * s + z * c]; }
  a = rot[2] * rad;
  if (a) { const c = Math.cos(a), s = Math.sin(a); [x, y] = [x * c - y * s, x * s + y * c]; }
  return [x + pivot[0], y + pivot[1], z + pivot[2]];
}

function emitGeo(ctx, mesh, x, y, z, idx, group, shape) {
  const geo = blockGeometry(shape.id);
  if (!geo) return;
  const desc = geo.description || {};
  const tw = desc.texture_width || 16;
  const th = desc.texture_height || 16;
  for (const bone of geo.bones || []) {
    for (const cube of bone.cubes || []) {
      const o = cube.origin || [0, 0, 0];
      const size = cube.size || [0, 0, 0];
      const b0 = [(8 + o[0]) / 16, o[1] / 16, (8 + o[2]) / 16];
      const b1 = [b0[0] + size[0] / 16, b0[1] + size[1] / 16, b0[2] + size[2] / 16];
      const pivot = cube.pivot
        ? [(8 + cube.pivot[0]) / 16, cube.pivot[1] / 16, (8 + cube.pivot[2]) / 16]
        : [0, 0, 0];
      const uv = cube.uv;
      for (const gf of GEO_FACES) {
        const f = gf.f;
        const face = FACES[f];
        const axis = face.axis;
        const sign = face.sign;
        const ta = TANGENTS[axis][0];
        const tb = TANGENTS[axis][1];
        const plane = sign > 0 ? b1[axis] : b0[axis];
        if (plane === 0 || plane === 1) {
          const nx = axis === 0 ? sign : 0;
          const ny = axis === 1 ? sign : 0;
          const nz = axis === 2 ? sign : 0;
          const ncode = ctx.at(x + nx, y + ny, z + nz);
          if (ncode && faceHidden(ctx, ncode, group, f)) continue;
        }
        let rect = null;
        if (uv && !Array.isArray(uv) && uv[gf.name]) {
          const e = uv[gf.name];
          rect = [e.uv ? e.uv[0] : 0, e.uv ? e.uv[1] : 0,
            e.uv_size ? e.uv_size[0] : 0, e.uv_size ? e.uv_size[1] : 0];
        } else if (!uv || Array.isArray(uv)) {
          // sin UV por cara: se usa el mapeo proporcional de cajas parciales
          if (b0[ta] === b1[ta] || b0[tb] === b1[tb]) continue;
        } else {
          continue; // la cara no está declarada en el modelo
        }
        const kind = face.kind;
        const tile = ctx.tiles[idx * 3 + kind];
        const color = ctx.tintAt(idx,kind,x,y,z);
        const flip = axis === 0 ? sign < 0 : axis === 1 ? sign > 0 : sign < 0;
        const corners = flip ? CORNERS_CW : CORNERS_CCW;
        for (let c = 0; c < 4; c++) {
          const o1 = corners[c * 2];
          const o2 = corners[c * 2 + 1];
          const p = [0, 0, 0];
          p[axis] = plane;
          p[ta] = o1 ? b1[ta] : b0[ta];
          p[tb] = o2 ? b1[tb] : b0[tb];
          let u, v;
          if (rect) {
            // coordenada normalizada de la esquina dentro de la cara
            let un = o1, vn = o2;
            if (axis === 0) { un = o2; vn = 1 - o1; }
            else if (axis === 2) { un = o1; vn = 1 - o2; }
            else if (sign < 0) { vn = 1 - o2; }
            if ((axis === 0 && sign > 0) || (axis === 2 && sign < 0)) un = 1 - un;
            u = (rect[0] + un * rect[2]) / tw;
            v = (rect[1] + vn * rect[3]) / th;
          } else {
            const a = p[ta], b = p[tb];
            if (axis === 0) { u = b; v = 1 - a; }
            else if (axis === 2) { u = a; v = 1 - b; }
            else { u = a; v = b; if (sign < 0) v = 1 - b; }
            if ((axis === 0 && sign > 0) || (axis === 2 && sign < 0)) u = 1 - u;
          }
          const q = rotateAround(p, pivot, cube.rotation);
          const ur = Math.max(0, Math.min(15, Math.round(u * 15)));
          const vr = Math.max(0, Math.min(15, Math.round(v * 15)));
          mesh.vertexP(Math.round((x + q[0]) * 16),
            Math.round((y + q[1] + 64) * 16),
            Math.round((z + q[2]) * 16),
            tile | (ur << 12) | (vr << 16) | (FACE_SHADE[f * 4 + 3] << 20), color);
        }
      }
    }
  }
}

const SLAB_LO = [[0, 0, 0], [1, 0.5, 1]];
const SLAB_HI = [[0, 0.5, 0], [1, 1, 1]];
const box = (x0, y0, z0, x1, y1, z1) => [[x0, y0, z0], [x1, y1, z1]];

function codeAt(ctx, x, y, z, side) {
  const dx = side === 0 ? 1 : side === 1 ? -1 : 0;
  const dz = side === 2 ? 1 : side === 3 ? -1 : 0;
  return ctx.at(x + dx, y, z + dz);
}

function isFullCode(ctx, code) {
  return code !== 0 && (code >>> 16) === G_SOLID && ctx.full[code & 0xFFFF] === 1;
}

// Vecino que cuenta como "pared" para orientar puertas: cubo completo u otra
// pieza estructural en la misma línea.
function isWallish(ctx, code) {
  if (!code) return false;
  if (isFullCode(ctx, code)) return true;
  const idx = code & 0xFFFF;
  const sh = ctx.shapes[idx];
  if (sh && (sh.k === 'door' || sh.k === 'fence' || sh.k === 'wall' ||
    sh.k === 'gate' || sh.k === 'pane' || sh.k === 'bars')) return true;
  if (ctx.cat[idx]) return true;
  return false;
}

// Lado (0-3) con un cubo completo pegado, o -1.
function wallSide(ctx, x, y, z) {
  for (let side = 0; side < 4; side++) {
    if (isFullCode(ctx, codeAt(ctx, x, y, z, side))) return side;
  }
  return -1;
}

function emitDoor(ctx, mesh, x, y, z, idx, group, shape) {
  let { upper, open, hinge, dir } = shape;
  let wy = y;
  if (upper) {
    // En Bedrock la mitad superior guarda a menudo una dirección volteada:
    // manda la inferior para que las dos mitades queden alineadas.
    const low = ctx.at(x, y - 1, z);
    const ls = low ? ctx.shapes[low & 0xFFFF] : null;
    if (ls && ls.k === 'door' && !ls.upper) {
      open = ls.open; hinge = ls.hinge; dir = ls.dir;
      wy = y - 1; // la pared se mide en la mitad inferior
    }
  }
  let axis = dirAxis(dir);
  let alongX = 0, alongZ = 0;
  for (let side = 0; side < 4; side++) {
    if (!isWallish(ctx, codeAt(ctx, x, wy, z, side))) continue;
    if (side === 0 || side === 1) alongX++; else alongZ++;
  }
  if (alongX > alongZ) axis = 2;
  else if (alongZ > alongX) axis = 0;
  else if (axis < 0) axis = 2;
  const perp = axis === 0 ? 2 : 0;
  const b0 = [0, 0, 0], b1 = [1, 1, 1];
  if (!open) {
    const sgn = dirAxis(dir) === axis ? dirSign(dir) : 1;
    if (sgn > 0) { b0[axis] = 0; b1[axis] = 3 / 16; }
    else { b0[axis] = 13 / 16; b1[axis] = 1; }
  } else if (hinge) {
    b0[perp] = 13 / 16; b1[perp] = 1;
  } else {
    b0[perp] = 0; b1[perp] = 3 / 16;
  }
  const tile = upper ? ctx.tiles[idx * 3 + 1] : ctx.tiles[idx * 3];
  emitBox(ctx, mesh, x, y, z, idx, group, b0, b1, [tile, tile, tile]);
}

function emitTrapdoor(ctx, mesh, x, y, z, idx, group, shape) {
  const b0 = [0, 0, 0], b1 = [1, 1, 1];
  if (!shape.open) {
    if (shape.top) { b0[1] = 13 / 16; b1[1] = 1; }
    else { b0[1] = 0; b1[1] = 3 / 16; }
  } else {
    let side = wallSide(ctx, x, y, z);
    if (side < 0) side = shape.dir;
    if (side === 0) { b0[0] = 13 / 16; b1[0] = 1; }
    else if (side === 1) { b0[0] = 0; b1[0] = 3 / 16; }
    else if (side === 2) { b0[2] = 13 / 16; b1[2] = 1; }
    else { b0[2] = 0; b1[2] = 3 / 16; }
  }
  emitBox(ctx, mesh, x, y, z, idx, group, b0, b1);
}

function emitFence(ctx, mesh, x, y, z, idx, group) {
  emitBox(ctx, mesh, x, y, z, idx, group, ...box(6 / 16, 0, 6 / 16, 10 / 16, 1, 10 / 16));
  for (let side = 0; side < 4; side++) {
    const code = codeAt(ctx, x, y, z, side);
    if (!code) continue;
    const nidx = code & 0xFFFF;
    if (!(ctx.cat[nidx] === 1 || ctx.cat[nidx] === 5 || ctx.full[nidx])) continue;
    if (side === 0) {
      emitBox(ctx, mesh, x, y, z, idx, group, ...box(10 / 16, 6 / 16, 7 / 16, 1, 9 / 16, 9 / 16));
      emitBox(ctx, mesh, x, y, z, idx, group, ...box(10 / 16, 12 / 16, 7 / 16, 1, 15 / 16, 9 / 16));
    } else if (side === 1) {
      emitBox(ctx, mesh, x, y, z, idx, group, ...box(0, 6 / 16, 7 / 16, 6 / 16, 9 / 16, 9 / 16));
      emitBox(ctx, mesh, x, y, z, idx, group, ...box(0, 12 / 16, 7 / 16, 6 / 16, 15 / 16, 9 / 16));
    } else if (side === 2) {
      emitBox(ctx, mesh, x, y, z, idx, group, ...box(7 / 16, 6 / 16, 10 / 16, 9 / 16, 9 / 16, 1));
      emitBox(ctx, mesh, x, y, z, idx, group, ...box(7 / 16, 12 / 16, 10 / 16, 9 / 16, 15 / 16, 1));
    } else {
      emitBox(ctx, mesh, x, y, z, idx, group, ...box(7 / 16, 6 / 16, 0, 9 / 16, 9 / 16, 6 / 16));
      emitBox(ctx, mesh, x, y, z, idx, group, ...box(7 / 16, 12 / 16, 0, 9 / 16, 15 / 16, 6 / 16));
    }
  }
}

// Clave del bloque vecino (sin espacio de nombres) o '' si es aire.
function keyAt(ctx, x, y, z, side) {
  const code = codeAt(ctx, x, y, z, side);
  return code ? ctx.keys[code & 0xFFFF] || '' : '';
}

// Bloques a los que el cable de redstone se conecta visualmente.
function isRedstoneComponent(key) {
  if (!key) return false;
  if (key.includes('repeater') || key.includes('comparator')) return true;
  if (key === 'observer' || key === 'redstone_block' || key === 'target') return true;
  if (key.includes('redstone_torch')) return true;
  if (key === 'lever' || key === 'button' || key.endsWith('_button')) return true;
  if (key === 'pressure_plate' || key.endsWith('_pressure_plate')) return true;
  if (key.includes('piston')) return true;
  if (key === 'dispenser' || key === 'dropper' || key === 'hopper') return true;
  if (key.startsWith('daylight_detector')) return true;
  if (key === 'detector_rail' || key === 'tripwire_hook' || key === 'trapped_chest') return true;
  if (key === 'redstone_lamp' || key === 'note_block' || key === 'lightning_rod') return true;
  return false;
}

// Cable de redstone: punto en el centro, brazos hacia los lados conectados y
// planos verticales cuando el cable sube por una pared. Todas las piezas son
// quads (planos), no cajas: así el cable se ve como en el juego y no como una
// lámina sólida.
const WIRE_Y = [0.015, 0.014, 0.012, 0.011]; // un altura por lado: evita z-fighting
function emitWire(ctx, mesh, x, y, z, idx, group) {
  const conn = [0, 0, 0, 0];
  const up = [0, 0, 0, 0];
  for (let side = 0; side < 4; side++) {
    const code = codeAt(ctx, x, y, z, side);
    if (!code) continue;
    const nkey = ctx.keys[code & 0xFFFF] || '';
    if (nkey === 'redstone_wire' || isRedstoneComponent(nkey)) { conn[side] = 1; continue; }
    if (!isFullCode(ctx, code)) continue;
    const above = codeAt(ctx, x, y + 1, z, side);
    const akey = above ? ctx.keys[above & 0xFFFF] || '' : '';
    if (akey === 'redstone_wire') up[side] = 1;
    else if (!isFullCode(ctx, above)) conn[side] = 1;
  }
  const tDot = ctx.tiles[idx * 3];
  const tLine = ctx.tiles[idx * 3 + 1];
  const dot = [tDot, tDot, tDot];
  const line = [tLine, tLine, tLine];
  // el tramo recto usa la textura de línea completa, girada según su eje
  const n = conn[0] + conn[1] + conn[2] + conn[3];
  const straight = n === 2 && ((conn[0] && conn[1]) || (conn[2] && conn[3]));
  if (straight) {
    const alongZ = conn[2] && conn[3];
    emitPlane(ctx, mesh, x, y, z, idx, group, 2,
      [0, 0.018, 0], [1, 0.018, 1], line, alongZ ? 1 : 0);
  } else {
    emitPlane(ctx, mesh, x, y, z, idx, group, 2,
      [0.25, 0.01, 0.25], [0.75, 0.01, 0.75], dot);
    for (let side = 0; side < 4; side++) {
      if (!conn[side]) continue;
      const yy = WIRE_Y[side];
      const swap = side >= 2 ? 1 : 0;
      if (side === 0) emitPlane(ctx, mesh, x, y, z, idx, group, 2, [0.5, yy, 0], [1, yy, 1], line, swap);
      else if (side === 1) emitPlane(ctx, mesh, x, y, z, idx, group, 2, [0, yy, 0], [0.5, yy, 1], line, swap);
      else if (side === 2) emitPlane(ctx, mesh, x, y, z, idx, group, 2, [0, yy, 0.5], [1, yy, 1], line, swap);
      else emitPlane(ctx, mesh, x, y, z, idx, group, 2, [0, yy, 0], [1, yy, 0.5], line, swap);
    }
  }
  for (let side = 0; side < 4; side++) {
    if (!up[side]) continue;
    // plano vertical pegado a la cara del bloque vecino, línea en vertical
    if (side === 0) emitPlane(ctx, mesh, x, y, z, idx, group, 0, [0.99, 0, 0], [0.99, 1, 1], line, 1);
    else if (side === 1) emitPlane(ctx, mesh, x, y, z, idx, group, 1, [0.01, 0, 0], [0.01, 1, 1], line, 1);
    else if (side === 2) emitPlane(ctx, mesh, x, y, z, idx, group, 4, [0, 0, 0.99], [1, 1, 0.99], line, 1);
    else emitPlane(ctx, mesh, x, y, z, idx, group, 5, [0, 0, 0.01], [1, 1, 0.01], line, 1);
  }
}

// Repetidor/comparador: base de 2 px y las antorchas encima. La textura
// superior ya dibuja el diseño completo; las cajas le dan volumen.
function emitRedstoneDevice(ctx, mesh, x, y, z, idx, group, shape) {
  const alongX = dirAxis(shape.dir) === 0;
  const t = ctx.tiles[idx * 3];
  const all = [t, t, t];
  const rot = (b) => alongX
    ? [b[2], b[1], 1 - b[5], b[5], b[4], 1 - b[0]]
    : b;
  const put = (b) => {
    const r = rot(b);
    emitBox(ctx, mesh, x, y, z, idx, group,
      [r[0], r[1], r[2]], [r[3], r[4], r[5]], all);
  };
  emitBox(ctx, mesh, x, y, z, idx, group, ...box(0, 0, 0, 1, 2 / 16, 1));
  if (shape.k === 'comparator') {
    const frontMax = shape.subtract ? 5 / 16 : 6 / 16;
    put([7 / 16, 2 / 16, 3 / 16, 9 / 16, frontMax, 5 / 16]);
    put([4 / 16, 2 / 16, 11 / 16, 6 / 16, 6 / 16, 13 / 16]);
    put([10 / 16, 2 / 16, 11 / 16, 12 / 16, 6 / 16, 13 / 16]);
  } else {
    const baseZ = 7 / 16 + shape.delay * 2 / 16;
    put([7 / 16, 2 / 16, 3 / 16, 9 / 16, 6 / 16, 5 / 16]);
    put([7 / 16, 2 / 16, baseZ, 9 / 16, 6 / 16, baseZ + 2 / 16]);
  }
}

// Caja de un modelo local que mira a +z (sur) orientada al lado indicado.
function orientBoxSouth(b, side) {
  if (side === 3) return [1 - b[3], b[1], 1 - b[5], 1 - b[0], b[4], 1 - b[2]];
  if (side === 0) return [b[2], b[1], 1 - b[3], b[5], b[4], 1 - b[0]];
  if (side === 1) return [1 - b[5], b[1], b[0], 1 - b[2], b[4], b[3]];
  return b;
}

function emitShulker(ctx, mesh, x, y, z, idx, group) {
  emitBox(ctx, mesh, x, y, z, idx, group, ...box(0.03, 0, 0.03, 0.97, 0.5, 0.97));
  emitBox(ctx, mesh, x, y, z, idx, group, ...box(0, 0.5, 0, 1, 1, 1));
}

function emitInset(ctx, mesh, x, y, z, idx, group, shape) {
  const i = (shape.amount || 3) / 16;
  emitBox(ctx, mesh, x, y, z, idx, group, ...box(0, 0, 0, 1, 1, 1));
  emitBox(ctx, mesh, x, y, z, idx, group, ...box(i, i, i, 1 - i, 1 - i, 1 - i));
}

function emitDragonEgg(ctx, mesh, x, y, z, idx, group) {
  for (const [inset, yy, size, h] of [
    [6, 15, 4, 1], [5, 13, 6, 2], [3, 11, 10, 2], [2, 8, 12, 3],
    [1, 3, 14, 5], [2, 1, 12, 2], [3, 0, 10, 1],
  ]) {
    emitBox(ctx, mesh, x, y, z, idx, group,
      [inset / 16, yy / 16, inset / 16],
      [(inset + size) / 16, (yy + h) / 16, (inset + size) / 16]);
  }
}

function emitFrame(ctx, mesh, x, y, z, idx, group, shape) {
  const side = shape.side < 0 ? 2 : shape.side;
  if (side === 4 || side === 5) {
    const y0 = side === 4 ? 0 : 15.5 / 16;
    const y1 = side === 4 ? 0.5 / 16 : 1;
    emitBox(ctx, mesh, x, y, z, idx, group, [2 / 16, y0, 2 / 16], [14 / 16, y1, 14 / 16]);
    emitBox(ctx, mesh, x, y, z, idx, group, [1 / 16, y0, 1 / 16], [15 / 16, y1, 2 / 16]);
    emitBox(ctx, mesh, x, y, z, idx, group, [1 / 16, y0, 14 / 16], [15 / 16, y1, 15 / 16]);
    emitBox(ctx, mesh, x, y, z, idx, group, [1 / 16, y0, 2 / 16], [2 / 16, y1, 14 / 16]);
    emitBox(ctx, mesh, x, y, z, idx, group, [14 / 16, y0, 2 / 16], [15 / 16, y1, 14 / 16]);
    return;
  }
  for (const b of [
    [3, 3, 15.5, 13, 13, 16],
    [2, 2, 15, 14, 3, 16], [2, 13, 15, 14, 14, 16],
    [2, 3, 15, 3, 13, 16], [13, 3, 15, 14, 13, 16],
  ]) {
    const r = orientBoxSouth(b.map((v) => v / 16), side);
    emitBox(ctx, mesh, x, y, z, idx, group, r.slice(0, 3), r.slice(3));
  }
}

function emitBookshelf(ctx, mesh, x, y, z, idx, group, shape) {
  emitBox(ctx, mesh, x, y, z, idx, group, ...box(0, 0, 1 / 16, 1, 1, 1));
  const books = shape.books < 0 ? 63 : shape.books;
  const cols = [[0, 5], [5, 11], [11, 16]];
  for (let slot = 0; slot < 6; slot++) {
    if (!(books & (1 << slot))) continue;
    const row = slot < 3 ? 1 : 0;
    const [xa, xb] = cols[slot % 3];
    const ya = row ? 8 : 0, yb = row ? 16 : 8;
    emitBox(ctx, mesh, x, y, z, idx, group,
      [xa / 16, ya / 16, 0], [xb / 16, yb / 16, 1 / 16]);
  }
}

function emitBeacon(ctx, mesh, x, y, z, idx, group) {
  emitBox(ctx, mesh, x, y, z, idx, group, ...box(0, 0, 0, 1, 1, 1));
  emitBox(ctx, mesh, x, y, z, idx, group, ...box(2 / 16, 0, 2 / 16, 14 / 16, 3 / 16, 14 / 16));
  emitBox(ctx, mesh, x, y, z, idx, group, ...box(3 / 16, 3 / 16, 3 / 16, 13 / 16, 14 / 16, 13 / 16));
}

function emitGhast(ctx, mesh, x, y, z, idx, group) {
  emitBox(ctx, mesh, x, y, z, idx, group, ...box(3 / 16, 0, 3 / 16, 13 / 16, 10 / 16, 13 / 16));
  for (const b of [
    [0, 0, 5, 3, 1, 7], [0, 0, 9, 3, 1, 11],
    [13, 0, 5, 16, 1, 7], [13, 0, 9, 16, 1, 11],
    [5, 0, 0, 7, 1, 3], [9, 0, 0, 11, 1, 3],
  ]) {
    emitBox(ctx, mesh, x, y, z, idx, group,
      [b[0] / 16, b[1] / 16, b[2] / 16], [b[3] / 16, b[4] / 16, b[5] / 16]);
  }
}

function emitEndPortal(ctx, mesh, x, y, z, idx, group) {
  const t = ctx.tiles[idx * 3];
  emitPlane(ctx, mesh, x, y, z, idx, group, 2,
    [0, 12 / 16, 0], [1, 12 / 16, 1], [t, t, t]);
}

function emitPortal(ctx, mesh, x, y, z, idx, group, shape) {
  const t = 0.03125;
  if (shape.axis === 'z') {
    emitBox(ctx, mesh, x, y, z, idx, group, [0.5 - t, 0, 0], [0.5 + t, 1, 1]);
  } else {
    emitBox(ctx, mesh, x, y, z, idx, group, [0, 0, 0.5 - t], [1, 1, 0.5 + t]);
  }
}

function emitEnchant(ctx, mesh, x, y, z, idx, group) {
  emitBox(ctx, mesh, x, y, z, idx, group, ...box(0, 0, 0, 1, 12 / 16, 1));
  emitBox(ctx, mesh, x, y, z, idx, group, ...box(3 / 16, 12 / 16, 5 / 16, 13 / 16, 15 / 16, 11 / 16));
}

function emitBed(ctx, mesh, x, y, z, idx, group, shape) {
  emitBox(ctx, mesh, x, y, z, idx, group, ...box(0, 3 / 16, 0, 1, 9 / 16, 1));
  // extremo lejano: el opuesto a la otra mitad de la cama (cabeza/pies)
  let far = -1;
  for (let side = 0; side < 4; side++) {
    if (/(^|_)bed$/.test(keyAt(ctx, x, y, z, side))) { far = side ^ 1; break; }
  }
  if (far < 0) far = shape.head ? 3 : 2;
  const b0 = [0, 9 / 16, 0], b1 = [1, 11 / 16, 1];
  if (far === 0) { b0[0] = 11 / 16; b1[0] = 1; }
  else if (far === 1) { b0[0] = 0; b1[0] = 5 / 16; }
  else if (far === 2) { b0[2] = 11 / 16; b1[2] = 1; }
  else { b0[2] = 0; b1[2] = 5 / 16; }
  if (shape.head) emitBox(ctx, mesh, x, y, z, idx, group, b0, b1);
  // patas en las dos esquinas del extremo lejano
  const ax = far < 2 ? far : 2; // eje del extremo (0 = x, 2 = z)
  const pe = far === 0 || far === 2 ? 1 : 0; // borde del extremo
  const lo = pe ? 13 / 16 : 0, hi = pe ? 1 : 3 / 16;
  for (const corner of [0, 1]) {
    const c0 = corner ? 13 / 16 : 0, c1 = corner ? 1 : 3 / 16;
    const l0 = [0, 0, 0], l1 = [1, 0, 0];
    l0[ax] = lo; l1[ax] = hi;
    const other = ax === 0 ? 2 : 0;
    l0[other] = c0; l1[other] = c1;
    l1[1] = 3 / 16;
    emitBox(ctx, mesh, x, y, z, idx, group, l0, l1);
  }
}

function emitBush(ctx, mesh, x, y, z, idx, group) {
  emitBox(ctx, mesh, x, y, z, idx, group, ...box(0, 5 / 16, 0, 1, 1, 1));
  emitCross(ctx, mesh, x, y, z, idx, null);
}

function emitBamboo(ctx, mesh, x, y, z, idx, group, shape) {
  if (shape.thick) emitBox(ctx, mesh, x, y, z, idx, group, ...box(7 / 16, 0, 7 / 16, 10 / 16, 1, 10 / 16));
  else emitBox(ctx, mesh, x, y, z, idx, group, ...box(7 / 16, 0, 7 / 16, 9 / 16, 1, 9 / 16));
}

function emitGround(ctx, mesh, x, y, z, idx, group, shape) {
  const count = Math.max(1, Math.min(4, (shape.count < 0 ? 0 : shape.count) + 1));
  const quads = [
    [[0.5, 0.5], [1, 1]],
    [[0.5, 0], [1, 0.5]],
    [[0, 0], [0.5, 0.5]],
    [[0, 0.5], [0.5, 1]],
  ];
  const t = ctx.tiles[idx * 3];
  for (let i = 0; i < count; i++) {
    const [lo, hi] = quads[i];
    emitPlane(ctx, mesh, x, y, z, idx, group, 2,
      [lo[0], 1 / 16, lo[1]], [hi[0], 1 / 16, hi[1]], [t, t, t]);
  }
}

function emitCocoa(ctx, mesh, x, y, z, idx, group, shape) {
  const age = Math.max(0, Math.min(2, shape.age < 0 ? 2 : shape.age));
  const size = [[4, 5], [6, 7], [8, 9]][age];
  const halfW = size[0] / 32;
  const h = size[1] / 16;
  const d = size[0] / 16;
  const y0 = 12 / 16 - h, y1 = 12 / 16;
  let b;
  if (shape.dir === 0) b = [1 - d, y0, 0.5 - halfW, 1, y1, 0.5 + halfW];
  else if (shape.dir === 1) b = [0, y0, 0.5 - halfW, d, y1, 0.5 + halfW];
  else if (shape.dir === 2) b = [0.5 - halfW, y0, 1 - d, 0.5 + halfW, y1, 1];
  else b = [0.5 - halfW, y0, 0, 0.5 + halfW, y1, d];
  emitBox(ctx, mesh, x, y, z, idx, group, b.slice(0, 3), b.slice(3));
}

function emitGate(ctx, mesh, x, y, z, idx, group, shape) {
  // puerta de valla: panel fino en la línea de la valla, girado al abrirse
  const axis = dirAxis(shape.dir) < 0 ? 2 : dirAxis(shape.dir);
  const perp = axis === 0 ? 2 : 0;
  const b0 = [0, 5 / 16, 0], b1 = [1, 13 / 16, 1];
  b0[axis] = 7 / 16; b1[axis] = 9 / 16;
  if (shape.open) { b0[perp] = 7 / 16; b1[perp] = 9 / 16; }
  emitBox(ctx, mesh, x, y, z, idx, group, b0, b1);
}

function emitWall(ctx, mesh, x, y, z, idx, group, shape) {
  const conn = [0, 0, 0, 0];
  for (let side = 0; side < 4; side++) {
    let c = shape.conn[side];
    if (c < 0) {
      const code = codeAt(ctx, x, y, z, side);
      c = 0;
      if (code) {
        const nidx = code & 0xFFFF;
        if (ctx.cat[nidx] === 2 || ctx.full[nidx]) c = 2;
      }
    }
    conn[side] = c;
  }
  // forma exacta del juego: wall_east_…_north_…_south_…[_up]_west_…
  let name = 'minecraft:wall';
  for (const side of [0, 3, 2]) {
    if (conn[side] === 2) name += '_tall';
    else if (conn[side] === 1) name += '_low';
  }
  if (shape.post) name += '_up';
  if (conn[1] === 2) name += '_tall';
  else if (conn[1] === 1) name += '_low';
  if (name === 'minecraft:wall') name = 'minecraft:wall_up';
  const exact = voxelShape(name);
  if (exact) {
    for (const b of exact) {
      emitBox(ctx, mesh, x, y, z, idx, group,
        [b[0] / 16, b[1] / 16, b[2] / 16], [b[3] / 16, b[4] / 16, b[5] / 16]);
    }
    return;
  }
  let any = false;
  for (let side = 0; side < 4; side++) {
    const c = conn[side];
    if (!c) continue;
    any = true;
    const h = c === 2 ? 1 : 12 / 16;
    if (side === 0) emitBox(ctx, mesh, x, y, z, idx, group, ...box(10 / 16, 0, 5 / 16, 1, h, 11 / 16));
    else if (side === 1) emitBox(ctx, mesh, x, y, z, idx, group, ...box(0, 0, 5 / 16, 6 / 16, h, 11 / 16));
    else if (side === 2) emitBox(ctx, mesh, x, y, z, idx, group, ...box(5 / 16, 0, 10 / 16, 11 / 16, h, 1));
    else emitBox(ctx, mesh, x, y, z, idx, group, ...box(5 / 16, 0, 0, 11 / 16, h, 6 / 16));
  }
  if (shape.post || !any) {
    emitBox(ctx, mesh, x, y, z, idx, group, ...box(4 / 16, 0, 4 / 16, 12 / 16, 1, 12 / 16));
  }
}

function emitPane(ctx, mesh, x, y, z, idx, group) {
  emitBox(ctx, mesh, x, y, z, idx, group, ...box(7 / 16, 0, 7 / 16, 9 / 16, 1, 9 / 16));
  for (let side = 0; side < 4; side++) {
    const code = codeAt(ctx, x, y, z, side);
    if (!code) continue;
    const nidx = code & 0xFFFF;
    const c = ctx.cat[nidx];
    if (!(c === 3 || c === 4 || ctx.full[nidx])) continue;
    if (side === 0) emitBox(ctx, mesh, x, y, z, idx, group, ...box(9 / 16, 0, 7 / 16, 1, 1, 9 / 16));
    else if (side === 1) emitBox(ctx, mesh, x, y, z, idx, group, ...box(0, 0, 7 / 16, 7 / 16, 1, 9 / 16));
    else if (side === 2) emitBox(ctx, mesh, x, y, z, idx, group, ...box(7 / 16, 0, 9 / 16, 9 / 16, 1, 1));
    else emitBox(ctx, mesh, x, y, z, idx, group, ...box(7 / 16, 0, 0, 9 / 16, 1, 7 / 16));
  }
}

function emitTorch(ctx, mesh, x, y, z, idx, group, shape) {
  let side = shape.side;
  if (side < 0) side = wallSide(ctx, x, y, z);
  if (side < 0) {
    emitBox(ctx, mesh, x, y, z, idx, group, ...box(7 / 16, 0, 7 / 16, 9 / 16, 10 / 16, 9 / 16));
    return;
  }
  if (side === 0) emitBox(ctx, mesh, x, y, z, idx, group, ...box(14 / 16, 3 / 16, 7 / 16, 1, 13 / 16, 9 / 16));
  else if (side === 1) emitBox(ctx, mesh, x, y, z, idx, group, ...box(0, 3 / 16, 7 / 16, 2 / 16, 13 / 16, 9 / 16));
  else if (side === 2) emitBox(ctx, mesh, x, y, z, idx, group, ...box(7 / 16, 3 / 16, 14 / 16, 9 / 16, 13 / 16, 1));
  else emitBox(ctx, mesh, x, y, z, idx, group, ...box(7 / 16, 3 / 16, 0, 9 / 16, 13 / 16, 2 / 16));
}

function emitLadder(ctx, mesh, x, y, z, idx, group, shape) {
  let side = wallSide(ctx, x, y, z);
  if (side < 0) side = shape.side >= 0 && shape.side < 4 ? shape.side : 3;
  if (side === 0) emitBox(ctx, mesh, x, y, z, idx, group, ...box(14 / 16, 0, 0, 1, 1, 1));
  else if (side === 1) emitBox(ctx, mesh, x, y, z, idx, group, ...box(0, 0, 0, 2 / 16, 1, 1));
  else if (side === 2) emitBox(ctx, mesh, x, y, z, idx, group, ...box(0, 0, 14 / 16, 1, 1, 1));
  else emitBox(ctx, mesh, x, y, z, idx, group, ...box(0, 0, 0, 1, 1, 2 / 16));
}

// Lado de adhesión real de un botón/palanca: manda el bloque sólido que
// tiene pegado y, si no hay ninguno, el estado guardado.
const ATTACH_DIRS = [[1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1], [0, -1, 0], [0, 1, 0]];
function attachSide(ctx, x, y, z, prefer) {
  const test = (side) => {
    const d = ATTACH_DIRS[side];
    return isFullCode(ctx, ctx.at(x + d[0], y + d[1], z + d[2]));
  };
  if (prefer >= 0 && test(prefer)) return prefer;
  for (let side = 0; side < 6; side++) if (test(side)) return side;
  return prefer >= 0 ? prefer : 4;
}

function emitButton(ctx, mesh, x, y, z, idx, group, shape) {
  const t = 2 / 16;
  const d = shape.pressed ? 1 / 16 : 0;
  const s = attachSide(ctx, x, y, z, shape.side);
  let b0, b1;
  if (s === 0) { b0 = [1 - t - d, 5 / 16, 5 / 16]; b1 = [1 - d, 11 / 16, 11 / 16]; }
  else if (s === 1) { b0 = [d, 5 / 16, 5 / 16]; b1 = [t + d, 11 / 16, 11 / 16]; }
  else if (s === 2) { b0 = [5 / 16, 5 / 16, 1 - t - d]; b1 = [11 / 16, 11 / 16, 1 - d]; }
  else if (s === 3) { b0 = [5 / 16, 5 / 16, d]; b1 = [11 / 16, 11 / 16, t + d]; }
  else if (s === 4) { b0 = [5 / 16, d, 5 / 16]; b1 = [11 / 16, t + d, 11 / 16]; }
  else { b0 = [5 / 16, 1 - t - d, 5 / 16]; b1 = [11 / 16, 1 - d, 11 / 16]; }
  emitBox(ctx, mesh, x, y, z, idx, group, b0, b1);
}

function emitLever(ctx, mesh, x, y, z, idx, group, shape) {
  const s = attachSide(ctx, x, y, z, shape.side);
  if (s === 0) emitBox(ctx, mesh, x, y, z, idx, group, ...box(12 / 16, 4 / 16, 6 / 16, 1, 12 / 16, 10 / 16));
  else if (s === 1) emitBox(ctx, mesh, x, y, z, idx, group, ...box(0, 4 / 16, 6 / 16, 4 / 16, 12 / 16, 10 / 16));
  else if (s === 2) emitBox(ctx, mesh, x, y, z, idx, group, ...box(6 / 16, 4 / 16, 12 / 16, 10 / 16, 12 / 16, 1));
  else if (s === 3) emitBox(ctx, mesh, x, y, z, idx, group, ...box(6 / 16, 4 / 16, 0, 10 / 16, 12 / 16, 4 / 16));
  else if (s === 4) emitBox(ctx, mesh, x, y, z, idx, group, ...box(6 / 16, 0, 6 / 16, 10 / 16, 10 / 16, 10 / 16));
  else emitBox(ctx, mesh, x, y, z, idx, group, ...box(6 / 16, 6 / 16, 6 / 16, 10 / 16, 1, 10 / 16));
}

function emitHangingSign(ctx, mesh, x, y, z, idx, group, shape) {
  if (shape.wall) {
    const side = shape.dir >= 0 && shape.dir < 4 ? shape.dir : 3;
    const r = orientBoxSouth([1 / 16, 0, 14.5 / 16, 15 / 16, 10 / 16, 1], side);
    emitBox(ctx, mesh, x, y, z, idx, group, r.slice(0, 3), r.slice(3));
    return;
  }
  emitBox(ctx, mesh, x, y, z, idx, group, ...box(1 / 16, 0, 7 / 16, 15 / 16, 10 / 16, 9 / 16));
  if (shape.attached) {
    emitBox(ctx, mesh, x, y, z, idx, group, ...box(0, 10 / 16, 7.5 / 16, 1, 1, 8.5 / 16));
  } else {
    emitBox(ctx, mesh, x, y, z, idx, group, ...box(1.5 / 16, 10 / 16, 7.5 / 16, 4.5 / 16, 1, 8.5 / 16));
    emitBox(ctx, mesh, x, y, z, idx, group, ...box(11.5 / 16, 10 / 16, 7.5 / 16, 14.5 / 16, 1, 8.5 / 16));
  }
  if (!shape.hanging) {
    emitBox(ctx, mesh, x, y, z, idx, group, ...box(0, 14 / 16, 6 / 16, 1, 1, 10 / 16));
  }
}

function emitSign(ctx, mesh, x, y, z, idx, group, shape) {
  if (shape.wall) {
    const side = shape.dir >= 0 && shape.dir < 4 ? shape.dir : 3;
    // el cartel cuelga de la cara interior del muro: pegado al borde del lado
    if (side === 0) emitBox(ctx, mesh, x, y, z, idx, group, ...box(14 / 16, 6 / 16, 1 / 16, 1, 12 / 16, 15 / 16));
    else if (side === 1) emitBox(ctx, mesh, x, y, z, idx, group, ...box(0, 6 / 16, 1 / 16, 2 / 16, 12 / 16, 15 / 16));
    else if (side === 2) emitBox(ctx, mesh, x, y, z, idx, group, ...box(1 / 16, 6 / 16, 14 / 16, 15 / 16, 12 / 16, 1));
    else emitBox(ctx, mesh, x, y, z, idx, group, ...box(1 / 16, 6 / 16, 0, 15 / 16, 12 / 16, 2 / 16));
    return;
  }
  emitBox(ctx, mesh, x, y, z, idx, group, ...box(7 / 16, 0, 7 / 16, 9 / 16, 10 / 16, 9 / 16));
  emitBox(ctx, mesh, x, y, z, idx, group, ...box(1 / 16, 10 / 16, 7 / 16, 15 / 16, 1, 9 / 16));
}

// Vecinos perpendiculares de una dirección: al mirar hacia el lado alto, la
// izquierda y la derecha en el plano x-z.
const LEFT_OF = [3, 2, 0, 1];
const RIGHT_OF = [2, 3, 1, 0];

function emitStairs(ctx, mesh, x, y, z, idx, group, shape, up) {
  const slab = up ? SLAB_HI : SLAB_LO;
  emitBox(ctx, mesh, x, y, z, idx, group, slab[0], slab[1]);
  const y0 = up ? 0 : 0.5;
  const y1 = up ? 0.5 : 1;
  const d = shape.dir;
  const corner = shape.corner || 'none';
  const step = (side, limitAxis, limitHigh) => {
    const b0 = [0, y0, 0], b1 = [1, y1, 1];
    const ax = dirAxis(side);
    b0[ax] = side === 0 || side === 2 ? 0.5 : 0;
    b1[ax] = side === 0 || side === 2 ? 1 : 0.5;
    if (limitAxis >= 0) {
      b0[limitAxis] = limitHigh ? 0.5 : 0;
      b1[limitAxis] = limitHigh ? 1 : 0.5;
    }
    emitBox(ctx, mesh, x, y, z, idx, group, b0, b1);
  };
  if (corner === 'none' || corner === 'straight') {
    step(d, -1, false);
    return;
  }
  const other = corner.includes('left') ? LEFT_OF[d] : RIGHT_OF[d];
  if (corner.startsWith('inner')) {
    // L: el lado alto se envuelve por dos lados sin solaparse
    step(d, -1, false);
    step(other, dirAxis(d), dirSign(d) < 0);
  } else {
    // esquina exterior: solo el cuarto entre ambos lados
    const b0 = [0, y0, 0], b1 = [1, y1, 1];
    for (const side of [d, other]) {
      const ax = dirAxis(side);
      b0[ax] = side === 0 || side === 2 ? 0.5 : 0;
      b1[ax] = side === 0 || side === 2 ? 1 : 0.5;
    }
    emitBox(ctx, mesh, x, y, z, idx, group, b0, b1);
  }
}

// Enredaderas y glow lichen: lámina fina pegada a cada cara con soporte.
function emitWallPlant(ctx, mesh, x, y, z, idx, group) {
  const dirs = [[1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1], [0, 1, 0], [0, -1, 0]];
  const own = ctx.cat[idx];
  let any = false;
  for (let i = 0; i < 6; i++) {
    const [dx, dy, dz] = dirs[i];
    const code = ctx.at(x + dx, y + dy, z + dz);
    if (!code) continue;
    const nidx = code & 0xFFFF;
    if (!(ctx.full[nidx] || (own && ctx.cat[nidx] === own))) continue;
    any = true;
    const b0 = [0, 0, 0], b1 = [1, 1, 1];
    if (i === 0) b0[0] = 15 / 16;
    else if (i === 1) b1[0] = 1 / 16;
    else if (i === 2) b0[2] = 15 / 16;
    else if (i === 3) b1[2] = 1 / 16;
    else if (i === 4) b0[1] = 15 / 16;
    else b1[1] = 1 / 16;
    emitBox(ctx, mesh, x, y, z, idx, group, b0, b1);
  }
  if (!any) emitCross(ctx, mesh, x, y, z, idx, null);
}

function emitPost(ctx, mesh, x, y, z, idx, group, shape) {
  const h = shape.w / 2;
  emitBox(ctx, mesh, x, y, z, idx, group,
    ...box(0.5 - h, 0, 0.5 - h, 0.5 + h, 1, 0.5 + h));
}

// Orienta una caja del modelo "de pie" (eje +Y) a la dirección `facing`
// de Bedrock: 0 abajo, 1 arriba, 2 norte, 3 sur, 4 oeste, 5 este.
function orientFromUp(p, facing) {
  const [x, y, z] = p;
  if (facing === 0) return [x, 1 - y, z];
  if (facing === 2) return [x, z, 1 - y];
  if (facing === 3) return [x, z, y];
  if (facing === 4) return [1 - y, z, x];
  if (facing === 5) return [y, z, x];
  return [x, y, z];
}

function orientBoxUp(b, facing) {
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  for (const px of [b[0], b[3]]) {
    for (const py of [b[1], b[4]]) {
      for (const pz of [b[2], b[5]]) {
        const p = orientFromUp([px, py, pz], facing);
        for (let a = 0; a < 3; a++) {
          min[a] = Math.min(min[a], p[a]);
          max[a] = Math.max(max[a], p[a]);
        }
      }
    }
  }
  return [min[0], min[1], min[2], max[0], max[1], max[2]];
}

function emitRod(ctx, mesh, x, y, z, idx, group, shape) {
  const facing = shape.facing >= 0 ? shape.facing : 1;
  const boxes = shape.light
    ? [[7, 0, 7, 9, 12, 9], [6, 12, 6, 10, 16, 10]]
    : [[6, 0, 6, 10, 1, 10], [7, 1, 7, 9, 16, 9]];
  for (const b of boxes) {
    const r = orientBoxUp(b.map((v) => v / 16), facing);
    emitBox(ctx, mesh, x, y, z, idx, group, r.slice(0, 3), r.slice(3));
  }
}

function emitLantern(ctx, mesh, x, y, z, idx, group) {
  const hanging = isFullCode(ctx, ctx.at(x, y + 1, z));
  const base = hanging ? 8 / 16 : 0;
  emitBox(ctx, mesh, x, y, z, idx, group,
    ...box(5 / 16, base, 5 / 16, 11 / 16, base + 6 / 16, 11 / 16));
  emitBox(ctx, mesh, x, y, z, idx, group,
    ...box(6 / 16, base + 6 / 16, 6 / 16, 10 / 16, base + 8 / 16, 10 / 16));
}

function emitHopper(ctx, mesh, x, y, z, idx, group) {
  emitBox(ctx, mesh, x, y, z, idx, group, ...box(0, 10 / 16, 0, 1, 11 / 16, 1));
  emitBox(ctx, mesh, x, y, z, idx, group, ...box(2 / 16, 4 / 16, 2 / 16, 14 / 16, 10 / 16, 14 / 16));
  emitBox(ctx, mesh, x, y, z, idx, group, ...box(6 / 16, 0, 6 / 16, 10 / 16, 4 / 16, 10 / 16));
}

function emitBasin(ctx, mesh, x, y, z, idx, group) {
  emitBox(ctx, mesh, x, y, z, idx, group, ...box(0, 0, 0, 1, 2 / 16, 1));
  emitBox(ctx, mesh, x, y, z, idx, group, ...box(0, 2 / 16, 0, 2 / 16, 1, 1));
  emitBox(ctx, mesh, x, y, z, idx, group, ...box(14 / 16, 2 / 16, 0, 1, 1, 1));
  emitBox(ctx, mesh, x, y, z, idx, group, ...box(2 / 16, 2 / 16, 0, 14 / 16, 1, 2 / 16));
  emitBox(ctx, mesh, x, y, z, idx, group, ...box(2 / 16, 2 / 16, 14 / 16, 14 / 16, 1, 1));
}

function emitAnvil(ctx, mesh, x, y, z, idx, group) {
  emitBox(ctx, mesh, x, y, z, idx, group, ...box(2 / 16, 0, 2 / 16, 14 / 16, 4 / 16, 14 / 16));
  emitBox(ctx, mesh, x, y, z, idx, group, ...box(4 / 16, 4 / 16, 4 / 16, 12 / 16, 10 / 16, 12 / 16));
  emitBox(ctx, mesh, x, y, z, idx, group, ...box(0, 10 / 16, 4 / 16, 1, 1, 12 / 16));
}

function emitBrewing(ctx, mesh, x, y, z, idx, group) {
  emitBox(ctx, mesh, x, y, z, idx, group, ...box(4 / 16, 0, 4 / 16, 12 / 16, 2 / 16, 12 / 16));
  emitBox(ctx, mesh, x, y, z, idx, group, ...box(7 / 16, 2 / 16, 7 / 16, 9 / 16, 12 / 16, 9 / 16));
  emitBox(ctx, mesh, x, y, z, idx, group, ...box(5 / 16, 12 / 16, 5 / 16, 11 / 16, 14 / 16, 11 / 16));
}

function emitBell(ctx, mesh, x, y, z, idx, group) {
  emitBox(ctx, mesh, x, y, z, idx, group, ...box(4 / 16, 4 / 16, 4 / 16, 12 / 16, 5 / 16, 12 / 16));
  emitBox(ctx, mesh, x, y, z, idx, group, ...box(5 / 16, 5 / 16, 5 / 16, 11 / 16, 12 / 16, 11 / 16));
  emitBox(ctx, mesh, x, y, z, idx, group, ...box(7 / 16, 12 / 16, 7 / 16, 9 / 16, 1, 9 / 16));
}

function emitGrindstone(ctx, mesh, x, y, z, idx, group) {
  emitBox(ctx, mesh, x, y, z, idx, group, ...box(1 / 16, 0, 4 / 16, 5 / 16, 5 / 16, 12 / 16));
  emitBox(ctx, mesh, x, y, z, idx, group, ...box(11 / 16, 0, 4 / 16, 15 / 16, 5 / 16, 12 / 16));
  emitBox(ctx, mesh, x, y, z, idx, group, ...box(2 / 16, 5 / 16, 6 / 16, 14 / 16, 12 / 16, 10 / 16));
}

function emitStonecutter(ctx, mesh, x, y, z, idx, group) {
  emitBox(ctx, mesh, x, y, z, idx, group, ...box(0, 0, 0, 1, 9 / 16, 1));
  emitBox(ctx, mesh, x, y, z, idx, group, ...box(3 / 16, 9 / 16, 6 / 16, 13 / 16, 12 / 16, 10 / 16));
  emitBox(ctx, mesh, x, y, z, idx, group, ...box(12 / 16, 9 / 16, 6 / 16, 14 / 16, 11 / 16, 10 / 16));
}

function emitLoom(ctx, mesh, x, y, z, idx, group) {
  emitBox(ctx, mesh, x, y, z, idx, group, ...box(0, 0, 0, 1, 3 / 16, 1));
  emitBox(ctx, mesh, x, y, z, idx, group, ...box(0, 3 / 16, 14 / 16, 1, 1, 1));
  emitBox(ctx, mesh, x, y, z, idx, group, ...box(0, 3 / 16, 0, 2 / 16, 12 / 16, 14 / 16));
  emitBox(ctx, mesh, x, y, z, idx, group, ...box(14 / 16, 3 / 16, 0, 1, 12 / 16, 14 / 16));
  emitBox(ctx, mesh, x, y, z, idx, group, ...box(2 / 16, 10 / 16, 0, 14 / 16, 12 / 16, 2 / 16));
}

function emitCampfire(ctx, mesh, x, y, z, idx, group) {
  emitBox(ctx, mesh, x, y, z, idx, group, ...box(2 / 16, 0, 2 / 16, 14 / 16, 4 / 16, 14 / 16));
  emitBox(ctx, mesh, x, y, z, idx, group, ...box(1 / 16, 4 / 16, 5 / 16, 15 / 16, 6 / 16, 7 / 16));
  emitBox(ctx, mesh, x, y, z, idx, group, ...box(1 / 16, 4 / 16, 9 / 16, 15 / 16, 6 / 16, 11 / 16));
  emitBox(ctx, mesh, x, y, z, idx, group, ...box(5 / 16, 4 / 16, 1 / 16, 7 / 16, 6 / 16, 15 / 16));
  emitBox(ctx, mesh, x, y, z, idx, group, ...box(9 / 16, 4 / 16, 1 / 16, 11 / 16, 6 / 16, 15 / 16));
  // lámina superior: su cara de arriba lleva la textura del fuego
  emitBox(ctx, mesh, x, y, z, idx, group, ...box(2 / 16, 6 / 16, 2 / 16, 14 / 16, 7 / 16, 14 / 16));
}

function emitCandle(ctx, mesh, x, y, z, idx, group) {
  emitBox(ctx, mesh, x, y, z, idx, group, ...box(7 / 16, 0, 7 / 16, 9 / 16, 6 / 16, 9 / 16));
  emitBox(ctx, mesh, x, y, z, idx, group, ...box(6 / 16, 6 / 16, 6 / 16, 10 / 16, 7 / 16, 10 / 16));
}

function emitPickle(ctx, mesh, x, y, z, idx, group, shape) {
  const count = Math.max(1, Math.min(4, shape.count < 0 ? 1 : shape.count));
  const pickles = [
    [], [[8, 8, 6, 6]],
    [[10.5, 5.5, 6, 6], [5.5, 10.5, 4, 5]],
    [[6.5, 5.5, 6, 6], [8, 11.25, 4, 5], [11.25, 4.75, 7, 7]],
    [[11.5, 5, 6, 6], [4.5, 12, 4, 5], [12, 10.75, 7, 7], [5, 4.5, 5, 5]],
  ][count];
  for (const [px, pz, w, h] of pickles) {
    const half = w / 2;
    emitBox(ctx, mesh, x, y, z, idx, group,
      [(px - half) / 16, 0, (pz - half) / 16],
      [(px + half) / 16, h / 16, (pz + half) / 16]);
  }
}

function emitEgg(ctx, mesh, x, y, z, idx, group, shape) {
  const hw = shape.w / 2;
  emitBox(ctx, mesh, x, y, z, idx, group,
    ...box(0.5 - hw, 0, 0.5 - hw, 0.5 + hw, shape.h, 0.5 + hw));
  const count = shape.count || 1;
  if (count >= 2) emitBox(ctx, mesh, x, y, z, idx, group, ...box(11 / 16, 0, 7 / 16, 15 / 16, 5 / 16, 11 / 16));
  if (count >= 3) emitBox(ctx, mesh, x, y, z, idx, group, ...box(2 / 16, 0, 7 / 16, 5 / 16, 4 / 16, 10 / 16));
  if (count >= 4) emitBox(ctx, mesh, x, y, z, idx, group, ...box(6 / 16, 0, 10 / 16, 9 / 16, 3 / 16, 13 / 16));
}

function emitDripstone(ctx, mesh, x, y, z, idx, group, shape) {
  const thick = shape.thick;
  const w = thick === 'tip' ? 2 / 16 : thick === 'frustum' ? 4 / 16
    : thick === 'middle' ? 6 / 16 : 8 / 16;
  const aboveCode = ctx.at(x, y + 1, z);
  const above = aboveCode ? ctx.shapes[aboveCode & 0xFFFF] : null;
  const hanging = above && above.k === 'dripstone';
  const widths = [w, Math.max(2 / 16, w - 2 / 16), Math.max(1 / 16, w - 4 / 16)];
  const ws = hanging ? [...widths].reverse() : widths;
  for (let i = 0; i < 3; i++) {
    const hw = ws[i] / 2;
    const y0 = i / 3, y1 = (i + 1) / 3;
    emitBox(ctx, mesh, x, y, z, idx, group,
      ...box(0.5 - hw, hanging ? 1 - y1 : y0, 0.5 - hw,
        0.5 + hw, hanging ? 1 - y0 : y1, 0.5 + hw));
  }
}

function emitPistonHead(ctx, mesh, x, y, z, idx, group) {
  emitBox(ctx, mesh, x, y, z, idx, group, ...box(0, 0, 0, 1, 4 / 16, 1));
  emitBox(ctx, mesh, x, y, z, idx, group, ...box(6 / 16, 4 / 16, 6 / 16, 10 / 16, 12 / 16, 10 / 16));
}

function emitHook(ctx, mesh, x, y, z, idx, group) {
  emitBox(ctx, mesh, x, y, z, idx, group, ...box(6 / 16, 0, 6 / 16, 10 / 16, 6 / 16, 10 / 16));
  emitBox(ctx, mesh, x, y, z, idx, group, ...box(7 / 16, 6 / 16, 7 / 16, 9 / 16, 8 / 16, 9 / 16));
}

function emitLectern(ctx, mesh, x, y, z, idx, group) {
  emitBox(ctx, mesh, x, y, z, idx, group, ...box(0, 0, 0, 1, 4 / 16, 1));
  emitBox(ctx, mesh, x, y, z, idx, group, ...box(4 / 16, 4 / 16, 6 / 16, 12 / 16, 12 / 16, 10 / 16));
  emitBox(ctx, mesh, x, y, z, idx, group, ...box(0, 12 / 16, 4 / 16, 1, 1, 12 / 16));
}

function emitPotBlock(ctx, mesh, x, y, z, idx, group) {
  emitBox(ctx, mesh, x, y, z, idx, group, ...box(2 / 16, 0, 2 / 16, 14 / 16, 14 / 16, 14 / 16));
  emitBox(ctx, mesh, x, y, z, idx, group, ...box(4 / 16, 14 / 16, 4 / 16, 12 / 16, 1, 12 / 16));
}

function emitScaffold(ctx, mesh, x, y, z, idx, group) {
  for (const px of [0, 14]) {
    for (const pz of [0, 14]) {
      emitBox(ctx, mesh, x, y, z, idx, group,
        ...box(px / 16, 0, pz / 16, (px + 2) / 16, 1, (pz + 2) / 16));
    }
  }
  emitBox(ctx, mesh, x, y, z, idx, group, ...box(0, 14 / 16, 0, 1, 1, 1));
}

function emitBanner(ctx, mesh, x, y, z, idx, group, shape) {
  const side = shape.side;
  if (side >= 0 && side < 4) {
    const b0 = [1 / 16, 1 / 16, 1 / 16], b1 = [15 / 16, 15 / 16, 15 / 16];
    if (side === 0) { b0[0] = 14 / 16; b1[0] = 1; }
    else if (side === 1) { b0[0] = 0; b1[0] = 2 / 16; }
    else if (side === 2) { b0[2] = 14 / 16; b1[2] = 1; }
    else { b0[2] = 0; b1[2] = 2 / 16; }
    emitBox(ctx, mesh, x, y, z, idx, group, b0, b1);
    return;
  }
  emitBox(ctx, mesh, x, y, z, idx, group, ...box(7 / 16, 0, 7 / 16, 9 / 16, 1, 9 / 16));
  emitBox(ctx, mesh, x, y, z, idx, group, ...box(1 / 16, 1 / 16, 7 / 16, 15 / 16, 15 / 16, 9 / 16));
}

function emitHead(ctx, mesh, x, y, z, idx, group) {
  emitBox(ctx, mesh, x, y, z, idx, group, ...box(4 / 16, 0, 4 / 16, 12 / 16, 8 / 16, 12 / 16));
}

function emitConduit(ctx, mesh, x, y, z, idx, group) {
  emitBox(ctx, mesh, x, y, z, idx, group, ...box(5 / 16, 5 / 16, 5 / 16, 11 / 16, 11 / 16, 11 / 16));
}

function emitShape(ctx, mesh, x, y, z, idx, group, shape) {
  switch (shape.k) {
    case 'slab_bottom':
      emitBox(ctx, mesh, x, y, z, idx, group, SLAB_LO[0], SLAB_LO[1]);
      break;
    case 'slab_top':
      emitBox(ctx, mesh, x, y, z, idx, group, SLAB_HI[0], SLAB_HI[1]);
      break;
    case 'stairs_bottom':
      emitStairs(ctx, mesh, x, y, z, idx, group, shape, false);
      break;
    case 'stairs_top':
      emitStairs(ctx, mesh, x, y, z, idx, group, shape, true);
      break;
    case 'voxel': {
      // cajas exactas extraídas del shapes.brarchive del propio juego
      const boxes = voxelShape(shape.name);
      if (boxes) {
        for (const b of boxes) {
          if (b[0] >= b[3] || b[1] >= b[4] || b[2] >= b[5]) continue;
          emitBox(ctx, mesh, x, y, z, idx, group,
            [b[0] / 16, b[1] / 16, b[2] / 16],
            [b[3] / 16, b[4] / 16, b[5] / 16]);
        }
      }
      break;
    }
    case 'wire': emitWire(ctx, mesh, x, y, z, idx, group); break;
    case 'repeater':
    case 'comparator': emitRedstoneDevice(ctx, mesh, x, y, z, idx, group, shape); break;
    case 'door': emitDoor(ctx, mesh, x, y, z, idx, group, shape); break;
    case 'trapdoor': emitTrapdoor(ctx, mesh, x, y, z, idx, group, shape); break;
    case 'gate': emitGate(ctx, mesh, x, y, z, idx, group, shape); break;
    case 'fence': emitFence(ctx, mesh, x, y, z, idx, group); break;
    case 'wall': emitWall(ctx, mesh, x, y, z, idx, group, shape); break;
    case 'pane':
    case 'bars': emitPane(ctx, mesh, x, y, z, idx, group); break;
    case 'torch': emitTorch(ctx, mesh, x, y, z, idx, group, shape); break;
    case 'ladder': emitLadder(ctx, mesh, x, y, z, idx, group, shape); break;
    case 'button': emitButton(ctx, mesh, x, y, z, idx, group, shape); break;
    case 'lever': emitLever(ctx, mesh, x, y, z, idx, group, shape); break;
    case 'plate':
      emitBox(ctx, mesh, x, y, z, idx, group, ...box(1 / 16, 0, 1 / 16, 15 / 16, 1 / 16, 15 / 16));
      break;
    case 'snow':
      emitBox(ctx, mesh, x, y, z, idx, group, ...box(0, 0, 0, 1, shape.h, 1));
      break;
    case 'carpet':
      emitBox(ctx, mesh, x, y, z, idx, group, ...box(0, 0, 0, 1, 1 / 16, 1));
      break;
    case 'rail':
      emitBox(ctx, mesh, x, y, z, idx, group, ...box(0, 0, 0, 1, 1 / 16, 1));
      break;
    case 'bed':
      emitBed(ctx, mesh, x, y, z, idx, group, shape);
      break;
    case 'chest':
      emitBox(ctx, mesh, x, y, z, idx, group, ...box(1 / 16, 0, 1 / 16, 15 / 16, 10 / 16, 15 / 16));
      emitBox(ctx, mesh, x, y, z, idx, group, ...box(1 / 16, 10 / 16, 1 / 16, 15 / 16, 14 / 16, 15 / 16));
      break;
    case 'cactus':
      emitBox(ctx, mesh, x, y, z, idx, group, ...box(1 / 16, 0, 1 / 16, 15 / 16, 1, 15 / 16));
      break;
    case 'shulker': emitShulker(ctx, mesh, x, y, z, idx, group); break;
    case 'cross': emitCross(ctx, mesh, x, y, z, idx, shape); break;
    case 'geo': emitGeo(ctx, mesh, x, y, z, idx, group, shape); break;
    case 'bush': emitBush(ctx, mesh, x, y, z, idx, group); break;
    case 'bamboo': emitBamboo(ctx, mesh, x, y, z, idx, group, shape); break;
    case 'ground': emitGround(ctx, mesh, x, y, z, idx, group, shape); break;
    case 'cocoa': emitCocoa(ctx, mesh, x, y, z, idx, group, shape); break;
    case 'inset': emitInset(ctx, mesh, x, y, z, idx, group, shape); break;
    case 'dragon_egg': emitDragonEgg(ctx, mesh, x, y, z, idx, group); break;
    case 'frame': emitFrame(ctx, mesh, x, y, z, idx, group, shape); break;
    case 'bookshelf': emitBookshelf(ctx, mesh, x, y, z, idx, group, shape); break;
    case 'beacon': emitBeacon(ctx, mesh, x, y, z, idx, group); break;
    case 'ghast': emitGhast(ctx, mesh, x, y, z, idx, group); break;
    case 'end_portal': emitEndPortal(ctx, mesh, x, y, z, idx, group); break;
    case 'portal': emitPortal(ctx, mesh, x, y, z, idx, group, shape); break;
    case 'enchant': emitEnchant(ctx, mesh, x, y, z, idx, group); break;
    case 'sign': emitSign(ctx, mesh, x, y, z, idx, group, shape); break;
    case 'hanging_sign': emitHangingSign(ctx, mesh, x, y, z, idx, group, shape); break;
    case 'pot':
      emitBox(ctx, mesh, x, y, z, idx, group, ...box(4 / 16, 0, 4 / 16, 12 / 16, 6 / 16, 12 / 16));
      break;
    case 'cake':
      emitBox(ctx, mesh, x, y, z, idx, group, ...box(1 / 16, 0, 1 / 16, 15 / 16, 8 / 16, 15 / 16));
      break;
    case 'pad':
      emitBox(ctx, mesh, x, y, z, idx, group, ...box(0, 0, 0, 1, 1 / 16, 1));
      break;
    case 'daylight':
      emitBox(ctx, mesh, x, y, z, idx, group, ...box(0, 0, 0, 1, 6 / 16, 1));
      break;
    case 'wall_plant': emitWallPlant(ctx, mesh, x, y, z, idx, group); break;
    case 'post': emitPost(ctx, mesh, x, y, z, idx, group, shape); break;
    case 'rod': emitRod(ctx, mesh, x, y, z, idx, group, shape); break;
    case 'lantern': emitLantern(ctx, mesh, x, y, z, idx, group); break;
    case 'hopper': emitHopper(ctx, mesh, x, y, z, idx, group); break;
    case 'basin': emitBasin(ctx, mesh, x, y, z, idx, group); break;
    case 'anvil': emitAnvil(ctx, mesh, x, y, z, idx, group); break;
    case 'brewing': emitBrewing(ctx, mesh, x, y, z, idx, group); break;
    case 'bell': emitBell(ctx, mesh, x, y, z, idx, group); break;
    case 'grindstone': emitGrindstone(ctx, mesh, x, y, z, idx, group); break;
    case 'stonecutter': emitStonecutter(ctx, mesh, x, y, z, idx, group); break;
    case 'loom': emitLoom(ctx, mesh, x, y, z, idx, group); break;
    case 'campfire': emitCampfire(ctx, mesh, x, y, z, idx, group); break;
    case 'candle': emitCandle(ctx, mesh, x, y, z, idx, group, shape); break;
    case 'pickle': emitPickle(ctx, mesh, x, y, z, idx, group, shape); break;
    case 'egg': emitEgg(ctx, mesh, x, y, z, idx, group, shape); break;
    case 'dripstone': emitDripstone(ctx, mesh, x, y, z, idx, group, shape); break;
    case 'piston_head': emitPistonHead(ctx, mesh, x, y, z, idx, group); break;
    case 'hook': emitHook(ctx, mesh, x, y, z, idx, group); break;
    case 'lectern': emitLectern(ctx, mesh, x, y, z, idx, group); break;
    case 'pot_block': emitPotBlock(ctx, mesh, x, y, z, idx, group); break;
    case 'scaffold': emitScaffold(ctx, mesh, x, y, z, idx, group); break;
    case 'banner': emitBanner(ctx, mesh, x, y, z, idx, group, shape); break;
    case 'head': emitHead(ctx, mesh, x, y, z, idx, group); break;
    case 'conduit': emitConduit(ctx, mesh, x, y, z, idx, group); break;
  }
}


// ------------------------------------------------- espera a vecinos del tile
// máscara de vecinos laterales presentes: 1 +x, 2 -x, 4 +z, 8 -z
function sideMask(ch) {
  let mask = 0;
  if ((chunks.has(chunkKey(ch.dim, ch.cx + 1, ch.cz)) || empty.has(chunkKey(ch.dim, ch.cx + 1, ch.cz)) || halos.has(chunkKey(ch.dim, ch.cx + 1, ch.cz)))) mask |= 1;
  if ((chunks.has(chunkKey(ch.dim, ch.cx - 1, ch.cz)) || empty.has(chunkKey(ch.dim, ch.cx - 1, ch.cz)) || halos.has(chunkKey(ch.dim, ch.cx - 1, ch.cz)))) mask |= 2;
  if ((chunks.has(chunkKey(ch.dim, ch.cx, ch.cz + 1)) || empty.has(chunkKey(ch.dim, ch.cx, ch.cz + 1)) || halos.has(chunkKey(ch.dim, ch.cx, ch.cz + 1)))) mask |= 4;
  if ((chunks.has(chunkKey(ch.dim, ch.cx, ch.cz - 1)) || empty.has(chunkKey(ch.dim, ch.cx, ch.cz - 1)) || halos.has(chunkKey(ch.dim, ch.cx, ch.cz - 1)))) mask |= 8;
  return mask;
}

function emitRequested(ch, request) {
  const key=chunkKey(ch.dim,ch.cx,ch.cz);
  if(!current(key,request)) return;
  request.meshed=true;
  dirty.delete(key);
  meshChunk(ch,request.gen,request.id,false,request.lighting,request.biomeTint);
}

function meshOrWait(ch, request, waitMask) {
  const key = chunkKey(ch.dim, ch.cx, ch.cz);
  const prev = waiting.get(key);
  if (prev) { clearTimeout(prev.timer); waiting.delete(key); }
  const missing = (waitMask || 0) & ~sideMask(ch);
  if (!missing) { emitRequested(ch, request); return; }
  self.postMessage({ type: 'queued', key, gen:request.gen, requestId:request.id });
  const timer = setTimeout(() => {
    const w = waiting.get(key);
    if (!w || w.request !== request) return;
    waiting.delete(key);
    emitRequested(ch,request);
  }, WAIT_MS);
  waiting.set(key, { ch, request, waitMask: waitMask || 0, timer });
}

function wakeWaiters() {
  for (const [key, w] of waiting) {
    if ((w.waitMask & ~sideMask(w.ch)) !== 0) continue;
    clearTimeout(w.timer);
    waiting.delete(key);
    emitRequested(w.ch,w.request);
  }
}

// Cruz oficial (geometry.cross del propio juego): dos planos de 20.4 px
// girados ±45° alrededor del centro, no dos planos alineados a los ejes.
const CROSS_HALF = 20.4 / 32; // en bloques
function emitCross(ctx, mesh, x, y, z, idx, shape) {
  // plantas dobles: la mitad superior usa la textura de arriba y la inferior
  // la de abajo; una flor simple usa la lateral para ambas
  const face = shape && shape.upper !== undefined ? (shape.upper ? 0 : 2) : 1;
  const tile = ctx.tiles[idx * 3 + face];
  const color = ctx.tintAt(idx,face,x,y,z);
  const S = Math.SQRT1_2;
  for (let plane = 0; plane < 2; plane++) {
    const dx = (plane === 0 ? S : -S) * CROSS_HALF;
    const dz = S * CROSS_HALF;
    const ax = 0.5 - dx, az = 0.5 - dz;
    const bx = 0.5 + dx, bz = 0.5 + dz;
    // [x, y, z, u, v] con v=0 arriba y v=15 abajo (como el resto del atlas)
    const pts = [
      [ax, 0, az, 0, 15], [bx, 0, bz, 15, 15],
      [bx, 1, bz, 15, 0], [ax, 1, az, 0, 0],
    ];
    for (let flip = 0; flip < 2; flip++) {
      const order = flip ? [1, 0, 3, 2] : [0, 1, 2, 3];
      for (const k of order) {
        const p = pts[k];
        mesh.vertexP(Math.round((x + p[0]) * 16),
          Math.round((y + p[1] + 64) * 16),
          Math.round((z + p[2]) * 16),
          tile | (p[3] << 12) | (p[4] << 16) | (255 << 20), color);
      }
    }
  }
}

function shadeRange(mesh,first,level){
  if(level===15)return;
  const m=lightMultiplier(level);
  for(let i=first*3+1;i<mesh.nv*3;i+=3){
    const packed=mesh.verts[i],shade=(packed>>>20)&255;
    mesh.verts[i]=(packed&~(255<<20))|(Math.round(shade*m)<<20);
  }
}
function meshChunk(ch, genId, requestId, remesh=false, lighting=false, biomeTint=false) {
  // buffers reutilizados entre chunks: mallar ya no reserva ~1 MB por chunk,
  // solo la copia exacta que se transfiere al hilo principal
  const solid = POOL_SOLID; solid.nv = 0;
  const cutouts = POOL_CUT; cutouts.nv = 0;
  const liquid = POOL_LIQUID; liquid.nv = 0;
  const ctx = makeReadCtx(ch);
  ctx.tintAt=makeTintSampler(ch.tintPacked,ch.biomeKinds,ch.biomeMasks,biomeTint?ch.biomeAt:null,biomeColors);
  if(lighting)ctx.lightAt=buildLightField(ctx,ch.dim===0,Y_MIN,Y_MAX).at;
  // quads por sección y por buffer: permite dibujar solo lo visible
  // u32: una sección llena de piezas (vallas, muros) puede pasar de 65535 quads
  const secO = new Uint32Array(SECTIONS);
  const secC = new Uint32Array(SECTIONS);
  const secL = new Uint32Array(SECTIONS);
  let minSec = SECTIONS, maxSec = -1, unsupportedLayers = 0;
  // Grafo de visibilidad por sección: bits 0-5 = caras con muro opaco,
  // bit 6 = sección completamente opaca. Las secciones vacías quedan a 0
  // (todo transitable).
  const sec = new Uint8Array(SECTIONS);
  const links = new Uint8Array(SECTIONS * 6).fill(63);
  for (let s = 0; s < SECTIONS; s++) {
    if (!ch.occupied[s]) continue;
    if (s < minSec) minSec = s;
    if (s > maxSec) maxSec = s;
    const q0 = solid.nv, q1 = cutouts.nv, q2 = liquid.nv;
    const baseY = (s - 4) * 16;
    const base = s * 4096;
    let flags = 63;
    let solidSec = 1, anyOpaque = false;
    for (let pos = 0; pos < 4096; pos++) {
      const code = ch.codes[base + pos];
      if (!code || !ch.full[code & 0xFFF]) {
        solidSec = 0;
        const x = pos & 15, z = (pos >> 4) & 15, y = pos >> 8;
        if (x === 0) flags &= ~1;
        if (x === 15) flags &= ~2;
        if (y === 0) flags &= ~4;
        if (y === 15) flags &= ~8;
        if (z === 0) flags &= ~16;
        if (z === 15) flags &= ~32;
      } else anyOpaque = true;
      if (!code) continue;
      const idx = code & 0xFFF;
      const group = code >>> 12;
      const x = pos & 15;
      const z = (pos >> 4) & 15;
      const y = baseY + (pos >> 8);
      const shape = ch.shapes[idx];
      const orient = ch.axes[idx];
      const level=ctx.lightAt?Math.max(ctx.emission[idx]||0,ctx.lightAt(x,y,z)):15;
      if (group === G_CROSS) {
        const before=cutouts.nv;
        emitCross(ctx, cutouts, x, y, z, idx, shape);
        shadeRange(cutouts,before,level);
      } else if (group === G_WATER || group === G_LAVA) {
        const before=liquid.nv;
        emitCube(ctx, liquid, x, y, z, idx, group, orient);
        shadeRange(liquid,before,level);
      } else if (shape) {
        const mesh=ch.cut[idx]?cutouts:solid,before=mesh.nv;
        emitShape(ctx,mesh,x,y,z,idx,group,shape);
        shadeRange(mesh,before,level);
      } else {
        recordCube(ctx, x, y, z, idx, group, orient, baseY);
      }
    }
    for (const layer of ch.overlays.get(s) || []) {
      for (let pos = 0; pos < 4096; pos++) {
        const code = layer[pos];
        if (!code) continue;
        const idx = code & 4095, group = code >>> 12;
        const shape = ch.shapes[ch.codes[base + pos] & 4095];
        const before=liquid.nv;
        if ((group === G_WATER || group === G_LAVA) &&
            (shape?.k === 'slab_bottom' || shape?.k === 'slab_top')) {
          emitSlabLiquid(ctx, liquid, pos & 15, baseY + (pos >> 8), (pos >> 4) & 15, idx, group, shape);
        } else if ((group===G_WATER||group===G_LAVA) &&
            (shape?.k==='stairs_bottom'||shape?.k==='stairs_top')) {
          emitStairLiquid(ctx,liquid,pos&15,baseY+(pos>>8),(pos>>4)&15,idx,group,shape);
        } else unsupportedLayers++;
        if(ctx.lightAt)shadeRange(liquid,before,Math.max(ctx.emission[idx]||0,ctx.lightAt(pos&15,baseY+(pos>>8),(pos>>4)&15)));
      }
    }
    greedySection(solid, cutouts, baseY);
    for (let i = 0; i < gWritten; i++) {
      const gi = G_WRITTEN[i];
      G_A[gi] = 0;
      G_B[gi] = 0;
    }
    gWritten = 0;
    sec[s] = flags | (solidSec ? 64 : 0);
    if (anyOpaque) sectionLinks(ch.codes, base, ch.full, flags, links, s * 6);
    secO[s] = (solid.nv - q0) >> 2;
    secC[s] = (cutouts.nv - q1) >> 2;
    secL[s] = (liquid.nv - q2) >> 2;
  }
  const s = finishPair(solid, cutouts);
  const l = liquid.finish();
  self.postMessage({
    type: 'mesh', key: chunkKey(ch.dim, ch.cx, ch.cz), cx: ch.cx, cz: ch.cz, dim: ch.dim,
    gen: genId, requestId, remesh, unsupportedLayers, decodeErrors:ch.decodeErrors.length,
    minY: maxSec < 0 ? Y_MIN : (minSec - 4) * 16,
    maxY: maxSec < 0 ? Y_MAX + 1 : (maxSec - 4) * 16 + 16,
    sec: sec.buffer,
    links: links.buffer,
    secO: secO.buffer,
    secC: secC.buffer,
    secL: secL.buffer,
    solid: { vertices: s.vertices.buffer, quads: s.quads, cutout: s.cutout, it: s.it },
    liquid: { vertices: l.vertices.buffer, quads: l.quads, it: l.it },
  }, [s.vertices.buffer, l.vertices.buffer, sec.buffer,
    secO.buffer, secC.buffer, secL.buffer, links.buffer]);
}

let gen = 0;

function shareHalo(msg,request,ch) {
  if(!msg.shareHalo) return;
  // Only send boundary columns, not the full decoded voxel volume.
  const halo=ch ? makeHalo(ch) : null;
  self.postMessage({type:'halo',key:msg.key,cx:msg.cx,cz:msg.cz,dim:msg.dim,gen:msg.gen,requestId:request.id,halo},
    halo ? [halo.codes.buffer,halo.offsets.buffer] : []);
}

async function handleLoad(msg,request) {
  await assetsReady;
  const key = msg.key || chunkKey(msg.dim | 0, msg.cx, msg.cz);
  if(!current(key,request)) return;
  const cached = chunks.get(key);
  if (cached) {
    chunks.delete(key);
    chunks.set(key, cached);
    shareHalo(msg,request,cached);
    wakeWaiters();
    meshOrWait(cached, request, msg.waitMask);
    return;
  }
  let data;
  if(!empty.has(key)) {
    const res = await fetch(`/api/chunk?x=${msg.cx}&z=${msg.cz}&dim=${msg.dim}&format=bin`,{signal:request.controller.signal});
    if (!res.ok) throw new Error('HTTP ' + res.status);
    data = res.headers?.get('content-type')?.startsWith('application/x-minecraftvisor-chunk')
      ? decodeBinaryChunk(await res.arrayBuffer()) : await res.json();
  }
  if(!current(key,request)) return;
  if (!data?.sections?.length) {
    if (!data?.decode_errors?.length) empty.add(key);
    shareHalo(msg,request,null);
    trimChunks();
    wakeWaiters();
    self.postMessage({type:'empty',key,cx:msg.cx,cz:msg.cz,dim:msg.dim|0,gen:msg.gen,requestId:request.id,decodeErrors:data?.decode_errors?.length || 0});
    return;
  }
  const ch = decodeChunk({ ...data, cx: msg.cx, cz: msg.cz, dim: msg.dim | 0 });
  chunks.set(key,ch);
  shareHalo(msg,request,ch);
  trimChunks();
  // Mark already emitted neighbors BEFORE waking waiters, so newly built
  // meshes are not needlessly remeshed with the same neighbor data.
  scheduleNeighbors(ch.cx,ch.cz,ch.dim);
  wakeWaiters();
  meshOrWait(ch,request,msg.waitMask);
}

function removeRequest(key,request) {
  request?.controller.abort();
  const w=waiting.get(key);
  if(w) clearTimeout(w.timer);
  waiting.delete(key);
  dirty.delete(key);
  active.delete(key);
}

function clearRequests(nextGen) {
  for(const [key,req] of active) removeRequest(key,req);
  if(dirtyTimer!==null) clearTimeout(dirtyTimer);
  dirtyTimer=null; dirtySince=0; dirty.clear(); chunks.clear(); empty.clear(); halos.clear();
  gen=nextGen;
}

self.onmessage = (event) => {
  const msg=event.data;
  if(msg.type==='load') {
    if(msg.gen<gen) return;
    if(msg.gen>gen) clearRequests(msg.gen);
    const key=msg.key || chunkKey(msg.dim|0,msg.cx,msg.cz);
    if(active.has(key)) removeRequest(key,active.get(key));
    const request={id:msg.requestId,gen:msg.gen,controller:new AbortController(),meshed:false,lighting:msg.lighting===true,biomeTint:msg.biomeTint===true};
    active.set(key,request);
    handleLoad(msg,request).catch(err=>{
      if(!current(key,request)) return;
      self.postMessage({type:'error',key,gen:msg.gen,requestId:request.id,message:String(err?.stack||err)});
      removeRequest(key,request);
    });
  } else if(msg.type==='halo' && msg.gen===gen) {
    const key=chunkKey(msg.dim,msg.cx,msg.cz);
    if(!chunks.has(key) && !halos.has(key)) {
      halos.set(key,{cx:msg.cx,cz:msg.cz,dim:msg.dim,halo:msg.halo});
      trimChunks();
      if(msg.halo) scheduleNeighbors(msg.cx,msg.cz,msg.dim);
      wakeWaiters();
    }
  } else if(msg.type==='remove') {
    const request=active.get(msg.key);
    if(request && request.gen===msg.gen && request.id===msg.requestId) {
      removeRequest(msg.key,request);
      trimChunks();
    }
  } else if(msg.type==='clear' && msg.gen>=gen) clearRequests(msg.gen|0);
};
