#!/usr/bin/env python3
"""Extrae las formas de bloque (cajas AABB) del Minecraft Bedrock instalado.

El juego guarda las formas de colisión/selección en
``assets/assets/behavior_packs/vanilla/__brarchive/shapes.brarchive`` dentro
del APK. Este script no copia ningún asset del juego: solo extrae los números
de cada caja y genera el JSON que consume el visor.

Para obtener el archivo hace falta root (el APK está en /data/app)::

    su -c "unzip -p <split_install_pack.apk> \
        assets/assets/behavior_packs/vanilla/__brarchive/shapes.brarchive" \
        > shapes.brarchive

Uso:
    python3 tools/extract_block_shapes.py --shapes shapes.brarchive \
        --out web/assets/block-shapes.json
"""
from __future__ import annotations

import argparse
import json
import struct
import sys

MAGIC = bytes.fromhex("7d2725b1a0527026")
BLOB_MAGIC = 0x42434D7F  # "\x7fMCB" en little-endian
ENTRY_SIZE = 0x100
SHAPE_KIND = "minecraft:voxel_shape"


def parse_brarchive(data: bytes):
    """Devuelve (versión, [(nombre de archivo, blob), ...])."""
    if data[:8] != MAGIC:
        raise ValueError("no es un .brarchive de Bedrock")
    count, version = struct.unpack_from("<II", data, 8)
    entries = []
    for i in range(count):
        base = 16 + i * ENTRY_SIZE
        name_len = data[base]
        name = data[base + 1:base + 1 + name_len].decode("utf-8")
        size = struct.unpack_from("<H", data, base + 252)[0]
        entries.append((name, size))
    offset = 16 + count * ENTRY_SIZE
    blobs = []
    for name, size in entries:
        blobs.append((name, data[offset:offset + size]))
        offset += size
    if offset != len(data):
        raise ValueError(f"tamaño incoherente: {offset} != {len(data)}")
    return version, blobs


def parse_shape_blob(blob: bytes):
    """Una forma es: cabecera, nombre del tipo, nombre de la forma y cajas."""
    if len(blob) < 12 or struct.unpack_from("<I", blob, 0)[0] != BLOB_MAGIC:
        return None
    j = 4
    struct.unpack_from("<HH", blob, j)
    j += 4
    struct.unpack_from("<I", blob, j)
    j += 4
    n = blob[j]
    j += 1
    kind = blob[j:j + n].decode("utf-8")
    j += n
    n = blob[j]
    j += 1
    name = blob[j:j + n].decode("utf-8")
    j += n
    count = blob[j]
    j += 1
    boxes = []
    for _ in range(count):
        # coordenadas en 1/16 de bloque: [x0, y0, z0, x1, y1, z1]
        boxes.append([round(v, 6) for v in struct.unpack_from("<6f", blob, j)])
        j += 24
    if j != len(blob):
        raise ValueError(f"sobran {len(blob) - j} bytes en {name}")
    return kind, name, boxes


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--shapes", required=True, help="shapes.brarchive extraído del APK")
    ap.add_argument("--out", default="web/assets/block-shapes.json")
    args = ap.parse_args()

    with open(args.shapes, "rb") as fh:
        data = fh.read()
    version, blobs = parse_brarchive(data)
    shapes = {}
    for _fname, blob in blobs:
        parsed = parse_shape_blob(blob)
        if not parsed:
            continue
        kind, name, boxes = parsed
        if kind != SHAPE_KIND:
            continue
        shapes[name] = boxes
    out = {
        "format": 1,
        "source": "Minecraft Bedrock shapes.brarchive",
        "units": "1/16 block",
        "archive_version": version,
        "shapes": shapes,
    }
    with open(args.out, "w", encoding="utf-8") as fh:
        json.dump(out, fh, separators=(",", ":"))
    total_boxes = sum(len(b) for b in shapes.values())
    print(f"formas {len(shapes)} · cajas {total_boxes} · {args.out}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
