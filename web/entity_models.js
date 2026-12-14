// Static subset of modern Bedrock cuboid geometry; no animation or Molang.
const vec=(v,n)=>Array.isArray(v)&&v.length===n&&v.every(Number.isFinite);
const zero=[0,0,0],rad=Math.PI/180;
export function rotateAround(p,pivot,r){
  let [x,y,z]=p.map((v,i)=>v-pivot[i]);
  let c=Math.cos(r[0]*rad),s=Math.sin(r[0]*rad);[y,z]=[c*y-s*z,s*y+c*z];
  c=Math.cos(r[1]*rad);s=Math.sin(r[1]*rad);[x,z]=[c*x+s*z,-s*x+c*z];
  c=Math.cos(r[2]*rad);s=Math.sin(r[2]*rad);[x,y]=[c*x-s*y,s*x+c*y];
  return [x+pivot[0],y+pivot[1],z+pivot[2]];
}
export function actorYaw(yaw=0){const a=(180-(Number.isFinite(yaw)?yaw:0))*rad;return [Math.cos(a),Math.sin(a)];}
export function eligibleEntity(e){
  return e&&typeof e.id==='string'&&[e.x,e.y,e.z].every(Number.isFinite)&&!e.baby&&
    (!e.variant||e.variant===0)&&(!e.markVariant||e.markVariant===0);
}
function boxUV(uv,size){
  const [u,v]=uv,[w,h,d]=size;
  return {west:[u,v+d,d,h],north:[u+d,v+d,w,h],east:[u+d+w,v+d,d,h],south:[u+2*d+w,v+d,w,h],
    up:[u+d,v,w,d],down:[u+d+w,v,w,d]};
}
const faces=[
  ['west',[[0,1,0],[0,0,0],[0,0,1],[0,1,1]],.72],
  ['east',[[1,1,1],[1,0,1],[1,0,0],[1,1,0]],.82],
  ['north',[[1,1,0],[1,0,0],[0,0,0],[0,1,0]],.86],
  ['south',[[0,1,1],[0,0,1],[1,0,1],[1,1,1]],.76],
  ['up',[[0,1,0],[0,1,1],[1,1,1],[1,1,0]],1],
  ['down',[[0,0,1],[0,0,0],[1,0,0],[1,0,1]],.60],
];
export function buildEntityMesh(g,twoSidedBones=[],withRig=false){
  const width=g?.description?.texture_width,height=g?.description?.texture_height;
  if(!Number.isFinite(width)||!Number.isFinite(height)||width<=0||height<=0||
     !Array.isArray(g.bones)||g.bones.length>256)throw Error('invalid entity geometry');
  const byName=new Map();
  for(const b of g.bones){
    if(typeof b.name!=='string'||byName.has(b.name)||b.bind_pose_rotation||b.poly_mesh||b.texture_meshes||
       !vec(b.pivot??zero,3)||!vec(b.rotation??zero,3))throw Error('unsupported bone');
    byName.set(b.name,b);
  }
  const chains=new Map();
  function chain(b,seen=new Set()){
    if(chains.has(b.name))return chains.get(b.name);
    if(seen.has(b.name))throw Error('cyclic bone hierarchy');
    seen.add(b.name);
    let path=[b];
    if(b.parent){const parent=byName.get(b.parent);if(!parent)throw Error('missing parent');path=path.concat(chain(parent,seen));}
    seen.delete(b.name);chains.set(b.name,path);return path;
  }
  if(!Array.isArray(twoSidedBones)||twoSidedBones.length>256||twoSidedBones.some(p=>typeof p!=='string'||!p.length||p.slice(0,-1).includes('*')))throw Error('invalid two-sided bone patterns');
  const vertices=[],doubleSided=[],rest=[],restDouble=[],boneIds=[],boneIdsDouble=[];
  const ids=new Map(g.bones.map((b,i)=>[b.name,i]));
  let radius=0,rigRadius=0,cubes=0;
  for(const b of g.bones){
    const bones=chain(b);
    const two=twoSidedBones.some(p=>p.endsWith('*')?b.name.startsWith(p.slice(0,-1)):b.name===p);
    const target=two?doubleSided:vertices,rawTarget=two?restDouble:rest,idTarget=two?boneIdsDouble:boneIds;
    for(const c of b.cubes||[]){
      if(++cubes>2048||!vec(c.origin,3)||!vec(c.size,3)||c.size.some(v=>v<0)||
        !vec(c.rotation??zero,3)||c.pivot&&!vec(c.pivot,3))throw Error('invalid entity cube');
      const inf=c.inflate??b.inflate??0;
      if(!Number.isFinite(inf)||c.size.some(v=>v+2*inf<0))throw Error('invalid cube inflate');
      const pivot=c.pivot??c.origin.map((v,i)=>v+c.size[i]/2);
      const uv=vec(c.uv,2)?boxUV(c.uv,c.size):c.uv;
      if(!uv||typeof uv!=='object')throw Error('missing cube UV');
      const mirror=c.mirror??b.mirror??false;
      for(const [name,corners,shade] of faces){
        const source=mirror&&name==='east'?'west':mirror&&name==='west'?'east':name;
        const entry=uv[source];if(entry===undefined)continue;
        const rect=Array.isArray(entry)?entry:[...(entry.uv||[]),...(entry.uv_size||[])];
        if(!vec(rect,4))throw Error('unsupported per-face UV');
        const [u,v,w,h]=rect;
        const tex=[[u,v],[u,v+h],[u+w,v+h],[u+w,v]];
        const rawPoints=[];
        const points=corners.map(corner=>{
          let p=corner.map((t,i)=>c.origin[i]-inf+t*(c.size[i]+2*inf));
          p=rotateAround(p,pivot,c.rotation??zero);
          if(withRig){rawPoints.push(p);rigRadius=Math.max(rigRadius,(Math.hypot(...p)+bones.reduce((n,b)=>n+2*Math.hypot(...(b.pivot??zero)),0))/16);}
          for(const bone of bones)p=rotateAround(p,bone.pivot??zero,bone.rotation??zero);
          p=p.map(v=>v/16);radius=Math.max(radius,Math.hypot(...p));return p;
        });
        for(const k of [0,1,2,0,2,3]){
          const t=tex[mirror?3-k:k];
          target.push(...points[k],t[0]/width,t[1]/height,shade);
          if(withRig){rawTarget.push(...rawPoints[k]);idTarget.push(ids.get(b.name));}
        }
      }
    }
  }
  if(!vertices.length&&!doubleSided.length)throw Error('empty entity model');
  const mesh={vertices:new Float32Array(vertices.concat(doubleSided)),singleCount:vertices.length/6,twoSidedCount:doubleSided.length/6,radius,cubes,width,height};
  if(withRig&&g.bones.length<=64&&mesh.vertices.length/6<=8192){
    mesh.rig={bones:g.bones.map(b=>({name:b.name,pivot:b.pivot??zero,rotation:b.rotation??zero,chain:chain(b).map(p=>ids.get(p.name))})),
      positions:new Float32Array(rest.concat(restDouble)),indices:new Uint8Array(boneIds.concat(boneIdsDouble)),radius:rigRadius};
  }
  return mesh;
}
export function loadEntityImage(src){
  if(typeof src!=='string'||!src.startsWith('data:image/png;base64,')||src.length>4*1024*1024)
    return Promise.reject(Error('invalid embedded entity texture'));
  return new Promise((resolve,reject)=>{const img=new Image();img.onload=()=>resolve(img);img.onerror=()=>reject(Error('invalid PNG'));img.src=src;});
}

