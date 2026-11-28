// Runs before first paint (loaded in <head>) so the page never flashes the
// wrong theme. The site opens in light mode; dark mode only when the visitor
// switched to it with the header icon (saved on this device).
(function () {
  var saved = null;
  try { saved = localStorage.getItem('campussync.theme'); } catch (e) {}
  var dark = saved === 'dark';
  document.documentElement.dataset.theme = dark ? 'dark' : 'light';
  var meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute('content', dark ? '#1B1018' : '#FAF6F0');
})();
