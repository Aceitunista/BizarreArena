const { ArenaSim, segmentosRayo, CONST, aTicks } = require('./public/arena-core.js');
const skins = require('./public/skins.js');
const stats = skins.map(s => s.stats);
// Valores de skins.js: los tests los leen de ahí para no quedar desactualizados cuando se retoquen las naves
const NUBE = skins[2].stats.especial;
const PROY_LASER = skins[1].stats.especiales[1];
let fallos = 0;
const ok = (c, m) => { console.log((c ? '✔ ' : '✘ ') + m); if (!c) fallos++; };
const nuevo = (s1, s2) => new ArenaSim({ stats, skins: { p1: s1, p2: s2 } });
const avanzar = (sim, n) => { const ev = []; for (let i = 0; i < n; i++) ev.push(...sim.tick()); return ev; };

// ── Carga ───────────────────────────────────────────────
{
  const sim = nuevo(0, 2);
  sim.input('p1', 'keydown', 'especial');
  ok(sim.proyectiles.length === 0, 'sin carga no dispara');
  avanzar(sim, 419);
  ok(sim.snapshot().p1.carga < 1, 'a los 419 ticks aún no está llena');
  avanzar(sim, 1);
  ok(sim.snapshot().p1.carga === 1, 'a los 420 ticks (7 s) está llena');
  const ev = sim.input('p1', 'keydown', 'especial');
  ok(ev.some(e => e.tipo === 'evento_especial' && e.especial === 'escopeta'), 'emite evento_especial');
  ok(sim.snapshot().p1.carga === 0, 'la barra vuelve a 0');
}

// ── Escopeta ────────────────────────────────────────────
{
  const sim = nuevo(0, 2);
  avanzar(sim, 420);
  sim.jugadores.p2.x = sim.jugadores.p1.x + 200; sim.jugadores.p2.y = sim.jugadores.p1.y;
  const hp0 = sim.jugadores.p2.hp;
  sim.input('p1', 'keydown', 'especial');
  ok(sim.proyectiles.length === 7, '7 perdigones');
  avanzar(sim, 40);
  ok(sim.jugadores.p2.hp === hp0 - 2, `a 200 px pega 2 (hp ${hp0} → ${sim.jugadores.p2.hp})`);
  ok(sim.proyectiles.every(p => p.rafaga === undefined), 'el resto de la ráfaga desaparece al pegar');
}
{
  const sim = nuevo(0, 2);
  avanzar(sim, 420);
  sim.jugadores.p2.x = sim.jugadores.p1.x + 700; sim.jugadores.p2.y = sim.jugadores.p1.y;
  const hp0 = sim.jugadores.p2.hp;
  sim.input('p1', 'keydown', 'especial');
  avanzar(sim, 120);
  ok(sim.jugadores.p2.hp === hp0 && sim.proyectiles.length === 0, 'a 700 px no llega (alcance limitado) y se limpian');
}

// ── Láser ───────────────────────────────────────────────
{
  // p1 mira a la derecha desde x=320; p2 está ATRÁS (x=100): solo lo alcanza si el rayo da la vuelta
  const sim = nuevo(1, 2);
  avanzar(sim, 540);
  sim.jugadores.p2.x = 100; sim.jugadores.p2.y = sim.jugadores.p1.y;
  const hp0 = sim.jugadores.p2.hp;
  sim.input('p1', 'keydown', 'especial');
  ok(sim.snapshot().rayos.length === 1, 'aparece un rayo');
  avanzar(sim, 2);
  ok(sim.jugadores.p2.hp === hp0 - 2, `el rayo da la vuelta y pega (hp ${hp0} → ${sim.jugadores.p2.hp})`);
  avanzar(sim, 30);
  ok(sim.snapshot().rayos.length === 0, 'el rayo desaparece solo');
}
{
  const sim = nuevo(1, 2);
  avanzar(sim, 540);
  sim.jugadores.p2.x = 100; sim.jugadores.p2.y = sim.jugadores.p1.y + 200;   // fuera de la línea
  const hp0 = sim.jugadores.p2.hp;
  sim.input('p1', 'keydown', 'especial');
  avanzar(sim, 25);
  ok(sim.jugadores.p2.hp === hp0, 'si está fuera de la línea no pega');
}
{
  const segs = segmentosRayo(320, 360, 90, 1700);
  const total = segs.reduce((a, s) => a + Math.hypot(s.x2 - s.x1, s.y2 - s.y1), 0);
  ok(Math.abs(total - 1700) < 1, `segmentos suman el largo (${total.toFixed(1)}) en ${segs.length} tramos`);
  const diag = segmentosRayo(900, 600, 45, 1700);
  const tot2 = diag.reduce((a, s) => a + Math.hypot(s.x2 - s.x1, s.y2 - s.y1), 0);
  ok(Math.abs(tot2 - 1700) < 1, `diagonal también suma el largo (${tot2.toFixed(1)}, ${diag.length} tramos)`);
  ok(diag.every(s => [s.x1, s.x2].every(v => v >= -1e-6 && v <= CONST.ARENA_W + 1e-6) && [s.y1, s.y2].every(v => v >= -1e-6 && v <= CONST.ARENA_H + 1e-6)), 'todos los tramos quedan dentro de la arena');
}

