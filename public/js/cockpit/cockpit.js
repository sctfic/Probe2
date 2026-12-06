// Probe\public\js\cockpit\cockpit.js
// Author: LOPEZ Alban
// License: AGPL
// Project: https://probe.lpz.ovh/
//
// =====================================================================
//  Cockpit Probe : application (page cockpit.html)
// =====================================================================
//
//  Assemble :
//    - la station 3D (davisIss3d.js) au centre : un clic sur une pièce
//      sélectionne le COMPOSANT correspondant (anémomètre, pluviomètre…) ;
//    - la liste des capteurs à gauche, groupés par composant (clic = même
//      sélection ; Ctrl/Maj + clic = sélection libre de plusieurs capteurs) ;
//    - le pont de slides (cockpitDeck.js) qui affiche les graphiques
//      (cockpitCharts.js) des capteurs sélectionnés ;
//    - la fiche de la cible, le cadran de vent et l'état système à droite ;
//    - la spirale 3D des archives (cockpitHolo.js), projetée devant le
//      cockpit par le bouton « SPIRALE 3D » ou un double-clic sur un capteur.
//
//  Paramètres d'URL : ?station=ID (sinon la 1re station connue)
//                     &mock=1      (démonstration sur public/mock/, sans serveur)
// =====================================================================

