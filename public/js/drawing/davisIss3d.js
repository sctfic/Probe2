// Probe\public\js\drawing\davisIss3d.js
// Author: LOPEZ Alban
// License: AGPL
// Project: https://probe.lpz.ovh/

// =====================================================================
//  Davis Vantage Pro 2 Plus - ISS : modèle 3D interactif rendu en SVG
// =====================================================================
//
//  Ce fichier contient :
//    1. de petits outils de calcul 3D (vecteurs, matrices 3x3) ;
//    2. des "primitives" qui fabriquent des facettes (surface de
//       révolution, extrusion, boîte, tube, tube courbe…) ;
//    3. la description du matériel réel :
//         - ISS VP2 (cône + pics anti-oiseaux, corps à ouïes, double
//           auget basculeur, abri à 7 coupelles avec carte SHT31 (T + HR),
//           boîtier SIM à panneau solaire incliné plein sud),
//         - anémomètre 6410 sur bras col de cygne (girouette au-dessus,
//           coupelles en dessous),
//         - capteur UV 6490 et pyranomètre 6450 sur étagère, au nord
//           du pluviomètre,
//         - station sol 6345 + capsule enterrée contenant la carte des
//           capteurs de sol (température + humidité),
//         - console 6312 (écran LCD alimenté par setData / setWind) avec
//           sa carte BME280 intérieure (pression, température, humidité) ;
//    4. la classe DavisISS3D qui projette le tout en perspective dans un
//       <svg> : rotation souris, zoom, éclaté animé, 2 modes filaires
//       (faces cachées / transparent), survol des pièces, animation du
//       vent et de la pluie (basculement des augets, gouttes).
//
//  Aucune dépendance (pas de Three.js) : chaque facette est un <path>.
//  Les faces cachées sont obtenues par :
//    - élimination des faces arrière (normale connue de chaque facette),
//    - tri du plus loin au plus proche (algorithme du peintre),
//    - calcul des silhouettes des surfaces courbes à chaque image.
//
//  Repère du modèle (centimètres, cotes proches du réel) :
//    - Y vertical vers le haut, sol à y = 0 ; le mât est sur l'axe Y ;
//    - Z- = NORD  → l'anémomètre est plein nord ;
//    - Z+ = SUD   → pluviomètre, abri et panneaux solaires plein sud ;
//    - X+ = EST, X- = OUEST.
//
//  Utilisation :
//    <svg id="iss" style="width:100%;height:600px"></svg>
//    <script src="js/drawing/davisIss3d.js"></script>
//    <script>
//      const viewer = new DavisISS3D(document.getElementById('iss'), { mode: 'hidden' });
//      viewer.setExplode(1);                                // vue éclatée
//      viewer.setWind(4.2, 225);                            // m/s, direction d'où vient le vent
//      viewer.setRainRate(120);                             // mm/h : gouttes + augets qui basculent
//      viewer.setData({ temperature: 18.3, humidity: 72 }); // valeurs affichées sur la console
//    </script>
// =====================================================================

