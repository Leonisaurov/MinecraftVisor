"""Preserve the exact procedural generator output across optimization changes."""
import hashlib
import json
import unittest
from visor.seed_source import SeedSource

class TestSeedReference(unittest.TestCase):
    def test_procedural_reference(self):
        coords = [(x,z) for x in range(-3,4) for z in range(-3,4)]
        coords += [(10000,-20000),(-1500000,1500000),(1874999,1874999)]
        seeds = [0,123456789,-1,-9223372036854775808,9223372036854775807]
        h = hashlib.sha256()
        for seed in seeds:
            source = SeedSource(seed)
            for x,z in coords:
                h.update(json.dumps(source._generate(x,z), sort_keys=True,
                    separators=(',',':')).encode())
        # Produced by the unoptimized generator at a45926a, 260 chunks.
        self.assertEqual(h.hexdigest(), 'cd7eca8cc00fa8eecd729173379379d94857733775bd0fb8b1fb4bc7e8b586d3')
