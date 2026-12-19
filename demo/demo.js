import './speicher.js';
import { demoLogin, demoReset } from './mock-api.js';
import './js/app.js';

// Demo-Leiste oben: Rolle wechseln und Beispieldaten zurücksetzen.
const leiste = document.getElementById('demo-leiste');
const wahl = leiste.querySelector('select');
wahl.addEventListener('change', () => {
  if (!wahl.value) return;
  demoLogin(wahl.value);
  location.hash = '#/start';
  window.dispatchEvent(new Event('lokbuch:neustart'));
  wahl.value = '';
});
leiste.querySelector('button').addEventListener('click', () => {
  demoReset();
  for (const k of Object.keys(localStorage)) if (k.startsWith('lokbuch.') && k !== 'lokbuch.demo.db') localStorage.removeItem(k);
  location.hash = '#/start';
  window.dispatchEvent(new Event('lokbuch:neustart'));
});