(function () {
    'use strict';

    /** @type {number} une journée en millisecondes */
    const DAY = 864e5;

    /**
     * @typedef {Object} Component
     * Élément physique de la station, relié à des pièces 3D et à des capteurs.
     * @property {string} id               identifiant
     * @property {string} name             nom affiché
     * @property {string} glyph            pictogramme (caractère)
     * @property {(string|RegExp)[]} parts pièces 3D qui le représentent (id exact ou motif)
     * @property {string|null} focus       pièce 3D sélectionnée / zoomée quand on choisit le composant
     * @property {RegExp|null} match       capteurs rattachés (sur la clé "mesure:capteur")
     */

    /**
     * Composants de la station, dans l'ordre de rattachement des capteurs :
     * le 1er motif qui correspond à une clé capteur l'emporte.
     * @type {Component[]}
     */
    /** @type {RegExp} capteurs de vent (vitesse, direction, vecteurs Wind / Gust) : pas les trajectoires du Soleil ou de la Lune */
    const WIND_KEY = /^(speed|direction):|^vector:(wind|gust)/i;

    const COMPONENTS = [
        { id: 'sol', name: 'Capteurs de sol', glyph: '▼', parts: ['capsule-sol', 'carte-sol', 'cables-sol', 'station-sol'], focus: 'capsule-sol', match: /soil|leaf/i },
        // « battery » est la tension de la batterie de secours de la CONSOLE (collecte pendant une coupure), pas celle de l'ISS
        { id: 'console', name: 'Console · BME280 · batterie', glyph: '▣', parts: ['console', 'bme280', 'antenne-console'], focus: 'console', match: /^(pressure:|temperature:in|humidity:in|battery)/i },
        { id: 'sht31', name: 'SHT31 · T / HR ext.', glyph: '◉', parts: ['sht31', /^abri-/], focus: 'sht31', match: /^(temperature|humidity|density):/i },
        { id: 'anemometre', name: 'Anémomètre 6410', glyph: '✣', parts: ['coupelles', 'tete', 'bras', 'girouette', 'support-anemo', 'etriers-anemo'], focus: 'tete', match: WIND_KEY },
        { id: 'pluviometre', name: 'Pluviomètre', glyph: '☂', parts: ['cone', 'augets', 'support-augets', 'pics', 'corps'], focus: 'augets', match: /^rain:/i },
        { id: 'pyranometre', name: 'Pyranomètre 6450', glyph: '☀', parts: ['pyranometre', 'etagere'], focus: 'pyranometre', match: /^irradiance:/i },
        { id: 'uv', name: 'Capteur UV 6490', glyph: '✺', parts: ['uv'], focus: 'uv', match: /^uv:/i },
        { id: 'iss', name: 'ISS · SIM & radio', glyph: '⌁', parts: ['sim', 'pcb', 'antenne-iss', 'mat', 'support-iss', 'etriers-iss'], focus: 'sim', match: /signal|rssi|^tx/i },
        { id: 'astres', name: 'Astres (calculés)', glyph: '☾', parts: [], focus: null, match: /^angle:|^vector:(sun|moon)/i },
        { id: 'autres', name: 'Autres mesures', glyph: '◇', parts: [], focus: null, match: /./ }
    ];

    /**
     * Périodes d'analyse.
     * @type {Object<string,{label:string, ms:number, shift:number, shiftLabel:string, steps:number, wind:string, daily:boolean}>}
     *  ms = durée affichée, shift = décalage de la courbe de comparaison, steps = points demandés,
     *  wind = même période au format de Wind.js (loadWindPlots / getStartDate : "7d", "30d"…),
     *  daily = un point par JOUR (moyenne + min/max du jour) au lieu de « steps » points
     */
    const PERIODS = {
        '24h': { label: '24 heures', ms: DAY, shift: DAY, shiftLabel: 'J-1', steps: 288, wind: '1d', daily: false },
        '7j': { label: '7 jours', ms: 7 * DAY, shift: DAY, shiftLabel: 'J-1', steps: 480, wind: '7d', daily: false },
        '30j': { label: '30 jours', ms: 30 * DAY, shift: DAY, shiftLabel: 'J-1', steps: 720, wind: '30d', daily: false },
        '1an': { label: '1 an', ms: 365 * DAY, shift: 7 * DAY, shiftLabel: 'S-1', steps: 730, wind: '365d', daily: true }
    };

    /** @type {string[]} identifiants fixes utilisés par Wind.js dans la slide « Vent » */
    const WIND_IDS = ['windRoses-container', 'vector-container', 'prob-rose-container', 'speed-rose-container', 'first-date', 'last-date'];

    /** @type {number} vitesse du bandeau défilant des valeurs instantanées (pixels par seconde) */
    const TICKER_SPEED = 40;

    /**
     * Date de début d'une période au format de Wind.js (ex. "7d" → minuit il y a 7 jours, ISO sans millisecondes).
     * Wind.js l'attend en fonction globale (définie aussi par wind.html et dashboard.js) : elle sert
     * quand on dézoome les vecteurs par un double-clic.
     * @param {string|number} period durée ("1d", "7d", "30d", "365d"…, ou secondes)
     * @returns {string}
     */
    if (typeof window.getStartDate !== 'function') {
        window.getStartDate = function (period) {
            /** @type {Object<string,number>} secondes par unité */
            const U = { y: 365 * 86400, M: 30 * 86400, w: 7 * 86400, d: 86400, h: 3600, m: 60 };
            /** @type {RegExpMatchArray|null} nombre et unité */
            const m = typeof period === 'string' ? /^(\d+(?:\.\d+)?)([yMwdhm])$/.exec(period) : null;
            /** @type {number} durée en secondes */
            const sec = m ? Number(m[1]) * U[m[2]] : Number(period) || 0;
            /** @type {Date} début, ramené à minuit */
            const d = new Date(Date.now() - sec * 1000);
            d.setHours(0, 0, 0, 0);
            return d.toISOString().split('.')[0] + 'Z';
        };
    }

    /** @type {string[]} capteurs de la vue d'ensemble (sans sélection), s'ils existent */
    const OVERVIEW = ['temperature:outTemp', 'humidity:outHumidity', 'pressure:barometer', 'speed:Wind', 'rain:rainFall', 'irradiance:solar'];

    /** @type {URLSearchParams} paramètres de l'URL */
    const params = new URLSearchParams(location.search);
    /** @type {boolean} mode démonstration */
    const MOCK = params.get('mock') === '1';

    /**
     * État de l'application.
     * @type {{data:CockpitData|null, viewer:DavisISS3D|null, deck:SlideDeck|null, compass:Object|null, holo:HoloSpiral|null,
     *         comp:string|null, keys:string[], custom:boolean, period:string, byComp:Object<string,string[]>,
     *         series:Map<string,Promise<Series>>, lastValues:Object<string,number>, info:Object|null, mute:boolean, listSig:string, focus:string|null,
     *         ranges:Object<string,number[]>, dash:Object|null, dashGen:number}}
     *  holo = fenêtre holographique de la spirale 3D des archives ;
     *  comp = composant sélectionné (null = vue d'ensemble, 'custom' = sélection libre) ; keys = capteurs analysés ;
     *  byComp = capteurs de chaque composant ; series = cache des séries chargées ; lastValues = valeurs affichées (animations) ;
     *  mute = vrai pendant une sélection 3D faite par programme (rappel onSelect ignoré) ;
     *  listSig = signature (clés triées) des capteurs affichés dans la liste ;
     *  focus = capteur choisi dans la liste (sa courbe s'affiche d'abord, la carte thermique le montre) ;
     *  ranges = minimum / maximum de chaque capteur sur la période (clé "capteur|période") ;
     *  dash = tableau de doubles jauges affiché en vue d'ensemble (null sinon) ; dashGen = génération de son chargement
     */
    const S = {
        data: null, viewer: null, deck: null, compass: null, holo: null,
        comp: null, keys: [], custom: false, period: '7j', byComp: {},
        series: new Map(), lastValues: {}, info: null, mute: false, listSig: '', focus: null,
        ranges: {}, dash: null, dashGen: 0
    };

    /**
     * Sélectionne une pièce 3D par programme, sans que le rappel onSelect de la
     * visionneuse ne relance une sélection (évite de reconstruire les slides deux fois).
     * @param {string|null} partId pièce à sélectionner (null = aucune)
     * @returns {void}
     */
    function select3d(partId) {
        S.mute = true;
        try { S.viewer.select(partId); } finally { S.mute = false; }
    }

    /** @type {function(string):HTMLElement|null} raccourci getElementById */
    const $ = function (id) { return document.getElementById(id); };

    // =================================================================
    //  OUTILS
    // =================================================================

    /**
     * Composant d'une pièce 3D.
     * @param {string} partId identifiant de pièce @returns {Component|null}
     */
    function compOfPart(partId) {
        return COMPONENTS.find(function (c) {
            return c.parts.some(function (p) { return p instanceof RegExp ? p.test(partId) : p === partId; });
        }) || null;
    }

    /**
     * Composant d'un capteur (1er motif correspondant).
     * @param {string} key clé capteur @returns {Component}
     */
    function compOfKey(key) {
        return COMPONENTS.find(function (c) { return c.match && c.match.test(key); }) || COMPONENTS[COMPONENTS.length - 1];
    }

    /**
     * Composant par identifiant.
     * @param {string|null} id @returns {Component|null}
     */
    function compById(id) { return COMPONENTS.find(function (c) { return c.id === id; }) || null; }

    /**
     * Texte d'une valeur lue (nombre formaté, texte tel quel).
     * @param {*} v @returns {string}
     */
    function txt(v) { return typeof v === 'number' ? CockpitCharts.nf(v) : (v === null || v === undefined ? '--' : String(v)); }

    /**
     * Échappe un texte pour l'insérer en HTML.
     * @param {*} s @returns {string}
     */
    function esc(s) { return String(s).replace(/[&<>"]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; }); }

    /**
     * Âge lisible d'une date (« il y a 3 min »).
     * @param {Date|null} d @returns {string}
     */
    function age(d) {
        if (!d) return '—';
        /** @type {number} secondes écoulées */
        const s = Math.max(0, (Date.now() - d.getTime()) / 1000);
        if (s < 90) return 'il y a ' + Math.round(s) + ' s';
        if (s < 5400) return 'il y a ' + Math.round(s / 60) + ' min';
        if (s < 172800) return 'il y a ' + Math.round(s / 3600) + ' h';
        return 'il y a ' + Math.round(s / 86400) + ' j';
    }

    /**
     * Anime un nombre affiché (compteur) de son ancienne à sa nouvelle valeur, avec un flash.
     * @param {HTMLElement} el élément texte @param {string} key clé mémorisant la dernière valeur
     * @param {*} value nouvelle valeur @returns {void}
     */
    function tween(el, key, value) {
        if (!el) return;
        /** @type {number|undefined} valeur précédente */
        const from = S.lastValues[key];
        if (typeof value !== 'number' || !isFinite(value) || typeof from !== 'number' || from === value) {
            el.textContent = txt(value);
            if (typeof value === 'number') S.lastValues[key] = value;
            return;
        }
        S.lastValues[key] = value;
        /** @type {number} début de l'animation */
        const t0 = performance.now();
        /** @type {HTMLElement} tuile / ligne à faire clignoter */
        const host = el.closest('.cp-tile, .cp-read') || el;
        host.classList.remove('flash-up', 'flash-down');
        void host.offsetWidth;
        host.classList.add(value > from ? 'flash-up' : 'flash-down');
        (function step(now) {
            /** @type {number} avancement 0..1 (ease-out) */
            const k = Math.min(1, (now - t0) / 900), e = 1 - Math.pow(1 - k, 3);
            el.textContent = txt(from + (value - from) * e);
            if (k < 1) requestAnimationFrame(step); else el.textContent = txt(value);
        })(t0);
    }

    /**
     * Série d'un capteur pour la période courante, mémorisée (partagée entre slides).
     * Chargée depuis début − décalage de comparaison, pour tracer la période précédente.
     * @param {string} key clé capteur @returns {Promise<Series>}
     */
    function getSeries(key) {
        /** @type {Object} période */
        const P = PERIODS[S.period];
        /** @type {string} clé de cache */
        const ck = key + '|' + S.period;
        if (!S.series.has(ck)) {
            /** @type {number} maintenant */
            const now = Date.now();
            /** @type {Date} bornes : période + décalage de comparaison, jusqu'aux prévisions (+2 jours) */
            const a = new Date(now - P.ms - P.shift), b = new Date(now + 2 * DAY);
            /** @type {Promise<Series>} chargement (retiré du cache en cas d'échec) */
            let p;
            if (!P.daily) p = S.data.series(key, a, b, Math.round(P.steps * (1 + P.shift / P.ms)));
            // Longue période : un point par jour entier (sinon les fenêtres de ~12 h glissent entre jour et nuit).
            // Pluie : cumul du jour (le serveur somme la pluie) ; autres capteurs : moyenne + min / max du jour.
            else if (/^rain:/i.test(key)) p = S.data.series(key, d3.timeDay.floor(a), b, Math.round((b - d3.timeDay.floor(a)) / DAY));
            else p = S.data.daily(key, d3.timeDay.floor(a), b);
            p.catch(function () { S.series.delete(ck); });
            S.series.set(ck, p);
        }
        return S.series.get(ck);
    }

    /**
     * Série d'un capteur pour la carte thermique : une valeur par heure, sur le passé seulement.
     * La période est calée sur des limites franches (minuit, ou lundi minuit si les lignes sont
     * des semaines) et on demande autant de points que d'heures : le serveur moyenne alors
     * fenêtre par fenêtre d'une heure (intervalle arrondi à 5 min, ici 3 600 s).
     * Les courbes, elles, ont trop peu de points pour remplir chaque case (ex. 1 point / 12 h sur 1 an).
     * @param {string} key clé capteur
     * @returns {{weekly:boolean, domain:Date[], series:Promise<Series>}} lignes par semaine ?, bornes [début, fin], série
     */
    function getHeatSeries(key) {
        /** @type {Object} période */
        const P = PERIODS[S.period];
        /** @type {boolean} une ligne par semaine au-delà de 60 jours (sinon une ligne par jour) */
        const weekly = P.ms > 60 * DAY;
        /** @type {Date} fin : début de l'heure en cours (dernière heure complète) */
        const end = d3.timeHour.floor(new Date());
        /** @type {Date} début : minuit (ou lundi minuit) de la première ligne */
        const start = (weekly ? d3.timeMonday : d3.timeDay).floor(new Date(end.getTime() - P.ms));
        /** @type {string} clé de cache */
        const ck = 'heat|' + key + '|' + S.period;
        if (!S.series.has(ck)) {
            /** @type {Promise<Series>} chargement (retiré du cache en cas d'échec) */
            const p = S.data.series(key, start, end, Math.round((end - start) / 3600000));
            p.catch(function () { S.series.delete(ck); });
            S.series.set(ck, p);
        }
        return { weekly: weekly, domain: [start, end], series: S.series.get(ck) };
    }

    /**
     * Période affichée : du début de période jusqu'au dernier point (prévisions comprises) ou maintenant.
     * @param {Series[]} list séries @returns {Date[]} [début, fin]
     */
    function domainOf(list) {
        /** @type {number} maintenant */
        const now = Date.now();
        /** @type {number} dernier instant disponible */
        const last = d3.max(list, function (s) { return s.points.length ? s.points[s.points.length - 1].date.getTime() : 0; }) || now;
        return [new Date(now - PERIODS[S.period].ms), new Date(Math.max(now, Math.min(last, now + 2 * DAY)))];
    }

    // =================================================================
    //  DÉMARRAGE
    // =================================================================

    /**
     * Journal de démarrage façon terminal de bord.
     * @param {string} line ligne à ajouter @param {string} [cls] classe (ok, warn) @returns {void}
     */
    function bootLog(line, cls) {
        /** @type {HTMLElement} ligne */
        const p = document.createElement('div');
        p.className = 'cp-boot-line ' + (cls || '');
        p.textContent = line;
        $('cp-boot-log').appendChild(p);
    }

    /**
     * Point d'entrée : station, 3D, panneaux, données, minuteries.
     * @returns {Promise<void>}
     */
    async function start() {
        bootLog('> PROBE COCKPIT · INITIALISATION DU NOYAU');
        /** @type {string|null} station demandée */
        let station = params.get('station');
        S.data = new CockpitData(station || 'VP2_Serramoune', MOCK);
        if (MOCK) bootLog('> MODE SIMULATION : DONNÉES DE DÉMONSTRATION', 'warn');
        if (!station) {
            try {
                /** @type {{id:string}[]} stations connues */
                const list = await S.data.stations();
                if (list.length) station = list[0].id;
            } catch (e) { /* station par défaut */ }
            if (station) S.data.stationId = station;
        }
        bootLog('> LIAISON STATION ' + S.data.stationId + ' …');
        $('cp-mode').textContent = MOCK ? 'SIMULATION' : 'LIVE';
        // Mode démo : les graphiques repris de Wind.js et spiralPlot.js interrogent eux-mêmes l'API
        S.data.installMockQueries();
        $('cp-mode').classList.toggle('sim', MOCK);

        initViewer();
        initDeck();
        initControls();
        initHolo();
        clock();
        setInterval(clock, 1000);

        try {
            await refreshConditions(true);
            bootLog('> TÉLÉMÉTRIE : ' + Object.keys(S.data.sensors).length + ' CAPTEURS EN LIGNE', 'ok');
        } catch (e) {
            bootLog('> ÉCHEC TÉLÉMÉTRIE : ' + e.message, 'warn');
        }
        S.data.info().then(showInfo).catch(function () { });
        refreshStatus();
        bootLog('> ASSEMBLAGE DU MODÈLE ISS VP2+ …');
        bootLog('> SYSTÈMES NOMINAUX · BON VOL', 'ok');

        // Fin du démarrage : le voile se lève, les panneaux pivotent en place, la station s'assemble
        setTimeout(function () {
            document.body.classList.add('booted');
            setTimeout(function () { S.viewer.setExplode(0); }, 500);
            selectOverview();
        }, MOCK ? 900 : 600);

        setInterval(function () { refreshConditions(false).catch(function () { }); }, 60 * 1000);
        setInterval(refreshStatus, 15 * 1000);
        setInterval(hudTick, 200);
        // Les séries se périment : on vide le cache toutes les 5 minutes (les slides gardent leur dessin)
        setInterval(function () { S.series.clear(); }, 5 * 60 * 1000);
    }

    // =================================================================
    //  STATION 3D
    // =================================================================

    /** Crée la visionneuse 3D et la relie aux sélections. @returns {void} */
    function initViewer() {
        S.viewer = new DavisISS3D($('cp-iss'), {
            mode: 'wire', explode: 1, autoRotate: true, focusZoom: true, baseZoom: 0.65,   // filaire par défaut (bouton FILAIRE allumé) ; zoom réduit pour laisser la place aux étiquettes de valeurs
            lineColor: '#35d6ff', highlightColor: '#ffb347', bgColor: '#050b12', textColor: '#6fd8ff',
            // Étiquettes de valeurs : hors du bloc « CIBLE » (haut) et des boutons + bandeau (bas)
            calloutInsets: { top: 70, bottom: 76, side: 12 },
            onCallout: function (id) {
                /** @type {Object|undefined} étiquette cliquée */
                const c = CALLOUTS.find(function (x) { return x.comp === id; });
                if (!c) return;
                /** @type {string|null} capteur principal de l'étiquette */
                const k = pickKey(c.main);
                selectComponent(c.comp, false, k && S.data.hasHistory(k) ? k : null);
            },
            onHover: function (part) {
                $('cp-hover').textContent = part ? '▸ ' + part.name : '—';
                /** @type {Component|null} composant survolé */
                const c = part ? compOfPart(part.id) : null;
                document.querySelectorAll('.cp-group').forEach(function (g) { g.classList.toggle('hot', !!c && g.dataset.comp === c.id); });
            },
            onSelect: function (part) {
                if (S.mute) return;
                if (!part) { if (S.comp && S.comp !== 'custom' && S.comp !== 'astres' && S.comp !== 'autres') selectOverview(true); return; }
                /** @type {Component|null} composant de la pièce cliquée */
                const c = compOfPart(part.id);
                if (c) selectComponent(c.id, true, null, part);
            }
        });
    }

    /**
     * Fournit les valeurs courantes à la 3D : écran LCD de la console, vent (moulinet / girouette), pluie.
     * @returns {void}
     */
    function feedViewer() {
        /** @type {Object<string,Object>} fiches capteurs */
        const sn = S.data.sensors || {};
        /** @type {function(string):number|undefined} valeur convertie numérique */
        const num = function (k) { const r = S.data.reading(k); return r && typeof r.value === 'number' ? r.value : undefined; };
        S.viewer.setData({
            temperature: num('temperature:outTemp'), humidity: num('humidity:outHumidity'),
            pressure: num('pressure:barometer'), rain: num('rain:rainFall')
        });
        /** @type {Object|undefined} vitesse du vent (valeur brute + unité) */
        const ws = sn['speed:Wind'];
        if (ws && typeof ws.Value === 'number') {
            /** @type {number} vitesse en m/s, comme l'attend la 3D */
            const ms = /km/i.test(ws.Unit || '') ? ws.Value / 3.6 : ws.Value;
            S.viewer.setWind(ms, sn['direction:Wind'] && typeof sn['direction:Wind'].Value === 'number' ? sn['direction:Wind'].Value : 0);
        }
        /** @type {string|undefined} capteur d'intensité de pluie s'il existe */
        const rr = Object.keys(sn).find(function (k) { return /^(rain:)?rainRate$/i.test(k); });
        S.viewer.setRainRate(rr ? num(rr) || 0 : 0);
    }

    /** Lectures du HUD de la baie 3D (cap, site, zoom). @returns {void} */
    function hudTick() {
        if (!S.viewer) return;
        /** @type {number} cap en degrés 0..359 */
        const yaw = ((S.viewer.yaw * 180 / Math.PI) % 360 + 360) % 360;
        $('cp-yaw').textContent = String(Math.round(yaw)).padStart(3, '0') + '°';
        $('cp-pitch').textContent = (S.viewer.pitch * 180 / Math.PI).toFixed(0) + '°';
        $('cp-zoom').textContent = '×' + S.viewer.zoom.toFixed(1);
    }

    // =================================================================
    //  VUE D'ENSEMBLE : DOUBLES JAUGES + ÉTIQUETTES DE VALEURS SUR LA 3D
    // =================================================================

    /**
     * @typedef {Object} DashGroup
     * Carte du tableau par défaut : une grandeur, deux capteurs liés.
     * @property {string} id     identifiant
     * @property {string} title  titre de la carte
     * @property {string} icon   icône (voir CockpitDash.ICONS)
     * @property {number[]} [domain] échelle imposée (ex. 0..100 % pour l'humidité)
     * @property {{keys:string[], label:string}[]} arcs capteurs : clés candidates (la 1re présente l'emporte) et libellé
     */

    /** @type {DashGroup[]} cartes du tableau par défaut (les capteurs restants sont ajoutés par composant, deux à deux) */
    const DASH = [
        { id: 'temp', title: 'Température', icon: 'thermo', arcs: [{ keys: ['temperature:outTemp', 'outTemp'], label: 'Extérieure' }, { keys: ['temperature:inTemp', 'inTemp'], label: 'Intérieure' }] },
        { id: 'hum', title: 'Humidité', icon: 'drop', domain: [0, 100], arcs: [{ keys: ['humidity:outHumidity', 'outHumidity'], label: 'Extérieure' }, { keys: ['humidity:inHumidity', 'inHumidity'], label: 'Intérieure' }] },
        { id: 'sun', title: 'Soleil', icon: 'sun', arcs: [{ keys: ['irradiance:solar', 'solar'], label: 'Irradiance' }, { keys: ['uv:UV', 'UV'], label: 'UV' }] },
        { id: 'wind', title: 'Vent', icon: 'wind', arcs: [{ keys: ['speed:Wind', 'windSpeed'], label: 'Moyen' }, { keys: ['speed:Gust', 'windGust10Min'], label: 'Rafale' }] },
        { id: 'rain', title: 'Pluie', icon: 'rain', arcs: [{ keys: ['dayRain'], label: 'Aujourd\'hui' }, { keys: ['rainRate'], label: 'Intensité' }] },
        { id: 'console', title: 'Console', icon: 'gauge', arcs: [{ keys: ['pressure:barometer', 'barometer'], label: 'Pression' }, { keys: ['battery'], label: 'Batterie' }] },
        { id: 'soil', title: 'Sol', icon: 'plant', arcs: [{ keys: ['soilMoisture:soilMoisture'], label: 'Humidité' }, { keys: ['temperature:soilTemp'], label: 'Température' }] },
        { id: 'feel', title: 'Ressenti', icon: 'flame', arcs: [{ keys: ['temperature:THSW_calc', 'THSW'], label: 'THSW' }, { keys: ['dewPoint'], label: 'Point de rosée' }] },
        { id: 'pv', title: 'Panneau solaire', icon: 'panel', arcs: [{ keys: ['irradiance:PowerPannelByTemp_calc'], label: 'Réel' }, { keys: ['irradiance:PerfecPannel_calc'], label: 'Idéal' }] },
        { id: 'et', title: 'Évapotranspiration', icon: 'vapor', arcs: [{ keys: ['dayET'], label: 'Aujourd\'hui' }, { keys: ['monthET'], label: 'Ce mois' }] },
        { id: 'sunmax', title: 'Soleil · maximums', icon: 'sun', arcs: [{ keys: ['irradiance:solarMax'], label: 'Irradiance max' }, { keys: ['uv:UVMax'], label: 'UV max' }] },
        { id: 'pluvio', title: 'Pluviomètre', icon: 'rain', arcs: [{ keys: ['rain:rainFall'], label: 'Pluie' }, { keys: ['rain:ET'], label: 'ET' }] },
        { id: 'air', title: 'Air', icon: 'air', arcs: [{ keys: ['density:AirWater_calc'], label: 'Masse d\'eau' }] }
    ];

    /** @type {Object<string,string>} icône des cartes ajoutées automatiquement, selon la famille de mesure */
    const DASH_ICON = { temperature: 'thermo', humidity: 'drop', irradiance: 'sun', uv: 'sun', speed: 'wind', rain: 'rain', pressure: 'gauge', density: 'air', soilMoisture: 'plant' };

    /** @type {string[]} couleurs des arcs : extérieur (1er capteur), intérieur (2e) */
    const DASH_COLORS = ['#00e5ff', '#ffb347'];

    /**
     * @typedef {Object} CalloutDef
     * Étiquette de valeur sur la 3D, accrochée à la pièce d'un composant.
     * @property {string} comp  composant (clic = sa sélection)
     * @property {string} part  pièce 3D d'où part la flèche
     * @property {string} title titre de la boîte
     * @property {string[]} main capteur principal (clés candidates)
     * @property {{keys:string[], label:string}[]} sub capteurs de la ligne secondaire
     * @property {string} color couleur d'accent
     */

    /** @type {CalloutDef[]} étiquettes de valeurs de la 3D */
    const CALLOUTS = [
        { comp: 'anemometre', part: 'tete', title: 'VENT', main: ['speed:Wind', 'windSpeed'], sub: [{ keys: ['speed:Gust'], label: 'rafale' }], color: '#35d6ff' },
        { comp: 'sht31', part: 'sht31', title: 'EXTÉRIEUR', main: ['temperature:outTemp', 'outTemp'], sub: [{ keys: ['humidity:outHumidity', 'outHumidity'], label: 'HR' }], color: '#00e5ff' },
        { comp: 'pluviometre', part: 'augets', title: 'PLUIE DU JOUR', main: ['dayRain'], sub: [{ keys: ['rainRate'], label: 'intensité' }], color: '#4da3ff' },
        { comp: 'pyranometre', part: 'pyranometre', title: 'RAYONNEMENT', main: ['irradiance:solar', 'solar'], sub: [{ keys: ['irradiance:solarMax'], label: 'max' }], color: '#ffb347' },
        { comp: 'uv', part: 'uv', title: 'UV', main: ['uv:UV', 'UV'], sub: [{ keys: ['uv:UVMax'], label: 'max' }], color: '#ff2fa8' },
        { comp: 'console', part: 'console', title: 'CONSOLE', main: ['pressure:barometer', 'barometer'], sub: [{ keys: ['temperature:inTemp', 'inTemp'], label: 'int' }, { keys: ['battery'], label: 'batt' }], color: '#39ff14' },
        { comp: 'sol', part: 'capsule-sol', title: 'SOL', main: ['soilMoisture:soilMoisture'], sub: [{ keys: ['temperature:soilTemp'], label: 'T' }], color: '#c8a35a' }
    ];

    /**
     * Échelles par défaut, selon l'unité, quand la période n'apporte pas de minimum / maximum
     * (capteurs sans historique : cumul du jour, batterie…).
     * @type {Object<string,number[]>} unité (minuscules) → [bas, haut]
     */
    const UNIT_RANGES = {
        '°c': [-10, 40], '°f': [14, 104], '%': [0, 100], 'hpa': [980, 1040], 'mbar': [980, 1040], 'inhg': [28.9, 30.7],
        'km/h': [0, 60], 'm/s': [0, 17], 'mph': [0, 40], 'kn': [0, 32], 'mm': [0, 30], 'mm/h': [0, 30], 'in': [0, 1.2],
        'w/m²': [0, 1100], 'v': [0, 5.5], 'cb': [0, 200], 'uvi': [0, 11]
    };

    /** @type {RegExp} unités des grandeurs qui peuvent être négatives (températures) : jauge à zéro centré */
    const SIGNED_UNIT = /^°[cf]$/i;

    /**
     * Le capteur peut-il être négatif ? (température, ou valeur / plage de période déjà négative)
     * @param {string} key clé capteur @returns {boolean}
     */
    function isSigned(key) {
        /** @type {Object|null} lecture */
        const r = S.data.reading(key);
        /** @type {number[]|undefined} plage de la période */
        const rg = S.ranges[key + '|' + S.period];
        return !!r && (SIGNED_UNIT.test(String(r.unit || '')) || (typeof r.value === 'number' && r.value < 0) || (!!rg && rg[0] < 0));
    }

    /**
     * Échelle d'une jauge à partir des valeurs à contenir :
     *   - grandeur positive (pluie, humidité, pression…) : de 0 au maximum arrondi ;
     *   - grandeur signée (température…) : symétrique autour de 0 (le zéro tombe au milieu de l'arc, en haut).
     * @param {number[]} vals valeurs à contenir @param {boolean} signed grandeur signée
     * @returns {number[]} [bas, haut]
     */
    function scaleFrom(vals, signed) {
        /** @type {number} plus grande valeur absolue, avec 5 % de marge */
        const m = (d3.max(vals, function (v) { return Math.abs(v); }) || 1) * 1.05;
        /** @type {number} borne haute arrondie */
        const top = d3.scaleLinear().domain([0, m]).nice(4).domain()[1];
        return signed ? [-top, top] : [0, top];
    }

    /**
     * Minimum / maximum d'une liste de points, dans l'unité de l'INSTANTANÉ du capteur : valeurs brutes pour les
     * indices (index UV, voir CockpitData.rawInstant), sinon converties ; les séries journalières apportent leurs min / max du jour.
     * @param {SeriesPoint[]} pts points @param {string} key clé capteur
     * @returns {number[]} [minimum, maximum] (indéfinis si aucun point)
     */
    function extentOf(pts, key) {
        /** @type {boolean} lecture brute */
        const raw = S.data.rawInstant(key);
        return [
            d3.min(pts, function (p) { return raw ? (p.rawLo !== undefined ? p.rawLo : p.raw) : (p.lo !== undefined ? p.lo : p.value); }),
            d3.max(pts, function (p) { return raw ? (p.rawHi !== undefined ? p.rawHi : p.raw) : (p.hi !== undefined ? p.hi : p.value); })
        ];
    }

    /**
     * Première clé candidate présente avec une valeur numérique.
     * @param {string[]} keys clés candidates @returns {string|null}
     */
    function pickKey(keys) {
        return keys.find(function (k) { const r = S.data.reading(k); return r && typeof r.value === 'number' && isFinite(r.value); }) || null;
    }

    /**
     * Échelle d'un ou plusieurs capteurs (voir scaleFrom) : contient le minimum / maximum de la période (S.ranges)
     * et les valeurs actuelles ; à défaut de période, l'échelle par défaut de l'unité.
     * @param {string[]} keys capteurs partageant l'échelle @param {number[]} [fixed] échelle imposée
     * @returns {number[]} [bas, haut]
     */
    function scaleOf(keys, fixed) {
        if (fixed) return fixed.slice();
        /** @type {number[]} valeurs connues : extrêmes de la période + valeurs actuelles */
        const vals = [];
        /** @type {boolean} au moins une plage de période connue */
        let hasRange = false;
        keys.forEach(function (k) {
            /** @type {number[]|undefined} plage de la période */
            const rg = S.ranges[k + '|' + S.period];
            if (rg) { vals.push(rg[0], rg[1]); hasRange = true; }
            /** @type {Object|null} lecture */
            const r = S.data.reading(k);
            if (r && typeof r.value === 'number') vals.push(r.value);
        });
        /** @type {Object|null} lecture du 1er capteur (unité) */
        const r0 = S.data.reading(keys[0]);
        /** @type {number[]|undefined} échelle par défaut de l'unité */
        const def = r0 && UNIT_RANGES[String(r0.unit || '').toLowerCase()];
        if (!hasRange && def) vals.push(def[0], def[1]);
        if (!vals.length) return [0, 1];
        return scaleFrom(vals, keys.some(isSigned));
    }

    /**
     * Cartes du tableau : groupes définis (DASH), puis capteurs restants regroupés deux à deux par composant.
     * @returns {DashCard[]}
     */
    function dashCards() {
        /** @type {Object} période */
        const P = PERIODS[S.period];
        /** @type {Object<string,boolean>} capteurs déjà placés */
        const used = {};
        /** @type {{id:string,title:string,icon:string,domain:(number[]|undefined),arcs:{key:string,label:string}[]}[]} cartes à construire */
        const specs = [];
        DASH.forEach(function (g) {
            /** @type {{key:string,label:string}[]} capteurs présents */
            const arcs = g.arcs.map(function (a) { const k = pickKey(a.keys); return k ? { key: k, label: a.label } : null; }).filter(Boolean);
            g.arcs.forEach(function (a) { a.keys.forEach(function (k) { used[k] = true; }); });
            if (arcs.length) specs.push({ id: g.id, title: g.title, icon: g.icon, domain: g.domain, arcs: arcs });
        });
        // Capteurs restants : mesures « famille:capteur » numériques avec historique (les clés sans « : » sont
        // des doublons de la trame console), deux par carte et par composant
        COMPONENTS.forEach(function (c) {
            /** @type {string[]} capteurs restants du composant */
            const left = (S.byComp[c.id] || []).filter(function (k) { return !used[k] && k.indexOf(':') > 0 && S.data.hasHistory(k) && pickKey([k]); });
            for (let i = 0; i < left.length; i += 2) {
                /** @type {string[]} paire */
                const pair = left.slice(i, i + 2);
                specs.push({
                    id: 'auto-' + pair.join('+'), title: c.name, icon: DASH_ICON[pair[0].split(':')[0]] || 'star',
                    arcs: pair.map(function (k) { const r = S.data.reading(k); return { key: k, label: r ? r.label : k }; })
                });
            }
        });
        return specs.map(function (sp) {
            /** @type {Object[]} lectures */
            const reads = sp.arcs.map(function (a) { return S.data.reading(a.key); });
            /** @type {boolean} même unité : une seule échelle pour les deux arcs */
            const shared = sp.arcs.length === 2 && reads[0].unit === reads[1].unit;
            /** @type {number[]} échelle commune */
            const common = shared ? scaleOf(sp.arcs.map(function (a) { return a.key; }), sp.domain) : null;
            return {
                id: sp.id, title: sp.title, icon: sp.icon, period: P.label,
                arcs: sp.arcs.map(function (a, i) {
                    /** @type {number[]} échelle de l'arc */
                    const sc = common || scaleOf([a.key], sp.domain);
                    /** @type {number[]|undefined} plage de la période */
                    const rg = S.ranges[a.key + '|' + S.period];
                    return {
                        key: a.key, label: a.label, value: reads[i].value, text: txt(reads[i].value),
                        unit: reads[i].unit === 'cardinal' ? '' : reads[i].unit,
                        lo: sc[0], hi: sc[1], rlo: rg ? rg[0] : null, rhi: rg ? rg[1] : null, color: DASH_COLORS[i]
                    };
                })
            };
        });
    }

    /**
     * Charge le minimum / maximum sur la période de chaque capteur à historique (séries déjà en cache le plus souvent).
     * Les points futurs (prévisions) sont exclus ; les séries journalières apportent leurs min / max du jour.
     * @param {string[]} keys capteurs @returns {Promise<void>}
     */
    async function loadRanges(keys) {
        /** @type {Object} période */
        const P = PERIODS[S.period];
        /** @type {number} bornes de la période (ms) */
        const t0 = Date.now() - P.ms, t1 = Date.now();
        await Promise.all(keys.filter(function (k) { return S.data.hasHistory(k); }).map(function (k) {
            return getSeries(k).then(function (s) {
                /** @type {Object[]} points de la période */
                const pts = s.points.filter(function (p) { return p.date >= t0 && p.date <= t1; });
                if (!pts.length) return;
                S.ranges[k + '|' + S.period] = extentOf(pts, k);
            }).catch(function () { /* capteur sans série : échelle par défaut */ });
        }));
    }

    /**
     * Affiche le tableau de doubles jauges à la place du pont de slides (vue d'ensemble).
     * @returns {Promise<void>}
     */
    async function showDash() {
        /** @type {number} génération de cet affichage (une sélection entre-temps l'annule) */
        const gen = ++S.dashGen;
        /** @type {HTMLElement} zone du tableau */
        const el = $('cp-dash');
        $('cp-deck').classList.add('dash-mode');
        S.deck.setSlides([]);
        if (!S.dash) el.innerHTML = '<div class="cp-loading"><i></i><span>ACQUISITION</span></div>';
        /** @type {DashCard[]} cartes (échelles provisoires) */
        let cards = dashCards();
        await loadRanges([].concat.apply([], cards.map(function (c) { return c.arcs.map(function (a) { return a.key; }); })));
        if (gen !== S.dashGen || S.comp !== null) return;
        cards = dashCards();
        S.dash = CockpitDash.build(el, cards, compareCard);
        S.dash.play();
        feedCallouts();
    }

    /**
     * Clic sur une carte du tableau : ouvre directement le graphique de comparaison de ses capteurs
     * (sélection libre des deux capteurs, slide « Comparaison » en premier). Une carte qui n'a qu'un
     * capteur à historique ouvre sa courbe ; sans historique, l'analyse de son composant.
     * @param {DashCard} card carte cliquée @returns {void}
     */
    function compareCard(card) {
        /** @type {string[]} capteurs de la carte */
        const keys = card.arcs.map(function (a) { return a.key; });
        /** @type {string[]} capteurs à historique */
        const hist = keys.filter(function (k) { return S.data.hasHistory(k); });
        if (hist.length < 2) {
            selectComponent(compOfKey(hist[0] || keys[0]).id, false, hist[0] || null);
            return;
        }
        S.keys = keys; S.custom = true; S.comp = 'custom'; S.focus = null;
        afterSelect('COMPARAISON · ' + card.title, 'compare');
    }

    /** Revient au pont de slides (une sélection est active). @returns {void} */
    function hideDash() {
        S.dashGen++;
        S.dash = null;
        $('cp-deck').classList.remove('dash-mode');
    }

    /**
     * Étiquettes de valeurs de la 3D : une par composant présent, avec la jauge de sa valeur principale
     * (position dans l'échelle de la période, comme sur le tableau).
     * @returns {void}
     */
    function feedCallouts() {
        if (!S.viewer || !S.data.sensors) return;
        S.viewer.setCallouts(CALLOUTS.map(function (c) {
            /** @type {string|null} capteur principal */
            const k = pickKey(c.main);
            if (!k) return null;
            /** @type {Object} lecture */
            const r = S.data.reading(k);
            /** @type {number[]} échelle */
            const sc = scaleOf([k]);
            /** @type {string[]} ligne secondaire */
            const sub = c.sub.map(function (s) {
                /** @type {string|null} capteur */
                const sk = pickKey(s.keys);
                if (!sk) return '';
                /** @type {Object} lecture */
                const sr = S.data.reading(sk);
                return s.label + ' ' + txt(sr.value) + (sr.unit && sr.unit !== 'cardinal' ? ' ' + sr.unit : '');
            }).filter(Boolean);
            return {
                id: c.comp, part: c.part, title: c.title, value: txt(r.value), unit: r.unit === 'cardinal' ? '' : r.unit,
                sub: sub.join(' · '), frac: (r.value - sc[0]) / ((sc[1] - sc[0]) || 1),
                zero: (0 - sc[0]) / ((sc[1] - sc[0]) || 1), color: c.color
            };
        }).filter(Boolean));
    }

    // =================================================================
    //  SÉLECTION → SLIDES
    // =================================================================

    /**
     * Vue d'ensemble (aucune sélection).
     * @param {boolean} [fromViewer] vrai si la désélection vient de la 3D (ne pas la renvoyer)
     * @returns {void}
     */
    function selectOverview(fromViewer) {
        S.comp = null; S.custom = false; S.focus = null;
        S.keys = OVERVIEW.filter(function (k) { return S.data.sensors && S.data.sensors[k]; });
        if (!fromViewer && S.viewer.getSelected()) select3d(null);
        afterSelect('VUE D\'ENSEMBLE', null);
    }

    /**
     * Sélectionne un composant (depuis la 3D ou la liste).
     * @param {string} id composant
     * @param {boolean} fromViewer vrai si le clic vient de la 3D
     * @param {string|null} [focusKey] capteur dont la courbe doit être affichée en premier
     * @param {Object} [part] pièce 3D cliquée (pour la fiche)
     * @returns {void}
     */
    function selectComponent(id, fromViewer, focusKey, part) {
        /** @type {Component|null} composant */
        const c = compById(id);
        if (!c) return;
        S.comp = id; S.custom = false;
        S.focus = focusKey || null;
        S.keys = (S.byComp[id] || []).slice();
        if (!fromViewer) {
            /** @type {Object|null} sélection 3D actuelle */
            const cur = S.viewer.getSelected();
            if (c.focus && (!cur || compOfPart(cur.id) !== c)) select3d(c.focus);
            else if (!c.focus && cur) select3d(null);
        }
        afterSelect(c.name, focusKey ? 'courbe:' + focusKey : null, part);
    }

    /**
     * Ajoute / retire un capteur d'une sélection libre (Ctrl / Maj + clic).
     * @param {string} key clé capteur @returns {void}
     */
    function toggleKey(key) {
        if (!S.custom) { S.keys = []; S.custom = true; S.comp = 'custom'; S.focus = null; }
        /** @type {number} position du capteur dans la sélection */
        const i = S.keys.indexOf(key);
        if (i >= 0) S.keys.splice(i, 1); else S.keys.push(key);
        if (!S.keys.length) { selectOverview(); return; }
        afterSelect('SÉLECTION LIBRE · ' + S.keys.length + ' CAPTEUR' + (S.keys.length > 1 ? 'S' : ''), 'compare');
    }

    /**
     * Met à jour la liste, la fiche et les slides après un changement de sélection.
     * @param {string} title titre du pont @param {string|null} keepId slide à montrer en premier
     * @param {Object} [part] pièce 3D cliquée
     * @returns {void}
     */
    function afterSelect(title, keepId, part) {
        $('cp-deck-title').textContent = title.toUpperCase();
        $('cp-target').textContent = S.comp === null ? 'STATION COMPLÈTE' : title.toUpperCase();
        markSelection();
        renderCard(part);
        buildSlides(keepId);
    }

    /** Surligne dans la liste le groupe et les capteurs sélectionnés. @returns {void} */
    function markSelection() {
        document.querySelectorAll('.cp-group').forEach(function (g) { g.classList.toggle('sel', !S.custom && g.dataset.comp === S.comp); });
        document.querySelectorAll('.cp-tile').forEach(function (t) { t.classList.toggle('sel', S.keys.indexOf(t.dataset.key) >= 0 && (S.custom || S.comp !== null)); });
    }

    /**
     * Construit les slides des capteurs sélectionnés.
     * Ordre : instantané (jauges), une courbe par capteur, radar + vecteurs si vent, comparaison, carte thermique.
     * @param {string|null} keepId slide à rendre active si présente
     * @returns {void}
     */
    function buildSlides(keepId) {
        // Vue d'ensemble : le tableau de doubles jauges occupe toute la zone d'analyse
        if (S.comp === null) { showDash(); return; }
        hideDash();
        /** @type {Object} période */
        const P = PERIODS[S.period];
        /** @type {string[]} capteurs à historique numérique */
        const num = S.keys.filter(function (k) { return S.data.hasHistory(k); }).slice(0, 6);
        /** @type {boolean} la sélection concerne le vent */
        const wind = S.keys.some(function (k) { return WIND_KEY.test(k); });
        /** @type {SlideDef[]} slides */
        const defs = [];

        if (S.keys.length) {
            defs.push({
                id: 'jauges', title: 'Instantané', sub: S.keys.length + ' capteur' + (S.keys.length > 1 ? 's' : '') + ' · min / max ' + P.label, tag: 'JAUGES',
                render: async function (el) {
                    /** @type {Series[]} séries (bornes des jauges), échecs ignorés */
                    const list = await Promise.all(num.map(function (k) { return getSeries(k).catch(function () { return null; }); }));
                    /** @type {number} début de période */
                    const t0 = Date.now() - P.ms;
                    return CockpitCharts.gauges(el, S.keys.slice(0, 8).map(function (k, i) {
                        /** @type {Object|null} lecture */
                        const r = S.data.reading(k);
                        /** @type {Series|null} série du capteur */
                        const s = list[num.indexOf(k)] || null;
                        /** @type {Object[]} points de la période (séries journalières : min / max du jour dans lo / hi) */
                        const sp = s ? s.points.filter(function (p) { return p.date >= t0 && p.date <= Date.now(); }) : [];
                        /** @type {number[]} min / max sur la période, dans l'unité de l'instantané (index UV brut…) */
                        const ext = sp.length ? extentOf(sp, k) : [undefined, undefined];
                        /** @type {*} valeur affichée (les vecteurs ne sont pas des nombres) */
                        let v = r ? r.value : null;
                        if (v && typeof v === 'object') v = '—';
                        /** @type {number[]} valeurs que l'arc doit contenir */
                        const vals = [ext[0], ext[1], v].filter(function (x) { return typeof x === 'number' && isFinite(x); });
                        /** @type {number[]} bornes de l'arc : de 0 au maximum, ou symétriques autour de 0 (grandeur signée) */
                        const sc = vals.length ? scaleFrom(vals, isSigned(k) || vals.some(function (x) { return x < 0; })) : [0, 1];
                        const lo = sc[0], hi = sc[1];
                        return {
                            label: r ? r.label : k, value: v, unit: r ? r.unit : '', min: lo, max: hi,
                            color: CockpitCharts.PALETTE[i % CockpitCharts.PALETTE.length],
                            sub: isFinite(ext[0]) ? 'min ' + CockpitCharts.nf(ext[0]) + ' · max ' + CockpitCharts.nf(ext[1]) : (r ? age(r.date) : '')
                        };
                    }));
                }
            });
        }
        num.forEach(function (k) {
            /** @type {Object|null} lecture (libellé) */
            const r = S.data.reading(k);
            defs.push({
                id: 'courbe:' + k, title: r ? r.label : k, sub: P.label + ' · écart ' + P.shiftLabel + (r && r.unit ? ' · ' + r.unit : ''), tag: 'COURBE',
                render: async function (el) {
                    /** @type {Series} série */
                    const s = await getSeries(k);
                    return CockpitCharts.line(el, { series: s, domain: domainOf([s]), shift: P.shift, shiftLabel: P.shiftLabel });
                }
            });
        });
        if (wind) {
            defs.push({
                id: 'vent', title: 'Vent · roses et vecteurs', tag: 'VENT',
                sub: P.label + ' · glisser sur les vecteurs = zoom · double-clic = dézoom',
                render: function (el) { return windChart(el, P); }
            });
        }
        if (num.length >= 2) {
            defs.push({
                id: 'compare', title: 'Comparaison', sub: num.length + ' capteurs normalisés · ' + P.label, tag: 'COMPARAISON',
                render: async function (el) {
                    /** @type {Series[]} séries (échecs ignorés) */
                    const list = (await Promise.all(num.map(function (k) { return getSeries(k).catch(function () { return null; }); }))).filter(Boolean);
                    /** @type {Chart} graphique (son dessin vide la slide : le bouton est ajouté après) */
                    const chart = CockpitCharts.compare(el, { series: list, domain: domainOf(list) });
                    el.appendChild(plotsButton(num));
                    return chart;
                }
            });
        }
        if (num.length && S.period !== '24h') {
            /** @type {string} capteur de la carte thermique : celui choisi dans la liste, sinon le 1er du groupe */
            const hk = S.focus && S.keys.indexOf(S.focus) >= 0 && S.data.hasHistory(S.focus) ? S.focus : num[0];
            /** @type {Object|null} lecture du capteur de la carte */
            const r0 = S.data.reading(hk);
            defs.push({
                id: 'heat:' + hk, title: 'Carte thermique', tag: 'THERMIQUE',
                sub: (r0 ? r0.label : hk) + ' · moyenne horaire · une ligne par ' + (P.ms > 60 * DAY ? 'semaine' : 'jour') + ' · ' + P.label,
                render: async function (el) {
                    /** @type {{weekly:boolean, domain:Date[], series:Promise<Series>}} série horaire */
                    const h = getHeatSeries(hk);
                    return CockpitCharts.heatmap(el, { series: await h.series, domain: h.domain, weekly: h.weekly });
                }
            });
        }
        if (!defs.length) {
            defs.push({
                id: 'vide', title: 'Aucun capteur', sub: 'Cet élément n\'a pas de mesure enregistrée', tag: '—',
                render: function (el) {
                    el.innerHTML = '<div class="cp-empty"><span>AUCUNE TÉLÉMÉTRIE POUR CET ÉLÉMENT</span><small>Choisissez une autre pièce de la station</small></div>';
                    return { play: function () { }, show: function () { } };
                }
            });
        }
        S.deck.setSlides(defs, keepId);
    }

    /**
     * Slide « Vent » : les deux roses des vents et les vecteurs de vent de Wind.js, disposés comme
     * dans wind.html (roses en haut, vecteurs en bas). Glisser sur les vecteurs = zoom sur la plage
     * (les roses suivent), double-clic = dézoom, ▶ = lecture des vecteurs un par un.
     * @param {HTMLElement} el corps de la slide
     * @param {Object} P période d'analyse (PERIODS)
     * @returns {Promise<Chart>} graphique (play : pétales et flèches apparaissent ; show : état final)
     */
    async function windChart(el, P) {
        // Wind.js retrouve ses zones par des id fixes : une ancienne slide « Vent » encore présente
        // (pendant son animation de sortie) ne doit plus les porter.
        WIND_IDS.forEach(function (id) {
            document.querySelectorAll('#' + id).forEach(function (n) { if (!el.contains(n)) n.removeAttribute('id'); });
        });
        el.classList.add('cp-wind');
        el.classList.remove('play');
        if (!el.dataset.windBound) {
            el.dataset.windBound = '1';
            // Un glisser sur les vecteurs sélectionne une plage : il ne doit pas faire changer de slide
            el.addEventListener('pointerdown', function (e) { if (e.target.closest('.wind-bottom-row')) e.stopPropagation(); });
        }
        loadWindPlots(el, '/query/' + S.data.stationId, 'vector:Wind', P.wind);   // fonction globale de Wind.js
        await windDrawn(el);
        return {
            play: function () {
                // Retard de chaque pétale (dans sa rose) et de chaque flèche (de gauche à droite), puis animation CSS
                el.querySelectorAll('.arcs').forEach(function (p, i) { p.style.setProperty('--i', i % 16); });
                /** @type {NodeListOf<Element>} flèches des vecteurs */
                const arrows = el.querySelectorAll('.arrow');
                arrows.forEach(function (a, i) { a.style.setProperty('--i', Math.round(i * 1400 / arrows.length)); });
                el.classList.remove('play');
                void el.offsetWidth;                          // relance l'animation
                el.classList.add('play');
            },
            show: function () { el.classList.remove('play'); }
        };
    }

    /**
     * Bouton « ouvrir dans plotsChart.html » (graphique 2D complet des capteurs comparés, nouvel onglet).
     * Même adresse que le menu « Ouvrir dans un nouvel onglet 2D » du tableau de bord :
     * plotsChart.html?station=ID&sensorList=réf1,réf2 (références base, sans les vecteurs).
     * @param {string[]} keys capteurs comparés
     * @returns {HTMLButtonElement}
     */
    function plotsButton(keys) {
        /** @type {string[]} références base (sensorDb) distinctes, vecteurs exclus */
        const refs = keys.map(function (k) { return S.data.dbRef(k); })
            .filter(function (r, i, all) { return r && !/^vector:/.test(r) && all.indexOf(r) === i; });
        /** @type {HTMLButtonElement} bouton */
        const b = document.createElement('button');
        b.type = 'button';
        b.className = 'cp-btn cp-open-2d';
        b.textContent = '↗ OUVRIR EN 2D';
        b.title = 'Ouvrir ces capteurs dans plotsChart.html (nouvel onglet)';
        b.addEventListener('click', function (e) {
            e.stopPropagation();
            window.open('plotsChart.html?station=' + encodeURIComponent(S.data.stationId) + '&sensorList=' + refs.join(','), '_blank');
        });
        return b;
    }

    /**
     * Attend que Wind.js ait fini de dessiner (roses et vecteurs, ou leurs messages d'erreur).
     * loadWindPlots() lance ses chargements sans les attendre : on observe le contenu de la slide.
     * @param {HTMLElement} el corps de la slide @returns {Promise<void>} (au plus 30 s)
     */
    function windDrawn(el) {
        return new Promise(function (resolve) {
            /** @type {function():boolean} vrai quand les deux zones ont leur contenu final */
            const done = function () {
                return ['#windRoses-container', '#vector-container'].every(function (sel) {
                    /** @type {Element|null} zone */
                    const z = el.querySelector(sel);
                    return !z || !!z.querySelector('svg, .error-message');
                });
            };
            if (done()) { resolve(); return; }
            /** @type {MutationObserver} surveille les ajouts dans la slide */
            const mo = new MutationObserver(function () { if (done()) { mo.disconnect(); clearTimeout(t); resolve(); } });
            /** @type {number} garde-fou */
            const t = setTimeout(function () { mo.disconnect(); resolve(); }, 30000);
            mo.observe(el, { childList: true, subtree: true });
        });
    }

    // =================================================================
    //  DONNÉES COURANTES → PANNEAUX
    // =================================================================

    /**
     * Recharge les conditions courantes et met à jour la liste, la fiche, la 3D et le bandeau.
     * @param {boolean} first premier chargement (construit la liste des capteurs)
     * @returns {Promise<void>}
     */
    async function refreshConditions(first) {
        /** @type {Object<string,Object>} fiches capteurs */
        const sn = await S.data.current();
        // Champs techniques de la trame station : pas des capteurs (même exclusion que dashboard.js)
        ['datagramme', 'timestamp'].forEach(function (k) { delete sn[k]; });
        // Rattachement des capteurs aux composants
        S.byComp = {};
        Object.keys(sn).forEach(function (k) {
            /** @type {string} composant */
            const c = compOfKey(k).id;
            (S.byComp[c] = S.byComp[c] || []).push(k);
        });
        // La liste est reconstruite si l'ensemble des capteurs change : juste après un redémarrage du
        // serveur, seuls les capteurs lus en base arrivent ; ceux lus en direct sur la console
        // (batterie, cumuls du jour…) n'apparaissent qu'aux rafraîchissements suivants.
        /** @type {string} signature de l'ensemble des capteurs */
        const sig = Object.keys(sn).sort().join('|');
        if (first || sig !== S.listSig) {
            S.listSig = sig;
            buildSensorList();
            markSelection();
            $('cp-filter').dispatchEvent(new Event('input'));   // réapplique le filtre éventuel
        }
        updateTiles();
        renderTicker();
        feedViewer();
        updateWind();
        feedCallouts();
        if (S.dash) S.dash.update(dashCards());
        if (!first) renderCard();
        /** @type {Date|null} date de la mesure la plus récente */
        const last = Object.keys(sn).reduce(function (m, k) {
            /** @type {Date|null} date du capteur */
            const d = sn[k].d ? new Date(sn[k].d) : null;
            return d && (!m || d > m) ? d : m;
        }, null);
        $('cp-age').textContent = 'MESURE ' + age(last).toUpperCase();
        $('cp-age').dataset.t = last ? last.getTime() : '';
    }

    /** Construit la liste des capteurs groupés par composant (panneau gauche). @returns {void} */
    function buildSensorList() {
        /** @type {HTMLElement} conteneur */
        const box = $('cp-sensors');
        box.innerHTML = '';
        /** @type {number} nombre de capteurs */
        let count = 0;
        COMPONENTS.forEach(function (c, ci) {
            /** @type {string[]} capteurs du composant */
            const keys = S.byComp[c.id] || [];
            if (!keys.length) return;
            count += keys.length;
            /** @type {HTMLElement} groupe */
            const g = document.createElement('section');
            g.className = 'cp-group';
            g.dataset.comp = c.id;
            g.style.setProperty('--i', ci);
            g.innerHTML = '<button class="cp-group-head" type="button"><i>' + c.glyph + '</i><span>' + esc(c.name) + '</span><em>' + keys.length + '</em></button>';
            g.querySelector('.cp-group-head').addEventListener('click', function () {
                if (S.comp === c.id && !S.custom) selectOverview(); else selectComponent(c.id, false);
            });
            g.addEventListener('mouseenter', function () { if (c.focus) S.viewer.highlight(c.focus); });
            g.addEventListener('mouseleave', function () { S.viewer.highlight(null); });
            keys.forEach(function (k) {
                /** @type {Object|null} lecture */
                const r = S.data.reading(k);
                /** @type {HTMLElement} tuile */
                const t = document.createElement('div');
                t.className = 'cp-tile';
                t.dataset.key = k;
                t.title = k + ' — Clic : analyser · Ctrl / Maj + clic : ajouter à une comparaison' +
                    (S.data.hasHistory(k) ? ' · Double-clic : archives en spirale 3D' : '');
                t.innerHTML = '<div class="cp-tile-top"><span class="cp-tile-name"></span><span class="cp-tile-val"><b></b><small></small></span></div><div class="cp-spark"></div>';
                t.querySelector('.cp-tile-name').textContent = r ? r.label : k;
                t.addEventListener('click', function (e) {
                    if (e.detail > 1) return;             // 2e clic d'un double-clic : déjà traité au 1er
                    if (e.ctrlKey || e.shiftKey || e.metaKey) { toggleKey(k); return; }
                    selectComponent(c.id, false, S.data.hasHistory(k) ? k : null);
                });
                t.addEventListener('dblclick', function () {
                    if (S.data.hasHistory(k)) S.holo.open(k);
                });
                g.appendChild(t);
            });
            box.appendChild(g);
        });
        $('cp-count').textContent = count;
        // Mini-courbes 24 h, chargées en douceur pour ne pas saturer le serveur
        document.querySelectorAll('.cp-tile').forEach(function (t, i) {
            /** @type {string} capteur */
            const k = t.dataset.key;
            if (!S.data.hasHistory(k)) return;
            setTimeout(function () {
                S.data.series(k, new Date(Date.now() - DAY), new Date(), 96).then(function (s) {
                    CockpitCharts.sparkline(t.querySelector('.cp-spark'), s.points, CockpitCharts.PALETTE[i % 3]);
                }).catch(function () { });
            }, 400 + i * 90);
        });
    }

    /** Met à jour les valeurs des tuiles (avec compteur animé). @returns {void} */
    function updateTiles() {
        document.querySelectorAll('.cp-tile').forEach(function (t) {
            /** @type {Object|null} lecture */
            const r = S.data.reading(t.dataset.key);
            if (!r) return;
            /** @type {*} valeur (objet vecteur → norme déjà convertie par l'API, sinon tiret) */
            const v = r.value && typeof r.value === 'object' ? '—' : r.value;
            tween(t.querySelector('.cp-tile-val b'), 'tile|' + t.dataset.key, v);
            t.querySelector('.cp-tile-val small').textContent = r.unit === 'cardinal' ? '' : r.unit;
        });
    }

    /**
     * Fiche de la cible (panneau droit) : description de l'élément et ses valeurs.
     * @param {Object} [part] pièce 3D cliquée (sinon pièce de focus du composant)
     * @returns {void}
     */
    function renderCard(part) {
        /** @type {HTMLElement} fiche */
        const card = $('cp-card');
        /** @type {Component|null} composant */
        const c = compById(S.comp);
        /** @type {{id:string,name:string,desc:string}|undefined} pièce décrite */
        const p = part || (c && c.focus ? S.viewer.getParts().find(function (q) { return q.id === c.focus; }) : null);
        /** @type {string} titre et description */
        let title, desc;
        if (S.comp === null) {
            title = (S.info && S.info.name) || S.data.stationId;
            desc = 'Davis Vantage Pro 2 Plus. Cliquez une pièce de la station, un groupe ou un capteur pour afficher son analyse. Ctrl + clic sur des capteurs pour les comparer.';
        } else if (S.custom) {
            title = 'Sélection libre';
            desc = 'Capteurs choisis à la main (Ctrl / Maj + clic). Leurs courbes sont superposées dans la slide « Comparaison ».';
        } else {
            title = c ? c.name : '';
            desc = p ? p.desc : '';
        }
        /** @type {string[]} capteurs affichés */
        const keys = S.keys.slice(0, 8);
        card.innerHTML = '<h2 class="cp-card-title"></h2>' + (p && !S.custom && S.comp ? '<div class="cp-card-part"></div>' : '') +
            '<p class="cp-card-desc"></p><div class="cp-reads">' +
            keys.map(function (k, i) {
                return '<div class="cp-read" style="--i:' + i + '"><span class="cp-read-name"></span><span class="cp-read-val"><b data-k="' + esc(k) + '"></b><small></small></span></div>';
            }).join('') + '</div>';
        card.querySelector('.cp-card-title').textContent = title;
        if (card.querySelector('.cp-card-part')) card.querySelector('.cp-card-part').textContent = '◆ ' + p.name;
        card.querySelector('.cp-card-desc').textContent = desc;
        card.querySelectorAll('.cp-read').forEach(function (row, i) {
            /** @type {Object|null} lecture */
            const r = S.data.reading(keys[i]);
            row.querySelector('.cp-read-name').textContent = r ? r.label : keys[i];
            /** @type {*} valeur */
            const v = r && r.value && typeof r.value === 'object' ? '—' : r ? r.value : null;
            delete S.lastValues['card|' + keys[i]];
            tween(row.querySelector('b'), 'card|' + keys[i], v);
            row.querySelector('small').textContent = r && r.unit !== 'cardinal' ? r.unit : '';
        });
        card.classList.remove('swap');
        void card.offsetWidth;
        card.classList.add('swap');
    }

    /** Bandeau défilant de télémétrie (sous la 3D). @returns {void} */
    function renderTicker() {
        /** @type {string} contenu (doublé pour une boucle sans à-coup) */
        const html = Object.keys(S.data.sensors).map(function (k) {
            /** @type {Object|null} lecture */
            const r = S.data.reading(k);
            if (!r || (r.value && typeof r.value === 'object')) return '';
            return '<span><i>◆</i>' + esc(r.label) + ' <b>' + esc(txt(r.value)) + '</b> ' + esc(r.unit === 'cardinal' ? '' : r.unit) + '</span>';
        }).join('');
        /** @type {HTMLElement} bande qui défile */
        const track = $('cp-ticker-track');
        track.innerHTML = html + html;
        // Vitesse constante quelle que soit la longueur du texte : la bande parcourt la moitié
        // de sa largeur (le contenu est doublé) à TICKER_SPEED pixels par seconde.
        /** @type {number} durée d'un tour (s) */
        const dur = Math.max(30, Math.round(track.scrollWidth / 2 / TICKER_SPEED));
        // Ne change la durée que si elle varie nettement : sinon la bande sauterait à chaque rafraîchissement
        if (Math.abs(dur - (parseFloat(track.style.animationDuration) || 0)) > dur * 0.1) track.style.animationDuration = dur + 's';
    }

    /** Cadran et lecture du vent (panneau droit). @returns {void} */
    function updateWind() {
        /** @type {Object<string,Object>} fiches */
        const sn = S.data.sensors;
        /** @type {number|null} directions brutes (degrés) */
        const dw = sn['direction:Wind'] ? sn['direction:Wind'].Value : null, dg = sn['direction:Gust'] ? sn['direction:Gust'].Value : null;
        if (S.compass) S.compass.update(dw, dg);
        /** @type {Object|null} vitesses converties */
        const w = S.data.reading('speed:Wind'), g = S.data.reading('speed:Gust');
        /** @type {string[]} points cardinaux */
        const card = ['N', 'NNE', 'NE', 'ENE', 'E', 'ESE', 'SE', 'SSE', 'S', 'SSO', 'SO', 'OSO', 'O', 'ONO', 'NO', 'NNO'];
        $('cp-wind-read').innerHTML =
            '<div class="cp-read"><span class="cp-read-name"><i class="cy">━</i> Vent ' + (isFinite(dw) ? card[Math.round(dw / 22.5) % 16] + ' ' + dw + '°' : '') +
            '</span><span class="cp-read-val"><b id="cp-ws"></b><small>' + esc(w ? w.unit : '') + '</small></span></div>' +
            '<div class="cp-read"><span class="cp-read-name"><i class="mg">━</i> Rafale ' + (isFinite(dg) ? card[Math.round(dg / 22.5) % 16] + ' ' + dg + '°' : '') +
            '</span><span class="cp-read-val"><b id="cp-gs"></b><small>' + esc(g ? g.unit : '') + '</small></span></div>';
        delete S.lastValues.ws; delete S.lastValues.gs;
        tween($('cp-ws'), 'ws', w ? w.value : null);
        tween($('cp-gs'), 'gs', g ? g.value : null);
    }

    /**
     * En-tête : nom et lieu de la station.
     * @param {Object|null} info fiche station @returns {void}
     */
    function showInfo(info) {
        if (!info) return;
        S.info = info;
        $('cp-st-name').textContent = info.name || S.data.stationId;
        /** @type {Object|undefined} coordonnées */
        const c = info.coordinates;
        $('cp-st-loc').textContent = (info.location || '') + (c ? ' · ' + c.latitude.toFixed(3) + '° / ' + c.longitude.toFixed(3) + '° · ' + c.altitude + ' m' : '');
        if (S.comp === null) renderCard();
    }

    /** État du serveur et de la liaison station (panneau système + voyant d'en-tête). @returns {Promise<void>} */
    async function refreshStatus() {
        /** @type {Object|null} état */
        const st = await S.data.status();
        /** @type {HTMLElement} voyant */
        const dot = $('cp-dot');
        if (!st) {
            dot.className = 'cp-dot off';
            $('cp-link').textContent = 'SERVEUR INJOIGNABLE';
            return;
        }
        /** @type {Object|undefined} station dans l'état */
        const me = (st.stations || []).find(function (s) { return s.id === S.data.stationId; });
        /** @type {boolean} station joignable */
        const online = me ? !!me.ping && me.ping !== 'unreachable!' : true;
        dot.className = 'cp-dot ' + (online ? 'on' : 'off');
        $('cp-link').textContent = me ? (online ? 'STATION EN LIGNE' : 'STATION HORS LIGNE') : 'SERVEUR EN LIGNE';
        /** @type {Object|undefined} système */
        const sys = st.system || {};
        /** @type {number} charges en % */
        const cpu = (sys.cpu && sys.cpu.total && sys.cpu.total.percent) || 0;
        const mem = (sys.memory && sys.memory.total && sys.memory.total.percent) || 0;
        /** @type {number} uptime (s) */
        const up = st.uptime || 0;
        $('cp-sys').innerHTML =
            bar('CPU', cpu) + bar('MÉMOIRE', mem) +
            '<div class="cp-sys-meta"><span>PROBE ' + esc(st.version || '—') + '</span><span>NODE ' + esc(sys.nodeVersion || '—') + '</span><span>UPTIME ' +
            (up > 86400 ? Math.floor(up / 86400) + ' j ' : '') + Math.floor(up % 86400 / 3600) + ' h ' + Math.floor(up % 3600 / 60) + ' min</span></div>';

        /**
         * Barre de charge.
         * @param {string} name libellé @param {number} pct pourcentage @returns {string} HTML
         */
        function bar(name, pct) {
            return '<div class="cp-bar' + (pct > 80 ? ' hot' : '') + '"><span>' + name + '</span><div><i style="width:' + Math.min(100, pct) + '%"></i></div><b>' + Math.round(pct) + ' %</b></div>';
        }
    }

    /** Horloge d'en-tête + âge de la dernière mesure. @returns {void} */
    function clock() {
        /** @type {Date} maintenant */
        const now = new Date();
        $('cp-time').textContent = now.toLocaleTimeString('fr-FR');
        $('cp-date').textContent = now.toLocaleDateString('fr-FR', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }).toUpperCase();
        /** @type {string|undefined} horodatage de la dernière mesure */
        const t = $('cp-age').dataset.t;
        if (t) $('cp-age').textContent = 'MESURE ' + age(new Date(Number(t))).toUpperCase();
    }

    // =================================================================
    //  COMMANDES
    // =================================================================

    /** Crée le pont de slides et le cadran de vent. @returns {void} */
    function initDeck() {
        S.deck = new SlideDeck($('cp-stage'), $('cp-nav'));
        S.compass = CockpitCharts.compass($('cp-compass'));
    }

    /** Boutons, période, filtre, plein écran, touches. @returns {void} */
    function initControls() {
        // Périodes
        document.querySelectorAll('.cp-periods button').forEach(function (b) {
            b.addEventListener('click', function () {
                if (b.dataset.p === S.period) return;
                S.period = b.dataset.p;
                document.querySelectorAll('.cp-periods button').forEach(function (x) { x.classList.toggle('on', x === b); });
                buildSlides(S.deck.activeId());
            });
        });
        // Pilote automatique
        $('cp-auto').addEventListener('click', function () {
            /** @type {boolean} nouvel état */
            const on = !$('cp-auto').classList.contains('on');
            $('cp-auto').classList.toggle('on', on);
            S.deck.setAuto(on, 9000);
        });
        // Outils de la baie 3D
        $('cp-explode').addEventListener('click', function (e) {
            /** @type {boolean} éclaté demandé */
            const on = !e.currentTarget.classList.contains('on');
            e.currentTarget.classList.toggle('on', on);
            S.viewer.setExplode(on ? 1 : 0);
        });
        $('cp-rotate').addEventListener('click', function (e) {
            /** @type {boolean} rotation demandée */
            const on = !e.currentTarget.classList.contains('on');
            e.currentTarget.classList.toggle('on', on);
            S.viewer.setAutoRotate(on);
        });
        $('cp-wire').addEventListener('click', function (e) {
            /** @type {boolean} filaire transparent demandé */
            const on = !e.currentTarget.classList.contains('on');
            e.currentTarget.classList.toggle('on', on);
            S.viewer.setMode(on ? 'wire' : 'hidden');
        });
        $('cp-reset').addEventListener('click', function () {
            S.mute = true;
            try { S.viewer.resetView(); } finally { S.mute = false; }
            selectOverview(true);
        });
        // Filtre de la liste
        $('cp-filter').addEventListener('input', function (e) {
            /** @type {string} texte cherché */
            const q = e.target.value.trim().toLowerCase();
            document.querySelectorAll('.cp-tile').forEach(function (t) {
                t.style.display = !q || (t.textContent + ' ' + t.dataset.key).toLowerCase().indexOf(q) >= 0 ? '' : 'none';
            });
            document.querySelectorAll('.cp-group').forEach(function (g) {
                g.style.display = Array.from(g.querySelectorAll('.cp-tile')).some(function (t) { return t.style.display !== 'none'; }) ? '' : 'none';
            });
        });
        // Plein écran
        $('cp-fs').addEventListener('click', function () {
            if (!document.fullscreenElement) document.documentElement.requestFullscreen().catch(function () { });
            else document.exitFullscreen();
        });
        // Échap : ferme la spirale 3D si elle est ouverte, sinon retour à la vue d'ensemble
        document.addEventListener('keydown', function (e) {
            if (e.key !== 'Escape') return;
            if (S.holo && S.holo.isOpen()) S.holo.close();
            else selectOverview();
        });
    }

    // =================================================================
    //  SPIRALE 3D DES ARCHIVES (projecteur holographique)
    // =================================================================

    /**
     * Capteur à projeter en spirale : celui de la slide affichée (courbe ou carte thermique),
     * sinon le premier capteur à historique de la sélection, sinon la température extérieure.
     * @returns {string|null} clé capteur (null si aucun capteur n'a d'historique)
     */
    function spiralKey() {
        /** @type {RegExpMatchArray|null} capteur porté par l'id de la slide active ("courbe:clé", "heat:clé") */
        const m = /^(?:courbe|heat):(.+)$/.exec(S.deck.activeId() || '');
        if (m && S.data.hasHistory(m[1])) return m[1];
        /** @type {string[]} capteurs à historique connus */
        const all = Object.keys(S.data.sensors || {}).filter(function (k) { return S.data.hasHistory(k); });
        return S.keys.find(function (k) { return S.data.hasHistory(k); }) ||
            (all.indexOf('temperature:outTemp') >= 0 ? 'temperature:outTemp' : all[0] || null);
    }

    /** Crée la fenêtre de la spirale et son bouton d'ouverture. @returns {void} */
    function initHolo() {
        /** @type {boolean} la 3D tournait avant l'ouverture (rotation reprise à la fermeture) */
        let rotating = false;
        S.holo = new HoloSpiral($('cp-holo'), {
            url: function (k) { return '/query/' + S.data.stationId + '/Raw/' + S.data.dbRef(k); },
            label: function (k) { const r = S.data.reading(k); return r ? r.label : k; },
            choices: function () {
                /** @type {HoloChoice[]} capteurs à historique, dans l'ordre des composants */
                const list = [];
                COMPONENTS.forEach(function (c) {
                    (S.byComp[c.id] || []).forEach(function (k) {
                        if (!S.data.hasHistory(k)) return;
                        /** @type {Object|null} lecture (libellé) */
                        const r = S.data.reading(k);
                        list.push({ key: k, label: r ? r.label : k, group: c.name });
                    });
                });
                return list;
            },
            onOpen: function () {
                // Le cockpit passe au second plan : slides figées, 3D immobile (moins de calcul)
                S.deck.paused = true;
                rotating = $('cp-rotate').classList.contains('on');
                S.viewer.setAutoRotate(false);
            },
            onClose: function () {
                S.deck.paused = false;
                if (rotating) S.viewer.setAutoRotate(true);
            }
        });
        $('cp-spiral').addEventListener('click', function () {
            /** @type {string|null} capteur à projeter */
            const k = spiralKey();
            if (k) S.holo.open(k);
        });
    }

    document.addEventListener('DOMContentLoaded', function () {
        start().catch(function (e) {
            console.error('[cockpit]', e);
            bootLog('> ERREUR FATALE : ' + e.message, 'warn');
        });
    });
})();
