(function () {
  'use strict';
  var C = window.Core, UI = window.UI;
  var esc = UI.esc, today = UI.today, toast = UI.toast, plur = UI.plur;
  var $ = function (id) { return document.getElementById(id); };

  /* ---------- Données initiales (reprises du Google Sheet « SUIVI CONSOMMATION VOLANT ») ---------- */
  var SEED_TS = '2026-11-23T15:00:00.000Z';
  var SEED = [   // séances : [id, date, joueurs]
    ['20261002', '2026-10-02', 10], ['20261005', '2026-10-05', 11], ['20261009', '2026-10-09', 12],
    ['20261012', '2026-10-12', 20], ['20261021', '2026-10-21', 18], ['20261023', '2026-10-23', 12],
    ['20261027', '2026-10-27', 11], ['20261030', '2026-10-30', 12], ['20261102', '2026-11-02', 13],
    ['20261113a', '2026-11-13', 17], ['20261113b', '2026-11-13', 16], ['20261116', '2026-11-16', 13],
    ['20261120', '2026-11-20', 14]
  ];
  var SEED_RESTOCKS = [   // tubes mis à disposition : [id, date, tubes] (colonne « Nbre de tubes mis à dispo » du Sheet)
    ['20261002', '2026-10-02', 4], ['20261027', '2026-10-27', 4], ['20261113', '2026-11-13', 1]
  ];

  var events = [];          // journal complet (ajout seul)
  var db = null;            // IndexedDB (peut rester null : le miroir localStorage prend le relais)
  var cfg = { url: '', token: '', lastSyncOk: null };
  var tubesSeuls = false, reglerOuvert = false, syncing = false, syncTimer = null, persisted = null;

  /* ---------- Utilitaires ---------- */
  function fmtDate(iso) { var p = String(iso || '').split('-'); return p.length === 3 ? p[2] + '/' + p[1] + '/' + p[0] : iso; }
  function fmtDateTime(ts) { try { return new Date(ts).toLocaleString('fr-FR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }); } catch (e) { return ts; } }
  function fr(n, dec) { return (n == null || isNaN(n)) ? '–' : Number(n).toLocaleString('fr-FR', { minimumFractionDigits: dec || 0, maximumFractionDigits: dec || 0 }); }
  function eur2(n) { return (n == null || isNaN(n)) ? '–' : Number(n).toLocaleString('fr-FR', { style: 'currency', currency: 'EUR' }); }
  function newId() { return 'e-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 7); }
  function strip(e) { var o = {}; Object.keys(e).forEach(function (k) { if (k !== 'synced') o[k] = e[k]; }); return o; }

  /* ---------- Stockage local : IndexedDB + miroir localStorage (double sécurité) ---------- */
  function idbOpen() {
    return new Promise(function (res) {
      try {
        var r = indexedDB.open('volants', 1);
        r.onupgradeneeded = function () { r.result.createObjectStore('events', { keyPath: 'id' }); };
        r.onsuccess = function () { res(r.result); };
        r.onerror = function () { res(null); };
        r.onblocked = function () { res(null); };
      } catch (e) { res(null); }
    });
  }
  function idbAll() {
    return new Promise(function (res) {
      if (!db) return res([]);
      try {
        var q = db.transaction('events', 'readonly').objectStore('events').getAll();
        q.onsuccess = function () { res(q.result || []); };
        q.onerror = function () { res([]); };
      } catch (e) { res([]); }
    });
  }
  function idbPut(list) {
    return new Promise(function (res) {
      if (!db) return res(false);
      try {
        var tx = db.transaction('events', 'readwrite'), st = tx.objectStore('events');
        list.forEach(function (e) { st.put(e); });
        tx.oncomplete = function () { res(true); };
        tx.onerror = function () { res(false); };
        tx.onabort = function () { res(false); };
      } catch (e) { res(false); }
    });
  }
  function mirrorSave() { try { localStorage.setItem('volants-mirror', JSON.stringify(events)); } catch (e) {} }
  function mirrorLoad() { try { return JSON.parse(localStorage.getItem('volants-mirror') || '[]'); } catch (e) { return []; } }
  function cfgSave() { try { localStorage.setItem('volants-cfg', JSON.stringify(cfg)); } catch (e) {} }
  function cfgLoad() { try { var c = JSON.parse(localStorage.getItem('volants-cfg') || '{}'); cfg.url = c.url || ''; cfg.token = c.token || ''; cfg.lastSyncOk = c.lastSyncOk || null; } catch (e) {} }

  /* Ajoute des événements : mémoire + miroir tout de suite, puis IndexedDB. Retourne true si l'écriture durable a réussi. */
  function addEvents(list, alreadySynced) {
    list.forEach(function (e) { e.synced = !!alreadySynced; events.push(e); });
    mirrorSave();
    var p = idbPut(list);
    render();
    if (!alreadySynced) scheduleSync(1200);
    return p;
  }

  /* ---------- Synchronisation vers le Google Sheet ---------- */
  function pendingEvents() { return events.filter(function (e) { return !e.synced; }); }

  function scheduleSync(delay) { clearTimeout(syncTimer); syncTimer = setTimeout(function () { sync(); }, delay); }

  function sync() {
    if (!cfg.url || !cfg.token) { renderBadge(); return Promise.resolve({ ok: false, reason: 'config' }); }
    if (syncing) return Promise.resolve({ ok: false, reason: 'busy' });
    syncing = true; renderBadge();
    var pend = pendingEvents();
    var body = JSON.stringify({ token: cfg.token, events: pend.map(strip) });
    return fetch(cfg.url, { method: 'POST', headers: { 'Content-Type': 'text/plain;charset=utf-8' }, body: body, redirect: 'follow' })
      .then(function (r) { return r.json(); })
      .then(function (r) {
        if (!r || !r.ok) throw new Error(r && r.error === 'token' ? 'Code secret incorrect.' : ((r && r.error) || 'Réponse inattendue du script.'));
        var ok = {}; (r.ids || []).forEach(function (id) { ok[id] = true; });
        var changed = [];
        events.forEach(function (e) { if (!e.synced && ok[e.id]) { e.synced = true; changed.push(e); } });
        mirrorSave(); return idbPut(changed);
      })
      .then(pull)
      .then(function () { cfg.lastSyncOk = Date.now(); cfgSave(); return { ok: true }; })
      .catch(function (err) { return { ok: false, reason: String((err && err.message) || err) }; })
      .then(function (res) {
        syncing = false; render();
        if (res.ok && pendingEvents().length) scheduleSync(1500);   // saisie faite pendant l'envoi
        return res;
      });
  }

  /* Le Sheet est la référence : on récupère tout ce que le téléphone n'a pas. Retourne le nombre d'éléments ajoutés. */
  function pull() {
    return fetch(cfg.url + (cfg.url.indexOf('?') < 0 ? '?' : '&') + 'token=' + encodeURIComponent(cfg.token), { redirect: 'follow' })
      .then(function (r) { return r.json(); })
      .then(function (r) {
        if (!r || !r.ok) throw new Error(r && r.error === 'token' ? 'Code secret incorrect.' : 'Réponse inattendue du script.');
        var added = C.mergeEvents(events, r.events || []);
        if (!added.length) return 0;
        return addEvents(added, true).then(function () { return added.length; });
      });
  }

  function restoreFromSheet() {
    if (!cfg.url || !cfg.token) { $('backupMsg').textContent = 'Renseignez d\'abord l\'adresse et le code secret.'; return; }
    $('backupMsg').textContent = 'Lecture du Sheet…';
    var compta = window.Compta && window.Compta.sync ? window.Compta.sync() : Promise.resolve({ ok: true });
    Promise.all([pull(), compta])
      .then(function (r) {
        if (!r[1].ok) throw new Error('compta : ' + r[1].reason);
        $('backupMsg').textContent = 'Volants et compta à jour avec le Sheet.';
      })
      .catch(function (err) { $('backupMsg').textContent = 'Échec : ' + ((err && err.message) || err); });
  }

  /* ---------- Rendu ---------- */
  function currentState() { return C.computeState(events); }
  function deSaison(list, s) { return list.filter(function (x) { return C.saisonOf(x.date) === s; }); }
  function recent(a, b) { return a.date < b.date ? 1 : a.date > b.date ? -1 : (a.id < b.id ? 1 : -1); }
  function total(list, f) { return list.reduce(function (t, x) { return t + x[f]; }, 0); }
  function moy(n) { return n ? fr(n, 1).replace(',0', '') : '–'; }
  function jourCourt(iso) { return C.longDate(iso).slice(0, 3) + '. ' + Number(iso.slice(8)) + '/' + iso.slice(5, 7); }
  function titreMois(iso) { var m = C.longDate(iso).split(' ')[2]; return m.charAt(0).toUpperCase() + m.slice(1) + ' ' + iso.slice(0, 4); }
  /* Jours à régler : toujours ceux de la saison en cours, quelle que soit la saison affichée. */
  function aRegler(st) { return C.joursARegler(deSaison(st.sessions, C.saisonOf(today())), st.noSessions, today()); }

  function renderBadge() {
    var pend = pendingEvents().length, configured = cfg.url && cfg.token, txt, warn = false;
    var stale = cfg.lastSyncOk ? (Date.now() - cfg.lastSyncOk) > 3 * 86400000 : true;
    if (!configured) { txt = 'À configurer'; warn = true; }
    else if (syncing) txt = 'Synchronisation…';
    else if (pend > 0) { txt = pend + ' à envoyer'; warn = stale; }
    else txt = 'Sauvegardé';
    $('syncBadge').textContent = txt; $('syncR').classList.toggle('warn', warn);
    $('btnReg').classList.toggle('warn', warn);
    $('syncAlert').hidden = !warn;
    $('syncAlert').textContent = configured ? 'Sauvegarde en retard : ' + txt : 'Sauvegarde dans le Google Sheet à configurer';
  }

  function render() {
    try { doRender(); } catch (err) { showFatal(err); }
  }

  function doRender() {
    renderBadge(); if ($('reglages').open) renderReglages();
    if (UI.tab !== 'volants') return;
    var saison = UI.refreshSeasons(), enCours = saison === C.saisonOf(today()), st = currentState(), view = mod.view;
    var sessions = deSaison(st.sessions, saison).sort(recent), restocks = deSaison(st.restocks, saison).sort(recent);
    var s = C.stats(sessions, st.settings, restocks), regler = enCours ? aRegler(st) : [];
    if (view === 'home') { renderHero(s, regler, enCours); renderSeances(st, saison, sessions, restocks, regler, s); }
    else renderStats(st, s, sessions);
  }
  function renderReglages() { renderBackupInfo(); renderHistory(); }

  /* Bandeau de saisie : le dernier lundi ou vendredi non renseigné, ou celui choisi dans la liste des jours à renseigner. */
  function renderHero(s, regler, enCours) {
    var jour = regler.indexOf(choisi) >= 0 ? choisi : regler[0] || '', f = $('ask');
    if (f.getAttribute('data-date') !== jour) { f.setAttribute('data-date', jour); nb = null; askReset(); }
    f.hidden = !enCours; $('pad').hidden = $('askFoot').hidden = !jour; $('volAutre').hidden = !!jour;
    $('volDate').textContent = jour ? (jour === today() ? 'Aujourd\'hui, ' + C.longDate(jour).toLowerCase() : C.longDate(jour)) : enCours && s.n ? 'Tout est à jour' : s.n ? moy(s.avgPlayers) + ' joueurs en moyenne' : 'Aucune séance';
    $('volSub').textContent = jour ? 'Combien de joueurs ?' : !enCours ? plur(s.n, 'séance') + ', ' + plur(s.players, 'joueur') + ' au total' : 'Prochain créneau : ' + C.longDate(C.prochainCreneau(today())).toLowerCase();
    renderPad();
  }
  function renderPad() {
    $('pad').querySelectorAll('button').forEach(function (b) { b.setAttribute('aria-pressed', String(Number(b.textContent) === nb)); });
    var autre = nb != null && (nb < PAD_MIN || nb > PAD_MAX);
    if (document.activeElement !== $('askN')) $('askN').value = autre ? nb : '';
    $('askN').classList.toggle('on', autre);
    $('askT').querySelectorAll('button').forEach(function (b, i) { b.setAttribute('aria-pressed', String(i === Math.min(tb, 3))); if (i === 3) b.textContent = tb > 3 ? tb : '3+'; });
    var pret = nb != null || tb > 0;
    $('askSave').classList.toggle('vide', !pret);
    $('askSave').hidden = $('pad').hidden && !tb;   // rien à enregistrer tant qu'aucun tube n'est choisi
    $('askSave').textContent = askWarn ? 'Confirmer quand même' : 'Enregistrer' + (nb != null ? ' ' + plur(nb, 'joueur') + (tb ? ' et ' + plur(tb, 'tube') : '') : tb ? ' ' + plur(tb, 'tube') : '');
  }

  /* Une ligne de la liste. k : s = séance, t = tubes, n = pas de séance, m = à renseigner. */
  function ligne(k, x) {
    var j = C.longDate(x.date), milieu = k === 's' ? (x.tubes ? '+' + plur(x.tubes, 'tube') : '') : k === 't' ? 'Tubes sortis' : k === 'n' ? 'Pas de séance' : '';
    var droite = k === 's' ? plur(x.players, 'joueur') : k === 't' ? '+' + plur(x.tubes, 'tube') : k === 'm' ? 'Saisir' : '';
    return '<button type="button" class="sea ' + k + '" data-k="' + k + '" data-id="' + esc(x.id) + '" data-date="' + x.date + '"><span>' + (k === 'm' ? j : j.slice(0, 3) + '. ' + Number(x.date.slice(8))) + '</span><span class="m">' + milieu + '</span><b>' + droite + '</b></button>';
  }

  function renderSeances(st, saison, sessions, restocks, regler, s) {
    var ordre = { s: 1, n: 2, t: 3 }, items = [], avecSeance = {}, n = regler.length;
    function add(k, list) { list.forEach(function (x) { items.push({ k: k, x: x }); }); }
    sessions.forEach(function (x) { avecSeance[x.date] = true; });
    var passes = regler.filter(function (d) { return d < today(); }).length;
    $('volRegler').innerHTML = !n ? '' : '<button type="button" class="soft" id="reglerBtn" aria-expanded="' + reglerOuvert + '"><span>' + plur(n, 'jour') + ' à renseigner</span><span>' + (reglerOuvert ? 'Masquer' : 'Voir') + '</span></button>' +
      (reglerOuvert ? '<div class="regler">' + regler.map(function (d) { return ligne('m', { id: d, date: d }); }).join('') + (passes > 1 ? '<button type="button" class="wide" id="noneAll">Aucune séance ces ' + passes + ' jours-là</button>' : '') + '</div>' : '');
    $('volNb').firstChild.textContent = plur(s.n, 'séance') + ', ' + plur(s.tubes, 'tube');
    $('volMoy').textContent = s.n ? moy(s.avgPlayers) + ' joueurs en moyenne' : '';
    $('volTubes').textContent = tubesSeuls ? 'Tout voir' : 'Tubes seulement';
    $('volTubes').hidden = !tubesSeuls && !restocks.length;
    add('t', restocks);
    if (!tubesSeuls) { add('s', sessions); add('n', deSaison(st.noSessions, saison).filter(function (x) { return !avecSeance[x.date]; })); }
    items.sort(function (a, b) { return a.x.date !== b.x.date ? (a.x.date < b.x.date ? 1 : -1) : ordre[a.k] - ordre[b.k] || recent(a.x, b.x); });
    var mois = [], html = '';
    items.forEach(function (i) { var m = i.x.date.slice(0, 7); if (mois.indexOf(m) < 0) mois.push(m); });
    mois.forEach(function (m) {
      function du(list) { return list.filter(function (x) { return x.date.slice(0, 7) === m; }); }
      html += '<div class="grp"><h2>' + titreMois(m + '-01') + '</h2><span>' + plur(du(sessions).length, 'séance') + ', ' + plur(total(du(restocks), 'tubes') + total(du(sessions), 'tubes'), 'tube') + '</span></div>' +
        items.filter(function (i) { return i.x.date.slice(0, 7) === m; }).map(function (i) { return ligne(i.k, i.x); }).join('');
    });
    $('volList').innerHTML = html || '<p class="empty">Rien cette saison.</p>';
  }

  function renderStats(st, s, sessions) {
    var an = C.stats(st.sessions, st.settings, st.restocks);   // projection : tout l'historique, plus fiable en début de saison
    $('stBudget').textContent = fr(an.budgetYear, 0) + ' €';
    $('stNote').textContent = 'Soit ' + fr(an.tubesYear, 0) + ' tubes : ' + an.sessionsYear + ' séances par an, ' + fr(an.tubesSession, 2) + ' tube par séance en moyenne, toutes saisons confondues.';
    if (document.activeElement !== $('sPrice')) $('sPrice').value = fr(an.price, 2);
    $('stLines').innerHTML = [
      ['Tubes sortis cette saison', plur(s.tubes, 'tube') + ', ' + eur2(s.spent)], ['Coût par joueur et par séance', eur2(s.costPlayer)],
      ['Volants utilisés par séance', fr(s.volSession, 1)], ['Volants par joueur et par séance', fr(s.volPlayer, 2)], ['Joueurs au total', fr(s.players)]
    ].map(function (l) { return '<div class="line"><span>' + l[0] + '</span><b>' + l[1] + '</b></div>'; }).join('');
    var l = sessions.slice().reverse(), max = Math.max.apply(null, l.map(function (x) { return x.players; }).concat([1])), many = l.length > 24;
    $('stBars').innerHTML = l.length ? '<div class="bars' + (many ? ' many' : '') + '" role="img" aria-label="Nombre de joueurs à chaque séance, de ' + jourCourt(l[0].date) + ' à ' + jourCourt(l[l.length - 1].date) + ', maximum ' + max + '">' + l.map(function (x) {
      return '<span>' + (many ? '' : x.players) + '<i' + (C.weekday(x.date) === 5 ? '' : ' class="l"') + ' style="height:' + Math.round(x.players / max * 92) + 'px"></i></span>';
    }).join('') + '</div><div class="ends"><span>' + jourCourt(l[0].date) + '</span>' + (many ? '<span>' + max + ' joueurs au plus</span>' : '') + '<span>' + jourCourt(l[l.length - 1].date) + '</span></div>' : '<p class="note">Aucune séance cette saison.</p>';
    var j = C.moyenneParJour(sessions), jm = Math.max(j.lundi, j.vendredi, j.autres, 1);
    $('stDays').innerHTML = [['Lundi', j.lundi, ' class="l"'], ['Vendredi', j.vendredi, ''], ['Autres jours', j.autres, ' class="l"']].filter(function (d) { return d[1] != null; }).map(function (d) {
      return '<div class="dayrow"><span>' + d[0] + '</span><i' + d[2] + ' style="width:' + d[1] / jm * 100 + '%"></i><b>' + fr(d[1], 1) + ' joueurs</b></div>';
    }).join('') || '<p class="note">Aucune séance cette saison.</p>';
  }

  function renderBackupInfo() {
    var pend = pendingEvents().length, parts = [];
    parts.push(cfg.lastSyncOk ? 'Dernière synchronisation : ' + fmtDateTime(cfg.lastSyncOk) + '.' : 'Aucune synchronisation réussie pour l\'instant.');
    parts.push(pend ? pend + ' modification(s) pas encore envoyée(s) au Sheet.' : 'Tout est envoyé au Sheet.');
    parts.push('Journal : ' + events.length + ' événement(s) conservés sur ce téléphone.');
    if (persisted === false) parts.push('Le navigateur peut vider ce stockage en cas de manque de place : gardez la synchronisation Sheet active.');
    $('backupInfo').textContent = parts.join(' ');
    if (document.activeElement !== $('cUrl')) $('cUrl').value = cfg.url;
    if (document.activeElement !== $('cToken')) $('cToken').value = cfg.token;
  }

  function renderHistory() {
    var fiches = events.filter(function (e) { return e.type === 'session' || e.type === 'restock' || e.type === 'noSession'; }).sort(C.cmpEvents);
    var first = {};
    function cle(e) { return e.type + (e.sid || e.rid || e.nid); }
    fiches.forEach(function (e) { if (!(cle(e) in first)) first[cle(e)] = e.id; });
    $('hist').innerHTML = fiches.reverse().slice(0, 30).map(function (e) {
      var label = e.deleted ? 'Suppression' : (first[cle(e)] === e.id ? 'Ajout' : 'Modification');
      var what = e.type === 'restock' ? '+' + plur(e.tubes, 'tube') : e.type === 'noSession' ? 'Pas de séance' : 'Séance, ' + plur(e.players, 'joueur');
      return '<div class="hist"><div>' + label + ', ' + fmtDate(e.date) + ' : ' + what + '<br><span class="s">le ' + fmtDateTime(e.ts) + '</span></div>' +
        '<button type="button" class="link" data-hid="' + esc(e.id) + '">Rétablir</button></div>';
    }).join('') || '<p class="note">Aucun historique.</p>';
  }

  /* ---------- Actions ---------- */
  function sessionEvent(sid, d, deleted) {
    return { id: newId(), ts: new Date().toISOString(), type: 'session', sid: sid, date: d.date, players: d.players, tubes: d.tubes || 0, deleted: !!deleted };
  }
  function restockEvent(rid, d, deleted) {
    return { id: newId(), ts: new Date().toISOString(), type: 'restock', rid: rid, date: d.date, tubes: d.tubes, deleted: !!deleted };
  }
  function noSessionEvent(date, deleted) {
    return { id: newId(), ts: new Date().toISOString(), type: 'noSession', nid: 'n-' + date, date: date, deleted: !!deleted };
  }
  function ficheEvent(src, deleted) {
    return src.type === 'restock' ? restockEvent(src.rid, src, deleted)
      : src.type === 'noSession' ? noSessionEvent(src.date, deleted) : sessionEvent(src.sid, src, deleted);
  }
  function newKey(prefix) { return prefix + Date.now().toString(36) + Math.random().toString(36).slice(2, 5); }

  /* Enregistre, puis propose « Annuler » : undo rend les événements qui remettent l'état d'avant. */
  function commit(list, msg, undo) {
    addEvents(list).then(function (ok) { toast(ok ? msg : 'Enregistré (stockage de secours uniquement)', 'Annuler', function () { addEvents(undo()); }); });
  }

  /* Enregistre une séance. Si le jour était marqué « pas de séance », cette marque est retirée. */
  function saveSession(old, d, tubes) {
    var sid = old ? old.id : newKey('s-'), marque = currentState().noSessions.some(function (n) { return n.date === d.date; });
    var list = [sessionEvent(sid, d, false)];
    var rid = newKey('r-'), sortis = { date: d.date, tubes: tubes };
    if (marque) list.push(noSessionEvent(d.date, true));
    if (tubes) list.push(restockEvent(rid, sortis, false));
    commit(list, jourCourt(d.date) + ' : ' + plur(d.players, 'joueur') + (tubes ? ', ' + plur(tubes, 'tube') : ''), function () {
      return [old ? sessionEvent(sid, old, false) : sessionEvent(sid, d, true)].concat(marque ? [noSessionEvent(d.date, false)] : [], tubes ? [restockEvent(rid, sortis, true)] : []);
    });
  }
  function markNone(dates) {
    commit(dates.map(function (d) { return noSessionEvent(d, false); }), dates.length > 1 ? dates.length + ' jours sans séance' : jourCourt(dates[0]) + ' : pas de séance',
      function () { return dates.map(function (d) { return noSessionEvent(d, true); }); });
  }

  /* Boutons − et + : partent de la valeur proposée si le champ est vide. */
  function pas(input, delta, base, min, max) {
    var v = parseInt(input.value, 10);
    input.value = Math.min(max, Math.max(min, isNaN(v) ? base : v + delta));
  }
  function moyenneSaison() { return Math.round(C.stats(deSaison(currentState().sessions, C.saisonOf(today())), {}).avgPlayers) || 12; }
  function chiffres(input) { input.value = input.value.replace(/\D/g, ''); }

  /* ----- Bandeau : pavé de nombres et tubes, enregistrés ensemble ----- */
  var PAD_MIN = 6, PAD_MAX = 24, nb = null, tb = 0, choisi = null, askWarn = false;
  function askReset() { askWarn = false; $('askMsg').textContent = ''; }
  (function () {
    var h = ''; for (var i = PAD_MIN; i <= PAD_MAX; i++) h += '<button type="button">' + i + '</button>';
    $('pad').insertAdjacentHTML('afterbegin', h);
    $('askT').insertAdjacentHTML('beforeend', ['0', '1', '2', '3+'].map(function (t) { return '<button type="button">' + t + '</button>'; }).join(''));
  })();
  $('pad').addEventListener('click', function (e) {
    var b = e.target.closest('button'); if (!b) return;
    var v = Number(b.textContent); nb = nb === v ? null : v; $('askN').value = ''; askReset(); renderPad();
  });
  $('askN').addEventListener('input', function () { chiffres(this); nb = this.value === '' ? null : parseInt(this.value, 10); askReset(); renderPad(); });
  $('askN').addEventListener('blur', renderPad);
  $('askT').addEventListener('click', function (e) {
    var b = e.target.closest('button'); if (!b) return;
    var i = [].indexOf.call(this.querySelectorAll('button'), b);
    tb = i === 3 && tb >= 3 ? Math.min(40, tb + 1) : i; askReset(); renderPad();   // « 3+ » : chaque nouvelle touche ajoute un tube
  });
  $('ask').addEventListener('submit', function (e) {
    e.preventDefault();
    var t = tb, seul = nb == null, d = seul ? { date: today(), tubes: t } : { date: this.getAttribute('data-date'), players: nb, tubes: 0 };
    if (seul && !t) { $('askMsg').textContent = $('pad').hidden ? 'Indiquez le nombre de tubes.' : 'Touchez le nombre de joueurs, ou de tubes.'; return; }
    var v = seul ? C.validateRestock(d, today()) : C.validateSession(d, today(), currentState().sessions, null);
    if (v.errors.length || (v.warnings.length && !askWarn)) {
      $('askMsg').textContent = v.errors.concat(v.warnings).join(' ');
      askWarn = !v.errors.length; renderPad();
      return;
    }
    $('askN').blur(); $('askN').value = ''; nb = null; tb = 0; choisi = null; askReset();
    if (!seul) return saveSession(null, d, t);
    var rid = newKey('r-');
    commit([restockEvent(rid, d, false)], '+' + plur(t, 'tube') + ' aujourd\'hui', function () { return [restockEvent(rid, d, true)]; });
  });
  $('askNone').addEventListener('click', function () { nb = null; choisi = null; markNone([$('ask').getAttribute('data-date')]); });

  /* ----- Fiche Séance ou Tubes -----
     o : { k: 's' | 't', x: fiche à modifier, date: jour proposé, etat: 'm' (à régler) ou 'n' (pas de séance) } */
  function fiche(o) {
    var x = o.x || null, st = currentState(), warned = false, k = o.k;
    var titre = x ? (k === 't' ? 'Modifier les tubes' : 'Modifier la séance') : o.etat ? C.longDate(o.date) : 'Ajouter';
    UI.sheet(titre, '<form id="shForm" novalidate autocomplete="off">' + (x || o.etat ? '' : '<div class="seg" id="shKind">' + UI.buttons([['s', 'Séance'], ['t', 'Tubes']]) + '</div>') +
      '<label class="nb-l" for="shN" id="shNL"></label><div class="stepper"><button type="button" data-step="-1" aria-label="Un de moins">' + UI.icon('minus', 24, 2.6) + '</button>' +
      '<input id="shN" class="num" inputmode="numeric" maxlength="2" placeholder="?" enterkeyhint="done"><button type="button" data-step="1" aria-label="Un de plus">' + UI.icon('plus', 24, 2.6) + '</button></div>' +
      '<div class="nb-h" id="shHint"></div>' + (x ? '' : '<div class="lab" style="margin-bottom:6px">Date</div><div class="dates" id="shDates"></div>') +
      '<label class="autre"><span>' + (x ? 'Date' : 'Autre date') + '</span><input id="shDate" class="f" type="date"></label>' +
      '<div class="err" id="shErr" aria-live="polite"></div><button type="submit" class="save" id="shSave">Enregistrer</button>' +
      (x ? '<button type="button" class="del" id="shDel">Supprimer</button>' : o.etat === 'm' ? '<button type="button" class="del" id="shNone">Pas de séance ce jour-là</button>' : o.etat === 'n' ? '<button type="button" class="del" id="shUndo">Remettre ce jour à régler</button>' : '') + '</form>');
    var n = $('shN'), date = $('shDate'), base = moyenneSaison();
    function reset() { warned = false; $('shErr').textContent = ''; $('shSave').textContent = 'Enregistrer'; }
    function hint() {
      var v = parseInt(n.value, 10), a = C.stats(deSaison(st.sessions, UI.season), {}).avgPlayers;
      $('shHint').textContent = k === 't' ? (v > 0 ? v * C.PER_TUBE + ' volants' : '') : a ? 'Moyenne de la saison : ' + moy(a) : '';
    }
    function marquer() { if (!x) $('shDates').querySelectorAll('button').forEach(function (b) { b.setAttribute('aria-pressed', String(b.getAttribute('data-v') === date.value)); }); }
    function init() {
      var cr = C.derniersCreneaux(today(), 3), regler = aRegler(st);
      if ((k === 't' || !regler.length) && cr[0] !== today()) cr = [today()].concat(cr.slice(0, 2));
      n.value = x ? (k === 't' ? x.tubes : x.players) : k === 't' ? 1 : '';
      date.value = x ? x.date : o.date || (k === 't' ? today() : regler[0] || today());
      $('shNL').textContent = k === 't' ? 'Tubes sortis pour les joueurs' : 'Nombre de joueurs';
      if (!x) $('shDates').innerHTML = UI.buttons(cr.map(function (d) { return [d, d === today() ? 'Aujourd\'hui' : jourCourt(d)]; }));
      marquer(); hint(); reset();
    }
    if ($('shKind')) { var kind = UI.choice($('shKind'), function (v) { k = v; init(); }); kind.set(k); }
    init();
    if (!x && k === 's') n.focus();   // dans le geste de l'utilisateur : le clavier numérique s'ouvre
    $('shForm').addEventListener('click', function (e) {
      var b = e.target.closest('button'); if (!b) return;
      if (b.hasAttribute('data-step')) { pas(n, Number(b.getAttribute('data-step')), k === 't' ? 1 : base, k === 't' ? 1 : 0, k === 't' ? 40 : 60); hint(); reset(); }
      else if (b.closest('#shDates')) { date.value = b.getAttribute('data-v'); marquer(); reset(); }
    });
    n.addEventListener('input', function () { chiffres(n); hint(); reset(); });
    date.addEventListener('change', function () { marquer(); reset(); });
    $('shForm').addEventListener('submit', function (e) {
      e.preventDefault();
      var v = parseInt(n.value, 10), d, r;
      if (isNaN(v)) { $('shErr').textContent = k === 't' ? 'Indiquez le nombre de tubes.' : 'Indiquez le nombre de joueurs.'; n.focus(); return; }
      if (k === 't') { d = { date: date.value, tubes: v }; r = C.validateRestock(d, today()); }
      else { d = { date: date.value, players: v, tubes: x ? x.tubes : 0 }; r = C.validateSession(d, today(), st.sessions, x && x.id); }
      if (r.errors.length || (r.warnings.length && !warned)) {
        $('shErr').innerHTML = r.errors.concat(r.warnings).map(esc).join('<br>');
        if (!r.errors.length) { warned = true; $('shSave').textContent = 'Confirmer quand même'; }
        return;
      }
      UI.closeSheet();
      if (k === 's') return saveSession(x, d);
      var rid = x ? x.id : newKey('r-');
      commit([restockEvent(rid, d, false)], x ? 'Tubes modifiés' : '+' + plur(d.tubes, 'tube'), function () { return [x ? restockEvent(rid, x, false) : restockEvent(rid, d, true)]; });
    });
    if (x) UI.confirmTwice($('shDel'), function () {
      var ev = k === 't' ? restockEvent : sessionEvent;
      UI.closeSheet(); commit([ev(x.id, x, true)], k === 't' ? 'Tubes supprimés' : 'Séance supprimée', function () { return [ev(x.id, x, false)]; });
    });
    if ($('shNone')) $('shNone').addEventListener('click', function () { UI.closeSheet(); markNone([o.date]); });
    if ($('shUndo')) $('shUndo').addEventListener('click', function () {
      UI.closeSheet(); commit([noSessionEvent(o.date, true)], jourCourt(o.date) + ' : à régler', function () { return [noSessionEvent(o.date, false)]; });
    });
  }

  /* ----- Navigation et listes ----- */
  function go(view) { tubesSeuls = reglerOuvert = false; choisi = null; UI.show('volants', view); }
  $('tabVolants').addEventListener('click', function (e) {
    var b = e.target.closest('button'); if (!b) return;
    var k = b.getAttribute('data-k');
    if (b.id === 'reglerBtn') { reglerOuvert = !reglerOuvert; render(); }
    else if (b.id === 'volTubes') { tubesSeuls = !tubesSeuls; render(); }
    else if (b.id === 'volAutre' || b.id === 'askAutre') fiche({ k: 's' });
    else if (k === 'm') { choisi = b.getAttribute('data-date'); nb = null; render(); $('scroll').scrollTop = 0; }
    else if (b.id === 'noneAll') { var st = currentState(); markNone(aRegler(st).filter(function (d) { return d < today(); })); }
    else if (k === 'n') fiche({ k: 's', date: b.getAttribute('data-date'), etat: k });
    else if (k) {
      var x = currentState()[k === 's' ? 'sessions' : 'restocks'].filter(function (y) { return y.id === b.getAttribute('data-id'); })[0];
      if (x) fiche({ k: k, x: x });
    }
  });
  /* L'historique garde son état, ouvert ou fermé, d'une fois sur l'autre. */
  try { $('volHist').open = localStorage.getItem('volants-hist') === '1'; } catch (e) {}
  $('volHist').addEventListener('toggle', function () { try { localStorage.setItem('volants-hist', this.open ? '1' : '0'); } catch (e) {} });
  $('hist').addEventListener('click', function (e) {
    var b = e.target.closest('[data-hid]'); if (!b) return;
    var ev = events.filter(function (y) { return y.id === b.getAttribute('data-hid'); })[0];
    if (ev) addEvents([ficheEvent(ev, false)]).then(function () { $('backupMsg').textContent = 'Version rétablie : ' + fmtDate(ev.date) + '.'; });
  });

  var mod = {
    root: 'tabVolants', view: 'home',
    seasons: function () { var st = currentState(); return st.sessions.concat(st.restocks).map(function (x) { return C.saisonOf(x.date); }); },
    render: render, go: go, reglages: renderReglages
  };
  UI.register('volants', mod);

  // Prix du tube : un événement « settings » par changement réel
  var settingsTimer = null;
  $('sPrice').addEventListener('input', function () {
    clearTimeout(settingsTimer);
    settingsTimer = setTimeout(function () {
      var pr = $('sPrice').value.trim().replace(',', '.'), price = pr === '' ? C.DEFAULT_SETTINGS.tubePrice : Number(pr);
      if (isNaN(price) || price < 0 || price > 200) return;
      if (currentState().settings.tubePrice === price) return;
      addEvents([{ id: newId(), ts: new Date().toISOString(), type: 'settings', tubePrice: price }]);
    }, 700);
  });

  /* ---------- Sauvegarde : configuration, export, import ---------- */
  $('syncAlert').addEventListener('click', function () { UI.openReglages(cfg.url && cfg.token ? null : 'backupCard'); });
  $('btnSync').addEventListener('click', function () {
    cfg.url = $('cUrl').value.trim(); cfg.token = $('cToken').value.trim(); cfgSave();
    if (!/^https:\/\/script\.google\.com\/macros\/s\/[\w-]+\/exec$/.test(cfg.url)) { $('backupMsg').textContent = 'L\'adresse doit ressembler à https://script.google.com/macros/s/…/exec'; return; }
    if (!cfg.token) { $('backupMsg').textContent = 'Renseignez le code secret.'; return; }
    $('backupMsg').textContent = 'Synchronisation…';
    sync().then(function (r) {
      $('backupMsg').textContent = r.ok ? 'Synchronisation réussie : ' + events.length + ' événement(s) dans le Sheet.' : 'Échec : ' + r.reason;
    });
  });
  $('btnRestore').addEventListener('click', function () {
    cfg.url = $('cUrl').value.trim(); cfg.token = $('cToken').value.trim(); cfgSave(); restoreFromSheet();
  });

  function exportJson() {
    UI.download('volants-' + today() + '.json', JSON.stringify({ app: 'volants', version: 1, exportedAt: new Date().toISOString(), events: events.map(strip) }, null, 1), 'application/json');
  }
  $('btnExport').addEventListener('click', exportJson);
  $('btnCsv').addEventListener('click', function () { UI.download('volants-' + today() + '.csv', C.csv(currentState().sessions, currentState().restocks), 'text/csv'); });
  $('btnImport').addEventListener('click', function () { $('fileImport').click(); });
  $('fileImport').addEventListener('change', function () {
    var f = this.files && this.files[0]; if (!f) return;
    var rd = new FileReader();
    rd.onload = function () {
      try {
        var j = JSON.parse(rd.result), list = Array.isArray(j) ? j : j.events;
        if (!Array.isArray(list)) throw new Error('format');
        var added = C.mergeEvents(events, list);
        if (!added.length) { $('backupMsg').textContent = 'Fichier lu : rien de nouveau à importer.'; return; }
        addEvents(added, false).then(function () { $('backupMsg').textContent = added.length + ' élément(s) importé(s).'; });
      } catch (err) { $('backupMsg').textContent = 'Fichier non reconnu : rien n\'a été modifié.'; }
    };
    rd.readAsText(f); this.value = '';
  });

  /* ---------- Mode sécurité : si quelque chose plante, les données restent exportables ---------- */
  function showFatal(err) {
    var f = $('fatal');
    f.hidden = false;
    f.innerHTML = 'Un problème est survenu dans l\'affichage, mais vos données ne sont pas touchées (' + events.length + ' événements conservés).<br>' +
      '<div class="btns"><button class="pill" id="fxExport">Exporter mes données</button><button class="pill" id="fxReload">Recharger</button></div>';
    var a = document.getElementById('fxExport'), r = document.getElementById('fxReload');
    if (a) a.onclick = exportJson;
    if (r) r.onclick = function () { location.reload(); };
    try { console.error(err); } catch (e) {}
  }
  window.addEventListener('error', function (e) { showFatal(e.error || e.message); });
  window.addEventListener('unhandledrejection', function (e) { showFatal(e.reason); });

  /* ---------- Démarrage ---------- */
  function init() {
    cfgLoad();
    return idbOpen().then(function (d) { db = d; return idbAll(); }).then(function (fromIdb) {
      // Fusion IndexedDB + miroir : si l'un des deux est abîmé ou vidé, l'autre le complète.
      events = fromIdb.slice();
      var extra = C.mergeEvents(events, mirrorLoad());
      extra.forEach(function (e) { events.push(e); });
      var toPersist = extra.slice();
      if (!events.length) {
        SEED.forEach(function (s) {
          var e = { id: 'seed-' + s[0], ts: SEED_TS, type: 'session', sid: 'seed-' + s[0], date: s[1], players: s[2], tubes: 0, deleted: false, synced: false };
          events.push(e); toPersist.push(e);
        });
        SEED_RESTOCKS.forEach(function (r) {
          var e = { id: 'seed-r-' + r[0], ts: SEED_TS, type: 'restock', rid: 'seed-r-' + r[0], date: r[1], tubes: r[2], deleted: false, synced: false };
          events.push(e); toPersist.push(e);
        });
      }
      mirrorSave();
      return idbPut(toPersist);
    }).then(function () {
      render();
      if (navigator.storage && navigator.storage.persist) {
        navigator.storage.persist().then(function (p) { persisted = p; renderBackupInfo(); }).catch(function () {});
      }
      if (cfg.url && cfg.token) scheduleSync(800);
    });
  }

  window.addEventListener('online', function () { scheduleSync(500); });
  document.addEventListener('visibilitychange', function () { if (document.visibilityState === 'visible') scheduleSync(800); });

  if ('serviceWorker' in navigator) { window.addEventListener('load', function () { navigator.serviceWorker.register('sw.js').catch(function () {}); }); }

  init().catch(showFatal);
  window.__volants = { events: function () { return events; }, sync: sync };
})();
