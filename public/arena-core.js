/*
==============================================================================
ARENA CORE — lógica del juego SIN DOM (la ejecuta el HOST en su navegador)
==============================================================================
Contiene:
  · ArenaSim         → la simulación completa (física, disparos, daño, ítems)
  · BufferSnapshots  → interpolación de los estados que llegan al invitado
Funciona tanto en el navegador (window.ArenaCore) como en Node (require).
==============================================================================
*/
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.ArenaCore = factory();
}(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  // ── Constantes de juego (las mismas que tenía el servidor original) ────────
  const CONST = Object.freeze({
    ARENA_W: 1280,
    ARENA_H: 720,
    RADIO: 30,
    VEL_ROTACION: 30,        // grados por tick con que la nave gira hacia su dirección (180° en ~0.1 s)
    INVULNERABILIDAD: 500,   // ms
    ITEM_RADIO: 22,
    ITEM_INTERVALO: 8000,    // ms entre spawns
    ITEM_DURACION: 12000,    // ms hasta autodestruirse
    ITEM_MARGEN: 80,
    TICK_RATE: 60,
  });
  const DT_MS = 1000 / CONST.TICK_RATE;
  const aTicks = ms => Math.round(ms / DT_MS);     // ms → ticks enteros (exacto, sin deriva)

  // Stats por defecto de una nave. Cada skin puede sobreescribir los que quiera
  // (en script.js: skins[i].stats) y los que falten se completan con estos.
  const STATS_BASE = Object.freeze({
    velocidad:  4.5,   // px por tick al moverse (×60 = px/s)
    velDisparo: 12,    // px por tick del proyectil
    cadencia:   200,   // ms mínimos entre disparos (menos = dispara más seguido)
    vida:       3,     // corazones
    danio:      1,     // corazones que quita cada proyectil
  });
  const resolverStats = (lista, skin) => Object.freeze({ ...STATS_BASE, ...((lista && lista[skin]) || {}) });

  // Diferencia angular más corta de a → b, en (-180, 180]
  const difAngulo = (a, b) => (((b - a + 540) % 360) + 360) % 360 - 180;

  function crearJugador(x, y, angulo, skinActual, stats) {
    return {
      x, y, angulo, vx: 0, vy: 0,
      anguloObjetivo: angulo,   // hacia dónde mira/dispara (una de las 8 direcciones)
      moviendo: false,
      hp: stats.vida,
      hpMax: stats.vida,
      stats,
      skinActual,
      teclas: { izq: false, der: false, arriba: false, abajo: false },
      ultimoDisparo: -Infinity,
      invulnerable: false,
      invulnerableHasta: 0,
    };
  }

  /*
  ============================================================================
  SIMULACIÓN
  ============================================================================
  El tiempo se mide en TICKS (this.ticks), que avanzan solo con cada tick. Así
  los cooldowns, la invulnerabilidad y los ítems no dependen del reloj real ni se
  rompen si el navegador del host se atrasa un momento, y no hay deriva decimal.
  */
  class ArenaSim {
    constructor(opts = {}) {
      this.random = opts.random || Math.random;
      this.ticks = 0;
      // Skins elegidas en el lobby ({ p1: 0, p2: 2 }) y la tabla de stats de cada skin
      const nSkins = (opts.stats && opts.stats.length) || 3;
      const valida = (s, def) => (Number.isInteger(s) && s >= 0 && s < nSkins ? s : def);
      const sk = opts.skins || {};
      const skinP1 = valida(sk.p1, 0);
      const skinP2 = valida(sk.p2, Math.min(1, nSkins - 1));
      this.jugadores = {
        p1: crearJugador(CONST.ARENA_W * 0.25, CONST.ARENA_H / 2, 90,  skinP1, resolverStats(opts.stats, skinP1)),
        p2: crearJugador(CONST.ARENA_W * 0.75, CONST.ARENA_H / 2, 270, skinP2, resolverStats(opts.stats, skinP2)),
      };
      this.proyectiles = [];
      this.proximoId = 0;
      this.proximoItemId = 0;
      this.item = null;
      this.itemExpira = 0;      // en ticks
      this.terminado = false;
      this.ganador = null;      // 'p1' | 'p2' | null (null + terminado = empate)

      this._spawnItem();
      this.proximoSpawn = aTicks(CONST.ITEM_INTERVALO);
    }

    _spawnItem() {
      const { ARENA_W, ARENA_H, ITEM_MARGEN, ITEM_DURACION } = CONST;
      this.item = {
        id: this.proximoItemId++,     // el cliente lo usa para saber si el ítem cambió de lugar
        x: ITEM_MARGEN + this.random() * (ARENA_W - ITEM_MARGEN * 2),
        y: ITEM_MARGEN + this.random() * (ARENA_H - ITEM_MARGEN * 2),
      };
      this.itemExpira = this.ticks + aTicks(ITEM_DURACION);
    }

    /** Aplica un input. Devuelve la lista de eventos generados. */
    input(rol, tipo, tecla) {
      const eventos = [];
      if (this.terminado) return eventos;
      const j = this.jugadores[rol];
      if (!j) return eventos;

      if (tipo === 'keydown') {
        if (tecla === 'izq')    j.teclas.izq = true;
        if (tecla === 'der')    j.teclas.der = true;
        if (tecla === 'arriba') j.teclas.arriba = true;
        if (tecla === 'abajo')  j.teclas.abajo  = true;

        if (tecla === 'disparar' && this.ticks - j.ultimoDisparo >= aTicks(j.stats.cadencia)) {
          j.ultimoDisparo = this.ticks;
          const rad = j.anguloObjetivo * (Math.PI / 180);   // dispara hacia donde apunta la nave
          this.proyectiles.push({
            id: this.proximoId++,
            ownerRol: rol,
            x: j.x + Math.sin(rad) * CONST.RADIO,
            y: j.y - Math.cos(rad) * CONST.RADIO,
            dx:  Math.sin(rad) * j.stats.velDisparo,
            dy: -Math.cos(rad) * j.stats.velDisparo,
            danio: j.stats.danio,
            angulo: j.anguloObjetivo,
            skinActual: j.skinActual,
          });
          eventos.push({ tipo: 'evento_disparo', playerId: rol });
        }
      }

      if (tipo === 'keyup') {
        if (tecla === 'izq')    j.teclas.izq = false;
        if (tecla === 'der')    j.teclas.der = false;
        if (tecla === 'arriba') j.teclas.arriba = false;
        if (tecla === 'abajo')  j.teclas.abajo  = false;
      }
      return eventos;
    }

    /** Avanza 1 tick (1/60 s). Devuelve la lista de eventos del tick. */
    tick() {
      const eventos = [];
      if (this.terminado) return eventos;

      const { ARENA_W, ARENA_H, RADIO } = CONST;
      this.ticks++;

      // 0. ÍTEMS: spawn periódico y expiración ──────────────────────────────
      if (this.ticks >= this.proximoSpawn) {
        this._spawnItem();
        this.proximoSpawn += aTicks(CONST.ITEM_INTERVALO);
      }
      if (this.item && this.ticks >= this.itemExpira) this.item = null;

      // 1. FÍSICA ───────────────────────────────────────────────────────────
      for (const rol of ['p1', 'p2']) {
        const j = this.jugadores[rol];
        const k = j.teclas;

        // Dirección de 8 vías: teclas opuestas se cancelan, y la diagonal se
        // normaliza para no ir más rápido que en línea recta.
        const dx = (k.der ? 1 : 0) - (k.izq ? 1 : 0);
        const dy = (k.abajo ? 1 : 0) - (k.arriba ? 1 : 0);
        j.moviendo = dx !== 0 || dy !== 0;

        if (j.moviendo) {
          const n = Math.hypot(dx, dy);                       // 1 o √2
          j.vx = (dx / n) * j.stats.velocidad;
          j.vy = (dy / n) * j.stats.velocidad;
          // 0° = arriba, 90° = derecha, 180° = abajo, 270° = izquierda
          j.anguloObjetivo = ((Math.atan2(dx, -dy) * 180 / Math.PI) + 360) % 360;
        } else {
          j.vx = 0;
          j.vy = 0;
        }

        // La nave gira rápido (por el camino corto) hacia su dirección. El ángulo
        // visible NO se normaliza, así la interpolación de snapshots nunca da saltos.
        const d = difAngulo(j.angulo, j.anguloObjetivo);
        j.angulo += Math.abs(d) <= CONST.VEL_ROTACION ? d : Math.sign(d) * CONST.VEL_ROTACION;

        j.x += j.vx;
        j.y += j.vy;

        // Wraparound
        if (j.x < 0)       j.x = ARENA_W;
        if (j.x > ARENA_W) j.x = 0;
        if (j.y < 0)       j.y = ARENA_H;
        if (j.y > ARENA_H) j.y = 0;

        if (j.invulnerable && this.ticks >= j.invulnerableHasta) j.invulnerable = false;
      }

      // 2. PROYECTILES: mover y descartar los que salen de la arena ─────────
      this.proyectiles = this.proyectiles.filter(p => {
        p.x += p.dx;
        p.y += p.dy;
        return p.x >= 0 && p.x <= ARENA_W && p.y >= 0 && p.y <= ARENA_H;
      });

      // 3. COLISIONES proyectil → nave rival ────────────────────────────────
      for (const rolAtacante of ['p1', 'p2']) {
        const rolDefensor = rolAtacante === 'p1' ? 'p2' : 'p1';
        const def = this.jugadores[rolDefensor];
        if (def.invulnerable) continue;

        this.proyectiles = this.proyectiles.filter(p => {
          if (p.ownerRol !== rolAtacante) return true;
          // Si ya fue golpeado en este mismo tick, no se vuelve a dañar
          if (def.invulnerable) return true;
          const d = Math.hypot(p.x - def.x, p.y - def.y);
          if (d < RADIO * 1.8) {
            def.hp = Math.max(0, def.hp - p.danio);
            def.invulnerable = true;
            def.invulnerableHasta = this.ticks + aTicks(CONST.INVULNERABILIDAD);
            eventos.push({ tipo: 'evento_danio', playerId: rolDefensor });
            return false;
          }
          return true;
        });
      }

      // 4. PICKUP de ítem ───────────────────────────────────────────────────
      if (this.item) {
        for (const rol of ['p1', 'p2']) {
          const j = this.jugadores[rol];
          if (Math.hypot(j.x - this.item.x, j.y - this.item.y) < RADIO + CONST.ITEM_RADIO) {
            if (j.hp < j.hpMax) {            // cura +1 solo si está herido; el ítem se consume igual
              j.hp = Math.min(j.hpMax, j.hp + 1);
              eventos.push({ tipo: 'evento_pickup', playerId: rol });
            }
            this.item = null;
            break;
          }
        }
      }

      // 5. VICTORIA ─────────────────────────────────────────────────────────
      const m1 = this.jugadores.p1.hp <= 0;
      const m2 = this.jugadores.p2.hp <= 0;
      if (m1 || m2) {
        this.terminado = true;
        this.ganador = (m1 && m2) ? null : (m1 ? 'p2' : 'p1');
      }
      return eventos;
    }

    /** Estado serializable que se envía al invitado (y que usa el render del host). */
    snapshot() {
      const r = v => Math.round(v * 10) / 10;
      const sj = j => ({
        x: r(j.x), y: r(j.y), angulo: r(j.angulo),
        hp: j.hp,
        hpMax: j.hpMax,
        acelera: j.moviendo,
        skinActual: j.skinActual,
        invulnerable: j.invulnerable,
      });
      return {
        n: this.ticks,
        p1: sj(this.jugadores.p1),
        p2: sj(this.jugadores.p2),
        proyectiles: this.proyectiles.map(p => ({
          id: p.id, x: r(p.x), y: r(p.y), angulo: p.angulo,
          ownerRol: p.ownerRol, skinActual: p.skinActual,
        })),
        item: this.item ? { id: this.item.id, x: r(this.item.x), y: r(this.item.y) } : null,
      };
    }
  }

  /*
  ============================================================================
  INTERPOLACIÓN DE SNAPSHOTS
  ============================================================================
  Cada snapshot trae el número de tick (n). Con eso se reconstruye una línea de
  tiempo regular (n * 16.67 ms) alineada al reloj local, y se dibuja con un
  pequeño retraso (delayMs). Resultado: movimiento fluido aunque los paquetes
  lleguen con jitter (típico del Wi-Fi), sin extrapolar nunca.
  */
  const lerp = (a, b, f) => a + (b - a) * f;

  function mezclarJugador(a, b, f) {
    // Si cruzó el borde (wraparound) no se interpola: se salta directo
    const salto = Math.abs(b.x - a.x) > CONST.ARENA_W / 2 || Math.abs(b.y - a.y) > CONST.ARENA_H / 2;
    return {
      x: salto ? b.x : lerp(a.x, b.x, f),
      y: salto ? b.y : lerp(a.y, b.y, f),
      angulo: lerp(a.angulo, b.angulo, f),
      hp: b.hp,
      hpMax: b.hpMax,
      acelera: b.acelera,
      skinActual: b.skinActual,
      invulnerable: b.invulnerable,
    };
  }

  function mezclar(A, B, f) {
    const previos = new Map(A.proyectiles.map(p => [p.id, p]));
    return {
      n: lerp(A.n, B.n, f),
      p1: mezclarJugador(A.p1, B.p1, f),
      p2: mezclarJugador(A.p2, B.p2, f),
      proyectiles: B.proyectiles.map(p => {
        const q = previos.get(p.id);
        return q ? { ...p, x: lerp(q.x, p.x, f), y: lerp(q.y, p.y, f) } : p;
      }),
      item: B.item,
    };
  }

  class BufferSnapshots {
    constructor({ delayMs = 35, max = 30 } = {}) {
      this.delay = delayMs;
      this.max = max;
      this.items = [];
      this.offset = null;   // reloj local − reloj de simulación
    }

    empujar(snap, ahoraMs) {
      const last = this.items[this.items.length - 1];
      if (last && snap.n <= last.n) return;          // duplicado o desordenado

      const t = snap.n * DT_MS;
      const est = ahoraMs - t;
      // El paquete más rápido define el reloj; luego se corrige muy despacio
      if (this.offset === null || est < this.offset) this.offset = est;
      else this.offset += (est - this.offset) * 0.002;

      this.items.push({ t, n: snap.n, s: snap });
      if (this.items.length > this.max) this.items.shift();
    }

    muestrear(ahoraMs) {
      const it = this.items;
      if (!it.length) return null;
      const rt = ahoraMs - this.offset - this.delay;
      const ultimo = it[it.length - 1];
      if (rt >= ultimo.t) return ultimo.s;
      if (rt <= it[0].t) return it[0].s;

      let b = it.length - 1;
      while (b > 0 && it[b - 1].t > rt) b--;
      const A = it[b - 1], B = it[b];
      return mezclar(A.s, B.s, (rt - A.t) / (B.t - A.t));
    }
  }

  return { CONST, STATS_BASE, DT_MS, ArenaSim, BufferSnapshots };
}));