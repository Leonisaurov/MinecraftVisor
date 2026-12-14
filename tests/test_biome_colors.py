import json,tempfile,unittest
from pathlib import Path
from tools.build_biome_colors import build
class TestBiomeColors(unittest.TestCase):
    def test_legacy_and_modern_fixed_overrides(self):
        with tempfile.TemporaryDirectory() as d:
            p=Path(d);(p/"biomes").mkdir()
            (p/"biomes_client.json").write_text(json.dumps({"biomes":{"default":{"water_surface_color":"#123456"},"minecraft:plains":{},"minecraft:swampland":{"water_surface_color":"#445566"}}}))
            (p/"biomes/plains.client_biome.json").write_text(json.dumps({"minecraft:client_biome":{"description":{"identifier":"minecraft:plains"},"components":{"minecraft:water_appearance":{"surface_color":"#abcdef"},"minecraft:grass_appearance":{"color":"#112233"},"minecraft:foliage_appearance":{"color":{"color_map":"foliage"}}}}}))
            data,missing=build(p,{"plains":1,"swampland":6})
            self.assertEqual(data["colors"],{"1":{"water":"#abcdef","grass":"#112233"},"6":{"water":"#445566"}})
            self.assertEqual(missing,[{"biome":"plains","kind":"foliage","reason":"non-fixed color"}])
            with self.assertRaises(ValueError):build(p,{"a":1,"b":1})
