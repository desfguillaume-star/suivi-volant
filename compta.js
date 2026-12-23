(function () {
  'use strict';
  var K = window.ComptaCore, UI = window.UI;
  var esc = UI.esc, today = UI.today, toast = UI.toast, plur = UI.plur;
  var $ = function (id) { return document.getElementById(id); };
  var ready = false, db = null, events = [], cfg = { url: '', token: '' }, syncing = false, syncTimer = null;
  var showPaid = false, F = { sens: '', mode: '', categorie: '', q: '' };   // filtres de la liste des opérations

  /* ---------- utilitaires ---------- */
  function eur(n) { return (n == null || isNaN(n)) ? '–' : Number(n).toLocaleString('fr-FR', { style: 'currency', currency: 'EUR' }); }
  function signe(n) { return (n < -0.004 ? '−' : n > 0.004 ? '+' : '') + eur(Math.abs(n)); }
  function jour(iso) { return iso.slice(8) + '/' + iso.slice(5, 7); }
  function fmtDate(iso) { return jour(iso) + '/' + iso.slice(0, 4); }
  function newId() { return 'c-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 7); }

  /* ---------- stockage séparé de celui des volants ---------- */
  function idbOpen() {
    return new Promise(function (res) {
      try {
        var r = indexedDB.open('compta', 1);
        r.onupgradeneeded = function () { r.result.createObjectStore('events', { keyPath: 'id' }); };
        r.onsuccess = function () { res(r.result); }; r.onerror = r.onblocked = function () { res(null); };
      } catch (e) { res(null); }
    });
  }
  function idbAll() {
    return new Promise(function (res) {
      if (!db) return res([]);
      try { var q = db.transaction('events', 'readonly').objectStore('events').getAll(); q.onsuccess = function () { res(q.result || []); }; q.onerror = function () { res([]); }; }
      catch (e) { res([]); }
    });
  }
  function idbPut(list) {
    return new Promise(function (res) {
      if (!db || !list.length) return res(!db ? false : true);
      try {
        var tx = db.transaction('events', 'readwrite'), st = tx.objectStore('events');
        list.forEach(function (e) { st.put(e); });
        tx.oncomplete = function () { res(true); }; tx.onerror = tx.onabort = function () { res(false); };
      } catch (e) { res(false); }
    });
  }
  function mirrorSave() { try { localStorage.setItem('compta-mirror', JSON.stringify(events)); } catch (e) {} }
  function mirrorLoad() { try { return JSON.parse(localStorage.getItem('compta-mirror') || '[]'); } catch (e) { return []; } }
  /* Une seule configuration pour toute l'appli : celle des volants (adresse + code secret). */
  function cfgLoad() { try { var c = JSON.parse(localStorage.getItem('volants-cfg') || '{}'); cfg.url = c.url || ''; cfg.token = c.token || ''; } catch (e) {} }

  function record(kind, key, data, deleted) {
    var ev = { id: newId(), ts: new Date().toISOString(), kind: kind, key: key, data: data, deleted: !!deleted, synced: false };
    events.push(ev); mirrorSave();
    idbPut([ev]).then(function (ok) { if (!ok) toast('Stockage de secours uniquement'); });
    render(); scheduleSync(1500);
    return ev;
  }

  /* ---------- synchro avec le Sheet de la compta ---------- */
  function scheduleSync(ms) { clearTimeout(syncTimer); syncTimer = setTimeout(sync, ms); }
  function sync() {
    cfgLoad();
    if (!cfg.url || !cfg.token || syncing) return Promise.resolve({ ok: false, reason: 'config' });
    syncing = true; renderSync();
    var pend = events.filter(function (e) { return !e.synced; });
    var body = JSON.stringify({ token: cfg.token, events: pend.map(function (e) { return { id: e.id, ts: e.ts, kind: e.kind, key: e.key, data: e.data, deleted: e.deleted }; }) });
    return fetch(cfg.url, { method: 'POST', headers: { 'Content-Type': 'text/plain;charset=utf-8' }, body: body, redirect: 'follow' })
      .then(function (r) { return r.json(); })
      .then(function (r) {
        if (!r || !r.ok) throw new Error(r && r.error === 'token' ? 'Code d\'accès incorrect.' : 'Réponse inattendue.');
        var ok = {}; (r.ids || []).forEach(function (id) { ok[id] = true; });
        var changed = [];
        events.forEach(function (e) { if (!e.synced && ok[e.id]) { e.synced = true; changed.push(e); } });
        mirrorSave(); return idbPut(changed);
      })
      .then(pull)
      .then(function () { return { ok: true }; })
      .catch(function (err) { return { ok: false, reason: String((err && err.message) || err) }; })
      .then(function (res) { syncing = false; renderSync(); return res; });
  }
  /* Le Sheet est la référence : on récupère tout ce que le téléphone n'a pas. */
  function pull() {
    return fetch(cfg.url + (cfg.url.indexOf('?') < 0 ? '?' : '&') + 'token=' + encodeURIComponent(cfg.token), { redirect: 'follow' })
      .then(function (r) { return r.json(); })
      .then(function (r) {
        if (!r || !r.ok) throw new Error('Lecture du Sheet impossible.');
        var added = K.mergeEvents(events, r.compta || []);
        if (!added.length) return;
        added.forEach(function (e) { e.synced = true; events.push(e); });
        mirrorSave(); render();
        return idbPut(added);
      });
  }

  function renderSync() {
    var pend = events.filter(function (e) { return !e.synced; }).length, txt, warn = false;
    if (!cfg.url || !cfg.token) { txt = 'À configurer'; warn = true; }
    else if (syncing) txt = 'Synchronisation…';
    else if (pend) { txt = pend + ' à envoyer'; warn = true; }
    else txt = 'Sauvegardé';
    $('cptSync').textContent = txt; $('cptSyncR').classList.toggle('warn', warn);
  }

  /* ---------- données dérivées ---------- */
  function state() { return K.computeState(events); }
  function currentSeason() { return UI.season || K.saisonOf(today()); }
  function valeur(o) { return o.sens === 'recette' ? o.montant : -o.montant; }
  function find(list, id) { return list.filter(function (x) { return x.id === id; })[0]; }
  var MOIS = ['Janvier', 'Février', 'Mars', 'Avril', 'Mai', 'Juin', 'Juillet', 'Août', 'Septembre', 'Octobre', 'Novembre', 'Décembre'];
  function nomMois(k) { return MOIS[Number(k.slice(5, 7)) - 1] + ' ' + k.slice(0, 4); }

  /* ---------- rendu ---------- */
  function opRow(o) {
    var att = K.enAttente(o);
    return '<button type="button" class="row' + (att ? ' chk' : '') + '" data-op="' + esc(o.id) + '"><span class="ic">' + UI.icon(o.mode) + '</span>' +
      '<span><span class="t">' + esc(o.libelle) + '</span><span class="s">' + jour(o.date) + ', ' + esc(o.mode || '') + (att ? ' en attente' : '') + '</span></span>' +
      '<span class="a' + (o.sens === 'recette' ? ' in' : '') + '">' + signe(valeur(o)) + '</span></button>';
  }

  function render() {
    if (!ready || UI.tab !== 'compta') return;
    var s = UI.refreshSeasons(), st = state(), view = mod.view;
    var ops = st.ops.filter(function (o) { return K.inSaison(o, s); }).reverse();
    $('heroCompta').innerHTML = view === 'home' ? heroHome(st, s) : '<h1>' + (view === 'ops' ? 'Opérations' : 'Stats') + '</h1>';
    if (view === 'home') renderHome(st, s, ops);
    else if (view === 'ops') renderOps(ops);
    else renderStats(st, s);
  }

  function heroHome(st, s) {
    return '<div class="hero-big"><div class="l">Résultat de la saison</div><div class="v">' + signe(K.totals(st, s).resultat) + '</div></div>';
  }

  function renderHome(st, s, ops) {
    var t = K.totals(st, s), max = Math.max(t.recettes, t.depenses, 1), fin = K.saisonBounds(s).fin;
    var c = K.caisse(st, fin < today() ? fin : today()), mem = K.membresSaison(st, s);
    function flux(id, v, sg) { var b = $(id); b.querySelector('b').textContent = (v ? sg : '') + eur(v); b.querySelector('i').style.width = v / max * 100 + '%'; }
    flux('cptRec', t.recettes, '+'); flux('cptDep', t.depenses, '−');
    var nAtt = ops.filter(K.enAttente).length;
    $('cptAlerts').innerHTML = nAtt ? '<button type="button" class="line alert" data-alert="attente"><span>' + (nAtt > 1 ? nAtt + ' chèques à encaisser' : '1 chèque à encaisser') + '</span><b>' + eur(t.chequesAttente) + '</b></button>' : '';
    $('cptCaisse').querySelector('b').textContent = eur(c.solde);
    $('cptLast').innerHTML = ops.slice(0, 3).map(opRow).join('') || '<p class="empty" style="margin:8px 0 14px">Aucune opération cette saison. Touchez + pour commencer.</p>';
    renderMembres(st, s, mem);
    renderSync();
  }

  function renderMembres(st, s, mem) {
    var mm = st.membres.filter(function (m) { return m.saison === s; });
    var du = mm.filter(function (m) { return !m.paye; }), ok = mm.filter(function (m) { return m.paye; }), rec = K.aReconduire(st, s);
    $('cptMbN').textContent = mem.total ? mem.payes + ' sur ' + mem.total + ' à jour' : 'aucun';
    $('cptMembres').innerHTML =
      (du.length ? '<p class="note" style="margin:0">Cotisations à recevoir</p>' + du.map(function (m) {
        return '<div class="mb"><button type="button" data-mb="' + esc(m.id) + '">' + esc(m.prenom) + '</button><button type="button" class="pill" data-pay="' + esc(m.id) + '" aria-label="' + esc(m.prenom) + ' a payé">A payé</button></div>';
      }).join('') : (mm.length ? '<p class="note" style="margin:0">Tous les membres sont à jour.</p>' : '')) +
      (ok.length ? '<button type="button" class="link" id="cptPaid" aria-expanded="' + showPaid + '">' + (showPaid ? 'Masquer' : 'Voir') + ' ' + (ok.length > 1 ? 'les ' + ok.length + ' membres' : 'le membre') + ' à jour</button>' : '') +
      (showPaid ? ok.map(function (m) {
        return '<div class="mb"><button type="button" data-mb="' + esc(m.id) + '">' + esc(m.prenom) + '</button><span class="s">' + eur(m.montant) + ', ' + esc(m.mode || '') + (m.date ? ', ' + jour(m.date) : '') + '</span></div>';
      }).join('') : '');
    $('cptReconduire').hidden = !rec.length;
    $('cptReconduire').textContent = 'Reconduire ' + plur(rec.length, 'membre') + ' de la saison précédente';
  }

  function renderOps(ops) {
    $('cptFilters').innerHTML = [['', 'Tout'], ['recette', 'Recettes'], ['depense', 'Dépenses']].map(function (f) {
      return '<button type="button" data-f="' + f[0] + '" aria-pressed="' + (F.sens === f[0]) + '">' + f[1] + '</button>';
    }).join('');
    function options(id, tout, liste, val) {
      $(id).innerHTML = '<option value="">' + tout + '</option>' + liste.map(function (x) { return '<option' + (x === val ? ' selected' : '') + '>' + esc(x) + '</option>'; }).join('');
    }
    var cats = K.CATEGORIES_RECETTES.concat(K.CATEGORIES_DEPENSES);
    ops.forEach(function (o) { if (cats.indexOf(o.categorie) < 0) cats.push(o.categorie); });
    options('cptFMode', 'Tous les modes', K.MODES, F.mode); options('cptFCat', 'Toutes catégories', cats, F.categorie);
    if (F.mode || F.categorie) { $('cptMoreBox').hidden = false; $('cptMore').setAttribute('data-on', ''); } else $('cptMore').removeAttribute('data-on');
    $('cptMore').setAttribute('aria-expanded', String(!$('cptMoreBox').hidden));
    if (document.activeElement !== $('cptQ')) $('cptQ').value = F.q;

    var vus = K.filtrer(ops, F), mois = [];
    $('cptNb').textContent = plur(vus.length, 'opération'); $('cptSum').textContent = signe(K.somme(vus));
    vus.forEach(function (o) { var k = o.date.slice(0, 7); if (mois.indexOf(k) < 0) mois.push(k); });
    $('cptOps').innerHTML = mois.map(function (k) {
      var l = vus.filter(function (o) { return o.date.slice(0, 7) === k; });
      return '<div class="grp"><h2>' + nomMois(k) + '</h2><span>' + signe(K.somme(l)) + '</span></div>' + l.map(opRow).join('');
    }).join('') || '<p class="empty">' + (ops.length ? 'Aucune opération ne correspond. Changez de filtre ou effacez la recherche.' : 'Aucune opération cette saison.') + '</p>';
  }

  function renderStats(st, s) {
    var cats = K.parCategorie(st, s);
    function bloc(titre, obj, cls) {
      var cles = Object.keys(obj).sort(function (a, b) { return obj[b] - obj[a]; }), tot = cles.reduce(function (t, c) { return t + obj[c]; }, 0) || 1;
      return '<h2 class="st">' + titre + '</h2>' + (cles.map(function (c) {
        return '<div class="cat ' + cls + '"><span><span>' + esc(c) + '</span><b>' + eur(obj[c]) + '</b></span><i><i style="width:' + Math.max(1, obj[c] / tot * 100) + '%"></i></i></div>';
      }).join('') || '<p class="note">Rien cette saison.</p>');
    }
    $('cptStats').innerHTML = bloc('Où va l\'argent', cats.depenses, 'out') + bloc('D\'où vient l\'argent', cats.recettes, 'in');
  }

  /* ---------- fiches ---------- */
  function lireMontant(v) { v = String(v).replace(/[\s€]/g, '').replace(',', '.'); return v === '' ? NaN : Math.round(Number(v) * 100) / 100; }
  function ecrireMontant(n) { return Number(n) > 0 ? Number(n).toFixed(2).replace('.', ',') : ''; }
  var MODES_BTN = K.MODES.map(function (m) { return [m, m.charAt(0).toUpperCase() + m.slice(1), m]; });
  function champMontant(label, v) {
    return '<label class="amt-l" for="shAmt">' + label + '</label><input id="shAmt" class="amt" inputmode="decimal" autocomplete="off" placeholder="0,00" value="' + ecrireMontant(v) + '">';
  }
  function champDate(v) { return '<div><label class="lab" for="shDate">Date</label><input id="shDate" class="f" type="date" value="' + esc(v) + '"></div>'; }
  function champCoche(id, label, on) { return '<label class="check" id="' + id + 'L"><span>' + label + '</span><input type="checkbox" id="' + id + '"' + (on ? ' checked' : '') + '></label>'; }
  var FIN = '<div class="err" id="shErr" aria-live="polite"></div><button type="submit" class="save">Enregistrer</button>';
  function erreurs(list) { $('shErr').innerHTML = list.map(esc).join('<br>'); if (list.length) $('shErr').scrollIntoView({ block: 'nearest' }); return list.length > 0; }
  function histo(kind, key) {
    var l = K.corrections(events, kind, key);
    return l.length < 2 ? '' : '<details class="histo"><summary>' + plur(l.length - 1, 'correction') + '</summary>' + l.map(function (c) {
      return '<p>' + new Date(c.ts).toLocaleString('fr-FR', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' }) + ' : ' + esc(c.texte) + '</p>';
    }).join('') + '</details>';
  }
  function onSubmit(fn) { $('shForm').addEventListener('submit', function (e) { e.preventDefault(); fn(); }); }

  /* Écrit une opération modifiée. Une ancienne fiche « chèque » ou « espèces » est remplacée par une opération. */
  function ecrireOp(o, data) {
    var key = o.id;
    if (o.legacy) { record(o.legacy, o.id, { date: o.date }, true); key = newId(); }
    record('op', key, data);
  }

  /* Ajouter ou modifier une recette ou une dépense. */
  function opSheet(o) {
    UI.sheet(o ? 'Modifier' : 'Ajouter',
      '<form id="shForm" novalidate autocomplete="off"><div class="seg" id="shSens">' + UI.buttons([['depense', 'Dépense'], ['recette', 'Recette']]) + '</div>' +
      champMontant('Montant en euros', o && o.montant) +
      '<label class="lab" for="shLib" style="margin-top:6px">Description</label><input id="shLib" class="f" maxlength="80" placeholder="Tubes de volants, subvention…" value="' + esc(o ? o.libelle : '') + '">' +
      '<div class="lab">Payé par</div><div class="modes" id="shMode">' + UI.buttons(MODES_BTN) + '</div>' +
      '<div class="pair"><div><label class="lab" for="shCat">Catégorie</label><select id="shCat" class="f"></select></div>' + champDate(o ? o.date : today()) + '</div>' +
      champCoche('shEnc', 'Chèque encaissé', o && o.pointe) + FIN +
      (o ? '<button type="button" class="del" id="shDel">Supprimer</button>' + histo(o.legacy || 'op', o.id) : '') + '</form>');
    function maj() { $('shEncL').hidden = !(sens.get() === 'recette' && mode.get() === 'chèque'); }
    function cats(choisie) {
      var list = (sens.get() === 'recette' ? K.CATEGORIES_RECETTES : K.CATEGORIES_DEPENSES).slice();
      if (choisie && list.indexOf(choisie) < 0) list.push(choisie);   // ancienne catégorie conservée à la modification
      $('shCat').innerHTML = list.map(function (c) { return '<option' + (c === choisie ? ' selected' : '') + '>' + esc(c) + '</option>'; }).join('');
    }
    /* Nouvelle saisie : une dépense part en chèque (l'usage du club) ; pour une recette, le mode est à choisir, pour ne pas se tromper. */
    var sens = UI.choice($('shSens'), function (v) { cats(); if (!o) mode.set(v === 'depense' ? 'chèque' : null); maj(); });
    var mode = UI.choice($('shMode'), maj);
    sens.set(o ? o.sens : 'depense'); mode.set(o ? o.mode : 'chèque'); cats(o && o.categorie); maj();
    if (!o) $('shAmt').focus();
    onSubmit(function () {
      var cheque = sens.get() === 'recette' && mode.get() === 'chèque';
      var d = { date: $('shDate').value, sens: sens.get(), libelle: $('shLib').value.trim(), montant: lireMontant($('shAmt').value), categorie: $('shCat').value, mode: mode.get(), pointe: cheque ? $('shEnc').checked : true };
      if (erreurs(K.validateOp(d, today()).errors)) return;
      UI.closeSheet();
      if (o) ecrireOp(o, d); else record('op', newId(), d);
      toast(o ? 'Opération modifiée' : d.pointe ? 'Opération enregistrée' : 'Chèque enregistré, en attente');
    });
    if (o) UI.confirmTwice($('shDel'), function () {
      UI.closeSheet(); record(o.legacy || 'op', o.id, o.legacy ? { date: o.date } : K.opData(o), true); toast('Opération supprimée');
    });
  }

  /* Ajouter ou modifier un membre et sa cotisation (qui crée la recette « Adhésions »). */
  function membreSheet(m, payer) {
    var s = m ? m.saison : currentSeason(), dejaPaye = !!(m && m.paye);
    UI.sheet(m ? 'Cotisation' : 'Ajouter un membre',
      '<form id="shForm" novalidate autocomplete="off"><label class="lab" for="shNom">Prénom, avec l\'initiale du nom si besoin</label><input id="shNom" class="f" maxlength="24" placeholder="Marie B." value="' + esc(m ? m.prenom : '') + '">' +
      champCoche('shPaye', 'Cotisation ' + s + ' payée', dejaPaye || payer || !m) +
      '<div id="shPaid">' + champMontant('Montant en euros', (m && Number(m.montant)) || K.COTISATION_DEFAUT) +
      '<div class="lab">Payé par</div><div class="modes" id="shMode">' + UI.buttons(MODES_BTN) + '</div>' + champDate(dejaPaye ? m.date || '' : today()) + '</div>' + FIN +
      (m ? '<button type="button" class="del" id="shDel">Supprimer le membre</button>' + histo('membre', m.id) : '') + '</form>');
    var mode = UI.choice($('shMode'));
    if (dejaPaye) mode.set(m.mode);   // nouveau paiement : le mode n'est jamais supposé, il se choisit
    function maj() { $('shPaid').hidden = !$('shPaye').checked; }
    $('shPaye').addEventListener('change', maj); maj();
    if (!m) $('shNom').focus();
    onSubmit(function () {
      var paye = $('shPaye').checked, d = K.membreData(m || { saison: s, mode: 'virement', montant: K.COTISATION_DEFAUT, date: today() });
      d.prenom = $('shNom').value.trim(); d.paye = paye;
      var err = [];
      if (paye) {
        d.montant = lireMontant($('shAmt').value); d.date = $('shDate').value;
        if (mode.get()) d.mode = mode.get(); else err.push('Choisissez le mode de paiement.');
        if (!K.validDate(d.date, today())) err.push('Date invalide (à partir du 01/09/2025, pas dans le futur).');
      }
      if (erreurs(K.validateMembre(d).errors.concat(err))) return;
      UI.closeSheet(); record('membre', m ? m.id : newId(), d);
      toast(!m ? 'Membre ajouté' : paye ? (dejaPaye ? 'Cotisation modifiée' : 'Cotisation enregistrée') : 'Membre modifié');
    });
    if (m) UI.confirmTwice($('shDel'), function () { UI.closeSheet(); record('membre', m.id, K.membreData(m), true); toast('Membre supprimé'); });
  }

  /* Compter la caisse. */
  function caisseSheet() {
    var c = K.caisse(state(), today());
    UI.sheet('Compter la caisse',
      '<form id="shForm" novalidate autocomplete="off"><p class="note" style="margin-top:8px">D\'après l\'appli, il y a ' + eur(c.solde) + ' dans la caisse.' +
      (c.comptage ? ' Dernier comptage : ' + eur(c.comptage.montant) + ' le ' + fmtDate(c.comptage.date) + '.' : '') + ' La caisse repart du montant que vous comptez.</p>' +
      champMontant('Montant compté en euros', 0) + champDate(today()) + FIN + '</form>');
    $('shAmt').focus();
    onSubmit(function () {
      var d = { date: $('shDate').value, montant: lireMontant($('shAmt').value) };
      if (erreurs(K.validateComptage(d, today()).errors)) return;
      UI.closeSheet(); record('comptage', newId(), d); toast('Comptage enregistré');
    });
  }

  function ouvrirOp(id) {
    var st = state(), o = find(st.ops, id); if (!o) return;
    if (o.auto) membreSheet(find(st.membres, id.slice(2))); else opSheet(o);
  }

  /* ---------- actions ---------- */
  function go(view, f) {
    F = Object.assign({ sens: '', mode: '', categorie: '', q: '' }, f); $('cptMoreBox').hidden = true;
    UI.show('compta', view);
  }

  function refiltrer() { render(); $('scroll').scrollTop = 0; }

  function bind() {
    $('tabCompta').addEventListener('click', function (e) {
      var b = e.target.closest('button'); if (!b) return;
      if (b.hasAttribute('data-op')) ouvrirOp(b.getAttribute('data-op'));
      else if (b.hasAttribute('data-mb')) membreSheet(find(state().membres, b.getAttribute('data-mb')));
      else if (b.hasAttribute('data-pay')) membreSheet(find(state().membres, b.getAttribute('data-pay')), true);
      else if (b.hasAttribute('data-alert')) go('ops', { q: 'en attente' });
      else if (b.hasAttribute('data-f')) { F.sens = b.getAttribute('data-f'); if (F.categorie && !K.filtrer(state().ops, { sens: F.sens, categorie: F.categorie }).length) F.categorie = ''; refiltrer(); }
      else if (b.id === 'cptMore') { var box = $('cptMoreBox'); box.hidden = !box.hidden; if (box.hidden) F.mode = F.categorie = ''; refiltrer(); }
      else if (b.id === 'cptPaid') { showPaid = !showPaid; render(); }
    });
    $('cptRec').addEventListener('click', function () { go('ops', { sens: 'recette' }); });
    $('cptDep').addEventListener('click', function () { go('ops', { sens: 'depense' }); });
    $('cptMore').innerHTML = UI.icon('filtre');
    $('cptQ').addEventListener('input', function () { F.q = this.value; refiltrer(); });
    $('cptFMode').addEventListener('change', function () { F.mode = this.value; refiltrer(); });
    $('cptFCat').addEventListener('change', function () { F.categorie = this.value; refiltrer(); });
    $('cptAll').addEventListener('click', function () { go('ops'); });
    $('cptCaisse').addEventListener('click', caisseSheet);
    $('cptAddMb').addEventListener('click', function () { membreSheet(null); });
    $('cptReconduire').addEventListener('click', function () {
      var list = K.aReconduire(state(), currentSeason());
      list.forEach(function (d) { record('membre', newId(), d); });
      toast(plur(list.length, 'membre') + ' à marquer « A payé » au fil de l\'eau');
    });
    $('cptSyncBtn').addEventListener('click', function () {
      sync().then(function (r) { toast(r.ok ? 'Sauvegarde à jour' : r.reason === 'config' ? 'Connexion à régler dans Volants, « Sauvegarde et sécurité »' : 'Échec : ' + r.reason); });
    });
    $('cptExport').addEventListener('click', function () {
      UI.download('compta-sauvegarde-complete-' + today() + '.json', JSON.stringify({ app: 'compta', version: 1, exportedAt: new Date().toISOString(), events: events.map(function (e) { return { id: e.id, ts: e.ts, kind: e.kind, key: e.key, data: e.data, deleted: e.deleted }; }) }, null, 1), 'application/json');
    });
    $('cptCsv').addEventListener('click', function () { UI.download('recap-' + currentSeason().replace('/', '-') + '.csv', '\ufeff' + K.recapCsv(state(), currentSeason()), 'text/csv'); });
    $('cptImport').addEventListener('click', function () { $('cptFile').click(); });
    $('cptFile').addEventListener('change', function () {
      var f = this.files && this.files[0]; if (!f) return;
      var msg = $('cptImportMsg'), rd = new FileReader();
      rd.onload = function () {
        try {
          var j = JSON.parse(rd.result), list = Array.isArray(j) ? j : j.events;
          if (!Array.isArray(list)) throw new Error('format');
          var added = K.mergeEvents(events, list);
          if (!added.length) { msg.textContent = 'Fichier lu : rien de nouveau à importer.'; return; }
          added.forEach(function (e) { e.synced = false; events.push(e); });
          mirrorSave(); render();
          idbPut(added).then(function () { msg.textContent = added.length + ' élément(s) importé(s).'; scheduleSync(500); });
        } catch (err) { msg.textContent = 'Fichier non reconnu : rien n\'a été modifié.'; }
      };
      rd.readAsText(f); this.value = '';
    });
  }

  /* ---------- démarrage ---------- */
  window.addEventListener('online', function () { scheduleSync(500); });
  document.addEventListener('visibilitychange', function () { if (document.visibilityState === 'visible') scheduleSync(800); });
  window.Compta = { sync: function () { return sync(); } };

  var mod = {
    root: 'tabCompta', view: 'home', addLabel: 'Ajouter une opération',
    nav: [['home', 'Accueil', 'home'], ['ops', 'Opérations', 'ops'], ['stats', 'Stats', 'stats']],
    seasons: function () { return K.saisonsFrom(events, today()); },
    render: render, go: go, add: function () { opSheet(null); }, shown: function () { scheduleSync(300); }
  };
  UI.register('compta', mod);

  bind(); cfgLoad();
  idbOpen().then(function (d) { db = d; return idbAll(); }).then(function (fromIdb) {
    events = fromIdb.slice();
    K.mergeEvents(events, mirrorLoad()).forEach(function (e) { events.push(e); });
    events.forEach(function (e) { if (e.synced === undefined) e.synced = false; });
    mirrorSave(); ready = true; render(); UI.refreshSeasons();
    if (cfg.url && cfg.token) scheduleSync(800);
  });
})();