(function (global) {
    'use strict';

    /** @type {string} Espace de noms XML obligatoire pour créer des éléments SVG. */
    const SVG_NS = 'http://www.w3.org/2000/svg';

    /** @type {number} 2π, un tour complet en radians. */
    const TAU = Math.PI * 2;

    /** @type {number} Longueur maximale (cm) d'un segment de ligne avant découpe (tri en profondeur plus juste). */
    const MAX_SEG = 5;

    // ---- Implantation commune au modèle et à l'animation (cm) -------------
    /** @type {number} rayon du mât (Ø 38 mm) */
    const POLE_R = 1.9;
    /** @type {number} sommet du mât */
    const POLE_TOP = 110;
    /** @type {number} axe Z du pluviomètre et de l'abri (plein sud du mât) */
    const ZC = 15;
    /** @type {number} hauteur du bord du cône collecteur */
    const RIM = 110;
    /** @type {number} axe Z de l'anémomètre (plein nord du mât) */
    const ZA = -36;
    /** @type {Vec3} axe de basculement du double auget (axe parallèle à Z) */
    const BUCKET_PIVOT = [0, 89.0, ZC];
    /** @type {number} inclinaison du double auget en butée (radians, ≈ 17°) */
    const BUCKET_TILT = 0.3;
    /** @type {number} pluie représentée par un basculement d'auget (mm) */
    const MM_PER_TIP = 0.2;

    // =================================================================
    //  1. OUTILS VECTORIELS
    // =================================================================

    /**
     * @typedef {number[]} Vec3
     * Point ou vecteur 3D [x, y, z].
     */

    /**
     * @typedef {number[]} Mat3
     * Matrice 3x3 stockée ligne par ligne : [m00, m01, m02, m10, m11, m12, m20, m21, m22].
     */

    /** Addition. @param {Vec3} a @param {Vec3} b @returns {Vec3} a + b */
    function v3add(a, b) { return [a[0] + b[0], a[1] + b[1], a[2] + b[2]]; }

    /** Soustraction. @param {Vec3} a @param {Vec3} b @returns {Vec3} a - b */
    function v3sub(a, b) { return [a[0] - b[0], a[1] - b[1], a[2] - b[2]]; }

    /** Multiplication par un scalaire. @param {Vec3} a @param {number} k @returns {Vec3} a × k */
    function v3scale(a, k) { return [a[0] * k, a[1] * k, a[2] * k]; }

    /** Produit scalaire. @param {Vec3} a @param {Vec3} b @returns {number} a · b */
    function v3dot(a, b) { return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]; }

    /** Produit vectoriel. @param {Vec3} a @param {Vec3} b @returns {Vec3} a × b */
    function v3cross(a, b) {
        return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
    }

    /** Longueur. @param {Vec3} a @returns {number} ‖a‖ */
    function v3len(a) { return Math.hypot(a[0], a[1], a[2]); }

    /** Normalisation. @param {Vec3} a @returns {Vec3} vecteur de longueur 1 (ou nul si a est nul) */
    function v3norm(a) { const l = v3len(a) || 1; return v3scale(a, 1 / l); }

    /** Interpolation linéaire. @param {Vec3} a @param {Vec3} b @param {number} t 0..1 @returns {Vec3} */
    function v3lerp(a, b, t) { return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t]; }

    /**
     * Produit de deux matrices.
     * @param {Mat3} a @param {Mat3} b
     * @returns {Mat3} a × b (applique b puis a)
     */
    function m3mul(a, b) {
        /** @type {Mat3} résultat */
        const r = new Array(9);
        for (let i = 0; i < 3; i++) {
            for (let j = 0; j < 3; j++) {
                r[i * 3 + j] = a[i * 3] * b[j] + a[i * 3 + 1] * b[3 + j] + a[i * 3 + 2] * b[6 + j];
            }
        }
        return r;
    }

    /** Matrice × vecteur. @param {Mat3} m @param {Vec3} v @returns {Vec3} */
    function m3vec(m, v) {
        return [
            m[0] * v[0] + m[1] * v[1] + m[2] * v[2],
            m[3] * v[0] + m[4] * v[1] + m[5] * v[2],
            m[6] * v[0] + m[7] * v[1] + m[8] * v[2]
        ];
    }

    /** Rotation autour de X. @param {number} a radians @returns {Mat3} */
    function rotX(a) { const c = Math.cos(a), s = Math.sin(a); return [1, 0, 0, 0, c, -s, 0, s, c]; }

    /** Rotation autour de Y (verticale). @param {number} a radians @returns {Mat3} */
    function rotY(a) { const c = Math.cos(a), s = Math.sin(a); return [c, 0, s, 0, 1, 0, -s, 0, c]; }

    /** Rotation autour de Z. @param {number} a radians @returns {Mat3} */
    function rotZ(a) { const c = Math.cos(a), s = Math.sin(a); return [c, -s, 0, s, c, 0, 0, 0, 1]; }

    /**
     * Rotation qui envoie l'axe Y local sur `dir` (pour orienter un objet construit vertical).
     * @param {Vec3} dir direction voulue
     * @returns {Mat3} base orthonormée directe (déterminant +1)
     */
    function basisY(dir) {
        /** @type {Vec3} nouvel axe Y */
        const y = v3norm(dir);
        /** @type {Vec3} référence non colinéaire */
        const ref = Math.abs(y[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0];
        /** @type {Vec3} nouvel axe X */
        const x = v3norm(v3cross(ref, y));
        /** @type {Vec3} nouvel axe Z */
        const z = v3cross(x, y);
        return [x[0], y[0], z[0], x[1], y[1], z[1], x[2], y[2], z[2]];
    }

    /** "#rrggbb" → [r, g, b]. @param {string} hex @returns {number[]} */
    function hexToRgb(hex) {
        /** @type {number} valeur entière */
        const n = parseInt(hex.slice(1), 16);
        return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
    }

    /** [r, g, b] → "rgb(r,g,b)" borné à 0..255. @param {number[]} c @returns {string} */
    function rgbStr(c) {
        return 'rgb(' + Math.max(0, Math.min(255, Math.round(c[0]))) + ',' +
            Math.max(0, Math.min(255, Math.round(c[1]))) + ',' +
            Math.max(0, Math.min(255, Math.round(c[2]))) + ')';
    }

    /**
     * Normale d'un polygone par la méthode de Newell (robuste même avec sommets doublés).
     * @param {Vec3[]} P sommets @returns {Vec3} normale (non normalisée)
     */
    function newell(P) {
        /** @type {Vec3} accumulateur */
        const n = [0, 0, 0];
        for (let k = 0; k < P.length; k++) {
            /** @type {Vec3} sommet courant / suivant */
            const a = P[k], b = P[(k + 1) % P.length];
            n[0] += (a[1] - b[1]) * (a[2] + b[2]);
            n[1] += (a[2] - b[2]) * (a[0] + b[0]);
            n[2] += (a[0] - b[0]) * (a[1] + b[1]);
        }
        return n;
    }

    // =================================================================
    //  2. MATÉRIAUX ET PRIMITIVES
    // =================================================================

    /**
     * @typedef {Object} Material
     * Matière réelle d'une pièce. Le rendu est filaire (une seule couleur de trait),
     * la couleur ne sert qu'aux repères au sol ; la matière documente le modèle.
     * @property {number[]} rgb couleur réelle [r, g, b]
     */

    /** Crée un matériau. @param {string} hex couleur réelle @returns {Material} */
    function mat(hex) { return { rgb: hexToRgb(hex) }; }

    /**
     * Matières du modèle.
     * @type {Object<string, Material>}
     */
    const MAT = {
        black: mat('#1c1e21'),       // plastique noir (cône, corps, anémomètre)
        blackMat: mat('#26292d'),    // plastique noir mat (supports)
        shield: mat('#efefeb'),      // abri anti-rayonnement blanc
        simWhite: mat('#e0e2dd'),    // boîtier SIM gris clair
        simRib: mat('#c3c6c1'),      // nervures du boîtier SIM
        pole: mat('#a9b0b6'),        // mât galvanisé
        steel: mat('#c6cbcf'),       // inox (étriers, pics, capot du BME280)
        brass: mat('#c9a032'),       // pointe laiton de la girouette
        solarCell: mat('#1b2e57'),   // cellules photovoltaïques
        solarFrame: mat('#8f969c'),  // cadre du panneau
        solarGrid: mat('#7d9bd0'),   // collecteurs des cellules
        bucket: mat('#c8ccd0'),      // double auget (plastique chromé)
        pcb: mat('#2f7d4f'),         // circuit imprimé vert
        pcbBlue: mat('#1f4f9a'),     // circuit imprimé bleu (module SHT31)
        pcbPurple: mat('#5b3d8f'),   // circuit imprimé violet (module BME280)
        sensor: mat('#d9dcd3'),      // puce de capteur claire (SHT31 et son filtre)
        chip: mat('#202224'),        // puce noire (capteur de sol)
        diffuser: mat('#f7f7f2'),    // diffuseur blanc UV / solaire
        cable: mat('#151515'),       // câbles
        rib: mat('#3d4146'),         // ouïes du corps noir
        consoleBody: mat('#6f747a'), // coque de la console
        bezel: mat('#45494e'),       // cadre de l'écran
        lcd: mat('#b3b99f'),         // fond LCD
        lcdInk: mat('#262a26'),      // segments LCD
        button: mat('#2c2f33'),      // touches
        logo: mat('#eeeeee'),        // logos blancs
        soilCase: mat('#3a3f44'),    // capsule protectrice des capteurs de sol
        water: mat('#6fb7e8'),       // gouttes de pluie
        soil: mat('#8b6a45'),        // coupe de sol
        ground: mat('#5a6470')       // rose des vents
    };

    /**
     * @typedef {Object} Item
     * Élément dessinable élémentaire.
     * @property {'f'|'l'|'e'} t  'f' facette, 'l' ligne réelle (câble, pic), 'e' arête (contour de forme)
     * @property {Vec3[]} p        sommets
     * @property {number[]} rgb    couleur réelle (utilisée pour le sol)
     * @property {Vec3} [nrm]      normale sortante (active l'élimination des faces arrière)
     * @property {boolean} [soft]  facette d'une surface lisse (arêtes internes estompées)
     * @property {number} [po]     décalage d'indice vers la facette voisine (calcul des silhouettes)
     * @property {number} [bias]   avance en profondeur (cm) pour les décors posés sur une face
     * @property {string} [host]   nom de la face « support » de décors (ex. face avant de la console)
     * @property {string} [on]     décor collé sur la face support de ce nom : il n'est visible que si
     *                             cette face est tournée vers la caméra et il est toujours peint juste
     *                             après elle (le tri par profondeur moyenne seul se trompe de biais)
     * @property {number} [w]      épaisseur du trait (lignes)
     * @property {string} [dash]   pointillés SVG (lignes)
     */

    /**
     * Crée une facette.
     * @param {Vec3[]} pts sommets @param {Material} m matériau @param {Object} [o] options (nrm, soft, po, bias)
     * @returns {Item}
     */
    function face(pts, m, o) {
        /** @type {Item} facette */
        const it = { t: 'f', p: pts, rgb: m.rgb };
        return o ? Object.assign(it, o) : it;
    }

    /**
     * Polyligne découpée en courts segments.
     * @param {Vec3[]} pts points @param {Material} m matériau @param {number} [w=1.2] épaisseur px
     * @param {{closed?:boolean, edge?:boolean, bias?:number, dash?:string}} [o] options
     * @returns {Item[]}
     */
    function lines(pts, m, w, o) {
        o = o || {};
        /** @type {Item[]} segments produits */
        const out = [];
        /** @type {number} nombre de tronçons */
        const n = o.closed ? pts.length : pts.length - 1;
        for (let i = 0; i < n; i++) {
            /** @type {Vec3} extrémités du tronçon */
            const a = pts[i], b = pts[(i + 1) % pts.length];
            /** @type {number} nombre de découpes */
            const cuts = Math.max(1, Math.ceil(v3len(v3sub(b, a)) / MAX_SEG));
            for (let c = 0; c < cuts; c++) {
                out.push({
                    t: o.edge ? 'e' : 'l', p: [v3lerp(a, b, c / cuts), v3lerp(a, b, (c + 1) / cuts)],
                    rgb: m.rgb, w: w || 1.2, bias: o.bias || 0, dash: o.dash || null
                });
            }
        }
        return out;
    }

    /**
     * Applique rotation puis translation (normales comprises).
     * @param {Item[]} items source (non modifiée) @param {Mat3|null} m rotation @param {Vec3} t translation
     * @returns {Item[]}
     */
    function transform(items, m, t) {
        return items.map(function (it) {
            /** @type {Item} copie */
            const n = Object.assign({}, it);
            n.p = it.p.map(function (p) { return v3add(m ? m3vec(m, p) : p, t); });
            if (it.nrm && m) n.nrm = m3vec(m, it.nrm);
            return n;
        });
    }

    /**
     * Cercle horizontal.
     * @param {Vec3} c centre @param {number} r rayon @param {number} n nombre de points
     * @returns {Vec3[]}
     */
    function circleXZ(c, r, n) {
        /** @type {Vec3[]} points */
        const pts = [];
        for (let k = 0; k < n; k++) {
            /** @type {number} angle du point */
            const a = k / n * TAU;
            pts.push([c[0] + r * Math.cos(a), c[1], c[2] + r * Math.sin(a)]);
        }
        return pts;
    }

    /**
     * Indices des points de profil formant une arête vive (bords libres et cassures > ~28°).
     * @param {number[][]} pr profil [r, y] @returns {number[]}
     */
    function autoCreases(pr) {
        /** @type {number[]} indices retenus */
        const out = [];
        for (let i = 0; i < pr.length; i++) {
            if (pr[i][0] === 0) continue;
            if (i === 0 || i === pr.length - 1) { out.push(i); continue; }
            /** @type {number[]} directions entrante / sortante */
            const d1 = [pr[i][0] - pr[i - 1][0], pr[i][1] - pr[i - 1][1]];
            const d2 = [pr[i + 1][0] - pr[i][0], pr[i + 1][1] - pr[i][1]];
            /** @type {number} cosinus de l'angle de cassure */
            const c = (d1[0] * d2[0] + d1[1] * d2[1]) / ((Math.hypot(d1[0], d1[1]) * Math.hypot(d2[0], d2[1])) || 1);
            if (c < 0.88) out.push(i);
        }
        return out;
    }

    /**
     * Surface de révolution autour de Y (tour de potier).
     * Convention : parcourir le profil en laissant la matière à gauche
     * (paroi extérieure en montant, dessus vers l'axe, paroi intérieure en
     * descendant, dessous vers l'extérieur) : les normales sont alors sortantes.
     * @param {number[][]} profile [r, y]
     * @param {number} seg secteurs angulaires
     * @param {Material} m matériau
     * @param {{twoSided?:boolean, edges?:number[]}} [opt] twoSided = coque fine visible des deux côtés ;
     *        edges = indices du profil à tracer comme arêtes (sinon détection automatique)
     * @returns {Item[]}
     */
    function revolve(profile, seg, m, opt) {
        opt = opt || {};
        /** @type {Item[]} facettes */
        const items = [];
        /** @type {Vec3[][]} anneaux de points */
        const rings = profile.map(function (pr) { return circleXZ([0, pr[1], 0], pr[0], seg); });
        for (let i = 0; i < profile.length - 1; i++) {
            /** @type {number} rayon / hauteur des deux points du profil */
            const r0 = profile[i][0], y0 = profile[i][1], r1 = profile[i + 1][0], y1 = profile[i + 1][1];
            if (r0 === 0 && r1 === 0) continue;
            /** @type {number} variation de rayon / de hauteur */
            const dr = r1 - r0, dy = y1 - y0;
            if ((r0 === 0 || r1 === 0) && y0 === y1) {
                // Disque plein (une seule facette)
                items.push(face((r0 === 0 ? rings[i + 1] : rings[i]).slice(), m,
                    opt.twoSided ? null : { nrm: [0, dr > 0 ? -1 : 1, 0] }));
                continue;
            }
            for (let k = 0; k < seg; k++) {
                /** @type {number} secteur suivant */
                const k2 = (k + 1) % seg;
                /** @type {Object} options de la facette */
                const o = { soft: true, po: k === 0 ? seg - 1 : -1 };
                if (!opt.twoSided) {
                    /** @type {number} angle médian du secteur */
                    const a = (k + 0.5) / seg * TAU;
                    o.nrm = v3norm([dy * Math.cos(a), -dr, dy * Math.sin(a)]);
                }
                items.push(face([rings[i][k], rings[i][k2], rings[i + 1][k2], rings[i + 1][k]], m, o));
            }
        }
        (opt.edges || autoCreases(profile)).forEach(function (i) {
            if (profile[i][0] > 0) Array.prototype.push.apply(items, lines(rings[i], m, 0.9, { closed: true, edge: true }));
        });
        return items;
    }

    /**
     * Extrusion d'un polygone plan.
     * @param {number[][]} poly points 2D [u, v]
     * @param {number} a0 @param {number} a1 bornes d'extrusion (a0 < a1)
     * @param {Material} m matériau
     * @param {'xz'|'xy'} plane 'xz' : (u,v)=(x,z) extrudé selon Y ; 'xy' : (u,v)=(x,y) extrudé selon Z
     * @param {boolean} [smooth] flancs lisses (coins arrondis) avec arêtes seulement aux angles vifs
     * @returns {Item[]}
     */
    function extrude(poly, a0, a1, m, plane, smooth) {
        /** @type {function(number[],number):Vec3} passage 2D + hauteur → 3D */
        const to3 = plane === 'xz' ? function (q, h) { return [q[0], h, q[1]]; } : function (q, h) { return [q[0], q[1], h]; };
        /** @type {function(number,number):Vec3} normale 2D → 3D */
        const n3 = plane === 'xz' ? function (u, v) { return [u, 0, v]; } : function (u, v) { return [u, v, 0]; };
        /** @type {Vec3} axe d'extrusion */
        const axis = plane === 'xz' ? [0, 1, 0] : [0, 0, 1];
        /** @type {number} nombre de sommets */
        const n = poly.length;
        /** @type {number} aire signée ×2 (sens de parcours) */
        let area = 0;
        for (let i = 0; i < n; i++) {
            const j = (i + 1) % n;
            area += poly[i][0] * poly[j][1] - poly[j][0] * poly[i][1];
        }
        /** @type {Vec3[]} contours bas / haut */
        const lo = poly.map(function (q) { return to3(q, a0); });
        const hi = poly.map(function (q) { return to3(q, a1); });
        /** @type {Item[]} facettes */
        const items = [face(lo.slice().reverse(), m, { nrm: v3scale(axis, -1) }), face(hi, m, { nrm: axis })];
        for (let i = 0; i < n; i++) {
            /** @type {number} sommet suivant */
            const j = (i + 1) % n;
            /** @type {number} direction de l'arête 2D */
            const du = poly[j][0] - poly[i][0], dv = poly[j][1] - poly[i][1];
            /** @type {Object} options de la facette latérale */
            const o = { nrm: v3norm(area > 0 ? n3(dv, -du) : n3(-dv, du)) };
            if (smooth) { o.soft = true; o.po = i === 0 ? n - 1 : -1; }
            items.push(face([lo[i], lo[j], hi[j], hi[i]], m, o));
        }
        if (smooth) {
            Array.prototype.push.apply(items, lines(lo, m, 0.9, { closed: true, edge: true }));
            Array.prototype.push.apply(items, lines(hi, m, 0.9, { closed: true, edge: true }));
            for (let i = 0; i < n; i++) {
                /** @type {number[]} arêtes 2D entrante / sortante */
                const p = poly[(i + n - 1) % n], q = poly[i], r = poly[(i + 1) % n];
                const d1 = [q[0] - p[0], q[1] - p[1]], d2 = [r[0] - q[0], r[1] - q[1]];
                /** @type {number} cosinus de l'angle au sommet */
                const c = (d1[0] * d2[0] + d1[1] * d2[1]) / ((Math.hypot(d1[0], d1[1]) * Math.hypot(d2[0], d2[1])) || 1);
                if (c < 0.87) Array.prototype.push.apply(items, lines([lo[i], hi[i]], m, 0.9, { edge: true }));
            }
        }
        return items;
    }

    /**
     * Rectangle à coins arrondis (plan 2D, sens trigonométrique).
     * @param {number} cu @param {number} cv centre @param {number} w @param {number} h dimensions
     * @param {number} r rayon des coins @param {number} n points par coin
     * @returns {number[][]}
     */
    function roundedRect(cu, cv, w, h, r, n) {
        /** @type {number[][]} contour */
        const pts = [];
        /** @type {number[][]} centres des arrondis + angle de départ */
        const corners = [[cu + w / 2 - r, cv + h / 2 - r, 0], [cu - w / 2 + r, cv + h / 2 - r, Math.PI / 2],
            [cu - w / 2 + r, cv - h / 2 + r, Math.PI], [cu + w / 2 - r, cv - h / 2 + r, Math.PI * 1.5]];
        corners.forEach(function (c) {
            for (let k = 0; k <= n; k++) {
                /** @type {number} angle */
                const a = c[2] + k / n * Math.PI / 2;
                pts.push([c[0] + r * Math.cos(a), c[1] + r * Math.sin(a)]);
            }
        });
        return pts;
    }

    /**
     * Pavé aligné sur les axes (faces avec normales → éliminées de dos).
     * @param {Vec3} a coin min @param {Vec3} b coin max @param {Material} m @param {{bias?:number}} [o]
     * @returns {Item[]}
     */
    function box(a, b, m, o) {
        /** @type {number} avance en profondeur (décors) */
        const bias = (o && o.bias) || 0;
        /** @type {number} bornes */
        const x0 = a[0], y0 = a[1], z0 = a[2], x1 = b[0], y1 = b[1], z1 = b[2];
        return [
            face([[x0, y0, z0], [x1, y0, z0], [x1, y0, z1], [x0, y0, z1]], m, { nrm: [0, -1, 0], bias: bias }),
            face([[x0, y1, z0], [x0, y1, z1], [x1, y1, z1], [x1, y1, z0]], m, { nrm: [0, 1, 0], bias: bias }),
            face([[x0, y0, z0], [x0, y1, z0], [x1, y1, z0], [x1, y0, z0]], m, { nrm: [0, 0, -1], bias: bias }),
            face([[x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1]], m, { nrm: [0, 0, 1], bias: bias }),
            face([[x0, y0, z0], [x0, y0, z1], [x0, y1, z1], [x0, y1, z0]], m, { nrm: [-1, 0, 0], bias: bias }),
            face([[x1, y0, z0], [x1, y1, z0], [x1, y1, z1], [x1, y0, z1]], m, { nrm: [1, 0, 0], bias: bias })
        ];
    }

    /**
     * Petite carte électronique de capteur (module « breakout ») dans le plan XY,
     * centrée sur l'origine, face composants vers Z+ (dos en z = 0).
     * Les composants (puce, pastilles du connecteur, trous de fixation, pistes)
     * sont des décors collés sur la face avant : ils disparaissent quand la carte
     * est vue de dos et ne passent jamais derrière elle.
     * @param {string} key nom unique de la face support des décors
     * @param {number} w largeur (cm) @param {number} h hauteur (cm)
     * @param {number} cs côté de la puce du capteur (cm)
     * @param {number} pins nombre de broches du connecteur (rangée en haut, pas de 2,54 mm)
     * @param {Material} board matière du circuit imprimé @param {Material} chipMat matière de la puce
     * @param {number[][][]} [traces] pistes supplémentaires : polylignes [x, y] en coordonnées de la carte
     * @returns {Item[]}
     */
    function sensorBoard(key, w, h, cs, pins, board, chipMat, traces) {
        /** @type {number} épaisseur du circuit imprimé (1,6 mm) */
        const T = 0.16;
        /** @type {number} plan des décors, à peine au-dessus de la face */
        const ZD = T + 0.01;
        /** @type {Item[]} circuit imprimé ; la facette 3 (normale Z+) est la face composants */
        const pcb = box([-w / 2, -h / 2, 0], [w / 2, h / 2, T], board);
        pcb[3].host = key;
        /** @type {number} hauteur du centre de la puce (un peu sous le milieu) */
        const cy = -h * 0.1;
        /** @type {Item[]} composants et sérigraphie */
        let deco = box([-cs / 2, cy - cs / 2, T], [cs / 2, cy + cs / 2, T + 0.09], chipMat, { bias: 0.1 });
        // Pastilles carrées du connecteur, au pas de 2,54 mm, le long du bord haut
        for (let i = 0; i < pins; i++) {
            /** @type {number} position de la broche i */
            const x = (i - (pins - 1) / 2) * 0.254, y = h / 2 - 0.2;
            deco = deco.concat(lines([[x - 0.08, y - 0.08, ZD], [x + 0.08, y - 0.08, ZD], [x + 0.08, y + 0.08, ZD], [x - 0.08, y + 0.08, ZD]],
                board, 0.7, { closed: true }));
        }
        // Deux trous de fixation dans les coins bas
        [-1, 1].forEach(function (sx) {
            deco = deco.concat(lines(Array.from({ length: 10 }, function (_, k) {
                /** @type {number} angle */
                const a = k / 10 * TAU;
                return [sx * (w / 2 - 0.25) + 0.13 * Math.cos(a), -h / 2 + 0.25 + 0.13 * Math.sin(a), ZD];
            }), board, 0.7, { closed: true }));
        });
        (traces || []).forEach(function (tr) {
            deco = deco.concat(lines(tr.map(function (q) { return [q[0], q[1], ZD]; }), board, 0.8));
        });
        deco.forEach(function (it) { it.on = key; });
        return pcb.concat(deco);
    }

    /**
     * Prisme « en coin » : relie un contour bas (à y0) à un contour haut (à y1) ayant
     * le même nombre de points, tous deux dans le plan XZ. Sert aux boîtiers plus
     * épais en bas qu'en haut (face avant inclinée).
     * @param {number[][]} lo contour bas [x, z] @param {number[][]} hi contour haut [x, z]
     * @param {number} y0 @param {number} y1 hauteurs bas / haut @param {Material} m
     * @returns {Item[]} dessous, dessus, flancs lisses (silhouettes calculées) et arêtes des contours
     */
    function loft(lo, hi, y0, y1, m) {
        /** @type {number} nombre de points des contours */
        const n = lo.length;
        /** @type {Vec3[]} contours 3D bas / haut */
        const L = lo.map(function (q) { return [q[0], y0, q[1]]; });
        const U = hi.map(function (q) { return [q[0], y1, q[1]]; });
        /** @type {number[]} centre moyen [x, z], pour orienter les normales vers l'extérieur */
        const c = lo.concat(hi).reduce(function (s, q) { return [s[0] + q[0] / (2 * n), s[1] + q[1] / (2 * n)]; }, [0, 0]);
        /** @type {Item[]} facettes */
        const items = [face(L.slice().reverse(), m, { nrm: [0, -1, 0] }), face(U.slice(), m, { nrm: [0, 1, 0] })];
        for (let i = 0; i < n; i++) {
            /** @type {number} point suivant */
            const j = (i + 1) % n;
            /** @type {Vec3[]} flanc */
            const q = [L[i], L[j], U[j], U[i]];
            /** @type {Vec3} normale du flanc, retournée si elle pointe vers l'intérieur */
            let nr = v3norm(newell(q));
            if (nr[0] * (q[0][0] + q[2][0] - 2 * c[0]) + nr[2] * (q[0][2] + q[2][2] - 2 * c[1]) < 0) nr = v3scale(nr, -1);
            items.push(face(q, m, { nrm: nr, soft: true, po: i === 0 ? n - 1 : -1 }));
        }
        return items.concat(lines(L, m, 0.9, { closed: true, edge: true }), lines(U, m, 0.9, { closed: true, edge: true }));
    }

    /**
     * Tube fermé entre deux points.
     * @param {Vec3} a @param {Vec3} b extrémités @param {number} r rayon @param {number} seg secteurs
     * @param {Material} m @param {number} [bands=1] découpes en longueur (tri plus juste sur les longs tubes)
     * @returns {Item[]}
     */
    function tube(a, b, r, seg, m, bands) {
        /** @type {number} longueur */
        const L = v3len(v3sub(b, a));
        /** @type {number[][]} profil */
        const pr = [[0, 0]];
        for (let i = 0; i <= (bands || 1); i++) pr.push([r, L * i / (bands || 1)]);
        pr.push([0, L]);
        return transform(revolve(pr, seg, m), basisY(v3sub(b, a)), a);
    }

    /**
     * Tube courbe qui suit un chemin (bras col de cygne).
     * @param {Vec3[]} path points du chemin @param {number} r rayon @param {number} seg secteurs @param {Material} m
     * @returns {Item[]}
     */
    function sweep(path, r, seg, m) {
        /** @type {Item[]} facettes */
        const items = [];
        /** @type {Vec3[][]} anneaux */
        const rings = [];
        /** @type {Vec3[]} tangentes */
        const tan = [];
        for (let i = 0; i < path.length; i++) {
            /** @type {Vec3} tangente locale */
            const t = v3norm(v3sub(path[Math.min(i + 1, path.length - 1)], path[Math.max(i - 1, 0)]));
            /** @type {Vec3} normale et binormale du repère local */
            const nn = v3norm(v3cross(t, [1, 0, 0]));
            const bb = v3cross(t, nn);
            tan.push(t);
            rings.push(Array.from({ length: seg }, function (_, k) {
                const a = k / seg * TAU;
                return v3add(path[i], v3add(v3scale(nn, r * Math.cos(a)), v3scale(bb, r * Math.sin(a))));
            }));
        }
        for (let i = 0; i < path.length - 1; i++) {
            /** @type {Vec3} milieu de l'axe du tronçon */
            const mid = v3lerp(path[i], path[i + 1], 0.5);
            for (let k = 0; k < seg; k++) {
                const k2 = (k + 1) % seg;
                /** @type {Vec3[]} quadrilatère */
                const q = [rings[i][k], rings[i][k2], rings[i + 1][k2], rings[i + 1][k]];
                /** @type {Vec3} centre du quadrilatère */
                const c = v3scale(v3add(v3add(q[0], q[1]), v3add(q[2], q[3])), 0.25);
                items.push(face(q, m, { soft: true, po: k === 0 ? seg - 1 : -1, nrm: v3norm(v3sub(c, mid)) }));
            }
        }
        items.push(face(rings[0].slice(), m, { nrm: v3scale(tan[0], -1) }));
        items.push(face(rings[path.length - 1].slice(), m, { nrm: tan[path.length - 1] }));
        Array.prototype.push.apply(items, lines(rings[0], m, 0.9, { closed: true, edge: true }));
        Array.prototype.push.apply(items, lines(rings[path.length - 1], m, 0.9, { closed: true, edge: true }));
        return items;
    }

    /**
     * Courbe de Bézier cubique échantillonnée.
     * @param {Vec3} p0 @param {Vec3} p1 @param {Vec3} p2 @param {Vec3} p3 points de contrôle
     * @param {number} n nombre d'intervalles @returns {Vec3[]}
     */
    function bezier(p0, p1, p2, p3, n) {
        /** @type {Vec3[]} points */
        const out = [];
        for (let i = 0; i <= n; i++) {
            const t = i / n, u = 1 - t;
            out.push(v3add(v3add(v3scale(p0, u * u * u), v3scale(p1, 3 * u * u * t)),
                v3add(v3scale(p2, 3 * u * t * t), v3scale(p3, t * t * t))));
        }
        return out;
    }

    /**
     * Étrier en U qui enserre le côté X- d'un tube vertical placé sur l'axe Y
     * (tourner le résultat avec rotY pour l'orienter).
     * @param {number} y hauteur @param {number} ru rayon intérieur @param {number} legX position des écrous
     * @param {Material} m @returns {Item[]}
     */
    function uBolt(y, ru, legX, m) {
        /** @type {Vec3[]} trajet */
        const pts = [[legX, y, ru]];
        for (let k = 0; k <= 12; k++) {
            /** @type {number} angle sur le demi-cercle */
            const a = Math.PI / 2 + k / 12 * Math.PI;
            pts.push([ru * Math.cos(a), y, ru * Math.sin(a)]);
        }
        pts.push([legX, y, -ru]);
        /** @type {number} demi-taille des écrous */
        const e = 0.55;
        return lines(pts, m, 2.0)
            .concat(box([legX - e, y - e, ru - e], [legX + e, y + e, ru + e], m))
            .concat(box([legX - e, y - e, -ru - e], [legX + e, y + e, -ru + e], m));
    }

    // =================================================================
    //  3. AFFICHEUR 7 SEGMENTS (LCD DE LA CONSOLE)
    // =================================================================

    /** @type {Object<string,string>} segments allumés pour chaque caractère */
    const SEG7 = {
        '0': 'abcdef', '1': 'bc', '2': 'abged', '3': 'abgcd', '4': 'fgbc', '5': 'afgcd',
        '6': 'afgedc', '7': 'abc', '8': 'abcdefg', '9': 'abcdfg', '-': 'g', ' ': ''
    };

    /** @type {Object<string,number[][]>} position de chaque segment dans une case 1 × 2 */
    const SEGXY = {
        a: [[0, 2], [1, 2]], b: [[1, 2], [1, 1]], c: [[1, 1], [1, 0]], d: [[0, 0], [1, 0]],
        e: [[0, 0], [0, 1]], f: [[0, 1], [0, 2]], g: [[0, 1], [1, 1]]
    };

    /**
     * Texte 7 segments en 2D (italique léger comme un vrai LCD).
     * @param {string} str texte (chiffres, '-', '.', ':', ' ')
     * @param {number} x @param {number} y coin bas gauche @param {number} h hauteur des chiffres
     * @returns {number[][][]} segments [[u1, v1], [u2, v2]]
     */
    function sevenSeg(str, x, y, h) {
        /** @type {number} largeur d'un chiffre / pas d'avance */
        const w = h * 0.5, adv = h * 0.72;
        /** @type {number[][][]} segments */
        const out = [];
        /** @type {number} abscisse courante */
        let cx = x;
        /** @type {function(number,number):number[]} passage case → plan avec italique */
        const P = function (u, v) { return [cx + u * w + v * h * 0.06, y + v * h / 2]; };
        for (const ch of str) {
            if (ch === '.') { out.push([[cx - adv * 0.2, y], [cx - adv * 0.12, y]]); continue; }
            if (ch === ':') {
                out.push([P(0.1, 0.55), P(0.25, 0.55)], [P(0.15, 1.45), P(0.3, 1.45)]);
                cx += adv * 0.45;
                continue;
            }
            for (const s of (SEG7[ch] || '')) out.push([P(SEGXY[s][0][0], SEGXY[s][0][1]), P(SEGXY[s][1][0], SEGXY[s][1][1])]);
            cx += adv;
        }
        return out;
    }

    // =================================================================
    //  4. MODÈLE
    // =================================================================

    /**
     * @typedef {Object} Part
     * Pièce du modèle (unité de survol, d'étiquette et d'éclaté).
     * @property {string} id            identifiant unique
     * @property {string} name          nom affiché
     * @property {string} desc          description du rôle
     * @property {Item[]} items         géométrie courante
     * @property {Vec3} explode         déplacement (cm) quand l'éclaté vaut 1
     * @property {Vec3|null} anchor     point d'accroche de l'étiquette (null = pas d'étiquette)
     * @property {'cups'|'vane'|'bucket'} [spin] pièce animée (moulinet, girouette, double auget)
     * @property {Vec3} [pivot]         point de l'axe de rotation de l'animation
     * @property {boolean} [ground]     repère au sol (couleurs propres, non survolable)
     * @property {boolean} [fx]         effet animé (gouttes de pluie), non survolable
     * @property {Item[]} [base]        géométrie fixe d'une pièce à contenu dynamique
     * @property {function(Object):Item[]} [dyn] génère la partie dynamique (écran LCD)
     */

    /**
     * Construit toutes les pièces.
     * @returns {Part[]}
     */
    function buildModel() {
        /** @type {Part[]} pièces */
        const parts = [];
        /** @type {function(Part):void} ajout d'une pièce */
        const add = function (p) { parts.push(p); };

        // ---- Repère au sol : rose des vents + coupe de terrain --------------
        /** @type {Item[]} lignes au sol */
        let ground = lines(circleXZ([0, 0, 0], 35, 72), MAT.ground, 0.8, { closed: true })
            .concat(lines(circleXZ([0, 0, 0], 32, 72), MAT.ground, 0.6, { closed: true }));
        for (let k = 0; k < 16; k++) {
            /** @type {number} angle (0 = nord = Z-) */
            const a = k / 16 * TAU;
            /** @type {number} rayon intérieur de la graduation */
            const r0 = k % 4 === 0 ? 22 : (k % 2 === 0 ? 29 : 31);
            ground = ground.concat(lines([[r0 * Math.sin(a), 0, -r0 * Math.cos(a)], [35 * Math.sin(a), 0, -35 * Math.cos(a)]],
                MAT.ground, k % 4 === 0 ? 1.3 : 0.6));
        }
        /** @type {number[]} limites de la coupe de sol [x0, x1, z0, z1, profondeur] */
        const S = [-14, 14, -4, 26, -32];
        /** @type {Vec3[]} 8 coins de la coupe */
        const sc = [[S[0], 0, S[2]], [S[1], 0, S[2]], [S[1], 0, S[3]], [S[0], 0, S[3]],
            [S[0], S[4], S[2]], [S[1], S[4], S[2]], [S[1], S[4], S[3]], [S[0], S[4], S[3]]];
        [[0, 1], [1, 2], [2, 3], [3, 0], [4, 5], [5, 6], [6, 7], [7, 4], [0, 4], [1, 5], [2, 6], [3, 7]].forEach(function (e) {
            ground = ground.concat(lines([sc[e[0]], sc[e[1]]], MAT.soil, 1, { dash: '3 3' }));
        });
        [-9, -21].forEach(function (y) {   // horizons du sol
            ground = ground.concat(lines([[S[0], y, S[3]], [S[1], y, S[3]], [S[1], y, S[2]]], MAT.soil, 0.7, { dash: '1 4' }));
        });
        add({ id: 'sol', name: 'Sol', desc: '', items: ground, explode: [0, 0, 0], anchor: null, ground: true });

        // ---- Mât -------------------------------------------------------------
        add({
            id: 'mat', name: 'Mât Ø 38 mm', desc: 'Tube galvanisé scellé dans le sol. Le pluviomètre doit être de niveau et dégagé.',
            items: tube([0, -12, 0], [0, POLE_TOP, 0], POLE_R, 14, MAT.pole, 8),
            explode: [0, 0, 0], anchor: [0, 18, POLE_R]
        });

        // =====================================================================
        //  ISS (côté sud)
        // =====================================================================

        // ---- Support ISS (profilé en U sur la face sud du mât) --------------
        add({
            id: 'support-iss', name: 'Support de l\'ISS', desc: 'Profilé noir fixé sur la face sud du mât ; il porte la base de l\'ISS.',
            items: [].concat(
                box([-3.2, 80, POLE_R], [3.2, 95, POLE_R + 1], MAT.blackMat),
                box([2.6, 80, POLE_R + 1], [3.2, 95, 5.2], MAT.blackMat),
                box([-3.2, 80, POLE_R + 1], [-2.6, 95, 5.2], MAT.blackMat),
                box([-0.5, 80, POLE_R + 1], [0.5, 84.1, 6.4], MAT.blackMat)
            ),
            explode: [0, 0, 0], anchor: [3.2, 92, 4]
        });
        add({
            id: 'etriers-iss', name: 'Étriers en U (ISS)', desc: 'Boulons inox qui serrent le support de l\'ISS sur le mât.',
            items: transform(uBolt(83, 2.3, 3.6, MAT.steel).concat(uBolt(92, 2.3, 3.6, MAT.steel)), rotY(-Math.PI / 2), [0, 0, 0]),
            explode: [0, 0, -12], anchor: [0, 92, -2.3]
        });

        // ---- Corps de l'ISS : platine + dôme noir à ouïes -------------------
        /** @type {number} demi-angle de raccord de la platine sur son arc */
        const tB = Math.acos(4 / 9.4);
        /** @type {number[][]} contour de la platine (arc côté sud + languette vers le mât) */
        const basePoly = [];
        for (let k = 0; k <= 24; k++) {
            /** @type {number} angle courant de l'arc */
            const t = -tB + k / 24 * (Math.PI + 2 * tB);
            basePoly.push([9.4 * Math.cos(t), ZC + 9.4 * Math.sin(t)]);
        }
        basePoly.push([-4, POLE_R + 1], [4, POLE_R + 1]);
        /** @type {Item[]} ouïes du dôme */
        let ribs = [];
        for (let k = 0; k < 22; k++) {
            /** @type {number} angle de l'ouïe */
            const a = (k + 0.5) / 22 * TAU;
            ribs = ribs.concat(lines([[8.82 * Math.cos(a), 91.2, ZC + 8.82 * Math.sin(a)], [7.7 * Math.cos(a), 95.0, ZC + 7.7 * Math.sin(a)]],
                MAT.rib, 1.6, { bias: 0.15 }));
        }
        add({
            id: 'corps', name: 'Corps de l\'ISS', desc: 'Base noire qui reçoit le cône, abrite les augets et porte l\'abri et le boîtier SIM.',
            items: [].concat(
                extrude(basePoly, 84.1, 87.2, MAT.black, 'xz', true),
                transform(revolve([[9.0, 87.2], [8.9, 90.0], [8.4, 92.8], [7.5, 95.3], [6.3, 96.8], [5.0, 97.4]], 24, MAT.black), null, [0, 0, ZC]),
                ribs
            ),
            explode: [0, 0, 0], anchor: [8.9, 89, ZC]
        });

        // ---- Double auget basculeur (dans le corps) ------------------------
        /**
         * Double auget : cylindre HORIZONTAL (axe selon X, sens du basculement) dont le
         * dessus est tronqué, de chaque côté, par un plan qui descend à 20° du centre vers
         * l'extrémité : les deux ouvertures forment un toit en « Λ ». Une cloison au centre
         * sépare les deux augets, les extrémités sont fermées.
         * L'axe de basculement est en bas, au centre (origine), parallèle à Z ;
         * le basculement est une rotation autour de Z (animation 'bucket').
         * @returns {Item[]}
         */
        function tippingBucket() {
            /** @type {number} rayon du cylindre / demi-longueur (cm) */
            const R = 1.6, L = 4.4;
            /** @type {number} hauteur de l'axe du cylindre au-dessus de l'axe de basculement */
            const YA = R + 0.35;
            /** @type {number} hauteur (relative à l'axe du cylindre) où les plans de coupe se rejoignent au centre */
            const H0 = 0.4 * R;
            /** @type {number} pente de la troncature : tan(20°) */
            const K = Math.tan(20 * Math.PI / 180);
            /** @type {number} demi-largeur du haut de la cloison (là où le plan de coupe croise le cylindre en x = 0) */
            const ZC0 = Math.sqrt(R * R - H0 * H0);
            /** @type {number} pas angulaire autour de l'axe du cylindre / bandes en longueur (tri plus juste) */
            const N = 24, M = 3;
            /** @type {number[][]} pour chaque angle : [y relatif à l'axe, z, demi-longueur conservée, angle] */
            const gen = [];
            for (let k = 0; k < N; k++) {
                /** @type {number} angle (0 = génératrice du haut), décalé d'un demi-pas pour éviter une face nulle */
                const t = (k + 0.5) / N * TAU;
                /** @type {number} position de la génératrice */
                const y = R * Math.cos(t), z = R * Math.sin(t);
                // La génératrice est coupée là où elle rencontre le plan incliné y = H0 − K·|x|
                // (longueur 0 : génératrice entièrement enlevée par l'ouverture)
                gen.push([y, z, Math.max(0, Math.min(L, (H0 - y) / K)), t]);
            }
            /** @type {Item[]} facettes et arêtes */
            let items = [];
            /** @type {number[][]} génératrices conservées, encadrées par les 2 points où la coupe croise le cylindre en x = 0 */
            const kept = [[H0, ZC0, 0]].concat(gen.filter(function (g) { return g[2] > 1e-9; }), [[H0, -ZC0, 0]]);
            [-1, 1].forEach(function (sd) {
                // Paroi courbe : M bandes, chacune parcourant les génératrices conservées (voisine en po)
                for (let b = 0; b < M; b++) {
                    for (let k = 0; k < kept.length - 1; k++) {
                        /** @type {number[]} génératrices courante / suivante */
                        const g1 = kept[k], g2 = kept[k + 1];
                        /** @type {function(number[],number):Vec3} point de la génératrice g à la fraction u de sa longueur */
                        const P = function (g, u) { return [sd * g[2] * u, YA + g[0], g[1]]; };
                        /** @type {Object} options : lissage avec la facette précédente de la bande
                         *  (pas de normale imposée : l'intérieur doit rester visible par l'ouverture) */
                        const o = { soft: true };
                        if (k > 0) o.po = -1;
                        items.push(face([P(g1, b / M), P(g2, b / M), P(g2, (b + 1) / M), P(g1, (b + 1) / M)], MAT.bucket, o));
                    }
                }
                /** @type {Vec3[]} bord de l'ouverture tronquée, refermé par le haut de la cloison */
                const rim = [[0, YA + H0, ZC0]]
                    .concat(gen.filter(function (g) { return g[2] > 1e-9; }).map(function (g) { return [sd * g[2], YA + g[0], g[1]]; }))
                    .concat([[0, YA + H0, -ZC0]]);
                /** @type {Vec3[]} fond d'extrémité : génératrices restées entières (côté bas) */
                const cap = gen.filter(function (g) { return g[2] >= L - 1e-9; }).map(function (g) { return [sd * L, YA + g[0], g[1]]; });
                items = items.concat([face(cap, MAT.bucket)], lines(rim, MAT.bucket, 0.9, { closed: true, edge: true }));
            });
            /** @type {Vec3[]} cloison centrale : disque coupé à la hauteur H0 */
            const wall = [[0, YA + H0, ZC0]]
                .concat(gen.filter(function (g) { return g[0] < H0; }).map(function (g) { return [0, YA + g[0], g[1]]; }))
                .concat([[0, YA + H0, -ZC0]]);
            return items.concat(
                [face(wall, MAT.bucket)],                                                     // cloison centrale
                box([-0.5, -0.4, -0.8], [0.5, YA - R + 0.1, 0.8], MAT.bucket),              // moyeu sous le cylindre
                tube([0, 0, -2.9], [0, 0, 2.9], 0.22, 8, MAT.steel),                         // axe de basculement
                box([-0.4, 0.2, 0.9], [0.4, YA - R + 0.1, 1.6], MAT.blackMat)                // aimant
            );
        }
        /** @type {number[][]} profil du chevalet en A qui porte l'axe */
        const aFrame = [[-2.2, 87.2], [2.2, 87.2], [0.45, BUCKET_PIVOT[1] + 0.4], [-0.45, BUCKET_PIVOT[1] + 0.4]];
        add({
            id: 'support-augets', name: 'Support des augets', desc: 'Chevalet en A qui porte l\'axe du double auget, avec le contact reed actionné par l\'aimant.',
            items: [].concat(
                extrude(aFrame, ZC - 3.5, ZC - 3.1, MAT.blackMat, 'xy'),
                extrude(aFrame, ZC + 3.1, ZC + 3.5, MAT.blackMat, 'xy'),
                box([-0.6, 87.2, ZC + 1.6], [0.6, 88.1, ZC + 2.6], MAT.blackMat)
            ),
            explode: [0, 8, 0], anchor: [2.2, 87.6, ZC + 3.5]
        });
        add({
            id: 'augets', name: 'Double auget basculeur', desc: 'Bascule à chaque 0,2 mm de pluie ; l\'aimant passe devant le contact reed qui compte les basculements.',
            items: transform(tippingBucket(), null, BUCKET_PIVOT),
            explode: [0, 16, 0], anchor: [4.4, BUCKET_PIVOT[1] + 2.5, ZC],
            spin: 'bucket', pivot: BUCKET_PIVOT
        });

        // ---- Cône collecteur en bol (noir) ---------------------------------
        add({
            id: 'cone', name: 'Cône collecteur', desc: 'Surface de collecte 214 cm² (Ø 16,5 cm) ; l\'entonnoir guide l\'eau vers les augets.',
            items: transform(revolve([
                [5.2, -12.6], [5.9, -11], [6.9, -9], [7.7, -6.2], [8.15, -3.2], [8.3, -1.0], // paroi extérieure (en montant)
                [8.6, -0.9], [8.6, 0], [8.05, 0],                                          // lèvre du bord
                [7.9, -2.2], [4.5, -5.6], [1.0, -8.8], [0.6, -9.6]                         // paroi intérieure + entonnoir
            ], 24, MAT.black), null, [0, RIM, ZC]),
            explode: [0, 30, 0], anchor: [8.3, RIM - 4, ZC]
        });

        // ---- Pics anti-oiseaux ------------------------------------------------
        /** @type {Item[]} 12 tiges inox */
        let spikes = [];
        for (let k = 0; k < 12; k++) {
            /** @type {number} angle de la tige */
            const a = (k + 0.5) / 12 * TAU;
            /** @type {number} hauteur (alternée comme sur le vrai kit) */
            const h = k % 2 ? 7.6 : 6.4;
            spikes = spikes.concat(lines([[7.6 * Math.cos(a), RIM - 1.5, ZC + 7.6 * Math.sin(a)],
                [8.1 * Math.cos(a), RIM + h, ZC + 8.1 * Math.sin(a)]], MAT.steel, 1.1));
        }
        add({
            id: 'pics', name: 'Pics anti-oiseaux', desc: 'Empêchent les oiseaux de se poser sur le bord du cône.',
            items: spikes, explode: [0, 44, 0], anchor: [0, RIM + 7, ZC + 8]
        });

        // ---- Gouttes de pluie (géométrie régénérée à chaque image par la visionneuse) --
        add({ id: 'pluie', name: 'Pluie', desc: '', items: [], explode: [0, 30, 0], anchor: null, fx: true });

        // ---- Abri anti-rayonnement : 7 coupelles blanches ------------------
        /** @type {Item[]} tiges filetées traversant l'abri */
        let rods = [];
        [0.3, 0.3 + TAU / 3, 0.3 + 2 * TAU / 3].forEach(function (a) {
            rods = rods.concat(tube([5.4 * Math.cos(a), 74, ZC + 5.4 * Math.sin(a)], [5.4 * Math.cos(a), 84.1, ZC + 5.4 * Math.sin(a)], 0.3, 6, MAT.steel));
        });
        for (let i = 0; i < 7; i++) {
            /** @type {number} rayon intérieur (0 pour la coupelle de fond, fermée) */
            const ri = i === 6 ? 0 : 3.2;
            /** @type {Item[]} coupelle à lèvre retombante */
            const plate = transform(revolve([[ri, -0.15], [7.45, -1.05], [7.75, -1.05], [7.75, -0.55], [7.1, 0], [ri, 0]],
                20, MAT.shield, { edges: [2, 4] }), null, [0, 83.9 - 1.55 * i, ZC]);
            add({
                id: 'abri-' + i,
                name: i === 0 ? 'Abri anti-rayonnement' : 'Coupelle d\'abri n°' + (i + 1),
                desc: 'Coupelles ventilées qui protègent la carte SHT31 (T/HR) du soleil et de la pluie.',
                items: i === 0 ? plate.concat(rods) : plate,
                explode: [0, -3 - 2.8 * i, 0], anchor: i === 0 ? [7.75, 82.8, ZC] : null
            });
        }

        // ---- Capteur T/HR SHT31 sur sa petite carte, dans l'abri -------------
        add({
            id: 'sht31', name: 'Capteur SHT31 (T + HR)',
            desc: 'Un seul composant mesure la température et l\'humidité relative (I²C). Il est soudé sur une petite carte, suspendue au cœur de l\'abri ventilé, à l\'ombre du pluviomètre.',
            items: [].concat(
                // Carte 2,0 × 2,6 cm, face composants vers le sud, dos sur z = ZC
                transform(sensorBoard('sht31-face', 2.0, 2.6, 0.3, 4, MAT.pcbBlue, MAT.sensor), null, [0, 79.3, ZC]),
                box([-0.4, 80.6, ZC - 0.35], [0.4, 83.7, ZC], MAT.blackMat),                // pince de maintien, pose sur le bord haut de la carte
                lines([[0, 80.4, ZC + 0.25], [0, 83.8, ZC + 0.6], [0.5, 83.8, ZC + 7.5]], MAT.cable, 1.2)   // nappe vers le boîtier SIM
            ),
            explode: [-20, -6, 0], anchor: [1.0, 79.3, ZC]
        });

        /**
         * Boîtier type SIM : blanc, en coin (plus épais en bas qu'en haut) pour que la face
         * avant, tournée vers le sud (Z+), soit légèrement inclinée vers le ciel.
         * Panneau solaire en haut de la face avant, nervures en bas.
         * @param {number} cx centre X @param {number} y0 bas @param {number} zb plan (vertical) de la face arrière
         * @returns {Item[]}
         */
        function simBox(cx, y0, zb) {
            /** @type {number} hauteur du boîtier */
            const H = 16.5;
            /** @type {number} épaisseur en bas / en haut : la différence incline la face avant d'environ 9° */
            const DB = 6, DT = 3.5;
            /** @type {function(number):number} Z de la face avant à la hauteur y */
            const zf = function (y) { return zb + DB - (DB - DT) * (y - y0) / H; };
            /** @type {Vec3} normale de la face avant (sud, un peu vers le haut) */
            const nF = v3norm([0, DB - DT, H]);
            /** @type {function(number,number,number):Vec3} point (x, y) posé sur la face avant, décollé de e */
            const onF = function (x, y, e) { return v3add([x, y, zf(y)], v3scale(nF, e)); };
            /** @type {function(number,number,number,number,number):Vec3[]} rectangle posé sur la face avant */
            const rect = function (x0, x1, ya, yb, e) { return [onF(x0, ya, e), onF(x1, ya, e), onF(x1, yb, e), onF(x0, yb, e)]; };
            /** @type {Item[]} décors de la face avant */
            let deco = [
                face(rect(cx - 3.9, cx + 3.9, y0 + 9.3, y0 + 15.7, 0.08), MAT.solarFrame, { nrm: nF, bias: 0.15 }),
                face(rect(cx - 3.3, cx + 3.3, y0 + 9.9, y0 + 15.1, 0.16), MAT.solarCell, { nrm: nF, bias: 0.25 }),
                face(rect(cx - 1.8, cx + 1.8, y0 + 8.2, y0 + 8.7, 0.06), MAT.rib, { nrm: nF, bias: 0.1 })
            ].concat(
                lines([onF(cx - 1.1, y0 + 9.9, 0.2), onF(cx - 1.1, y0 + 15.1, 0.2)], MAT.solarGrid, 0.8, { bias: 0.3 }),
                lines([onF(cx + 1.1, y0 + 9.9, 0.2), onF(cx + 1.1, y0 + 15.1, 0.2)], MAT.solarGrid, 0.8, { bias: 0.3 }),
                lines([onF(cx - 3.3, y0 + 12.5, 0.2), onF(cx + 3.3, y0 + 12.5, 0.2)], MAT.solarGrid, 0.8, { bias: 0.3 })
            );
            for (let k = 0; k < 8; k++) {
                /** @type {number} abscisse de la nervure */
                const x = cx - 4 + k * 8 / 7;
                deco = deco.concat(lines([onF(x, y0 + 1.2, 0.04), onF(x, y0 + 7.4, 0.04)], MAT.simRib, 1.6, { bias: 0.1 }));
            }
            return loft(roundedRect(cx, zb + DB / 2, 11, DB, 1.0, 3), roundedRect(cx, zb + DT / 2, 11, DT, 1.0, 3),
                y0, y0 + H, MAT.simWhite).concat(deco);
        }

        // ---- Boîtier SIM de l'ISS (plein sud du pluviomètre) ---------------
        /** @type {number} plan arrière du boîtier SIM, collé au bord sud de la platine */
        const SIM_Z = ZC + 9.6;
        add({
            id: 'sim', name: 'Boîtier SIM + panneau solaire', desc: 'Électronique de l\'ISS : radio 868 MHz, supercondensateur ; panneau solaire plein sud, incliné vers le ciel.',
            items: simBox(0, 80, SIM_Z).concat(box([-2.5, 84.4, ZC + 7], [2.5, 86.9, SIM_Z], MAT.blackMat)),
            explode: [0, 0, 18], anchor: [5.5, 92, SIM_Z + 3]
        });
        add({
            id: 'pcb', name: 'Carte SIM', desc: 'Microcontrôleur, émetteur radio et entrées de tous les capteurs de l\'ISS.',
            items: [].concat(
                box([-4.5, 81.5, SIM_Z + 0.8], [4.5, 94.5, SIM_Z + 1.1], MAT.pcb),
                tube([-3.6, 83.6, SIM_Z + 2.0], [-0.2, 83.6, SIM_Z + 2.0], 0.8, 12, MAT.steel),
                box([1.2, 89, SIM_Z + 1.1], [3.2, 91, SIM_Z + 1.5], MAT.black)
            ),
            explode: [0, 0, 9], anchor: [4.5, 90, SIM_Z + 1.1]
        });
        add({
            id: 'antenne-iss', name: 'Antenne ISS', desc: 'Antenne de l\'émetteur radio vers la console (jusqu\'à 300 m en champ libre).',
            items: [].concat(
                tube([-3.6, 96.5, SIM_Z + 1.2], [-3.6, 98.6, SIM_Z + 1.2], 0.55, 10, MAT.black),
                tube([-3.6, 98.6, SIM_Z + 1.2], [-3.6, 107, SIM_Z + 1.2], 0.3, 8, MAT.black)
            ),
            explode: [0, 12, 18], anchor: [-3.6, 107, SIM_Z + 1.2]
        });

        // ---- Étagère + pyranomètre 6450 + capteur UV 6490 (nord du pluviomètre) --
        add({
            id: 'etagere', name: 'Étagère capteurs', desc: 'Place les capteurs solaire et UV au nord du pluviomètre, à hauteur du bord du cône : le cône, au sud, ne leur fait jamais d\'ombre.',
            items: [].concat(
                box([-2.5, 95, 2.6], [2.5, 103.2, 3.3], MAT.blackMat),          // montant sur le support de l'ISS
                box([-8.6, 103.2, 2.6], [8.6, 104.0, 7.4], MAT.blackMat),       // plateau
                lines([[-5.6, 103.2, 4.2], [-2.0, 102.4, 3.7], [-2.0, 95.5, 3.7], [-3.5, 87.6, 7.5], [-2.5, 83.8, 14], [-1.0, 83.8, SIM_Z - 1]], MAT.cable, 1.2),
                lines([[5.6, 103.2, 4.2], [2.0, 102.4, 3.7], [2.0, 95.5, 3.7], [3.5, 87.6, 7.5], [2.5, 83.8, 14], [1.0, 83.8, SIM_Z - 1]], MAT.cable, 1.2)
            ),
            explode: [0, 6, -12], anchor: [8.6, 104, 2.6]
        });
        /** @type {number[][]} profil du boîtier noir, légèrement conique, des capteurs solaire / UV */
        const sensorProfile = [[0, 0], [2.5, 0], [2.5, 0.5], [2.3, 0.7], [1.6, 4.6], [1.95, 4.8], [1.95, 5.5], [1.3, 5.5], [1.3, 5.1], [0, 5.1]];
        add({
            id: 'pyranometre', name: 'Pyranomètre 6450', desc: 'Rayonnement solaire global (W/m²) : photodiode sous un diffuseur blanc cosinus.',
            items: transform(revolve(sensorProfile, 14, MAT.black).concat(
                revolve([[0, 5.1], [1.2, 5.1], [1.2, 5.85], [0, 5.85]], 12, MAT.diffuser)), null, [-5.6, 104, 5.0]),
            explode: [-6, 14, -12], anchor: [-5.6, 109.8, 5.0]
        });
        /** @type {number[][]} profil du dôme diffuseur UV */
        const uvDome = [[0, 5.1], [1.2, 5.1]];
        for (let k = 1; k <= 4; k++) uvDome.push([1.2 * Math.cos(k / 4 * Math.PI / 2), 5.1 + 1.2 * Math.sin(k / 4 * Math.PI / 2)]);
        uvDome[uvDome.length - 1][0] = 0;
        add({
            id: 'uv', name: 'Capteur UV 6490', desc: 'Indice UV et dose érythémale : photodiode UV sous un dôme diffuseur.',
            items: transform(revolve(sensorProfile, 14, MAT.black).concat(revolve(uvDome, 12, MAT.diffuser)), null, [5.6, 104, 5.0]),
            explode: [6, 14, -12], anchor: [5.6, 110.4, 5.0]
        });

        // =====================================================================
        //  ANÉMOMÈTRE 6410 (côté nord)
        // =====================================================================

        add({
            id: 'support-anemo', name: 'Support d\'anémomètre', desc: 'Profilé noir sur la face nord du mât, d\'où part le bras col de cygne.',
            items: [].concat(
                box([-2.4, 96.5, -POLE_R - 1], [2.4, 109, -POLE_R], MAT.blackMat),
                box([1.9, 96.5, -5.2], [2.4, 109, -POLE_R - 1], MAT.blackMat),
                box([-2.4, 96.5, -5.2], [-1.9, 109, -POLE_R - 1], MAT.blackMat),
                box([-1.2, 105, -5.2], [1.2, 109, -POLE_R - 1], MAT.blackMat),
                tube([-2.4, 101, -3.6], [-5.6, 101, -3.6], 0.3, 8, MAT.steel)
            ),
            explode: [0, 0, -5], anchor: [-2.4, 104, -5.2]
        });
        add({
            id: 'etriers-anemo', name: 'Étriers en U (anémomètre)', desc: 'Boulons inox du support d\'anémomètre.',
            items: transform(uBolt(99.5, 2.3, 3.6, MAT.steel).concat(uBolt(106, 2.3, 3.6, MAT.steel)), rotY(Math.PI / 2), [0, 0, 0]),
            explode: [0, 0, 10], anchor: [0, 106, 2.3]
        });
        add({
            id: 'bras', name: 'Bras col de cygne', desc: 'Éloigne les capteurs de vent du mât et des turbulences qu\'il crée.',
            items: sweep(bezier([0, 107.5, -4.0], [0, 114, -9], [0, 128.4, -22], [0, 128.4, ZA + 2.7], 16), 0.65, 10, MAT.black),
            explode: [0, 4, -12], anchor: [0, 121, -14]
        });
        add({
            id: 'tete', name: 'Corps de l\'anémomètre', desc: 'Contact reed (vitesse) en bas, potentiomètre 360° (direction) en haut.',
            items: transform([].concat(
                tube([0, 123.4, 0], [0, 127.2, 0], 0.85, 14, MAT.black),
                tube([0, 127.2, 0], [0, 129.8, 0], 1.35, 16, MAT.black),
                tube([0, 128.4, 0.8], [0, 128.4, 2.7], 0.95, 12, MAT.black),
                tube([0, 129.8, 0], [0, 132.0, 0], 0.65, 12, MAT.black)
            ), null, [0, 0, ZA]),
            explode: [0, 0, -24], anchor: [-1.35, 128.4, ZA]
        });

        // ---- Girouette (nez vers X- en local, pointe laiton) ---------------
        add({
            id: 'girouette', name: 'Girouette', desc: 'S\'oriente face au vent : la pointe laiton indique d\'où il vient.',
            items: transform([].concat(
                tube([0, 132.0, 0], [0, 133.7, 0], 1.0, 14, MAT.black),
                tube([0.8, 133.0, 0], [13.0, 133.0, 0], 0.3, 8, MAT.black),
                // Dérive : bord d'attaque concave qui monte vers l'arrière, pointe haute
                // à l'arrière, bord de fuite presque vertical qui descend sous le bras
                extrude([[3.0, 132.85], [11.2, 132.6], [14.2, 132.1], [14.7, 140.0], [13.7, 140.3],
                    [10.6, 137.1], [7.4, 134.9], [4.8, 133.7], [3.0, 133.2]], -0.13, 0.13, MAT.black, 'xy'),
                tube([-0.8, 133.0, 0], [-4.6, 133.0, 0], 0.22, 8, MAT.black),
                tube([-4.6, 133.0, 0], [-6.0, 133.0, 0], 0.5, 10, MAT.black),   // contrepoids
                transform(revolve([[0, 0], [0.5, 0], [0, 1.4]], 10, MAT.brass), basisY([-1, 0, 0]), [-6.0, 133.0, 0])
            ), null, [0, 0, ZA]),
            explode: [0, 10, -24], anchor: [14.7, 140, ZA],
            spin: 'vane', pivot: [0, 0, ZA]
        });

        // ---- Moulinet à 3 coupelles (sous le corps) -------------------------
        /** @type {Item[]} demi-sphère creuse ouverte vers +Y */
        const cupShell = revolve([0, 1, 2, 3].map(function (k) {
            const phi = k / 3 * Math.PI / 2;
            return [k === 0 ? 0 : 1.75 * Math.sin(phi), -1.75 * Math.cos(phi)];
        }), 10, MAT.black, { twoSided: true });
        /** @type {Item[]} géométrie du moulinet (axe local en x = 0, z = 0) */
        let cups = [].concat(
            tube([0, 121.7, 0], [0, 123.4, 0], 0.9, 12, MAT.black),
            revolve([[0, 121.0], [0.9, 121.7], [0, 121.7]], 12, MAT.black)
        );
        for (let i = 0; i < 3; i++) {
            /** @type {number} angle du bras */
            const b = i * TAU / 3;
            /** @type {Vec3} direction radiale / tangentielle (ouverture de la coupelle) */
            const d = [Math.cos(b), 0, Math.sin(b)];
            const t = [-Math.sin(b), 0, Math.cos(b)];
            cups = cups.concat(
                tube(v3add([0, 122.5, 0], v3scale(d, 0.8)), v3add([0, 122.5, 0], v3scale(d, 3.0)), 0.22, 6, MAT.black),
                transform(cupShell, basisY(t), v3add([0, 122.5, 0], v3scale(d, 4.55)))
            );
        }
        add({
            id: 'coupelles', name: 'Coupelles (vitesse du vent)', desc: 'Le moulinet tourne proportionnellement à la vitesse du vent.',
            items: transform(cups, null, [0, 0, ZA]), explode: [0, -9, -24], anchor: [0, 121.0, ZA],
            spin: 'cups', pivot: [0, 0, ZA]
        });

        // =====================================================================
        //  STATION SOL 6345 + SONDES ENTERRÉES
        // =====================================================================

        add({
            id: 'station-sol', name: 'Station sol 6345', desc: 'Émetteur dédié aux sondes de sol, fixé sur le mât, panneau plein sud.',
            items: [].concat(
                simBox(0, 30, 2.6),
                box([-2, 36, POLE_R], [2, 42, 2.6], MAT.blackMat),
                tube([-4.3, 46.5, 3.8], [-4.3, 48, 3.8], 0.5, 8, MAT.black),
                tube([-4.3, 48, 3.8], [-4.3, 54, 3.8], 0.28, 8, MAT.black)
            ),
            explode: [0, 0, 12], anchor: [5.5, 40, 8.6]
        });
        add({
            id: 'cables-sol', name: 'Câble des capteurs de sol', desc: 'Câble enterré reliant la capsule des capteurs de sol à la station sol.',
            items: lines([[1.5, 30, 4.5], [1.7, 1, 3.2], [2, 0, 5], [7, -13, 13], [7, -16.2, 14]], MAT.cable, 1.3),
            explode: [0, 0, 0], anchor: null
        });
        add({
            id: 'capsule-sol', name: 'Capsule des capteurs de sol',
            desc: 'Emballage protecteur étanche enterré à la profondeur des racines : il contient la carte des capteurs de température et d\'humidité du sol.',
            items: [].concat(
                tube([7, -27, 14], [7, -17, 14], 1.6, 16, MAT.soilCase, 2),             // enveloppe
                tube([7, -17, 14], [7, -16.2, 14], 0.5, 10, MAT.blackMat)                // presse-étoupe du câble
            ),
            explode: [10, 0, 10], anchor: [8.6, -22, 14]
        });
        add({
            id: 'carte-sol', name: 'Carte des capteurs de sol (T + humidité)',
            desc: 'Petite carte qui porte la puce de température et les électrodes capacitives d\'humidité du sol, glissée dans la capsule.',
            items: transform(sensorBoard('sol-face', 2.2, 8.5, 0.4, 3, MAT.pcb, MAT.chip, [
                [[-0.6, -1.5], [-0.6, -3.95], [0.6, -3.95], [0.6, -1.5]],  // électrode capacitive en U (bas de la carte)
                [[0, -1.5], [0, -3.45]]                                    // électrode centrale (la puce de température est au-dessus)
            ]), null, [7, -22.25, 13.92]),
            explode: [24, 6, 10], anchor: [8.1, -19, 14]
        });

        // =====================================================================
        //  CONSOLE 6312 (posée sur sa béquille)
        // =====================================================================

        /** @type {Mat3} orientation de la console : face vers le sud-ouest, inclinée de 15° */
        const CM = m3mul(rotY(-0.45), rotX(-0.26));
        /** @type {Vec3} position de la console (milieu du bord inférieur), posée au sol */
        const CT = [55, 0.55, 8];
        /** @type {function(Item[]):Item[]} passe du repère console au repère du modèle */
        const place = function (items) { return transform(items, CM, CT); };
        /** @type {function(Vec3):Vec3} même chose pour un point */
        const placeP = function (p) { return v3add(m3vec(CM, p), CT); };
        /** @type {number} plan de la face avant de la console */
        const FZ = 2.05;

        /** @type {Item[]} touches : 2 colonnes de 6 + croix de navigation */
        let keys = [];
        for (let i = 0; i < 6; i++) {
            [7.4, 10.9].forEach(function (x) {
                keys = keys.concat(box([x - 1.3, 13.6 - 1.45 * i - 0.42, FZ], [x + 1.3, 13.6 - 1.45 * i + 0.42, FZ + 0.4], MAT.button, { bias: 0.2 }));
            });
        }
        [[9.15, 4.6], [9.15, 2.2], [7.75, 3.4], [10.55, 3.4]].forEach(function (c) {
            keys = keys.concat(box([c[0] - 0.5, c[1] - 0.35, FZ], [c[0] + 0.5, c[1] + 0.35, FZ + 0.35], MAT.button, { bias: 0.2 }));
        });
        /**
         * Colle des décors (écran, touches, logos, encre LCD) sur la face avant de la console.
         * @param {Item[]} items décors @returns {Item[]} les mêmes items, marqués « on »
         */
        const onFront = function (items) { items.forEach(function (it) { it.on = 'console-face'; }); return items; };
        /** @type {Item[]} coque de la console ; la facette 1 (couvercle en z = FZ) est la face avant */
        const consoleBody = extrude(roundedRect(0, 8.25, 27, 16.5, 1.4, 3), -FZ, FZ, MAT.consoleBody, 'xy', true);
        consoleBody[1].host = 'console-face';
        /** @type {Item[]} séparateurs fixes de l'écran */
        const lcdStatic = [[[-6.4, 6.8], [4.4, 6.8]], [[-6.4, 11.3], [4.4, 11.3]], [[-6.6, 3.3], [-6.6, 13.7]]].reduce(function (acc, s) {
            return acc.concat(lines([[s[0][0], s[0][1], FZ + 0.22], [s[1][0], s[1][1], FZ + 0.22]], MAT.lcdInk, 0.8, { bias: 0.6 }));
        }, []);
        // Béquille arrière (calculée dans le repère du modèle pour toucher le sol)
        /** @type {Vec3} haut de la béquille (gauche / droite) */
        const kA = placeP([-5, 9.5, -FZ]), kB = placeP([5, 9.5, -FZ]);
        /** @type {Vec3} direction horizontale vers l'arrière de la console */
        const back = v3norm([m3vec(CM, [0, 0, -1])[0], 0, m3vec(CM, [0, 0, -1])[2]]);

        add({
            id: 'console', name: 'Console 6312', desc: 'Console / récepteur Vantage Pro2 : affiche et archive les mesures de l\'ISS ; mesure elle-même la pression et la T/HR intérieures (BME280). Sa batterie de secours prend le relais en cas de coupure de courant pour continuer la collecte.',
            base: [].concat(
                place([].concat(
                    consoleBody,
                    onFront([].concat(
                        box([-12.9, 2.5, FZ], [5.1, 14.5, FZ + 0.1], MAT.bezel, { bias: 0.2 }),
                        box([-12.4, 3.0, FZ + 0.1], [4.6, 14.0, FZ + 0.16], MAT.lcd, { bias: 0.35 }),
                        box([-12.6, 14.9, FZ], [-8.8, 15.7, FZ + 0.07], MAT.logo, { bias: 0.2 }),
                        box([0.5, 1.1, FZ], [4.6, 1.7, FZ + 0.06], MAT.logo, { bias: 0.2 }),
                        keys, lcdStatic
                    ))
                )),
                [face([kA, kB, [kB[0] + back[0] * 6.5, 0, kB[2] + back[2] * 6.5], [kA[0] + back[0] * 6.5, 0, kA[2] + back[2] * 6.5]], MAT.consoleBody)]
            ),
            dyn: function (data) {
                /** @type {Item[]} contenu dynamique de l'écran */
                let ink = lines(Array.from({ length: 20 }, function (_, k) {
                    const a = k / 20 * TAU;
                    return [-9.3 + 2.4 * Math.cos(a), 10.0 + 2.4 * Math.sin(a), FZ + 0.22];
                }), MAT.lcdInk, 0.8, { closed: true, bias: 0.6 });
                for (let k = 0; k < 8; k++) {
                    const a = k / 8 * TAU;
                    ink = ink.concat(lines([[-9.3 + 2.0 * Math.sin(a), 10 + 2.0 * Math.cos(a), FZ + 0.22],
                        [-9.3 + 2.4 * Math.sin(a), 10 + 2.4 * Math.cos(a), FZ + 0.22]], MAT.lcdInk, 0.8, { bias: 0.6 }));
                }
                // Flèche de direction (nord en haut de l'écran, comme sur la vraie console)
                /** @type {number} direction en radians */
                const th = (data.windDir || 0) * Math.PI / 180;
                /** @type {number[]} extrémité de la flèche */
                const tip = [-9.3 + 1.9 * Math.sin(th), 10 + 1.9 * Math.cos(th)];
                ink = ink.concat(lines([[-9.3, 10, FZ + 0.22], [tip[0], tip[1], FZ + 0.22]], MAT.lcdInk, 1.4, { bias: 0.6 }));
                ink = ink.concat(lines([[tip[0], tip[1], FZ + 0.22], [tip[0] - 0.6 * Math.sin(th - 0.5), tip[1] - 0.6 * Math.cos(th - 0.5), FZ + 0.22]], MAT.lcdInk, 1.4, { bias: 0.6 }));
                ink = ink.concat(lines([[tip[0], tip[1], FZ + 0.22], [tip[0] - 0.6 * Math.sin(th + 0.5), tip[1] - 0.6 * Math.cos(th + 0.5), FZ + 0.22]], MAT.lcdInk, 1.4, { bias: 0.6 }));
                /** @type {Date} heure affichée */
                const now = new Date();
                /** @type {Array} textes : [chaîne, x, y, hauteur] */
                const texts = [
                    [String(Math.round((data.windSpeed || 0) * 3.6)).padStart(3, ' '), -11.4, 4.4, 1.5],
                    [(data.temperature || 0).toFixed(1).padStart(5, ' '), -6.9, 7.7, 2.6],
                    [String(Math.round(data.humidity || 0)).padStart(3, ' '), -0.2, 7.7, 2.2],
                    [String(now.getHours()).padStart(2, '0') + ':' + String(now.getMinutes()).padStart(2, '0'), -5.6, 12.0, 1.3],
                    [String(Math.round(data.pressure || 0)).padStart(4, ' '), 0.4, 12.0, 1.3],
                    [(data.rain || 0).toFixed(1).padStart(5, ' '), -6.0, 4.2, 1.5]
                ];
                texts.forEach(function (tx) {
                    sevenSeg(tx[0], tx[1], tx[2], tx[3]).forEach(function (s) {
                        ink = ink.concat(lines([[s[0][0], s[0][1], FZ + 0.22], [s[1][0], s[1][1], FZ + 0.22]], MAT.lcdInk, 1.3, { bias: 0.6 }));
                    });
                });
                return place(onFront(ink));
            },
            items: [], explode: [0, 10, 0], anchor: placeP([13.5, 12, 0])
        });
        add({
            id: 'bme280', name: 'Capteur BME280 (pression, T, HR)',
            desc: 'Carte intérieure de la console : un seul composant mesure la pression atmosphérique, la température et l\'humidité de la pièce (I²C).',
            // Carte 1,9 × 1,6 cm fixée derrière les touches, face composants tournée vers le dos de la console
            items: place(transform(sensorBoard('bme280-face', 1.9, 1.6, 0.25, 6, MAT.pcbPurple, MAT.steel), rotY(Math.PI), [8, 13.6, -1.0])),
            // Sort par l'arrière et vers le haut quand la console s'écarte
            explode: [back[0] * 14, 18, back[2] * 14], anchor: placeP([8, 14.4, -1.2])
        });
        add({
            id: 'antenne-console', name: 'Antenne de la console', desc: 'Reçoit les trames radio de l\'ISS et de la station sol.',
            items: place([].concat(
                tube([12.2, 16.2, -0.9], [12.2, 18.4, -0.9], 0.65, 10, MAT.black),
                tube([12.2, 18.4, -0.9], [12.2, 31, -0.9], 0.32, 8, MAT.black, 2)
            )),
            explode: [0, 22, 0], anchor: placeP([12.2, 31, -0.9])
        });

        return parts;
    }

    // =================================================================
    //  5. VISIONNEUSE SVG
    // =================================================================

    /**
     * @typedef {Object} StationData
     * Valeurs affichées sur la console.
     * @property {number} [temperature] température extérieure °C
     * @property {number} [humidity]    humidité relative %
     * @property {number} [pressure]    pression hPa
     * @property {number} [rain]        pluie du jour mm
     * @property {number} [windSpeed]   vitesse du vent m/s
     * @property {number} [windDir]     direction d'où vient le vent, degrés
     */

    /**
     * @typedef {Object} DavisISS3DOptions
     * @property {'hidden'|'wire'} [mode='hidden'] rendu filaire : faces cachées ou transparent
     * @property {number}  [explode=0]       éclaté initial (0 monté, 1 éclaté)
     * @property {boolean} [autoRotate=true] rotation automatique
     * @property {boolean} [labels=false]    étiquettes
     * @property {string}  [lineColor]       couleur des traits
     * @property {string}  [highlightColor]  couleur de survol
     * @property {string}  [bgColor]         couleur de fond (faces cachées, halo du texte)
     * @property {string}  [textColor]       couleur des étiquettes
     * @property {number}  [windSpeed=0]     vent m/s
     * @property {number}  [windDir=0]       direction du vent, degrés
     * @property {number}  [rainRate=0]      intensité de pluie mm/h (gouttes + basculement des augets)
     * @property {StationData} [data]        valeurs initiales de la console
     * @property {function(number):void} [onRain] appelée à chaque basculement d'auget avec le cumul de pluie (mm)
     * @property {function(Part|null):void} [onHover] appelée quand la pièce survolée change
     * @property {function(Part|null):void} [onSelect] appelée quand la pièce sélectionnée (clic) change
     * @property {boolean} [focusZoom=false] zoome en douceur sur la pièce sélectionnée (dézoome sans sélection)
     * @property {number}  [baseZoom=1]      zoom de départ, rétabli par resetView() et quand la sélection est annulée
     * @property {function(string):void} [onCallout] appelée avec l'id d'une étiquette de valeur cliquée (voir setCallouts)
     * @property {{top:number, bottom:number, side:number}} [calloutInsets] marges (px) laissées libres autour des
     *           colonnes d'étiquettes de valeurs (ex. pour ne pas couvrir un affichage tête haute)
     */

    /**
     * @typedef {Object} Callout
     * Étiquette de valeur : une flèche part d'une pièce et mène à une boîte (titre, valeur, jauge).
     * Les boîtes sont rangées en deux colonnes, à gauche et à droite de la vue, du côté de leur pièce.
     * @property {string} id      identifiant renvoyé par onCallout au clic
     * @property {string} part    id de la pièce d'où part la flèche
     * @property {string} title   titre court (majuscules conseillées)
     * @property {string} value   valeur principale, déjà formatée
     * @property {string} [unit]  unité affichée après la valeur
     * @property {string} [sub]   ligne secondaire (autres valeurs)
     * @property {number} [frac]  position de la valeur sur la jauge 0..1 (absent : pas de jauge)
     * @property {number} [zero]  position du zéro 0..1 (défaut 0 ; 0,5 = grandeur signée, remplie depuis le milieu)
     * @property {string} [color] couleur d'accent (flèche, cadre, jauge)
     */

    /**
     * @typedef {Object} DrawEntry
     * Élément prêt à dessiner pour l'image courante.
     * @property {Item} it      item source
     * @property {number} pi    indice de la pièce
     * @property {Vec3[]} P     sommets en repère caméra [x, y, profondeur]
     * @property {number} z     profondeur de tri
     * @property {'f'|'l'|'e'} k nature (facette, ligne, arête/silhouette)
     */

    /**
     * Visionneuse 3D interactive de la station Davis Vantage Pro 2.
     * @class
     */
    class DavisISS3D {
        /**
         * @param {SVGSVGElement} svg élément cible (vidé puis rempli)
         * @param {DavisISS3DOptions} [opts]
         */
        constructor(svg, opts) {
            /** @type {SVGSVGElement} élément racine */
            this.svg = svg;
            /** @type {DavisISS3DOptions} options effectives */
            this.opts = Object.assign({
                mode: 'hidden', explode: 0, autoRotate: true, labels: false,
                lineColor: '#4DC0E0', highlightColor: '#ffb347', bgColor: '#1a1a1a', textColor: '#dddddd',
                windSpeed: 0, windDir: 0, rainRate: 0, onHover: null, onRain: null, onSelect: null, focusZoom: false, baseZoom: 1,
                onCallout: null, calloutInsets: { top: 56, bottom: 64, side: 10 }
            }, opts || {});
            /** @type {StationData} valeurs affichées sur la console */
            this.data = Object.assign({ temperature: 21.4, humidity: 65, pressure: 1013, rain: 0 },
                this.opts.data || {}, { windSpeed: this.opts.windSpeed, windDir: this.opts.windDir });

            /** @type {Part[]} pièces */
            this.parts = buildModel();
            this._updateDynamic();

            /** @type {number} lacet (radians) */
            this.yaw = 0.55;
            /** @type {number} tangage, positif = vu de dessus (radians) */
            this.pitch = 0.25;
            /** @type {number} zoom utilisateur (part du zoom de base) */
            this.zoom = this.opts.baseZoom;
            /** @type {number} distance caméra → centre (cm) */
            this.distance = 480;

            /** @type {number} éclaté courant / visé */
            this.explode = this.opts.explode;
            this.explodeTarget = this.opts.explode;
            /** @type {number} angle du moulinet / de la girouette (radians) */
            this.cupsAngle = 0;
            this.vaneAngle = this._vaneTarget();
            /** @type {number} côté du double auget en position basse : +1 ou -1 */
            this.bucketSide = 1;
            /** @type {number} inclinaison courante du double auget (radians) */
            this.bucketAngle = BUCKET_TILT;
            /** @type {number} pluie accumulée dans l'auget haut depuis le dernier basculement (mm) */
            this.rainAcc = 0;
            /** @type {number} indice de la pièce « pluie » (gouttes animées) */
            this.rainPart = this.parts.findIndex(function (p) { return p.id === 'pluie'; });
            /** @type {number} temps écoulé (s) */
            this.time = 0;

            /** @type {number} pièce survolée (-1 = aucune) */
            this.hover = -1;
            /** @type {number} pièce sélectionnée par un clic (-1 = aucune) : la rotation se fait autour d'elle */
            this.selected = -1;
            /** @type {boolean} glisser en cours */
            this.dragging = false;
            /** @type {boolean} redessin nécessaire */
            this.dirty = true;
            /** @type {number} identifiant requestAnimationFrame */
            this.raf = 0;
            /** @type {number} horodatage précédent (ms) */
            this.lastTs = 0;
            /** @type {number} horodatage du dernier rendu (ms) */
            this.lastRender = 0;

            /** @type {{center:Vec3, size:number}} cadrage automatique */
            const fit = this._computeFit();
            /** @type {Vec3} centre de rotation courant (glisse vers le centre visé dans _tick) */
            this.center = fit.center;
            /** @type {Vec3} centre de rotation du modèle entier (quand rien n'est sélectionné) */
            this.fitCenter = fit.center;
            /** @type {{c:Vec3, s:number}[]} boîte englobante de chaque pièce montée : centre et plus grande dimension (cm) */
            const boxes = this.parts.map(function (part) {
                /** @type {Vec3} bornes min / max */
                const mn = [Infinity, Infinity, Infinity], mx = [-Infinity, -Infinity, -Infinity];
                part.items.forEach(function (it) {
                    it.p.forEach(function (q) {
                        for (let i = 0; i < 3; i++) { if (q[i] < mn[i]) mn[i] = q[i]; if (q[i] > mx[i]) mx[i] = q[i]; }
                    });
                });
                return mn[0] === Infinity ? { c: fit.center, s: fit.size }
                    : { c: [(mn[0] + mx[0]) / 2, (mn[1] + mx[1]) / 2, (mn[2] + mx[2]) / 2], s: Math.max(mx[0] - mn[0], mx[1] - mn[1], mx[2] - mn[2]) };
            });
            /** @type {Vec3[]} centre de chaque pièce montée (pivot de rotation à la sélection) */
            this.partCenters = boxes.map(function (b) { return b.c; });
            /** @type {number[]} plus grande dimension de chaque pièce (cm), sert au zoom de focus */
            this.partSizes = boxes.map(function (b) { return b.s; });
            /** @type {number|null} zoom visé (focus sur la pièce sélectionnée) ; null = zoom laissé à l'utilisateur */
            this.zoomTarget = null;
            /** @type {number} plus grande dimension du modèle (cm) */
            this.size = fit.size;
            /** @type {number} focale (px), recalculée au redimensionnement */
            this.focal = 1000;
            /** @type {number} taille de la zone SVG (px) */
            this.vw = 800;
            this.vh = 600;

            /** @type {DrawEntry[]} liste d'affichage */
            this.drawList = [];
            /** @type {Callout[]} étiquettes de valeurs affichées */
            this.callouts = [];
            /** @type {Object<string,number>} colonne retenue par étiquette (-1 gauche, +1 droite) : évite qu'elles sautent d'un côté à l'autre pendant la rotation */
            this.calloutSide = {};

            this._buildDom();
            this._bindEvents();
            this._resize();
            /** @type {function(number):void} boucle liée à l'instance */
            this._tick = this._tick.bind(this);
            this.raf = requestAnimationFrame(this._tick);
        }

        // ------------------------------------------------------------- API

        /** Éclaté animé. @param {number} k 0 monté … 1 éclaté @returns {void} */
        setExplode(k) { this.explodeTarget = Math.max(0, Math.min(1.5, k)); }

        /** Mode de rendu. @param {'hidden'|'wire'} mode faces cachées ou filaire transparent @returns {void} */
        setMode(mode) { this.opts.mode = mode; this.dirty = true; }

        /** Rotation automatique. @param {boolean} on @returns {void} */
        setAutoRotate(on) { this.opts.autoRotate = !!on; }

        /** Étiquettes. @param {boolean} on @returns {void} */
        setLabels(on) { this.opts.labels = !!on; this.dirty = true; }

        /**
         * Étiquettes de valeurs : flèches qui partent des pièces vers des boîtes (titre, valeur, jauge).
         * Un clic sur une boîte appelle l'option onCallout(id).
         * @param {Callout[]} list étiquettes (liste vide pour tout effacer) @returns {void}
         */
        setCallouts(list) { this.callouts = list || []; this.dirty = true; }

        /**
         * Conditions de vent (anime le moulinet, la girouette et l'écran de la console).
         * @param {number} speedMs vitesse m/s @param {number} dirDeg direction d'où vient le vent (0 = N)
         * @returns {void}
         */
        setWind(speedMs, dirDeg) {
            this.opts.windSpeed = Math.max(0, speedMs || 0);
            this.opts.windDir = dirDeg || 0;
            this.setData({ windSpeed: this.opts.windSpeed, windDir: this.opts.windDir });
        }

        /**
         * Intensité de pluie : fait tomber des gouttes dans le cône et basculer le
         * double auget tous les 0,2 mm (le cumul affiché par la console augmente).
         * @param {number} mmPerHour intensité en mm/h (0 = pas de pluie)
         * @returns {void}
         */
        setRainRate(mmPerHour) {
            this.opts.rainRate = Math.max(0, mmPerHour || 0);
            this.dirty = true;
        }

        /**
         * Met à jour les valeurs affichées sur la console 6312.
         * @param {StationData} data champs à modifier
         * @returns {void}
         */
        setData(data) {
            Object.assign(this.data, data || {});
            this._updateDynamic();
            this.dirty = true;
        }

        /** Place la caméra. @param {number} yawDeg @param {number} pitchDeg @returns {void} */
        setView(yawDeg, pitchDeg) { this.yaw = yawDeg * Math.PI / 180; this.pitch = pitchDeg * Math.PI / 180; this.dirty = true; }

        /** Vue, zoom et centre de rotation par défaut (annule la sélection). @returns {void} */
        resetView() { this.yaw = 0.55; this.pitch = 0.25; this._setSelected(-1); this.zoom = this.opts.baseZoom; this.zoomTarget = null; this.dirty = true; }

        /** Surbrillance d'une pièce par son id (null pour effacer). @param {string|null} id @returns {void} */
        highlight(id) { this._setHover(this.parts.findIndex(function (p) { return p.id === id; })); }

        /**
         * Sélectionne une pièce par son id : elle reste en surbrillance et devient le
         * centre de rotation. null (ou un id inconnu) annule la sélection.
         * @param {string|null} id identifiant de pièce @returns {void}
         */
        select(id) { this._setSelected(this.parts.findIndex(function (p) { return p.id === id; })); }

        /** Pièce sélectionnée. @returns {{id:string,name:string,desc:string}|null} */
        getSelected() {
            /** @type {Part|undefined} pièce */
            const p = this.parts[this.selected];
            return p ? { id: p.id, name: p.name, desc: p.desc } : null;
        }

        /** Pièces nommées (pour une légende). @returns {{id:string,name:string,desc:string}[]} */
        getParts() {
            return this.parts.filter(function (p) { return !p.ground && p.anchor; })
                .map(function (p) { return { id: p.id, name: p.name, desc: p.desc }; });
        }

        /** Arrête l'animation et nettoie. @returns {void} */
        destroy() {
            cancelAnimationFrame(this.raf);
            this._unbind.forEach(function (f) { f(); });
            this.svg.innerHTML = '';
        }

        // ------------------------------------------------------- Interne

        /** Régénère la géométrie des pièces dynamiques (écran LCD). @returns {void} */
        _updateDynamic() {
            /** @type {StationData} données courantes */
            const data = this.data;
            this.parts.forEach(function (p) { if (p.dyn) p.items = p.base.concat(p.dyn(data)); });
        }

        /**
         * Boîte englobante du modèle monté (hors repère au sol).
         * @returns {{center:Vec3, size:number}}
         */
        _computeFit() {
            /** @type {Vec3} min / max */
            const mn = [Infinity, Infinity, Infinity], mx = [-Infinity, -Infinity, -Infinity];
            this.parts.forEach(function (part) {
                if (part.ground) return;
                part.items.forEach(function (it) {
                    it.p.forEach(function (p) {
                        for (let i = 0; i < 3; i++) { mn[i] = Math.min(mn[i], p[i]); mx[i] = Math.max(mx[i], p[i]); }
                    });
                });
            });
            return {
                center: [(mn[0] + mx[0]) / 2, (mn[1] + mx[1]) / 2, (mn[2] + mx[2]) / 2],
                size: Math.max(mx[0] - mn[0], mx[1] - mn[1], mx[2] - mn[2])
            };
        }

        /** Angle de girouette : le nez (X- local) pointe vers l'origine du vent. @returns {number} radians */
        _vaneTarget() { return -(this.opts.windDir + 90) * Math.PI / 180; }

        /** Crée les groupes SVG. @returns {void} */
        _buildDom() {
            this.svg.innerHTML = '';
            this.svg.style.touchAction = 'none';
            this.svg.style.cursor = 'grab';
            /** @type {SVGGElement} sol (dessiné sous la géométrie) */
            this.gGround = document.createElementNS(SVG_NS, 'g');
            this.gGround.setAttribute('stroke-linecap', 'round');
            this.svg.appendChild(this.gGround);
            /** @type {SVGGElement} géométrie */
            this.gGeom = document.createElementNS(SVG_NS, 'g');
            this.gGeom.setAttribute('stroke-linejoin', 'round');
            this.gGeom.setAttribute('stroke-linecap', 'round');
            /** @type {SVGGElement} étiquettes */
            this.gLabels = document.createElementNS(SVG_NS, 'g');
            this.gLabels.setAttribute('font-family', 'system-ui, sans-serif');
            this.gLabels.setAttribute('font-size', '12');
            this.svg.appendChild(this.gGeom);
            this.svg.appendChild(this.gLabels);
            /** @type {SVGGElement} étiquettes de valeurs (au-dessus de tout) */
            this.gCallouts = document.createElementNS(SVG_NS, 'g');
            this.svg.appendChild(this.gCallouts);
        }

        /** Adapte le viewBox et la focale à la taille réelle du <svg>. @returns {void} */
        _resize() {
            // Taille de MISE EN PAGE (clientWidth / clientHeight) et non getBoundingClientRect : celle-ci inclut
            // les transformations CSS d'un parent (ex. panneau qui pivote en 3D à l'ouverture) et fausserait le
            // cadrage pour de bon, car la taille de mise en page ne change pas ensuite (pas de nouveau redimensionnement).
            this.vw = Math.max(50, this.svg.clientWidth || 800);
            this.vh = Math.max(50, this.svg.clientHeight || 600);
            this.svg.setAttribute('viewBox', (-this.vw / 2) + ' ' + (-this.vh / 2) + ' ' + this.vw + ' ' + this.vh);
            this.focal = 0.86 * Math.min(this.vw, this.vh) * this.distance / this.size;
            this.dirty = true;
        }

        /** Souris, tactile, molette, redimensionnement. @returns {void} */
        _bindEvents() {
            /** @type {DavisISS3D} référence pour les fermetures */
            const self = this;
            /** @type {number} dernière position du pointeur */
            let lx = 0, ly = 0;
            /** @type {number} position à l'appui (pour distinguer clic et glisser) */
            let sx = 0, sy = 0;
            /** @type {number} pièce sous le pointeur à l'appui (-1 = vide) */
            let downPid = -1;
            /** @type {string|null} étiquette de valeur sous le pointeur à l'appui */
            let downCid = null;

            /**
             * Indice de pièce porté par l'élément SVG visé.
             * @param {EventTarget} t cible @returns {number} indice ou -1
             */
            function pidOf(t) {
                /** @type {string|null} attribut data-pid */
                const v = t && t.getAttribute ? t.getAttribute('data-pid') : null;
                return v === null ? -1 : Number(v);
            }
            /** @param {PointerEvent} e */
            function down(e) {
                // Lu AVANT la capture du pointeur : ensuite e.target devient le <svg> lui-même
                downPid = pidOf(e.target);
                /** @type {Element|null} étiquette de valeur visée */
                const ce = e.target && e.target.closest ? e.target.closest('[data-cid]') : null;
                downCid = ce ? ce.getAttribute('data-cid') : null;
                sx = e.clientX; sy = e.clientY;
                self.dragging = true; lx = e.clientX; ly = e.clientY;
                self.svg.setPointerCapture(e.pointerId);
                self.svg.style.cursor = 'grabbing';
            }
            /** @param {PointerEvent} e */
            function move(e) {
                if (self.dragging) {
                    self.yaw += (e.clientX - lx) * 0.008;
                    self.pitch = Math.max(-1.3, Math.min(1.55, self.pitch + (e.clientY - ly) * 0.008));
                    lx = e.clientX; ly = e.clientY;
                    self.dirty = true;
                    return;
                }
                self._setHover(pidOf(e.target));
            }
            /** @param {PointerEvent} e */
            function up(e) {
                // Clic = appui puis relâché sans bouger (< 5 px) : sélectionne la pièce, ou désélectionne sur le vide
                if (self.dragging && e.type === 'pointerup' && Math.hypot(e.clientX - sx, e.clientY - sy) < 5) {
                    // Clic sur une étiquette de valeur : c'est le programme hôte qui décide (option onCallout)
                    if (downCid !== null) { if (typeof self.opts.onCallout === 'function') self.opts.onCallout(downCid); }
                    else self._setSelected(downPid);
                }
                self.dragging = false;
                self.svg.style.cursor = 'grab';
                if (self.svg.hasPointerCapture(e.pointerId)) self.svg.releasePointerCapture(e.pointerId);
            }
            /** Sortie du pointeur. */
            function leave() { if (!self.dragging) self._setHover(-1); }
            /** @param {WheelEvent} e */
            function wheel(e) {
                e.preventDefault();
                self.zoomTarget = null;   // la molette reprend la main sur le zoom de focus
                self.zoom = Math.max(0.4, Math.min(8, self.zoom * Math.exp(-e.deltaY * 0.0012)));
                self.dirty = true;
            }

            this.svg.addEventListener('pointerdown', down);
            this.svg.addEventListener('pointermove', move);
            this.svg.addEventListener('pointerup', up);
            this.svg.addEventListener('pointercancel', up);
            this.svg.addEventListener('pointerleave', leave);
            this.svg.addEventListener('wheel', wheel, { passive: false });
            /** @type {ResizeObserver} suivi de la taille du <svg> */
            const ro = new ResizeObserver(function () { self._resize(); });
            ro.observe(this.svg);
            /** @type {function[]} nettoyage */
            this._unbind = [
                function () { self.svg.removeEventListener('pointerdown', down); },
                function () { self.svg.removeEventListener('pointermove', move); },
                function () { self.svg.removeEventListener('pointerup', up); },
                function () { self.svg.removeEventListener('pointercancel', up); },
                function () { self.svg.removeEventListener('pointerleave', leave); },
                function () { self.svg.removeEventListener('wheel', wheel); },
                function () { ro.disconnect(); }
            ];
        }

        /** Change la pièce survolée. @param {number} idx indice (-1 = aucune) @returns {void} */
        _setHover(idx) {
            if (idx >= 0 && (this.parts[idx].ground || this.parts[idx].fx)) idx = -1;
            if (idx === this.hover) return;
            this.hover = idx;
            this.dirty = true;
            if (typeof this.opts.onHover === 'function') this.opts.onHover(idx >= 0 ? this.parts[idx] : null);
        }

        /**
         * Change la pièce sélectionnée (le centre de rotation la rejoint en douceur dans _tick).
         * @param {number} idx indice (-1 = aucune) @returns {void}
         */
        _setSelected(idx) {
            if (idx >= 0 && (this.parts[idx].ground || this.parts[idx].fx)) idx = -1;
            if (idx === this.selected) return;
            this.selected = idx;
            this.dirty = true;
            // Zoom de focus : la pièce occupe ~25 % de la vue (borné entre ×1 et ×4 le zoom de base), retour au zoom de base sans sélection
            if (this.opts.focusZoom) {
                /** @type {number} zoom de base */
                const z0 = this.opts.baseZoom;
                this.zoomTarget = idx >= 0 ? Math.max(z0, Math.min(4 * z0, 0.25 * z0 * this.size / Math.max(1, this.partSizes[idx]))) : z0;
            }
            if (typeof this.opts.onSelect === 'function') this.opts.onSelect(idx >= 0 ? this.parts[idx] : null);
        }

        /** Boucle d'animation. @param {number} ts horodatage (ms) @returns {void} */
        _tick(ts) {
            /** @type {number} durée de l'image (s), bornée */
            const dt = this.lastTs ? Math.min(0.05, (ts - this.lastTs) / 1000) : 0;
            this.lastTs = ts;
            this.time += dt;

            /** @type {boolean} vrai si quelque chose d'autre que le vent impose un redessin */
            let urgent = this.dirty;
            if (this.opts.autoRotate && !this.dragging) { this.yaw += dt * 0.25; urgent = true; }
            if (Math.abs(this.explodeTarget - this.explode) > 1e-4) {
                this.explode += (this.explodeTarget - this.explode) * Math.min(1, dt * 5);
                urgent = true;
            }
            // Centre de rotation : pièce sélectionnée (suivie pendant l'éclaté) ou modèle entier
            /** @type {Vec3} centre visé */
            const ct = this.selected >= 0
                ? v3add(this.partCenters[this.selected], v3scale(this.parts[this.selected].explode, this.explode))
                : this.fitCenter;
            /** @type {Vec3} écart au centre visé */
            const cd = v3sub(ct, this.center);
            if (v3len(cd) > 0.01) { this.center = v3add(this.center, v3scale(cd, Math.min(1, dt * 6))); urgent = true; }
            // Zoom de focus (option focusZoom) : glisse en douceur vers le zoom visé
            if (this.zoomTarget !== null) {
                if (Math.abs(this.zoomTarget - this.zoom) > 1e-3) { this.zoom += (this.zoomTarget - this.zoom) * Math.min(1, dt * 3); urgent = true; }
                else this.zoomTarget = null;
            }
            /** @type {number} vent (m/s) */
            const v = this.opts.windSpeed;
            // Les coupelles avancent "dos en avant" : ω ≈ 1,6 × v rad/s (borné pour rester lisible)
            if (v > 0) { this.cupsAngle += Math.min(30, v * 1.6) * dt; this.dirty = true; }
            /** @type {number} cible de la girouette + turbulence simulée */
            const target = this._vaneTarget() + (v > 0 ? Math.sin(this.time * 1.7) * 0.05 + Math.sin(this.time * 4.3) * 0.02 : 0);
            /** @type {number} écart ramené dans [-π, π] */
            const diff = Math.atan2(Math.sin(target - this.vaneAngle), Math.cos(target - this.vaneAngle));
            if (Math.abs(diff) > 1e-4) { this.vaneAngle += diff * Math.min(1, dt * 2.5); this.dirty = true; }

            // Pluie : l'auget haut se remplit ; à 0,2 mm il bascule et se vide
            if (this.opts.rainRate > 0) {
                this.rainAcc += this.opts.rainRate / 3600 * dt;
                if (this.rainAcc >= MM_PER_TIP) { this.rainAcc -= MM_PER_TIP; this._tipBucket(); }
                this._updateRain();
                this.dirty = true;
            } else if (this.parts[this.rainPart].items.length) {
                this.parts[this.rainPart].items = [];
                this.dirty = true;
            }
            /** @type {number} écart entre l'inclinaison visée et l'inclinaison courante de l'auget */
            const bd = this.bucketSide * BUCKET_TILT - this.bucketAngle;
            if (Math.abs(bd) > 1e-4) { this.bucketAngle += bd * Math.min(1, dt * 14); this.dirty = true; }

            // Animation du vent ou de la pluie seule : limitée à ~30 images/s pour ménager le processeur
            if (urgent || (this.dirty && ts - this.lastRender > 32)) { this.dirty = false; this.lastRender = ts; this._render(); }
            this.raf = requestAnimationFrame(this._tick);
        }

        /**
         * Basculement du double auget : l'autre auget passe sous l'entonnoir, le cumul
         * de pluie de la console augmente de 0,2 mm.
         * @returns {void}
         */
        _tipBucket() {
            this.bucketSide = -this.bucketSide;
            this.data.rain = Math.round(((this.data.rain || 0) + MM_PER_TIP) * 10) / 10;
            this._updateDynamic();
            if (typeof this.opts.onRain === 'function') this.opts.onRain(this.data.rain);
        }

        /**
         * Régénère les gouttes qui tombent dans le cône (nombre selon l'intensité).
         * @returns {void}
         */
        _updateRain() {
            /** @type {number} nombre de gouttes visibles */
            const n = Math.min(18, 4 + Math.round(this.opts.rainRate / 25));
            /** @type {Item[]} gouttes */
            let drops = [];
            for (let i = 0; i < n; i++) {
                /** @type {number} position pseudo-aléatoire fixe de la goutte i dans le cône (suite de Fibonacci) */
                const r = 7.2 * Math.sqrt((i * 0.618034) % 1), a = i * 2.39996;
                /** @type {number} avancement de la chute 0..1 (décalé pour chaque goutte) */
                const ph = (this.time * 1.4 + (i * 0.381966) % 1) % 1;
                /** @type {number} hauteur du bas de la goutte */
                const y = RIM + 26 - ph * 30;
                drops = drops.concat(lines([[r * Math.cos(a), y, ZC + r * Math.sin(a)], [r * Math.cos(a), y + 2.4, ZC + r * Math.sin(a)]],
                    MAT.water, 1.1));
            }
            this.parts[this.rainPart].items = drops;
        }

        /**
         * Point modèle → repère caméra [x droite, y haut, profondeur].
         * @param {Vec3} p point @param {Mat3|null} spin rotation animée @param {Vec3} pivot point de l'axe de rotation
         * @param {Vec3} off décalage d'éclaté @param {Mat3} R rotation de vue
         * @returns {Vec3}
         */
        _toCamera(p, spin, pivot, off, R) {
            /** @type {Vec3} point transformé */
            let q = p;
            if (spin) q = v3add(m3vec(spin, v3sub(p, pivot)), pivot);
            q = m3vec(R, [q[0] + off[0] - this.center[0], q[1] + off[1] - this.center[1], q[2] + off[2] - this.center[2]]);
            q[2] = this.distance - q[2];
            return q;
        }

        /** Projection perspective. @param {Vec3} q point caméra @returns {number[]} [x, y] écran */
        _project(q) {
            /** @type {number} facteur de perspective */
            const s = this.focal * this.zoom / Math.max(1, q[2]);
            return [q[0] * s, -q[1] * s];
        }

        /** Rotation animée d'une pièce (vent ou basculement d'auget). @param {Part} part @returns {Mat3|null} */
        _spinOf(part) {
            if (part.spin === 'cups') return rotY(this.cupsAngle);
            if (part.spin === 'vane') return rotY(this.vaneAngle);
            if (part.spin === 'bucket') return rotZ(this.bucketAngle);
            return null;
        }

        /** Calcule et dessine une image. @returns {void} */
        _render() {
            /** @type {Mat3} rotation de vue */
            const R = m3mul(rotX(this.pitch), rotY(this.yaw));
            /** @type {boolean} filaire transparent (aucune élimination des faces arrière) */
            const wire = this.opts.mode === 'wire';
            /** @type {DrawEntry[]} liste d'affichage */
            const list = this.drawList;
            list.length = 0;

            /** @type {number} distance caméra */
            const D = this.distance;
            /** @type {number} facteur de projection (focale × zoom) */
            const F = this.focal * this.zoom;

            for (let pi = 0; pi < this.parts.length; pi++) {
                /** @type {Part} pièce */
                const part = this.parts[pi];
                if (part.ground) continue;   // le sol est dessiné à part, en 2 tracés (voir _renderGround)
                /** @type {Vec3} décalage d'éclaté */
                const off = v3scale(part.explode, this.explode);
                /** @type {Mat3|null} rotation de vent */
                const spin = this._spinOf(part);
                /** @type {Mat3} rotation complète (vent puis vue), appliquée aux points et aux normales */
                const RS = spin ? m3mul(R, spin) : R;
                // Translation équivalente : R × (pivot − spin × pivot + éclaté − centre)
                /** @type {Vec3} point de l'axe de l'animation (nul si pièce fixe) */
                const pv = spin ? part.pivot : [0, 0, 0];
                /** @type {Vec3} translation en repère caméra */
                const T = m3vec(R, v3add(v3sub(pv, spin ? m3vec(spin, pv) : pv), v3sub(off, this.center)));
                /** @type {Item[]} géométrie */
                const items = part.items;
                /** @type {Object<string,{z:number,s:boolean}>} faces support de décors : profondeur et orientation */
                const hosts = {};
                /** @type {DrawEntry[]} décors en attente (leur tri dépend de leur face support) */
                const decals = [];

                // Passe 1 : projection, orientation, élimination des faces arrière
                for (let n = 0; n < items.length; n++) {
                    /** @type {Item} item */
                    const it = items[n];
                    /** @type {Vec3[]} sommets caméra, avec projection écran en [3] et [4] */
                    const P = new Array(it.p.length);
                    /** @type {number} somme des profondeurs */
                    let zs = 0;
                    for (let k = 0; k < it.p.length; k++) {
                        /** @type {Vec3} point modèle */
                        const p = it.p[k];
                        /** @type {number} coordonnées caméra */
                        const x = RS[0] * p[0] + RS[1] * p[1] + RS[2] * p[2] + T[0];
                        const y = RS[3] * p[0] + RS[4] * p[1] + RS[5] * p[2] + T[1];
                        const z = D - (RS[6] * p[0] + RS[7] * p[1] + RS[8] * p[2] + T[2]);
                        /** @type {number} facteur de perspective */
                        const s = F / (z > 1 ? z : 1);
                        P[k] = [x, y, z, Math.round(x * s * 10) / 10, Math.round(-y * s * 10) / 10];
                        zs += z;
                    }
                    it._P = P;
                    /** @type {number} profondeur moyenne */
                    const z = zs / P.length - (it.bias || 0);
                    if (it.t === 'f') {
                        /** @type {Vec3} normale caméra */
                        let nC;
                        if (it.nrm) { nC = m3vec(RS, it.nrm); nC[2] = -nC[2]; } else nC = newell(P);
                        it._n = nC;
                        it._s = v3dot(nC, P[0]) < 0;
                        if (it.host) hosts[it.host] = { z: z, s: it._s };
                        if (!wire && it.nrm && !it._s) continue;
                        (it.on ? decals : list).push({ it: it, pi: pi, P: P, z: z, k: 'f' });
                    } else if (it.t === 'e') {
                        list.push({ it: it, pi: pi, P: P, z: z - 0.4, k: 'e' });
                    } else {
                        (it.on ? decals : list).push({ it: it, pi: pi, P: P, z: z - 0.2, k: 'l' });
                    }
                }
                // Décors : cachés si leur face support est de dos, sinon peints juste devant elle.
                // Profondeur = face support - 0,5 - couche (bias) + écart réel très réduit (x 0,005) :
                // l'ordre entre décors (flancs d'une touche) est gardé sans jamais passer derrière la face.
                for (let n = 0; n < decals.length; n++) {
                    /** @type {DrawEntry} décor */
                    const e = decals[n];
                    /** @type {{z:number,s:boolean}|undefined} face support */
                    const h = hosts[e.it.on];
                    if (!h) { list.push(e); continue; }
                    if (!wire && !h.s) continue;
                    /** @type {number} biais de couche du décor */
                    const b = e.it.bias || 0;
                    e.z = h.z - 0.5 - b + (e.z + b - h.z) * 0.005;
                    list.push(e);
                }
                // Passe 2 : silhouettes (changement d'orientation entre facettes voisines)
                for (let n = 0; n < items.length; n++) {
                    /** @type {Item} facette courante */
                    const it = items[n];
                    if (it.po === undefined) continue;
                    /** @type {Item} facette voisine */
                    const pr = items[n + it.po];
                    if (it._s !== pr._s) {
                        list.push({ it: it, pi: pi, P: [it._P[0], it._P[3]], z: (it._P[0][2] + it._P[3][2]) / 2 - 0.4, k: 'e' });
                    }
                }
            }
            list.sort(function (a, b) { return b.z - a.z; });
            this._renderGround(R);
            this._paint(list);
            this._renderLabels(R);
            this._renderCallouts(R);
        }

        /**
         * Dessine le sol (rose des vents + coupe de terrain) en deux tracés uniques,
         * sous tout le reste : ~270 segments ne coûtent ainsi que 2 éléments SVG.
         * @param {Mat3} R rotation de vue @returns {void}
         */
        _renderGround(R) {
            /** @type {Object<string,string>} tracé par style ("couleur|épaisseur|pointillés") */
            const paths = {};
            /** @type {DavisISS3D} référence */
            const self = this;
            /** @type {Vec3} aucun décalage */
            const zero = [0, 0, 0];
            this.parts.forEach(function (part) {
                if (!part.ground) return;
                part.items.forEach(function (it) {
                    /** @type {string} clé de style */
                    const key = rgbStr(it.rgb) + '|' + it.w + '|' + (it.dash || 'none');
                    /** @type {number[]} extrémités projetées */
                    const a = self._project(self._toCamera(it.p[0], null, null, zero, R));
                    const b = self._project(self._toCamera(it.p[1], null, null, zero, R));
                    paths[key] = (paths[key] || '') + 'M' + a[0].toFixed(1) + ' ' + a[1].toFixed(1) + 'L' + b[0].toFixed(1) + ' ' + b[1].toFixed(1);
                });
            });
            /** @type {string[]} éléments SVG */
            const out = [];
            Object.keys(paths).forEach(function (key) {
                /** @type {string[]} couleur, épaisseur, pointillés */
                const s = key.split('|');
                out.push('<path fill="none" stroke="' + s[0] + '" stroke-width="' + s[1] + '" stroke-dasharray="' + s[2] +
                    '" stroke-opacity="0.6" d="' + paths[key] + '"/>');
            });
            this.gGround.innerHTML = out.join('');
        }

        /**
         * Écrit la liste triée dans les <path>.
         * - 'hidden' : facettes remplies de la couleur de fond (elles masquent ce qui est
         *   derrière), contour plein sur les arêtes vives, très léger sur les surfaces lisses ;
         * - 'wire'   : facettes non remplies, tout est visible par transparence.
         * Les traits s'estompent avec la distance pour donner la profondeur.
         * @param {DrawEntry[]} list @returns {void}
         */
        _paint(list) {
            /** @type {boolean} filaire transparent */
            const wire = this.opts.mode === 'wire';
            /** @type {number} profondeurs extrêmes */
            let zmin = Infinity, zmax = -Infinity;
            for (const e of list) { if (e.z < zmin) zmin = e.z; if (e.z > zmax) zmax = e.z; }
            /** @type {number} amplitude */
            const zr = Math.max(1, zmax - zmin);
            /** @type {string} couleurs */
            const LC = this.opts.lineColor, HL = this.opts.highlightColor, BG = this.opts.bgColor;

            /**
             * Toute la scène est écrite en une seule chaîne SVG puis injectée d'un coup
             * (innerHTML) : c'est ~40 % plus rapide que de modifier des milliers de <path> un à un.
             * @type {string[]}
             */
            const out = new Array(list.length);

            for (let i = 0; i < list.length; i++) {
                /** @type {DrawEntry} élément */
                const e = list[i];
                /** @type {boolean} survolée ou sélectionnée */
                const hl = e.pi === this.hover || e.pi === this.selected;
                /** @type {string} tracé (projection déjà calculée dans P[k][3..4]) */
                let d = 'M' + e.P[0][3] + ' ' + e.P[0][4];
                for (let k = 1; k < e.P.length; k++) d += 'L' + e.P[k][3] + ' ' + e.P[k][4];
                if (e.k === 'f') d += 'Z';

                /** @type {number} atténuation avec la distance */
                const cue = 1 - (wire ? 0.65 : 0.35) * (e.z - zmin) / zr;
                /** @type {string} couleur du trait */
                const stroke = hl ? HL : LC;
                /** @type {string|number} attributs à appliquer */
                let fill = 'none', sw = 1, so = cue.toFixed(2), dash = 'none';

                if (e.k === 'f') {
                    if (wire) {
                        sw = 0.7;
                        so = ((e.it.soft ? 0.16 : 0.7) * cue).toFixed(2);
                    } else {
                        fill = BG; sw = 0.8;
                        so = ((e.it.soft ? (hl ? 0.3 : 0.1) : 0.95) * cue).toFixed(2);
                    }
                } else if (e.k === 'l') {
                    sw = e.it.w;
                    dash = e.it.dash || 'none';
                }
                // data-pid : indice de la pièce, lu au survol de la souris
                out[i] = '<path data-pid="' + e.pi + '" d="' + d + '" fill="' + fill + '" stroke="' + stroke + '" stroke-width="' + sw + '"' +
                    ' stroke-opacity="' + so + '"' + (dash !== 'none' ? ' stroke-dasharray="' + dash + '"' : '') + '/>';
            }
            this.gGeom.innerHTML = out.join('');
        }

        /**
         * Points cardinaux et étiquettes.
         * @param {Mat3} R rotation de vue @returns {void}
         */
        _renderLabels(R) {
            /** @type {DavisISS3D} référence */
            const self = this;
            /** @type {string} couleurs */
            const tc = this.opts.textColor, bg = this.opts.bgColor;
            /** @type {string[]} fragments SVG */
            const out = [];
            /** @type {Vec3} aucun décalage */
            const zero = [0, 0, 0];

            [['N', [0, 0, -40]], ['E', [40, 0, 0]], ['S', [0, 0, 40]], ['O', [-40, 0, 0]]].forEach(function (c) {
                const s = self._project(self._toCamera(c[1], null, null, zero, R));
                out.push('<text x="' + s[0].toFixed(1) + '" y="' + (s[1] + 4).toFixed(1) + '" text-anchor="middle" fill="' +
                    (c[0] === 'N' ? self.opts.highlightColor : tc) + '" opacity="0.85" font-weight="700">' + c[0] + '</text>');
            });

            if (this.opts.labels) {
                /** @type {{pi:number,name:string,a:number[],side:number,y:number}[]} étiquettes */
                const labels = [];
                this.parts.forEach(function (part, pi) {
                    if (!part.anchor || part.ground) return;
                    const a = self._project(self._toCamera(part.anchor, self._spinOf(part), part.pivot, v3scale(part.explode, self.explode), R));
                    labels.push({ pi: pi, name: part.name, a: a, side: a[0] >= 0 ? 1 : -1, y: a[1] });
                });
                // Anti-chevauchement : on écarte verticalement les étiquettes d'un même côté
                [-1, 1].forEach(function (side) {
                    const col = labels.filter(function (l) { return l.side === side; }).sort(function (a, b) { return a.y - b.y; });
                    for (let i = 1; i < col.length; i++) col[i].y = Math.max(col[i].y, col[i - 1].y + 14);
                });
                labels.forEach(function (l) {
                    /** @type {boolean} survolée */
                    const hl = l.pi === self.hover || l.pi === self.selected;
                    /** @type {number} abscisse du texte */
                    const tx = l.a[0] + l.side * 34;
                    /** @type {string} couleur */
                    const col = hl ? self.opts.highlightColor : tc;
                    out.push('<circle cx="' + l.a[0].toFixed(1) + '" cy="' + l.a[1].toFixed(1) + '" r="2" fill="' + col + '"/>');
                    out.push('<polyline fill="none" stroke="' + col + '" stroke-opacity="0.6" stroke-width="0.8" points="' +
                        l.a[0].toFixed(1) + ',' + l.a[1].toFixed(1) + ' ' + (tx - l.side * 10).toFixed(1) + ',' + l.y.toFixed(1) + ' ' +
                        (tx - l.side * 2).toFixed(1) + ',' + l.y.toFixed(1) + '"/>');
                    out.push('<text data-pid="' + l.pi + '" x="' + tx.toFixed(1) + '" y="' + (l.y + 4).toFixed(1) + '" text-anchor="' +
                        (l.side > 0 ? 'start' : 'end') + '" fill="' + col + '" stroke="' + bg + '" stroke-width="3" paint-order="stroke"' +
                        (hl ? ' font-weight="700"' : '') + ' style="cursor:pointer">' + l.name + '</text>');
                });
            }
            this.gLabels.innerHTML = out.join('');
        }

        /**
         * Étiquettes de valeurs (voir setCallouts) : point sur la pièce, flèche coudée, boîte en colonne.
         * Les boîtes d'un même côté sont empilées sans chevauchement entre les marges calloutInsets ;
         * une pièce hors champ (zoom de focus) n'a pas d'étiquette.
         * @param {Mat3} R rotation de vue @returns {void}
         */
        _renderCallouts(R) {
            if (!this.callouts.length) { if (this.gCallouts.firstChild) this.gCallouts.innerHTML = ''; return; }
            /** @type {DavisISS3D} référence */
            const self = this;
            /** @type {number} taille d'une boîte (px) et écart vertical entre deux boîtes */
            const BW = 138, BH = 52, GAP = 6;
            /** @type {{top:number, bottom:number, side:number}} marges libres */
            const ins = this.opts.calloutInsets;
            /** @type {number} bornes de la vue (le viewBox est centré sur 0) */
            const L = -this.vw / 2, T = -this.vh / 2, B = this.vh / 2;
            /** @type {number} zone verticale disponible pour les boîtes */
            const top = T + ins.top, bottom = B - ins.bottom;
            /** @type {{c:Callout, a:number[], side:number, y:number}[]} étiquettes visibles */
            const items = [];
            this.callouts.forEach(function (c) {
                /** @type {number} indice de la pièce */
                const pi = self.parts.findIndex(function (p) { return p.id === c.part; });
                if (pi < 0) return;
                /** @type {Part} pièce */
                const part = self.parts[pi];
                /** @type {Vec3} point d'accroche (ancre de la pièce, sinon centre de sa boîte englobante) */
                const anchor = part.anchor || self.partCenters[pi];
                /** @type {number[]} position écran du point d'accroche */
                const a = self._project(self._toCamera(anchor, self._spinOf(part), part.pivot, v3scale(part.explode, self.explode), R));
                if (Math.abs(a[0]) > self.vw / 2 - 4 || a[1] < T + 4 || a[1] > B - 4) return;   // pièce hors champ
                // Côté : celui de la pièce, avec une marge d'hystérésis (pas de bascule autour de l'axe)
                /** @type {number} côté retenu */
                let side = self.calloutSide[c.id] || (a[0] >= 0 ? 1 : -1);
                if (a[0] * side < -24) side = -side;
                self.calloutSide[c.id] = side;
                items.push({ c: c, a: a, side: side, y: 0 });
            });
            // Équilibrage : une colonne pleine cède à l'autre la pièce la plus proche du centre de la vue
            /** @type {number} boîtes par colonne */
            const cap = Math.max(1, Math.floor((bottom - top + GAP) / (BH + GAP)));
            [-1, 1].forEach(function (side) {
                /** @type {Object[]} colonne triée de la pièce la plus centrale à la plus excentrée */
                const col = items.filter(function (it) { return it.side === side; }).sort(function (p, q) { return Math.abs(p.a[0]) - Math.abs(q.a[0]); });
                /** @type {number} places libres de l'autre côté */
                let room = cap - items.filter(function (it) { return it.side === -side; }).length;
                for (let i = 0; col.length - i > cap && room > 0; i++, room--) {
                    col[i].side = -side;
                    self.calloutSide[col[i].c.id] = -side;
                }
            });
            [-1, 1].forEach(function (side) {
                /** @type {Object[]} colonne, de haut en bas selon la hauteur des pièces */
                const col = items.filter(function (it) { return it.side === side; }).sort(function (p, q) { return p.a[1] - q.a[1]; });
                col.forEach(function (it, i) {
                    it.y = Math.max(top, Math.min(bottom - BH, it.a[1] - BH / 2));
                    if (i) it.y = Math.max(it.y, col[i - 1].y + BH + GAP);
                });
                // Si la colonne déborde en bas, on la remonte (sans dépasser le haut)
                for (let i = col.length - 1; i >= 0; i--) {
                    /** @type {number} limite basse de cette boîte */
                    const lim = i === col.length - 1 ? bottom - BH : col[i + 1].y - BH - GAP;
                    col[i].y = Math.max(top, Math.min(col[i].y, lim));
                }
            });
            /** @type {function(string):string} échappement XML */
            const esc = function (t) { return String(t).replace(/[&<>"]/g, function (ch) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[ch]; }); };
            /** @type {string[]} fragments SVG */
            const out = [];
            items.forEach(function (it) {
                /** @type {Callout} étiquette */
                const c = it.c;
                /** @type {string} couleur d'accent */
                const col = c.color || self.opts.lineColor;
                /** @type {number} coin haut-gauche de la boîte */
                const x = it.side < 0 ? L + ins.side : -L - ins.side - BW, y = it.y;
                /** @type {number} point d'arrivée de la flèche (milieu du bord intérieur de la boîte) */
                const ex = it.side < 0 ? x + BW : x, ey = y + BH / 2;
                /** @type {number} coude de la flèche, juste avant la boîte */
                const kx = ex - it.side * 16;
                /** @type {string} pointe de flèche orientée vers la boîte */
                const head = (ex - it.side * 6).toFixed(1) + ',' + (ey - 3.5).toFixed(1) + ' ' + ex.toFixed(1) + ',' + ey.toFixed(1) + ' ' +
                    (ex - it.side * 6).toFixed(1) + ',' + (ey + 3.5).toFixed(1);
                out.push('<g data-cid="' + esc(c.id) + '" style="cursor:pointer">');
                // Flèche : de la pièce au coude, puis horizontale jusqu'à la boîte
                out.push('<polyline fill="none" stroke="' + col + '" stroke-opacity="0.75" stroke-width="1" points="' +
                    it.a[0].toFixed(1) + ',' + it.a[1].toFixed(1) + ' ' + kx.toFixed(1) + ',' + ey.toFixed(1) + ' ' + ex.toFixed(1) + ',' + ey.toFixed(1) + '"/>');
                out.push('<polyline fill="none" stroke="' + col + '" stroke-width="1.2" points="' + head + '"/>');
                out.push('<circle cx="' + it.a[0].toFixed(1) + '" cy="' + it.a[1].toFixed(1) + '" r="2.6" fill="' + col + '"/>');
                out.push('<circle cx="' + it.a[0].toFixed(1) + '" cy="' + it.a[1].toFixed(1) + '" r="6" fill="none" stroke="' + col + '" stroke-opacity="0.45"/>');
                // Boîte à coins coupés
                out.push('<path d="M' + (x + 8) + ',' + y + 'H' + (x + BW) + 'V' + (y + BH - 8) + 'L' + (x + BW - 8) + ',' + (y + BH) + 'H' + x + 'V' + (y + 8) + 'Z" ' +
                    'fill="rgba(3,14,24,0.84)" stroke="' + col + '" stroke-opacity="0.7"/>');
                out.push('<text x="' + (x + 9) + '" y="' + (y + 13) + '" font-size="9" letter-spacing="1.5" fill="' + col + '">' + esc(c.title) + '</text>');
                out.push('<text x="' + (x + 9) + '" y="' + (y + 31) + '" font-size="16" fill="#ffffff">' + esc(c.value) +
                    (c.unit ? '<tspan font-size="10" fill="' + self.opts.textColor + '" dx="3">' + esc(c.unit) + '</tspan>' : '') + '</text>');
                if (typeof c.frac === 'number' && isFinite(c.frac)) {
                    // Jauge en 14 segments, allumés du zéro jusqu'à la valeur (vers la droite si positive, vers la gauche si négative)
                    /** @type {number} position de la valeur et du zéro, en segments (0..14) */
                    const on = Math.round(Math.max(0, Math.min(1, c.frac)) * 14);
                    const z = Math.round(Math.max(0, Math.min(1, typeof c.zero === 'number' && isFinite(c.zero) ? c.zero : 0)) * 14);
                    /** @type {number} largeur d'un segment */
                    const sw = (BW - 18) / 14;
                    for (let k = 0; k < 14; k++) {
                        out.push('<rect x="' + (x + 9 + k * sw).toFixed(1) + '" y="' + (y + 36) + '" width="' + (sw - 1.5).toFixed(1) + '" height="3" fill="' +
                            (k >= Math.min(z, on) && k < Math.max(z, on) ? col : 'rgba(255,255,255,0.13)') + '"/>');
                    }
                    // Repère du zéro quand il est au milieu (grandeur signée)
                    if (z > 0 && z < 14) {
                        out.push('<rect x="' + (x + 9 + z * sw - 1.6).toFixed(1) + '" y="' + (y + 34) + '" width="1.2" height="7" fill="#ffffff"/>');
                    }
                }
                if (c.sub) out.push('<text x="' + (x + 9) + '" y="' + (y + 48) + '" font-size="9" fill="' + self.opts.textColor + '" fill-opacity="0.8">' + esc(c.sub) + '</text>');
                out.push('</g>');
            });
            this.gCallouts.innerHTML = out.join('');
        }
    }

    // Exposition globale (scripts classiques, comme le reste de public/js)
    global.DavisISS3D = DavisISS3D;

})(window);
