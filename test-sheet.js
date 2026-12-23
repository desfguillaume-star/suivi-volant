/* Test du script du Sheet (Code.gs) de bout en bout, avec un faux Google Sheet en mémoire.
   Lancer : node test-sheet.js */
'use strict';
var fs = require('fs'), vm = require('vm'), assert = require('assert');

/* Faux classeur : garde les valeurs, ignore la mise en forme. */
function fauxGoogle() {
  var sheets = {};
  function plage(sh, r, c, nr, nc) {
    var p = new Proxy({
      getValues: function () { var o = []; for (var i = 0; i < nr; i++) { o.push([]); for (var j = 0; j < nc; j++) { var l = sh.cells[r - 1 + i]; o[i].push(l && l[c - 1 + j] !== undefined ? l[c - 1 + j] : ''); } } return o; },
      setValues: function (v) {
        assert.strictEqual(v.length, nr, sh.nom + ' : nombre de lignes');
        v.forEach(function (l, i) { assert.strictEqual(l.length, nc, sh.nom + ' : nombre de colonnes'); var x = sh.cells[r - 1 + i] = sh.cells[r - 1 + i] || []; l.forEach(function (y, j) { x[c - 1 + j] = y; }); });
        return p;
      },
      setValue: function (v) { return p.setValues([[v]]); }
    }, { get: function (t, k) { return t[k] || function () { return p; }; } });
    return p;
  }
  function feuille(nom) {
    var sh = { nom: nom, cells: [] };
    return new Proxy({
      sh: sh, getName: function () { return nom; }, getLastRow: function () { return sh.cells.length; }, getFilter: function () { return null; }, clear: function () { sh.cells = []; },
      getRange: function (a, b, c, d) { return typeof a === 'string' ? plage({ cells: [] }, 1, 1, 1, 1) : plage(sh, a, b, c || 1, d || 1); }
    }, { get: function (t, k) { return t[k] || function () {}; } });
  }
  var ss = {
    getSheetByName: function (n) { return sheets[n] || null; }, insertSheet: function (n) { return sheets[n] = feuille(n); }, getSheets: function () { return Object.keys(sheets).map(function (k) { return sheets[k]; }); },
    deleteSheet: function (s) { delete sheets[s.getName()]; }, moveActiveSheet: function () {}, getId: function () { return 'x'; }
  };
  var ctx = {
    Logger: { log: function (m) { throw new Error(m); } }, SpreadsheetApp: { getActive: function () { return ss; }, flush: function () {} },
    LockService: { getScriptLock: function () { return { waitLock: function () {}, releaseLock: function () {} }; } }, Utilities: { formatDate: function () { return 'date'; } },
    ContentService: { MimeType: {}, createTextOutput: function (t) { return { setMimeType: function () { return t; } }; } }
  };
  vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(__dirname + '/Code.gs', 'utf8').replace("CODE_SECRET = 'CHANGEZ-MOI'", "CODE_SECRET = 'x'"), ctx);
  return {
    ctx: ctx, feuilles: function () { return Object.keys(sheets); }, lire: function (n) { return sheets[n].sh.cells; },
    post: function (events) { return JSON.parse(ctx.doPost({ postData: { contents: JSON.stringify({ token: 'x', events: events }) } })); },
    get: function () { return JSON.parse(ctx.doGet({ parameter: { token: 'x' } })); }
  };
}
module.exports = fauxGoogle;
if (require.main !== module) return;

