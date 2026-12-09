#!/usr/bin/env python3
"""Extrae las geometrías de bloque JSON del Minecraft Bedrock instalado.

El juego publica muy pocas geometrías como dato: casi todos sus modelos están
compilados en ``libminecraftpe.so``. Las que sí vienen en JSON están en
``assets/assets/resource_packs/*/__brarchive/models/blocks.brarchive`` dentro
del APK. Este script no copia ningún asset del juego: solo conserva los datos
numéricos de las cajas (origen, tamaño, UV) que consume el visor.

Para obtener los archivos hace falta root (el APK está en /data/app)::

    su -c "unzip -p <split_install_pack.apk> \\
        assets/assets/resource_packs/vanilla/__brarchive/models/blocks.brarchive" \\
        > models_blocks.brarchive

Uso:
    python3 tools/extract_block_geometry.py \\
        --models models_blocks.brarchive --out web/assets/block-geometry.json
"""
from __future__ import annotations

import argparse
import json
import sys

from extract_block_shapes import parse_brarchive


def geometry_of(blob: bytes):
    """Devuelve (identificador, geometría) de un blob JSON o None."""
    try:
        doc = json.loads(blob)
    except (ValueError, UnicodeDecodeError):
        return None
    entries = doc.get("minecraft:geometry")
    if not entries:
        return None
    geo = entries[0]
    ident = (geo.get("description") or {}).get("identifier")
    if not ident:
        return None
    # las transformaciones de item no las usa el visor
    geo.pop("item_display_transforms", None)
    return ident, geo


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--models", action="append", required=True,
                    help="models/blocks.brarchive (se puede repetir)")
    ap.add_argument("--out", default="web/assets/block-geometry.json")
    args = ap.parse_args()

    geometries = {}
    archive_version = None
    for path in args.models:
        with open(path, "rb") as fh:
            data = fh.read()
        version, blobs = parse_brarchive(data)
        archive_version = version
        for _fname, blob in blobs:
            parsed = geometry_of(blob)
            if parsed:
                geometries[parsed[0]] = parsed[1]

    out = {
        "format": 1,
        "source": "Minecraft Bedrock models/blocks.brarchive",
        "units": "1/16 block",
        "archive_version": archive_version,
        "geometries": geometries,
    }
    with open(args.out, "w", encoding="utf-8") as fh:
        json.dump(out, fh, separators=(",", ":"))
    print(f"geometrías {len(geometries)} · {args.out}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
