"""Read-only, sparse surface LOD for saved Bedrock Overworld chunks.

Top faces merge exact voxel heights and materials. A bounded vertical band
uses only actual non-air voxels, never a filled height-field extrusion.
"""
import base64
import json
import struct
from .bedrock_reader import _get_index

AIR = {"minecraft:air","minecraft:cave_air","minecraft:void_air"}
SIDE_DEPTH = 8
MAX_SIDE_QUADS = 768  # 256 top + 768 side quads/chunk, 16384/tile


def chunk_layers(chunk):
    layers={}
    if not chunk or chunk.get("decode_errors"):
        return layers
    for sec in chunk["sections"]:
        storages=[]
        for s in sec.get("storages",[sec]):
            raw=base64.b64decode(s["words"],validate=True)
            words=struct.unpack("<"+str(len(raw)//4)+"I",raw)
            storages.append((words,s["bits"],s["palette"]))
        layers[sec["cy"]]=storages
    return layers


def material_at(layers,col,y):
    for words,bits,palette in layers.get(y//16,()):
        material=palette[_get_index(words,bits,col*16+y%16)]
        if material["name"] not in AIR:
            return material
    return None


def tops_from_layers(layers):
    top=[None]*256
    remaining=set(range(256))
    for cy in sorted(layers,reverse=True):
        for col in tuple(remaining):
            for y in range(cy*16+15,cy*16-1,-1):
                material=material_at(layers,col,y)
                if material is not None:
                    top[col]=(y+1,material)
                    remaining.remove(col)
                    break
        if not remaining:break
    return top


def top_columns(chunk):
    """256 (height, material) entries or None; reject partially decoded chunks."""
    return tops_from_layers(chunk_layers(chunk))


def greedy_rectangles(cells):
    """Cells are x-major; merge equal height AND material without filling gaps."""
    used=set()
    rects=[]
    for x in range(16):
        for z in range(16):
            i=x*16+z
            value=cells[i]
            if value is None or i in used:continue
            w=d=1
            while z+d<16 and x*16+z+d not in used and cells[x*16+z+d]==value:d+=1
            while x+w<16 and all((x+w)*16+z+j not in used and cells[(x+w)*16+z+j]==value for j in range(d)):w+=1
            used.update((x+a)*16+z+b for a in range(w) for b in range(d))
            rects.append([x,z,w,d,*value])
    return rects


def merge_side_spans(sides):
    # Equal orientation, plane, height interval and exact material/state.
    groups={}
    for x,z,face,lo,hi,material in sides:
        plane,tangent=(x,z) if face<2 else (z,x)
        key=(face,plane,lo,hi,json.dumps(material,sort_keys=True,separators=(",",":")))
        if key not in groups:groups[key]=[material,[]]
        groups[key][1].append(tangent)
    merged=[]
    for (face,plane,lo,hi,_),(material,positions) in groups.items():
        start=prev=None
        for p in sorted(set(positions)):
            if start is not None and p!=prev+1:
                x,z=(plane,start) if face<2 else (start,plane)
                merged.append([x,z,face,lo,hi,prev-start+1,material])
                start=None
            if start is None:start=p
            prev=p
        if start is not None:
            x,z=(plane,start) if face<2 else (start,plane)
            merged.append([x,z,face,lo,hi,prev-start+1,material])
    return merged


def side_rectangles(cx,cz,layers,tops,get_view):
    # Faces: -X,+X,-Z,+Z. Neighbor is sampled using its actual column.
    # Unknown/missing neighbor is treated as a cut boundary for display only.
    # Unreadable neighbor is omitted rather than asserting visibility.
    sides=[]
    for col,value in enumerate(tops):
        if value is None:continue
        x,z=divmod(col,16)
        top=value[0]
        for face,(dx,dz) in enumerate(((-1,0),(1,0),(0,-1),(0,1))):
            wx,wz=x+dx,z+dz
            nx,nz=cx+wx//16,cz+wz//16
            if (nx,nz)==(cx,cz):
                ntop=tops[(wx%16)*16+wz%16]
            else:
                status,_,other=get_view(nx,nz)
                if status=="unreadable":continue
                ntop=other[(wx%16)*16+wz%16]
            lower=max(-64,top-SIDE_DEPTH,ntop[0] if ntop else -64)
            if lower>=top:continue
            # Merge vertically only contiguous actual blocks of equal state.
            y=lower
            while y<top:
                m=material_at(layers,col,y)
                if m is None:y+=1;continue
                end=y+1
                while end<top and material_at(layers,col,end)==m:end+=1
                sides.append([x,z,face,y,end,m]);y=end
    # High-value upper edges first if a pathological chunk exceeds the cap.
    raw_count=len(sides)
    sides=merge_side_spans(sides)
    omitted=max(0,len(sides)-MAX_SIDE_QUADS)
    if omitted:sides=sorted(sides,key=lambda p:(-p[4],p[0],p[1],p[2],p[3]))[:MAX_SIDE_QUADS]
    return sides,omitted,raw_count


def build_world_tile(source,tx,tz):
    patches=[];sides=[];palette=[];lookup={};views={}
    coverage={"indexed":0,"decoded":0,"unreadable":0,"columns":0,"quads":0,"sideQuads":0,"sideOmitted":0,"sideRaw":0}
    def get_view(cx,cz):
        key=(cx,cz)
        if key not in views:
            if not source.has_chunk(cx,cz,0):
                views[key]=("missing",{},[None]*256)
            else:
                chunk=source.chunk(cx,cz,0)
                if chunk and chunk.get("decode_errors"):
                    views[key]=("unreadable",{},[None]*256)
                else:
                    layers=chunk_layers(chunk)
                    views[key]=("decoded",layers,tops_from_layers(layers))
        return views[key]
    def mat_id(material):
        key=json.dumps(material,sort_keys=True,separators=(",",":"))
        if key not in lookup:
            lookup[key]=len(palette);palette.append(material)
        return lookup[key]
    for i in range(16):
        cx,cz=tx*4+(i>>2),tz*4+(i&3)
        status,layers,tops=get_view(cx,cz)
        if status!="missing":coverage["indexed"]+=1
        if status=="unreadable":coverage["unreadable"]+=1
        if status!="decoded":
            patches.append([]);sides.append([]);continue
        coverage["decoded"]+=1
        cells=[]
        for value in tops:
            if value is None:cells.append(None);continue
            height,material=value
            cells.append((height,mat_id(material)));coverage["columns"]+=1
        rects=greedy_rectangles(cells)
        wall,omitted,raw_count=side_rectangles(cx,cz,layers,tops,get_view)
        wall=[[*p[:6],mat_id(p[6])] for p in wall]
        coverage["sideRaw"]+=raw_count
        coverage["quads"]+=len(rects);coverage["sideQuads"]+=len(wall);coverage["sideOmitted"]+=omitted
        patches.append(rects);sides.append(wall)
    return {"kind":"world-surface","tx":tx,"tz":tz,"size":64,"approximate":True,
            "patches":patches,"sides":sides,"palette":palette,"coverage":coverage}
