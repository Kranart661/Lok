window.LOKBUCH_DEMO = true;
// Falls der Browser in der Demo-Umgebung keinen lokalen Speicher erlaubt,
// läuft die Demo mit einem Speicher im Arbeitsspeicher weiter (bis zum Neuladen).
function ersatz() {
  const m = new Map();
  return {
    getItem: (k) => (m.has(k) ? m.get(k) : null),
    setItem: (k, v) => { m.set(k, String(v)); },
    removeItem: (k) => { m.delete(k); },
    clear: () => m.clear(),
    key: (i) => [...m.keys()][i] ?? null,
    get length() { return m.size; },
  };
}
for (const name of ['localStorage', 'sessionStorage']) {
  try {
    const s = window[name];
    s.setItem('lokbuch.test', '1');
    s.removeItem('lokbuch.test');
  } catch {
    Object.defineProperty(window, name, { value: ersatz(), configurable: true });
  }
}
