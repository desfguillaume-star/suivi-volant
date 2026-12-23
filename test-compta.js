/* Test : l'appli (compta-core.js) et le script du Sheet (Code.gs) doivent donner les mêmes totaux.
   Lancer : node test-compta.js */
'use strict';
var fs = require('fs'), vm = require('vm'), assert = require('assert');
var K = require('./compta-core.js').ComptaCore;
var ctx = { Logger: { log: function () {} }, console: console };
vm.createContext(ctx);
vm.runInContext(fs.readFileSync(__dirname + '/Code.gs', 'utf8'), ctx);

var n = 0;
function ev(kind, key, data, deleted, ts) { n++; return { id: 'e' + n, ts: ts || ('2026-11-' + String(10 + n).padStart(2, '0') + 'T10:00:00Z'), kind: kind, key: key, data: data, deleted: !!deleted }; }
var events = [
  ev('op', 'a', { date: '2026-10-05', sens: 'depense', libelle: 'Tubes', montant: 95.8, categorie: 'Volants', mode: 'virement', pointe: true }),
  ev('op', 'b', { date: '2026-10-12', sens: 'recette', libelle: 'Subvention', montant: 300, categorie: 'Subventions', mode: 'chèque', pointe: false }),
  ev('op', 'c', { date: '2026-10-20', sens: 'recette', libelle: 'Tournoi', montant: 40, categorie: 'Animations et tournois', mode: 'espèces', pointe: true }),
  ev('op', 'd', { date: '2026-10-22', sens: 'depense', libelle: 'Café', montant: 12.5, categorie: 'Divers dépenses', mode: 'espèces', pointe: true }),
  ev('op', 'x', { date: '2026-10-23', sens: 'depense', libelle: 'Erreur', montant: 999, categorie: 'Matériel', mode: 'carte', pointe: true }),
  ev('op', 'x', { date: '2026-10-23', sens: 'depense', libelle: 'Erreur', montant: 999, categorie: 'Matériel', mode: 'carte', pointe: true }, true),
  ev('membre', 'm1', { prenom: 'Marie', saison: '2026/2027', paye: true, mode: 'chèque', montant: 50, date: '2026-09-10' }),
  ev('membre', 'm2', { prenom: 'Paul', saison: '2026/2027', paye: false, mode: 'virement', montant: 50, date: '2026-09-10' }),
  // anciennes fiches
  ev('cheque', 'c1', { date: '2026-09-15', payeur: 'Luc', montant: 50, statut: 'encaisse' }),
  ev('cheque', 'c2', { date: '2026-09-16', payeur: 'Eva', montant: 50, statut: 'attente' }),
  ev('cheque', 'c3', { date: '2026-09-17', payeur: 'Tom', montant: 50, statut: 'rejete' }),
  ev('espece', 'e1', { date: '2026-09-18', sens: 'entree', montant: 20, libelle: 'Don' }),
  ev('espece', 'e2', { date: '2026-09-19', sens: 'sortie', montant: 5, libelle: 'Eau' }),
  // saison précédente
  ev('op', 'old', { date: '2026-03-01', sens: 'depense', libelle: 'Salle', montant: 100, categorie: 'Salle', mode: 'virement', pointe: true })
];

var st = K.computeState(events);
var by = ctx.donneesDepuis_(events);
var bilan = ctx.bilanParSaison_(by);

['2025/2026', '2026/2027'].forEach(function (s) {
  var t = K.totals(st, s), b = bilan.filter(function (x) { return x.saison === s; })[0] || { recettes: 0, depenses: 0, attente: 0 };
  assert.strictEqual(Math.round(b.recettes * 100) / 100, t.recettes, 'recettes ' + s);
  assert.strictEqual(Math.round(b.depenses * 100) / 100, t.depenses, 'dépenses ' + s);
  assert.strictEqual(Math.round(b.attente * 100) / 100, t.chequesAttente, 'attente ' + s);
  var cats = K.parCategorie(st, s);
  Object.keys(cats.recettes).forEach(function (c) { assert.strictEqual(Math.round(ctx.sommeCategorie_(by, c, s, true) * 100) / 100, cats.recettes[c], 'cat recette ' + c); });
  Object.keys(cats.depenses).forEach(function (c) { assert.strictEqual(Math.round(ctx.sommeCategorie_(by, c, s, false) * 100) / 100, cats.depenses[c], 'cat dépense ' + c); });
});

