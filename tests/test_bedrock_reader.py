import struct,tempfile,unittest
from pathlib import Path
from visor.bedrock_reader import parse_subchunk,parse_nbt_sequence,read_leveldat,subchunk_key,_get_index,tag_to_python


def text(s):
    b=s.encode();return struct.pack('<H',len(b))+b
def named(t,k,v):return bytes([t])+text(k)+v
def root(payload):return b'\x0a\x00\x00'+payload+b'\x00'
def block(n):return root(named(8,'name',text(n))+named(10,'states',b'\x00')+named(3,'version',struct.pack('<i',1)))


class TestBedrockReader(unittest.TestCase):
    def test_zero_bit_both_dialects_and_layers(self):
        a=block('minecraft:stone');b=block('minecraft:water')
        result=parse_subchunk(bytes([9,2,252,0])+a+b'\x00\x01\x00\x00\x00'+b)
        self.assertEqual(result['cy'],-4)
        self.assertEqual([s['palette'][0]['name'] for s in result['storages']],['minecraft:stone','minecraft:water'])
    def test_packing_and_validation(self):
        words=[0]*410 # 3 bits: 10 indices per word, ceil(4096/10)
        words[0]=1<<27;words[1]=2
        data=b'\x08\x01\x06'+struct.pack('<410I',*words)+struct.pack('<I',3)+block('minecraft:air')+block('minecraft:stone')+block('minecraft:dirt')
        s=parse_subchunk(data)['storages'][0]
        self.assertEqual(_get_index(s['words'],3,9),1)
        self.assertEqual(_get_index(s['words'],3,10),2)
        for bad in (data[:-1],data+b'\x00',b'\x09\x01\x00\x01',b'\x07'):
            with self.assertRaises(ValueError):parse_subchunk(bad)
    def test_leveldat_and_sequence(self):
        payload=root(named(8,'LevelName',text('Prueba ñ'))+named(4,'RandomSeed',struct.pack('<q',-2))+named(9,'Pos',b'\x05'+struct.pack('<i3f',3,1,2,3)))
        with tempfile.TemporaryDirectory() as d:
            p=Path(d)/'level.dat';p.write_bytes(struct.pack('<II',10,len(payload))+payload)
            h,v=read_leveldat(p)
            self.assertEqual(h['version'],10);self.assertEqual(tag_to_python(v['RandomSeed']),-2)
            self.assertEqual(v['LevelName'].value,'Prueba ñ')
        tags,err=parse_nbt_sequence(payload+payload)
        self.assertEqual(len(tags),2);self.assertIsNone(err)
        self.assertIsNotNone(parse_nbt_sequence(payload+b'\xff',strict_tail=False)[1])
        self.assertEqual(subchunk_key(-3,5,-4),struct.pack('<iiBb',-3,5,47,-4))
        self.assertEqual(subchunk_key(-3,5,1,2),struct.pack('<iiiBb',-3,5,2,47,1))
