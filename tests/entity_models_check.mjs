import assert from 'node:assert/strict';
import fs from 'node:fs';
import {buildEntityMesh,rotateAround,actorYaw,eligibleEntity,poseEntityMesh,bonePalette,rigVertexData,rigBoxes,paletteRadius} from '../web/entity_models.js';
import {compileRotationClip,mixClips} from '../web/entity_pose.js';
const near=(a,b)=>assert.ok(Math.abs(a-b)<1e-6,`${a} != ${b}`);
const geom={description:{texture_width:32,texture_height:32},bones:[
  {name:'parent',pivot:[0,0,0],rotation:[0,0,90]},
  {name:'child',parent:'parent',pivot:[0,0,0],cubes:[{origin:[0,0,0],size:[16,8,4],uv:[0,0]}]}]};
const mesh=buildEntityMesh(geom);
assert.equal(mesh.vertices.length,36*6);
const double=buildEntityMesh(geom,['child']);assert.equal(double.singleCount,0);assert.equal(double.twoSidedCount,36);
assert.deepEqual(double.vertices,mesh.vertices);
near(mesh.vertices[0],-.5);near(mesh.vertices[1],0);
near(rotateAround([1,0,0],[0,0,0],[0,90,0])[2],-1);
near(actorYaw(0)[0],-1);near(actorYaw(90)[1],1);
assert.ok(eligibleEntity({id:'x',x:0,y:0,z:0}));assert.ok(!eligibleEntity({id:'x',x:0,y:0,z:0,baby:true}));
assert.throws(()=>buildEntityMesh({...geom,bones:[{name:'a',parent:'b'},{name:'b',parent:'a'}]}));
if(process.argv.includes('--imported')){
  const data=JSON.parse(fs.readFileSync(new URL('../web/assets/entity-models.json',import.meta.url)));
  assert.equal(data.models.length,1);
  const model=data.models[0];assert.equal(model.id,'minecraft:chicken');
  const m=buildEntityMesh(model.geometry,model.twoSidedBones,true);assert.equal(m.cubes,8);
  assert.equal(m.twoSidedCount,72);assert.equal(m.singleCount,216);assert.equal(m.vertices.length,8*36*6);
  assert.ok(m.vertices.every(Number.isFinite));assert.ok(m.radius<2);
  const clip=compileRotationClip(model.previewAnimation.data,model.geometry.bones.map(b=>b.name));
  assert.equal(clip.clock,'distance');near(clip.sample(0).leg0[0],80);near(clip.sample(0).leg1[0],-80);
  near(clip.sample(90/38.17).leg0[0],0);
  const posed=poseEntityMesh(m,clip.sample(0),m.vertices.slice());assert.notDeepEqual(posed,m.vertices);
  for(let i=0;i<posed.length;i++)if(i%6>=3)assert.equal(posed[i],m.vertices[i]);
  console.log('Original chicken geometry: '+m.cubes+' cubes, '+m.vertices.length/6+' vertices');
}
console.log('OK entity geometry: hierarchy, static rotation, bounds, UV and actor eligibility');

const rig=buildEntityMesh(geom,[],true),out=rig.vertices.slice();
poseEntityMesh(rig,{child:[0,0,90]},out);
near(out[0],0);near(out[1],-.5);
assert.equal(out[3],rig.vertices[3]);
const clip=compileRotationClip({loop:true,animation_length:2,bones:{child:{rotation:{'0':[0,0,0],'2':[0,90,0]}}}},['child']);
near(clip.sample(1).child[1],45);near(clip.sample(3).child[1],45);
assert.throws(()=>compileRotationClip({bones:{child:{rotation:['globalThis.alert(1)',0,0]}}},['child']));
assert.throws(()=>compileRotationClip({bones:{child:{visibility:1}}},['child']));
console.log('OK entity skeletal preview: original expression subset, hierarchy and linear keyframes');

// Transform order and parent inheritance: child point [0,8,0] first
// scales around the origin, then translates, then inherits parent's rotation.
const trs=compileRotationClip({animation_length:2,bones:{child:{position:{'0':[0,0,0],'2':[8,0,0]},scale:{'0':1,'2':2}}}},['child']);
const sample=trs.sample(1);near(sample.child.position[0],4);near(sample.child.scale[0],1.5);
poseEntityMesh(rig,sample,out);near(out[0],-.75);near(out[1],.25);
for(let i=0;i<out.length;i++)if(i%6>=3)assert.equal(out[i],rig.vertices[i]);
assert.throws(()=>compileRotationClip({bones:{child:{scale:-1}}},['child']));
assert.throws(()=>compileRotationClip({bones:{child:{scale:99}}},['child']));
assert.throws(()=>compileRotationClip({bones:{child:{scale:['query.foo',1,1]}}},['child']));
console.log('OK TRS: scalar scale, numeric keyframes, parent rotation, UV preservation and bounded values');

const rows=bonePalette(rig.rig,sample),data=rigVertexData(rig.rig);
assert.equal(rows.byteLength,2*48);
for(let i=0;i<rig.rig.indices.length;i++){
  const [x,y,z,b]=data.subarray(i*4,i*4+4);
  for(let j=0;j<3;j++){
    const k=b*12+j*4;
    near(rows[k]*x+rows[k+1]*y+rows[k+2]*z+rows[k+3],out[i*6+j]);
  }
}
assert.ok(paletteRadius(rigBoxes(rig.rig),rows)>=Math.max(...Array.from({length:out.length/6},(_,i)=>Math.hypot(...out.subarray(i*6,i*6+3)))));
console.log('OK GPU palette: affine rows, source vertex packing and conservative bounds');

const discontinuous=compileRotationClip({bones:{child:{scale:{'0.5':{pre:1,post:2},'1':1}}}},['child']);
near(discontinuous.sample(.49).child.scale[0],1);
near(discontinuous.sample(.5).child.scale[0],2);
near(discontinuous.sample(.75).child.scale[0],1.5);
const wave=compileRotationClip({bones:{child:{rotation:{'0':{post:['180 * (0.2 + 0.07 * math.sin(query.key_frame_lerp_time * 180))',0,0]},'1':{pre:['180 * (0.2 + 0.07 * math.sin(query.key_frame_lerp_time * 180))',0,0]}}}}},['child']);
near(wave.sample(.5).child[0],48.6);
const mixed=mixClips([{clip:trs,weight:.5},{clip:clip,weight:1}]).sample(1);
near(mixed.child.position[0],2);near(mixed.child.scale[0],1.25);near(mixed.child.rotation[1],45);
assert.throws(()=>mixClips([{clip,weight:2}]));
console.log('OK keyframe pre/post, dynamic interpolation and explicit layer stack');
