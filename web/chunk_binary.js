// MCV1 has an eight-byte header, UTF-8 metadata, then aligned LE words.
const LITTLE_ENDIAN = new Uint8Array(new Uint32Array([1]).buffer)[0] === 1;
export function decodeBinaryChunk(buffer) {
  const view = new DataView(buffer);
  if (view.byteLength < 8 || view.getUint32(0,false) !== 0x4d435631) throw Error('invalid MCV1 header');
  const length = view.getUint32(4,true);
  const start = 8 + Math.ceil(length/4)*4;
  if (start > buffer.byteLength) throw Error('truncated MCV1 metadata');
  const data = JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(new Uint8Array(buffer,8,length)));
  if (!Array.isArray(data.sections)) throw Error('invalid MCV1 sections');
  const storage = s => {
    const range = s.wordRange;
    if (!Array.isArray(range) || range.length !== 2) throw Error('missing MCV1 word range');
    const [offset,count] = range;
    if (!Number.isSafeInteger(offset) || !Number.isSafeInteger(count) || offset < 0 || count < 0 || offset % 4 ||
        offset > buffer.byteLength-start || count > (buffer.byteLength-start-offset)/4) throw Error('invalid MCV1 word range');
    let words;
    if (LITTLE_ENDIAN) words = new Uint32Array(buffer,start+offset,count);
    else { words=new Uint32Array(count); for(let i=0;i<count;i++) words[i]=view.getUint32(start+offset+i*4,true); }
    const {wordRange,...rest}=s;
    return {...rest,words};
  };
  data.sections=data.sections.map(s=>{
    const sec=storage(s);
    if (s.storages) sec.storages=s.storages.map(storage);
    return sec;
  });
  return data;
}
