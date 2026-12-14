"""Pruebas de la caché de chunks HTTP del servidor del visor."""
from __future__ import annotations

import json
import threading
import unittest
import urllib.request
from http.server import ThreadingHTTPServer

from visor import server


class TestChunkCache(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        server.open_source(seed="123")
        cls.httpd = ThreadingHTTPServer(("127.0.0.1", 0), server.Handler)
        cls.port = cls.httpd.server_address[1]
        cls.thread = threading.Thread(target=cls.httpd.serve_forever, daemon=True)
        cls.thread.start()

    @classmethod
    def tearDownClass(cls) -> None:
        cls.httpd.shutdown()
        cls.httpd.server_close()
        with server.SOURCE_LOCK:
            source, server.SOURCE = server.SOURCE, None
        if source is not None:
            source.close()
        server.clear_caches()

    def _get(self, path: str) -> bytes:
        return urllib.request.urlopen(
            f"http://127.0.0.1:{self.port}{path}", timeout=30).read()

    def test_repeated_chunk_hits_cache(self) -> None:
        source = server.get_source()
        calls = {"n": 0}
        original = source.chunk

        def counted(*args, **kwargs):
            calls["n"] += 1
            return original(*args, **kwargs)

        source.chunk = counted
        try:
            first = self._get("/api/chunk?x=2&z=3&dim=0")
            second = self._get("/api/chunk?x=2&z=3&dim=0")
        finally:
            del source.chunk
        self.assertEqual(first, second)
        self.assertEqual(calls["n"], 1, "la segunda petición debería venir de la caché")
        data = json.loads(first)
        self.assertEqual((data["x"], data["z"], data["dim"]), (2, 3, 0))

    def test_distinct_chunks_decode_once_each(self) -> None:
        source = server.get_source()
        seen = []
        original = source.chunk

        def counted(cx, cz, dim=0):
            seen.append((cx, cz, dim))
            return original(cx, cz, dim)

        source.chunk = counted
        try:
            a = self._get("/api/chunk?x=40&z=41&dim=0")
            b = self._get("/api/chunk?x=41&z=41&dim=0")
            a2 = self._get("/api/chunk?x=40&z=41&dim=0")
        finally:
            del source.chunk
        self.assertEqual(seen, [(40, 41, 0), (41, 41, 0)])
        self.assertEqual(a, a2)
        self.assertNotEqual(a, b)

    def test_binary_http_compatibility(self):
        from test_chunk_binary import decode_reference
        data = json.loads(self._get("/api/chunk?x=7&z=-9&dim=0"))
        b = self._get("/api/chunk?x=7&z=-9&dim=0&format=bin")
        self.assertEqual(decode_reference(b), data)
        self.assertEqual(b, self._get("/api/chunk?x=7&z=-9&dim=0&format=bin"))

    def test_lod_http_cache_and_bounds(self):
        from urllib.error import HTTPError
        source = server.get_source()
        calls = []
        original = source.lod_tile
        def counted(x,z):
            calls.append((x,z))
            return original(x,z)
        source.lod_tile = counted
        try:
            a = self._get("/api/lod?x=-3&z=5")
            self.assertEqual(a,self._get("/api/lod?x=-3&z=5"))
            self.assertEqual(calls,[(-3,5)])
            self.assertTrue(json.loads(a)["approximate"])
            batch = json.loads(self._get("/api/lod?tiles=-3,5%3B-2,5"))
            self.assertEqual(batch["tiles"][0],json.loads(a))
            self.assertEqual(calls,[(-3,5),(-2,5)])
            for path in ("/api/lod?x=foo", "/api/lod?x=999999", "/api/lod?dim=1", "/api/lod?tiles=0,0%3B0,0", "/api/lod?tiles=1,2,3"):
                with self.assertRaises(HTTPError) as e:
                    self._get(path)
                self.assertEqual(e.exception.code,400)
        finally:
            del source.lod_tile

    def test_seed_biome_not_fabricated(self):
        from urllib.error import HTTPError
        with self.assertRaises(HTTPError) as err:
            self._get("/api/biome?x=0&y=70&z=0")
        self.assertEqual(err.exception.code,409)

    def test_entities_cached_per_dimension(self) -> None:
        source = server.get_source()
        calls = {"n": 0}
        original = source.entities

        def counted(dim=None):
            calls["n"] += 1
            return original(dim)

        source.entities = counted
        try:
            first = self._get("/api/entities?dim=0")
            second = self._get("/api/entities?dim=0")
        finally:
            del source.entities
        self.assertEqual(first, second)
        self.assertEqual(calls["n"], 1)


if __name__ == "__main__":
    unittest.main()
