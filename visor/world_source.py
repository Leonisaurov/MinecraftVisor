"""Fuente de chunks para un mundo Bedrock real (LevelDB).

Reutiliza la librería ``mcbe_edit`` del proyecto MinecraftBedrockEditor:
lectura LevelDB pura en Python, parseo de subchunks v8/v9 y NBT.

La db se abre UNA vez en modo solo-lectura (sin verificación CRC de bloques:
el visor solo muestra datos y valida estructura) y se consulta por clave;
nunca se escribe nada sobre el mundo del usuario.
"""
from __future__ import annotations

import os
import shutil
import struct
import sys
import tempfile
import zipfile
import stat
import threading
from collections import OrderedDict
from pathlib import Path, PurePosixPath
from typing import Any, Dict, List, Optional, Set, Tuple

from .subchunk_wire import serialize_storages

# ---------------------------------------------------------------- import path


def ensure_editor_import() -> None:
    """Localiza ``mcbe_edit`` (proyecto hermano) y lo deja importable."""
    try:  # ya instalado / en PYTHONPATH
        import mcbe_edit  # noqa: F401
        return
    except ImportError:
        pass
    here = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
    candidates = []
    env = os.environ.get("MCBE_EDIT_PATH")
    if env:
        candidates.append(env)
    candidates.append(os.path.join(os.path.dirname(here), "MinecraftBedrockEditor"))
    candidates.append(os.path.join(here, "vendor"))
    for path in candidates:
        if os.path.isdir(os.path.join(path, "mcbe_edit")):
            sys.path.insert(0, path)
            return
    raise RuntimeError(
        "no encuentro la librería mcbe_edit. Coloca MinecraftBedrockEditor "
        "junto a este proyecto o define MCBE_EDIT_PATH=/ruta/al/repo"
    )


# Prefer the existing reader. A standalone fallback can be selected explicitly
# for conformance tests or when the sibling repository is unavailable.
try:
    if os.environ.get("MCVISOR_READER") == "amulet":
        raise ImportError("forced alternate reader")
    ensure_editor_import()
    from mcbe_edit.chunk import _get_index, parse_subchunk, subchunk_key
    from mcbe_edit.leveldat import read_leveldat
    from mcbe_edit.leveldb import open_readonly
    from mcbe_edit.nbt import parse_nbt_sequence, tag_to_python
    READER = "mcbe_edit"
except (ImportError, RuntimeError):
    from .bedrock_reader import (_get_index, parse_subchunk, subchunk_key,
        read_leveldat, open_readonly, parse_nbt_sequence, tag_to_python)
    READER = "amulet-snapshot"

DIM_NAMES = {0: "Overworld", 1: "Nether", 2: "End"}
SUBCHUNK_Y_RANGE = range(-4, 20)  # cubre Overworld (-64..319), Nether y End