// valeurs attendues (calcul à la main)
var t = K.totals(st, '2026/2027');
assert.strictEqual(t.recettes, 40 + 50 + 50 + 20, 'recettes : tournoi + cotisation Marie + chèque Luc + don');      // 160
assert.strictEqual(t.depenses, 95.8 + 12.5 + 5, 'dépenses');                                                       // 113.3
assert.strictEqual(t.chequesAttente, 300 + 50, 'chèques en attente (subvention + Eva)');                           // 350
assert.strictEqual(K.totals(st, '2025/2026').depenses, 100);
// caisse espèces : +40 −12.5 +20 −5 = 42.5
assert.strictEqual(K.caisse(st, '2026-12-31').solde, 42.5, 'caisse');
// la cotisation de Paul (non payée) ne crée rien ; reconduction depuis la saison précédente
assert.strictEqual(st.membres.length, 2);
assert.strictEqual(K.aReconduire(st, '2027/2028').length, 2);
assert.strictEqual(K.aReconduire(st, '2026/2027').length, 0);
// saison d'un événement (reconstruction ciblée du Sheet)
assert.strictEqual(ctx.saisonEvenement_(events[0]), '2026/2027');
assert.strictEqual(ctx.saisonEvenement_(events[6]), '2026/2027');
assert.strictEqual(ctx.saisonEvenement_({ id: 'v', type: 'session', date: '2027-01-12' }), '2026/2027');
// validations
assert.strictEqual(K.validateOp({ date: '2026-10-05', sens: 'depense', libelle: 'ok', montant: 5, categorie: 'Volants', mode: 'virement' }, '2026-11-24').errors.length, 0);
assert.ok(K.validateOp({ date: '2026-10-05', sens: 'depense', libelle: 'ok', montant: 5, categorie: 'Volants', mode: 'bitcoin' }, '2026-11-24').errors.length > 0);
// CSV
assert.ok(K.recapCsv(st, '2026/2027').indexOf('Adhésions;50') >= 0, 'csv adhésions');

