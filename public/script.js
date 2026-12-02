'use strict';
/*
==============================================================================
ARENA 1v1 — Cliente
==============================================================================
  · El SERVIDOR ejecuta la simulación completa (ArenaSim) a 60 ticks y manda el
    estado a los dos jugadores. Los dos clientes son iguales: mandan sus inputs
    y dibujan lo que reciben (interpolando snapshots).
  · Las naves empujan un fluido WebGL local (FluidFX) al moverse.
==============================================================================
*/

const esMobil = window.matchMedia('(hover: none) and (pointer: coarse)').matches;
const $ = id => document.getElementById(id);

/*
==============================================================================
AUDIO — pool de instancias pre-cargadas para evitar lag de instanciación
==============================================================================
*/
function crearPool(src, size, vol = 1) {
  const pool = Array.from({ length: size }, () => {
    const a = new Audio(src);
    a.volume = vol;
    a.preload = 'auto';
    return a;
  });
  let idx = 0;
  return () => {
    const a = pool[idx % size];
    idx++;
    a.currentTime = 0;
    a.play().catch(() => {});
  };
}

// En móvil la propulsión se silencia: suena cada ~80ms por nave → muy costoso
const reproducirPropulsion = esMobil ? () => {} : crearPool('explosion.wav', 3, 0.1);
const reproducirSonido     = crearPool('explosion.wav', 4, 0.6);
const reproducirDisparo    = crearPool('missile_launcher.wav', 3, 1.0);
const reproducirRecolect   = crearPool('coin_recolect_s.wav', 2, 1.0);
const reproducirEspecial   = crearPool('missile_launcher.wav', 2, 1.0);   // cámbialo por un sonido propio del disparo cargado
function reproducirMusica() { new Audio('musica.wav').play().catch(() => {}); }

/*
==============================================================================
CONSTANTES (vienen del núcleo compartido: arena-core.js)
==============================================================================
*/
const { CONST, STATS_BASE, DT_MS, aTicks, BufferSnapshots, Prediccion, BITS_TECLA, BITS_ACCION, resolverStats } = ArenaCore;
const { ARENA_W, ARENA_H, RADIO, ITEM_RADIO } = CONST;

/*
==============================================================================
SKINS — viven en skins.js (compartido con el servidor, que usa los stats)
==============================================================================
*/
const skins = ArenaSkins;

// Stats ya resueltos de cada skin (con `especiales` siempre como arreglo) y acceso a cada disparo cargado
const STATS_SKINS = skins.map((_, i) => resolverStats(skins.map(s => s.stats), i));
const espsDe  = i => STATS_SKINS[i].especiales;
const espCfg  = (skin, esp) => espsDe(skin)[esp || 0] || null;

/*
==============================================================================
SPRITES OPCIONALES — si la imagen existe se usa; si no, se dibuja el efecto de CSS/emoji de siempre
==============================================================================
  Corazones:  corazon.png (lleno) y corazon_vacio.png (opcional; sin él se oscurece el lleno)
  Habilidades (sprite / icono de cada disparo cargado): se declaran en skins.js
*/
const SPRITES_UI = { corazon: 'health.png', corazonVacio: 'corazon_vacio.png' };
const spriteOK = new Map();       // src → ¿cargó bien?
let spritesVersion = 0;           // sube cada vez que un sprite termina de cargar (para redibujar el HUD)
function precargarSprite(src) {
  if (!src || spriteOK.has(src)) return;
  spriteOK.set(src, false);
  const img = new Image();
  img.onload = () => { spriteOK.set(src, true); spritesVersion++; };
  img.src = src;                  // si no existe, se queda en false y se usa el dibujo de CSS
}
const spriteListo = src => !!src && spriteOK.get(src) === true;
Object.values(SPRITES_UI).forEach(precargarSprite);
skins.forEach((_, i) => espsDe(i).forEach(c => { precargarSprite(c.sprite); precargarSprite(c.icono); }));

/*
==============================================================================
ESCALA DE LA ARENA (se mantiene 16:9, con bandas si la ventana es distinta)
==============================================================================
*/
const arenaEl = $('arena');
let escalaArena = 1;

// Tamaño del viewport VISIBLE. En celular window.innerHeight / 100vh cambian cuando
// la barra del navegador se muestra u oculta, y no siempre coinciden con el
// contenedor de los elementos position:fixed. documentElement.clientWidth/Height sí.
function tamViewport() {
  const d = document.documentElement;
  return { w: d.clientWidth || window.innerWidth, h: d.clientHeight || window.innerHeight };
}

function ajustarArena() {
  const { w, h } = tamViewport();
  escalaArena = Math.min(w / ARENA_W, h / ARENA_H);
  arenaEl.style.transform = `translate(-50%, -50%) scale(${escalaArena})`;
}
window.addEventListener('resize', ajustarArena);
window.addEventListener('orientationchange', () => {
  // al rotar el celular, el tamaño nuevo tarda unos ms en estar disponible
  [0, 150, 400].forEach(ms => setTimeout(ajustarArena, ms));
});
if (window.visualViewport) window.visualViewport.addEventListener('resize', ajustarArena);
if (window.ResizeObserver) new ResizeObserver(ajustarArena).observe(document.documentElement);
ajustarArena();

// Coordenadas lógicas de la arena → píxeles de la ventana (para el fluido)
function arenaAPantalla(x, y) {
  const { w, h } = tamViewport();
  return {
    x: w / 2 + (x - ARENA_W / 2) * escalaArena,
    y: h / 2 + (y - ARENA_H / 2) * escalaArena,
  };
}

/*
==============================================================================
JUGADORES (solo la parte visual; la física vive en ArenaSim)
==============================================================================
*/
function crearJugador(id, containerId) {
  const container = $(containerId);
  return {
    id,
    container,
    fuego:     container.querySelector('.fuego'),
    coheteImg: container.querySelector('.cohete'),
    x: null, y: null, angulo: 0,
    hp: 0,
    hpMax: 0,
    skinActual: -1,
    espIdx: 0,
    ultimoSonido: 0,
    _destruida: false,
  };
}
const jugadores = [crearJugador(1, 'nave-p1'), crearJugador(2, 'nave-p2')];