// One compact record per actor, in the renderer's floating-origin space.
export const ENTITY_INSTANCE_FLOATS=6, MAX_ENTITY_INSTANCES=128;
export function packActorInstance(out,index,e,originX,originZ,scale){
  const [c,s]=actorYaw(e.yaw);
  out.set([e.x-originX,e.y,e.z-originZ,c,s,scale],index*ENTITY_INSTANCE_FLOATS);
}

// Rigid skeletal deformation in model space. Build affine transforms once per
// bone, then update only positions; UV and shade remain unchanged.
export function boneTransforms(rig,channels){
  if(!rig||rig.bones.length>64)throw Error('invalid entity rig');
  return rig.bones.map(b=>{
    function point(p){
      for(const i of b.chain){
        const parent=rig.bones[i],row=Object.hasOwn(channels,parent.name)?channels[parent.name]:null;
        const delta=Array.isArray(row)?row:row?.rotation??zero;
        const scale=row?.scale??[1,1,1],offset=row?.position??zero;
        // Local scale about the bone pivot, then rotation, then translation;
        // the parent transformation moves the complete child subtree.
        p=p.map((v,j)=>parent.pivot[j]+(v-parent.pivot[j])*scale[j]);
        p=rotateAround(p,parent.pivot,parent.rotation.map((v,j)=>v+delta[j]));
        p=p.map((v,j)=>v+offset[j]);
      }
      return p.map(v=>v/16);
    }
    const o=point(zero),x=point([1,0,0]),y=point([0,1,0]),z=point([0,0,1]);
    return [o,x.map((v,i)=>v-o[i]),y.map((v,i)=>v-o[i]),z.map((v,i)=>v-o[i])];
  });
}
export function poseEntityMesh(mesh,channels,out){
  const rig=mesh.rig;
  if(!rig||out.length!==mesh.vertices.length)throw Error('invalid entity rig');
  const transforms=boneTransforms(rig,channels);
  for(let i=0;i<rig.indices.length;i++){
    const [o,x,y,z]=transforms[rig.indices[i]],j=i*3,k=i*6;
    const a=rig.positions[j],b=rig.positions[j+1],c=rig.positions[j+2];
    for(let t=0;t<3;t++){
      const v=o[t]+a*x[t]+b*y[t]+c*z[t];
      if(!Number.isFinite(v)||Math.abs(v)>1e5)throw Error('posed vertex outside supported range');
      out[k+t]=v;
    }
  }
  return out;
}

