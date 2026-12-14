import base64,json,sys
from pathlib import Path
from PIL import Image,ImageChops
from playwright.sync_api import sync_playwright
out=Path(sys.argv[1]);errors=[]
def delta(a,b):return sum(p!=(0,0,0) for p in ImageChops.difference(a,b).getdata())
with sync_playwright() as pw:
    browser=pw.chromium.launch(args=["--use-angle=swiftshader","--enable-unsafe-swiftshader"])
    page=browser.new_page(viewport={"width":960,"height":600})
    page.on("pageerror",lambda e:errors.append(str(e)))
    page.goto("http://127.0.0.1:8771/")
    page.wait_for_function("__visor.stats().meshes===1 && __visor.stats().pending===0 && __visor.stats().entities===1 && __visor.stats().entityModels.controllers===1",timeout=90000)
    page.evaluate("__visor.setPose(8,2.65,11,0,0)")
    page.wait_for_timeout(500)
    def snap(name):
        p=out/("controller-"+name+".png");p.write_bytes(base64.b64decode(page.evaluate("__visor.capture()").split(",",1)[1]))
        return Image.open(p).convert("RGB")
    static=snap("static")
    page.click("#btn-settings")
    page.wait_for_selector("#settings-panel:not(.hidden)")
    page.check("#entity-preview")
    page.wait_for_function("__visor.stats().entityModels.controllerStates['minecraft:bat']==='flying' && __visor.stats().entityModels.previewModels===1")
    fly=snap("flying")
    page.check("#entity-resting")
    page.wait_for_function("__visor.stats().entityModels.controllerStates['minecraft:bat']==='resting'")
    rest=snap("resting")
    page.uncheck("#entity-resting")
    page.wait_for_function("__visor.stats().entityModels.controllerStates['minecraft:bat']==='flying'")
    fly2=snap("flying-again")
    page.uncheck("#entity-preview")
    page.wait_for_function("__visor.stats().entityModels.previewModels===0")
    restored=snap("restored")
    report={"states":["flying","resting","flying"],"rest_difference":delta(fly,rest),"resume_difference":delta(rest,fly2),"restored_pixel_difference":delta(static,restored),"errors":errors,"stats":page.evaluate("__visor.stats()")}
    (out/"controller.json").write_text(json.dumps(report,indent=2))
    assert report["rest_difference"]>100 and report["resume_difference"]>100 and report["restored_pixel_difference"]==0 and not errors,report
    browser.close()
