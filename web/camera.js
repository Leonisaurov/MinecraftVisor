// MinecraftVisor · matemática de la cámara (pura y comprobable en Node)
//
// Convención del proyecto:
//   forward = (sin(yaw)·cos(pitch), sin(pitch), −cos(yaw)·cos(pitch))
//   yaw crece al mirar a la derecha, pitch crece al mirar arriba (radianes).
// Ninguna función de este módulo depende del tamaño de la ventana, de la
// resolución de renderizado ni de la posición del cursor: solo de los
// desplazamientos relativos y del tiempo.

export const PITCH_MAX = Math.PI / 2 - 0.02; // casi vertical, sin invertirse

export function clampPitch(pitch) {
  return Math.max(-PITCH_MAX, Math.min(PITCH_MAX, pitch));
}

// Desplazamiento relativo del ratón (movementX/movementY, en píxeles) ->
// nueva orientación. sens = radianes por píxel; el mismo desplazamiento
// produce siempre el mismo cambio angular. yaw no tiene límite.
export function lookDelta(yaw, pitch, dx, dy, sens, invertY = false) {
  const k = sens * (invertY ? -1 : 1);
  return { yaw: yaw + dx * k, pitch: clampPitch(pitch - dy * k) };
}

// Vectores unitarios de avance y de derecha para una orientación dada.
export function moveAxes(yaw, pitch) {
  const cp = Math.cos(pitch);
  return {
    forward: [Math.sin(yaw) * cp, Math.sin(pitch), -Math.cos(yaw) * cp],
    right: [Math.cos(yaw), 0, Math.sin(yaw)],
  };
}

// Vector de intención normalizado: combinar teclas nunca da más velocidad que
// una sola (W+D mide lo mismo que W).
export function moveVector(dir) {
  const x = (dir.right ? 1 : 0) - (dir.left ? 1 : 0);
  const y = (dir.up ? 1 : 0) - (dir.down ? 1 : 0);
  const z = (dir.forward ? 1 : 0) - (dir.backward ? 1 : 0);
  const len = Math.sqrt(x * x + y * y + z * z);
  return len ? [x / len, y / len, z / len] : [0, 0, 0];
}

// Velocidad objetivo en bloques por segundo.
export function moveSpeed(base, sprintMult, sprinting) {
  return sprinting ? base * sprintMult : base;
}

// Paso de la dinámica de movimiento con suavizado exponencial. La velocidad
// converge a la objetivo y la posición avanza con la integral EXACTA del tramo
// (no con v·dt), así la distancia recorrida es idéntica sea cual sea el dt
// (fps). `pos` y `vel` son arrays [x, y, z] que se actualizan en sitio.
export function integrateMotion(pos, vel, target, dt, smooth, rate = 18) {
  if (!smooth) {
    for (let i = 0; i < 3; i++) {
      vel[i] = target[i];
      pos[i] += target[i] * dt;
    }
    return;
  }
  const decay = Math.exp(-dt * rate);
  // media de e^(-rate·t) en [0, dt]: factor de la parte que decae
  const avg = (1 - decay) / (rate * dt);
  for (let i = 0; i < 3; i++) {
    const v0 = vel[i];
    pos[i] += (target[i] + (v0 - target[i]) * avg) * dt;
    vel[i] = target[i] + (v0 - target[i]) * decay;
  }
}
