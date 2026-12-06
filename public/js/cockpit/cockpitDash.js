// Probe\public\js\cockpit\cockpitDash.js
// Author: LOPEZ Alban
// License: AGPL
// Project: https://probe.lpz.ovh/
//
// =====================================================================
//  Tableau de bord par défaut du cockpit : doubles jauges
// =====================================================================
//
//  Vue d'ensemble de la zone d'analyse (aucune sélection) : toute la zone
//  est occupée par une grille de cartes, une par grandeur (température,
//  humidité, soleil…). Chaque carte regroupe DEUX capteurs liés sur une
//  double jauge :
//    - arc extérieur = 1er capteur, arc intérieur = 2e capteur ;
//    - bande pâle  = plage minimum – maximum sur la période choisie ;
//    - arc vif     = valeur actuelle, tracé DEPUIS LE ZÉRO, avec un point au bout :
//        · grandeur positive (pluie, humidité, pression…) : zéro au début de l'arc ;
//        · grandeur signée (température…) : zéro au milieu, en haut (repère blanc),
//          l'arc part vers la droite si la valeur est positive, vers la gauche sinon ;
//    - au centre   = icône d'identification de la grandeur ;
//    - à droite    = les deux lectures (libellé, valeur, unité).
//  Un clic sur la carte ouvre le graphique de comparaison de ses capteurs.
//  Les deux arcs partagent la même échelle quand leurs unités sont égales
//  (ex. températures intérieure et extérieure), sinon chacun a la sienne.
// =====================================================================

