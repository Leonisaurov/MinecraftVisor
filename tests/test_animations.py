import base64,json,tempfile,unittest
from pathlib import Path
from PIL import Image
from tools.build_animations import build

class TestAnimations(unittest.TestCase):
    def test_import_strip(self):
        with tempfile.TemporaryDirectory() as d:
            root=Path(d);t=root/'textures';(t/'blocks').mkdir(parents=True)
            image=Image.new('RGBA',(16,48))
            for i,c in enumerate([(255,0,0,255),(0,255,0,255),(0,0,255,255)]):
                image.paste(c,(0,i*16,16,(i+1)*16))
            image.save(t/'blocks/strip.png')
            (t/'terrain_texture.json').write_text(json.dumps({'texture_data':{'stone':{'textures':'textures/blocks/stone'},'variant':{'textures':['textures/blocks/a','textures/blocks/b']}}}))
            (t/'flipbook_textures.json').write_text('// comment\n'+json.dumps([
                {'atlas_tile':'stone','flipbook_texture':'textures/blocks/strip','ticks_per_frame':3,'frames':[2,0,1,0],'blend_frames':False},
                {'atlas_tile':'variant','flipbook_texture':'textures/blocks/strip'},
                {'atlas_tile':'variant','atlas_tile_variant':1,'flipbook_texture':'textures/blocks/strip'}
            ]))
            data,skipped=build(root,{'tile':16,'map':{'stone':3,'a':4,'b':5}})
            self.assertEqual([x['tile'] for x in data['tracks']],[3,5])
            self.assertEqual(data['tracks'][0]['order'],[2,0,1,0])
            self.assertEqual(base64.b64decode(data['tracks'][0]['frames'][2])[:4],bytes((0,0,255,255)))
            self.assertEqual(len(skipped),1)