// banque : solde de départ, dépôt d'espèces, vu sur le relevé (montants inventés)
assert.strictEqual(K.banque(st, '2026-12-31'), null, 'pas de solde de départ : pas de solde en banque');
assert.strictEqual(ctx.soldeBanque_(by, '2026-12-31'), '');
var evb = events.concat([
  ev('depart', 'banque', { date: '2025-08-31', montant: 1000 }, false, '2026-12-01T10:00:00Z'),
  ev('transfert', 't1', { date: '2026-10-25', montant: 30, verifie: false }, false, '2026-12-01T11:00:00Z')
]);
var sb = K.computeState(evb), byb = ctx.donneesDepuis_(evb);
// 1000 − 100 (salle) = 900 ; − 95,8 + 50 (Marie) + 50 (chèque Luc) + 30 (dépôt) = 934,2 ; les espèces et chèques en attente ne comptent pas
assert.strictEqual(K.banque(sb, '2026-08-31'), 900); assert.strictEqual(K.banque(sb, '2026-12-31'), 934.2);
['2025-08-31', '2026-08-31', '2026-09-12', '2026-10-24', '2026-10-25', '2026-12-31'].forEach(function (d) { assert.strictEqual(ctx.soldeBanque_(byb, d), K.banque(sb, d), 'banque appli = Sheet au ' + d); });
assert.strictEqual(K.caisse(sb, '2026-12-31').solde, 12.5, 'le dépôt sort de la caisse');
assert.deepStrictEqual(K.totals(sb, '2026/2027'), K.totals(st, '2026/2027'), 'un dépôt n\'est ni une recette ni une dépense');
assert.ok(K.saisonsFrom(evb, '2026-12-23').indexOf('2024/2025') < 0, 'la date du solde de départ n\'ouvre pas de saison');
assert.strictEqual(K.mergeEvents([], evb).length, evb.length, 'les nouvelles fiches passent la fusion');
assert.ok(K.recapCsv(sb, '2026/2027', '2026-12-23').indexOf('Solde en banque au 23/12/2026;934,2') >= 0);
// achat débité avant le solde de départ mais rattaché à la saison : compté dans la saison, pas une seconde fois en banque
var eva = evb.concat([ev('op', 'av', { date: '2025-08-23', saison: '2025/2026', sens: 'depense', libelle: 'Volants d\'août', montant: 70, categorie: 'Volants', mode: 'chèque', pointe: true, verifie: true })]);
var sa = K.computeState(eva), ba = ctx.donneesDepuis_(eva);
assert.strictEqual(K.totals(sa, '2025/2026').depenses, 170); assert.strictEqual(ctx.sommeCategorie_(ba, 'Volants', '2025/2026', false), 70);
assert.strictEqual(K.banque(sa, '2026-12-31'), 934.2); assert.strictEqual(ctx.soldeBanque_(ba, '2026-12-31'), 934.2);
assert.ok(K.saisonsFrom(eva, '2026-12-23').indexOf('2024/2025') < 0); assert.strictEqual(K.opData(sa.ops[0]).saison, '2025/2026');
// comparaison avec un relevé
var cr = K.comparerReleve(sb, { date: '2026-12-31', montant: 934.2 });
assert.strictEqual(cr.ecart, 0); assert.strictEqual(cr.aCocher.length, 5, 'à cocher : salle, tubes, Marie, Luc, dépôt');
cr = K.comparerReleve(sb, { date: '2026-12-31', montant: 1030 });
assert.strictEqual(cr.ecart, 95.8); assert.deepStrictEqual(cr.pistes.map(function (o) { return o.id; }), ['a']);
// « vu sur le relevé » survit à une modification
assert.strictEqual(K.opData({ verifie: true }).verifie, true); assert.strictEqual(K.membreData({ verifie: true }).verifie, true);
// doublons : deux cotisations le même jour ne comptent pas, une recette saisie en plus d'une cotisation oui
var o1 = { id: '1', sens: 'recette', montant: 50, date: '2026-10-05', auto: true }, o2 = Object.assign({}, o1, { id: '2' }), o3 = { id: '3', sens: 'recette', montant: 50, date: '2026-10-07' };
assert.deepStrictEqual(K.doublons([o1, o2]), {});
assert.deepStrictEqual(Object.keys(K.doublons([o1, o3])), ['1', '3']);
assert.deepStrictEqual(K.doublons([o1, Object.assign({}, o3, { date: '2026-10-09' })]), {}, 'plus de 3 jours');
assert.deepStrictEqual(K.doublons([Object.assign({ verifie: true }, o1), Object.assign({ verifie: true }, o3)]), {}, 'vus tous les deux sur le relevé');

// stats : les mois, les catégories et la comparaison retombent sur les totaux du Bilan du Sheet, pour chaque saison
function plus(l, c) { return Math.round(l.reduce(function (t, x) { return t + x[c]; }, 0) * 100) / 100; }
['2025/2026', '2026/2027'].forEach(function (s) {
  var bs = bilan.filter(function (x) { return x.saison === s; })[0], pm = K.parMois(sb, s, '2026-12-23'), cs = K.parCategorie(sb, s);
  assert.strictEqual(plus(pm, 'recettes'), Math.round(bs.recettes * 100) / 100, 'mois, recettes ' + s); assert.strictEqual(plus(pm, 'depenses'), Math.round(bs.depenses * 100) / 100, 'mois, dépenses ' + s);
  ['recettes', 'depenses'].forEach(function (c) { assert.strictEqual(plus(Object.keys(cs[c]).map(function (k) { return { v: cs[c][k] }; }), 'v'), Math.round(bs[c] * 100) / 100, 'catégories ' + c + ' ' + s); });
});
var pm = K.parMois(sb, '2026/2027', '2026-12-23');
assert.deepStrictEqual(pm.map(function (x) { return x.mois; }), ['2026-09', '2026-10', '2026-11', '2026-12']);
assert.strictEqual(pm[3].banque, 934.2); assert.strictEqual(K.parMois(sb, '2025/2026', '2026-12-23').length, 12);
var tot = K.computeState([ev('membre', 'tot', { prenom: 'Zoé', saison: '2026/2027', paye: true, montant: 50, mode: 'virement', date: '2026-08-28' })]);
assert.deepStrictEqual(K.parMois(tot, '2026/2027', '2026-09-15').map(function (x) { return [x.mois, x.recettes]; }), [['2026-08', 50], ['2026-09', 0]], 'cotisation payée avant la saison');
var av = K.memeDateAvant(sb, '2026/2027', '2026-12-23');
assert.strictEqual(av.date, '2025-12-23'); assert.strictEqual(av.aDate.depenses, 0); assert.strictEqual(av.entiere.depenses, 100);
assert.strictEqual(K.memeDateAvant(sb, '2025/2026', '2026-08-31'), null);

