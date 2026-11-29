/*
==============================================================================
SKINS — para cambiar las naves, edita SOLO este arreglo.
==============================================================================
Lo leen los DOS lados:
  · el CLIENTE (script.js): sprites, colores, selector del lobby
  · el SERVIDOR (server.js): los `stats`, que usa la simulación
Por eso vive en un archivo aparte. Funciona en el navegador (window.ArenaSkins)
y en Node (require).

  color: tono con el que esa nave tiñe el fluido al moverse
  disparoTam: (opcional, 80 por defecto) lado mayor del sprite del proyectil en px
  especialNombre / especialDesc: texto del disparo cargado (lobby y HUD)
  stats: (opcional) lo que no pongas toma el valor de STATS_BASE (arena-core.js)
     velocidad  → px por tick al moverse (4.5 ≈ 270 px/s)
     velDisparo → px por tick del proyectil
     cadencia   → ms mínimos entre disparos (menos = dispara más rápido)
     vida       → corazones
     danio      → corazones que quita cada proyectil
     especial   → disparo cargado (se lanza con E / Shift / botón "spec"):
        tipo   → 'escopeta' | 'laser' | 'nube'   (se implementan en arena-core.js)
        carga  → ms que tarda en llenarse la barra
        + parámetros de cada tipo:
          escopeta: perdigones, apertura (grados), alcance (px), danio
          laser:    largo (px, da la vuelta por los bordes), ancho (px), duracion (ms), danio
          nube:     radio (px), duracion (ms), danio, intervalo (ms entre mordidas), lentitud (0-1)
==============================================================================
*/
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.ArenaSkins = factory();
}(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  return [
    // Atom — fusil: equilibrada. Especial: escopeta (abanico de perdigones, corto alcance)
    { nombre: 'Atom',       nave: 'riffle_ship.png', destruida: 'riffle_ship_d.png', fuego: 'destello.png',       disparo: 'bullet.png', color: '#ff9a1f', disparoTam: 80,
      especialNombre: 'Escopeta', especialDesc: 'Abanico de perdigones a corto alcance: pega fuerte de cerca.',
      stats: { velocidad: 4.5, velDisparo: 12, cadencia: 200, vida: 3, danio: 1,
               especial: { tipo: 'escopeta', carga: 7000, perdigones: 7, apertura: 36, alcance: 420, danio: 2 } } },
    // Prototype — láser: ágil y proyectil rapidísimo, pero frágil. Especial: rayo que da la vuelta por los bordes
    { nombre: 'Prototype',  nave: 'laser_ship.png',  destruida: 'laser_ship_d.png',  fuego: 'destello_verde.png', disparo: 'laser.png',  color: '#6200ff', disparoTam: 80,
      especialNombre: 'Láser', especialDesc: 'Rayo larguísimo: al salirse de la pantalla reaparece del otro lado.',
      stats: { velocidad: 5.6, velDisparo: 18, cadencia: 140, vida: 2, danio: 1,
               especial: { tipo: 'laser', carga: 9000, largo: 1700, ancho: 28, duracion: 350, danio: 2 } } },
    // Toxic Worm — cohete: lenta y resistente, proyectil lento pero pega doble. Especial: nube tóxica
    { nombre: 'Toxic Worm', nave: 'rocket_ship.png', destruida: 'rocket_ship_d.png', fuego: 'destello_rosa.png',  disparo: 'rocket.png', color: '#ff4fa8', disparoTam: 80,
      especialNombre: 'Nube tóxica', especialDesc: 'Deja una nube que ralentiza y envenena al rival que entre.',
      stats: { velocidad: 3.6, velDisparo: 8,  cadencia: 600, vida: 4, danio: 2,
               especial: { tipo: 'nube', carga: 10000, radio: 110, duracion: 6000, danio: 1, intervalo: 800, lentitud: 0.55 } } },
  ];
}));