(function (global) {
    'use strict';

    /** @type {number} angle de départ et étendue des arcs (radians) : 270° ouverts vers le bas */
    const A0 = -0.75 * Math.PI, SPAN = 1.5 * Math.PI;

    /** @type {{r:number, w:number}[]} rayon et épaisseur de l'arc extérieur puis intérieur (unités du viewBox) */
    const RINGS = [{ r: 50, w: 7 }, { r: 38, w: 7 }];

    /** @type {Object<string,string>} icônes (tracés SVG dans une boîte 24 × 24, en traits) */
    const ICONS = {
        thermo: 'M10 4a2 2 0 0 1 4 0v9.2a4.2 4.2 0 1 1-4 0Z M12 9v7',
        drop: 'M12 3.5C15.6 8 18 11.2 18 14.5a6 6 0 0 1-12 0C6 11.2 8.4 8 12 3.5Z',
        sun: 'M12 8.2a3.8 3.8 0 1 0 0 7.6a3.8 3.8 0 1 0 0-7.6Z M12 2.5v2.6 M12 18.9v2.6 M2.5 12h2.6 M18.9 12h2.6 M5.3 5.3l1.8 1.8 M16.9 16.9l1.8 1.8 M5.3 18.7l1.8-1.8 M16.9 7.1l1.8-1.8',
        wind: 'M3 9h11a3 3 0 1 0-3-3 M3 15h15a3 3 0 1 1-3 3 M3 12h7',
        rain: 'M7 14.5a4 4 0 0 1 .4-8 5 5 0 0 1 9.6 1.4 3.4 3.4 0 0 1 0 6.6Z M8.5 17.5l-1 2.5 M12.5 17.5l-1 2.5 M16.5 17.5l-1 2.5',
        gauge: 'M4.5 16a7.5 7.5 0 1 1 15 0 M12 16l3.5-4.5 M4.5 19.5h15',
        battery: 'M3 8h15v8H3Z M18 10.5h2.5v3H18 M5.5 10.5h6v3h-6Z',
        plant: 'M12 20.5v-8 M12 12.5C8 12.5 6 9.5 6 5.5c4 0 6 3 6 7Z M12 14.5c3 0 5-2 5-5-3 0-5 2-5 5Z M4 20.5h16',
        flame: 'M12 3c1 4 5 5.2 5 10a5 5 0 0 1-10 0c0-3 2-4 2-7 1 1.2 2 2 3 3Z',
        panel: 'M3.5 18l3-10h11l3 10Z M8.5 8l-1 10 M15.5 8l1 10 M5 13h14',
        vapor: 'M12 20.5c-3 0-5-2-5-5 0-3 5-9 5-9s5 6 5 9c0 3-2 5-5 5Z M7 3.5c0 1 1 1 1 2s-1 1-1 2 M17 3.5c0 1 1 1 1 2s-1 1-1 2',
        air: 'M7.5 10a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5Z M16 9a3 3 0 1 0 0-6 3 3 0 0 0 0 6Z M12 20a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7Z',
        star: 'M12 3.5l2.4 5.6 6 .5-4.6 3.9 1.4 5.9L12 16.3l-5.2 3.1 1.4-5.9-4.6-3.9 6-.5Z',
        dot: 'M12 7a5 5 0 1 0 0 10 5 5 0 0 0 0-10Z'
    };

    /**
     * @typedef {Object} DashArc
     * Un capteur d'une carte.
     * @property {string} key    clé capteur (renvoyée au clic)
     * @property {string} label  libellé court (ex. « Extérieure »)
     * @property {number} value  valeur actuelle (unité utilisateur)
     * @property {string} text   valeur formatée
     * @property {string} unit   unité
     * @property {number} lo     bas de l'échelle de l'arc
     * @property {number} hi     haut de l'échelle de l'arc
     * @property {number|null} rlo minimum sur la période (null : inconnu)
     * @property {number|null} rhi maximum sur la période
     * @property {string} color  couleur de l'arc
     */

    /**
     * @typedef {Object} DashCard
     * Une carte : une grandeur, une ou deux jauges.
     * @property {string} id     identifiant
     * @property {string} title  titre (ex. « Température »)
     * @property {string} icon   nom d'icône (voir ICONS)
     * @property {string} period libellé de la période des plages min / max (infobulles)
     * @property {DashArc[]} arcs 1 ou 2 capteurs (extérieur d'abord)
     */

    /**
     * Angle d'une valeur sur un arc.
     * @param {DashArc} a capteur @param {number} v valeur @returns {number} angle (radians)
     */
    function angleOf(a, v) {
        /** @type {number} position relative bornée 0..1 */
        const k = a.hi > a.lo ? Math.max(0, Math.min(1, (v - a.lo) / (a.hi - a.lo))) : 0;
        return A0 + k * SPAN;
    }

    /**
     * Angle du zéro d'un arc (point de départ de l'arc de valeur) : début de l'arc si l'échelle commence à 0,
     * milieu en haut si elle est symétrique.
     * @param {DashArc} a capteur @returns {number} angle (radians)
     */
    function zeroOf(a) { return angleOf(a, 0); }

    /**
     * Construit le tableau dans un conteneur.
     * @param {HTMLElement} el conteneur (vidé)
     * @param {DashCard[]} cards cartes
     * @param {function(DashCard):void} onPick appelée au clic sur une carte (avec ses valeurs à jour)
     * @returns {{update:function(DashCard[]):void, play:function():void}} mise à jour des valeurs, animation d'apparition
     */
    function build(el, cards, onPick) {
        el.innerHTML = '';
        /** @type {Object<string, {card:DashCard, node:HTMLElement, arcs:Object[]}>} cartes construites, par id */
        const built = {};
        cards.forEach(function (card, ci) {
            /** @type {HTMLElement} carte */
            const node = document.createElement('div');
            node.className = 'cp-gcard';
            node.style.setProperty('--i', ci);
            node.title = card.arcs.length > 1 ? 'Clic : comparer ' + card.arcs.map(function (a) { return a.label; }).join(' et ') : 'Clic : analyser';
            node.addEventListener('click', function () { onPick(built[card.id].card); });
            // Titre en haut ; dessous, la double jauge à gauche et les deux lectures à droite
            node.innerHTML = '<div class="cp-gcard-head"></div><svg class="cp-gcard-svg" viewBox="-60 -58 120 106" preserveAspectRatio="xMidYMid meet"></svg><div class="cp-gcard-rows"></div>';
            node.querySelector('.cp-gcard-head').textContent = card.title;
            el.appendChild(node);
            /** @type {Object} sélection D3 du <svg> */
            const svg = d3.select(node.querySelector('svg'));
            /** @type {Object[]} arcs construits */
            const arcs = card.arcs.map(function (a, ai) {
                /** @type {{r:number, w:number}} anneau */
                const ring = RINGS[ai];
                /** @type {function} générateur d'arc de l'anneau */
                const gen = d3.arc().innerRadius(ring.r - ring.w / 2).outerRadius(ring.r + ring.w / 2).cornerRadius(ring.w / 2);
                /** @type {Object} groupe de l'arc */
                const g = svg.append('g').attr('class', 'cp-garc');
                g.append('path').attr('class', 'cp-garc-track').attr('d', gen({ startAngle: A0, endAngle: A0 + SPAN }));
                /** @type {Object} repère du zéro (affiché seulement quand il est au milieu de l'arc) */
                const zero = g.append('line').attr('class', 'cp-garc-zero');
                /** @type {Object} plage min – max de la période */
                const band = g.append('path').attr('class', 'cp-garc-band').attr('fill', a.color);
                /** @type {Object} arc de la valeur actuelle */
                const val = g.append('path').attr('class', 'cp-garc-val').attr('fill', a.color);
                /** @type {Object} point au bout de la valeur */
                const knob = g.append('circle').attr('r', ring.w / 2 + 1.2).attr('fill', '#fff').attr('stroke', a.color).attr('stroke-width', 1.5);
                /** @type {Object} infobulle */
                const tip = g.append('title');
                return { gen: gen, ring: ring, band: band, val: val, knob: knob, tip: tip, zero: zero, a: a, shown: zeroOf(a) };
            });
            // Icône d'identification au centre
            svg.append('path').attr('class', 'cp-gcard-icon').attr('d', ICONS[card.icon] || ICONS.dot)
                .attr('transform', 'translate(-13,-15) scale(1.08)');
            // Lectures sous la jauge (une ligne par capteur)
            /** @type {HTMLElement} lignes */
            const rows = node.querySelector('.cp-gcard-rows');
            card.arcs.forEach(function (a) {
                /** @type {HTMLElement} ligne */
                const row = document.createElement('div');
                row.className = 'cp-grow';
                row.innerHTML = '<i></i><span></span><em><b></b><small></small></em>';
                row.querySelector('i').style.background = a.color;
                row.querySelector('span').textContent = a.label;
                rows.appendChild(row);
            });
            built[card.id] = { card: card, node: node, arcs: arcs };
            paint(built[card.id], card, false);
        });

        /**
         * Dessine une carte avec ses valeurs (avec ou sans transition).
         * @param {Object} b carte construite @param {DashCard} card nouvelles valeurs @param {boolean} animate
         * @returns {void}
         */
        function paint(b, card, animate) {
            b.card = card;
            card.arcs.forEach(function (a, ai) {
                /** @type {Object} arc construit */
                const o = b.arcs[ai];
                if (!o) return;
                o.a = a;
                // Plage de la période
                if (a.rlo !== null && a.rhi !== null && isFinite(a.rlo) && isFinite(a.rhi)) {
                    /** @type {number} angles de la plage (au moins un trait visible) */
                    const s = angleOf(a, a.rlo), e = Math.max(angleOf(a, a.rhi), s + 0.02);
                    o.band.attr('d', o.gen({ startAngle: s, endAngle: e })).style('display', null);
                } else o.band.style('display', 'none');
                /** @type {number} angle du zéro */
                const az = zeroOf(a);
                // Repère du zéro : trait blanc en travers de l'anneau, seulement s'il n'est pas au début de l'arc
                if (az > A0 + 0.01 && az < A0 + SPAN - 0.01) {
                    o.zero.style('display', null)
                        .attr('x1', Math.sin(az) * (o.ring.r - o.ring.w / 2 - 1.5)).attr('y1', -Math.cos(az) * (o.ring.r - o.ring.w / 2 - 1.5))
                        .attr('x2', Math.sin(az) * (o.ring.r + o.ring.w / 2 + 1.5)).attr('y2', -Math.cos(az) * (o.ring.r + o.ring.w / 2 + 1.5));
                } else o.zero.style('display', 'none');
                /** @type {number} angle visé par la valeur */
                const target = angleOf(a, a.value);
                /** @type {function(number):void} dessine l'arc de valeur du zéro jusqu'à un angle (vers la droite ou la gauche) */
                const draw = function (ang) {
                    o.val.attr('d', o.gen({ startAngle: Math.min(az, ang), endAngle: Math.max(az + 0.001, ang) }));
                    o.knob.attr('cx', Math.sin(ang) * o.ring.r).attr('cy', -Math.cos(ang) * o.ring.r);
                    o.shown = ang;
                };
                if (animate) {
                    /** @type {number} angle de départ de la transition */
                    const from = o.shown;
                    o.val.interrupt().transition().duration(1100).ease(d3.easeCubicOut)
                        .tween('arc', function () { return function (t) { draw(from + (target - from) * t); }; });
                } else draw(target);
                o.tip.text(a.label + ' : ' + a.text + ' ' + a.unit +
                    (a.rlo !== null && a.rhi !== null ? '\nmin ' + CockpitCharts.nf(a.rlo) + ' · max ' + CockpitCharts.nf(a.rhi) + ' (' + card.period + ')' : ''));
                /** @type {HTMLElement} ligne de lecture */
                const row = b.node.querySelectorAll('.cp-grow')[ai];
                /** @type {HTMLElement} valeur */
                const vb = row.querySelector('b');
                if (vb.textContent && vb.textContent !== a.text) {
                    // Valeur changée : petit éclair (montée ambre, descente verte)
                    row.classList.remove('up', 'down');
                    void row.offsetWidth;
                    row.classList.add(Number(a.value) > Number(row.dataset.v) ? 'up' : 'down');
                }
                vb.textContent = a.text;
                row.dataset.v = a.value;
                row.querySelector('small').textContent = a.unit;
            });
        }

        return {
            /**
             * Met à jour les valeurs (mêmes cartes) avec transition ; une carte inconnue est ignorée.
             * @param {DashCard[]} next cartes à jour @returns {void}
             */
            update: function (next) {
                next.forEach(function (card) { if (built[card.id]) paint(built[card.id], card, true); });
            },
            /** Animation d'apparition : cartes en cascade, arcs qui se remplissent. @returns {void} */
            play: function () {
                el.classList.remove('play');
                void el.offsetWidth;
                el.classList.add('play');
                Object.keys(built).forEach(function (id) {
                    /** @type {Object} carte construite */
                    const b = built[id];
                    b.arcs.forEach(function (o) { o.shown = zeroOf(o.a); });
                    setTimeout(function () { paint(b, b.card, true); }, 150 + Number(b.node.style.getPropertyValue('--i')) * 70);
                });
            }
        };
    }

    global.CockpitDash = { build: build, ICONS: ICONS };
})(window);
