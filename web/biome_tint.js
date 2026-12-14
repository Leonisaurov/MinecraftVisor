// Stored biome IDs are independent of the chunk's block palette.
const validID=n=>Number.isInteger(n)&&n>=0&&n<=0xffffffff;
export function decodeBiomeSampler(data){
  if(!data)return null;
  if(data.format==='Data2D'||data.format==='Data2DLegacy'){
    if(!Array.isArray(data.ids)||data.ids.length!==256||!data.ids.every(validID))return null;
    return (x,y,z)=>x>=0&&x<16&&z>=0&&z<16?data.ids[x*16+z]:null;
  }
  if(data.format!=='Data3D'||!Number.isInteger(data.bottom)||!Array.isArray(data.sections)||data.sections.length>32)return null;
  try{
    const sections=[];
    for(const s of data.sections){
      if(s===null){sections.push(null);continue;}
      if(Number.isInteger(s.ref)){
        if(s.ref<0||s.ref>=sections.length)throw Error('bad biome reference');
        sections.push(sections[s.ref]);continue;
      }
      const bits=s.bits,palette=s.palette;
      if(![0,1,2,3,4,5,6,8,16].includes(bits)||!Array.isArray(palette)||!palette.length||
        palette.length>Math.min(4096,2**bits)||!palette.every(validID))throw Error('invalid biome palette');
      const raw=Uint8Array.from(atob(s.words),c=>c.charCodeAt(0));
      const per=bits?Math.floor(32/bits):0,n=bits?Math.ceil(4096/per):0;
      if(raw.length!==n*4)throw Error('invalid biome words');
      const words=new Uint32Array(n),v=new DataView(raw.buffer);
      for(let i=0;i<n;i++)words[i]=v.getUint32(i*4,true);
      sections.push({bits,palette,words,per});
    }
    return (x,y,z)=>{
      if(x<0||x>=16||z<0||z>=16)return null;
      const s=sections[Math.floor(y/16)-data.bottom];if(!s)return null;
      const p=x*256+z*16+(y&15);
      const idx=s.bits?(s.words[Math.floor(p/s.per)]>>>((p%s.per)*s.bits))&((1<<s.bits)-1):0;
      return s.palette[idx]??null;
    };
  }catch{return null;}
}
export function decodeColorTable(manifest){
  if(manifest?.version!==1||!manifest.colors||typeof manifest.colors!=='object')throw Error('invalid biome color manifest');
  const result=new Map();
  for(const [id,colors] of Object.entries(manifest.colors)){
    if(!validID(Number(id))||!colors||typeof colors!=='object')continue;
    const row={};
    for(const kind of ['grass','foliage','water']){
      const hex=colors[kind];
      if(typeof hex!=='string'||!/^#[0-9a-f]{6}$/i.test(hex))continue;
      const n=parseInt(hex.slice(1),16);
      row[kind]=((n>>>16)&255)|(n&0xff00)|((n&255)<<16);
    }
    result.set(Number(id),row);
  }
  return result;
}
export function makeTintSampler(base,kinds,masks,biomeAt,colors){
  if(!biomeAt||!colors.size)return (idx,face)=>base[idx*3+face];
  return (idx,face,x,y,z)=>{
    const fallback=base[idx*3+face],kind=kinds[idx];
    if(!kind||!(masks[idx]&(1<<face)))return fallback;
    const id=biomeAt(x,y,z);
    return colors.get(id)?.[kind]??fallback;
  };
}
