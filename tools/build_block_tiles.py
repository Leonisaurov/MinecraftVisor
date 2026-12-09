#!/usr/bin/env python3
"""Resuelve blocks.json → terrain_texture.json → atlas y genera block-tiles.json.

Uso:
    python3 tools/build_block_tiles.py --assets web/assets

El cliente solo necesita block-tiles.json (metadatos del atlas + un tile por
cara de cada bloque), no blocks.json ni atlas-map.json completos.
"""
from __future__ import annotations

import argparse
import json
import os
import re
import sys

WOODS = ['oak', 'spruce', 'birch', 'jungle', 'acacia', 'dark_oak', 'mangrove',
         'cherry', 'bamboo', 'crimson', 'warped', 'pale_oak']
COLORS = ['white', 'orange', 'magenta', 'light_blue', 'yellow', 'lime', 'pink',
          'gray', 'light_gray', 'cyan', 'purple', 'blue', 'brown', 'green',
          'red', 'black']


def load_json(path):
    with open(path, encoding='utf-8-sig') as fh:
        return json.load(fh)


def paths_of(entry):
    """Todas las rutas de textura de una entrada (str, lista o dict)."""
    out = []
    if isinstance(entry, str):
        out.append(entry)
    elif isinstance(entry, list):
        for item in entry:
            out.extend(paths_of(item))
    elif isinstance(entry, dict):
        if entry.get('path'):
            out.append(entry['path'])
    return out


def clean_path(path):
    path = path.replace('\\', '/')
    if path.startswith('textures/blocks/'):
        path = path[len('textures/blocks/'):]
    return re.sub(r'\.(png|tga)$', '', path, flags=re.I)


def split_color(key):
    for color in COLORS:
        if key.startswith(color + '_'):
            return color, key[len(color) + 1:]
        if key.endswith('_' + color):
            return color, key[:-len(color) - 1]
    return None, key


def variants(name):
    """Nombres alternativos para texturas lógicas con nomenclatura distinta."""
    special = {
        'rail_normal': ['rail_normal_turned'],
        'sandstone_slab_side': ['sandstone_top'],
        'sandstone_wall': ['sandstone_top'],
        'red_sandstone_slab_side': ['red_sandstone_top'],
        'red_sandstone_wall': ['red_sandstone_top'],
    }
    out = special.get(name, []) + [name]
    if name.startswith('flattened_'):
        out.append(name[len('flattened_'):])
    for wood in WOODS:
        if name.startswith(wood + '_'):
            out.append(name[len(wood) + 1:] + '_' + wood)
        if name.endswith('_' + wood):
            out.append(wood + '_' + name[:-len(wood) - 1])
    color, rest = split_color(name)
    if color:
        table = {
            'wool': ['wool_colored_' + color],
            'concrete': ['concrete_' + color],
            'concrete_powder': ['concrete_powder_' + color, 'concretePowder_' + color],
            'terracotta': ['hardened_clay_stained_' + color],
            'stained_glass': ['glass_' + color],
            'carpet': ['carpet_' + color, 'wool_colored_' + color],
            'shulker_box': ['shulker_top_' + color],
            'glazed_terracotta': ['glazed_terracotta_' + color,
                                  color + '_glazed_terracotta'],
        }
        out.extend(table.get(rest, []))
    for suffix in ('_top', '_side', '_bottom', '_up', '_down', '_front', '_still',
                   '_flow', '_0', '_a', '_b'):
        if name.endswith(suffix):
            out.append(name[:-len(suffix)])
        else:
            out.append(name + suffix)
    if name.endswith('_grey'):
        out.append(name[:-5])
    if name.endswith('s'):
        out.append(name[:-1])
    return out


# Texturas que dependen del estado del bloque: estado -> valor -> nombre de
# textura lógica. Se resuelven contra el atlas al generar block-tiles.json.
VARIANT_RULES = {
    'sweet_berry_bush': {
        'growth': {'0': 'sweet_berry_bush_stage0', '1': 'sweet_berry_bush_stage1',
                   '2': 'sweet_berry_bush_stage2', '3': 'sweet_berry_bush_stage3'},
    },
    'redstone_lamp': {
        'lit': {'0': 'redstone_lamp_off', '1': 'redstone_lamp_on'},
        'powered': {'0': 'redstone_lamp_off', '1': 'redstone_lamp_on'},
        'redstone_lamp': {'0': 'redstone_lamp_off', '1': 'redstone_lamp_on'},
    },
    'golden_rail': {
        'rail_data_bit': {'0': 'rail_golden', '1': 'rail_golden_powered'},
    },
    'detector_rail': {
        'rail_data_bit': {'0': 'rail_detector', '1': 'rail_detector_powered'},
    },
    'activator_rail': {
        'rail_data_bit': {'0': 'rail_activator', '1': 'rail_activator_powered'},
    },
}


