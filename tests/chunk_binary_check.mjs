import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {decodeBinaryChunk} from '../web/chunk_binary.js';
const raw=execFileSync('python3',['-c',`import sys,base64,json
from visor.chunk_binary import encode_chunk
from visor.seed_source import SeedSource
from visor.subchunk_wire import serialize_storages
s=SeedSource(123456789)
a={'bits':1,'words':[0xabcdef01]*128,'palette':[{'name':'minecraft:air','states':{}},{'name':'minecraft:oak_slab','states':{'half':'top','test':'ñ'}}]}
b={**a,'palette':[{'name':'minecraft:air','states':{}},{'name':'minecraft:water','states':{'liquid_depth':3}}]}
chunks=[s.chunk(0,0),s.chunk(-10,20),{'x':-1,'z':2,'dim':0,'sections':[serialize_storages(0,[a,b],lambda x:x)]},{'x':0,'z':0,'dim':0,'sections':[],'empty':True}]
print(json.dumps([{'json':c,'binary':base64.b64encode(encode_chunk(c)).decode()} for c in chunks]))`],{maxBuffer:8*1024*1024});
for(const c of JSON.parse(raw)){
  const buf=Uint8Array.from(Buffer.from(c.binary,'base64')).buffer;
  const decoded=decodeBinaryChunk(buf);
  for(const s of decoded.sections){for(const layer of [s,...(s.storages||[])])layer.words=Buffer.from(layer.words.buffer,layer.words.byteOffset,layer.words.byteLength).toString('base64');}
  assert.deepEqual(decoded,c.json);
  assert.throws(()=>decodeBinaryChunk(buf.slice(0,5)));
  if(decoded.sections.length) assert.throws(()=>decodeBinaryChunk(buf.slice(0,buf.byteLength-1)));
}
console.log('OK MCV1: exact Python/JS roundtrip, multilayer, empty, truncated');
