#!/usr/bin/env python3
"""Import optional Bedrock flipbook strips into the existing atlas tile IDs.

Requires Pillow; does not invent animation frames or alter atlas.png.
"""
import argparse
import base64
import json
import re
from pathlib import Path
from PIL import Image


def read_json(path):
    text=path.read_text(encoding='utf-8-sig')
    # Preserve quoted strings while removing comments used by vanilla packs.
    text=re.sub(r'"(?:\\.|[^"\\])*"|//[^\r\n]*|/\*[\s\S]*?\*/',lambda m:m.group() if m.group().startswith('"') else '',text)
    text=re.sub(r',\s*([}\]])',r'\1',text)
    return json.loads(text)


def texture_path(entry,variant):
    if isinstance(entry,list):
        if not isinstance(variant,int) or not 0<=variant<len(entry):
            raise ValueError('ambiguous texture variants')
        entry=entry[variant]
    if isinstance(entry,dict):entry=entry.get('path')
    if not isinstance(entry,str):raise ValueError('unsupported texture reference')
    return entry


def build(pack,atlas):
    pack=Path(pack).resolve();size=int(atlas['tile']);mapping=atlas['map']
    terrain=read_json(pack/'textures/terrain_texture.json')['texture_data']
    source=pack/'textures/flipbook_textures.json'
    if not source.exists():source=pack/'textures/flipbook_texture.json'
    tracks=[];skipped=[];used=set()
    for item in read_json(source):
        name=item.get('atlas_tile','?')
        try:
            ref=texture_path(terrain[name]['textures'],item.get('atlas_tile_variant'))
            if not ref.startswith('textures/blocks/'):raise ValueError('not a block atlas tile')
            tile=mapping[ref.removeprefix('textures/blocks/')]
            if tile in used:raise ValueError('duplicate destination')
            tex=item['flipbook_texture'];base=(pack/tex).resolve()
            if not base.is_relative_to(pack) or not tex.startswith('textures/blocks/'):
                raise ValueError('texture outside pack')
            image_path=next((p for p in [base.with_suffix('.png'),base.with_suffix('.tga')] if p.is_file()),None)
            if image_path is None:raise ValueError('missing texture strip')
            with Image.open(image_path) as im:
                im=im.convert('RGBA');w,h=im.size
                if w<1 or h%w or not 2<=h//w<=256:raise ValueError('not a supported vertical strip')
                frames=[base64.b64encode(im.crop((0,i*w,w,(i+1)*w)).resize((size,size),Image.Resampling.NEAREST).tobytes()).decode('ascii') for i in range(h//w)]
            order=item.get('frames',list(range(len(frames))))
            if not isinstance(order,list) or not 1<=len(order)<=1024 or any(type(i)!=int or not 0<=i<len(frames) for i in order):
                raise ValueError('invalid frame order')
            ticks=item.get('ticks_per_frame',1)
            if type(ticks)!=int or not 1<=ticks<=1200:raise ValueError('invalid ticks_per_frame')
            blend=item.get('blend_frames',True)
            if type(blend)!=bool:raise ValueError('invalid blend_frames')
            tracks.append({'tile':tile,'name':name,'ticks':ticks,'blend':blend,'order':order,'frames':frames})
            used.add(tile)
        except (KeyError,ValueError,OSError,TypeError) as e:
            skipped.append({'name':name,'reason':str(e)})
    if len(tracks)>128 or sum(len(t['frames'])*size*size*4 for t in tracks)>16*1024*1024:
        raise ValueError('animation manifest exceeds runtime limits')
    return {'version':1,'tileSize':size,'tracks':tracks},skipped


def main():
    p=argparse.ArgumentParser()
    p.add_argument('--pack',required=True,type=Path)
    p.add_argument('--atlas-map',default=Path('web/assets/atlas-map.json'),type=Path)
    p.add_argument('--out',default=Path('web/assets/atlas-animation.json'),type=Path)
    a=p.parse_args()
    data,skipped=build(a.pack,read_json(a.atlas_map))
    a.out.parent.mkdir(parents=True,exist_ok=True)
    a.out.write_text(json.dumps(data,separators=(',',':'))+'\n')
    print(json.dumps({'tracks':len(data['tracks']),'skipped':skipped},ensure_ascii=False,indent=2))

if __name__=='__main__':main()
