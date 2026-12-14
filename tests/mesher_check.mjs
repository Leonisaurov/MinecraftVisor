// Prueba del worker de meshing sin navegador: alimenta un chunk sintético con
// un bloque de cada forma no cúbica y valida la geometría emitida (grosor,
// extensión, UV por caja y culling por cobertura).
// Uso: node tests/mesher_check.mjs
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

if (!globalThis.atob) {
  globalThis.atob = (text) => Buffer.from(text, 'base64').toString('binary');
}

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..');
const blockTilesRaw = fs.readFileSync(path.join(root, 'web/assets/block-tiles.json'), 'utf8');
const blockTiles = JSON.parse(blockTilesRaw);
const blockShapes = JSON.parse(
  fs.readFileSync(path.join(root, 'web/assets/block-shapes.json'), 'utf8'));
const blockGeometry = JSON.parse(
  fs.readFileSync(path.join(root, 'web/assets/block-geometry.json'), 'utf8'));

// worker mínimo: postMessage entrega al test y fetch sirve los assets/chunk
globalThis.self = globalThis;
const inbox = [];
const waiters = [];
globalThis.postMessage = (msg) => {
  if (waiters.length) waiters.shift()(msg);
  else inbox.push(msg);
};
const rawMsg = () => (inbox.length ? Promise.resolve(inbox.shift())
  : new Promise((resolve) => waiters.push(resolve)));
const nextMsg = async () => { let m; do {m=await rawMsg();} while(m.remesh); return m; };

let chunkPayload = null;
globalThis.fetch = async (url) => {
  const u = String(url);
  if (u === 'assets/biome-colors.json') return {ok:true,json:async()=>({version:1,colors:{1:{grass:'#ff0000',water:'#123456'},6:{grass:'#00ff00',water:'#abcdef'}}})};
  if (u === 'assets/block-tiles.json') return { ok: true, json: async () => blockTiles };
  if (u === 'assets/block-shapes.json') return { ok: true, json: async () => blockShapes };
  if (u === 'assets/block-geometry.json') return { ok: true, json: async () => blockGeometry };
  if (u.startsWith('/api/chunk')) return { ok: true, json: async () => chunkPayload };
  throw new Error('fetch inesperado: ' + u);
};

await import(new URL('../web/mesher.js', import.meta.url).href);
const send = (data) => self.onmessage({ data });

// ---------------------------------------------------------------- chunk sintético
const B = (name, states = {}) => ({ name: 'minecraft:' + name, states });

// índice 0 = aire; el resto cubre una pieza de cada familia
const palette = [
  B('air'),
  B('stone'),
  B('oak_stairs', { weirdo_direction: 0 }),
  B('oak_slab', { 'minecraft:vertical_half': 'bottom' }),
  B('oak_slab', { 'minecraft:vertical_half': 'top' }),
  B('wooden_door', { 'minecraft:cardinal_direction': 'east', open_bit: 0, upper_block_bit: 0, door_hinge_bit: 0 }),
  // la mitad superior guarda a propósito una dirección distinta (como Bedrock)
  B('wooden_door', { 'minecraft:cardinal_direction': 'north', open_bit: 1, upper_block_bit: 1, door_hinge_bit: 1 }),
  B('poppy'),
  B('tall_grass', { upper_block_bit: 0 }),
  B('tall_grass', { upper_block_bit: 1 }),
  B('oak_trapdoor', { direction: 0, open_bit: 0, upside_down_bit: 0 }),
  B('oak_fence'),
  B('glass_pane'),
  B('cobblestone_wall', { wall_post_bit: 1 }),
  B('torch', { torch_facing_direction: 'top' }),
  B('lily_pad'),
];

const placements = [
  [0, 0, 0, 1], [2, 0, 0, 2], [4, 0, 0, 3], [6, 0, 0, 4],
  [8, 0, 0, 7], [10, 0, 0, 8], [12, 0, 0, 9], [14, 0, 0, 15],
  [0, 0, 2, 5], [0, 1, 2, 6], [1, 0, 2, 1], [1, 1, 2, 1],
  [3, 0, 2, 10], [5, 0, 2, 11], [7, 0, 2, 12], [9, 0, 2, 13],
  [11, 0, 2, 14], [13, 0, 2, 1], [14, 0, 2, 11],
  // cobertura: losa superior encima de piedra (no la tapa) y losa inferior (sí)
  [0, 0, 4, 1], [0, 1, 4, 4], [4, 0, 4, 1], [4, 1, 4, 3],
];

// segunda sección: piezas decorativas y de mobiliario
const palette2 = [
  B('air'),
  B('stone'),
  B('vine'),
  B('bamboo'),
  B('chain'),
  B('lantern'),
  B('hopper'),
  B('cauldron'),
  B('anvil'),
  B('brewing_stand'),
  B('campfire'),
  B('candle'),
  B('sea_pickle'),
  B('turtle_egg'),
  B('pointed_dripstone', { dripstone_thickness: 'frustum' }),
  B('pink_petals'),
  B('cobblestone_wall', { wall_post_bit: 1 }),
];

const placements2 = [
  [0, 0, 0, 2], [1, 0, 0, 1], // enredadera sobre pared +x
  [2, 0, 0, 3], // bambú
  [4, 0, 0, 4], // cadena
  [6, 0, 0, 5], [6, 1, 0, 1], // farol colgando
  [8, 0, 0, 6], // tolva
  [10, 0, 0, 7], // caldero
  [12, 0, 0, 8], // yunque
  [14, 0, 0, 9], // soporte de pociones
  [0, 0, 2, 10], // fogata
  [2, 0, 2, 11], // vela
  [4, 0, 2, 12], // pepinillo de mar
  [6, 0, 2, 13], // huevo de tortuga
  [8, 0, 2, 14], // estalagmita
  [10, 0, 2, 15], // pétalos rosados
  [12, 0, 2, 16], [13, 0, 2, 1], // muro conectado a piedra
];

