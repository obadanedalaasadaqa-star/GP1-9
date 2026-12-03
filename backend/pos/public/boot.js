// Runs before first paint (blocking, external: the CSP has no 'unsafe-inline').
// Sets <html lang dir> and the color-scheme <meta> from this browser's saved
// choices. Only allow-listed values reach the page (S25).
(function () {
  var root = document.documentElement;
  var lang = null;
  var theme = null;
  try {
    lang = localStorage.getItem('nx-pos-lang');
    theme = localStorage.getItem('nx-pos-theme');
  } catch (e) { /* storage blocked: use the defaults */ }
  if (lang !== 'ar' && lang !== 'en') lang = /^ar(-|$)/i.test(navigator.language || '') ? 'ar' : 'en';
  root.lang = lang;
  root.dir = lang === 'ar' ? 'rtl' : 'ltr';
  var meta = document.querySelector('meta[name="color-scheme"]');
  if (meta) meta.setAttribute('content', theme === 'light' || theme === 'dark' ? theme : 'light dark');
})();
