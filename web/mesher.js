// Worker de meshing: convierte subchunks Bedrock en mallas de vértices.
import { loadTextureAssets, appearance } from './textures.js';

const Y_MIN = -64;
const Y_MAX = 319;
const SECTIONS = (Y_MAX - Y_MIN + 1) / 16; // 24
const CHUNK_VOL = 256 * (Y_MAX - Y_MIN + 1);

// Grupos de material empaquetados en el código de 16 bits: (grupo << 12) | idx
const G_SOLID = 1, G_WATER = 2, G_LAVA = 3, G_LEAVES = 4, G_GLASS = 5, G_ICE = 6,
  G_GEL = 7, G_CROSS = 8;

const chunks = new Map(); // key -> {cx, cz, dim, names, codes, occupied, tiles, tints}
const MAX_CHUNKS = 72; // caché LRU: al volver a una zona no se re-descarga ni re-decodifica

const assetsReady = loadTextureAssets().catch((err) => {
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

// Formas parciales: 0 cubo, 1 losa inferior, 2 losa superior,
// 3 escalera, 4 escalera invertida (dirección en los bits 4-5).
function shapeOf(name, states) {
  const key = name.replace(/^minecraft:/, '');
  const s = states || {};
  if (key.includes('slab')) {
    const half = s['minecraft:vertical_half'];
    if (key.includes('double') || half === 'double') return 0; // losa doble = cubo
    const top = half === 'top' || s.top_slot_bit === 1 || s.top_slot_bit === true;
    return top ? 2 : 1;
  }
  if (key.includes('stairs')) {
    const up = s.upside_down_bit === 1 || s.upside_down_bit === true;
    const dir = Number(s.weirdo_direction ?? s.direction ?? 0) & 3 || 0;
    return (up ? 4 : 3) | (dir << 4);
  }
  return 0;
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

function decodeChunk(msg) {
  const names = ['minecraft:air'];
  const nameIndex = new Map([['minecraft:air', 0]]);
  const paletteCode = [0];
  const shapes = [0];
  const axes = [0];
  const full = [0]; // 1 = cubo opaco completo (para el grafo de visibilidad)
  const codes = new Uint16Array(CHUNK_VOL);
  const occupied = new Uint8Array(SECTIONS);
  for (const sec of msg.sections || []) {
    const cy = sec.cy | 0;
    if (cy < -4 || cy > 19) continue;
    const palette = sec.palette || [];
    const local = new Array(palette.length);
    let hasSolid = false;
    for (let i = 0; i < palette.length; i++) {
      const nm = palette[i].name || 'minecraft:air';
      const shape = shapeOf(nm, palette[i].states);
      const orient = axisOf(nm, palette[i].states);
      const cacheKey = nm + '#' + shape + '#' + orient;
      let idx = nameIndex.get(cacheKey);
      if (idx === undefined) {
        idx = names.length;
        names.push(nm);
        nameIndex.set(cacheKey, idx);
        shapes[idx] = shape;
        axes[idx] = orient;
        const info = appearance(nm);
        full[idx] = info.opaque && shape === 0 ? 1 : 0;
        paletteCode[idx] = info.air ? 0 : (groupNumber(info) << 12) | idx;
      }
      local[i] = idx;
      if (!appearance(nm).air) hasSolid = true;
    }
    if (!hasSolid) continue;
    occupied[cy + 4] = 1;
    const base = (cy + 4) * 4096;
    const bits = sec.bits | 0;
    if (bits === 0) {
      const code = paletteCode[local[0]];
      if (code) codes.fill(code, base, base + 4096);
      continue;
    }
    const words = new Uint32Array(b64ToBuffer(sec.words));
    const perWord = Math.floor(32 / bits);
    const mask = (1 << bits) - 1;
    for (let pos = 0; pos < 4096; pos++) {
      const word = words[(pos / perWord) | 0];
      const shift = (pos % perWord) * bits;
      const p = (word >>> shift) & mask;
      // Bedrock indexa con Y como componente rápida: pos = x·256 + z·16 + y.
      // Internamente usamos el orden canónico y·256 + z·16 + x.
      const x = (pos >> 8) & 15;
      const z = (pos >> 4) & 15;
      const y = pos & 15;
      codes[base + (y << 8) + (z << 4) + x] = paletteCode[local[p] || 0];
    }
  }
  // tablas por índice de paleta: tiles (top, side, bottom) y tints (9 floats)
  const n = names.length;
  const tiles = new Int16Array(n * 3);
  const tints = new Float32Array(n * 9);
  for (let i = 0; i < n; i++) {
    const info = appearance(names[i]);
    tiles[i * 3] = info.tiles[0];
    tiles[i * 3 + 1] = info.tiles[1];
    tiles[i * 3 + 2] = info.tiles[2];
    for (let f = 0; f < 3; f++) {
      const tint = info.tints[f] || [1, 1, 1];
      tints[i * 9 + f * 3] = tint[0];
      tints[i * 9 + f * 3 + 1] = tint[1];
      tints[i * 9 + f * 3 + 2] = tint[2];
    }
  }
  return { cx: msg.cx, cz: msg.cz, dim: msg.dim | 0, names, codes, occupied, tiles, tints, shapes, axes, full };
}

function chunkKey(dim, cx, cz) { return dim + ':' + cx + ',' + cz; }

function getCode(ch, x, y, z) {
  if (y < Y_MIN || y > Y_MAX) return 0;
  let target = ch;
  let lx = x, lz = z;
  if (x < 0 || x > 15 || z < 0 || z > 15) {
    const cx = ch.cx + (x < 0 ? -1 : x > 15 ? 1 : 0);
    const cz = ch.cz + (z < 0 ? -1 : z > 15 ? 1 : 0);
    target = chunks.get(chunkKey(ch.dim, cx, cz));
    if (!target) return 0;
    lx = (x + 16) & 15;
    lz = (z + 16) & 15;
  }
  return target.codes[(y - Y_MIN) * 256 + lz * 16 + lx];
}

// ---------------------------------------------------------------- buffers
// Vértice empaquetado en 3 uint32 (12 bytes):
//   [0] posición: x (9 bits, 1/16 bloque) | z (9 bits) | y+64 (13 bits)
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
    a[p] = xi | (zi << 9) | (yi << 18);
    a[p + 1] = (tile < 0 ? 0 : tile) | (Math.round(u * 15) << 12) |
      (Math.round(v * 15) << 16) | (shadeB << 20);
    a[p + 2] = (Math.round(r * 255) & 255) | ((Math.round(g * 255) & 255) << 8) |
      ((Math.round(b * 255) & 255) << 16);
    this.nv++;
  }

  finish() {
    const vertices = this.verts.slice(0, this.nv * 3);
    return { vertices, quads: this.nv / 4, it: this.nv <= 65536 ? 0 : 1 };
  }
}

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

function emitCube(mesh, ch, x, y, z, idx, group, orient = 0) {
  const tiles = ch.tiles, tints = ch.tints, codes = ch.codes;
  // lectura rápida dentro del chunk; fuera de bordes delega en getCode
  const at = (ax, ay, az) => (ax >= 0 && ax < 16 && az >= 0 && az < 16 &&
    ay >= Y_MIN && ay <= Y_MAX)
    ? codes[(ay - Y_MIN) * 256 + (az << 4) + ax]
    : getCode(ch, ax, ay, az);
  for (let f = 0; f < 6; f++) {
    const face = FACES[f];
    const axis = face.axis;
    const sign = face.sign;
    const nx = axis === 0 ? sign : 0;
    const ny = axis === 1 ? sign : 0;
    const nz = axis === 2 ? sign : 0;
    const ncode = at(x + nx, y + ny, z + nz);
    if (ncode) {
      const ng = ncode >>> 12;
      if (ng === G_SOLID) continue;
      if (ng === group && group !== G_SOLID) continue;
    }
    // tronco orientado: los anillos van en las caras perpendiculares a su eje
    const kind = orient ? (axis === orient - 1 ? 0 : 1) : face.kind;
    const tile = tiles[idx * 3 + kind];
    const tr = tints[idx * 9 + kind * 3];
    const tg = tints[idx * 9 + kind * 3 + 1];
    const tb = tints[idx * 9 + kind * 3 + 2];
    const ta = TANGENTS[axis][0];
    const tb2 = TANGENTS[axis][1];
    // orden de esquinas con winding CCW visto desde fuera
    const flip = axis === 0 ? sign < 0 : axis === 1 ? sign > 0 : sign < 0;
    const corners = flip ? CORNERS_CW : CORNERS_CCW;
    const bx = x + (axis === 0 ? (sign > 0 ? 1 : 0) : 0);
    const by = y + (axis === 1 ? (sign > 0 ? 1 : 0) : 0);
    const bz = z + (axis === 2 ? (sign > 0 ? 1 : 0) : 0);
    for (let c = 0; c < 4; c++) {
      const o1 = corners[c * 2];
      const o2 = corners[c * 2 + 1];
      const px = bx + (ta === 0 ? o1 : tb2 === 0 ? o2 : 0);
      const py = by + (ta === 1 ? o1 : tb2 === 1 ? o2 : 0);
      const pz = bz + (ta === 2 ? o1 : tb2 === 2 ? o2 : 0);
      // AO
      const d1 = o1 ? 1 : -1;
      const d2 = o2 ? 1 : -1;
      let s1x = x + nx, s1y = y + ny, s1z = z + nz;
      let s2x = s1x, s2y = s1y, s2z = s1z;
      let cnx = s1x, cny = s1y, cnz = s1z;
      if (ta === 0) s1x += d1; else if (ta === 1) s1y += d1; else s1z += d1;
      if (tb2 === 0) s2x += d2; else if (tb2 === 1) s2y += d2; else s2z += d2;
      if (ta === 0) cnx += d1; else if (ta === 1) cny += d1; else cnz += d1;
      if (tb2 === 0) cnx += d2; else if (tb2 === 1) cny += d2; else cnz += d2;
      const o1v = (at(s1x, s1y, s1z) >>> 12) === G_SOLID ? 1 : 0;
      const o2v = (at(s2x, s2y, s2z) >>> 12) === G_SOLID ? 1 : 0;
      const oc = (at(cnx, cny, cnz) >>> 12) === G_SOLID ? 1 : 0;
      const ao = (o1v && o2v) ? 0 : 3 - (o1v + o2v + oc);
      let u = o1, v = o2;
      if (axis === 0) { u = o2; v = 1 - o1; }
      else if (axis === 2) { u = o1; v = 1 - o2; }
      else if (sign < 0) { v = 1 - o2; }
      // en las caras +X y -Z la u crece hacia la izquierda en pantalla
      if ((axis === 0 && sign > 0) || (axis === 2 && sign < 0)) u = 1 - u;
      mesh.vertex(px, py, pz, tile, u, v, face.shade * AO_LEVELS[ao], tr, tg, tb);
    }
  }
}

// Caja parcial dentro del bloque (0..1 por eje). Solo oculta las caras que
// coinciden con el borde del bloque; las interiores se emiten siempre.
function emitBox(mesh, ch, x, y, z, idx, group, b0, b1) {
  const tiles = ch.tiles, tints = ch.tints;
  for (let f = 0; f < 6; f++) {
    const face = FACES[f];
    const axis = face.axis;
    const sign = face.sign;
    const plane = sign > 0 ? b1[axis] : b0[axis];
    const nx = axis === 0 ? sign : 0;
    const ny = axis === 1 ? sign : 0;
    const nz = axis === 2 ? sign : 0;
    if (plane === (sign > 0 ? 1 : 0)) {
      const ncode = getCode(ch, x + nx, y + ny, z + nz);
      if (ncode) {
        const ng = ncode >>> 12;
        if (ng === G_SOLID) continue;
        if (ng === group && group !== G_SOLID) continue;
      }
    }
    const kind = face.kind;
    const tile = tiles[idx * 3 + kind];
    const tr = tints[idx * 9 + kind * 3];
    const tg = tints[idx * 9 + kind * 3 + 1];
    const tb = tints[idx * 9 + kind * 3 + 2];
    const ta = TANGENTS[axis][0];
    const tb2 = TANGENTS[axis][1];
    const flip = axis === 0 ? sign < 0 : axis === 1 ? sign > 0 : sign < 0;
    const corners = flip ? CORNERS_CW : CORNERS_CCW;
    const p = [0, 0, 0];
    for (let c = 0; c < 4; c++) {
      const o1 = corners[c * 2];
      const o2 = corners[c * 2 + 1];
      p[axis] = plane;
      p[ta] = o1 ? b1[ta] : b0[ta];
      p[tb2] = o2 ? b1[tb2] : b0[tb2];
      let u = o1, v = o2;
      if (axis === 0) { u = o2; v = 1 - o1; }
      else if (axis === 2) { u = o1; v = 1 - o2; }
      else if (sign < 0) { v = 1 - o2; }
      if ((axis === 0 && sign > 0) || (axis === 2 && sign < 0)) u = 1 - u;
      mesh.vertex(x + p[0], y + p[1], z + p[2], tile, u, v, face.shade, tr, tg, tb);
    }
  }
}

const STAIR_HALVES = [
  [[0.5, 0, 0], [1, 1, 1]],
  [[0, 0, 0], [0.5, 1, 1]],
  [[0, 0, 0.5], [1, 1, 1]],
  [[0, 0, 0], [1, 1, 0.5]],
];
const SLAB_LO = [[0, 0, 0], [1, 0.5, 1]];
const SLAB_HI = [[0, 0.5, 0], [1, 1, 1]];

function emitShape(mesh, ch, x, y, z, idx, group, shape) {
  const kind = shape & 15;
  const dir = (shape >> 4) & 3;
  if (kind === 1) {
    emitBox(mesh, ch, x, y, z, idx, group, SLAB_LO[0], SLAB_LO[1]);
  } else if (kind === 2) {
    emitBox(mesh, ch, x, y, z, idx, group, SLAB_HI[0], SLAB_HI[1]);
  } else if (kind === 3 || kind === 4) {
    const up = kind === 4;
    const half = STAIR_HALVES[dir];
    if (!up) {
      emitBox(mesh, ch, x, y, z, idx, group, SLAB_LO[0], SLAB_LO[1]);
      emitBox(mesh, ch, x, y, z, idx, group,
        [half[0][0], 0.5, half[0][2]], [half[1][0], 1, half[1][2]]);
    } else {
      emitBox(mesh, ch, x, y, z, idx, group, SLAB_HI[0], SLAB_HI[1]);
      emitBox(mesh, ch, x, y, z, idx, group,
        [half[0][0], 0, half[0][2]], [half[1][0], 0.5, half[1][2]]);
    }
  }
}

const CROSS_UV = [0, 1, 1, 1, 1, 0, 0, 0];

function emitCross(mesh, ch, x, y, z, idx) {
  const tile = ch.tiles[idx * 3 + 1];
  const tr = ch.tints[idx * 9 + 3];
  const tg = ch.tints[idx * 9 + 4];
  const tb = ch.tints[idx * 9 + 5];
  for (let plane = 0; plane < 2; plane++) {
    const ax = 0.15, az = plane === 0 ? 0.15 : 0.85;
    const bx = 0.85, bz = plane === 0 ? 0.85 : 0.15;
    for (let flip = 0; flip < 2; flip++) {
      for (let c = 0; c < 4; c++) {
        const useB = flip ? (c === 0 || c === 3) : (c === 1 || c === 2);
        mesh.vertex(x + (useB ? bx : ax), y + (c >= 2 ? 1 : 0), z + (useB ? bz : az),
          tile, CROSS_UV[c * 2], CROSS_UV[c * 2 + 1], 1.0, tr, tg, tb);
      }
    }
  }
}

function meshChunk(ch, genId) {
  const solid = new MeshBuf(16384);
  const liquid = new MeshBuf(4096);
  let minSec = SECTIONS, maxSec = -1;
  // Grafo de visibilidad por sección: bits 0-5 = caras con muro opaco,
  // bit 6 = sección completamente opaca. Las secciones vacías quedan a 0
  // (todo transitable).
  const sec = new Uint8Array(SECTIONS);
  for (let s = 0; s < SECTIONS; s++) {
    if (!ch.occupied[s]) continue;
    if (s < minSec) minSec = s;
    if (s > maxSec) maxSec = s;
    const baseY = (s - 4) * 16;
    const base = s * 4096;
    let flags = 63;
    let solidSec = 1;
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
      }
      if (!code) continue;
      const idx = code & 0xFFF;
      const group = code >>> 12;
      const x = pos & 15;
      const z = (pos >> 4) & 15;
      const y = baseY + (pos >> 8);
      const shape = ch.shapes[idx];
      const orient = ch.axes[idx];
      if (group === G_CROSS) {
        emitCross(solid, ch, x, y, z, idx);
      } else if (group === G_WATER || group === G_LAVA) {
        emitCube(liquid, ch, x, y, z, idx, group, orient);
      } else if (shape) {
        emitShape(solid, ch, x, y, z, idx, group, shape);
      } else {
        emitCube(solid, ch, x, y, z, idx, group, orient);
      }
    }
    sec[s] = flags | (solidSec ? 64 : 0);
  }
  const s = solid.finish();
  const l = liquid.finish();
  self.postMessage({
    type: 'mesh', key: chunkKey(ch.dim, ch.cx, ch.cz), cx: ch.cx, cz: ch.cz, dim: ch.dim,
    gen: genId,
    minY: maxSec < 0 ? Y_MIN : (minSec - 4) * 16,
    maxY: maxSec < 0 ? Y_MAX + 1 : (maxSec - 4) * 16 + 16,
    sec: sec.buffer,
    solid: { vertices: s.vertices.buffer, quads: s.quads, it: s.it },
    liquid: { vertices: l.vertices.buffer, quads: l.quads, it: l.it },
  }, [s.vertices.buffer, l.vertices.buffer, sec.buffer]);
}