// tercera sección: redstone, contenedores y decorativas especiales
const palette3 = [
  B('air'),
  B('stone'),
  B('redstone_wire'),
  B('shulker_box'),
  B('slime'),
  B('dragon_egg'),
  B('frame', { facing_direction: 2 }),
  B('chiseled_bookshelf', { books_stored: 63 }),
  B('beacon'),
  B('dried_ghast'),
  B('end_portal'),
  B('enchanting_table'),
  B('unpowered_repeater', { 'minecraft:cardinal_direction': 'east', repeater_delay: 0 }),
  B('unpowered_comparator', { 'minecraft:cardinal_direction': 'north', output_subtract_bit: 0 }),
  B('honey_block'),
  B('oak_hanging_sign', { hanging: 0, attached_bit: 0 }),
  B('sweet_berry_bush', { growth: 3 }),
  B('bed', { head_piece_bit: 1, direction: 0 }),
  B('bed', { head_piece_bit: 0, direction: 0 }),
  B('chest', { direction: 2 }),
  B('end_rod', { facing_direction: 2 }),
  B('shelf_mushroom'),
  B('straw_bed', { head_piece_bit: 0 }),
  B('straw_bed', { head_piece_bit: 1 }),
];

const placements3 = [
  [0, 0, 0, 2], // cable aislado
  [2, 0, 0, 2], [3, 0, 0, 1], [3, 1, 0, 2], // cable junto a piedra y subida por la pared
  [4, 0, 0, 2], [5, 0, 0, 2], [6, 0, 0, 2], // línea de cable
  [7, 0, 0, 2], [7, 0, 1, 2], [7, 0, 2, 2], // línea de cable norte-sur
  [8, 0, 0, 3], // caja de shulker
  [10, 0, 0, 4], // slime
  [12, 0, 0, 5], // huevo de dragón
  [14, 0, 0, 6], // marco colgado al sur
  [0, 0, 2, 7], // estantería tallada
  [2, 0, 2, 8], // faro
  [4, 0, 2, 9], // ghast seco
  [6, 0, 2, 10], // portal del End
  [8, 0, 2, 11], // mesa de encantamientos
  [10, 0, 2, 12], // repetidor
  [12, 0, 2, 13], // comparador
  [14, 0, 2, 14], // bloque de miel
  [15, 0, 0, 15], // cartel colgante
  [5, 0, 3, 16], // bayas dulces en su etapa 3
  [10, 0, 4, 17], [10, 0, 5, 18], // cama: cabecera y pies
  [3, 0, 3, 19], // cofre
  [13, 0, 3, 20], // end rod tumbado
  [0, 0, 5, 21], // seta de estante
  [2, 0, 5, 22], [4, 0, 5, 23], // cama de paja: pies y cabecera
];

function section(cy, pal, place) {
  // mismo empaquetado que Bedrock: índice con Y como componente rápida
  const bits = pal.length <= 16 ? 4 : 5;
  const perWord = Math.floor(32 / bits);
  const words = new Uint32Array(Math.ceil(4096 / perWord));
  for (const [x, y, z, pi] of place) {
    const pos = x * 256 + z * 16 + y;
    words[(pos / perWord) | 0] |= pi << ((pos % perWord) * bits);
  }
  const buf = Buffer.alloc(words.length * 4);
  for (let i = 0; i < words.length; i++) buf.writeUInt32LE(words[i], i * 4);
  return { cy, bits, palette: pal, words: buf.toString('base64') };
}

chunkPayload = {
  x: 0, z: 0, dim: 0,
  sections: [section(0, palette, placements), section(1, palette2, placements2),
    section(2, palette3, placements3)],
};
send({ type: 'load', cx: 0, cz: 0, dim: 0, key: '0:0,0', gen: 1 });
let msg = await nextMsg();
while (msg.type === 'queued') msg = await nextMsg();
if (msg.type !== 'mesh') {
  console.error('respuesta inesperada del mesher:', msg);
  process.exit(1);
}

// ---------------------------------------------------------------- decodificación
const vbuf = new Uint32Array(msg.solid.vertices);
const quads = [];
for (let q = 0; q < vbuf.length / 12; q++) {
  const quad = [];
  for (let i = 0; i < 4; i++) {
    const o = q * 12 + i * 3;
    const pos = vbuf[o], uv = vbuf[o + 1];
    quad.push({
      x: ((pos & 511) - 16) / 16,
      y: (((pos >> 18) & 8191) - 1024) / 16,
      z: (((pos >> 9) & 511) - 16) / 16,
      tile: uv & 4095,
      u: (uv >> 12) & 15,
      v: (uv >> 16) & 15,
    });
  }
  quads.push(quad);
}

const EPS = 1e-4;
const fails = [];
const ok = (cond, label) => { if (!cond) fails.push(label); };
const within = (value, a, b) => value >= a - EPS && value <= b + EPS;
const vals = (quad, key) => quad.map((v) => v[key]);
const span = (quad, key) => Math.max(...vals(quad, key)) - Math.min(...vals(quad, key));
const extent = (list, key) => [Math.min(...list.map((q) => Math.min(...vals(q, key)))),
  Math.max(...list.map((q) => Math.max(...vals(q, key))))];
const normal = (quad) => {
  const [a, b, c] = quad;
  const u = [b.x - a.x, b.y - a.y, b.z - a.z];
  const w = [c.x - a.x, c.y - a.y, c.z - a.z];
  return [u[1] * w[2] - u[2] * w[1], u[2] * w[0] - u[0] * w[2],
    u[0] * w[1] - u[1] * w[0]];
};
const inCell = (quad, x0, y0, z0, x1, y1, z1) => quad.every((v) =>
  within(v.x, x0, x1) && within(v.y, y0, y1) && within(v.z, z0, z1));
const byTile = (tile) => quads.filter((q) => q[0].tile === tile);
const tileOf = (key, face = 1) => blockTiles.blocks[key][face];

// ---------------------------------------------------------------- puerta
const doorTiles = blockTiles.blocks.wooden_door;
const doorQuads = quads.filter((q) => q[0].tile === doorTiles[0] || q[0].tile === doorTiles[1]);
const lowerDoor = doorQuads.filter((q) => q[0].tile === doorTiles[0]);
const upperDoor = doorQuads.filter((q) => q[0].tile === doorTiles[1]);
ok(lowerDoor.length > 0 && upperDoor.length > 0, 'puerta: faltan quads inferiores/superiores');
for (const q of doorQuads) {
  ok(span(q, 'z') <= 3 / 16 + EPS, 'puerta: grosor mayor de 3/16');
  ok(within(Math.min(...vals(q, 'z')), 2, 2 + 3 / 16), 'puerta: fuera del borde del bloque');
}
ok(Math.abs(extent(lowerDoor, 'z')[0] - extent(upperDoor, 'z')[0]) < EPS,
  'puerta: la mitad superior no se alinea con la inferior');
