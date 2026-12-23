// Sets the colour theme before the page paints (saved choice, else the system's).
;(function () {
  var t = null
  try { t = localStorage.getItem('ra-theme') } catch (_) {}
  if (t !== 'dark' && t !== 'light') t = window.matchMedia && matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'
  document.documentElement.setAttribute('data-theme', t)
})()
