import assert from 'node:assert/strict';
import fs from 'node:fs';
import {compileController} from '../web/entity_controller.js';
import {compileRotationClip} from '../web/entity_pose.js';
const clip=n=>compileRotationClip({bones:{head:{position:[n,0,0]}}},['head']);
const clips=new Map([['a',clip(1)],['b',clip(2)],['c',clip(3)]]);
const data={initial_state:'a',states:{a:{animations:['a'],transitions:[{b:'query.is_resting'},{c:'query.is_resting'}]},b:{animations:['b'],transitions:[{a:'!query.is_resting'}]},c:{animations:['c']}}};
const c=compileController(data,clips);
assert.equal(c.sample(0).head.position[0],1);
assert.equal(c.sample(0,{is_resting:1}).head.position[0],2);assert.equal(c.state,'b');
assert.equal(c.sample(1,{is_resting:0}).head.position[0],1);assert.equal(c.state,'a');
c.sample(2,{is_resting:1});c.reset();assert.equal(c.state,'a');
assert.throws(()=>compileController({...data,initial_state:'bad'},clips));
assert.throws(()=>compileController({states:{default:{on_entry:['a=1']}}},clips));
if(process.argv.includes('--imported')){
  const [m]=JSON.parse(fs.readFileSync(new URL('../web/assets/entity-models.json',import.meta.url))).models;
  const names=m.geometry.bones.map(b=>b.name),p=m.previewController;
  const bat=compileController(p.data,new Map(Object.entries(p.clips).map(([a,d])=>[a,compileRotationClip(d,names)])));
  assert.equal(bat.state,'flying');assert.equal(bat.sample(0).rightWing.rotation[1],85);
  assert.equal(bat.sample(.125).rightWing.rotation[1],-55);
  const rest=bat.sample(.2,{is_resting:1,target_y_rotation:30});
  assert.equal(bat.state,'resting');assert.deepEqual(rest.Head.rotation,[0,150,180]);
  assert.deepEqual(rest.body.position,[0,.3,0]);
  assert.equal(bat.sample(.3,{is_resting:0}).rightWing.rotation[1],85);
  assert.equal(bat.state,'flying');console.log('Original bat controller PASS: flying -> resting -> flying');
}
console.log('OK controller states, ordered transitions, reset and validation');
