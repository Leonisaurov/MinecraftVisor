import struct
import unittest
from visor.biome_data import parse_data3d,parse_data2d,sample_biome,read_biomes,column_key

class TestBiomeData(unittest.TestCase):
    def test_3d_y_fast_negative_and_inheritance(self):
        words=[0]*128
        p=2*256+3*16+4
        words[p//32]|=1<<(p%32)
        raw=bytes(512)+b"\x03"+struct.pack("<128I",*words)+struct.pack("<III",2,7,190)+b"\xff"+b"\x01"+struct.pack("<I",44)+b"\xfe"
        d=parse_data3d(raw)
        self.assertEqual(sample_biome(d,2,-60,3)["id"],190)
        self.assertEqual(sample_biome(d,2,-59,3)["id"],7)
        self.assertEqual(sample_biome(d,2,-44,3)["id"],190)
        self.assertEqual(sample_biome(d,2,-32,3)["id"],44)
        self.assertEqual(sample_biome(d,2,-16,3)["id"],44)
        self.assertEqual(sample_biome(d,2,0,3)["status"],"missing")
        self.assertEqual(d["inherited"],[-3,-1])
        self.assertIs(d["sections"][0],d["sections"][1])
    def test_legacy_and_large_ids(self):
        ids=list(range(256))
        d=parse_data2d(bytes(512)+bytes(ids))
        self.assertEqual(sample_biome(d,2,300,3)["id"],35)
        d=parse_data2d(bytes(512)+struct.pack("<256H",*(i+300 for i in ids)))
        self.assertEqual(sample_biome(d,2,0,3)["id"],335)
        raw=bytes(512)+b"".join(bytes((i,1,2,3)) for i in ids)
        self.assertEqual(parse_data2d(raw,True)["rgb_raw"][35],[1,2,3])
    def test_validation_and_no_silent_fallback(self):
        k=column_key(-3,5,2,43)
        self.assertEqual(k,struct.pack("<iiiB",-3,5,2,43))
        db={k:b"broken",column_key(-3,5,2,45):bytes(768)}
        self.assertEqual(sample_biome(read_biomes(db,-3,5,2),0,0,0)["status"],"error")
        self.assertEqual(read_biomes({},0,0)["format"],"missing")
        self.assertEqual(sample_biome(parse_data3d(bytes(512)+b"\xff"),0,-64,0)["status"],"missing")
        for raw in (b"x",bytes(512)+b"\x01",bytes(512)+b"\x0f"):
            with self.assertRaises(ValueError):parse_data3d(raw)

    def test_wire_inheritance_and_unsigned_ids(self):
        import json
        from visor.biome_data import biome_wire
        data=parse_data3d(bytes(512)+b"\x01"+struct.pack("<I",4294967295)+b"\xff")
        wire=biome_wire(data)
        self.assertEqual(wire["sections"],[{"bits":0,"palette":[4294967295],"words":""},{"ref":0}])
        self.assertEqual(json.loads(json.dumps(wire)),wire)
        self.assertIsNone(biome_wire({"format":"Data3D","error":"bad"}))