function aplicarSkin(jugador, indice) {
  const skin = skins[indice] || skins[0];
  jugador.coheteImg.src = skin.nave;
  jugador.fuego.src     = skin.fuego;
  jugador.skinActual    = indice;
  setEspHUD(jugador, 0, false);                              // nombre + icono del disparo cargado en el HUD
  const hint = document.querySelector(`#hud-p${jugador.id} .controls-hint`);
  if (hint) hint.textContent = 'WASD / Flechas · Espacio · E' + (espsDe(indice).length > 1 ? ' · Q cambia' : '');
}

// Nombre e icono del disparo cargado seleccionado, en el HUD del jugador
function setEspHUD(jugador, idx, animar = true) {
  jugador.espIdx = idx;
  const cont = $(`esp-p${jugador.id}`);
  if (!cont) return;
  const cfg   = espCfg(jugador.skinActual, idx);
  const skin  = skins[jugador.skinActual] || skins[0];
  const icono = cont.querySelector('img');
  cont.querySelector('span').textContent = cfg ? (cfg.nombre || skin.especialNombre || '') : '';
  if (cfg && spriteListo(cfg.icono)) { icono.src = cfg.icono; icono.hidden = false; } else icono.hidden = true;
  if (animar && cont.animate) cont.animate([{ transform: 'scale(1.35)' }, { transform: 'none' }], { duration: 220, easing: 'ease-out' });
}

/*
==============================================================================
ESTADO DE LA PARTIDA
==============================================================================
*/
// Si socket.io no cargó (p. ej. se abrió el HTML como archivo) → mensaje claro
const socket = (typeof io !== 'undefined')
  ? io()                                   // mismo origen: el servidor que sirvió la página
  : { on() {}, emit() {}, volatile: { emit() {} } };
if (typeof io === 'undefined') {
  $('status-text').textContent = '⚠ Abre la página desde el servidor (http://IP:3000 o tu URL), no como archivo.';
}

let miRol          = null;     // 'p1' | 'p2'
let tintarP2       = false;    // P2 (cliente) elige la misma nave que P1 → se pinta de amarillo
const COLOR_TINTE  = '#ffd21f';
let nombres        = { p1: 'P1', p2: 'P2' };
let buffer         = null;     // BufferSnapshots (estados que manda el servidor)
let pred           = null;     // Prediccion (nave propia, simulada localmente)
let juegoIniciado  = false;
let juegoTerminado = false;

/*
==============================================================================
LOBBY
==============================================================================
*/
const nombreInput = $('nombre');
try { nombreInput.value = localStorage.getItem('arena_nombre') || ''; } catch (_) {}

function miNombre() {
  const n = nombreInput.value.trim() || 'Jugador';
  try { localStorage.setItem('arena_nombre', n); } catch (_) {}
  return n;
}

/*
------------------------------------------------------------------------------
SELECTOR DE NAVE (lobby)
------------------------------------------------------------------------------
*/
const statsDe = i => STATS_SKINS[i];

const STATS_UI = [
  { etiqueta: 'Velocidad', valor: s => s.velocidad },
  { etiqueta: 'Proyectil', valor: s => s.velDisparo },
  { etiqueta: 'Cadencia',  valor: s => 1000 / s.cadencia },
  { etiqueta: 'Vida',      valor: s => s.vida },
  { etiqueta: 'Daño',      valor: s => s.danio },
];
// Barras relativas a la mejor nave en cada stat
const MAX_UI = STATS_UI.map(u => Math.max(...skins.map((_, i) => u.valor(statsDe(i)))));

// La nave se guarda por NOMBRE (no por posición, así no se rompe si reordenas skins) y en
// dos lugares: sessionStorage (propio de cada pestaña, sobrevive al "Volver al lobby")
// y localStorage (valor inicial para pestañas nuevas). Con solo localStorage, dos pestañas
// o ventanas del mismo navegador se pisaban la elección entre sí.
const CLAVE_NAVE = 'arena_nave';
function leerNaveGuardada() {
  for (const store of ['sessionStorage', 'localStorage']) {
    try {
      const i = skins.findIndex(s => s.nombre === window[store].getItem(CLAVE_NAVE));
      if (i >= 0) return i;
    } catch (_) {}
  }
  return 0;
}
function guardarNave(i) {
  for (const store of ['sessionStorage', 'localStorage']) {
    try { window[store].setItem(CLAVE_NAVE, skins[i].nombre); } catch (_) {}
  }
}
let skinElegida = leerNaveGuardada();

// Precargar imágenes para que no aparezcan "de golpe" al empezar la partida
skins.forEach(s => [s.nave, s.destruida, s.fuego, s.disparo].forEach(src => { new Image().src = src; }));

// Icono de una habilidad en el menú: su sprite (icono, o el sprite del disparo si no tiene icono).
// Si no hay imagen o no carga, queda el ⚡ de siempre.
function iconoEspecialMenu(cfg) {
  const emoji = () => { const e = document.createElement('span'); e.className = 'especial-menu-emoji'; e.textContent = '⚡'; return e; };
  const src = cfg.icono || cfg.sprite;
  if (!src) return emoji();
  const img = document.createElement('img');
  img.className = 'especial-icono-menu';
  img.alt = '';
  img.onerror = () => img.replaceWith(emoji());
  img.src = src;
  return img;
}

function renderSelectorNave() {
  const s = skins[skinElegida];
  const img = $('nave-img');
  img.src = s.nave;
  img.style.setProperty('--nave-color', s.color);
  $('nave-nombre').textContent = s.nombre;
  const esps = espsDe(skinElegida);
  const lineas = esps.map(c => {
    const d = document.createElement('div');
    d.className = 'especial-linea';
    const texto = document.createElement('span');
    texto.textContent = `${c.nombre || s.especialNombre || 'Especial'}: ${c.desc || s.especialDesc || ''}`;
    d.append(iconoEspecialMenu(c), texto);
    return d;
  });
  if (esps.length > 1) {
    const d = document.createElement('div');
    d.textContent = 'En combate: Q (o el botón "swap") cambia de habilidad.';
    d.style.opacity = '0.7';
    lineas.push(d);
  }
  $('nave-especial').replaceChildren(...lineas);

  const st = statsDe(skinElegida);
  const filas = [];
  STATS_UI.forEach((u, i) => {
    const etiqueta = document.createElement('span');
    etiqueta.className = 'stat-label';
    etiqueta.textContent = u.etiqueta;
    const barra = document.createElement('div');
    barra.className = 'stat-barra';
    const relleno = document.createElement('i');
    relleno.style.width = Math.round(100 * u.valor(st) / MAX_UI[i]) + '%';
    barra.appendChild(relleno);
    filas.push(etiqueta, barra);
  });
  $('nave-stats').replaceChildren(...filas);
}

