/*
==============================================================================
SKINS — para cambiar las naves, edita SOLO este arreglo.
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
      stats: { velocidad: 4.5, velDisparo: 12, cadencia: 200, vida: 6, danio: 1,
               especial: { tipo: 'escopeta', nombre: 'Escopeta', desc: 'Abanico de perdigones a corto alcance: pega fuerte de cerca.',
                           carga: 7000, perdigones: 7, apertura: 36, alcance: 420, danio: 2,
                           sprite: 'bullet.png', icono: 'bullet_a.png' } } },
    // Prototype — láser: ágil y proyectil rapidísimo, pero frágil. Dos especiales (Q cambia):
    //   1) Láser: rayo instantáneo que da la vuelta por los bordes
    //   2) Proyectil láser: lo mismo pero viaja y dura mucho más; a cambio la nave se queda quieta un momento
    { nombre: 'Prototype',  nave: 'laser_ship.png',  destruida: 'laser_ship_d.png',  fuego: 'destello_verde.png', disparo: 'laser.png',  color: '#6200ff', disparoTam: 80,
      stats: { velocidad: 5.6, velDisparo: 18, cadencia: 140, vida: 4, danio: 1,
               especiales: [
                 { tipo: 'laser', nombre: 'Láser', desc: 'Rayo larguísimo: al salirse de la pantalla reaparece del otro lado.',
                   carga: 9000, largo: 1700, ancho: 28, duracion: 350, danio: 2,
                   sprite: 'rayo_laser.png', icono: 'laser_a.png' },
                 { tipo: 'proyectil_laser', nombre: 'Proyectil láser', desc: 'Una bola de energía que atraviesa la pantalla una y otra vez durante varios segundos. Disparándola no te puedes mover.',
                   carga: 10000, velocidad: 10, duracion: 10000, danio: 2, radioImpacto: 70, escala: 1.6, inmovil: 800,
                   sprite: 'proyectil_laser.png', tam: 128, icono: 'laser_a.png' },
               ] } },
    // Toxic Worm — cohete: lenta y resistente, proyectil lento pero pega doble. Especial: nube tóxica
    { nombre: 'Toxic Worm', nave: 'rocket_ship.png', destruida: 'rocket_ship_d.png', fuego: 'destello_rosa.png',  disparo: 'rocket.png', color: '#ff4fa8', disparoTam: 80,
      stats: { velocidad: 3.6, velDisparo: 8,  cadencia: 600, vida: 6, danio: 2,
               especial: { tipo: 'nube', nombre: 'Nube tóxica', desc: 'Deja una nube (hasta 3 a la vez) que ralentiza y envenena al rival que entre.',
                           carga: 5000, maxNubes: 3, radio: 110, duracion: 60000, danio: 1, intervalo: 800, lentitud: 0.7,
                           sprite: 'nube_toxica.png', icono: 'rocket_a.png' } } },
  ];
}));