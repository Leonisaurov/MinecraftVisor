// Renderer WebGL2: mallas de chunks, cielo degradado, niebla y cámara.

function perspective(out, fovy, aspect, near, far) {
  const f = 1 / Math.tan(fovy / 2);
  const nf = 1 / (near - far);
  out[0] = f / aspect; out[1] = 0; out[2] = 0; out[3] = 0;
  out[4] = 0; out[5] = f; out[6] = 0; out[7] = 0;
  out[8] = 0; out[9] = 0; out[10] = (far + near) * nf; out[11] = -1;
  out[12] = 0; out[13] = 0; out[14] = 2 * far * near * nf; out[15] = 0;
  return out;
}

function lookAt(out, eye, target, up) {
  const z = norm(sub(eye, target));
  const x = norm(cross(up, z));
  const y = cross(z, x);
  out[0] = x[0]; out[1] = y[0]; out[2] = z[0]; out[3] = 0;
  out[4] = x[1]; out[5] = y[1]; out[6] = z[1]; out[7] = 0;
  out[8] = x[2]; out[9] = y[2]; out[10] = z[2]; out[11] = 0;
  out[12] = -dot(x, eye); out[13] = -dot(y, eye); out[14] = -dot(z, eye); out[15] = 1;
  return out;
}

function mul(out, a, b) {
  for (let c = 0; c < 4; c++) {
    for (let r = 0; r < 4; r++) {
      out[c * 4 + r] = a[r] * b[c * 4] + a[4 + r] * b[c * 4 + 1] +
        a[8 + r] * b[c * 4 + 2] + a[12 + r] * b[c * 4 + 3];
    }
  }
  return out;
}

const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const norm = (a) => {
  const l = Math.hypot(a[0], a[1], a[2]) || 1;
  return [a[0] / l, a[1] / l, a[2] / l];
};

function forwardVector(yaw, pitch) {
  const cp = Math.cos(pitch);
  return [Math.sin(yaw) * cp, Math.sin(pitch), -Math.cos(yaw) * cp];
}

const WORLD_VS = `#version 300 es
in uint aPos;
in uint aUV;
in vec4 aColor;
uniform mat4 uViewProj;
uniform vec3 uOffset;
uniform vec3 uCam;
flat out uint vTile;
out vec2 vLocal;
out float vShade;
out vec3 vColor;
out float vDist;
void main() {
  // posición empaquetada a 1/16 de bloque, con y desplazada 64
  vec3 local = vec3(float(aPos & 511u),
                    (float((aPos >> 18) & 8191u) - 1024.0),
                    float((aPos >> 9) & 511u)) / 16.0;
  vec3 world = local + uOffset;
  gl_Position = uViewProj * vec4(world, 1.0);
  vTile = aUV & 4095u;
  vLocal = vec2(float((aUV >> 12) & 15u), float((aUV >> 16) & 15u)) / 15.0;
  vShade = float((aUV >> 20) & 255u) / 255.0;
  vColor = aColor.rgb;
  vDist = length(world - uCam);
}`;

const WORLD_FS = `#version 300 es
precision mediump float;
flat in uint vTile;
in vec2 vLocal;
in float vShade;
in vec3 vColor;
in float vDist;
uniform sampler2D uAtlas;
uniform vec2 uAtlasSize;
uniform float uCols;
uniform float uTile;
uniform float uPitch;
uniform float uPad;
uniform float uAlpha;
uniform float uFogNear;
uniform float uFogFar;
uniform vec3 uFogColor;
out vec4 outColor;
void main() {
  float tileIndex = float(vTile);
  float tx = mod(tileIndex, uCols) * uPitch + uPad;
  float ty = floor(tileIndex / uCols) * uPitch + uPad;
  // centro de téxel: evita muestrear el tile vecino en los bordes (u=1, v=1)
  vec2 texel = vLocal * (uTile - 1.0) + 0.5;
  vec2 uv = (vec2(tx, ty) + texel) / uAtlasSize;
  vec4 tex = texture(uAtlas, uv);
  if (uAlpha > 0.95 && tex.a < 0.5) discard;
  vec3 rgb = tex.rgb * vShade * vColor;
  float fog = clamp((vDist - uFogNear) / max(1.0, uFogFar - uFogNear), 0.0, 1.0);
  rgb = mix(rgb, uFogColor, fog);
  outColor = vec4(rgb, tex.a * uAlpha);
}`;

