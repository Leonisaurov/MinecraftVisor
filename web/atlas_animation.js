// Runtime flipbooks: one tile plus padding, three mip levels, no remeshing.
const LIMIT_BYTES=16*1024*1024;
function rgbaFrame(b64,size){
  if(typeof b64!=='string'||b64.length>Math.ceil(size*size*4/3)*4+4)throw Error('invalid animation frame');
  const raw=atob(b64);
  if(raw.length!==size*size*4)throw Error('invalid animation RGBA length');
  return Uint8Array.from(raw,c=>c.charCodeAt(0));
}
export function frameState(track,ms){
  const tick=Math.max(0,Math.floor(ms/50)),step=Math.floor(tick/track.ticks)%track.order.length;
  const a=track.order[step],b=track.order[(step+1)%track.order.length];
  const phase=track.blend&&a!==b?tick%track.ticks:0;
  return {a,b:phase?b:a,phase,key:a+':'+(phase?b:a)+':'+phase};
}
export function tileLevels(frame,size,pad){
  const pitch=size+2*pad;
  const base=new Uint8Array(pitch*pitch*4);
  for(let y=0;y<pitch;y++)for(let x=0;x<pitch;x++){
    const sx=Math.max(0,Math.min(size-1,x-pad)),sy=Math.max(0,Math.min(size-1,y-pad));
    const a=(sy*size+sx)*4,b=(y*pitch+x)*4;
    base.set(frame.subarray(a,a+4),b);
  }
  const levels=[base];
  for(let level=1;level<=2;level++){
    const src=levels[level-1],w=pitch>>(level-1),nextW=w>>1,next=new Uint8Array(nextW*nextW*4);
    for(let y=0;y<nextW;y++)for(let x=0;x<nextW;x++)for(let c=0;c<4;c++){
      const i=(2*y*w+2*x)*4+c;
      next[(y*nextW+x)*4+c]=Math.round((src[i]+src[i+4]+src[i+w*4]+src[i+w*4+4])/4);
    }
    levels.push(next);
  }
  return levels;
}
export class AtlasAnimator{
  constructor(manifest,meta){
    if(manifest?.version!==1||manifest.tileSize!==meta.tile||!Array.isArray(manifest.tracks)||manifest.tracks.length>128)
      throw Error('invalid animation manifest');
    if(meta.pitch!==meta.tile+meta.pad*2||meta.pitch%4||meta.width%4||meta.height%4)throw Error('unaligned atlas');
    const used=new Set();let bytes=0;
    this.meta=meta;this.active=false;this.uploads=0;this.bytes=0;
    this.tracks=manifest.tracks.map(t=>{
      const count=meta.cols*Math.floor(meta.height/meta.pitch);
      if(!Number.isInteger(t.tile)||t.tile<0||t.tile>=count||used.has(t.tile)||
         !Number.isInteger(t.ticks)||t.ticks<1||t.ticks>1200||typeof t.blend!=='boolean'||
         !Array.isArray(t.frames)||t.frames.length<2||t.frames.length>256||
         !Array.isArray(t.order)||t.order.length<1||t.order.length>1024||
         !t.order.every(i=>Number.isInteger(i)&&i>=0&&i<t.frames.length))throw Error('invalid animation track');
      used.add(t.tile);bytes+=t.frames.length*meta.tile*meta.tile*4;
      if(bytes>LIMIT_BYTES)throw Error('animation data limit exceeded');
      return {...t,frames:t.frames.map(f=>rgbaFrame(f,meta.tile)),last:null};
    });
  }
  update(ms,upload){
    if(!Number.isFinite(ms))throw Error('invalid animation clock');
    let changed=0;
    for(const t of this.tracks){
      const state=frameState(t,ms);
      if(t.last===state.key)continue;
      const a=t.frames[state.a],b=t.frames[state.b];
      const f=state.phase?Uint8Array.from(a,(v,i)=>Math.round(v+(b[i]-v)*state.phase/t.ticks)):a;
      const levels=tileLevels(f,this.meta.tile,this.meta.pad);
      upload(t.tile,levels);t.last=state.key;changed++;
      this.uploads++;this.bytes+=levels.reduce((n,v)=>n+v.byteLength,0);this.active=true;
    }
    return changed;
  }
  reset(){for(const t of this.tracks)t.last=null;this.active=false;}
  stats(){return {tracks:this.tracks.length,uploads:this.uploads,bytes:this.bytes,active:this.active};}
}
