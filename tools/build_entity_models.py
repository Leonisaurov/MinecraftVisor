"""Import explicitly selected default entity geometry/texture from a local pack."""
import argparse,base64,io,json
from pathlib import Path
from PIL import Image
try:
    from .build_biome_colors import read_json
except ImportError:
    from build_biome_colors import read_json

def build(pack,requested):
    pack=Path(pack).resolve()
    wanted=set(requested)
    if not wanted or len(wanted)>64:raise ValueError("select 1..64 entities")
    entities={};geometries={}
    for p in sorted((pack/"entity").rglob("*.json")):
        d=read_json(p).get("minecraft:client_entity",{}).get("description",{})
        if d.get("identifier") in wanted:
            if d["identifier"] in entities:raise ValueError("duplicate entity definition")
            entities[d["identifier"]]=d
    needed={d.get("geometry",{}).get("default") for d in entities.values()}
    for p in sorted((pack/"models").rglob("*.json")):
        for g in read_json(p).get("minecraft:geometry",[]):
            name=g.get("description",{}).get("identifier")
            if name in needed:
                if name in geometries:raise ValueError("duplicate default geometry "+name)
                geometries[name]=g
    models=[];skipped=[]
    for name in sorted(wanted):
        try:
            d=entities[name];g=geometries[d["geometry"]["default"]]
            path=d["textures"]["default"]
            if not isinstance(path,str) or not path.startswith("textures/"):raise ValueError("invalid texture reference")
            base=(pack/path).resolve()
            if not base.is_relative_to(pack):raise ValueError("texture outside pack")
            p=next((q for q in (base.with_suffix(".png"),base.with_suffix(".tga")) if q.is_file()),None)
            if p is None:raise ValueError("texture missing")
            with Image.open(p) as image:
                if not 1<=image.width<=2048 or not 1<=image.height<=2048:raise ValueError("texture dimensions")
                if image.width*g["description"]["texture_height"]!=image.height*g["description"]["texture_width"]:
                    raise ValueError("texture aspect does not match geometry")
                b=io.BytesIO();image.convert("RGBA").save(b,format="PNG")
            if len(b.getvalue())>2*1024*1024:raise ValueError("texture too large")
            models.append({"id":name,"geometry":g,"texture":"data:image/png;base64,"+base64.b64encode(b.getvalue()).decode("ascii")})
        except (KeyError,ValueError,TypeError,OSError) as e:skipped.append({"id":name,"reason":str(e)})
    return {"version":1,"models":models},skipped

def main():
    p=argparse.ArgumentParser();p.add_argument("--pack",type=Path,required=True)
    p.add_argument("--entity",action="append",required=True);p.add_argument("--out",type=Path,default=Path("web/assets/entity-models.json"))
    a=p.parse_args();data,skipped=build(a.pack,a.entity)
    if not data["models"]:raise SystemExit(json.dumps({"models":0,"skipped":skipped}))
    a.out.parent.mkdir(parents=True,exist_ok=True);a.out.write_text(json.dumps(data,separators=(",",":"))+"\n")
    print(json.dumps({"models":[{"id":m["id"],"geometry":m["geometry"]["description"]["identifier"]} for m in data["models"]],"skipped":skipped},indent=2))
if __name__=="__main__":main()
