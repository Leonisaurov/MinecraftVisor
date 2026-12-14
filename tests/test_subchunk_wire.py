import base64
import struct
import unittest
from visor.subchunk_wire import serialize_storages

def storage(*names, bits=0, words=()):
    return {'bits':bits,'words':words,'palette':[{'name':'minecraft:'+n,'states':{}} for n in names]}

class TestSubchunkWire(unittest.TestCase):
    def test_air_primary_water_secondary(self):
        a=storage('air'); b=storage('water')
        sec=serialize_storages(0,[a,b],lambda x:x)
        self.assertEqual(sec['palette'][0]['name'],'minecraft:air')
        self.assertEqual(sec['storages'][1]['palette'][0]['name'],'minecraft:water')
    def test_words_and_states(self):
        a=storage('air','oak_slab',bits=1,words=(0x12345678,))
        a['palette'][1]['states']={'minecraft:vertical_half':'top','test:empty_string':''}
        b=storage('air','water',bits=1,words=(0xabcdef01,))
        sec=serialize_storages(-4,[a,b],lambda x:x)
        self.assertEqual(sec['storages'][0]['palette'][1]['states'],a['palette'][1]['states'])
        self.assertEqual(base64.b64decode(sec['storages'][1]['words']),struct.pack('<I',0xabcdef01))
    def test_single_layer_compatibility(self):
        sec=serialize_storages(0,[storage('stone')],lambda x:x)
        self.assertNotIn('storages',sec)
        self.assertIsNone(serialize_storages(0,[storage('air'),storage('air')],lambda x:x))
