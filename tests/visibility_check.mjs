import assert from 'node:assert/strict';
import { sectionLinks } from '../web/visibility.js';
const full = [0,1];
const codes = new Uint16Array(4096).fill(1);
const out = new Uint8Array(6);
const at = (x,y,z) => y*256+z*16+x;
// Two isolated tunnels opening on opposite faces, no other openings.
for (let x=0;x<7;x++) codes[at(x,8,8)]=0;
for (let x=9;x<16;x++) codes[at(x,8,8)]=0;
sectionLinks(codes,0,full,60,out);
assert.deepEqual([...out],[1,2,0,0,0,0]);
// Open the partition and verify both directions.
codes[at(7,8,8)]=0; codes[at(8,8,8)]=0;
sectionLinks(codes,0,full,60,out);
assert.deepEqual([...out],[3,3,0,0,0,0]);
codes.fill(0);
sectionLinks(codes,0,full,0,out);
assert.deepEqual([...out],[63,63,63,63,63,63]);
codes.fill(1);
sectionLinks(codes,0,full,63,out);
assert.deepEqual([...out],[0,0,0,0,0,0]);
console.log('OK visibility: split tunnel, connected tunnel, air and solid');
