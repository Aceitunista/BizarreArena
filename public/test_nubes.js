// Nube tóxica: varias a la vez, tope por jugador y veneno sin acumulación.
const { ArenaSim, aTicks } = require('./public/arena-core.js');
const skins = require('./public/skins.js');
const stats = skins.map(s => s.stats);
let fallos = 0;
const ok = (c, m) => { console.log((c ? '✔ ' : '✘ ') + m); if (!c) fallos++; };
const NUBE = skins[2].stats.especial;
const MAX = NUBE.maxNubes;
const avanzar = (sim, n) => { const ev = []; for (let i = 0; i < n; i++) ev.push(...sim.tick()); return ev; };
const nuevo = (st = stats) => { const s = new ArenaSim({ stats: st, skins: { p1: 2, p2: 0 } }); s.jugadores.p2.x = 1200; s.jugadores.p2.y = 40; return s; };
const lanzar = (sim, x, y) => {                 // espera a que cargue la barra y suelta una nube en (x, y)
  sim.jugadores.p1.x = x; sim.jugadores.p1.y = y;
  avanzar(sim, aTicks(NUBE.carga));
  sim.input('p1', 'keydown', 'especial');
};

ok(MAX >= 2, `skins.js permite varias nubes a la vez (maxNubes = ${MAX})`);
{
  const sim = nuevo();
  for (let i = 0; i < MAX; i++) lanzar(sim, 200 + 250 * i, 300);
  const ids = sim.snapshot().zonas.map(z => z.id);
  ok(ids.length === MAX, `se pueden tener ${MAX} nubes a la vez`);
  lanzar(sim, 900, 500);
  const ids2 = sim.snapshot().zonas.map(z => z.id);
  ok(ids2.length === MAX && !ids2.includes(ids[0]) && ids2.includes(ids[1]), `con el tope lleno, la nube nueva reemplaza a la más vieja (siguen ${MAX})`);
}
{
  const sin = stats.map((s, i) => i === 2 ? { ...s, especial: { ...s.especial, maxNubes: undefined } } : s);
  const sim = nuevo(sin);
  lanzar(sim, 300, 300); lanzar(sim, 700, 300);
  ok(sim.snapshot().zonas.length === 1, 'sin maxNubes en skins.js sigue habiendo una sola nube (comportamiento de antes)');
}
{
  // Dos nubes superpuestas: el veneno NO se acumula
  const sim = nuevo();
  lanzar(sim, 400, 360); lanzar(sim, 400, 360);
  ok(sim.snapshot().zonas.length === 2, 'dos nubes en el mismo lugar');
  sim.jugadores.p2.x = 400; sim.jugadores.p2.y = 360;
  const hp0 = sim.jugadores.p2.hp;
  avanzar(sim, 1);
  ok(sim.jugadores.p2.hp === hp0 - NUBE.danio, 'al entrar recibe una sola mordida aunque haya dos nubes');
  avanzar(sim, aTicks(NUBE.intervalo) - 2);
  ok(sim.jugadores.p2.hp === hp0 - NUBE.danio, 'y no hay otra hasta que pase el intervalo');
  avanzar(sim, 3);
  ok(sim.jugadores.p2.hp === hp0 - 2 * NUBE.danio, 'después recibe una sola mordida más (no el doble)');
}
{
  // Pasar de una nube a otra no reinicia el veneno
  const sim = nuevo();
  lanzar(sim, 200, 360); lanzar(sim, 700, 360);
  sim.jugadores.p2.x = 200; sim.jugadores.p2.y = 360;
  const hp0 = sim.jugadores.p2.hp;
  avanzar(sim, 1);                                  // mordida en la primera
  sim.jugadores.p2.x = 700;                         // salta a la segunda enseguida
  avanzar(sim, 10);
  ok(sim.jugadores.p2.hp === hp0 - NUBE.danio, 'pasar de una nube a otra enseguida no da una mordida extra');
}
{
  // La lentitud tampoco se acumula: el factor es el de la nube más lenta, no el producto
  const sim = nuevo();
  lanzar(sim, 400, 360); lanzar(sim, 400, 360);
  sim.jugadores.p2.x = 400; sim.jugadores.p2.y = 360;
  sim.input('p2', 'keydown', 'der');
  const x0 = sim.jugadores.p2.x;
  avanzar(sim, 10);
  ok(Math.abs((sim.jugadores.p2.x - x0) - 10 * 4.5 * NUBE.lentitud) < 0.01, `dentro de dos nubes va a ×${NUBE.lentitud} (no a ×${(NUBE.lentitud ** 2).toFixed(2)})`);
}

console.log(fallos ? `\n${fallos} FALLOS` : '\nTodo OK');
process.exit(fallos ? 1 : 0);
