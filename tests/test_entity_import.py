import tempfile,json,unittest
from pathlib import Path
from PIL import Image
from tools.build_entity_models import build
class TestEntityImport(unittest.TestCase):
    def test_default_geometry_and_texture(self):
        with tempfile.TemporaryDirectory() as d:
            p=Path(d)
            for n in ("entity","models","textures/entity"):(p/n).mkdir(parents=True)
            (p/"entity/test.json").write_text(json.dumps({"minecraft:client_entity":{"description":{"identifier":"test:a","geometry":{"default":"geometry.a"},"textures":{"default":"textures/entity/a"}}}}))
            g={"description":{"identifier":"geometry.a","texture_width":32,"texture_height":16},"bones":[{"name":"body","cubes":[{"origin":[0,0,0],"size":[2,2,2],"uv":[0,0]}]}]}
            (p/"models/a.geo.json").write_text(json.dumps({"minecraft:geometry":[g]}))
            Image.new("RGBA",(32,16),(255,0,0,255)).save(p/"textures/entity/a.png")
            result,skipped=build(p,["test:a","test:missing"])
            self.assertEqual(result["models"][0]["geometry"],g)
            self.assertTrue(result["models"][0]["texture"].startswith("data:image/png;base64,"))
            self.assertEqual(len(skipped),1)

            (p/"entity/alternate.json").write_text((p/"entity/test.json").read_text())
            with self.assertRaisesRegex(ValueError,"duplicate entity"):
                build(p,["test:a"])
            selected,skipped=build(p,["test:a"],{"test:a":"entity/test.json"})
            self.assertEqual(len(selected["models"]),1)
            self.assertFalse(skipped)
