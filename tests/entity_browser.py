import base64,json,sys
from pathlib import Path
from PIL import Image,ImageChops
from playwright.sync_api import sync_playwright
out=Path(sys.argv[1]);errors=[]
with sync_playwright() as pw:
    browser=pw.chromium.launch(args=["--use-angle=swiftshader","--enable-unsafe-swiftshader"])
    page=browser.new_page(viewport={"width":960,"height":600})
    page.on("pageerror",lambda e:errors.append(str(e)))
    page.goto("http://127.0.0.1:8770/")
    page.wait_for_function("__visor.stats().meshes===1 && __visor.stats().pending===0 && __visor.stats().entities===4",timeout=90000)
    page.evaluate("__visor.setPose(8,2.65,12,0,-.24)")
    page.wait_for_timeout(500)
    def snap(name):
        p=out/("entity-"+name+".png");p.write_bytes(base64.b64decode(page.evaluate("__visor.capture()").split(",",1)[1]))
        return Image.open(p).convert("RGB"),page.evaluate("__visor.stats()")
    on,stats=snap("on")
    # Keep the same model, pose, camera and texture, change only face culling.
    one=page.evaluate("""() => {
      const s=__visor.state,r=s.renderer,prev=r.resScale;r.resScale=1;
      r.render(s.cam,{far:s.radius*16+40,fov:s.fov,fog:s.fog,maxChunks:s.maxChunks,
        entities:s.entities,force:true,entityTwoSided:false});
      const img=r.canvas.toDataURL('image/png');r.resScale=prev;return img;
    }""")
    (out/"entity-single-sided.png").write_bytes(base64.b64decode(one.split(",",1)[1]))
    single=Image.open(out/"entity-single-sided.png").convert("RGB")
    def feet(image):
        return sum(r>100 and g>80 and r>b*1.4 and g>b*1.3 for r,g,b in image.crop((250,335,400,385)).getdata())
    front_feet_before,front_feet_after=feet(single),feet(on)
    # Fourth actor is behind the wall. Removing just that actor must leave the
    # image identical: this validates GPU depth, not a label visibility heuristic.
    page.evaluate("""() => {window.__savedActors=__visor.state.entities;__visor.state.entities=__savedActors.slice(0,3);}""")
    visible_only,_=snap("visible-only")
    page.evaluate("__visor.state.entities=window.__savedActors")
    occlusion=sum(p!=(0,0,0) for p in ImageChops.difference(on,visible_only).getdata())
    page.evaluate("""() => {const e=document.getElementById('show-entities');e.checked=false;e.dispatchEvent(new Event('change'));}""")
    off,_=snap("off")
    page.evaluate("""() => {const e=document.getElementById('show-entities');e.checked=true;e.dispatchEvent(new Event('change'));}""")
    restored,_=snap("restored")
    delta=sum(p!=(0,0,0) for p in ImageChops.difference(on,off).getdata())
    restore=sum(p!=(0,0,0) for p in ImageChops.difference(on,restored).getdata())
    report={"stats":stats,"changed_pixels":delta,"front_feet_pixels_before":front_feet_before,"front_feet_pixels_after":front_feet_after,"occluded_actor_pixel_difference":occlusion,"restored_pixel_difference":restore,"errors":errors,"source":"Mojang/bedrock-samples@8f675ac1018d3c170a8cc1027421275c7867ad2b","fixture":"synthetic actors, original geometry and texture"}
    (out/"entity.json").write_text(json.dumps(report,indent=2))
    assert stats["entityModels"]["models"]==1 and stats["render"]["entityCount"]==4 and stats["render"]["entityDraws"]==2 and stats["render"]["entityTriangles"]==4*8*12
    assert delta>500 and front_feet_after>front_feet_before+10 and occlusion==0 and restore==0 and not errors,report
    # Drive the original distance-based rotation clip explicitly. No actor
    # position changes; the saved-world view remains static unless previewed.
    preview=page.evaluate("""() => {
      const s=__visor.state,r=s.renderer,prev=r.resScale;r.resScale=1;
      const opts={far:s.radius*16+40,fov:s.fov,fog:s.fog,maxChunks:s.maxChunks,entities:s.entities,force:true};
      const frames=[];
      for(let i=0;i<12;i++){
        const d=i*(360/38.17)/12;
        const info=r.render(s.cam,{...opts,entityPreview:d});
        frames.push({d,info,image:r.canvas.toDataURL('image/png')});
      }
      const info=r.render(s.cam,{...opts,entityPreview:null});
      const restored=r.canvas.toDataURL('image/png');r.resScale=prev;
      return {frames,restored,info,models:r.entityModelStats()};
    }""")
    frames=[]
    for i,f in enumerate(preview["frames"]):
        raw=base64.b64decode(f.pop("image").split(",",1)[1])
        p=out/f"entity-pose-{i:02}.png";p.write_bytes(raw)
        frames.append(Image.open(p).convert("RGB"))
    from io import BytesIO
    restored_pose=Image.open(BytesIO(base64.b64decode(preview.pop("restored").split(",",1)[1]))).convert("RGB")
    pose_diff=sum(p!=(0,0,0) for p in ImageChops.difference(frames[0],frames[6]).getdata())
    pose_restore=sum(p!=(0,0,0) for p in ImageChops.difference(on,restored_pose).getdata())
    preview.update({"pose_pixel_difference":pose_diff,"restored_pixel_difference":pose_restore})
    (out/"entity-pose.json").write_text(json.dumps(preview,indent=2))
    frames[0].save(out/"entity-pose.gif",save_all=True,append_images=frames[1:],duration=180,loop=0)
    assert pose_diff>50 and pose_restore==0 and preview["models"]["animatedModels"]==1 and preview["models"]["previewModels"]==0,preview
    # Stress the real renderer at the same pose with 100 repeated actors.
    ab=page.evaluate("""() => {
      const s=__visor.state,r=s.renderer,gl=r.gl,prev=r.resScale;r.resScale=1;
      const actors=Array.from({length:100},(_,i)=>({id:'minecraft:chicken',x:1+(i%10)*1.4,y:1,z:1+Math.floor(i/10)*1.4,yaw:i*17}));
      const cam={x:8,y:13,z:22,yaw:0,pitch:-.65};
      const opts={far:s.radius*16+40,fov:s.fov,fog:s.fog,maxChunks:s.maxChunks,entities:actors,force:true};
      const rows={individual:{samples:[]},instanced:{samples:[]}};
      for(let i=0;i<6;i++)for(const enabled of i%2?[true,false]:[false,true]){
        gl.finish();const t=performance.now();
        const stats=r.render(cam,{...opts,entityInstanced:enabled});gl.finish();
        rows[enabled?'instanced':'individual'].samples.push({...stats,syncMs:performance.now()-t});
      }
      for(const enabled of [false,true]){
        r.render(cam,{...opts,entityInstanced:enabled});
        rows[enabled?'instanced':'individual'].image=r.canvas.toDataURL('image/png');
      }
      r.resScale=prev;return rows;
    }""")
    for name,row in ab.items():
        (out/("entity-"+name+".png")).write_bytes(base64.b64decode(row.pop("image").split(",",1)[1]))
    a=ab["individual"]["samples"][0];b=ab["instanced"]["samples"][0]
    assert a["entityCount"]==b["entityCount"]==100 and a["entityDraws"]==200 and b["entityDraws"]==2
    assert a["entityTriangles"]==b["entityTriangles"]==9600
    images=[Image.open(out/("entity-"+name+".png")).convert("RGB") for name in ("individual","instanced")]
    ab["pixel_difference"]=sum(p!=(0,0,0) for p in ImageChops.difference(*images).getdata())
    (out/"entity-instancing.json").write_text(json.dumps(ab,indent=2))
    assert ab["pixel_difference"]==0,ab["pixel_difference"]
    browser.close()
