import assert from 'node:assert/strict';
import fs from 'node:fs';
import {compileMolang} from '../web/molang.js';
import {compileRotationClip} from '../web/entity_pose.js';
const near=(a,b)=>assert.ok(Math.abs(a-b)<1e-6,`${a} != ${b}`);
const run=(s,c={})=>compileMolang(s)(c);
near(run('2+3*4'),14);near(run('-(2+3)*4'),-20);
near(run('Math.cos(Q.anim_time * 90.0f)',{anim_time:1}),0);
near(run('math.lerp(2, 10, .25)'),4);near(run('math.clamp(9,0,1)'),1);
near(run('1 ? 2 : 0 ? 3 : 4'),2);near(run('0 ? 2 : 1 ? 3 : 4'),3);
near(run('0 && (1000000*1000000)'),0);near(run('1 || (1000000*1000000)'),1);
near(run('2<3 && 5!=6'),1);near(run('3/0'),0);
for(const s of ['globalThis.alert(1)','query.unknown','variable.foo','math.constructor(1)','1;2','a=2','1 2','math.sin(1,2)','('.repeat(40)+'1'+')'.repeat(40)]){
  assert.throws(()=>compileMolang(s),undefined,s);
}
assert.throws(()=>run('1000000*1000000'));
if(process.argv[2]){
  const d=JSON.parse(fs.readFileSync(process.argv[2])).animations['animation.sheep.grazing.v2'];
  const c=compileRotationClip(d,['head']);
  near(c.sample(1).head.position[1],-9);
  near(c.sample(1).head.rotation[0],180*(.2+.07*Math.sin(.5*1644.39*Math.PI/180)));
  near(c.sample(.1).head.rotation[0],36);
  near(c.sample(1.9).head.position[1],-4.5);
  near(c.sample(2).head.position[1],0);
  console.log('Original sheep grazing numerical clip PASS');
}
console.log('OK Molang expressions, precedence, short circuit and validation');
