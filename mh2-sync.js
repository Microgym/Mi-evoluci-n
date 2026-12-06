/* MicroHealth v2 · Cuentas de usuario y sincronización con Supabase
 * Se carga antes que el resto de la app (index.html) y en login.html.
 * - Cada usuario guarda sus datos en el navegador con un prefijo propio,
 *   salvo el "dueño" de los datos de la versión anterior en este dispositivo,
 *   que sigue usando los nombres originales (así la v1 y la v2 comparten datos).
 * - Los cambios se suben solos a Supabase y se descargan al abrir la app.
 */
(function () {
  'use strict';

  const CFG = Object.assign({
    url: 'https://zcoqvbduswciaxgzhrfz.supabase.co',
    key: 'sb_publishable_xZGX1K1Cs5Sa1oM7l1oXQg__RDDP2zi',
    aiHostRe: /^mi-evolucion-foo[df]-ai\./,
    loginPage: 'login.html',
    appPage: './'
  }, window.MH2_CFG_OVERRIDE || {});

  const LS = window.localStorage;
  const SP = Storage.prototype;
  const RAW = { get: SP.getItem, set: SP.setItem, remove: SP.removeItem, key: SP.key };
  const rget = k => RAW.get.call(LS, k);
  const rset = (k, v) => RAW.set.call(LS, k, v);
  const rdel = k => RAW.remove.call(LS, k);
  const origFetch = window.fetch.bind(window);

  const SESSION_KEY = 'mh2:session';
  const OWNER_KEY = 'mh2:legacyOwner';
  const DEVICE_KEY = 'mh2:device';
  const ACCOUNT_KEY = 'micro-health-account-v1';        // se sincroniza
  const LEGACY_MARKER = 'miguel-evolucion-v4';
  const APP_KEY_RE = /^(miguel-evolucion-|micro-health-|microhealth-|mi-evolucion-)/;
  const NOSYNC_RE = /^(mi-evolucion-sync-|mi-evolucion-ai-|mh\d+_golf_search_|mh40-full-backup)/;
  const SPLIT_MIN_KEYS = 40;
  const TOMBSTONE = { $mh2del: 1 };
  const NULLMARK = { $mh2null: 1 };      // Supabase no admite null en la columna data
  const PUSH_DELAY = 2500;

  let ctx = null;          // {uid, email, ns, owner}
  let meta = null;         // {lastPull, lastSyncAt, s:{id:{v,h,del}}}
  let pushTimer = null, pushing = null, pushAgain = false;
  let editsSinceLoad = false;
  let status = { state: 'idle', msg: '' };
  const listeners = new Set();

  /* ---------------- utilidades ---------------- */
  function hash(str) {                       // cyrb53
    let h1 = 0xdeadbeef, h2 = 0x41c6ce57;
    for (let i = 0, ch; i < str.length; i++) {
      ch = str.charCodeAt(i);
      h1 = Math.imul(h1 ^ ch, 2654435761);
      h2 = Math.imul(h2 ^ ch, 1597334677);
    }
    h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
    h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
    return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36);
  }
  const isPlainObj = v => v && typeof v === 'object' && !Array.isArray(v);
  const isTomb = d => isPlainObj(d) && d.$mh2del === 1 && Object.keys(d).length === 1;
  const isNullMark = d => isPlainObj(d) && d.$mh2null === 1 && Object.keys(d).length === 1;
  const decode = d => (d === null || isNullMark(d)) ? null : d;
  const enc = encodeURIComponent;
  const sid = (store, section) => store + '\n' + section;
  function deviceId() {
    let d = rget(DEVICE_KEY);
    if (!d) { d = 'd' + Math.random().toString(36).slice(2) + Date.now().toString(36); rset(DEVICE_KEY, d); }
    return d;
  }
  function setStatus(state, msg) {
    status = { state, msg: msg || '' };
    listeners.forEach(fn => { try { fn(status); } catch (e) { } });
  }
  function absUrl(page) { return new URL(page, location.href).href; }

  /* ---------------- sesión y autenticación ---------------- */
  function readSession() { try { return JSON.parse(rget(SESSION_KEY) || 'null'); } catch (e) { return null; } }
  function saveSession(s) { rset(SESSION_KEY, JSON.stringify(s)); }
  function sessionFrom(j) {
    return {
      access_token: j.access_token,
      refresh_token: j.refresh_token,
      expires_at: j.expires_at || (Math.floor(Date.now() / 1000) + Number(j.expires_in || 3600)),
      user: { id: j.user && j.user.id, email: j.user && j.user.email }
    };
  }
  function authMessage(j, st) {
    const c = String(j.error_code || j.code || '');
    const m = String(j.msg || j.error_description || j.message || j.error || '');
    if (c === 'invalid_credentials' || /invalid login/i.test(m)) return 'Correo o contraseña incorrectos.';
    if (c === 'email_not_confirmed') return 'Tu correo aún no está confirmado. Revisa tu bandeja de entrada.';
    if (c === 'weak_password' || /password should be/i.test(m)) return 'La contraseña es demasiado débil. Usa al menos 8 caracteres.';
    if (c === 'same_password') return 'La nueva contraseña tiene que ser distinta de la anterior.';
    if (c === 'user_not_found') return 'No existe ninguna cuenta con ese correo.';
    if (st === 429 || /rate_limit/.test(c)) return 'Demasiados intentos. Espera unos minutos y vuelve a probar.';
    return m || ('Error ' + st);
  }
  async function authCall(method, path, body, token) {
    let r;
    try {
      r = await origFetch(CFG.url + '/auth/v1/' + path, {
        method,
        headers: Object.assign({ apikey: CFG.key, 'Content-Type': 'application/json' }, token ? { Authorization: 'Bearer ' + token } : {}),
        body: body === undefined ? undefined : JSON.stringify(body)
      });
    } catch (e) {
      const err = new Error('No hay conexión. Comprueba internet y vuelve a intentarlo.'); err.offline = true; throw err;
    }
    const j = await r.json().catch(() => ({}));
    if (!r.ok) { const err = new Error(authMessage(j, r.status)); err.status = r.status; throw err; }
    return j;
  }
  async function login(email, password) {
    const j = await authCall('POST', 'token?grant_type=password', { email: String(email).trim(), password });
    const s = sessionFrom(j); saveSession(s); return s;
  }
  let refreshing = null;
  function refresh() {
    if (refreshing) return refreshing;
    refreshing = (async () => {
      const s = readSession();
      if (!s) throw new Error('Sin sesión');
      try {
        const j = await authCall('POST', 'token?grant_type=refresh_token', { refresh_token: s.refresh_token });
        const n = sessionFrom(j); if (!n.user.id) n.user = s.user; saveSession(n); return n;
      } catch (e) {
        if (e.status === 400 || e.status === 401 || e.status === 403) sessionLost();
        throw e;
      }
    })().finally(() => { refreshing = null; });
    return refreshing;
  }
  async function getToken() {
    let s = readSession();
    if (!s) throw new Error('Sin sesión');
    if (!s.expires_at || s.expires_at - Date.now() / 1000 < 90) s = await refresh();
    return s.access_token;
  }
  function sessionLost() {
    rdel(SESSION_KEY);
    if (!/login\.html/.test(location.pathname)) location.replace(absUrl(CFG.loginPage) + '?expired=1');
  }
  async function sendRecovery(email) {
    await authCall('POST', 'recover?redirect_to=' + enc(absUrl(CFG.loginPage)), { email: String(email).trim() });
  }
  async function setPassword(password) {
    const t = await getToken();
    await authCall('PUT', 'user', { password }, t);
  }
  async function sessionFromLink(hashStr) {
    const p = new URLSearchParams(String(hashStr || '').replace(/^#/, ''));
    if (p.get('error') || p.get('error_code')) {
      const code = p.get('error_code') || p.get('error');
      const err = new Error(code === 'otp_expired'
        ? 'El enlace ha caducado o ya se usó. Pide uno nuevo con «¿Has olvidado tu contraseña?».'
        : (p.get('error_description') || 'El enlace no es válido.').replace(/\+/g, ' '));
      throw err;
    }
    const at = p.get('access_token');
    if (!at) return null;
    const user = await authCall('GET', 'user', undefined, at);
    const s = {
      access_token: at,
      refresh_token: p.get('refresh_token'),
      expires_at: Number(p.get('expires_at')) || (Math.floor(Date.now() / 1000) + Number(p.get('expires_in') || 3600)),
      user: { id: user.id, email: user.email }
    };
    saveSession(s);
    return { session: s, type: p.get('type') || '' };
  }

  /* ---------------- contexto de usuario y espacio de nombres ---------------- */
  function computeCtx(s) {
    const uid = s.user.id;
    const owner = rget(OWNER_KEY) === uid;
    return { uid, email: s.user.email || '', ns: owner ? '' : 'u:' + uid + ':', owner };
  }
  const isInternal = k => k.startsWith('mh2:') || k.startsWith('u:');
  const isSyncable = k => APP_KEY_RE.test(k) && !NOSYNC_RE.test(k);
  function localStores() {
    const out = [];
    for (let i = 0; i < LS.length; i++) {
      const full = RAW.key.call(LS, i);
      if (full == null) continue;
      let k;
      if (ctx.ns) { if (!full.startsWith(ctx.ns)) continue; k = full.slice(ctx.ns.length); }
      else { if (isInternal(full)) continue; k = full; }
      if (isSyncable(k)) out.push(k);
    }
    return out;
  }
  function metaKey() { return 'mh2:meta:' + ctx.uid; }
  function loadMeta() {
    try { meta = JSON.parse(rget(metaKey()) || 'null'); } catch (e) { meta = null; }
    if (!meta || !meta.s) meta = null;
    return meta;
  }
  function newMeta() { meta = { lastPull: null, lastSyncAt: null, s: {} }; return meta; }
  function saveMeta() { safeSet(metaKey(), JSON.stringify(meta)); }

  function installStoragePatch() {
    SP.getItem = function (k) {
      if (this !== LS) return RAW.get.call(this, k);
      k = String(k); return RAW.get.call(this, isInternal(k) ? k : ctx.ns + k);
    };
    SP.setItem = function (k, v) {
      if (this !== LS) return RAW.set.call(this, k, v);
      k = String(k);
      if (isInternal(k)) return RAW.set.call(this, k, v);
      const full = ctx.ns + k, before = RAW.get.call(this, full);
      RAW.set.call(this, full, v);
      if (isSyncable(k) && before !== String(v)) markDirty();
    };
    SP.removeItem = function (k) {
      if (this !== LS) return RAW.remove.call(this, k);
      k = String(k);
      if (isInternal(k)) return RAW.remove.call(this, k);
      const full = ctx.ns + k, had = RAW.get.call(this, full) !== null;
      RAW.remove.call(this, full);
      if (isSyncable(k) && had) markDirty();
    };
  }
  function installIdbPatch() {
    if (!ctx.ns || !window.IDBFactory) return;
    const F = IDBFactory.prototype, open = F.open, del = F.deleteDatabase;
    const p = 'u_' + ctx.uid + '_';
    F.open = function (name, ...a) { return open.call(this, p + name, ...a); };
    F.deleteDatabase = function (name) { return del.call(this, p + name); };
  }
  function installFetchPatch() {
    window.fetch = async function (input, init) {
      const url = typeof input === 'string' ? input : (input && input.url) || '';
      let host = '';
      try { host = new URL(url, location.href).hostname; } catch (e) { }
      if (!CFG.aiHostRe.test(host)) return origFetch(input, init);
      const opts = Object.assign({}, init || {});
      const headers = new Headers(opts.headers || (input instanceof Request ? input.headers : undefined));
      try { headers.set('Authorization', 'Bearer ' + await getToken()); } catch (e) { }
      opts.headers = headers;
      let r = await origFetch(input, opts);
      if (r.status === 401 && typeof input === 'string') {
        try { await refresh(); headers.set('Authorization', 'Bearer ' + await getToken()); r = await origFetch(input, opts); } catch (e) { }
      }
      return r;
    };
  }

  /* ---------------- secciones de datos ---------------- */
  // Cada clave del navegador ("store") se divide en filas:
  //   ''                -> valor completo (texto que no es un objeto JSON)
  //   '.campo'          -> un campo del objeto
  //   '.campo/subclave' -> una entrada de un campo muy grande (p. ej. cada comida)
  function sectionsOf(rawVal) {
    const m = new Map();
    if (rawVal == null) return m;
    let obj = null;
    try { const p = JSON.parse(rawVal); if (isPlainObj(p)) obj = p; } catch (e) { }
    if (!obj) { m.set('', { data: rawVal, json: rawVal }); return m; }
    for (const [f, val] of Object.entries(obj)) {
      if (isPlainObj(val) && Object.keys(val).length >= SPLIT_MIN_KEYS) {
        for (const [sk, sv] of Object.entries(val)) {
          const j = JSON.stringify(sv); if (j === undefined) continue;
          m.set('.' + enc(f) + '/' + enc(sk), { data: j === 'null' ? NULLMARK : sv, json: j });
        }
      } else {
        const j = JSON.stringify(val); if (j === undefined) continue;
        m.set('.' + enc(f), { data: j === 'null' ? NULLMARK : val, json: j });
      }
    }
    return m;
  }
  function parseSection(section) {
    if (section === '') return { raw: true };
    const body = section.slice(1), i = body.indexOf('/');
    return i < 0 ? { f: decodeURIComponent(body) } : { f: decodeURIComponent(body.slice(0, i)), sk: decodeURIComponent(body.slice(i + 1)) };
  }

  /* ---------------- REST ---------------- */
  async function rest(method, path, body, prefer) {
    const doCall = async () => {
      const token = await getToken();
      const json = body === undefined ? undefined : JSON.stringify(body);
      return origFetch(CFG.url + '/rest/v1/' + path, {
        method,
        keepalive: !!(json && json.length < 60000 && document.visibilityState === 'hidden'),
        headers: Object.assign({ apikey: CFG.key, Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' }, prefer ? { Prefer: prefer } : {}),
        body: json
      });
    };
    let r = await doCall();
    if (r.status === 401) { await refresh(); r = await doCall(); }
    const t = await r.text();
    if (!r.ok) { const e = new Error('Supabase ' + r.status + ': ' + t.slice(0, 200)); e.status = r.status; throw e; }
    return t ? JSON.parse(t) : null;
  }
  async function fetchRows(since, excludeSelf) {
    const rows = [];
    const pageSize = 500;
    for (let offset = 0; ; offset += pageSize) {
      let q = 'user_data?select=store,section,data,version,updated_at&store=neq.' + FILES_STORE + '&order=updated_at.asc,store.asc,section.asc&limit=' + pageSize + '&offset=' + offset;
      if (since) q += '&updated_at=gt.' + enc(since);
      if (excludeSelf) q += '&or=' + enc('(device_id.is.null,device_id.neq.' + deviceId() + ')');
      const page = await rest('GET', q);
      rows.push(...page);
      if (page.length < pageSize) break;
    }
    return rows;
  }

  /* ---------------- espacio en el navegador ---------------- */
  // Safari permite unos 5 MB por web. Si no cabe, se borran primero cosas prescindibles:
  // la copia de la sincronización antigua, cachés de búsquedas de golf y copias de conflictos.
  const isQuota = e => e && (e.name === 'QuotaExceededError' || e.code === 22 || e.code === 1014 || /quota/i.test(String(e.message)));
  function freeSpace() {
    const del = [];
    for (let i = 0; i < LS.length; i++) {
      const k = RAW.key.call(LS, i); if (!k) continue;
      if (isLeftover(k)) del.push(k);
    }
    del.forEach(rdel);
    return del.length;
  }
  function quotaError() {
    const e = new Error('No queda espacio en el almacenamiento de este navegador para guardar tus datos (Safari permite unos 5 MB por web). Escríbeme y lo revisamos: no se ha borrado nada de tu cuenta.');
    e.quota = true; return e;
  }
  function safeSet(k, v) {
    try { rset(k, v); }
    catch (e) {
      if (!isQuota(e)) throw e;
      if (!freeSpace()) throw quotaError();
      try { rset(k, v); } catch (e2) { if (isQuota(e2)) throw quotaError(); throw e2; }
    }
  }

  /* ---------------- aplicar datos remotos ---------------- */
  function backupConflict(store, section, data) {
    try {
      const k = 'mh2:conflicts:' + ctx.uid;
      const list = JSON.parse(rget(k) || '[]');
      list.push({ at: new Date().toISOString(), store, section, data });
      while (list.length > 10) list.shift();
      rset(k, JSON.stringify(list));
    } catch (e) { }
  }
  function applyRows(rows, opts) {
    const force = !!(opts && opts.force);
    const byStore = new Map();
    for (const r of rows) {
      if (!isSyncable(r.store)) continue;
      if (!byStore.has(r.store)) byStore.set(r.store, []);
      byStore.get(r.store).push(r);
    }
    let applied = 0;
    for (const [store, list] of byStore) {
      const full = ctx.ns + store;
      let cur = rget(full);
      const localSecs = force ? new Map() : sectionsOf(cur);
      let obj = null, objChanged = false, rawOut, rawChanged = false;
      for (const r of list) {
        const id = sid(store, r.section);
        const m = meta.s[id];
        if (m && m.v === r.version) continue;                      // ya lo tenemos
        const loc = localSecs.get(r.section);
        const locallyDirty = !force && loc && (!m || m.del || m.h !== hash(loc.json));
        if (locallyDirty && !isTomb(r.data)) {
          // Cambiado aquí y en otro dispositivo: se mantiene lo de aquí y se guarda copia de lo otro.
          backupConflict(store, r.section, r.data);
          meta.s[id] = { v: r.version, h: m && !m.del ? m.h : null };
          continue;
        }
        const ps = parseSection(r.section);
        if (ps.raw) {
          if (isTomb(r.data)) { rawOut = null; meta.s[id] = { v: r.version, del: true }; }
          else { rawOut = typeof r.data === 'string' ? r.data : JSON.stringify(r.data); meta.s[id] = { v: r.version, h: hash(rawOut) }; }
          rawChanged = true; applied++;
          continue;
        }
        if (!obj) {
          obj = {};
          if (!force) { try { const p = JSON.parse(cur); if (isPlainObj(p)) obj = p; } catch (e) { } }
        }
        if (isTomb(r.data)) {
          if (ps.sk === undefined) delete obj[ps.f];
          else if (isPlainObj(obj[ps.f])) delete obj[ps.f][ps.sk];
          meta.s[id] = { v: r.version, del: true };
        } else {
          const val = decode(r.data);
          if (ps.sk === undefined) obj[ps.f] = val;
          else { if (!isPlainObj(obj[ps.f])) obj[ps.f] = {}; obj[ps.f][ps.sk] = val; }
          meta.s[id] = { v: r.version, h: hash(JSON.stringify(val)) };
        }
        objChanged = true; applied++;
      }
      if (rawChanged) { if (rawOut === null) rdel(full); else safeSet(full, rawOut); }
      else if (objChanged) safeSet(full, JSON.stringify(obj));
    }
    return applied;
  }

  /* ---------------- descargar ---------------- */
  async function pull() {
    const rows = await fetchRows(meta.lastPull, true);
    let applied = 0;
    if (rows.length) {
      applied = applyRows(rows);
      meta.lastPull = rows[rows.length - 1].updated_at;
    }
    meta.lastSyncAt = new Date().toISOString();
    saveMeta();
    return applied;
  }

  /* ---------------- subir ---------------- */
  function collectOps() {
    const ops = [];
    const stores = new Set(localStores());
    for (const id of Object.keys(meta.s)) stores.add(id.slice(0, id.indexOf('\n')));
    for (const store of stores) {
      if (!isSyncable(store)) continue;
      const secs = sectionsOf(rget(ctx.ns + store));
      for (const [section, s] of secs) {
        const id = sid(store, section), m = meta.s[id], h = hash(s.json);
        if (!m || m.del || m.h !== h) ops.push({ store, section, data: s.data, h, m });
      }
      const prefix = store + '\n';
      for (const id of Object.keys(meta.s)) {
        if (!id.startsWith(prefix)) continue;
        const section = id.slice(prefix.length), m = meta.s[id];
        if (!m.del && !secs.has(section)) ops.push({ store, section, del: true, m });
      }
    }
    return ops;
  }
  async function upsertBatch(items) {
    const body = items.map(o => ({ store: o.store, section: o.section, data: o.del ? TOMBSTONE : o.data, device_id: deviceId() }));
    const res = await rest('POST', 'user_data?on_conflict=user_id,store,section&select=store,section,version', body, 'resolution=merge-duplicates,return=representation');
    for (const r of res || []) {
      const o = items.find(x => x.store === r.store && x.section === r.section);
      meta.s[sid(r.store, r.section)] = o && o.del ? { v: r.version, del: true } : { v: r.version, h: o ? o.h : null };
    }
  }
  async function patchOne(o) {
    const base = 'user_data?store=eq.' + enc(o.store) + '&section=eq.' + enc(o.section);
    const body = { data: o.del ? TOMBSTONE : o.data, device_id: deviceId() };
    let res = await rest('PATCH', base + '&version=eq.' + o.m.v + '&select=version', body, 'return=representation');
    if (!res || !res.length) {
      // Alguien lo cambió antes: se guarda copia de lo que había y se sube lo de este dispositivo.
      const cur = await rest('GET', base + '&select=data,version');
      if (!cur || !cur.length) { await upsertBatch([o]); return; }
      if (!isTomb(cur[0].data)) backupConflict(o.store, o.section, cur[0].data);
      res = await rest('PATCH', base + '&select=version', body, 'return=representation');
    }
    if (res && res.length) meta.s[sid(o.store, o.section)] = o.del ? { v: res[0].version, del: true } : { v: res[0].version, h: o.h };
  }
  async function pushNow() {
    if (pushing) { pushAgain = true; return pushing; }
    pushing = (async () => {
      await 0;   // garantiza que "pushing" ya está asignado antes de terminar
      try {
        do {
          pushAgain = false;
          const ops = collectOps();
          if (!ops.length) break;
          setStatus('syncing', 'Guardando en la nube…');
          const inserts = ops.filter(o => !o.m), updates = ops.filter(o => o.m);
          let batch = [], size = 0;
          for (const o of inserts) {
            const n = o.del ? 20 : (typeof o.data === 'string' ? o.data.length : JSON.stringify(o.data).length);
            if (batch.length && (size + n > 1500000 || batch.length >= 200)) { await upsertBatch(batch); saveMeta(); batch = []; size = 0; }
            batch.push(o); size += n;
          }
          if (batch.length) { await upsertBatch(batch); saveMeta(); }
          // Cambios sobre filas existentes: se comprueban las versiones de golpe y
          // solo los que chocan con otro dispositivo se tratan uno a uno.
          const byStore = new Map();
          for (const o of updates) { if (!byStore.has(o.store)) byStore.set(o.store, []); byStore.get(o.store).push(o); }
          for (const [store, list] of byStore) {
            const cur = await rest('GET', 'user_data?select=section,version&store=eq.' + enc(store));
            const ver = new Map((cur || []).map(r => [r.section, r.version]));
            const clean = [], clash = [];
            for (const o of list) (ver.get(o.section) === o.m.v ? clean : clash).push(o);
            batch = []; size = 0;
            for (const o of clean) {
              const n = o.del ? 20 : (typeof o.data === 'string' ? o.data.length : JSON.stringify(o.data).length);
              if (batch.length && (size + n > 1500000 || batch.length >= 200)) { await upsertBatch(batch); saveMeta(); batch = []; size = 0; }
              batch.push(o); size += n;
            }
            if (batch.length) { await upsertBatch(batch); saveMeta(); }
            for (const o of clash) { await patchOne(o); saveMeta(); }
          }
        } while (pushAgain);
        meta.lastSyncAt = new Date().toISOString(); saveMeta();
        setStatus('ok', 'Sincronizado');
      } catch (e) {
        console.warn('MH2 sync', e);
        setStatus(navigator.onLine === false || !e.status ? 'offline' : 'error',
          navigator.onLine === false || !e.status ? 'Sin conexión: se guardará al recuperarla' : 'Error al sincronizar');
        throw e;
      } finally { pushing = null; }
    })();
    return pushing;
  }
  function markDirty() {
    editsSinceLoad = true;
    if (status.state !== 'syncing') setStatus('pending', 'Cambios pendientes de guardar');
    if (pushTimer) return;              // ya hay una subida programada
    pushTimer = setTimeout(() => { pushTimer = null; pushNow().catch(() => { }); }, PUSH_DELAY);
  }
  function cancelTimer() { clearTimeout(pushTimer); pushTimer = null; }

  /* ---------------- primer acceso en un dispositivo (login.html) ---------------- */
  function hasLegacyData() { return rget(LEGACY_MARKER) !== null && !rget(OWNER_KEY); }
  function claimLegacy(uid) {
    rset(OWNER_KEY, uid);
    rset(ACCOUNT_KEY, JSON.stringify({ legacyDefaults: true, claimedAt: new Date().toISOString() }));
  }
  function localSnapshot() {
    const out = {};
    for (const k of localStores()) out[k] = rget(ctx.ns + k);
    return out;
  }
  function downloadSnapshot() {
    const snap = localSnapshot();
    const blob = new Blob([JSON.stringify({ app: 'MicroHealth', savedAt: new Date().toISOString(), localStorage: snap }, null, 1)], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = 'microhealth-copia-dispositivo-' + new Date().toISOString().slice(0, 10) + '.json';
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  }
  // Devuelve {state:'ready'} o {state:'choose', cloudRows, localCount}
  async function prepareDevice() {
    const s = readSession(); ctx = computeCtx(s);
    if (loadMeta()) { await pull(); await pushNow().catch(() => { }); return { state: 'ready' }; }
    newMeta();
    const rows = await fetchRows(null, false);
    const live = rows.filter(r => !isTomb(r.data) && isSyncable(r.store));
    const localCount = localStores().length;
    if (!live.length) {
      for (const r of rows) meta.s[sid(r.store, r.section)] = { v: r.version, del: true };
      if (rows.length) meta.lastPull = rows[rows.length - 1].updated_at;
      saveMeta();
      if (localCount) await pushNow();
      return { state: 'ready' };
    }
    if (!localCount) { finishWithCloud(rows); return { state: 'ready' }; }
    return { state: 'choose', rows, localCount };
  }
  function finishWithCloud(rows) {
    for (const k of localStores()) rdel(ctx.ns + k);
    newMeta();
    applyRows(rows, { force: true });
    for (const r of rows) if (!meta.s[sid(r.store, r.section)]) meta.s[sid(r.store, r.section)] = { v: r.version, del: true };
    if (rows.length) meta.lastPull = rows[rows.length - 1].updated_at;
    meta.lastSyncAt = new Date().toISOString();
    saveMeta();
  }
  async function finishWithLocal(rows) {
    newMeta();
    for (const r of rows) meta.s[sid(r.store, r.section)] = isTomb(r.data) ? { v: r.version, del: true } : { v: r.version, h: null };
    if (rows.length) meta.lastPull = rows[rows.length - 1].updated_at;
    saveMeta();
    await pushNow();
  }

  /* =====================================================================
   * FOTOS Y DOCUMENTOS (IndexedDB) -> Supabase Storage
   * Cada registro se describe en una fila de user_data (store 'mh2-files')
   * y sus archivos se suben al almacenamiento privado del usuario.
   * ===================================================================== */
  const FILES_STORE = 'mh2-files';
  const BUCKET = 'user-files';
  const SCHEMAS = {
    'mi-evolucion-progress-photos': { photos: { keyPath: 'id', autoIncrement: true, indexes: [['fecha', 'fecha']] } },
    'micro-health-bp-photos-v1': { photos: { keyPath: 'id' } },
    'micro-health-medication-files-v1': { files: { keyPath: 'id' } },
    'micro-health-citas-archivos-v1': { files: {} }
  };
  const OS = window.IDBObjectStore ? IDBObjectStore.prototype : null;
  const IDB_ORIG = OS ? { add: OS.add, put: OS.put, del: OS.delete, clear: OS.clear } : null;
  let fmeta = null, fqueue = [], filesTimer = null, filesRunning = null, filesAgain = false;
  let filesState = { pending: 0, state: 'idle', msg: '' };

  const idbPrefix = () => (ctx && ctx.ns ? 'u_' + ctx.uid + '_' : '');
  function baseDbName(name) { const p = idbPrefix(); return p && name.startsWith(p) ? name.slice(p.length) : (p ? null : name); }
  function canon(v) {                       // JSON con claves ordenadas (Postgres reordena las claves)
    if (Array.isArray(v)) return '[' + v.map(canon).join(',') + ']';
    if (v && typeof v === 'object') return '{' + Object.keys(v).sort().map(k => JSON.stringify(k) + ':' + canon(v[k])).join(',') + '}';
    return JSON.stringify(v === undefined ? null : v);
  }
  const fSection = (db, store, key) => db + '|' + store + '|' + JSON.stringify(key);
  function fParse(section) { const a = section.indexOf('|'), b = section.indexOf('|', a + 1); return { db: section.slice(0, a), store: section.slice(a + 1, b), key: JSON.parse(section.slice(b + 1)) }; }
  const fMetaKey = () => 'mh2:fmeta:' + ctx.uid;
  const fQueueKey = () => 'mh2:fqueue:' + ctx.uid;
  function loadFMeta() { try { fmeta = JSON.parse(rget(fMetaKey()) || 'null'); } catch (e) { fmeta = null; } try { fqueue = JSON.parse(rget(fQueueKey()) || '[]'); } catch (e) { fqueue = []; } }
  const saveFMeta = () => safeSet(fMetaKey(), JSON.stringify(fmeta));
  const saveFQueue = () => { safeSet(fQueueKey(), JSON.stringify(fqueue)); filesState.pending = fqueue.length; };
  function uniqueId() { return Date.now() * 1000 + Math.floor(Math.random() * 1000); }

  function installIdbTracking() {
    if (!OS) return;
    const track = (store) => { try { const db = baseDbName(store.transaction.db.name); return db && SCHEMAS[db] && SCHEMAS[db][store.name] ? db : null; } catch (e) { return null; } };
    const wrapWrite = method => function (value, key) {
      const db = track(this);
      if (db) {
        const sch = SCHEMAS[db][this.name];
        if (sch.autoIncrement && value && typeof value === 'object' && value[sch.keyPath] == null) value[sch.keyPath] = uniqueId();
      }
      const req = IDB_ORIG[method].apply(this, arguments);
      if (db) { const st = this.name; req.addEventListener('success', () => queueFile({ db, store: st, key: req.result })); }
      return req;
    };
    OS.add = wrapWrite('add');
    OS.put = wrapWrite('put');
    OS.delete = function (key) {
      const db = track(this), req = IDB_ORIG.del.apply(this, arguments);
      if (db) { const st = this.name; req.addEventListener('success', () => queueFile(key instanceof IDBKeyRange ? { db, store: st, full: true } : { db, store: st, key })); }
      return req;
    };
    OS.clear = function () {
      const db = track(this), req = IDB_ORIG.clear.apply(this, arguments);
      if (db) { const st = this.name; req.addEventListener('success', () => queueFile({ db, store: st, full: true })); }
      return req;
    };
  }
  function queueFile(item) {
    if (!fmeta) loadFMeta();
    const id = item.full ? item.db + '|' + item.store + '|*' : fSection(item.db, item.store, item.key);
    if (!fqueue.some(q => q.id === id)) fqueue.push(Object.assign({ id }, item));
    try { saveFQueue(); } catch (e) { }
    clearTimeout(filesTimer);
    filesTimer = setTimeout(() => { filesTimer = null; syncFiles().catch(() => { }); }, 3000);
  }

  /* ---- IndexedDB a bajo nivel (sin pasar por el seguimiento) ---- */
  function idbOpen(name) {
    return new Promise((resolve, reject) => {
      const req = indexedDB.open(name, 1);
      req.onupgradeneeded = () => {
        const d = req.result;
        for (const [st, sch] of Object.entries(SCHEMAS[name] || {})) {
          if (d.objectStoreNames.contains(st)) continue;
          const opts = {}; if (sch.keyPath) opts.keyPath = sch.keyPath; if (sch.autoIncrement) opts.autoIncrement = true;
          const os = d.createObjectStore(st, opts);
          (sch.indexes || []).forEach(([n, p]) => os.createIndex(n, p));
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
      req.onblocked = () => reject(new Error('IndexedDB bloqueada'));
    });
  }
  function idbTx(name, store, mode, fn) {
    return idbOpen(name).then(d => new Promise((resolve, reject) => {
      let out;
      try {
        const t = d.transaction(store, mode), os = t.objectStore(store);
        out = fn(os);
        t.oncomplete = () => { d.close(); resolve(out && 'result' in out && out.readyState ? out.result : out); };
        t.onerror = () => { d.close(); reject(t.error); };
        t.onabort = () => { d.close(); reject(t.error || new Error('abort')); };
      } catch (e) { d.close(); reject(e); }
    }));
  }
  const idbGet = (db, st, key) => idbTx(db, st, 'readonly', os => os.get(key));
  const idbAllKeys = (db, st) => idbTx(db, st, 'readonly', os => os.getAllKeys());
  function idbPutRaw(db, st, value, key) {
    const sch = SCHEMAS[db][st];
    return idbTx(db, st, 'readwrite', os => sch.keyPath ? IDB_ORIG.put.call(os, value) : IDB_ORIG.put.call(os, value, key));
  }
  const idbDelRaw = (db, st, key) => idbTx(db, st, 'readwrite', os => IDB_ORIG.del.call(os, key));

  /* ---- empaquetar / desempaquetar registros ---- */
  async function packRecord(rec) {
    const blobs = [];
    async function walk(v) {
      if (v instanceof Blob) { blobs.push(v); return { $mh2blob: blobs.length - 1, type: v.type || '', name: v.name || null, size: v.size, lm: v.lastModified || null }; }
      if (typeof v === 'string' && v.length > 20000 && /^data:[^;,]+;base64,/.test(v)) {
        const b = await (await origFetch(v)).blob(); blobs.push(b);
        return { $mh2dataurl: blobs.length - 1, h: hash(v), size: v.length };
      }
      if (v instanceof Date) return { $mh2date: v.toISOString() };
      if (Array.isArray(v)) { const o = []; for (const x of v) o.push(await walk(x)); return o; }
      if (v && typeof v === 'object') { const o = {}; for (const k of Object.keys(v)) o[k] = await walk(v[k]); return o; }
      return v === undefined ? null : v;
    }
    const data = await walk(rec);
    return { data, blobs, fp: hash(canon(data)) };
  }
  async function unpackRecord(data, files) {
    async function walk(v) {
      if (Array.isArray(v)) { const o = []; for (const x of v) o.push(await walk(x)); return o; }
      if (v && typeof v === 'object') {
        if ('$mh2blob' in v) { const b = files[v.$mh2blob]; return v.name ? new File([b], v.name, { type: b.type || v.type, lastModified: v.lm || Date.now() }) : b; }
        if ('$mh2dataurl' in v) { const b = files[v.$mh2dataurl]; return await new Promise((ok, ko) => { const r = new FileReader(); r.onload = () => ok(r.result); r.onerror = () => ko(r.error); r.readAsDataURL(b); }); }
        if ('$mh2date' in v) return new Date(v.$mh2date);
        const o = {}; for (const k of Object.keys(v)) o[k] = await walk(v[k]); return o;
      }
      return v;
    }
    return walk(data);
  }
  async function shrinkImage(blob) {
    if (!/^image\//.test(blob.type || '') || blob.size < 450000 || /gif|svg/.test(blob.type)) return blob;
    try {
      const url = URL.createObjectURL(blob);
      const img = await new Promise((ok, ko) => { const i = new Image(); i.onload = () => ok(i); i.onerror = ko; i.src = url; });
      const scale = Math.min(1, 1600 / Math.max(img.naturalWidth, img.naturalHeight));
      const c = document.createElement('canvas');
      c.width = Math.round(img.naturalWidth * scale); c.height = Math.round(img.naturalHeight * scale);
      c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
      URL.revokeObjectURL(url);
      const out = await new Promise(ok => c.toBlob(ok, 'image/jpeg', 0.82));
      return out && out.size < blob.size ? out : blob;
    } catch (e) { return blob; }
  }

  /* ---- almacenamiento (Supabase Storage) ---- */
  async function storageCall(method, path, body, headers) {
    const go = async () => origFetch(CFG.url + '/storage/v1/' + path, {
      method, body,
      headers: Object.assign({ apikey: CFG.key, Authorization: 'Bearer ' + await getToken() }, headers || {})
    });
    let r = await go();
    if (!r.ok && (r.status === 401 || /jwt|exp/i.test(await r.clone().text()))) { await refresh(); r = await go(); }
    if (!r.ok) { const e = new Error('Storage ' + r.status + ': ' + (await r.text()).slice(0, 160)); e.status = r.status; throw e; }
    return r;
  }
  const objPath = (section, i, fp) => ctx.uid + '/f/' + hash(section) + '-' + fp + '-' + i;
  async function uploadBlob(path, blob) {
    await storageCall('POST', 'object/' + BUCKET + '/' + path, blob, { 'x-upsert': 'true', 'Content-Type': blob.type || 'application/octet-stream' });
  }
  async function downloadBlob(path) { return (await storageCall('GET', 'object/authenticated/' + BUCKET + '/' + path)).blob(); }
  async function removeBlobs(paths) {
    if (!paths || !paths.length) return;
    try { await storageCall('DELETE', 'object/' + BUCKET, JSON.stringify({ prefixes: paths }), { 'Content-Type': 'application/json' }); } catch (e) { }
  }
  async function putManifest(section, data) {
    const res = await rest('POST', 'user_data?on_conflict=user_id,store,section&select=version', [{ store: FILES_STORE, section, data, device_id: deviceId() }], 'resolution=merge-duplicates,return=representation');
    return res && res[0] ? res[0].version : null;
  }

  /* ---- subir un registro ---- */
  async function uploadRecord(db, st, key) {
    const section = fSection(db, st, key);
    const rec = await idbGet(db, st, key);
    const m = fmeta.s[section];
    if (rec === undefined) {
      if (m && !m.del) {
        const v = await putManifest(section, TOMBSTONE);
        await removeBlobs(m.paths);
        fmeta.s[section] = { v, del: true };
      }
      return;
    }
    const p = await packRecord(rec);
    if (m && !m.del && m.lfp === p.fp) return;                 // sin cambios
    const paths = [];
    for (let i = 0; i < p.blobs.length; i++) {
      const b = await shrinkImage(p.blobs[i]);
      const path = objPath(section, i, p.fp);
      await uploadBlob(path, b);
      paths.push(path);
    }
    const v = await putManifest(section, { rec: p.data, paths });
    if (m && m.paths) await removeBlobs(m.paths.filter(x => !paths.includes(x)));
    fmeta.s[section] = { v, lfp: p.fp, paths };
  }
  async function fullScan(db, st) {
    let keys = [];
    try { keys = await idbAllKeys(db, st); } catch (e) { keys = []; }
    const prefix = db + '|' + st + '|';
    const local = new Set(keys.map(k => fSection(db, st, k)));
    for (const k of keys) await uploadRecord(db, st, k);
    for (const section of Object.keys(fmeta.s)) {
      if (section.startsWith(prefix) && !fmeta.s[section].del && !local.has(section)) await uploadRecord(db, st, fParse(section).key);
    }
  }

  /* ---- descargar cambios de otros dispositivos ---- */
  async function applyFileRow(r, dirty) {
    const { db, store: st, key } = fParse(r.section);
    if (!SCHEMAS[db] || !SCHEMAS[db][st]) return false;
    const m = fmeta.s[r.section];
    if (m && m.v === r.version) return false;
    if (dirty.has(r.section)) return false;                     // cambiado aquí: gana lo de aquí
    if (isTomb(r.data)) {
      await idbDelRaw(db, st, key);
      fmeta.s[r.section] = { v: r.version, del: true };
      return true;
    }
    const files = [];
    for (const path of r.data.paths || []) files.push(await downloadBlob(path));
    const rec = await unpackRecord(r.data.rec, files);
    await idbPutRaw(db, st, rec, key);
    const p = await packRecord(rec);
    fmeta.s[r.section] = { v: r.version, lfp: p.fp, paths: r.data.paths || [] };
    return true;
  }
  async function fetchFileRows(since, excludeSelf) {
    const rows = [];
    for (let offset = 0; ; offset += 200) {
      let q = 'user_data?select=section,data,version,updated_at&store=eq.' + FILES_STORE + '&order=updated_at.asc,section.asc&limit=200&offset=' + offset;
      if (since) q += '&updated_at=gt.' + enc(since);
      if (excludeSelf) q += '&or=' + enc('(device_id.is.null,device_id.neq.' + deviceId() + ')');
      const page = await rest('GET', q);
      rows.push(...page);
      if (page.length < 200) break;
    }
    return rows;
  }

  /* ---- primera vez en este dispositivo ---- */
  async function initialFiles() {
    fmeta = { lastPull: null, s: {} };
    const rows = await fetchFileRows(null, false);
    const remote = new Map(rows.map(r => [r.section, r]));
    for (const [db, stores] of Object.entries(SCHEMAS)) {
      for (const [st, sch] of Object.entries(stores)) {
        let keys = [];
        try { keys = await idbAllKeys(db, st); } catch (e) { keys = []; }
        for (const k of keys) {
          const section = fSection(db, st, k), r = remote.get(section);
          if (!r || isTomb(r.data)) { queueFile({ db, store: st, key: k }); continue; }
          const rec = await idbGet(db, st, k), p = await packRecord(rec);
          if (hash(canon(r.data.rec)) === p.fp) { fmeta.s[section] = { v: r.version, lfp: p.fp, paths: r.data.paths || [] }; continue; }
          if (sch.autoIncrement) {
            // Mismo número en otro dispositivo pero distinto contenido: se renumera la de aquí.
            const nid = uniqueId(); rec[sch.keyPath] = nid;
            await idbPutRaw(db, st, rec); await idbDelRaw(db, st, k);
            queueFile({ db, store: st, key: nid });
          }
          // en otro caso, la versión de la nube sustituye a la de aquí (se aplica abajo)
        }
      }
    }
    const dirty = new Set(fqueue.map(q => q.id));
    for (const r of rows) { try { await applyFileRow(r, dirty); } catch (e) { console.warn('MH2 files', e); } }
    if (rows.length) fmeta.lastPull = rows[rows.length - 1].updated_at;
    saveFMeta();
  }

  /* ---- ciclo completo ---- */
  function syncFiles() {
    if (filesRunning) { filesAgain = true; return filesRunning; }
    filesRunning = (async () => {
      await 0;
      try {
        if (!fmeta) loadFMeta();
        if (!fmeta) await initialFiles();
        let applied = 0;
        do {
          filesAgain = false;
          // 1) subir lo pendiente de este dispositivo
          while (fqueue.length) {
            const q = fqueue[0];
            filesState.state = 'syncing';
            if (q.full) await fullScan(q.db, q.store); else await uploadRecord(q.db, q.store, q.key);
            fqueue.shift(); saveFQueue(); saveFMeta();
          }
          // 2) bajar lo nuevo de otros dispositivos
          const rows = await fetchFileRows(fmeta.lastPull, true);
          const dirty = new Set(fqueue.map(q => q.id));
          for (const r of rows) { if (await applyFileRow(r, dirty)) applied++; }
          if (rows.length) fmeta.lastPull = rows[rows.length - 1].updated_at;
          saveFMeta();
        } while (filesAgain || fqueue.length);
        filesState = { pending: 0, state: 'ok', msg: '' };
        if (applied) { ['renderProgressPhotos'].forEach(fn => { try { typeof window[fn] === 'function' && window[fn](); } catch (e) { } }); }
        listeners.forEach(fn => { try { fn(status); } catch (e) { } });
        return applied;
      } catch (e) {
        console.warn('MH2 files', e);
        filesState = { pending: fqueue.length, state: 'error', msg: e.message };
        listeners.forEach(fn => { try { fn(status); } catch (x) { } });
        throw e;
      } finally { filesRunning = null; }
    })();
    return filesRunning;
  }

  /* ---------------- arranque de la app (index.html) ---------------- */
  function bootApp() {
    const s = readSession();
    if (!s || !s.user || !s.user.id) {
      try { window.stop(); } catch (e) { }
      location.replace(absUrl(CFG.loginPage));
      return;
    }
    ctx = computeCtx(s);
    if (!loadMeta()) {
      try { window.stop(); } catch (e) { }
      location.replace(absUrl(CFG.loginPage));
      return;
    }
    let legacyDefaults = false;
    try { legacyDefaults = !!JSON.parse(rget(ctx.ns + ACCOUNT_KEY) || '{}').legacyDefaults; } catch (e) { }
    window.MH2_LEGACY_DEFAULTS = legacyDefaults;
    try {
      document.documentElement.classList.toggle('mh2-legacy', legacyDefaults);
      const st = document.createElement('style'); st.textContent = 'html:not(.mh2-legacy) .mh-legacy-only{display:none !important}';
      (document.head || document.documentElement).appendChild(st);
    } catch (e) { }
    window.MH2_DEFAULT_GYM = legacyDefaults ? 'Gimnasio Atalanta' : 'Gimnasio';
    window.MH2_DEFAULT_GYMS = legacyDefaults ? ['Gimnasio Atalanta', 'La Calderona', 'Casa'] : ['Gimnasio', 'Casa'];
    installStoragePatch();
    installIdbPatch();
    installIdbTracking();
    installFetchPatch();
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', startSync);
    else setTimeout(startSync, 0);
  }

  async function startSync() {
    injectUi();
    checkStorageWarning();
    setStatus('syncing', 'Comprobando datos…');
    await refreshFromCloud(true);
    syncFiles().catch(() => { });
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') { cancelTimer(); pushNow().catch(() => { }); }
      else refreshFromCloud(false);
    });
    window.addEventListener('online', () => refreshFromCloud(false));
    window.addEventListener('focus', () => { if (!isTyping()) refreshFromCloud(false); });
    // Con la app abierta y a la vista (p. ej. en el PC), se comprueba cada minuto si
    // hay cambios de otro dispositivo, siempre que no estés escribiendo nada.
    setInterval(() => {
      if (document.visibilityState === 'visible' && !pushTimer && !isTyping()) refreshFromCloud(false);
    }, 60000);
    window.addEventListener('pagehide', () => { cancelTimer(); pushNow().catch(() => { }); });
  }
  function isTyping() {
    const a = document.activeElement;
    return !!a && (a.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(a.tagName));
  }
  let lastCheck = 0;
  async function refreshFromCloud(atStart) {
    if (!atStart && Date.now() - lastCheck < 15000) return;
    lastCheck = Date.now();
    try {
      cancelTimer();
      await pushNow();
      const applied = await pull();
      if (applied > 0) {
        const last = Number(sessionStorage.getItem('mh2:reloadAt') || 0);
        if (Date.now() - last > 20000) {
          sessionStorage.setItem('mh2:reloadAt', String(Date.now()));
          showOverlay('Actualizando con los cambios de otro dispositivo…');
          location.reload();
          return;
        }
      }
      setStatus('ok', 'Sincronizado');
      if (!atStart) syncFiles().catch(() => { });
    } catch (e) {
      console.warn('MH2 refresh', e);
      if (status.state !== 'offline' && status.state !== 'error') setStatus('offline', 'Sin conexión: se guardará al recuperarla');
    }
  }

  async function logout() {
    cancelTimer();
    try { await pushNow(); } catch (e) {
      if (!confirm('Hay cambios que no se han podido guardar en la nube. Si cierras sesión ahora, se perderán en este dispositivo.\n\n¿Cerrar sesión igualmente?')) return;
    }
    try { const t = readSession(); if (t) await authCall('POST', 'logout', {}, t.access_token); } catch (e) { }
    if (ctx.ns) {
      const del = [];
      for (let i = 0; i < LS.length; i++) { const k = RAW.key.call(LS, i); if (k && k.startsWith(ctx.ns)) del.push(k); }
      del.forEach(rdel);
      rdel(metaKey()); rdel('mh2:fmeta:' + ctx.uid); rdel('mh2:fqueue:' + ctx.uid);
    }
    rdel(SESSION_KEY);
    location.replace(absUrl(CFG.loginPage) + '?out=1');
  }

  async function aiUsage() {
    const today = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Madrid' }).format(new Date());
    const [u, p] = await Promise.all([
      rest('GET', 'ai_usage?select=calls&day=eq.' + today),
      rest('GET', 'profiles?select=ai_daily_limit')
    ]);
    return { used: (u && u[0] && u[0].calls) || 0, limit: (p && p[0] && p[0].ai_daily_limit) || 0 };
  }

  /* ---------------- espacio usado en este navegador ---------------- */
  // Safari admite en la práctica unos 2,5 millones de caracteres por web (cuenta 2 bytes por carácter).
  // Chrome y similares admiten unos 5 millones.
  const UA = navigator.userAgent || '';
  const IS_WEBKIT_SAFARI = /iPhone|iPad|iPod/.test(UA) || (/AppleWebKit/.test(UA) && /Safari/.test(UA) && !/Chrome|Chromium|CriOS|Edg|OPR|Android/.test(UA));
  const STORAGE_LIMIT = IS_WEBKIT_SAFARI ? 2500000 : 5000000;
  const isLeftover = k => { const b = k.replace(/^u:[^:]+:/, ''); return b === 'mi-evolucion-sync-prev-local-backup-v1' || /^mh\d+_golf_search_/.test(b) || /^mh23-beta/.test(b) || k.startsWith('mh2:conflicts:'); };
  function storageUsage() {
    let used = 0, leftovers = 0;
    for (let i = 0; i < LS.length; i++) {
      const k = RAW.key.call(LS, i); if (k == null) continue;
      const v = RAW.get.call(LS, k), n = k.length + (v ? v.length : 0);
      used += n; if (isLeftover(k)) leftovers += n;
    }
    return { used, leftovers, pct: Math.round(used / STORAGE_LIMIT * 100) };
  }
  function checkStorageWarning() {
    let u = storageUsage();
    if (u.pct >= 70 && u.leftovers > 0) { freeSpace(); u = storageUsage(); }   // restos de versiones antiguas: se borran solos
    if (u.pct < 85) return;
    const day = new Date().toISOString().slice(0, 10);
    if (rget('mh2:storageWarned') === day) return;
    try { rset('mh2:storageWarned', day); } catch (e) { }
    setTimeout(() => alert('Aviso de MicroHealth: el almacenamiento de este navegador está al ' + u.pct + ' %.\n\nTus datos están a salvo en tu cuenta, pero conviene ampliar el espacio de la app pronto. Coméntaselo a Miguel.'), 1500);
  }

  /* ---------------- interfaz dentro de la app ---------------- */
  function timeAgo(iso) {
    if (!iso) return 'nunca';
    const s = Math.round((Date.now() - new Date(iso).getTime()) / 1000);
    if (s < 60) return 'hace un momento';
    if (s < 3600) return 'hace ' + Math.round(s / 60) + ' min';
    if (s < 86400) return 'hace ' + Math.round(s / 3600) + ' h';
    return new Date(iso).toLocaleString('es-ES');
  }
  function escHtml(s) { return String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); }
  function showOverlay(text) {
    const d = document.createElement('div');
    d.style.cssText = 'position:fixed;inset:0;z-index:99999;display:flex;align-items:center;justify-content:center;background:rgba(17,24,39,.72);color:#fff;font:600 16px system-ui,-apple-system,sans-serif;padding:24px;text-align:center';
    d.textContent = text;
    document.body.appendChild(d);
  }
  function injectUi() {
    const style = document.createElement('style');
    style.textContent = `
      .mh2-dot{display:inline-block;width:8px;height:8px;border-radius:50%;margin-right:6px;vertical-align:middle;background:#9ca3af}
      .mh2-dot.ok{background:#16a34a}.mh2-dot.syncing,.mh2-dot.pending{background:#f59e0b}.mh2-dot.offline,.mh2-dot.error{background:#dc2626}
      .mh2-acc-body{display:grid;gap:10px;padding:4px 2px 2px}
      .mh2-acc-row{display:flex;justify-content:space-between;gap:12px;font-size:14px}
      .mh2-acc-row span{opacity:.7}
      .mh2-acc-actions{display:flex;flex-wrap:wrap;gap:8px;margin-top:4px}
      .mh2-acc-note{font-size:12.5px;opacity:.7;line-height:1.4}
      .mh2-pass{display:grid;gap:8px;padding:10px;border:1px solid rgba(127,127,127,.25);border-radius:12px}
      .mh2-pass[hidden],.mh2-inv-out[hidden],#mh2Account [hidden]{display:none !important}
      .mh2-pass input{width:100%;box-sizing:border-box;padding:10px 12px;border-radius:10px;border:1px solid rgba(127,127,127,.35);font-size:16px}
      .mh2-pass-msg{font-size:13px}
      .mh2-inv-out{display:grid;gap:8px;padding:10px;border-radius:10px;background:#f3faf7;border:1px solid #c9e4da;font-size:13.5px;line-height:1.4}
      .mh2-inv-link{font-size:12px;word-break:break-all;opacity:.75}
      .mh2-users-head{display:flex;justify-content:space-between;align-items:center;margin-top:8px}
      .mh2-users{display:grid;gap:6px}
      .mh2-user{border:1px solid rgba(127,127,127,.22);border-radius:10px;padding:8px 10px;font-size:13px;line-height:1.4}
      .mh2-user-top{display:flex;justify-content:space-between;gap:8px;align-items:center}
      .mh2-user-mail{font-weight:700;word-break:break-all}
      .mh2-chip{flex:0 0 auto;font-size:11px;font-weight:700;border-radius:999px;padding:1px 8px;background:#e8f5f1;color:#0b7a6b}
      .mh2-chip.pend{background:#fff4e0;color:#9a5b00}
      .mh2-user-sub{opacity:.7;font-size:12px}
      .mh2-user-btns{display:flex;gap:6px;margin-top:6px;flex-wrap:wrap}
      .mh2-user-btns button{padding:4px 10px;font-size:12.5px}
      .mh2-del{color:#b91c1c !important}`;
    document.head.appendChild(style);

    const old = document.getElementById('syncConfig');
    if (old) old.style.display = 'none';
    const summary = document.getElementById('dataSyncSummary');
    const btn = summary && summary.closest('.data-action-button');
    const panel = document.createElement('details');
    panel.id = 'mh2Account';
    panel.className = 'data-edit-details';
    panel.innerHTML = `<summary>Mi cuenta y sincronización</summary>
      <div class="data-edit-body mh2-acc-body">
        <div class="mh2-acc-row"><span>Cuenta</span><b>${escHtml(ctx.email)}</b></div>
        <div class="mh2-acc-row"><span>Estado</span><b><i class="mh2-dot" id="mh2Dot"></i><span id="mh2State">—</span></b></div>
        <div class="mh2-acc-row"><span>Última sincronización</span><b id="mh2Last">—</b></div>
        <div class="mh2-acc-row"><span>Fotos y documentos</span><b id="mh2Files">—</b></div>
        <div class="mh2-acc-row"><span>Consultas de IA hoy</span><b id="mh2Ai">—</b></div>
        <div class="mh2-acc-row"><span>Espacio usado en este dispositivo</span><b id="mh2Space">—</b></div>
        <div class="mh2-acc-row" id="mh2LeftRow" hidden><span>Restos de versiones antiguas</span><b><span id="mh2Left">—</span> <button type="button" class="set-add" id="mh2Free" style="margin-left:6px;padding:4px 10px">Liberar</button></b></div>
        <div class="mh2-acc-actions">
          <button type="button" class="primary-small" id="mh2SyncNow">Sincronizar ahora</button>
          <button type="button" class="set-add" id="mh2PassToggle">Cambiar contraseña</button>
          <button type="button" class="set-add" id="mh2Logout">Cerrar sesión</button>
          <button type="button" class="set-add" id="mh2InvToggle" hidden>👋 Invitar a un amigo</button>
        </div>
        <div class="mh2-pass" id="mh2InvBox" hidden>
          <div class="mh2-acc-note">Escribe el correo de tu amigo. Se crea su cuenta y te doy un enlace para mandárselo por WhatsApp; al abrirlo elegirá su contraseña. Si el correo ya tiene cuenta, el enlace le sirve para poner una contraseña nueva.</div>
          <input type="email" id="mh2InvEmail" placeholder="correo@ejemplo.com" autocomplete="off" inputmode="email">
          <button type="button" class="primary-small" id="mh2InvGo">Crear enlace</button>
          <div class="mh2-pass-msg" id="mh2InvMsg"></div>
          <div class="mh2-inv-out" id="mh2InvOut" hidden></div>
          <div class="mh2-users-head"><b>👥 Mis invitados</b><button type="button" class="set-add" id="mh2UsersReload" style="padding:4px 10px">Actualizar</button></div>
          <div id="mh2Users" class="mh2-users"><div class="mh2-acc-note">Cargando…</div></div>
        </div>
        <div class="mh2-pass" id="mh2PassBox" hidden>
          <input type="password" id="mh2P1" placeholder="Contraseña nueva (mínimo 8 caracteres)" autocomplete="new-password">
          <input type="password" id="mh2P2" placeholder="Repite la contraseña nueva" autocomplete="new-password">
          <button type="button" class="primary-small" id="mh2PassSave">Guardar contraseña</button>
          <div class="mh2-pass-msg" id="mh2PassMsg"></div>
        </div>
        <div class="mh2-acc-note">Tus datos, fotos y documentos se guardan solos en tu cuenta y aparecen en cualquier dispositivo donde entres. Las fotos se guardan en la nube algo reducidas para ocupar menos.</div>
      </div>`;
    if (old && old.parentNode) old.parentNode.insertBefore(panel, old);
    else if (btn && btn.parentNode) btn.parentNode.parentNode.insertBefore(panel, btn.parentNode.nextSibling);
    else document.body.appendChild(panel);
    if (btn) btn.setAttribute('onclick', "var p=document.getElementById('mh2Account');if(p){p.open=!p.open;if(p.open)p.scrollIntoView({behavior:'smooth',block:'center'})}");
    const bSmall = btn && btn.querySelector('b'); if (bSmall) bSmall.textContent = 'Mi cuenta';

    const loadAi = () => aiUsage().then(x => { const el = document.getElementById('mh2Ai'); if (el) el.textContent = x.used + ' de ' + x.limit; }).catch(() => { });
    panel.addEventListener('toggle', () => { if (panel.open) { render(); loadAi(); } });
    panel.querySelector('#mh2SyncNow').addEventListener('click', async () => { lastCheck = 0; await refreshFromCloud(false); try { await syncFiles(); } catch (e) { } render(); loadAi(); });
    const passBox = panel.querySelector('#mh2PassBox'), passMsg = panel.querySelector('#mh2PassMsg');
    panel.querySelector('#mh2PassToggle').addEventListener('click', () => { passBox.hidden = !passBox.hidden; passMsg.textContent = ''; });
    panel.querySelector('#mh2PassSave').addEventListener('click', async () => {
      const a = panel.querySelector('#mh2P1').value, b = panel.querySelector('#mh2P2').value;
      passMsg.style.color = '#b91c1c';
      if (a.length < 8) { passMsg.textContent = 'Usa al menos 8 caracteres.'; return; }
      if (a !== b) { passMsg.textContent = 'Las dos contraseñas no coinciden.'; return; }
      const btn = panel.querySelector('#mh2PassSave'); btn.disabled = true; passMsg.textContent = 'Guardando…'; passMsg.style.color = '';
      try {
        await setPassword(a);
        panel.querySelector('#mh2P1').value = ''; panel.querySelector('#mh2P2').value = '';
        passMsg.style.color = '#15803d'; passMsg.textContent = 'Contraseña cambiada. Úsala la próxima vez que entres.';
      } catch (e) { passMsg.style.color = '#b91c1c'; passMsg.textContent = e.message; }
      finally { btn.disabled = false; }
    });
    panel.querySelector('#mh2Free').addEventListener('click', () => {
      if (!confirm('Se borrarán de este dispositivo las copias que dejaron las versiones antiguas de la app (betas y sincronización anterior). Tus datos y tu cuenta no se tocan.\n\n¿Continuar?')) return;
      const before = storageUsage().used; freeSpace(); render();
      alert('Liberados ' + ((before - storageUsage().used) / 1e6).toLocaleString('es-ES', { maximumFractionDigits: 1 }) + ' MB.');
    });
    panel.querySelector('#mh2Logout').addEventListener('click', () => { if (confirm('¿Cerrar sesión en este dispositivo?')) logout(); });

    /* ---- invitar amigos (solo el administrador; lo decide el Worker) ---- */
    const aiBase = () => (typeof window.getAiBackendUrl === 'function' ? window.getAiBackendUrl() : (typeof getAiBackendUrl === 'function' ? getAiBackendUrl() : 'https://mi-evolucion-foof-ai.miguel-ferrer.workers.dev'));
    const adminPost = async (path, body) => {
      const r = await fetch(aiBase().replace(/\/$/, '') + path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body || {}) });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(j.error || ('Error ' + r.status));
      return j;
    };
    let adminChecked = false;
    panel.addEventListener('toggle', () => {
      if (!panel.open || adminChecked) return; adminChecked = true;
      adminPost('/admin/whoami').then(j => { if (j && j.admin) panel.querySelector('#mh2InvToggle').hidden = false; }).catch(() => { adminChecked = false; });
    });
    const invBox = panel.querySelector('#mh2InvBox'), invMsg = panel.querySelector('#mh2InvMsg'), invOut = panel.querySelector('#mh2InvOut');
    panel.querySelector('#mh2InvToggle').addEventListener('click', () => { invBox.hidden = !invBox.hidden; invMsg.textContent = ''; });
    panel.querySelector('#mh2InvGo').addEventListener('click', () => createInvite(panel.querySelector('#mh2InvEmail').value.trim()));
    async function createInvite(email) {
      invOut.hidden = true; invMsg.style.color = '#b91c1c';
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) { invMsg.textContent = 'Escribe un correo válido.'; return; }
      const go = panel.querySelector('#mh2InvGo'); go.disabled = true; invMsg.style.color = ''; invMsg.textContent = 'Creando…';
      try {
        const j = await adminPost('/admin/invite', { email });
        const link = absUrl(CFG.loginPage) + '?inv=' + encodeURIComponent(j.token) + '&t=' + (j.kind === 'recovery' ? 'recovery' : 'invite') + '&e=' + encodeURIComponent(j.email);
        const text = j.kind === 'recovery'
          ? 'Hola! Aquí tienes el enlace para poner una contraseña nueva en MicroHealth:\n' + link + '\n\nTu usuario sigue siendo tu correo: ' + j.email
          : 'Hola! Te invito a MicroHealth, la app con la que llevo comidas, entrenos y salud con un coach de IA.\n\n1) Abre este enlace y pulsa «Crear mi contraseña»:\n' + link + '\n\n2) Tu usuario es tu correo: ' + j.email + '\n\n3) Cuando ya estés dentro de la app, ponla como icono en tu móvil:\n📱 iPhone (tiene que ser en Safari): pulsa Compartir (el cuadrado con la flecha hacia arriba) → «Añadir a pantalla de inicio» → Añadir.\n🤖 Android (Samsung, Xiaomi…): en Chrome, pulsa los tres puntos ⋮ de arriba → «Añadir a pantalla de inicio» o «Instalar aplicación». Si usas Samsung Internet: menú ☰ de abajo → «Añadir página a» → «Pantalla de inicio».\n\nLuego entra siempre desde ese icono, con tu correo y tu contraseña.\n\nTus datos son solo tuyos: nadie más los ve.';
        invMsg.textContent = '';
        invOut.innerHTML = '<b>' + (j.kind === 'recovery' ? 'Ese correo ya tenía cuenta: este enlace le sirve para poner una contraseña nueva.' : 'Cuenta creada para ' + escHtml(j.email) + '.') + '</b>'
          + '<div>Mándale el enlace ya: caduca pronto y solo sirve una vez. Si caduca, vuelve a crear otro con el mismo correo.</div>'
          + '<div class="mh2-inv-link">' + escHtml(link) + '</div>'
          + '<div class="mh2-acc-actions"><a class="primary-small" id="mh2InvWa" target="_blank" rel="noopener" style="text-decoration:none;display:inline-block">Enviar por WhatsApp</a><button type="button" class="set-add" id="mh2InvCopy">Copiar mensaje</button></div>';
        invOut.querySelector('#mh2InvWa').href = 'https://wa.me/?text=' + encodeURIComponent(text);
        invOut.querySelector('#mh2InvCopy').addEventListener('click', async () => {
          try { await navigator.clipboard.writeText(text); invMsg.style.color = '#15803d'; invMsg.textContent = 'Mensaje copiado.'; }
          catch (e) { prompt('Copia el mensaje:', text); }
        });
        invOut.hidden = false;
        loadUsers();
      } catch (e) { invMsg.style.color = '#b91c1c'; invMsg.textContent = e.message; }
      finally { go.disabled = false; }
    }

    /* ---- lista de invitados: estado, último acceso, IA de hoy, reenviar y eliminar ---- */
    const usersBox = panel.querySelector('#mh2Users');
    const fmtWhen = iso => {
      if (!iso) return '';
      const d = new Date(iso), diff = (Date.now() - d) / 1000;
      if (diff < 3600) return 'hace ' + Math.max(1, Math.round(diff / 60)) + ' min';
      if (diff < 86400) return 'hace ' + Math.round(diff / 3600) + ' h';
      if (diff < 86400 * 7) { const n = Math.round(diff / 86400); return n <= 1 ? 'ayer' : 'hace ' + n + ' días'; }
      return d.toLocaleDateString('es-ES', { day: '2-digit', month: '2-digit', year: '2-digit' });
    };
    async function loadUsers() {
      usersBox.innerHTML = '<div class="mh2-acc-note">Cargando…</div>';
      try {
        const j = await adminPost('/admin/users');
        const list = j.users || [];
        if (!list.length) { usersBox.innerHTML = '<div class="mh2-acc-note">Aún no hay nadie.</div>'; return; }
        usersBox.innerHTML = list.map(u => `<div class="mh2-user">
          <div class="mh2-user-top"><span class="mh2-user-mail">${escHtml(u.email)}${u.me ? ' (tú)' : ''}</span><span class="mh2-chip${u.accepted ? '' : ' pend'}">${u.accepted ? 'Ha entrado' : 'Pendiente'}</span></div>
          <div class="mh2-user-sub">${u.accepted ? (u.lastSignIn ? 'Último acceso: ' + fmtWhen(u.lastSignIn) : 'Cuenta activa') : 'Invitado ' + fmtWhen(u.invited || u.created) + ' · aún no ha abierto el enlace'}${u.accepted ? ' · IA hoy: ' + u.aiToday + (u.aiLimit != null ? ' de ' + u.aiLimit : '') : ''}</div>
          ${u.me ? '' : `<div class="mh2-user-btns">${u.accepted ? `<button type="button" class="set-add" data-mh2pass="${escHtml(u.email)}">Enlace de contraseña nueva</button>` : `<button type="button" class="set-add" data-mh2resend="${escHtml(u.email)}">Reenviar enlace</button>`}<button type="button" class="set-add mh2-del" data-mh2del="${escHtml(u.email)}">Eliminar</button></div>`}
        </div>`).join('');
      } catch (e) { usersBox.innerHTML = '<div class="mh2-acc-note" style="color:#b91c1c">' + escHtml(e.message) + '</div>'; }
    }
    panel.querySelector('#mh2InvToggle').addEventListener('click', () => { if (!invBox.hidden) loadUsers(); });
    panel.querySelector('#mh2UsersReload').addEventListener('click', loadUsers);
    usersBox.addEventListener('click', async ev => {
      const rs = ev.target.closest('[data-mh2resend],[data-mh2pass]');
      if (rs) {
        const email = rs.dataset.mh2resend || rs.dataset.mh2pass;
        panel.querySelector('#mh2InvEmail').value = email;
        await createInvite(email);
        invOut.scrollIntoView({ behavior: 'smooth', block: 'center' });
        return;
      }
      const del = ev.target.closest('[data-mh2del]');
      if (!del) return;
      const email = del.dataset.mh2del;
      if (!confirm('¿Eliminar la cuenta de ' + email + '?\n\nSe borrarán para siempre sus datos (peso, comidas, entrenos, plan…), sus fotos y documentos. No podrá volver a entrar.\n\nNo se puede deshacer.')) return;
      const typed = prompt('Para confirmar, escribe ELIMINAR');
      if (!typed || typed.trim().toUpperCase() !== 'ELIMINAR') { alert('No se ha eliminado nada.'); return; }
      del.disabled = true; del.textContent = 'Eliminando…';
      try {
        const j = await adminPost('/admin/delete', { email });
        alert('Cuenta de ' + j.email + ' eliminada' + (j.files ? ' (y ' + j.files + ' fotos o documentos)' : '') + '.');
      } catch (e) { alert('No se pudo eliminar: ' + e.message); }
      loadUsers();
    });

    function render() {
      const dot = document.getElementById('mh2Dot'), st = document.getElementById('mh2State'), last = document.getElementById('mh2Last');
      if (dot) dot.className = 'mh2-dot ' + status.state;
      if (st) st.textContent = status.msg || '—';
      if (last) last.textContent = timeAgo(meta && meta.lastSyncAt);
      const sp = document.getElementById('mh2Space');
      const u = storageUsage();
      if (sp) { sp.textContent = (u.used < 1e6 ? Math.max(1, Math.round(u.used / 1000)) + ' KB' : (u.used / 1e6).toLocaleString('es-ES', { minimumFractionDigits: 1, maximumFractionDigits: 1 }) + ' MB') + ' · ' + u.pct + ' %'; sp.style.color = u.pct >= 85 ? '#b91c1c' : u.pct >= 70 ? '#b45309' : ''; }
      const lr = document.getElementById('mh2LeftRow'), lv = document.getElementById('mh2Left');
      if (lr) { lr.hidden = u.leftovers < 1000; if (lv) lv.textContent = (u.leftovers / 1e6).toLocaleString('es-ES', { minimumFractionDigits: 1, maximumFractionDigits: 1 }) + ' MB'; }
      const fl = document.getElementById('mh2Files');
      if (fl) fl.textContent = filesState.state === 'error' ? 'Error: ' + filesState.msg.slice(0, 60) : (fqueue.length ? 'Subiendo ' + fqueue.length + '…' : (filesState.state === 'ok' ? 'Al día' : '—'));
      if (summary) summary.textContent = u.pct >= 70 ? '⚠ Espacio al ' + u.pct + ' %' : (status.state === 'ok' ? '✓ ' : '') + (status.msg || ctx.email);
    }
    listeners.add(render);
    render();
    setInterval(render, 30000);
  }

  window.MH2 = {
    CFG, bootApp, login, sendRecovery, setPassword, sessionFromLink, readSession,
    prepareDevice, finishWithCloud, finishWithLocal, hasLegacyData, claimLegacy, downloadSnapshot,
    computeCtx: s => (ctx = computeCtx(s)), setCtxFromSession: () => { const s = readSession(); if (s) ctx = computeCtx(s); return ctx; },
    pushNow, pull: () => pull(), logout, status: () => status, absUrl,
    _dbg: () => ({ pushing: !!pushing, pushTimer: !!pushTimer, pushAgain, lastCheck }),
    syncFiles: () => syncFiles(), storageUsage: () => storageUsage(), filesState: () => Object.assign({ queue: fqueue.length }, filesState)
  };
})();

/* MicroHealth · app guardada en el móvil (abre al instante y sin cobertura) y teclado numérico */
(function () {
  const here = (document.currentScript && document.currentScript.src) || location.href;
  /* 1) service worker */
  if ('serviceWorker' in navigator && /^https?:/.test(location.protocol)) {
    let shown = false;
    const banner = () => {
      if (shown || !document.body) return; shown = true;
      const b = document.createElement('div');
      b.id = 'mhUpdateBar';
      b.setAttribute('role', 'status');
      b.style.cssText = 'position:fixed;left:12px;right:12px;bottom:calc(76px + env(safe-area-inset-bottom));z-index:99999;display:flex;align-items:center;gap:10px;justify-content:space-between;background:#0f3b36;color:#fff;border-radius:14px;padding:10px 12px 10px 14px;font:600 14px/1.3 system-ui,-apple-system,sans-serif;box-shadow:0 6px 20px rgba(0,0,0,.25);max-width:520px;margin:0 auto';
      b.innerHTML = '<span>✨ Hay una versión nueva de la app</span><span style="display:flex;gap:6px"><button type="button" data-a="go" style="border:0;border-radius:10px;padding:8px 12px;background:#fff;color:#0f3b36;font:700 13.5px system-ui,sans-serif">Actualizar</button><button type="button" data-a="x" aria-label="Más tarde" style="border:0;background:none;color:#fff;font-size:18px;padding:4px 6px">✕</button></span>';
      b.addEventListener('click', ev => {
        const a = ev.target.closest('[data-a]'); if (!a) return;
        if (a.dataset.a === 'go') location.reload(); else b.remove();
      });
      document.body.appendChild(b);
    };
    navigator.serviceWorker.addEventListener('message', ev => {
      if (ev.data && ev.data.type === 'mh-update') {
        // no interrumpir mientras se escribe: se enseña en cuanto el campo pierde el foco
        const show = () => { const f = document.activeElement; if (f && /INPUT|TEXTAREA|SELECT/.test(f.tagName)) { f.addEventListener('blur', () => setTimeout(banner, 300), { once: true }); } else banner(); };
        if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', show); else show();
      }
    });
    window.addEventListener('load', () => {
      try { navigator.serviceWorker.register(new URL('sw.js', here).href).catch(() => { }); } catch (e) { }
    });
  }
  /* 2) teclado numérico en todos los campos de números (también en los que crea la app al momento) */
  const fix = el => {
    if (el.hasAttribute('inputmode')) return;
    if (el.min !== '' && Number(el.min) < 0) return;   // admite negativos: el teclado numérico del iPhone no tiene «−»
    const st = el.getAttribute('step');
    const n = st == null ? NaN : Number(st);
    el.setAttribute('inputmode', (Number.isFinite(n) && n >= 1 && Number.isInteger(n)) ? 'numeric' : 'decimal');
  };
  const scan = root => { if (root && root.querySelectorAll) root.querySelectorAll('input[type="number"]:not([inputmode])').forEach(fix); };
  const start = () => {
    scan(document);
    new MutationObserver(ms => {
      for (const m of ms) for (const n of m.addedNodes) {
        if (n.nodeType !== 1) continue;
        if (n.matches && n.matches('input[type="number"]')) fix(n); else scan(n);
      }
    }).observe(document.documentElement, { childList: true, subtree: true });
  };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start); else start();
})();