// ── Nube tóxica ─────────────────────────────────────────
{
  const sim = nuevo(2, 1);                       // p1 = Toxic Worm, p2 = Prototype (2 de vida)
  avanzar(sim, 600);
  sim.jugadores.p2.x = sim.jugadores.p1.x + 50; sim.jugadores.p2.y = sim.jugadores.p1.y;
  const hp1 = sim.jugadores.p1.hp, hp2 = sim.jugadores.p2.hp;
  sim.input('p1', 'keydown', 'especial');
  ok(sim.snapshot().zonas.length === 1, 'aparece la nube');
  sim.input('p2', 'keydown', 'der');
  const x0 = sim.jugadores.p2.x;
  avanzar(sim, 10);
  const dx = sim.jugadores.p2.x - x0;
  ok(Math.abs(dx - 10 * 5.6 * NUBE.lentitud) < 0.01, `rival más lento dentro (${dx.toFixed(1)} px en 10 ticks)`);
  ok(sim.jugadores.p2.hp === hp2 - 1, 'veneno: -1 al entrar');
  ok(sim.jugadores.p1.hp === hp1, 'el dueño no sufre daño');
  sim.input('p2', 'keyup', 'der');
  sim.jugadores.p2.x = 1100;                      // sale de la nube
  avanzar(sim, 60);
  ok(sim.jugadores.p2.hp === hp2 - 1, 'fuera de la nube ya no hay más daño');
  avanzar(sim, aTicks(NUBE.duracion));
  ok(sim.snapshot().zonas.length === 0, `la nube se disipa al terminar su duración (${NUBE.duracion / 1000} s)`);
}
// ── Cambio de habilidad (Q) ─────────────────────────────
{
  const sim = nuevo(1, 0);                       // p1 = Prototype (2 habilidades), p2 = Atom (1)
  ok(sim.snapshot().p1.esp === 0, 'Prototype empieza con el láser');
  avanzar(sim, 270);                             // 4,5 s de 9 s → 50 %
  ok(Math.abs(sim.snapshot().p1.carga - 0.5) < 0.01, 'carga al 50 % antes de cambiar');
  const ev = sim.input('p1', 'keydown', 'cambiar_especial');
  ok(ev.some(e => e.tipo === 'evento_cambio_especial' && e.esp === 1), 'emite evento_cambio_especial');
  ok(sim.snapshot().p1.esp === 1, 'ahora tiene el proyectil láser');
  ok(Math.abs(sim.snapshot().p1.carga - 0.5) < 0.01, 'la barra conserva su porcentaje al cambiar');
  sim.input('p1', 'keydown', 'cambiar_especial');
  ok(sim.snapshot().p1.esp === 0, 'vuelve al láser (cicla)');
  sim.input('p2', 'keydown', 'cambiar_especial');
  ok(sim.snapshot().p2.esp === 0, 'una nave con una sola habilidad no cambia');
}
{
  const sim = nuevo(1, 0);
  avanzar(sim, 486);                             // láser al 90 % (8,1 s de 9 s)
  sim.input('p1', 'keydown', 'cambiar_especial');
  sim.input('p1', 'keydown', 'especial');
  ok(sim.proyectiles.length === 0, 'cambiar con la barra al 90 % no regala un disparo (sigue al 90 %)');
  avanzar(sim, 60);                              // +1 s → 100 % del proyectil láser (10 s)
  sim.jugadores.p2.x = 1200; sim.jugadores.p2.y = 40;
  sim.input('p1', 'keydown', 'especial');
  ok(sim.proyectiles.length === 1, 'y dispara cuando la barra del proyectil láser se llena');
}

