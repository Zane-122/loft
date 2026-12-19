const params = new URLSearchParams(location.search);
const input = document.getElementById('url');
const error = document.getElementById('error');
const go = document.getElementById('go');
if (params.get('server')) input.value = params.get('server');
if (params.get('error')) error.textContent = params.get('error');

document.getElementById('form').addEventListener('submit', async (e) => {
  e.preventDefault();
  if (!input.value.trim()) return;
  error.textContent = '';
  go.disabled = true; go.textContent = 'Connecting…';
  const r = await window.loftDesktop.setServer(input.value);
  if (!r.ok) { error.textContent = r.error; go.disabled = false; go.textContent = 'Continue'; }
});
