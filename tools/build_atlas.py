#!/usr/bin/env python3
"""Construye el atlas de texturas del visor desde el resource pack vanilla.

Uso:
    python3 tools/build_atlas.py --textures /ruta/resource_pack/textures/blocks \
        --json-dir /ruta/resource_pack --out web/assets

Requiere ImageMagick (`magick`). Genera:
- web/assets/atlas.png        atlas RGBA con tiles de 16x16
- web/assets/atlas-map.json   {"textures/blocks/<nombre>": índice}
- web/assets/blocks.json      copia saneada del blocks.json vanilla
- web/assets/terrain_texture.json

Las texturas animadas (varias capas verticales) usan el primer frame.
"""
from __future__ import annotations

import argparse
import json
import os
import re
import struct
import subprocess
import sys
import zlib
from concurrent.futures import ThreadPoolExecutor

TILE = 16
# Margen que replica el borde de cada tile: evita que el filtrado (mipmaps)
# mezcle tiles vecinos y arregla el muestreo en u=1/v=1.
PAD = 2


def read_rgba(path: str) -> bytes:
    """Primer tile 16x16 de una textura, como RGBA de 8 bits."""
    out = subprocess.run(
        ["magick", path, "-crop", f"{TILE}x{TILE}+0+0", "+repage",
         "-resize", f"{TILE}x{TILE}!", "-depth", "8", "rgba:-"],
        capture_output=True, check=True,
    ).stdout
    if len(out) != TILE * TILE * 4:
        raise ValueError(f"tamaño inesperado de {path}: {len(out)}")
    return out


def write_png(path: str, width: int, height: int, rgba: bytes) -> None:
    stride = width * 4
    raw = b"".join(b"\x00" + rgba[y * stride:(y + 1) * stride]
                  for y in range(height))

    def chunk(kind: bytes, data: bytes) -> bytes:
        return (struct.pack(">I", len(data)) + kind + data +
                struct.pack(">I", zlib.crc32(kind + data) & 0xFFFFFFFF))

    png = (b"\x89PNG\r\n\x1a\n" +
           chunk(b"IHDR", struct.pack(">IIBBBBB", width, height, 8, 6, 0, 0, 0)) +
           chunk(b"IDAT", zlib.compress(raw, 9)) +
           chunk(b"IEND", b""))
    with open(path, "wb") as fh:
        fh.write(png)


def sanitize_json(path: str):
    text = open(path, encoding="utf-8-sig").read()
    text = re.sub(r"//.*?$", "", text, flags=re.M)
    text = re.sub(r"/\*.*?\*/", "", text, flags=re.S)
    text = re.sub(r",\s*([}\]])", r"\1", text)
    return json.loads(text)


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--textures", required=True,
                    help="directorio textures/blocks del resource pack")
    ap.add_argument("--json-dir", required=True,
                    help="raíz del resource pack (contiene blocks.json)")
    ap.add_argument("--out", default="web/assets")
    ap.add_argument("--cols", type=int, default=64)
    args = ap.parse_args()

    # El resource pack vanilla mezcla .png y .tga y organiza texturas en
    # subcarpetas (deepslate/, candles/...): se recorren recursivamente y .png
    # tiene prioridad cuando existe el mismo nombre. Los sufijos _mers/_normal
    # no son texturas de color y se descartan.
    priority = {".png": 0, ".tga": 1}
    chosen = {}
    for root, _dirs, names in os.walk(args.textures):
        for name in names:
            stem, ext = os.path.splitext(name)
            if ext.lower() not in priority:
                continue
            if stem.endswith(("_mers", "_normal")):
                continue
            rel = os.path.relpath(os.path.join(root, stem), args.textures)
            rel = rel.replace(os.sep, "/")
            if rel not in chosen or priority[ext.lower()] < priority[chosen[rel]]:
                chosen[rel] = ext.lower()
    files = sorted(chosen)
    file_for = {stem: stem + chosen[stem] for stem in files}
    if not files:
        print("no hay texturas .png", file=sys.stderr)
        return 1
    pitch = TILE + PAD * 2
    rows = -(-len(files) // args.cols)
    width, height = args.cols * pitch, rows * pitch
    atlas = bytearray(width * height * 4)

    def load(item):
        idx, stem = item
        return idx, read_rgba(os.path.join(args.textures, file_for[stem]))

    textures = {}
    with ThreadPoolExecutor(max_workers=8) as pool:
        for idx, rgba in pool.map(load, enumerate(files)):
            textures[files[idx]] = rgba

    # Capas overlay que no cubren la cara completa: se componen sobre su base
    # para que el bloque se vea opaco (p. ej. el lado del césped sobre tierra).
    def composite(name, base_name, tint):
        overlay, base = textures.get(name), textures.get(base_name)
        if overlay is None or base is None:
            return
        out = bytearray(base)
        for i in range(0, len(overlay), 4):
            a = overlay[i + 3] / 255.0
            if a <= 0:
                continue
            for c in range(3):
                out[i + c] = min(255, round(
                    base[i + c] * (1 - a) + overlay[i + c] * tint[c] * a))
            out[i + 3] = 255
        textures[name] = bytes(out)

    composite('grass_side', 'dirt', (0.569, 0.741, 0.349))

    mapping = {}
    alpha = {}
    gray = {}
    for idx, stem in enumerate(files):
        rgba = textures[stem]
        tx = (idx % args.cols) * pitch + PAD
        ty = (idx // args.cols) * pitch + PAD
        # tile central + borde replicado en el margen
        for y in range(-PAD, TILE + PAD):
            sy = min(TILE - 1, max(0, y))
            src = sy * TILE * 4
            dst = ((ty + y) * width + tx - PAD) * 4
            row = rgba[src:src + TILE * 4]
            edge_l = row[0:4] * PAD
            edge_r = row[-4:] * PAD
            atlas[dst:dst + pitch * 4] = edge_l + row + edge_r
        mapping[stem] = idx
        opaque = [i for i in range(3, len(rgba), 4) if rgba[i] > 127]
        alpha[stem] = round(len(opaque) / (TILE * TILE), 3)
        # ¿la textura ya viene coloreada? (entonces no hay que tintarla)
        sats = []
        for i in opaque:
            r, g, b = rgba[i - 3], rgba[i - 2], rgba[i - 1]
            mx = max(r, g, b)
            if mx:
                sats.append((mx - min(r, g, b)) / mx)
        gray[stem] = not sats or (sum(sats) / len(sats)) < 0.15

    os.makedirs(args.out, exist_ok=True)
    write_png(os.path.join(args.out, "atlas.png"), width, height, bytes(atlas))
    with open(os.path.join(args.out, "atlas-map.json"), "w") as fh:
        json.dump({"tile": TILE, "pad": PAD, "pitch": pitch, "cols": args.cols,
                   "width": width, "height": height, "map": mapping,
                   "alpha": alpha, "gray": gray},
                  fh, separators=(",", ":"))
    for name in ("blocks.json", "textures/terrain_texture.json"):
        src = os.path.join(args.json_dir, name)
        data = sanitize_json(src)
        out_name = os.path.basename(name)
        with open(os.path.join(args.out, out_name), "w") as fh:
            json.dump(data, fh, separators=(",", ":"))
    print(f"atlas {width}x{height} · {len(files)} texturas · {args.out}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
