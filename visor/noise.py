"""Ruido determinista por semilla (value noise + fBm) sin dependencias.

Todo se calcula con enteros de 64 bits y una mezcla estilo splitmix64, así que
el mismo (semilla, coordenada, sal) produce siempre el mismo valor en cualquier
máquina. Se usa para la vista previa procedural del modo semilla.
"""
from __future__ import annotations

MASK64 = (1 << 64) - 1
GOLDEN = 0x9E3779B97F4A7C15


def _mix(x: int) -> int:
    x = (x + GOLDEN) & MASK64
    z = x
    z = ((z ^ (z >> 30)) * 0xBF58476D1CE4E5B9) & MASK64
    z = ((z ^ (z >> 27)) * 0x94D049BB133111EB) & MASK64
    return (z ^ (z >> 31)) & MASK64


def hash_int(seed: int, x: int, y: int, z: int, salt: int) -> int:
    h = (seed & MASK64) ^ (salt * GOLDEN & MASK64)
    h = _mix(h ^ (x * 0xD6E8FEB86659FD93 & MASK64))
    h = _mix(h ^ (y * 0xA5A3564E27F8862F & MASK64))
    h = _mix(h ^ (z * 0x9E3779B97F4A7C15 & MASK64))
    return h


def rand01(seed: int, x: int, y: int, z: int, salt: int) -> float:
    return (hash_int(seed, x, y, z, salt) >> 11) * (1.0 / 9007199254740992.0)


def _smooth(t: float) -> float:
    return t * t * (3.0 - 2.0 * t)


def _lerp(a: float, b: float, t: float) -> float:
    return a + (b - a) * t


