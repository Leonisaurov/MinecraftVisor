// Comprueba la lógica del renderer sin GPU: stub de WebGL2 que registra draws.
// Uso: node tests/renderer_check.mjs
globalThis.window = { devicePixelRatio: 2 };
globalThis.matchMedia = () => ({ matches: false });

const calls = [];
const CONST = {
  DEPTH_TEST: 1, CULL_FACE: 2, BACK: 3, CCW: 4, TRIANGLES: 5,
  UNSIGNED_SHORT: 6, UNSIGNED_INT: 7, TEXTURE_2D: 8, RGBA: 9, UNSIGNED_BYTE: 10,
  TEXTURE_MIN_FILTER: 11, NEAREST_MIPMAP_LINEAR: 12, TEXTURE_MAG_FILTER: 13,
  NEAREST: 14, TEXTURE_MAX_LEVEL: 15, TEXTURE_WRAP_S: 16, TEXTURE_WRAP_T: 17,
  CLAMP_TO_EDGE: 18, ARRAY_BUFFER: 19, ELEMENT_ARRAY_BUFFER: 20, STATIC_DRAW: 21,
  FLOAT: 22, COLOR_BUFFER_BIT: 23, DEPTH_BUFFER_BIT: 24, LEQUAL: 25, LESS: 26,
  BLEND: 27, SRC_ALPHA: 28, ONE_MINUS_SRC_ALPHA: 29, TEXTURE0: 30,
};
const gl = new Proxy({}, {
  get(target, prop) {
    if (prop in CONST) return CONST[prop];
    if (prop === 'drawElements') return (...a) => calls.push(['drawElements', ...a]);
    if (prop === 'uniform3f' || prop === 'uniformMatrix4fv') return (...a) => calls.push([prop, ...a.map(v => ArrayBuffer.isView(v) ? Array.from(v) : v)]);
    if (prop === 'drawArraysInstanced') return (...a) => calls.push(['drawArraysInstanced', ...a]);
    if (prop === 'drawArrays') return (...a) => calls.push(['drawArrays', ...a]);
    if (prop === 'getShaderParameter' || prop === 'getProgramParameter') return () => true;
    if (prop === 'getAttribLocation') return (_p, n) => ({ aPos: 0, aUV: 1, aColor: 2 }[n] ?? -1);
    if (prop === 'getUniformLocation') return (_p, n) => n;
    if (/^create/.test(prop)) return () => ({});
    return () => {};
  },
});
const canvas = { clientWidth: 800, clientHeight: 600, width: 0, height: 0, getContext: () => gl };

const here = new URL('../web/renderer.js', import.meta.url);
const { Renderer } = await import(here.href);
const r = new Renderer(canvas, null);
r.setAtlas({ width: 1280, height: 420 },
  { cols: 64, tile: 16, pad: 2, pitch: 20, width: 1280, height: 420 });

function mesh(quads, cutout) {
  return {
    vertices: new Uint32Array(quads * 4 * 3),
    quads, cutout,
    indexType: quads * 4 > 65536 ? 'u32' : 'u16',
  };
}
const cam = { x: 8, y: 80, z: 8, yaw: 0, pitch: -0.3 };
r.setChunk('0:0,0', 0, 0, mesh(10, 3), mesh(2, 0), -64, 320,
  new Uint8Array(24).buffer);
r.setChunk('0:1,0', 1, 0, mesh(5, 0), null, 60, 100,
  new Uint8Array(24).buffer);
calls.length = 0;
const info = r.render(cam, { far: 200, fov: 70, fogColor: [0.6, 0.8, 0.9] });

const draws = calls.filter((c) => c[0] === 'drawElements');
const failures = [];
if (info.visible !== 2 || info.total !== 2) failures.push(`info ${JSON.stringify(info)}`);
if (draws.length !== 4) failures.push(`draws ${draws.length}`);
else {
  // opaco: 10-3 quads del chunk 0 y 5 del chunk 1; recorte: 3 quads tras los 7 opacos
  if (draws[0][2] !== 42 || draws[0][4] !== 0) failures.push(`opaco0 ${draws[0]}`);
  if (draws[1][2] !== 30 || draws[1][4] !== 0) failures.push(`opaco1 ${draws[1]}`);
  if (draws[2][2] !== 18 || draws[2][4] !== 84) failures.push(`cutout ${draws[2]}`);
  if (draws[3][2] !== 12 || draws[3][4] !== 0) failures.push(`liquid ${draws[3]}`);
}
if (!calls.some((c) => c[0] === 'drawArrays')) failures.push('sin pase de cielo');

if (failures.length) {
  console.error('FALLO:', failures.join(' · '));
  process.exit(1);
}

