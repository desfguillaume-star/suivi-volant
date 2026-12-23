/* Base commune : barre du bas (Séances, Argent, Membres, Bilan), réglages, fiche qui monte du bas, message bref, icônes.
   Deux modules, « volants » et « compta », s'enregistrent avec UI.register(nom, { root, view, seasons, render, go }).
   Bilan montre la vue « stats » de l'un ou de l'autre. */
(function () {
  'use strict';
  var $ = function (id) { return document.getElementById(id); };
  var mods = {}, sheetSuspended = false, toastTimer = null;

  var ICONS = {
    virement: 'M4 9h15l-4-4M20 15H5l4 4',
    'chèque': 'M3 6h18v12H3zM7 14h5M16 14h1M7 10h10',
    'espèces': 'M3 7h18v10H3zM12 14.5a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5M6.5 12h.01M17.5 12h.01',
    carte: 'M4 5h16a1 1 0 0 1 1 1v12a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1M3 10h18M7 15h3',
    depot: 'M12 3v11M8 10l4 4 4-4M4 16v4h16v-4',
    argent: 'M4 7h16v12H4zM4 7l11-3v3M15 13h2', membres: 'M9 11a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7M3 20c0-4 2.5-6 6-6s6 2 6 6M16 5a3 3 0 0 1 0 6M17 14c2.5.5 4 2.5 4 6', cal: 'M4 6h16v14H4zM4 11h16M8 3v4M16 3v4', stats: 'M5 20v-8M12 20V4M19 20v-5',
    plus: 'M12 5v14M5 12h14', minus: 'M5 12h14', close: 'M6 6l12 12M18 6L6 18', down: 'M6 9l6 6 6-6', filtre: 'M4 7h10M18 7h2M4 17h2M10 17h10M16 5v4M8 15v4'
  };
  function icon(name, size, width) {
    return '<svg aria-hidden="true" width="' + (size || 20) + '" height="' + (size || 20) + '" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="' + (width || 2) + '" stroke-linecap="round" stroke-linejoin="round"><path d="' + (ICONS[name] || ICONS.virement) + '"/></svg>';
  }
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function today() { var d = new Date(); d.setMinutes(d.getMinutes() - d.getTimezoneOffset()); return d.toISOString().slice(0, 10); }
  function plur(n, mot) { return n + ' ' + mot + (n > 1 ? 's' : ''); }

  /* ---------- navigation ---------- */
  function mod() { return mods[UI.tab]; }
  /* Barre du bas : [module, vue, nom, icône]. « Bilan » garde le dernier choix, Volants ou Argent. */
  var NAV = [['volants', 'home', 'Séances', 'cal'], ['compta', 'ops', 'Argent', 'argent'], ['compta', 'membres', 'Membres', 'membres'], ['', 'stats', 'Bilan', 'stats']], bilan = 'volants';
  function actif(n) { return n[1] === mod().view && (!n[0] || n[0] === UI.tab); }
  function show(tab, view) {
    UI.tab = tab;
    var m = mod(); if (!m) return;
    m.view = view || m.view;
    var stats = m.view === 'stats'; if (stats) bilan = tab;
    document.querySelectorAll('[data-tab]').forEach(function (e) { e.hidden = e.getAttribute('data-tab') !== tab; });
    $(m.root).querySelectorAll('[data-view]').forEach(function (e) { e.hidden = e.getAttribute('data-view') !== m.view; });
    $('bilanSeg').hidden = !stats;
    $('bilanSeg').querySelectorAll('button').forEach(function (b) { b.setAttribute('aria-pressed', String(b.getAttribute('data-t') === tab)); });
    $('title').textContent = NAV.filter(actif)[0][2];
    $('nav').innerHTML = NAV.map(function (n, i) {
      return '<button type="button" class="n" data-i="' + i + '" aria-pressed="' + actif(n) + '"><span>' + icon(n[3], 23) + '</span>' + n[2] + '</button>';
    }).join('');
    $('scroll').scrollTop = 0; $('toast').classList.remove('on');
    m.render();
    if (m.shown) m.shown();
  }

  /* Saison affichée, commune aux deux onglets : la saison en cours par défaut. */
  function saisonEnCours() { var t = today(), y = Number(t.slice(0, 4)), s = Number(t.slice(5, 7)) >= 9 ? y : y - 1; return s + '/' + (s + 1); }
  function refreshSeasons() {
    var set = {}, cur = saisonEnCours(); set[cur] = true;
    Object.keys(mods).forEach(function (k) { mods[k].seasons().forEach(function (s) { set[s] = true; }); });
    if (!UI.season || !set[UI.season]) UI.season = cur;
    $('season').innerHTML = Object.keys(set).sort().reverse().map(function (s) { return '<option' + (s === UI.season ? ' selected' : '') + '>' + s + '</option>'; }).join('');
    $('seasonShort').textContent = UI.season.replace(/20(\d\d)/g, '$1');
    return UI.season;
  }

  /* ---------- fiche qui monte du bas ---------- */
  function sheet(title, html, mount) {
    var d = $('sheet');
    d.innerHTML = '<div class="sh-top"><h2 id="shTitle">' + esc(title) + '</h2><button type="button" class="sh-x" data-close aria-label="Fermer">' + icon('close', 22, 2.2) + '</button></div>' + html;
    if (!d.open) d.showModal();
    d.scrollTop = 0;
    if (mount) mount(d);
  }
  function openReglages(id) {
    var d = $('reglages');
    if (!d.open) d.showModal();
    d.scrollTop = 0;
    Object.keys(mods).forEach(function (k) { if (mods[k].reglages) mods[k].reglages(); });
    if (id) { $(id).open = true; $(id).scrollIntoView({ block: 'start' }); }
  }
  function closeSheet() { if ($('sheet').open) $('sheet').close(); }
  /* Boutons à choix unique (sens, mode de paiement…) : rend une fonction pour lire et changer la valeur. */
  function choice(box, onPick) {
    var val = null;
    function set(v) { val = v; box.querySelectorAll('button').forEach(function (b) { b.setAttribute('aria-pressed', String(b.getAttribute('data-v') === v)); }); }
    box.addEventListener('click', function (e) { var b = e.target.closest('button'); if (!b) return; set(b.getAttribute('data-v')); if (onPick) onPick(val); });
    return { get: function () { return val; }, set: set };
  }
  function buttons(list) { return list.map(function (x) { return '<button type="button" data-v="' + esc(x[0]) + '" aria-pressed="false">' + (x[2] ? icon(x[2]) : '') + esc(x[1]) + '</button>'; }).join(''); }
  /* Suppression en deux touches, sur le même bouton. */
  function confirmTwice(btn, fn) {
    var txt = btn.textContent, armed = false;
    btn.addEventListener('click', function () {
      if (armed) { fn(); return; }
      armed = true; btn.textContent = 'Toucher de nouveau pour confirmer';
      setTimeout(function () { armed = false; btn.textContent = txt; }, 4000);
    });
  }

  /* ---------- message bref ---------- */
  function toast(text, actionLabel, action) {
    var t = $('toast'), b = $('toastBtn');
    $('toastText').textContent = text;
    b.hidden = !actionLabel; b.textContent = actionLabel || '';
    b.onclick = actionLabel ? function () { t.classList.remove('on'); action(); } : null;
    t.classList.add('on');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { t.classList.remove('on'); }, actionLabel ? 7000 : 2500);
  }
  function download(name, text, type) {
    var a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([text], { type: type })); a.download = name; document.body.appendChild(a); a.click();
    setTimeout(function () { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
  }

  var UI = window.UI = {
    tab: 'volants', season: null, icon: icon, esc: esc, today: today, plur: plur, show: show, refreshSeasons: refreshSeasons, saisonEnCours: saisonEnCours,
    sheet: sheet, closeSheet: closeSheet, openReglages: openReglages, choice: choice, buttons: buttons, confirmTwice: confirmTwice, toast: toast, download: download,
    register: function (name, m) { mods[name] = m; }
  };

  document.addEventListener('DOMContentLoaded', function () {
    document.querySelectorAll('details.acc>summary').forEach(function (s) { (s.querySelector('.r') || s).insertAdjacentHTML('beforeend', icon('down', 16, 2.5)); });
    $('bilanSeg').addEventListener('click', function (e) { var b = e.target.closest('button'); if (b) show(b.getAttribute('data-t'), 'stats'); });
    $('season').addEventListener('change', function () { UI.season = this.value; mod().render(); refreshSeasons(); $('scroll').scrollTop = 0; });
    $('nav').addEventListener('click', function (e) {
      var b = e.target.closest('button'); if (!b) return;
      var n = NAV[Number(b.getAttribute('data-i'))]; mods[n[0] || bilan].go(n[1]);
    });
    $('btnReg').addEventListener('click', function () { openReglages(); });
    $('reglages').querySelector('.sh-x').innerHTML = icon('close', 22, 2.2);
    var d = $('sheet'), g = $('reglages');
    [d, g].forEach(function (x) {
      x.addEventListener('click', function (e) {
        if (e.target.closest('[data-close]')) return x.close();
        if (e.target === x) { var r = x.getBoundingClientRect(); if (e.clientY && e.clientY < r.top) x.close(); }   // toucher au-dessus de la fiche
      });
    });
    // Verrou : la fiche ouverte est mise de côté, puis rendue telle quelle au déverrouillage.
    window.addEventListener('app-locked', function () { if (g.open) g.close(); if (d.open) { sheetSuspended = true; d.close(); } });
    window.addEventListener('app-unlocked', function () { if (sheetSuspended) { sheetSuspended = false; d.showModal(); } });
    show('volants', 'home');
  });
})();
