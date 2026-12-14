"""Compare the actual WebGL terrain with optional saved biome tints."""
import base64,json,sys
from pathlib import Path
from PIL import Image,ImageChops
from playwright.sync_api import sync_playwright
out=Path(sys.argv[1]);errors=[]
with sync_playwright() as pw:
    browser=pw.chromium.launch(args=["--use-angle=swiftshader","--enable-unsafe-swiftshader"])
    page=browser.new_page(viewport={"width":960,"height":600})
    page.on("pageerror",lambda e:errors.append(str(e)))
    page.goto("http://127.0.0.1:8769/")
    def ready():
        page.wait_for_function("__visor.stats().meshes===1 && __visor.stats().pending===0 && __visor.stats().stream.uploads===0",timeout=90000)
        page.evaluate("__visor.setPose(8,12,22,0,-.62)")
        page.wait_for_timeout(700)
    def snap(name):
        p=out/("biome-"+name+".png")
        p.write_bytes(base64.b64decode(page.evaluate("__visor.capture()").split(",",1)[1]))
        return Image.open(p).convert("RGB"),page.evaluate("__visor.stats()")
    def toggle(on):
        page.evaluate("""v=>{const e=document.getElementById('biome-tint');e.checked=v;e.dispatchEvent(new Event('change'));}""",on)
        ready()
    ready();before,bs=snap("off")
    toggle(True);after,ats=snap("on")
    toggle(False);restored,rs=snap("restored")
    delta=sum(p!=(0,0,0) for p in ImageChops.difference(before,after).getdata())
    restore=sum(p!=(0,0,0) for p in ImageChops.difference(before,restored).getdata())
    report={"fixture":"synthetic ponds, Mojang legacy water RGB for IDs 1 and 6",
        "changed_pixels":delta,"restored_pixel_difference":restore,
        "mesh_unchanged":bs["mesh"]==ats["mesh"],"errors":errors}
    (out/"biome-tints.json").write_text(json.dumps(report,indent=2))
    assert delta>1000 and restore==0 and report["mesh_unchanged"] and not errors,report
    browser.close()