ok(!lowerDoor.some((q) => q.every((v) => Math.abs(v.x - 1) < EPS) && normal(q)[0] > 0.5),
  'puerta: cara contra la piedra no culleada');

// ---------------------------------------------------------------- flor y planta doble
const poppyTile = tileOf('poppy');
const flowerQuads = byTile(poppyTile);
ok(flowerQuads.length === 4, `flor: ${flowerQuads.length} quads, se esperaban 4`);
for (const q of flowerQuads) {
  // 20.4 px en diagonal, cuantizados a la rejilla de 1/16 del vértice
  ok(within(span(q, 'x'), 14 / 16, 14 / 16) &&
    within(span(q, 'z'), 14 / 16, 14 / 16),
    'flor: el plano en cruz no ocupa el bloque en diagonal');
  ok(within(span(q, 'y'), 1, 1), 'flor: no ocupa el alto del bloque');
}

const tallTiles = blockTiles.blocks.tall_grass;
ok(byTile(tallTiles[0]).length === 4, 'planta doble: la mitad superior no usa su textura');
ok(byTile(tallTiles[2]).length === 4, 'planta doble: la mitad inferior no usa su textura');

// ---------------------------------------------------------------- escaleras y losas
const plankTile = blockTiles.blocks.oak_stairs[0];
const stairQuads = quads.filter((q) => q[0].tile === plankTile && inCell(q, 2, 0, 0, 3, 1, 1));
ok(stairQuads.length >= 12, `escalera: solo ${stairQuads.length} quads`);
ok(within(extent(stairQuads, 'y')[0], 0, 0) && within(extent(stairQuads, 'y')[1], 1, 1),
  'escalera: no ocupa justo el bloque');
const stairSideV = new Set(stairQuads.filter((q) => Math.abs(normal(q)[1]) < 0.1)
  .flatMap((q) => vals(q, 'v')));
ok(stairSideV.has(0) && stairSideV.has(15),
  'escalera: UV estirado (la textura no continúa entre los dos peldaños)');

const slabLow = quads.filter((q) => q[0].tile === plankTile && inCell(q, 4, 0, 0, 5, 0.5, 1));
const slabHigh = quads.filter((q) => q[0].tile === plankTile && inCell(q, 6, 0.5, 0, 7, 1, 1));
ok(slabLow.length === 6 && slabHigh.length === 6, 'losa: número de quads inesperado');
for (const q of slabLow.filter((q) => Math.abs(normal(q)[1]) < 0.1)) {
  ok(Math.min(...vals(q, 'v')) >= 8, 'losa inferior: UV estirado');
}
for (const q of slabHigh.filter((q) => Math.abs(normal(q)[1]) < 0.1)) {
  ok(Math.max(...vals(q, 'v')) <= 8, 'losa superior: UV estirado');
}

// ---------------------------------------------------------------- piezas delgadas
const trapTile = blockTiles.blocks.trapdoor[0];
const trap = byTile(trapTile).filter((q) => inCell(q, 3, 0, 2, 4, 1, 3));
ok(trap.length > 0 && within(extent(trap, 'y')[1], 3 / 16, 3 / 16), 'trampilla: no es una tabla fina');

const fence = quads.filter((q) => q[0].tile === plankTile && inCell(q, 5, 0, 2, 6, 1, 3));
ok(fence.length > 0 && within(extent(fence, 'x')[1] - extent(fence, 'x')[0], 4 / 16, 4 / 16),
  'valla aislada: el poste no mide 4/16');
const fenceLink = quads.filter((q) => q[0].tile === plankTile && inCell(q, 14, 0, 2, 15, 1, 3));
ok(fenceLink.length > fence.length && within(extent(fenceLink, 'x')[1] - extent(fenceLink, 'x')[0], 10 / 16, 10 / 16),
  'valla conectada: no sale el travesaño hacia la piedra');

const paneTile = tileOf('glass_pane');
const pane = byTile(paneTile).filter((q) => inCell(q, 7, 0, 2, 8, 1, 3));
ok(pane.length > 0 && within(extent(pane, 'x')[1] - extent(pane, 'x')[0], 2 / 16, 2 / 16),
  'panel de cristal: no mide 2/16 de grosor');

const wallTile = tileOf('cobblestone_wall');
const wall = byTile(wallTile).filter((q) => inCell(q, 9, 0, 2, 10, 1, 3));
ok(wall.length > 0 && within(extent(wall, 'x')[1] - extent(wall, 'x')[0], 8 / 16, 8 / 16),
  'muro: el poste no mide 8/16');

const torchTile = tileOf('torch');
const torch = byTile(torchTile).filter((q) => inCell(q, 11, 0, 2, 12, 1, 3));
ok(torch.length > 0 && within(extent(torch, 'y')[1], 10 / 16, 10 / 16),
  'antorcha: altura inesperada');
ok(within(extent(torch, 'x')[0], 11 + 7 / 16, 11 + 7 / 16) &&
  within(extent(torch, 'x')[1], 11 + 9 / 16, 11 + 9 / 16), 'antorcha: no está centrada');

const padTile = tileOf('waterlily');
const pad = byTile(padTile).filter((q) => inCell(q, 14, 0, 0, 15, 1, 1));
ok(pad.length > 0 && within(extent(pad, 'y')[1], 1 / 16, 1 / 16), 'nenúfar: no es una lámina fina');

// ---------------------------------------------------------------- culling por cobertura
const stoneTile = tileOf('stone');
const stoneQuads = (x, z) => quads.filter((q) => q[0].tile === stoneTile &&
  inCell(q, x, 0, z, x + 1, 1, z + 1));
ok(stoneQuads(0, 4).length === 6, 'losa superior: tapó la cara de la piedra que no cubre');
ok(stoneQuads(4, 4).length === 5, 'losa inferior: no tapó la cara inferior de la piedra');
ok(quads.some((q) => q[0].tile === stoneTile &&
  q.every((v) => Math.abs(v.x - 1) < EPS) && normal(q)[0] < -0.5),
  'piedra junto a puerta: se perdió su cara lateral');

