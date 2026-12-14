// One 64-block tile contains 4x4 chunks; each has 4x4 cells.
// Each cell has four vertices, six indices, and one flat material.
export const INDICES_PER_CHUNK=96;
export function lodIndices(){
  const indices=new Uint16Array(16*INDICES_PER_CHUNK);
  for(let i=0;i<256;i++)indices.set([4*i,4*i+1,4*i+2,4*i,4*i+2,4*i+3],i*6);
  return indices;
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
export function buildLodMesh(tile,colors){
  if(tile.step!==4||tile.size!==64||tile.heights?.length!==289||tile.materials?.length!==256||
      !tile.heights.every(y=>Number.isFinite(y)&&y>=-64&&y<=320))throw Error('invalid LOD tile');
  const buffer=new ArrayBuffer(256*4*16),view=new DataView(buffer);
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
  return {buffer,minY:Math.min(...tile.heights),maxY:Math.max(...tile.heights)};
}
export function atlasColors(image,meta,appearance){
  const canvas=document.createElement('canvas');canvas.width=image.width;canvas.height=image.height;
  const ctx=canvas.getContext('2d',{willReadFrequently:true});ctx.drawImage(image,0,0);
  const cache=new Map();
  return name=>{
    if(cache.has(name))return cache.get(name);
    const a=appearance(name||'minecraft:stone',{}),tile=a.tiles[0];
    const x=tile%meta.cols*meta.pitch+meta.pad,y=Math.floor(tile/meta.cols)*meta.pitch+meta.pad;
    const px=ctx.getImageData(x,y,meta.tile,meta.tile).data;
    let r=0,g=0,b=0,n=0;
    for(let i=0;i<px.length;i+=4)if(px[i+3]>32){r+=px[i];g+=px[i+1];b+=px[i+2];n++;}
    const color=n?[r/n*a.tints[0][0],g/n*a.tints[0][1],b/n*a.tints[0][2]]:[128,128,128];
    cache.set(name,color);return color;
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
  update(cx,cz,near,far,nearReady){
    if(!far||far<=near){if(this.last)this.reset();return;}
    const signature=[cx,cz,near,far].join(',');
    if(signature!==this.last){
      this.last=signature;const want=[];
      for(let tx=Math.floor((cx-far)/4);tx<=Math.floor((cx+far)/4);tx++)
        for(let tz=Math.floor((cz-far)/4);tz<=Math.floor((cz+far)/4);tz++)
          if(lodRuns(tx,tz,cx,cz,near,far).length)want.push({tx,tz,key:tx+','+tz});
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