const SKY_VS = `#version 300 es
out vec2 vPos;
void main() {
  vec2 p = vec2((gl_VertexID << 1) & 2, gl_VertexID & 2);
  vPos = p;
  // z = w -> profundidad 1.0: solo pasa donde no hay geometría dibujada
  gl_Position = vec4(p * 2.0 - 1.0, 1.0, 1.0);
}`;

const SKY_FS = `#version 300 es
precision mediump float;
in vec2 vPos;
uniform vec3 uHorizon;
uniform vec3 uZenith;
uniform float uPitch;
out vec4 outColor;
void main() {
  float t = clamp(vPos.y + uPitch * 0.35, 0.0, 1.0);
  vec3 col = mix(uHorizon, uZenith, pow(t, 0.8));
  outColor = vec4(col, 1.0);
}`;

function compile(gl, type, source) {
  const shader = gl.createShader(type);
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    throw new Error('shader: ' + gl.getShaderInfoLog(shader));
  }
  return shader;
}

function program(gl, vs, fs) {
  const p = gl.createProgram();
  gl.attachShader(p, compile(gl, gl.VERTEX_SHADER, vs));
  gl.attachShader(p, compile(gl, gl.FRAGMENT_SHADER, fs));
  gl.linkProgram(p);
  if (!gl.getProgramParameter(p, gl.LINK_STATUS)) {
    throw new Error('program: ' + gl.getProgramInfoLog(p));
  }
  return p;
}

// dx, dz, dy, cara abierta de la sección actual, cara opuesta del vecino
// (bit 0 = -x, 1 = +x, 2 = -y, 3 = +y, 4 = -z, 5 = +z)
const DIRS = [
  [1, 0, 0, 1, 0],
  [-1, 0, 0, 0, 1],
  [0, 0, 1, 5, 4],
  [0, 0, -1, 4, 5],
  [0, 1, 0, 3, 2],
  [0, -1, 0, 2, 3],
];

export class Renderer {
  constructor(canvas, atlas) {
    const gl = canvas.getContext('webgl2', {
      alpha: false, antialias: false, depth: true, preserveDrawingBuffer: false,
      powerPreference: 'high-performance',
    });
    if (!gl) throw new Error('WebGL2 no disponible');
    this.gl = gl;
    this.canvas = canvas;
    this.chunks = new Map();
    this.grid = new Map(); // clave de chunk -> entry (para el BFS de oclusión)
    this._visVersion = 0;
    this._visCache = { key: null, visited: null };
    this.maxChunks = 220;
    this.resScale = 1;
    this.sharedEbo = { u16: null, u32: null };
    this.sharedIndexBytes = 0;
    this.prog = program(gl, WORLD_VS, WORLD_FS);
    this.skyProg = program(gl, SKY_VS, SKY_FS);
    this.loc = {
      viewProj: gl.getUniformLocation(this.prog, 'uViewProj'),
      offset: gl.getUniformLocation(this.prog, 'uOffset'),
      cam: gl.getUniformLocation(this.prog, 'uCam'),
      atlas: gl.getUniformLocation(this.prog, 'uAtlas'),
      atlasSize: gl.getUniformLocation(this.prog, 'uAtlasSize'),
      cols: gl.getUniformLocation(this.prog, 'uCols'),
      tile: gl.getUniformLocation(this.prog, 'uTile'),
      pitch: gl.getUniformLocation(this.prog, 'uPitch'),
      pad: gl.getUniformLocation(this.prog, 'uPad'),
      alpha: gl.getUniformLocation(this.prog, 'uAlpha'),
      fogNear: gl.getUniformLocation(this.prog, 'uFogNear'),
      fogFar: gl.getUniformLocation(this.prog, 'uFogFar'),
      fogColor: gl.getUniformLocation(this.prog, 'uFogColor'),
    };
    this.skyLoc = {
      horizon: gl.getUniformLocation(this.skyProg, 'uHorizon'),
      zenith: gl.getUniformLocation(this.skyProg, 'uZenith'),
      pitch: gl.getUniformLocation(this.skyProg, 'uPitch'),
    };
    this.atlasMeta = null;
    this.atlasTex = gl.createTexture();
    this.skyVao = gl.createVertexArray();
    this._proj = new Float32Array(16);
    this._view = new Float32Array(16);
    this._viewProj = new Float32Array(16);
    this._visible = [];
    this._aPos = gl.getAttribLocation(this.prog, 'aPos');
    this._aUV = gl.getAttribLocation(this.prog, 'aUV');
    this._aColor = gl.getAttribLocation(this.prog, 'aColor');
    if (atlas) this.setAtlas(atlas, atlas.meta);
    gl.enable(gl.DEPTH_TEST);
    gl.enable(gl.CULL_FACE);
    gl.cullFace(gl.BACK);
    gl.frontFace(gl.CCW);
  }

