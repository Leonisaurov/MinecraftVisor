// Experimental reconstruction, not the stored Bedrock light arrays.
// A one-voxel halo is sampled from the same geometry context as the mesher.
const EMITTERS=Object.freeze({
  torch:14,wall_torch:14,lantern:15,soul_torch:10,soul_lantern:10,
  glowstone:15,sea_lantern:15,seaLantern:15,shroomlight:15,jack_o_lantern:15,lit_pumpkin:15,
  lava:15,flowing_lava:15,fire:15,soul_fire:10,magma:3,magma_block:3,
  end_rod:14,beacon:15,lit_furnace:13,lit_blast_furnace:13,lit_smoker:13,
  lit_redstone_lamp:15,lit_redstone_ore:9,lit_deepslate_redstone_ore:9,
  redstone_torch:7,unlit_redstone_torch:0,portal:11,nether_portal:11
});
export function blockEmission(name,states={}){
  const key=String(name).replace(/^minecraft:/,'');states=states||{};
  const get=(k)=>states[k]??states['minecraft:'+k];
  const on=k=>get(k)===true||get(k)===1||get(k)==='true';
  if(key==='redstone_lamp')return on('lit')?15:0;
  if(['furnace','blast_furnace','smoker'].includes(key))return on('lit')?13:0;
  if(key==='campfire'||key==='soul_campfire')return on('extinguished')?0:key==='campfire'?15:10;
  if(key==='light_block'||/^light_block_\d+$/.test(key)){
    const n=Number(get('block_light_level')??key.split('_').at(-1));
    return Number.isFinite(n)?Math.max(0,Math.min(15,n|0)):0;
  }
  if(/^(?:[a-z_]+_)?candle(?:_cake)?$/.test(key))
    return on('lit')?Math.min(12,3*(1+Math.max(0,Number(get('candles'))||0))):0;
  return EMITTERS[key]||0;
}
const MULT=Array.from({length:16},(_,i)=>.12+.88*Math.pow(i/15,1.4));
export function lightMultiplier(level){return MULT[level&15];}
export function lightShade(shade,level){return level===15?shade:Math.round(shade*MULT[level&15]);}
function spread(field,opacity,w,h){
  const stride=w*w,n=field.length,buckets=Array.from({length:16},()=>[]);
  for(let i=0;i<n;i++)if(field[i]>1)buckets[field[i]].push(i);
  // Descending levels: all edges lose at least one, so a node processed
  // at its final level never needs a second expansion.
  for(let level=15;level>1;level--){
    const queue=buckets[level];
    function put(i){
      const next=level-Math.max(1,opacity[i]);
      if(next>field[i]){
        field[i]=next;
        if(next>1)buckets[next].push(i);
      }
    }
    for(const i of queue){
      if(field[i]!==level)continue;
      const x=i%w,z=Math.floor(i/w)%w;
      if(x>0)put(i-1);if(x+1<w)put(i+1);
      if(z>0)put(i-w);if(z+1<w)put(i+w);
      if(i>=stride)put(i-stride);if(i<n-stride)put(i+stride);
    }
  }
}
export function buildLightField(ctx,hasSky,yMin=-64,yMax=319){
  const w=18,stride=w*w,h=yMax-yMin+1,n=h*stride;
  const opacity=new Uint8Array(n),sky=new Uint8Array(n),block=new Uint8Array(n);
  for(let y=yMin;y<=yMax;y++)for(let z=-1;z<=16;z++)for(let x=-1;x<=16;x++){
    const i=(y-yMin)*stride+(z+1)*w+x+1,code=ctx.at(x,y,z),idx=code&65535,group=code>>>16;
    opacity[i]=ctx.full[idx]?15:(group===2||group===4)?1:0;
    block[i]=ctx.emission[idx]||0;
  }
  if(hasSky){
    for(let i=0;i<stride;i++){
      let level=15;
      for(let y=h-1;y>=0;y--){
        const p=y*stride+i;
        level=Math.max(0,level-opacity[p]);sky[p]=level;
        if(!level)break;
      }
    }
    spread(sky,opacity,w,h);
  }
  if(block.some(Boolean))spread(block,opacity,w,h);
  const sample=(field,x,y,z)=>x< -1||x>16||z< -1||z>16||y<yMin||y>yMax?0:field[(y-yMin)*stride+(z+1)*w+x+1];
  return {
    skyAt:(x,y,z)=>y>yMax&&hasSky?15:sample(sky,x,y,z),
    blockAt:(x,y,z)=>sample(block,x,y,z),
    at:(x,y,z)=>Math.max(y>yMax&&hasSky?15:sample(sky,x,y,z),sample(block,x,y,z))
  };
}
