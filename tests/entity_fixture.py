"""Synthetic actors with original imported chicken geometry/texture."""
from visor import server
from visor.subchunk_wire import serialize_storages
from layer_fixture import make_storage,block
class Fixture:
    def status(self):
        return {"mode":"fixture","world":"Official chicken geometry fixture","version":"synthetic actor positions, original pack","spawn":{"x":8,"y":2,"z":13},"dimensions":[{"id":0,"name":"Overworld"}]}
    def chunk(self,x,z,dim=0):
        if (x,z,dim)!=(0,0,0):return None
        floor=[(i,0,j,1) for i in range(16) for j in range(16)]
        wall=[(i,y,5,1) for i in range(10,13) for y in range(1,4)]
        s=make_storage([block("air"),block("stone")],floor+wall)
        return {"x":x,"z":z,"dim":dim,"sections":[serialize_storages(0,[s],lambda x:x)]}
    def entities(self,dim=None):
        return [{"id":"minecraft:chicken","x":x,"y":1,"z":z,"dim":0,"yaw":yaw} for x,z,yaw in [(6.5,8.0,0),(8,8,90),(9.5,8,180),(11.5,4,0)]]
    def close(self):pass
if __name__=="__main__":
    server.SOURCE=Fixture();server.main(["--port","8770"])
