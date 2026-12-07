/* MicroHealth · service worker
 * Guarda la app en el propio móvil para que abra al instante y funcione sin cobertura.
 * - Archivos de la app (misma web): se sirven desde el móvil y, a la vez, se comprueba en internet
 *   si hay una versión nueva. Si la hay, se guarda y la app avisa «Hay una versión nueva».
 * - Supabase, el Worker de IA y cualquier otra web: NO pasan por aquí (siempre van a internet).
 */
const CACHE = 'mh-app-v2';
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

// Huella del contenido: así solo avisa si el archivo ha cambiado de verdad
// (las cabeceras de GitHub Pages pueden variar entre visitas aunque el archivo sea el mismo).
async function hashOf(buf) {
  const d = await crypto.subtle.digest('SHA-256', buf);
  return Array.from(new Uint8Array(d).slice(0, 12)).map(b => b.toString(16).padStart(2, '0')).join('');
}
async function withHash(res) {
  const buf = await res.arrayBuffer();
  const h = await hashOf(buf);
  const headers = new Headers(res.headers); headers.set('x-mh-hash', h);
  return { h, res: new Response(buf, { status: res.status, statusText: res.statusText, headers }) };
}
async function storedHash(cached) {
  if (!cached) return '';
  return cached.headers.get('x-mh-hash') || hashOf(await cached.arrayBuffer());
}
const keyOf = req => { const u = new URL(req.url); u.search = ''; u.hash = ''; if (u.pathname.endsWith('/')) u.pathname += 'index.html'; return u.href; };
const watched = p => /\.(html|js|css)$/.test(p);

async function notify(path) {
  // un solo aviso aunque cambien varios archivos a la vez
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
    const cachedCopy = cached ? cached.clone() : null;   // copia antes de entregar el original a la página
    const update = fetch(req, { cache: 'no-cache' }).then(async res => {
      if (!(res && res.ok && res.type === 'basic')) return res;
      const before = await storedHash(cachedCopy);
      const fresh = await withHash(res);
      if (fresh.h !== before) await cache.put(key, fresh.res.clone());
      if (cached && before && fresh.h !== before && watched(new URL(key).pathname)) notify(new URL(key).pathname);
      return fresh.res;
    }).catch(() => null);
    if (cached) { ev.waitUntil(update); return cached; }       // instantáneo desde el móvil
    const res = await update;                                   // primera vez: de internet
    if (res) return res;
    if (req.mode === 'navigate') { const idx = await cache.match(keyOf(new Request(new URL('./index.html', self.registration.scope)))); if (idx) return idx; }
    return new Response('Sin conexión', { status: 503, headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
  })());
});
