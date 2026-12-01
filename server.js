/*
==============================================================================
ARENA 1v1 — Servidor autoritativo
==============================================================================
El servidor EJECUTA la partida:
  · Por cada sala crea una simulación (ArenaSim, de public/arena-core.js) y la
    avanza a 60 ticks por segundo.
  · Los jugadores solo mandan inputs (teclas); el servidor los aplica, y manda
    a los dos el estado resultante (snapshots) y los eventos (disparo, daño...).
  · Nadie puede hacer trampa desde su navegador y los dos jugadores tienen la
    misma latencia (un viaje de ida y vuelta al servidor).

También sirve la página (carpeta /public) y mantiene la lista de salas.

Uso:   npm install   →   npm start
==============================================================================
*/
'use strict';

const express    = require('express');
const http       = require('http');
const os         = require('os');
const path       = require('path');
const { Server } = require('socket.io');

// Núcleo compartido con el navegador (mismos archivos que carga la página)
const { ArenaSim, DT_MS, aplicarFrameSim, tomarFrames } = require('./public/arena-core.js');
const SKINS               = require('./public/skins.js');
const STATS               = SKINS.map(s => s.stats);

// ── Ajustes ───────────────────────────────────────────────────────────────────
const PORT              = process.env.PORT || 3000;
const MAX_SALAS         = 200;     // tope de salas simultáneas (protege la memoria/CPU)
const MAX_INPUTS_X_SEG  = 180;     // por jugador: el cliente manda 1 frame por tick (60/s); el resto es margen para ráfagas
const COLA_TOPE         = 60;      // tope de frames pendientes por jugador (1 s); si se pasa, algo anda muy mal (se descartan los más viejos)
const ENVIAR_CADA       = 1;       // ticks entre snapshots (1 = 60/s; 2 = 30/s usa la mitad de ancho de banda)
const INTERVALO_MS      = 8;       // cada cuánto se revisa si toca avanzar la simulación

const app    = express();
const server = http.createServer(app);
// Mismo origen (este servidor sirve la página) → no hace falta CORS.
// maxHttpBufferSize chico: el cliente solo manda mensajes diminutos.
const io = new Server(server, { pingInterval: 5000, pingTimeout: 10000, maxHttpBufferSize: 1e4 });

app.use(express.static(path.join(__dirname, 'public')));
app.get('/health', (_req, res) => res.send('Arena 1v1 OK'));

// ── Estado ────────────────────────────────────────────────────────────────────
// sala = { id, p1: Socket, nombreP1, skinP1, p2: Socket|null, nombreP2, skinP2, sim, timer }
const salas       = new Map();       // roomId   → sala
const salaPorSock = new Map();       // socketId → roomId
const limites     = new WeakMap();   // socket   → { ventana, n }  (anti-spam de inputs)

function limpiarNombre(n) {
  const s = String(n == null ? '' : n).replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 16);
  return s || 'Jugador';
}

// La nave se elige en el lobby; el índice debe existir en skins.js
function limpiarSkin(s) {
  return Number.isInteger(s) && s >= 0 && s < SKINS.length ? s : 0;
}

function nuevoCodigo() {
  const ALFABETO = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';   // sin 0/O/1/I
  let codigo;
  do {
    codigo = Array.from({ length: 4 }, () => ALFABETO[Math.floor(Math.random() * ALFABETO.length)]).join('');
  } while (salas.has(codigo));
  return codigo;
}

// Solo salas esperando rival
function listaSalas() {
  return [...salas.values()].filter(s => !s.p2).map(s => ({ id: s.id, nombre: s.nombreP1 }));
}
function publicarSalas() { io.to('lobby').emit('salas', listaSalas()); }

function contexto(socket) {
  const sala = salas.get(salaPorSock.get(socket.id));
  if (!sala) return null;
  return { sala, rol: sala.p1.id === socket.id ? 'p1' : 'p2' };
}

function permitirInput(socket) {
  const ahora = Date.now();
  let l = limites.get(socket);
  if (!l || ahora - l.ventana >= 1000) { l = { ventana: ahora, n: 0 }; limites.set(socket, l); }
  return ++l.n <= MAX_INPUTS_X_SEG;
}

// ── Partida ───────────────────────────────────────────────────────────────────
function emitirAmbos(sala, evento, data) {
  sala.p1.emit(evento, data);
  if (sala.p2) sala.p2.emit(evento, data);
}