def noise2(seed: int, x: float, z: float, salt: int) -> float:
    """Value noise 2D en [-1, 1]."""
    xi = int(x // 1)
    zi = int(z // 1)
    fx = x - xi
    fz = z - zi
    u = _smooth(fx)
    v = _smooth(fz)
    a = rand01(seed, xi, 0, zi, salt)
    b = rand01(seed, xi + 1, 0, zi, salt)
    c = rand01(seed, xi, 0, zi + 1, salt)
    d = rand01(seed, xi + 1, 0, zi + 1, salt)
    return (_lerp(_lerp(a, b, u), _lerp(c, d, u), v) * 2.0) - 1.0


def noise3(seed: int, x: float, y: float, z: float, salt: int) -> float:
    """Value noise 3D en [-1, 1]."""
    xi, yi, zi = int(x // 1), int(y // 1), int(z // 1)
    fx, fy, fz = x - xi, y - yi, z - zi
    u, v, w = _smooth(fx), _smooth(fy), _smooth(fz)
    c000 = rand01(seed, xi, yi, zi, salt)
    c100 = rand01(seed, xi + 1, yi, zi, salt)
    c010 = rand01(seed, xi, yi + 1, zi, salt)
    c110 = rand01(seed, xi + 1, yi + 1, zi, salt)
    c001 = rand01(seed, xi, yi, zi + 1, salt)
    c101 = rand01(seed, xi + 1, yi, zi + 1, salt)
    c011 = rand01(seed, xi, yi + 1, zi + 1, salt)
    c111 = rand01(seed, xi + 1, yi + 1, zi + 1, salt)
    x00 = _lerp(c000, c100, u)
    x10 = _lerp(c010, c110, u)
    x01 = _lerp(c001, c101, u)
    x11 = _lerp(c011, c111, u)
    y0 = _lerp(x00, x10, v)
    y1 = _lerp(x01, x11, v)
    return (_lerp(y0, y1, w) * 2.0) - 1.0


def fbm2(seed: int, x: float, z: float, salt: int, octaves: int = 4,
         lacunarity: float = 2.0, gain: float = 0.5) -> float:
    total = 0.0
    amp = 1.0
    norm = 0.0
    for i in range(octaves):
        total += noise2(seed, x, z, salt + i) * amp
        norm += amp
        amp *= gain
        x *= lacunarity
        z *= lacunarity
    return total / norm if norm else 0.0


def fbm3(seed: int, x: float, y: float, z: float, salt: int, octaves: int = 3,
         lacunarity: float = 2.0, gain: float = 0.5) -> float:
    total = 0.0
    amp = 1.0
    norm = 0.0
    for i in range(octaves):
        total += noise3(seed, x, y, z, salt + i) * amp
        norm += amp
        amp *= gain
        x *= lacunarity
        y *= lacunarity
        z *= lacunarity
    return total / norm if norm else 0.0


# ---------------------------------------------------------------------------
# Versión vectorizada con numpy (opcional): mismo hash y mismo ruido, para
# generar chunks completos de golpe. Si numpy no está instalado, estas
# funciones no se usan y el modo semilla cae en la versión escalar.
# ---------------------------------------------------------------------------
try:
    import numpy as _np
except ImportError:  # pragma: no cover - entorno sin numpy
    _np = None


def has_numpy() -> bool:
    return _np is not None


def _mix_np(x):
    z = x + _np.uint64(GOLDEN)
    z = (z ^ (z >> _np.uint64(30))) * _np.uint64(0xBF58476D1CE4E5B9)
    z = (z ^ (z >> _np.uint64(27))) * _np.uint64(0x94D049BB133111EB)
    return z ^ (z >> _np.uint64(31))


def _coord_u64(a):
    """Convierte una coordenada (posiblemente negativa o float) a uint64."""
    np = _np
    arr = np.asarray(a)
    if arr.dtype.kind == "f":
        arr = arr.astype(np.int64)
    return arr.astype(np.uint64)


def _hash_x_np(seed: int, x, salt: int):
    np = _np
    h = np.uint64(seed & MASK64) ^ np.uint64((salt * GOLDEN) & MASK64)
    return _mix_np(h ^ (_coord_u64(x) * np.uint64(0xD6E8FEB86659FD93)))


def _hash_y_np(h, y):
    return _mix_np(h ^ (_coord_u64(y) * _np.uint64(0xA5A3564E27F8862F)))


def _hash_z_np(h, z):
    return _mix_np(h ^ (_coord_u64(z) * _np.uint64(0x9E3779B97F4A7C15)))


def hash_int_np(seed: int, x, y, z, salt: int):
    """Hash vectorizado: acepta escalares o arrays y devuelve uint64."""
    return _hash_z_np(_hash_y_np(_hash_x_np(seed, x, salt), y), z)


def _unit_np(h):
    return (h >> _np.uint64(11)).astype(_np.float64) * (1.0 / 9007199254740992.0)


def rand01_np(seed: int, x, y, z, salt: int):
    return _unit_np(hash_int_np(seed, x, y, z, salt))


def noise2_np(seed: int, x, z, salt: int):
    np = _np
    xi = np.floor(x)
    zi = np.floor(z)
    fx = x - xi
    fz = z - zi
    u = fx * fx * (3.0 - 2.0 * fx)
    v = fz * fz * (3.0 - 2.0 * fz)
    xi = xi.astype(np.int64)
    zi = zi.astype(np.int64)
    # Share the identical x/y hash prefixes across the lattice corners.
    h0 = _hash_y_np(_hash_x_np(seed, xi, salt), 0)
    h1 = _hash_y_np(_hash_x_np(seed, xi + 1, salt), 0)
    a = _unit_np(_hash_z_np(h0, zi))
    b = _unit_np(_hash_z_np(h1, zi))
    c = _unit_np(_hash_z_np(h0, zi + 1))
    d = _unit_np(_hash_z_np(h1, zi + 1))
    return ((a + (b - a) * u) + ((c + (d - c) * u) - (a + (b - a) * u)) * v) * 2.0 - 1.0


def noise3_np(seed: int, x, y, z, salt: int):
    np = _np
    xi, yi, zi = np.floor(x), np.floor(y), np.floor(z)
    fx, fy, fz = x - xi, y - yi, z - zi
    u = fx * fx * (3.0 - 2.0 * fx)
    v = fy * fy * (3.0 - 2.0 * fy)
    w = fz * fz * (3.0 - 2.0 * fz)
    xi, yi, zi = xi.astype(np.int64), yi.astype(np.int64), zi.astype(np.int64)
    hx0 = _hash_x_np(seed, xi, salt)
    hx1 = _hash_x_np(seed, xi + 1, salt)
    h00, h10 = _hash_y_np(hx0, yi), _hash_y_np(hx1, yi)
    h01, h11 = _hash_y_np(hx0, yi + 1), _hash_y_np(hx1, yi + 1)
    c000 = _unit_np(_hash_z_np(h00, zi))
    c100 = _unit_np(_hash_z_np(h10, zi))
    c010 = _unit_np(_hash_z_np(h01, zi))
    c110 = _unit_np(_hash_z_np(h11, zi))
    c001 = _unit_np(_hash_z_np(h00, zi + 1))
    c101 = _unit_np(_hash_z_np(h10, zi + 1))
    c011 = _unit_np(_hash_z_np(h01, zi + 1))
    c111 = _unit_np(_hash_z_np(h11, zi + 1))
    x00 = c000 + (c100 - c000) * u
    x10 = c010 + (c110 - c010) * u
    x01 = c001 + (c101 - c001) * u
    x11 = c011 + (c111 - c011) * u
    y0 = x00 + (x10 - x00) * v
    y1 = x01 + (x11 - x01) * v
    return ((y0 + (y1 - y0) * w) * 2.0) - 1.0


def fbm2_np(seed: int, x, z, salt: int, octaves: int = 4,
            lacunarity: float = 2.0, gain: float = 0.5):
    total = 0.0
    amp = 1.0
    norm = 0.0
    for i in range(octaves):
        total = total + noise2_np(seed, x, z, salt + i) * amp
        norm += amp
        amp *= gain
        x = x * lacunarity
        z = z * lacunarity
    return total / norm if norm else total


def fbm3_np(seed: int, x, y, z, salt: int, octaves: int = 3,
            lacunarity: float = 2.0, gain: float = 0.5):
    total = 0.0
    amp = 1.0
    norm = 0.0
    for i in range(octaves):
        total = total + noise3_np(seed, x, y, z, salt + i) * amp
        norm += amp
        amp *= gain
        x = x * lacunarity
        y = y * lacunarity
        z = z * lacunarity
    return total / norm if norm else total
