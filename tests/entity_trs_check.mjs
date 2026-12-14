import assert from 'node:assert/strict';
import fs from 'node:fs';
import {buildEntityMesh,poseEntityMesh} from '../web/entity_models.js';
import {compileRotationClip} from '../web/entity_pose.js';
const [model]=JSON.parse(fs.readFileSync(new URL('../web/assets/entity-models.json',import.meta.url))).models;
const mesh=buildEntityMesh(model.geometry,model.twoSidedBones,true);
const clip=compileRotationClip(model.previewAnimation.data,model.geometry.bones.map(b=>b.name));
const out=mesh.vertices.slice();
if(process.argv[2]==='scale'){
  assert.equal(model.id,'minecraft:chicken');
  assert.deepEqual(clip.sample(0).head.scale,[2,2,2]);
  poseEntityMesh(mesh,clip.sample(0),out);
  assert.notDeepEqual(out,mesh.vertices);
  const head=mesh.rig.bones.findIndex(b=>b.name==='head');
  let changed=0;
  for(let i=0;i<mesh.rig.indices.length;i++){
    if(mesh.rig.indices[i]===head){
      if(out[i*6]!==mesh.vertices[i*6])changed++;
    }else if(!mesh.rig.bones[mesh.rig.indices[i]].chain.includes(head)){
      for(let j=0;j<3;j++)assert.ok(Math.abs(out[i*6+j]-mesh.vertices[i*6+j])<1e-6);
    }
  }
  assert.ok(changed>0);
}else{
  assert.equal(model.id,'minecraft:bat');
  assert.equal(mesh.cubes,9);
  assert.deepEqual(clip.sample(.125).Head.position,[0,2,0]);
  assert.deepEqual(clip.sample(.125).rightWing,[0,-55,0]);
  assert.deepEqual(clip.sample(.625).Head.position,[0,2,0]);
  const a=poseEntityMesh(mesh,clip.sample(0),out).slice();
  const b=poseEntityMesh(mesh,clip.sample(.125),out);
  assert.notDeepEqual(a,b);
  assert.ok(b.every(Number.isFinite));
}
for(let i=0;i<out.length;i++)if(i%6>=3)assert.equal(out[i],mesh.vertices[i]);
console.log('Original clip '+model.previewAnimation.id+' verified: '+mesh.cubes+' cubes');
