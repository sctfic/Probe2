// Probe\public\js\cockpit\cockpitHolo.js
// Author: LOPEZ Alban
// License: AGPL
// Project: https://probe.lpz.ovh/
//
// =====================================================================
//  Projecteur holographique du cockpit : spirale temporelle 3D
// =====================================================================
//
//  Affiche, DEVANT le cockpit, la spirale 3D de spiralPlot.js (la même que
//  spirale3DChart.html) pour un capteur. Ce graphique enroule une très longue
//  série (plusieurs décennies) : un tour de spirale = une année (ou un jour),
//  la hauteur = le temps, la distance à l'axe = la valeur.
//
//  Mise en scène :
//    1. le cockpit recule et s'assombrit, un faisceau monte du bas de l'écran ;
//    2. la fenêtre s'ouvre comme un écran holographique : une ligne de lumière
//       s'étire en largeur, puis se déploie en hauteur ;
//    3. pendant le chargement (la base peut renvoyer des dizaines de milliers
//       de points), un anneau tourne et la plage des archives s'affiche ;
//    4. la spirale apparaît vue de dessus puis pivote jusqu'à sa vue de 3/4.
//
//  Les bibliothèques de la spirale (Observable Plot ≈ 500 ko + spiralPlot.js)
//  ne sont chargées qu'à la première ouverture, pour ne pas ralentir le démarrage.
//  Lecture seule de l'API (routes existantes /query/:id/Range/… et /Raw/…).
// =====================================================================

