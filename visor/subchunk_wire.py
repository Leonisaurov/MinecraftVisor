"""Lossless block-storage transport for decoded Bedrock subchunks.

Keep the primary fields for older clients; expose every storage independently.
The caller supplies the NBT conversion function from its world reader.
"""
import base64
import struct


def serialize_storages(cy, storages, tag_to_python):
    layers = []
    any_block = False
    for storage in storages:
        palette = []
        for entry in storage["palette"]:
            data = tag_to_python(entry)
            if not isinstance(data, dict):
                raise ValueError("invalid block palette entry")
            name = str(data.get("name", "minecraft:air"))
            states = data.get("states") or {}
            if not isinstance(states, dict):
                raise ValueError("invalid block states")
            palette.append({"name": name, "states": states})
            any_block |= name not in ("minecraft:air", "minecraft:cave_air", "minecraft:void_air")
        bits = int(storage["bits"])
        words = storage["words"]
        encoded = base64.b64encode(struct.pack(f"<{len(words)}I", *words)).decode("ascii") if bits and words else ""
        layers.append({"bits": bits, "palette": palette, "words": encoded})
    if not layers or not any_block:
        return None
    # Keep the original wire shape for a single layer, preserving seed clients.
    section = {"cy": cy, **layers[0]}
    if len(layers) > 1:
        section["storages"] = layers
    return section
