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
const { ArenaSim, DT_MS } = require('./public/arena-core.js');
const SKINS               = require('./public/skins.js');
const STATS               = SKINS.map(s => s.stats);

// ── Ajustes ───────────────────────────────────────────────────────────────────
const PORT              = process.env.PORT || 3000;
const MAX_SALAS         = 200;     // tope de salas simultáneas (protege la memoria/CPU)
const MAX_INPUTS_X_SEG  = 120;     // por jugador; un humano no llega ni a 20
const ENVIAR_CADA       = 1;       // ticks entre snapshots (1 = 60/s; 2 = 30/s usa la mitad de ancho de banda)
const INTERVALO_MS      = 8;       // cada cuánto se revisa si toca avanzar la simulación

const app    = express();
const server = http.createServer(app);
// Mismo origen (este servidor sirve la página) → no hace falta CORS.
// maxHttpBufferSize chico: el cliente solo manda mensajes diminutos.
const io = new Server(server, { pingInterval: 5000, pingTimeout: 10000, maxHttpBufferSize: 1e4 });

app.use(express.static(path.join(__dirname, 'public')));
app.get('/health', (_req, res) => res.send('Arena 1v1 OK'));

// ── Validación de inputs ──────────────────────────────────────────────────────
const TIPOS  = new Set(['keydown', 'keyup']);
// Teclas lógicas que acepta la simulación (ver ArenaSim.input en arena-core.js).
// Si agregás una acción nueva en el núcleo, agregala también acá o el servidor la descarta.
const TECLAS = new Set(['izq', 'der', 'arriba', 'abajo', 'disparar', 'especial', 'cambiar_especial']);
const teclasAvisadas = new Set();   // para avisar UNA vez por cada tecla rechazada (ayuda a depurar)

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

function iniciarPartida(sala) {
  sala.sim = new ArenaSim({
    skins: { p1: sala.skinP1, p2: sala.skinP2 },
    stats: STATS,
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

  // ── Inputs de los jugadores → simulación ────────────────────────────────────
  socket.on('input', data => {
    const ctx = contexto(socket);
    if (!ctx || !ctx.sala.sim || !data) return;
    if (!TIPOS.has(data.tipo) || !TECLAS.has(data.tecla)) {
      const k = String(data.tipo) + ':' + String(data.tecla).slice(0, 20);
      if (!teclasAvisadas.has(k) && teclasAvisadas.size < 50) {
        teclasAvisadas.add(k);
        console.warn(`[input descartado] ${k} (no está en TIPOS/TECLAS de server.js)`);
      }
      return;
    }
    if (!permitirInput(socket)) return;
    emitirEventos(ctx.sala, ctx.sala.sim.input(ctx.rol, data.tipo, data.tecla));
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