  setAtlas(image, meta) {
    const gl = this.gl;
    this.atlasMeta = meta;
    gl.bindTexture(gl.TEXTURE_2D, this.atlasTex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, image);
    gl.generateMipmap(gl.TEXTURE_2D);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST_MIPMAP_LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAX_LEVEL, 2);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  }

  resize() {
    const dpr = Math.min(window.devicePixelRatio || 1, 1.5) * (this.resScale || 1);
    const w = Math.max(1, Math.floor(this.canvas.clientWidth * dpr));
    const h = Math.max(1, Math.floor(this.canvas.clientHeight * dpr));
    if (this.canvas.width !== w || this.canvas.height !== h) {
      this.canvas.width = w;
      this.canvas.height = h;
    }
    this.gl.viewport(0, 0, w, h);
    return { width: w, height: h };
  }

  // Un único EBO con el patrón 0,1,2, 0,2,3 repetido sirve para todos los
  // chunks: los índices de cada quad son siempre consecutivos desde su base.
  _sharedIndex(type, quads) {
    const gl = this.gl;
    const slot = this.sharedEbo[type];
    if (slot && slot.quads >= quads) return slot.buffer;
    let cap = slot ? slot.quads : 4096;
    while (cap < quads) cap *= 2;
    if (type === 'u16') cap = Math.min(cap, 16384);
    const arr = type === 'u16' ? new Uint16Array(cap * 6) : new Uint32Array(cap * 6);
    for (let q = 0, i = 0; q < cap; q++) {
      const base = q * 4;
      arr[i++] = base; arr[i++] = base + 1; arr[i++] = base + 2;
      arr[i++] = base; arr[i++] = base + 2; arr[i++] = base + 3;
    }
    const buffer = slot ? slot.buffer : gl.createBuffer();
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, buffer);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, arr, gl.STATIC_DRAW);
    this.sharedEbo[type] = { buffer, quads: cap };
    this.sharedIndexBytes = (this.sharedEbo.u16 ? this.sharedEbo.u16.quads * 12 : 0) +
      (this.sharedEbo.u32 ? this.sharedEbo.u32.quads * 24 : 0);
    return buffer;
  }

  _uploadMesh(data) {
    const gl = this.gl;
    const vao = gl.createVertexArray();
    gl.bindVertexArray(vao);
    const vbo = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
    gl.bufferData(gl.ARRAY_BUFFER, data.vertices, gl.STATIC_DRAW);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this._sharedIndex(data.indexType, data.quads));
    const stride = 12;
    const aPos = this._aPos;
    if (aPos >= 0) {
      gl.enableVertexAttribArray(aPos);
      gl.vertexAttribIPointer(aPos, 1, gl.UNSIGNED_INT, stride, 0);
    }
    const aUV = this._aUV;
    if (aUV >= 0) {
      gl.enableVertexAttribArray(aUV);
      gl.vertexAttribIPointer(aUV, 1, gl.UNSIGNED_INT, stride, 4);
    }
    const aColor = this._aColor;
    if (aColor >= 0) {
      gl.enableVertexAttribArray(aColor);
      gl.vertexAttribPointer(aColor, 4, gl.UNSIGNED_BYTE, true, stride, 8);
    }
    gl.bindVertexArray(null);
    return {
      vao, vbo, count: data.quads * 6,
      type: data.indexType === 'u16' ? gl.UNSIGNED_SHORT : gl.UNSIGNED_INT,
      bytes: data.vertices.byteLength,
      vertexCount: data.vertices.length / 3,
    };
  }

  // Memoria de mallas frente al formato anterior de 36 bytes/vértice.
  meshStats() {
    let packed = this.sharedIndexBytes, legacy = 0, vertices = 0, indices = 0;
    for (const entry of this.chunks.values()) {
      for (const mesh of [entry.solid, entry.liquid]) {
        if (!mesh) continue;
        packed += mesh.bytes;
        vertices += mesh.vertexCount;
        indices += mesh.count;
      }
    }
    legacy = vertices * 36 + indices * 4;
    return { packed, legacy, vertices, indices, chunks: this.chunks.size };
  }

  static chunkKey(cx, cz) {
    return (cx + 32768) * 65536 + (cz + 32768);
  }

  setChunk(key, cx, cz, solid, liquid, minY = -64, maxY = 320, sec = null) {
    this.removeChunk(key);
    if ((!solid || !solid.quads) && (!liquid || !liquid.quads)) return;
    const entry = {
      cx, cz, minY, maxY, solid: null, liquid: null,
      sec: sec ? new Uint8Array(sec) : null,
    };
    if (solid && solid.quads) entry.solid = this._uploadMesh(solid);
    if (liquid && liquid.quads) entry.liquid = this._uploadMesh(liquid);
    this.chunks.set(key, entry);
    this.grid.set(Renderer.chunkKey(cx, cz), entry);
    this._visVersion++;
  }

  removeChunk(key) {
    const entry = this.chunks.get(key);
    if (!entry) return;
    const gl = this.gl;
    for (const mesh of [entry.solid, entry.liquid]) {
      if (!mesh) continue;
      gl.deleteVertexArray(mesh.vao);
      gl.deleteBuffer(mesh.vbo);
    }
    this.chunks.delete(key);
    this.grid.delete(Renderer.chunkKey(entry.cx, entry.cz));
    this._visVersion++;
  }

  clear() {
    for (const key of [...this.chunks.keys()]) this.removeChunk(key);
  }

  // BFS sobre el grafo de secciones (estilo Sodium): una sección es alcanzable
  // si se puede entrar desde una vecina a través de caras no opacas. Se cachea
  // hasta que cambie la sección de la cámara o el conjunto de chunks cargados.
  _visibility(eye, far) {
    const cx0 = Math.floor(eye[0] / 16);
    const cz0 = Math.floor(eye[2] / 16);
    const sy0 = Math.max(0, Math.min(23, Math.floor(eye[1] / 16) + 4));
    const R = Math.ceil(far / 16) + 2;
    const start = this.grid.get(Renderer.chunkKey(cx0, cz0));
    if (!start || !start.sec) return null; // sin datos: no culling (conservador)
    // cámara incrustada en un bloque opaco: el mesher culla las caras internas
    // y se vería el exterior a través de la roca; mejor desactivar la oclusión
    if (start.sec[sy0] & 64) return null;
    const cacheKey = `${cx0},${cz0},${sy0},${R},${this._visVersion}`;
    if (this._visCache.key === cacheKey) return this._visCache.visited;

    const visited = new Map(); // clave de chunk -> máscara de 24 secciones
    const queued = new Set(); // clave*24+sy ya pendientes de expandir
    const queue = [];
    const mark = (cx, cz, sy) => {
      const key = Renderer.chunkKey(cx, cz);
      const mask = visited.get(key) || 0;
      visited.set(key, mask | (1 << sy));
    };
    const push = (cx, cz, sy) => {
      const key = Renderer.chunkKey(cx, cz);
      const qk = key * 24 + sy;
      if (queued.has(qk)) return;
      queued.add(qk);
      mark(cx, cz, sy);
      queue.push(cx, cz, sy);
    };
    const openOf = (cx, cz, sy) => {
      const entry = this.grid.get(Renderer.chunkKey(cx, cz));
      if (!entry) return 0; // sin chunk cargado no se propaga
      // el mesher marca la cara como "muro" cuando está llena de bloques
      // opacos, así que lo transitable es el complemento
      return entry.sec ? ~entry.sec[sy] & 63 : 63;
    };

    push(cx0, cz0, sy0);
    // si la cámara está incrustada en una sección opaca, las vecinas inmediatas
    // siguen siendo visibles: arranque conservador
    for (const [dx, dz, dy] of DIRS) {
      const ny = sy0 + dy;
      if (ny < 0 || ny > 23) continue;
      push(cx0 + dx, cz0 + dz, ny);
    }

    while (queue.length) {
      const sy = queue.pop(), cz = queue.pop(), cx = queue.pop();
      const open = openOf(cx, cz, sy) | (sy === sy0 && cx === cx0 && cz === cz0 ? 63 : 0);
      for (let d = 0; d < 6; d++) {
        const dir = DIRS[d];
        if (!(open & (1 << dir[3]))) continue;
        const ny = sy + dir[2];
        if (ny < 0 || ny > 23) continue;
        const nx = cx + dir[0], nz = cz + dir[1];
        if (Math.abs(nx - cx0) > R || Math.abs(nz - cz0) > R) continue;
        const entry = this.grid.get(Renderer.chunkKey(nx, nz));
        if (!entry) continue;
        const opaque = entry.sec && (entry.sec[ny] & 64);
        if (!opaque && (openOf(nx, nz, ny) & (1 << dir[4]))) {
          push(nx, nz, ny); // visible y atravesable
        } else {
          mark(nx, nz, ny); // visible pero sin propagar (muro opaco)
        }
      }
    }

    this._visCache.key = cacheKey;
    this._visCache.visited = visited;
    return visited;
  }

  // ¿Es visible la sección (x,y,z) según el último BFS de oclusión?
  sectionVisible(x, y, z) {
    const visited = this._visCache.visited;
    if (!visited) return true;
    const sy = Math.max(0, Math.min(23, Math.floor(y / 16) + 4));
    const mask = visited.get(Renderer.chunkKey(Math.floor(x / 16), Math.floor(z / 16)));
    return mask !== undefined && (mask & (1 << sy)) !== 0;
  }

  render(camera, opts = {}) {
    const gl = this.gl;
    const { width, height } = this.resize();
    const fogColor = opts.fogColor || [0.62, 0.78, 0.95];
    const far = opts.far || 256;
    const fwd = forwardVector(camera.yaw, camera.pitch);
    const eye = [camera.x, camera.y, camera.z];
    const view = lookAt(this._view, eye,
      [eye[0] + fwd[0], eye[1] + fwd[1], eye[2] + fwd[2]], [0, 1, 0]);
    const proj = perspective(this._proj, (opts.fov || 70) * Math.PI / 180,
      width / height, 0.08, far * 1.6);
    const viewProj = mul(this._viewProj, proj, view);

    gl.clearColor(fogColor[0], fogColor[1], fogColor[2], 1);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);

    gl.useProgram(this.prog);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.atlasTex);
    gl.uniform1i(this.loc.atlas, 0);
    gl.uniformMatrix4fv(this.loc.viewProj, false, viewProj);
    gl.uniform3f(this.loc.cam, eye[0], eye[1], eye[2]);
    gl.uniform2f(this.loc.atlasSize, this.atlasMeta.width, this.atlasMeta.height);
    gl.uniform1f(this.loc.cols, this.atlasMeta.cols);
    gl.uniform1f(this.loc.tile, this.atlasMeta.tile);
    gl.uniform1f(this.loc.pitch, this.atlasMeta.pitch);
    gl.uniform1f(this.loc.pad, this.atlasMeta.pad);
    gl.uniform1f(this.loc.fogNear, far * 0.55);
    gl.uniform1f(this.loc.fogFar, far);
    gl.uniform3f(this.loc.fogColor, fogColor[0], fogColor[1], fogColor[2]);

    const right = [Math.cos(camera.yaw), 0, Math.sin(camera.yaw)];
    const up = cross(right, fwd);
    const tanY = Math.tan((opts.fov || 70) * Math.PI / 360);
    const tanX = tanY * (width / height);

    const visible = this._visible;
    visible.length = 0;
    const visited = this._visibility(eye, far);
    const fx = fwd[0], fy = fwd[1], fz = fwd[2];
    const rx = right[0], rz = right[2];
    const ux = up[0], uy = up[1], uz = up[2];
    for (const entry of this.chunks.values()) {
      if (visited) {
        const mask = visited.get(Renderer.chunkKey(entry.cx, entry.cz));
        if (mask === undefined) continue;
        const sLo = Math.max(0, Math.floor(entry.minY / 16) + 4);
        const sHi = Math.min(23, Math.floor((entry.maxY - 1) / 16) + 4);
        if (((mask >>> sLo) & ((1 << (sHi - sLo + 1)) - 1)) === 0) continue;
      }
      const relx = entry.cx * 16 + 8 - eye[0];
      const rely = (entry.minY + entry.maxY) / 2 - eye[1];
      const relz = entry.cz * 16 + 8 - eye[2];
      const hy = Math.max(8, (entry.maxY - entry.minY) / 2);
      const depth = relx * fx + rely * fy + relz * fz;
      const rx2 = 8 * Math.abs(rx) + 8 * Math.abs(rz);
      const ry2 = 8 * Math.abs(ux) + hy * Math.abs(uy) + 8 * Math.abs(uz);
      const rz2 = 8 * Math.abs(fx) + hy * Math.abs(fy) + 8 * Math.abs(fz);
      const px = relx * rx + relz * rz;
      const py = relx * ux + rely * uy + relz * uz;
      if (depth + rz2 < 0.1 || depth - rz2 > far) continue;
      if (Math.abs(px) - rx2 > (depth + rz2) * tanX) continue;
      if (Math.abs(py) - ry2 > (depth + rz2) * tanY) continue;
      entry.depth = depth;
      visible.push(entry);
    }
    // de cerca a lejos para el pase opaco (early-z); el líquido se dibuja al revés
    visible.sort((a, b) => a.depth - b.depth);
    const maxChunks = opts.maxChunks || this.maxChunks || 220;
    if (visible.length > maxChunks) visible.length = maxChunks;

    gl.uniform1f(this.loc.alpha, 1.0);
    for (let i = 0; i < visible.length; i++) {
      const entry = visible[i];
      if (!entry.solid) continue;
      gl.uniform3f(this.loc.offset, entry.cx * 16, 0, entry.cz * 16);
      gl.bindVertexArray(entry.solid.vao);
      gl.drawElements(gl.TRIANGLES, entry.solid.count, entry.solid.type, 0);
    }

    // cielo al final del pase opaco: con test de profundidad solo rellena los
    // píxeles sin geometría, ahorrando el fill-rate de un pase a pantalla completa
    gl.depthMask(false);
    gl.depthFunc(gl.LEQUAL);
    gl.useProgram(this.skyProg);
    gl.bindVertexArray(this.skyVao);
    gl.uniform3f(this.skyLoc.horizon, fogColor[0], fogColor[1], fogColor[2]);
    gl.uniform3f(this.skyLoc.zenith, 0.25, 0.48, 0.86);
    gl.uniform1f(this.skyLoc.pitch, camera.pitch);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.depthFunc(gl.LESS);
    gl.depthMask(true);

    // el pase de líquidos vuelve a usar el programa del mundo
    gl.useProgram(this.prog);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
    gl.depthMask(false);
    gl.uniform1f(this.loc.alpha, 0.72);
    for (let i = visible.length - 1; i >= 0; i--) {
      const entry = visible[i];
      if (!entry.liquid) continue;
      gl.uniform3f(this.loc.offset, entry.cx * 16, 0, entry.cz * 16);
      gl.bindVertexArray(entry.liquid.vao);
      gl.drawElements(gl.TRIANGLES, entry.liquid.count, entry.liquid.type, 0);
    }
    gl.depthMask(true);
    gl.disable(gl.BLEND);
    gl.bindVertexArray(null);
    return { visible: visible.length, total: this.chunks.size };
  }

  // proyección de un punto del mundo a pantalla (para marcadores)
  project(camera, x, y, z, width, height, fov = 70) {
    const fwd = forwardVector(camera.yaw, camera.pitch);
    const eye = [camera.x, camera.y, camera.z];
    const right = [Math.cos(camera.yaw), 0, Math.sin(camera.yaw)];
    const up = cross(right, fwd);
    const rel = [x - eye[0], y - eye[1], z - eye[2]];
    const depth = dot(rel, fwd);
    if (depth < 0.1) return null;
    const tanY = Math.tan(fov * Math.PI / 360);
    const tanX = tanY * (width / height);
    const sx = (dot(rel, right) / (depth * tanX)) * 0.5 + 0.5;
    const sy = (-dot(rel, up) / (depth * tanY)) * 0.5 + 0.5;
    return { x: sx * width, y: sy * height, depth };
  }
}
