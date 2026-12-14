// Texturas oficiales de Bedrock + clasificación de bloques.
// Se usa tanto en el hilo principal como en el worker de meshing (módulo ES).
// block-tiles.json ya resuelve blocks.json → terrain_texture.json → atlas, así
// que aquí solo se consulta el tile de cada cara.

const DYE = {
  white: [0.93, 0.93, 0.93], orange: [0.85, 0.45, 0.12],
  magenta: [0.7, 0.28, 0.75], light_blue: [0.28, 0.6, 0.95],
  yellow: [0.95, 0.85, 0.2], lime: [0.45, 0.85, 0.2],
  pink: [0.95, 0.55, 0.65], gray: [0.3, 0.3, 0.3],
  light_gray: [0.6, 0.6, 0.6], cyan: [0.15, 0.55, 0.6],
  purple: [0.5, 0.2, 0.6], blue: [0.2, 0.3, 0.75],
  brown: [0.5, 0.32, 0.15], green: [0.3, 0.5, 0.2],
  red: [0.7, 0.2, 0.2], black: [0.08, 0.08, 0.08],
};
const COLORS = Object.keys(DYE);
const WOODS = ['oak', 'spruce', 'birch', 'jungle', 'acacia', 'dark_oak',
  'mangrove', 'cherry', 'bamboo', 'crimson', 'warped', 'pale_oak'];

let ATLAS = null;
let BLOCKS = null;
let SHAPES = null;
let GEOMETRIES = {};
let VARIANTS = {};
let TILE_CACHE = new Map();

export async function loadTextureAssets(base = 'assets/') {
  const [data, shapeData, geoData] = await Promise.all([
    fetch(base + 'block-tiles.json').then((r) => r.json()),
    fetch(base + 'block-shapes.json').then((r) => r.json()).catch(() => null),
    fetch(base + 'block-geometry.json').then((r) => r.json()).catch(() => null),
  ]);
  ATLAS = { cols: data.cols, tile: data.tile, pad: data.pad || 0,
    pitch: data.pitch || data.tile, width: data.width, height: data.height };
  BLOCKS = data.blocks;
  SHAPES = (shapeData && shapeData.shapes) || {};
  GEOMETRIES = (geoData && geoData.geometries) || {};
  VARIANTS = data.variants || {};
  TILE_CACHE = new Map();
  return { tiles: Object.keys(BLOCKS).length, shapes: Object.keys(SHAPES).length,
    geometries: Object.keys(GEOMETRIES).length,
    variants: Object.keys(VARIANTS).length, cols: ATLAS.cols };
}

// Cajas exactas (en 1/16 de bloque) de una forma de Bedrock, si se conoce.
export function voxelShape(name) {
  return SHAPES ? SHAPES[name] || null : null;
}

// Geometría oficial de Bedrock (modelo JSON del resource pack), si existe.
export function blockGeometry(identifier) {
  return GEOMETRIES[identifier] || null;
}

export function atlasMeta() {
  return ATLAS ? { cols: ATLAS.cols, tile: ATLAS.tile, pad: ATLAS.pad,
    pitch: ATLAS.pitch, width: ATLAS.width, height: ATLAS.height } : null;
}

function splitColor(key) {
  for (const c of COLORS) {
    if (key.startsWith(c + '_')) return [c, key.slice(c.length + 1)];
    if (key.endsWith('_' + c)) return [c, key.slice(0, -c.length - 1)];
  }
  return [null, key];
}

