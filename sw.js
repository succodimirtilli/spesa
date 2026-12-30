/* Service worker: l'app si apre SEMPRE dalla copia sul telefono (anche senza rete o con rete
   debolissima, come nei supermercati) e intanto, se c'è rete, il browser scarica in silenzio la versione
   nuova, che si vedrà all'apertura successiva.
   Quando modifichi i file dell'app, cambia VERSIONE (es. spesa-v15). */
const VERSIONE = 'spesa-v41';
const FILE = ['./', 'index.html', 'config.js', 'backend.js', 'codici.js', 'manifest.json', 'icon-192.png', 'icon-512.png'];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(VERSIONE).then(c => c.addAll(FILE.map(f => new Request(f, { cache: 'reload' })))   /* sempre dal sito, mai dalla memoria del browser */).then(() => self.skipWaiting()));
});
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(k => Promise.all(k.filter(n => n !== VERSIONE).map(n => caches.delete(n))))
    .then(() => self.clients.claim()));
});

self.addEventListener('fetch', e => {
  const u = new URL(e.request.url);
  // i dati (script Google) non passano mai dalla cache: li gestisce l'app con la sua coda
  if (e.request.method !== 'GET' || u.hostname.endsWith('google.com') || u.hostname.endsWith('googleusercontent.com')) return;
  const nostro = u.origin === location.origin, font = /(^|\.)fonts\.(googleapis|gstatic)\.com$/.test(u.hostname) ||
        (u.hostname === 'www.gstatic.com' && u.pathname.startsWith('/firebasejs/'));   // caratteri e programma Firebase
  if (!nostro && !font) return;
  e.respondWith((async () => {
    const c = await caches.open(VERSIONE);
    const inCache = await c.match(e.request, { ignoreSearch: nostro }) ||   // i caratteri si distinguono proprio dai parametri

                    (e.request.mode === 'navigate' ? await c.match('index.html') : undefined);
    // i file dell'app cambiano solo tutti insieme, con una nuova VERSIONE: mai pagina nuova e programma vecchio mescolati
    if (nostro && inCache && !u.pathname.endsWith('/config.js')) return inCache;
    const rete = fetch(e.request).then(r => {
      if (r.ok || r.type === 'opaque') c.put(e.request, r.clone());   // aggiorno la copia per la prossima volta
      return r;
    }).catch(() => null);
    if (inCache) { e.waitUntil(rete); return inCache; }                  // subito dalla copia, senza aspettare la rete
    const r = await Promise.race([rete, new Promise(ok => setTimeout(() => ok(null), 8000))]);
    return r || new Response('', { status: 504, statusText: 'offline' });
  })());
});
