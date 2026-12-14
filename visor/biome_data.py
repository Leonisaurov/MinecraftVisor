"""Bedrock biome records, read without guessing unknown biome IDs or heights."""
import struct
from .bedrock_reader import Cursor, _get_index, BITS

DIM_SECTIONS={0:(-4,24),1:(0,8),2:(0,16)}


def column_key(cx,cz,dim,tag):
    return (struct.pack("<ii",cx,cz) if dim==0 else struct.pack("<iii",cx,cz,dim))+bytes([tag])


def parse_data3d(raw,dim=0):
    bottom,expected=DIM_SECTIONS[dim]
    c=Cursor(raw)
    heights=list(struct.unpack("<256H",c.take(512)))
    sections=[];previous=None;inherited=[]
    while c.pos<len(c.data):
        if len(sections)>=32:
            raise ValueError("too many biome sections")
        header=c.num("B");bits=header>>1
        if bits==127:
            inherited.append(bottom+len(sections))
            sections.append(previous)
            continue
        if bits not in BITS:
            raise ValueError("unsupported biome bits "+str(bits))
        if bits==0:
            words=();palette=[c.num("I")]
        else:
            per=32//bits;n=(4096+per-1)//per
            words=struct.unpack("<"+str(n)+"I",c.take(n*4))
            count=c.num("I")
            if not 1<=count<=min(4096,1<<bits):
                raise ValueError("invalid biome palette size")
            palette=list(struct.unpack("<"+str(count)+"I",c.take(count*4)))
            if any(_get_index(words,bits,i)>=count for i in range(4096)):
                raise ValueError("biome palette index out of range")
        previous={"bits":bits,"words":words,"palette":palette}
        sections.append(previous)
    return {"format":"Data3D","heights_raw":heights,"bottom":bottom,
            "sections":sections,"inherited":inherited,"expected_sections":expected}


def parse_data2d(raw,legacy=False):
    if legacy:
        if len(raw)!=1536:raise ValueError("invalid legacy Data2D length")
        ids=list(raw[512::4])
        rgb=[list(raw[p+1:p+4]) for p in range(512,len(raw),4)]
        return {"format":"Data2DLegacy","heights_raw":list(struct.unpack_from("<256H",raw)),
                "ids":ids,"rgb_raw":rgb}
    if len(raw)==768:
        ids=list(raw[512:])
    elif len(raw)==1024:
        ids=list(struct.unpack_from("<256H",raw,512))
    else:raise ValueError("invalid Data2D length")
    return {"format":"Data2D","heights_raw":list(struct.unpack_from("<256H",raw)),"ids":ids}


def read_biomes(db,cx,cz,dim=0):
    for tag,fmt in ((43,"Data3D"),(45,"Data2D"),(46,"Data2DLegacy")):
        raw=db.get(column_key(cx,cz,dim,tag))
        if raw is None:continue
        try:
            return parse_data3d(raw,dim) if tag==43 else parse_data2d(raw,tag==46)
        except (ValueError,struct.error) as e:
            return {"format":fmt,"error":str(e)}
    return {"format":"missing"}


def sample_biome(data,x,y,z):
    fmt=data["format"]
    result={"format":fmt}
    if data.get("error"):
        return {**result,"status":"error","id":None,"error":data["error"]}
    if not (0<=x<16 and 0<=z<16):
        raise ValueError("local biome coordinate outside column")
    if fmt=="Data3D":
        i=y//16-data["bottom"]
        s=data["sections"][i] if 0<=i<len(data["sections"]) else None
        if s is not None:
            p=x*256+z*16+(y%16)
            return {**result,"status":"ok","id":s["palette"][_get_index(s["words"],s["bits"],p)]}
    elif fmt in ("Data2D","Data2DLegacy"):
        return {**result,"status":"ok","id":data["ids"][x*16+z]}
    return {**result,"status":"missing","id":None}


def biome_wire(data):
    """Compact biome palette transport; preserve unknown sections and 32-bit IDs."""
    import base64
    fmt=data["format"]
    if data.get("error") or fmt=="missing":return None
    if fmt=="Data3D":
        def encode(s):
            if s is None:return None
            words=struct.pack("<"+str(len(s["words"]))+"I",*s["words"])
            return {"bits":s["bits"],"palette":s["palette"],"words":base64.b64encode(words).decode("ascii")}
        # Reuse inherited sections by a reference to a previous section.
        sections=[];seen={}
        for s in data["sections"]:
            if s is not None and id(s) in seen:sections.append({"ref":seen[id(s)]})
            else:
                if s is not None:seen[id(s)]=len(sections)
                sections.append(encode(s))
        return {"format":fmt,"bottom":data["bottom"],"sections":sections}
    if fmt in ("Data2D","Data2DLegacy"):
        return {"format":fmt,"ids":data["ids"]}
    return None