function emitirEventos(sala, eventos) {
  for (const ev of eventos) emitirAmbos(sala, 'game_event', ev);
}

function detenerPartida(sala) {
  if (sala.timer) { clearInterval(sala.timer); sala.timer = null; }
}

// Cada frame de input se aplica EXACTAMENTE una vez, en orden: normalmente 1 por tick; si la red del
// jugador se atrasó y se juntaron varios, hasta 2 por tick para ponerse al día; si no llegó ninguno, la
// nave se queda quieta ese tick. Así la posición en el servidor es función de los frames y la predicción
// del cliente la reproduce sin correcciones, aunque haya jitter.
function framesDelTick(sala, rol) {
  const frames = tomarFrames(sala.colas[rol]);
  if (frames.length) sala.ack[rol] = frames[frames.length - 1].seq;
  return frames;
}

function iniciarPartida(sala) {
  sala.colas = { p1: [], p2: [] };    // frames de input pendientes de cada jugador
  sala.ack   = { p1: 0,  p2: 0 };     // último frame aplicado de cada jugador (viaja en cada snapshot)
  sala.sim = new ArenaSim({
    skins: { p1: sala.skinP1, p2: sala.skinP2 },
    stats: STATS,
    movimientoPorFrames: true,        // cada nave se mueve exactamente 1 paso por frame de input (ver framesDelTick)
  });

  let ultimo = performance.now();
  let acum = 0;
  let ticksSinEnviar = 0;

  sala.timer = setInterval(() => {
    const ahora = performance.now();
    acum += Math.min(ahora - ultimo, 100);      // tope: tras una pausa larga no "recupera" de golpe
    ultimo = ahora;

    const sim = sala.sim;
    const eventos = [];
    let ticks = 0;
    while (acum >= DT_MS && !sim.terminado) {
      for (const rol of ['p1', 'p2']) {
        for (const f of framesDelTick(sala, rol)) eventos.push(...aplicarFrameSim(sim, rol, f));
      }
      eventos.push(...sim.tick());
      acum -= DT_MS;
      ticks++;
    }
    if (!ticks) return;

    emitirEventos(sala, eventos);

    ticksSinEnviar += ticks;
    if (ticksSinEnviar >= ENVIAR_CADA || sim.terminado) {
      ticksSinEnviar = 0;
      const snap = sim.snapshot();
      snap.ack = { p1: sala.ack.p1, p2: sala.ack.p2 };   // para que cada cliente reconcilie su predicción
      // Volátil: si la red del jugador se atrasa, se descarta en vez de acumularse
      sala.p1.volatile.emit('sync_estado', snap);
      sala.p2.volatile.emit('sync_estado', snap);
    }

    if (sim.terminado) {
      emitirAmbos(sala, 'game_over', { ganador: sim.ganador });
      detenerPartida(sala);
      console.log(`[FIN] ${sala.id}  ganador: ${sim.ganador || 'empate'}`);
    }
  }, INTERVALO_MS);
}

function cerrarSala(sala) {
  detenerPartida(sala);
  salas.delete(sala.id);
  salaPorSock.delete(sala.p1.id);
  if (sala.p2) salaPorSock.delete(sala.p2.id);
}

