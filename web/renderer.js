import { actorYaw, eligibleEntity, packActorInstance, poseEntityMesh, bonePalette, rigVertexData, rigBoxes, paletteRadius, ENTITY_INSTANCE_FLOATS, MAX_ENTITY_INSTANCES } from './entity_models.js';
import { AtlasAnimator } from './atlas_animation.js';
import { buildLodMesh, lodRuns, lodIndices, lodSkirtRuns, lodMask, lodCube, buildLodVegetation, lodTreeTier, TREE_STRIDE, worldLodRuns } from './lod.js';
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

// Dirección fija del sol (unitaria): alto y hacia el noroeste, como referencia
// visual de orientación mientras se vuela.
const SUN = (() => {
  const v = [-0.42, 0.58, -0.7];
  const l = Math.hypot(v[0], v[1], v[2]);
  return [v[0] / l, v[1] / l, v[2] / l];
})();

const WORLD_VS = `#version 300 es
in uint aPos;
in uint aUV;
in vec4 aColor;
uniform mat4 uViewProj;
uniform vec3 uOffset;
uniform vec3 uCam;
uniform float uCols;
uniform float uPitch;
uniform float uPad;
flat out vec2 vTilePos;
flat out float vRepU;
flat out float vRepV;
out vec2 vLocal;
out float vShade;
out vec3 vColor;
out float vDist;
void main() {
  // posición empaquetada a 1/16 de bloque, con y desplazada 64
  vec3 local = vec3(float(aPos & 511u) - 16.0,
                    (float((aPos >> 18) & 8191u) - 1024.0),
                    float((aPos >> 9) & 511u) - 16.0) / 16.0;
  vec3 world = local + uOffset;
  gl_Position = uViewProj * vec4(world, 1.0);
  // origen del tile calculado una vez por vértice, no por fragmento
  float tile = float(aUV & 4095u);
  vTilePos = vec2(mod(tile, uCols), floor(tile / uCols)) * uPitch + uPad;
  // repeticiones de textura para caras fusionadas (greedy)
  vRepU = float((aUV >> 28) & 15u) + 1.0;
  vRepV = floor(aColor.a * 255.0 + 0.5) + 1.0;
  vLocal = vec2(float((aUV >> 12) & 15u), float((aUV >> 16) & 15u)) / 15.0;
  vShade = float((aUV >> 20) & 255u) / 255.0;
  vColor = aColor.rgb;
  vDist = length(world - uCam);
}`;

const WORLD_FS_COMMON = `#version 300 es
precision highp float;
flat in vec2 vTilePos;
flat in float vRepU;
flat in float vRepV;
in vec2 vLocal;
in float vShade;
in vec3 vColor;
in float vDist;
uniform sampler2D uAtlas;
uniform vec2 uAtlasSize;
uniform float uTile;
uniform float uAlpha;
uniform float uFogNear;
uniform float uFogFar;
uniform vec3 uFogColor;
out vec4 outColor;
void main() {
  // centro de téxel dentro del tile, con repetición para quads fusionados
  vec2 repeatUV = vLocal * vec2(vRepU, vRepV);
  vec2 local = vec2(vRepU > 1.0 ? fract(repeatUV.x) : vLocal.x,
                    vRepV > 1.0 ? fract(repeatUV.y) : vLocal.y);
  vec2 texel = local * (uTile - 1.0) + 0.5;
  vec2 uv = (vTilePos + texel) / uAtlasSize;
  vec2 scale = (uTile - 1.0) / uAtlasSize;
  vec4 tex = textureGrad(uAtlas, uv, dFdx(repeatUV) * scale, dFdy(repeatUV) * scale);
`;

// Pase opaco: SIN discard para no perder el early-z (clave en GPU móvil).
const WORLD_FS = WORLD_FS_COMMON + `  vec3 rgb = tex.rgb * vShade * vColor;
  float fog = clamp((vDist - uFogNear) / max(1.0, uFogFar - uFogNear), 0.0, 1.0);
  rgb = mix(rgb, uFogColor, fog);
  outColor = vec4(rgb, tex.a * uAlpha);
}`;

// Pase de recorte (hojas, cristal, plantas...): aquí sí hace falta descartar.
const WORLD_FS_CUTOUT = WORLD_FS_COMMON + `  if (tex.a < 0.5) discard;
  vec3 rgb = tex.rgb * vShade * vColor;
  float fog = clamp((vDist - uFogNear) / max(1.0, uFogFar - uFogNear), 0.0, 1.0);
  rgb = mix(rgb, uFogColor, fog);
  outColor = vec4(rgb, tex.a * uAlpha);
}`;

const LOD_VS = `#version 300 es
layout(location=0) in vec3 aPosition;
layout(location=1) in vec3 aRGB;
uniform mat4 uViewProj;
uniform vec3 uOffset;
uniform vec3 uCam;
out vec3 vRGB;
out float vDist;
void main() {
  vec3 p=aPosition+uOffset;
  gl_Position=uViewProj*vec4(p,1.0);
  vRGB=aRGB;
  vDist=length(p-uCam);
}`;
const LOD_VEG_VS = `#version 300 es
precision highp int;
layout(location=0) in vec4 aCube;
layout(location=1) in vec3 aBase;
layout(location=2) in uvec3 aTree; // height, chunk, has leaves
layout(location=3) in vec3 aTrunk;
layout(location=4) in vec3 aCrown;
uniform mat4 uViewProj;
uniform vec3 uOffset;
uniform vec3 uCam;
uniform uint uChunkMask;
uniform int uTreeTier;
out vec3 vRGB;
out float vDist;
void main(){
  int part=gl_VertexID/36;
  bool leafy=aTree.z!=0u;
  if((uChunkMask & (1u<<aTree.y))==0u || (!leafy && part>0)){
    gl_Position=vec4(2.0,2.0,2.0,1.0);vRGB=vec3(0.0);vDist=0.0;return;
  }
  float h=float(aTree.x);
  vec3 base=aBase,size=vec3(1.0,h,1.0),color=aTrunk;
  if(leafy && uTreeTier==1){
    base+=vec3(-2.0,h-3.0,-2.0);size=vec3(5.0,4.0,5.0);color=aCrown;
  }else if(part==1){
    base+=vec3(-2.0,h-3.0,-2.0);size=vec3(5.0,2.0,5.0);color=aCrown;
  }else if(part==2){
    base+=vec3(-1.0,h-1.0,-1.0);size=vec3(3.0,2.0,3.0);color=aCrown;
  }
  vec3 p=base+aCube.xyz*size+uOffset;
  gl_Position=uViewProj*vec4(p,1.0);
  vRGB=color*aCube.w;vDist=length(p-uCam);
}`;
const LOD_FS = `#version 300 es
precision highp float;
in vec3 vRGB;
in float vDist;
uniform vec3 uFogColor;
uniform float uFogNear;
uniform float uFogFar;
out vec4 outColor;
void main() {
  float fog=clamp((vDist-uFogNear)/max(1.0,uFogFar-uFogNear),0.0,1.0);
  outColor=vec4(mix(vRGB,uFogColor,fog),1.0);
}`;

