"""Pruebas del generador de semilla y del formato de chunk del visor.

Se ejecutan sin pytest:
    python3 -m unittest discover -s tests -v
"""
from __future__ import annotations

import base64
import os
import struct
import sys
import unittest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from visor.noise import fbm2, noise2, rand01
from visor.seed_source import SECTIONS, Y_MAX, SeedSource


def get_index(words, bits, position):
    per_word = 32 // bits
    word = words[position // per_word]
    shift = (position % per_word) * bits
    return (word >> shift) & ((1 << bits) - 1)


class TestNoise(unittest.TestCase):
    def test_deterministic(self):
        a = noise2(42, 1.5, -2.25, 7)
        b = noise2(42, 1.5, -2.25, 7)
        self.assertEqual(a, b)
        self.assertNotEqual(a, noise2(43, 1.5, -2.25, 7))

    def test_ranges(self):
        for i in range(50):
            v = fbm2(7, i * 0.37, -i * 0.11, 3, 4)
            self.assertGreaterEqual(v, -1.0)
            self.assertLessEqual(v, 1.0)
            r = rand01(7, i, -i, i * 2, 9)
            self.assertGreaterEqual(r, 0.0)
            self.assertLess(r, 1.0)


class TestSeedSource(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.src = SeedSource(12345)

    def test_status(self):
        st = self.src.status()
        self.assertEqual(st["mode"], "seed")
        self.assertEqual(st["seed"], 12345)
        self.assertEqual(st["dimensions"][0]["id"], 0)
        self.assertLess(st["spawn"]["y"], Y_MAX)

    def test_deterministic(self):
        other = SeedSource(12345)
        self.assertEqual(self.src.chunk(3, -2), other.chunk(3, -2))
        self.assertNotEqual(self.src.chunk(3, -2), SeedSource(54321).chunk(3, -2))

    def test_chunk_structure(self):
        chunk = self.src.chunk(0, 0)
        self.assertEqual((chunk["x"], chunk["z"], chunk["dim"]), (0, 0, 0))
        self.assertTrue(chunk["sections"])
        seen = set()
        for section in chunk["sections"]:
            self.assertGreaterEqual(section["cy"], -4)
            self.assertLess(section["cy"], SECTIONS - 4)
            seen.add(section["cy"])
            palette = [p["name"] for p in section["palette"]]
            self.assertIn(section["bits"], list(range(0, 17)))
            if section["bits"] == 0:
                self.assertEqual(len(palette), 1)
                continue
            words = struct.unpack(
                f'<{len(base64.b64decode(section["words"])) // 4}I',
                base64.b64decode(section["words"]))
            for pos in range(4096):
                self.assertLess(get_index(words, section["bits"], pos), len(palette))
        self.assertIn(0, seen)  # hay terreno en la superficie alrededor del spawn

    def test_sections_cover_terrain(self):
        chunk = self.src.chunk(10, 10)
        names = {p["name"] for s in chunk["sections"] for p in s["palette"]}
        self.assertIn("minecraft:stone", names)
        self.assertIn("minecraft:bedrock", names)

    def test_other_dimension_empty(self):
        self.assertIsNone(self.src.chunk(0, 0, dim=1))

    def test_subchunk_order_xzy(self):
        """El índice de subchunk es x·256 + z·16 + y (Y es la componente rápida).

        Si se leyera en el orden de Java (y·256 + z·16 + x), el suelo de
        bedrock aparecería como una pared vertical y el terreno se vería
        transpuesto.
        """
        chunk = self.src.chunk(0, 0)
        sections = {s["cy"]: s for s in chunk["sections"]}

        def block_at(x: int, y: int, z: int) -> str:
            cy = y // 16
            sec = sections.get(cy)
            if sec is None:
                return "minecraft:air"
            pos = x * 256 + z * 16 + (y - cy * 16)
            if sec["bits"] == 0:
                return sec["palette"][0]["name"]
            words = struct.unpack(
                f'<{len(base64.b64decode(sec["words"])) // 4}I',
                base64.b64decode(sec["words"]))
            idx = get_index(words, sec["bits"], pos)
            return sec["palette"][idx]["name"]

        for x, z in ((0, 0), (5, 9), (15, 15)):
            self.assertEqual(block_at(x, -64, z), "minecraft:bedrock")
            self.assertEqual(block_at(x, 200, z), "minecraft:air")
        # una columna normal: superficie sólida sobre el nivel del mar y aire arriba
        surface = [y for y in range(200, -65, -1) if block_at(8, y, 8) != "minecraft:air"]
        self.assertTrue(surface)
        self.assertGreater(surface[0], -60)
        self.assertLess(surface[0], 200)

    def test_cache(self):
        a = self.src.chunk(5, 5)
        b = self.src.chunk(5, 5)
        self.assertIs(a, b)


if __name__ == "__main__":
    unittest.main()
