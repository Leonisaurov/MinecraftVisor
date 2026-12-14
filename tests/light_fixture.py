"""Closed synthetic room for visual validation; no actual Bedrock world."""
from visor import server
from visor.subchunk_wire import serialize_storages
from layer_fixture import make_storage,block

class Fixture:
    def status(self):
        return {'mode':'fixture','world':'Synthetic light room','version':'synthetic fixture, not Bedrock',
                'spawn':{'x':8,'y':3,'z':13},'dimensions':[{'id':0,'name':'Overworld'}]}
    def chunk(self,x,z,dim=0):
        if (x,z,dim)!=(0,0,0):return None
        room=[]
        for i in range(16):
            for j in range(16):
                room.extend([(i,0,j,1),(i,7,j,1)])
                if i in (0,15) or j in (0,15):
                    room.extend((i,y,j,1) for y in range(1,7))
        room.append((3,1,3,2))
        p=make_storage([block('air'),block('stone'),block('torch',torch_facing_direction='top')],room)
        return {'x':x,'z':z,'dim':dim,'sections':[serialize_storages(0,[p],lambda x:x)]}
    def entities(self,dim=None):return []
    def close(self):pass

if __name__=='__main__':
    server.SOURCE=Fixture()
    server.main(['--port','8767'])
