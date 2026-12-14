import base64,json,sys
from pathlib import Path
from PIL import Image,ImageChops,ImageStat
from playwright.sync_api import sync_playwright
out=Path(sys.argv[1])
errors=[]
with sync_playwright() as pw:
    browser=pw.chromium.launch(args=['--use-angle=swiftshader','--enable-unsafe-swiftshader'])
    page=browser.new_page(viewport={'width':960,'height':600})
    page.on('pageerror',lambda e:errors.append(str(e)))
    page.goto('http://127.0.0.1:8767/')
    def ready():
        page.wait_for_function('__visor.stats().meshes===1 && __visor.stats().pending===0',timeout=90000)
        page.evaluate('__visor.setPose(8,3,13,0,-0.08)')
        page.wait_for_timeout(700)
    def snap(label):
        raw=base64.b64decode(page.evaluate('__visor.capture()').split(',',1)[1])
        p=out/('light-'+label+'.png');p.write_bytes(raw)
        return Image.open(p).convert('RGB'),page.evaluate('__visor.stats()')
    ready()
    before,bs=snap('off')
    page.evaluate("""() => {const e=document.getElementById('world-lighting');e.checked=true;e.dispatchEvent(new Event('change'));}""")
    ready()
    after,ats=snap('on')
    page.evaluate("""() => {const e=document.getElementById('world-lighting');e.checked=false;e.dispatchEvent(new Event('change'));}""")
    ready()
    restored,rs=snap('restored')
    delta=sum(p!=(0,0,0) for p in ImageChops.difference(before,after).getdata())
    restore=sum(p!=(0,0,0) for p in ImageChops.difference(before,restored).getdata())
    b=ImageStat.Stat(before.convert('L')).mean[0];a=ImageStat.Stat(after.convert('L')).mean[0]
    report={'before_mean':b,'after_mean':a,'changed_pixels':delta,'restored_pixel_difference':restore,'before':bs,'after':ats,'errors':errors,'fixture':'synthetic'}
    (out/'light.json').write_text(json.dumps(report,indent=2))
    assert delta>10000 and a<b*.85 and restore==0 and not errors,report
    browser.close()
