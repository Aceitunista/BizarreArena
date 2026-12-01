// Predicción del cliente: con red simulada (latencia + jitter) la nave propia predicha
// debe coincidir con una simulación "sin latencia" de los mismos frames.
//   node test_prediccion.js            → pruebas (modo actual del servidor)
//   node test_prediccion.js --comparar → además muestra el modo clásico, para ver la diferencia
const { ArenaSim, CONST, Prediccion, aplicarFrameSim, tomarFrames, pasoMovimiento, resolverStats, aTicks } = require('./public/arena-core.js');
const skins = require('./public/skins.js');
const stats = skins.map(s => s.stats);
let fallos = 0;
const ok = (c, m) => { console.log((c ? '✔ ' : '✘ ') + m); if (!c) fallos++; };

const COLA_MAX_CLASICO = 3;

// modo 'frames'  = lo que hace ahora server.js (cada frame se aplica exactamente una vez)
// modo 'clasico' = antes: 1 frame por tick, repetir si falta, saltar si se acumulan más de 3
function correr({ modo = 'frames', skin1 = 0, skin2 = 2, subida = 8, bajada = 8, jitter = 0, ticks = 1500, guion }) {
  let semilla = 12345;
  const rnd = () => (semilla = (semilla * 1664525 + 1013904223) >>> 0) / 4294967296;

  const sim  = new ArenaSim({ stats, skins: { p1: skin1, p2: skin2 }, random: rnd, movimientoPorFrames: modo === 'frames' });
  const pred = new Prediccion('p1', resolverStats(stats, skin1));
  const ref  = { x: CONST.ARENA_W * 0.25, y: CONST.ARENA_H / 2, angulo: 90, anguloObjetivo: 90, vx: 0, vy: 0, moviendo: false,
                 teclas: { izq: false, der: false, arriba: false, abajo: false }, stats: resolverStats(stats, skin1), ancladaHasta: 0 };

  const cola = [], ack = { p1: 0, p2: 0 };
  const subidaPipe = [], bajadaPipe = [];
  let ultSub = 0, ultBaj = 0, mask = 0, maxErr = 0, maxLejos = 0, maxSalto = 0, prevDib = null, prevRef = null;

  for (let t = 1; t <= ticks; t++) {
    // ── Cliente: recibe snapshots llegados, genera frame, lo envía
    while (bajadaPipe.length && bajadaPipe[0].llega <= t) pred.reconciliar(bajadaPipe.shift().snap);
    const g = guion(t, rnd);
    if (g.mask !== undefined) mask = g.mask;
    const f = pred.nuevoFrame(mask, g.acc || 0, g.ancla || 0);
    const tk = ref.teclas;
    tk.izq = !!(mask & 1); tk.der = !!(mask & 2); tk.arriba = !!(mask & 4); tk.abajo = !!(mask & 8);
    if (f.ancla) ref.ancladaHasta = f.seq - 1 + f.ancla;
    pasoMovimiento(ref, f.seq, 1);
    ultSub = Math.max(ultSub, t + subida + Math.floor(rnd() * (jitter + 1)));
    subidaPipe.push({ llega: ultSub, f: { seq: f.seq, mask: f.mask, acc: f.acc } });

    // ── Servidor
    while (subidaPipe.length && subidaPipe[0].llega <= t) cola.push(subidaPipe.shift().f);
    if (modo === 'frames') {
      const fr = tomarFrames(cola);
      for (const fs of fr) aplicarFrameSim(sim, 'p1', fs);
      if (fr.length) ack.p1 = fr[fr.length - 1].seq;
    } else {
      while (cola.length > COLA_MAX_CLASICO) { cola[1].acc |= cola[0].acc; cola.shift(); }
      const fs = cola.shift();
      if (fs) { ack.p1 = fs.seq; aplicarFrameSim(sim, 'p1', fs); }
    }
    sim.tick();
    const snap = JSON.parse(JSON.stringify({ ...sim.snapshot(), ack: { ...ack } }));
    ultBaj = Math.max(ultBaj, t + bajada + Math.floor(rnd() * (jitter + 1)));
    bajadaPipe.push({ llega: ultBaj, snap });

    // ── Comparar
    if (pred.listo) {
      const e = Math.max(Math.abs(pred.j.x - ref.x), Math.abs(pred.j.y - ref.y));
      const M = 150, cerca = ref.x < M || ref.x > CONST.ARENA_W - M || ref.y < M || ref.y > CONST.ARENA_H - M;
      const flip = e > CONST.ARENA_W / 2;            // un lado dio la vuelta por el borde y el otro todavía no
      if (!flip) { maxErr = Math.max(maxErr, e); if (!cerca) maxLejos = Math.max(maxLejos, e); }
      // "Salto visible": cuánto se movió lo DIBUJADO en este tick de más (o de menos) respecto de lo que se movió la nave
      const d = pred.estadoDibujo(1);
      if (prevDib && Math.abs(ref.x - prevRef.x) < 100 && Math.abs(ref.y - prevRef.y) < 100 && Math.abs(d.x - prevDib.x) < 100 && Math.abs(d.y - prevDib.y) < 100) {
        maxSalto = Math.max(maxSalto, Math.hypot((d.x - prevDib.x) - (ref.x - prevRef.x), (d.y - prevDib.y) - (ref.y - prevRef.y)));
      }
      prevDib = d; prevRef = { x: ref.x, y: ref.y };
    }
  }
  return { maxErr, maxLejos, maxSalto, diag: pred.diag, sim, pred, ref };
}

