import assert from 'node:assert/strict';
import {blockEmission,buildLightField,lightShade} from '../web/lighting.js';
assert.equal(blockEmission('minecraft:torch'),14);
assert.equal(blockEmission('minecraft:redstone_lamp',{lit:0}),0);
assert.equal(blockEmission('minecraft:redstone_lamp',{lit:1}),15);
assert.equal(blockEmission('minecraft:campfire',{extinguished:1}),0);
assert.equal(blockEmission('minecraft:light_block',{block_light_level:7}),7);
assert.equal(blockEmission('minecraft:red_candle',{lit:true,candles:3}),12);
assert.equal(lightShade(255,15),255);
const map=new Map(),key=(x,y,z)=>[x,y,z].join(',');
const at=(x,y,z)=>map.get(key(x,y,z))||0;
const ctx={at,full:[0,1,0,0],emission:[0,0,14,0]};
let field=buildLightField(ctx,true,0,15);
assert.equal(field.skyAt(8,0,8),15);
assert.equal(buildLightField(ctx,false,0,15).at(8,0,8),0);
for(let x=-1;x<=16;x++)for(let z=-1;z<=16;z++)map.set(key(x,10,z),65537);
for(let y=0;y<=9;y++)for(let z=-1;z<=16;z++)map.set(key(8,y,z),65537);
map.set(key(3,3,3),65538);
field=buildLightField(ctx,true,0,15);
assert.equal(field.skyAt(3,3,3),0);
assert.equal(field.blockAt(3,3,3),14);
assert.equal(field.blockAt(4,3,3),13);
assert.equal(field.blockAt(7,3,3),10);
assert.equal(field.blockAt(9,3,3),0); // complete opaque partition
map.set(key(-1,3,3),65538); // emitter in adjacent chunk's perimeter
field=buildLightField(ctx,false,0,15);
assert.equal(field.blockAt(0,3,3),13);
map.clear();map.set(key(2,14,2),(2<<16)|3);
field=buildLightField(ctx,true,0,15);
assert.equal(field.skyAt(2,14,2),14);
assert.equal(field.skyAt(2,13,2),14);
console.log('OK light: emitters, sky, shadow, attenuation, walls, halo and dimensions');

assert.equal(blockEmission('minecraft:seaLantern'),15);
