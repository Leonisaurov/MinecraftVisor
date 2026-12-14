"""Import fixed RGB colors from a specific Bedrock resource pack.

Numeric biome IDs are supplied separately, not inferred from JSON order.
Climate/color_map expressions are explicitly reported as unresolved.
"""
import argparse,json,re
from pathlib import Path
def read_json(path):
    text=path.read_text(encoding="utf-8-sig")
    text=re.sub(r'"(?:\\.|[^"\\])*"|//[^\r\n]*|/\*[\s\S]*?\*/',
                lambda m:m.group() if m.group().startswith('"') else '',text)
    text=re.sub(r',\s*([}\]])',r'\1',text)
    return json.loads(text)

def normalize(name):return name.removeprefix("minecraft:")
def fixed(value):
    if isinstance(value,str) and re.fullmatch(r"#[0-9a-fA-F]{6}",value):return value.lower()
    return None

def build(pack,registry):
    pack=Path(pack)
    ids={normalize(k):v for k,v in registry.items()}
    if any(type(v)!=int or not 0<=v<=0xffffffff for v in ids.values()) or len(set(ids.values()))!=len(ids):
        raise ValueError("invalid or ambiguous numeric biome registry")
    colors={};unresolved=[]
    legacy=pack/"biomes_client.json"
    if legacy.is_file():
        rows=read_json(legacy)["biomes"]
        default=rows.get("default",{})
        for name,row in rows.items():
            if name=="default" or normalize(name) not in ids:continue
            value=fixed(row.get("water_surface_color",default.get("water_surface_color")))
            if value:colors.setdefault(str(ids[normalize(name)]),{})["water"]=value
    for path in sorted((pack/"biomes").rglob("*.json")):
        obj=read_json(path).get("minecraft:client_biome")
        if not obj:continue
        name=normalize(obj["description"]["identifier"])
        if name not in ids:
            unresolved.append({"biome":name,"reason":"unknown numeric ID"});continue
        row=colors.setdefault(str(ids[name]),{})
        comp=obj.get("components",{})
        for kind,component,field in [("water","water_appearance","surface_color"),("grass","grass_appearance","color"),("foliage","foliage_appearance","color")]:
            spec=comp.get("minecraft:"+component,{})
            if field not in spec:continue
            value=fixed(spec[field])
            if value:row[kind]=value
            else:
                row.pop(kind,None)
                unresolved.append({"biome":name,"kind":kind,"reason":"non-fixed color"})
    return {"version":1,"colors":{k:v for k,v in colors.items() if v}},unresolved

def main():
    p=argparse.ArgumentParser()
    p.add_argument("--pack",required=True,type=Path);p.add_argument("--ids",required=True,type=Path)
    p.add_argument("--out",default=Path("web/assets/biome-colors.json"),type=Path)
    a=p.parse_args();manifest,unresolved=build(a.pack,read_json(a.ids))
    a.out.parent.mkdir(parents=True,exist_ok=True)
    a.out.write_text(json.dumps(manifest,indent=2)+"\n")
    print(json.dumps({"biomes":len(manifest["colors"]),"unresolved":unresolved},indent=2))
if __name__=="__main__":main()
