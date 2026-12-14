"""Read a public original Bedrock reference and render it in Chromium."""
import base64,hashlib,json,os,subprocess,sys,time,urllib.request
from pathlib import Path
from PIL import Image
from playwright.sync_api import sync_playwright
from visor.world_source import WorldSource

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
    for x,z in coords[:32]:
        chunk=source.chunk(x,z,0)
        if not chunk:continue
        errors.extend({'x':x,'z':z,**e} for e in chunk.get('decode_errors',[]))
        if chunk['sections']:decoded+=1
        for sec in chunk['sections']:
            sections+=1
            for storage in sec.get('storages',[sec]):
                layers+=1
                for p in storage['palette']:counts[p['name']]=counts.get(p['name'],0)+1
    report.update({'decoded_chunks':decoded,'sections':sections,'layers':layers,'palette_names':counts,'decode_errors':errors,'entities':len(source.entities())})
    assert decoded>0 and len(counts)>5 and not errors,report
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
        page.evaluate("(p)=>__visor.setPose(p.x,p.y+24,p.z,0,-.45)",status['spawn'])
        page.wait_for_timeout(1200)
        stats=page.evaluate('__visor.stats()')
        raw=base64.b64decode(page.evaluate('__visor.capture()').split(',',1)[1])
        (out/'world-reference.png').write_bytes(raw)
        page.screenshot(path=str(out/'world-reference-ui.png'))
        colors=len(set(Image.open(out/'world-reference.png').convert('RGB').resize((96,60)).getdata()))
        report.update({'browser':stats,'colors':colors,'browser_errors':errors})
        assert stats['mesh']['vertices']>0 and colors>20 and not errors,report
        browser.close()
finally:
    p.terminate()
    try:p.wait(timeout=10)
    except subprocess.TimeoutExpired:p.kill();p.wait()
    log.close()
    report['sha256_after_browser']=sha()
    (out/'world-reference.json').write_text(json.dumps(report,indent=2))
assert before==sha()