class Resolver:
    def __init__(self, atlas, terrain):
        self.atlas = atlas
        self.alpha = atlas.get('alpha', {})
        self.map = atlas['map']
        self.terrain = terrain

    def path_tile(self, path):
        key = clean_path(path)
        return self.map.get(key)

    def name_tile(self, name):
        if not name:
            return None
        entry = self.terrain.get(name)
        if entry:
            payload = entry.get('textures') if isinstance(entry, dict) else entry
            for path in paths_of(payload):
                tile = self.path_tile(path)
                if tile is not None:
                    return tile
        for candidate in variants(name):
            tile = self.path_tile('textures/blocks/' + candidate)
            if tile is not None:
                return tile
            entry = self.terrain.get(candidate)
            if entry:
                payload = entry.get('textures') if isinstance(entry, dict) else entry
                for path in paths_of(payload):
                    tile = self.path_tile(path)
                    if tile is not None:
                        return tile
        return None


def face_name(defn, face):
    textures = defn.get('textures') if isinstance(defn, dict) else defn
    if isinstance(textures, str):
        return textures
    if isinstance(textures, list):
        for item in textures:
            if isinstance(item, str):
                return item
            if isinstance(item, dict) and item.get('path'):
                return item['path']
        return None
    if isinstance(textures, dict):
        if face == 'top':
            return textures.get('up') or textures.get('side') or textures.get('down')
        if face == 'bottom':
            return textures.get('down') or textures.get('side') or textures.get('up')
        return textures.get('side') or textures.get('up') or textures.get('down')
    return None


def alpha_for(resolver, tile):
    if tile is None:
        return 1.0
    for name, idx in resolver.map.items():
        if idx == tile:
            return resolver.alpha.get(name, 1.0)
    return 1.0


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument('--assets', default='web/assets')
    args = ap.parse_args()

    atlas = load_json(os.path.join(args.assets, 'atlas-map.json'))
    blocks = load_json(os.path.join(args.assets, 'blocks.json'))
    terrain = load_json(os.path.join(args.assets, 'terrain_texture.json'))
    terrain_data = terrain.get('texture_data') or {}
    resolver = Resolver(atlas, terrain_data)
    gray = atlas.get('gray') or {}
    tile_gray = {}
    for name, idx in resolver.map.items():
        tile_gray[idx] = gray.get(name, True)

    out = {}
    missing = []
    for key, defn in sorted(blocks.items()):
        tiles = []
        for face in ('top', 'side', 'bottom'):
            name = face_name(defn, face)
            tile = resolver.name_tile(name)
            if tile is None and name:
                missing.append((key, face, name))
            tiles.append(-1 if tile is None else tile)
        # Bloques sin "textures" en blocks.json: se busca la textura por el
        # nombre del bloque en terrain_texture.json (straw_bed, shelf_mushroom…).
        if tiles[1] < 0 and face_name(defn, 'side') is None:
            tile = resolver.name_tile(key)
            if tile is None:
                for tname in sorted(resolver.terrain):
                    if tname.startswith(key + '_') and not tname.endswith('_particle'):
                        tile = resolver.name_tile(tname)
                        if tile is not None:
                            break
            if tile is not None:
                tiles = [tile, tile, tile]
        # la cara lateral manda para decidir si es un bloque cruzado
        if tiles[1] < 0:
            tiles[1] = tiles[0] if tiles[0] >= 0 else tiles[2]
        if tiles[0] < 0:
            tiles[0] = tiles[1]
        if tiles[2] < 0:
            tiles[2] = tiles[1]
        # máscara de caras cuya textura es gris (se pueden tintar sin ensuciar)
        tint_mask = 0
        for face, tile in enumerate(tiles):
            if tile < 0 or tile_gray.get(tile, True):
                tint_mask |= 1 << face
        out[key] = tiles + [alpha_for(resolver, tiles[1]), tint_mask]

    variants_out = {}
    for block_name, rules in VARIANT_RULES.items():
        block_rules = {}
        for state_name, values in rules.items():
            resolved_values = {}
            for value, texture in values.items():
                tile = resolver.name_tile(texture)
                if tile is not None:
                    resolved_values[value] = tile
            if resolved_values:
                block_rules[state_name] = resolved_values
        if block_rules:
            variants_out[block_name] = block_rules

    resolved = sum(1 for v in out.values() if v[1] >= 0)
    path = os.path.join(args.assets, 'block-tiles.json')
    with open(path, 'w') as fh:
        json.dump({'tile': atlas['tile'], 'pad': atlas.get('pad', 0),
                   'pitch': atlas.get('pitch', atlas['tile']),
                   'cols': atlas['cols'],
                   'width': atlas['width'], 'height': atlas['height'],
                   'blocks': out, 'variants': variants_out}, fh, separators=(',', ':'))
    print(f'bloques {len(out)} · con textura {resolved} · sin {len(out) - resolved}'
          f' · variantes por estado {sum(len(v) for v in variants_out.values())}')
    for item in missing[:30]:
        print('  falta', item)
    return 0


if __name__ == '__main__':
    sys.exit(main())