// Three affine rows (48 bytes/bone); all positions are still in model pixels.
export function bonePalette(rig,channels){
  const transforms=boneTransforms(rig,channels),out=new Float32Array(transforms.length*12);
  transforms.forEach(([o,x,y,z],i)=>{
    for(let j=0;j<3;j++)out.set([x[j],y[j],z[j],o[j]],i*12+j*4);
  });
  if(!out.every(Number.isFinite))throw Error('invalid bone palette');
  return out;
}
export function rigVertexData(rig){
  const out=new Float32Array(rig.indices.length*4);
  for(let i=0;i<rig.indices.length;i++)out.set([rig.positions[3*i],rig.positions[3*i+1],rig.positions[3*i+2],rig.indices[i]],i*4);
  return out;
}
export function rigBoxes(rig){
  const boxes=Array.from({length:rig.bones.length},()=>null);
  for(let i=0;i<rig.indices.length;i++){
    const p=rig.positions.subarray(3*i,3*i+3),id=rig.indices[i];
    const b=boxes[id]??(boxes[id]=[Array.from(p),Array.from(p)]);
    for(let j=0;j<3;j++){b[0][j]=Math.min(b[0][j],p[j]);b[1][j]=Math.max(b[1][j],p[j]);}
  }
  return boxes;
}
export function paletteRadius(boxes,rows){
  let radius=0;
  for(let i=0;i<boxes.length;i++){
    const b=boxes[i];if(!b)continue;
    for(let k=0;k<8;k++){
      const x=b[k&1][0],y=b[(k>>1)&1][1],z=b[(k>>2)&1][2],p=[];
      for(let j=0;j<3;j++){
        const o=i*12+j*4,v=rows[o]*x+rows[o+1]*y+rows[o+2]*z+rows[o+3];
        if(!Number.isFinite(v)||Math.abs(v)>1e5)throw Error('posed vertex outside supported range');
        p.push(v);
      }
      radius=Math.max(radius,Math.hypot(...p));
    }
  }
  return radius+1e-4;
}