function cambiarNave(d) {
  skinElegida = (skinElegida + d + skins.length) % skins.length;
  guardarNave(skinElegida);
  renderSelectorNave();
}
$('nave-prev').addEventListener('click', () => cambiarNave(-1));
$('nave-next').addEventListener('click', () => cambiarNave(+1));
renderSelectorNave();

function setEstado(texto) { $('status-text').textContent = texto; }

function modoEsperando(si) {
  $('nave-prev').disabled     = si;
  $('nave-next').disabled     = si;
  $('btn-crear').hidden       = si;
  $('btn-cancelar').hidden    = !si;
  $('bloque-salas').hidden    = si;
  nombreInput.disabled        = si;
}

function renderSalas(lista) {
  const ul = $('lista-salas');
  ul.replaceChildren();
  if (!lista.length) {
    const li = document.createElement('li');
    li.className = 'vacio';
    li.textContent = 'Nadie creó una sala todavía';
    ul.appendChild(li);
    return;
  }
  for (const s of lista) {
    const li  = document.createElement('li');
    const nom = document.createElement('span');
    const cod = document.createElement('span');
    const btn = document.createElement('button');
    nom.className = 'sala-nombre';  nom.textContent = s.nombre;
    cod.className = 'sala-codigo';  cod.textContent = s.id;
    btn.className = 'btn';          btn.textContent = 'Unirse';
    btn.addEventListener('click', () => {
      socket.emit('unirse_sala', { roomId: s.id, nombre: miNombre(), skin: skinElegida });
      setEstado('Entrando a la sala...');
    });
    li.append(nom, cod, btn);
    ul.appendChild(li);
  }
}

$('btn-crear').addEventListener('click', () => {
  socket.emit('crear_sala', { nombre: miNombre(), skin: skinElegida });
});
$('btn-cancelar').addEventListener('click', () => {
  socket.emit('cerrar_sala');
  modoEsperando(false);
  setEstado('');
});
$('restart-btn').addEventListener('click', () => location.reload());

socket.on('connect',       () => { if (!juegoIniciado) setEstado(''); });
socket.on('connect_error', () => { if (!juegoIniciado) setEstado('⚠ No se pudo conectar al servidor.'); });
socket.on('salas',         renderSalas);
socket.on('sala_creada',   () => { modoEsperando(true); setEstado('⏳ Esperando que alguien se una a tu sala...'); });
socket.on('error_sala',    ({ mensaje }) => setEstado('⚠ ' + mensaje));

socket.on('disconnect', () => {
  if (juegoIniciado && !juegoTerminado) terminarPorDesconexion('¡Conexión perdida!');
});
socket.on('oponente_desconectado', () => {
  if (juegoIniciado && !juegoTerminado) terminarPorDesconexion('¡Rival desconectado!');
});

/*
==============================================================================
INICIO DE PARTIDA
==============================================================================
*/
socket.on('partida_iniciada', ({ rol, nombres: n, skins: elegidas }) => {
  miRol   = rol;
  nombres = n;

  const sel = elegidas || { p1: 0, p2: 1 };
  aplicarSkin(jugadores[0], sel.p1);
  aplicarSkin(jugadores[1], sel.p2);
  tintarP2 = sel.p1 === sel.p2;
  jugadores[1].container.classList.toggle('tinte-amarillo', tintarP2);
  jugadores.forEach(j => j.container.style.setProperty('--ancla-color', colorDe(j)));
  $('btn-swap').hidden = espsDe(sel[rol]).length < 2;        // el botón de cambio solo si la nave tiene 2+ habilidades

  $('mp-menu').hidden = true;
  arenaEl.hidden      = false;
  $('hud').hidden     = false;
  ajustarArena();

  $('label-p1').textContent = n.p1;
  $('label-p2').textContent = n.p2;
  $(`hud-${rol}`).classList.add('yo');

  // Se dibuja con ~2 ticks de retraso para absorber el jitter de la red
  buffer = new BufferSnapshots({ delayMs: 35 });
  pred   = new Prediccion(rol, STATS_SKINS[sel[rol]]);
  disparoHeld = false;
  ultimoFrame = performance.now(); acumTick = 0;

  juegoIniciado = true;
  reproducirMusica();
});

/*
==============================================================================
RED: el servidor manda el estado de la partida
==============================================================================
*/
socket.on('sync_estado', snap => {
  if (!juegoIniciado || juegoTerminado) return;
  buffer.empujar(snap, performance.now());
  pred.reconciliar(snap);
  aplicarDiscretos(snap);
});
socket.on('game_event', ev => { if (juegoIniciado) reproducirEvento(ev); });
socket.on('game_over',  ({ ganador }) => { if (juegoIniciado) mostrarGameOver(ganador); });

/*
==============================================================================
EFECTOS PUNTUALES
==============================================================================
*/
// Color del jugador para el fluido: el de su nave, o amarillo si es el P2 "clon"
function colorDe(j) {
  return (tintarP2 && j.id === 2) ? COLOR_TINTE : skins[Math.max(j.skinActual, 0)].color;
}

function jugadorDe(rol) { return jugadores[rol === 'p1' ? 0 : 1]; }

function reproducirEvento(ev) {
  if (ev.tipo === 'evento_disparo') {
    reproducirDisparo();
  }
  if (ev.tipo === 'evento_danio') {
    const j = jugadorDe(ev.playerId);
    reproducirSonido();
    j.container.style.filter = 'brightness(4) saturate(0)';
    setTimeout(() => (j.container.style.filter = ''), 200);
  }
  if (ev.tipo === 'evento_especial') {
    const j = jugadorDe(ev.playerId);
    reproducirEspecial();
    if (window.FluidFX && FluidFX.activo && j.x !== null) {
      const c = arenaAPantalla(j.x, j.y);
      FluidFX.burst(c.x, c.y, colorDe(j), 24 * escalaArena);
    }
  }
  if (ev.tipo === 'evento_pickup') {
    const j = jugadorDe(ev.playerId);
    reproducirRecolect();
    j.container.style.filter = 'brightness(2) saturate(2) hue-rotate(100deg)';
    setTimeout(() => (j.container.style.filter = ''), 300);
  }
}

