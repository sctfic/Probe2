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
//  (les roses des vents, les vecteurs de vent et la spirale 3D sont dessinés par
//   Wind.js et spiralPlot.js, qui appellent eux-mêmes leurs routes /query/…)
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
     * @property {number} [raw]   valeur brute (unité de l'API), pour les capteurs affichés bruts en instantané
     * @property {number} [lo]    séries journalières : minimum du jour (converti)
     * @property {number} [hi]    séries journalières : maximum du jour (converti)
     * @property {number} [rawLo] séries journalières : minimum brut du jour
     * @property {number} [rawHi] séries journalières : maximum brut du jour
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
         * Le capteur s'affiche-t-il en valeur BRUTE dans l'instantané ? C'est le cas des indices (unité « index » :
         * l'index UV). Sa conversion utilisateur (ex. « minutes avant coup de soleil ») ne sert qu'aux tracés.
         * @param {string} key clé capteur @returns {boolean}
         */
        rawInstant(key) {
            /** @type {Object|undefined} fiche du capteur */
            const s = this.sensors && this.sensors[key];
            return !!s && String(s.Unit || '').toLowerCase() === 'index';
        }

        /**
         * Valeur courante d'un capteur, en unité utilisateur — sauf les indices (voir rawInstant) : valeur brute, unité « UVI ».
         * @param {string} key clé capteur
         * @returns {{value:*, unit:string, label:string, date:Date|null}|null} null si capteur inconnu
         */
        reading(key) {
            /** @type {Object|undefined} fiche du capteur */
            const s = this.sensors && this.sensors[key];
            if (!s) return null;
            /** @type {*} valeur brute (nombre, texte ou objet vecteur) */
            const raw = s.Value;
            /** @type {Date|null} date de la mesure */
            const date = s.d ? new Date(s.d) : null;
            if (this.rawInstant(key)) {
                return { value: typeof raw === 'number' ? Math.round(raw * 10) / 10 : raw, unit: 'UVI', label: s.label || key, date: date };
            }
            /** @type {*} valeur convertie */
            let value = raw;
            try { value = raw === null || raw === undefined ? null : toFn(s.toUserUnit)(raw); } catch (e) { value = raw; }
            return { value: value, unit: s.userUnit || '', label: s.label || key, date: date };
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
                points: (res.data || []).map(function (r) { return { date: new Date(r.d), value: Number(conv(r.v)), raw: Number(r.v) }; })
                    .filter(function (p) { return isFinite(p.value); })
                    .sort(function (a, b) { return a.date - b.date; })
            };
        }

        /**
         * Série JOURNALIÈRE d'un capteur : pour chaque jour, moyenne, minimum et maximum (route Candle).
         * Sert aux longues périodes : une fenêtre d'une journée entière évite le repliement du cycle
         * jour / nuit (avec ~12 h par point, les fenêtres glissent entre le jour et la nuit et le
         * rayonnement ou l'UV dessinent des dents de scie sans signification).
         * Chaque point est placé à midi du jour qu'il résume.
         * @param {string} key clé capteur
         * @param {Date} start début @param {Date} end fin
         * @returns {Promise<Series>} points { date, value: moyenne, lo: minimum, hi: maximum }
         */
        async daily(key, start, end) {
            /** @type {number} nombre de jours (un point par jour : fenêtres de 86 400 s) */
            const days = Math.max(1, Math.round((end - start) / DAY_MS));
            if (this.mock) return this._mockDaily(key, start, end, days);
            /** @type {Object} réponse brute { metadata, data:[{d, Open, High, Low, Close, Mean, Count}] } (d = début du jour) */
            const res = await queryManager.query('/query/' + this.stationId + '/Candle/' + this.dbRef(key) + '?stepCount=' + days +
                '&startDate=' + iso(start) + '&endDate=' + iso(end), { cacheDuration: 5 * 60 * 1000 });
            /** @type {Object} métadonnées */
            const md = res.metadata || {};
            /** @type {function(*):*} conversion vers l'unité utilisateur */
            const conv = toFn(md.toUserUnit);
            /** @type {number} demi-fenêtre (ms) : le point est centré sur la période qu'il résume */
            const half = (md.intervalSeconds || 86400) * 500;
            return {
                key: key,
                label: this._label(key),
                unit: md.userUnit || (this.sensors && this.sensors[key] && this.sensors[key].userUnit) || '',
                measurement: typeof md.measurement === 'string' ? md.measurement : key.split(':')[0],
                points: (res.data || []).map(function (r) {
                    /** @type {number} extrêmes convertis : une conversion peut être décroissante (ex. UV en « minutes avant
                     *  coup de soleil » : index 0 → 300 min), on les réordonne donc après conversion */
                    const a = Number(conv(r.Low)), b = Number(conv(r.High));
                    return {
                        date: new Date(new Date(r.d).getTime() + half), value: Number(conv(r.Mean)), lo: Math.min(a, b), hi: Math.max(a, b),
                        rawLo: Number(r.Low), rawHi: Number(r.High)
                    };
                }).filter(function (p) { return isFinite(p.value) && isFinite(p.lo) && isFinite(p.hi); })
                    .sort(function (a, b) { return a.date - b.date; })
            };
        }

        /**
         * Mode démo : série journalière (moyenne / min / max) calculée sur une simulation horaire.
         * @param {string} key @param {Date} start @param {Date} end @param {number} days nombre de jours
         * @returns {Promise<Series>}
         */
        async _mockDaily(key, start, end, days) {
            /** @type {Series} série horaire simulée, convertie */
            const h = await this.series(key, start, end, days * 24);
            /** @type {Map<number,SeriesPoint[]>} points par jour (minuit local → points) */
            const byDay = new Map();
            h.points.forEach(function (p) {
                /** @type {number} minuit local du jour */
                const d = new Date(p.date); d.setHours(0, 0, 0, 0);
                (byDay.get(d.getTime()) || byDay.set(d.getTime(), []).get(d.getTime())).push(p);
            });
            h.points = Array.from(byDay.entries()).map(function (e) {
                /** @type {number[]} valeurs converties du jour */
                const v = e[1].map(function (p) { return p.value; });
                /** @type {number[]} valeurs brutes du jour */
                const w = e[1].map(function (p) { return p.raw; });
                return {
                    date: new Date(e[0] + DAY_MS / 2), value: v.reduce(function (a, b) { return a + b; }, 0) / v.length,
                    lo: Math.min.apply(null, v), hi: Math.max.apply(null, v), rawLo: Math.min.apply(null, w), rawHi: Math.max.apply(null, w)
                };
            }).sort(function (a, b) { return a.date - b.date; });
            return h;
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
         * Mode démo : fait répondre à la place de l'API les routes que les graphiques repris
         * des autres pages (spiralPlot.js, Wind.js) appellent directement via queryManager :
         *   /query/:id/Range/:capteur et /Raw/:capteur  → archives simulées sur 30 ans (spirale 3D) ;
         *   /query/:id/WindRose                          → rose des vents simulée (tranches de temps) ;
         *   /query/:id/Vectors/Wind|Gust                 → vecteurs de vent simulés (avec 2 jours de prévision).
         * Les réponses ont exactement le format de l'API réelle. Toute autre route passe à l'original.
         * @returns {void}
         */
        installMockQueries() {
            if (!this.mock || this._queryShim || typeof queryManager === 'undefined') return;
            this._queryShim = true;
            /** @type {CockpitData} référence pour les fermetures */
            const self = this;
            /** @type {function(string, Object=):Promise<Object>} méthode d'origine */
            const original = queryManager.query.bind(queryManager);
            /** @type {Date} début des archives simulées (1er janvier, 30 ans en arrière) */
            const first = new Date(new Date().getFullYear() - 30, 0, 1);
            queryManager.query = async function (url, options) {
                /** @type {RegExpMatchArray|null} route reconnue : [_, type, capteur, paramètres] */
                const m = /\/query\/[^/]+\/(Range|Raw|WindRose|Vectors)\/?([^?]*)(?:\?(.*))?$/.exec(url);
                if (!m) return original(url, options);
                /** @type {URLSearchParams} paramètres de la requête */
                const q = new URLSearchParams(m[3] || '');
                // Petite attente : laisse voir les animations de chargement, comme avec la vraie base
                await new Promise(function (r) { setTimeout(r, m[1] === 'Raw' ? 700 : 300); });
                if (m[1] === 'WindRose' || m[1] === 'Vectors') return self._mockWindQuery(m[1], m[2] || 'Wind', q);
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
                /** @type {Date} bornes demandées */
                const a = q.get('startDate') ? new Date(q.get('startDate')) : first, b = q.get('endDate') ? new Date(q.get('endDate')) : new Date();
                /** @type {Object} série simulée */
                const res = await self._mockSeries(Object.keys(self.sensors || {}).find(function (k) { return self.sensors[k] === s; }) || key,
                    a, b, Number(q.get('stepCount')) || 1000);
                return { success: true, metadata: Object.assign(meta, { first: a.toISOString(), last: b.toISOString() }), data: res.data };
            };
        }

        /**
         * Mode démo : vent simulé à un instant (brise de jour, variations lentes de direction).
         * @param {number} t horodatage (ms)
         * @returns {{dir:number, spd:number, gust:number}} direction d'où vient le vent (degrés),
         *          vitesse moyenne et rafale (m/s)
         */
        _mockWind(t) {
            /** @type {number} temps en heures */
            const h = t / HOUR_MS;
            /** @type {number} brise de jour : 0 la nuit, 1 vers 14 h */
            const day = Math.max(0, Math.sin((((h + 1) % 24) - 8) / 12 * Math.PI));
            /** @type {number} vitesse moyenne (m/s) */
            const spd = Math.max(0, 1 + 3.2 * day + 2.2 * Math.sin(h / 29) + 1.1 * Math.sin(h * 1.7));
            return {
                dir: (250 + 70 * Math.sin(h / 53) + 35 * Math.sin(h / 7.3) + 360) % 360,
                spd: spd,
                gust: spd * 1.6 + 0.8 * Math.abs(Math.sin(h * 3.1))
            };
        }

        /**
         * Mode démo : réponse des routes WindRose et Vectors, au format de l'API réelle.
         * @param {'WindRose'|'Vectors'} type route demandée
         * @param {string} ref capteur des vecteurs ('Wind' ou 'Gust')
         * @param {URLSearchParams} q paramètres (startDate, endDate, stepCount)
         * @returns {Object} réponse { success, metadata, data }
         */
        _mockWindQuery(type, ref, q) {
            /** @type {CockpitData} référence */
            const self = this;
            /** @type {Date} bornes : sans endDate, les vecteurs vont jusqu'aux prévisions (+2 jours) */
            const a = q.get('startDate') ? new Date(q.get('startDate')) : new Date(Date.now() - 7 * DAY_MS);
            const b = q.get('endDate') ? new Date(q.get('endDate')) : new Date(Date.now() + (type === 'Vectors' ? 2 * DAY_MS : 0));
            /** @type {function(string):{unit:string, userUnit:string, fnFromMetric:string|null}} conversion d'un capteur de vitesse */
            const conv = function (k) {
                /** @type {Object} fiche courante */
                const s = (self.sensors && self.sensors[k]) || {};
                return { unit: 'm/s', userUnit: s.userUnit || 'm/s', fnFromMetric: s.toUserUnit || null };
            };
            /** @type {Object} métadonnées communes */
            const meta = { first: a.toISOString(), last: b.toISOString(), toUserUnit: {} };
            if (type === 'Vectors') {
                /** @type {number} nombre de points */
                const n = Math.max(2, Math.min(Number(q.get('stepCount')) || 1000, 2000));
                /** @type {function(number):number} conversion m/s → unité utilisateur */
                const toUser = toFn(conv('speed:' + ref).fnFromMetric);
                meta.measurement = { speed: ['speed:' + ref], direction: ['direction:' + ref] };
                meta.toUserUnit['speed:' + ref] = conv('speed:' + ref);
                meta.toUserUnit['direction:' + ref] = { unit: '°', userUnit: '°', fnFromMetric: '(deg) => deg' };
                /** @type {Object[]} vecteurs {d, Ux, Vy, spd, dir} : Ux/Vy en m/s, spd en unité utilisateur */
                const data = [];
                for (let i = 0; i < n; i++) {
                    /** @type {number} instant du point */
                    const t = a.getTime() + (b.getTime() - a.getTime()) * i / (n - 1);
                    /** @type {{dir:number, spd:number, gust:number}} vent simulé */
                    const w = this._mockWind(t);
                    /** @type {number} vitesse retenue (m/s) */
                    const v = ref === 'Gust' ? w.gust : w.spd;
                    /** @type {number} direction en radians */
                    const r = w.dir * Math.PI / 180;
                    data.push({ d: iso(t), Ux: Math.round(v * Math.sin(r) * 1000) / 1000, Vy: Math.round(v * Math.cos(r) * 1000) / 1000, spd: Number(toUser(v)), dir: Math.round(w.dir) });
                }
                return { success: true, metadata: meta, data: data };
            }
            // Rose des vents : tranches de temps → secteurs → { wind:{v,c}, gust:{v,c} } (v en m/s)
            /** @type {string[]} secteurs de 22,5° en partant du nord */
            const NAMES = ['N', 'NNE', 'NE', 'ENE', 'E', 'ESE', 'SE', 'SSE', 'S', 'SSW', 'SW', 'WSW', 'W', 'WNW', 'NW', 'NNW'];
            /** @type {number} nombre de tranches (10 par défaut, comme l'API) */
            const slices = Math.max(1, Number(q.get('stepCount')) || 10);
            /** @type {number} durée d'une tranche (ms) */
            const span = (b.getTime() - a.getTime()) / slices;
            meta.measurement = { speed: ['speed:Wind', 'speed:Gust'], direction: ['direction:Gust', 'direction:Wind'] };
            meta.toUserUnit['speed:Wind'] = conv('speed:Wind');
            meta.toUserUnit['speed:Gust'] = conv('speed:Gust');
            /** @type {Object} tranches */
            const data = {};
            for (let k = 0; k < slices; k++) {
                /** @type {Object<string,{wind:{v:number,c:number}, gust:{v:number,c:number}}>} secteurs de la tranche */
                const sec = {};
                for (let t = a.getTime() + k * span; t < a.getTime() + (k + 1) * span; t += HOUR_MS / 2) {
                    /** @type {{dir:number, spd:number, gust:number}} vent simulé */
                    const w = this._mockWind(t);
                    /** @type {string} secteur (Calm sous 0,5 m/s) */
                    const name = w.spd < 0.5 ? 'Calm' : NAMES[Math.round(w.dir / 22.5) % 16];
                    /** @type {Object} cumul du secteur */
                    const c = sec[name] || (sec[name] = { wind: { v: 0, c: 0 }, gust: { v: 0, c: 0 } });
                    c.wind.v = (c.wind.v * c.wind.c + w.spd) / (c.wind.c + 1);   // moyenne glissante
                    c.wind.c++;
                    c.gust.v = Math.max(c.gust.v, w.gust);
                    c.gust.c++;
                }
                data[iso(a.getTime() + (k + 0.5) * span)] = sec;
            }
            return { success: true, metadata: meta, data: data };
        }
    }

    CockpitData.toFn = toFn;
    CockpitData.iso = iso;
    CockpitData.DAY_MS = DAY_MS;
    global.CockpitData = CockpitData;
})(window);
