"""Import explicitly selected default entity geometry/texture from a local pack."""
import argparse,base64,io,json
from pathlib import Path
from PIL import Image
try:
    from .build_biome_colors import read_json
except ImportError:
    from build_biome_colors import read_json

def build(pack,requested,client_paths=None,geometry_paths=None,two_sided=None,animations=None,layers=None,controllers=None,controller_clips=None):
    pack=Path(pack).resolve()
    wanted=set(requested)
    if not wanted or len(wanted)>64:raise ValueError("select 1..64 entities")
    entities={};geometries={}
    client_paths=client_paths or {};geometry_paths=geometry_paths or {};two_sided=two_sided or {};animations=animations or {};layers=layers or {};controllers=controllers or {};controller_clips=controller_clips or {}
    def selected(mapping,name,path):
        return name not in mapping or (pack/mapping[name]).resolve()==path.resolve()
    for p in sorted((pack/"entity").rglob("*.json")):
        d=read_json(p).get("minecraft:client_entity",{}).get("description",{})
        if d.get("identifier") in wanted and selected(client_paths,d["identifier"],p):
            if d["identifier"] in entities:raise ValueError("duplicate entity definition "+d["identifier"]+"; choose --client ID=PATH")
            entities[d["identifier"]]=d
    needed={d.get("geometry",{}).get("default") for d in entities.values()}
    for p in sorted((pack/"models").rglob("*.json")):
        for g in read_json(p).get("minecraft:geometry",[]):
            name=g.get("description",{}).get("identifier")
            if name in needed and selected(geometry_paths,name,p):
                if name in geometries:raise ValueError("duplicate default geometry "+name+"; choose --geometry ID=PATH")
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
            model={"id":name,"geometry":g,"twoSidedBones":two_sided.get(name,[]),"texture":"data:image/png;base64,"+base64.b64encode(b.getvalue()).decode("ascii")}
            if name in animations:
                relative,anim_id=animations[name].rsplit("#",1)
                animation_path=(pack/relative).resolve()
                if not animation_path.is_relative_to(pack) or anim_id not in d.get("animations",{}).values():
                    raise ValueError("animation not declared by client entity or outside pack")
                clip=read_json(animation_path)["animations"][anim_id]
                model["previewAnimation"]={"id":anim_id,"data":clip}
            if name in layers:
                if len(layers[name])>7:raise ValueError("too many preview layers")
                model["previewLayers"]=[]
                for spec,weight in layers[name]:
                    if not 0<=weight<=1:raise ValueError("invalid layer weight")
                    relative,anim_id=spec.rsplit("#",1)
                    animation_path=(pack/relative).resolve()
                    if not animation_path.is_relative_to(pack) or anim_id not in d.get("animations",{}).values():
                        raise ValueError("layer not declared by client entity or outside pack")
                    clip=read_json(animation_path)["animations"][anim_id]
                    model["previewLayers"].append({"id":anim_id,"data":clip,"weight":weight})
            if name in controllers:
                relative,controller_id=controllers[name].rsplit("#",1)
                p=(pack/relative).resolve()
                declarations=d.get("animation_controllers",[])
                declared=list(d.get("animations",{}).values())+[v for row in declarations if isinstance(row,dict) for v in row.values()]
                if not p.is_relative_to(pack) or controller_id not in declared:
                    raise ValueError("controller not declared by client entity or outside pack")
                controller=read_json(p)["animation_controllers"][controller_id]
                available={}
                for relative in controller_clips.get(name,[]):
                    p=(pack/relative).resolve()
                    if not p.is_relative_to(pack):raise ValueError("controller clip outside pack")
                    for key,value in read_json(p)["animations"].items():
                        if key in available:raise ValueError("duplicate controller clip")
                        available[key]=value
                aliases={}
                for state in controller["states"].values():
                    for entry in state.get("animations",[]):
                        names=[entry] if isinstance(entry,str) else list(entry)
                        for alias in names:aliases[alias]=available[d["animations"][alias]]
                model["previewController"]={"id":controller_id,"data":controller,"clips":aliases}
            models.append(model)
        except (KeyError,ValueError,TypeError,OSError) as e:skipped.append({"id":name,"reason":str(e)})
    return {"version":1,"models":models},skipped

def main():
    p=argparse.ArgumentParser();p.add_argument("--pack",type=Path,required=True)
    p.add_argument("--entity",action="append",required=True);p.add_argument("--out",type=Path,default=Path("web/assets/entity-models.json"))
    p.add_argument('--client',action='append',default=[],help='entity ID=relative client file')
    p.add_argument('--geometry',action='append',default=[],help='geometry ID=relative model file')
    p.add_argument('--two-sided',action='append',default=[],help='entity ID=bone name or prefix*')
    p.add_argument('--animation',action='append',default=[],help='entity ID=relative animation file#animation ID')
    p.add_argument('--layer',action='append',default=[],help='entity ID=animation file#animation ID@weight')
    p.add_argument('--controller',action='append',default=[],help='entity ID=controller file#controller ID')
    p.add_argument('--controller-clips',action='append',default=[],help='entity ID=animation file')
    a=p.parse_args();two_sided={};layers={};controller_clips={}
    for value in a.controller_clips:
        name,relative=value.split('=',1);controller_clips.setdefault(name,[]).append(relative)
    for value in a.layer:
        name,spec=value.split('=',1);spec,w=spec.rsplit('@',1)
        layers.setdefault(name,[]).append((spec,float(w)))
    for value in a.two_sided:
        name,pattern=value.split('=',1)
        if not pattern or '*' in pattern[:-1]:raise SystemExit('invalid bone pattern')
        two_sided.setdefault(name,[]).append(pattern)
    data,skipped=build(a.pack,a.entity,dict(x.split('=',1) for x in a.client),dict(x.split('=',1) for x in a.geometry),two_sided,dict(x.split('=',1) for x in a.animation),layers,dict(x.split('=',1) for x in a.controller),controller_clips)
    if not data["models"]:raise SystemExit(json.dumps({"models":0,"skipped":skipped}))
    a.out.parent.mkdir(parents=True,exist_ok=True);a.out.write_text(json.dumps(data,separators=(",",":"))+"\n")
    print(json.dumps({"models":[{"id":m["id"],"geometry":m["geometry"]["description"]["identifier"]} for m in data["models"]],"skipped":skipped},indent=2))
if __name__=="__main__":main()
