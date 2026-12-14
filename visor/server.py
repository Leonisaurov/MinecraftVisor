#!/usr/bin/env python3
"""Servidor del visor web de mundos Minecraft Bedrock.

Uso:
    python3 -m visor.server --world /ruta/al/mundo
    python3 -m visor.server --seed 123456
    python3 -m visor.server                  # página inicial (abrir mundo/semilla)

Abre http://127.0.0.1:8765 en el navegador.
"""
from __future__ import annotations

import argparse
import gzip
import hashlib
import json
import os
import posixpath
import sys
import threading
import traceback
from collections import OrderedDict
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, unquote, urlparse

from .seed_source import SeedSource
from .chunk_binary import encode_chunk

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
WEB = os.path.join(ROOT, "web")
CHUNK_COORD_LIMIT = 1 << 21

# Caché de respuestas ya serializadas: al volver a una zona no se relee el
# LevelDB ni se reparsea el NBT. Se vacía al abrir/cerrar mundo.
CHUNK_CACHE_MAX = 320
CHUNK_CACHE: "OrderedDict[tuple, bytes]" = OrderedDict()
ENTITY_CACHE: dict = {}
LOD_CACHE_MAX = 512
LOD_CACHE: OrderedDict = OrderedDict()
CACHE_LOCK = threading.Lock()

SOURCE_LOCK = threading.Lock()
SOURCE = None  # type: WorldSource | SeedSource | None


def seed_from_text(text: str) -> int:
    """Convierte una semilla a entero de 64 bits.

    Acepta números (incluidos negativos). Si no es numérica, deriva un entero
    estable del texto para que cualquier cadena sirva como semilla.
    """
    text = text.strip()
    try:
        return int(text) & ((1 << 64) - 1)
    except ValueError:
        digest = hashlib.sha256(text.encode("utf-8")).digest()
        return int.from_bytes(digest[:8], "little")


def open_source(path: str | None = None, seed: str | None = None):
    global SOURCE
    new = None
    if path:
        from .world_source import WorldSource
        new = WorldSource(path)
    elif seed is not None:
        new = SeedSource(seed_from_text(seed))
    else:
        raise ValueError("indica una ruta de mundo o una semilla")
    with SOURCE_LOCK:
        old = SOURCE
        SOURCE = new
    clear_caches()
    if old is not None:
        try:
            old.close()
        except Exception:  # noqa: BLE001
            pass
    return new


def clear_caches() -> None:
    with CACHE_LOCK:
        CHUNK_CACHE.clear()
        ENTITY_CACHE.clear()
        LOD_CACHE.clear()


def cache_chunk(key: tuple, payload: bytes) -> None:
    with CACHE_LOCK:
        CHUNK_CACHE[key] = payload
        CHUNK_CACHE.move_to_end(key)
        while len(CHUNK_CACHE) > CHUNK_CACHE_MAX:
            CHUNK_CACHE.popitem(last=False)


def get_source():
    with SOURCE_LOCK:
        return SOURCE


def json_bytes(data) -> bytes:
    return json.dumps(data, ensure_ascii=False, separators=(",", ":")).encode("utf-8")


def browse(path: str) -> dict:
    """Lista un directorio del servidor para elegir mundos desde la web."""
    path = os.path.abspath(os.path.expanduser(path or "~"))
    if not os.path.isdir(path):
        raise ValueError(f"no existe el directorio: {path}")
    entries = []
    try:
        names = sorted(os.scandir(path), key=lambda e: (not e.is_dir(), e.name.lower()))
    except OSError as exc:
        raise ValueError(f"no se puede leer {path}: {exc}") from exc
    for entry in names[:800]:
        try:
            is_dir = entry.is_dir()
        except OSError:
            continue
        if entry.name.startswith("."):
            continue
        item = {"name": entry.name, "path": entry.path,
                "type": "dir" if is_dir else "file"}
        if is_dir and os.path.isfile(os.path.join(entry.path, "level.dat")):
            item["type"] = "world"
        elif entry.name.lower().endswith(".mcworld"):
            item["type"] = "mcworld"
        entries.append(item)
    return {"path": path, "parent": os.path.dirname(path), "entries": entries}


