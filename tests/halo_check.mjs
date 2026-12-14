import assert from 'node:assert/strict';
import {makeHalo,haloAt} from '../web/halo.js';
const occupied=new Uint8Array(24); occupied[0]=occupied[4]=occupied[23]=1;
const codes=new Uint16Array(24*4096);
for(let y=0;y<384;y++) if(occupied[y>>4]) for(let z=0;z<16;z++) for(let x=0;x<16;x++)
  codes[y*256+z*16+x]=(y*173+z*17+x)%65535;
const h=makeHalo({occupied,codes,full:[],cover:[],cat:[],shapes:[],keys:[]});
assert.equal(h.codes.byteLength,3*1920);
for(let y=0;y<384;y++) for(let z=0;z<16;z++) for(let x=0;x<16;x++)
  assert.equal(haloAt(h,x,y,z), x===0||x===15||z===0||z===15 ? codes[y*256+z*16+x]:0);
assert.equal(haloAt(h,0,-1,0),0);
assert.equal(haloAt(h,0,384,0),0);
console.log('OK sparse halo: all perimeter coordinates, sparse sections, corners and bounds');