function legacyCandidates(key) {
  const out = [];
  if (key === 'sea_lantern') out.push('seaLantern');
  if (/^(double_)?stone_block_slab[2-4]?$/.test(key)) out.push(key.replace('stone_block_slab','stone_slab'));
  if (key === 'grass_block') out.push('grass');
  if (key === 'short_grass' || key === 'tall_grass') out.push('tallgrass');
  if (key === 'snow_block' || key === 'powder_snow') out.push('snow');
  if (key === 'dandelion') out.push('yellow_flower');
  if (key === 'poppy' || key.endsWith('_tulip')) out.push('red_flower');
  const [color, rest] = splitColor(key);
  if (color) {
    if (rest === 'wool') out.push('wool');
    if (rest === 'concrete') out.push('concrete');
    if (rest === 'concrete_powder') out.push('concretePowder');
    if (rest === 'terracotta') out.push('hardened_clay');
    if (rest === 'stained_glass') out.push('stained_glass');
    if (rest === 'carpet') out.push('carpet');
    if (rest === 'shulker_box') out.push('shulker_top');
  }
  if (key.endsWith('_planks')) out.push('planks');
  if (key.endsWith('_log') || key.startsWith('stripped_')) out.push('log');
  if (key.endsWith('_leaves')) out.push('leaves');
  if (key.endsWith('_sapling')) out.push('sapling');
  if (key.endsWith('_door')) out.push('wooden_door');
  // familias que en blocks.json comparten una textura genérica
  if (key.endsWith('_trapdoor')) out.push('trapdoor');
  if (key.endsWith('_fence_gate')) out.push('fence_gate');
  if (key.endsWith('_fence')) out.push('fence');
  if (key.endsWith('_wall')) out.push(key.slice(0, -5));
  if (key.endsWith('_button')) out.push('wooden_button');
  if (key.endsWith('_pressure_plate')) out.push('wooden_pressure_plate');
  if (key.endsWith('_bed')) out.push('bed');
  if (key.endsWith('_wall_torch')) out.push(key.slice(0, -'_wall_torch'.length) + '_torch');
  if (key.endsWith('_torch')) out.push('torch');
  if (key.endsWith('_wall_sign')) out.push('wall_sign');
  else if (key.endsWith('_sign')) out.push('standing_sign');
  if (key.endsWith('_wall_banner')) out.push('wall_banner');
  else if (key.endsWith('_banner')) out.push('standing_banner');
  if (key === 'lily_pad') out.push('waterlily');
  if (key === 'sugar_cane') out.push('reeds');
  if (key === 'dirt_path') out.push('grass_path');
  if (key === 'beetroots') out.push('beetroot');
  if (key === 'dead_bush') out.push('deadbush');
  if (key === 'small_dripleaf') out.push('small_dripleaf_block');
  if (key === 'repeater') out.push('unpowered_repeater');
  if (key === 'comparator') out.push('unpowered_comparator');
  if (key.includes('deepslate')) out.push('stone');
  if (key === 'granite' || key === 'diorite' || key === 'andesite') out.push('stone');
  return out;
}

// Entrada [top, side, bottom, alpha] del bloque, probando alias legacy.
function blockEntry(key) {
  if (!BLOCKS) return null;
  let entry = BLOCKS[key];
  if (entry) return entry;
  for (const cand of legacyCandidates(key)) {
    entry = BLOCKS[cand];
    if (entry) return entry;
  }
  return null;
}

function materialColor(key) {
  const [color] = splitColor(key);
  const hasColor = color && /wool|concrete|terracotta|glass|carpet|shulker/.test(key);
  if (hasColor) return DYE[color];
  const rules = [
    [/water/, [0.25, 0.48, 0.92]],
    [/lava|magma/, [1.0, 0.5, 0.1]],
    [/grass|fern|bush|moss/, [0.35, 0.62, 0.2]],
    [/leaves/, [0.3, 0.55, 0.18]],
    [/sand|sandstone/, [0.88, 0.82, 0.5]],
    [/dirt|mud|soul_soil|podzol/, [0.45, 0.3, 0.17]],
    [/snow|ice/, [0.88, 0.94, 1.0]],
    [/glass/, [0.78, 0.88, 0.92]],
    [/gold|gilded/, [0.95, 0.8, 0.2]],
    [/iron/, [0.78, 0.78, 0.78]],
    [/copper/, [0.78, 0.5, 0.32]],
    [/diamond/, [0.4, 0.9, 0.9]],
    [/emerald/, [0.3, 0.8, 0.4]],
    [/redstone/, [0.75, 0.15, 0.15]],
    [/coal/, [0.18, 0.18, 0.18]],
    [/planks|log|wood|fence/, [0.62, 0.45, 0.25]],
    [/stone|deepslate|andesite|diorite|granite|gravel|tuff|calcite|flint/, [0.52, 0.52, 0.52]],
    [/obsidian|blackstone/, [0.15, 0.1, 0.2]],
    [/nether/, [0.45, 0.2, 0.22]],
    [/purpur|amethyst/, [0.65, 0.5, 0.65]],
  ];
  for (const [re, col] of rules) if (re.test(key)) return col;
  // color estable por nombre para lo desconocido
  let h = 0;
  for (let i = 0; i < key.length; i++) h = (h * 31 + key.charCodeAt(i)) >>> 0;
  return [0.4 + (h & 63) / 200, 0.4 + ((h >> 6) & 63) / 200,
    0.4 + ((h >> 12) & 63) / 200];
}