// ---------------------------------------------------------------- piezas nuevas
const tilesOf = (key) => [...new Set([blockTiles.blocks[key][0],
  blockTiles.blocks[key][1], blockTiles.blocks[key][2]])];
const cellQuads = (key, x, y0, z) => quads.filter((q) =>
  tilesOf(key).includes(q[0].tile) && inCell(q, x, y0, z, x + 1, y0 + 1, z + 1));

const vine = cellQuads('vine', 0, 16, 0);
ok(vine.length > 0 && extent(vine, 'x')[0] >= 15 / 16 - EPS,
  'enredadera: no está pegada a la pared');
ok(within(extent(vine, 'y')[1] - extent(vine, 'y')[0], 1, 1), 'enredadera: no ocupa el alto');

const bamboo = cellQuads('bamboo', 2, 16, 0);
ok(within(extent(bamboo, 'x')[1] - extent(bamboo, 'x')[0], 2 / 16, 2 / 16),
  'bambú: no es un poste de 2/16');

const chain = cellQuads('chain', 4, 16, 0);
ok(within(extent(chain, 'x')[1] - extent(chain, 'x')[0], 2 / 16, 2 / 16),
  'cadena: no es un poste de 2/16');

const lantern = cellQuads('lantern', 6, 16, 0);
ok(lantern.length > 0 && extent(lantern, 'y')[0] >= 8 / 16 - EPS,
  'farol: no cuelga del techo');

const hopper = cellQuads('hopper', 8, 16, 0);
ok(hopper.length > 0 && within(extent(hopper, 'y')[1], 16 + 11 / 16, 16 + 11 / 16),
  'tolva: altura inesperada');

const cauldron = cellQuads('cauldron', 10, 16, 0);
ok(cauldron.length > 0 && within(extent(cauldron, 'x')[1] - extent(cauldron, 'x')[0], 1, 1),
  'caldero: no ocupa el bloque');
ok(cauldron.some((q) => Math.abs(Math.min(...vals(q, 'x')) - (10 + 14 / 16)) < EPS &&
  normal(q)[0] < -0.5), 'caldero: no es hueco');

const anvil = cellQuads('anvil', 12, 16, 0);
ok(anvil.length > 0 && within(extent(anvil, 'y')[1], 17, 17), 'yunque: altura inesperada');

const brewing = cellQuads('brewing_stand', 14, 16, 0);
ok(brewing.length > 0 &&
  extent(brewing, 'x')[1] - extent(brewing, 'x')[0] <= 8 / 16 + EPS,
  'soporte de pociones: demasiado ancho');

const campfire = cellQuads('campfire', 0, 16, 2);
ok(campfire.length > 0 && extent(campfire, 'y')[1] <= 16 + 7 / 16 + EPS,
  'fogata: demasiado alta');

const candle = cellQuads('candle', 2, 16, 2);
ok(candle.length > 0 && extent(candle, 'y')[1] <= 16 + 7 / 16 + EPS, 'vela: demasiado alta');

const pickle = cellQuads('sea_pickle', 4, 16, 2);
ok(pickle.length > 0 && extent(pickle, 'y')[1] <= 16 + 6 / 16 + EPS,
  'pepinillo de mar: demasiado alto');

const egg = cellQuads('turtle_egg', 6, 16, 2);
ok(egg.length > 0 && within(extent(egg, 'x')[1] - extent(egg, 'x')[0], 6 / 16, 6 / 16),
  'huevo: ancho inesperado');

const drip = cellQuads('pointed_dripstone', 8, 16, 2);
ok(drip.length > 0 && within(extent(drip, 'y')[1] - extent(drip, 'y')[0], 1, 1),
  'estalagmita: no ocupa el alto');
const dripTop = drip.filter((q) => Math.min(...vals(q, 'y')) >= 16 + 2 / 3 - EPS);
const dripBottom = drip.filter((q) => Math.max(...vals(q, 'y')) <= 16 + 1 / 3 + EPS);
ok(dripTop.length && dripBottom.length &&
  (extent(dripTop, 'x')[1] - extent(dripTop, 'x')[0]) <
  (extent(dripBottom, 'x')[1] - extent(dripBottom, 'x')[0]),
  'estalagmita: no se afina hacia arriba');

const petals = cellQuads('pink_petals', 10, 16, 2);
ok(petals.length > 0 && within(extent(petals, 'y')[1], 16 + 1 / 16, 16 + 1 / 16),
  'pétalos: no son una lámina');

const wallLink = cellQuads('cobblestone_wall', 12, 16, 2);
ok(wallLink.length > 0 && extent(wallLink, 'x')[1] >= 13 - EPS,
  'muro conectado: la forma exacta no llega al borde');

// ---------------------------------------------------------------- redstone y contenedores
const Y3 = 32;
const wire = cellQuads('redstone_wire', 0, Y3, 0);
ok(wire.length === 1, `cable aislado: ${wire.length} quads, se esperaba el punto`);
for (const q of wire) ok(span(q, 'y') < 0.01, 'cable: una pieza no es un plano');
ok(within(extent(wire, 'x')[0], 0.25, 0.25) && within(extent(wire, 'x')[1], 0.75, 0.75),
  'cable aislado: el punto no mide 8/16');

const wireStone = cellQuads('redstone_wire', 2, Y3, 0);
ok(wireStone.length >= 2 && extent(wireStone, 'x')[1] >= 2 + 0.99,
  'cable junto a piedra: no llega al borde');
ok(wireStone.some((q) => span(q, 'y') > 0.9),
  'cable: no sube por la pared cuando hay cable encima');

const wireMid = cellQuads('redstone_wire', 5, Y3, 0);
ok(wireMid.length === 1 && within(extent(wireMid, 'z')[1] - extent(wireMid, 'z')[0], 1, 1),
  'cable recto: no es una línea continua');
// la textura de línea es horizontal (v constante a lo largo de u): v debe
// depender solo de la coordenada perpendicular al eje del cable.
// Este tramo va este-oeste, así que v no puede variar con x.
const zToV = new Map();
let wireUvAligned = true;
for (const v of wireMid[0]) {
  if (zToV.has(v.z) && zToV.get(v.z) !== v.v) wireUvAligned = false;
  zToV.set(v.z, v.v);
}
ok(wireUvAligned, 'cable este-oeste: la textura de línea no sigue el eje');

