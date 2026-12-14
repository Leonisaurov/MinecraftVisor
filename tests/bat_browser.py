import base64,json,sys
from pathlib import Path
from io import BytesIO
from PIL import Image,ImageChops
from playwright.sync_api import sync_playwright
out=Path(sys.argv[1]);errors=[]
def load(data):return Image.open(BytesIO(base64.b64decode(data.split(",",1)[1]))).convert("RGB")
def delta(a,b):return sum(p!=(0,0,0) for p in ImageChops.difference(a,b).getdata())
with sync_playwright() as pw:
    browser=pw.chromium.launch(args=["--use-angle=swiftshader","--enable-unsafe-swiftshader"])
    page=browser.new_page(viewport={"width":960,"height":600})
    page.on("pageerror",lambda e:errors.append(str(e)))
    page.goto("http://127.0.0.1:8771/")
    page.wait_for_function("__visor.stats().meshes===1 && __visor.stats().pending===0 && __visor.stats().entities===1",timeout=90000)
    page.evaluate("__visor.setPose(8,2.65,11,0,0)")
    page.wait_for_timeout(500)
    result=page.evaluate("""() => {
      const s=__visor.state,r=s.renderer,prev=r.resScale;r.resScale=1;
      const opts={far:s.radius*16+40,fov:s.fov,fog:s.fog,maxChunks:s.maxChunks,entities:s.entities,force:true};
      function snap(phase){
        const stats=r.render(s.cam,{...opts,entityPreview:phase});
        return {phase,stats,image:r.canvas.toDataURL('image/png')};
      }
      const before=snap(null),frames=Array.from({length:10},(_,i)=>snap(i*.05)),restored=snap(null);
      r.resScale=prev;return {before,frames,restored,models:r.entityModelStats()};
    }""")
    before=load(result["before"].pop("image"));before.save(out/"bat-static.png")
    restored=load(result["restored"].pop("image"));restored.save(out/"bat-restored.png")
    frames=[]
    for i,row in enumerate(result["frames"]):
        im=load(row.pop("image"));im.save(out/f"bat-pose-{i:02}.png");frames.append(im)
    frames[0].save(out/"bat-flight.gif",save_all=True,append_images=frames[1:],duration=160,loop=0)
    result["phase_pixel_difference"]=max(delta(frames[0],f) for f in frames[1:])
    result["restored_pixel_difference"]=delta(before,restored)
    result["errors"]=errors
    (out/"bat.json").write_text(json.dumps(result,indent=2))
    assert result["models"]["animatedModels"]==1 and result["models"]["previewModels"]==0
    assert result["phase_pixel_difference"]>100 and result["restored_pixel_difference"]==0 and not errors,result
    assert all(row["stats"]["entityCount"]==1 and row["stats"]["entityTriangles"]==108 for row in result["frames"])
    browser.close()
