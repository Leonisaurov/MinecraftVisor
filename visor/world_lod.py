"""Read-only, sparse top-surface LOD for saved Bedrock Overworld chunks."""
import base64
import json
import struct
from .bedrock_reader import _get_index

AIR = {"minecraft:air","minecraft:cave_air","minecraft:void_air"}


def top_columns(chunk):
    """256 (height, material) entries or None; reject partially decoded chunks."""
    top = [None] * 256
    if not chunk or chunk.get("decode_errors"):
        return top
    remaining = set(range(256))
    for sec in sorted(chunk["sections"], key=lambda s:s["cy"], reverse=True):
        storages = []
        for s in sec.get("storages",[sec]):
            raw = base64.b64decode(s["words"], validate=True)
            words = struct.unpack("<"+str(len(raw)//4)+"I",raw)
            storages.append((words,s["bits"],s["palette"]))
        for col in tuple(remaining):
            for y in range(15,-1,-1):
                for words,bits,palette in storages:
                    material = palette[_get_index(words,bits,col*16+y)]
                    if material["name"] not in AIR:
                        top[col] = (sec["cy"]*16+y+1,material)
                        remaining.remove(col)
                        break
                if top[col] is not None:
                    break
        if not remaining:
            break
    return top


def greedy_rectangles(cells):
    """Cells are x-major; merge equal height AND material without filling gaps."""
    used = set()
    rects = []
    for x in range(16):
        for z in range(16):
            i = x*16+z
            value = cells[i]
            if value is None or i in used:
                continue
            w = d = 1
            while z+d<16 and x*16+z+d not in used and cells[x*16+z+d]==value:
                d += 1
            while x+w<16 and all((x+w)*16+z+j not in used and cells[(x+w)*16+z+j]==value for j in range(d)):
                w += 1
            used.update((x+a)*16+z+b for a in range(w) for b in range(d))
            rects.append([x,z,w,d,*value])
    return rects


def build_world_tile(source,tx,tz):
    patches=[];palette=[];lookup={}
    coverage={"indexed":0,"decoded":0,"unreadable":0,"columns":0,"quads":0}
    for i in range(16):
        cx,cz=tx*4+(i>>2),tz*4+(i&3)
        if not source.has_chunk(cx,cz,0):
            patches.append([]);continue
        coverage["indexed"]+=1
        chunk=source.chunk(cx,cz,0)
        if chunk and chunk.get("decode_errors"):
            coverage["unreadable"]+=1;patches.append([]);continue
        coverage["decoded"]+=1
        cells=[]
        for value in top_columns(chunk):
            if value is None:
                cells.append(None);continue
            height,material=value
            key=json.dumps(material,sort_keys=True,separators=(",",":"))
            if key not in lookup:
                lookup[key]=len(palette);palette.append(material)
            cells.append((height,lookup[key]))
            coverage["columns"]+=1
        rects=greedy_rectangles(cells)
        coverage["quads"]+=len(rects);patches.append(rects)
    return {"kind":"world-surface","tx":tx,"tz":tz,"size":64,"approximate":True,
            "patches":patches,"palette":palette,"coverage":coverage}
