"""Synthetic HTTP fixture. NOT a LevelDB world or Bedrock reference."""
from visor import server
from visor.subchunk_wire import serialize_storages


def make_storage(palette, placements, bits=4):
    words = [0] * 512
    for x,y,z,pi in placements:
        pos = x*256+z*16+y
        words[pos//8] |= pi << ((pos%8)*4)
    return {'bits':bits,'words':words,'palette':palette}


def block(name, **states):
    return {'name':'minecraft:'+name,'states':states}


class Fixture:
    def status(self):
        return {'mode':'fixture','world':'Synthetic layered subchunk',
                'version':'synthetic fixture, not Bedrock', 'spawn':{'x':8,'y':2,'z':12},
                'dimensions':[{'id':0,'name':'Overworld'}]}

    def chunk(self,x,z,dim=0):
        if (x,z,dim) != (0,0,0):
            return None
        floor=[(i,0,j,1) for i in range(16) for j in range(16)]
        primary=make_storage([block('air'),block('stone'),block('oak_slab',vertical_half='bottom'),
            block('oak_slab',vertical_half='top'),block('oak_fence'),block('oak_stairs',weirdo_direction=0),
            block('water',liquid_depth=0),block('flowing_water',liquid_depth=7)],floor+[(5,1,6,2),(8,1,6,3),(11,1,6,4),(5,1,9,5),(10,1,9,6),(11,1,9,7)])
        secondary=make_storage([block('air'),block('water')],[(5,1,6,1),(8,1,6,1),(11,1,6,1),(8,1,9,1),(5,1,9,1)])
        return {'x':x,'z':z,'dim':dim,'sections':[serialize_storages(0,[primary,secondary],lambda x:x)]}

    def entities(self,dim=None): return []
    def close(self): pass


if __name__ == '__main__':
    server.SOURCE = Fixture()
    server.main(['--port','8766'])
