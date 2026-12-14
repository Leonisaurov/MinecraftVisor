import base64,json,sys
from pathlib import Path
from io import BytesIO
from PIL import Image,ImageChops
from playwright.sync_api import sync_playwright
out=Path(sys.argv[1]);errors=[]
def im(s):return Image.open(BytesIO(base64.b64decode(s.split(",",1)[1]))).convert("RGB")
def diff(a,b):return sum(p!=(0,0,0) for p in ImageChops.difference(a,b).getdata())
with sync_playwright() as pw:
    browser=pw.chromium.launch(args=["--use-angle=swiftshader","--enable-unsafe-swiftshader"])
    page=browser.new_page(viewport={"width":960,"height":600})
    page.on("pageerror",lambda e:errors.append(str(e)))
    page.goto("http://127.0.0.1:8770/")
    page.wait_for_function("__visor.stats().meshes===1 && __visor.stats().pending===0 && __visor.stats().entities===4",timeout=90000)
    page.evaluate("__visor.setPose(8,2.65,12,0,-.24)")
    page.wait_for_timeout(500)
    result=page.evaluate("""async () => {
      const s=__visor.state,r=s.renderer,prev=r.resScale;r.resScale=1;
      const {compileRotationClip}=await import('./entity_pose.js');
      const manifest=await fetch('assets/entity-models.json').then(r=>r.json());
      const model=manifest.models[0],m=r.entityModels.get(model.id),mixed=m.clip;
      const opts={far:s.radius*16+40,fov:s.fov,fog:s.fog,maxChunks:s.maxChunks,entities:s.entities,force:true};
      function snap(phase){const stats=r.render(s.cam,{...opts,entityPreview:phase});return {stats,image:r.canvas.toDataURL('image/png')};}
      const before=snap(null),blend=snap(0),sample=mixed.sample(0);
      snap(null);m.clip=compileRotationClip(model.previewAnimation.data,model.geometry.bones.map(b=>b.name));
      const single=snap(0);snap(null);m.clip=mixed;
      const restored=snap(null);r.resScale=prev;
      return {before,blend,single,restored,sample,models:r.entityModelStats()};
    }""")
    images={}
    for key in ("before","blend","single","restored"):
        images[key]=im(result[key].pop("image"));images[key].save(out/("layer-"+key+".png"))
    result["layer_pixel_difference"]=diff(images["blend"],images["single"])
    result["restored_pixel_difference"]=diff(images["before"],images["restored"])
    result["errors"]=errors
    (out/"layer.json").write_text(json.dumps(result,indent=2))
    assert result["sample"]["head"]["scale"]==[1.5]*3 and result["sample"]["leg0"]["rotation"]==[80,0,0]
    assert result["layer_pixel_difference"]>100 and result["restored_pixel_difference"]==0 and not errors,result
    assert result["blend"]["stats"]["entityDraws"]==2 and result["blend"]["stats"]["entityCount"]==4
    browser.close()