const wireNs = cellQuads('redstone_wire', 7, Y3, 1);
ok(wireNs.length === 1, 'cable norte-sur: no es un tramo recto');
// norte-sur: v debe depender solo de x (la textura va girada 90°)
const xToV = new Map();
let wireNsAligned = true;
for (const v of wireNs[0]) {
  if (xToV.has(v.x) && xToV.get(v.x) !== v.v) wireNsAligned = false;
  xToV.set(v.x, v.v);
}
ok(wireNsAligned, 'cable norte-sur: la textura de línea no está girada con el eje');

const shulker = cellQuads('shulker_box', 8, Y3, 0);
ok(shulker.length > 0 && within(extent(shulker, 'y')[1], Y3 + 1, Y3 + 1) &&
  shulker.some((q) => within(Math.min(...vals(q, 'y')), Y3 + 0.5, Y3 + 0.5)),
  'caja de shulker: no tiene tapa alta');

const slime = cellQuads('slime', 10, Y3, 0);
ok(slime.some((q) => within(Math.min(...vals(q, 'x')) - 10, 3 / 16, 3 / 16)),
  'slime: falta la caja interior');

const dragonEgg = cellQuads('dragon_egg', 12, Y3, 0);
ok(dragonEgg.length > 20 && within(extent(dragonEgg, 'y')[1], Y3 + 1, Y3 + 1),
  'huevo de dragón: altura inesperada');
const eggTop = dragonEgg.filter((q) => Math.min(...vals(q, 'y')) >= Y3 + 15 / 16 - EPS &&
  Math.max(...vals(q, 'y')) >= Y3 + 1 - EPS);
ok(eggTop.length > 0 && extent(eggTop, 'x')[1] - extent(eggTop, 'x')[0] <= 4 / 16 + EPS,
  'huevo de dragón: la cima no se afina');

const frame = cellQuads('frame', 14, Y3, 0);
ok(frame.length > 0 && extent(frame, 'z')[1] >= 0.99, 'marco: no está pegado a la pared');
for (const q of frame) ok(span(q, 'z') <= 1 / 16 + EPS, 'marco: demasiado grueso');

const shelf = cellQuads('chiseled_bookshelf', 0, Y3, 2);
ok(shelf.some((q) => Math.max(...vals(q, 'z')) <= 2 + 1 / 16 + EPS &&
  Math.min(...vals(q, 'z')) >= 2 - EPS), 'estantería tallada: faltan los libros al frente');

const beacon = cellQuads('beacon', 2, Y3, 2);
ok(beacon.some((q) => Math.min(...vals(q, 'x')) >= 2 + 3 / 16 - EPS &&
  Math.max(...vals(q, 'y')) > Y3 + 3 / 16), 'faro: falta el núcleo interior');

const ghast = cellQuads('dried_ghast', 4, Y3, 2);
ok(ghast.length > 0 && within(extent(ghast, 'y')[1], Y3 + 10 / 16, Y3 + 10 / 16),
  'ghast seco: altura inesperada');
ok(ghast.some((q) => Math.min(...vals(q, 'x')) <= 4 + EPS), 'ghast seco: faltan tentáculos');

const endPortal = cellQuads('end_portal', 6, Y3, 2);
ok(endPortal.length === 1 && within(endPortal[0][0].y, Y3 + 12 / 16, Y3 + 12 / 16),
  'portal del End: no es un plano a 12/16');
ok(within(extent(endPortal, 'x')[1] - extent(endPortal, 'x')[0], 1, 1),
  'portal del End: no cubre el bloque');

const enchant = cellQuads('enchanting_table', 8, Y3, 2);
ok(enchant.length > 0 && within(extent(enchant, 'y')[1], Y3 + 15 / 16, Y3 + 15 / 16),
  'mesa de encantamientos: altura inesperada');

const repeater = cellQuads('unpowered_repeater', 10, Y3, 2);
ok(repeater.length > 0 && within(extent(repeater, 'y')[1], Y3 + 6 / 16, Y3 + 6 / 16),
  'repetidor: altura inesperada');
const repTorches = repeater.filter((q) => Math.min(...vals(q, 'y')) >= Y3 + 2 / 16 - EPS);
ok(repTorches.length > 0 && extent(repTorches, 'x')[1] > 10.5,
  'repetidor: las antorchas no siguen el eje este-oeste');

const comparator = cellQuads('unpowered_comparator', 12, Y3, 2);
ok(comparator.length > 0 && within(extent(comparator, 'y')[1], Y3 + 6 / 16, Y3 + 6 / 16),
  'comparador: altura inesperada');

const honey = cellQuads('honey_block', 14, Y3, 2);
ok(honey.some((q) => Math.min(...vals(q, 'x')) >= 14 + 1 / 16 - EPS),
  'miel: falta la caja interior');

const hangingSign = cellQuads('oak_hanging_sign', 15, Y3, 0);
ok(hangingSign.some((q) => Math.min(...vals(q, 'y')) < Y3 + 10 / 16 - EPS) &&
  hangingSign.some((q) => Math.max(...vals(q, 'y')) >= Y3 + 1 - EPS),
  'cartel colgante: faltan tabla o cadenas');

// texturas por estado: la bayas en etapa 3 debe usar su textura, no la base
const berryTile = blockTiles.variants.sweet_berry_bush.growth['3'];
const berry = quads.filter((q) => inCell(q, 5, Y3, 3, 6, Y3 + 1, 4));
ok(berry.length > 0 && berry.every((q) => q[0].tile === berryTile),
  'bayas dulces: no usan la textura de su estado de crecimiento');

// cama: base, almohada en la cabecera y patas en el extremo lejano
const bedHead = quads.filter((q) => inCell(q, 10, Y3, 4, 11, Y3 + 1, 5));
ok(bedHead.some((q) => Math.max(...vals(q, 'y')) >= Y3 + 11 / 16 - EPS &&
  Math.max(...vals(q, 'z')) <= 4 + 5 / 16 + EPS),
  'cama: falta la almohada en el extremo de la cabecera');
ok(bedHead.some((q) => Math.max(...vals(q, 'y')) <= Y3 + 3 / 16 + EPS),
  'cama: faltan las patas');
