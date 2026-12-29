/* Filmsammlung – Liquid Glass. Statische Web-App über dem bestehenden Apps Script. */
(function () {
  "use strict";

  const API = "https://script.google.com/macros/s/AKfycbw1l_K8sPp02cIPQjlzTwxGxG6Ce2B_oQ6KMKc6G6sQk6-MDACaYW71OlzWOaRWtibzqA/exec";
  const FORMATE_STD = ["DVD", "Blu-ray", "4K UHD", "Sonstiges"];
  const TABS = ["scan", "search", "lists", "stats", "shop"];

  const $ = (s, r = document) => r.querySelector(s);

  /* Neue Version auf GitHub? Dann einmal frisch laden – am Handy hält der Zwischenspeicher sonst alte Dateien fest. */
  function versionPruefen() {
    if (location.protocol === "file:") return;
    const meta = document.querySelector('meta[name="app-version"]');
    const jetzt = meta ? meta.content : "";
    fetch("./?nocache=" + Date.now(), { cache: "no-store" }).then((r) => r.text()).then((html) => {
      const m = html.match(/name="app-version" content="([^"]+)"/);
      if (!m || m[1] === jetzt) return;
      try { if (sessionStorage.getItem("fs_neu") === m[1]) return; sessionStorage.setItem("fs_neu", m[1]); } catch { /* egal */ }
      location.replace(location.pathname + "?v=" + encodeURIComponent(m[1]) + location.hash);
    }).catch(() => {});
  }
  versionPruefen();
  // Am Handy bleibt die App oft im Hintergrund offen – beim Zurückholen auch nach Updates schauen
  document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") versionPruefen(); });
  const $$ = (s, r = document) => Array.from(r.querySelectorAll(s));
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const icon = (id) => `<svg aria-hidden="true"><use href="#i-${id}"/></svg>`;

  const store = {
    get(k) { try { return localStorage.getItem(k); } catch { return null; } },
    set(k, v) { try { v === null ? localStorage.removeItem(k) : localStorage.setItem(k, v); } catch { /* egal */ } },
  };

  const state = {
    pin: null,
    formate: FORMATE_STD.slice(),
    tab: "scan",
    liste: "Sammlung",
    layout: store.get("fs_layout") || "grid",
    daten: { Sammlung: null, Wunschliste: null },
    postersSupported: true,
    posters: loadPosterCache(),
    genres: loadGenreCache(),
    genresSupported: true,
    dekadenOffen: store.get("fs_dekaden") === "1",
  };

  /* ------------------------------------------------------------ API */

  class ApiError extends Error { constructor(m, wrongPin) { super(m); this.wrongPin = !!wrongPin; } }

  async function api(action, daten = {}, pin = state.pin) {
    let res, json;
    try {
      res = await fetch(API, { method: "POST", headers: { "Content-Type": "text/plain;charset=utf-8" }, body: JSON.stringify({ action, pin, ...daten }) });
      json = await res.json();
    } catch {
      throw new ApiError("Keine Verbindung. Prüf dein Netz und versuch es noch einmal.");
    }
    if (!json.ok) {
      const msg = json.fehler || "Unbekannter Fehler";
      const wrong = /falsche pin/i.test(msg);
      if (wrong && action !== "login") logout();
      throw new ApiError(msg, wrong);
    }
    return json;
  }

  /* ------------------------------------------------------------ Poster */

  function loadPosterCache() {
    store.set("fs_posters", null); // alte Version mit gespeicherten Fehlversuchen
    try { return JSON.parse(store.get("fs_posters2") || "{}"); } catch { return {}; }
  }
  function savePosterCache() {
    const keys = Object.keys(state.posters);
    if (keys.length > 1500) keys.slice(0, keys.length - 1500).forEach((k) => delete state.posters[k]);
    const nurTreffer = {};
    Object.keys(state.posters).forEach((k) => { if (state.posters[k]) nurTreffer[k] = state.posters[k]; });
    store.set("fs_posters2", JSON.stringify(nurTreffer));
  }
  const pkey = (titel, jahr) => `${titel}|${jahr || ""}`;

  function loadGenreCache() {
    try { return JSON.parse(store.get("fs_genres") || "{}"); } catch { return {}; }
  }
  function saveGenreCache() {
    const nurTreffer = {};
    Object.keys(state.genres).forEach((k) => { if (state.genres[k] && state.genres[k].length) nurTreffer[k] = state.genres[k]; });
    store.set("fs_genres", JSON.stringify(nurTreffer));
  }
  /** TMDB-Genre-IDs → deutsche Namen */
  const GENRE_NAMEN = {
    28: "Action", 12: "Abenteuer", 16: "Animation", 35: "Komödie", 80: "Krimi", 99: "Dokumentarfilm",
    18: "Drama", 10751: "Familie", 14: "Fantasy", 36: "Historie", 27: "Horror", 10402: "Musik",
    9648: "Mystery", 10749: "Liebesfilm", 878: "Science-Fiction", 10770: "TV-Film", 53: "Thriller",
    10752: "Kriegsfilm", 37: "Western",
  };

  function posterHtml(titel, jahr, size, url) {
    const k = pkey(titel, jahr);
    const u = url || state.posters[k] || "";
    return `<div class="poster ${size}${u ? " has-img" : ""}" data-pk="${esc(k)}">
      ${u ? `<img src="${esc(u)}" alt="" loading="lazy" onload="this.classList.add('loaded')" onerror="this.parentNode.classList.remove('has-img');this.remove()">` : ""}
      <div class="ph">${size === "sm" ? icon("film") : esc(titel)}</div></div>`;
  }

  let posterQueue = new Map();
  const posterVersucht = new Set(); // ohne Cover: pro Sitzung nur einmal nachfragen
  let posterTimer = null;
  function wantPosters(items) {
    if (!state.postersSupported) return;
    items.forEach((x) => {
      const k = pkey(x.titel, x.jahr);
      if ((state.posters[k] && (state.genres[k] || !state.genresSupported)) || posterVersucht.has(k)) return;
      posterVersucht.add(k);
      posterQueue.set(k, { titel: x.titel, jahr: x.jahr || "" });
    });
    clearTimeout(posterTimer);
    posterTimer = setTimeout(() => { flushPosters(); flushPosters(); }, 120);
  }

  /** Cover nur für sichtbare Kacheln anfragen – so laden auch große Sammlungen vollständig. */
  const posterSicht = "IntersectionObserver" in window ? new IntersectionObserver((eintraege) => {
    const sichtbar = [];
    eintraege.forEach((e) => {
      if (!e.isIntersecting) return;
      posterSicht.unobserve(e.target);
      const pk = e.target.dataset.pk || "";
      const i = pk.lastIndexOf("|");
      sichtbar.push({ titel: pk.slice(0, i), jahr: pk.slice(i + 1) });
    });
    if (sichtbar.length) wantPosters(sichtbar);
  }, { rootMargin: "600px 0px" }) : null;
  function beobachtePoster(root) {
    $$(".poster:not(.has-img)", root).forEach((el) => (posterSicht ? posterSicht.observe(el) : wantPosters([{ titel: el.dataset.pk.split("|")[0], jahr: el.dataset.pk.split("|")[1] }])));
  }
  let posterLaeuft = 0;
  async function flushPosters() {
    if (!posterQueue.size || !state.postersSupported || posterLaeuft >= 2) return;
    posterLaeuft++;
    const batch = Array.from(posterQueue.values()).slice(0, 12);
    batch.forEach((f) => posterQueue.delete(pkey(f.titel, f.jahr)));
    try {
      const r = await api("posters", { filme: batch });
      Object.assign(state.posters, r.poster || {});
      savePosterCache();
      if (r.genres) { Object.assign(state.genres, r.genres); saveGenreCache(); }
      else state.genresSupported = false;
      applyPosters();
      if (state.tab === "stats") renderGenres();
    } catch (e) {
      if (/unbekannte aktion/i.test(e.message)) { state.postersSupported = false; posterQueue.clear(); }
      else batch.forEach((f) => posterVersucht.delete(pkey(f.titel, f.jahr))); // Netzfehler: später erneut
    } finally { posterLaeuft--; }
    if (posterQueue.size) setTimeout(flushPosters, 60);
    else if (state.tab === "stats" && !posterLaeuft) renderGenres();
  }
  function applyPosters() {
    $$(".poster:not(.has-img)").forEach((el) => {
      const u = state.posters[el.dataset.pk];
      if (!u) return;
      el.classList.add("has-img");
      const img = new Image();
      img.alt = ""; img.onload = () => img.classList.add("loaded");
      img.onerror = () => { el.classList.remove("has-img"); img.remove(); };
      img.src = u;
      el.prepend(img);
    });
  }

  /* ------------------------------------------------------------ Toast */

  let toastTimer;
  function toast(msg, kind = "ok") {
    const t = $("#toast");
    t.className = `toast glass ${kind}`;
    t.innerHTML = `${icon(kind === "ok" ? "check" : "x")}<span>${esc(msg)}</span>`;
    t.hidden = false;
    requestAnimationFrame(() => requestAnimationFrame(() => t.classList.add("in")));
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { t.classList.remove("in"); setTimeout(() => (t.hidden = true), 400); }, kind === "ok" ? 2400 : 3800);
  }

  /* ------------------------------------------------------------ Sheet */

  let openSheet = null;
  function sheet({ title = "", body = "", foot = "", center = false, onClose } = {}) {
    closeSheet(true, true);
    const root = $("#sheet-root");
    const bd = document.createElement("div");
    bd.className = "backdrop";
    const el = document.createElement("div");
    el.className = `sheet glass${center ? " center" : ""}`;
    el.setAttribute("role", "dialog");
    el.setAttribute("aria-modal", "true");
    el.innerHTML = `${center ? "" : '<div class="grabber"></div>'}
      <div class="sheet-head"><h2>${esc(title)}</h2><button class="sheet-close" aria-label="Schließen">${icon("x")}</button></div>
      <div class="sheet-body"></div><div class="sheet-foot"></div>`;
    const b = $(".sheet-body", el), f = $(".sheet-foot", el);
    if (typeof body === "string") b.innerHTML = body; else b.append(body);
    if (typeof foot === "string") f.innerHTML = foot; else f.append(foot);
    if (!foot) f.remove();
    root.append(bd, el);
    const api = { el, body: b, foot: f, close: () => closeSheet(), onClose };
    openSheet = api;
    bd.addEventListener("click", () => closeSheet());
    $(".sheet-close", el).addEventListener("click", () => closeSheet());
    requestAnimationFrame(() => requestAnimationFrame(() => { bd.classList.add("in"); el.classList.add("in"); }));
    enableSwipe(el);
    return api;
  }
  function closeSheet(instant, silent) {
    const s = openSheet;
    if (!s) return;
    openSheet = null;
    const bd = s.el.previousElementSibling;
    s.el.classList.remove("in");
    bd && bd.classList.remove("in");
    const rm = () => { s.el.remove(); bd && bd.remove(); };
    instant ? rm() : setTimeout(rm, 380);
    if (!silent && s.onClose) s.onClose();
  }
  function enableSwipe(el) {
    if (el.classList.contains("center")) return;
    let y0 = null, dy = 0;
    const head = [$(".grabber", el), $(".sheet-head", el)];
    head.forEach((h) => {
      if (!h) return;
      h.addEventListener("touchstart", (e) => { y0 = e.touches[0].clientY; el.style.transition = "none"; }, { passive: true });
      h.addEventListener("touchmove", (e) => { if (y0 === null) return; dy = Math.max(0, e.touches[0].clientY - y0); el.style.transform = `translateY(${dy}px)`; }, { passive: true });
      h.addEventListener("touchend", () => {
        el.style.transition = ""; el.style.transform = "";
        if (dy > 90) closeSheet();
        y0 = null; dy = 0;
      });
    });
  }
  document.addEventListener("keydown", (e) => { if (e.key === "Escape") closeSheet(); });

  function spinner(text) { return `<div class="loading-line"><span class="spin"></span>${esc(text)}</div>`; }

  /* ------------------------------------------------------------ Login */

  function showLogin() {
    $("#app").hidden = true;
    $("#login").hidden = false;
    document.body.classList.remove("on-scan");
    stopScanner();
    const inp = $("#pin");
    inp.value = "";
    $("#login-btn").disabled = true;
    setTimeout(() => inp.focus(), 50);
  }

  $("#pin").addEventListener("input", (e) => {
    e.target.value = e.target.value.replace(/\D/g, "");
    $("#login-btn").disabled = !e.target.value;
  });
  $("#login-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const pin = $("#pin").value;
    const btn = $("#login-btn");
    if (!pin || btn.disabled) return;
    btn.disabled = true;
    btn.innerHTML = '<span class="spin"></span>Anmelden';
    try {
      const r = await api("login", {}, pin);
      state.pin = pin;
      store.set("fs_pin", pin);
      setFormate(r.formate);
      startApp();
    } catch (err) {
      toast(err.message, "err");
      $("#pin").select();
    } finally {
      btn.textContent = "Anmelden";
      btn.disabled = !$("#pin").value;
    }
  });

  function setFormate(list) {
    const f = (list || []).filter((x) => FORMATE_STD.includes(x));
    state.formate = f.length ? f : FORMATE_STD.slice();
  }

  function logout() {
    store.set("fs_pin", null);
    state.pin = null;
    state.daten = { Sammlung: null, Wunschliste: null };
    closeSheet(true);
    showLogin();
  }

  /* ------------------------------------------------------------ Tabs */

  function startApp() {
    $("#login").hidden = true;
    $("#app").hidden = false;
    const fromHash = (location.hash || "").slice(1);
    switchTab(TABS.includes(fromHash) ? fromHash : "scan", true);
  }

  function switchTab(tab, force) {
    if (tab === state.tab && !force) {
      if (tab !== "scan") window.scrollTo({ top: 0, behavior: "smooth" });
      return;
    }
    if (tab !== "scan" && state.scanZiel) { state.scanZiel = null; scanBanner(); }
    state.tab = tab;
    closeSheet(true, true);
    $$(".view").forEach((v) => (v.hidden = v.dataset.view !== tab));
    $$(".tabbar button").forEach((b, i) => {
      const on = b.dataset.tab === tab;
      b.toggleAttribute("aria-current", on);
      if (on) b.setAttribute("aria-current", "page");
      if (on) $(".tab-thumb").style.transform = `translateX(${i * 100}%)`;
    });
    document.body.classList.toggle("on-scan", tab === "scan");
    try { history.replaceState(null, "", tab === "scan" ? location.pathname : `#${tab}`); } catch { /* egal */ }
    window.scrollTo(0, 0);
    if (tab === "scan") startScanner(); else stopScanner();
    if (tab === "lists") renderLists(true);
    if (tab === "stats") renderStats(true);
    if (tab === "search" && !deck.geladen && !$("#entdecken").hidden) deckLaden();
  }
  $$(".tabbar button").forEach((b) => b.addEventListener("click", () => switchTab(b.dataset.tab)));

  window.addEventListener("scroll", () => {
    const y = window.scrollY > 4;
    $$(".nav").forEach((n) => n.classList.toggle("scrolled", y));
  }, { passive: true });

  /* ------------------------------------------------------------ Scanner */

  let scanner = null, scanBusy = false, scannerStarting = false, torchOn = false;

  async function startScanner() {
    if (scanner || scannerStarting) { resumeScanner(); return; }
    if (!window.Html5Qrcode) { setTimeout(startScanner, 150); return; }
    scannerStarting = true;
    $("#scan-error").hidden = true;
    try {
      const F = window.Html5QrcodeSupportedFormats;
      const sc = new window.Html5Qrcode("reader", {
        formatsToSupport: [F.EAN_13, F.EAN_8, F.UPC_A, F.UPC_E],
        experimentalFeatures: { useBarCodeDetectorIfSupported: true },
        verbose: false,
      });
      await sc.start(
        { facingMode: "environment" },
        { fps: 12 },
        (text) => onScan(text),
        () => {},
      );
      scanner = sc;
      if (state.tab !== "scan") { stopScanner(); return; }
      try {
        const t = sc.getRunningTrackCameraCapabilities().torchFeature();
        $("#torch-btn").hidden = !t.isSupported();
      } catch { $("#torch-btn").hidden = true; }
    } catch (e) {
      const msg = String((e && e.message) || e);
      const err = $("#scan-error");
      err.innerHTML = /permission|notallowed/i.test(msg)
        ? "<strong>Kein Zugriff auf die Kamera</strong><span>Erlaube den Kamerazugriff für diese Seite in den Browser-Einstellungen, oder gib die EAN von Hand ein.</span>"
        : "<strong>Kamera startet nicht</strong><span>Du kannst die EAN-Nummer auch von Hand eingeben.</span>";
      err.hidden = false;
      $("#scan-hint").hidden = true;
    } finally {
      scannerStarting = false;
    }
  }

  function stopScanner() {
    const sc = scanner;
    scanner = null;
    torchOn = false;
    $("#torch-btn").classList.remove("on");
    if (!sc) return;
    try { sc.stop().then(() => sc.clear()).catch(() => {}); } catch { /* egal */ }
  }
  function pauseScanner() { try { scanner && scanner.pause(true); } catch { /* egal */ } }
  function resumeScanner() {
    scanBusy = false;
    $(".finder").classList.remove("hit");
    try { scanner && scanner.resume(); } catch { /* läuft schon */ }
  }

  async function setTorch(on) {
    try {
      await scanner.getRunningTrackCameraCapabilities().torchFeature().apply(on);
      torchOn = on;
      $("#torch-btn").classList.toggle("on", on);
    } catch { if (on) toast("Taschenlampe nicht verfügbar", "err"); }
  }
  $("#torch-btn").addEventListener("click", () => setTorch(!torchOn));

  function onScan(text) {
    if (scanBusy || openSheet) return;
    scanBusy = true;
    if (navigator.vibrate) navigator.vibrate(60);
    $(".finder").classList.add("hit");
    pauseScanner();
    if (torchOn) setTorch(false);
    eanGefunden(text);
  }

  /** Gescannte/getippte EAN: normal prüfen – oder zurück in den Shop, wenn von dort gestartet. */
  function eanGefunden(ean) {
    if (state.scanZiel === "shop") {
      state.scanZiel = null;
      scanBanner();
      switchTab("shop");
      shopMitEan(String(ean).replace(/\D/g, ""));
      return;
    }
    lookupEan(ean, { onDone: resumeScanner });
  }
  function scanBanner() {
    $(".scan-title").textContent = state.scanZiel === "shop" ? "Barcode für den Shop scannen" : "Barcode scannen";
  }

  $("#manual-btn").addEventListener("click", () => {
    pauseScanner();
    eanDialog((ean) => eanGefunden(ean), resumeScanner);
  });

  function eanDialog(onEan, onCancel) {
    const form = document.createElement("form");
    form.innerHTML = `<input class="field ean-input" inputmode="numeric" maxlength="14" placeholder="4010232012345" aria-label="EAN-Nummer" autocomplete="off">`;
    const btn = document.createElement("button");
    btn.className = "btn btn-primary"; btn.textContent = "Prüfen"; btn.disabled = true;
    let submitted = false;
    const s = sheet({ title: "EAN eingeben", body: form, foot: btn, center: true, onClose: () => { if (!submitted && onCancel) onCancel(); } });
    const inp = $("input", form);
    inp.addEventListener("input", () => { inp.value = inp.value.replace(/\D/g, "").slice(0, 14); btn.disabled = inp.value.length < 8; });
    const go = (e) => { e && e.preventDefault(); if (inp.value.length < 8) return; submitted = true; const v = inp.value; s.close(); setTimeout(() => onEan(v), 60); };
    form.addEventListener("submit", go);
    btn.addEventListener("click", go);
    setTimeout(() => inp.focus(), 80);
  }

  /* ------------------------------------------------------------ Nachschlagen */

  async function lookupEan(ean, { onDone } = {}) {
    const s = sheet({ title: "Wird gesucht", body: spinner("Film wird gesucht …"), onClose: onDone });
    try {
      const r = await api("scan", { ean });
      if (openSheet !== s) return;
      const treffer = r.treffer || [];
      const code = r.ean || ean;
      if (!r.produkt && !treffer.length) return showUnknown(code, onDone);
      const p = r.produkt, first = treffer[0];
      showResult({
        titel: p ? p.titel : first.titel,
        jahr: p ? p.jahr : first.jahr,
        format: p ? p.format : first.format,
        quelle: p && p.quelle, rohname: p && p.rohname,
        poster: p && p.poster,
        ean: code, treffer,
      }, onDone);
    } catch (e) {
      s.close();
      toast(e.message, "err");
    }
  }

  function showUnknown(ean, onDone) {
    const wrap = document.createElement("div");
    wrap.innerHTML = `<div class="state s-other" style="margin-top:0"><span class="badge">${icon("search")}</span><div><strong>Nicht erkannt</strong><span>EAN ${esc(ean)} kennt keine Datenbank. Such den Film über den Titel.</span></div></div>`;
    wrap.append(titleSearch((k) => checkTitle(k, ean, onDone)));
    sheet({ title: "Film suchen", body: wrap, onClose: onDone });
  }

  async function checkTitle(k, ean, onDone) {
    const s = sheet({ title: "Wird geprüft", body: spinner("Abgleich mit deinen Listen …"), onClose: onDone });
    try {
      const r = await api("check", { ean: ean || undefined, titel: k.titel, jahr: k.jahr || undefined });
      if (openSheet !== s) return;
      showResult({ titel: k.titel, jahr: k.jahr, format: "", poster: k.poster, ean: ean || "", eanEditable: !ean, treffer: r.treffer || [] }, onDone);
    } catch (e) { s.close(); toast(e.message, "err"); }
  }

  /** Titelsuche (TMDB) als wiederverwendbares Formular */
  function titleSearch(onPick) {
    const box = document.createElement("div");
    box.innerHTML = `<form class="cands" style="margin-top:16px">
        <label class="row-field"><span>Titel</span><input class="row-input" name="t" placeholder="Filmtitel" autocomplete="off" required></label>
        <label class="row-field"><span>Jahr</span><input class="row-input" name="j" inputmode="numeric" maxlength="4" placeholder="optional"></label>
      </form>
      <button class="btn btn-secondary" style="width:100%;margin-top:12px" type="button">Titel suchen</button>
      <div class="out"></div>`;
    const form = $("form", box), btn = $("button.btn", box), out = $(".out", box);
    const run = async (e) => {
      e && e.preventDefault();
      const t = form.t.value.trim();
      if (!t) { form.t.focus(); return; }
      out.innerHTML = spinner("Suche läuft …");
      try {
        const r = await api("searchTitle", { titel: t, jahr: form.j.value || undefined });
        out.innerHTML = "";
        out.append(candidateList(r.kandidaten || [], onPick));
      } catch (err) { out.innerHTML = ""; toast(err.message, "err"); }
    };
    form.addEventListener("submit", run);
    btn.addEventListener("click", run);
    form.j.addEventListener("input", () => (form.j.value = form.j.value.replace(/\D/g, "").slice(0, 4)));
    return box;
  }

  function candidateList(kandidaten, onPick) {
    const ul = document.createElement("div");
    ul.className = "cands";
    if (!kandidaten.length) { ul.innerHTML = `<div class="row secondary">Keine Treffer. Versuch einen kürzeren Titel.</div>`; return ul; }
    kandidaten.forEach((k) => {
      if (k.poster) state.posters[pkey(k.titel, k.jahr)] = k.poster;
      const b = document.createElement("button");
      b.className = "row row-btn film-row";
      b.innerHTML = `${posterHtml(k.titel, k.jahr, "sm", k.poster)}<div class="grow"><div class="t">${esc(k.titel)}</div>
        <div class="m">${esc(k.jahr || "")}${k.originaltitel && k.originaltitel !== k.titel ? ` · ${esc(k.originaltitel)}` : ""}</div></div>${icon("chev").replace("<svg", '<svg class="chev"')}`;
      b.addEventListener("click", () => onPick(k));
      ul.append(b);
    });
    savePosterCache();
    return ul;
  }

  /* ------------------------------------------------------------ Ergebnis */

  function showResult(d, onDone) {
    if (d.poster) { state.posters[pkey(d.titel, d.jahr)] = d.poster; savePosterCache(); }
    const tr = d.treffer || [];
    const eanHits = tr.filter((t) => t.art === "ean");
    const titleHits = tr.filter((t) => t.art === "titel" || !t.art);
    const otherYear = tr.filter((t) => t.art === "titel_anderes_jahr");
    const inColl = eanHits.find((t) => t.liste === "Sammlung");
    const onWish = eanHits.find((t) => t.liste === "Wunschliste");
    const titleWish = titleHits.find((t) => t.liste === "Wunschliste");
    let format = d.format && state.formate.includes(d.format) ? d.format : (d.format || "");
    let ean = d.ean || "";
    let busy = false;

    const body = document.createElement("div");
    const foot = document.createElement("div");
    foot.style.display = "grid"; foot.style.gap = "10px";

    let kind;
    if (inColl) kind = "ok";
    else if (onWish) kind = "wish";
    else if (titleHits.length) kind = "other";
    else kind = "miss";

    const states = {
      ok: ["check", "In deiner Sammlung", "Genau diese Ausgabe hast du schon."],
      wish: ["heart", "Auf deiner Wunschliste", "Diese Ausgabe wünschst du dir."],
      other: ["copy", "Andere Ausgabe vorhanden", "Den Titel hast du, aber mit anderer EAN."],
      miss: ["plus", "Noch nicht in deinen Listen", "Kaufen oder für später merken?"],
    };

    function render() {
      const [ic, h, sub] = states[kind];
      const hitRows = (list) => list.map((t) => `<div class="row">
          <div class="grow"><div class="lst">${esc(t.liste)}</div>
          <div class="m" style="font-size:14px;color:var(--label-2);margin-top:2px;display:flex;gap:6px;flex-wrap:wrap;align-items:center">
            <span class="chip">${esc(t.format || "–")}</span>${t.jahr ? `<span>${esc(t.jahr)}</span>` : ""}${t.ean ? `<span class="tnum">${esc(t.ean)}</span>` : ""}</div></div>
          ${ean && t.art !== "ean" ? `<button class="small-btn" data-rem="${t.zeile}" data-liste="${esc(t.liste)}">EAN merken</button>` : ""}
        </div>`).join("");

      const needsFormat = kind !== "ok";
      body.innerHTML = `
        <div class="res-head">
          ${posterHtml(d.titel, d.jahr, "lg", d.poster)}
          <div class="grow" style="min-width:0">
            <h3>${esc(d.titel)}</h3>
            <div class="meta">${d.jahr ? `<span>${esc(d.jahr)}</span>` : ""}${d.format ? `<span class="chip">${esc(d.format)}</span>` : ""}</div>
            ${ean && !d.eanEditable ? `<div class="src tnum">EAN ${esc(ean)}</div>` : ""}
            ${d.quelle || d.rohname ? `<div class="src">${esc([d.quelle && "Quelle: " + d.quelle, d.rohname].filter(Boolean).join(" · "))}</div>` : ""}
          </div>
        </div>
        <div class="state s-${kind}"><span class="badge">${icon(ic)}</span><div><strong>${h}</strong><span>${sub}</span></div></div>
        ${kind === "ok" && inColl ? `<div class="hits">${hitRows([inColl])}</div>` : ""}
        ${kind === "wish" && onWish ? `<div class="hits">${hitRows([onWish])}</div>` : ""}
        ${kind === "other" ? `<div class="hits">${hitRows(titleHits)}</div>` : ""}
        ${otherYear.length ? `<p class="field-label">Gleicher Titel, anderes Jahr – vielleicht ein Remake</p><div class="hits">${hitRows(otherYear)}</div>` : ""}
        ${needsFormat ? `<p class="field-label">Format</p>
          <div class="segmented" data-n="${state.formate.length === 4 ? 4 : 2}" role="radiogroup" id="fmt-seg" style="${state.formate.length === 4 ? "" : "grid-template-columns:repeat(" + state.formate.length + ",1fr)"}">
            ${state.formate.map((f) => `<button type="button" role="radio" data-f="${esc(f)}" aria-selected="${f === format}">${esc(f)}</button>`).join("")}
            <span class="seg-thumb" aria-hidden="true"></span></div>` : ""}
        ${d.eanEditable && needsFormat ? `<p class="field-label">EAN (falls bekannt)</p><input class="field tnum" id="res-ean" inputmode="numeric" maxlength="14" value="${esc(ean)}">` : ""}
      `;
      syncSeg($("#fmt-seg", body), format);
      $$("#fmt-seg button", body).forEach((b) => b.addEventListener("click", () => { format = b.dataset.f; syncSeg($("#fmt-seg", body), format); renderFoot(); }));
      const ei = $("#res-ean", body);
      if (ei) ei.addEventListener("input", () => { ei.value = ei.value.replace(/\D/g, "").slice(0, 14); ean = ei.value; });
      $$("[data-rem]", body).forEach((b) => b.addEventListener("click", () => {
        const t = tr.find((x) => String(x.zeile) === b.dataset.rem && x.liste === b.dataset.liste);
        act("rememberEan", { liste: t.liste, zeile: t.zeile, titel: t.titel, ean }, b);
      }));
      renderFoot();
      if (!d.poster) wantPosters([{ titel: d.titel, jahr: d.jahr }]);
    }

    function renderFoot() {
      const noFmt = !format;
      const B = (cls, label, fn, dis) => {
        const b = document.createElement("button");
        b.className = `btn ${cls}`; b.textContent = label; b.disabled = !!dis;
        b.addEventListener("click", () => fn(b));
        return b;
      };
      foot.innerHTML = "";
      if (kind === "ok") {
        foot.append(B("btn-primary", "Nächster Film", () => s.close()));
        return;
      }
      if (kind === "wish") {
        foot.append(B("btn-primary", "Gekauft – in die Sammlung", (b) => act("buy", buyData(onWish), b)));
      } else if (kind === "other" && titleWish) {
        foot.append(B("btn-primary", "Gekauft – in die Sammlung", (b) => act("buy", buyData(titleWish), b)));
      } else {
        foot.append(B("btn-primary", "Gekauft – in die Sammlung", (b) => act("add", addData("Sammlung"), b), noFmt));
        foot.append(B("btn-secondary", "Auf die Wunschliste", (b) => act("add", addData("Wunschliste"), b), noFmt));
      }
      if (noFmt && kind !== "wish" && !(kind === "other" && titleWish)) {
        const p = document.createElement("p");
        p.className = "secondary"; p.style.cssText = "margin:0;text-align:center;font-size:13px";
        p.textContent = "Wähle zuerst das Format.";
        foot.append(p);
      }
    }

    const addData = (liste) => ({ liste, ean: ean || undefined, titel: d.titel, jahr: d.jahr || undefined, format });
    const buyData = (t) => ({ zeile: t.zeile, titel: t.titel, ean: ean || undefined, jahr: t.jahr || d.jahr || undefined, format: format || undefined });

    async function act(action, data, btn) {
      if (busy) return;
      busy = true;
      const label = btn.textContent;
      btn.innerHTML = `<span class="spin"></span>${esc(label)}`;
      try {
        const r = await api(action, data);
        state.daten = { Sammlung: null, Wunschliste: null };
        toast(r.meldung || "Gespeichert");
        done(r.meldung || "Gespeichert");
      } catch (e) {
        toast(e.message, "err");
        btn.textContent = label;
      } finally { busy = false; }
    }

    function done(msg) {
      $(".state", body).outerHTML = `<div class="state s-done"><span class="badge">${icon("check")}</span><div><strong>Gespeichert</strong><span>${esc(msg)}</span></div></div>`;
      $$(".field-label, #fmt-seg, #res-ean, .hits", body).forEach((x) => x.remove());
      foot.innerHTML = "";
      const b = document.createElement("button");
      b.className = "btn btn-primary"; b.textContent = state.tab === "scan" ? "Nächster Film" : "Fertig";
      b.addEventListener("click", () => s.close());
      foot.append(b);
    }

    render();
    const s = sheet({ title: d.eanEditable ? "Ergebnis" : "Scan-Ergebnis", body, foot, onClose: onDone });
  }

  function syncSeg(seg, value) {
    if (!seg) return;
    const btns = $$("button", seg);
    const i = btns.findIndex((b) => (b.dataset.f || b.dataset.liste) === value);
    btns.forEach((b, j) => b.setAttribute("aria-selected", String(j === i)));
    const th = $(".seg-thumb", seg);
    th.style.width = `calc(${100 / btns.length}% - ${4 / btns.length}px)`;
    th.style.opacity = i < 0 ? "0" : "1";
    if (i >= 0) th.style.transform = `translateX(${i * 100}%)`;
  }

  /* ------------------------------------------------------------ Entdecken: Suche */

  const sForm = $("#search-form"), sIn = $("#s-titel");
  function sucheLeeren() {
    $("#search-results").innerHTML = "";
    $("#entdecken").hidden = false;
    if (!deck.geladen) deckLaden();
  }
  sIn.addEventListener("input", () => { if (!sIn.value.trim()) sucheLeeren(); });
  sForm.addEventListener("submit", async (e) => {
    e.preventDefault();
    const q = sIn.value.trim();
    if (!q) { sucheLeeren(); return; }
    sIn.blur();
    const out = $("#search-results");
    const ean = q.replace(/\s/g, "");
    if (/^\d{8,14}$/.test(ean)) { lookupEan(ean); return; }
    $("#entdecken").hidden = true;
    // „Heat 1995“ → Titel + Jahr
    const m = q.match(/^(.*\S)\s+((?:19|20)\d{2})$/);
    out.innerHTML = spinner("Suche läuft …");
    try {
      const r = await api("searchTitle", { titel: m ? m[1] : q, jahr: m ? m[2] : undefined });
      out.innerHTML = `<p class="section-title">Treffer</p>`;
      const list = candidateList(r.kandidaten || [], (k) => checkTitle(k, ""));
      list.style.margin = "0 16px";
      out.append(list);
      wantPosters((r.kandidaten || []).filter((k) => !k.poster));
    } catch (err) { out.innerHTML = ""; toast(err.message, "err"); }
  });

  /* ------------------------------------------------------------ Streaming */

  const streamCache = new Map();
  /** Holt, wo ein Film in Deutschland läuft. frage: { id } oder { titel, jahr } */
  function streamingHolen(frage) {
    const k = frage.id ? "id" + frage.id : pkey(frage.titel, frage.jahr);
    if (!streamCache.has(k)) {
      streamCache.set(k, api("streaming", frage).catch(() => { streamCache.delete(k); return null; }));
    }
    return streamCache.get(k);
  }
  function streamingText(r) {
    if (!r || r.abo === undefined) return "";
    if (r.abo && r.abo.length) return "Im Abo bei " + r.abo.join(", ");
    if (r.gratis && r.gratis.length) return "Gratis bei " + r.gratis.join(", ");
    if (r.leihen) return "Nur zum Leihen oder Kaufen";
    return "Läuft gerade nirgends im Stream";
  }
  /** Füllt ein Element mit der Streaming-Zeile; bleibt leer, wenn das Skript das noch nicht kann. */
  async function streamingZeigen(el, frage) {
    if (!el || state.streamingSupported === false) { if (el) el.remove(); return; }
    el.innerHTML = `<span class="spin klein"></span><span>Streaming wird geprüft …</span>`;
    const r = await streamingHolen(frage);
    if (!el.isConnected) return;
    if (!r || r.abo === undefined) { if (el.closest(".karte")) el.innerHTML = ""; else el.remove(); return; }
    const abo = !!(r.abo && r.abo.length) || !!(r.gratis && r.gratis.length);
    el.classList.toggle("an", abo);
    el.innerHTML = `${icon("play")}<span>${esc(streamingText(r))}</span>`;
  }

  /* ------------------------------------------------------------ Entdecken: Wischen */

  // Zwei Stapel: „Neu“ (Neuerscheinungen) und „Für euch“ (passend zur Sammlung). Übersprungenes gilt für beide.
  const weg = new Set();
  try { JSON.parse(store.get("fs_weg") || "[]").forEach((id) => weg.add(id)); } catch { /* egal */ }
  function wegMerken(id) {
    weg.add(id);
    store.set("fs_weg", JSON.stringify(Array.from(weg).slice(-1500)));
  }
  const decks = {
    neu: { modus: "neu", filme: [], seite: 0, seiten: 1, geladen: false, laedt: false },
    euch: { modus: "euch", filme: [], leer: 0, geladen: false, laedt: false },
  };
  let deck = decks[store.get("fs_deck") === "euch" ? "euch" : "neu"];
  const groesse = { h: 480, w: 340, bildH: 300 };

  /** Eure häufigsten Genres – daraus sucht „Für euch“ Klassiker und Geheimtipps. */
  function lieblingsGenres() {
    const z = {};
    (state.daten.Sammlung || []).forEach((x) => (state.genres[pkey(x.titel, x.jahr)] || []).forEach((g) => (z[g] = (z[g] || 0) + 1)));
    if (!Object.keys(z).length) Object.values(state.genres).forEach((ids) => (ids || []).forEach((g) => (z[g] = (z[g] || 0) + 1)));
    return Object.keys(z).sort((a, b) => z[b] - z[a]).slice(0, 4).map(Number);
  }

  async function deckLaden() {
    const d = deck;
    if (d.laedt) return;
    d.geladen = true;
    if (!d.filme.length) deckZeichnen();
    d.laedt = true;
    try {
      let runden = 0;
      if (d.modus === "neu") {
        while (d.filme.length < 6 && d.seite < d.seiten && runden < 4) {
          runden++;
          const r = await api("entdecken", { seite: d.seite + 1 });
          if (r.filme === undefined) { state.entdeckenSupported = false; break; }
          d.seite++;
          d.seiten = r.seiten || d.seite;
          const schon = new Set(d.filme.map((f) => f.id));
          (r.filme || []).forEach((f) => { if (!weg.has(f.id) && !schon.has(f.id)) d.filme.push(f); });
        }
      } else {
        if (!state.daten.Sammlung) { try { await loadLists(); } catch { /* ohne Genres weiter */ } }
        while (d.filme.length < 6 && d.leer < 3 && runden < 3) {
          runden++;
          const schon = new Set(d.filme.map((f) => f.id));
          const r = await api("geschmack", { genres: lieblingsGenres(), ausser: Array.from(schon).concat(Array.from(weg).slice(-600)) });
          if (r.filme === undefined) { state.euchSupported = false; break; }
          const neu = (r.filme || []).filter((f) => !weg.has(f.id) && !schon.has(f.id));
          if (!neu.length) d.leer++; else d.leer = 0;
          d.filme.push(...neu);
        }
      }
    } catch (e) {
      if (/unbekannte aktion/i.test(e.message)) state[d.modus === "neu" ? "entdeckenSupported" : "euchSupported"] = false; else d.fehler = e.message;
    }
    finally { d.laedt = false; }
    if (d === deck) deckZeichnen();
  }

  function deckWechseln(modus) {
    if (deck.modus === modus) return;
    deck = decks[modus];
    store.set("fs_deck", modus);
    syncSeg($("#deck-modus"), modus);
    deckZeichnen();
    if (!deck.geladen || deck.filme.length < 4) deckLaden();
  }
  $$("#deck-modus button").forEach((b) => b.addEventListener("click", () => deckWechseln(b.dataset.f)));
  syncSeg($("#deck-modus"), deck.modus);

  function badgeHtml(f) {
    if (f.art === "klassiker") return `<span class="karte-badge">Klassiker</span>`;
    if (f.art === "tipp") return `<span class="karte-badge">Geheimtipp</span>`;
    return "";
  }

  function karteHtml(f, oben) {
    const alleGenres = (f.genres || []).map((id) => GENRE_NAMEN[id]).filter(Boolean);
    const genres = alleGenres.slice(0, groesse.w < 300 ? 2 : 3);
    const wertung = f.wertung ? `<span class="tnum">★ ${esc(String(f.wertung).replace(".", ","))}</span>` : "";
    const disc = f.disc === "ja" ? `<div class="disc-zeile an">${icon("disc")}<span>Auf DVD/Blu-ray erhältlich</span></div>` : f.disc === "folgt" ? `<div class="disc-zeile">${icon("disc")}<span>Kinofilm – Disc folgt</span></div>` : "";
    return `<article class="karte${oben ? " oben" : ""}" data-id="${f.id}" aria-label="${esc(f.titel)}">
      <div class="karte-innen">
        <div class="seite vorne">
          <div class="karte-bild">${f.poster ? `<div class="karte-blur" style="background-image:url('${esc(f.poster)}')"></div><img src="${esc(f.poster)}" alt="" draggable="false" onload="this.classList.add('loaded')">` : `<div class="ph">${esc(f.titel)}</div>`}
            ${badgeHtml(f)}${f.text ? `<span class="dreh-hinweis" aria-hidden="true">i</span>` : ""}</div>
          <div class="karte-text">
            <h3>${esc(f.titel)}</h3>
            <div class="meta">${f.jahr ? `<span>${esc(f.jahr)}</span>` : ""}${wertung}${genres.map((g) => `<span class="chip">${esc(g)}</span>`).join("")}</div>
            ${disc}
            ${oben ? `<div class="stream-zeile" title="Streaming-Daten: JustWatch"></div>` : ""}
          </div>
        </div>
        <div class="seite hinten">
          ${f.poster ? `<div class="hinten-bg" style="background-image:url('${esc(f.poster)}')"></div>` : ""}
          <div class="hinten-inhalt">
            <h3>${esc(f.titel)}</h3>
            <div class="meta">${f.jahr ? `<span>${esc(f.jahr)}</span>` : ""}${wertung}</div>
            ${alleGenres.length ? `<div class="hinten-genres">${alleGenres.map((g) => `<span class="chip">${esc(g)}</span>`).join("")}</div>` : ""}
            <p class="hinten-text">${f.text ? esc(f.text) : "Zu diesem Film gibt es noch keine deutsche Beschreibung."}</p>
          </div>
          <div class="hinten-fuss">Antippen zum Umdrehen</div>
        </div>
      </div>
      <span class="stempel ja">Wunschliste</span><span class="stempel nein">Weg</span>
    </article>`;
  }

  /** Kartengröße an den Bildschirm anpassen: Knöpfe immer über der Leiste, Karte nie in die Breite gezogen. */
  function deckGroesse() {
    const box = $("#deck"), bar = $(".tabbar"), kn = $(".deck-knoepfe");
    if (!box || !bar || $("#entdecken").hidden || state.tab !== "search") return;
    const oben = box.getBoundingClientRect().top + window.scrollY;
    const knoepfe = (kn ? kn.offsetHeight : 58) + 14 + 12;
    const frei = bar.getBoundingClientRect().top - oben - knoepfe;
    const h = Math.max(320, Math.min(640, Math.floor(frei)));
    const w = Math.min(box.parentElement.clientWidth - 32, Math.round(h * 0.72));
    groesse.h = h; groesse.w = w;
    // Bildbereich fest: Text, Titel oder Streaming-Zeile ändern die Covergröße nie
    groesse.bildH = h - (h < 420 ? 118 : 132);   // fester Textbereich vorne: Titel, Infos, Disc, Streaming
    box.style.setProperty("--bild-h", groesse.bildH + "px");
    box.style.height = h + "px";
    box.style.width = w + "px";
  }
  window.addEventListener("resize", () => { const alt = groesse.w; deckGroesse(); if (groesse.w !== alt && deck.filme.length) deckZeichnen(); });

  function deckZeichnen() {
    const box = $("#deck");
    deckGroesse();
    const knoepfe = [$("#deck-ja"), $("#deck-nein")];
    if (!deck.filme.length) {
      knoepfe.forEach((b) => (b.disabled = true));
      const euch = deck.modus === "euch";
      if (deck.laedt || !deck.geladen) { box.innerHTML = `<div class="deck-leer">${spinner(euch ? "Filme für euren Geschmack werden gesucht …" : "Neuerscheinungen werden geladen …")}</div>`; return; }
      if (state[euch ? "euchSupported" : "entdeckenSupported"] === false) {
        box.innerHTML = `<div class="deck-leer"><p>Dafür braucht das Skript Version ${euch ? "4.7" : "4.4"}.</p><p class="sub">Code.gs einfügen und als neue Version bereitstellen.</p></div>`;
        return;
      }
      box.innerHTML = `<div class="deck-leer"><p>${deck.fehler ? esc(deck.fehler) : euch ? "Gerade keine weiteren Vorschläge." : "Alle Neuerscheinungen durchgesehen."}</p>
        <button class="btn btn-secondary" id="deck-neu">${euch ? "Nochmal suchen" : "Übersprungene wieder zeigen"}</button></div>`;
      $("#deck-neu").addEventListener("click", () => {
        if (euch) { Object.assign(deck, { filme: [], leer: 0, fehler: "" }); deckLaden(); return; }
        weg.clear(); store.set("fs_weg", null);
        Object.assign(deck, { filme: [], seite: 0, seiten: 1, fehler: "" });
        deckLaden();
      });
      return;
    }
    knoepfe.forEach((b) => (b.disabled = false));
    box.classList.remove("dreht");
    box.innerHTML = deck.filme.slice(0, 2).reverse().map((f, i, a) => karteHtml(f, i === a.length - 1)).join("");
    $$(".karte-bild img", box).forEach((i) => { if (i.complete && i.naturalWidth) i.classList.add("loaded"); }); // schon geladen: ohne Einblenden, nichts springt
    const oben = $(".karte.oben", box);
    streamingZeigen($(".stream-zeile", oben), { id: deck.filme[0].id });
    if (deck.filme[1]) streamingHolen({ id: deck.filme[1].id });
    wischenAn(oben);
  }

  function wischenAn(el) {
    let x0 = 0, y0 = 0, dx = 0, aktiv = false, richtung = null;
    el.addEventListener("pointerdown", (e) => {
      if (e.button !== undefined && e.button !== 0) return;
      aktiv = true; richtung = null; x0 = e.clientX; y0 = e.clientY; dx = 0;
      el.style.transition = "none";
    });
    el.addEventListener("pointermove", (e) => {
      if (!aktiv) return;
      const mx = e.clientX - x0, my = e.clientY - y0;
      if (!richtung && (Math.abs(mx) > 8 || Math.abs(my) > 8)) {
        richtung = Math.abs(mx) > Math.abs(my) ? "x" : "y";
        if (richtung === "x") { try { el.setPointerCapture(e.pointerId); } catch { /* egal */ } $("#deck").classList.remove("dreht"); }
      }
      if (richtung !== "x") return;
      e.preventDefault();
      dx = mx;
      el.style.transform = `translateX(${dx}px) rotate(${dx / 22}deg)`;
      el.style.setProperty("--ja", Math.max(0, Math.min(1, dx / 110)));
      el.style.setProperty("--nein", Math.max(0, Math.min(1, -dx / 110)));
    });
    const ende = () => {
      if (!aktiv) return;
      aktiv = false;
      if (richtung === "x" && Math.abs(dx) > 100) { entscheiden(dx > 0); return; }
      if (!richtung) {   // Antippen: Karte umdrehen – solange sie gedreht ist (und während der Drehung) bleibt der nächste Film versteckt
        const box = $("#deck");
        const gedreht = el.classList.toggle("gedreht");
        clearTimeout(box._dreht);
        box.classList.add("dreht");
        if (!gedreht) box._dreht = setTimeout(() => box.classList.remove("dreht"), 650);
      }

      el.style.transition = "";
      el.style.transform = "";
      el.style.setProperty("--ja", 0); el.style.setProperty("--nein", 0);
    };
    el.addEventListener("pointerup", ende);
    el.addEventListener("pointercancel", ende);
  }

  let entscheidet = false;
  async function entscheiden(ja) {
    const f = deck.filme[0];
    const el = $("#deck .karte.oben");
    if (!f || !el || entscheidet) return;
    entscheidet = true;
    el.style.transition = "transform .32s cubic-bezier(.3,.7,.4,1), opacity .32s";
    el.style.setProperty(ja ? "--ja" : "--nein", 1);
    el.style.transform = `translateX(${ja ? 140 : -140}%) rotate(${ja ? 18 : -18}deg)`;
    el.style.opacity = "0";
    wegMerken(f.id);
    setTimeout(() => {
      deck.filme.shift();
      entscheidet = false;
      deckZeichnen();
      if (deck.filme.length < 4) deckLaden();
    }, 260);
    if (!ja) return;
    try {
      const r = await api("add", { liste: "Wunschliste", titel: f.titel, jahr: f.jahr || undefined });
      toast(r.meldung || `„${f.titel}“ steht jetzt auf der Wunschliste`);
      if (f.poster) { state.posters[pkey(f.titel, f.jahr)] = f.poster; savePosterCache(); }
      state.daten.Wunschliste = null;
    } catch (e) { toast(e.message, "err"); }
  }
  $("#deck-ja").addEventListener("click", () => entscheiden(true));
  $("#deck-nein").addEventListener("click", () => entscheiden(false));
  document.addEventListener("keydown", (e) => {
    if (state.tab !== "search" || openSheet || document.activeElement === sIn || $("#entdecken").hidden) return;
    if (e.key === "ArrowRight") entscheiden(true);
    if (e.key === "ArrowLeft") entscheiden(false);
  });

  /* ------------------------------------------------------------ Listen */

  async function loadLists(force) {
    if (!force && state.daten.Sammlung && state.daten.Wunschliste) return;
    const [a, b] = await Promise.all([api("list", { liste: "Sammlung" }), api("list", { liste: "Wunschliste" })]);
    state.daten.Sammlung = a.eintraege || [];
    state.daten.Wunschliste = b.eintraege || [];
  }

  function setLayoutIcon() { $("#layout-btn").innerHTML = icon(state.layout === "grid" ? "list" : "grid"); $("#layout-btn").setAttribute("aria-label", state.layout === "grid" ? "Als Liste zeigen" : "Als Raster zeigen"); }
  setLayoutIcon();
  $("#layout-btn").addEventListener("click", () => { state.layout = state.layout === "grid" ? "list" : "grid"; store.set("fs_layout", state.layout); setLayoutIcon(); drawList(); });
  $("#refresh-btn").addEventListener("click", () => renderLists(true, true));
  $$("#list-seg button").forEach((b) => b.addEventListener("click", () => { state.liste = b.dataset.liste; syncSeg($("#list-seg"), state.liste); $("#lists-title").textContent = state.liste; drawList(); }));
  let suchTimer;
  $("#l-suche").addEventListener("input", () => { clearTimeout(suchTimer); suchTimer = setTimeout(drawList, 120); });

  async function renderLists(show, force) {
    syncSeg($("#list-seg"), state.liste);
    const body = $("#list-body");
    if (!state.daten.Sammlung || force) {
      if (!state.daten.Sammlung) body.innerHTML = skeleton();
      $("#refresh-btn").classList.add("spinning");
      try { await loadLists(true); } catch (e) { toast(e.message, "err"); if (!state.daten.Sammlung) body.innerHTML = `<div class="empty"><strong>Listen nicht geladen</strong>${esc(e.message)}</div>`; return; }
      finally { $("#refresh-btn").classList.remove("spinning"); }
    }
    drawList();
  }

  /* ------------------------------------------------------------ Export als Excel */

  let xlsxLaden = null;
  function xlsxBibliothek() {
    if (window.XLSX) return Promise.resolve(window.XLSX);
    if (!xlsxLaden) xlsxLaden = new Promise((ok, fehler) => {
      const sc = document.createElement("script");
      sc.src = "https://cdn.jsdelivr.net/npm/xlsx@0.18.5/dist/xlsx.full.min.js";
      sc.onload = () => (window.XLSX ? ok(window.XLSX) : fehler(new Error("Excel-Baustein fehlt")));
      sc.onerror = () => { xlsxLaden = null; fehler(new Error("Excel-Baustein konnte nicht geladen werden. Prüf dein Netz.")); };
      document.head.append(sc);
    });
    return xlsxLaden;
  }

  async function exportieren() {
    const liste = state.liste;
    const btn = $("#export-btn");
    btn.style.opacity = ".45"; btn.disabled = true;
    try {
      if (!state.daten[liste]) await loadLists(true);
      const XLSX = await xlsxBibliothek();
      const zeilen = (state.daten[liste] || []).slice()
        .sort((a, b) => String(a.titel).localeCompare(String(b.titel), "de", { sensitivity: "base" }))
        .map((x) => ({
          Titel: x.titel || "",
          Jahr: x.jahr ? Number(x.jahr) || x.jahr : "",
          Format: x.format || "",
          Genres: (state.genres[pkey(x.titel, x.jahr)] || []).map((id) => GENRE_NAMEN[id]).filter(Boolean).join(", "),
          EAN: x.ean || "",
          "Weitere EANs": Array.isArray(x.weitereEans) ? x.weitereEans.join(", ") : String(x.weitereEans || ""),
          "Hinzugefügt am": x.hinzugefuegtAm || "",
          Notiz: x.notiz || "",
        }));
      const ws = XLSX.utils.json_to_sheet(zeilen, { header: ["Titel", "Jahr", "Format", "Genres", "EAN", "Weitere EANs", "Hinzugefügt am", "Notiz"] });
      ws["!cols"] = [{ wch: 42 }, { wch: 6 }, { wch: 10 }, { wch: 28 }, { wch: 15 }, { wch: 24 }, { wch: 14 }, { wch: 30 }];
      ws["!autofilter"] = { ref: ws["!ref"] };
      const wb = XLSX.utils.book_new();
      XLSX.utils.book_append_sheet(wb, ws, liste);
      const heute = new Date().toISOString().slice(0, 10);
      const name = `Filmsammlung-${liste}-${heute}.xlsx`;
      const daten = XLSX.write(wb, { bookType: "xlsx", type: "array" });
      const datei = new File([daten], name, { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" });
      // Am iPhone: Teilen-Menü (In Dateien sichern, AirDrop, Mail …); am Rechner: normaler Download
      if (navigator.canShare && navigator.canShare({ files: [datei] }) && /iphone|ipad|android/i.test(navigator.userAgent)) {
        try { await navigator.share({ files: [datei], title: name }); return; } catch (e) { if (e && e.name === "AbortError") return; }
      }
      const url = URL.createObjectURL(datei);
      const a = document.createElement("a");
      a.href = url; a.download = name; document.body.append(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 4000);
      toast(`${liste} exportiert (${zeilen.length} Einträge)`);
    } catch (e) { toast(e.message, "err"); }
    finally { btn.style.opacity = ""; btn.disabled = false; }
  }
  $("#export-btn").addEventListener("click", exportieren);

  function skeleton() {
    return `<div class="grid">${Array.from({ length: 9 }, () => `<div><div class="poster skeleton" style="width:100%"></div><div class="skeleton" style="height:12px;border-radius:6px;margin-top:8px;width:80%"></div></div>`).join("")}</div>`;
  }

  function norm(s) { return String(s || "").toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/ß/g, "ss"); }

  /** Ein Eintrag pro Titel und Format – egal wie viele Zeilen/EANs dazu in der Tabelle stehen. */
  function gruppieren(list) {
    const map = new Map();
    (list || []).forEach((x) => {
      const k = norm(x.titel).replace(/[^a-z0-9]+/g, " ").trim() + "|" + (x.format || "");
      const eans = [x.ean].concat(String(x.weitereEans || "").split(/[,;\s]+/)).filter(Boolean);
      const g = map.get(k);
      if (!g) { map.set(k, { ...x, eans: Array.from(new Set(eans)), zeilen: [x], anzahl: 1 }); return; }
      eans.forEach((e) => { if (!g.eans.includes(e)) g.eans.push(e); });
      g.zeilen.push(x); g.anzahl++;
      if (!g.jahr && x.jahr) g.jahr = x.jahr;
      if (parseDatum(x.hinzugefuegtAm) > parseDatum(g.hinzugefuegtAm)) g.hinzugefuegtAm = x.hinzugefuegtAm;
      if (x.notiz && !String(g.notiz || "").includes(x.notiz)) g.notiz = [g.notiz, x.notiz].filter(Boolean).join(" · ");
    });
    return Array.from(map.values());
  }

  function drawList() {
    const body = $("#list-body");
    if (!state.daten[state.liste]) return;
    const all = gruppieren(state.daten[state.liste]);
    const q = norm($("#l-suche").value.trim());
    const qd = q.replace(/\D/g, "");
    const items = !q ? all : all.filter((x) => norm(x.titel).includes(q) || (qd.length >= 3 && x.eans.some((e) => e.includes(qd))));
    if (!all.length) { body.innerHTML = `<div class="empty"><strong>${state.liste === "Sammlung" ? "Noch keine Filme" : "Wunschliste ist leer"}</strong>Scanne einen Film, um ihn hinzuzufügen.</div>`; return; }
    if (!items.length) { body.innerHTML = `<div class="empty"><strong>Keine Treffer</strong>Nichts passt zu „${esc($("#l-suche").value)}“.</div>`; return; }
    const count = `<p class="count-line">${items.length === all.length ? `${all.length} ${all.length === 1 ? "Film" : "Filme"}` : `${items.length} von ${all.length}`}</p>`;
    if (state.layout === "grid") {
      body.innerHTML = count + `<div class="grid">${items.map((x, i) => `<button class="tile" data-i="${i}">${posterHtml(x.titel, x.jahr, "")}<div class="t">${esc(x.titel)}</div><div class="m">${esc([x.jahr, x.format].filter(Boolean).join(" · "))}</div></button>`).join("")}</div>`;
    } else {
      body.innerHTML = count + `<div class="group-card">${items.map((x, i) => `<button class="row row-btn film-row" data-i="${i}">${posterHtml(x.titel, x.jahr, "sm")}<div class="grow"><div class="t">${esc(x.titel)}</div><div class="m">${x.jahr ? `<span>${esc(x.jahr)}</span>` : ""}${x.format ? `<span class="chip">${esc(x.format)}</span>` : ""}</div></div></button>`).join("")}</div>`;
    }
    $$("[data-i]", body).forEach((b) => b.addEventListener("click", () => showEntry(items[+b.dataset.i])));
    beobachtePoster(body);
  }

  function showEntry(x) {
    const wish = x.liste === "Wunschliste";
    const body = `<div class="res-head">${posterHtml(x.titel, x.jahr, "lg")}<div class="grow" style="min-width:0"><h3>${esc(x.titel)}</h3>
        <div class="meta">${x.jahr ? `<span>${esc(x.jahr)}</span>` : ""}${x.format ? `<span class="chip">${esc(x.format)}</span>` : ""}</div></div></div>
      <div class="cands" style="background:var(--fill)">
        <div class="row"><span class="grow">Liste</span><span class="value">${esc(x.liste)}</span></div>
        ${(x.eans || [x.ean].filter(Boolean)).map((e, i, a) => `<div class="row"><span class="grow">${a.length > 1 ? `EAN ${i + 1}` : "EAN"}</span><span class="value tnum">${esc(e)}</span></div>`).join("")}
        ${x.hinzugefuegtAm ? `<div class="row"><span class="grow">Hinzugefügt</span><span class="value">${esc(x.hinzugefuegtAm)}</span></div>` : ""}
        ${x.notiz ? `<div class="row"><span class="grow">Notiz</span><span class="value">${esc(x.notiz)}</span></div>` : ""}
      </div>
      <div class="stream-zeile im-sheet"></div>`;
    const foot = document.createElement("div");
    foot.className = wish ? "knopf-paar" : "knopf-eins";
    if (wish) {
      const b = document.createElement("button");
      b.className = "btn btn-primary"; b.textContent = "Gekauft";
      b.setAttribute("aria-label", "Gekauft – in die Sammlung übertragen");
      b.addEventListener("click", async () => {
        b.innerHTML = '<span class="spin"></span>Gekauft'; b.disabled = true;
        try {
          const r = await api("buy", { zeile: x.zeile, titel: x.titel, jahr: x.jahr || undefined, format: x.format || undefined });
          toast(r.meldung || "In die Sammlung übertragen");
          s.close();
          state.daten = { Sammlung: null, Wunschliste: null };
          renderLists(true, true);
        } catch (e) { toast(e.message, "err"); b.textContent = "Gekauft"; b.disabled = false; }
      });
      foot.append(b);
    }
    const p = document.createElement("button");
    p.className = "btn btn-secondary"; p.textContent = "Preis-Check";
    p.addEventListener("click", () => { s.close(); preiseChecken(x); });
    foot.append(p);
    const s = sheet({ title: wish ? "Wunschliste" : "Sammlung", body, foot });
    streamingZeigen($("#sheet-root .stream-zeile"), { titel: x.titel, jahr: x.jahr || undefined });
  }

  /** Aus Wunschliste/Sammlung direkt in den Shop: Film und Format übernehmen und sofort suchen. */
  function preiseChecken(x) {
    switchTab("shop");
    shop.ean = "";
    shop.film = { titel: x.titel, jahr: x.jahr || "", poster: state.posters[pkey(x.titel, x.jahr)] || "" };
    shop.format = ["DVD", "Blu-ray", "4K UHD"].includes(x.format) ? x.format : "";
    $("#shop-q").value = x.titel;
    $("#shop-vorschlaege").innerHTML = "";
    kompaktKopf(shop.film);
    shopSuchen();
  }


  /* ------------------------------------------------------------ Shop */

  const shop = { film: null, format: "", ean: "", anfrage: 0 };
  const euro = (n) => Number(n).toLocaleString("de-DE", { style: "currency", currency: "EUR" });
  const FORMAT_WAHL = ["Alle", "DVD", "Blu-ray", "4K UHD"];

  let shopTimer;
  $("#shop-q").addEventListener("input", (e) => {
    const v = e.target.value.trim();
    clearTimeout(shopTimer);
    shop.film = null; shop.ean = "";
    $("#shop-ergebnis").innerHTML = "";
    if (/^\d{8,14}$/.test(v)) { $("#shop-vorschlaege").innerHTML = ""; shopAuswahlEan(v); return; }
    $("#shop-auswahl").innerHTML = "";
    if (v.length < 2 || /^\d+$/.test(v)) { $("#shop-vorschlaege").innerHTML = ""; return; }
    shopTimer = setTimeout(() => shopVorschlaege(v), 400);
  });
  $("#shop-form").addEventListener("submit", (e) => {
    e.preventDefault();
    const v = $("#shop-q").value.trim();
    if (/^\d{8,14}$/.test(v)) { shopSuchen(); return; }
    const erster = $("#shop-vorschlaege [data-k]");
    if (erster) erster.click();
    else if (v.length >= 2) { shopWaehlen({ titel: v, jahr: "", poster: "" }); }
    $("#shop-q").blur();
  });
  $("#shop-scan").addEventListener("click", () => {
    state.scanZiel = "shop";
    switchTab("scan");
    scanBanner();
  });

  async function shopVorschlaege(q) {
    const nr = ++shop.anfrage;
    const box = $("#shop-vorschlaege");
    box.innerHTML = spinner("Suche …");
    try {
      const r = await api("searchTitle", { titel: q });
      if (nr !== shop.anfrage) return;
      const k = (r.kandidaten || []).slice(0, 6);
      box.innerHTML = "";
      if (!k.length) { box.innerHTML = `<div class="empty" style="padding:24px 32px">Kein Film gefunden.</div>`; return; }
      const liste = candidateList(k, shopWaehlen);
      liste.style.margin = "12px 16px 0";
      box.append(liste);
      wantPosters(k.filter((x) => !x.poster));
    } catch (e) { if (nr === shop.anfrage) { box.innerHTML = ""; toast(e.message, "err"); } }
  }

  function shopWaehlen(k) {
    shop.film = { titel: k.titel, jahr: k.jahr || "", poster: k.poster || "" };
    shop.ean = "";
    $("#shop-vorschlaege").innerHTML = "";
    $("#shop-ergebnis").innerHTML = "";
    $("#shop-q").value = k.titel;
    const box = $("#shop-auswahl");
    box.innerHTML = `<div class="shop-card">
        <div class="res-head">${posterHtml(k.titel, k.jahr, "md", k.poster)}<div class="grow" style="min-width:0"><h3>${esc(k.titel)}</h3>
          <div class="meta">${k.jahr ? `<span>${esc(k.jahr)}</span>` : ""}${k.originaltitel && k.originaltitel !== k.titel ? `<span>${esc(k.originaltitel)}</span>` : ""}</div></div></div>
        <p class="field-label" style="margin-top:16px">Welches Format?</p>
        <div class="segmented" data-n="4" role="radiogroup" id="shop-fmt">
          ${FORMAT_WAHL.map((f) => `<button type="button" role="radio" data-f="${esc(f)}">${esc(f)}</button>`).join("")}
          <span class="seg-thumb" aria-hidden="true"></span></div>
        <button class="btn btn-primary" id="shop-los">Preise suchen</button>
      </div>`;
    const aktuell = shop.format || "Alle";
    syncSeg($("#shop-fmt"), aktuell);
    $$("#shop-fmt button").forEach((b) => b.addEventListener("click", () => { shop.format = b.dataset.f === "Alle" ? "" : b.dataset.f; syncSeg($("#shop-fmt"), b.dataset.f); }));
    $("#shop-los").addEventListener("click", shopSuchen);
    beobachtePoster(box);
  }

  function shopAuswahlEan(ean) {
    shop.ean = ean; shop.film = null;
    $("#shop-auswahl").innerHTML = `<div class="shop-card">
        <div class="row" style="padding:0 0 14px"><span class="grow">EAN</span><span class="value tnum">${esc(ean)}</span></div>
        <button class="btn btn-primary" id="shop-los">Preise suchen</button></div>`;
    $("#shop-los").addEventListener("click", shopSuchen);
  }

  function shopMitEan(ean) {
    $("#shop-q").value = ean;
    $("#shop-vorschlaege").innerHTML = "";
    shopAuswahlEan(ean);
    shopSuchen();
  }

  async function shopSuchen() {
    const nr = ++shop.anfrage;
    const out = $("#shop-ergebnis");
    const btn = $("#shop-los");
    if (btn) { btn.disabled = true; btn.innerHTML = '<span class="spin"></span>Preise suchen'; }
    out.innerHTML = spinner("Preise werden gesucht …");
    try {
      let film = shop.film;
      const anfrage = shop.ean ? { ean: shop.ean } : { titel: film.titel, jahr: film.jahr || undefined, format: shop.format || undefined };
      const [preise, info, abgleich] = await Promise.all([
        api("shop", anfrage),
        shop.ean ? api("scan", { ean: shop.ean }).catch(() => null) : Promise.resolve(null),
        shop.ean ? Promise.resolve(null) : api("check", { titel: film.titel, jahr: film.jahr || undefined }).catch(() => null),
      ]);
      if (nr !== shop.anfrage) return;
      if (info) {
        const p = info.produkt || (info.treffer || [])[0];
        if (p) {
          film = { titel: p.titel, jahr: p.jahr || "", poster: p.poster || "", format: p.format || "" };
        }
      }
      kompaktKopf(film, (info && info.treffer) || (abgleich && abgleich.treffer) || []);
      shopZeigen(preise, film);
    } catch (e) {
      if (nr !== shop.anfrage) return;
      out.innerHTML = "";
      toast(/unbekannte aktion/i.test(e.message) ? "Für den Shop braucht dein Apps Script die Version 3.4." : e.message, "err");
    } finally {
      const b = $("#shop-los");
      if (b) { b.disabled = false; b.textContent = "Preise suchen"; }
    }
  }

  /** Nach der Suche: Film klein oben, damit alles auf einen Bildschirm passt. */
  /** Status des Films in deinen Listen: Sammlung, Wunschliste oder noch nicht – passend zum gewählten Format. */
  function listenStatus(treffer) {
    const t = (treffer || []).filter((x) => x.art !== "titel_anderes_jahr");
    const fmt = shop.ean ? "" : shop.format;
    const passend = (x) => !fmt || !x.format || x.format === fmt;
    const samm = t.filter((x) => x.liste === "Sammlung");
    const wunsch = t.filter((x) => x.liste === "Wunschliste");
    const formate = (l) => [...new Set(l.map((x) => x.format).filter(Boolean))].join(", ");
    if (samm.some(passend)) return { k: "ok", text: `In deiner Sammlung${formate(samm.filter(passend)) ? " · " + formate(samm.filter(passend)) : ""}` };
    if (wunsch.some(passend)) return { k: "wish", text: "Auf deiner Wunschliste" };
    if (samm.length) return { k: "other", text: `In deiner Sammlung als ${formate(samm) || "andere Ausgabe"}` };
    if (wunsch.length) return { k: "wish", text: `Auf der Wunschliste als ${formate(wunsch) || "andere Ausgabe"}` };
    return { k: "miss", text: "Noch nicht in deinen Listen" };
  }

  function kompaktKopf(film, treffer) {
    const status = treffer ? listenStatus(treffer) : null;
    const box = $("#shop-auswahl");
    const f = film || { titel: "EAN " + shop.ean, jahr: "" };
    const format = shop.ean ? (f.format || "") : "";
    box.innerHTML = `<div class="shop-kopf">
        ${posterHtml(f.titel, f.jahr, "sm", f.poster)}
        <div class="grow" style="min-width:0"><div class="kt">${esc(f.titel)}</div>
          <div class="km">${f.jahr ? `<span>${esc(f.jahr)}</span>` : ""}${format ? `<span class="chip">${esc(format)}</span>` : ""}${shop.ean ? `<span class="tnum">${esc(shop.ean)}</span>` : ""}</div>
          ${status ? `<div class="kstatus s-${status.k}"><span class="dot"></span>${esc(status.text)}</div>` : ""}
          ${film ? `<div class="stream-zeile klein"></div>` : ""}</div>
      </div>
      ${shop.ean ? "" : `<div class="segmented kopf-fmt" data-n="4" role="radiogroup" id="kopf-fmt" aria-label="Format">
        ${FORMAT_WAHL.map((x) => `<button type="button" role="radio" data-f="${esc(x)}">${esc(x)}</button>`).join("")}
        <span class="seg-thumb" aria-hidden="true"></span></div>`}`;
    const seg = $("#kopf-fmt", box);
    if (seg) {
      syncSeg(seg, shop.format || "Alle");
      $$("button", seg).forEach((b) => b.addEventListener("click", () => {
        const neu = b.dataset.f === "Alle" ? "" : b.dataset.f;
        if (neu === shop.format) return;
        shop.format = neu;
        syncSeg(seg, b.dataset.f);
        shopSuchen();
      }));
    }
    beobachtePoster(box);
    if (film && !film.poster) wantPosters([film]);
    if (film && film.titel) streamingZeigen($(".stream-zeile", box), { titel: film.titel, jahr: film.jahr || undefined });
  }

  function shopZeigen(r, film) {
    const out = $("#shop-ergebnis");
    const titel = film ? film.titel : "";
    const fw = shop.ean ? "" : ({ "DVD": "DVD", "Blu-ray": "Blu-ray", "4K UHD": "4K" }[shop.format] || "");
    const suchwort = shop.ean || titel;
    const links = [
      { name: "medimops (momox)", sub: "Suche schon ausgefüllt", url: `https://www.medimops.de/produkte-C0/?fcIsSearch=1&searchparam=${encodeURIComponent(shop.ean || (titel + (fw ? " " + fw : "")))}` },
      { name: "Amazon", sub: "Suche schon ausgefüllt", url: `https://www.amazon.de/s?k=${encodeURIComponent(shop.ean || (titel + (fw ? " " + fw : "")))}&i=dvd` },
      { name: "rebuy", sub: "Suche schon ausgefüllt", url: `https://www.rebuy.de/kaufen/suchen?q=${encodeURIComponent(suchwort)}` },
    ];
    // Günstigste zuerst – inklusive Versand; Angebote ohne Versandangabe ans Ende
    const nachPreis = (a, b) => (a.versand === null) - (b.versand === null) || a.gesamt - b.gesamt;
    const gebraucht = (r.gebraucht || []).slice().sort(nachPreis);
    const neu = (r.neu || []).slice().sort(nachPreis);
    const karte = (label, dot, a) => a
      ? `<a class="preis" href="${esc(a.url)}" target="_blank" rel="noopener"><span class="pl"><span class="dot" style="background:${dot}"></span>${label}</span>
          <span class="pw">${euro(a.gesamt)}</span><span class="pu">${a.versand === null ? "zzgl. Versand" : a.versand ? "inkl. " + euro(a.versand) + " Versand" : "Versand kostenlos"}${a.zustand ? " · " + esc(a.zustand) : ""}</span></a>`
      : `<div class="preis leer"><span class="pl"><span class="dot" style="background:${dot}"></span>${label}</span><span class="pw">Nichts gefunden</span></div>`;
    const linksHtml = `<p class="section-title">Direkt suchen bei</p><div class="group-card">${links.map((l) => `
      <a class="row row-btn shoplink" href="${esc(l.url)}" target="_blank" rel="noopener">
        <span class="logo" style="background:var(--fill);color:var(--tint)">${icon("bag")}</span>
        <div class="grow"><div>${esc(l.name)}</div><div class="sub">${esc(l.sub)}</div></div>
        ${icon("out").replace("<svg", '<svg class="out"')}
      </a>`).join("")}</div>
`;
    let html = "";
    if (!r.ebay) {
      html += `<p class="section-title">eBay</p><div class="group-card"><div class="row secondary">eBay ist im Skript noch nicht eingerichtet (Schlüssel EBAY_CLIENT_ID und EBAY_CLIENT_SECRET fehlen).</div></div>`;
    } else {
      html += `<div class="section-row"><p class="section-title">eBay · Deutschland, inkl. Versand</p>${gebraucht.length + neu.length > 2 ? `<button class="mini-link" id="mehr-btn">Alle ${gebraucht.length + neu.length}</button>` : ""}</div>
        <div class="preis-paar">${karte("Gebraucht", "var(--green)", gebraucht[0])}${karte("Neu", "var(--tint)", neu[0])}</div>`;
      const alleListe = gebraucht.concat(neu).sort(nachPreis);
      shop.alleHtml = `<div class="cands" style="margin-top:0">${alleListe.map((a) => `
          <a class="row row-btn angebot" href="${esc(a.url)}" target="_blank" rel="noopener">
            ${a.bild ? `<img src="${esc(a.bild)}" alt="" loading="lazy">` : ""}
            <div class="grow" style="min-width:0"><div class="t">${esc(a.titel)}</div>
              <div class="m" style="font-size:13px;color:var(--label-2);margin-top:3px;display:flex;gap:6px;align-items:center">${a.zustand ? `<span class="chip">${esc(a.zustand)}</span>` : ""}${a.format ? `<span>${esc(a.format)}</span>` : ""}</div></div>
            <div class="p"><strong>${euro(a.gesamt)}</strong><span>${a.versand === null ? "zzgl. Versand" : a.versand ? "inkl. Versand" : "frei Haus"}</span></div>
          </a>`).join("")}</div>`;
      if (!gebraucht.length && !neu.length) html += `<p class="section-note">Bei eBay gerade keine passenden Angebote aus Deutschland${shop.format ? " als " + esc(shop.format) : ""}.</p>`;
    }
    html += linksHtml;
    out.innerHTML = html;
    window.scrollTo(0, 0);
    const mehr = $("#mehr-btn", out);
    if (mehr) mehr.addEventListener("click", () => sheet({ title: "Alle eBay-Angebote", body: shop.alleHtml }));
  }

  /* ------------------------------------------------------------ Übersicht */

  function parseDatum(s) { const m = /^(\d{2})\.(\d{2})\.(\d{4})$/.exec(s || ""); return m ? new Date(+m[3], +m[2] - 1, +m[1]).getTime() : 0; }

  async function renderStats() {
    const body = $("#stats-body");
    if (!state.daten.Sammlung) {
      body.innerHTML = spinner("Daten werden geladen …");
      try { await loadLists(true); } catch (e) { body.innerHTML = `<div class="empty"><strong>Daten nicht geladen</strong>${esc(e.message)}</div>`; return; }
    }
    if (state.tab !== "stats") return;
    const S = gruppieren(state.daten.Sammlung), W = gruppieren(state.daten.Wunschliste);
    const byFormat = {};
    S.forEach((x) => { const f = x.format || "Ohne Format"; byFormat[f] = (byFormat[f] || 0) + 1; });
    const fmtRows = Object.entries(byFormat).sort((a, b) => b[1] - a[1]);
    const mitJahr = S.filter((x) => parseInt(x.jahr, 10) > 1880).map((x) => ({ ...x, j: parseInt(x.jahr, 10) }));
    const proJahr = {};
    mitJahr.forEach((x) => { (proJahr[x.j] = proJahr[x.j] || []).push(x); });
    const jahre = Object.keys(proJahr).map(Number);
    let jahrHtml = "";
    if (jahre.length) {
      const sortiert = mitJahr.slice().sort((a, b) => a.j - b.j);
      const aeltester = sortiert[0], neuester = sortiert[sortiert.length - 1];
      const median = sortiert[Math.floor((sortiert.length - 1) / 2)].j;
      const staerkstes = jahre.sort((a, b) => proJahr[b].length - proJahr[a].length || b - a)[0];
      const von = aeltester.j, bis = Math.max(neuester.j, new Date().getFullYear());
      const maxN = proJahr[staerkstes].length;
      let saeulen = "";
      for (let y = von; y <= bis; y++) {
        const n = (proJahr[y] || []).length;
        const h = n ? Math.max(8, Math.round((n / maxN) * 100)) : 2;
        const lbl = y % 5 === 0 || ((y === von || y === bis) && Math.abs(y - Math.round(y / 5) * 5) >= 3) ? `<span class="tl-y">${y}</span>` : "";
        saeulen += n
          ? `<button class="tl-bar" data-jahr="${y}" aria-label="${y}: ${n} ${n === 1 ? "Film" : "Filme"}"><span class="tl-n">${n}</span><i style="height:${h}%"></i>${lbl}</button>`
          : `<span class="tl-bar leer" aria-hidden="true"><i style="height:${h}%"></i>${lbl}</span>`;
      }
      const fakt = (label, wert, unter, jahr) => `<button class="fakt" ${jahr ? `data-jahr="${jahr}"` : "disabled"}><span class="fl">${label}</span><span class="fw tnum">${wert}</span><span class="fu">${esc(unter)}</span></button>`;
      jahrHtml = `<p class="section-title">Erscheinungsjahre</p>
      <div class="fakten">
        ${fakt("Ältester Film", aeltester.j, aeltester.titel, aeltester.j)}
        ${fakt("Neuester Film", neuester.j, neuester.titel, neuester.j)}
        ${fakt("Stärkstes Jahr", staerkstes, `${maxN} Filme`, staerkstes)}
        ${fakt("Typisches Jahr", median, "Mitte deiner Sammlung", 0)}
      </div>
      <div class="group-card" style="margin-top:12px">
        <button class="row row-btn disclosure" id="dek-toggle" aria-expanded="${state.dekadenOffen}" aria-controls="dek-body">
          <span class="grow">Zeitstrahl</span><span class="value">${von}–${bis}</span>${icon("chev").replace("<svg", '<svg class="chev"')}
        </button>
        <div class="disclosure-body${state.dekadenOffen ? " open" : ""}" id="dek-body"><div class="disclosure-inner">
          <div class="timeline" id="timeline">${saeulen}</div>
          <p class="tl-hint">Tippe auf eine Säule, um die Filme des Jahres zu sehen.</p>
        </div></div>
      </div>
      ${mitJahr.length < S.length ? `<p class="section-note">${S.length - mitJahr.length} Filme ohne Jahr sind nicht mitgezählt.</p>` : ""}`;
    }
    const recent = S.concat(W).filter((x) => parseDatum(x.hinzugefuegtAm)).sort((a, b) => parseDatum(b.hinzugefuegtAm) - parseDatum(a.hinzugefuegtAm)).slice(0, 12);
    const max = (rows) => Math.max(1, ...rows.map((r) => r[1]));
    const bars = (rows, label) => { const m = max(rows); return rows.map(([k, v]) => `<div class="bar-row"><span class="lbl">${esc(label(k))}</span><span class="bar"><i style="width:${(v / m) * 100}%"></i></span><span class="v">${v}</span></div>`).join(""); };

    body.innerHTML = `
      <div class="big-pair">
        <button class="big" data-go="Sammlung"><div class="n">${S.length}</div><div class="l"><span class="dot" style="background:var(--green)"></span>Sammlung</div></button>
        <button class="big" data-go="Wunschliste"><div class="n">${W.length}</div><div class="l"><span class="dot" style="background:var(--indigo)"></span>Wunschliste</div></button>
      </div>
      ${recent.length ? `<p class="section-title">Zuletzt hinzugefügt</p><div class="shelf">${recent.map((x, i) => `<button class="tile" data-r="${i}">${posterHtml(x.titel, x.jahr, "")}<div class="t">${esc(x.titel)}</div><div class="m">${esc(x.hinzugefuegtAm)}</div></button>`).join("")}</div>` : ""}
      ${fmtRows.length ? `<p class="section-title">Sammlung nach Format</p><div class="group-card">${bars(fmtRows, (k) => k)}</div>` : ""}
      <p class="section-title">Sammlung nach Genre</p>
      <div class="group-card" id="genre-card"></div>
      <p class="section-note" id="genre-note" hidden></p>
      ${jahrHtml}
      <p class="section-title">Einstellungen</p>
      <div class="group-card">
        <div class="row"><span class="grow">Cover-Bilder</span><span class="value">${state.postersSupported ? "Aktiv" : "Skript-Update nötig"}</span></div>
        <button class="row row-btn row-danger" id="logout-btn">Abmelden</button>
      </div>
      ${state.postersSupported ? "" : `<p class="section-note">Für Cover braucht dein Apps Script die Version 3 mit der Aktion „posters“.</p>`}
    `;
    $$("[data-go]", body).forEach((b) => b.addEventListener("click", () => { state.liste = b.dataset.go; $("#lists-title").textContent = state.liste; switchTab("lists"); }));
    $$("[data-r]", body).forEach((b) => b.addEventListener("click", () => showEntry(recent[+b.dataset.r])));
    $("#logout-btn").addEventListener("click", logout);
    const dek = $("#dek-toggle", body);
    if (dek) dek.addEventListener("click", () => {
      state.dekadenOffen = !state.dekadenOffen;
      store.set("fs_dekaden", state.dekadenOffen ? "1" : "0");
      dek.setAttribute("aria-expanded", String(state.dekadenOffen));
      $("#dek-body", body).classList.toggle("open", state.dekadenOffen);
      if (state.dekadenOffen) zeitstrahlAnsEnde();
    });
    const zeitstrahlAnsEnde = () => { const tl = $("#timeline", body); if (tl) tl.scrollLeft = tl.scrollWidth; };
    if (state.dekadenOffen) requestAnimationFrame(zeitstrahlAnsEnde);
    $$("[data-jahr]", body).forEach((b) => b.addEventListener("click", () => filmeDesJahres(+b.dataset.jahr, proJahr[b.dataset.jahr] || [])));
    beobachtePoster(body);
    renderGenres();
    wantPosters(S); // Genres (und Cover) für die ganze Sammlung nachladen
  }

  function filmeDesJahres(jahr, filme) {
    const liste = document.createElement("div");
    liste.className = "cands";
    liste.style.marginTop = "0";
    filme.slice().sort((a, b) => a.titel.localeCompare(b.titel, "de")).forEach((x) => {
      const b = document.createElement("button");
      b.className = "row row-btn film-row";
      b.innerHTML = `${posterHtml(x.titel, x.jahr, "sm")}<div class="grow"><div class="t">${esc(x.titel)}</div><div class="m">${x.format ? `<span class="chip">${esc(x.format)}</span>` : ""}</div></div>`;
      b.addEventListener("click", () => showEntry(x));
      liste.append(b);
    });
    sheet({ title: `${jahr} · ${filme.length} ${filme.length === 1 ? "Film" : "Filme"}`, body: liste });
    beobachtePoster(liste);
  }

  /** Genre-Übersicht: ein Film mit mehreren Genres zählt bei jedem davon. */
  function renderGenres() {
    const card = $("#genre-card"), note = $("#genre-note");
    if (!card || !state.daten.Sammlung) return;
    const S = gruppieren(state.daten.Sammlung);
    if (!state.genresSupported) {
      card.innerHTML = `<div class="row secondary">Für Genres braucht dein Apps Script die Version 3.3.</div>`;
      note.hidden = true;
      return;
    }
    const zaehler = {};
    let bekannt = 0;
    S.forEach((x) => {
      const ids = state.genres[pkey(x.titel, x.jahr)];
      if (!ids || !ids.length) return;
      bekannt++;
      ids.forEach((id) => { const n = GENRE_NAMEN[id]; if (n) zaehler[n] = (zaehler[n] || 0) + 1; });
    });
    const rows = Object.entries(zaehler).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], "de"));
    if (!rows.length) {
      card.innerHTML = spinner(posterLaeuft || posterQueue.size ? "Genres werden geladen …" : "Noch keine Genres gefunden");
    } else {
      const m = Math.max(...rows.map((r) => r[1]));
      card.innerHTML = rows.map(([k, v]) => `<div class="bar-row"><span class="lbl">${esc(k)}</span><span class="bar"><i style="width:${(v / m) * 100}%"></i></span><span class="v">${v}</span></div>`).join("");
    }
    const laedt = posterLaeuft > 0 || posterQueue.size > 0;
    note.hidden = false;
    note.textContent = laedt
      ? `Genres werden geladen … ${bekannt} von ${S.length} Filmen`
      : `${bekannt} von ${S.length} Filmen haben ein Genre. Filme mit mehreren Genres zählen mehrfach.`;
  }

  /* ------------------------------------------------------------ Start */

  document.addEventListener("visibilitychange", () => {
    if (document.hidden) stopScanner();
    else if (state.pin && state.tab === "scan" && !openSheet) startScanner();
  });

  const saved = store.get("fs_pin");
  if (saved) {
    state.pin = saved;
    startApp();
    api("login").then((r) => setFormate(r.formate)).catch((e) => { if (!e.wrongPin) toast(e.message, "err"); });
  } else {
    showLogin();
  }
})();