class WorldSource:
    """Mundo Bedrock abierto en solo-lectura."""

    mode = "world"

    def __init__(self, path: str) -> None:
        self._temp_dir: Optional[str] = None
        self._closed = False
        self.db = None
        self._biome_lock = threading.RLock()
        self._biome_cache = OrderedDict()
        try:
            self.path = self._resolve_dir(path)
            self.db = open_readonly(os.path.join(self.path, "db"),
                                    verify_checksums=False)
            _header, root = read_leveldat(os.path.join(self.path, "level.dat"))
            self.name = self._read_name(root)
            self.spawn = self._spawn_from_leveldat(root)
            seed_tag = root.get("RandomSeed")
            self.seed = tag_to_python(seed_tag) if seed_tag is not None else None
            self.version = self._version_from_leveldat(root)
            self.chunks: Dict[int, Set[Tuple[int, int]]] = {0: set(), 1: set(), 2: set()}
            self._index_chunks()
            self.spawn = self._resolve_spawn(self.spawn)
        except Exception:
            self.close()
            raise

    # ---------------------------------------------------------------- setup
    def _resolve_dir(self, path: str) -> str:
        p = str(path)
        if os.path.isfile(p) and p.lower().endswith(".mcworld"):
            tmp = tempfile.mkdtemp(prefix="mcbe_visor_")
            try:
                with zipfile.ZipFile(p) as zf:
                    infos = zf.infolist()
                    if len(infos) > 100000 or sum(i.file_size for i in infos) > 8 * 1024**3:
                        raise ValueError("archivo de mundo demasiado grande")
                    for info in infos:
                        name = PurePosixPath(info.filename)
                        if (name.is_absolute() or ".." in name.parts or "\\" in info.filename
                                or stat.S_ISLNK(info.external_attr >> 16)):
                            raise ValueError("ruta no segura en mcworld")
                    zf.extractall(tmp)
            except Exception:
                shutil.rmtree(tmp, ignore_errors=True)
                raise
            self._temp_dir = tmp
            p = tmp
            if not os.path.isfile(os.path.join(p,'level.dat')):
                roots = [f.parent for f in Path(tmp).rglob('level.dat') if (f.parent/'db'/'CURRENT').is_file()]
                if len(roots) == 1: p = str(roots[0])
        if not os.path.isdir(p):
            raise ValueError(f"no existe el directorio del mundo: {p}")
        if not os.path.isfile(os.path.join(p, "level.dat")):
            raise ValueError(f"no es un mundo Bedrock válido (falta level.dat): {p}")
        if not os.path.isdir(os.path.join(p, "db")):
            raise ValueError(f"no es un mundo Bedrock válido (falta db/): {p}")
        if not os.path.exists(os.path.join(p, "db", "CURRENT")):
            raise ValueError(f"no es un mundo Bedrock válido (falta db/CURRENT): {p}")
        return p

    def _read_name(self, root) -> str:
        txt = os.path.join(self.path, "levelname.txt")
        if os.path.isfile(txt):
            try:
                with open(txt, encoding="utf-8") as fh:
                    name = fh.read().strip()
                if name:
                    return name
            except OSError:
                pass
        tag = root.get("LevelName")
        name = str(tag.value).strip() if tag is not None else ""
        return name or os.path.basename(self.path.rstrip("/")) or "mundo"

    @staticmethod
    def _spawn_from_leveldat(root) -> Dict[str, float]:
        def num(key: str, default: float) -> float:
            tag = root.get(key)
            if tag is None:
                return default
            try:
                return float(tag.value)
            except (TypeError, ValueError):
                return default

        return {"x": num("SpawnX", 0), "y": num("SpawnY", 80), "z": num("SpawnZ", 0)}

    @staticmethod
    def _version_from_leveldat(root) -> Optional[str]:
        for key in ("StorageVersion", "LastOpenedWithVersion", "MinimumCompatibleClientVersion"):
            tag = root.get(key)
            if tag is None:
                continue
            try:
                value = tag_to_python(tag)
            except Exception:  # noqa: BLE001
                continue
            if isinstance(value, list) and value:
                return ".".join(str(v) for v in value[:4])
            if value not in (None, ""):
                return str(value)
        return None

    def _index_chunks(self) -> None:
        for key in self.db.keys():
            if len(key) == 10 and key[8] == 0x2F:  # Overworld
                cx, cz = struct.unpack("<ii", key[:8])
                self.chunks[0].add((cx, cz))
            elif len(key) == 14 and key[12] == 0x2F:  # Nether / End
                cx, cz, dim = struct.unpack("<iii", key[:12])
                if dim in self.chunks:
                    self.chunks[dim].add((cx, cz))

    def _surface_y(self, cx: int, cz: int, lx: int, lz: int) -> Optional[int]:
        """Y del bloque sólido más alto de una columna (None si no hay datos)."""
        for cy in range(19, -5, -1):
            raw = self.db.get(subchunk_key(cx, cz, cy, 0))
            if not raw:
                continue
            try:
                parsed = parse_subchunk(raw)
                storage = parsed["storages"][0]
                palette = []
                for entry in storage["palette"]:
                    data = tag_to_python(entry)
                    palette.append(str(data.get("name", "minecraft:air"))
                                   if isinstance(data, dict) else "minecraft:air")
                bits = int(storage["bits"])
                words = storage["words"]
                for ly in range(15, -1, -1):
                    # Bedrock: índice = x·256 + z·16 + y (Y es la componente rápida)
                    pos = lx * 256 + lz * 16 + ly
                    idx = _get_index(words, bits, pos) if bits else 0
                    name = palette[idx] if idx < len(palette) else "minecraft:air"
                    if name not in ("minecraft:air", "minecraft:water",
                                    "minecraft:flowing_water", "minecraft:cave_air"):
                        return cy * 16 + ly
            except Exception:  # noqa: BLE001
                continue
        return None

    def _resolve_spawn(self, spawn: Dict[str, float]) -> Dict[str, float]:
        x, y, z = spawn["x"], spawn["y"], spawn["z"]
        if -60 <= y <= 315:
            return spawn
        # Bedrock usa 32767 cuando el spawn no está fijado: buscar superficie.
        cx, cz = int(x // 16), int(z // 16)
        if (cx, cz) not in self.chunks[0]:
            coords = self.chunks[0]
            if not coords:
                return {"x": x, "y": 80.0, "z": z}
            cx, cz = min(coords, key=lambda c: (c[0] - cx) ** 2 + (c[1] - cz) ** 2)
            x = cx * 16 + 8.0
            z = cz * 16 + 8.0
        lx = int(x) & 15
        lz = int(z) & 15
        surface = self._surface_y(cx, cz, lx, lz)
        return {"x": x, "y": float((surface if surface is not None else 62) + 1), "z": z}

    # ---------------------------------------------------------------- api
    def status(self) -> Dict[str, Any]:
        dims = []
        for dim, coords in self.chunks.items():
            if not coords:
                continue
            xs = [c[0] for c in coords]
            zs = [c[1] for c in coords]
            dims.append({
                "id": dim,
                "name": DIM_NAMES.get(dim, f"Dim {dim}"),
                "chunks": len(coords),
                "bounds": {
                    "minX": min(xs) * 16, "maxX": (max(xs) + 1) * 16,
                    "minZ": min(zs) * 16, "maxZ": (max(zs) + 1) * 16,
                },
            })
        return {
            "mode": "world",
            "lod": bool(self.chunks[0]),
            "biomes": True,
            "reader": READER,
            "world": self.name,
            "path": self.path,
            "seed": self.seed,
            "version": self.version,
            "spawn": self.spawn,
            "dimensions": dims,
        }

    def has_chunk(self, cx: int, cz: int, dim: int = 0) -> bool:
        return (cx, cz) in self.chunks.get(dim, set())

    def chunk(self, cx: int, cz: int, dim: int = 0) -> Optional[Dict[str, Any]]:
        sections: List[Dict[str, Any]] = []
        decode_errors = []
        for cy in SUBCHUNK_Y_RANGE:
            raw = self.db.get(subchunk_key(cx, cz, cy, dim))
            if not raw:
                continue
            try:
                parsed = parse_subchunk(raw)
                if parsed.get("cy") is not None and parsed["cy"] != cy:
                    raise ValueError("subchunk Y does not match DB key")
                section = serialize_storages(cy, parsed.get("storages", []), tag_to_python)
                if section is not None:
                    sections.append(section)
            except Exception as e:
                decode_errors.append({"cy":cy,"error":str(e)[:200]})
        if not sections and not decode_errors:
            return None
        result = {"x": cx, "z": cz, "dim": dim, "sections": sections}
        if decode_errors:
            result["decode_errors"] = decode_errors
        from .biome_data import biome_wire
        biome = biome_wire(self.biomes(cx,cz,dim))
        if biome is not None:
            result["biomes"] = biome
        return result

    def biomes(self, cx: int, cz: int, dim: int = 0):
        from .biome_data import read_biomes
        key = (cx,cz,dim)
        with self._biome_lock:
            if self._closed:
                raise RuntimeError("world snapshot closed")
            if key not in self._biome_cache:
                self._biome_cache[key] = read_biomes(self.db,cx,cz,dim)
                while len(self._biome_cache)>64:
                    self._biome_cache.popitem(last=False)
            self._biome_cache.move_to_end(key)
            return self._biome_cache[key]

    def biome_at(self,x,y,z,dim=0):
        from .biome_data import sample_biome
        return sample_biome(self.biomes(x//16,z//16,dim),x%16,y,z%16)

    def lod_tile(self, tx: int, tz: int):
        from .world_lod import build_world_tile
        return build_world_tile(self, tx, tz)

    def entities(self, dim: Optional[int] = None) -> List[Dict[str, Any]]:
        """Actores reales guardados en la db (animales, mobs, ítems...)."""
        out: List[Dict[str, Any]] = []
        for key, value in self.db.iterate(b"actorprefix"):
            try:
                tags, _err = parse_nbt_sequence(value, strict_tail=False)
                if not tags:
                    continue
                data = tag_to_python(tags[0][1])
            except Exception:  # noqa: BLE001
                continue
            if not isinstance(data, dict):
                continue
            pos = data.get("Pos")
            ident = data.get("identifier") or data.get("id")
            if not ident or not isinstance(pos, list) or len(pos) != 3:
                continue
            try:
                x, y, z = (float(pos[0]), float(pos[1]), float(pos[2]))
            except (TypeError, ValueError):
                continue
            entity_dim = data.get("Dimension")
            if not isinstance(entity_dim, int):
                entity_dim = None
            if dim is not None and entity_dim is not None and entity_dim != dim:
                continue
            out.append({
                "id": str(ident),
                "x": x, "y": y, "z": z,
                "dim": entity_dim,
            })
        out.sort(key=lambda e: (e["id"], e["x"], e["z"]))
        return out

    def close(self) -> None:
        if self._closed:
            return
        with self._biome_lock:
            self._closed = True
            self._biome_cache.clear()
            try:
                self.db.close()
            except Exception:  # noqa: BLE001
                pass
        if self._temp_dir:
            shutil.rmtree(self._temp_dir, ignore_errors=True)
            self._temp_dir = None
