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