// Segundo escenario: la máscara de oclusión limita qué secciones se dibujan.
const r2 = new Renderer(canvas, null);
r2.setAtlas({ width: 1280, height: 420 },
  { cols: 64, tile: 16, pad: 2, pitch: 20, width: 1280, height: 420 });
const sec = new Uint8Array(24);
for (let s = 0; s < 10; s++) sec[s] = 64; // roca opaca por debajo de la sección 10
const counts = new Uint16Array(24).fill(1);
r2.setChunk('0:0,0', 0, 0,
  { vertices: new Uint32Array(24 * 4 * 3), quads: 24, cutout: 0, secQuads: counts, indexType: 'u16' },
  null, -64, 320, sec.buffer, null);
calls.length = 0;
r2.render({ x: 8, y: 128, z: 8, yaw: 0, pitch: 0 }, { far: 200, fov: 70, sectionCull: false });
const d2 = calls.filter((c) => c[0] === 'drawElements');
// secciones 9..23 visibles (la 9 es el muro opaco que se ve desde fuera):
// una racha que empieza en el quad 9
const ok2 = d2.length === 1 && d2[0][2] === 15 * 6 && d2[0][4] === 9 * 6 * 2;
if (!ok2) {
  console.error('FALLO culling por sección:', JSON.stringify(d2));
  process.exit(1);
}
console.log('OK renderer: rangos opaco/cutout/líquido, cielo y culling por sección');

if (Renderer.chunkKey(0,65536) === Renderer.chunkKey(1,0)) throw Error('chunk key collision');

// Only the middle section is traversable, with two disconnected openings.
const r3 = new Renderer(canvas, null);
const walls = new Uint8Array(24).fill(127); walls[4] = 60;
const connected = new Uint8Array(144); connected.set([3,3,0,0,0,0],24);
const split = connected.slice(); split.set([1,2,0,0,0,0],24);
for (let x=0;x<3;x++) r3.setChunk(`0:${x},0`, x, 0, mesh(1,0), null, 0,16,walls,null,x===1?split:connected);
const visibleSplit = r3._visibility([8,8,8],100);
if (visibleSplit.has(Renderer.chunkKey(2,0))) throw Error('occlusion crossed disconnected openings');
r3.setChunk('0:1,0',1,0,mesh(1,0),null,0,16,walls,null,connected);
// A changed graph is not allowed to reuse the obsolete mask while throttled.
if (r3._visibility([8,8,8],100) !== null) throw Error('stale visibility mask');
r3._visLast = -1000;
if (!r3._visibility([8,8,8],100).has(Renderer.chunkKey(2,0))) throw Error('connected opening not traversed');
console.log('OK renderer: ingress-aware occlusion and conservative streaming');

// The actual GPU uniforms must be invariant under a chunk-aligned translation.
function relativeUniforms(cx, cz) {
  const rr = new Renderer(canvas,null);
  rr.setAtlas({width:1280,height:420},{cols:64,tile:16,pad:2,pitch:20,width:1280,height:420});
  rr.setChunk('terrain',cx,cz,mesh(1,0),null,0,160,new Uint8Array(24));
  calls.length=0;
  rr.render({x:cx*16+8.125,y:80.25,z:cz*16+8.0625,yaw:0,pitch:-.3},{far:200,force:true});
  return calls.filter(c=>['uViewProj','uCam','uOffset'].includes(c[1]));
}
if (JSON.stringify(relativeUniforms(0,0)) !== JSON.stringify(relativeUniforms(1500000,-1500000))) throw Error('floating origin changed GPU uniforms');
console.log('OK renderer: floating origin at ±24 million blocks');

const r4 = new Renderer(canvas,null);
r4.setChunk('empty',1,0,null,null,-64,320,new Uint8Array(24));
if (!r4.grid.has(Renderer.chunkKey(1,0)) || r4.chunks.size !== 0) throw Error('empty chunk missing from visibility graph');
r4.clear();
if (r4.grid.size || r4.emptyChunks.size) throw Error('empty graph entry leaked');
console.log('OK renderer: empty chunk graph lifecycle');

// A tall column contains visible ground and off-screen high-altitude quads.
const r5 = new Renderer(canvas,null);
r5.setAtlas({width:1280,height:420},{cols:64,tile:16,pad:2,pitch:20,width:1280,height:420});
const tall = new Uint32Array(24); tall[4]=2; tall[18]=7;
r5.setChunk('tall',0,-1,{...mesh(9,0),secQuads:tall},null,0,240,new Uint8Array(24));
const camera5 = {x:8,y:8,z:8,yaw:0,pitch:0};
const base5 = r5.render(camera5,{far:256,sectionCull:false,force:true});
const culled5 = r5.render(camera5,{far:256,sectionCull:true,force:true});
if (base5.submittedQuads !== 9 || culled5.submittedQuads !== 2) throw Error('section frustum failed: '+JSON.stringify({base5,culled5}));
if (culled5.drawCalls !== 2) throw Error('draw accounting failed');
console.log('OK renderer: section frustum 9 -> 2 quads, same visible ground');

