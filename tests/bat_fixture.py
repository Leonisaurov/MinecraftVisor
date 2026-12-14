"""Synthetic bat actor, original imported Bedrock model."""
from visor import server
from entity_fixture import Fixture as Base
class Fixture(Base):
    def status(self):
        return {"mode":"fixture","world":"Original bat flight preview","version":"synthetic actor, original pack","spawn":{"x":8,"y":3,"z":11},"dimensions":[{"id":0,"name":"Overworld"}]}
    def entities(self,dim=None):
        return [{"id":"minecraft:bat","x":8,"y":2,"z":8,"dim":0,"yaw":0}]
if __name__=="__main__":
    server.SOURCE=Fixture();server.main(["--port","8771"])
