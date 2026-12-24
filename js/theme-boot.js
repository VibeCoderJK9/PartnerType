/* The chosen theme, applied before the first paint. Loaded in <head> without
   defer or async on purpose: any later and a dark-theme reader sees a white
   page flash first. A file rather than an inline script, because the
   content-security policy allows only scripts served from this origin. */
(function bootTheme() {
  'use strict';
  var theme = 'light';
  try {
    theme = localStorage.getItem('ph_theme') === 'dark' ? 'dark' : 'light';
  } catch (error) {
    // Blocked site data: the light theme still loads the page.
  }
  document.documentElement.setAttribute('data-theme', theme);
})();
