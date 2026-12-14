import unittest
from visor.actor_data import actor_record
class TestActorData(unittest.TestCase):
    def test_saved_orientation_and_filter(self):
        a={"identifier":"minecraft:chicken","Pos":[-2,71,8],"Dimension":2,"Rotation":[90,-15],"Scale":.5,"IsBaby":1,"Variant":2}
        self.assertEqual(actor_record(a,2),{"id":"minecraft:chicken","x":-2.,"y":71.,"z":8.,"dim":2,"yaw":90.,"pitch":-15.,"scale":.5,"baby":True,"variant":2})
        self.assertIsNone(actor_record(a,0))
    def test_invalid_optional_and_coordinates(self):
        a={"id":"x","Pos":[1,2,3],"Rotation":[float("nan"),0],"Scale":-1}
        self.assertNotIn("yaw",actor_record(a));self.assertNotIn("scale",actor_record(a))
        self.assertIsNone(actor_record({"id":"x","Pos":[float("inf"),1,2]}))
