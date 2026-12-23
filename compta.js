(function () {
  'use strict';
  var K = window.ComptaCore, UI = window.UI;
  var esc = UI.esc, today = UI.today, toast = UI.toast, plur = UI.plur;
  var $ = function (id) { return document.getElementById(id); };
  var ready = false, db = null, events = [], cfg = { url: '', token: '' }, syncing = false, syncTimer = null;
  var showPaid = false, payeur = null, F = { sens: '', mode: '', categorie: '', q: '', averif: false };   // filtres de la liste des opérations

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

  function record(kind, key, data, deleted) { return recordAll([[kind, key, data, deleted]]); }
  /* Plusieurs fiches d'un coup : [[type, clé, données, supprimée], …]. */
  function recordAll(list) {
    var evs = list.map(function (x) { return { id: newId(), ts: new Date().toISOString(), kind: x[0], key: x[1], data: x[2], deleted: !!x[3], synced: false }; });
    evs.forEach(function (e) { events.push(e); });
    mirrorSave();
    idbPut(evs).then(function (ok) { if (!ok) toast('Stockage de secours uniquement'); });
    render(); scheduleSync(1500);
  }

  /* ---------- synchro avec le Sheet de la compta ---------- */
  /* Version de Code.gs, lue dans ses réponses. Un ancien script accuserait réception des nouvelles fiches sans les garder :
     elles attendent donc sur le téléphone que le script soit mis à jour. */
  function scriptVersion() { try { return Number(localStorage.getItem('compta-script')) || 0; } catch (e) { return 0; } }
  function noterVersion(r) {
    var avant = scriptVersion(); try { localStorage.setItem('compta-script', String(r.version || 0)); } catch (e) {}
    if (r.version >= 4 && avant < 4 && events.some(function (e) { return !e.synced; })) scheduleSync(300);
  }
  function retenu(e) { return K.KINDS_V4.indexOf(e.kind) >= 0 && scriptVersion() < 4; }

  function scheduleSync(ms) { clearTimeout(syncTimer); syncTimer = setTimeout(sync, ms); }
  function sync() {
    cfgLoad();
    if (!cfg.url || !cfg.token || syncing) return Promise.resolve({ ok: false, reason: syncing ? 'busy' : 'config' });
    syncing = true; renderSync();
    var pend = events.filter(function (e) { return !e.synced && !retenu(e); });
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
      .then(function (res) {
        syncing = false; renderSync();
        if (res.ok && events.some(function (e) { return !e.synced && !retenu(e); })) scheduleSync(1500);   // saisie faite pendant l'envoi
        return res;
      });
  }
  /* Le Sheet est la référence : on récupère tout ce que le téléphone n'a pas. */
  function pull() {
    return fetch(cfg.url + (cfg.url.indexOf('?') < 0 ? '?' : '&') + 'token=' + encodeURIComponent(cfg.token), { redirect: 'follow' })
      .then(function (r) { return r.json(); })
      .then(function (r) {
        if (!r || !r.ok) throw new Error('Lecture du Sheet impossible.');
        noterVersion(r);
        var added = K.mergeEvents(events, r.compta || []);
        if (!added.length) return;
        added.forEach(function (e) { e.synced = true; events.push(e); });
        mirrorSave(); render();
        return idbPut(added);
      });
  }

  function renderReglages() {
    var d = state().depart; renderSync();
    $('regDepart').querySelector('b').textContent = d ? eur(d.montant) + ' au ' + fmtDate(d.date) : 'À indiquer';
  }
  function renderSync() {
    var pend = events.filter(function (e) { return !e.synced; }).length, txt, warn = false;
    if (!cfg.url || !cfg.token) { txt = 'À configurer'; warn = true; }
    else if (syncing) txt = 'Synchronisation…';
    else if (pend) { txt = pend + ' à envoyer'; warn = true; }
    else txt = 'Sauvegardé';
    $('cptSync').textContent = txt; $('cptSyncR').classList.toggle('warn', warn);
    $('cptScript').hidden = !(cfg.url && cfg.token && events.some(function (e) { return !e.synced && retenu(e); }));
  }

  /* ---------- données dérivées ---------- */
  function state() { return K.computeState(events); }
  function currentSeason() { return UI.season || K.saisonOf(today()); }
  function find(list, id) { return list.filter(function (x) { return x.id === id; })[0]; }
  var MOIS = ['Janvier', 'Février', 'Mars', 'Avril', 'Mai', 'Juin', 'Juillet', 'Août', 'Septembre', 'Octobre', 'Novembre', 'Décembre'];
  function nomMois(k) { return MOIS[Number(k.slice(5, 7)) - 1] + ' ' + k.slice(0, 4); }

  /* ---------- rendu ---------- */
  /* Lignes de la saison, de la plus récente à la plus ancienne : opérations et dépôts d'espèces. */
  function lignesSaison(st, s) {
    return st.ops.concat(st.transferts).filter(function (o) { return K.inSaison(o, s); })
      .sort(function (a, b) { return a.date < b.date ? 1 : a.date > b.date ? -1 : (a.id < b.id ? 1 : -1); });
  }
  /* marques : { verif: afficher « à vérifier », doublons: { id: autre } } */
  function opRow(o, marques) {
    var tr = o.sens === 'transfert', att = K.enAttente(o), notes = [tr ? 'caisse vers banque' : o.mode || ''];
    if (att) notes.push('à encaisser');
    if (marques.verif && K.aVerifier(o)) notes.push('à vérifier');
    if (marques.doublons[o.id]) notes.push('doublon probable');
    return '<button type="button" class="row" data-op="' + esc(o.id) + '"><span><span class="t">' + esc(o.libelle) + '</span><span class="s">' + jour(o.date) + ', ' + esc(notes[0]) + (notes.length > 1 ? '<em>, ' + esc(notes.slice(1).join(', ')) + '</em>' : '') + '</span></span>' +
      '<span class="a' + (o.sens === 'recette' ? ' in' : '') + '">' + (tr ? eur(o.montant) : signe(o.sens === 'recette' ? o.montant : -o.montant)) + '</span></button>';
  }

  function render() {
    if (!ready) return;
    if ($('reglages').open) renderReglages(); else renderSync();
    if (UI.tab !== 'compta') return;
    var s = UI.refreshSeasons(), st = state(), view = mod.view, ops = lignesSaison(st, s);
    var marques = { verif: !!st.depart && F.averif, doublons: K.doublons(ops) };
    if (view === 'membres') renderMembres(st, s, K.membresSaison(st, s));
    else if (view === 'ops') { $('heroCompta').innerHTML = heroArgent(st, s); renderAlertes(st, s, ops, marques); renderOps(st, ops, marques); }
    else renderStats(st, s);
  }
  /* Date d'arrêt des soldes : aujourd'hui, ou la fin de la saison affichée si elle est passée. */
  function arret(s) { var fin = K.saisonBounds(s).fin; return fin < today() ? fin : today(); }

  function heroArgent(st, s) {
    var at = arret(s), b = K.banque(st, at), t = K.totals(st, s);
    function flux(sens, nom, v, sg) { return '<button type="button" data-flux="' + sens + '"><b>' + (v ? sg : '') + eur(v) + '</b>' + nom + '</button>'; }
    return '<svg class="terrain coin" aria-hidden="true" viewBox="-3 -3 140 67"><use href="#terrain"/></svg>' +
      '<div class="q">' + (b == null ? 'Résultat de la saison' : 'En banque' + (at < today() ? ' au ' + fmtDate(at) : '')) + '</div><div class="v">' + (b == null ? signe(t.resultat) : (b < 0 ? '−' : '') + eur(Math.abs(b))) + '</div>' +
      (b == null ? '<button type="button" class="hero-link" id="heroDepart">Indiquer le solde en banque de départ</button>' : '') +
      '<div class="flux">' + flux('recette', 'Recettes', t.recettes, '+') + flux('depense', 'Dépenses', t.depenses, '−') + (b == null ? '' : '<div><b>' + signe(t.resultat) + '</b>Résultat</div>') + '</div>' +
      '<div class="duo"><button type="button" class="save" id="cptAdd">+ Ajouter</button><button type="button" class="save sombre" id="cptCaisse">Caisse ' + eur(K.caisse(st, at).solde) + '</button></div>';
  }

  /* Points à regarder, seulement s'il y en a et quand la liste n'est pas filtrée. */
  function renderAlertes(st, s, ops, marques) {
    var nAtt = ops.filter(K.enAttente).length, nDbl = Object.keys(marques.doublons).length, nVer = st.depart ? ops.filter(K.aVerifier).length : 0;
    var r = st.releves[st.releves.length - 1], cmp = r && (s === UI.saisonEnCours() || s === K.saisonOf(r.date)) && K.comparerReleve(st, r);
    function alerte(id, txt, v) { return '<button type="button" class="soft" data-alert="' + id + '"><span>' + txt + '</span><span>' + v + '</span></button>'; }
    $('cptAlerts').innerHTML = F.sens || F.mode || F.categorie || F.q || F.averif ? '' : (cmp && cmp.ecart ? alerte('releve', 'Écart avec le relevé du ' + fmtDate(cmp.date), signe(cmp.ecart)) : '') +
      (nDbl ? alerte('doublon', 'Doublon probable', 'Voir') : '') +
      (nAtt ? alerte('attente', nAtt > 1 ? nAtt + ' chèques à encaisser' : '1 chèque à encaisser', eur(K.totals(st, s).chequesAttente)) : '') +
      (nVer ? alerte('verif', plur(nVer, 'opération') + ' à vérifier', 'Voir') : '');
  }

  function renderMembres(st, s, mem) {
    var mm = st.membres.filter(function (m) { return m.saison === s; });
    var du = mm.filter(function (m) { return !m.paye; }), ok = mm.filter(function (m) { return m.paye; }), rec = K.aReconduire(st, s);
    $('cptMbN').textContent = mem.payes; $('cptMbT').textContent = 'sur ' + mem.total + ' à jour de cotisation'; $('cptMbJ').style.width = mem.total ? mem.payes / mem.total * 100 + '%' : 0;
    $('cptMembres').innerHTML =
      (du.length ? du.map(function (m) {
        return '<div class="mb"><button type="button" data-mb="' + esc(m.id) + '">' + esc(m.prenom) + '</button><button type="button" class="pill" data-pay="' + esc(m.id) + '" aria-expanded="' + (payeur === m.id) + '" aria-label="' + esc(m.prenom) + ' a payé">A payé</button></div>' +
          (payeur === m.id ? '<div class="payer">' + K.MODES.map(function (x) { return '<button type="button" data-mode="' + x + '">' + x.charAt(0).toUpperCase() + x.slice(1) + '</button>'; }).join('') + '<button type="button" class="link" data-plus>Autre date ou montant</button></div>' : '');
      }).join('') : (mm.length ? '<p class="note" style="margin:0">Tous les membres sont à jour.</p>' : '')) +
      (ok.length ? '<button type="button" class="link" id="cptPaid" aria-expanded="' + showPaid + '">' + (showPaid ? 'Masquer' : 'Voir') + ' ' + (ok.length > 1 ? 'les ' + ok.length + ' membres' : 'le membre') + ' à jour</button>' : '') +
      (showPaid ? ok.map(function (m) {
        return '<div class="mb"><button type="button" data-mb="' + esc(m.id) + '">' + esc(m.prenom) + '</button><span class="s">' + eur(m.montant) + ', ' + esc(m.mode || '') + (m.date ? ', ' + jour(m.date) : '') + '</span></div>';
      }).join('') : '');
    $('cptReconduire').hidden = !rec.length;
    $('cptReconduire').textContent = 'Reconduire ' + plur(rec.length, 'membre') + ' de la saison précédente';
  }

  function renderOps(st, ops, marques) {
    $('cptFilters').innerHTML = [['', 'Tout'], ['recette', 'Recettes'], ['depense', 'Dépenses'], ['verif', 'À vérifier']].map(function (f) {
      return '<button type="button" data-f="' + f[0] + '" aria-pressed="' + ((F.averif ? 'verif' : F.sens) === f[0]) + '">' + f[1] + '</button>';
    }).join('');
    function options(id, tout, liste, val) {
      $(id).innerHTML = '<option value="">' + tout + '</option>' + liste.map(function (x) { return '<option' + (x === val ? ' selected' : '') + '>' + esc(x) + '</option>'; }).join('');
    }
    var cats = K.CATEGORIES_RECETTES.concat(K.CATEGORIES_DEPENSES);
    ops.forEach(function (o) { if (cats.indexOf(o.categorie) < 0) cats.push(o.categorie); });
    options('cptFMode', 'Tous les modes', K.MODES, F.mode); options('cptFCat', 'Toutes catégories', cats, F.categorie);
    $('cptMore').textContent = F.averif ? 'À vérifier' : F.mode || F.categorie ? 'Filtré' : F.sens ? (F.sens === 'recette' ? 'Recettes' : 'Dépenses') : 'Filtrer';
    $('cptMore').toggleAttribute('data-on', !!(F.averif || F.mode || F.categorie || F.sens));
    $('cptMore').setAttribute('aria-expanded', String(!$('cptMoreBox').hidden));
    if (document.activeElement !== $('cptQ')) $('cptQ').value = F.q;

    var vus = K.filtrer(ops.map(function (o) { return marques.doublons[o.id] ? Object.assign({ note: 'doublon probable' }, o) : o; }), F), mois = [];
    $('cptNb').textContent = plur(vus.length, 'opération'); $('cptSum').textContent = signe(K.somme(vus));
    vus.forEach(function (o) { var k = o.date.slice(0, 7); if (mois.indexOf(k) < 0) mois.push(k); });
    $('cptOps').innerHTML = mois.map(function (k) {
      var l = vus.filter(function (o) { return o.date.slice(0, 7) === k; });
      return '<div class="grp"><h2>' + nomMois(k) + '</h2><span>' + signe(K.somme(l)) + '</span></div>' + l.map(function (o) { return opRow(o, marques); }).join('');
    }).join('') || '<p class="empty">' + (F.averif && !F.q && !F.mode && !F.categorie ? 'Rien à vérifier : tout a été vu sur les relevés.' : ops.length ? 'Aucune opération ne correspond. Changez de filtre ou effacez la recherche.' : 'Aucune opération cette saison.') + '</p>';
    $('cptReleve').hidden = !F.averif;
  }

  function moisCourt(k) { var m = nomMois(k).split(' ')[0]; return m.length > 4 ? { Septembre: 'Sept.', Janvier: 'Janv.', 'Février': 'Févr.', Juillet: 'Juil.' }[m] || m.slice(0, 3) + '.' : m; }
  function rond(n) { return (n < 0 ? '−' : '') + Math.abs(Math.round(n)).toLocaleString('fr-FR') + ' €'; }

  /* Courbe du solde en fin de mois. Au-delà de 6 points, seuls le premier, le dernier, le plus haut et le plus bas portent leur montant. */
  function courbe(pts) {
    var v = pts.map(function (p) { return p.v; }), hi = Math.max.apply(null, v.concat([1])), lo = Math.min.apply(null, v.concat([0])), n = pts.length, peu = n <= 6;
    function y(x) { return Math.round(122 - (x - lo) / (hi - lo) * 92); }
    pts.forEach(function (p, i) { p.x = n > 1 ? Math.round(28 + i * 294 / (n - 1)) : 175; p.y = y(p.v); });
    var der = n - 1, montres = [0, der, v.indexOf(hi), v.indexOf(Math.min.apply(null, v))].filter(function (i, k, l) {
      return i >= 0 && l.indexOf(i) === k && (i === 0 || i === der || (i > 1 && i < der - 1));
    }).filter(function (i, k, l) { return k < 3 || Math.abs(i - l[2]) > 1; });
    var ligne = 'M' + pts.map(function (p) { return p.x + ' ' + p.y; }).join('L');
    return '<svg class="courbe" role="img" aria-label="Solde en banque en fin de mois : ' + esc(pts.map(function (p) { return p.nom + ' ' + rond(p.v); }).join(', ')) + '" viewBox="0 0 350 150">' +
      '<path class="axe" d="M0 ' + y(0) + 'H350"/><path class="aire" d="' + ligne + 'L' + pts[der].x + ' ' + y(0) + 'L' + pts[0].x + ' ' + y(0) + 'Z"/><path class="trait" d="' + ligne + '"/>' +
      pts.map(function (p, i) {
        return '<circle cx="' + p.x + '" cy="' + p.y + '" r="' + (peu ? 4.5 : 3) + '"/>' + (peu || montres.indexOf(i) >= 0 ? '<text class="v" x="' + p.x + '" y="' + (!peu && i && i < der && p.v < pts[i - 1].v && p.y < 108 ? p.y + 19 : p.y - 11) + '">' + rond(p.v) + '</text>' : '') +
          '<text x="' + p.x + '" y="142">' + (peu ? moisCourt(p.k) : p.nom.charAt(0)) + '</text>';
      }).join('') + '</svg>';
  }

  function renderStats(st, s) {
    var at = arret(s), mois = K.parMois(st, s, at), titre = '<h2 class="st">Solde en banque, fin de mois</h2>', html = '';
    if (!st.depart) html = titre + '<button type="button" class="link" id="stDepart">Indiquer le solde en banque de départ</button>';
    else {
      var debut = K.addDays(K.saisonBounds(s).debut, -1), k0 = debut.slice(0, 7), b0 = K.banque(st, debut);
      var pts = [{ k: k0, v: b0 }].concat(mois.filter(function (m) { return m.mois > k0; }).map(function (m) { return { k: m.mois, v: m.banque }; })).filter(function (p) { return p.v != null; }).map(function (p) { p.nom = nomMois(p.k); return p; });
      if (pts.length > 1) html = titre + courbe(pts);   // rien à tracer avant le solde de départ
    }
    var max = Math.max.apply(null, mois.map(function (m) { return Math.max(m.recettes, m.depenses); }).concat([1]));
    function barre(v, cls) { return '<span class="b"><i class="' + cls + '" style="width:' + v / max * 68 + '%"></i>' + eur(v) + '</span>'; }
    html += '<h2 class="st" style="margin-bottom:10px">Mois par mois</h2>' + mois.map(function (m) {
      return '<button type="button" class="mois" data-mois="' + nomMois(m.mois).toLowerCase() + '" aria-label="' + nomMois(m.mois) + ' : recettes ' + eur(m.recettes) + ', dépenses ' + eur(m.depenses) + '"><span>' + moisCourt(m.mois) + '</span><span>' + barre(m.recettes, '') + barre(m.depenses, 'out') + '</span></button>';
    }).join('') + '<div class="leg"><span><i></i>Recettes</span><span><i class="out"></i>Dépenses</span></div>';

    var cats = K.parCategorie(st, s);
    function bloc(titre, obj, cls, sens) {
      var cles = Object.keys(obj).sort(function (a, b) { return obj[b] - obj[a]; }), tot = cles.reduce(function (t, c) { return t + obj[c]; }, 0) || 1;
      return '<h2 class="st">' + titre + '</h2>' + (cles.map(function (c) {
        return '<button type="button" class="cat ' + cls + '" data-cat="' + esc(c) + '" data-sens="' + sens + '"><span><span>' + esc(c) + '</span><b>' + eur(obj[c]) + '</b></span><i><i style="width:' + Math.max(1, obj[c] / tot * 100) + '%"></i></i></button>';
      }).join('') || '<p class="note">Rien cette saison.</p>');
    }
    html += bloc('Où va l\'argent', cats.depenses, 'out', 'depense') + bloc('D\'où vient l\'argent', cats.recettes, 'in', 'recette');

    var t = K.totals(st, s), av = K.memeDateAvant(st, s, at), partiel = at < K.saisonBounds(s).fin;
    var cols = (!av ? [] : partiel ? [[av.saison, 'entière', av.entiere], [av.saison, 'au ' + jour(av.date), av.aDate]] : [[av.saison, '', av.entiere]]).concat([[s, partiel ? 'au ' + jour(at) : '', t]]);
    html += '<h2 class="st">' + (av ? 'D\'une saison à l\'autre' : 'Totaux de la saison') + '</h2><table class="cmp"><thead><tr><td></td>' + cols.map(function (c) { return '<th scope="col">' + c[0] + (c[1] ? '<br>' + c[1] : '') + '</th>'; }).join('') + '</tr></thead><tbody>' +
      [['Recettes', 'recettes', eur], ['Dépenses', 'depenses', eur], ['Résultat', 'resultat', signe]].map(function (l) {
        return '<tr><th scope="row">' + l[0] + '</th>' + cols.map(function (c) { return '<td>' + l[2](c[2][l[1]]) + '</td>'; }).join('') + '</tr>';
      }).join('') + '</tbody></table>';
    $('cptStats').innerHTML = html;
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

  function noteDoublon(d) { return d ? '<p class="note warn" style="margin-top:4px">Doublon probable avec « ' + esc(d.libelle) + ' » du ' + fmtDate(d.date) + ', même montant.</p>' : ''; }

  /* Ajouter ou modifier une recette ou une dépense. */
  function opSheet(o, doublon) {
    UI.sheet(o ? 'Modifier' : 'Ajouter',
      '<form id="shForm" novalidate autocomplete="off">' + noteDoublon(doublon) + '<div class="seg" id="shSens">' + UI.buttons([['depense', 'Dépense'], ['recette', 'Recette']]) + '</div>' +
      champMontant('Montant en euros', o && o.montant) +
      '<label class="lab" for="shLib" style="margin-top:6px">Description</label><input id="shLib" class="f" maxlength="80" placeholder="Tubes de volants, subvention…" value="' + esc(o ? o.libelle : '') + '">' +
      '<div class="lab">Payé par</div><div class="modes" id="shMode">' + UI.buttons(MODES_BTN) + '</div>' +
      champCoche('shEnc', 'Chèque encaissé', o && o.pointe) +
      '<button type="button" class="resume" id="shPlus" aria-controls="shPlusBox"' + (o ? ' hidden' : '') + '><span id="shResume"></span><b>Modifier</b></button><div id="shPlusBox"' + (o ? '' : ' hidden') + '>' +
      '<div class="pair"><div><label class="lab" for="shCat">Catégorie</label><select id="shCat" class="f"></select></div>' + champDate(o ? o.date : today()) + '</div>' +
      champCoche('shVu', 'Vu sur le relevé de banque', o && o.verifie) + '</div>' + FIN +
      (o ? '<button type="button" class="del" id="shDel">Supprimer</button>' + histo(o.legacy || 'op', o.id) : '') + '</form>');
    function maj() { $('shEncL').hidden = !(sens.get() === 'recette' && mode.get() === 'chèque'); $('shVuL').hidden = mode.get() === 'espèces'; }
    $('shVu').addEventListener('change', function () { if (this.checked) $('shEnc').checked = true; });   // vu sur le relevé = encaissé
    function cats(choisie) {
      var list = (sens.get() === 'recette' ? K.CATEGORIES_RECETTES : K.CATEGORIES_DEPENSES).slice();
      if (choisie && list.indexOf(choisie) < 0) list.push(choisie);   // ancienne catégorie conservée à la modification
      $('shCat').innerHTML = list.map(function (c) { return '<option' + (c === choisie ? ' selected' : '') + '>' + esc(c) + '</option>'; }).join('');
      resume();
    }
    /* Nouvelle saisie : une dépense part en chèque (l'usage du club) ; pour une recette, le mode est à choisir, pour ne pas se tromper. */
    var sens = UI.choice($('shSens'), function (v) { cats(); if (!o) mode.set(v === 'depense' ? 'chèque' : null); maj(); });
    var mode = UI.choice($('shMode'), maj);
    /* Catégorie et date sont résumées sur une ligne ; « Modifier » les déplie. */
    function resume() { $('shResume').textContent = $('shCat').value + ', ' + ($('shDate').value === today() ? 'aujourd\'hui' : 'le ' + fmtDate($('shDate').value)); }
    $('shPlus').addEventListener('click', function () { this.hidden = true; $('shPlusBox').hidden = false; $('shCat').focus(); });
    sens.set(o ? o.sens : 'depense'); mode.set(o ? o.mode : 'chèque'); cats(o && o.categorie); maj();
    if (!o) $('shAmt').focus();
    onSubmit(function () {
      var cheque = sens.get() === 'recette' && mode.get() === 'chèque';
      var d = { date: $('shDate').value, sens: sens.get(), libelle: $('shLib').value.trim(), montant: lireMontant($('shAmt').value), categorie: $('shCat').value, mode: mode.get(), pointe: cheque ? $('shEnc').checked : true };
      d.verifie = $('shVu').checked && d.mode !== 'espèces' && d.pointe;
      if (erreurs(K.validateOp(d, today()).errors)) { if (!K.validDate(d.date, today())) $('shPlus').click(); return; }
      UI.closeSheet();
      if (o) ecrireOp(o, d); else record('op', newId(), d);
      toast(o ? 'Opération modifiée' : d.pointe ? 'Opération enregistrée' : 'Chèque enregistré, en attente');
    });
    if (o) UI.confirmTwice($('shDel'), function () {
      UI.closeSheet(); record(o.legacy || 'op', o.id, o.legacy ? { date: o.date } : K.opData(o), true); toast('Opération supprimée');
    });
  }

  /* Ajouter ou modifier un membre et sa cotisation (qui crée la recette « Adhésions »). */
  function membreSheet(m, payer, doublon) {
    var s = m ? m.saison : currentSeason(), dejaPaye = !!(m && m.paye);
    UI.sheet(m ? 'Cotisation' : 'Ajouter un membre',
      '<form id="shForm" novalidate autocomplete="off">' + noteDoublon(doublon) + '<label class="lab" for="shNom">Prénom, avec l\'initiale du nom si besoin</label><input id="shNom" class="f" maxlength="24" placeholder="Marie B." value="' + esc(m ? m.prenom : '') + '">' +
      champCoche('shPaye', 'Cotisation ' + s + ' payée', dejaPaye || payer || !m) +
      '<div id="shPaid">' + champMontant('Montant en euros', (m && Number(m.montant)) || K.COTISATION_DEFAUT) +
      '<div class="lab">Payé par</div><div class="modes" id="shMode">' + UI.buttons(MODES_BTN) + '</div>' + champDate(dejaPaye ? m.date || '' : today()) + champCoche('shVu', 'Vu sur le relevé de banque', dejaPaye && m.verifie) + '</div>' + FIN +
      (m ? '<button type="button" class="del" id="shDel">Supprimer le membre</button>' + histo('membre', m.id) : '') + '</form>');
    function vu() { $('shVuL').hidden = mode.get() === 'espèces'; }
    var mode = UI.choice($('shMode'), vu);
    if (dejaPaye) { mode.set(m.mode); vu(); }   // nouveau paiement : le mode n'est jamais supposé, il se choisit
    function maj() { $('shPaid').hidden = !$('shPaye').checked; }
    $('shPaye').addEventListener('change', maj); maj();
    if (!m) $('shNom').focus();
    onSubmit(function () {
      var paye = $('shPaye').checked, d = K.membreData(m || { saison: s, mode: 'virement', montant: K.COTISATION_DEFAUT, date: today() });
      d.prenom = $('shNom').value.trim(); d.paye = paye; d.verifie = paye && $('shVu').checked && mode.get() !== 'espèces';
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

  /* Cotisation payée aujourd'hui, au montant prévu : une touche sur le mode de paiement. */
  function payer(modeChoisi) {
    var m = find(state().membres, payeur); payeur = null; if (!m) return render();
    var avant = K.membreData(m), d = Object.assign(K.membreData(m), { paye: true, mode: modeChoisi, date: today(), montant: Number(m.montant) || K.COTISATION_DEFAUT, verifie: false });
    record('membre', m.id, d);
    toast(m.prenom + ' : ' + eur(d.montant) + ', ' + modeChoisi, 'Annuler', function () { record('membre', m.id, avant); });
  }

  /* La caisse : la compter, ou déposer des espèces en banque. t = dépôt à modifier. */
  function caisseSheet(t) {
    var c = K.caisse(state(), today()), act = null;
    UI.sheet(t ? 'Dépôt en banque' : 'Caisse',
      '<form id="shForm" novalidate autocomplete="off">' + (t ? '' : '<div class="seg" id="shAct">' + UI.buttons([['compter', 'Compter'], ['deposer', 'Déposer en banque']]) + '</div>') +
      '<p class="note" id="shNote" style="margin-top:12px"></p><label class="amt-l" for="shAmt" id="shAmtL"></label><input id="shAmt" class="amt" inputmode="decimal" autocomplete="off" placeholder="0,00" value="' + ecrireMontant(t && t.montant) + '">' +
      champDate(t ? t.date : today()) + champCoche('shVu', 'Vu sur le relevé de banque', t && t.verifie) + FIN +
      (t ? '<button type="button" class="del" id="shDel">Supprimer</button>' + histo('transfert', t.id.slice(2)) : '') + '</form>');
    function maj(v) {
      act = v;
      var dep = v === 'deposer';
      $('shVuL').hidden = !dep;
      $('shAmtL').textContent = dep ? 'Montant déposé en euros' : 'Montant compté en euros';
      $('shNote').textContent = dep ? 'L\'argent passe de la caisse à la banque : ni recette, ni dépense. ' + (t ? '' : 'Dans la caisse : ' + eur(c.solde) + '.')
        : 'D\'après l\'appli, il y a ' + eur(c.solde) + ' dans la caisse.' + (c.comptage ? ' Dernier comptage : ' + eur(c.comptage.montant) + ' le ' + fmtDate(c.comptage.date) + '.' : '') + ' La caisse repart du montant que vous comptez.';
    }
    if (!t) UI.choice($('shAct'), maj).set('compter');
    maj(t ? 'deposer' : 'compter');
    if (!t) $('shAmt').focus();
    onSubmit(function () {
      var dep = act === 'deposer', d = { date: $('shDate').value, montant: lireMontant($('shAmt').value) };
      if (erreurs((dep ? K.validateTransfert : K.validateComptage)(d, today()).errors)) return;
      if (dep) d.verifie = $('shVu').checked;
      UI.closeSheet(); record(dep ? 'transfert' : 'comptage', t ? t.id.slice(2) : newId(), d);
      toast(!dep ? 'Comptage enregistré' : t ? 'Dépôt modifié' : 'Dépôt en banque enregistré');
    });
    if (t) UI.confirmTwice($('shDel'), function () {
      UI.closeSheet(); record('transfert', t.id.slice(2), { date: t.date, montant: t.montant, verifie: !!t.verifie }, true); toast('Dépôt supprimé');
    });
  }

  function lireSolde(v) { return lireMontant(String(v).replace('−', '-')); }
  function ecrireSolde(n) { return n == null ? '' : Number(n).toFixed(2).replace('.', ','); }
  function champSolde(label, v) { return '<label class="amt-l" for="shAmt">' + label + '</label><input id="shAmt" class="amt" inputmode="decimal" autocomplete="off" placeholder="0,00" value="' + ecrireSolde(v) + '">'; }

  /* Solde de départ du compte, lu sur un relevé. */
  function departSheet() {
    var d = state().depart;
    UI.sheet('Solde de départ', '<form id="shForm" novalidate autocomplete="off"><p class="note" style="margin-top:8px">Le solde du compte lu sur un relevé. Le solde en banque se calcule ensuite tout seul, avec les opérations qui suivent cette date.</p>' +
      champSolde('Solde sur le relevé en euros', d && d.montant) + champDate(d ? d.date : K.addDays(K.DEBUT_COMPTA, -1)) + FIN + '</form>');
    if (!d) $('shAmt').focus();
    onSubmit(function () {
      var x = { date: $('shDate').value, montant: lireSolde($('shAmt').value) };
      if (erreurs(K.validateSolde(x, today()).errors)) return;
      UI.closeSheet(); record('depart', 'banque', x); toast('Solde de départ enregistré');
    });
  }

  /* Comparer le solde calculé à celui d'un relevé, puis cocher d'un coup tout ce qui est juste. */
  function releveSheet(date) {
    var st = state();
    if (!st.depart) return departSheet();
    date = date || K.addDays(today().slice(0, 8) + '01', -1);   // fin du mois précédent
    function connu(d) { return st.releves.filter(function (r) { return r.date === d; }).pop(); }
    UI.sheet('Relevé de banque', '<form id="shForm" novalidate autocomplete="off">' + champSolde('Solde final sur le relevé en euros', (connu(date) || {}).montant) + champDate(date) +
      '<div id="shCmp" aria-live="polite"></div>' + champCoche('shTout', '', true) + FIN + '<button type="button" class="del quiet" id="shDepart">Solde de départ : ' + eur(st.depart.montant) + ' au ' + fmtDate(st.depart.date) + '</button></form>');
    var c = null;
    function maj() {
      var d = { date: $('shDate').value, montant: lireSolde($('shAmt').value) }, m = $('shAmt').value.trim();
      c = m && !K.validateSolde(d, today()).errors.length ? K.comparerReleve(st, d) : null;
      $('shCmp').innerHTML = !c ? '' : '<div class="line" style="margin-top:12px"><span>Solde calculé par l\'appli</span><b>' + eur(c.calcule) + '</b></div>' +
        '<div class="line' + (c.ecart ? ' alert' : '') + '"><span>' + (c.ecart ? 'Écart' : 'Aucun écart') + '</span><b>' + (c.ecart ? signe(c.ecart) : 'Tout est juste') + '</b></div>' +
        (c.ecart ? '<p class="note">' + (c.pistes.length ? 'Piste, même montant que l\'écart : ' + c.pistes.slice(0, 3).map(function (o) { return esc(o.libelle) + ' du ' + fmtDate(o.date); }).join(' ; ') + '.' : c.aCocher.length ? 'Cherchez parmi les ' + plur(c.aCocher.length, 'opération') + ' à vérifier jusqu\'à cette date : oubli, doublon, montant, ou chèque pas encore débité.' : 'Une opération du relevé manque sans doute dans l\'appli.') + '</p>' : '');
      $('shToutL').hidden = !c || !!c.ecart || !c.aCocher.length;
      if (c) $('shToutL').querySelector('span').textContent = 'Cocher « vu sur le relevé » : ' + plur(c.aCocher.length, 'opération');
    }
    $('shAmt').addEventListener('input', maj);
    $('shDate').addEventListener('change', function () { var r = connu(this.value); $('shAmt').value = ecrireSolde(r && r.montant); maj(); });
    $('shDepart').addEventListener('click', departSheet);
    maj();
    onSubmit(function () {
      var d = { date: $('shDate').value, montant: lireSolde($('shAmt').value) }, err = K.validateSolde(d, today()).errors;
      if (!err.length && d.date < st.depart.date) err = ['Ce relevé est antérieur au solde de départ.'];
      if (erreurs(err)) return;
      var list = [['releve', 'r-' + d.date, d]], n = 0;
      if (c && !c.ecart && $('shTout').checked) c.aCocher.forEach(function (o) { n++; list.push.apply(list, cocher(st, o)); });
      UI.closeSheet(); recordAll(list);
      toast(n ? plur(n, 'opération') + ' cochée' + (n > 1 ? 's' : '') : c && c.ecart ? 'Relevé enregistré, écart à trouver' : 'Relevé enregistré');
    });
  }
  /* Fiches à écrire pour marquer une opération « vue sur le relevé ». */
  function cocher(st, o) {
    if (o.sens === 'transfert') return [['transfert', o.id.slice(2), { date: o.date, montant: o.montant, verifie: true }]];
    if (o.auto) return [['membre', o.id.slice(2), Object.assign(K.membreData(find(st.membres, o.id.slice(2))), { verifie: true })]];
    var d = Object.assign(K.opData(o), { verifie: true });
    return o.legacy ? [[o.legacy, o.id, { date: o.date }, true], ['op', newId(), d]] : [['op', o.id, d]];
  }

  function ouvrirOp(id) {
    var st = state(), l = lignesSaison(st, currentSeason()), o = find(l, id), dbl = K.doublons(l)[id]; if (!o) return;
    if (o.sens === 'transfert') caisseSheet(o); else if (o.auto) membreSheet(find(st.membres, id.slice(2)), false, dbl); else opSheet(o, dbl);
  }

  /* ---------- actions ---------- */
  function go(view, f) {
    F = Object.assign({ sens: '', mode: '', categorie: '', q: '', averif: false }, f); $('cptMoreBox').hidden = true; payeur = null;
    UI.show('compta', view);
  }

  function refiltrer() { render(); $('scroll').scrollTop = 0; }

  function bind() {
    $('tabCompta').addEventListener('click', function (e) {
      var b = e.target.closest('button'); if (!b) return;
      if (b.hasAttribute('data-op')) ouvrirOp(b.getAttribute('data-op'));
      else if (b.hasAttribute('data-mb')) membreSheet(find(state().membres, b.getAttribute('data-mb')));
      else if (b.hasAttribute('data-pay')) { payeur = payeur === b.getAttribute('data-pay') ? null : b.getAttribute('data-pay'); render(); }
      else if (b.hasAttribute('data-plus')) membreSheet(find(state().membres, payeur), true);
      else if (b.hasAttribute('data-mode')) payer(b.getAttribute('data-mode'));
      else if (b.hasAttribute('data-flux')) go('ops', { sens: b.getAttribute('data-flux') });
      else if (b.id === 'cptAdd') opSheet(null);
      else if (b.id === 'cptCaisse') caisseSheet();
      else if (b.id === 'heroDepart') departSheet();
      else if (b.getAttribute('data-alert') === 'verif') go('ops', { averif: true });
      else if (b.getAttribute('data-alert') === 'releve') releveSheet(state().releves.pop().date);
      else if (b.hasAttribute('data-alert')) go('ops', { q: b.getAttribute('data-alert') === 'doublon' ? 'doublon' : 'en attente' });
      else if (b.id === 'cptReleve') releveSheet();
      else if (b.id === 'stDepart') departSheet();
      else if (b.hasAttribute('data-mois')) go('ops', { q: b.getAttribute('data-mois') });
      else if (b.hasAttribute('data-cat')) go('ops', { sens: b.getAttribute('data-sens'), categorie: b.getAttribute('data-cat') });
      else if (b.hasAttribute('data-f')) { var f = b.getAttribute('data-f'); F.averif = f === 'verif'; F.sens = F.averif ? '' : f; if (F.categorie && !K.filtrer(state().ops, { sens: F.sens, categorie: F.categorie }).length) F.categorie = ''; refiltrer(); }
      else if (b.id === 'cptMore') { var box = $('cptMoreBox'); box.hidden = !box.hidden; refiltrer(); }
      else if (b.id === 'cptPaid') { showPaid = !showPaid; render(); }
    });
    $('regDepart').addEventListener('click', function () { $('reglages').close(); departSheet(); });
    $('cptQ').addEventListener('input', function () { F.q = this.value; refiltrer(); });
    $('cptFMode').addEventListener('change', function () { F.mode = this.value; refiltrer(); });
    $('cptFCat').addEventListener('change', function () { F.categorie = this.value; refiltrer(); });
    $('cptAddMb').addEventListener('click', function () { membreSheet(null); });
    $('cptReconduire').addEventListener('click', function () {
      var list = K.aReconduire(state(), currentSeason());
      list.forEach(function (d) { record('membre', newId(), d); });
      toast(plur(list.length, 'membre') + ' à marquer « A payé » au fil de l\'eau');
    });
    $('cptSyncBtn').addEventListener('click', function () {
      var m = $('backupMsg'); m.textContent = 'Synchronisation…';
      Promise.all([window.__volants.sync(), sync()]).then(function (l) {
        var ko = l.filter(function (r) { return !r.ok; })[0];
        m.textContent = !ko ? 'Volants et compta à jour avec le Sheet.' : ko.reason === 'busy' ? 'Synchronisation déjà en cours.' : ko.reason === 'config' ? 'Renseignez d\'abord la connexion au Google Sheet, ci-dessus.' : 'Échec : ' + ko.reason;
      });
    });
    $('cptExport').addEventListener('click', function () {
      UI.download('compta-sauvegarde-complete-' + today() + '.json', JSON.stringify({ app: 'compta', version: 1, exportedAt: new Date().toISOString(), events: events.map(function (e) { return { id: e.id, ts: e.ts, kind: e.kind, key: e.key, data: e.data, deleted: e.deleted }; }) }, null, 1), 'application/json');
    });
    $('cptCsv').addEventListener('click', function () { UI.download('recap-' + currentSeason().replace('/', '-') + '.csv', '\ufeff' + K.recapCsv(state(), currentSeason(), today()), 'text/csv'); });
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
    root: 'tabCompta', view: 'ops',
    seasons: function () { return K.saisonsFrom(events, today()); },
    render: render, go: go, reglages: renderReglages, shown: function () { scheduleSync(300); }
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
