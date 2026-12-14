import assert from 'node:assert/strict';
import fs from 'node:fs';
import {buildEntityMesh,rotateAround,actorYaw,eligibleEntity} from '../web/entity_models.js';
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
  const m=buildEntityMesh(model.geometry,model.twoSidedBones);assert.equal(m.cubes,8);
  assert.equal(m.twoSidedCount,72);assert.equal(m.singleCount,216);assert.equal(m.vertices.length,8*36*6);
  assert.ok(m.vertices.every(Number.isFinite));assert.ok(m.radius<2);
  console.log('Original chicken geometry: '+m.cubes+' cubes, '+m.vertices.length/6+' vertices');
}
console.log('OK entity geometry: hierarchy, static rotation, bounds, UV and actor eligibility');