// Cambios discretos del estado (vida, skin, destrucción): al llegar cada snapshot
function aplicarDiscretos(snap) {
  [['p1', 0], ['p2', 1]].forEach(([rol, i]) => {
    const e = snap[rol];
    const j = jugadores[i];

    if (e.skinActual !== j.skinActual) aplicarSkin(j, e.skinActual);
    if ((e.esp || 0) !== j.espIdx) setEspHUD(j, e.esp || 0);
    j.hpMax = e.hpMax;

    const hpPrevio = j.hp;
    j.hp = e.hp;
    if (j.hp === 0 && hpPrevio > 0) destruirNave(j, e.x, e.y);
  });
  actualizarHUD();
}

function destruirNave(j, x, y) {
  mostrarNavDestruida(j);
  crearExplosion(x, y);
  if (window.FluidFX && FluidFX.activo) {
    const p = arenaAPantalla(x, y);
    FluidFX.burst(p.x, p.y, colorDe(j), 16 * escalaArena);
  }
}

function mostrarGameOver(ganador) {          // ganador: 'p1' | 'p2' | null (empate)
  if (juegoTerminado) return;
  juegoTerminado = true;
  limpiarProyectiles();
  sincronizarItem(null, true);

  const perdedores = ganador === null ? jugadores : [jugadorDe(ganador === 'p1' ? 'p2' : 'p1')];
  perdedores.forEach(j => { if (!j._destruida && j.x !== null) destruirNave(j, j.x, j.y); });

  setTimeout(() => {
    $('win-text').textContent = ganador === null ? '¡Empate!' : `¡${nombres[ganador]} gana!`;
    $('win-screen').classList.add('visible');
  }, 900);
}

function terminarPorDesconexion(texto) {
  juegoTerminado = true;
  limpiarProyectiles();
  sincronizarItem(null, true);
  $('win-text').textContent = texto;
  $('win-screen').classList.add('visible');
}

/*
==============================================================================
PROYECTILES — DOM dentro de la arena
==============================================================================
*/
const proyectilesDOM = new Map();   // id → <img>

function sincronizarProyectiles(lista) {
  const activos = new Set(lista.map(p => p.id));

  for (const [id, el] of proyectilesDOM) {
    if (!activos.has(id)) { el.remove(); proyectilesDOM.delete(id); }
  }
  for (const p of lista) {
    let el = proyectilesDOM.get(p.id);
    if (!el) {
      el = document.createElement('img');
      el.className = 'proyectil';
      const skin = skins[p.skinActual];
      const cfg  = p.esp !== undefined ? espCfg(p.skinActual, p.esp) : null;   // disparo cargado (perdigón, proyectil láser)
      const conSprite = cfg && spriteListo(cfg.sprite);
      el.src = conSprite ? cfg.sprite : skin.disparo;
      // lado mayor del sprite en px; la imagen conserva su proporción (object-fit: contain en el CSS)
      const lado = conSprite && cfg.tam ? cfg.tam : (skin.disparoTam || 80) * (p.escala || 1);   // escala < 1: perdigones
      el.style.width = el.style.height = lado + 'px';
      if (tintarP2 && p.ownerRol === 'p2') el.classList.add('tinte-amarillo');
      el.alt = '';
      arenaEl.appendChild(el);
      proyectilesDOM.set(p.id, el);
    }
    // translate(-50%, -50%) centra el sprite en (x, y) sea cual sea su tamaño
    el.style.transform = `translate3d(${p.x}px, ${p.y}px, 0) translate(-50%, -50%) rotate(${p.angulo}deg)`;

    // El proyectil láser arrastra el fluido a su paso
    if (p.esp !== undefined && window.FluidFX && FluidFX.activo) {
      const cfg = espCfg(p.skinActual, p.esp);
      if (cfg && cfg.tipo === 'proyectil_laser') {
        const rad = p.angulo * Math.PI / 180, c = arenaAPantalla(p.x, p.y), k = escalaArena;
        FluidFX.splat(c.x, c.y, Math.sin(rad) * 12 * k, -Math.cos(rad) * 12 * k, colorEspecial(p), { radio: 0.1, intensidad: 0.9 });
      }
    }
  }
}

function limpiarProyectiles() {
  for (const el of proyectilesDOM.values()) el.remove();
  proyectilesDOM.clear();
  for (const el of rayosDOM.values()) el.remove();         // también los efectos del disparo cargado
  rayosDOM.clear();
  for (const el of zonasDOM.values()) el.remove();
  zonasDOM.clear();
}

/*
==============================================================================
DISPARO CARGADO — láseres y nubes (DOM dentro de la arena)
==============================================================================
*/
const rayosDOM = new Map();   // id → <div class="rayo">
const zonasDOM = new Map();   // id → <div class="zona-toxica">

const colorEspecial = o => (tintarP2 && o.ownerRol === 'p2') ? COLOR_TINTE : skins[o.skinActual].color;

function crearRayoDOM(r) {
  const el = document.createElement('div');
  el.className = 'rayo';
  const color = colorEspecial(r);
  el.style.setProperty('--rayo-color', color);
  const cfg = espCfg(r.skinActual, r.esp);
  const conSprite = !!cfg && spriteListo(cfg.sprite);
  const grosor = conSprite ? r.ancho : r.ancho * 0.5;       // CSS: núcleo blanco (el resto es el brillo); sprite: todo el ancho

  // ArenaCore.segmentosRayo parte el rayo en tramos que reaparecen del otro lado de la arena
  for (const sg of ArenaCore.segmentosRayo(r.x, r.y, r.angulo, r.largo)) {
    const dx = sg.x2 - sg.x1, dy = sg.y2 - sg.y1;
    const len = Math.hypot(dx, dy);
    if (len < 1) continue;
    const seg = document.createElement('div');
    seg.className = 'rayo-seg' + (conSprite ? ' con-sprite' : '');
    if (conSprite) seg.style.backgroundImage = `url("${cfg.sprite}")`;
    seg.style.width  = len + 'px';
    seg.style.height = grosor + 'px';
    seg.style.transform = `translate(${sg.x1}px, ${sg.y1}px) rotate(${Math.atan2(dy, dx) * 180 / Math.PI}deg) translateY(-50%)`;
    el.appendChild(seg);

    // El rayo arrastra el fluido a lo largo de su recorrido
    if (window.FluidFX && FluidFX.activo) {
      const ux = dx / len, uy = dy / len;
      const pasos = Math.max(1, Math.round(len / 140));
      for (let i = 0; i < pasos; i++) {
        const t = len * (i + 0.5) / pasos;
        const c = arenaAPantalla(sg.x1 + ux * t, sg.y1 + uy * t);
        FluidFX.splat(c.x, c.y, ux * 18 * escalaArena, uy * 18 * escalaArena, color, { radio: 0.1, intensidad: 0.9 });
      }
    }
  }
  return el;
}

