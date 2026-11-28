// Runs before first paint (loaded in <head>) so the page never flashes the
// wrong theme. A saved choice wins; otherwise follow the device setting.
(function () {
  var saved = null;
  try { saved = localStorage.getItem('campussync.theme'); } catch (e) {}
  var dark = saved ? saved === 'dark' : window.matchMedia('(prefers-color-scheme: dark)').matches;
  document.documentElement.dataset.theme = dark ? 'dark' : 'light';
  var meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute('content', dark ? '#1B1018' : '#FAF6F0');
})();
