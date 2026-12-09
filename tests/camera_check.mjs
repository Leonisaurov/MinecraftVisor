// Pruebas deterministas de la cámara, sin navegador: node tests/camera_check.mjs
// Cubren la matemática pura (rotación relativa, clamps, normalización, dt) que
// usan el ratón y el teclado del visor. La captura real del ratón se prueba
// aparte en el navegador.
import {
  PITCH_MAX, clampPitch, lookDelta, moveAxes, moveVector, moveSpeed,
  integrateMotion,
} from '../web/camera.js';

let failed = 0;
function check(name, cond, detail = '') {
  if (cond) console.log('OK   ', name);
  else { failed++; console.error('FALLO', name, detail); }
}
const near = (a, b, eps = 1e-9) => Math.abs(a - b) <= eps;
const SENS = 0.002;

// 1. El mismo desplazamiento produce el mismo cambio angular desde cualquier
//    orientación inicial (la rotación es relativa, no depende del cursor).
{
  const base = lookDelta(0, 0, 100, 0, SENS);
  const other = lookDelta(2.7, 0.6, 100, 0, SENS);
  check('1. delta independiente de la orientación inicial',
    near(base.yaw, 0.2) && near(other.yaw - 2.7, 0.2));
}

// 2. Diez desplazamientos de 10 unidades equivalen a uno de 100.
{
  let yaw = 0.3, pitch = -0.2;
  for (let i = 0; i < 10; i++) ({ yaw, pitch } = lookDelta(yaw, pitch, 10, 4, SENS));
  const one = lookDelta(0.3, -0.2, 100, 40, SENS);
  check('2. aditividad: 10×10 == 100',
    near(yaw, one.yaw, 1e-12) && near(pitch, one.pitch, 1e-12));
}

// 3. La rotación horizontal no se bloquea al pasar de 360 grados.
{
  let yaw = 0;
  for (let i = 0; i < 100; i++) yaw = lookDelta(yaw, 0, 100, 0, SENS).yaw; // 20 rad
  const more = lookDelta(yaw, 0, 100, 0, SENS).yaw;
  check('3. yaw ilimitado (> 2π y sigue girando)', yaw > Math.PI * 2 && more > yaw);
}

// 4. Sin movimiento del ratón la cámara no cambia.
{
  const out = lookDelta(1.1, 0.2, 0, 0, SENS);
  check('4. sin movimiento no hay giro', out.yaw === 1.1 && out.pitch === 0.2);
}

// 5. La rotación no depende de los fps: el mismo desplazamiento total se
//    reparta en los pasos que se reparta da el mismo ángulo.
{
  const totals = [15, 30, 60, 120].map((fps) => {
    let yaw = 0;
    for (let i = 0; i < fps; i++) yaw = lookDelta(yaw, 0, 1000 / fps, 0, SENS).yaw;
    return yaw;
  });
  check('5. mismo giro a 15/30/60/120 fps', totals.every((t) => near(t, 2, 1e-9)));
}

// Simulación del desplazamiento: mismos pasos que moveCamera.
function simulate(keys, fps, seconds, { smooth = true, sprint = false } = {}) {
  const dt = 1 / fps;
  const pos = [0, 0, 0];
  const vel = [0, 0, 0];
  for (let i = 0; i < Math.round(seconds * fps); i++) {
    const { forward, right } = moveAxes(0, 0);
    const dir = moveVector(keys);
    const speed = moveSpeed(2, 3, sprint);
    const target = [
      (forward[0] * dir[2] + right[0] * dir[0]) * speed,
      (forward[1] * dir[2] + dir[1]) * speed,
      (forward[2] * dir[2] + right[1] * dir[0]) * speed,
    ];
    integrateMotion(pos, vel, target, dt, smooth);
  }
  return Math.hypot(pos[0], pos[1], pos[2]);
}

// 6. Mantener W durante 1 s da aproximadamente la misma distancia a 15, 30, 60
//    y 120 fps. Con el suavizado apagado el resultado es exacto.
{
  const d = [15, 30, 60, 120].map((fps) => simulate({ forward: true }, fps, 1));
  check('6. W durante 1 s igual a 15/30/60/120 fps',
    Math.max(...d) - Math.min(...d) < 0.03, JSON.stringify(d.map((x) => +x.toFixed(3))));
  const exact = [15, 30, 60, 120].map((fps) => simulate({ forward: true }, fps, 1, { smooth: false }));
  check('6b. sin suavizado la distancia es exacta',
    exact.every((x) => near(x, 2, 1e-9)), JSON.stringify(exact.map((x) => +x.toFixed(3))));
}

// 7. W+D no supera la velocidad de W sola.
{
  const w = simulate({ forward: true }, 60, 1);
  const wd = simulate({ forward: true, right: true }, 60, 1);
  check('7. W+D no es más rápido que W', near(wd, w, 1e-9), `${wd} vs ${w}`);
}

// 8. Shift activa el multiplicador configurado.
check('8. Shift aplica el multiplicador', moveSpeed(2, 3, true) === 6);

// 9. Soltar Shift vuelve inmediatamente a la velocidad normal.
check('9. sin Shift vuelve a la normal', moveSpeed(2, 3, false) === 2);

// 10. Perder el foco limpia las teclas: se verifica en el navegador porque el
//     estado de teclas vive en app.js (ver informe).

// 11. Capturar y liberar el ratón repetidamente no multiplica la sensibilidad:
//     lookDelta no tiene estado oculto entre llamadas.
{
  const a = lookDelta(0, 0, 50, 10, SENS);
  for (let i = 0; i < 20; i++) lookDelta(0, 0, 999, -999, SENS);
  const b = lookDelta(0, 0, 50, 10, SENS);
  check('11. sin estado acumulado entre capturas', near(a.yaw, b.yaw) && near(a.pitch, b.pitch));
}

// 12. La sensibilidad no depende de la resolución de renderizado: la función
//     solo recibe desplazamiento, sensibilidad e inversión.
{
  check('12. sensibilidad ajena a la resolución',
    lookDelta(0, 0, 100, 0, SENS).yaw === 0.2 && lookDelta.length === 5);
}

// Extra: el pitch se acota antes de la vertical y no se invierte; invertir Y
// solo cambia el signo.
{
  check('pitch acotado sin invertirse',
    lookDelta(0, 0, 0, 1e6, SENS).pitch === -PITCH_MAX && clampPitch(9) === PITCH_MAX);
  check('invertir Y cambia el signo', lookDelta(0, 0, 0, 10, SENS, true).pitch > 0);
}

if (failed) {
  console.error(`\n${failed} prueba(s) fallaron`);
  process.exitCode = 1;
} else {
  console.log('\nOK cámara: rotación relativa, clamps, normalización y dt');
}