function sincronizarRayos(lista) {
  lista = lista || [];
  const activos = new Set(lista.map(r => r.id));
  for (const [id, el] of rayosDOM) {
    if (!activos.has(id)) { el.remove(); rayosDOM.delete(id); }
  }
  for (const r of lista) {
    let el = rayosDOM.get(r.id);
    if (!el) { el = crearRayoDOM(r); arenaEl.appendChild(el); rayosDOM.set(r.id, el); }
    el.style.opacity = Math.min(1, r.vida * 3).toFixed(2);   // se desvanece al final
  }
}

function sincronizarZonas(lista) {
  lista = lista || [];
  const activos = new Set(lista.map(z => z.id));
  for (const [id, el] of zonasDOM) {
    if (!activos.has(id)) {            // se disipa con un fundido (p. ej. la nube más vieja al lanzar una nueva con el tope lleno)
      el.style.transition = 'opacity 0.35s'; el.style.opacity = '0';
      setTimeout(() => el.remove(), 350);
      zonasDOM.delete(id);
    }
  }
  for (const z of lista) {
    let el = zonasDOM.get(z.id);
    if (!el) {
      el = document.createElement('div');
      el.className = 'zona-toxica';
      const cfg = espCfg(z.skinActual, z.esp);
      if (cfg && spriteListo(cfg.sprite)) {
        el.classList.add('con-sprite');
        el.style.backgroundImage = `url("${cfg.sprite}")`;
      }
      el.style.setProperty('--zona-color', colorEspecial(z));
      el.style.width = el.style.height = (z.radio * 2) + 'px';
      el.style.left = (z.x - z.radio) + 'px';
      el.style.top  = (z.y - z.radio) + 'px';
      arenaEl.appendChild(el);
      zonasDOM.set(z.id, el);
    }
    const base = el.classList.contains('con-sprite') ? 0.9 : 0.6;
    el.style.opacity = (base * Math.min(1, z.vida * 4)).toFixed(2);   // se disipa al final
  }
}

/*
==============================================================================
ÍTEM DE VIDA
==============================================================================
*/
let itemActivoEl = null;

function sincronizarItem(item, forzarLimpiar = false) {
  // El sim genera un ítem nuevo cada 8 s aunque el anterior siga vivo (dura 12 s).
  // Antes el dibujo viejo se quedaba en su lugar y el ítem real estaba en otro lado.
  if (itemActivoEl && item && itemActivoEl._id !== item.id) {
    itemActivoEl.remove();
    itemActivoEl = null;
  }
  if (item && !itemActivoEl && !forzarLimpiar) {
    const el = document.createElement('img');
    el.classList.add('health-item');
    el.src = 'health_item.png';
    el.alt = '';
    el.style.left = (item.x - ITEM_RADIO) + 'px';
    el.style.top  = (item.y - ITEM_RADIO) + 'px';
    arenaEl.appendChild(el);
    el._id = item.id;
    itemActivoEl = el;
  } else if ((!item || forzarLimpiar) && itemActivoEl) {
    const viejo = itemActivoEl;
    viejo.classList.add('health-item--recogido');
    setTimeout(() => viejo.remove(), 350);
    itemActivoEl = null;
  }
}

/*
==============================================================================
HUD
==============================================================================
*/
function actualizarHUD() {
  jugadores.forEach(j => {
    const clave = `${j.hp}/${j.hpMax}/${spritesVersion}`;
    if (j._hpClave === clave) return;                         // solo redibuja si cambió algo
    const antes = j._hpMostrado;                              // vida que se veía antes (para animar los corazones perdidos)
    j._hpClave = clave;
    j._hpMostrado = j.hp;

    const el = $(`hearts-p${j.id}`);
    if (!spriteListo(SPRITES_UI.corazon)) {                   // sin sprite: emojis
      el.classList.remove('con-sprite');
      el.textContent = '❤️'.repeat(j.hp) + '🖤'.repeat(Math.max(0, j.hpMax - j.hp));
      return;
    }
    el.classList.add('con-sprite');
    const vacioPropio = spriteListo(SPRITES_UI.corazonVacio);
    const hijos = [];
    for (let k = 0; k < j.hpMax; k++) {
      const lleno = k < j.hp;
      const img = document.createElement('img');
      img.alt = '';
      img.className = 'corazon' + (lleno ? '' : (vacioPropio ? ' vacio sprite-propio' : ' vacio'));
      img.src = (lleno || !vacioPropio) ? SPRITES_UI.corazon : SPRITES_UI.corazonVacio;
      if (!lleno && antes !== undefined && k < antes) img.classList.add('perdido');
      hijos.push(img);
    }
    el.replaceChildren(...hijos);
  });
}

// Barra del disparo cargado (HUD de cada jugador + botón "spec" en móvil, solo el propio)
const cargaUI = [1, 2].map(id => {
  const barra = $(`carga-p${id}`);
  return { barra, relleno: barra.firstElementChild, ultimo: -1 };
});
const btnEspecial = $('btn-special');

function actualizarCarga(i, carga) {
  const ui = cargaUI[i];
  const c = Math.round((carga || 0) * 100);
  if (c === ui.ultimo) return;                              // solo toca el DOM si cambió
  ui.ultimo = c;
  ui.relleno.style.width = c + '%';
  ui.barra.classList.toggle('lista', c >= 100);
  if (miRol === (i === 0 ? 'p1' : 'p2')) {
    btnEspecial.style.setProperty('--carga', c + '%');
    btnEspecial.classList.toggle('lista', c >= 100);
  }
}