// Bloques que se dibujan como cubo aunque su textura tenga transparencia:
// convertirlos en cruz se vería peor que un cubo.
const STRUCTURAL = /(^|_)(door|trapdoor|fence|fence_gate|wall|pane|bars|chain|ladder|button|lever|pressure_plate|bed|banner|sign|skull|head|chest|shulker_box|slab|stairs|frame|hopper|cauldron|composter|beacon|conduit|bell|anvil|grindstone|stonecutter|loom|barrel|furnace|smoker|blast_furnace|observer|piston|sticky_piston|dispenser|dropper|repeater|comparator|daylight_detector|campfire|flower_pot|decorated_pot|lectern|jigsaw|structure_block|command_block|barrier|light_block|sea_pickle|turtle_egg|sniffer_egg|frog_spawn|candle|glazed_terracotta|coral_block|sponge|torch|rail|waterlily|lily_pad|web|lantern|tripwire_hook|pink_petals|leaf_litter|end_rod|lightning_rod|scaffolding|vine|glow_lichen|coral_fan|sculk_(?!vein)|sculk_vein|redstone_wire|dried_ghast|cocoa|coral_wall_fan|big_dripleaf|flower_pot|mangrove_roots|chorus_flower|dirt_with_roots)($|_)/;

function crossCategory(key) {
  if (key === 'brown_mushroom' || key === 'red_mushroom') return true;
  if (/_coral$/.test(key)) return true;
  return /(_sapling$|_flower$|^flower_|^short_grass$|^tall_grass$|^fern$|^dandelion$|^poppy$|_roots$|_bush$|^wheat$|^carrots$|^potatoes$|^beetroots$|seagrass$|^kelp$|^sunflower$|^lilac$|^rose_bush$|^peony$|^pitcher_|^dead_bush$|^sweet_berry_bush$|^small_dripleaf$|^crimson_roots$|^warped_roots$|^nether_sprouts$|^chorus_flower$|^spore_blossom$|^torchflower$|^open_eyeblossom$|^closed_eyeblossom$|^allium$|^azure_bluet$|^cornflower$|^oxeye_daisy$|^lily_of_the_valley$|^blue_orchid$|^orange_tulip$|^white_tulip$|^pink_tulip$|^wither_rose$|^brown_mushroom$|^red_mushroom$)/.test(key);
}

const TINTS = {
  grass: [0.569, 0.741, 0.349],
  foliage: [0.467, 0.671, 0.184],
  water: [0.247, 0.463, 0.894],
  lava: [1.0, 0.55, 0.12],
};
// Plantas y enredaderas cuyas texturas son en escala de grises en Bedrock.
const PLANT = /short_grass|tall_grass|^fern|vine|glow_lichen|lily_pad|sugar_cane|^reeds|bamboo|wheat|carrots|potatoes|beetroots|sapling|azalea|mangrove_roots|^bush$|moss|pink_petals|torchflower|pitcher|big_dripleaf|small_dripleaf|cave_vines|hanging_roots|spore_blossom|nether_sprouts|crimson_roots|warped_roots|weeping_vines|twisting_vines|seagrass|kelp|sunflower|lilac|rose_bush|peony/;

function groupOf(key) {
  if (/^(water|flowing_water|bubble_column)$/.test(key)) return 'water';
  if (/^(lava|flowing_lava)$/.test(key)) return 'lava';
  if (/leaves/.test(key)) return 'leaves';
  if (/glass/.test(key)) return 'glass';
  if (/ice$/.test(key)) return 'ice';
  if (/slime|honey_block/.test(key)) return 'gel';
  return 'solid';
}

export function isAir(name) {
  const key = name.replace(/^minecraft:/, '');
  // bloques invisibles en el juego: no deben tapar ni dibujarse
  return key === 'air' || key === 'cave_air' || key === 'void_air' ||
    key === 'barrier' || key === 'structure_void' || key.startsWith('light_block');
}

const DEFAULTS = {
  water: 'water', lava: 'lava', leaves: 'oak_leaves', glass: 'glass',
  ice: 'ice', gel: 'slime_block', solid: 'stone',
};

