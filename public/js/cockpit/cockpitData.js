// Probe\public\js\cockpit\cockpitData.js
// Author: LOPEZ Alban
// License: AGPL
// Project: https://probe.lpz.ovh/
//
// =====================================================================
//  Couche d'accès aux données du cockpit (LECTURE SEULE de l'API Probe)
// =====================================================================
//
//  Routes utilisées, toutes déjà existantes (aucune modification serveur) :
//    /api/station/:id/current-conditions   valeurs courantes de tous les capteurs
//    /api/station/:id/info                 nom, lieu, coordonnées de la station
//    /api/status                           état du serveur (CPU, mémoire, ping station)
//    /query/:id/Raw/:sensor                série temporelle d'un capteur
//    /query/:id/Raws/:s1,s2,...            plusieurs séries alignées sur les mêmes dates
//    /query/:id/WindRose                   rose des vents (fréquence et vitesse par secteur)
//    /query/:id/Vectors/:Wind|Gust         vecteurs de vent (direction + vitesse dans le temps)
//
//  Toutes les valeurs reçues sont en unités métriques de base (K, m/s, hPa…) ;
//  l'API fournit avec chaque capteur le code d'une fonction de conversion
//  (toUserUnit / fnFromMetric) vers l'unité choisie par l'utilisateur.
//  Cette couche convertit tout : les graphiques ne manipulent que des valeurs affichables.
//
//  Mode démonstration (?mock=1) : les fichiers de public/mock/ remplacent l'API,
//  pour développer la page sans serveur ni InfluxDB. Les séries manquantes y sont
//  SIMULÉES (forme de la série mock du baromètre recalée sur chaque capteur) et la
//  page l'annonce clairement (badge « SIMULATION »).
// =====================================================================