/*
==============================================================================
FLUIDO — las naves empujan el fluido al moverse
==============================================================================
*/
function estelaFluido(j, e, xPrev, yPrev, dt) {
  if (!window.FluidFX || !FluidFX.activo || xPrev === null) return;

  const dx   = j.x - xPrev;
  const dy   = j.y - yPrev;
  const dist = Math.hypot(dx, dy);
  if (dist > ARENA_W / 3) return;                 // cruzó el borde de la arena: no salpicar

  const color = colorDe(j);
  const k     = escalaArena;

  // 1) Estela del casco: arrastra el fluido en la dirección real del movimiento
  if (dist > 0.4) {
    const c = arenaAPantalla(j.x, j.y);
    FluidFX.splat(c.x, c.y, dx * k, dy * k, color, { radio: 0.12, intensidad: 0.5 });
  }

  // 2) Escape del motor: empuja el fluido hacia atrás cuando acelera
  if (e.acelera) {
    const rad = e.angulo * Math.PI / 180;
    const bx = -Math.sin(rad), by = Math.cos(rad);           // opuesto al rumbo
    const c  = arenaAPantalla(j.x + bx * 40, j.y + by * 40);
    const f  = 14 * k * Math.min(dt * 60, 3);                // normalizado por frame
    FluidFX.splat(c.x, c.y, bx * f, by * f, color, { radio: 0.08, intensidad: 1.2 });
  }
}

/*
==============================================================================
RENDER (requestAnimationFrame)
==============================================================================
*/
const FUEGO_SONIDO_MS = 80;

function renderizar(est, ahora, dt) {
  jugadores.forEach((j, i) => {
    if (j._destruida) return;
    let e = i === 0 ? est.p1 : est.p2;
    // Nave propia: se dibuja la predicha (responde al instante); la del rival sigue interpolada
    if (pred && pred.listo && (i === 0 ? 'p1' : 'p2') === miRol) e = { ...e, ...pred.estadoDibujo(acumTick / DT_MS) };

    const xPrev = j.x, yPrev = j.y;
    j.x = e.x; j.y = e.y; j.angulo = e.angulo;

    j.container.style.transform =
      `translate3d(${(e.x - RADIO).toFixed(1)}px, ${(e.y - RADIO).toFixed(1)}px, 0) rotate(${e.angulo.toFixed(1)}deg)`;

    // Aro pulsante mientras está anclada (no puede moverse)
    if (!!e.anclada !== !!j._anclada) {
      j._anclada = !!e.anclada;
      j.container.classList.toggle('anclada', j._anclada);
    }

    // Parpadeo de invulnerabilidad
    j.container.style.opacity = e.invulnerable && Math.sin(ahora / 70) > 0 ? '0.25' : '1';

    // Llama del motor + sonido de propulsión
    if (e.acelera) {
      j.fuego.style.opacity   = '1';
      j.fuego.style.transform = `scale(${0.8 + Math.random() * 0.4})`;
      if (ahora - j.ultimoSonido > FUEGO_SONIDO_MS) {
        reproducirPropulsion();
        j.ultimoSonido = ahora;
      }
    } else {
      j.fuego.style.opacity = '0';
    }

    estelaFluido(j, e, xPrev, yPrev, dt);
    actualizarCarga(i, e.carga);
  });

  if (!juegoTerminado) {
    sincronizarProyectiles(est.proyectiles);
    sincronizarRayos(est.rayos);
    sincronizarZonas(est.zonas);
    sincronizarItem(est.item);
  }
}

let ultimoFrame = performance.now();

function loop(ahora) {
  const dt = Math.min((ahora - ultimoFrame) / 1000, 0.1);
  ultimoFrame = ahora;

  if (juegoIniciado && !juegoTerminado) {
    // Reloj fijo de 60 ticks: un frame de input por tick (el servidor consume uno por tick)
    acumTick += dt * 1000;
    for (let n = 0; acumTick >= DT_MS && n < 6; n++) { generarFrame(); acumTick -= DT_MS; }
    if (acumTick >= DT_MS) acumTick = 0;           // se atrasó mucho (pestaña congelada): no recuperar de golpe
  }
  if (juegoIniciado) {
    const est = buffer.muestrear(ahora);
    if (est) renderizar(est, ahora, dt);
  }
  requestAnimationFrame(loop);
}
requestAnimationFrame(loop);

