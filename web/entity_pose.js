// Restricted animation evaluator. Never execute arbitrary pack strings.
import {compileMolang} from './molang.js';
const valid=x=>Number.isFinite(x)&&Math.abs(x)<=1e6;
const channels=['rotation','position','scale'];
const axisLimit=(kind,x)=>valid(x)&&(kind!=='scale'||x>=0&&x<=16);
function values(v,kind){
  if(typeof v==='number'||typeof v==='string')v=[v,v,v];
  if(Array.isArray(v)&&v.length===1)v=[v[0],v[0],v[0]];
  if(!Array.isArray(v)||v.length!==3)throw Error('channel must have three axes');
  return v;
}
function vector(v,kind){
  const parts=values(v,kind).map(x=>{
    if(typeof x==='number'){
      if(!axisLimit(kind,x))throw Error('unsupported channel value');
      return ()=>x;
    }
    return compileMolang(x);
  });
  return (t,f=0,ctx={})=>parts.map(fn=>{
    const x=fn({...ctx,anim_time:t,key_frame_lerp_time:f});
    if(!axisLimit(kind,x))throw Error('channel value outside supported range');
    return x;
  });
}
function track(v,kind){
  if(Array.isArray(v)||typeof v==='number'||typeof v==='string'){const fn=vector(v,kind);return {sample:(t,ctx)=>fn(t,0,ctx),end:0};}
  if(!v||typeof v!=='object')throw Error('invalid animation track');
  const keys=Object.entries(v).map(([t,p])=>{
    if(!/^(?:\d+(?:\.\d*)?|\.\d+)$/.test(t))throw Error('invalid key time');
    if(p&&typeof p==='object'&&!Array.isArray(p)){
      if(Object.keys(p).some(k=>!['pre','post','lerp_mode'].includes(k))||p.lerp_mode&&p.lerp_mode!=='linear'||p.pre===undefined&&p.post===undefined)
        throw Error('unsupported keyframe interpolation');
      return [Number(t),vector(p.pre??p.post,kind),vector(p.post??p.pre,kind)];
    }
    const fn=vector(p,kind);return [Number(t),fn,fn];
  }).sort((a,b)=>a[0]-b[0]);
  if(!keys.length||keys.length>1024||keys.some(([t],i)=>!valid(t)||t<0||i&&t===keys[i-1][0]))throw Error('invalid keyframes');
  return {end:keys.at(-1)[0],sample:(t,ctx)=>{
    if(t<keys[0][0])return keys[0][1](t,0,ctx);
    for(let i=1;i<keys.length;i++)if(t<keys[i][0]){
      const [a,,post]=keys[i-1],[b,pre]=keys[i],f=(t-a)/(b-a);
      const p=post(t,f,ctx),q=pre(t,f,ctx);return p.map((x,k)=>x+(q[k]-x)*f);
    }
    return keys.at(-1)[2](t,0,ctx);
  }};
}
export function compileRotationClip(data,boneNames){
  if(!data||typeof data!=='object'||!data.bones||typeof data.bones!=='object'||Array.isArray(data.bones))throw Error('invalid clip');
  if(data.anim_time_update!==undefined&&data.anim_time_update!=='query.modified_distance_moved')throw Error('unsupported animation clock');
  if(data.loop!==undefined&&typeof data.loop!=='boolean')throw Error('unsupported loop');
  if(data.blend_weight!==undefined||data.start_delay!==undefined||data.loop_delay!==undefined||data.override_previous_animation!==undefined)throw Error('unsupported clip blending');
  const names=new Set(boneNames),tracks=new Map();
  for(const [name,b] of Object.entries(data.bones)){
    if(!names.has(name)||!b||typeof b!=='object'||!Object.keys(b).length||Object.keys(b).some(k=>!channels.includes(k)))throw Error('unsupported bone channel '+name);
    tracks.set(name,Object.fromEntries(Object.entries(b).map(([kind,v])=>[kind,track(v,kind)])));
  }
  if(!tracks.size||tracks.size>64)throw Error('unsupported track count');
  const length=data.animation_length??Math.max(0,...[...tracks.values()].flatMap(row=>Object.values(row).map(t=>t.end)));
  if(!valid(length)||length<0)throw Error('invalid animation length');
  return {clock:data.anim_time_update?'distance':'time',sample(t,ctx={}){
    if(!valid(t)||t<0)throw Error('invalid animation clock value');
    if(length>0)t=data.loop?t%length:Math.min(t,length);
    const result=Object.create(null);
    for(const [name,row] of tracks){
      if(Object.keys(row).length===1&&row.rotation)result[name]=row.rotation.sample(t,ctx);
      else result[name]=Object.fromEntries(Object.entries(row).map(([k,tr])=>[k,tr.sample(t,ctx)]));
    }
    return result;
  }};
}
// Explicit preview layer stack. Rotation/position are additive deltas;
// scale is blended from identity and multiplied. No controller execution.
export function mixClips(layers){
  if(!Array.isArray(layers)||!layers.length||layers.length>8||layers.some(l=>typeof l.clip?.sample!=='function'||!Number.isFinite(l.weight)||l.weight<0||l.weight>1))throw Error('invalid preview layers');
  return {clock:'preview',sample(t,ctx={}){
    const result=Object.create(null);
    for(const {clip,weight} of layers){
      if(weight===0)continue;
      for(const [bone,value] of Object.entries(clip.sample(t,ctx))){
        const row=Array.isArray(value)?{rotation:value}:value;
        const dest=result[bone]??(result[bone]=Object.create(null));
        for(const kind of channels){
          if(!row[kind])continue;
          const base=dest[kind]??[kind==='scale'?1:0,kind==='scale'?1:0,kind==='scale'?1:0];
          dest[kind]=base.map((x,i)=>kind==='scale'?x*(1+(row[kind][i]-1)*weight):x+row[kind][i]*weight);
          if(!dest[kind].every(x=>axisLimit(kind,x)))throw Error('mixed channel out of range');
        }
      }
    }
    return result;
  }};
}
