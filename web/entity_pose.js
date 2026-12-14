// Explicit, restricted skeletal clip evaluator. Never execute pack strings.
const n='[+-]?(?:\\d+(?:\\.\\d*)?|\\.\\d+)(?:[eE][+-]?\\d+)?';
const wave=new RegExp('^math\\.(cos|sin)\\(query\\.anim_time\\s*\\*\\s*('+n+')\\)\\s*\\*\\s*('+n+')$');
const valid=x=>Number.isFinite(x)&&Math.abs(x)<=1e6;
function component(v){
  if(valid(v))return ()=>v;
  if(typeof v!=='string'||v.length>160)throw Error('unsupported rotation value');
  const m=wave.exec(v.trim());
  if(!m||!valid(Number(m[2]))||!valid(Number(m[3])))throw Error('unsupported animation expression');
  const trig=Math[m[1]],frequency=Number(m[2]),amplitude=Number(m[3]);
  return t=>trig(t*frequency*Math.PI/180)*amplitude;
}
const channels=['rotation','position','scale'];
const axisLimit=(kind,x)=>Number.isFinite(x)&&(kind==='scale'?x>=0&&x<=16:Math.abs(x)<=1e6);
function values(v,kind){
  if(kind==='scale'&&typeof v==='number')v=[v,v,v];
  if(!Array.isArray(v)||v.length!==3)throw Error('channel must have three axes');
  return v;
}
function vector(v,kind){
  const parts=values(v,kind).map(x=>{
    if(kind==='scale'&&!axisLimit(kind,x))throw Error('unsupported scale');
    return component(x);
  });
  return t=>parts.map(f=>f(t));
}
function track(v,kind){
  if(Array.isArray(v)||(kind==='scale'&&typeof v==='number'))return {sample:vector(v,kind),end:0};
  if(!v||typeof v!=='object')throw Error('invalid rotation track');
  const keys=Object.entries(v).map(([t,p])=>[Number(t),values(p,kind)]).sort((a,b)=>a[0]-b[0]);
  if(!keys.length||keys.length>1024||keys.some(([t,p],i)=>!valid(t)||t<0||i&&t===keys[i-1][0]||!Array.isArray(p)||p.length!==3||!p.every(x=>axisLimit(kind,x))))
    throw Error('unsupported rotation keyframe');
  return {end:keys.at(-1)[0],sample:t=>{
    if(t<=keys[0][0])return keys[0][1].slice();
    for(let i=1;i<keys.length;i++)if(t<=keys[i][0]){
      const [a,p]=keys[i-1],[b,q]=keys[i],f=(t-a)/(b-a);
      return p.map((x,k)=>x+(q[k]-x)*f);
    }
    return keys.at(-1)[1].slice();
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
  return {clock:data.anim_time_update?'distance':'time',sample(t){
    if(!valid(t)||t<0)throw Error('invalid animation clock value');
    if(length>0)t=data.loop?t%length:Math.min(t,length);
    const result=Object.create(null);
    for(const [name,row] of tracks){
      // Preserve the established rotation-only API for existing clients.
      if(Object.keys(row).length===1&&row.rotation)result[name]=row.rotation.sample(t);
      else result[name]=Object.fromEntries(Object.entries(row).map(([k,tr])=>[k,tr.sample(t)]));
    }
    return result;
  }};
}