/*
==============================================================================
EXPLOSIÓN Y DESTRUCCIÓN DE NAVE (coordenadas lógicas de la arena)
==============================================================================
*/
function crearExplosion(x, y) {
  const wrap = document.createElement('div');
  wrap.style.cssText = `position:absolute;left:${x}px;top:${y}px;width:0;height:0;pointer-events:none;z-index:9;`;
  arenaEl.appendChild(wrap);

  // — Flash central —
  const core = document.createElement('div');
  core.style.cssText = 'position:absolute;width:90px;height:90px;border-radius:50%;background:radial-gradient(circle,#fff 0%,#ffee44 35%,#ff5500 65%,transparent 100%);';
  wrap.appendChild(core);
  core.animate([
    { transform: 'translate(-50%,-50%) scale(0.1)', opacity: 1 },
    { transform: 'translate(-50%,-50%) scale(1.6)', opacity: 1, offset: 0.25 },
    { transform: 'translate(-50%,-50%) scale(2.2)', opacity: 0 }
  ], { duration: 700, easing: 'ease-out', fill: 'forwards' });

  // — Ondas de choque —
  for (let r = 0; r < 2; r++) {
    const ring = document.createElement('div');
    const sz   = 100 + r * 30;
    ring.style.cssText = `position:absolute;width:${sz}px;height:${sz}px;border-radius:50%;border:${3 - r}px solid ${r === 0 ? '#ffb300' : '#ff5500'};box-sizing:border-box;`;
    wrap.appendChild(ring);
    ring.animate([
      { transform: 'translate(-50%,-50%) scale(0.05)', opacity: 0.9 },
      { transform: 'translate(-50%,-50%) scale(2.5)',  opacity: 0 }
    ], { duration: 650 + r * 100, delay: r * 80, easing: 'ease-out', fill: 'forwards' });
  }

  // — Esquirlas / chispas —
  const SPARKS  = 18;
  const COLORES = ['#ffb300', '#ff5500', '#ff0000', '#ffffff', '#ffee44', '#ff8800'];
  for (let i = 0; i < SPARKS; i++) {
    const angle = (i / SPARKS) * Math.PI * 2 + (Math.random() - 0.5) * 0.5;
    const dist  = 65 + Math.random() * 90;
    const endX  = Math.cos(angle) * dist;
    const endY  = Math.sin(angle) * dist;
    const color = COLORES[Math.floor(Math.random() * COLORES.length)];
    const sz    = 3 + Math.random() * 7;
    const dur   = 480 + Math.random() * 380;

    const spark = document.createElement('div');
    spark.style.cssText = `position:absolute;width:${sz}px;height:${sz}px;border-radius:${Math.random() > 0.4 ? '50%' : '2px'};background:${color};left:0;top:0;box-shadow:0 0 5px ${color};`;
    wrap.appendChild(spark);
    spark.animate([
      { transform: 'translate(-50%,-50%) translate(0,0)', opacity: 1 },
      { transform: `translate(-50%,-50%) translate(${endX}px,${endY}px) scale(0)`, opacity: 0 }
    ], { duration: dur, easing: 'ease-out', fill: 'forwards', delay: Math.random() * 60 });
  }

  // — Nubes de humo —
  for (let s = 0; s < 6; s++) {
    const angle = Math.random() * Math.PI * 2;
    const dist  = 15 + Math.random() * 35;
    const endX  = Math.cos(angle) * dist;
    const endY  = Math.sin(angle) * dist;
    const sz    = 28 + Math.random() * 38;

    const smoke = document.createElement('div');
    smoke.style.cssText = `position:absolute;width:${sz}px;height:${sz}px;border-radius:50%;background:radial-gradient(circle,rgba(120,90,60,0.55) 0%,transparent 70%);left:0;top:0;`;
    wrap.appendChild(smoke);
    smoke.animate([
      { transform: 'translate(-50%,-50%) translate(0,0) scale(0.2)', opacity: 0.7 },
      { transform: `translate(-50%,-50%) translate(${endX}px,${endY}px) scale(1.8)`, opacity: 0 }
    ], { duration: 900 + Math.random() * 400, delay: 120 + Math.random() * 120, easing: 'ease-out', fill: 'forwards' });
  }

  setTimeout(() => wrap.remove(), 1500);
}

/** Cambia la imagen a su versión destruida y la desvanece. Una sola vez por nave. */
function mostrarNavDestruida(jugador) {
  if (jugador._destruida) return;
  jugador._destruida = true;
  jugador.container.classList.remove('anclada');

  jugador.fuego.style.opacity = '0';
  jugador.coheteImg.src = skins[Math.max(jugador.skinActual, 0)].destruida;

  jugador.container.style.transition = 'opacity 0.9s ease-out';
  setTimeout(() => { jugador.container.style.opacity = '0'; }, 250);
}

/*
==============================================================================
ENTRADA: TECLADO
==============================================================================
*/
// Las teclas ya no se mandan una por una: se guardan acá y cada tick (60/s) se manda UN frame
// con todo lo que estaba apretado (ver generarFrame). Teclado y joystick siguen llamando a enviarInput.
const teclasLocal = { izq: false, der: false, arriba: false, abajo: false };
let accionesPend  = 0;                       // acciones puntuales (disparar, especial...) desde el último frame
function enviarInput(tipo, tecla) {
  if (!juegoIniciado || juegoTerminado) return;
  if (tecla in teclasLocal) { teclasLocal[tecla] = tipo === 'keydown'; return; }
  if (tipo === 'keydown' && BITS_ACCION[tecla]) accionesPend |= BITS_ACCION[tecla];
}

let acumTick = 0;
// Diagnóstico de la predicción: abrí la página con ?debug y mirá la consola (F12), una línea por segundo
if (location.search.includes('debug')) {
  setInterval(() => { if (pred) console.log('[pred]', JSON.stringify(pred.diagTomar())); }, 1000);
}

function generarFrame() {
  // Fuego continuo: mientras la tecla siga apretada se pide un disparo en CADA frame (el servidor aplica la
  // cadencia). Antes dependía del auto-repeat del teclado, que se corta al apretar otra tecla (por ejemplo,
  // una de movimiento): por eso moverse interrumpía el disparo.
  if (disparoHeld) accionesPend |= BITS_ACCION.disparar;
  let mask = 0;
  for (const t in BITS_TECLA) if (teclasLocal[t]) mask |= BITS_TECLA[t];
  const acc = accionesPend; accionesPend = 0;
  const f = pred.nuevoFrame(mask, acc);        // (la predicción del anclaje de los especiales vive en Prediccion)
  socket.emit('f', f.seq, f.mask, f.acc);
}

let disparoHeld = false;                       // fuego continuo (barra espaciadora o botón de disparo apretado)

// WASD y flechas hacen lo mismo. Se recuerda qué teclas físicas están apretadas
// para que soltar una (p. ej. W) no corte el movimiento si la otra (↑) sigue apretada.
const MOVIMIENTO = {
  a: 'izq',    arrowleft:  'izq',
  d: 'der',    arrowright: 'der',
  w: 'arriba', arrowup:    'arriba',
  s: 'abajo',  arrowdown:  'abajo',
};
const teclasFisicas = new Set();
const accionPresionada = acc => [...teclasFisicas].some(k => MOVIMIENTO[k] === acc);

window.addEventListener('keydown', e => {
  if (!juegoIniciado) return;
  const key = e.key.toLowerCase();
  if ([' ', 'arrowup', 'arrowdown', 'arrowleft', 'arrowright'].includes(key)) e.preventDefault();

  if (MOVIMIENTO[key]) {
    if (!e.repeat && !teclasFisicas.has(key)) {
      const yaActiva = accionPresionada(MOVIMIENTO[key]);
      teclasFisicas.add(key);
      if (!yaActiva) enviarInput('keydown', MOVIMIENTO[key]);
    }
    return;
  }
  if (key === ' ')     { disparoHeld = true; enviarInput('keydown', 'disparar'); return; }   // mantener = fuego continuo
  if ((key === 'e' || key === 'shift') && !e.repeat) { enviarInput('keydown', 'especial'); return; }   // disparo cargado
  if (key === 'q' && !e.repeat) { enviarInput('keydown', 'cambiar_especial'); return; }                // cambiar de habilidad
});