const ENTITY_VS=`#version 300 es
precision highp int;
layout(location=0) in vec3 aPosition;
layout(location=1) in vec2 aUV;
layout(location=2) in float aShade;
uniform mat4 uViewProj;
layout(location=3) in vec3 aOffset;
layout(location=4) in vec2 aYaw;
layout(location=5) in float aScale;
layout(location=6) in vec4 aRig;
uniform bool uRigged;
uniform vec4 uBoneRows[192];
uniform vec3 uCam;
out vec2 vUV;
out float vShade;
out float vDist;
void main(){
  vec3 position=aPosition;
  if(uRigged){
    int row=int(aRig.w)*3;vec4 p=vec4(aRig.xyz,1.0);
    position=vec3(dot(uBoneRows[row],p),dot(uBoneRows[row+1],p),dot(uBoneRows[row+2],p));
  }
  vec3 q=position*aScale;
  vec3 p=vec3(aYaw.x*q.x+aYaw.y*q.z,q.y,-aYaw.y*q.x+aYaw.x*q.z)+aOffset;
  gl_Position=uViewProj*vec4(p,1.0);vUV=aUV;vShade=aShade;vDist=length(p-uCam);
}`;
const ENTITY_FS=`#version 300 es
precision highp float;
in vec2 vUV;
in float vShade;
in float vDist;
uniform sampler2D uTexture;
uniform vec3 uFogColor;
uniform float uFogNear;
uniform float uFogFar;
out vec4 outColor;
void main(){
  vec4 t=texture(uTexture,vUV);if(t.a<.5)discard;
  float fog=clamp((vDist-uFogNear)/max(1.0,uFogFar-uFogNear),0.0,1.0);
  outColor=vec4(mix(t.rgb*vShade,uFogColor,fog),1.0);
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
uniform vec2 uSun;
uniform float uAspect;
out vec4 outColor;
void main() {
  float t = clamp(vPos.y + uPitch * 0.35, 0.0, 1.0);
  vec3 col = mix(uHorizon, uZenith, pow(t, 0.8));
  // sol: disco + halo suaves, proyectado por la CPU a coordenadas de pantalla
  vec2 p = vPos * 2.0 - 1.0;
  vec2 s = uSun;
  p.x *= uAspect;
  s.x *= uAspect;
  float d = length(p - s);
  float glow = exp(-d * d * 9.0);
  float disc = 1.0 - smoothstep(0.03, 0.055, d);
  col += vec3(1.0, 0.86, 0.6) * glow * 0.16;
  col = mix(col, vec3(1.0, 0.95, 0.8), disc * 0.9);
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
// La misma tabla en plano: el BFS de oclusión la recorre miles de veces por
// actualización y desestructurar arrays allí generaba basura constante.
const DIRS_FLAT = new Int8Array(DIRS.flat());

// Rachas contiguas de secciones visibles: dibujar solo esas secciones evita
// mandar a la GPU todo el chunk cuando el BFS solo alcanza una franja.
const RUN_START = new Int32Array(24);
const RUN_QUADS = new Int32Array(24);
function sectionRuns(counts, mask) {
  let n = 0, before = 0, active = false;
  for (let i = 0; i < 24; i++) {
    const count = counts[i];
    if (!count) continue; // empty sections have no index gap
    if (mask & (1 << i)) {
      if (!active) { RUN_START[n] = before; RUN_QUADS[n++] = 0; active = true; }
      RUN_QUADS[n - 1] += count;
    } else active = false;
    before += count;
  }
  return n;
}

export class Renderer {
  constructor(canvas, atlas) {
    const gl = canvas.getContext('webgl2', {
      alpha: false, antialias: false, depth: true, stencil: false,
      preserveDrawingBuffer: false, desynchronized: true,
      powerPreference: 'high-performance',
    });
    if (!gl) throw new Error('WebGL2 no disponible');
    this.gl = gl;
    this.canvas = canvas;
    // en pantallas táctiles el DPR alto multiplica el fill-rate sin aportar
    // detalle útil: se limita más y la resolución dinámica hace el resto
    const coarse = typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches;
    this.maxDpr = coarse ? 1.25 : 1.5;
    this.resScale = coarse ? 0.9 : 1;
    this.chunks = new Map();
    this.emptyChunks = new Map();
    this.grid = new Map(); // clave de chunk -> entry (para el BFS de oclusión)
    this._visVersion = 0;
    this._visCache = { key: null, visited: null };
    this.maxChunks = 220;
    this.sharedEbo = { u16: null, u32: null };
    this.sharedIndexBytes = 0;
    this.prog = program(gl, WORLD_VS, WORLD_FS);
    this.cutoutProg = program(gl, WORLD_VS, WORLD_FS_CUTOUT);
    this.skyProg = program(gl, SKY_VS, SKY_FS);
    this.entityModels=new Map();this.entityVersion=0;this.entityProg=null;this.entityInstanceVbo=null;
    this.entityInstanceData=new Float32Array(MAX_ENTITY_INSTANCES*ENTITY_INSTANCE_FLOATS);
    this.lodTiles = new Map();
    this.lodVersion = 0;
    this.lodEbo=null;
    this.lodIndexBytes=0;this.lodCubeVbo=null;this.lodCubeBytes=0;this.lodVegProg=null;
    this.lodProg = null; // lazily compile only when LOD is enabled
    this.loc = this._worldLocations(this.prog);
    this.cutLoc = this._worldLocations(this.cutoutProg);
    this.skyLoc = {
      horizon: gl.getUniformLocation(this.skyProg, 'uHorizon'),
      zenith: gl.getUniformLocation(this.skyProg, 'uZenith'),
      pitch: gl.getUniformLocation(this.skyProg, 'uPitch'),
      sun: gl.getUniformLocation(this.skyProg, 'uSun'),
      aspect: gl.getUniformLocation(this.skyProg, 'uAspect'),
    };
    this.atlasMeta = null;
    this.atlasTex = gl.createTexture();
    // ¿Rasterizador software? (llvmpipe/SwiftShader en equipos sin GPU para
    // el navegador): el filtrado trilineal y el anisotrópico se vuelven caros
    // y apenas aportan; en GPU real sí se activan.
    this.softwareGL = false;
    try {
      const dbg = gl.getExtension('WEBGL_debug_renderer_info');
      const gpu = String(dbg ? gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL)
        : gl.getParameter(gl.RENDERER));
      this.softwareGL = /llvmpipe|softpipe|swiftshader|software/i.test(gpu);
    } catch { /* sin información del renderer */ }
    this.skyVao = gl.createVertexArray();
    this._proj = new Float32Array(16);
    this._view = new Float32Array(16);
    this._viewProj = new Float32Array(16);
    this._visible = [];
    this._cssW = 0;
    this._cssH = 0;
    this._sizeDirty = true;
    this._visCamKey = null;
    this._visLast = 0;
    this._atlasVersion = 0;
    this._lastDraw = null;
    this._lastInfo = null;
    this._aPos = gl.getAttribLocation(this.prog, 'aPos');
    this._aUV = gl.getAttribLocation(this.prog, 'aUV');
    this._aColor = gl.getAttribLocation(this.prog, 'aColor');
    if (atlas) this.setAtlas(atlas, atlas.meta);
    gl.enable(gl.DEPTH_TEST);
    gl.enable(gl.CULL_FACE);
    gl.cullFace(gl.BACK);
    gl.frontFace(gl.CCW);
  }

  _worldLocations(p) {
    const gl = this.gl;
    return {
      viewProj: gl.getUniformLocation(p, 'uViewProj'),
      offset: gl.getUniformLocation(p, 'uOffset'),
      cam: gl.getUniformLocation(p, 'uCam'),
      atlas: gl.getUniformLocation(p, 'uAtlas'),
      atlasSize: gl.getUniformLocation(p, 'uAtlasSize'),
      cols: gl.getUniformLocation(p, 'uCols'),
      tile: gl.getUniformLocation(p, 'uTile'),
      pitch: gl.getUniformLocation(p, 'uPitch'),
      pad: gl.getUniformLocation(p, 'uPad'),
      alpha: gl.getUniformLocation(p, 'uAlpha'),
      fogNear: gl.getUniformLocation(p, 'uFogNear'),
      fogFar: gl.getUniformLocation(p, 'uFogFar'),
      fogColor: gl.getUniformLocation(p, 'uFogColor'),
    };
  }

  _setWorldUniforms(loc, { viewProj, eye, fogColor, far, fogNear, fogFar }) {
    const gl = this.gl;
    const m = this.atlasMeta;
    gl.uniform1i(loc.atlas, 0);
    gl.uniformMatrix4fv(loc.viewProj, false, viewProj);
    gl.uniform3f(loc.cam, eye[0], eye[1], eye[2]);
    gl.uniform2f(loc.atlasSize, m.width, m.height);
    gl.uniform1f(loc.cols, m.cols);
    gl.uniform1f(loc.tile, m.tile);
    gl.uniform1f(loc.pitch, m.pitch);
    gl.uniform1f(loc.pad, m.pad);
    gl.uniform1f(loc.fogNear, fogNear);
    gl.uniform1f(loc.fogFar, fogFar);
    gl.uniform3f(loc.fogColor, fogColor[0], fogColor[1], fogColor[2]);
  }

  setAtlas(image, meta) {
    const gl = this.gl;
    this.atlasMeta = meta;
    this.atlasImage=image;
    gl.bindTexture(gl.TEXTURE_2D, this.atlasTex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, image);
    gl.generateMipmap(gl.TEXTURE_2D);
    // interpolación entre niveles de mip: el pixel-art de cerca sigue en
    // NEAREST y solo se suaviza la transición lejana (menos parpadeo al volar)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER,
      this.softwareGL ? gl.NEAREST_MIPMAP_NEAREST : gl.NEAREST_MIPMAP_LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAX_LEVEL, 2);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    // filtrado anisotrópico: las caras casi rasantes (suelo al volar) dejan de
    // emborronarse sin coste apreciable en GPU móvil
    const aniso = this.softwareGL ? null : (gl.getExtension('EXT_texture_filter_anisotropic') ||
      gl.getExtension('WEBKIT_EXT_texture_filter_anisotropic'));
    if (aniso) {
      const max = gl.getParameter(aniso.MAX_TEXTURE_MAX_ANISOTROPY_EXT);
      gl.texParameterf(gl.TEXTURE_2D, aniso.TEXTURE_MAX_ANISOTROPY_EXT, Math.min(8, max));
    }
    this._atlasVersion++;
  }

  setAnimations(manifest) {
    this.stopAnimations();
    this.animator=new AtlasAnimator(manifest,this.atlasMeta);
    return this.animator.tracks.length;
  }

  animateAtlas(ms) {
    if(!this.animator?.tracks.length)return false;
    const gl=this.gl;
    let bound=false;
    const changed=this.animator.update(ms,(tile,levels)=>{
      if(!bound){gl.activeTexture(gl.TEXTURE0);gl.bindTexture(gl.TEXTURE_2D,this.atlasTex);bound=true;}
      const m=this.atlasMeta,x=(tile%m.cols)*m.pitch,y=Math.floor(tile/m.cols)*m.pitch;
      for(let level=0;level<levels.length;level++){
        const size=m.pitch>>level;
        gl.texSubImage2D(gl.TEXTURE_2D,level,x>>level,y>>level,size,size,gl.RGBA,gl.UNSIGNED_BYTE,levels[level]);
      }
    });
    if(changed)this._atlasVersion++;
    return changed>0;
  }

  stopAnimations() {
    if(!this.animator?.active)return;
    this.setAtlas(this.atlasImage,this.atlasMeta);
    this.animator.reset();
  }

  animationStats(){return this.animator?.stats()||{tracks:0,uploads:0,bytes:0,active:false};}

  resize() {
    // leer clientWidth fuerza layout: solo se hace cuando algo cambió
    if (this._sizeDirty) {
      this._cssW = this.canvas.clientWidth;
      this._cssH = this.canvas.clientHeight;
      this._sizeDirty = false;
    }
    const dpr = Math.min(window.devicePixelRatio || 1, this.maxDpr) * (this.resScale || 1);
    const w = Math.max(1, Math.floor(this._cssW * dpr));
    const h = Math.max(1, Math.floor(this._cssH * dpr));
    if (this.canvas.width !== w || this.canvas.height !== h) {
      this.canvas.width = w;
      this.canvas.height = h;
      this.gl.viewport(0, 0, w, h);
    }
    return { width: w, height: h };
  }

  markResized() {
    this._sizeDirty = true;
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
      quads: data.quads,
      cutout: data.cutout || 0,
      secQuads: data.secQuads || null,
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
    return `${cx},${cz}`;
  }

  static VIS_THROTTLE = 180;
  static MAX_RUNS = 4;

  setChunk(key, cx, cz, solid, liquid, minY = -64, maxY = 320, sec = null, secCut = null, links = null) {
    this.removeChunk(key);
    const entry = {
      cx, cz, minY, maxY, solid: null, liquid: null,
      sec: sec ? new Uint8Array(sec) : null,
      secCut: secCut ? new Uint32Array(secCut) : null,
      links: links ? new Uint8Array(links) : null,
      mask: 0xFFFFFF,
    };
    if (solid && solid.quads) entry.solid = this._uploadMesh(solid);
    if (liquid && liquid.quads) entry.liquid = this._uploadMesh(liquid);
    // Per-pass counts must cover every submitted quad; legacy meshes fall back
    // to chunk-only frustum culling rather than dropping unknown geometry.
    const op = entry.solid && entry.solid.quads - entry.solid.cutout;
    const cut = entry.solid?.cutout || 0;
    const liq = entry.liquid?.quads || 0;
    if ((!op || entry.solid.secQuads) && (!cut || entry.secCut) && (!liq || entry.liquid.secQuads)) {
      let sectionMask = 0;
      for (let i = 0; i < 24; i++) if ((entry.solid?.secQuads?.[i] || 0) +
        (entry.secCut?.[i] || 0) + (entry.liquid?.secQuads?.[i] || 0)) sectionMask |= 1 << i;
      entry.sectionMask = sectionMask;
    } else entry.sectionMask = null;
    (entry.solid || entry.liquid ? this.chunks : this.emptyChunks).set(key, entry);
    this.grid.set(Renderer.chunkKey(cx, cz), entry);
    this._visVersion++;
  }

  removeChunk(key) {
    const entry = this.chunks.get(key) || this.emptyChunks.get(key);
    if (!entry) return;
    const gl = this.gl;
    for (const mesh of [entry.solid, entry.liquid]) {
      if (!mesh) continue;
      gl.deleteVertexArray(mesh.vao);
      gl.deleteBuffer(mesh.vbo);
    }
    this.chunks.delete(key);
    this.emptyChunks.delete(key);
    this.grid.delete(Renderer.chunkKey(entry.cx, entry.cz));
    this._visVersion++;
  }

  setEntityModel(id,mesh,image,clip=null){
    if(typeof id!=='string'||!mesh.vertices?.length||mesh.vertices.length%18||
       image.width<1||image.height<1||image.width>2048||image.height>2048)throw Error('invalid entity mesh/texture');
    const gl=this.gl;
    if(!this.entityProg){
      this.entityProg=program(gl,ENTITY_VS,ENTITY_FS);
      this.entityLoc=Object.fromEntries(['uViewProj','uCam','uTexture','uFogColor','uFogNear','uFogFar','uRigged']
        .map(k=>[k,gl.getUniformLocation(this.entityProg,k)]));
      this.entityLoc.uBoneRows=gl.getUniformLocation(this.entityProg,'uBoneRows[0]');
    }
    const old=this.entityModels.get(id);
    if(old){gl.deleteVertexArray(old.vao);gl.deleteBuffer(old.vbo);if(old.rigVbo)gl.deleteBuffer(old.rigVbo);gl.deleteTexture(old.tex);}
    const vao=gl.createVertexArray(),vbo=gl.createBuffer(),tex=gl.createTexture();
    const animated=!!(clip&&mesh.rig);
    gl.bindVertexArray(vao);gl.bindBuffer(gl.ARRAY_BUFFER,vbo);gl.bufferData(gl.ARRAY_BUFFER,mesh.vertices,animated?gl.DYNAMIC_DRAW:gl.STATIC_DRAW);
    for(const [index,size,offset] of [[0,3,0],[1,2,12],[2,1,20]]){
      gl.enableVertexAttribArray(index);gl.vertexAttribPointer(index,size,gl.FLOAT,false,24,offset);
    }
    if(!this.entityInstanceVbo){
      this.entityInstanceVbo=gl.createBuffer();gl.bindBuffer(gl.ARRAY_BUFFER,this.entityInstanceVbo);
      gl.bufferData(gl.ARRAY_BUFFER,this.entityInstanceData.byteLength,gl.DYNAMIC_DRAW);
    }else gl.bindBuffer(gl.ARRAY_BUFFER,this.entityInstanceVbo);
    for(const [index,size,offset] of [[3,3,0],[4,2,12],[5,1,20]]){
      gl.enableVertexAttribArray(index);gl.vertexAttribPointer(index,size,gl.FLOAT,false,24,offset);gl.vertexAttribDivisor(index,1);
    }
    let rigVbo=null,rigBytes=0,boxes=null;
    if(animated){
      const data=rigVertexData(mesh.rig);rigBytes=data.byteLength;boxes=rigBoxes(mesh.rig);
      rigVbo=gl.createBuffer();gl.bindBuffer(gl.ARRAY_BUFFER,rigVbo);gl.bufferData(gl.ARRAY_BUFFER,data,gl.STATIC_DRAW);
      gl.enableVertexAttribArray(6);gl.vertexAttribPointer(6,4,gl.FLOAT,false,16,0);
    }
    gl.bindVertexArray(null);
    gl.activeTexture(gl.TEXTURE0);gl.bindTexture(gl.TEXTURE_2D,tex);
    gl.texImage2D(gl.TEXTURE_2D,0,gl.RGBA,gl.RGBA,gl.UNSIGNED_BYTE,image);
    gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MIN_FILTER,gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MAG_FILTER,gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_WRAP_S,gl.CLAMP_TO_EDGE);gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_WRAP_T,gl.CLAMP_TO_EDGE);
    gl.bindTexture(gl.TEXTURE_2D,this.atlasTex);
    this.entityModels.set(id,{vao,vbo,tex,count:mesh.vertices.length/6,singleCount:mesh.singleCount??mesh.vertices.length/6,twoSidedCount:mesh.twoSidedCount||0,bytes:mesh.vertices.byteLength+image.width*image.height*4+rigBytes,rigVbo,rigBytes,boxes,radius:mesh.radius,clip:animated?clip:null,mesh:animated?mesh:null,pose:animated?mesh.vertices.slice():null,phase:null,palette:null,cpuDirty:false,gpuPose:false});
    this.entityVersion++;
  }
  updateEntityPreview(value,gpu=true,resting=false){
    const phase=Number.isFinite(value)?Math.floor(Math.max(0,Math.min(value,1e6))*20+1e-7)/20:null;
    let updates=0,uploadBytes=0;
    for(const m of this.entityModels.values()){
      const gpuPose=phase!==null&&gpu;
      const queryKey=m.clip?.controller?!!resting:false;
      if(!m.clip||(m.phase===phase&&m.gpuPose===gpuPose&&m.queryKey===queryKey))continue;
      let vertices=null,palette=null,radius=m.mesh.radius;
      try{
        if(phase!==null){
          const sample=m.clip.sample(phase,{is_resting:queryKey?1:0,target_x_rotation:0,target_y_rotation:0});
          if(gpuPose){
            palette=bonePalette(m.mesh.rig,sample);radius=paletteRadius(m.boxes,palette);
          }else{
            vertices=poseEntityMesh(m.mesh,sample,m.pose);radius=0;
            for(let i=0;i<vertices.length;i+=6)radius=Math.max(radius,Math.hypot(vertices[i],vertices[i+1],vertices[i+2]));
          }
        }
      }catch(e){
        console.warn('Preview disabled for unsupported pose:',String(e));m.clip=null;
        vertices=null;palette=null;radius=m.mesh.radius;
      }
      if(phase===null)m.clip?.reset?.();
      if(!vertices&&m.cpuDirty)vertices=m.mesh.vertices;
      if(vertices){
        this.gl.bindBuffer(this.gl.ARRAY_BUFFER,m.vbo);this.gl.bufferSubData(this.gl.ARRAY_BUFFER,0,vertices);
        uploadBytes+=vertices.byteLength;
      }
      m.cpuDirty=!!(vertices&&vertices!==m.mesh.vertices);m.palette=palette;m.radius=radius;
      m.phase=m.clip?phase:null;m.gpuPose=!!palette;m.queryKey=queryKey;updates++;
    }
    if(updates)this.entityVersion++;
    return uploadBytes;
  }
  entityModelFor(e){return eligibleEntity(e)?this.entityModels.get(e.id)||null:null;}
  entityModelStats(){
    return {models:this.entityModels.size,bytes:[...this.entityModels.values()].reduce((n,m)=>n+m.bytes,0),instanceBufferBytes:this.entityInstanceVbo?this.entityInstanceData.byteLength:0,rigBufferBytes:[...this.entityModels.values()].reduce((n,m)=>n+m.rigBytes,0),animatedModels:[...this.entityModels.values()].filter(m=>m.clip).length,previewModels:[...this.entityModels.values()].filter(m=>m.phase!==null).length,controllers:[...this.entityModels.values()].filter(m=>m.clip?.controller).length,controllerStates:Object.fromEntries([...this.entityModels].filter(([id,m])=>m.clip?.controller).map(([id,m])=>[id,m.clip.state]))};
  }
  drawEntityModels(entities,camera,common,originX,originZ,fwd,twoSided=true,instanced=true){
    const gl=this.gl;
    if(!entities?.length||!this.entityModels.size)return {draws:0,triangles:0,count:0};
    const candidates=[];
    for(const e of entities){
      const m=this.entityModelFor(e);if(!m)continue;
      const dx=e.x-camera.x,dy=e.y-camera.y,dz=e.z-camera.z,d2=dx*dx+dy*dy+dz*dz;
      const scale=Number.isFinite(e.scale)&&e.scale>0&&e.scale<=16?e.scale:1;
      if(d2>60*60||dx*fwd[0]+dy*fwd[1]+dz*fwd[2]<-m.radius*scale)continue;
      candidates.push({e,m,d2,scale});
    }
    if(!candidates.length)return {draws:0,triangles:0,count:0};
    candidates.sort((a,b)=>a.d2-b.d2);
    gl.useProgram(this.entityProg);const u=this.entityLoc;
    gl.uniformMatrix4fv(u.uViewProj,false,common.viewProj);gl.uniform3f(u.uCam,...common.eye);
    gl.uniform3f(u.uFogColor,...common.fogColor);gl.uniform1f(u.uFogNear,common.fogNear);gl.uniform1f(u.uFogFar,common.fogFar);
    gl.uniform1i(u.uTexture,0);
    let draws=0,triangles=0,count=0,uploadBytes=0,poseBytes=0;
    const selected=candidates.slice(0,MAX_ENTITY_INSTANCES),groups=new Map();
    for(const item of selected){
      // Preserve the nearest-128 selection before grouping; the alpha-test
      // pass is opaque, and depth testing resolves inter-model visibility.
      if(!groups.has(item.m))groups.set(item.m,[]);
      groups.get(item.m).push(item);
    }
    const draw=(m,items)=>{
      for(let i=0;i<items.length;i++)packActorInstance(this.entityInstanceData,i,items[i].e,originX,originZ,items[i].scale);
      const packed=this.entityInstanceData.subarray(0,items.length*ENTITY_INSTANCE_FLOATS);
      gl.bindBuffer(gl.ARRAY_BUFFER,this.entityInstanceVbo);gl.bufferSubData(gl.ARRAY_BUFFER,0,packed);
      uploadBytes+=packed.byteLength;
      gl.bindTexture(gl.TEXTURE_2D,m.tex);gl.bindVertexArray(m.vao);
      gl.uniform1i(u.uRigged,m.palette?1:0);
      if(m.palette){gl.uniform4fv(u.uBoneRows,m.palette);poseBytes+=m.palette.byteLength;}
      const submit=(start,n)=>{gl.drawArraysInstanced(gl.TRIANGLES,start,n,items.length);draws++;};
      if(!twoSided||!m.twoSidedCount)submit(0,m.count);
      else{
        if(m.singleCount)submit(0,m.singleCount);
        gl.disable(gl.CULL_FACE);submit(m.singleCount,m.twoSidedCount);gl.enable(gl.CULL_FACE);
      }
      triangles+=m.count/3*items.length;count+=items.length;
    };
    if(instanced)for(const [m,items] of groups)draw(m,items);
    else for(const item of selected)draw(item.m,[item]);
    gl.bindTexture(gl.TEXTURE_2D,this.atlasTex);
    return {draws,triangles,count,uploadBytes,poseBytes,groups:groups.size};
  }

  setLodTile(tile, colors) {
    const gl=this.gl, key=tile.tx+','+tile.tz;
    const mesh=buildLodMesh(tile,colors),veg=buildLodVegetation(tile,colors);
    this.removeLodTile(key);
    if(!this.lodProg) {
      this.lodProg=program(gl,LOD_VS,LOD_FS);
      this.lodLoc=Object.fromEntries(['uViewProj','uOffset','uCam','uFogColor','uFogNear','uFogFar']
        .map(k=>[k,gl.getUniformLocation(this.lodProg,k)]));
    }
    const vao=gl.createVertexArray(),vbo=gl.createBuffer();
    gl.bindVertexArray(vao);
    gl.bindBuffer(gl.ARRAY_BUFFER,vbo);
    gl.bufferData(gl.ARRAY_BUFFER,mesh.buffer,gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);gl.vertexAttribPointer(0,3,gl.FLOAT,false,16,0);
    gl.enableVertexAttribArray(1);gl.vertexAttribPointer(1,3,gl.UNSIGNED_BYTE,true,16,12);
    if(mesh.world){
      if(mesh.quads)gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER,this._sharedIndex('u16',mesh.quads));
    }else if(!this.lodEbo){
      this.lodEbo=gl.createBuffer();
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER,this.lodEbo);
      const indices=lodIndices();this.lodIndexBytes=indices.byteLength;
      gl.bufferData(gl.ELEMENT_ARRAY_BUFFER,indices,gl.STATIC_DRAW);
    }else gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER,this.lodEbo);
    gl.bindVertexArray(null);
    let vegVao=null,vegVbo=null;
    if(veg.count){
      if(!this.lodVegProg){
        this.lodVegProg=program(gl,LOD_VEG_VS,LOD_FS);
        this.lodVegLoc=Object.fromEntries(['uViewProj','uOffset','uCam','uFogColor','uFogNear','uFogFar','uChunkMask','uTreeTier']
          .map(k=>[k,gl.getUniformLocation(this.lodVegProg,k)]));
      }
      if(!this.lodCubeVbo){
        this.lodCubeVbo=gl.createBuffer();gl.bindBuffer(gl.ARRAY_BUFFER,this.lodCubeVbo);
        const unit=lodCube(),cube=new Float32Array(unit.length*3);
        for(let i=0;i<3;i++)cube.set(unit,i*unit.length);
        this.lodCubeBytes=cube.byteLength;
        gl.bufferData(gl.ARRAY_BUFFER,cube,gl.STATIC_DRAW);
      }
      vegVao=gl.createVertexArray();vegVbo=gl.createBuffer();
      gl.bindVertexArray(vegVao);
      gl.bindBuffer(gl.ARRAY_BUFFER,this.lodCubeVbo);gl.enableVertexAttribArray(0);
      gl.vertexAttribPointer(0,4,gl.FLOAT,false,16,0);
      gl.bindBuffer(gl.ARRAY_BUFFER,vegVbo);gl.bufferData(gl.ARRAY_BUFFER,veg.buffer,gl.STATIC_DRAW);
      for(const [index,size,type,normalized,offset] of [[1,3,gl.FLOAT,false,0],[3,3,gl.UNSIGNED_BYTE,true,16],[4,3,gl.UNSIGNED_BYTE,true,20]]){
        gl.enableVertexAttribArray(index);gl.vertexAttribPointer(index,size,type,normalized,TREE_STRIDE,offset);gl.vertexAttribDivisor(index,1);
      }
      gl.enableVertexAttribArray(2);gl.vertexAttribIPointer(2,3,gl.UNSIGNED_BYTE,TREE_STRIDE,12);gl.vertexAttribDivisor(2,1);
      gl.bindVertexArray(null);
    }
    this.lodTiles.set(key,{tx:tile.tx,tz:tile.tz,vao,vbo,vegVao,vegVbo,vegCount:veg.count,features:veg.features,
      bytes:mesh.buffer.byteLength+veg.buffer.byteLength,minY:mesh.minY,maxY:Math.max(mesh.maxY,veg.maxY),
      world:mesh.world||false,ranges:mesh.ranges,topRanges:mesh.topRanges,chunkMask:mesh.chunkMask??65535,coverage:tile.coverage||null});
    this.lodVersion++;
  }
  removeLodTile(key) {
    const t=this.lodTiles.get(key);
    if(!t)return;
    this.gl.deleteVertexArray(t.vao);this.gl.deleteBuffer(t.vbo);
    if(t.vegVao){this.gl.deleteVertexArray(t.vegVao);this.gl.deleteBuffer(t.vegVbo);}
    this.lodTiles.delete(key);this.lodVersion++;
  }
  clearLod() {
    for(const key of this.lodTiles.keys())this.removeLodTile(key);
    if(this.lodEbo){this.gl.deleteBuffer(this.lodEbo);this.lodEbo=null;this.lodIndexBytes=0;}
    if(this.lodCubeVbo){this.gl.deleteBuffer(this.lodCubeVbo);this.lodCubeVbo=null;this.lodCubeBytes=0;}
  }
  lodStats() {
    let bytes=this.lodIndexBytes+this.lodCubeBytes,features=0,instances=0,worldTiles=0,worldColumns=0,worldQuads=0,worldUnreadable=0,worldSideQuads=0,worldSideOmitted=0,worldSideRaw=0;
    for(const t of this.lodTiles.values()){
      bytes+=t.bytes;features+=t.features;instances+=t.vegCount;
      if(t.world){worldTiles++;worldColumns+=t.coverage?.columns||0;worldQuads+=t.coverage?.quads||0;worldUnreadable+=t.coverage?.unreadable||0;worldSideQuads+=t.coverage?.sideQuads||0;worldSideOmitted+=t.coverage?.sideOmitted||0;worldSideRaw+=t.coverage?.sideRaw||0;}
    }
    return {tiles:this.lodTiles.size,bytes,features,instances,worldTiles,worldColumns,worldQuads,worldUnreadable,worldSideQuads,worldSideOmitted,worldSideRaw};
  }

  clear() {
    this.clearLod();
    for (const key of [...this.chunks.keys(), ...this.emptyChunks.keys()]) this.removeChunk(key);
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
    if (!start || !start.sec) { this._visRetryAt = 0; return null; } // sin datos: no culling (conservador)
    // cámara incrustada en un bloque opaco: el mesher culla las caras internas
    // y se vería el exterior a través de la roca; mejor desactivar la oclusión
    if (start.sec[sy0] & 64) { this._visRetryAt = 0; return null; }
    const camKey = `${cx0},${cz0},${sy0},${R}`;
    if (this._visCache.key === camKey + ':' + this._visVersion) {
      this._visRetryAt = 0;
      return this._visCache.visited;
    }
    // Mientras llegan chunks nuevos el BFS se recalcula como mucho cada
    // VIS_THROTTLE ms: antes se repetía en cada frame de streaming.
    const now = performance.now();
    if (this._visCamKey === camKey && this._visCache.visited &&
        now - this._visLast < Renderer.VIS_THROTTLE) {
      this._visRetryAt = this._visLast + Renderer.VIS_THROTTLE;
      return null;
    }
    this._visRetryAt = 0;

    const visited = new Map(); // clave de chunk -> máscara de 24 secciones
    const queued = new Map(); // section -> ingress faces already expanded
    const queue = [];
    const mark = (cx, cz, sy) => {
      const key = Renderer.chunkKey(cx, cz);
      const mask = visited.get(key) || 0;
      visited.set(key, mask | (1 << sy));
    };
    const push = (cx, cz, sy, ingress) => {
      const key = Renderer.chunkKey(cx, cz);
      const qk = `${key},${sy}`;
      const old = queued.get(qk) || 0;
      const fresh = ingress & ~old;
      if (!fresh) return;
      queued.set(qk, old | fresh);
      mark(cx, cz, sy);
      queue.push(cx, cz, sy, fresh);
    };
    const openOf = (cx, cz, sy) => {
      const entry = this.grid.get(Renderer.chunkKey(cx, cz));
      if (!entry) return 0; // sin chunk cargado no se propaga
      // el mesher marca la cara como "muro" cuando está llena de bloques
      // opacos, así que lo transitable es el complemento
      return entry.sec ? ~entry.sec[sy] & 63 : 63;
    };

    push(cx0, cz0, sy0, 63);
    while (queue.length) {
      const ingress = queue.pop(), sy = queue.pop(), cz = queue.pop(), cx = queue.pop();
      const cameraSection = sy === sy0 && cx === cx0 && cz === cz0;
      const entryHere = this.grid.get(Renderer.chunkKey(cx, cz));
      let open = cameraSection ? 63 : openOf(cx, cz, sy);
      if (!cameraSection && entryHere?.links) {
        let exits = 0;
        for (let i = 0; i < 6; i++) if (ingress & (1 << i)) exits |= entryHere.links[sy * 6 + i];
        open &= exits;
      }
      for (let d = 0; d < 6; d++) {
        const o = d * 5;
        if (!(open & (1 << DIRS_FLAT[o + 3]))) continue;
        const ny = sy + DIRS_FLAT[o + 2];
        if (ny < 0 || ny > 23) continue;
        const nx = cx + DIRS_FLAT[o], nz = cz + DIRS_FLAT[o + 1];
        if (Math.abs(nx - cx0) > R || Math.abs(nz - cz0) > R) continue;
        const entry = this.grid.get(Renderer.chunkKey(nx, nz));
        if (!entry) continue;
        const opaque = entry.sec && (entry.sec[ny] & 64);
        if (!opaque && (openOf(nx, nz, ny) & (1 << DIRS_FLAT[o + 4]))) {
          push(nx, nz, ny, 1 << DIRS_FLAT[o + 4]); // visible y atravesable
        } else {
          mark(nx, nz, ny); // visible pero sin propagar (muro opaco)
        }
      }
    }

    this._visCache.key = camKey + ':' + this._visVersion;
    this._visCache.visited = visited;
    this._visCamKey = camKey;
    this._visLast = now;
    return visited;
  }

  // ¿Es visible la sección (x,y,z) según el último BFS de oclusión?
  sectionVisible(x, y, z) {
    const visited = this._activeVisibility;
    if (!visited) return true;
    const sy = Math.max(0, Math.min(23, Math.floor(y / 16) + 4));
    const mask = visited.get(Renderer.chunkKey(Math.floor(x / 16), Math.floor(z / 16)));
    return mask !== undefined && (mask & (1 << sy)) !== 0;
  }

  render(camera, opts = {}) {
    const gl = this.gl;
    const poseUpdateBytes=this.updateEntityPreview(opts.entities?.length?opts.entityPreview:null,opts.entityGpuPose!==false,opts.entityResting===true);
    const { width, height } = this.resize();
    const fogColor = opts.fogColor || [0.62, 0.78, 0.95];
    const far = opts.far || 256;
    const fov = opts.fov || 70;
    const lodRadius=opts.lodRadius||0, nearRadius=opts.nearRadius||0;
    const nearFar=opts.nearFar||far;
    const lodVegetation=opts.lodVegetation!==false,lodSkirts=opts.lodSkirts!==false,lodAdaptive=opts.lodAdaptive!==false,lodWorldSides=opts.lodWorldSides!==false;
    const fogOn = opts.fog !== false;
    const maxChunks = opts.maxChunks || this.maxChunks || 220;
    const sectionCull = opts.sectionCull !== false;
    // Repintar cuando nada cambió gasta GPU y batería sin aportar un píxel:
    // se reutiliza el último frame si cámara, tamaño, ajustes y chunks siguen igual.
    const last = this._lastDraw;
    if (!opts.force && last && (!this._visRetryAt || performance.now() < this._visRetryAt) &&
        last.x === camera.x && last.y === camera.y && last.z === camera.z &&
        last.yaw === camera.yaw && last.pitch === camera.pitch &&
        last.fov === fov && last.far === far && last.fog === fogOn &&
        last.max === maxChunks && last.sectionCull === sectionCull &&
        last.lodRadius===lodRadius && last.nearRadius===nearRadius && last.nearFar===nearFar && last.lodVersion===this.lodVersion && last.lodVegetation===lodVegetation && last.lodSkirts===lodSkirts && last.lodAdaptive===lodAdaptive && last.lodWorldSides===lodWorldSides &&
        last.fc0 === fogColor[0] && last.fc1 === fogColor[1] && last.fc2 === fogColor[2] &&
        last.w === width && last.h === height && last.res === this.resScale &&
        last.vis === this._visVersion && last.atlas === this._atlasVersion && last.entities===opts.entities && last.entityVersion===this.entityVersion && last.entityTwoSided===(opts.entityTwoSided!==false) && last.entityInstanced===(opts.entityInstanced!==false)) {
      return this._lastInfo;
    }
    const submitStart = performance.now();
    let drawCalls = 0, submittedQuads = 0;
    const draw = (count, type, offset) => {
      drawCalls++; submittedQuads += count / 6;
      gl.drawElements(gl.TRIANGLES, count, type, offset);
    };
    const fwd = forwardVector(camera.yaw, camera.pitch);
    const eye = [camera.x, camera.y, camera.z];
    const originX = Math.floor(eye[0] / 16) * 16;
    const originZ = Math.floor(eye[2] / 16) * 16;
    const localEye = [eye[0] - originX, eye[1], eye[2] - originZ];
    const view = lookAt(this._view, localEye,
      [localEye[0] + fwd[0], localEye[1] + fwd[1], localEye[2] + fwd[2]], [0, 1, 0]);
    const proj = perspective(this._proj, fov * Math.PI / 180,
      width / height, 0.08, far * 1.6);
    const viewProj = mul(this._viewProj, proj, view);

    gl.clearColor(fogColor[0], fogColor[1], fogColor[2], 1);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);

    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.atlasTex);
    const common = {
      viewProj, eye: localEye, fogColor, far,
      fogNear: fogOn ? far * 0.55 : 1e9,
      fogFar: fogOn ? far : 1e9,
    };
    gl.useProgram(this.prog);
    this._setWorldUniforms(this.loc, common);
    gl.useProgram(this.cutoutProg);
    this._setWorldUniforms(this.cutLoc, common);
    gl.useProgram(this.prog);

    const right = [Math.cos(camera.yaw), 0, Math.sin(camera.yaw)];
    const up = cross(right, fwd);
    const tanY = Math.tan(fov * Math.PI / 360);
    const tanX = tanY * (width / height);

    const visible = this._visible;
    visible.length = 0;
    const visited = this._visibility(eye, nearFar);
    this._activeVisibility = visited;
    const fx = fwd[0], fy = fwd[1], fz = fwd[2];
    const rx = right[0], rz = right[2];
    const ux = up[0], uy = up[1], uz = up[2];
    // constantes del frustum fuera del bucle
    // One-block guard band for vanilla models protruding past a cell boundary.
    const rx2 = 9 * (Math.abs(rx) + Math.abs(rz));
    const sectionDepthRadius = 9 * (Math.abs(fx) + Math.abs(fy) + Math.abs(fz));
    const sectionUpRadius = 9 * (Math.abs(ux) + Math.abs(uy) + Math.abs(uz));
    for (const entry of this.chunks.values()) {
      entry.mask = 0xFFFFFF;
      if (visited) {
        const mask = visited.get(Renderer.chunkKey(entry.cx, entry.cz));
        if (mask === undefined) continue;
        entry.mask = mask;
        const sLo = Math.max(0, Math.floor(entry.minY / 16) + 4);
        const sHi = Math.min(23, Math.floor((entry.maxY - 1) / 16) + 4);
        if (((mask >>> sLo) & ((1 << (sHi - sLo + 1)) - 1)) === 0) continue;
      }
      const relx = entry.cx * 16 + 8 - eye[0];
      const rely = (entry.minY + entry.maxY) / 2 - eye[1];
      const relz = entry.cz * 16 + 8 - eye[2];
      const hy = Math.max(8, (entry.maxY - entry.minY) / 2) + 1;
      const depth = relx * fx + rely * fy + relz * fz;
      const ry2 = 9 * Math.abs(ux) + hy * Math.abs(uy) + 9 * Math.abs(uz);
      const rz2 = 9 * Math.abs(fx) + hy * Math.abs(fy) + 9 * Math.abs(fz);
      const px = relx * rx + relz * rz;
      const py = relx * ux + rely * uy + relz * uz;
      if (depth + rz2 < 0.1 || depth - rz2 > far) continue;
      if (Math.abs(px) - rx2 > (depth + rz2) * tanX) continue;
      if (Math.abs(py) - ry2 > (depth + rz2) * tanY) continue;
      if (sectionCull && entry.sectionMask !== null) {
        const candidates = entry.mask & entry.sectionMask;
        let mask = 0;
        for (let bits = candidates; bits; bits &= bits - 1) {
          const sy = 31 - Math.clz32(bits & -bits);
          const y = (sy - 4) * 16 + 8 - eye[1];
          const d = relx * fx + y * fy + relz * fz;
          const py = relx * ux + y * uy + relz * uz;
          if (d + sectionDepthRadius < 0.1 || d - sectionDepthRadius > far) continue;
          if (Math.abs(px) - rx2 > (d + sectionDepthRadius) * tanX) continue;
          if (Math.abs(py) - sectionUpRadius > (d + sectionDepthRadius) * tanY) continue;
          mask |= 1 << sy;
        }
        if (!mask) continue;
        entry.mask = mask;
      }
      entry.depth = depth;
      visible.push(entry);
    }
    // de cerca a lejos para el pase opaco (early-z); el líquido se dibuja al revés
    visible.sort((a, b) => a.depth - b.depth);
    if (visible.length > maxChunks) visible.length = maxChunks;

    // Pase 1: geometría opaca sin descartes (early-z intacto).
    gl.uniform1f(this.loc.alpha, 1.0);
    for (let i = 0; i < visible.length; i++) {
      const entry = visible[i];
      const mesh = entry.solid;
      if (!mesh) continue;
      const maxQuads = mesh.quads - mesh.cutout;
      if (!maxQuads) continue;
      if (!mesh.secQuads || entry.mask === 0xFFFFFF) {
        gl.uniform3f(this.loc.offset, entry.cx * 16 - originX, 0, entry.cz * 16 - originZ);
        gl.bindVertexArray(mesh.vao);
        draw(maxQuads * 6, mesh.type, 0);
        continue;
      }
      const runs = sectionRuns(mesh.secQuads, entry.mask);
      if (!runs) continue;
      gl.uniform3f(this.loc.offset, entry.cx * 16 - originX, 0, entry.cz * 16 - originZ);
      gl.bindVertexArray(mesh.vao);
      if (runs > Renderer.MAX_RUNS) {
        draw(maxQuads * 6, mesh.type, 0);
      } else {
        const size = mesh.type === gl.UNSIGNED_SHORT ? 2 : 4;
        for (let k = 0; k < runs; k++) {
          draw(RUN_QUADS[k] * 6, mesh.type,
            RUN_START[k] * 6 * size);
        }
      }
    }

    // Pase 2: recortes con alfa (hojas, cristal, plantas), mismo VAO: los
    // quads de recorte van al final del buffer de vértices.
    gl.useProgram(this.cutoutProg);
    gl.uniform1f(this.cutLoc.alpha, 1.0);
    for (let i = 0; i < visible.length; i++) {
      const entry = visible[i];
      const mesh = entry.solid;
      if (!mesh || !mesh.cutout) continue;
      const base = mesh.quads - mesh.cutout;
      if (!entry.secCut || entry.mask === 0xFFFFFF) {
        const size = mesh.type === gl.UNSIGNED_SHORT ? 2 : 4;
        gl.uniform3f(this.cutLoc.offset, entry.cx * 16 - originX, 0, entry.cz * 16 - originZ);
        gl.bindVertexArray(mesh.vao);
        draw(mesh.cutout * 6, mesh.type, base * 6 * size);
        continue;
      }
      const runs = sectionRuns(entry.secCut, entry.mask);
      if (!runs) continue;
      gl.uniform3f(this.cutLoc.offset, entry.cx * 16 - originX, 0, entry.cz * 16 - originZ);
      gl.bindVertexArray(mesh.vao);
      const size = mesh.type === gl.UNSIGNED_SHORT ? 2 : 4;
      if (runs > Renderer.MAX_RUNS) {
        draw(mesh.cutout * 6, mesh.type, base * 6 * size);
      } else {
        for (let k = 0; k < runs; k++) {
          draw(RUN_QUADS[k] * 6, mesh.type,
            (base + RUN_START[k]) * 6 * size);
        }
      }
    }

    // Distant simplified surface, kept outside full-resolution columns.
    let lodDraws=0,lodTriangles=0,lodSkirtTriangles=0,lodVegetationTriangles=0,lodFarTrees=0,lodWorldSideTriangles=0;
    const vegVisible=[];
    if(lodRadius && this.lodTiles.size) {
      gl.useProgram(this.lodProg);
      const u=this.lodLoc, cx=Math.floor(camera.x/16),cz=Math.floor(camera.z/16);
      gl.uniformMatrix4fv(u.uViewProj,false,viewProj);
      gl.uniform3f(u.uCam,...localEye);
      gl.uniform3f(u.uFogColor,...fogColor);
      gl.uniform1f(u.uFogNear,common.fogNear);gl.uniform1f(u.uFogFar,common.fogFar);
      // Conservative tile AABB frustum (all sampled heights within min/max).
      const ax=32*(Math.abs(rx)+Math.abs(rz));
      for(const t of this.lodTiles.values()) {
        if(!t.chunkMask)continue;
        const x=t.tx*64+32-eye[0],z=t.tz*64+32-eye[2],y=(t.minY+t.maxY)/2-eye[1];
        const hy=(t.maxY-t.minY)/2;
        const d=x*fx+y*fy+z*fz, pr=32*(Math.abs(fx)+Math.abs(fz))+hy*Math.abs(fy);
        const py=32*(Math.abs(ux)+Math.abs(uz))+hy*Math.abs(uy);
        if(d+pr<.1||d-pr>far||Math.abs(x*rx+z*rz)-ax>(d+pr)*tanX||
           Math.abs(x*ux+y*uy+z*uz)-py>(d+pr)*tanY)continue;
        const hasFull=(x,z)=>this.grid.has(Renderer.chunkKey(x,z));
        const selected=lodRuns(t.tx,t.tz,cx,cz,nearRadius,lodRadius,hasFull);
        const mask=lodMask(selected)&t.chunkMask;
        const runs=t.world?worldLodRuns(lodWorldSides?t.ranges:t.topRanges,mask):selected;
        if(t.world&&lodWorldSides)lodWorldSideTriangles+=(runs.reduce((n,r)=>n+r[1],0)-
          worldLodRuns(t.topRanges,mask).reduce((n,r)=>n+r[1],0))/3;
        if(!runs.length)continue;
        gl.uniform3f(u.uOffset,t.tx*64-originX,0,t.tz*64-originZ);
        gl.bindVertexArray(t.vao);
        for(const [start,count] of runs){
          gl.drawElements(gl.TRIANGLES,count,gl.UNSIGNED_SHORT,start*2);
          lodDraws++;lodTriangles+=count/3;
        }
        if(lodSkirts&&!t.world){
          const skirts=lodSkirtRuns(t.tx,t.tz,cx,cz,nearRadius,lodRadius,hasFull);
          if(skirts.length){
            gl.disable(gl.CULL_FACE);
            for(const [start,count] of skirts){
              gl.drawElements(gl.TRIANGLES,count,gl.UNSIGNED_SHORT,start*2);
              lodDraws++;lodSkirtTriangles+=count/3;
            }
            gl.enable(gl.CULL_FACE);
          }
        }
        if(lodVegetation&&t.vegCount)vegVisible.push([t,lodMask(runs),lodAdaptive?lodTreeTier(t.tx,t.tz,cx,cz,nearRadius):0]);
      }
      if(vegVisible.length){
        gl.useProgram(this.lodVegProg);
        const v=this.lodVegLoc;
        gl.uniformMatrix4fv(v.uViewProj,false,viewProj);gl.uniform3f(v.uCam,...localEye);
        gl.uniform3f(v.uFogColor,...fogColor);gl.uniform1f(v.uFogNear,common.fogNear);gl.uniform1f(v.uFogFar,common.fogFar);
        for(const [t,mask,tier] of vegVisible){
          gl.uniform3f(v.uOffset,t.tx*64-originX,0,t.tz*64-originZ);gl.uniform1ui(v.uChunkMask,mask);
          gl.uniform1i(v.uTreeTier,tier);
          const vertexCount=tier?36:108;
          gl.bindVertexArray(t.vegVao);gl.drawArraysInstanced(gl.TRIANGLES,0,vertexCount,t.vegCount);
          lodDraws++;lodVegetationTriangles+=vertexCount/3*t.vegCount;
          if(tier)lodFarTrees+=t.vegCount;
        }
      }
    }

    const entityInfo=this.drawEntityModels(opts.entities,camera,common,originX,originZ,fwd,opts.entityTwoSided!==false,opts.entityInstanced!==false);
    // cielo al final del pase opaco: con test de profundidad solo rellena los
    // píxeles sin geometría, ahorrando el fill-rate de un pase a pantalla completa
    gl.depthMask(false);
    gl.depthFunc(gl.LEQUAL);
    gl.useProgram(this.skyProg);
    gl.bindVertexArray(this.skyVao);
    gl.uniform3f(this.skyLoc.horizon, fogColor[0], fogColor[1], fogColor[2]);
    gl.uniform3f(this.skyLoc.zenith, 0.25, 0.48, 0.86);
    gl.uniform1f(this.skyLoc.pitch, camera.pitch);
    // posición del sol en NDC: si queda a la espalda se manda lejos para que
    // el halo no aparezca por el borde contrario de la pantalla
    const sunDepth = SUN[0] * fx + SUN[1] * fy + SUN[2] * fz;
    let sunX = 10, sunY = 10;
    if (sunDepth > 0.05) {
      sunX = (SUN[0] * rx + SUN[2] * rz) / (sunDepth * tanX);
      sunY = (SUN[0] * ux + SUN[1] * uy + SUN[2] * uz) / (sunDepth * tanY);
    }
    gl.uniform2f(this.skyLoc.sun, sunX, sunY);
    gl.uniform1f(this.skyLoc.aspect, width / height);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.depthFunc(gl.LESS);
    gl.depthMask(true);

    // el pase de líquidos vuelve a usar el programa del mundo
    gl.useProgram(this.prog);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
    gl.depthMask(false);
    // el agua se ve desde ambos lados (bajo el agua la superficie no debe
    // desaparecer por el culling de caras traseras)
    gl.disable(gl.CULL_FACE);
    gl.uniform1f(this.loc.alpha, 0.72);
    for (let i = visible.length - 1; i >= 0; i--) {
      const entry = visible[i];
      const mesh = entry.liquid;
      if (!mesh) continue;
      if (!mesh.secQuads || entry.mask === 0xFFFFFF) {
        gl.uniform3f(this.loc.offset, entry.cx * 16 - originX, 0, entry.cz * 16 - originZ);
        gl.bindVertexArray(mesh.vao);
        draw(mesh.quads * 6, mesh.type, 0);
        continue;
      }
      const runs = sectionRuns(mesh.secQuads, entry.mask);
      if (!runs) continue;
      gl.uniform3f(this.loc.offset, entry.cx * 16 - originX, 0, entry.cz * 16 - originZ);
      gl.bindVertexArray(mesh.vao);
      if (runs > Renderer.MAX_RUNS) {
        draw(mesh.quads * 6, mesh.type, 0);
      } else {
        const size = mesh.type === gl.UNSIGNED_SHORT ? 2 : 4;
        for (let k = 0; k < runs; k++) {
          draw(RUN_QUADS[k] * 6, mesh.type,
            RUN_START[k] * 6 * size);
        }
      }
    }
    gl.depthMask(true);
    gl.disable(gl.BLEND);
    gl.enable(gl.CULL_FACE);
    gl.bindVertexArray(null);
    const info = { visible: visible.length, total: this.chunks.size,
      drawCalls: drawCalls + lodDraws + entityInfo.draws + 1, entityDraws:entityInfo.draws, entityCount:entityInfo.count, entityInstanceUploadBytes:entityInfo.uploadBytes||0, entityPoseUploadBytes:poseUpdateBytes+(entityInfo.poseBytes||0), entityGroups:entityInfo.groups||0, entityTriangles:entityInfo.triangles, submittedQuads, lodDraws, lodTriangles, lodSkirtTriangles, lodVegetationTriangles, lodFarTrees, lodWorldSideTriangles, cpuSubmitMs: performance.now() - submitStart };
    this._lastDraw = {
      x: camera.x, y: camera.y, z: camera.z, yaw: camera.yaw, pitch: camera.pitch,
      fov, far, fog: fogOn, max: maxChunks, sectionCull, lodRadius,nearRadius,nearFar,lodVersion:this.lodVersion,lodVegetation,lodSkirts,lodAdaptive,lodWorldSides,
      fc0: fogColor[0], fc1: fogColor[1], fc2: fogColor[2],
      w: width, h: height, res: this.resScale,
      vis: this._visVersion, atlas: this._atlasVersion, entities:opts.entities, entityVersion:this.entityVersion, entityTwoSided:opts.entityTwoSided!==false, entityInstanced:opts.entityInstanced!==false,
    };
    this._lastInfo = info;
    return info;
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