// ── Proyectil láser ─────────────────────────────────────
{
  const sim = nuevo(1, 0);
  sim.input('p1', 'keydown', 'cambiar_especial');
  avanzar(sim, 600);                             // 10 s
  ok(sim.snapshot().p1.carga === 1, 'proyectil láser: barra llena a los 10 s');
  sim.jugadores.p2.x = 1200; sim.jugadores.p2.y = 40;     // lejos de la trayectoria
  const hp0 = sim.jugadores.p2.hp;
  const ev = sim.input('p1', 'keydown', 'especial');
  ok(ev.some(e => e.tipo === 'evento_especial' && e.especial === 'proyectil_laser'), 'emite evento_especial proyectil_laser');
  ok(sim.proyectiles.length === 1 && sim.proyectiles[0].envuelve, 'sale un proyectil que da la vuelta por los bordes');
  ok(sim.snapshot().proyectiles[0].esp === 1, 'el snapshot dice qué habilidad lo creó (esp)');

  // anclada: 800 ms = 48 ticks
  sim.input('p1', 'keydown', 'der');
  const x0 = sim.jugadores.p1.x;
  avanzar(sim, 47);
  ok(sim.jugadores.p1.x === x0 && sim.snapshot().p1.anclada, 'no se puede mover mientras está anclada');
  avanzar(sim, 2);
  ok(sim.jugadores.p1.x > x0 && !sim.snapshot().p1.anclada, 'a los 800 ms se libera y retoma el movimiento (tecla seguía apretada)');
  sim.input('p1', 'keyup', 'der');

  // dura mucho más que el láser (350 ms) y da la vuelta
  const p = sim.proyectiles[0];
  let vuelta = false, xPrev = p.x;
  for (let i = 0; i < 200 && sim.proyectiles.includes(p); i++) {
    sim.tick();
    if (Math.abs(p.x - xPrev) > 600 || Math.abs(sim.proyectiles[0] ? 0 : 0) > 1) vuelta = true;
    xPrev = p.x;
  }
  ok(vuelta, 'al salirse de la arena reaparece del otro lado');
  ok(sim.proyectiles.includes(p), 'sigue vivo después de ~4 s (el láser dura 0,35 s)');
  avanzar(sim, aTicks(PROY_LASER.duracion));
  ok(!sim.proyectiles.includes(p) && sim.jugadores.p2.hp === hp0, `se acaba a los ${PROY_LASER.duracion / 1000} s sin haber tocado a nadie`);
}
{
  // pega 2 y desaparece
  const sim = nuevo(1, 2);                       // rival: Toxic Worm (4 de vida)
  sim.input('p1', 'keydown', 'cambiar_especial');
  avanzar(sim, 600);
  sim.jugadores.p2.x = sim.jugadores.p1.x + 400; sim.jugadores.p2.y = sim.jugadores.p1.y;
  const hp0 = sim.jugadores.p2.hp;
  sim.input('p1', 'keydown', 'especial');
  avanzar(sim, 60);
  ok(sim.jugadores.p2.hp === hp0 - 2, `pega 2 (hp ${hp0} → ${sim.jugadores.p2.hp})`);
  ok(sim.proyectiles.length === 0, 'tras pegar desaparece');
}
{
  // el proyectil que da la vuelta pega al rival que está "detrás" (como el láser)
  const sim = nuevo(1, 2);
  sim.input('p1', 'keydown', 'cambiar_especial');
  avanzar(sim, 600);
  sim.jugadores.p1.x = 900; sim.jugadores.p2.x = 150; sim.jugadores.p2.y = sim.jugadores.p1.y;
  const hp0 = sim.jugadores.p2.hp;
  sim.input('p1', 'keydown', 'especial');         // mira a la derecha: tiene que salir por x=1280 y volver desde 0
  avanzar(sim, 100);
  ok(sim.jugadores.p2.hp === hp0 - 2, 'da la vuelta por el borde y alcanza al rival de atrás');
}

// ── Interpolación del cliente con proyectiles que cruzan el borde ──
{
  const { BufferSnapshots, DT_MS } = require('./public/arena-core.js');
  const base = { p1: {x:0,y:0,angulo:0}, p2: {x:0,y:0,angulo:0}, item: null, rayos: [], zonas: [] };
  const A = { ...base, n: 1, proyectiles: [{ id: 7, x: 1275, y: 100, angulo: 90 }] };
  const B = { ...base, n: 2, proyectiles: [{ id: 7, x: 5,    y: 100, angulo: 90 }] };
  const buf = new BufferSnapshots({ delayMs: 0 });
  buf.empujar(A, A.n * DT_MS); buf.empujar(B, B.n * DT_MS);
  const m = buf.muestrear(A.n * DT_MS + DT_MS / 2);
  const x = m.proyectiles[0].x;
  ok(x === 5 || x === 1275, `al cruzar el borde no se interpola por toda la pantalla (x = ${x})`);
}

console.log(fallos ? `\n${fallos} FALLOS` : '\nTodo OK');
process.exit(fallos ? 1 : 0);