// Indexed distant terrain shares a single EBO and excludes full-res chunks.
const rrLOD=new Renderer(canvas,null);
rrLOD.setAtlas({width:1280,height:420},{cols:64,tile:16,pad:2,pitch:20,width:1280,height:420});
const makeTile=(tx,tz)=>({tx,tz,step:4,size:64,approximate:true,heights:Array(289).fill(65),materials:Array(256).fill(1),palette:{1:'minecraft:grass_block'}});
rrLOD.setLodTile(makeTile(0,-2),()=>[100,150,60]);
rrLOD.setLodTile(makeTile(-1,-2),()=>[100,150,60]);
if(rrLOD.lodStats().bytes!==2*24576+6144)throw Error('shared EBO accounting');
const lodCam={x:8,y:90,z:8,yaw:0,pitch:-.1};
calls.length=0;
const lodInfo=rrLOD.render(lodCam,{far:300,nearRadius:2,lodRadius:16,force:true});
if(!lodInfo.lodTriangles||!lodInfo.lodDraws)throw Error('LOD renderer failed to submit indexed terrain');
const baselineTriangles=lodInfo.lodTriangles;
// Cover all distant coordinates with known empty full-resolution entries.
for(let x=-4;x<4;x++)for(let z=-8;z<-4;z++)
  rrLOD.setChunk(x+','+z,x,z,null,null,-64,320,new Uint8Array(24));
const covered=rrLOD.render(lodCam,{far:300,nearRadius:2,lodRadius:16,force:true});
if(covered.lodTriangles!==0||baselineTriangles<=0)throw Error('LOD overlapping full-res');
rrLOD.clear();
if(rrLOD.lodStats().bytes!==0||rrLOD.lodTiles.size!==0)throw Error('LOD GPU lifecycle');
console.log('OK renderer: shared indexed LOD, full-resolution exclusion, GPU lifecycle');

const rt=new Renderer(canvas,null);
rt.setAtlas({width:1280,height:420},{cols:64,tile:16,pad:2,pitch:20,width:1280,height:420});
const distant={...makeTile(0,-6),features:[[2,2,66,5,1,1]]};
rt.setLodTile(distant,()=>[80,140,50]);
const rc={x:8,y:80,z:8,yaw:0,pitch:0};
const detailed=rt.render(rc,{far:550,nearRadius:6,lodRadius:32,force:true,lodAdaptive:false});
calls.length=0;
const adaptive=rt.render(rc,{far:550,nearRadius:6,lodRadius:32,force:true});
if(detailed.lodVegetationTriangles!==36||adaptive.lodVegetationTriangles!==12||adaptive.lodFarTrees!==1)throw Error('adaptive vegetation accounting');
if(!calls.some(c=>c[0]==='drawArraysInstanced'&&c[3]===36&&c[4]===1))throw Error('far draw not reduced');
console.log('OK renderer: adaptive distant trees 36 -> 12 submitted triangles');

// Actual submission path: the same geometry and two material ranges are
// shared by repeated actors. Nearest budget is applied before grouping.
const re=new Renderer(canvas,null);
re.setAtlas({width:1280,height:420},{cols:64,tile:16,pad:2,pitch:20,width:1280,height:420});
const em={vertices:new Float32Array(72*6),singleCount:36,twoSidedCount:36,radius:1};
re.setEntityModel('test:a',em,{width:16,height:16});
re.setEntityModel('test:b',em,{width:16,height:16});
const actors=Array.from({length:140},(_,i)=>({id:i%2?'test:a':'test:b',x:8+(i%10)*.1,y:80,z:4-(i/10),yaw:i*10}));
const ec={x:8,y:80,z:8,yaw:0,pitch:0};
const separate=re.render(ec,{far:200,entities:actors,force:true,entityInstanced:false});
calls.length=0;
const grouped=re.render(ec,{far:200,entities:actors,force:true});
if(separate.entityCount!==128||grouped.entityCount!==128||grouped.entityDraws!==4||separate.entityDraws!==256||
   grouped.entityTriangles!==separate.entityTriangles||grouped.entityInstanceUploadBytes!==128*24)throw Error('entity instancing accounting');
if(calls.filter(c=>c[0]==='drawArraysInstanced').length!==4)throw Error('entity instancing actual calls');
const {packActorInstance}=await import('../web/entity_models.js');
const instance=new Float32Array(6);
packActorInstance(instance,0,{x:24000001.25,y:70,z:-24000002.5,yaw:0},24000000,-24000000,1);
if(instance[0]!==1.25||instance[2]!==-2.5||instance[3]!==-1)throw Error('entity floating origin');
console.log('OK entity renderer: nearest budget, shared instances, material ranges and floating origin');
