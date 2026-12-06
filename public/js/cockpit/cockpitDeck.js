// Probe\public\js\cockpit\cockpitDeck.js
// Author: LOPEZ Alban
// License: AGPL
// Project: https://probe.lpz.ovh/
//
// =====================================================================
//  Pont de slides en perspective (carrousel 3D CSS)
// =====================================================================
//
//  Les graphiques sont posés sur des « slides » disposées en éventail 3D :
//    - avant affichage, chaque slide est EN PERSPECTIVE : inclinée, reculée,
//      sur le côté (état « side ») ;
//    - la slide active pivote face à l'écran (état « active ») : c'est le
//      passage en MODE VISIBLE, suivi de l'animation de son graphique.
//  Quand la sélection change, les anciennes slides s'enfoncent dans le
//  décor (« leave ») et les nouvelles arrivent du fond, en cascade (« enter »).
//
//  Navigation : clic sur une slide de côté, flèches ← →, molette, glisser
//  au doigt, pastilles sous le pont, pilote automatique.
// =====================================================================

(function (global) {
    'use strict';

    /**
     * @typedef {Object} SlideDef
     * Description d'une slide à créer.
     * @property {string} id      identifiant stable (permet de garder la slide active après un rechargement)
     * @property {string} title   titre
     * @property {string} [sub]   sous-titre (période, unité…)
     * @property {string} [tag]   petite étiquette (COURBE, RADAR…)
     * @property {function(HTMLElement):(Promise<Chart>|Chart)} render dessine le graphique dans le corps de la slide
     */

    /**
     * @typedef {Object} SlideRec
     * Slide présente dans le pont.
     * @property {SlideDef} def        description
     * @property {HTMLElement} el      élément <article>
     * @property {HTMLElement} body    zone du graphique
     * @property {Chart|null} chart    graphique dessiné (null tant qu'il charge)
     * @property {boolean} played      animation déjà jouée depuis la dernière activation
     */

    /**
     * Pont de slides 3D.
     * @class
     */
    class SlideDeck {
        /**
         * @param {HTMLElement} stage zone 3D (perspective) qui reçoit les slides
         * @param {HTMLElement} nav barre des pastilles de navigation
         * @param {{onChange?:function(number, SlideRec):void}} [opts] rappel à chaque changement de slide active
         */
        constructor(stage, nav, opts) {
            /** @type {HTMLElement} scène 3D */
            this.stage = stage;
            /** @type {HTMLElement} pastilles */
            this.nav = nav;
            /** @type {{onChange?:function(number, SlideRec):void}} options */
            this.opts = opts || {};
            /** @type {SlideRec[]} slides courantes */
            this.slides = [];
            /** @type {number} index de la slide active */
            this.active = 0;
            /** @type {number} identifiant du minuteur du pilote automatique (0 = arrêté) */
            this.autoTimer = 0;
            /** @type {number} génération courante : invalide les rendus asynchrones d'une ancienne sélection */
            this.gen = 0;
            /** @type {number} horodatage du dernier défilement à la molette (anti-rebond) */
            this.lastWheel = 0;
            /** @type {number} identifiant du minuteur de redessin après redimensionnement */
            this.resizeTimer = 0;
            /** @type {boolean} vrai quand une fenêtre passe devant le pont (flèches et pilote auto suspendus) */
            this.paused = false;
            this._bind();
        }

        /**
         * Remplace toutes les slides (nouvelle sélection). Les anciennes s'enfoncent, les nouvelles arrivent.
         * @param {SlideDef[]} defs slides à afficher
         * @param {string} [keepId] id de la slide à rendre active si elle existe encore
         * @returns {void}
         */
        setSlides(defs, keepId) {
            /** @type {number} nouvelle génération */
            const gen = ++this.gen;
            /** @type {SlideDeck} référence pour les fermetures */
            const self = this;
            // 1. Sortie des anciennes slides (vers le fond), retrait du DOM après l'animation
            this.slides.forEach(function (s, i) {
                s.el.classList.add('leave');
                s.el.style.transitionDelay = (i * 40) + 'ms';
                s.el.style.transform = 'translate3d(' + ((i - self.active) * 30) + '%, 40%, -1600px) rotateX(-55deg) rotateY(' + ((i - self.active) * 25) + 'deg)';
                s.el.style.opacity = '0';
                setTimeout(function () { s.el.remove(); }, 900 + i * 40);
            });
            // 2. Création des nouvelles slides, d'abord loin dans le décor (état « enter »)
            this.slides = defs.map(function (def, i) {
                /** @type {HTMLElement} slide */
                const el = document.createElement('article');
                el.className = 'cp-slide enter';
                el.innerHTML =
                    '<header class="cp-slide-head">' +
                    '<span class="cp-slide-idx">' + String(i + 1).padStart(2, '0') + '</span>' +
                    '<div class="cp-slide-titles"><h3></h3><span class="cp-slide-sub"></span></div>' +
                    (def.tag ? '<span class="cp-slide-tag"></span>' : '') +
                    '</header><div class="cp-slide-body"><div class="cp-loading"><i></i><span>ACQUISITION</span></div></div>' +
                    '<div class="cp-slide-scan"></div>';
                el.querySelector('h3').textContent = def.title;
                el.querySelector('.cp-slide-sub').textContent = def.sub || '';
                if (def.tag) el.querySelector('.cp-slide-tag').textContent = def.tag;
                el.style.transform = 'translate3d(' + ((i - 1) * 60) + '%, -30%, -2400px) rotateX(70deg) rotateY(' + (i * 18 - 20) + 'deg)';
                el.style.opacity = '0';
                /** @type {SlideRec} enregistrement */
                const rec = { def: def, el: el, body: el.querySelector('.cp-slide-body'), chart: null, played: false };
                el.addEventListener('click', function () {
                    /** @type {number} index au moment du clic */
                    const idx = self.slides.indexOf(rec);
                    if (idx >= 0 && idx !== self.active) self.goTo(idx);
                });
                self.stage.appendChild(el);
                return rec;
            });
            /** @type {number} slide active conservée si possible */
            const keep = keepId ? this.slides.findIndex(function (s) { return s.def.id === keepId; }) : -1;
            this.active = keep >= 0 ? keep : 0;
            this._renderNav();
            // 3. Arrivée en cascade (après un reflow pour que la transition parte bien de l'état « enter »)
            void this.stage.offsetWidth;
            requestAnimationFrame(function () {
                if (gen !== self.gen) return;
                self.slides.forEach(function (s, i) {
                    s.el.style.transitionDelay = (120 + Math.abs(i - self.active) * 110) + 'ms';
                    s.el.classList.remove('enter');
                });
                self._layout();
                // Le délai de cascade ne doit pas ralentir les navigations suivantes
                setTimeout(function () { self.slides.forEach(function (s) { s.el.style.transitionDelay = ''; }); }, 1400);
            });
            // 4. Dessin des graphiques (asynchrone : données chargées à la demande)
            this.slides.forEach(function (s, i) { self._draw(s, gen, i === self.active ? 1050 : 0); });
        }

        /**
         * Rend une slide active.
         * @param {number} i index (borné) @returns {void}
         */
        goTo(i) {
            if (!this.slides.length) return;
            /** @type {number} index borné */
            const n = Math.max(0, Math.min(this.slides.length - 1, i));
            if (n === this.active) return;
            this.active = n;
            this.slides[n].played = false;
            this._layout();
            this._renderNav();
            this._playActive(750);
            if (typeof this.opts.onChange === 'function') this.opts.onChange(n, this.slides[n]);
        }

        /** Slide suivante (boucle). @returns {void} */
        next() { this.goTo(this.active + 1 < this.slides.length ? this.active + 1 : 0); }

        /** Slide précédente (boucle). @returns {void} */
        prev() { this.goTo(this.active > 0 ? this.active - 1 : this.slides.length - 1); }

        /**
         * Pilote automatique : fait défiler les slides toutes les `ms` millisecondes.
         * @param {boolean} on @param {number} [ms=9000] @returns {void}
         */
        setAuto(on, ms) {
            clearInterval(this.autoTimer);
            this.autoTimer = 0;
            /** @type {SlideDeck} référence */
            const self = this;
            if (on) this.autoTimer = setInterval(function () { if (!self.paused) self.next(); }, ms || 9000);
        }

        /** Id de la slide active. @returns {string|null} */
        activeId() { return this.slides[this.active] ? this.slides[this.active].def.id : null; }

        // ------------------------------------------------------------ Interne

        /**
         * Place chaque slide selon son écart à la slide active (éventail 3D).
         * Active : face à l'écran, un peu en avant. Côtés : décalées, reculées, tournées vers le centre.
         * @returns {void}
         */
        _layout() {
            /** @type {number} index actif */
            const a = this.active;
            /** @type {boolean} écran étroit : éventail plus serré */
            const narrow = this.stage.clientWidth < 700;
            this.slides.forEach(function (s, i) {
                /** @type {number} écart signé à la slide active */
                const o = i - a;
                /** @type {number} écart absolu */
                const d = Math.abs(o);
                s.el.classList.toggle('active', o === 0);
                s.el.classList.toggle('side', o !== 0);
                s.el.classList.toggle('far', d > 2);
                if (o === 0) {
                    // Slide active : AUCUNE transformation, pour un rendu net (pas de rééchantillonnage du texte ni des tracés)
                    s.el.style.transform = 'none';
                } else {
                    /** @type {number} décalage horizontal (% de la largeur d'une slide) */
                    const tx = Math.sign(o) * ((narrow ? 46 : 58) + (d - 1) * (narrow ? 14 : 22));
                    s.el.style.transform = 'translate3d(' + tx + '%, 0, ' + (-180 - d * 140) + 'px) rotateY(' + (-Math.sign(o) * (52 + d * 6)) + 'deg)';
                }
                s.el.style.opacity = d > 3 ? '0' : String(1 - d * 0.18);
                s.el.style.zIndex = String(100 - d);
                s.el.style.pointerEvents = d > 3 ? 'none' : '';
            });
        }

        /**
         * Dessine le graphique d'une slide (attend les données), puis le montre ou l'anime.
         * @param {SlideRec} s slide @param {number} gen génération attendue
         * @param {number} delay délai avant l'animation si la slide est active (ms)
         * @returns {Promise<void>}
         */
        async _draw(s, gen, delay) {
            try {
                /** @type {Chart} graphique */
                const chart = await s.def.render(s.body);
                if (gen !== this.gen) return;            // sélection changée entre-temps
                s.chart = chart;
                s.el.classList.add('ready');
                if (this.slides[this.active] === s) {
                    s.played = false;
                    this._playActive(delay);
                } else if (chart) {
                    chart.show();
                }
            } catch (e) {
                if (gen !== this.gen) return;
                console.error('[cockpitDeck] slide « ' + s.def.title + ' » :', e);
                s.body.innerHTML = '<div class="cp-empty cp-error"><span>LIAISON PERDUE</span><small></small></div>';
                s.body.querySelector('small').textContent = e.message || String(e);
            }
        }

        /**
         * Lance l'animation du graphique de la slide active, une fois la slide de face.
         * @param {number} delay attente (ms) : laisse la slide finir de pivoter
         * @returns {void}
         */
        _playActive(delay) {
            /** @type {SlideRec|undefined} slide active */
            const s = this.slides[this.active];
            if (!s || !s.chart || s.played) return;
            s.played = true;
            /** @type {number} génération courante */
            const gen = this.gen;
            /** @type {SlideDeck} référence */
            const self = this;
            setTimeout(function () {
                if (gen === self.gen && self.slides[self.active] === s && s.chart) s.chart.play();
            }, delay);
        }

        /** Pastilles de navigation (une par slide). @returns {void} */
        _renderNav() {
            /** @type {SlideDeck} référence */
            const self = this;
            this.nav.innerHTML = '';
            this.slides.forEach(function (s, i) {
                /** @type {HTMLButtonElement} pastille */
                const b = document.createElement('button');
                b.className = 'cp-pip' + (i === self.active ? ' on' : '');
                b.title = s.def.title;
                b.innerHTML = '<i></i><span></span>';
                b.querySelector('span').textContent = s.def.tag || s.def.title;
                b.addEventListener('click', function () { self.goTo(i); });
                self.nav.appendChild(b);
            });
        }

        /** Clavier, molette, glisser, redimensionnement. @returns {void} */
        _bind() {
            /** @type {SlideDeck} référence */
            const self = this;
            document.addEventListener('keydown', function (e) {
                if (self.paused || (e.target && /INPUT|TEXTAREA|SELECT/.test(e.target.tagName))) return;
                if (e.key === 'ArrowRight') self.next();
                else if (e.key === 'ArrowLeft') self.prev();
            });
            this.stage.addEventListener('wheel', function (e) {
                /** @type {number} amplitude principale du défilement */
                const d = Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY;
                if (Math.abs(d) < 8) return;
                e.preventDefault();
                if (Date.now() - self.lastWheel < 450) return;
                self.lastWheel = Date.now();
                if (d > 0) self.next(); else self.prev();
            }, { passive: false });
            /** @type {number|null} abscisse de départ d'un glisser (tactile / souris) */
            let sx = null;
            this.stage.addEventListener('pointerdown', function (e) { sx = e.clientX; });
            this.stage.addEventListener('pointerup', function (e) {
                if (sx === null) return;
                /** @type {number} déplacement horizontal */
                const dx = e.clientX - sx;
                sx = null;
                if (Math.abs(dx) > 60) { if (dx < 0) self.next(); else self.prev(); }
            });
            /** @type {string} dernière taille connue de la scène ("LxH"), vide avant la première mesure */
            let lastSize = '';
            // Redessin des graphiques quand la taille du pont change (les SVG sont à la taille des slides)
            new ResizeObserver(function () {
                /** @type {string} taille actuelle */
                const size = self.stage.clientWidth + 'x' + self.stage.clientHeight;
                // Pont masqué (tableau de jauges affiché à sa place) : taille nulle, rien à redessiner
                if (!self.stage.clientWidth || !self.stage.clientHeight) return;
                // La 1re mesure (à l'abonnement) n'est pas un redimensionnement : ne pas casser l'animation en cours
                if (!lastSize || size === lastSize) { lastSize = size; return; }
                lastSize = size;
                clearTimeout(self.resizeTimer);
                self.resizeTimer = setTimeout(function () {
                    self._layout();
                    /** @type {number} génération courante */
                    const gen = self.gen;
                    self.slides.forEach(function (s, i) {
                        if (!s.chart) return;
                        Promise.resolve(s.def.render(s.body)).then(function (c) {
                            if (gen !== self.gen) return;
                            s.chart = c;
                            if (c) c.show();
                        }).catch(function () { });
                    });
                }, 250);
            }).observe(this.stage);
        }
    }

    global.SlideDeck = SlideDeck;
})(window);