class Handler(BaseHTTPRequestHandler):
    server_version = "MinecraftVisor/1.0"
    protocol_version = "HTTP/1.1"  # keep-alive: reutiliza conexiones entre chunks
    timeout = 60
    disable_nagle_algorithm = True

    # ------------------------------------------------------------- helpers
    def _send(self, status: int, body: bytes, content_type: str,
              extra: dict | None = None, gzip_ok: bool = False,
              gzip_level: int = 6) -> None:
        headers = {"Content-Type": content_type, "Cache-Control": "no-store"}
        if gzip_ok:
            headers["Vary"] = "Accept-Encoding"
        if gzip_ok and len(body) > 512 and "gzip" in self.headers.get(
                "Accept-Encoding", ""):
            body = gzip.compress(body, compresslevel=gzip_level)
            headers["Content-Encoding"] = "gzip"
        headers["Content-Length"] = str(len(body))
        if extra:
            headers.update(extra)
        self.send_response(status)
        for key, value in headers.items():
            self.send_header(key, value)
        self.end_headers()
        if getattr(self, "_head", False):
            return  # HEAD: cabeceras completas, sin cuerpo
        try:
            self.wfile.write(body)
        except (BrokenPipeError, ConnectionResetError):
            pass

    def _json(self, data, status: int = 200) -> None:
        self._send(status, json_bytes(data), "application/json; charset=utf-8",
                   gzip_ok=True, gzip_level=1)

    def _error(self, status: int, message: str) -> None:
        self._json({"error": message}, status=status)

    def log_message(self, fmt: str, *args) -> None:  # silencio salvo errores
        if len(args) >= 2 and str(args[1]).startswith(("4", "5")):
            super().log_message(fmt, *args)

    # ------------------------------------------------------------- routing
    def do_HEAD(self) -> None:  # noqa: N802
        # misma ruta que GET pero _send omite el cuerpo
        self._head = True
        try:
            self.do_GET()
        finally:
            self._head = False

    def do_GET(self) -> None:  # noqa: N802
        parsed = urlparse(self.path)
        path = unquote(parsed.path)
        query = parse_qs(parsed.query)
        try:
            if path == "/api/status":
                source = get_source()
                if source is None:
                    self._json({"mode": None, "world": None,
                                "dimensions": [], "spawn": None})
                else:
                    self._json(source.status())
                return
            if path == "/api/biome":
                self._biome(query)
                return
            if path == "/api/lod":
                self._lod(query)
                return
            if path == "/api/chunk":
                self._chunk(query)
                return
            if path == "/api/entities":
                source = get_source()
                if source is None:
                    self._json({"entities": []})
                    return
                dim = query.get("dim", [None])[0]
                dim = int(dim) if dim not in (None, "") else None
                ck = (id(source), dim)
                with CACHE_LOCK:
                    cached = ENTITY_CACHE.get(ck)
                if cached is None:
                    cached = source.entities(dim)
                    with CACHE_LOCK:
                        ENTITY_CACHE[ck] = cached
                self._json({"entities": cached})
                return
            if path == "/api/browse":
                target = query.get("path", ["~"])[0]
                self._json(browse(target))
                return
            if path.startswith("/api/"):
                self._error(404, "ruta API desconocida")
                return
            # estáticos
            if path == "/":
                path = "/index.html"
            rel = posixpath.normpath(path).lstrip("/")
            full = os.path.abspath(os.path.join(WEB, rel))
            if not full.startswith(WEB + os.sep) and full != WEB:
                self._error(403, "ruta fuera del directorio web")
                return
            if not os.path.isfile(full):
                self._error(404, "no encontrado")
                return
            ctype = {
                ".html": "text/html; charset=utf-8",
                ".js": "text/javascript; charset=utf-8",
                ".css": "text/css; charset=utf-8",
                ".json": "application/json; charset=utf-8",
                ".png": "image/png",
                ".svg": "image/svg+xml",
                ".ico": "image/x-icon",
            }.get(os.path.splitext(full)[1].lower(), "application/octet-stream")
            # ETag por mtime+tamaño: el navegador revalida barato y solo
            # vuelve a bajar el archivo si de verdad cambió
            stat = os.stat(full)
            etag = '"%x-%x"' % (stat.st_mtime_ns, stat.st_size)
            if self.headers.get("If-None-Match") == etag:
                self.send_response(304)
                self.send_header("ETag", etag)
                self.send_header("Cache-Control", "no-cache")
                self.end_headers()
                return
            with open(full, "rb") as fh:
                body = fh.read()
            compressible = ctype.startswith(
                ("text/", "application/json", "image/svg"))
            self._send(200, body, ctype,
                       extra={"ETag": etag, "Cache-Control": "no-cache"},
                       gzip_ok=compressible)
        except Exception as exc:  # noqa: BLE001
            traceback.print_exc()
            self._error(500, str(exc))

    def do_POST(self) -> None:  # noqa: N802
        parsed = urlparse(self.path)
        try:
            length = int(self.headers.get("Content-Length", "0") or 0)
            raw = self.rfile.read(length) if length else b"{}"
            body = json.loads(raw.decode("utf-8") or "{}")
        except (ValueError, json.JSONDecodeError) as exc:
            self._error(400, f"cuerpo JSON inválido: {exc}")
            return
        try:
            if parsed.path == "/api/open":
                world = body.get("world")
                seed = body.get("seed")
                if world:
                    source = open_source(path=str(world))
                elif seed is not None and str(seed) != "":
                    source = open_source(seed=str(seed))
                else:
                    self._error(400, "falta 'world' o 'seed'")
                    return
                self._json(source.status())
                return
            if parsed.path == "/api/close":
                with SOURCE_LOCK:
                    global SOURCE
                    old, SOURCE = SOURCE, None
                clear_caches()
                if old is not None:
                    old.close()
                self._json({"closed": True})
                return
            self._error(404, "ruta API desconocida")
        except ValueError as exc:
            self._error(400, str(exc))
        except Exception as exc:  # noqa: BLE001
            traceback.print_exc()
            self._error(500, str(exc))

    # ------------------------------------------------------------- chunk
    def _biome(self, query: dict) -> None:
        source = get_source()
        if not callable(getattr(source,"biome_at",None)):
            self._error(409,"biomas guardados no disponibles")
            return
        try:
            x,y,z,dim = (int(query.get(k,["0"])[0]) for k in ("x","y","z","dim"))
            if dim not in (0,1,2) or abs(x//16)>CHUNK_COORD_LIMIT or abs(z//16)>CHUNK_COORD_LIMIT or abs(y)>4096:
                raise ValueError("coordenadas fuera de límite")
        except ValueError:
            self._error(400,"coordenadas de bioma inválidas")
            return
        self._json({"x":x,"y":y,"z":z,"dim":dim,**source.biome_at(x,y,z,dim)})

    def _lod(self, query: dict) -> None:
        source = get_source()
        if not callable(getattr(source, "lod_tile", None)):
            self._error(409, "LOD no disponible para esta fuente")
            return
        batch = "tiles" in query
        try:
            dim = int(query.get("dim", ["0"])[0])
            if batch:
                raw = query["tiles"][0].split(";")
                if not 1 <= len(raw) <= 16:
                    raise ValueError("cantidad de tiles fuera de límite")
                coords = [tuple(map(int, pair.split(","))) for pair in raw]
                if any(len(p) != 2 for p in coords) or len(set(coords)) != len(coords):
                    raise ValueError("tiles inválidos o duplicados")
            else:
                coords = [(int(query.get("x", ["0"])[0]),int(query.get("z", ["0"])[0]))]
        except ValueError:
            self._error(400, "coordenadas LOD inválidas")
            return
        if dim != 0 or any(t * 4 < -CHUNK_COORD_LIMIT or t * 4 + 3 > CHUNK_COORD_LIMIT
                           for pair in coords for t in pair):
            self._error(400, "tile LOD fuera de límite")
            return
        parts = []
        for tx,tz in coords:
            key = (source, dim, tx, tz)  # never mix two saved worlds with the same seed
            with CACHE_LOCK:
                payload = LOD_CACHE.get(key)
                if payload is not None:
                    LOD_CACHE.move_to_end(key)
            if payload is None:
                payload = json_bytes(source.lod_tile(tx, tz))
                with CACHE_LOCK:
                    LOD_CACHE[key] = payload
                    LOD_CACHE.move_to_end(key)
                    while len(LOD_CACHE) > LOD_CACHE_MAX:
                        LOD_CACHE.popitem(last=False)
            parts.append(payload)
        body = b'{"tiles":[' + b','.join(parts) + b']}' if batch else parts[0]
        self._send(200, body, "application/json; charset=utf-8", gzip_ok=True, gzip_level=1)

    def _chunk(self, query: dict) -> None:
        source = get_source()
        if source is None:
            self._error(409, "no hay ningún mundo abierto")
            return
        try:
            cx = int(query.get("x", ["0"])[0])
            cz = int(query.get("z", ["0"])[0])
            dim = int(query.get("dim", ["0"])[0])
        except ValueError:
            self._error(400, "x, z y dim deben ser enteros")
            return
        if abs(cx) > CHUNK_COORD_LIMIT or abs(cz) > CHUNK_COORD_LIMIT:
            self._error(400, "coordenada de chunk fuera de límite")
            return
        if dim not in (0, 1, 2):
            self._error(400, "dimensión no soportada")
            return
        binary = query.get("format", [""])[0] == "bin"
        content_type = "application/x-minecraftvisor-chunk" if binary else "application/json; charset=utf-8"
        ck = (id(source), dim, cx, cz, binary)
        with CACHE_LOCK:
            cached = CHUNK_CACHE.get(ck)
            if cached is not None:
                CHUNK_CACHE.move_to_end(ck)
        if cached is not None:
            self._send(200, cached, content_type, gzip_ok=True, gzip_level=1)
            return
        try:
            data = source.chunk(cx, cz, dim)
        except Exception as exc:  # noqa: BLE001
            traceback.print_exc()
            self._error(500, f"error leyendo el chunk: {exc}")
            return
        if data is None:
            data = {"x": cx, "z": cz, "dim": dim, "sections": [], "empty": True}
        payload = encode_chunk(data) if binary else json_bytes(data)
        cache_chunk(ck, payload)
        self._send(200, payload, content_type, gzip_ok=True, gzip_level=1)


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Visor web de mundos Minecraft Bedrock")
    parser.add_argument("--world", help="carpeta del mundo o archivo .mcworld")
    parser.add_argument("--seed", help="semilla para la vista previa procedural")
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", type=int, default=8765)
    args = parser.parse_args(argv)

    if args.world:
        open_source(path=args.world)
    elif args.seed is not None:
        open_source(seed=args.seed)

    httpd = ThreadingHTTPServer((args.host, args.port), Handler)
    httpd.daemon_threads = True
    url = f"http://{args.host}:{args.port}/"
    print(f"Visor Minecraft Bedrock en {url}", flush=True)
    source = get_source()
    if source is not None:
        st = source.status()
        print(f"  modo: {st['mode']} · {st['world']}", flush=True)
    try:
        httpd.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        httpd.server_close()
        source = get_source()
        if source is not None:
            source.close()
    return 0


if __name__ == "__main__":
    sys.exit(main())
