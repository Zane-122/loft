/* Streaks: how many days in a row. Yours and your teammates' for opening Loft and reading or reacting, the team's for writing in topics. Uses app.js globals. */

// Lit once today counts, grey while it is still waiting for today.
const streakNow = (s) => { const t = Date.now(); return s && t < s.until ? { days: s.days, lit: t < s.today_until } : { days: 0, lit: false }; };
const inARow = (n) => (n ? `${n} ${n === 1 ? 'day' : 'days'} in a row` : 'No streak yet');
const flameIn = ({ days, lit }) => `<span class="flame ${lit ? '' : 'wait'}" aria-hidden="true">🔥</span>${days.toLocaleString()}`;
function flameOf(u) {
  const s = streakNow(u.streak); if (!s.days) return '';
  return `<span class="streak" title="${inARow(s.days)}${s.lit ? '' : ', not on yet today'}" aria-label="Streak: ${inARow(s.days)}">${flameIn(s)}</span>`;
}
const streakButton = (s, whose) => `<button type="button" class="streak" data-action="streaks" title="${whose} streak: ${inARow(s.days).toLowerCase()}" aria-label="${whose} streak: ${inARow(s.days)}">${flameIn(s)}</button>`;
function renderTeamStreak() { $('#team-streak').innerHTML = streakButton(streakNow(S.streak), 'Team'); }

function streaksModal() {
  const team = streakNow(S.streak), people = S.users.map((u) => ({ u, s: streakNow(u.streak) })).sort((a, b) => b.s.days - a.s.days || a.u.name.localeCompare(b.u.name));
  const row = (pic, name, s, waiting) => `<div class="streak-row">${pic}<span class="streak-who"><b>${esc(name)}</b>${s.lit ? '' : `<small>${s.days ? waiting : 'No streak yet'}</small>`}</span><span class="streak" title="${inARow(s.days)}">${flameIn(s)}</span></div>`;
  openModal(`<h3>🔥 Streaks</h3>
    ${row('<span class="logo-mark sm">L</span>', S.config.workspace, team, 'Nobody has written in a topic yet today')}
    <p class="streak-how">Grows every day someone writes in a topic.</p>
    ${people.map(({ u, s }) => row(avatar(u, 'sm'), u.id === S.me.id ? `${u.name} (you)` : u.name, s, 'Not on yet today')).join('')}
    <p class="streak-how">Yours grows every day you open Loft and read or react to a message. Miss a day and it starts over.</p>
    <div class="actions"><button type="button" class="btn" data-close>Close</button></div>`, { cls: 'streaks' });
}

// Tells Loft once a day that you are here with messages in front of you. Opening the app counts, and so does moving,
// tapping or typing in a window that was already open. New messages arriving while nobody is there do not.
let readOn = '', readAgainAt = 0;
function readToday() {
  const today = new Date().toDateString();
  if (readOn === today || Date.now() < readAgainAt || !S.me || document.visibilityState !== 'visible' || !$('.msg[data-id]')) return;
  readOn = today;
  api('POST', '/api/me/streak', { tz: myZone }).catch(() => { readOn = ''; readAgainAt = Date.now() + 20_000; });
}
for (const type of ['pointerdown', 'pointermove', 'wheel', 'touchstart', 'keydown']) document.addEventListener(type, readToday, { passive: true, capture: true });

// Flames go grey at midnight and out a day later, also when nothing else happens on the screen.
let flamesShown = '';
setInterval(() => {
  if (!S.me) return;
  const is = JSON.stringify([S.streak, ...S.users.map((u) => u.streak)].map(streakNow));
  if (is !== flamesShown) { flamesShown = is; renderTeam(); renderMe(); renderTeamStreak(); }
}, 60_000);