window.addEventListener('keyup', e => {
  if (!juegoIniciado) return;
  const key = e.key.toLowerCase();
  if (MOVIMIENTO[key]) {
    teclasFisicas.delete(key);
    if (!accionPresionada(MOVIMIENTO[key])) enviarInput('keyup', MOVIMIENTO[key]);
  }
  if (key === ' ') disparoHeld = false;
});

// Si la ventana pierde el foco con una tecla apretada, nunca llega el keyup:
// soltar todo para que la nave no quede acelerando/girando sola.
function soltarTodo() {
  teclasFisicas.clear();
  disparoHeld = false;
  ['izq', 'der', 'arriba', 'abajo'].forEach(t => enviarInput('keyup', t));
}
window.addEventListener('blur', soltarTodo);
document.addEventListener('visibilitychange', () => { if (document.hidden) soltarTodo(); });

/*
==============================================================================
JOYSTICK MÓVIL VINTAGE — envía inputs igual que el teclado
==============================================================================
*/
(function iniciarJoystick() {
  const controls = $('mobile-controls');
  const zone     = $('joystick-zone');
  const base     = $('joystick-base');
  const knob     = $('joystick-knob');
  const btnFire  = $('btn-fire');

  const MAX_DIST = 38;
  const UMBRAL   = 0.30;

  let touchActivo = null;
  let baseCenter  = { x: 0, y: 0 };
  const NEUTRO    = { izq: false, der: false, arriba: false, abajo: false };
  let estadoPrev  = { ...NEUTRO };

  // 8 direcciones en pantalla (x → derecha, y → abajo), en sentido horario desde la derecha
  const DIRS       = [[1, 0], [1, 1], [0, 1], [-1, 1], [-1, 0], [-1, -1], [0, -1], [1, -1]];
  const HISTERESIS = 0.12;      // evita parpadeo entre direcciones justo en el borde del sector
  let sector       = null;

  function estadoDeSector(s) {
    const [x, y] = DIRS[s];
    return { izq: x < 0, der: x > 0, arriba: y < 0, abajo: y > 0 };
  }

  /** Convierte el desplazamiento del knob en una de las 8 direcciones (o neutro). */
  function direccion8(dx, dy, dist) {
    if (dist / MAX_DIST < UMBRAL) { sector = null; return { ...NEUTRO }; }   // zona muerta

    const pos = Math.atan2(dy, dx) / (Math.PI / 4);        // ángulo en unidades de sector (−4…4)
    if (sector !== null) {
      let d = Math.abs(pos - sector) % 8;
      if (d > 4) d = 8 - d;
      if (d < 0.5 + HISTERESIS) return estadoDeSector(sector);   // sigue en la dirección actual
    }
    sector = ((Math.round(pos) % 8) + 8) % 8;
    return estadoDeSector(sector);
  }

  function resetKnob() {
    knob.style.left      = '50%';
    knob.style.top       = '50%';
    knob.style.transform = 'translate(-50%, -50%)';
  }
  resetKnob();

  function getCenterOfBase() {
    const r = base.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  }

  function moverKnob(tx, ty) {
    const dx    = tx - baseCenter.x;
    const dy    = ty - baseCenter.y;
    const dist  = Math.sqrt(dx * dx + dy * dy);
    const ang   = Math.atan2(dy, dx);
    const cDist = Math.min(dist, MAX_DIST);

    knob.style.left      = `calc(50% + ${Math.cos(ang) * cDist}px)`;
    knob.style.top       = `calc(50% + ${Math.sin(ang) * cDist}px)`;
    knob.style.transform = 'translate(-50%, -50%)';

    aplicarEstadoTactil(direccion8(dx, dy, dist));
  }

  function liberarKnob() {
    touchActivo = null;
    resetKnob();
    sector = null;
    aplicarEstadoTactil({ ...NEUTRO });
  }

  function aplicarEstadoTactil(nuevo) {
    if (!juegoIniciado) return;
    ['izq', 'der', 'arriba', 'abajo'].forEach(tecla => {
      if (nuevo[tecla] === estadoPrev[tecla]) return;
      enviarInput(nuevo[tecla] ? 'keydown' : 'keyup', tecla);
    });
    estadoPrev = { ...nuevo };
  }

  zone.addEventListener('touchstart', e => {
    e.preventDefault();
    if (touchActivo !== null) return;
    const t = e.changedTouches[0];
    touchActivo = t.identifier;
    baseCenter  = getCenterOfBase();
    moverKnob(t.clientX, t.clientY);
  }, { passive: false });

  zone.addEventListener('touchmove', e => {
    e.preventDefault();
    for (const t of e.changedTouches) {
      if (t.identifier === touchActivo) { moverKnob(t.clientX, t.clientY); break; }
    }
  }, { passive: false });

  zone.addEventListener('touchend', e => {
    for (const t of e.changedTouches) {
      if (t.identifier === touchActivo) { liberarKnob(); break; }
    }
  });
  zone.addEventListener('touchcancel', liberarKnob);

  const tocar = (btn, tecla) => btn.addEventListener('touchstart', e => {
    e.preventDefault();
    enviarInput('keydown', tecla);
  }, { passive: false });
  // Botón de disparo: mantenerlo apretado = fuego continuo
  btnFire.addEventListener('touchstart', e => { e.preventDefault(); disparoHeld = true; enviarInput('keydown', 'disparar'); }, { passive: false });
  const soltarFuego = () => { disparoHeld = false; };
  btnFire.addEventListener('touchend', soltarFuego, { passive: true });
  btnFire.addEventListener('touchcancel', soltarFuego, { passive: true });
  tocar($('btn-special'), 'especial');
  tocar($('btn-swap'), 'cambiar_especial');

  window.addEventListener('touchstart', function mostrarControles() {
    controls.style.display = 'flex';
    window.removeEventListener('touchstart', mostrarControles);
  }, { once: true, passive: true });
})();