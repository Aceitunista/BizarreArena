/*
==============================================================================
ARENA 1v1 LAN — Servidor de lobby + relé
==============================================================================
Este servidor YA NO ejecuta el juego. Hace tres cosas:
  1. Sirve la página (carpeta /public) para que todos entren por la misma URL.
  2. Mantiene la lista de salas abiertas en la red.
  3. Reenvía mensajes entre el HOST (quien creó la sala, y que procesa toda la
     partida en su navegador) y el INVITADO (que solo manda inputs y dibuja).

Uso:   npm install   →   npm start
Luego los demás abren  http://<IP-de-esta-PC>:3000  (la IP se imprime al iniciar)
==============================================================================
*/
'use strict';

const express    = require('express');
const http       = require('http');
const os         = require('os');
const path       = require('path');
const { Server } = require('socket.io');

const app    = express();
const server = http.createServer(app);
// Mismo origen (la página la sirve este mismo servidor) → no hace falta CORS
const io = new Server(server, { pingInterval: 5000, pingTimeout: 10000 });

app.use(express.static(path.join(__dirname, 'public')));
app.get('/health', (_req, res) => res.send('Arena 1v1 LAN OK'));

// ── Validación de inputs que el invitado manda al host ────────────────────────
const TIPOS  = new Set(['keydown', 'keyup']);
const TECLAS = new Set(['izq', 'der', 'arriba', 'abajo', 'disparar']);

// ── Estado ────────────────────────────────────────────────────────────────────
// sala = { id, nombreHost, host: Socket, nombreInvitado, invitado: Socket|null }
const salas        = new Map();   // roomId   → sala
const salaPorSock  = new Map();   // socketId → roomId

function limpiarNombre(n) {
  const s = String(n == null ? '' : n).replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 16);
  return s || 'Jugador';
}

// La nave se elige en el lobby. El servidor solo valida que sea un índice razonable;
// la tabla de stats vive en el cliente del host (script.js → skins[i].stats).
const MAX_SKINS = 16;
function limpiarSkin(s) {
  return Number.isInteger(s) && s >= 0 && s < MAX_SKINS ? s : 0;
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
  return [...salas.values()]
    .filter(s => !s.invitado)
    .map(s => ({ id: s.id, nombre: s.nombreHost }));
}
function publicarSalas() { io.to('lobby').emit('salas', listaSalas()); }

function contexto(socket) {
  const sala = salas.get(salaPorSock.get(socket.id));
  if (!sala) return null;
  return { sala, esHost: sala.host.id === socket.id };
}

// ── Conexiones ────────────────────────────────────────────────────────────────
io.on('connection', socket => {
  console.log(`[+] ${socket.id}`);
  socket.join('lobby');
  socket.emit('salas', listaSalas());

  socket.on('listar_salas', () => socket.emit('salas', listaSalas()));

  // ── Crear sala (este jugador será el HOST) ──────────────────────────────────
  socket.on('crear_sala', data => {
    if (salaPorSock.has(socket.id)) return;
    const id   = nuevoCodigo();
    const sala = {
      id,
      nombreHost: limpiarNombre(data && data.nombre),
      skinHost: limpiarSkin(data && data.skin),
      host: socket,
      nombreInvitado: null,
      skinInvitado: 0,
      invitado: null,
    };
    salas.set(id, sala);
    salaPorSock.set(socket.id, id);
    socket.leave('lobby');
    socket.emit('sala_creada', { roomId: id });
    publicarSalas();
    console.log(`[SALA] ${id} creada por ${sala.nombreHost}`);
  });

  // ── El host cancela su sala mientras espera ────────────────────────────────
  socket.on('cerrar_sala', () => {
    const ctx = contexto(socket);
    if (!ctx || !ctx.esHost || ctx.sala.invitado) return;
    salas.delete(ctx.sala.id);
    salaPorSock.delete(socket.id);
    socket.join('lobby');
    publicarSalas();
    console.log(`[SALA] ${ctx.sala.id} cerrada por el host`);
  });

  // ── Unirse a una sala (este jugador será el INVITADO) ──────────────────────
  socket.on('unirse_sala', data => {
    if (salaPorSock.has(socket.id)) return;
    const sala = salas.get(data && data.roomId);
    if (!sala || sala.invitado) {
      socket.emit('error_sala', { mensaje: 'Esa sala ya no está disponible.' });
      publicarSalas();
      return;
    }
    sala.invitado       = socket;
    sala.nombreInvitado = limpiarNombre(data.nombre);
    sala.skinInvitado   = limpiarSkin(data.skin);
    salaPorSock.set(socket.id, sala.id);
    socket.leave('lobby');

    const nombres = { p1: sala.nombreHost, p2: sala.nombreInvitado };
    const skins   = { p1: sala.skinHost,   p2: sala.skinInvitado };
    sala.host.emit('partida_iniciada',   { roomId: sala.id, rol: 'p1', host: true,  nombres, skins });
    sala.invitado.emit('partida_iniciada', { roomId: sala.id, rol: 'p2', host: false, nombres, skins });
    publicarSalas();
    console.log(`[PARTIDA] ${sala.id}  ${nombres.p1} (host) vs ${nombres.p2}`);
  });

  // ── Relé INVITADO → HOST: inputs ───────────────────────────────────────────
  socket.on('input', data => {
    const ctx = contexto(socket);
    if (!ctx || ctx.esHost || !data) return;
    if (!TIPOS.has(data.tipo) || !TECLAS.has(data.tecla)) return;
    ctx.sala.host.emit('input', { tipo: data.tipo, tecla: data.tecla });
  });

  // ── Relé HOST → INVITADO: estado (volátil: si se atrasa, se descarta) ──────
  socket.on('sync_estado', estado => {
    const ctx = contexto(socket);
    if (!ctx || !ctx.esHost || !ctx.sala.invitado) return;
    ctx.sala.invitado.volatile.emit('sync_estado', estado);
  });

  // ── Relé HOST → INVITADO: eventos puntuales y fin de partida (fiables) ─────
  for (const evento of ['game_event', 'game_over']) {
    socket.on(evento, data => {
      const ctx = contexto(socket);
      if (!ctx || !ctx.esHost || !ctx.sala.invitado) return;
      ctx.sala.invitado.emit(evento, data);
    });
  }

  // ── Desconexión ────────────────────────────────────────────────────────────
  socket.on('disconnect', reason => {
    const ctx = contexto(socket);
    salaPorSock.delete(socket.id);
    if (ctx) {
      const { sala, esHost } = ctx;
      const otro = esHost ? sala.invitado : sala.host;
      if (otro) {
        salaPorSock.delete(otro.id);
        otro.join('lobby');
        otro.emit('oponente_desconectado');
      }
      salas.delete(sala.id);
      publicarSalas();
      console.log(`[SALA] ${sala.id} cerrada (${esHost ? 'host' : 'invitado'} se fue: ${reason})`);
    }
    console.log(`[-] ${socket.id} (${reason})`);
  });
});

// ── Arranque ──────────────────────────────────────────────────────────────────
const PORT = process.env.PORT || 3000;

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
  console.log('\n🚀  Arena 1v1 LAN en marcha\n');
  console.log(`    Esta PC:     http://localhost:${PORT}`);
  for (const ip of ipsLocales()) console.log(`    Otros (LAN): http://${ip}:${PORT}`);
  console.log('');
});