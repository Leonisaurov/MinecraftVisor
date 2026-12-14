"""Minimal persistent Bedrock reader, independent of mcbe_edit.

Native Mojang-compatible LevelDB access is delegated to amulet-leveldb on a
temporary copy. Only the v8/v9 persistent storage dialect is supported.
"""
from __future__ import annotations

import shutil
import struct
import tempfile
import threading
from dataclasses import dataclass
from pathlib import Path

MAX_NBT = 16 * 1024 * 1024
MAX_ITEMS = 1_000_000
BITS = (0,1,2,3,4,5,6,8,16)


@dataclass
class Tag:
    value: object


def tag_to_python(tag):
    return tag.value if isinstance(tag,Tag) else tag


class Cursor:
    def __init__(self,data):
        if len(data)>MAX_NBT:raise ValueError("NBT/record too large")
        self.data=memoryview(data);self.pos=0;self.items=0
    def take(self,n):
        if n<0 or self.pos+n>len(self.data):raise ValueError("truncated record")
        p=self.pos;self.pos+=n
        return self.data[p:self.pos]
    def num(self,fmt):
        return struct.unpack('<'+fmt,self.take(struct.calcsize('<'+fmt)))[0]
    def count(self,n):
        if n<0 or n>MAX_ITEMS-self.items:raise ValueError("invalid NBT item count")
        self.items+=n;return n
    def text(self):
        return bytes(self.take(self.num('H'))).decode('utf-8')
    def payload(self,t,depth=0):
        if depth>64:raise ValueError("NBT nesting limit")
        self.count(1)
        if t in (1,2,3,4,5,6):return self.num({1:'b',2:'h',3:'i',4:'q',5:'f',6:'d'}[t])
        if t==8:return self.text()
        if t in (7,11,12):
            n=self.count(self.num('i'));fmt={7:'b',11:'i',12:'q'}[t]
            size=struct.calcsize('<'+fmt)
            return list(struct.unpack('<'+str(n)+fmt,self.take(n*size)))
        if t==9:
            kind=self.num('B');n=self.count(self.num('i'))
            if kind>12 or (kind==0 and n):raise ValueError("invalid NBT list type")
            return [self.payload(kind,depth+1) for _ in range(n)]
        if t==10:
            result={}
            while True:
                kind=self.num('B')
                if kind==0:return result
                name=self.text();result[name]=self.payload(kind,depth+1)
        raise ValueError("unsupported NBT tag "+str(t))
    def root(self):
        t=self.num('B')
        if t!=10:raise ValueError("expected root compound")
        name=self.text()
        return name,self.payload(t)


def parse_nbt_sequence(data,strict_tail=True):
    c=Cursor(data);result=[]
    while c.pos<len(c.data):
        try:result.append(c.root())
        except (ValueError,UnicodeError,struct.error) as e:
            if strict_tail:raise
            return result,str(e)
    return result,None


def read_leveldat(path):
    raw=Path(path).read_bytes()
    if len(raw)<8:raise ValueError("truncated level.dat")
    version,length=struct.unpack_from('<II',raw)
    if length>MAX_NBT or len(raw)<8+length:raise ValueError("invalid level.dat length")
    c=Cursor(raw[8:8+length]);_,root=c.root()
    if c.pos!=len(c.data):raise ValueError("trailing level.dat NBT")
    return {'version':version,'length':length},{k:Tag(v) for k,v in root.items()}


def subchunk_key(cx,cz,cy,dim=0):
    return (struct.pack('<ii',cx,cz) if dim==0 else struct.pack('<iii',cx,cz,dim))+b'\x2f'+struct.pack('<b',cy)


def _get_index(words,bits,pos):
    if not bits:return 0
    per=32//bits
    return (words[pos//per]>>((pos%per)*bits))&((1<<bits)-1)


def parse_subchunk(data):
    c=Cursor(data);version=c.num('B')
    if version not in (8,9):raise ValueError("unsupported subchunk version "+str(version))
    count=c.num('B');cy=c.num('b') if version==9 else None
    if count>16:raise ValueError("too many storage layers")
    storages=[]
    for _ in range(count):
        header=c.num('B');bits=header>>1
        if header&1:raise ValueError("runtime palette unsupported in disk reader")
        if bits not in BITS:raise ValueError("unsupported palette bits "+str(bits))
        n=(4096+(32//bits)-1)//(32//bits) if bits else 0
        words=list(struct.unpack('<'+str(n)+'I',c.take(4*n)))
        if bits:
            size=c.num('I')
        else:
            # Both historical explicit-one and uniform implicit-one encodings.
            if bytes(c.data[c.pos:c.pos+4])==b'\x01\x00\x00\x00':
                c.take(4)
            size=1
        if not 1<=size<=4096 or (bits and size>1<<bits):
            raise ValueError("invalid palette length")
        palette=[]
        for _ in range(size):
            _,entry=c.root()
            if not isinstance(entry.get('name'),str):raise ValueError("invalid block name")
            if 'states' in entry and not isinstance(entry['states'],dict):raise ValueError("invalid states")
            palette.append(entry)
        if bits and any(_get_index(words,bits,p)>=size for p in range(4096)):
            raise ValueError("palette index out of range")
        storages.append({'bits':bits,'words':words,'palette':palette})
    if c.pos!=len(c.data):raise ValueError("unexpected trailing subchunk bytes")
    return {'version':version,'cy':cy,'storages':storages}


class SnapshotDB:
    def __init__(self,path):
        try:
            from leveldb import LevelDB
        except ImportError:
            try:
                from amulet.leveldb import LevelDB
            except ImportError as e:
                raise RuntimeError("Instala amulet-leveldb o proporciona mcbe_edit") from e
        self._temp=tempfile.TemporaryDirectory(prefix='mcvisor_db_')
        self._lock=threading.RLock();self._db=None
        try:
            dest=Path(self._temp.name)/'db'
            shutil.copytree(path,dest)
            self._db=LevelDB(str(dest),False)
        except Exception:
            self.close()
            raise
    def get(self,key):
        with self._lock:
            try:return self._db.get(key)
            except KeyError:return None
    def keys(self):
        with self._lock:
            if hasattr(self._db,'keys'):
                yield from self._db.keys()
            else:
                for key,_ in self._db.iterate():yield key
    def iterate(self,prefix=b''):
        with self._lock:
            if prefix and prefix[-1]<255:
                end=prefix[:-1]+bytes((prefix[-1]+1,))
                try:
                    iterator=self._db.iterate(prefix,end)
                except TypeError:
                    iterator=self._db.iterate()
            else:iterator=self._db.iterate()
            for key,value in iterator:
                if key.startswith(prefix):yield key,value
    def close(self):
        with self._lock:
            if self._db is not None:
                db=self._db;self._db=None
                try:
                    if hasattr(db,'close'):db.close()
                finally:del db
            self._temp.cleanup()


def open_readonly(path,verify_checksums=True):
    # The native binding may modify its own LOG/MANIFEST even on reads.
    # Never open the original DB, regardless of its open-mode options.
    return SnapshotDB(path)
