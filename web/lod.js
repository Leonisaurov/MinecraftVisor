// One 64-block tile contains 4x4 chunks; each has 4x4 cells.
// Each cell has four vertices, six indices, and one flat material.
export const INDICES_PER_CHUNK=96;
const SURFACE_INDICES=16*INDICES_PER_CHUNK, SURFACE_VERTICES=1024;
const EDGE_INDICES=24, SKIRT_DEPTH=8;
// Each chunk contributes 4 sides of 4 segments. The top vertices already
// belong to the surface; add only two lower vertices per segment.
function* edgeSegments(){
  for(let chunk=0;chunk<16;chunk++)for(let side=0;side<4;side++)for(let k=0;k<4;k++){
    const i=side===0?0:side===1?3:k,j=side===2?0:side===3?3:k;
    const cell=(chunk*16+i*4+j)*4;
    const pair=[[0,1],[3,2],[0,3],[1,2]][side];
    yield [cell+pair[0],cell+pair[1]];
  }
}
export function lodIndices(){
  const indices=new Uint16Array(SURFACE_INDICES+16*4*EDGE_INDICES);
  for(let i=0;i<256;i++)indices.set([4*i,4*i+1,4*i+2,4*i,4*i+2,4*i+3],i*6);
  let i=0;
  for(const [a,b] of edgeSegments()){
    const c=SURFACE_VERTICES+2*i,d=c+1;
    indices.set([a,b,d,a,d,c],SURFACE_INDICES+i*6);i++;
  }
  return indices;
}
export function lodSkirtRuns(tx,tz,cx,cz,near,far,hasFull=()=>false){
  const runs=[],distance=(x,z)=>Math.max(Math.abs(x-cx),Math.abs(z-cz));
  for(let chunk=0;chunk<16;chunk++){
    const x=tx*4+(chunk>>2),z=tz*4+(chunk&3),d=distance(x,z);
    if(d<=near||d>far||hasFull(x,z))continue;
    for(let side=0;side<4;side++){
      const nx=x+(side===0?-1:side===1?1:0),nz=z+(side===2?-1:side===3?1:0);
      if(distance(nx,nz)>near&&!hasFull(nx,nz))continue;
      const start=SURFACE_INDICES+(chunk*4+side)*EDGE_INDICES;
      const last=runs.at(-1);
      if(last&&last[0]+last[1]===start)last[1]+=EDGE_INDICES;
      else runs.push([start,EDGE_INDICES]);
    }
  }
  return runs;
}
export function lodMask(runs){
  let mask=0;
  for(const [start,count] of runs)for(let i=start/INDICES_PER_CHUNK;i<(start+count)/INDICES_PER_CHUNK;i++)mask|=1<<i;
  return mask>>>0;
}
export function lodRuns(tx,tz,cx,cz,near,far,hasFull=()=>false){
  const runs=[];let start=-1;
  for(let i=0;i<=16;i++){
    const x=tx*4+(i>>2),z=tz*4+(i&3);
    const d=Math.max(Math.abs(x-cx),Math.abs(z-cz));
    const draw=i<16&&d>near&&d<=far&&!hasFull(x,z);
    if(draw&&start<0)start=i;
    if(!draw&&start>=0){runs.push([start*INDICES_PER_CHUNK,(i-start)*INDICES_PER_CHUNK]);start=-1;}
  }
  return runs;
}
// Saved-world surface data has independent greedy rectangles per chunk.
// No geometry is emitted for missing or unreadable columns.
export function buildWorldLodMesh(tile,colors){
  const sides=tile.sides??Array.from({length:16},()=>[]);
  if(tile.kind!=='world-surface'||tile.size!==64||!Array.isArray(tile.patches)||tile.patches.length!==16||
      !Array.isArray(tile.palette)||tile.palette.length>16384||
      tile.patches.some(p=>!Array.isArray(p)||p.length>256)||
      !Array.isArray(sides)||sides.length!==16||sides.some(p=>!Array.isArray(p)||p.length>768))
    throw Error('invalid saved-world LOD tile');
  let n=0,minY=320,maxY=-64;
  const total=tile.patches.reduce((sum,p)=>sum+p.length,0)+sides.reduce((sum,p)=>sum+p.length,0);
  const buffer=new ArrayBuffer(total*64),view=new DataView(buffer),ranges=[],topRanges=[];
  let chunkMask=0;
  for(let k=0;k<16;k++){
    const cx=k>>2,cz=k&3,first=n/64,seen=new Uint8Array(256);
    function quad(points,color,shade=1){
      for(const [x,y,z] of points){
        minY=Math.min(minY,y);maxY=Math.max(maxY,y);
        view.setFloat32(n,cx*16+x,true);view.setFloat32(n+4,y,true);view.setFloat32(n+8,cz*16+z,true);
        for(let j=0;j<3;j++)view.setUint8(n+12+j,Math.round(Math.max(0,Math.min(255,color[j]*shade))));
        view.setUint8(n+15,255);n+=16;
      }
    }
    for(const p of tile.patches[k]){
      if(!Array.isArray(p)||p.length!==6||!p.every(Number.isInteger))throw Error('invalid world surface patch');
      const [x,z,w,d,y,mat]=p;
      if(x<0||z<0||w<1||d<1||x+w>16||z+d>16||y< -63||y>320||mat<0||mat>=tile.palette.length)
        throw Error('world surface patch outside chunk');
      for(let a=x;a<x+w;a++)for(let b=z;b<z+d;b++){
        const i=a*16+b;if(seen[i])throw Error('overlapping world surface patches');seen[i]=1;
      }
      quad([[x,y,z],[x,y,z+d],[x+w,y,z+d],[x+w,y,z]],colors(tile.palette[mat],0)||[128,128,128]);
    }
    topRanges.push([first*6,(n/64-first)*6]);
    for(const p of sides[k]){
      if(!Array.isArray(p)||![6,7].includes(p.length)||!p.every(Number.isInteger))throw Error('invalid world side patch');
      const [x,z,face,lo,hi]=p,span=p.length===7?p[5]:1,mat=p.at(-1);
      if(x<0||x>=16||z<0||z>=16||face<0||face>3||lo< -64||hi>320||lo>=hi||hi-lo>8||span<1||(face<2?z:x)+span>16||mat<0||mat>=tile.palette.length)
        throw Error('world side patch outside chunk');
      const points=[
        [[x,lo,z],[x,lo,z+span],[x,hi,z+span],[x,hi,z]],
        [[x+1,lo,z+span],[x+1,lo,z],[x+1,hi,z],[x+1,hi,z+span]],
        [[x+span,lo,z],[x,lo,z],[x,hi,z],[x+span,hi,z]],
        [[x,lo,z+1],[x+span,lo,z+1],[x+span,hi,z+1],[x,hi,z+1]]
      ][face];
      quad(points,colors(tile.palette[mat],1)||[128,128,128],[.72,.8,.86,.76][face]);
    }
    ranges.push([first*6,(n/64-first)*6]);
    if(n/64>first)chunkMask|=1<<k;
  }
  return {buffer,minY:total?minY:0,maxY:total?maxY:0,ranges,topRanges,chunkMask,quads:total,world:true};
}
export function worldLodRuns(ranges,mask){
  const runs=[];
  for(let i=0;i<16;i++)if(mask&(1<<i)){
    const [start,count]=ranges[i];
    if(!count)continue;
    const prev=runs.at(-1);
    if(prev&&prev[0]+prev[1]===start)prev[1]+=count;
    else runs.push([start,count]);
  }
  return runs;
}
export function buildLodMesh(tile,colors){
  if(tile.kind==='world-surface')return buildWorldLodMesh(tile,colors);
  if(tile.step!==4||tile.size!==64||tile.heights?.length!==289||tile.materials?.length!==256||
      !tile.heights.every(y=>Number.isFinite(y)&&y>=-64&&y<=320))throw Error('invalid LOD tile');
  const buffer=new ArrayBuffer((SURFACE_VERTICES+512)*16),view=new DataView(buffer);
  let n=0;
  const h=(x,z)=>tile.heights[x*17+z];
  for(let cx=0;cx<4;cx++)for(let cz=0;cz<4;cz++)
    for(let i=0;i<4;i++)for(let j=0;j<4;j++){
      const x=cx*4+i,z=cz*4+j;
      const c=colors(tile.palette[tile.materials[x*16+z]])||[128,128,128];
      // Winding CCW when viewed from above; shared edge heights are identical.
      const pts=[[x,z],[x,z+1],[x+1,z+1],[x+1,z]];
      const shade=Math.max(.72,Math.min(1.08,1+((h(x,z)-h(x+1,z))+(h(x,z)-h(x,z+1)))*.025));
      for(const [a,b] of pts){
        view.setFloat32(n,a*4,true);view.setFloat32(n+4,h(a,b),true);view.setFloat32(n+8,b*4,true);
        for(let k=0;k<3;k++)view.setUint8(n+12+k,Math.round(Math.min(255,c[k]*shade)));
        view.setUint8(n+15,255);n+=16;
      }
    }
  const bytes=new Uint8Array(buffer);
  for(const pair of edgeSegments())for(const index of pair){
    bytes.set(bytes.subarray(index*16,index*16+16),n);
    view.setFloat32(n+4,view.getFloat32(n+4,true)-SKIRT_DEPTH,true);
    for(let k=0;k<3;k++)view.setUint8(n+12+k,Math.round(view.getUint8(n+12+k)*.82));
    n+=16;
  }
  return {buffer,minY:Math.min(...tile.heights)-SKIRT_DEPTH,maxY:Math.max(...tile.heights)};
}
// Shared unit cube, position plus face shading. Instanced boxes are a
// simplified silhouette, not a replacement for the full leaf geometry.
export function lodCube(){
  const faces=[
    [[[0,0,0],[0,0,1],[0,1,1],[0,1,0]],.72],
    [[[1,0,0],[1,1,0],[1,1,1],[1,0,1]],.8],
    [[[0,0,0],[1,0,0],[1,0,1],[0,0,1]],.58],
    [[[0,1,0],[0,1,1],[1,1,1],[1,1,0]],1],
    [[[0,0,0],[0,1,0],[1,1,0],[1,0,0]],.86],
    [[[0,0,1],[1,0,1],[1,1,1],[0,1,1]],.76],
  ];
  return new Float32Array(faces.flatMap(([p,shade])=>[0,1,2,0,2,3].flatMap(i=>[...p[i],shade])));
}
export const TREE_STRIDE=24;
// A tile switches to a single canopy box only when its nearest chunk is far.
export function lodTreeTier(tx,tz,cx,cz,near){
  const dx=Math.max(tx*4-cx,0,cx-(tx*4+3));
  const dz=Math.max(tz*4-cz,0,cz-(tz*4+3));
  return Math.max(dx,dz)>near+8 ? 1 : 0;
}
export function buildLodVegetation(tile,colors){
  const features=tile.features||[];
  if(!Array.isArray(features)||features.length>4096)throw Error('invalid LOD features');
  const buffer=new ArrayBuffer(features.length*TREE_STRIDE),v=new DataView(buffer);
  let offset=0,maxY=-Infinity;
  const rgb=(c)=>c.map(n=>Math.round(Math.max(0,Math.min(255,n))));
  for(const f of features){
    if(!Array.isArray(f)||f.length!==6||!f.every(Number.isInteger))throw Error('invalid LOD feature');
    const [x,z,y,h,log,leaf]=f;
    if(x<2||x>61||z<2||z>61||x%16<2||x%16>13||z%16<2||z%16>13||y<0||y>320||h<2||h>6)throw Error('LOD feature out of bounds');
    const chunk=(x>>4)*4+(z>>4);
    v.setFloat32(offset,x,true);v.setFloat32(offset+4,y,true);v.setFloat32(offset+8,z,true);
    const trunk=rgb(colors(tile.palette[log])||[90,70,50]);
    const crown=leaf?rgb(colors(tile.palette[leaf])||[50,100,35]):trunk;
    [h,chunk,leaf?1:0,0,...trunk,255,...crown,255].forEach((n,i)=>v.setUint8(offset+12+i,n));
    offset+=TREE_STRIDE;maxY=Math.max(maxY,y+h+(leaf?1:0));
  }
  return {buffer,count:features.length,features:features.length,maxY};
}
export function atlasColors(image,meta,appearance){
  const canvas=document.createElement('canvas');canvas.width=image.width;canvas.height=image.height;
  const ctx=canvas.getContext('2d',{willReadFrequently:true});ctx.drawImage(image,0,0);
  const cache=new Map();
  return (material,face=0)=>{
    const name=typeof material==='object'?material.name:material;
    const states=typeof material==='object'?material.states:{};
    const key=JSON.stringify([name,states,face]);
    if(cache.has(key))return cache.get(key);
    const a=appearance(name||'minecraft:stone',states||{}),tile=a.tiles[face];
    const x=tile%meta.cols*meta.pitch+meta.pad,y=Math.floor(tile/meta.cols)*meta.pitch+meta.pad;
    const px=ctx.getImageData(x,y,meta.tile,meta.tile).data;
    let r=0,g=0,b=0,n=0;
    for(let i=0;i<px.length;i+=4)if(px[i+3]>32){r+=px[i];g+=px[i+1];b+=px[i+2];n++;}
    const color=n?[r/n*a.tints[face][0],g/n*a.tints[face][1],b/n*a.tints[face][2]]:[128,128,128];
    cache.set(key,color);return color;
  };
}
// Bounded batches: two HTTP requests, eight tiles per request.
const BATCH_SIZE=8, MAX_BATCHES=2;
export class LodStream {
  constructor(renderer,colors,fetcher=(...args)=>globalThis.fetch(...args)){
    this.renderer=renderer;this.colors=colors;this.fetcher=fetcher;
    this.pending=new Map();this.batches=new Set();this.wanted=new Set();this.failed=new Map();
    this.errors=0;this.lastError=null;this.cancelled=0;this.httpRequests=0;
    this.last='';this.order=[];
  }
  reset(){
    for(const req of this.batches)req.ctl.abort();
    this.batches.clear();this.pending.clear();this.wanted.clear();this.failed.clear();
    this.order=[];this.last='';this.errors=0;this.lastError=null;this.cancelled=0;this.httpRequests=0;
    this.renderer.clearLod();
  }
  update(cx,cz,near,far,nearReady,bounds=null){
    if(!far||far<=near){if(this.last)this.reset();return;}
    const b=bounds&&['minX','minZ','maxX','maxZ'].every(k=>Number.isFinite(bounds[k]))?bounds:null;
    const signature=[cx,cz,near,far,b?.minX,b?.minZ,b?.maxX,b?.maxZ].join(',');
    if(signature!==this.last){
      this.last=signature;const want=[];
      for(let tx=Math.floor((cx-far)/4);tx<=Math.floor((cx+far)/4);tx++)
        for(let tz=Math.floor((cz-far)/4);tz<=Math.floor((cz+far)/4);tz++)
          if((!b||(tx*64<b.maxX&&(tx+1)*64>b.minX&&tz*64<b.maxZ&&(tz+1)*64>b.minZ))&&lodRuns(tx,tz,cx,cz,near,far).length)want.push({tx,tz,key:tx+','+tz});
      want.sort((a,b)=>Math.hypot(a.tx*4+1.5-cx,a.tz*4+1.5-cz)-Math.hypot(b.tx*4+1.5-cx,b.tz*4+1.5-cz));
      this.order=want;this.wanted=new Set(want.map(t=>t.key));
      for(const [k,req] of this.pending)if(!this.wanted.has(k)){this.pending.delete(k);this.cancelled++;}
      for(const req of this.batches)if(!req.tiles.some(t=>this.pending.get(t.key)===req)){
        req.ctl.abort();this.batches.delete(req);
      }
      for(const k of this.renderer.lodTiles.keys())if(!this.wanted.has(k))this.renderer.removeLodTile(k);
      for(const k of this.failed.keys())if(!this.wanted.has(k))this.failed.delete(k);
    }
    if(!nearReady||this.renderer.lodTiles.size===this.wanted.size)return;
    const available=this.order.filter(t=>!this.renderer.lodTiles.has(t.key)&&!this.pending.has(t.key)&&
      (this.failed.get(t.key)||0)<=performance.now());
    while(this.batches.size<MAX_BATCHES&&available.length)this.requestBatch(available.splice(0,BATCH_SIZE));
  }
  requestBatch(tiles){
    const req={tiles,ctl:new AbortController()};
    this.batches.add(req);this.httpRequests++;
    for(const t of tiles)this.pending.set(t.key,req);
    // Fetch is a Web API: don't invoke the raw Window function with LodStream as its receiver.
    const fetcher=this.fetcher;
    Promise.resolve().then(()=>fetcher('/api/lod?tiles='+encodeURIComponent(tiles.map(t=>t.key).join(';')),{signal:req.ctl.signal}))
      .then(r=>{if(!r.ok)throw Error('LOD HTTP '+r.status);return r.json();})
      .then(data=>{
        if(!this.batches.has(req))return;
        if(!Array.isArray(data.tiles))throw Error('invalid LOD batch');
        const byKey=new Map(data.tiles.map(tile=>[tile.tx+','+tile.tz,tile]));
        for(const t of tiles){
          if(this.pending.get(t.key)!==req||!this.wanted.has(t.key))continue;
          const tile=byKey.get(t.key);
          if(!tile||tile.approximate!==true)throw Error('missing LOD tile '+t.key);
          this.renderer.setLodTile(tile,this.colors);this.failed.delete(t.key);
        }
      }).catch(e=>{
        if(!this.batches.has(req))return;
        this.errors++;this.lastError=String(e?.stack||e);
        for(const t of tiles)if(this.pending.get(t.key)===req)this.failed.set(t.key,performance.now()+5000);
      }).finally(()=>{
        this.batches.delete(req);
        for(const t of tiles)if(this.pending.get(t.key)===req)this.pending.delete(t.key);
      });
  }
  stats(){return {...this.renderer.lodStats(),wanted:this.wanted.size,pending:this.pending.size,
    batches:this.batches.size,requests:this.httpRequests,cancelled:this.cancelled,errors:this.errors,lastError:this.lastError};}
}
