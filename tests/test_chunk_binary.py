import base64
import json
import struct
import unittest
from visor.chunk_binary import encode_chunk
from visor.seed_source import SeedSource
from visor.subchunk_wire import serialize_storages


def decode_reference(blob):
    assert blob[:4] == b'MCV1'
    n = struct.unpack_from('<I',blob,4)[0]
    data = json.loads(blob[8:8+n])
    start = 8 + (n+3)//4*4
    def storage(s):
        off,count=s.pop('wordRange')
        s['words']=base64.b64encode(blob[start+off:start+off+count*4]).decode('ascii')
    for s in data['sections']:
        storage(s)
        for layer in s.get('storages',[]): storage(layer)
    return data

class TestChunkBinary(unittest.TestCase):
    def test_seed_roundtrip(self):
        source=SeedSource(123456789)
        for x,z in [(0,0),(-10,20),(1500000,-1500000)]:
            data=source.chunk(x,z)
            self.assertEqual(decode_reference(encode_chunk(data)),data)
    def test_multilayer_roundtrip(self):
        a={'bits':1,'words':[0xabcdef01]*128,'palette':[{'name':'minecraft:air','states':{}},{'name':'minecraft:oak_slab','states':{'half':'top','test':'ñ'}}]}
        b={**a,'palette':[{'name':'minecraft:air','states':{}},{'name':'minecraft:water','states':{'liquid_depth':3}}]}
        data={'x':-1,'z':2,'dim':0,'sections':[serialize_storages(0,[a,b],lambda x:x)]}
        blob=encode_chunk(data)
        self.assertEqual(decode_reference(blob),data)
        n=struct.unpack_from('<I',blob,4)[0]
        self.assertEqual(len(blob)-(8+(n+3)//4*4),512) # identical payload stored once
    def test_empty(self):
        data={'x':0,'z':0,'dim':0,'sections':[],'empty':True}
        self.assertEqual(decode_reference(encode_chunk(data)),data)
