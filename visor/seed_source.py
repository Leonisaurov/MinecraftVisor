"""Vista previa procedural a partir de una semilla (vectorizada con numpy).

IMPORTANTE: no reproduce el generador interno de Minecraft (eso exigiría
paridad byte a byte con Bedrock). Es una aproximación determinista: la misma
semilla produce siempre el mismo mundo, con océanos, costas, biomas, cuevas,
árboles y minerales. Para el mundo REAL usa el modo carpeta/`.mcworld`.
"""
from __future__ import annotations

import base64
import threading
from collections import OrderedDict
from typing import Any, Dict, List, Optional

from .noise import (fbm2_np, fbm3_np, has_numpy, rand01, rand01_np)

SEA_LEVEL = 62
Y_MIN = -64
Y_MAX = 319
SECTIONS = (Y_MAX - Y_MIN + 1) // 16  # 24

_Y_CACHE = None


def _y_range(np):
    """Fila de coordenadas Y reutilizada entre chunks."""
    global _Y_CACHE
    if _Y_CACHE is None:
        _Y_CACHE = np.arange(Y_MIN, Y_MAX + 1)[None, :, None]
    return _Y_CACHE

# ------------------------------------------------------------------ materiales
NAMES: List[str] = [
    "minecraft:air", "minecraft:bedrock", "minecraft:deepslate", "minecraft:stone",
    "minecraft:water", "minecraft:dirt", "minecraft:grass_block", "minecraft:sand",
    "minecraft:sandstone", "minecraft:gravel", "minecraft:snow_block",
    "minecraft:coal_ore", "minecraft:iron_ore", "minecraft:gold_ore",
    "minecraft:diamond_ore",
    "minecraft:oak_log", "minecraft:oak_leaves", "minecraft:birch_log",
    "minecraft:birch_leaves", "minecraft:spruce_log", "minecraft:spruce_leaves",
    "minecraft:jungle_log", "minecraft:jungle_leaves", "minecraft:acacia_log",
    "minecraft:acacia_leaves", "minecraft:cactus", "minecraft:short_grass",
    "minecraft:dandelion",
]
ID = {name: i for i, name in enumerate(NAMES)}
(AIR, BEDROCK, DEEPSLATE, STONE, WATER, DIRT, GRASS, SAND, SANDSTONE, GRAVEL,
 SNOW, COAL, IRON, GOLD, DIAMOND, OAK_LOG, OAK_LEAVES, BIRCH_LOG, BIRCH_LEAVES,
 SPRUCE_LOG, SPRUCE_LEAVES, JUNGLE_LOG, JUNGLE_LEAVES, ACACIA_LOG, ACACIA_LEAVES,
 CACTUS, SHORT_GRASS, DANDELION) = range(len(NAMES))

BIOMES = ["ocean", "deep_ocean", "beach", "desert", "plains", "forest", "birch",
          "taiga", "snowy", "jungle", "swamp", "savanna", "mountains",
          "snowy_mountains"]
B = {name: i for i, name in enumerate(BIOMES)}

TOP = [SAND, GRAVEL, SAND, SAND, GRASS, GRASS, GRASS, GRASS, SNOW, GRASS, GRASS,
       GRASS, STONE, SNOW]
FILL = [SAND, GRAVEL, SANDSTONE, SANDSTONE, DIRT, DIRT, DIRT, DIRT, DIRT, DIRT,
        DIRT, DIRT, STONE, DIRT]
TREE_CHANCE = {
    B["forest"]: 22, B["birch"]: 20, B["taiga"]: 16, B["jungle"]: 10,
    B["swamp"]: 28, B["plains"]: 110, B["savanna"]: 38, B["snowy"]: 45,
    B["desert"]: 55, B["mountains"]: 90,
}
TREE_KIND = {
    B["forest"]: ("oak", OAK_LOG, OAK_LEAVES),
    B["birch"]: ("birch", BIRCH_LOG, BIRCH_LEAVES),
    B["taiga"]: ("spruce", SPRUCE_LOG, SPRUCE_LEAVES),
    B["jungle"]: ("jungle", JUNGLE_LOG, JUNGLE_LEAVES),
    B["swamp"]: ("oak", OAK_LOG, OAK_LEAVES),
    B["plains"]: ("oak", OAK_LOG, OAK_LEAVES),
    B["savanna"]: ("acacia", ACACIA_LOG, ACACIA_LEAVES),
    B["snowy"]: ("spruce", SPRUCE_LOG, SPRUCE_LEAVES),
}


