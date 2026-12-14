// Conservative connectivity of the six faces of a 16^3 voxel section.
// Face bits: -X,+X,-Y,+Y,-Z,+Z. Partial blocks are passable.
const seen = new Uint8Array(4096);
const queue = new Uint16Array(4096);
function boundary(p) {
  const x = p & 15, z = (p >> 4) & 15, y = p >> 8;
  return (x === 0 ? 1 : x === 15 ? 2 : 0) |
    (y === 0 ? 4 : y === 15 ? 8 : 0) |
    (z === 0 ? 16 : z === 15 ? 32 : 0);
}
export function sectionLinks(codes, base, full, flags, out, offset = 0) {
  const open = ~flags & 63;
  out.fill(0, offset, offset + 6);
  if (!open) return;
  if (!(open & (open - 1))) {
    for (let i = 0; i < 6; i++) if (open & (1 << i)) out[offset + i] = open;
    return;
  }
  const pass = p => !full[codes[base + p] & 4095];
  seen.fill(0);
  // Only components reaching a face can be used to traverse a section.
  for (let p = 0; p < 4096; p++) {
    if (!boundary(p) || seen[p] || !pass(p)) continue;
    let mask = 0, head = 0, tail = 1;
    queue[0] = p; seen[p] = 1;
    const add = n => { if (!seen[n] && pass(n)) { seen[n] = 1; queue[tail++] = n; } };
    while (head < tail) {
      const n = queue[head++], b = boundary(n);
      mask |= b;
      // Once one component touches all open faces, no other component can add links.
      if (mask === open) {
        for (let i = 0; i < 6; i++) if (open & (1 << i)) out[offset + i] = open;
        return;
      }
      if (!(b & 1)) add(n - 1);
      if (!(b & 2)) add(n + 1);
      if (!(b & 4)) add(n - 256);
      if (!(b & 8)) add(n + 256);
      if (!(b & 16)) add(n - 16);
      if (!(b & 32)) add(n + 16);
    }
    for (let i = 0; i < 6; i++) if (mask & (1 << i)) out[offset + i] |= mask;
  }
}
