// Sparse perimeter: 16 south/north columns each, 14 on each remaining edge.
// y is relative to Y_MIN; interior queries are rejected rather than aliased.
function perimeterIndex(x,z) {
  if(z===0) return x;
  if(z===15) return 16+x;
  if(x===0) return 32+z-1;
  if(x===15) return 46+z-1;
  return -1;
}
export function makeHalo(ch) {
  const offsets=new Int16Array(ch.occupied.length).fill(-1);
  let count=0;
  for(let s=0;s<ch.occupied.length;s++) if(ch.occupied[s]) offsets[s]=count++;
  const codes=new Uint16Array(count*960);
  for(let y=0;y<ch.occupied.length*16;y++) {
    const block=offsets[y>>4];
    if(block<0) continue;
    const base=block*960+(y&15)*60, src=y*256;
    for(let x=0;x<16;x++){
      codes[base+x]=ch.codes[src+x];
      codes[base+16+x]=ch.codes[src+240+x];
    }
    for(let z=1;z<15;z++){
      codes[base+32+z-1]=ch.codes[src+z*16];
      codes[base+46+z-1]=ch.codes[src+z*16+15];
    }
  }
  return {perimeter:true,offsets,codes,full:ch.full,cover:ch.cover,cat:ch.cat,shapes:ch.shapes,keys:ch.keys,liquidHeights:ch.liquidHeights,emission:ch.emission};
}
export function haloAt(h,x,y,z){
  if(x<0||x>15||z<0||z>15||y<0||y>=h.offsets.length*16) return 0;
  const b=h.offsets[y>>4], p=perimeterIndex(x,z);
  return b<0||p<0 ? 0 : h.codes[b*960+(y&15)*60+p];
}
