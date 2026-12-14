"""Synthetic geometry; stored biome IDs and real imported water colors."""
from visor import server
from visor.subchunk_wire import serialize_storages
from layer_fixture import make_storage,block

class Fixture:
    def status(self):
        return {"mode":"fixture","world":"Two biome water fixture","version":"synthetic geometry, imported water colors","spawn":{"x":8,"y":9,"z":18},"dimensions":[{"id":0,"name":"Overworld"}]}
    def chunk(self,x,z,dim=0):
        if (x,z,dim)!=(0,0,0):return None
        floor=[(i,0,j,1) for i in range(16) for j in range(16)]
        pools=[]
        for x0 in (1,9):
            for i in range(x0,x0+6):
                for j in range(2,14):
                    pools.append((i,1,j,2))
        s=make_storage([block("air"),block("stone"),block("water")],floor+pools)
        return {"x":x,"z":z,"dim":dim,"sections":[serialize_storages(0,[s],lambda x:x)],
                "biomes":{"format":"Data2D","ids":[1 if i<128 else 6 for i in range(256)]}}
    def entities(self,dim=None):return []
    def close(self):pass

if __name__=="__main__":
    server.SOURCE=Fixture()
    server.main(["--port","8769"])