// filtres, recherche et historique des corrections
var ops27 = st.ops.filter(function (o) { return K.inSaison(o, '2026/2027'); });
function ids(f) { return K.filtrer(ops27, f).map(function (o) { return o.id; }).sort().join(); }
assert.strictEqual(ids({ q: 'CHEQUE' }), 'b,c1,c2,m-m1', 'recherche sans accent ni majuscule');
assert.strictEqual(ids({ q: '95,80' }), 'a');
assert.strictEqual(ids({ q: 'en attente' }), 'b,c2');
assert.strictEqual(ids({ q: 'octobre 2026', sens: 'depense' }), 'a,d');
assert.strictEqual(ids({ mode: 'espèces', sens: 'recette' }), 'c,e1');
assert.strictEqual(ids({ categorie: 'Volants' }), 'a');
assert.strictEqual(K.somme(ops27), K.totals(st, '2026/2027').resultat, 'la somme affichée sans filtre = le résultat');
var h = K.corrections([
  ev('op', 'z', { date: '2026-10-05', sens: 'recette', libelle: 'Don', montant: 5, categorie: 'x', mode: 'virement', pointe: true }, false, '2026-10-05T10:00:00Z'),
  ev('op', 'z', { date: '2026-10-05', sens: 'recette', libelle: 'Don', montant: 5.5, categorie: 'x', mode: 'chèque', pointe: true }, false, '2026-10-06T10:00:00Z')
], 'op', 'z');
assert.deepStrictEqual(h.map(function (x) { return x.texte; }), ['montant : 5 € → 5,5 €, mode : virement → chèque', 'Saisie']);

// fenêtre des jours sans séance (core.js)
var C = require('./core.js').Core;
var m = C.missingSessionDates([{ date: '2025-10-06' }], [], '2026-11-24');
assert.ok(m.length <= 12 && m.every(function (d) { return d >= '2026-10-13'; }), 'jours manquants limités aux 6 dernières semaines');
assert.strictEqual(C.saisonOf('2026-08-31'), '2025/2026');
assert.strictEqual(C.saisonOf('2026-09-01'), '2026/2027');
// jours à régler, créneaux et moyennes par jour (23/12/2026 = mercredi, 21/12 = lundi)
var se = [{ date: '2026-12-11', players: 16 }, { date: '2026-12-14', players: 10 }, { date: '2026-12-16', players: 6 }];
assert.deepStrictEqual(C.joursARegler(se, [{ date: '2026-12-18' }], '2026-12-23'), ['2026-12-21']);
assert.deepStrictEqual(C.joursARegler(se, [], '2026-12-21'), ['2026-12-21', '2026-12-18'], 'aujourd\'hui proposé un jour de séance');
assert.deepStrictEqual(C.joursARegler(se.concat([{ date: '2026-12-21', players: 9 }]), [], '2026-12-21'), ['2026-12-18']);
assert.deepStrictEqual(C.derniersCreneaux('2026-12-23', 3), ['2026-12-21', '2026-12-18', '2026-12-14']);
assert.strictEqual(C.prochainCreneau('2026-12-23'), '2026-12-25');
assert.deepStrictEqual(C.moyenneParJour(se), { lundi: 10, vendredi: 16, autres: 6 });
console.log('Tous les tests passent.');