(function (global) {
    'use strict';

    /** @type {number} une heure en millisecondes */
    const HOUR_MS = 3600000;
    /** @type {number} une journée en millisecondes */
    const DAY_MS = 24 * HOUR_MS;

    /** @type {Object<string,number>} secteurs de la rose des vents renvoyés par l'API → direction en degrés (0 = nord) */
    const SECTOR_DEG = {
        N: 0, NNE: 22.5, NE: 45, ENE: 67.5, E: 90, ESE: 112.5, SE: 135, SSE: 157.5,
        S: 180, SSW: 202.5, SW: 225, WSW: 247.5, W: 270, WNW: 292.5, NW: 315, NNW: 337.5
    };

    /** @type {Map<string, function(*):*>} cache des fonctions de conversion déjà compilées (clé = code source) */
    const fnCache = new Map();

    /**
     * Compile le code d'une fonction de conversion envoyé par l'API, ex. "(k) => Number((k-273.15).toFixed(1))".
     * @param {string|null|undefined} src code source JavaScript d'une fonction fléchée
     * @returns {function(*):*} la fonction, ou l'identité si le code est absent ou invalide
     */
    function toFn(src) {
        if (!src || typeof src !== 'string') return function (v) { return v; };
        if (fnCache.has(src)) return fnCache.get(src);
        /** @type {function(*):*} fonction compilée */
        let fn;
        try {
            fn = new Function('return (' + src + ');')();   // même principe que les eval() des pages existantes
            if (typeof fn !== 'function') throw new Error('pas une fonction');
        } catch (e) {
            console.warn('[cockpitData] conversion invalide :', src, e.message);
            fn = function (v) { return v; };
        }
        fnCache.set(src, fn);
        return fn;
    }

    /**
     * Date ISO sans millisecondes, format attendu par les routes /query (ex. 2026-03-14T13:00:00Z).
     * @param {Date|number} d date ou horodatage (ms)
     * @returns {string}
     */
    function iso(d) { return new Date(d).toISOString().split('.')[0] + 'Z'; }

    /**
     * @typedef {Object} SeriesPoint
     * Point d'une série temporelle déjà convertie en unité utilisateur.
     * @property {Date} date   instant de la mesure
     * @property {number} value valeur affichable
     */

    /**
     * @typedef {Object} Series
     * Série prête à tracer.
     * @property {string} key          clé capteur (ex. "temperature:outTemp")
     * @property {string} label        libellé lisible
     * @property {string} unit         unité utilisateur (ex. "°C")
     * @property {string} measurement  famille de mesure (temperature, rain, speed…)
     * @property {SeriesPoint[]} points points triés par date
     */

    /**
     * @typedef {Object} RoseSector
     * Secteur de la rose des vents.
     * @property {number} dir  direction centrale (degrés, 0 = nord)
     * @property {number} p    fréquence (0..1) du vent venant de ce secteur
     * @property {number} spd  vitesse moyenne (unité utilisateur)
     * @property {number} max  rafale maximale (unité utilisateur)
     */

    /**
     * @typedef {Object} WindRoseData
     * @property {RoseSector[]} sectors secteurs (16 en général)
     * @property {number} calm  fréquence des calmes (0..1)
     * @property {string} unit  unité des vitesses
     */

    /**
     * @typedef {Object} VectorPoint
     * @property {Date} date @property {number} dir direction d'où vient le vent (degrés)
     * @property {number} spd vitesse (unité utilisateur)
     */

    /**
     * Source de données du cockpit : API réelle ou démonstration locale.
     * @class
     */
    class CockpitData {
        /**
         * @param {string} stationId identifiant de la station (paramètre ?station= de l'URL)
         * @param {boolean} mock vrai pour lire les fichiers de public/mock/ au lieu de l'API
         */
        constructor(stationId, mock) {
            /** @type {string} identifiant de la station */
            this.stationId = stationId;
            /** @type {boolean} mode démonstration */
            this.mock = !!mock;
            /** @type {Object<string,Object>|null} dernières conditions courantes reçues (clé capteur → fiche) */
            this.sensors = null;
            /** @type {Promise<Object>|null} chargement unique de mock/query/Raw.json (forme des séries simulées) */
            this._mockRaw = null;
        }

        // ------------------------------------------------------------ API publique

        /**
         * Liste des stations déclarées (pour choisir une station par défaut).
         * @returns {Promise<{id:string,name:string}[]>}
         */
        async stations() {
            /** @type {Object} réponse brute */
            const res = this.mock ? await this._file('mock/stations.json') : await queryManager.query('/api/stations', { cacheDuration: 5 * 60 * 1000 });
            return (res && res.stations) || [];
        }

        /**
         * Fiche de la station (nom, lieu, coordonnées).
         * @returns {Promise<Object|null>}
         */
        async info() {
            /** @type {Object} réponse brute */
            const res = this.mock ? await this._file('mock/station/info.json')
                : await queryManager.query('/api/station/' + this.stationId + '/info', { cacheDuration: 5 * 60 * 1000 });
            return res ? res.data : null;
        }

        /**
         * État du serveur Probe (pas de champ "success" : lu avec fetch, comme dans dashboard.html).
         * @returns {Promise<Object|null>}
         */
        async status() {
            try {
                /** @type {Response} réponse HTTP */
                const r = await fetch(this.mock ? 'mock/status.json' : '/api/status', { cache: 'no-store' });
                return r.ok ? await r.json() : null;
            } catch (e) {
                return null;
            }
        }

        /**
         * Conditions courantes de tous les capteurs (rafraîchies, sans cache).
         * @returns {Promise<Object<string,Object>>} clé capteur → fiche (Value, Unit, userUnit, toUserUnit, label, d…)
         */
        async current() {
            /** @type {Object} réponse brute */
            const res = this.mock ? await this._file('mock/station/current-conditions.json')
                : await queryManager.refetch('/api/station/' + this.stationId + '/current-conditions', { cacheDuration: 55 * 1000 });
            this.sensors = (res && res.data) || {};
            if (this.mock) this._mockLive(this.sensors);
            return this.sensors;
        }

        /**
         * Valeur courante d'un capteur, convertie en unité utilisateur.
         * @param {string} key clé capteur
         * @returns {{value:*, unit:string, label:string, date:Date|null}|null} null si capteur inconnu
         */
        reading(key) {
            /** @type {Object|undefined} fiche du capteur */
            const s = this.sensors && this.sensors[key];
            if (!s) return null;
            /** @type {*} valeur brute (nombre, texte ou objet vecteur) */
            const raw = s.Value;
            /** @type {*} valeur convertie */
            let value = raw;
            try { value = raw === null || raw === undefined ? null : toFn(s.toUserUnit)(raw); } catch (e) { value = raw; }
            return { value: value, unit: s.userUnit || '', label: s.label || key, date: s.d ? new Date(s.d) : null };
        }

        /**
         * Série temporelle d'un capteur, convertie.
         * @param {string} key clé capteur (ex. "pressure:barometer")
         * @param {Date} start début @param {Date} end fin
         * @param {number} [steps=480] nombre de points demandés au serveur
         * @returns {Promise<Series>}
         */
        async series(key, start, end, steps) {
            steps = steps || 480;
            /** @type {Object} réponse brute { metadata, data:[{d,v}] } */
            const res = this.mock ? await this._mockSeries(key, start, end, steps)
                : await queryManager.query('/query/' + this.stationId + '/Raw/' + this.dbRef(key) + '?stepCount=' + steps +
                    '&startDate=' + iso(start) + '&endDate=' + iso(end), { cacheDuration: 60 * 1000 });
            /** @type {Object} métadonnées de la série */
            const md = res.metadata || {};
            /** @type {function(*):*} conversion vers l'unité utilisateur */
            const conv = toFn(md.toUserUnit);
            return {
                key: key,
                label: this._label(key),
                unit: md.userUnit || (this.sensors && this.sensors[key] && this.sensors[key].userUnit) || '',
                measurement: typeof md.measurement === 'string' ? md.measurement : key.split(':')[0],
                points: (res.data || []).map(function (r) { return { date: new Date(r.d), value: Number(conv(r.v)) }; })
                    .filter(function (p) { return isFinite(p.value); })
                    .sort(function (a, b) { return a.date - b.date; })
            };
        }

        /**
         * Plusieurs séries alignées (route Raws).
         * @param {string[]} keys clés capteurs
         * @param {Date} start @param {Date} end @param {number} [steps=480]
         * @returns {Promise<Series[]>}
         */
        async multi(keys, start, end, steps) {
            steps = steps || 480;
            if (this.mock) {
                /** @type {CockpitData} référence pour les fermetures */
                const self = this;
                return Promise.all(keys.map(function (k) { return self.series(k, start, end, steps); }));
            }
            /** @type {CockpitData} référence pour les fermetures */
            const self = this;
            /** @type {string[]} références base de données des capteurs */
            const refs = keys.map(function (k) { return self.dbRef(k); });
            /** @type {Object} réponse brute { metadata:{toUserUnit:{clé:{userUnit,fnFromMetric}}}, data:[{d, clé:v…}] } */
            const res = await queryManager.query('/query/' + this.stationId + '/Raws/' + refs.join(',') + '?stepCount=' + steps +
                '&startDate=' + iso(start) + '&endDate=' + iso(end), { cacheDuration: 60 * 1000 });
            /** @type {Object} conversions par capteur */
            const tu = (res.metadata && res.metadata.toUserUnit) || {};
            return keys.map(function (k, i) {
                /** @type {string} nom de colonne présent dans la réponse (clé complète ou référence) */
                const col = tu[k] ? k : refs[i];
                /** @type {function(*):*} conversion du capteur k */
                const conv = toFn(tu[col] && tu[col].fnFromMetric);
                return {
                    key: k, label: self._label(k), unit: (tu[col] && tu[col].userUnit) || '', measurement: k.split(':')[0],
                    points: (res.data || []).filter(function (r) { return r[col] !== null && r[col] !== undefined; })
                        .map(function (r) { return { date: new Date(r.d), value: Number(conv(r[col])) }; })
                        .filter(function (p) { return isFinite(p.value); })
                };
            });
        }

        /**
         * Rose des vents sur une période.
         * @param {Date} start @param {Date} end
         * @returns {Promise<WindRoseData>}
         */
        async windRose(start, end) {
            if (this.mock) return this._mockRose(start, end);
            /**
             * @type {Object} réponse brute, découpée en tranches de temps (stepCount) :
             * { metadata, data:{ "date ISO":{ "N"|"NNE"|…|"Calm":{ wind:{v,c}, gust:{v,c} } } } }
             * v = vitesse (m/s : moyenne pour wind, pointe pour gust), c = nombre d'échantillons
             */
            const res = await queryManager.query('/query/' + this.stationId + '/WindRose?stepCount=10&startDate=' + iso(start) +
                '&endDate=' + iso(end), { cacheDuration: 60 * 1000 });
            /** @type {Object} conversions par capteur */
            const tu = (res.metadata && res.metadata.toUserUnit) || {};
            /** @type {function(number):number} conversion des vitesses (m/s → unité utilisateur) */
            const conv = toFn(tu['speed:Wind'] && tu['speed:Wind'].fnFromMetric);
            /** @type {Object<string,{n:number, sw:number, cw:number, max:number}>} cumul par secteur sur toutes les tranches */
            const acc = {};
            /** @type {number} échantillons calmes */
            let calm = 0;
            Object.keys(res.data || {}).forEach(function (date) {
                /** @type {Object} secteurs d'une tranche */
                const slice = res.data[date] || {};
                Object.keys(slice).forEach(function (name) {
                    /** @type {{wind:{v:number,c:number}, gust:{v:number,c:number}}} secteur brut */
                    const s = slice[name] || {};
                    /** @type {number} échantillons du secteur (vent moyen + rafales, comme windRose.js) */
                    const n = ((s.wind && s.wind.c) || 0) + ((s.gust && s.gust.c) || 0);
                    if (name === 'Calm' || name === 'null' || !(name in SECTOR_DEG)) { calm += n; return; }
                    /** @type {{n:number, sw:number, cw:number, max:number}} cumul du secteur */
                    const a = acc[name] || (acc[name] = { n: 0, sw: 0, cw: 0, max: 0 });
                    a.n += n;
                    a.sw += ((s.wind && s.wind.v) || 0) * ((s.wind && s.wind.c) || 0);
                    a.cw += (s.wind && s.wind.c) || 0;
                    a.max = Math.max(a.max, (s.gust && s.gust.v) || 0, (s.wind && s.wind.v) || 0);
                });
            });
            /** @type {number} nombre total d'échantillons (calme compris) */
            const total = Object.keys(acc).reduce(function (t, k) { return t + acc[k].n; }, calm) || 1;
            return {
                sectors: Object.keys(SECTOR_DEG).map(function (name) {
                    /** @type {{n:number, sw:number, cw:number, max:number}} cumul (vide si secteur jamais observé) */
                    const a = acc[name] || { n: 0, sw: 0, cw: 0, max: 0 };
                    return { dir: SECTOR_DEG[name], p: a.n / total, spd: Number(conv(a.cw ? a.sw / a.cw : 0)), max: Number(conv(a.max)) };
                }),
                calm: calm / total,
                unit: (tu['speed:Wind'] && tu['speed:Wind'].userUnit) || 'm/s'
            };
        }

        /**
         * Vecteurs de vent (direction et vitesse au fil du temps).
         * @param {'Wind'|'Gust'} ref vent moyen ou rafales
         * @param {Date} start @param {Date} end @param {number} [steps=160]
         * @returns {Promise<{unit:string, points:VectorPoint[]}>}
         */
        async vectors(ref, start, end, steps) {
            steps = steps || 160;
            /** @type {Object} réponse brute { metadata, data:[{d,Ux,Vy,dir,spd}] } (le fichier de démo range la liste sous data.Wind / data.Gust) */
            const res = this.mock ? await this._mockVectors(start, end)
                : await queryManager.query('/query/' + this.stationId + '/Vectors/' + ref + '?stepCount=' + steps + '&startDate=' + iso(start) +
                    '&endDate=' + iso(end), { cacheDuration: 60 * 1000 });
            /** @type {Object} conversions par capteur */
            const tu = (res.metadata && res.metadata.toUserUnit) || {};
            /** @type {Object|undefined} conversion de la vitesse */
            const sp = tu['speed:' + ref];
            /** @type {function(number):number} conversion des vitesses */
            const conv = toFn(sp && sp.fnFromMetric);
            /** @type {Object[]} points bruts */
            const list = Array.isArray(res.data) ? res.data
                : (res.data && (res.data[ref] || res.data[Object.keys(res.data)[0]])) || [];
            return {
                unit: (sp && sp.userUnit) || (this.sensors && this.sensors['speed:' + ref] && this.sensors['speed:' + ref].userUnit) || 'm/s',
                points: list.map(function (r) {
                    /** @type {number} vitesse brute (m/s), recalculée depuis le vecteur si absente */
                    const s = r.spd !== undefined ? r.spd : Math.hypot(r.Ux || 0, r.Vy || 0);
                    return { date: new Date(r.d), dir: Number(r.dir) || 0, spd: Number(conv(s)) };
                }).filter(function (p) { return isFinite(p.spd); }).sort(function (a, b) { return a.date - b.date; })
            };
        }

        /**
         * Référence base de données d'un capteur (champ sensorDb, ex. "THSW_calc" pour un capteur calculé).
         * @param {string} key clé capteur @returns {string}
         */
        dbRef(key) {
            /** @type {Object|undefined} fiche */
            const s = this.sensors && this.sensors[key];
            return (s && s.sensorDb) || key;
        }

        /**
         * Vrai si le capteur a un historique numérique traçable (exclut vecteurs, directions et textes).
         * @param {string} key clé capteur @returns {boolean}
         */
        hasHistory(key) {
            /** @type {Object|undefined} fiche */
            const s = this.sensors && this.sensors[key];
            return !!(s && s.sensorDb && typeof s.Value === 'number' && !/^(vector|direction|rose):/.test(key) && !/^(vector|rose):/.test(s.sensorDb));
        }

        // ------------------------------------------------------------ Interne

        /**
         * Libellé lisible d'un capteur (fiche des conditions courantes, sinon la clé).
         * @param {string} key clé capteur @returns {string}
         */
        _label(key) {
            /** @type {Object|undefined} fiche */
            const s = this.sensors && this.sensors[key];
            return (s && s.label) || key.replace(':', ' ');
        }

        /**
         * Lit un fichier JSON local (mode démonstration).
         * @param {string} path chemin relatif à la page @returns {Promise<Object>}
         */
        async _file(path) {
            /** @type {Response} réponse HTTP */
            const r = await fetch(path, { cache: 'no-store' });
            if (!r.ok) throw new Error(path + ' : HTTP ' + r.status);
            return r.json();
        }

        /**
         * Mode démo : fait « vivre » les valeurs courantes (dates récentes, petites variations)
         * pour que les animations de changement de valeur soient visibles.
         * @param {Object<string,Object>} sensors fiches à modifier sur place
         * @returns {void}
         */
        _mockLive(sensors) {
            /** @type {number} instant présent (ms) */
            const now = Date.now();
            Object.keys(sensors).forEach(function (k) {
                /** @type {Object} fiche */
                const s = sensors[k];
                if (s.d) s.d = iso(now - 60 * 1000);
                if (typeof s.Value === 'number' && !/^angle:|^direction:/.test(k)) {
                    /** @type {number} valeur bruitée */
                    const v = s.Value + (Math.random() - 0.5) * Math.max(0.2, Math.abs(s.Value) * 0.004);
                    s.Value = s.Value >= 0 ? Math.max(0, v) : v;   // une grandeur positive (vent, pluie…) le reste
                }
            });
        }

        /**
         * Mode démo : série simulée d'un capteur. La forme vient de mock/query/Raw.json (baromètre réel),
         * recalée autour de la valeur courante du capteur, avec un cycle jour / nuit selon la mesure.
         * Format identique à la route Raw : { metadata, data:[{d,v}] } en unités métriques.
         * @param {string} key @param {Date} start @param {Date} end @param {number} steps
         * @returns {Promise<Object>}
         */
        async _mockSeries(key, start, end, steps) {
            if (!this._mockRaw) this._mockRaw = this._file('mock/query/Raw.json');
            /** @type {Object} série mock du baromètre */
            const base = await this._mockRaw;
            /** @type {number[]} valeurs de forme */
            const shape = base.data.map(function (r) { return r.v; });
            /** @type {number} bornes de la forme */
            const lo = Math.min.apply(null, shape), hi = Math.max.apply(null, shape);
            /** @type {Object} fiche du capteur simulé */
            const s = (this.sensors && this.sensors[key]) || {};
            /** @type {string} famille de mesure */
            const m = key.split(':')[0];
            /** @type {number} valeur courante brute (centre de la simulation) */
            const c = typeof s.Value === 'number' ? s.Value : 10;
            /** @type {number} nombre de points (borné : la spirale des archives en demande plusieurs milliers) */
            const n = Math.max(2, Math.min(steps, 20000));
            /** @type {number} année en millisecondes */
            const YEAR_MS = 365.25 * DAY_MS;
            /** @type {Object[]} points simulés */
            const data = [];
            for (let i = 0; i < n; i++) {
                /** @type {number} instant du point */
                const t = start.getTime() + (end.getTime() - start.getTime()) * i / (n - 1);
                /** @type {number} forme normalisée −0,5..0,5 lue dans la série mock (bouclée, un point toutes les 2 h quelle que soit la résolution) */
                const f = (shape[Math.floor(t / (2 * HOUR_MS)) % shape.length] - lo) / ((hi - lo) || 1) - 0.5;
                /** @type {number} heure solaire approchée 0..24 */
                const h = (new Date(t).getUTCHours() + new Date(t).getUTCMinutes() / 60 + 1) % 24;
                /** @type {number} cycle jour : 1 à 14 h, −1 à 2 h */
                const day = Math.cos((h - 14) / 24 * 2 * Math.PI);
                /** @type {number} cycle des saisons : 1 fin juillet, −1 fin janvier */
                const season = Math.cos(((t / YEAR_MS) % 1 - 0.56) * 2 * Math.PI);
                /** @type {number} lente dérive climatique (années écoulées jusqu'à aujourd'hui, ≤ 0) */
                const years = (t - Date.now()) / YEAR_MS;
                /** @type {number} ensoleillement 0..1 (nul la nuit, plus fort l'été) */
                const sun = Math.max(0, Math.sin((h - 6) / 14 * Math.PI)) * (h > 6 && h < 20 ? 1 : 0) * (0.7 + 0.3 * season);
                /** @type {number} valeur brute simulée */
                let v;
                if (m === 'temperature') v = c + 4 * day + 8 * season + 5 * f + 0.03 * years;
                else if (m === 'humidity') v = Math.max(15, Math.min(100, c - 15 * day - 8 * season + 20 * f));
                else if (m === 'pressure') v = c + 12 * f;
                else if (m === 'irradiance') v = 750 * sun * (0.75 + 0.5 * f);
                else if (m === 'uv') v = 7 * sun * (0.8 + 0.4 * f);
                else if (m === 'rain') v = f > 0.35 ? (f - 0.35) * 6 : 0;
                else if (m === 'speed') v = Math.max(0, 2.5 + 2 * day + 6 * f);
                else if (m === 'angle') v = key.indexOf('SUN') >= 0 ? 65 * Math.sin((h - 6) / 24 * 2 * Math.PI) : c + 40 * f;
                else v = c * (1 + 0.6 * f);
                data.push({ d: iso(t), v: v });
            }
            return {
                metadata: { measurement: m, userUnit: s.userUnit || '', toUserUnit: s.toUserUnit || null },
                data: data
            };
        }

        /**
         * Mode démo : fait répondre les routes /Range/ et /Raw/ de queryManager avec des archives
         * simulées sur 30 ans. Seule la spirale temporelle (spiralPlot.js, qui appelle queryManager
         * directement) en a besoin : le reste du cockpit passe par cette classe.
         * @returns {void}
         */
        installMockArchive() {
            if (!this.mock || this._archiveShim || typeof queryManager === 'undefined') return;
            this._archiveShim = true;
            /** @type {CockpitData} référence pour les fermetures */
            const self = this;
            /** @type {function(string, Object=):Promise<Object>} méthode d'origine */
            const original = queryManager.query.bind(queryManager);
            /** @type {Date} début des archives simulées (1er janvier, 30 ans en arrière) */
            const first = new Date(new Date().getFullYear() - 30, 0, 1);
            queryManager.query = async function (url, options) {
                /** @type {RegExpMatchArray|null} route Range ou Raw d'un capteur */
                const m = /\/query\/[^/]+\/(Range|Raw)\/([^?]+)(?:\?(.*))?$/.exec(url);
                if (!m) return original(url, options);
                /** @type {string} clé capteur (sensorDb) */
                const key = decodeURIComponent(m[2]);
                /** @type {Object} fiche courante (unités, conversion) */
                const s = (self.sensors && Object.values(self.sensors).find(function (x) { return x.sensorDb === key; })) || {};
                /** @type {Object} métadonnées communes, au format de l'API */
                const meta = {
                    first: first.toISOString(), last: new Date().toISOString(), measurement: key.split(':')[0],
                    userUnit: s.userUnit || '', toUserUnit: s.toUserUnit || null
                };
                if (m[1] === 'Range') return { success: true, metadata: meta, data: [] };
                /** @type {URLSearchParams} paramètres de la requête */
                const q = new URLSearchParams(m[3] || '');
                /** @type {Date} bornes demandées */
                const a = q.get('startDate') ? new Date(q.get('startDate')) : first, b = q.get('endDate') ? new Date(q.get('endDate')) : new Date();
                // Petite attente : laisse voir l'animation de chargement, comme avec la vraie base
                await new Promise(function (r) { setTimeout(r, 700); });
                /** @type {Object} série simulée */
                const res = await self._mockSeries(Object.keys(self.sensors || {}).find(function (k) { return self.sensors[k] === s; }) || key,
                    a, b, Number(q.get('stepCount')) || 1000);
                return { success: true, metadata: Object.assign(meta, { first: a.toISOString(), last: b.toISOString() }), data: res.data };
            };
        }

        /**
         * Mode démo : vecteurs de vent de mock/query/WindVectors.json, répartis sur la période demandée.
         * @param {Date} start @param {Date} end @returns {Promise<Object>}
         */
        async _mockVectors(start, end) {
            /** @type {Object} vecteurs mock */
            const res = await this._file('mock/query/WindVectors.json');
            Object.keys(res.data).forEach(function (k) {
                /** @type {Object[]} liste d'un capteur */
                const list = res.data[k];
                list.forEach(function (r, i) {
                    r.d = iso(start.getTime() + (end.getTime() - start.getTime()) * (i + 0.5) / list.length);
                    // Les vitesses mock sont très faibles : on les amplifie pour une démonstration lisible
                    r.spd = (r.spd !== undefined ? r.spd : Math.hypot(r.Ux, r.Vy)) * 6 + 0.8;
                });
            });
            /** @type {Object|undefined} fiches vitesse */
            const sw = this.sensors && this.sensors['speed:Wind'], sg = this.sensors && this.sensors['speed:Gust'];
            res.metadata.toUserUnit = {
                'speed:Wind': { userUnit: sw ? sw.userUnit : 'm/s', fnFromMetric: sw ? sw.toUserUnit : null },
                'speed:Gust': { userUnit: sg ? sg.userUnit : 'm/s', fnFromMetric: sg ? sg.toUserUnit : null }
            };
            return res;
        }

        /**
         * Mode démo : rose des vents calculée à partir des vecteurs mock (16 secteurs).
         * @param {Date} start @param {Date} end @returns {Promise<WindRoseData>}
         */
        async _mockRose(start, end) {
            /** @type {{unit:string, points:VectorPoint[]}} vecteurs simulés (vent moyen + rafales) */
            const w = await this.vectors('Wind', start, end), g = await this.vectors('Gust', start, end);
            /** @type {VectorPoint[]} tous les échantillons */
            const all = w.points.concat(g.points);
            /** @type {{n:number, s:number, m:number}[]} cumul par secteur */
            const bins = Array.from({ length: 16 }, function () { return { n: 0, s: 0, m: 0 }; });
            all.forEach(function (p) {
                /** @type {Object} secteur du point */
                const b = bins[Math.round(p.dir / 22.5) % 16];
                b.n++; b.s += p.spd; b.m = Math.max(b.m, p.spd);
            });
            return {
                sectors: bins.map(function (b, i) { return { dir: i * 22.5, p: b.n / (all.length || 1), spd: b.n ? b.s / b.n : 0, max: b.m }; }),
                calm: 0.04, unit: w.unit
            };
        }
    }

    CockpitData.toFn = toFn;
    CockpitData.iso = iso;
    CockpitData.DAY_MS = DAY_MS;
    global.CockpitData = CockpitData;
})(window);