const bedFoot = quads.filter((q) => inCell(q, 10, Y3, 5, 11, Y3 + 1, 6));
ok(!bedFoot.some((q) => Math.max(...vals(q, 'y')) > Y3 + 9 / 16 + EPS),
  'cama: la almohada no debe estar en los pies');
ok(bedFoot.some((q) => Math.min(...vals(q, 'z')) >= 5 + 13 / 16 - EPS),
  'cama: patas de los pies en el extremo equivocado');

const chest = quads.filter((q) => inCell(q, 3, Y3, 3, 4, Y3 + 1, 4));
ok(chest.some((q) => Math.max(...vals(q, 'y')) <= Y3 + 10 / 16 + EPS) &&
  chest.some((q) => Math.min(...vals(q, 'y')) >= Y3 + 10 / 16 - EPS &&
    Math.max(...vals(q, 'y')) >= Y3 + 14 / 16 - EPS),
  'cofre: no tiene cuerpo y tapa separados');

const endRod = quads.filter((q) => inCell(q, 13, Y3, 3, 14, Y3 + 1, 4));
ok(endRod.length > 0 &&
  within(extent(endRod, 'x')[1] - extent(endRod, 'x')[0], 4 / 16, 4 / 16) &&
  within(extent(endRod, 'z')[1] - extent(endRod, 'z')[0], 1, 1),
  'end rod: no está tumbado hacia el norte');

// geometría oficial del resource pack: UV explícita por cara
const shelfGeo = cellQuads('shelf_mushroom', 0, Y3, 5);
ok(shelfGeo.length > 0, 'seta de estante: no emite nada');
ok(extent(shelfGeo, 'y')[0] >= Y3 + 8 / 16 - EPS &&
  extent(shelfGeo, 'y')[1] <= Y3 + 11 / 16 + EPS,
  'seta de estante: altura fuera de su caja');
const northQuad = shelfGeo.find((q) => {
  const us = new Set(vals(q, 'u'));
  const vs = new Set(vals(q, 'v'));
  return us.size === 2 && [...us].every((u) => u === 5 || u === 9) &&
    [...vs].every((v) => v === 2 || v === 3);
});
ok(!!northQuad,
  'seta de estante: la UV de una cara no coincide con el rectángulo del JSON');

const strawFoot = cellQuads('straw_bed', 2, Y3, 5);
ok(strawFoot.length > 0, 'cama de paja (pies): no emite nada');
const strawPillowTop = cellQuads('straw_bed', 4, Y3, 5).filter((q) =>
  vals(q, 'y').every((y) => within(y, Y3 + 5 / 16, Y3 + 5 / 16)));
ok(strawPillowTop.length > 0 && strawPillowTop.some((q) => {
  const us = new Set(vals(q, 'u'));
  return us.has(2) && us.has(6);
}), 'cama de paja (cabecera): falta la almohada con su UV');

// Distinct palettes across chunk boundaries: the same index is not the same block.
async function boundary(cx, pal, place) {
  chunkPayload = { x: cx, z: 0, dim: 0, sections: [section(0, pal, place)] };
  send({ type: 'load', cx, cz: 0, dim: 0, key: `0:${cx},0`, gen: 1 });
  const m = await nextMsg();
  if (m.type !== 'mesh') throw Error(JSON.stringify(m));
  return m;
}
await boundary(11, [B('air'), B('stone')], [[0,0,0,1]]);
const hidden = await boundary(10, [B('air'), B('oak_slab'), B('stone')], [[15,0,0,2]]);
ok(hidden.solid.quads === 5, 'neighbor stone must hide shared face despite different palette indices');
await boundary(21, [B('air'), B('oak_slab')], [[0,0,0,1]]);
const exposed = await boundary(20, [B('air'), B('stone')], [[15,0,0,1]]);
ok(exposed.solid.quads === 6, 'partial neighbor must not hide full stone face');
const lily = await boundary(30, [B('air'), B('waterlily')], [[0,0,0,1]]);
ok(lily.solid.quads > 0 && lily.liquid.quads === 0, 'waterlily must use plant geometry');

// Two storages: water above a bottom slab, below a top slab, and in an air cell.
const primary = section(0, [B('air'), B('oak_slab', {'minecraft:vertical_half':'bottom'}),
  B('oak_slab', {'minecraft:vertical_half':'top'}), B('oak_fence')], [[1,0,1,1],[5,0,5,2],[12,0,12,3]]);
const water = section(0, [B('air'), B('water')], [[1,0,1,1],[5,0,5,1],[8,0,8,1],[12,0,12,1]]);
chunkPayload = {x:40,z:0,dim:0,sections:[{...primary,storages:[primary,water]}]};
send({type:'load',cx:40,cz:0,dim:0,key:'0:40,0',gen:1});
const layered = await nextMsg();
ok(layered.type === 'mesh' && layered.unsupportedLayers === 1, 'layer diagnostics must count unsupported fence overlap');
ok(layered.liquid.quads === 16, 'layered liquid: two five-face halves plus one six-face water block');
const lv = new Uint32Array(layered.liquid.vertices);
for(let i=0;i<lv.length;i+=3) {
  const p=lv[i], x=((p&511)-16)/16, y=(((p>>>18)&8191)-1024)/16, z=(((p>>>9)&511)-16)/16;
  if(x>=1 && x<=2 && z>=1 && z<=2) ok(y>=.5 && y<=1,'bottom slab liquid escaped upper half');
  if(x>=5 && x<=6 && z>=5 && z<=6) ok(y>=0 && y<=.5,'top slab liquid escaped lower half');
}

