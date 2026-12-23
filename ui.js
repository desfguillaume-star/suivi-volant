/* Base commune aux deux onglets : navigation, bandeau, fiche qui monte du bas, message bref, icônes.
   Chaque onglet s'enregistre avec UI.register(nom, { nav, seasons, render, add, addLabel }). */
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
    home: 'M4 11l8-7 8 7v9h-5v-6H9v6H4z', ops: 'M4 6h16M4 12h16M4 18h10', cal: 'M4 6h16v14H4zM4 11h16M8 3v4M16 3v4', stats: 'M5 20v-8M12 20V4M19 20v-5',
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
  function show(tab, view) {
    UI.tab = tab;
    var m = mod(); if (!m) return;
    m.view = view || m.view;
    document.querySelectorAll('.tab').forEach(function (b) { b.setAttribute('aria-pressed', String(b.getAttribute('data-t') === tab)); });
    document.querySelectorAll('[data-tab]').forEach(function (e) { e.toggleAttribute('hidden', e.getAttribute('data-tab') !== tab); });   // « hidden » n'existe pas comme propriété sur un SVG
    $(m.root).querySelectorAll('[data-view]').forEach(function (e) { e.hidden = e.getAttribute('data-view') !== m.view; });
    renderNav(); $('scroll').scrollTop = 0; $('toast').classList.remove('on');
    m.render();
    if (m.shown) m.shown();
  }
  function renderNav() {
    var m = mod();
    $('nav').hidden = !m.nav;
    if (!m.nav) return;
    $('nav').setAttribute('aria-label', tabLabel());
    $('nav').innerHTML = m.nav.map(function (n) {
      return '<button type="button" class="n" data-go="' + n[0] + '" aria-pressed="' + (n[0] === m.view) + '">' + icon(n[2], 23) + n[1] + '</button>';
    }).join('') + '<button type="button" class="plus" data-add aria-label="' + esc(m.addLabel) + '">' + icon('plus', 26, 2.6) + '</button>';
  }
  function tabLabel() { return UI.tab === 'compta' ? 'Compta' : 'Volants'; }

  /* Saison affichée, commune aux deux onglets : la saison en cours par défaut. */
  function saisonEnCours() { var t = today(), y = Number(t.slice(0, 4)), s = Number(t.slice(5, 7)) >= 9 ? y : y - 1; return s + '/' + (s + 1); }
  function refreshSeasons() {
    var set = {}, cur = saisonEnCours(); set[cur] = true;
    Object.keys(mods).forEach(function (k) { mods[k].seasons().forEach(function (s) { set[s] = true; }); });
    if (!UI.season || !set[UI.season]) UI.season = cur;
    $('season').innerHTML = Object.keys(set).sort().reverse().map(function (s) { return '<option' + (s === UI.season ? ' selected' : '') + '>' + s + '</option>'; }).join('');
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
    sheet: sheet, closeSheet: closeSheet, choice: choice, buttons: buttons, confirmTwice: confirmTwice, toast: toast, download: download,
    register: function (name, m) { mods[name] = m; }
  };

  document.addEventListener('DOMContentLoaded', function () {
    document.querySelectorAll('details.acc>summary').forEach(function (s) { (s.querySelector('.r') || s).insertAdjacentHTML('beforeend', icon('down', 16, 2.5)); });
    document.querySelectorAll('.tab').forEach(function (b) { b.addEventListener('click', function () { show(b.getAttribute('data-t')); }); });
    $('season').addEventListener('change', function () { UI.season = this.value; mod().render(); $('scroll').scrollTop = 0; });
    $('nav').addEventListener('click', function (e) {
      var b = e.target.closest('button'); if (!b) return;
      if (b.hasAttribute('data-add')) mod().add(); else if (mod().go) mod().go(b.getAttribute('data-go')); else show(UI.tab, b.getAttribute('data-go'));
    });
    var d = $('sheet');
    d.addEventListener('click', function (e) {
      if (e.target.closest('[data-close]')) return closeSheet();
      if (e.target === d) { var r = d.getBoundingClientRect(); if (e.clientY && e.clientY < r.top) closeSheet(); }   // toucher au-dessus de la fiche
    });
    // Verrou : la fiche ouverte est mise de côté, puis rendue telle quelle au déverrouillage.
    window.addEventListener('app-locked', function () { if (d.open) { sheetSuspended = true; d.close(); } });
    window.addEventListener('app-unlocked', function () { if (sheetSuspended) { sheetSuspended = false; d.showModal(); } });
    show('volants', 'home');
  });
})();
