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
    ESPECIAL_BUFFER: 400,    // ms: si se aprieta el especial cuando a la barra le falta menos que esto, la pulsación se guarda y dispara al llenarse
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
    especial:   null,  // disparo cargado: { tipo, carga (ms para llenar la barra), ...parámetros } — ver skins.js
    especiales: null,  // lista de disparos cargados entre los que se puede cambiar (tecla Q); si no se pone, usa [especial]
  });
  // Completa los stats de una skin y normaliza los especiales: `especiales` siempre es un arreglo
  // (vacío si la nave no tiene) y `especial` apunta al primero (compatibilidad).
  const resolverStats = (lista, skin) => {
    const s = { ...STATS_BASE, ...((lista && lista[skin]) || {}) };
    s.especiales = s.especiales || (s.especial ? [s.especial] : []);
    s.especial   = s.especiales[0] || null;
    return Object.freeze(s);
  };

  // Diferencia angular más corta de a → b, en (-180, 180]
  const difAngulo = (a, b) => (((b - a + 540) % 360) + 360) % 360 - 180;

  const norm = (v, m) => ((v % m) + m) % m;

  /*
  Tramos visibles de un rayo que sale de (x, y) y, al salirse por un borde de la
  arena, reaparece por el borde opuesto (wraparound) hasta gastar su `largo`.
  Devuelve [{x1, y1, x2, y2}, ...] en coordenadas de la arena. Lo usa el cliente para dibujar.
  */
  function segmentosRayo(x, y, angulo, largo) {
    const { ARENA_W: W, ARENA_H: H } = CONST;
    const rad = angulo * Math.PI / 180;
    const ux = Math.sin(rad), uy = -Math.cos(rad);
    const segs = [];
    x = norm(x, W); y = norm(y, H);
    let resto = largo;
    for (let i = 0; i < 16 && resto > 0.5; i++) {            // tope por seguridad
      const tx = ux >  1e-9 ? (W - x) / ux : ux < -1e-9 ? -x / ux : Infinity;   // distancia al borde en X
      const ty = uy >  1e-9 ? (H - y) / uy : uy < -1e-9 ? -y / uy : Infinity;   // distancia al borde en Y
      const t  = Math.min(tx, ty, resto);
      segs.push({ x1: x, y1: y, x2: x + ux * t, y2: y + uy * t });
      resto -= t;
      x += ux * t; y += uy * t;
      if (t === tx) x = ux > 0 ? 0 : W;                       // reaparece del otro lado
      if (t === ty) y = uy > 0 ? 0 : H;
    }
    return segs;
  }

  // ¿El círculo (cx, cy, r) toca el rayo? Se "despliega" el rayo en línea recta y se
  // prueban las copias de la nave desplazadas un múltiplo del tamaño de la arena.
  function rayoToca(rayo, cx, cy, r) {
    const { ARENA_W: W, ARENA_H: H } = CONST;
    const rad = rayo.angulo * Math.PI / 180;
    const ux = Math.sin(rad), uy = -Math.cos(rad);
    const alcance = r + rayo.ancho / 2;
    const nx = Math.ceil(rayo.largo / W) + 1;
    const ny = Math.ceil(rayo.largo / H) + 1;
    for (let kx = -nx; kx <= nx; kx++) {
      for (let ky = -ny; ky <= ny; ky++) {
        const px = cx + kx * W - rayo.x;
        const py = cy + ky * H - rayo.y;
        const t  = Math.max(0, Math.min(rayo.largo, px * ux + py * uy));   // punto más cercano sobre el rayo
        if (Math.hypot(px - ux * t, py - uy * t) < alcance) return true;
      }
    }
    return false;
  }

  // ── Movimiento de UNA nave durante UN tick ────────────────────────────────
  // Lo usan el servidor (ArenaSim.tick) y el cliente (predicción): mismo código = mismo resultado.
  function factorLentitud(rol, j, zonas) {
    let lento = 1;
    for (const z of zonas) {
      if (z.ownerRol !== rol && Math.hypot(j.x - z.x, j.y - z.y) < z.radio) lento = Math.min(lento, z.lentitud);
    }
    return lento;
  }

  function pasoMovimiento(j, tick, lento) {
    const { ARENA_W, ARENA_H } = CONST;
    const k = j.teclas;
    // Anclada (tras ciertos especiales): ignora el movimiento, pero las teclas siguen registradas.
    const anclada = tick < j.ancladaHasta;
    const dx = anclada ? 0 : (k.der ? 1 : 0) - (k.izq ? 1 : 0);
    const dy = anclada ? 0 : (k.abajo ? 1 : 0) - (k.arriba ? 1 : 0);
    j.moviendo = dx !== 0 || dy !== 0;

    if (j.moviendo) {
      const n = Math.hypot(dx, dy);                       // 1 o √2
      j.vx = (dx / n) * j.stats.velocidad * lento;
      j.vy = (dy / n) * j.stats.velocidad * lento;
      // 0° = arriba, 90° = derecha, 180° = abajo, 270° = izquierda
      j.anguloObjetivo = ((Math.atan2(dx, -dy) * 180 / Math.PI) + 360) % 360;
    } else {
      j.vx = 0;
      j.vy = 0;
    }

    const d = difAngulo(j.angulo, j.anguloObjetivo);
    j.angulo += Math.abs(d) <= CONST.VEL_ROTACION ? d : Math.sign(d) * CONST.VEL_ROTACION;

    j.x += j.vx;
    j.y += j.vy;
    if (j.x < 0)       j.x = ARENA_W;
    if (j.x > ARENA_W) j.x = 0;
    if (j.y < 0)       j.y = ARENA_H;
    if (j.y > ARENA_H) j.y = 0;
  }

  // ── Frames de input ───────────────────────────────────────────────────────
  // El cliente manda UN frame por tick: { seq, mask, acc }.
  //   mask = teclas de movimiento que están apretadas (bits de BITS_TECLA)
  //   acc  = acciones puntuales de ese tick (bits de BITS_ACCION)
  // El servidor consume un frame por tick y responde en cada snapshot con `ack` = último seq aplicado.
  // Si agregás una acción nueva (como 'cambiar_especial'), agregala en BITS_ACCION.
  const BITS_TECLA  = Object.freeze({ izq: 1, der: 2, arriba: 4, abajo: 8 });
  const BITS_ACCION = Object.freeze({ disparar: 1, especial: 2, cambiar_especial: 4 });

  /** Aplica un frame de input a la simulación (lo llama el servidor justo antes de sim.tick()).
   *  En modo movimientoPorFrames además MUEVE la nave un paso, igual que la predicción del cliente. */
  function aplicarFrameSim(sim, rol, f) {
    const eventos = [];
    const j = sim.jugadores[rol];
    if (sim.movimientoPorFrames) j.frames = f.seq - 1;           // el especial anclado cuenta desde este frame
    for (const tecla in BITS_TECLA) {
      const on = !!(f.mask & BITS_TECLA[tecla]);
      if (on !== j.teclas[tecla]) eventos.push(...sim.input(rol, on ? 'keydown' : 'keyup', tecla));
    }
    for (const accion in BITS_ACCION) {
      if (f.acc & BITS_ACCION[accion]) eventos.push(...sim.input(rol, 'keydown', accion));
    }
    if (sim.movimientoPorFrames) {
      j.frames = f.seq;
      if (!sim.terminado) pasoMovimiento(j, f.seq, factorLentitud(rol, j, sim.zonas));
    }
    return eventos;
  }

  /** Saca de la cola del jugador los frames a aplicar este tick: normalmente 1; si la red lo atrasó y se
   *  juntaron varios, hasta `max` (se pone al día sin saltarse ninguno). Cola vacía → [] (la nave se queda quieta). */
  function tomarFrames(cola, max = 2) {
    return cola.splice(0, Math.min(cola.length, max));
  }

  /*
  ============================================================================
  PREDICCIÓN DEL CLIENTE (solo la nave propia)
  ============================================================================
  La nave propia se simula acá, al instante, con los mismos pasos que el servidor.
  Cada snapshot trae `ack` (último frame que el servidor ya aplicó): se vuelve al
  estado del servidor y se RE-APLICAN los frames pendientes. Si la predicción fue
  correcta, no se nota nada; si no (nube, especial rechazado...), se corrige suave.
  */
  class Prediccion {
    constructor(rol, stats) {
      this.rol = rol;
      this.seq = 0;
      this.pendientes = [];          // frames mandados que el servidor todavía no confirmó
      this.zonas = [];               // nubes del último snapshot (para el factor de lentitud)
      this.listo = false;            // true después del primer snapshot
      this.errX = 0; this.errY = 0;  // corrección visual que se apaga sola
      this.diag = { snaps: 0, correcciones: 0, maxCorr: 0, ackSaltos: 0 };   // para depurar (?debug en la URL)
      this._ackPrev = 0;
      this.snap = null;              // último snapshot reconciliado
      this.espera = null;            // especial guardado que se espera que dispare: { seq (frame en que empieza el anclaje), ancla }
      this.espBloqueo = 0;           // mientras el servidor no confirme este frame, no se vuelve a predecir otro especial
      this.px = 0; this.py = 0; this.pa = 0;   // posición del tick anterior (para interpolar el dibujo)
      this.j = {
        x: 0, y: 0, angulo: 0, anguloObjetivo: 0, vx: 0, vy: 0, moviendo: false,
        teclas: { izq: false, der: false, arriba: false, abajo: false },
        stats, ancladaHasta: 0,
      };
    }

    _aplicar(f) {
      const j = this.j, t = j.teclas;
      this.px = j.x; this.py = j.y; this.pa = j.angulo;
      t.izq = !!(f.mask & 1); t.der = !!(f.mask & 2); t.arriba = !!(f.mask & 4); t.abajo = !!(f.mask & 8);
      // `ancla` = ticks de inmovilidad que ESTE cliente predijo para este frame (ver script.js)
      if (f.ancla) j.ancladaHasta = f.seq - 1 + f.ancla;
      pasoMovimiento(j, f.seq, factorLentitud(this.rol, j, this.zonas));
    }

    /** Crea el siguiente frame, lo aplica ya a la nave local y lo devuelve (hay que mandarlo al servidor). */
    nuevoFrame(mask, acc, ancla) {
      if (ancla === undefined || ancla === null) ancla = this._predecirAncla(acc, this.seq + 1);
      const f = { seq: ++this.seq, mask, acc, ancla };
      this.pendientes.push(f);
      if (this.pendientes.length > 180) this.pendientes.shift();   // ~3 s sin respuesta: no crecer sin límite
      // El error visual se apaga más lento cuanto más chico es: lo grande se corrige rápido (que no se note
      // una nave desplazada), lo chico despacio (que no se note el ajuste).
      const d = Math.hypot(this.errX, this.errY);
      const k = d > 30 ? 0.80 : d > 8 ? 0.88 : 0.94;
      this.errX = d < 0.05 ? 0 : this.errX * k; this.errY = d < 0.05 ? 0 : this.errY * k;
      if (this.listo) this._aplicar(f);
      return f;
    }

    // Los especiales con `inmovil` dejan la nave quieta un rato. Para no moverse de más mientras llega la
    // confirmación, el cliente predice ese anclaje: al apretar con la barra llena (arranca ya) o con la
    // pulsación guardada (arranca en el frame en que el servidor calcula que se llena la barra).
    _predecirAncla(acc, seq) {
      if (acc & BITS_ACCION.cambiar_especial) this.espera = null;
      const snap = this.snap, s = snap && snap[this.rol];
      if (!s) return 0;
      const cfg = this.j.stats.especiales && this.j.stats.especiales[s.esp];
      if (!cfg || !cfg.inmovil) return 0;
      if (this.espera) {
        const e = this.espera;
        if (seq >= e.seq) this.espera = null;
        return seq === e.seq ? e.ancla : 0;
      }
      const ackSnap = snap.ack ? snap.ack[this.rol] : 0;
      if (!(acc & BITS_ACCION.especial) || ackSnap < this.espBloqueo) return 0;
      const faltan = s.faltan - (seq - 1 - ackSnap);       // ticks que le faltarán a la barra cuando el servidor procese este frame
      if (faltan <= 0) { this.espBloqueo = seq; return aTicks(cfg.inmovil); }
      if (faltan <= aTicks(CONST.ESPECIAL_BUFFER)) {
        const seqLleno = ackSnap + s.faltan;               // frame que el servidor está aplicando cuando la barra se llena
        this.espBloqueo = seqLleno;
        this.espera = { seq: seqLleno + 1, ancla: aTicks(cfg.inmovil) };
      }
      return 0;
    }

    /** Llamar con cada snapshot del servidor. */
    reconciliar(snap) {
      const s = snap[this.rol], ack = snap.ack ? snap.ack[this.rol] : 0;
      while (this.pendientes.length && this.pendientes[0].seq <= ack) this.pendientes.shift();

      const j = this.j;
      const ox = j.x, oy = j.y, habia = this.listo;
      j.x = s.x; j.y = s.y; j.angulo = s.angulo; j.anguloObjetivo = s.ao;
      j.ancladaHasta = ack + (s.ancla || 0);
      this.zonas = snap.zonas || [];
      this.snap = snap;
      this.listo = true;
      this.px = j.x; this.py = j.y; this.pa = j.angulo;
      for (const f of this.pendientes) this._aplicar(f);

      const dg = this.diag;
      dg.snaps++;
      if (ack - this._ackPrev !== 1) dg.ackSaltos++;     // el servidor no aplicó exactamente 1 frame desde el snapshot anterior (red irregular)
      this._ackPrev = ack;
      if (habia) {
        const ex = ox - j.x, ey = oy - j.y, d = Math.hypot(ex, ey);
        if (d > 1) { dg.correcciones++; dg.maxCorr = Math.max(dg.maxCorr, d); }
        if (d > 100) { this.errX = this.errY = 0; }              // salto grande (borde, teletransporte): sin suavizar
        else if (d >= 0.3) { this.errX += ex; this.errY += ey; } // la imagen no pega un salto: se corrige en unos ticks (menos de 0.3 px no se ve)
      }
    }

    /** Devuelve el diagnóstico acumulado y lo reinicia. */
    diagTomar() { const d = this.diag; this.diag = { snaps: 0, correcciones: 0, maxCorr: 0, ackSaltos: 0 }; return d; }

    get anclada() { return this.seq + 1 < this.j.ancladaHasta; }

    /** Posición para dibujar; alfa (0…1) = fracción del tick actual transcurrida. */
    estadoDibujo(alfa) {
      const j = this.j;
      const salto = Math.abs(j.x - this.px) > CONST.ARENA_W / 2 || Math.abs(j.y - this.py) > CONST.ARENA_H / 2;
      const a = salto ? 1 : alfa;
      return {
        x: this.px + (j.x - this.px) * a + this.errX,
        y: this.py + (j.y - this.py) * a + this.errY,
        angulo: this.pa + (j.angulo - this.pa) * a,
        acelera: j.moviendo,
        anclada: this.anclada,
      };
    }
  }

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
      carga: 0,                                                    // ticks acumulados del disparo cargado
      espIdx: 0,                                                   // cuál de stats.especiales está seleccionado
      cargaMax: stats.especial ? aTicks(stats.especial.carga) : 0, // 0 = esta nave no tiene especial
      ancladaHasta: 0,                                             // tick hasta el que no puede moverse (algunos especiales)
      frames: 0,                                                   // frames de input aplicados (solo en modo movimientoPorFrames)
      proxVeneno: 0,                                               // tick desde el que puede volver a recibir veneno de una nube
      especialGuardado: false,                                     // pulsación del especial guardada: dispara apenas se llene la barra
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
      // Con movimientoPorFrames el servidor mueve cada nave EXACTAMENTE una vez por frame de input recibido
      // (ni repite ni se salta ninguno): la posición pasa a ser función pura de los frames, y la predicción
      // del cliente la reproduce sin correcciones aunque la red tenga jitter. Los tests viejos usan el modo clásico.
      this.movimientoPorFrames = !!opts.movimientoPorFrames;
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
      this.rayos = [];          // láseres del disparo cargado (duran unos ticks, quietos en su lugar)
      this.zonas = [];          // nubes tóxicas
      this.proximoId = 0;
      this.proximoItemId = 0;
      this.proximoRafaga = 0;
      this.proximoRayoId = 0;
      this.proximoZonaId = 0;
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

    /** Quita vida. `invul` = true da el parpadeo de invulnerabilidad (el veneno no lo da). */
    _danar(rol, cantidad, eventos, invul = true) {
      const j = this.jugadores[rol];
      j.hp = Math.max(0, j.hp - cantidad);
      if (invul) {
        j.invulnerable = true;
        j.invulnerableHasta = this.ticks + aTicks(CONST.INVULNERABILIDAD);
      }
      eventos.push({ tipo: 'evento_danio', playerId: rol });
    }

    // ── DISPARO CARGADO ─────────────────────────────────────────────────────
    // Cada tipo se define en skins.js (stats.especial.tipo). Para agregar uno nuevo:
    // un método _loQueSea() acá y una línea en este switch.
    _lanzarEspecial(rol, j) {
      const cfg = j.stats.especiales[j.espIdx];
      let ok = false;
      switch (cfg.tipo) {
        case 'escopeta':        this._escopeta(rol, j, cfg);       ok = true; break;
        case 'laser':           this._laser(rol, j, cfg);          ok = true; break;
        case 'proyectil_laser': this._proyectilLaser(rol, j, cfg); ok = true; break;
        case 'nube':            this._nube(rol, j, cfg);           ok = true; break;
      }
      // `inmovil` (ms): mientras dura, la nave no puede moverse (disparar y moverse a la vez no se puede)
      if (ok && cfg.inmovil) j.ancladaHasta = this._t(j) + aTicks(cfg.inmovil);
      return ok;
    }

    // Cambia al siguiente disparo cargado de la nave. La barra conserva su PORCENTAJE
    // (así no se puede cambiar al más barato para disparar antes).
    _cambiarEspecial(rol, j) {
      const n = j.stats.especiales.length;
      if (n < 2) return false;
      const frac = j.cargaMax ? j.carga / j.cargaMax : 0;
      j.espIdx   = (j.espIdx + 1) % n;
      j.cargaMax = aTicks(j.stats.especiales[j.espIdx].carga);
      j.carga    = Math.min(j.cargaMax, Math.round(frac * j.cargaMax));
      return true;
    }

    // Abanico de perdigones de corto alcance. Toda la ráfaga pega UNA sola vez (el primer
    // perdigón que toca borra el resto), así que el daño es el de `cfg.danio` pase lo que pase.
    _escopeta(rol, j, cfg) {
      const n        = cfg.perdigones ?? 7;
      const apertura = cfg.apertura ?? 36;                       // grados de lado a lado
      const vida     = Math.round((cfg.alcance ?? 420) / j.stats.velDisparo);   // ticks de vuelo
      const rafaga   = this.proximoRafaga++;
      for (let i = 0; i < n; i++) {
        const frac = n === 1 ? 0 : i / (n - 1) - 0.5;            // -0.5 … +0.5
        const ang  = j.anguloObjetivo + frac * apertura + (this.random() - 0.5) * 4;
        const rad  = ang * Math.PI / 180;
        const vel  = j.stats.velDisparo * (0.9 + this.random() * 0.2);
        this.proyectiles.push({
          id: this.proximoId++,
          ownerRol: rol,
          x: j.x + Math.sin(rad) * CONST.RADIO,
          y: j.y - Math.cos(rad) * CONST.RADIO,
          dx:  Math.sin(rad) * vel,
          dy: -Math.cos(rad) * vel,
          danio: cfg.danio ?? j.stats.danio * 2,
          angulo: ang,
          skinActual: j.skinActual,
          rafaga,
          escala: 0.5,                                           // perdigón: sprite a la mitad
          esp: j.espIdx,
          expira: this.ticks + vida,
        });
      }
    }

    // Rayo largo que, al salirse de la arena, reaparece por el lado opuesto.
    // Queda quieto donde se disparó unos ticks y daña una vez a quien toque.
    _laser(rol, j, cfg) {
      const rad = j.anguloObjetivo * Math.PI / 180;
      const dur = aTicks(cfg.duracion ?? 350);
      this.rayos.push({
        id: this.proximoRayoId++,
        ownerRol: rol,
        x: norm(j.x + Math.sin(rad) * CONST.RADIO, CONST.ARENA_W),
        y: norm(j.y - Math.cos(rad) * CONST.RADIO, CONST.ARENA_H),
        angulo: j.anguloObjetivo,
        largo: cfg.largo ?? 1700,
        ancho: cfg.ancho ?? 28,
        danio: cfg.danio ?? j.stats.danio * 2,
        skinActual: j.skinActual,
        esp: j.espIdx,
        expira: this.ticks + dur,
        duracion: dur,
        golpeo: false,
      });
    }

    // Proyectil con las propiedades del láser (gran daño, se sale de la arena y reaparece por el
    // lado opuesto) pero MUCHO más duradero: sigue volando varios segundos. Pega una vez y desaparece.
    _proyectilLaser(rol, j, cfg) {
      const rad = j.anguloObjetivo * Math.PI / 180;
      const vel = cfg.velocidad ?? 10;
      this.proyectiles.push({
        id: this.proximoId++,
        ownerRol: rol,
        x: norm(j.x + Math.sin(rad) * CONST.RADIO, CONST.ARENA_W),
        y: norm(j.y - Math.cos(rad) * CONST.RADIO, CONST.ARENA_H),
        dx:  Math.sin(rad) * vel,
        dy: -Math.cos(rad) * vel,
        danio: cfg.danio ?? j.stats.danio * 2,
        angulo: j.anguloObjetivo,
        skinActual: j.skinActual,
        esp: j.espIdx,
        escala: cfg.escala ?? 1.6,                             // sprite más grande que un disparo normal
        envuelve: true,                                        // wraparound como el láser
        radioHit: cfg.radioImpacto ?? 70,                      // más generoso que el disparo normal (54)
        expira: this.ticks + aTicks(cfg.duracion ?? 5000),
      });
    }

    // Nube en el lugar donde está la nave: ralentiza y envenena al RIVAL que entre.
    _nube(rol, j, cfg) {
      const dur = aTicks(cfg.duracion ?? 6000);
      // Varias nubes a la vez: cfg.maxNubes (por defecto 1). Al pasarse del tope desaparece la más vieja.
      const max = Math.max(1, cfg.maxNubes ?? 1);
      const propias = this.zonas.filter(z => z.ownerRol === rol);          // en orden de creación
      const sobran = propias.length - (max - 1);
      if (sobran > 0) {
        const fuera = new Set(propias.slice(0, sobran));
        this.zonas = this.zonas.filter(z => !fuera.has(z));
      }
      this.zonas.push({
        id: this.proximoZonaId++,
        ownerRol: rol,
        x: j.x, y: j.y,
        radio: cfg.radio ?? 110,
        danio: cfg.danio ?? 1,
        intervalo: aTicks(cfg.intervalo ?? 800),                 // ticks entre cada "mordida" de veneno
        lentitud: cfg.lentitud ?? 0.55,                          // multiplicador de velocidad dentro
        skinActual: j.skinActual,
        esp: j.espIdx,
        expira: this.ticks + dur,
        duracion: dur,
      });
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

        // Disparo cargado: solo si la barra está llena (se llena sola con el tiempo)
        if (tecla === 'especial' && j.cargaMax > 0) {
          if (j.carga >= j.cargaMax) {
            const tipo = j.stats.especiales[j.espIdx].tipo;
            if (this._lanzarEspecial(rol, j)) {
              j.carga = 0;
              eventos.push({ tipo: 'evento_especial', playerId: rol, especial: tipo });
            }
          } else if (j.cargaMax - j.carga <= aTicks(CONST.ESPECIAL_BUFFER)) {
            // Casi lista: se guarda la pulsación y dispara sola apenas se llene (ver tick). Si falta más, se ignora.
            j.especialGuardado = true;
          }
        }

        // Cambiar de disparo cargado (solo naves con más de uno)
        if (tecla === 'cambiar_especial' && this._cambiarEspecial(rol, j)) {
          j.especialGuardado = false;                 // cambió de habilidad: la pulsación guardada era de la otra
          eventos.push({ tipo: 'evento_cambio_especial', playerId: rol, esp: j.espIdx });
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

    /** Reloj de una nave: ticks del servidor (modo clásico) o frames aplicados (movimientoPorFrames). */
    _t(j) { return this.movimientoPorFrames ? j.frames : this.ticks; }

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
      this.rayos = this.rayos.filter(r => this.ticks < r.expira);
      this.zonas = this.zonas.filter(z => this.ticks < z.expira);

      // 1. FÍSICA ───────────────────────────────────────────────────────────
      for (const rol of ['p1', 'p2']) {
        const j = this.jugadores[rol];

        // Barra del disparo cargado
        if (j.cargaMax && j.carga < j.cargaMax) j.carga++;
        if (j.especialGuardado && j.carga >= j.cargaMax) {            // el especial que se había guardado: sale ahora
          j.especialGuardado = false;
          const tipo = j.stats.especiales[j.espIdx].tipo;
          if (this._lanzarEspecial(rol, j)) {
            j.carga = 0;
            eventos.push({ tipo: 'evento_especial', playerId: rol, especial: tipo });
          }
        }

        // Movimiento (nubes enemigas, anclaje, giro, wraparound): mismo código que usa la predicción del cliente
        if (!this.movimientoPorFrames) pasoMovimiento(j, this.ticks, factorLentitud(rol, j, this.zonas));   // (en modo frames lo hace aplicarFrameSim)

        if (j.invulnerable && this.ticks >= j.invulnerableHasta) j.invulnerable = false;
      }

      // 2. PROYECTILES: mover y descartar los que salen de la arena ─────────
      this.proyectiles = this.proyectiles.filter(p => {
        p.x += p.dx;
        p.y += p.dy;
        if (p.expira !== undefined && this.ticks >= p.expira) return false;   // perdigones / proyectil láser: duración limitada
        if (p.envuelve) { p.x = norm(p.x, ARENA_W); p.y = norm(p.y, ARENA_H); return true; }   // reaparece del otro lado
        return p.x >= 0 && p.x <= ARENA_W && p.y >= 0 && p.y <= ARENA_H;
      });

      // 3. COLISIONES proyectil → nave rival ────────────────────────────────
      for (const rolAtacante of ['p1', 'p2']) {
        const rolDefensor = rolAtacante === 'p1' ? 'p2' : 'p1';
        const def = this.jugadores[rolDefensor];
        if (def.invulnerable) continue;

        const rafagasGolpeadas = new Set();      // una ráfaga de escopeta pega una sola vez
        this.proyectiles = this.proyectiles.filter(p => {
          if (p.ownerRol !== rolAtacante) return true;
          // Si ya fue golpeado en este mismo tick, no se vuelve a dañar
          if (def.invulnerable) return true;
          const d = Math.hypot(p.x - def.x, p.y - def.y);
          if (d < (p.radioHit ?? RADIO * 1.8)) {
            this._danar(rolDefensor, p.danio, eventos);
            if (p.rafaga !== undefined) rafagasGolpeadas.add(p.rafaga);
            return false;
          }
          return true;
        });
        if (rafagasGolpeadas.size) this.proyectiles = this.proyectiles.filter(p => !rafagasGolpeadas.has(p.rafaga));
      }

      // 3b. RAYOS (láser) y NUBES (veneno) ─────────────────────────────────
      for (const r of this.rayos) {
        const rolDef = r.ownerRol === 'p1' ? 'p2' : 'p1';
        const def = this.jugadores[rolDef];
        if (r.golpeo || def.invulnerable || def.hp <= 0) continue;
        if (rayoToca(r, def.x, def.y, RADIO)) {
          r.golpeo = true;
          this._danar(rolDef, r.danio, eventos);
        }
      }
      // Veneno: una "mordida" cada `intervalo` ticks mientras el rival esté dentro de ALGUNA nube enemiga.
      // El cooldown es del jugador, no de cada nube: si varias se superponen no se acumula el daño.
      for (const rolDef of ['p1', 'p2']) {
        const def = this.jugadores[rolDef];
        if (def.hp <= 0 || this.ticks < def.proxVeneno) continue;
        const z = this.zonas.find(q => q.ownerRol !== rolDef && Math.hypot(def.x - q.x, def.y - q.y) < q.radio);
        if (z) {
          this._danar(rolDef, z.danio, eventos, false);          // el veneno no da invulnerabilidad
          def.proxVeneno = this.ticks + z.intervalo;
        }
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
      const rp = v => Math.round(v * 1000) / 1000;      // posición: 3 decimales (con 1 decimal el redondeo puede cambiar el tick en que se da la vuelta por el borde)
      const sj = j => ({
        x: rp(j.x), y: rp(j.y), angulo: r(j.angulo),
        hp: j.hp,
        hpMax: j.hpMax,
        acelera: j.moviendo,
        skinActual: j.skinActual,
        invulnerable: j.invulnerable,
        carga: j.cargaMax ? Math.floor(100 * j.carga / j.cargaMax) / 100 : 0,   // 0…1 (1 = lista)
        esp: j.espIdx,                                                          // disparo cargado seleccionado
        anclada: this._t(j) < j.ancladaHasta,
        ao: r(j.anguloObjetivo),                                                // hacia dónde mira (lo usa la predicción)
        faltan: j.cargaMax ? Math.max(0, j.cargaMax - j.carga) : 0,               // ticks que le faltan a la barra (la predicción lo usa)
        ancla: Math.max(0, j.ancladaHasta - this._t(j)),                        // ticks de inmovilidad que le quedan
      });
      return {
        n: this.ticks,
        p1: sj(this.jugadores.p1),
        p2: sj(this.jugadores.p2),
        proyectiles: this.proyectiles.map(p => ({
          id: p.id, x: r(p.x), y: r(p.y), angulo: p.angulo,
          ownerRol: p.ownerRol, skinActual: p.skinActual, escala: p.escala || 1, esp: p.esp,
        })),
        rayos: this.rayos.map(q => ({
          id: q.id, x: r(q.x), y: r(q.y), angulo: q.angulo, largo: q.largo, ancho: q.ancho,
          ownerRol: q.ownerRol, skinActual: q.skinActual, esp: q.esp,
          vida: Math.round(100 * (q.expira - this.ticks) / q.duracion) / 100,   // 1 → 0
        })),
        zonas: this.zonas.map(z => ({
          id: z.id, x: r(z.x), y: r(z.y), radio: z.radio,
          ownerRol: z.ownerRol, skinActual: z.skinActual, esp: z.esp, lentitud: z.lentitud,
          vida: Math.round(100 * (z.expira - this.ticks) / z.duracion) / 100,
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
      carga: b.carga,
      esp: b.esp,
      anclada: b.anclada,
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
        if (!q) return p;
        // Los proyectiles que dan la vuelta por los bordes no se interpolan al cruzar (saltarían por toda la pantalla)
        const salto = Math.abs(p.x - q.x) > CONST.ARENA_W / 2 || Math.abs(p.y - q.y) > CONST.ARENA_H / 2;
        return salto ? p : { ...p, x: lerp(q.x, p.x, f), y: lerp(q.y, p.y, f) };
      }),
      item: B.item,
      rayos: B.rayos,
      zonas: B.zonas,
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

  return {
    CONST, STATS_BASE, DT_MS, aTicks, ArenaSim, BufferSnapshots, segmentosRayo, resolverStats,
    pasoMovimiento, factorLentitud, BITS_TECLA, BITS_ACCION, aplicarFrameSim, tomarFrames, Prediccion,
  };
}));