// Streaming regression: load one side, then its neighbor, and ensure
// the already displayed mesh is repaired instead of retaining an interior face.
send({type:'clear',gen:2});
chunkPayload={sections:[section(0,[B('air'),B('stone')],[[15,0,0,1]])]};
send({type:'load',cx:50,cz:0,dim:0,key:'0:50,0',gen:2,requestId:101});
const first=await nextMsg();
ok(first.solid.quads===6 && first.requestId===101,'initial border mesh');
chunkPayload={sections:[section(0,[B('air'),B('stone')],[[0,0,0,1]])]};
send({type:'load',cx:51,cz:0,dim:0,key:'0:51,0',gen:2,requestId:102});
const second=await nextMsg();
ok(second.solid.quads===5,'new neighbor mesh culls shared face');
const repaired=await rawMsg();
ok(repaired.remesh && repaired.key==='0:50,0' && repaired.requestId===101 && repaired.solid.quads===5,'late neighbor repairs old border');
// Known empty columns satisfy the wait mask without a timeout.
chunkPayload={sections:[]};
send({type:'load',cx:61,cz:0,dim:0,key:'0:61,0',gen:2,requestId:103});
ok((await nextMsg()).type==='empty','known empty chunk');
chunkPayload={sections:[section(0,[B('air'),B('stone')],[[15,0,0,1]])]};
send({type:'load',cx:60,cz:0,dim:0,key:'0:60,0',gen:2,requestId:104,waitMask:1});
ok((await nextMsg()).type==='mesh','empty neighbor does not wait');
// Cancellation even if the old fetch resolves after the new request.
const normalFetch=globalThis.fetch;
let releaseOld, oldSignal;
globalThis.fetch=(url,opts)=>String(url).startsWith('/api/chunk') ?
  new Promise(resolve=>{releaseOld=resolve;oldSignal=opts.signal;}) : normalFetch(url,opts);
send({type:'load',cx:70,cz:0,dim:0,key:'0:70,0',gen:2,requestId:105});
await new Promise(r=>setTimeout(r,0));
send({type:'remove',key:'0:70,0',gen:2,requestId:105});
ok(oldSignal.aborted,'obsolete request aborts fetch');
globalThis.fetch=normalFetch;
send({type:'load',cx:70,cz:0,dim:0,key:'0:70,0',gen:2,requestId:106});
releaseOld({ok:true,json:async()=>({sections:[]})});
const replacement=await nextMsg();
ok(replacement.type==='mesh' && replacement.requestId===106,'replacement request owns mesh');
await new Promise(r=>setTimeout(r,40));
ok(!inbox.some(m=>m.requestId===105),'obsolete response never published');
send({type:'clear',gen:3});
// Two virtual workers: capture A's compact halo, clear the local voxel cache,
// load B, then deliver A's halo. Compare geometry with the ordinary border test.
chunkPayload={sections:[section(0,[B('air'),B('stone')],[[0,0,0,1]])]};
send({type:'load',cx:81,cz:0,dim:0,key:'0:81,0',gen:3,requestId:201,shareHalo:true});
const edge=await nextMsg();
ok(edge.type==='halo' && edge.halo.codes.byteLength===1920,'one occupied section halo is 960 words');
ok((await nextMsg()).solid.quads===6,'source mesh intact after halo extraction');
send({type:'clear',gen:4});
chunkPayload={sections:[section(0,[B('air'),B('oak_slab'),B('stone')],[[15,0,0,2]])]};
send({type:'load',cx:80,cz:0,dim:0,key:'0:80,0',gen:4,requestId:202});
ok((await nextMsg()).solid.quads===6,'remote border before halo');
send({type:'halo',cx:81,cz:0,dim:0,gen:4,halo:edge.halo});
const remoteRepair=await rawMsg();
ok(remoteRepair.remesh && remoteRepair.solid.quads===5,'remote halo repairs border with correct palette');
send({type:'clear',gen:5});
// Explicit depths must not collapse to a single palette identity.
chunkPayload={sections:[section(0,[B('air'),B('water',{liquid_depth:0}),
  B('water',{liquid_depth:7}),B('flowing_water',{liquid_depth:8})],[[2,0,2,1],[3,0,2,2],[8,0,8,3]])]};
send({type:'load',cx:90,cz:0,dim:0,key:'0:90,0',gen:5,requestId:301});
const flow=await nextMsg();
const fv=new Uint32Array(flow.liquid.vertices), tops=new Map();
for(let i=0;i<fv.length;i+=3){
  const p=fv[i], x=((p&511)-16)/16, y=(((p>>>18)&8191)-1024)/16, z=(((p>>>9)&511)-16)/16;
  if(y>0) {const k=x+','+z; if(!tops.has(k))tops.set(k,new Set()); tops.get(k).add(y);}
}
ok(tops.get('2,2')?.has(14/16),'source depth 0 height');
ok(tops.get('4,2')?.has(2/16),'depth 7 shallow height');
ok(tops.get('3,2')?.size===1 && tops.get('3,2')?.has(8/16),'shared fluid edge matches from both sides');
ok(tops.get('8,8')?.has(1),'falling depth 8 is full');
// Stair complements: straight two quarters, inner one, outer three.
const sp=section(0,[B('air'),B('oak_stairs',{weirdo_direction:0}),
  B('oak_stairs',{weirdo_direction:0,corner:'inner_left'}),
  B('oak_stairs',{weirdo_direction:0,corner:'outer_left'}),
  B('oak_stairs',{weirdo_direction:0,upside_down_bit:1})],
  [[1,0,1,1],[5,0,5,2],[9,0,9,3],[13,0,13,4]]);