// Tile de reserva cuando el bloque no está en el atlas: uno de su categoría.
function defaultTiles(group, key) {
  if (group === 'solid' && /planks|log|wood/.test(key)) {
    const wood = BLOCKS && BLOCKS['oak_planks'];
    if (wood) return [wood[0], wood[1], wood[2]];
  }
  const entry = BLOCKS && BLOCKS[DEFAULTS[group] || 'stone'];
  if (entry) return [entry[0], entry[1], entry[2]];
  return [0, 0, 0];
}

// Textura que depende del estado (bayas por crecimiento, lámpara encendida,
// raíles energizados...). Devuelve null si el bloque no tiene variantes.
function variantOf(name, states) {
  if (!states) return null;
  const rules = VARIANTS[name.replace(/^minecraft:/, '')];
  if (!rules) return null;
  for (const state of Object.keys(rules)) {
    const raw = states[state] !== undefined ? states[state] : states['minecraft:' + state];
    if (raw === undefined) continue;
    const tile = rules[state][String(raw)];
    if (tile !== undefined) return { key: state + '=' + raw, tile };
  }
  return null;
}

export function variantKey(name, states) {
  const v = variantOf(name, states);
  return v ? v.key : '';
}

// info cacheada por nombre de bloque (y variante de estado)
export function appearance(name, states) {
  const variant = variantOf(name, states);
  const cacheKey = variant ? name + '|' + variant.key : name;
  let info = TILE_CACHE.get(cacheKey);
  if (info) return info;
  const key = name.replace(/^minecraft:/, '');
  const air = isAir(name);
  const entry = air ? null : blockEntry(key);
  const alpha = entry && entry.length > 3 ? entry[3] : 1;
  // máscara de caras tintables (su textura es gris): top, side, bottom
  const tintMask = entry && entry.length > 4 ? entry[4] : 7;
  const group = groupOf(key);
  const cross = !air && (crossCategory(key) ||
    (group === 'solid' && alpha < 0.5 && !STRUCTURAL.test(key)));
  const liquid = group === 'water' || group === 'lava';
  const opaque = !air && !cross && group === 'solid';
  let tiles = air ? [-1, -1, -1]
    : entry ? [entry[0], entry[1], entry[2]] : defaultTiles(group, key);
  if (!air) {
    // una cara sin resolver hereda la única textura válida del bloque y, si
    // no hay ninguna, el tile de reserva de su categoría (antes caía a tile 0)
    if (tiles[1] < 0) tiles[1] = tiles[0] >= 0 ? tiles[0] : tiles[2];
    if (tiles[0] < 0) tiles[0] = tiles[1];
    if (tiles[2] < 0) tiles[2] = tiles[1];
    if (tiles[1] < 0) tiles = defaultTiles(group, key);
  }
  if (variant) tiles = [variant.tile, variant.tile, variant.tile];
  const base = materialColor(key);
  const faceTints = [[1, 1, 1], [1, 1, 1], [1, 1, 1]];
  const tint = (color) => {
    for (let f = 0; f < 3; f++) if (tintMask & (1 << f)) faceTints[f] = color;
  };
  if (liquid) {
    tint(group === 'lava' ? TINTS.lava : TINTS.water);
  } else if (/^(grass|grass_block|mycelium|podzol)$/.test(key)) {
    tint(TINTS.grass); // el lado ya se hornea con el verde en el atlas
  } else if (/leaves/.test(key)) {
    tint(TINTS.foliage);
  } else if (PLANT.test(key)) {
    tint(TINTS.grass);
  }
  const [top, side, bottom] = faceTints;
  // Only faces already classified as tintable can be overridden by a pack.
  const biomeKind=group==='water'?'water':/leaves/.test(key)?'foliage':/^(grass|grass_block|short_grass|tall_grass|tallgrass|fern|large_fern)$/.test(key)?'grass':null;
  info = {
    name, key, air, cross, liquid, group, opaque, alpha,
    tiles,
    tints: [top, side, bottom],
    biomeKind, tintMask,
    fallback: base,
  };
  TILE_CACHE.set(cacheKey, info);
  return info;
}

// ¿Se ve la cara de `current` contra `neighbor`?
export function faceVisible(current, neighbor) {
  if (!neighbor || isAir(neighbor)) return true;
  const c = appearance(current);
  if (c.cross) return true;
  const n = appearance(neighbor);
  if (n.opaque) return false;
  if (c.group === n.group && c.group !== 'solid') return false;
  return true;
}

export function isOpaqueBlock(name) {
  return !!name && appearance(name).opaque;
}

export function isCrossBlock(name) {
  return appearance(name).cross;
}
