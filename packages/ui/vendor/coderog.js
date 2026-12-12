/*!
 * CodeROG Dashboard UI Framework — behaviours v1.0
 * Zero dependencies. Exposes window.CR.
 *
 * Declarative hooks:
 *   <i data-icon="home"></i>                    → inline SVG icon
 *   [data-cr-toggle="sidebar|assistant|theme"]  → shell toggles
 *   .cr-dropdown > [data-cr-dropdown] + .cr-menu → dropdown menus
 *   [data-cr-open="#dialogId"] / [data-cr-close] → <dialog class="cr-modal">
 *   .cr-tabs [role=tab][aria-controls]           → tabs
 *   .cr-segmented button                         → segmented control
 *   [data-cr-toast="Message"]                    → toast
 *   .cr-table-card [data-cr-select-all]          → bulk row selection
 *   .cr-tag-input                                → tags on Enter / comma
 *   .cr-dropzone                                 → drag-over state
 *   ⌘K / Ctrl+K                                  → #cr-command palette
 */
(function () {
  "use strict";

  /* ---------------------------------------------------------------- Icons */
  var P = {
    home: '<path d="M3 10.5 12 3l9 7.5V20a1 1 0 0 1-1 1h-5v-6h-6v6H4a1 1 0 0 1-1-1z"/>',
    inbox: '<path d="M22 12h-6l-2 3h-4l-2-3H2"/><path d="M5.45 5.11 2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.45-6.89A2 2 0 0 0 16.76 4H7.24a2 2 0 0 0-1.79 1.11z"/>',
    tag: '<path d="M12.59 2.59A2 2 0 0 0 11.17 2H4a2 2 0 0 0-2 2v7.17a2 2 0 0 0 .59 1.42l8.7 8.7a2.43 2.43 0 0 0 3.42 0l6.58-6.58a2.43 2.43 0 0 0 0-3.42z"/><circle cx="7.5" cy="7.5" r="1.5"/>',
    users: '<path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M22 21v-2a4 4 0 0 0-3-3.87M16 3.13a4 4 0 0 1 0 7.75"/>',
    user: '<circle cx="12" cy="8" r="4"/><path d="M4 21a8 8 0 0 1 16 0"/>',
    target: '<circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="5"/><circle cx="12" cy="12" r="1.5"/>',
    chart: '<path d="M3 3v18h18"/><path d="m19 9-5 5-4-4-3 3"/>',
    bars: '<path d="M3 3v18h18"/><path d="M8 17V11M13 17V7M18 17v-4"/>',
    bank: '<path d="M3 22h18M6 18v-7M10 18v-7M14 18v-7M18 18v-7"/><path d="m12 2 9 5H3z"/>',
    image: '<rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="9" cy="9" r="2"/><path d="m21 15-3.09-3.09a2 2 0 0 0-2.82 0L6 21"/>',
    store: '<path d="M3 9 4.5 4h15L21 9"/><path d="M3 9a3 3 0 0 0 6 0 3 3 0 0 0 6 0 3 3 0 0 0 6 0"/><path d="M5 11.5V20a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-8.5"/><path d="M10 21v-5h4v5"/>',
    mail: '<rect x="2" y="4" width="20" height="16" rx="2"/><path d="m22 7-8.97 5.7a1.94 1.94 0 0 1-2.06 0L2 7"/>',
    settings: '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06A1.65 1.65 0 0 0 4.68 15a1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06A1.65 1.65 0 0 0 9 4.68a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06A1.65 1.65 0 0 0 19.4 9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/>',
    bell: '<path d="M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9"/><path d="M10.3 21a1.94 1.94 0 0 0 3.4 0"/>',
    search: '<circle cx="11" cy="11" r="7"/><path d="m21 21-4.3-4.3"/>',
    sidebar: '<rect x="3" y="3" width="18" height="18" rx="3"/><path d="M9 3v18"/>',
    "panel-right": '<rect x="3" y="3" width="18" height="18" rx="3"/><path d="M15 3v18"/>',
    "chevron-left": '<path d="m15 18-6-6 6-6"/>',
    "chevron-right": '<path d="m9 18 6-6-6-6"/>',
    "chevron-up": '<path d="m18 15-6-6-6 6"/>',
    "chevron-down": '<path d="m6 9 6 6 6-6"/>',
    "chevrons-ud": '<path d="m7 15 5 5 5-5M7 9l5-5 5 5"/>',
    "arrow-left": '<path d="M19 12H5M12 19l-7-7 7-7"/>',
    "arrow-right": '<path d="M5 12h14M12 5l7 7-7 7"/>',
    "arrow-up": '<path d="M12 19V5M5 12l7-7 7 7"/>',
    "arrow-up-right": '<path d="M7 17 17 7M7 7h10v10"/>',
    "trending-up": '<path d="m22 7-8.5 8.5-5-5L2 17"/><path d="M16 7h6v6"/>',
    "trending-down": '<path d="m22 17-8.5-8.5-5 5L2 7"/><path d="M16 17h6v-6"/>',
    plus: '<path d="M12 5v14M5 12h14"/>',
    minus: '<path d="M5 12h14"/>',
    x: '<path d="M18 6 6 18M6 6l12 12"/>',
    check: '<path d="M20 6 9 17l-5-5"/>',
    more: '<circle cx="5" cy="12" r="1.3" fill="currentColor" stroke="none"/><circle cx="12" cy="12" r="1.3" fill="currentColor" stroke="none"/><circle cx="19" cy="12" r="1.3" fill="currentColor" stroke="none"/>',
    "more-v": '<circle cx="12" cy="5" r="1.3" fill="currentColor" stroke="none"/><circle cx="12" cy="12" r="1.3" fill="currentColor" stroke="none"/><circle cx="12" cy="19" r="1.3" fill="currentColor" stroke="none"/>',
    printer: '<path d="M6 9V3h12v6"/><path d="M6 18H4a2 2 0 0 1-2-2v-5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2h-2"/><rect x="6" y="14" width="12" height="7" rx="1"/>',
    pencil: '<path d="M17 3a2.85 2.83 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5Z"/>',
    "square-pen": '<path d="M12 3H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"/><path d="M18.4 2.6a2.1 2.1 0 1 1 3 3L12 15l-4 1 1-4Z"/>',
    trash: '<path d="M3 6h18M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/>',
    copy: '<rect x="8" y="8" width="13" height="13" rx="2"/><path d="M4 16a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2"/>',
    eye: '<path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/>',
    filter: '<path d="M3 6h18M7 12h10M10 18h4"/>',
    sort: '<path d="m3 16 4 4 4-4M7 20V4M21 8l-4-4-4 4M17 4v16"/>',
    upload: '<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><path d="m17 8-5-5-5 5M12 3v12"/>',
    download: '<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><path d="m7 10 5 5 5-5M12 15V3"/>',
    mic: '<rect x="9" y="2" width="6" height="12" rx="3"/><path d="M19 10v1a7 7 0 0 1-14 0v-1M12 18v4"/>',
    wave: '<path d="M4 10v4M8 6v12M12 9v6M16 5v14M20 10v4"/>',
    send: '<path d="M12 19V5M5 12l7-7 7 7"/>',
    "map-pin": '<path d="M20 10c0 6-8 12-8 12s-8-6-8-12a8 8 0 0 1 16 0z"/><circle cx="12" cy="10" r="3"/>',
    truck: '<path d="M14 18V6a2 2 0 0 0-2-2H4a2 2 0 0 0-2 2v11a1 1 0 0 0 1 1h2"/><path d="M15 18H9M19 18h2a1 1 0 0 0 1-1v-3.65a1 1 0 0 0-.22-.62l-3.48-4.35A1 1 0 0 0 17.52 8H14"/><circle cx="17" cy="18" r="2"/><circle cx="7" cy="18" r="2"/>',
    package: '<path d="M21 16V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16z"/><path d="M3.3 7 12 12l8.7-5M12 22V12"/>',
    "package-open": '<path d="M12 22V12"/><path d="M21 8.5V16a2 2 0 0 1-1 1.73l-7 4a2 2 0 0 1-2 0l-7-4A2 2 0 0 1 3 16V8.5"/><path d="M3 8.5 12 3l9 5.5-9 5.5z"/><path d="m7.5 5.75 9 5.5"/>',
    receipt: '<path d="M4 2v20l2-1 2 1 2-1 2 1 2-1 2 1 2-1 2 1V2l-2 1-2-1-2 1-2-1-2 1-2-1-2 1Z"/><path d="M8 8h8M8 12h8M8 16h5"/>',
    link: '<path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"/><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"/>',
    globe: '<circle cx="12" cy="12" r="10"/><path d="M2 12h20M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z"/>',
    info: '<circle cx="12" cy="12" r="10"/><path d="M12 16v-4M12 8h.01"/>',
    alert: '<path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3"/><path d="M12 9v4M12 17h.01"/>',
    "check-circle": '<circle cx="12" cy="12" r="10"/><path d="m9 12 2 2 4-4"/>',
    "x-circle": '<circle cx="12" cy="12" r="10"/><path d="m15 9-6 6M9 9l6 6"/>',
    sparkles: '<path d="M12 3 13.9 8.8 20 10.7 13.9 12.6 12 18.5 10.1 12.6 4 10.7 10.1 8.8z"/><path d="M19 3v4M17 5h4"/>',
    bulb: '<path d="M15 14c.2-1 .7-1.7 1.5-2.5 1-.9 1.5-2.2 1.5-3.5A6 6 0 0 0 6 8c0 1 .2 2.2 1.5 3.5.7.7 1.3 1.5 1.5 2.5"/><path d="M9 18h6M10 22h4"/>',
    "thumbs-up": '<path d="M7 10v12"/><path d="M15 5.88 14 10h5.83a2 2 0 0 1 1.92 2.56l-2.33 8A2 2 0 0 1 17.5 22H4a2 2 0 0 1-2-2v-8a2 2 0 0 1 2-2h2.76a2 2 0 0 0 1.79-1.11L12 2a3.13 3.13 0 0 1 3 3.88Z"/>',
    "thumbs-down": '<g transform="rotate(180 12 12)"><path d="M7 10v12"/><path d="M15 5.88 14 10h5.83a2 2 0 0 1 1.92 2.56l-2.33 8A2 2 0 0 1 17.5 22H4a2 2 0 0 1-2-2v-8a2 2 0 0 1 2-2h2.76a2 2 0 0 0 1.79-1.11L12 2a3.13 3.13 0 0 1 3 3.88Z"/></g>',
    expand: '<path d="M15 3h6v6M9 21H3v-6M21 3l-7 7M3 21l7-7"/>',
    "corner-right": '<path d="m15 10 5 5-5 5"/><path d="M4 4v7a4 4 0 0 0 4 4h12"/>',
    calendar: '<rect x="3" y="4" width="18" height="18" rx="2"/><path d="M16 2v4M8 2v4M3 10h18"/>',
    clock: '<circle cx="12" cy="12" r="10"/><path d="M12 6v6l4 2"/>',
    moon: '<path d="M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z"/>',
    sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41"/>',
    percent: '<path d="M19 5 5 19"/><circle cx="6.5" cy="6.5" r="2.5"/><circle cx="17.5" cy="17.5" r="2.5"/>',
    code: '<path d="m16 18 6-6-6-6M8 6l-6 6 6 6"/>',
    grid: '<rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/><rect x="3" y="14" width="7" height="7" rx="1.5"/><rect x="14" y="14" width="7" height="7" rx="1.5"/>',
    list: '<path d="M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01"/>',
    layers: '<path d="m12 2 10 5-10 5L2 7z"/><path d="m2 17 10 5 10-5M2 12l10 5 10-5"/>',
    file: '<path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z"/><path d="M14 2v4a2 2 0 0 0 2 2h4"/>',
    "credit-card": '<rect x="2" y="5" width="20" height="14" rx="2"/><path d="M2 10h20"/>',
    wallet: '<path d="M19 7V4a1 1 0 0 0-1-1H5a2 2 0 0 0 0 4h15a1 1 0 0 1 1 1v4h-3a2 2 0 0 0 0 4h3a1 1 0 0 0 1-1v-2a1 1 0 0 0-1-1"/><path d="M3 5v14a2 2 0 0 0 2 2h15a1 1 0 0 0 1-1v-4"/>',
    "log-out": '<path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4M16 17l5-5-5-5M21 12H9"/>',
    menu: '<path d="M4 6h16M4 12h16M4 18h16"/>',
    puzzle: '<path d="M19.44 7.85c-.49.49-1.27.7-1.98.59-.68-.11-1.26-.62-1.73-1.09l-1.6-1.6a1.21 1.21 0 0 0-1.7 0l-1.58 1.57c-.47.47-.69 1.15-.55 1.81.12.5.5.9.9 1.3a2.4 2.4 0 1 1-3.4 3.4c-.4-.4-.8-.78-1.3-.9-.66-.14-1.34.08-1.81.55L3.12 15.06a1.21 1.21 0 0 0 0 1.7l1.6 1.6c.47.47.98 1.05 1.09 1.73.12.71-.1 1.49-.59 1.98"/><path d="M12 2.5c.5.5.9 1.2.9 2 0 1.5-1.4 2.5-2.9 2.5"/>',
    box: '<path d="M21 8 12 3 3 8v8l9 5 9-5z"/><path d="M3 8l9 5 9-5M12 13v8"/>',
    star: '<path d="m12 2 3.09 6.26L22 9.27l-5 4.87 1.18 6.88L12 17.77l-6.18 3.25L7 14.14 2 9.27l6.91-1.01z"/>',
    heart: '<path d="M19 14c1.49-1.46 3-3.21 3-5.5A5.5 5.5 0 0 0 16.5 3c-1.76 0-3 .5-4.5 2-1.5-1.5-2.74-2-4.5-2A5.5 5.5 0 0 0 2 8.5c0 2.3 1.5 4.05 3 5.5l7 7Z"/>',
    zap: '<path d="M13 2 3 14h9l-1 8 10-12h-9z"/>',
    shield: '<path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/>',
    lock: '<rect x="3" y="11" width="18" height="11" rx="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/>',
    refresh: '<path d="M21 12a9 9 0 1 1-3-6.7L21 8"/><path d="M21 3v5h-5"/>',
    command: '<path d="M15 6v12a3 3 0 1 0 3-3H6a3 3 0 1 0 3 3V6a3 3 0 1 0-3 3h12a3 3 0 1 0-3-3"/>',
    "cursor": '<path d="m4 4 7.07 17 2.51-7.39L21 11.07z"/>',
    palette: '<circle cx="13.5" cy="6.5" r="1" fill="currentColor"/><circle cx="17.5" cy="10.5" r="1" fill="currentColor"/><circle cx="8.5" cy="7.5" r="1" fill="currentColor"/><circle cx="6.5" cy="12.5" r="1" fill="currentColor"/><path d="M12 2C6.5 2 2 6.5 2 12s4.5 10 10 10c.93 0 1.65-.75 1.65-1.69 0-.44-.18-.84-.44-1.13-.29-.29-.44-.65-.44-1.13a1.64 1.64 0 0 1 1.67-1.67h2c3.05 0 5.56-2.5 5.56-5.55C21.97 6.01 17.46 2 12 2z"/>',
    type: '<path d="M4 7V4h16v3M9 20h6M12 4v16"/>',
    message: '<path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/>',
    "external": '<path d="M15 3h6v6M10 14 21 3M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/>'
  };

  function iconSVG(name) {
    var body = P[name] || P.box;
    return '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">' + body + "</svg>";
  }

  function renderIcons(root) {
    (root || document).querySelectorAll("i[data-icon]:not([data-icon-done])").forEach(function (el) {
      var span = document.createElement("span");
      span.className = ("cr-icon " + (el.className || "")).trim();
      span.setAttribute("aria-hidden", "true");
      span.dataset.icon = el.dataset.icon;
      span.innerHTML = iconSVG(el.dataset.icon);
      el.replaceWith(span);
    });
  }

  /* ---------------------------------------------------------------- Helpers */
  var $ = function (s, r) { return (r || document).querySelector(s); };
  var $$ = function (s, r) { return Array.prototype.slice.call((r || document).querySelectorAll(s)); };
  var app = function () { return $(".cr-app"); };
  var store = {
    get: function (k) { try { return localStorage.getItem("cr:" + k); } catch (e) { return null; } },
    set: function (k, v) { try { localStorage.setItem("cr:" + k, v); } catch (e) {} }
  };

  /* ---------------------------------------------------------------- Theme */
  function setTheme(t) {
    document.documentElement.setAttribute("data-theme", t);
    store.set("theme", t);
    $$('[data-cr-toggle="theme"] .cr-icon').forEach(function (i) { i.innerHTML = iconSVG(t === "dark" ? "sun" : "moon"); });
  }
  var savedTheme = store.get("theme");
  if (savedTheme) document.documentElement.setAttribute("data-theme", savedTheme);

  /* ---------------------------------------------------------------- Toast */
  function toast(message, opts) {
    opts = opts || {};
    var region = $(".cr-toast-region");
    if (!region) { region = document.createElement("div"); region.className = "cr-toast-region"; region.setAttribute("role", "status"); region.setAttribute("aria-live", "polite"); document.body.appendChild(region); }
    var t = document.createElement("div");
    t.className = "cr-toast" + (opts.tone === "critical" ? " cr-toast--critical" : "");
    t.innerHTML = "<span></span>" + (opts.action ? '<button class="cr-btn cr-btn--sm" type="button"></button>' : "") +
      '<button class="cr-btn cr-btn--sm cr-btn--icon" type="button" aria-label="Dismiss">' + '<span class="cr-icon">' + iconSVG("x") + "</span></button>";
    t.firstChild.textContent = message;
    if (opts.action) { var a = t.children[1]; a.textContent = opts.action.label; a.onclick = function () { opts.action.onClick && opts.action.onClick(); close(); }; }
    function close() { t.classList.add("is-leaving"); setTimeout(function () { t.remove(); }, 200); }
    t.lastChild.onclick = close;
    region.appendChild(t);
    setTimeout(close, opts.duration || 3600);
    return close;
  }

  /* ---------------------------------------------------------------- Modals */
  function openModal(sel) {
    var d = typeof sel === "string" ? $(sel) : sel;
    if (!d) return;
    if (typeof d.showModal === "function") d.showModal(); else d.setAttribute("open", "");
    var f = d.querySelector("[autofocus], input, button:not(.cr-modal__close)");
    if (f) setTimeout(function () { f.focus(); }, 30);
  }
  function closeModal(d) { if (d && d.close) d.close(); else if (d) d.removeAttribute("open"); }

  /* ---------------------------------------------------------------- Dropdowns */
  function closeDropdowns(except) {
    $$(".cr-dropdown.is-open").forEach(function (d) { if (d !== except) { d.classList.remove("is-open"); var b = d.querySelector("[data-cr-dropdown]"); b && b.setAttribute("aria-expanded", "false"); } });
  }

  /* ---------------------------------------------------------------- Command palette */
  function initCommand() {
    var dlg = $("#cr-command");
    if (!dlg) return;
    var input = dlg.querySelector("input");
    var items = $$(".cr-menu__item", dlg);
    var empty = dlg.querySelector(".cr-command__empty");
    var idx = 0;
    function visible() { return items.filter(function (i) { return !i.hidden; }); }
    function focus(n) { var v = visible(); items.forEach(function (i) { i.classList.remove("is-focused"); }); if (!v.length) return; idx = (n + v.length) % v.length; v[idx].classList.add("is-focused"); v[idx].scrollIntoView({ block: "nearest" }); }
    input.addEventListener("input", function () {
      var q = input.value.trim().toLowerCase();
      items.forEach(function (i) { i.hidden = q && i.textContent.toLowerCase().indexOf(q) === -1; });
      $$(".cr-menu__label", dlg).forEach(function (l) { l.hidden = !!q; });
      if (empty) empty.hidden = visible().length > 0;
      focus(0);
    });
    input.addEventListener("keydown", function (e) {
      if (e.key === "ArrowDown") { e.preventDefault(); focus(idx + 1); }
      if (e.key === "ArrowUp") { e.preventDefault(); focus(idx - 1); }
      if (e.key === "Enter") { var v = visible()[idx]; if (v) { e.preventDefault(); v.click(); } }
    });
    items.forEach(function (i) { i.addEventListener("click", function () { closeModal(dlg); }); });
    dlg.addEventListener("close", function () { input.value = ""; input.dispatchEvent(new Event("input")); });
    document.addEventListener("keydown", function (e) {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") { e.preventDefault(); dlg.open ? closeModal(dlg) : openModal(dlg); }
    });
    focus(0);
  }

  /* ---------------------------------------------------------------- Tabs */
  function selectTab(tab) {
    var list = tab.closest("[role=tablist]");
    $$("[role=tab]", list).forEach(function (t) {
      var on = t === tab;
      t.setAttribute("aria-selected", on ? "true" : "false");
      t.tabIndex = on ? 0 : -1;
      var p = t.getAttribute("aria-controls"); if (p) { var panel = document.getElementById(p); if (panel) panel.hidden = !on; }
    });
  }

  /* ---------------------------------------------------------------- Table selection */
  function syncTable(card) {
    var rows = $$("tbody input[type=checkbox]", card);
    var checked = rows.filter(function (c) { return c.checked; });
    var all = card.querySelector("[data-cr-select-all]");
    rows.forEach(function (c) { c.closest("tr").classList.toggle("is-selected", c.checked); });
    if (all) { all.checked = checked.length === rows.length && rows.length > 0; all.indeterminate = checked.length > 0 && checked.length < rows.length; }
    card.classList.toggle("has-selection", checked.length > 0);
    var c = card.querySelector("[data-cr-selected-count]"); if (c) c.textContent = checked.length;
  }

  /* ---------------------------------------------------------------- Tag input */
  function addTag(wrap, text) {
    text = text.trim(); if (!text) return;
    var chip = document.createElement("span");
    chip.className = "cr-chip";
    chip.innerHTML = '<span></span><button type="button" class="cr-chip__remove" aria-label="Remove"><span class="cr-icon cr-icon--sm">' + iconSVG("x") + "</span></button>";
    chip.firstChild.textContent = text;
    wrap.insertBefore(chip, wrap.querySelector("input"));
  }

  /* ---------------------------------------------------------------- Global delegation */
  document.addEventListener("click", function (e) {
    var t = e.target;

    var tog = t.closest("[data-cr-toggle]");
    if (tog) {
      var what = tog.dataset.crToggle, a = app();
      if (what === "sidebar" && a) {
        if (window.matchMedia("(max-width: 900px)").matches) a.classList.toggle("is-nav-open");
        else { a.classList.toggle("is-collapsed"); store.set("collapsed", a.classList.contains("is-collapsed") ? "1" : "0"); }
      }
      if (what === "assistant" && a) { a.classList.toggle("has-assistant"); var ta = $(".cr-assistant textarea"); if (a.classList.contains("has-assistant") && ta) setTimeout(function () { ta.focus(); }, 200); }
      if (what === "theme") setTheme(document.documentElement.getAttribute("data-theme") === "dark" ? "light" : "dark");
    }
    if (t.closest(".cr-scrim")) app() && app().classList.remove("is-nav-open");
    if (t.closest(".cr-sidebar .cr-nav__item[href]") && app()) app().classList.remove("is-nav-open");

    var dd = t.closest("[data-cr-dropdown]");
    if (dd) {
      var wrap = dd.closest(".cr-dropdown");
      var open = !wrap.classList.contains("is-open");
      closeDropdowns(wrap);
      wrap.classList.toggle("is-open", open);
      dd.setAttribute("aria-expanded", String(open));
      e.stopPropagation();
    } else if (!t.closest(".cr-menu")) closeDropdowns();
    else if (t.closest(".cr-menu__item")) closeDropdowns();

    var op = t.closest("[data-cr-open]"); if (op) { e.preventDefault(); openModal(op.dataset.crOpen); }
    var cl = t.closest("[data-cr-close]"); if (cl) closeModal(cl.closest("dialog"));
    if (t.tagName === "DIALOG" && t.classList.contains("cr-modal")) { var r = t.getBoundingClientRect(); if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) closeModal(t); }

    var tab = t.closest(".cr-tabs [role=tab]"); if (tab) selectTab(tab);

    var seg = t.closest(".cr-segmented button");
    if (seg) $$("button", seg.parentNode).forEach(function (b) { b.setAttribute("aria-pressed", b === seg ? "true" : "false"); });

    var pg = t.closest(".cr-pagination .cr-btn[data-page]");
    if (pg) $$(".cr-btn[data-page]", pg.parentNode).forEach(function (b) { b.toggleAttribute("aria-current", b === pg); if (b === pg) b.setAttribute("aria-current", "page"); });

    var ts = t.closest("[data-cr-toast]"); if (ts) toast(ts.dataset.crToast, { tone: ts.dataset.crTone, action: ts.dataset.crAction ? { label: ts.dataset.crAction } : null });

    var rm = t.closest(".cr-chip__remove"); if (rm) rm.closest(".cr-chip").remove();

    var dismiss = t.closest("[data-cr-dismiss]"); if (dismiss) { var target = dismiss.closest(dismiss.dataset.crDismiss || ".cr-banner"); target && target.remove(); }

    var tile = t.closest(".cr-tile[data-selectable]");
    if (tile) { $$(".cr-tile[data-selectable]", tile.parentNode).forEach(function (x) { x.classList.toggle("is-selected", x === tile); }); }

    var ti = t.closest(".cr-tag-input"); if (ti && t === ti) ti.querySelector("input").focus();

    var ld = t.closest("[data-cr-loading]");
    if (ld) { ld.classList.add("is-loading"); setTimeout(function () { ld.classList.remove("is-loading"); }, +ld.dataset.crLoading || 1400); }

    var tr = t.closest(".cr-table tbody tr");
    if (tr && !t.closest("input, a, button")) { var cb = tr.querySelector("input[type=checkbox]"); if (cb) { cb.checked = !cb.checked; syncTable(tr.closest(".cr-table-card")); } }
  });

  document.addEventListener("change", function (e) {
    var t = e.target;
    var card = t.closest(".cr-table-card");
    if (card && t.type === "checkbox") {
      if (t.hasAttribute("data-cr-select-all")) $$("tbody input[type=checkbox]", card).forEach(function (c) { c.checked = t.checked; });
      syncTable(card);
    }
  });

  document.addEventListener("keydown", function (e) {
    if (e.key === "Escape") { closeDropdowns(); app() && app().classList.remove("is-nav-open"); }
    var ti = e.target.closest && e.target.closest(".cr-tag-input");
    if (ti && e.target.tagName === "INPUT") {
      if (e.key === "Enter" || e.key === ",") { e.preventDefault(); addTag(ti, e.target.value); e.target.value = ""; }
      if (e.key === "Backspace" && !e.target.value) { var chips = $$(".cr-chip", ti); chips.length && chips[chips.length - 1].remove(); }
    }
    var tab = e.target.closest && e.target.closest(".cr-tabs [role=tab]");
    if (tab && (e.key === "ArrowRight" || e.key === "ArrowLeft")) {
      var tabs = $$("[role=tab]", tab.closest("[role=tablist]")); var i = tabs.indexOf(tab) + (e.key === "ArrowRight" ? 1 : -1);
      var n = tabs[(i + tabs.length) % tabs.length]; n.focus(); selectTab(n);
    }
  });

  ["dragenter", "dragover"].forEach(function (ev) { document.addEventListener(ev, function (e) { var z = e.target.closest && e.target.closest(".cr-dropzone"); if (z) { e.preventDefault(); z.classList.add("is-dragover"); } }); });
  ["dragleave", "drop"].forEach(function (ev) { document.addEventListener(ev, function (e) { var z = e.target.closest && e.target.closest(".cr-dropzone"); if (z) { e.preventDefault(); z.classList.remove("is-dragover"); if (ev === "drop" && e.dataTransfer.files.length) toast(e.dataTransfer.files.length + " file(s) ready to import"); } }); });

  /* Auto-grow composer textareas */
  document.addEventListener("input", function (e) {
    if (e.target.matches(".cr-composer textarea")) { e.target.style.height = "auto"; e.target.style.height = e.target.scrollHeight + "px"; }
  });

  /* ---------------------------------------------------------------- Init */
  function init() {
    renderIcons();
    var a = app();
    if (a && store.get("collapsed") === "1" && !window.matchMedia("(max-width: 900px)").matches) a.classList.add("is-collapsed");
    if (a && !a.querySelector(".cr-scrim")) { var s = document.createElement("div"); s.className = "cr-scrim"; a.appendChild(s); }
    setTheme(document.documentElement.getAttribute("data-theme") || "light");
    initCommand();
    $$(".cr-table-card").forEach(syncTable);
    $$(".cr-main__scroll").forEach(function (sc) {
      var bar = sc.querySelector(".cr-topbar");
      if (bar) sc.addEventListener("scroll", function () { bar.classList.toggle("is-scrolled", sc.scrollTop > 4); }, { passive: true });
    });
  }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init); else init();

  window.CR = { toast: toast, openModal: openModal, closeModal: closeModal, setTheme: setTheme, renderIcons: renderIcons, icon: iconSVG, icons: Object.keys(P) };
})();