def _pack(indices, bits: int):
    np = __import__("numpy")
    if bits == 0:
        return np.zeros(0, dtype=np.uint32)
    per_word = 32 // bits
    pad = (-len(indices)) % per_word
    if pad:
        indices = np.concatenate([indices, np.zeros(pad, dtype=indices.dtype)])
    groups = indices.reshape(-1, per_word).astype(np.uint64)
    shifts = np.arange(per_word, dtype=np.uint64) * np.uint64(bits)
    words = (groups << shifts).sum(axis=1, dtype=np.uint64).astype(np.uint32)
    return words


class SeedSource:
    """Generador procedural determinista con la misma API que WorldSource."""

    mode = "seed"

    def __init__(self, seed: int, cache_size: int = 256) -> None:
        if not has_numpy():
            raise RuntimeError(
                "el modo semilla necesita numpy: instálalo con 'pip install numpy'")
        import numpy as np
        self.np = np
        self.seed = int(seed) & ((1 << 64) - 1)
        self.display_seed = (self.seed if self.seed < (1 << 63)
                             else self.seed - (1 << 64))
        self.name = f"Semilla {self.display_seed}"
        self._cache: "OrderedDict[tuple, Dict[str, Any]]" = OrderedDict()
        self._cache_size = cache_size
        self._lock = threading.Lock()
        heights, _biomes = self._columns(0, 0)
        self.spawn = {"x": 0.5, "y": float(int(heights[0, 0]) + 2), "z": 0.5}
        self.version = "vista previa procedural (no es la generación exacta de Minecraft)"

    # ------------------------------------------------------------ terreno
    def _columns(self, cx: int, cz: int):
        np = self.np
        return self._column_grid(np.arange(16, dtype=np.float64) + cx * 16,
                                 np.arange(16, dtype=np.float64) + cz * 16)

    def _column_grid(self, xs, zs):
        np = self.np
        s = self.seed
        X, Z = np.meshgrid(xs, zs, indexing="ij", sparse=True)
        cont = fbm2_np(s, X * 0.0011, Z * 0.0011, 10, 5)
        hills = fbm2_np(s, X * 0.0060, Z * 0.0060, 20, 4)
        mount = fbm2_np(s, X * 0.0024, Z * 0.0024, 30, 4)
        temp = fbm2_np(s, X * 0.0009, Z * 0.0009, 40, 4)
        humid = fbm2_np(s, X * 0.0011, Z * 0.0011, 50, 4)

        base = 64.0 + cont * 36.0
        base = np.where(cont < -0.05, 64.0 + cont * 52.0, base)
        base = base + hills * 9.0
        ridge = np.maximum(0.0, 1.0 - np.abs(mount))
        base = base + (ridge ** 2) * 48.0 * np.maximum(0.0, cont + 0.15)
        height = np.clip(base, 6, 230).astype(np.int32)

        conditions = [
            height < 50, height < SEA_LEVEL - 1, height <= SEA_LEVEL + 1,
            (height > 150) & (temp < 0.1), height > 150, height > 120,
            temp < -0.35, temp < -0.10,
            (humid > 0.42) & (temp > 0.35), (humid > 0.42) & (humid > 0.6),
            humid > 0.42, (humid > 0.12) & (temp > 0.1), humid > 0.12,
            (temp > 0.38) & (humid < 0.0), temp > 0.28,
        ]
        choices = [
            B["deep_ocean"], B["ocean"], B["beach"], B["snowy_mountains"],
            B["mountains"], B["mountains"], B["snowy"], B["taiga"],
            B["jungle"], B["swamp"], B["forest"], B["birch"], B["forest"],
            B["desert"], B["savanna"],
        ]
        biome = np.select(conditions, choices, default=B["plains"]).astype(np.int32)
        return height, biome

    def _tree_placements(self, xs, zs, heights, biomes):
        """Same deterministic vegetation decisions for full and distant terrain."""
        np = self.np
        TX, TZ = np.meshgrid(xs, zs, indexing="ij", sparse=True)
        chance = np.asarray([TREE_CHANCE.get(i, 0) for i in range(len(BIOMES))])[biomes]
        rolls = rand01_np(self.seed, TX, 7, TZ, 200)
        eligible = ((TX % 16 >= 2) & (TX % 16 < 14) &
                    (TZ % 16 >= 2) & (TZ % 16 < 14) &
                    (heights > SEA_LEVEL) & (chance > 0) &
                    (rolls <= 1.0 / np.maximum(chance, 1)))
        for lx, lz in np.argwhere(eligible):
            x,z = int(lx),int(lz)
            h,biome = int(heights[x,z]),int(biomes[x,z])
            wx,wz = int(xs[x]),int(zs[z])
            if biome == B["desert"]:
                yield x,z,h+1,2+int(rand01(self.seed,wx,8,wz,201)*3),CACTUS,AIR
            else:
                kind = TREE_KIND.get(biome)
                if biome == B["mountains"] or not kind:
                    continue
                _,log_id,leaves_id = kind
                yield x,z,h+1,4+int(rand01(self.seed,wx,9,wz,202)*3),log_id,leaves_id

    def lod_tile(self, tx: int, tz: int):
        """Approximate surface and simplified deterministic vegetation, no voxels."""
        np = self.np
        xs = tx * 64 + np.arange(65)
        zs = tz * 64 + np.arange(65)
        h, biomes = self._column_grid(xs, zs)
        hc, bc = h[2:64:4,2:64:4], biomes[2:64:4,2:64:4]
        material = np.where(hc < SEA_LEVEL, WATER, np.asarray(TOP)[bc])
        features = list(self._tree_placements(xs[:-1],zs[:-1],h[:-1,:-1],biomes[:-1,:-1]))
        ids=set(np.unique(material).tolist())
        for _,_,_,_,log,leaves in features:
            ids.update((log,leaves))
        return {"tx": tx, "tz": tz, "step": 4, "size": 64,
                "heights": (np.maximum(h[::4,::4], SEA_LEVEL) + 1).ravel().tolist(),
                "materials": material.ravel().tolist(),
                "palette": {str(i): NAMES[i] for i in sorted(ids)},
                "features": features, "approximate": True}

    # ------------------------------------------------------------ features
    def _features(self, cx: int, cz: int, heights, biomes, vol) -> None:
        np = self.np
        s = self.seed
        xs16 = np.arange(16) + cx * 16
        zs16 = np.arange(16) + cz * 16
        VX, VZ = np.meshgrid(xs16, zs16, indexing="ij", sparse=True)
        vegRoll = rand01_np(s, VX, 11, VZ, 210)
        for lx,lz,y0,trunk,log_id,leaves_id in self._tree_placements(xs16,zs16,heights,biomes):
            for i in range(trunk):
                y = y0+i
                if Y_MIN <= y <= Y_MAX:
                    vol[lx,y-Y_MIN,lz] = log_id
            if leaves_id == AIR:
                continue
            h = y0-1
            top = h+trunk
            for dy in range(-2,2):
                radius = 2 if dy < 0 else 1
                for dx in range(-radius,radius+1):
                    for dz in range(-radius,radius+1):
                        if dx == 0 and dz == 0 and dy < 1:
                            continue
                        if abs(dx) == radius and abs(dz) == radius:
                            continue
                        x,z,y = lx+dx,lz+dz,top+dy
                        if 0 <= x < 16 and 0 <= z < 16 and Y_MIN <= y <= Y_MAX:
                            if vol[x,y-Y_MIN,z] == AIR:
                                vol[x,y-Y_MIN,z] = leaves_id
            if Y_MIN <= h <= Y_MAX:
                vol[lx,h-Y_MIN,lz] = DIRT
        # vegetación baja
        for lx in range(16):
            for lz in range(16):
                h = int(heights[lx, lz])
                biome = int(biomes[lx, lz])
                if h <= SEA_LEVEL or biome in (B["ocean"], B["deep_ocean"],
                                               B["desert"], B["mountains"],
                                               B["snowy_mountains"]):
                    continue
                wx, wz = cx * 16 + lx, cz * 16 + lz
                r = vegRoll[lx, lz]
                y = h + 1
                if not (Y_MIN <= y <= Y_MAX) or vol[lx, y - Y_MIN, lz] != AIR:
                    continue
                if r < 0.08:
                    vol[lx, y - Y_MIN, lz] = SHORT_GRASS
                elif r < 0.10:
                    vol[lx, y - Y_MIN, lz] = DANDELION

    # ------------------------------------------------------------ chunk
    def chunk(self, cx: int, cz: int, dim: int = 0) -> Optional[Dict[str, Any]]:
        if dim != 0:
            return None
        key = (cx, cz, dim)
        with self._lock:
            cached = self._cache.get(key)
            if cached is not None:
                self._cache.move_to_end(key)
                return cached
            result = self._generate(cx, cz)
            self._cache[key] = result
            self._cache.move_to_end(key)
            while len(self._cache) > self._cache_size:
                self._cache.popitem(last=False)
            return result

    def _generate(self, cx: int, cz: int) -> Dict[str, Any]:
        np = self.np
        s = self.seed
        heights, biomes = self._columns(cx, cz)
        vol = np.zeros((16, Y_MAX - Y_MIN + 1, 16), dtype=np.int16)
        Y = _y_range(np)
        H = heights[:, None, :]

        below = Y <= H
        vol[below] = STONE
        vol[below & (Y < 0)] = DEEPSLATE
        vol = np.where(Y < -62, np.int16(BEDROCK), vol)

        top_ids = np.asarray(TOP, dtype=np.int16)[biomes][:, None, :]
        vol = np.where(Y == H, top_ids, vol)
        fill_ids = np.asarray(FILL, dtype=np.int16)[biomes][:, None, :]
        vol = np.where((Y < H) & (Y >= H - 3) & (vol != BEDROCK), fill_ids, vol)
        vol = np.where((Y > H) & (Y <= SEA_LEVEL), WATER, vol)

        X = (np.arange(16, dtype=np.float64) + cx * 16)[:, None, None]
        Z = (np.arange(16, dtype=np.float64) + cz * 16)[:, None, None]
        maxH = int(heights.max())

        # cuevas: solo en el rango de Y donde pueden tallarse (Y < H-2, Y > -55)
        y0 = max(Y_MIN, -55)
        y1 = min(Y_MAX, maxH - 2)
        if y1 > y0:
            ys = slice(y0 - Y_MIN, y1 - Y_MIN + 1)
            Ys = Y[:, ys, :]
            Yf = Ys.astype(np.float64)
            n1 = fbm3_np(s, X * 0.035, Yf * 0.045, Z * 0.035, 70, 2)
            n2 = fbm3_np(s, X * 0.06, Yf * 0.07, Z * 0.06, 80, 1)
            cave = (np.abs(n1) < 0.055) | (np.abs(n2) < 0.028)
            sub = vol[:, ys, :]  # vista: las escrituras afectan a vol
            carve = (cave & (Ys > -55) & (Ys < H - 2) &
                     ((Ys > SEA_LEVEL) | (H > SEA_LEVEL + 1)) &
                     ((sub == STONE) | (sub == DEEPSLATE)))
            sub[carve] = AIR

        # minerales: por encima de la superficie no hay piedra, así que basta
        # con llegar hasta max(H) (el resto de los rangos ya no aplica)
        ore_top = maxH - Y_MIN + 1
        Ys = Y[:, :ore_top, :]
        r = rand01_np(s, X, Ys, Z, 300)
        sub = vol[:, :ore_top, :]
        stone = sub == STONE
        sub[stone & (r >= 0.0018) & (r < 0.0034) & (Ys < H - 4)] = COAL
        sub[stone & (r >= 0.0008) & (r < 0.0018) & (Ys < 40)] = IRON
        sub[stone & (r >= 0.0003) & (r < 0.0008) & (Ys < 16)] = GOLD
        sub[stone & (r < 0.0003) & (Ys < 0)] = DIAMOND

        self._features(cx, cz, heights, biomes, vol)

        sections: List[Dict[str, Any]] = []
        for sec in range(SECTIONS):
            block = vol[:, sec * 16:(sec + 1) * 16, :]
            flat = block.transpose(0, 2, 1).reshape(4096)  # orden x,z,y (Bedrock)
            lo = int(flat.min())
            hi = int(flat.max())
            if lo == hi:
                if lo == AIR:
                    continue
                uniq = np.array([lo], dtype=flat.dtype)
                inverse = None
                bits = 0
            else:
                # IDs are dense and bounded by NAMES: no sort of 4096 voxels.
                present = np.bincount(flat, minlength=len(NAMES)) != 0
                uniq = np.flatnonzero(present)
                inverse = (np.cumsum(present) - 1)[flat]
                bits = min(max(1, (len(uniq) - 1).bit_length()), 16)
            words = _pack(inverse.astype(np.uint32), bits) if inverse is not None \
                else np.zeros(0, dtype=np.uint32)
            encoded = ""
            if len(words):
                encoded = base64.b64encode(
                    words.astype("<u4").tobytes()).decode("ascii")
            sections.append({
                "cy": sec - 4,
                "bits": bits,
                "palette": [{"name": NAMES[int(i)], "states": {}} for i in uniq],
                "words": encoded,
            })
        return {"x": cx, "z": cz, "dim": 0, "sections": sections}

    # ------------------------------------------------------------ api
    def status(self) -> Dict[str, Any]:
        return {
            "mode": "seed",
            "lod": True,
            "world": self.name,
            "path": None,
            "seed": self.display_seed,
            "version": self.version,
            "spawn": self.spawn,
            "dimensions": [{
                "id": 0, "name": "Overworld", "chunks": None, "bounds": None,
            }],
        }

    def has_chunk(self, cx: int, cz: int, dim: int = 0) -> bool:
        return dim == 0

    def entities(self, dim: Optional[int] = None) -> List[Dict[str, Any]]:
        return []

    def close(self) -> None:
        self._cache.clear()