const caminar = (t, rnd) => (t % 17 === 0 ? { mask: [0, 2, 2, 8, 10, 1, 5, 4, 6][Math.floor(rnd() * 9)] } : {});

if (process.argv.includes('--comparar')) {
  console.log('Comparación (misma red simulada, 25 s de juego, la nave caminando):');
  for (const [nombre, o] of [['sin jitter    ', {}], ['jitter ±4 ticks', { jitter: 4 }], ['jitter ±8 ticks', { jitter: 8 }]]) {
    for (const modo of ['clasico', 'frames']) {
      const r = correr({ modo, guion: caminar, ...o });
      console.log(`  ${nombre} · ${modo.padEnd(7)} → correcciones >1 px: ${String(r.diag.correcciones).padStart(3)} · mayor corrección: ${r.diag.maxCorr.toFixed(1).padStart(5)} px · mayor salto visible: ${r.maxSalto.toFixed(1).padStart(4)} px`);
    }
  }
  console.log('');
}

{
  const r = correr({ guion: caminar });
  ok(r.maxLejos < 0.01 && r.diag.correcciones === 0, `latencia fija (8+8 ticks ≈ 270 ms ida y vuelta): error ${r.maxLejos.toFixed(4)} px, ${r.diag.correcciones} correcciones`);
}
{
  const r = correr({ subida: 15, bajada: 15, guion: caminar });
  ok(r.maxLejos < 0.01 && r.diag.correcciones === 0, `latencia alta (15+15 ticks ≈ 500 ms): error ${r.maxLejos.toFixed(4)} px, ${r.diag.correcciones} correcciones`);
}
{
  const r = correr({ jitter: 6, guion: caminar });
  ok(r.maxLejos < 0.01 && r.diag.correcciones === 0 && r.maxSalto < 0.5, `con jitter de ±6 ticks igual no hay correcciones (error ${r.maxLejos.toFixed(4)} px, mayor salto visible ${r.maxSalto.toFixed(2)} px)`);
}
{
  const guion = (t) => t === 5 ? { mask: 2, acc: 4 } : t === 700 ? { acc: 2, ancla: aTicks(800) } : {};
  const r = correr({ skin1: 1, guion, ticks: 800, jitter: 3 });
  ok(r.maxErr < 0.01, `anclaje predicho por el cliente coincide con el del servidor, incluso con jitter (error máx ${r.maxErr.toFixed(4)} px)`);
}
{
  // El servidor aplica cada frame exactamente una vez: la posición del servidor = función de los frames
  const sim = new ArenaSim({ stats, skins: { p1: 0, p2: 2 }, movimientoPorFrames: true });
  const x0 = sim.jugadores.p1.x;
  sim.tick(); sim.tick(); sim.tick();                                  // 3 ticks SIN frames: la nave no se mueve
  ok(sim.jugadores.p1.x === x0, 'sin frames de input la nave se queda quieta');
  const cola = [{ seq: 1, mask: 2, acc: 0 }, { seq: 2, mask: 2, acc: 0 }, { seq: 3, mask: 2, acc: 0 }];
  for (let i = 0; i < 2; i++) { const fr = tomarFrames(cola); for (const f of fr) aplicarFrameSim(sim, 'p1', f); sim.tick(); }
  ok(Math.abs(sim.jugadores.p1.x - (x0 + 3 * 4.5)) < 1e-9, 'si se juntaron 3 frames, se aplican los 3 (en 2 ticks: 2 + 1), sin saltarse ninguno');
}
{
  const sim = new ArenaSim({ stats, skins: { p1: 1, p2: 2 } });
  sim.zonas.push({ id: 0, ownerRol: 'p2', x: 320, y: 360, radio: 110, danio: 0, intervalo: 99999, lentitud: 0.7, skinActual: 2, esp: 0, expira: 99999, duracion: 99999, proxDano: 99999 });
  const pred = new Prediccion('p1', resolverStats(stats, 1));
  pred.reconciliar({ ...sim.snapshot(), ack: { p1: 0, p2: 0 } });
  const x0 = pred.j.x;
  pred.nuevoFrame(2, 0);
  ok(Math.abs((pred.j.x - x0) - 5.6 * 0.7) < 0.01, `dentro de una nube enemiga la predicción también va más lenta (${(pred.j.x - x0).toFixed(2)} px/tick)`);
}
{
  // Corrección suave: un error de 6 px no se aplica de golpe; se reparte y se apaga solo
  const sim = new ArenaSim({ stats, skins: { p1: 0, p2: 2 } });
  const pred = new Prediccion('p1', resolverStats(stats, 0));
  const snap = { ...sim.snapshot(), ack: { p1: 0, p2: 0 } };
  pred.reconciliar(snap);
  const antes = pred.estadoDibujo(1).x;
  snap.p1.x += 6;                                                      // el servidor dice que estás 6 px más adelante
  pred.reconciliar(snap);
  const despues = pred.estadoDibujo(1).x;
  ok(Math.abs(despues - antes) < 0.01, `una corrección de 6 px no da un salto en pantalla (salto ${Math.abs(despues - antes).toFixed(3)} px)…`);
  for (let i = 0; i < 60; i++) pred.nuevoFrame(0, 0);
  ok(Math.abs(pred.estadoDibujo(1).x - snap.p1.x) < 0.3, '…y 1 s después la nave dibujada coincide con el servidor (resto < 0.3 px)');
}

console.log(fallos ? `\n${fallos} FALLOS` : '\nTodo OK');
process.exit(fallos ? 1 : 0);