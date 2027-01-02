// rootadmin.io: theme toggle, copy buttons, menus, docs search and table of contents.
// No dependencies, no network calls except /search.json on this site.
;(function () {
  'use strict'
  var root = document.documentElement

  // Theme
  document.querySelectorAll('[data-theme-toggle]').forEach(function (b) {
    b.addEventListener('click', function () {
      var t = root.getAttribute('data-theme') === 'dark' ? 'light' : 'dark'
      root.setAttribute('data-theme', t)
      try { localStorage.setItem('ra-theme', t) } catch (_) {}
    })
  })

  // Copy buttons
  document.addEventListener('click', function (ev) {
    var btn = ev.target.closest && ev.target.closest('.copy-btn')
    if (!btn) return
    var code = btn.parentElement.querySelector('code')
    if (!code || !navigator.clipboard) return
    navigator.clipboard.writeText(code.textContent).then(function () {
      btn.textContent = 'Copied'
      btn.classList.add('done')
      setTimeout(function () { btn.textContent = 'Copy'; btn.classList.remove('done') }, 1600)
    })
  })

  // Dropdown menus: one open at a time, close on outside click or Escape.
  var menus = Array.prototype.slice.call(document.querySelectorAll('details.dd, details.mobile-nav'))
  menus.forEach(function (d) {
    d.addEventListener('toggle', function () {
      if (d.open) menus.forEach(function (o) { if (o !== d) o.open = false })
    })
  })
  document.addEventListener('click', function (ev) {
    menus.forEach(function (d) { if (d.open && !d.contains(ev.target)) d.open = false })
  })
  document.addEventListener('keydown', function (ev) {
    if (ev.key === 'Escape') menus.forEach(function (d) { d.open = false })
  })

  // Docs: highlight the section being read in "On this page".
  var toc = document.querySelectorAll('.docs-toc a')
  if (toc.length && 'IntersectionObserver' in window) {
    var byId = {}
    toc.forEach(function (a) { byId[a.getAttribute('href').slice(1)] = a })
    var io = new IntersectionObserver(function (entries) {
      entries.forEach(function (en) {
        if (en.isIntersecting && byId[en.target.id]) {
          toc.forEach(function (a) { a.classList.remove('active') })
          byId[en.target.id].classList.add('active')
        }
      })
    }, { rootMargin: '-70px 0px -70% 0px' })
    Object.keys(byId).forEach(function (id) { var h = document.getElementById(id); if (h) io.observe(h) })
  }

  // Search
  var dialog = document.querySelector('.search-dialog')
  if (!dialog || typeof dialog.showModal !== 'function') return
  var input = dialog.querySelector('input')
  var results = dialog.querySelector('.search-results')
  var index = null
  var selected = 0

  function load() {
    if (index) return Promise.resolve(index)
    return fetch('/search.json').then(function (r) { return r.json() }).then(function (j) { index = j; return j })
  }
  function open() {
    dialog.showModal()
    input.value = ''
    results.textContent = ''
    input.focus()
    load()
  }
  function esc(s) { return s.replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c] }) }
  function mark(s, words) {
    var out = esc(s)
    words.forEach(function (w) {
      if (w.length < 2) return
      out = out.replace(new RegExp('(' + w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + ')', 'ig'), '<mark>$1</mark>')
    })
    return out
  }
  function search(q) {
    var words = q.toLowerCase().split(/\s+/).filter(Boolean)
    if (!words.length || !index) { results.textContent = ''; return }
    var hits = []
    index.forEach(function (d) {
      var t = d.t.toLowerCase(), x = d.x.toLowerCase(), score = 0, ok = true, anchor = ''
      words.forEach(function (w) {
        var s = 0
        if (t.indexOf(w) >= 0) s += 10
        d.h.forEach(function (h) { if (h[0].toLowerCase().indexOf(w) >= 0) { s += 4; if (!anchor) anchor = h[1] } })
        if (x.indexOf(w) >= 0) s += 1
        if (!s) ok = false
        score += s
      })
      if (ok) hits.push({ d: d, score: score, anchor: anchor })
    })
    hits.sort(function (a, b) { return b.score - a.score })
    hits = hits.slice(0, 12)
    selected = 0
    if (!hits.length) { results.innerHTML = '<p class="search-empty">No results for “' + esc(q) + '”</p>'; return }
    results.innerHTML = hits.map(function (h, i) {
      var x = h.d.x, p = x.toLowerCase().indexOf(words[0]), snip = p >= 0 ? x.slice(Math.max(0, p - 40), p + 110) : x.slice(0, 140)
      return '<a role="option" href="' + esc(h.d.u + (h.anchor ? '#' + h.anchor : '')) + '"' + (i === 0 ? ' aria-selected="true"' : '') + '><small>' + esc(h.d.g) + '</small><strong>' + mark(h.d.t, words) + '</strong><span>' + mark(snip, words) + '</span></a>'
    }).join('')
  }
  function move(n) {
    var items = results.querySelectorAll('a')
    if (!items.length) return
    items[selected].removeAttribute('aria-selected')
    selected = (selected + n + items.length) % items.length
    items[selected].setAttribute('aria-selected', 'true')
    items[selected].scrollIntoView({ block: 'nearest' })
  }

  document.querySelectorAll('[data-search-open]').forEach(function (b) { b.addEventListener('click', open) })
  document.addEventListener('keydown', function (ev) {
    var typing = /INPUT|TEXTAREA|SELECT/.test(document.activeElement && document.activeElement.tagName)
    if ((ev.key === '/' && !typing) || (ev.key === 'k' && (ev.metaKey || ev.ctrlKey))) { ev.preventDefault(); open() }
  })
  input.addEventListener('input', function () { load().then(function () { search(input.value) }) })
  input.addEventListener('keydown', function (ev) {
    if (ev.key === 'ArrowDown') { ev.preventDefault(); move(1) }
    else if (ev.key === 'ArrowUp') { ev.preventDefault(); move(-1) }
    else if (ev.key === 'Enter') { var a = results.querySelectorAll('a')[selected]; if (a) location.href = a.href }
  })
  dialog.addEventListener('click', function (ev) { if (ev.target === dialog) dialog.close() })
})()
