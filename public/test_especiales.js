const { ArenaSim, segmentosRayo, CONST } = require('./arena-core.js');
const skins = require('./skins.js');
const stats = skins.map(s => s.stats);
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
  ok(Math.abs(dx - 10 * 5.6 * 0.55) < 0.01, `rival más lento dentro (${dx.toFixed(1)} px en 10 ticks)`);
  ok(sim.jugadores.p2.hp === hp2 - 1, 'veneno: -1 al entrar');
  ok(sim.jugadores.p1.hp === hp1, 'el dueño no sufre daño');
  sim.input('p2', 'keyup', 'der');
  sim.jugadores.p2.x = 1100;                      // sale de la nube
  avanzar(sim, 60);
  ok(sim.jugadores.p2.hp === hp2 - 1, 'fuera de la nube ya no hay más daño');
  avanzar(sim, 400);
  ok(sim.snapshot().zonas.length === 0, 'la nube se disipa a los 6 s');
}
console.log(fallos ? `\n${fallos} FALLOS` : '\nTodo OK');
process.exit(fallos ? 1 : 0);
