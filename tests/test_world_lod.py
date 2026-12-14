import base64
import struct
import unittest
from visor.world_lod import merge_side_spans, top_columns,greedy_rectangles,build_world_tile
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
        self.assertEqual({k:tile["coverage"][k] for k in ("indexed","decoded","unreadable","columns","quads")},
                         {"indexed":2,"decoded":1,"unreadable":1,"columns":255,"quads":len(tile["patches"][0])})
        self.assertGreater(tile["coverage"]["sideQuads"],0)
        self.assertTrue(all(not p for p in tile["sides"][1:]))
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

    def test_side_band_only_real_voxels_and_no_interior(self):
        # Column (15,0) is discontinuous; adjacent chunk has a solid top at 2.
        # The top at 5 exposes only the voxel at y4, NOT an invented wall.
        a=make_section(0,[(15,0,0,1),(15,4,0,1)],["air","stone"])
        b=make_section(0,[(0,1,0,1)],["air","stone"])
        tile=build_world_tile(Fake({(0,0):{"sections":[a]},(1,0):{"sections":[b]}}),0,0)
        self.assertIn([15,0,1,4,5,1,0],tile["sides"][0])
        self.assertFalse(any(p[0:3]==[15,0,1] and p[3]<4 for p in tile["sides"][0]))
        # Air gaps cannot be bridged on any other face either.
        self.assertTrue(all(p[4]-p[3]==1 for p in tile["sides"][0]))
        full=make_section(0,[(x,0,z,1) for x in range(16) for z in range(16)],["air","stone"])
        adjacent=build_world_tile(Fake({(0,0):{"sections":[full]},(1,0):{"sections":[full]}}),0,0)
        self.assertFalse(any(p[0]==15 and p[2]==1 for p in adjacent["sides"][0]))
        self.assertFalse(any(p[0]==0 and p[2]==0 for p in adjacent["sides"][4]))

    def test_merge_side_spans_preserves_exact_coverage(self):
        stone={"name":"minecraft:stone","states":{}}
        dirt={"name":"minecraft:dirt","states":{}}
        raw=[[0,z,0,-4,0,stone] for z in range(16) if z!=7]
        raw += [[x,3,2,1,4,dirt] for x in range(16)]
        raw += [[0,7,0,-4,0,dirt]]
        merged=merge_side_spans(raw)
        self.assertEqual(len(merged),4)
        expanded=[]
        for x,z,face,lo,hi,span,mat in merged:
            for i in range(span):
                expanded.append([x+(i if face>=2 else 0),z+(i if face<2 else 0),face,lo,hi,mat])
        self.assertCountEqual(raw,expanded)
