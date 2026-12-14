"""WebGL smoke test with two explicitly synthetic frames, not vanilla assets."""
import base64,json,sys,tempfile
from pathlib import Path
from PIL import Image,ImageChops
from playwright.sync_api import sync_playwright
from tools.build_animations import build

out=Path(sys.argv[1]);errors=[]
atlas=json.loads(Path('web/assets/atlas-map.json').read_text())
with tempfile.TemporaryDirectory() as d:
    pack=Path(d);t=pack/'textures';(t/'blocks').mkdir(parents=True)
    strip=Image.new('RGBA',(16,32))
    strip.paste((255,0,0,255),(0,0,16,16));strip.paste((0,0,255,255),(0,16,16,32))
    strip.save(t/'blocks/test_strip.png')
    (t/'terrain_texture.json').write_text(json.dumps({'texture_data':{'stone':{'textures':'textures/blocks/stone'}}}))
    (t/'flipbook_textures.json').write_text(json.dumps([{'atlas_tile':'stone','flipbook_texture':'textures/blocks/test_strip','ticks_per_frame':1,'blend_frames':False}]))
    manifest,skipped=build(pack,atlas)
assert len(manifest['tracks'])==1 and not skipped
with sync_playwright() as pw:
    browser=pw.chromium.launch(args=['--use-angle=swiftshader','--enable-unsafe-swiftshader'])
    page=browser.new_page(viewport={'width':960,'height':600})
    page.on('pageerror',lambda e:errors.append(str(e)))
    page.goto('http://127.0.0.1:8767/')
    page.wait_for_function('__visor.stats().meshes===1 && __visor.stats().pending===0',timeout=90000)
    page.evaluate('__visor.setPose(8,3,13,0,-0.08)')
    page.wait_for_timeout(700)
    def snap(label):
        data=page.evaluate('__visor.capture()').split(',',1)[1]
        p=out/('animation-'+label+'.png');p.write_bytes(base64.b64decode(data))
        return Image.open(p).convert('RGB')
    before=snap('static')
    mesh=page.evaluate('__visor.stats().mesh')
    page.evaluate('m=>__visor.state.renderer.setAnimations(m)',manifest)
    page.evaluate('__visor.state.renderer.animateAtlas(0)')
    a=snap('frame0')
    page.evaluate('__visor.state.renderer.animateAtlas(50)')
    b=snap('frame1')
    stats=page.evaluate('__visor.state.renderer.animationStats()')
    after_mesh=page.evaluate('__visor.stats().mesh')
    page.evaluate('__visor.state.renderer.stopAnimations()')
    restored=snap('restored')
    delta=sum(p!=(0,0,0) for p in ImageChops.difference(a,b).getdata())
    restore=sum(p!=(0,0,0) for p in ImageChops.difference(before,restored).getdata())
    report={'changed_pixels':delta,'restored_pixel_difference':restore,'animation':stats,'mesh_unchanged':mesh==after_mesh,'errors':errors,'fixture':'synthetic test frames, not vanilla'}
    (out/'animation.json').write_text(json.dumps(report,indent=2))
    assert delta>10000 and restore==0 and mesh==after_mesh and stats['uploads']==2 and stats['bytes']==4200 and not errors,report
    browser.close()
