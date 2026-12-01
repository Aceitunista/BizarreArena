// Predicción del cliente: con red simulada (latencia + jitter) la nave propia predicha
// debe coincidir con una simulación "sin latencia" de los mismos frames.
const { ArenaSim, CONST, Prediccion, aplicarFrameSim, pasoMovimiento, resolverStats, aTicks } = require('./public/arena-core.js');
const skins = require('./public/skins.js');
const stats = skins.map(s => s.stats);
let fallos = 0;
const ok = (c, m) => { console.log((c ? '✔ ' : '✘ ') + m); if (!c) fallos++; };

const COLA_MAX = 3;      // igual que server.js

function correr({ skin1 = 0, skin2 = 2, subida = 8, bajada = 8, jitter = 0, ticks = 900, guion }) {
  let semilla = 12345;
  const rnd = () => (semilla = (semilla * 1664525 + 1013904223) >>> 0) / 4294967296;

  const sim  = new ArenaSim({ stats, skins: { p1: skin1, p2: skin2 }, random: rnd });
  const pred = new Prediccion('p1', resolverStats(stats, skin1));
  // Referencia: la misma nave, pero sin latencia (aplica cada frame en el mismo instante)
  const ref  = { x: CONST.ARENA_W * 0.25, y: CONST.ARENA_H / 2, angulo: 90, anguloObjetivo: 90, vx: 0, vy: 0, moviendo: false,
                 teclas: { izq: false, der: false, arriba: false, abajo: false }, stats: resolverStats(stats, skin1), ancladaHasta: 0 };

  const cola = [], ack = { p1: 0, p2: 0 };
  const subidaPipe = [], bajadaPipe = [];
  let ultSub = 0, ultBaj = 0, mask = 0, maxErr = 0, maxLejos = 0, maxErrTarde = 0;

  for (let t = 1; t <= ticks; t++) {
    // ── Cliente: recibe snapshots llegados, genera frame, lo envía
    while (bajadaPipe.length && bajadaPipe[0].llega <= t) pred.reconciliar(bajadaPipe.shift().snap);
    const g = guion(t, rnd);
    if (g.mask !== undefined) mask = g.mask;
    const f = pred.nuevoFrame(mask, g.acc || 0, g.ancla || 0);
    // referencia
    const tk = ref.teclas;
    tk.izq = !!(mask & 1); tk.der = !!(mask & 2); tk.arriba = !!(mask & 4); tk.abajo = !!(mask & 8);
    if (f.ancla) ref.ancladaHasta = f.seq - 1 + f.ancla;
    pasoMovimiento(ref, f.seq, 1);
    ultSub = Math.max(ultSub, t + subida + Math.floor(rnd() * (jitter + 1)));
    subidaPipe.push({ llega: ultSub, f: { seq: f.seq, mask: f.mask, acc: f.acc } });

    // ── Servidor: recibe, consume un frame por tick (como server.js), avanza, manda snapshot
    while (subidaPipe.length && subidaPipe[0].llega <= t) cola.push(subidaPipe.shift().f);
    while (cola.length > COLA_MAX) { cola[1].acc |= cola[0].acc; cola.shift(); }
    const fs = cola.shift();
    if (fs) { ack.p1 = fs.seq; aplicarFrameSim(sim, 'p1', fs); }
    sim.tick();
    const snap = JSON.parse(JSON.stringify({ ...sim.snapshot(), ack: { ...ack } }));
    ultBaj = Math.max(ultBaj, t + bajada + Math.floor(rnd() * (jitter + 1)));
    bajadaPipe.push({ llega: ultBaj, snap });

    // ── Comparar predicción contra la referencia
    if (pred.listo) {
      const e = Math.max(Math.abs(pred.j.x - ref.x), Math.abs(pred.j.y - ref.y));
      // Cerca de un borde, el redondeo a 0,1 px del snapshot puede hacer que la predicción dé la
      // vuelta (wraparound) un tick antes o después que el servidor: error de, como mucho, 1 tick de
      // movimiento mientras dure ese tramo. Se mide aparte: lejos de los bordes el error debe ser ~0.
      const M = 150, cerca = ref.x < M || ref.x > CONST.ARENA_W - M || ref.y < M || ref.y > CONST.ARENA_H - M;
      const flip = e > CONST.ARENA_W / 2;            // un lado dio la vuelta y el otro todavía no (misma posición real)
      if (!flip) {
        maxErr = Math.max(maxErr, e);
        if (!cerca) { maxLejos = Math.max(maxLejos, e); if (t > 300) maxErrTarde = Math.max(maxErrTarde, e); }
      }
    }
  }
  return { maxErr, maxLejos, maxErrTarde, sim, pred, ref };
}

const caminar = (t, rnd) => (t % 17 === 0 ? { mask: [0, 2, 2, 8, 10, 1, 5, 4, 6][Math.floor(rnd() * 9)] } : {});

{
  const r = correr({ guion: caminar });
  ok(r.maxLejos < 0.2 && r.maxErr < 5, `latencia fija (8+8 ticks ≈ 270 ms ida y vuelta): error ${r.maxLejos.toFixed(3)} px (≤ ${r.maxErr.toFixed(1)} px solo al cruzar un borde)`);
}
{
  const r = correr({ subida: 15, bajada: 15, guion: caminar });
  ok(r.maxLejos < 0.2 && r.maxErr < 5, `latencia alta (15+15 ticks ≈ 500 ms): error ${r.maxLejos.toFixed(3)} px (≤ ${r.maxErr.toFixed(1)} px solo al cruzar un borde)`);
}
{
  const r = correr({ jitter: 4, guion: caminar });
  ok(r.maxErrTarde < 30, `con jitter de ±4 ticks el error se mantiene chico (máx ${r.maxErrTarde.toFixed(1)} px, sin acumularse)`);
}
{
  // Prototype (skin 1): cambia a Proyectil láser, espera a que cargue y dispara con la nave anclada 800 ms
  const guion = (t) => t === 5 ? { mask: 2, acc: 4 } : t === 700 ? { acc: 2, ancla: aTicks(800) } : {};
  const r = correr({ skin1: 1, guion, ticks: 800 });
  ok(r.sim.proyectiles.length >= 0 && r.maxErr < 0.2, `anclaje predicho por el cliente coincide con el del servidor (error máx ${r.maxErr.toFixed(3)} px)`);
}
{
  // Nube tóxica enemiga: el servidor ralentiza y el cliente lo reproduce con las zonas del snapshot
  // (la nube del rival se pone a mano)
  const sim = new ArenaSim({ stats, skins: { p1: 1, p2: 2 } });
  sim.zonas.push({ id: 0, ownerRol: 'p2', x: 320, y: 360, radio: 110, danio: 0, intervalo: 99999, lentitud: 0.7, skinActual: 2, esp: 0, expira: 99999, duracion: 99999, proxDano: 99999 });
  const pred = new Prediccion('p1', resolverStats(stats, 1));
  pred.reconciliar({ ...sim.snapshot(), ack: { p1: 0, p2: 0 } });
  const x0 = pred.j.x;
  pred.nuevoFrame(2, 0);
  ok(Math.abs((pred.j.x - x0) - 5.6 * 0.7) < 0.01, `dentro de una nube enemiga la predicción también va más lenta (${(pred.j.x - x0).toFixed(2)} px/tick)`);
}

console.log(fallos ? `\n${fallos} FALLOS` : '\nTodo OK');
process.exit(fallos ? 1 : 0);
