// Probe\public\js\cockpit\cockpitCharts.js
// Author: LOPEZ Alban
// License: AGPL
// Project: https://probe.lpz.ovh/
//
// =====================================================================
//  Graphiques D3 du cockpit (style « hologramme » néon)
// =====================================================================
//
//  Inspirés des graphiques déjà présents dans Probe :
//    - miniPlot.js : courbe + écart à la veille (zones ambre = plus haut que la
//      veille, vertes = plus bas), prévisions en magenta, axe Y à droite ;
//    - Wind.js     : rose des vents (fréquence par secteur, couleur = vitesse)
//      et vecteurs de vent dans le temps ;
//    - neonRose.js : cadran néon direction vent / rafale ;
//    - dashboard.html : jauges en arc (CPU / mémoire).
//
//  Chaque fonction de dessin reçoit un élément conteneur (déjà dimensionné) et
//  des données prêtes (voir cockpitData.js) et renvoie un objet Chart :
//    play() : rejoue l'animation d'apparition (appelé quand la slide devient visible)
//    show() : affiche l'état final sans animation (slides en perspective sur les côtés)
//  Le dessin est entièrement refait à chaque appel (redimensionnement compris).
// =====================================================================

(function (global) {
    'use strict';

    /**
     * Couleurs néon communes.
     * @type {Object<string,string>}
     */
    const COL = {
        cyan: '#00e5ff',
        magenta: '#ff2fa8',
        amber: '#ffb347',
        green: '#39ff14',
        violet: '#a879ff',
        blue: '#4d9bff',
        white: '#e8f7ff',
        text: 'rgba(170, 235, 255, 0.78)',
        dim: 'rgba(0, 229, 255, 0.35)',
        grid: 'rgba(0, 229, 255, 0.09)'
    };
    /** @type {string[]} couleurs successives des séries comparées */
    const PALETTE = [COL.cyan, COL.amber, COL.magenta, COL.green, COL.violet, COL.blue];
    /** @type {number} compteur pour des identifiants SVG uniques (filtres, dégradés, découpes) */
    let uid = 0;

    /**
     * Identifiant SVG unique.
     * @param {string} p préfixe @returns {string}
     */
    function nid(p) { return 'cp-' + p + '-' + (++uid); }

    /**
     * Locale française de D3 pour les dates des axes.
     * @type {Object}
     */
    const FR = d3.timeFormatLocale({
        dateTime: '%A %e %B %Y à %X', date: '%d/%m/%Y', time: '%H:%M:%S', periods: ['', ''],
        days: ['dimanche', 'lundi', 'mardi', 'mercredi', 'jeudi', 'vendredi', 'samedi'],
        shortDays: ['dim.', 'lun.', 'mar.', 'mer.', 'jeu.', 'ven.', 'sam.'],
        months: ['janvier', 'février', 'mars', 'avril', 'mai', 'juin', 'juillet', 'août', 'septembre', 'octobre', 'novembre', 'décembre'],
        shortMonths: ['janv.', 'févr.', 'mars', 'avr.', 'mai', 'juin', 'juil.', 'août', 'sept.', 'oct.', 'nov.', 'déc.']
    });
    /** @type {function(Date):string} formats de date courts */
    const fHour = FR.format('%H:%M'), fDay = FR.format('%a %d'), fMonth = FR.format('%b %Y'), fFull = FR.format('%a %d %b %H:%M');

    /**
     * Format de graduation temporelle adaptatif (heures, jours ou mois).
     * @param {Date} d @returns {string}
     */
    function timeTick(d) {
        if (d3.timeDay(d) < d) return fHour(d);
        if (d3.timeMonth(d) < d) return fDay(d);
        return fMonth(d);
    }

    /**
     * Formate une valeur numérique avec un nombre de décimales adapté à sa grandeur.
     * @param {*} v valeur @returns {string} texte affichable ("--" si non numérique)
     */
    function nf(v) {
        if (typeof v !== 'number' || !isFinite(v)) return v === null || v === undefined ? '--' : String(v);
        /** @type {number} grandeur */
        const a = Math.abs(v);
        return v.toFixed(a >= 1000 ? 0 : a >= 1 || a === 0 ? 1 : 2);
    }

    /**
     * Prépare un conteneur : vide, crée le <svg> à sa taille, un filtre de lueur et
     * renvoie les éléments utiles.
     * @param {HTMLElement} el conteneur
     * @returns {{svg:Object, defs:Object, w:number, h:number, glow:string, soft:string}} sélections D3 et url() des filtres
     */
    function frame(el) {
        el.innerHTML = '';
        /** @type {number} taille utile (px) */
        const w = Math.max(120, el.clientWidth || 600), h = Math.max(80, el.clientHeight || 300);
        /** @type {Object} sélection D3 du <svg> */
        const svg = d3.select(el).append('svg')
            .attr('class', 'cp-chart')
            .attr('viewBox', '0 0 ' + w + ' ' + h)
            .attr('width', '100%').attr('height', '100%')
            .attr('preserveAspectRatio', 'xMidYMid meet');
        /** @type {Object} définitions (filtres, dégradés, découpes) */
        const defs = svg.append('defs');
        /** @type {string} identifiants des filtres de lueur forte / douce */
        const g1 = nid('glow'), g2 = nid('soft');
        [[g1, 2.6], [g2, 6]].forEach(function (f) {
            /** @type {Object} filtre */
            const flt = defs.append('filter').attr('id', f[0]).attr('x', '-30%').attr('y', '-30%').attr('width', '160%').attr('height', '160%');
            flt.append('feGaussianBlur').attr('stdDeviation', f[1]).attr('result', 'b');
            /** @type {Object} fusion flou + original */
            const m = flt.append('feMerge');
            m.append('feMergeNode').attr('in', 'b');
            m.append('feMergeNode').attr('in', 'SourceGraphic');
        });
        return { svg: svg, defs: defs, w: w, h: h, glow: 'url(#' + g1 + ')', soft: 'url(#' + g2 + ')' };
    }

    /**
     * Message centré quand il n'y a rien à tracer.
     * @param {HTMLElement} el conteneur @param {string} msg texte
     * @returns {Chart} graphique vide
     */
    function empty(el, msg) {
        el.innerHTML = '<div class="cp-empty"><span>' + (msg || 'AUCUNE DONNÉE') + '</span></div>';
        return { play: function () { }, show: function () { } };
    }

    /**
     * Dégradé vertical (haut → bas) pour remplir une aire.
     * @param {Object} defs @param {string} color couleur @param {number} top opacité en haut
     * @returns {string} url() du dégradé
     */
    function vGradient(defs, color, top) {
        /** @type {string} identifiant */
        const id = nid('vg');
        /** @type {Object} dégradé */
        const g = defs.append('linearGradient').attr('id', id).attr('x1', 0).attr('y1', 0).attr('x2', 0).attr('y2', 1);
        g.append('stop').attr('offset', '0%').attr('stop-color', color).attr('stop-opacity', top);
        g.append('stop').attr('offset', '100%').attr('stop-color', color).attr('stop-opacity', 0);
        return 'url(#' + id + ')';
    }

    /**
     * Valeur d'une série à une date, par interpolation linéaire entre les 2 points voisins.
     * @param {{date:Date,value:number}[]} pts points triés @param {number} t instant (ms)
     * @returns {number|null} null hors de la série
     */
    function valueAt(pts, t) {
        /** @type {number} index du premier point postérieur */
        const i = d3.bisector(function (p) { return p.date; }).left(pts, new Date(t));
        if (i <= 0 || i >= pts.length) return null;
        /** @type {Object} points encadrants */
        const a = pts[i - 1], b = pts[i];
        /** @type {number} position relative */
        const k = (t - a.date) / ((b.date - a.date) || 1);
        return a.value + (b.value - a.value) * k;
    }

    /**
     * Ajoute un réticule de survol (ligne verticale + étiquette) sur une zone de tracé.
     * @param {Object} g groupe D3 de la zone de tracé
     * @param {number} iw @param {number} ih taille de la zone (px)
     * @param {Object} x échelle temporelle
     * @param {function(Date):{y:number,color:string,text:string}[]} probe valeurs à afficher pour une date
     * @returns {void}
     */
    function crosshair(g, iw, ih, x, probe) {
        /** @type {Object} groupe du réticule (caché hors survol) */
        const cg = g.append('g').attr('class', 'cp-cross').style('display', 'none');
        cg.append('line').attr('y1', 0).attr('y2', ih).attr('stroke', COL.white).attr('stroke-opacity', 0.35).attr('stroke-dasharray', '2 3');
        /** @type {Object} étiquette */
        const box = cg.append('g');
        box.append('rect').attr('rx', 3).attr('fill', 'rgba(2, 12, 20, 0.88)').attr('stroke', COL.dim);
        /** @type {Object} groupe des points sur les courbes */
        const dots = cg.append('g');
        g.append('rect').attr('width', iw).attr('height', ih).attr('fill', 'transparent')
            .on('pointerleave', function () { cg.style('display', 'none'); })
            .on('pointermove', function (ev) {
                /** @type {number} abscisse du pointeur */
                const px = d3.pointer(ev)[0];
                /** @type {Date} date pointée */
                const d = x.invert(px);
                /** @type {{y:number,color:string,text:string}[]} valeurs pointées */
                const vals = probe(d).filter(function (v) { return v && isFinite(v.y); });
                if (!vals.length) { cg.style('display', 'none'); return; }
                cg.style('display', null);
                cg.select('line').attr('x1', px).attr('x2', px);
                dots.selectAll('circle').data(vals).join('circle').attr('cx', px).attr('cy', function (v) { return v.y; })
                    .attr('r', 3.5).attr('fill', function (v) { return v.color; }).attr('stroke', '#000');
                /** @type {string[]} lignes de texte */
                const lines = [fFull(d)].concat(vals.map(function (v) { return v.text; }));
                box.selectAll('text').data(lines).join('text').attr('x', 8).attr('y', function (_, i) { return 15 + i * 14; })
                    .attr('fill', function (_, i) { return i ? vals[i - 1].color : COL.text; }).attr('font-size', 11).text(function (t) { return t; });
                /** @type {number} largeur de l'étiquette */
                const bw = 16 + d3.max(lines, function (t) { return t.length; }) * 6.4, bh = 8 + lines.length * 14;
                box.select('rect').attr('width', bw).attr('height', bh);
                box.attr('transform', 'translate(' + (px + bw + 12 > iw ? px - bw - 10 : px + 10) + ',' + 4 + ')');
            });
    }

    /**
     * Rideau de révélation gauche → droite (découpe animée) + ligne de balayage lumineuse.
     * @param {Object} defs @param {Object} g groupe de tracé @param {number} iw @param {number} ih
     * @returns {{clip:string, play:function(number):void, show:function():void}}
     */
    function reveal(defs, g, iw, ih) {
        /** @type {string} identifiant de la découpe */
        const id = nid('clip');
        /** @type {Object} rectangle de découpe */
        const rect = defs.append('clipPath').attr('id', id).append('rect').attr('x', -4).attr('y', -20).attr('height', ih + 40).attr('width', iw + 8);
        /** @type {Object} ligne de balayage */
        const scan = g.append('line').attr('y1', -6).attr('y2', ih + 6).attr('stroke', COL.cyan).attr('stroke-width', 2)
            .attr('opacity', 0).style('filter', 'drop-shadow(0 0 6px ' + COL.cyan + ')');
        return {
            clip: 'url(#' + id + ')',
            play: function (ms) {
                rect.interrupt().attr('width', 0).transition().duration(ms).ease(d3.easeCubicOut).attr('width', iw + 8);
                scan.interrupt().attr('opacity', 1).attr('x1', 0).attr('x2', 0)
                    .transition().duration(ms).ease(d3.easeCubicOut).attr('x1', iw).attr('x2', iw)
                    .transition().duration(300).attr('opacity', 0);
            },
            show: function () { rect.interrupt().attr('width', iw + 8); scan.interrupt().attr('opacity', 0); }
        };
    }

    /**
     * Fait apparaître des éléments (fondu + léger glissement), en cascade.
     * @param {Object} sel sélection D3 @param {number} delay départ (ms) @param {number} [step=60] décalage entre éléments
     * @returns {void}
     */
    function fadeIn(sel, delay, step) {
        sel.interrupt().style('opacity', 0)
            .transition().delay(function (_, i) { return delay + i * (step || 60); }).duration(450).style('opacity', 1);
    }

    // =================================================================
    //  1. COURBE + ÉCART À LA PÉRIODE PRÉCÉDENTE (inspirée de miniPlot.js)
    // =================================================================

    /**
     * @typedef {Object} Chart
     * @property {function():void} play rejoue l'animation d'apparition
     * @property {function():void} show affiche l'état final immédiatement
     */

    /**
     * Courbe d'un capteur sur la période, avec la courbe de la période précédente
     * (veille ou semaine précédente) en fantôme et l'écart coloré entre les deux.
     * @param {HTMLElement} el conteneur
     * @param {{series:Series, domain:Date[], shift:number, shiftLabel:string}} m
     *        série (chargée depuis domain[0] − shift), période affichée, décalage de comparaison (ms)
     * @returns {Chart}
     */
    function line(el, m) {
        /** @type {Series} série */
        const s = m.series;
        /** @type {{date:Date,value:number}[]} points dans la période affichée */
        const pts = s.points.filter(function (p) { return p.date >= m.domain[0] && p.date <= m.domain[1]; });
        if (pts.length < 2) return empty(el, 'AUCUNE DONNÉE SUR LA PÉRIODE');
        /** @type {Object} cadre SVG */
        const F = frame(el);
        /** @type {{t:number,r:number,b:number,l:number}} marges */
        const M = { t: 22, r: 58, b: 24, l: 10 };
        /** @type {number} taille de la zone de tracé */
        const iw = F.w - M.l - M.r, ih = F.h - M.t - M.b;
        /** @type {boolean} cumul de pluie : tracé en escalier, axe depuis 0 */
        const rain = s.measurement === 'rain';
        /** @type {{date:Date,value:number,prev:number|null}[]} points + valeur de la période précédente au même instant */
        const P = pts.map(function (p) { return { date: p.date, value: p.value, prev: valueAt(s.points, p.date.getTime() - m.shift) }; });
        /** @type {number[]} toutes les valeurs visibles (courbe + fantôme) */
        const all = P.map(function (p) { return p.value; }).concat(P.filter(function (p) { return p.prev !== null; }).map(function (p) { return p.prev; }));
        /** @type {Object} échelles */
        const x = d3.scaleTime().domain(m.domain).range([0, iw]);
        const y = d3.scaleLinear().domain(rain ? [0, d3.max(all) || 1] : d3.extent(all)).nice(5).range([ih, 0]);
        /** @type {function} type de courbe */
        const curve = rain ? d3.curveStepAfter : d3.curveMonotoneX;
        /** @type {Object} groupe de tracé */
        const g = F.svg.append('g').attr('transform', 'translate(' + M.l + ',' + M.t + ')');

        // Grille et axes
        /** @type {Object} graduations Y */
        const gy = g.append('g').attr('class', 'cp-axis').attr('transform', 'translate(' + iw + ',0)')
            .call(d3.axisRight(y).ticks(Math.max(3, Math.round(ih / 45))).tickSize(-iw).tickPadding(8).tickFormat(nf));
        /** @type {Object} graduations X */
        const gx = g.append('g').attr('class', 'cp-axis').attr('transform', 'translate(0,' + ih + ')')
            .call(d3.axisBottom(x).ticks(Math.max(3, Math.round(iw / 110))).tickSize(4).tickFormat(timeTick));

        /** @type {Object} révélation animée */
        const R = reveal(F.defs, g, iw, ih);
        /** @type {Object} contenu découpé par le rideau */
        const body = g.append('g').attr('clip-path', R.clip);
        /** @type {{date:Date,value:number,prev:number}[]} points ayant une valeur précédente */
        const D = P.filter(function (p) { return p.prev !== null; });

        if (D.length > 1) {
            // Écart à la période précédente : technique des 2 découpes (au-dessus / au-dessous de la courbe)
            /** @type {string} identifiants des découpes */
            const ca = nid('above'), cb = nid('below');
            F.defs.append('clipPath').attr('id', ca).append('path')
                .attr('d', d3.area().curve(curve).x(function (p) { return x(p.date); }).y0(0).y1(function (p) { return y(p.value); })(D));
            F.defs.append('clipPath').attr('id', cb).append('path')
                .attr('d', d3.area().curve(curve).x(function (p) { return x(p.date); }).y0(ih).y1(function (p) { return y(p.value); })(D));
            /** @type {function} aire entre courbe et fantôme */
            const between = d3.area().curve(curve).x(function (p) { return x(p.date); })
                .y0(function (p) { return y(p.prev); }).y1(function (p) { return y(p.value); });
            body.append('path').attr('d', between(D)).attr('clip-path', 'url(#' + cb + ')')
                .attr('fill', COL.amber).attr('fill-opacity', 0.45);     // plus haut qu'avant
            body.append('path').attr('d', between(D)).attr('clip-path', 'url(#' + ca + ')')
                .attr('fill', COL.green).attr('fill-opacity', 0.35);     // plus bas qu'avant
            body.append('path').attr('fill', 'none').attr('stroke', COL.white).attr('stroke-opacity', 0.35)
                .attr('stroke-dasharray', '3 3').attr('stroke-width', 1)
                .attr('d', d3.line().curve(curve).x(function (p) { return x(p.date); }).y(function (p) { return y(p.prev); })(D));
        } else {
            body.append('path').attr('fill', vGradient(F.defs, COL.cyan, 0.35))
                .attr('d', d3.area().curve(curve).x(function (p) { return x(p.date); }).y0(ih).y1(function (p) { return y(p.value); })(P));
        }

        // Courbe principale : passé en cyan, prévisions (futur) en magenta pointillé
        /** @type {Date} maintenant */
        const now = new Date();
        /** @type {Object[]} passé / futur (le futur repart du dernier point passé) */
        const past = P.filter(function (p) { return p.date <= now; });
        let futur = P.filter(function (p) { return p.date > now; });
        if (past.length && futur.length) futur = [past[past.length - 1]].concat(futur);
        /** @type {function} générateur de ligne */
        const ln = d3.line().curve(curve).x(function (p) { return x(p.date); }).y(function (p) { return y(p.value); });
        body.append('path').attr('d', ln(past)).attr('fill', 'none').attr('stroke', COL.cyan).attr('stroke-width', 2.2).attr('filter', F.glow);
        if (futur.length > 1) {
            body.append('path').attr('d', ln(futur)).attr('fill', 'none').attr('stroke', COL.magenta).attr('stroke-width', 1.6)
                .attr('stroke-dasharray', '5 4').attr('filter', F.glow);
        }
        if (now >= m.domain[0] && now <= m.domain[1]) {
            body.append('line').attr('x1', x(now)).attr('x2', x(now)).attr('y1', 0).attr('y2', ih)
                .attr('stroke', COL.magenta).attr('stroke-opacity', 0.5).attr('stroke-dasharray', '2 4');
        }

        // Repères min / max / dernière valeur
        /** @type {Object} extrêmes */
        const pMin = d3.least(P, function (p) { return p.value; }), pMax = d3.greatest(P, function (p) { return p.value; });
        /** @type {Object} dernier point passé */
        const last = past.length ? past[past.length - 1] : P[P.length - 1];
        /** @type {Object} groupe des repères */
        const marks = g.append('g');
        [[pMax, COL.amber, 'MAX ', -10], [pMin, COL.green, 'MIN ', 18]].forEach(function (k) {
            /** @type {Object} repère */
            const mk = marks.append('g').attr('class', 'cp-mark').attr('transform', 'translate(' + x(k[0].date) + ',' + y(k[0].value) + ')');
            mk.append('circle').attr('r', 3).attr('fill', k[1]);
            mk.append('text').attr('y', k[3]).attr('text-anchor', x(k[0].date) > iw - 60 ? 'end' : x(k[0].date) < 60 ? 'start' : 'middle')
                .attr('fill', k[1]).attr('font-size', 11).text(k[2] + nf(k[0].value) + ' ' + s.unit);
        });
        /** @type {Object} point « dernière valeur » qui pulse */
        const head = marks.append('g').attr('class', 'cp-mark cp-pulse').attr('transform', 'translate(' + x(last.date) + ',' + y(last.value) + ')');
        /** @type {Object} anneau qui pulse (animation SVG native : centrée sur le point quel que soit le navigateur) */
        const ring = head.append('circle').attr('r', 4).attr('fill', 'none').attr('stroke', COL.cyan).attr('stroke-width', 1.5);
        ring.append('animate').attr('attributeName', 'r').attr('values', '4;16').attr('dur', '1.6s').attr('repeatCount', 'indefinite');
        ring.append('animate').attr('attributeName', 'opacity').attr('values', '0.9;0').attr('dur', '1.6s').attr('repeatCount', 'indefinite');
        head.append('circle').attr('r', 3.5).attr('fill', COL.white).attr('filter', F.glow);

        // Légende
        /** @type {Object} légende en haut à gauche */
        const lg = F.svg.append('g').attr('class', 'cp-legend').attr('transform', 'translate(' + (M.l + 4) + ',13)');
        lg.append('text').attr('fill', COL.cyan).text('━ ' + s.label + (s.unit ? ' (' + s.unit + ')' : ''));
        if (D.length > 1) {
            lg.append('text').attr('x', 260).attr('fill', COL.amber).text('▮ > ' + m.shiftLabel);
            lg.append('text').attr('x', 330).attr('fill', COL.green).text('▮ < ' + m.shiftLabel);
        }

        crosshair(g, iw, ih, x, function (d) {
            /** @type {number|null} valeur et valeur précédente au pointeur */
            const v = valueAt(P, d.getTime()), pv = valueAt(s.points, d.getTime() - m.shift);
            return [
                v === null ? null : { y: y(v), color: COL.cyan, text: nf(v) + ' ' + s.unit },
                pv === null ? null : { y: y(pv), color: COL.white, text: m.shiftLabel + ' : ' + nf(pv) + ' ' + s.unit }
            ];
        });

        return {
            play: function () {
                R.play(1500);
                fadeIn(gy.selectAll('.tick'), 0, 70);
                fadeIn(gx.selectAll('.tick'), 150, 70);
                fadeIn(marks.selectAll('.cp-mark'), 1300, 160);
                fadeIn(lg.selectAll('text'), 200, 120);
            },
            show: function () {
                R.show();
                F.svg.selectAll('.tick, .cp-mark, .cp-legend text').interrupt().style('opacity', 1);
            }
        };
    }

    // =================================================================
    //  2. CARTE THERMIQUE HEURE × JOUR
    // =================================================================

    /**
     * Carte thermique : chaque cellule = moyenne du capteur pour une heure d'un jour
     * (ou d'une semaine si la période dépasse 60 jours). Fait ressortir les cycles journaliers.
     * @param {HTMLElement} el conteneur
     * @param {{series:Series, domain:Date[]}} m série et période
     * @returns {Chart}
     */
    function heatmap(el, m) {
        /** @type {Series} série */
        const s = m.series;
        /** @type {{date:Date,value:number}[]} points de la période */
        const pts = s.points.filter(function (p) { return p.date >= m.domain[0] && p.date <= m.domain[1]; });
        if (pts.length < 4) return empty(el, 'PAS ASSEZ DE DONNÉES');
        /** @type {boolean} regroupement par semaine (longues périodes) */
        const weekly = (m.domain[1] - m.domain[0]) > 60 * 864e5;
        /** @type {function(Date):Date} début de la ligne (jour ou semaine) d'une date */
        const rowOf = weekly ? d3.timeMonday.floor : d3.timeDay.floor;
        /** @type {Map<string,{sum:number,n:number,row:Date,hour:number}>} cumul par cellule */
        const cells = new Map();
        pts.forEach(function (p) {
            /** @type {Date} ligne */
            const r = rowOf(p.date);
            /** @type {number} heure locale */
            const hr = p.date.getHours();
            /** @type {string} clé de cellule */
            const k = r.getTime() + '|' + hr;
            /** @type {Object} cumul */
            const c = cells.get(k) || { sum: 0, n: 0, row: r, hour: hr };
            c.sum += p.value; c.n++;
            cells.set(k, c);
        });
        /** @type {{row:Date,hour:number,v:number}[]} cellules moyennées */
        const data = Array.from(cells.values()).map(function (c) { return { row: c.row, hour: c.hour, v: c.sum / c.n }; });
        /** @type {Date[]} lignes triées */
        const rows = Array.from(new Set(data.map(function (d) { return d.row.getTime(); }))).sort(d3.ascending).map(function (t) { return new Date(t); });
        /** @type {Object} cadre SVG */
        const F = frame(el);
        /** @type {Object} marges (légende à droite) */
        const M = { t: 30, r: 70, b: 10, l: 64 };
        /** @type {number} zone utile */
        const iw = F.w - M.l - M.r, ih = F.h - M.t - M.b;
        /** @type {Object} échelles de position */
        const x = d3.scaleBand().domain(d3.range(24)).range([0, iw]).padding(0.12);
        const y = d3.scaleBand().domain(rows.map(function (r) { return r.getTime(); })).range([0, ih]).padding(0.12);
        /** @type {number[]} étendue des valeurs */
        const ext = d3.extent(data, function (d) { return d.v; });
        /** @type {Object} échelle de couleur nuit → néon */
        const color = d3.scaleSequential(d3.interpolateRgbBasis(['#06233a', '#0b5f8a', COL.cyan, COL.amber, COL.magenta])).domain(ext);
        /** @type {Object} groupe principal */
        const g = F.svg.append('g').attr('transform', 'translate(' + M.l + ',' + M.t + ')');
        /** @type {Object} cellules */
        const rects = g.selectAll('rect.cell').data(data).join('rect').attr('class', 'cell')
            .attr('x', function (d) { return x(d.hour); }).attr('y', function (d) { return y(d.row.getTime()); })
            .attr('width', x.bandwidth()).attr('height', y.bandwidth()).attr('rx', Math.min(3, x.bandwidth() / 4))
            .attr('fill', function (d) { return color(d.v); })
            .style('transform-box', 'fill-box').style('transform-origin', 'center');
        rects.append('title').text(function (d) { return (weekly ? 'Semaine du ' : '') + fDay(d.row) + ' · ' + d.hour + ' h : ' + nf(d.v) + ' ' + s.unit; });
        // Heures en haut, lignes à gauche
        /** @type {Object} graduations */
        const hx = g.append('g').attr('class', 'cp-axis').selectAll('text').data(d3.range(0, 24, iw > 500 ? 2 : 4)).join('text')
            .attr('x', function (h) { return x(h) + x.bandwidth() / 2; }).attr('y', -8).attr('text-anchor', 'middle').text(function (h) { return h + 'h'; });
        /** @type {number} pas d'étiquetage des lignes (évite le chevauchement) */
        const every = Math.max(1, Math.ceil(rows.length / Math.max(1, ih / 14)));
        const ry = g.append('g').attr('class', 'cp-axis').selectAll('text').data(rows.filter(function (_, i) { return i % every === 0; })).join('text')
            .attr('x', -8).attr('y', function (r) { return y(r.getTime()) + y.bandwidth() / 2 + 4; }).attr('text-anchor', 'end')
            .text(function (r) { return weekly ? FR.format('%d %b')(r) : fDay(r); });
        // Légende verticale de couleurs
        /** @type {string} dégradé de la légende */
        const lgId = nid('lg');
        /** @type {Object} dégradé */
        const lgd = F.defs.append('linearGradient').attr('id', lgId).attr('x1', 0).attr('y1', 1).attr('x2', 0).attr('y2', 0);
        d3.range(0, 1.01, 0.25).forEach(function (k) { lgd.append('stop').attr('offset', k * 100 + '%').attr('stop-color', color(ext[0] + k * (ext[1] - ext[0]))); });
        /** @type {Object} légende */
        const lg = F.svg.append('g').attr('transform', 'translate(' + (F.w - M.r + 18) + ',' + M.t + ')');
        lg.append('rect').attr('width', 10).attr('height', ih).attr('fill', 'url(#' + lgId + ')').attr('stroke', COL.dim);
        lg.append('text').attr('x', 16).attr('y', 10).attr('fill', COL.text).attr('font-size', 11).text(nf(ext[1]));
        lg.append('text').attr('x', 16).attr('y', ih).attr('fill', COL.text).attr('font-size', 11).text(nf(ext[0]));
        lg.append('text').attr('x', 16).attr('y', ih / 2 + 4).attr('fill', COL.dim).attr('font-size', 10).text(s.unit);
        F.svg.append('text').attr('class', 'cp-legend').attr('x', 10).attr('y', 14).attr('fill', COL.cyan)
            .text(s.label + ' · moyenne par heure et par ' + (weekly ? 'semaine' : 'jour'));

        return {
            play: function () {
                // Vague diagonale : chaque cellule s'allume avec un retard (ligne + colonne)
                rects.interrupt().style('opacity', 0).style('transform', 'scale(0.2)')
                    .transition().delay(function (d) { return (d.hour * 22 + rows.findIndex(function (r) { return r.getTime() === d.row.getTime(); }) * 40) % 1400; })
                    .duration(500).ease(d3.easeBackOut).style('opacity', 1).style('transform', 'scale(1)');
                fadeIn(hx, 100, 40);
                fadeIn(ry, 100, 40);
            },
            show: function () { rects.interrupt().style('opacity', 1).style('transform', 'scale(1)'); hx.style('opacity', 1); ry.style('opacity', 1); }
        };
    }

    // =================================================================
    //  3. ROSE DES VENTS RADAR (inspirée de Wind.js / neonRose.js)
    // =================================================================

    /**
     * Rose des vents : longueur du pétale = fréquence du secteur, couleur = vitesse moyenne,
     * point extérieur = rafale maximale. Un balayage radar tourne en permanence.
     * @param {HTMLElement} el conteneur @param {WindRoseData} rose données
     * @returns {Chart}
     */
    function rose(el, rose) {
        if (!rose || !rose.sectors || !rose.sectors.some(function (s) { return s.p > 0; })) return empty(el, 'AUCUNE DONNÉE DE VENT');
        /** @type {Object} cadre SVG */
        const F = frame(el);
        /** @type {number} rayon extérieur et rayon du cercle des calmes */
        const R = Math.min(F.w * 0.62, F.h) / 2 - 24, r0 = Math.max(16, R * 0.14);
        /** @type {number} centre (décalé à gauche pour laisser la légende à droite) */
        const cx = Math.min(F.w / 2, R + 40), cy = F.h / 2 + 6;
        /** @type {number} fréquence maximale */
        const pMax = d3.max(rose.sectors, function (s) { return s.p; }) || 1;
        /** @type {number} vitesse maximale (couleurs) */
        const vMax = d3.max(rose.sectors, function (s) { return s.max; }) || 1;
        /** @type {Object} échelles rayon / couleur */
        const rs = d3.scaleLinear().domain([0, pMax]).range([r0, R]);
        const cs = d3.scaleSequential(d3.interpolateRgbBasis([COL.blue, COL.cyan, COL.green, COL.amber, COL.magenta])).domain([0, vMax]);
        /** @type {Object} groupe centré */
        const g = F.svg.append('g').attr('transform', 'translate(' + cx + ',' + cy + ')');

        // Grille : cercles de fréquence, rayons, points cardinaux
        d3.range(1, 5).forEach(function (k) {
            g.append('circle').attr('r', r0 + (R - r0) * k / 4).attr('fill', 'none').attr('stroke', COL.grid).attr('stroke-dasharray', k === 4 ? null : '3 4');
            g.append('text').attr('x', 3).attr('y', -(r0 + (R - r0) * k / 4) - 2).attr('fill', COL.dim).attr('font-size', 9)
                .text((pMax * k / 4 * 100).toFixed(0) + ' %');
        });
        g.selectAll('line.ray').data(d3.range(0, 360, 22.5)).join('line').attr('class', 'ray')
            .attr('x2', function (a) { return Math.sin(a * Math.PI / 180) * R; }).attr('y2', function (a) { return -Math.cos(a * Math.PI / 180) * R; })
            .attr('stroke', COL.grid);
        [['N', 0], ['E', 90], ['S', 180], ['O', 270]].forEach(function (c) {
            g.append('text').attr('x', Math.sin(c[1] * Math.PI / 180) * (R + 14)).attr('y', -Math.cos(c[1] * Math.PI / 180) * (R + 14) + 4)
                .attr('text-anchor', 'middle').attr('fill', c[0] === 'N' ? COL.magenta : COL.cyan).attr('font-size', 13).attr('font-weight', 700)
                .attr('filter', F.glow).text(c[0]);
        });

        // Balayage radar (rotation SVG native infinie, autour du centre de la rose)
        /** @type {string} dégradé du faisceau */
        const sw = nid('sweep');
        /** @type {Object} dégradé radial */
        const sg = F.defs.append('radialGradient').attr('id', sw);
        sg.append('stop').attr('offset', '0%').attr('stop-color', COL.cyan).attr('stop-opacity', 0);
        sg.append('stop').attr('offset', '100%').attr('stop-color', COL.cyan).attr('stop-opacity', 0.22);
        /** @type {Object} faisceau du radar */
        const beam = g.append('g').attr('class', 'cp-radar');
        beam.append('path').attr('d', d3.arc().innerRadius(0).outerRadius(R).startAngle(-0.6).endAngle(0)()).attr('fill', 'url(#' + sw + ')');
        beam.append('line').attr('y2', -R).attr('stroke', COL.cyan).attr('stroke-opacity', 0.5);
        beam.append('animateTransform').attr('attributeName', 'transform').attr('type', 'rotate')
            .attr('from', '0').attr('to', '360').attr('dur', '6s').attr('repeatCount', 'indefinite');

        // Pétales
        /** @type {number} demi-largeur angulaire d'un pétale (radians) */
        const half = Math.PI / rose.sectors.length * 0.82;
        /** @type {function} générateur d'arc pour un rayon extérieur donné */
        const arcR = function (d, outer) {
            return d3.arc().innerRadius(r0).outerRadius(outer).startAngle(d.dir * Math.PI / 180 - half).endAngle(d.dir * Math.PI / 180 + half).cornerRadius(2)();
        };
        /** @type {Object} pétales */
        const pet = g.append('g').selectAll('path').data(rose.sectors).join('path')
            .attr('d', function (d) { return arcR(d, rs(d.p)); })
            .attr('fill', function (d) { return cs(d.spd); }).attr('fill-opacity', 0.62)
            .attr('stroke', function (d) { return cs(d.spd); }).attr('stroke-width', 1).attr('filter', F.glow);
        pet.append('title').text(function (d) { return d.dir + '° · ' + (d.p * 100).toFixed(1) + ' % · moy. ' + nf(d.spd) + ' ' + rose.unit + ' · max ' + nf(d.max) + ' ' + rose.unit; });
        // Rafales max : points au bout de chaque pétale
        /** @type {Object} points de rafale */
        const gusts = g.append('g').selectAll('circle').data(rose.sectors.filter(function (d) { return d.p > 0; })).join('circle')
            .attr('cx', function (d) { return Math.sin(d.dir * Math.PI / 180) * (rs(d.p) + 6); })
            .attr('cy', function (d) { return -Math.cos(d.dir * Math.PI / 180) * (rs(d.p) + 6); })
            .attr('r', 2.4).attr('fill', function (d) { return cs(d.max); });
        // Calmes au centre
        g.append('circle').attr('r', r0 - 2).attr('fill', 'rgba(0, 229, 255, 0.06)').attr('stroke', COL.dim);
        g.append('text').attr('text-anchor', 'middle').attr('y', -1).attr('fill', COL.white).attr('font-size', 11).text((rose.calm * 100).toFixed(0) + ' %');
        g.append('text').attr('text-anchor', 'middle').attr('y', 10).attr('fill', COL.dim).attr('font-size', 8).text('CALME');

        // Légende des vitesses
        /** @type {Object} légende à droite */
        const lg = F.svg.append('g').attr('transform', 'translate(' + Math.min(F.w - 120, cx + R + 46) + ',' + (cy - 70) + ')');
        lg.append('text').attr('fill', COL.text).attr('font-size', 11).text('Vitesse (' + rose.unit + ')');
        d3.range(5).forEach(function (k) {
            /** @type {number} vitesse de la case */
            const v = vMax * k / 4;
            lg.append('rect').attr('y', 10 + k * 24).attr('width', 16).attr('height', 16).attr('rx', 3).attr('fill', cs(v)).attr('fill-opacity', 0.75);
            lg.append('text').attr('x', 24).attr('y', 23 + k * 24).attr('fill', COL.text).attr('font-size', 11).text(nf(v));
        });
        lg.append('text').attr('y', 140).attr('fill', COL.dim).attr('font-size', 10).text('● rafale max');

        return {
            play: function () {
                pet.interrupt().attr('d', function (d) { return arcR(d, r0 + 0.1); })
                    .transition().delay(function (_, i) { return i * 55; }).duration(900).ease(d3.easeElasticOut.amplitude(1).period(0.55))
                    .attrTween('d', function (d) {
                        /** @type {function(number):number} interpolation du rayon */
                        const it = d3.interpolateNumber(r0 + 0.1, rs(d.p));
                        return function (t) { return arcR(d, Math.max(r0 + 0.1, it(t))); };
                    });
                fadeIn(gusts, 900, 50);
            },
            show: function () { pet.interrupt().attr('d', function (d) { return arcR(d, rs(d.p)); }); gusts.interrupt().style('opacity', 1); }
        };
    }

    // =================================================================
    //  4. VECTEURS DE VENT DANS LE TEMPS (inspirés de Wind.js)
    // =================================================================

    /**
     * Vitesse du vent dans le temps (aire) et flèches orientées dans le sens où va le vent.
     * @param {HTMLElement} el conteneur
     * @param {{wind:{unit:string,points:VectorPoint[]}, gust:{unit:string,points:VectorPoint[]}, domain:Date[]}} m
     * @returns {Chart}
     */
    function vectors(el, m) {
        /** @type {VectorPoint[]} points vent moyen / rafales dans la période */
        const W = m.wind.points.filter(function (p) { return p.date >= m.domain[0] && p.date <= m.domain[1]; });
        const G = m.gust.points.filter(function (p) { return p.date >= m.domain[0] && p.date <= m.domain[1]; });
        if (W.length < 2 && G.length < 2) return empty(el, 'AUCUN VECTEUR DE VENT');
        /** @type {Object} cadre SVG */
        const F = frame(el);
        /** @type {Object} marges */
        const M = { t: 26, r: 54, b: 24, l: 10 };
        /** @type {number} zone utile */
        const iw = F.w - M.l - M.r, ih = F.h - M.t - M.b;
        /** @type {Object} échelles */
        const x = d3.scaleTime().domain(m.domain).range([0, iw]);
        const y = d3.scaleLinear().domain([0, d3.max(W.concat(G), function (p) { return p.spd; }) || 1]).nice(4).range([ih, 0]);
        /** @type {Object} couleur selon la vitesse */
        const cs = d3.scaleSequential(d3.interpolateRgbBasis([COL.blue, COL.cyan, COL.amber, COL.magenta])).domain(y.domain());
        /** @type {Object} groupe de tracé */
        const g = F.svg.append('g').attr('transform', 'translate(' + M.l + ',' + M.t + ')');
        /** @type {Object} axes */
        const gy = g.append('g').attr('class', 'cp-axis').attr('transform', 'translate(' + iw + ',0)')
            .call(d3.axisRight(y).ticks(4).tickSize(-iw).tickPadding(8).tickFormat(nf));
        const gx = g.append('g').attr('class', 'cp-axis').attr('transform', 'translate(0,' + ih + ')')
            .call(d3.axisBottom(x).ticks(Math.max(3, Math.round(iw / 110))).tickSize(4).tickFormat(timeTick));
        /** @type {Object} rideau */
        const R = reveal(F.defs, g, iw, ih);
        /** @type {Object} contenu révélé */
        const body = g.append('g').attr('clip-path', R.clip);
        if (G.length > 1) {
            body.append('path').attr('fill', vGradient(F.defs, COL.magenta, 0.25))
                .attr('d', d3.area().curve(d3.curveMonotoneX).x(function (p) { return x(p.date); }).y0(ih).y1(function (p) { return y(p.spd); })(G));
        }
        if (W.length > 1) {
            body.append('path').attr('fill', vGradient(F.defs, COL.cyan, 0.35))
                .attr('d', d3.area().curve(d3.curveMonotoneX).x(function (p) { return x(p.date); }).y0(ih).y1(function (p) { return y(p.spd); })(W));
            body.append('path').attr('fill', 'none').attr('stroke', COL.cyan).attr('stroke-width', 1.8).attr('filter', F.glow)
                .attr('d', d3.line().curve(d3.curveMonotoneX).x(function (p) { return x(p.date); }).y(function (p) { return y(p.spd); })(W));
        }
        // Flèches (au plus ~1 toutes les 18 px) : rotation dir + 180° = sens où va le vent
        /** @type {VectorPoint[]} points porteurs de flèche */
        const src = G.length > 1 ? G : W;
        /** @type {number} pas d'échantillonnage */
        const step = Math.max(1, Math.ceil(src.length / Math.max(8, iw / 18)));
        /** @type {Object} flèches */
        const arrows = g.append('g').selectAll('g').data(src.filter(function (_, i) { return i % step === 0; })).join('g')
            .attr('transform', function (p) { return 'translate(' + x(p.date) + ',' + y(p.spd) + ') rotate(' + (p.dir + 180) + ')'; });
        arrows.append('path').attr('d', function (p) {
            /** @type {number} longueur de la flèche selon la vitesse */
            const L = 7 + 9 * p.spd / (y.domain()[1] || 1);
            return 'M0,' + L + 'L0,' + (-L) + 'M-3.5,' + (-L + 5) + 'L0,' + (-L) + 'L3.5,' + (-L + 5);
        }).attr('fill', 'none').attr('stroke', function (p) { return cs(p.spd); }).attr('stroke-width', 1.6).attr('stroke-linecap', 'round');
        arrows.append('title').text(function (p) { return fFull(p.date) + ' · ' + p.dir + '° · ' + nf(p.spd) + ' ' + m.wind.unit; });
        /** @type {Object} légende */
        const lg = F.svg.append('g').attr('class', 'cp-legend').attr('transform', 'translate(' + (M.l + 4) + ',14)');
        lg.append('text').attr('fill', COL.cyan).text('━ vent moyen');
        lg.append('text').attr('x', 110).attr('fill', COL.magenta).text('▮ rafales');
        lg.append('text').attr('x', 190).attr('fill', COL.text).text('↑ sens du vent (' + m.wind.unit + ')');
        return {
            play: function () {
                R.play(1400);
                fadeIn(gy.selectAll('.tick'), 0, 60);
                fadeIn(gx.selectAll('.tick'), 100, 60);
                arrows.interrupt().style('opacity', 0)
                    .transition().delay(function (_, i, n) { return 200 + i * 1200 / n.length; }).duration(350).style('opacity', 1);
            },
            show: function () { R.show(); F.svg.selectAll('.tick').style('opacity', 1); arrows.interrupt().style('opacity', 1); }
        };
    }

    // =================================================================
    //  5. JAUGES EN ARC (valeurs instantanées)
    // =================================================================

    /**
     * @typedef {Object} GaugeItem
     * @property {string} label @property {*} value valeur courante (nombre ou texte)
     * @property {string} unit @property {number} [min] @property {number} [max] bornes de l'arc
     * @property {string} [color] couleur de l'arc @property {string} [sub] sous-titre (ex. min/max 7 j)
     */

    /**
     * Grille de jauges en arc de 240°. Les valeurs non numériques s'affichent en texte.
     * @param {HTMLElement} el conteneur @param {GaugeItem[]} items jauges
     * @returns {Chart}
     */
    function gauges(el, items) {
        if (!items || !items.length) return empty(el, 'AUCUN CAPTEUR');
        /** @type {Object} cadre SVG */
        const F = frame(el);
        /** @type {number} nombre de colonnes / lignes adaptées au format */
        const cols = Math.max(1, Math.min(items.length, Math.round(Math.sqrt(items.length * F.w / F.h))));
        const rows = Math.ceil(items.length / cols);
        /** @type {number} taille d'une case */
        const cw = F.w / cols, ch = F.h / rows;
        /** @type {number} rayon des jauges : graduations en haut et libellés en bas doivent tenir dans la case */
        const r = Math.max(18, Math.min(cw * 0.4, ch * 0.45 - 15));
        /** @type {number} angles de début / fin (radians) */
        const a0 = -Math.PI * 2 / 3, a1 = Math.PI * 2 / 3;
        /** @type {{arc:Object, txt:Object, item:GaugeItem, k:number, num:boolean}[]} éléments animables */
        const parts = [];
        items.forEach(function (it, i) {
            /** @type {Object} groupe de la jauge */
            const g = F.svg.append('g').attr('transform', 'translate(' + (cw * (i % cols) + cw / 2) + ',' + (ch * Math.floor(i / cols) + ch / 2 + r * 0.12) + ')');
            /** @type {boolean} valeur numérique */
            const num = typeof it.value === 'number' && isFinite(it.value);
            /** @type {number} bornes de l'arc */
            const lo = isFinite(it.min) ? it.min : 0, hi = isFinite(it.max) && it.max > lo ? it.max : lo + 1;
            /** @type {number} remplissage 0..1 */
            const k = num ? Math.max(0, Math.min(1, (it.value - lo) / (hi - lo))) : 0;
            /** @type {string} couleur */
            const c = it.color || PALETTE[i % PALETTE.length];
            /** @type {function} générateur d'arc */
            const arc = d3.arc().innerRadius(r * 0.8).outerRadius(r).cornerRadius(2).startAngle(a0);
            // Graduations
            g.selectAll('line').data(d3.range(0, 1.0001, 0.05)).join('line')
                .attr('x1', function (t) { return Math.sin(a0 + (a1 - a0) * t) * r * 1.06; })
                .attr('y1', function (t) { return -Math.cos(a0 + (a1 - a0) * t) * r * 1.06; })
                .attr('x2', function (t) { return Math.sin(a0 + (a1 - a0) * t) * r * (t * 20 % 5 === 0 ? 1.16 : 1.11); })
                .attr('y2', function (t) { return -Math.cos(a0 + (a1 - a0) * t) * r * (t * 20 % 5 === 0 ? 1.16 : 1.11); })
                .attr('stroke', COL.dim).attr('stroke-width', 1);
            g.append('path').attr('d', arc({ endAngle: a1 })).attr('fill', 'rgba(0, 229, 255, 0.08)');
            /** @type {Object} arc de valeur */
            const va = g.append('path').datum({ endAngle: a0 + (a1 - a0) * k }).attr('d', arc).attr('fill', c).attr('filter', F.glow);
            /** @type {Object} valeur au centre */
            const tx = g.append('text').attr('text-anchor', 'middle').attr('y', r * 0.12).attr('fill', COL.white)
                .attr('font-size', Math.max(12, r * (num ? 0.42 : 0.3))).attr('font-family', 'var(--cp-mono)')
                .style('filter', 'drop-shadow(0 0 6px ' + c + ')').text(num ? nf(it.value) : String(it.value === null || it.value === undefined ? '--' : it.value));
            g.append('text').attr('text-anchor', 'middle').attr('y', r * 0.42).attr('fill', c).attr('font-size', Math.max(9, r * 0.17)).text(it.unit || '');
            g.append('text').attr('text-anchor', 'middle').attr('y', r * 0.98).attr('fill', COL.text).attr('font-size', Math.max(10, Math.min(14, r * 0.2)))
                .text(it.label);
            if (it.sub) g.append('text').attr('text-anchor', 'middle').attr('y', r * 0.98 + 14).attr('fill', COL.dim).attr('font-size', 10).text(it.sub);
            if (num) {
                g.append('text').attr('x', Math.sin(a0) * r * 0.9).attr('y', -Math.cos(a0) * r * 0.9 + 14).attr('text-anchor', 'middle').attr('fill', COL.dim).attr('font-size', 9).text(nf(lo));
                g.append('text').attr('x', Math.sin(a1) * r * 0.9).attr('y', -Math.cos(a1) * r * 0.9 + 14).attr('text-anchor', 'middle').attr('fill', COL.dim).attr('font-size', 9).text(nf(hi));
            }
            parts.push({ arc: va, gen: arc, txt: tx, item: it, k: k, num: num, a: a0 + (a1 - a0) * k });
        });
        return {
            play: function () {
                parts.forEach(function (p, i) {
                    p.arc.interrupt().transition().delay(i * 120).duration(1300).ease(d3.easeCubicOut)
                        .attrTween('d', function () {
                            /** @type {function(number):number} angle interpolé */
                            const ia = d3.interpolateNumber(a0, p.a);
                            return function (t) { return p.gen({ endAngle: ia(t) }); };
                        });
                    if (p.num) {
                        p.txt.interrupt().transition().delay(i * 120).duration(1300).ease(d3.easeCubicOut)
                            .tween('text', function () {
                                /** @type {function(number):number} valeur interpolée (compteur) */
                                const iv = d3.interpolateNumber(isFinite(p.item.min) ? p.item.min : 0, p.item.value);
                                /** @type {Element} nœud texte */
                                const node = this;
                                return function (t) { node.textContent = nf(iv(t)); };
                            });
                    }
                });
            },
            show: function () {
                parts.forEach(function (p) {
                    p.arc.interrupt().attr('d', p.gen({ endAngle: p.a }));
                    if (p.num) p.txt.interrupt().text(nf(p.item.value));
                });
            }
        };
    }

    // =================================================================
    //  6. COMPARAISON NORMALISÉE DE PLUSIEURS CAPTEURS
    // =================================================================

    /**
     * Plusieurs capteurs sur un même graphique : chaque courbe est ramenée à 0–100 %
     * de sa propre plage, l'info-bulle donne les vraies valeurs.
     * @param {HTMLElement} el conteneur @param {{series:Series[], domain:Date[]}} m
     * @returns {Chart}
     */
    function compare(el, m) {
        /** @type {Object[]} séries normalisées non vides */
        const S = m.series.map(function (s, i) {
            /** @type {Object[]} points de la période */
            const pts = s.points.filter(function (p) { return p.date >= m.domain[0] && p.date <= m.domain[1]; });
            /** @type {number[]} plage */
            const e = d3.extent(pts, function (p) { return p.value; });
            return { s: s, pts: pts, lo: e[0], hi: e[1], color: PALETTE[i % PALETTE.length] };
        }).filter(function (o) { return o.pts.length > 1; });
        if (!S.length) return empty(el, 'AUCUNE DONNÉE À COMPARER');
        /** @type {Object} cadre SVG */
        const F = frame(el);
        /** @type {Object} marges (légende en haut sur plusieurs lignes) */
        const M = { t: 16 + Math.ceil(S.length / 2) * 15, r: 44, b: 24, l: 10 };
        /** @type {number} zone utile */
        const iw = F.w - M.l - M.r, ih = F.h - M.t - M.b;
        /** @type {Object} échelles */
        const x = d3.scaleTime().domain(m.domain).range([0, iw]);
        const y = d3.scaleLinear().domain([0, 1]).range([ih, 0]);
        /** @type {function(Object,number):number} normalisation d'une valeur */
        const nz = function (o, v) { return (v - o.lo) / ((o.hi - o.lo) || 1); };
        /** @type {Object} groupe */
        const g = F.svg.append('g').attr('transform', 'translate(' + M.l + ',' + M.t + ')');
        g.append('g').attr('class', 'cp-axis').attr('transform', 'translate(' + iw + ',0)')
            .call(d3.axisRight(y).ticks(4).tickSize(-iw).tickPadding(6).tickFormat(d3.format('.0%')));
        g.append('g').attr('class', 'cp-axis').attr('transform', 'translate(0,' + ih + ')')
            .call(d3.axisBottom(x).ticks(Math.max(3, Math.round(iw / 110))).tickSize(4).tickFormat(timeTick));
        /** @type {Object[]} chemins des courbes */
        const paths = S.map(function (o) {
            return g.append('path').attr('fill', 'none').attr('stroke', o.color).attr('stroke-width', 1.8).attr('filter', F.glow)
                .attr('d', d3.line().curve(d3.curveMonotoneX).x(function (p) { return x(p.date); }).y(function (p) { return y(nz(o, p.value)); })(o.pts));
        });
        /** @type {Object} légende sur 2 colonnes */
        const lg = F.svg.append('g').attr('class', 'cp-legend').attr('transform', 'translate(' + (M.l + 4) + ',13)');
        S.forEach(function (o, i) {
            lg.append('text').attr('x', (i % 2) * Math.min(320, iw / 2)).attr('y', Math.floor(i / 2) * 15).attr('fill', o.color)
                .text('━ ' + o.s.label + ' [' + nf(o.lo) + ' … ' + nf(o.hi) + ' ' + o.s.unit + ']');
        });
        crosshair(g, iw, ih, x, function (d) {
            return S.map(function (o) {
                /** @type {number|null} valeur réelle au pointeur */
                const v = valueAt(o.pts, d.getTime());
                return v === null ? null : { y: y(nz(o, v)), color: o.color, text: o.s.label + ' : ' + nf(v) + ' ' + o.s.unit };
            });
        });
        return {
            play: function () {
                paths.forEach(function (p, i) {
                    /** @type {number} longueur du tracé */
                    const L = p.node().getTotalLength();
                    p.interrupt().attr('stroke-dasharray', L + ' ' + L).attr('stroke-dashoffset', L)
                        .transition().delay(i * 260).duration(1400).ease(d3.easeCubicInOut).attr('stroke-dashoffset', 0)
                        .on('end', function () { d3.select(this).attr('stroke-dasharray', null); });
                });
                fadeIn(lg.selectAll('text'), 0, 200);
            },
            show: function () {
                paths.forEach(function (p) { p.interrupt().attr('stroke-dasharray', null).attr('stroke-dashoffset', null); });
                lg.selectAll('text').style('opacity', 1);
            }
        };
    }

    // =================================================================
    //  7. PETITS INSTRUMENTS (tuiles et panneaux)
    // =================================================================

    /**
     * Mini-courbe d'une tuile capteur (24 h).
     * @param {HTMLElement} el conteneur @param {{date:Date,value:number}[]} pts points @param {string} [color]
     * @returns {void}
     */
    function sparkline(el, pts, color) {
        el.innerHTML = '';
        if (!pts || pts.length < 2) return;
        /** @type {number} taille */
        const w = el.clientWidth || 120, h = el.clientHeight || 26;
        /** @type {Object} échelles */
        const x = d3.scaleTime().domain(d3.extent(pts, function (p) { return p.date; })).range([1, w - 3]);
        const y = d3.scaleLinear().domain(d3.extent(pts, function (p) { return p.value; })).range([h - 2, 2]);
        /** @type {Object} svg */
        const svg = d3.select(el).append('svg').attr('width', w).attr('height', h);
        /** @type {string} couleur */
        const c = color || COL.cyan;
        /** @type {string} dégradé */
        const gid = nid('sp');
        /** @type {Object} dégradé vertical */
        const gr = svg.append('defs').append('linearGradient').attr('id', gid).attr('x1', 0).attr('y1', 0).attr('x2', 0).attr('y2', 1);
        gr.append('stop').attr('offset', '0%').attr('stop-color', c).attr('stop-opacity', 0.35);
        gr.append('stop').attr('offset', '100%').attr('stop-color', c).attr('stop-opacity', 0);
        svg.append('path').attr('fill', 'url(#' + gid + ')')
            .attr('d', d3.area().curve(d3.curveMonotoneX).x(function (p) { return x(p.date); }).y0(h).y1(function (p) { return y(p.value); })(pts));
        /** @type {Object} ligne */
        const ln = svg.append('path').attr('fill', 'none').attr('stroke', c).attr('stroke-width', 1.3)
            .attr('d', d3.line().curve(d3.curveMonotoneX).x(function (p) { return x(p.date); }).y(function (p) { return y(p.value); })(pts));
        svg.append('circle').attr('cx', x(pts[pts.length - 1].date)).attr('cy', y(pts[pts.length - 1].value)).attr('r', 2).attr('fill', COL.white);
        /** @type {number} longueur pour l'animation de tracé */
        const L = ln.node().getTotalLength();
        ln.attr('stroke-dasharray', L + ' ' + L).attr('stroke-dashoffset', L).transition().duration(1200).ease(d3.easeCubicOut).attr('stroke-dashoffset', 0);
    }

    /**
     * Cadran néon de direction du vent (inspiré de neonRose.js) mis à jour en continu.
     * @param {HTMLElement} el conteneur
     * @returns {{update:function(number|null, number|null):void}} update(directionVent, directionRafale) en degrés
     */
    function compass(el) {
        /** @type {Object} cadre SVG */
        const F = frame(el);
        /** @type {number} rayon */
        const R = Math.min(F.w, F.h) / 2 - 16;
        /** @type {Object} groupe centré */
        const g = F.svg.append('g').attr('transform', 'translate(' + F.w / 2 + ',' + F.h / 2 + ')');
        g.append('circle').attr('r', R).attr('fill', 'none').attr('stroke', COL.dim);
        g.append('circle').attr('r', R - 14).attr('fill', 'none').attr('stroke', 'rgba(255,255,255,.18)').attr('stroke-dasharray', '3 3');
        g.selectAll('line').data(d3.range(0, 360, 10)).join('line')
            .attr('y1', -R).attr('y2', function (d) { return d % 30 === 0 ? -R + 8 : -R + 4; })
            .attr('transform', function (d) { return 'rotate(' + d + ')'; })
            .attr('stroke', function (d) { return d % 90 === 0 ? COL.cyan : 'rgba(255,255,255,.25)'; });
        [['N', 0], ['E', 90], ['S', 180], ['O', 270]].forEach(function (c) {
            g.append('text').attr('transform', 'rotate(' + c[1] + ') translate(0,' + (-R + 22) + ') rotate(' + (-c[1]) + ')')
                .attr('text-anchor', 'middle').attr('dy', 4).attr('fill', c[0] === 'N' ? COL.magenta : COL.cyan).attr('font-size', 12)
                .attr('font-weight', 700).attr('filter', F.glow).text(c[0]);
        });
        /** @type {Object} aiguilles vent (cyan) et rafale (magenta) */
        const wn = g.append('g').attr('class', 'needle');
        wn.append('path').attr('d', d3.arc().innerRadius(0).outerRadius(R - 16).startAngle(-0.16).endAngle(0.16)()).attr('fill', COL.cyan).attr('opacity', 0.18);
        wn.append('line').attr('y2', -R + 18).attr('stroke', COL.cyan).attr('stroke-width', 4).attr('stroke-linecap', 'round').attr('filter', F.glow);
        /** @type {Object} aiguille de rafale */
        const gn = g.append('g').attr('class', 'needle');
        gn.append('line').attr('y1', -R + 26).attr('y2', -R + 6).attr('stroke', COL.magenta).attr('stroke-width', 4).attr('stroke-linecap', 'round').attr('filter', F.glow);
        g.append('circle').attr('r', 4).attr('fill', COL.white);
        /** @type {number} angles affichés (pour tourner par le plus court chemin) */
        let aw = 0, ag = 0;
        /**
         * Rotation animée par le plus court chemin.
         * @param {Object} sel aiguille @param {number} from angle actuel @param {number} to angle visé
         * @returns {number} angle final (non borné, pour la continuité)
         */
        function turn(sel, from, to) {
            /** @type {number} angle final le plus proche */
            const target = from + ((((to - from) % 360) + 540) % 360 - 180);
            sel.transition().duration(1200).ease(d3.easeElasticOut.amplitude(1).period(0.5))
                .attrTween('transform', function () { return function (t) { return 'rotate(' + (from + (target - from) * t) + ')'; }; });
            return target;
        }
        return {
            update: function (dw, dg) {
                if (isFinite(dw)) aw = turn(wn, aw, dw);
                if (isFinite(dg)) ag = turn(gn, ag, dg);
            }
        };
    }

    global.CockpitCharts = {
        COL: COL, PALETTE: PALETTE, nf: nf, fFull: fFull,
        line: line, heatmap: heatmap, rose: rose, vectors: vectors, gauges: gauges, compare: compare,
        sparkline: sparkline, compass: compass
    };
})(window);