let gen = 0;

async function handleLoad(msg) {
  await assetsReady;
  const key = msg.key || chunkKey(msg.dim | 0, msg.cx, msg.cz);
  const cached = chunks.get(key);
  if (cached) {
    chunks.delete(key);
    chunks.set(key, cached); // refresca la entrada LRU
    meshChunk(cached, msg.gen);
    return;
  }
  let data;
  try {
    const res = await fetch(`/api/chunk?x=${msg.cx}&z=${msg.cz}&dim=${msg.dim}`);
    if (!res.ok) throw new Error('HTTP ' + res.status);
    data = await res.json();
  } catch (err) {
    self.postMessage({
      type: 'error', key, gen: msg.gen,
      message: `chunk ${msg.cx},${msg.cz}: ${err.message}`,
    });
    return;
  }
  if (msg.gen !== gen) return; // llegó tarde tras un cambio de mundo/dimensión
  if (!data.sections || !data.sections.length) {
    self.postMessage({
      type: 'empty', key, cx: msg.cx, cz: msg.cz, dim: msg.dim | 0, gen: msg.gen,
    });
    return;
  }
  const ch = decodeChunk({ ...data, cx: msg.cx, cz: msg.cz, dim: msg.dim | 0 });
  chunks.set(key, ch);
  while (chunks.size > MAX_CHUNKS) chunks.delete(chunks.keys().next().value);
  meshChunk(ch, msg.gen);
}

self.onmessage = (event) => {
  const msg = event.data;
  if (msg.type === 'load') {
    if (msg.gen > gen) gen = msg.gen; // primera carga tras arrancar
    handleLoad(msg).catch((err) => {
      self.postMessage({
        type: 'error', key: msg.key, gen: msg.gen,
        message: String(err && err.stack || err),
      });
    });
  } else if (msg.type === 'remove') {
    // se conserva en la caché LRU: si vuelve a la vista se reutiliza
  } else if (msg.type === 'clear') {
    chunks.clear();
    gen = msg.gen | 0;
  }
};
