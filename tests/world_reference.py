"""Read a public original Bedrock reference and render it in Chromium."""
import base64,hashlib,json,math,os,struct,subprocess,sys,time,urllib.request
from pathlib import Path
from PIL import Image
from playwright.sync_api import sync_playwright
from visor.world_source import WorldSource
from visor.bedrock_reader import _get_index
from visor.biome_data import biome_wire
from visor.chunk_binary import encode_chunk

world=Path(sys.argv[1]).resolve();out=Path(sys.argv[2]);out.mkdir(exist_ok=True)
sha=lambda:hashlib.sha256(world.read_bytes()).hexdigest()
before=sha();source=WorldSource(str(world))
report={'sha256_before':before,'source':'microsoft/minecraft-samples@5e04b6f719c316b0611f569af0cab7d6e9a2fb26','status':source.status()}
try:
    assert report['status']['reader']=='amulet-snapshot'
    spawn=source.spawn;cx=int(spawn['x']//16);cz=int(spawn['z']//16)
    coords=sorted(source.chunks[0],key=lambda p:(p[0]-cx)**2+(p[1]-cz)**2)
    assert coords
    counts={};decoded=0;errors=[];sections=0;layers=0
    structures=[];missing=[]
    terrain={'minecraft:'+n for n in ('air','cave_air','void_air','bedrock','dirt','grass','grass_block','stone','water','flowing_water')}
    for x,z in coords:
        chunk=source.chunk(x,z,0)
        if not chunk:
            missing.append([x,z]);continue
        points=[]
        errors.extend({'x':x,'z':z,**e} for e in chunk.get('decode_errors',[]))
        if chunk['sections']:decoded+=1
        for sec in chunk['sections']:
            sections+=1
            for storage in sec.get('storages',[sec]):
                layers+=1
                for p in storage['palette']:counts[p['name']]=counts.get(p['name'],0)+1
                interesting={i for i,p in enumerate(storage['palette']) if p['name'] not in terrain}
                if not interesting:continue
                raw=base64.b64decode(storage['words']);bits=storage['bits']
                words=struct.unpack('<'+str(len(raw)//4)+'I',raw)
                for pos in range(4096):
                    if _get_index(words,bits,pos) in interesting:
                        points.append([x*16+(pos>>8),sec['cy']*16+(pos&15),z*16+((pos>>4)&15)])
        if points:structures.append((len(points),points))
    assert structures,'reference has no structures'
    _,points=max(structures,key=lambda item:item[0])
    focus=[(min(p[i] for p in points)+max(p[i] for p in points))/2 for i in range(3)]
    biome_summary={};biome_ids=set();biome_errors=[];biome_wire_count=0
    for x,z in coords:
        data=source.biomes(x,z,0)
        fmt=data["format"]
        chunk=source.chunk(x,z,0)
        expected=biome_wire(data)
        if chunk and expected is not None:
            assert chunk['biomes']==expected
            packed=encode_chunk(chunk);n=struct.unpack_from('<I',packed,4)[0]
            assert json.loads(packed[8:8+n])['biomes']==expected
            biome_wire_count+=1
        biome_summary[fmt]=biome_summary.get(fmt,0)+1
        if data.get("error"):biome_errors.append({"x":x,"z":z,"error":data["error"]})
        for value in data.get("ids",[]):biome_ids.add(value)
        for section in data.get("sections",[]):
            if section:biome_ids.update(section["palette"])
    report["biomes"]={"formats":biome_summary,"ids":sorted(biome_ids),"errors":biome_errors,"wire_verified":biome_wire_count}
    assert biome_ids and not biome_errors,report["biomes"]
    report.update({'indexed_chunks':len(coords),'decoded_chunks':decoded,'empty_or_missing_chunks':missing,'sections':sections,'layers':layers,'palette_names':counts,'decode_errors':errors,'entities':len(source.entities()),'structure_focus':focus})
    assert decoded+len(missing)==len(coords) and decoded>0 and len(counts)>5 and not errors,report
finally:
    source.close()
    report['sha256_after_direct']=sha()
    (out/'world-reference.json').write_text(json.dumps(report,indent=2))
assert before==sha()
log=open(out/'world-server.log','w')
p=subprocess.Popen([sys.executable,'-m','visor.server','--world',str(world),'--port','8768'],stdout=log,stderr=subprocess.STDOUT)
try:
    for _ in range(120):
        try:
            with urllib.request.urlopen('http://127.0.0.1:8768/api/status',timeout=2) as res:
                status=json.load(res)
            if status.get('mode')=='world':break
        except Exception:time.sleep(.25)
    else:raise RuntimeError('world server did not start')
    errors=[]
    with sync_playwright() as pw:
        browser=pw.chromium.launch(args=['--use-angle=swiftshader','--enable-unsafe-swiftshader'])
        page=browser.new_page(viewport={'width':960,'height':600})
        page.on('pageerror',lambda e:errors.append(str(e)))
        page.goto('http://127.0.0.1:8768/')
        page.wait_for_function("__visor.stats().meshes>0 && __visor.stats().pending===0",timeout=120000)
        captures=[]
        for label,dx,dy,dz in [('reference',24,18,24),('detail',12,8,-12),('overview',40,50,-40)]:
            x,y,z=focus
            yaw=math.atan2(-dx,dz);pitch=math.atan2(-dy,math.hypot(dx,dz))
            page.evaluate("(p)=>__visor.setPose(...p)",[x+dx,y+dy,z+dz,yaw,pitch])
            page.wait_for_function("__visor.stats().pending===0 && __visor.stats().visible>0 && __visor.stats().stream.uploads===0",timeout=120000)
            page.wait_for_timeout(1200)
            stats=page.evaluate('__visor.stats()')
            raw=base64.b64decode(page.evaluate('__visor.capture()').split(',',1)[1])
            name='world-'+label
            (out/(name+'.png')).write_bytes(raw)
            page.screenshot(path=str(out/(name+'-ui.png')))
            colors=len(set(Image.open(out/(name+'.png')).convert('RGB').resize((96,60)).getdata()))
            captures.append({'label':label,'stats':stats,'colors':colors})
            assert stats['mesh']['vertices']>0 and colors>20 and stats['decodeErrors']==0 and not errors,report
        # Move outside the near ring, point towards the saved structure, and
        # verify the distant geometry comes from the original saved columns.
        x,y,z=focus
        biome_url=f"http://127.0.0.1:8768/api/biome?x={math.floor(x)}&y={math.floor(y)}&z={math.floor(z)}&dim=0"
        with urllib.request.urlopen(biome_url,timeout=5) as response:report["biome_sample"]=json.load(response)
        assert report["biome_sample"]["status"]=="ok",report["biome_sample"]
        page.evaluate("(p)=>__visor.setPose(...p)",[x,y,z,0,0])
        page.wait_for_function("document.getElementById('biome-info').textContent.includes('ID '+"+str(report["biome_sample"]["id"])+")",timeout=10000)
        dx,dz=160,0
        page.evaluate("(p)=>__visor.setPose(...p)",[x+dx,y+72,z+dz,math.atan2(-dx,dz),math.atan2(-72,160)])
        page.wait_for_function("__visor.stats().pending===0 && __visor.stats().stream.uploads===0",timeout=120000)
        page.wait_for_timeout(1000)
        before_lod=page.evaluate("__visor.stats()")
        def capture_lod(name):
            (out/("world-lod-"+name+".png")).write_bytes(base64.b64decode(page.evaluate("__visor.capture()").split(",",1)[1]))
        capture_lod("off")
        page.evaluate("""() => {const e=document.getElementById('lod-distance');e.value='16';e.dispatchEvent(new Event('change'));}""")
        page.wait_for_function("""() => {const l=__visor.stats().lod;if(l.errors)throw Error(l.lastError);return l.wanted>0 && l.tiles===l.wanted && l.pending===0;}""",timeout=120000)
        page.wait_for_function("__visor.stats().render.lodTriangles>0",timeout=30000)
        after_lod=page.evaluate("__visor.stats()");capture_lod("on")
        assert after_lod["lod"]["worldSideQuads"]>0 and after_lod["render"]["lodWorldSideTriangles"]>0
        bare=page.evaluate("""() => {
          const s=__visor.state,r=s.renderer,prev=r.resScale;r.resScale=1;
          r.render(s.cam,{far:s.lodRadius*16+40,nearFar:s.radius*16+40,nearRadius:s.radius,lodRadius:s.lodRadius,
              fov:s.fov,fog:s.fog,maxChunks:s.maxChunks,force:true,lodWorldSides:false});
          const img=r.canvas.toDataURL('image/png');r.resScale=prev;return img;
        }""")
        (out/"world-lod-top-only.png").write_bytes(base64.b64decode(bare.split(",",1)[1]))
        assert after_lod['lod']['worldColumns']>0 and after_lod['lod']['worldUnreadable']==0
        assert before_lod['mesh']['vertices']==after_lod['mesh']['vertices']
        report['saved_world_lod']={'before':before_lod,'after':after_lod}
        report.update({'captures':captures,'browser_errors':errors})
        browser.close()
finally:
    p.terminate()
    try:p.wait(timeout=10)
    except subprocess.TimeoutExpired:p.kill();p.wait()
    log.close()
    report['sha256_after_browser']=sha()
    (out/'world-reference.json').write_text(json.dumps(report,indent=2))
assert before==sha()
