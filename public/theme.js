// Theme: applied before the page paints so there is no flash. Choice is saved in this browser.
(function () {
  var THEMES = {"light": ["#18181d", "#ffffff", "#5b5bd6", "#1c1c21"], "dark": ["#101114", "#17181c", "#6a6ae8", "#e7e7ea"], "midnight": ["#080c14", "#0e1420", "#3b7bf0", "#dbe4f5"], "forest": ["#0b110e", "#121a16", "#2e9e68", "#dfeae3"], "nord": ["#262b35", "#2e3440", "#5e81ac", "#eceff4"], "highcontrast": ["#000000", "#000000", "#0a58d6", "#ffffff"], "solarized": ["#073642", "#fdf6e3", "#268bd2", "#34464b"], "ocean": ["#0b2a44", "#fbfdff", "#0b78d0", "#12263a"], "sunset": ["#2d1a16", "#fffdfb", "#e2602b", "#2b1d14"], "rose": ["#2b1520", "#fffcfd", "#d6336c", "#2a1820"], "paper": ["#f1eee3", "#fdfcf8", "#46402f", "#26241f"], "mint": ["#e4f3ec", "#fbfefc", "#0d8058", "#12291f"], "lavender": ["#ece5fa", "#fefdff", "#7a52d1", "#231b36"], "bubblegum": ["#ffd6e8", "#fffcfe", "#2272c9", "#33172a"], "honey": ["#2b210b", "#fffdf6", "#a16207", "#2c2308"], "black": ["#000000", "#000000", "#2f6fed", "#ededf0"], "dracula": ["#21222c", "#282a36", "#8757e8", "#f8f8f2"], "tokyonight": ["#13141d", "#1a1b26", "#4a6fd8", "#d5daf5"], "gruvbox": ["#1d2021", "#282828", "#b85010", "#ebdbb2"], "neon": ["#0f0a1f", "#17102b", "#d1247f", "#f3eaff"], "cherry": ["#12090b", "#1c1113", "#c9303f", "#f6e6e8"], "lagoon": ["#081416", "#0d1d20", "#0d7f85", "#dcf0f0"]};
  // How the picker shows them: the everyday three, then light ones, then dark ones.
  var GROUPS = [['', ['light', 'dark', 'system']],
    ['Light', ['paper', 'solarized', 'honey', 'sunset', 'rose', 'bubblegum', 'lavender', 'ocean', 'mint']],
    ['Dark', ['black', 'midnight', 'tokyonight', 'nord', 'dracula', 'neon', 'cherry', 'gruvbox', 'forest', 'lagoon', 'highcontrast']]];
  var LABELS = {"light": "Light", "system": "Match my device", "dark": "Dark", "midnight": "Midnight", "forest": "Forest", "nord": "Nord", "highcontrast": "High contrast", "solarized": "Solarized", "ocean": "Ocean", "sunset": "Sunset", "rose": "Rose", "paper": "Paper", "mint": "Mint", "lavender": "Lavender", "bubblegum": "Bubblegum", "honey": "Honey", "black": "Pitch black", "dracula": "Dracula", "tokyonight": "Tokyo Night", "gruvbox": "Gruvbox", "neon": "Neon", "cherry": "Cherry", "lagoon": "Lagoon"};
  var KEY = 'loft_theme';
  var mq = window.matchMedia ? matchMedia('(prefers-color-scheme: dark)') : null;
  function get() { var t = localStorage.getItem(KEY); return (t === 'light' || t === 'system' || THEMES[t]) ? t : 'light'; }
  function resolve(t) { return t === 'system' ? (mq && mq.matches ? 'dark' : 'light') : t; }
  function apply() {
    var r = resolve(get());
    document.documentElement.setAttribute('data-theme', r);
    var bar = document.querySelector('meta[name="theme-color"]');
    if (bar) bar.setAttribute('content', (THEMES[r] || THEMES.light)[0]);
    // The iPhone app paints its own window behind the page (visible as a sliver by the keyboard): tell it the page colour.
    try { var h = window.webkit && window.webkit.messageHandlers && window.webkit.messageHandlers.loft; if (h) h.postMessage('bg:' + (THEMES[r] || THEMES.light)[1]); } catch (e) {}
  }
  window.loftTheme = {
    groups: GROUPS, labels: LABELS, themes: THEMES, get: get,
    set: function (t) { localStorage.setItem(KEY, t); apply(); },
  };
  if (mq && mq.addEventListener) mq.addEventListener('change', function () { if (get() === 'system') apply(); });
  apply();
})();
