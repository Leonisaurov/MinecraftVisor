import unittest
from visor.seed_source import SeedSource, SEA_LEVEL

class TestLOD(unittest.TestCase):
    def test_columns_and_tile_seams(self):
        s=SeedSource(-12345)
        for tx,tz in [(0,0),(-2,-3),(375000,-375000)]:
            a=s.lod_tile(tx,tz)
            self.assertEqual(len(a['heights']),289)
            self.assertEqual(len(a['materials']),256)
            east=s.lod_tile(tx+1,tz)
            south=s.lod_tile(tx,tz+1)
            self.assertEqual(a['heights'][16*17:],east['heights'][:17])
            self.assertEqual(a['heights'][16::17],south['heights'][::17])
            for cx in range(4):
                for cz in range(4):
                    h,_=s._columns(tx*4+cx,tz*4+cz)
                    for x in range(0,16,4):
                        for z in range(0,16,4):
                            self.assertEqual(a['heights'][(cx*4+x//4)*17+cz*4+z//4],max(int(h[x,z]),SEA_LEVEL)+1)
    def test_no_voxel_generation(self):
        s=SeedSource(123)
        s._generate=lambda *args: self.fail('LOD must not generate voxel volumes')
        self.assertTrue(s.lod_tile(2,-2)['approximate'])

    def test_features_match_full_voxel_trunks(self):
        import base64,struct
        from test_seed_source import get_index
        from visor.seed_source import NAMES
        s=SeedSource(123456789)
        tile=s.lod_tile(0,0)
        self.assertGreater(len(tile["features"]),0)
        expected={(x,z):(y,h,NAMES[log]) for x,z,y,h,log,leaf in tile["features"]}
        for cx in range(4):
            for cz in range(4):
                h,_=s._columns(cx,cz)
                chunk=s.chunk(cx,cz)
                secs={q["cy"]:q for q in chunk["sections"]}
                def block(x,y,z):
                    q=secs.get(y//16)
                    if q is None:return "minecraft:air"
                    raw=base64.b64decode(q["words"])
                    words=struct.unpack("<"+"I"*(len(raw)//4),raw)
                    idx=get_index(words,q["bits"],x*256+z*16+y%16) if q["bits"] else 0
                    return q["palette"][idx]["name"]
                for x in range(16):
                    for z in range(16):
                        y=int(h[x,z])+1
                        name=block(x,y,z)
                        pos=(cx*16+x,cz*16+z)
                        if pos in expected:
                            ey,height,log=expected[pos]
                            self.assertEqual(y,ey)
                            for dy in range(height):self.assertEqual(block(x,y+dy,z),log)
                        else:
                            self.assertFalse(name.endswith("_log") or name=="minecraft:cactus",(pos,name))