var g = fauxGoogle();
var op = { date: '2026-10-05', sens: 'recette', libelle: 'Don', montant: 30, categorie: 'Divers recettes', mode: 'virement', pointe: true };
var r = g.post([
  { id: '1', ts: '2026-10-05T10:00:00Z', kind: 'op', key: 'a', data: op },
  { id: '2', ts: '2026-10-05T11:00:00Z', kind: 'membre', key: 'm', data: { prenom: 'Marie B.', saison: '2026/2027', paye: true, montant: 50, mode: 'virement', date: '2026-10-05' } },
  { id: '3', ts: '2026-10-05T12:00:00Z', type: 'session', sid: 's', date: '2026-10-05', players: 12, tubes: 0 }
]);
assert.deepStrictEqual(r.ids, ['1', '2', '3']);
// un virement corrigé en chèque : le Sheet suit, le journal garde les deux versions
g.post([{ id: '4', ts: '2026-10-06T10:00:00Z', kind: 'op', key: 'a', data: Object.assign({}, op, { mode: 'chèque' }) }]);
var c = g.lire('Compta 2026-2027');
assert.strictEqual(c.length, 3); assert.strictEqual(c[1][3], 'chèque'); assert.strictEqual(c[2][7], 80);
assert.strictEqual(g.get().compta.length, 3); assert.strictEqual(g.get().events.length, 1);
assert.ok(g.lire('Bilan').some(function (l) { return l[0] === '2026/2027' && l[1] === 80 && l[2] === 0; }), 'bilan');
// banque : dépôt d'espèces, colonnes « Solde en banque » et « Vu sur le relevé », saison suivante refaite
assert.strictEqual(r.version, 4); assert.strictEqual(g.get().version, 4);
assert.strictEqual(c[1][8], '', 'pas de solde de départ : colonne vide');
g.post([
  { id: '5', ts: '2026-10-07T10:00:00Z', kind: 'depart', key: 'banque', data: { date: '2025-08-31', montant: 1000 } },
  { id: '6', ts: '2026-10-07T10:00:00Z', kind: 'transfert', key: 't', data: { date: '2026-10-08', montant: 20, verifie: true } },
  { id: '7', ts: '2026-10-07T10:00:00Z', kind: 'releve', key: 'r-2026-10-31', data: { date: '2026-10-31', montant: 1100 } }
]);
c = g.lire('Compta 2026-2027');
assert.strictEqual(c.length, 4);
assert.deepStrictEqual(c.slice(1).map(function (l) { return [l[7], l[8], l[9]]; }), [[30, 1030, 'non'], [80, 1080, 'non'], [80, 1100, 'oui']]);
// une dépense de la saison passée change le solde en banque de la saison en cours
g.post([{ id: '8', ts: '2026-10-08T10:00:00Z', kind: 'op', key: 'b', data: { date: '2026-03-01', sens: 'depense', libelle: 'Salle', montant: 100, categorie: 'Location de salle', mode: 'virement', pointe: true } }]);
assert.strictEqual(g.lire('Compta 2026-2027')[3][8], 1000); assert.strictEqual(g.lire('Compta 2025-2026')[1][8], 900);
assert.ok(g.lire('Bilan').some(function (l) { return l[0] === '2025/2026' && l[5] === 900; }), 'banque en fin de saison');
// une opération qui change de saison quitte l'ancienne feuille
g.post([{ id: '9', ts: '2026-10-09T10:00:00Z', kind: 'op', key: 'b', data: { date: '2026-09-01', sens: 'depense', libelle: 'Salle', montant: 100, categorie: 'Location de salle', mode: 'virement', pointe: true } }]);
assert.strictEqual(g.lire('Compta 2026-2027').length, 5); assert.ok(g.feuilles().indexOf('Compta 2025-2026') < 0 || g.lire('Compta 2025-2026').length === 1);
assert.strictEqual(g.get().compta.length, 8);
// cotisation payée avant la rentrée, et cotisation sans date : solde en banque juste, feuilles reconstruites
g = fauxGoogle();
function dep(date, montant) { return { date: date, sens: 'depense', libelle: 'Achat', montant: montant, categorie: 'Volants', mode: 'virement', pointe: true }; }
r = g.post([
  { id: '1', ts: '2026-10-01T10:00:00Z', kind: 'depart', key: 'banque', data: { date: '2025-08-31', montant: 1000 } },
  { id: '2', ts: '2026-10-01T10:00:00Z', kind: 'membre', key: 'm1', data: { prenom: 'Zoé', saison: '2026/2027', paye: true, montant: 50, mode: 'virement', date: '2026-08-20' } },
  { id: '3', ts: '2026-10-01T10:00:00Z', kind: 'op', key: 'a', data: dep('2026-08-28', 100) },
  { id: '4', ts: '2026-10-01T10:00:00Z', kind: 'membre', key: 'm2', data: { prenom: 'Léo', saison: '2026/2027', paye: true, montant: 50, mode: 'virement', date: '' } },
  { id: '5', ts: '2026-10-01T10:00:00Z', kind: 'op', key: 'b', data: dep('2026-09-10', 10) }
]);
assert.ok(r.ok, 'reconstruction');
assert.deepStrictEqual(g.lire('Compta 2026-2027').slice(1).map(function (l) { return l[8]; }), [1050, 1000, 990]);
assert.deepStrictEqual(g.lire('Compta 2025-2026').slice(1).map(function (l) { return l[8]; }), [950]);
// solde de départ avancé : colonne vide avant, juste après
g.post([{ id: '6', ts: '2026-10-02T10:00:00Z', kind: 'depart', key: 'banque', data: { date: '2026-08-31', montant: 500 } }]);
assert.deepStrictEqual(g.lire('Compta 2026-2027').slice(1).map(function (l) { return [l[8], l[9]]; }), [['', ''], [550, 'non'], [540, 'non']]);
assert.deepStrictEqual(g.lire('Compta 2025-2026').slice(1).map(function (l) { return [l[8], l[9]]; }), [['', '']]);
console.log('Sheet : tous les tests passent.');
