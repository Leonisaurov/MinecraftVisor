import base64
import struct
import unittest
from visor.world_lod import top_columns,greedy_rectangles,build_world_tile
from visor.subchunk_wire import serialize_storages

def make_section(cy, placements, names):
    words=[0]*512
    for x,y,z,i in placements:
        p=x*256+z*16+y;words[p//8]|=i<<((p%8)*4)
    return serialize_storages(cy,[{"bits":4,"words":words,
        "palette":[{"name":"minecraft:"+n,"states":{}} for n in names]}],lambda v:v)

class Fake:
    def __init__(self,chunks):self.chunks=chunks;self.calls=[]
    def has_chunk(self,x,z,dim):return (x,z) in self.chunks
    def chunk(self,x,z,dim):self.calls.append((x,z));return self.chunks[(x,z)]

class TestWorldLOD(unittest.TestCase):
    def test_sparse_columns_and_palette(self):
        low=make_section(-1,[(x,15,z,1) for x in range(16) for z in range(16) if (x,z)!=(15,15)],["air","stone"])
        high=make_section(1,[(2,3,4,1)],["air","gold_block"])
        c={"sections":[low,high]}
        fake=Fake({(-4,-4):c,(-3,-4):{"sections":[low],"decode_errors":[{"cy":0}]}})
        tile=build_world_tile(fake,-1,-1)
        self.assertEqual(fake.calls,[(-4,-4),(-3,-4)])
        self.assertEqual(tile["coverage"],{"indexed":2,"decoded":1,"unreadable":1,"columns":255,"quads":len(tile["patches"][0])})
        rebuilt=[None]*256
        for x,z,w,d,y,m in tile["patches"][0]:
            for a in range(x,x+w):
                for b in range(z,z+d):
                    self.assertIsNone(rebuilt[a*16+b])
                    rebuilt[a*16+b]=(y,tile["palette"][m])
        self.assertEqual(rebuilt,top_columns(c))
        self.assertEqual(rebuilt[2*16+4][0],20)
        self.assertIsNone(rebuilt[255])
        self.assertTrue(all(not p for p in tile["patches"][1:]))
    def test_flat_and_empty(self):
        self.assertEqual(greedy_rectangles([(70,2)]*256),[[0,0,16,16,70,2]])
        self.assertEqual(greedy_rectangles([None]*256),[])
        tile=build_world_tile(Fake({}),1,2)
        self.assertEqual(tile["coverage"]["columns"],0)
        self.assertEqual(tile["patches"],[[] for _ in range(16)])
    def test_secondary_layer(self):
        primary=make_section(0,[(1,1,2,1)],["air","stone"])
        secondary=make_section(0,[(1,2,2,1)],["air","water"])
        sec={**primary,"storages":[primary,secondary]}
        self.assertEqual(top_columns({"sections":[sec]})[18],(3,{"name":"minecraft:water","states":{}}))
