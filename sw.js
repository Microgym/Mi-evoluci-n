/* MicroHealth · service worker
 * Guarda la app en el propio móvil para que abra al instante y funcione sin cobertura.
 * - Archivos de la app (misma web): se sirven desde el móvil y, a la vez, se comprueba en internet
 *   si hay una versión nueva. Si la hay, se guarda y la app avisa «Hay una versión nueva».
 * - Supabase, el Worker de IA y cualquier otra web: NO pasan por aquí (siempre van a internet).
 */
const CACHE = 'mh-app-v1';
const CORE = ['./', './index.html', './login.html', './styles.css', './mh2-sync.js', './mh-plan.js', './mh-images.js'];

self.addEventListener('install', ev => {
  ev.waitUntil((async () => {
    const c = await caches.open(CACHE);
    // si alguno falla (p. ej. sin conexión), no impedimos la instalación
    await Promise.all(CORE.map(u => c.add(new Request(u, { cache: 'no-cache' })).catch(() => { })));
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', ev => {
  ev.waitUntil((async () => {
    for (const k of await caches.keys()) if (k !== CACHE && k.startsWith('mh-app-')) await caches.delete(k);
    await self.clients.claim();
  })());
});

const sig = r => r ? (r.headers.get('etag') || r.headers.get('last-modified') || r.headers.get('content-length') || '') : '';
const keyOf = req => { const u = new URL(req.url); u.search = ''; u.hash = ''; if (u.pathname.endsWith('/')) u.pathname += 'index.html'; return u.href; };
const watched = p => /\.(html|js|css)$/.test(p);

async function notify(path) {
  const list = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
  list.forEach(c => c.postMessage({ type: 'mh-update', path }));
}

self.addEventListener('fetch', ev => {
  const req = ev.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;            // Supabase, IA, fuentes…: siempre a internet
  if (url.pathname.endsWith('/sw.js')) return;
  if (req.headers.get('range')) return;

  const key = keyOf(req);
  ev.respondWith((async () => {
    const cache = await caches.open(CACHE);
    const cached = await cache.match(key);
    const update = fetch(req, { cache: 'no-cache' }).then(async res => {
      if (res && res.ok && res.type === 'basic') {
        const changed = cached && sig(cached) !== sig(res);
        await cache.put(key, res.clone());
        if (changed && watched(new URL(key).pathname)) notify(new URL(key).pathname);
      }
      return res;
    }).catch(() => null);
    if (cached) { ev.waitUntil(update); return cached; }       // instantáneo desde el móvil
    const res = await update;                                   // primera vez: de internet
    if (res) return res;
    if (req.mode === 'navigate') { const idx = await cache.match(keyOf(new Request(new URL('./index.html', self.registration.scope)))); if (idx) return idx; }
    return new Response('Sin conexión', { status: 503, headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
  })());
});
