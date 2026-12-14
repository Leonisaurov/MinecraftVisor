"""Extract saved actor fields without executing entity scripts."""
import math

def actor_record(data,dim=None):
    ident=data.get("identifier") or data.get("id")
    pos=data.get("Pos")
    if not ident or not isinstance(pos,list) or len(pos)!=3:return None
    try:x,y,z=map(float,pos)
    except (ValueError,TypeError):return None
    if not all(map(math.isfinite,(x,y,z))):return None
    entity_dim=data.get("Dimension")
    if not isinstance(entity_dim,int):entity_dim=None
    if dim is not None and entity_dim is not None and entity_dim!=dim:return None
    record={"id":str(ident),"x":x,"y":y,"z":z,"dim":entity_dim}
    rotation=data.get("Rotation")
    if isinstance(rotation,list) and len(rotation)>=2:
        try:
            yaw,pitch=map(float,rotation[:2])
            if math.isfinite(yaw) and math.isfinite(pitch):record.update(yaw=yaw,pitch=pitch)
        except (ValueError,TypeError):pass
    scale=data.get("Scale")
    if isinstance(scale,(int,float)) and math.isfinite(scale) and 0<scale<=16:record["scale"]=float(scale)
    if "IsBaby" in data:record["baby"]=bool(data["IsBaby"])
    if isinstance(data.get("Variant"),int):record["variant"]=data["Variant"]
    if isinstance(data.get("MarkVariant"),int):record["markVariant"]=data["MarkVariant"]
    return record