// ── Conexiones ────────────────────────────────────────────────────────────────
io.on('connection', socket => {
  console.log(`[+] ${socket.id}`);
  socket.join('lobby');
  socket.emit('salas', listaSalas());

  socket.on('listar_salas', () => socket.emit('salas', listaSalas()));

  // ── Crear sala (este jugador será P1) ───────────────────────────────────────
  socket.on('crear_sala', data => {
    if (salaPorSock.has(socket.id)) return;
    if (salas.size >= MAX_SALAS) {
      socket.emit('error_sala', { mensaje: 'El servidor está lleno. Probá en un rato.' });
      return;
    }
    const id   = nuevoCodigo();
    const sala = {
      id,
      p1: socket, nombreP1: limpiarNombre(data && data.nombre), skinP1: limpiarSkin(data && data.skin),
      p2: null,   nombreP2: null,                               skinP2: 0,
      sim: null, timer: null,
    };
    salas.set(id, sala);
    salaPorSock.set(socket.id, id);
    socket.leave('lobby');
    socket.emit('sala_creada', { roomId: id });
    publicarSalas();
    console.log(`[SALA] ${id} creada por ${sala.nombreP1}`);
  });

  // ── El creador cancela su sala mientras espera ──────────────────────────────
  socket.on('cerrar_sala', () => {
    const ctx = contexto(socket);
    if (!ctx || ctx.rol !== 'p1' || ctx.sala.p2) return;
    cerrarSala(ctx.sala);
    socket.join('lobby');
    publicarSalas();
    console.log(`[SALA] ${ctx.sala.id} cerrada por su creador`);
  });

  // ── Unirse a una sala (este jugador será P2) → arranca la partida ───────────
  socket.on('unirse_sala', data => {
    if (salaPorSock.has(socket.id)) return;
    const sala = salas.get(data && data.roomId);
    if (!sala || sala.p2) {
      socket.emit('error_sala', { mensaje: 'Esa sala ya no está disponible.' });
      publicarSalas();
      return;
    }
    sala.p2       = socket;
    sala.nombreP2 = limpiarNombre(data.nombre);
    sala.skinP2   = limpiarSkin(data.skin);
    salaPorSock.set(socket.id, sala.id);
    socket.leave('lobby');

    const nombres = { p1: sala.nombreP1, p2: sala.nombreP2 };
    const skins   = { p1: sala.skinP1,   p2: sala.skinP2 };
    sala.p1.emit('partida_iniciada', { roomId: sala.id, rol: 'p1', nombres, skins });
    sala.p2.emit('partida_iniciada', { roomId: sala.id, rol: 'p2', nombres, skins });
    publicarSalas();
    iniciarPartida(sala);
    console.log(`[PARTIDA] ${sala.id}  ${nombres.p1} vs ${nombres.p2}`);
  });

  // ── Frames de input: el cliente manda uno por tick → cola del jugador ──────
  //    seq = número de frame · mask = teclas de movimiento · acc = acciones de ese tick
  socket.on('f', (seq, mask, acc) => {
    const ctx = contexto(socket);
    if (!ctx || !ctx.sala.sim) return;
    if (!Number.isInteger(seq) || !Number.isInteger(mask) || !Number.isInteger(acc)) return;
    if (!permitirInput(socket)) return;
    const { sala, rol } = ctx;
    const cola   = sala.colas[rol];
    const ultimo = cola.length ? cola[cola.length - 1].seq : sala.ack[rol];
    if (seq <= ultimo) return;                                  // duplicado o desordenado
    cola.push({ seq, mask: mask & 15, acc: acc & 7 });
    if (cola.length > COLA_TOPE) {                              // tope absoluto: se descartan los más viejos sin perder sus acciones
      const sobra = cola.splice(0, cola.length - COLA_TOPE);
      for (const g of sobra) cola[0].acc |= g.acc;
    }
  });

  // ── Desconexión ────────────────────────────────────────────────────────────
  socket.on('disconnect', reason => {
    const ctx = contexto(socket);
    if (ctx) {
      const { sala, rol } = ctx;
      const otro = rol === 'p1' ? sala.p2 : sala.p1;
      cerrarSala(sala);
      if (otro) {
        otro.join('lobby');
        otro.emit('oponente_desconectado');
      }
      publicarSalas();
      console.log(`[SALA] ${sala.id} cerrada (${rol} se fue: ${reason})`);
    }
    console.log(`[-] ${socket.id} (${reason})`);
  });
});

// ── Arranque ──────────────────────────────────────────────────────────────────
function ipsLocales() {
  const ips = [];
  for (const lista of Object.values(os.networkInterfaces())) {
    for (const i of lista || []) {
      if (i.family === 'IPv4' && !i.internal) ips.push(i.address);
    }
  }
  return ips;
}

server.listen(PORT, '0.0.0.0', () => {
  console.log('\n🚀  Arena 1v1 en marcha\n');
  console.log(`    Esta PC:     http://localhost:${PORT}`);
  for (const ip of ipsLocales()) console.log(`    Otros (LAN): http://${ip}:${PORT}`);
  console.log('');
});

// Render (y otros hosts) mandan SIGTERM al redesplegar: cerrar limpio
process.on('SIGTERM', () => {
  console.log('SIGTERM: cerrando...');
  io.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 3000).unref();
});