const sw=section(0,[B('air'),B('water')],[[1,0,1,1],[5,0,5,1],[9,0,9,1],[13,0,13,1]]);
chunkPayload={sections:[{...sp,storages:[sp,sw]}]};
send({type:'load',cx:100,cz:0,dim:0,key:'0:100,0',gen:5,requestId:302});
const stairsWet=await nextMsg();
ok(stairsWet.unsupportedLayers===0 && stairsWet.liquid.quads===24,'stair complements: straight 6, inner 3, outer 9, upside down 6');
const sv=new Uint32Array(stairsWet.liquid.vertices);
for(let i=0;i<sv.length;i+=3){
  const p=sv[i], x=((p&511)-16)/16, y=(((p>>>18)&8191)-1024)/16, z=(((p>>>9)&511)-16)/16;
  if(x>=1&&x<=2&&z>=1&&z<=2)ok(x<=1.5&&y>=.5,'straight stair water remains in free upper half');
  if(x>=13&&x<=14&&z>=13&&z<=14)ok(x<=13.5&&y<=.5,'inverted stair water remains in free lower half');
}
send({type:'clear',gen:6});
// Two neighboring arrivals in the same burst should repair the center once.
chunkPayload={sections:[section(0,[B('air'),B('stone')],[[15,0,15,1]])]};
send({type:'load',cx:110,cz:0,dim:0,key:'0:110,0',gen:6,requestId:401});
ok((await nextMsg()).solid.quads===6,'center initially exposes both faces');
chunkPayload={sections:[section(0,[B('air'),B('stone')],[[0,0,15,1]])]};
send({type:'load',cx:111,cz:0,dim:0,key:'0:111,0',gen:6,requestId:402});
await nextMsg();
chunkPayload={sections:[section(0,[B('air'),B('stone')],[[15,0,0,1]])]};
send({type:'load',cx:110,cz:1,dim:0,key:'0:110,1',gen:6,requestId:403});
await nextMsg();
let burst=await rawMsg();
while(burst.key!=='0:110,0') burst=await rawMsg();
ok(burst.remesh&&burst.solid.quads===4,'coalesced remesh removes both internal faces');
await new Promise(r=>setTimeout(r,220));
ok(!inbox.some(m=>m.key==='0:110,0'&&m.remesh),'no redundant center repair after burst');
send({type:'clear',gen:7});
// Execute the actual worker with experimental light enabled in a sealed room.
const room=[];
for(let x=0;x<16;x++)for(let z=0;z<16;z++){
  room.push([x,0,z,1],[x,7,z,1]);
  if(x===0||x===15||z===0||z===15)for(let y=1;y<7;y++)room.push([x,y,z,1]);
}
room.push([3,1,3,2]);
chunkPayload={sections:[section(0,[B('air'),B('stone'),B('torch')],room)]};
send({type:'load',cx:120,cz:0,dim:0,key:'0:120,0',gen:7,requestId:501});
const unlitRoom=await nextMsg();
send({type:'clear',gen:8});
send({type:'load',cx:120,cz:0,dim:0,key:'0:120,0',gen:8,requestId:502,lighting:true});
const litRoom=await nextMsg();
function floorShade(mesh,x,z){
  const v=new Uint32Array(mesh.solid.vertices);
  for(let i=0;i<v.length;i+=12){
    const q=[0,3,6,9].map(k=>v[i+k]);
    if(!q.every(p=>((p>>>18)&8191)===1040))continue;
    const xs=q.map(p=>((p&511)-16)/16),zs=q.map(p=>(((p>>>9)&511)-16)/16);
    if(x>Math.min(...xs)&&x<Math.max(...xs)&&z>Math.min(...zs)&&z<Math.max(...zs))return (v[i+1]>>>20)&255;
  }
  return -1;
}
const nearShade=floorShade(litRoom,4.5,3.5),farShade=floorShade(litRoom,13.5,13.5);
ok(nearShade>farShade&&farShade>=0,'torch produces attenuation on actual floor geometry');
ok(floorShade(unlitRoom,13.5,13.5)>farShade,'roof shadows darken actual mesh');
send({type:'clear',gen:9});

// Diagnostics from the saved-world reader must reach the UI for partial/empty data.
chunkPayload={sections:[section(0,[B('air'),B('stone')],[[1,0,1,1]])],decode_errors:[{cy:1,error:'truncated'}]};
send({type:'load',cx:130,cz:0,dim:0,key:'0:130,0',gen:9,requestId:601});
const partial=await nextMsg();
ok(partial.type==='mesh'&&partial.decodeErrors===1&&partial.solid.quads===6,'partial decode errors preserved');
chunkPayload={sections:[],decode_errors:[{cy:1,error:'unsupported'}]};
send({type:'load',cx:131,cz:0,dim:0,key:'0:131,0',gen:9,requestId:602});
const unreadable=await nextMsg();
ok(unreadable.type==='empty'&&unreadable.decodeErrors===1,'unreadable chunk has visible diagnostics');
// Historical IDs found in the Microsoft sample should not fall back to stone.
const {appearance}=await import(new URL('../web/textures.js',import.meta.url).href);
for(const [oldName,newName] of [['seaLantern','sea_lantern'],['stone_slab2','stone_block_slab2'],['double_stone_slab2','double_stone_block_slab2']]){
  const a=appearance('minecraft:'+oldName),b=appearance('minecraft:'+newName);
  ok(JSON.stringify(a.tiles)===JSON.stringify(b.tiles),'historical alias '+newName);
}
ok(JSON.stringify(appearance('minecraft:grass').tints)===JSON.stringify(appearance('minecraft:grass_block').tints),'historical grass tint');
send({type:'clear',gen:10});

// Same block/material, distinct saved biome: per-face tint must reach the
// packed vertices and prevent greedy merging across the color boundary.
const biomeIds=Array.from({length:256},(_,i)=>i<128?1:6);
const biomeSec=section(0,[B('air'),B('grass_block'),B('water')],[[2,0,2,1],[12,0,2,1],[2,0,6,2],[12,0,6,2]]);
chunkPayload={sections:[biomeSec],biomes:{format:'Data2D',ids:biomeIds}};
send({type:'load',cx:140,cz:0,dim:0,key:'0:140,0',gen:10,requestId:701,biomeTint:true});
const tinted=await nextMsg();
const tintSet=m=>new Set(Array.from(new Uint32Array(m.vertices)).filter((_,i)=>i%3===2).map(v=>v&0xffffff));
const grassColors=tintSet(tinted.solid),waterColors=tintSet(tinted.liquid);
ok(grassColors.has(0x0000ff)&&grassColors.has(0x00ff00),'stored biome grass tints reach actual mesh');
ok(waterColors.has(0x563412)&&waterColors.has(0xefcdab),'stored biome water tints reach actual mesh');
send({type:'clear',gen:11});
send({type:'load',cx:140,cz:0,dim:0,key:'0:140,0',gen:11,requestId:702});
const untinted=await nextMsg();
ok(!tintSet(untinted.solid).has(0x0000ff)&&!tintSet(untinted.liquid).has(0x563412),'disabled biome tint preserves static colors');
send({type:'clear',gen:12});

// ---------------------------------------------------------------- resultado
if (fails.length) {
  console.error(`FALLO mesher: ${fails.length}`);
  for (const f of fails) console.error('  -', f);
  process.exit(1);
}
console.log('OK mesher: cubos, losas, escaleras, puertas, flores/plantas dobles, ' +
  'vallas, muros, paneles, antorchas, mobiliario y decorativas, y culling por cobertura');