(function (global) {
    'use strict';

    /** @type {string[]} scripts de la spirale, chargés dans cet ordre à la première ouverture */
    const LIBS = ['js/drawing/plot.umd.js', 'js/drawing/spiralPlot.js'];

    /** @type {number} durée (ms) de l'ouverture de la fenêtre : la spirale n'est dessinée qu'après */
    const OPEN_MS = 950;

    /** @type {number} durée (ms) de la rotation d'arrivée de la spirale */
    const INTRO_MS = 2600;

    /** @type {number} largeur minimale (px) de la zone pour une spirale et son panneau côte à côte */
    const WIDE_MIN = 820;

    /** @type {number} rapport largeur / hauteur imposé en grand écran (spiralPlot passe en mode horizontal au-delà de 2) */
    const WIDE_RATIO = 2.08;

    /** @type {Object<string, Promise<void>>} scripts déjà demandés (adresse → promesse de chargement) */
    const scripts = {};

    /**
     * Charge un script une seule fois.
     * @param {string} src adresse du script
     * @returns {Promise<void>} résolue quand le script est exécuté
     */
    function loadScript(src) {
        if (!scripts[src]) {
            scripts[src] = new Promise(function (ok, ko) {
                /** @type {HTMLScriptElement} balise ajoutée au document */
                const s = document.createElement('script');
                s.src = src;
                s.onload = function () { ok(); };
                s.onerror = function () { delete scripts[src]; ko(new Error('chargement impossible : ' + src)); };
                document.head.appendChild(s);
            });
        }
        return scripts[src];
    }

    /**
     * Petite attente.
     * @param {number} ms durée en millisecondes @returns {Promise<void>}
     */
    function wait(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }

    /**
     * Texte de la plage d'archives, ex. "1940 → 2026 · 86 ANS" ou "02/06/2026 → 05/12/2026 · 186 JOURS".
     * @param {Date} a début @param {Date} b fin @returns {string}
     */
    function rangeText(a, b) {
        /** @type {number} durée en jours */
        const days = (b - a) / 864e5;
        if (days >= 730) return a.getFullYear() + ' → ' + b.getFullYear() + ' · ' + Math.round(days / 365.25) + ' ANS';
        /** @type {function(Date):string} date courte française */
        const f = function (d) { return d.toLocaleDateString('fr-FR'); };
        return f(a) + ' → ' + f(b) + ' · ' + Math.max(1, Math.round(days)) + ' JOURS';
    }

    /**
     * @typedef {Object} HoloChoice
     * Capteur proposé dans le sélecteur de la fenêtre.
     * @property {string} key   clé capteur (ex. "temperature:outTemp")
     * @property {string} label libellé lisible
     * @property {string} group nom du composant (titre du groupe d'options)
     */

    /**
     * @typedef {Object} HoloOptions
     * @property {function(string):string} url       route Raw de l'API pour un capteur (ex. "/query/ID/Raw/temperature:outTemp")
     * @property {function(string):string} label     libellé lisible d'un capteur
     * @property {function():HoloChoice[]} choices   capteurs proposés dans le sélecteur
     * @property {function():void} [onOpen]          appelé à l'ouverture (mettre le cockpit en pause)
     * @property {function():void} [onClose]         appelé à la fermeture (reprendre le cockpit)
     */

    /**
     * Fenêtre holographique de la spirale temporelle.
     * Utilise le balisage #cp-holo de cockpit.html.
     */
    class HoloSpiral {
        /**
         * @param {HTMLElement} root élément racine (#cp-holo)
         * @param {HoloOptions} opts fonctions fournies par le cockpit
         */
        constructor(root, opts) {
            /** @type {HTMLElement} racine (fond, faisceau, fenêtre) */
            this.root = root;
            /** @type {HoloOptions} options */
            this.opts = opts;
            /** @type {HTMLElement} zone de la spirale (centrée dans le corps de la fenêtre) */
            this.plot = root.querySelector('#cp-holo-plot');
            /** @type {HTMLElement} corps de la fenêtre (mesuré pour dimensionner la spirale) */
            this.body = root.querySelector('#cp-holo-body');
            /** @type {HTMLElement} voile de chargement */
            this.loader = root.querySelector('#cp-holo-load');
            /** @type {HTMLElement} message principal du chargement */
            this.msg = root.querySelector('#cp-holo-msg');
            /** @type {HTMLElement} détail du chargement */
            this.sub = root.querySelector('#cp-holo-sub');
            /** @type {HTMLElement} titre (nom du capteur) */
            this.title = root.querySelector('#cp-holo-title');
            /** @type {HTMLElement} plage des archives */
            this.range = root.querySelector('#cp-holo-range');
            /** @type {HTMLSelectElement} sélecteur de capteur */
            this.pick = root.querySelector('#cp-holo-pick');
            /** @type {HTMLButtonElement} bouton de fermeture */
            this.closeBtn = root.querySelector('#cp-holo-close');
            /** @type {string|null} capteur projeté */
            this.key = null;
            /** @type {boolean} fenêtre ouverte */
            this.opened = false;
            /** @type {number} génération : invalide un chargement dépassé (capteur changé ou fenêtre fermée) */
            this.gen = 0;
            /** @type {Promise<void>} résolue quand l'animation d'ouverture est terminée */
            this.ready = Promise.resolve();
            /** @type {number} minuteur de fin de fermeture */
            this.closeTimer = 0;
            /** @type {{stop:function():void}|null} minuteur d3 de la rotation d'arrivée */
            this.intro = null;
            /** @type {Object|null} spirale dont la rotation d'arrivée est en cours */
            this.introPlot = null;
            this._bind();
        }

        /** Vrai si la fenêtre est ouverte. @returns {boolean} */
        isOpen() { return this.opened; }

        /**
         * Ouvre la fenêtre (si besoin) et projette un capteur.
         * @param {string} key clé capteur à projeter
         * @returns {Promise<void>}
         */
        async open(key) {
            if (!key) return;
            clearTimeout(this.closeTimer);
            if (!this.opened) {
                this.opened = true;
                this._fillPick(key);
                this.root.classList.remove('out');
                this.root.classList.add('on');
                void this.root.offsetWidth;              // force le recalcul : l'animation repart de zéro
                this.root.classList.add('in');
                this.root.setAttribute('aria-hidden', 'false');
                document.body.classList.add('cp-holo-on');
                this.ready = wait(OPEN_MS);
                if (this.opts.onOpen) this.opts.onOpen();
                this.closeBtn.focus({ preventScroll: true });
            }
            if (key !== this.key || !this.plot.firstChild) await this._show(key);
        }

        /** Referme la fenêtre (la ligne de lumière se rétracte), puis libère la spirale. @returns {void} */
        close() {
            if (!this.opened) return;
            this.opened = false;
            this.gen++;                                   // abandonne un chargement en cours
            this._stopIntro(false);
            this.root.classList.remove('in');
            this.root.classList.add('out');
            this.root.setAttribute('aria-hidden', 'true');
            document.body.classList.remove('cp-holo-on');
            if (this.opts.onClose) this.opts.onClose();
            /** @type {HoloSpiral} référence */
            const self = this;
            this.closeTimer = setTimeout(function () {
                self.root.classList.remove('on', 'out');
                self._destroyPlot();
                self.key = null;
            }, 600);
        }

        // ------------------------------------------------------------ Interne

        /** Boutons, sélecteur, fond cliquable, redimensionnement. @returns {void} */
        _bind() {
            /** @type {HoloSpiral} référence */
            const self = this;
            this.closeBtn.addEventListener('click', function () { self.close(); });
            this.root.querySelector('.cp-holo-backdrop').addEventListener('click', function () { self.close(); });
            this.pick.addEventListener('change', function () { self._show(self.pick.value); });
            // Un glisser pendant la rotation d'arrivée rend la main tout de suite à l'utilisateur
            this.plot.addEventListener('pointerdown', function () { self._stopIntro(true); });
            // Redimensionne la zone de spirale dès que le corps de la fenêtre change de taille
            // (fenêtre du navigateur, en-tête qui passe sur deux lignes sur mobile…)
            new ResizeObserver(function () { if (self.opened) self._fit(); }).observe(this.body);
        }

        /**
         * Remplit le sélecteur : capteurs groupés par composant (le capteur demandé y figure toujours).
         * @param {string} key capteur à sélectionner @returns {void}
         */
        _fillPick(key) {
            /** @type {HoloChoice[]} capteurs proposés */
            const list = this.opts.choices();
            if (!list.some(function (c) { return c.key === key; })) list.unshift({ key: key, label: this.opts.label(key), group: 'Capteur' });
            /** @type {Object<string, HTMLOptGroupElement>} groupes déjà créés */
            const groups = {};
            this.pick.innerHTML = '';
            list.forEach(function (c) {
                /** @type {HTMLOptGroupElement} groupe du composant */
                let g = groups[c.group];
                if (!g) {
                    g = groups[c.group] = document.createElement('optgroup');
                    g.label = c.group;
                    this.pick.appendChild(g);
                }
                g.appendChild(new Option(c.label, c.key));
            }, this);
            this.pick.value = key;
        }

        /**
         * Hauteur de la zone de spirale : en grand écran, la zone est assez large (rapport > 2)
         * pour que spiralPlot place la spirale et son panneau statistique côte à côte.
         * spiralPlot redessine tout seul quand la taille change (ResizeObserver).
         * @returns {void}
         */
        _fit() {
            /** @type {number} taille disponible (px) */
            const w = this.body.clientWidth, h = this.body.clientHeight;
            this.plot.style.height = (w >= WIDE_MIN ? Math.min(h, Math.floor(w / WIDE_RATIO)) : h) + 'px';
        }

        /**
         * Charge et projette la spirale d'un capteur.
         * @param {string} key clé capteur @returns {Promise<void>}
         */
        async _show(key) {
            /** @type {number} génération de ce chargement */
            const gen = ++this.gen;
            this.key = key;
            this.pick.value = key;
            this.title.textContent = this.opts.label(key);
            this.range.textContent = 'INTERROGATION DE LA BASE…';
            this._stopIntro(false);
            this._destroyPlot();
            this.plot.classList.remove('shown');
            this.loader.classList.remove('err');
            this.loader.classList.add('on');
            this.msg.textContent = 'CONNEXION AUX ARCHIVES';
            this.sub.textContent = key;
            try {
                for (let i = 0; i < LIBS.length; i++) await loadScript(LIBS[i]);
                /** @type {string} route Raw du capteur */
                const url = this.opts.url(key);
                // Plage des archives : même requête et même durée de cache que spiralPlot.js,
                // qui la retrouvera donc en cache au lieu de la refaire.
                /** @type {Object} réponse Range { metadata:{first,last} } */
                const r = await queryManager.query(url.replace('/Raw/', '/Range/'), { cacheDuration: 10000 });
                if (gen !== this.gen) return;
                /** @type {Date} bornes des archives */
                const a = new Date(r.metadata.first), b = new Date(r.metadata.last);
                this.range.textContent = rangeText(a, b);
                /** @type {number} années d'archives */
                const years = (b - a) / (365.25 * 864e5);
                this.msg.textContent = 'DÉCOMPRESSION DE ' + (years >= 2 ? Math.round(years) + ' ANS' : Math.max(1, Math.round(years * 365.25)) + ' JOURS') + ' D\'ARCHIVES';
                this.sub.textContent = key + ' · ' + a.toLocaleDateString('fr-FR') + ' → ' + b.toLocaleDateString('fr-FR');
                await this.ready;                         // la fenêtre doit avoir fini de s'ouvrir
                if (gen !== this.gen) return;
                this._fit();
                // Conteneur neuf à chaque chargement : un ancien chargement qui se termine en retard
                // dessine dans un élément détaché, sans abîmer la spirale affichée.
                /** @type {HTMLDivElement} conteneur de cette spirale */
                const box = document.createElement('div');
                box.className = 'cp-holo-canvas';
                this.plot.appendChild(box);
                await loadSpiralePlot(box, url);          // fonction globale de spiralPlot.js
                /** @type {Object|undefined} instance SpiralePlot créée */
                const inst = box._spiraleInstance;
                if (gen !== this.gen) { if (inst) inst.destroy(); return; }
                this.loader.classList.remove('on');
                this.plot.classList.add('shown');
                if (inst) {
                    this.range.textContent = rangeText(a, b) + ' · ' + inst.data.length.toLocaleString('fr-FR') + ' POINTS · SPIRALE ' +
                        (inst.grouping === 'year' ? 'ANNUELLE' : 'JOURNALIÈRE');
                    this._intro(inst);
                }
                // Sans instance, spiralPlot.js a affiché son propre message d'erreur dans la zone.
            } catch (e) {
                if (gen !== this.gen) return;
                console.error('[cockpitHolo]', e);
                this.loader.classList.add('err');
                this.msg.textContent = 'ARCHIVES INACCESSIBLES';
                this.sub.textContent = e.message;
            }
        }

        /**
         * Rotation d'arrivée : la spirale part de la vue de dessus, un demi-tour en arrière,
         * et pivote jusqu'à sa vue de 3/4 d'origine.
         * @param {Object} inst instance SpiralePlot (alpha = inclinaison, beta = rotation, en radians)
         * @returns {void}
         */
        _intro(inst) {
            /** @type {number} orientation finale (celle choisie par spiralPlot.js) */
            const a1 = inst.alpha, b1 = inst.beta;
            /** @type {number} orientation de départ : vue de dessus, un demi-tour en arrière */
            const a0 = -Math.PI / 2 + 0.02, b0 = b1 - Math.PI;
            /** @type {HoloSpiral} référence */
            const self = this;
            inst.alpha = a0;
            inst.beta = b0;
            inst.isDragging = true;                        // pendant l'animation : survol désactivé, tracé allégé
            inst.updateView(true);
            this.introPlot = inst;
            this.intro = d3.timer(function (elapsed) {
                /** @type {number} avancement 0..1 */
                const k = Math.min(1, elapsed / INTRO_MS);
                /** @type {number} avancement amorti (rapide au début, doux à la fin) */
                const e = d3.easeCubicOut(k);
                inst.alpha = a0 + (a1 - a0) * e;
                inst.beta = b0 + (b1 - b0) * e;
                if (k < 1) inst.updateView(true);
                else self._stopIntro(true);
            });
        }

        /**
         * Arrête la rotation d'arrivée.
         * @param {boolean} finish vrai : redessine la spirale en mode complet (interactions rétablies)
         * @returns {void}
         */
        _stopIntro(finish) {
            if (!this.intro) return;
            this.intro.stop();
            this.intro = null;
            /** @type {Object} spirale animée */
            const inst = this.introPlot;
            this.introPlot = null;
            inst.isDragging = false;
            if (!finish) return;
            inst.updateView(false);
            // Le redessin efface la mise en valeur de la période affichée dans le panneau : on la rétablit
            if (inst.currentPlayKey) inst.highlightPeriod(inst.currentPlayKey);
        }

        /** Détruit la spirale affichée (observateurs, lecture automatique) et vide la zone. @returns {void} */
        _destroyPlot() {
            Array.from(this.plot.children).forEach(function (c) {
                if (c._spiraleInstance) c._spiraleInstance.destroy();
            });
            this.plot.innerHTML = '';
        }
    }

    global.HoloSpiral = HoloSpiral;
})(window);
