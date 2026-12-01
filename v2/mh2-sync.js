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
      let q = 'user_data?select=store,section,data,version,updated_at&order=updated_at.asc,store.asc,section.asc&limit=' + pageSize + '&offset=' + offset;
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
      const base = k.replace(/^u:[^:]+:/, '');
      if (base === 'mi-evolucion-sync-prev-local-backup-v1' || /^mh\d+_golf_search_/.test(base) || /^mh23-beta/.test(base) || k.startsWith('mh2:conflicts:')) del.push(k);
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
    window.MH2_DEFAULT_GYM = legacyDefaults ? 'Gimnasio Atalanta' : 'Gimnasio';
    window.MH2_DEFAULT_GYMS = legacyDefaults ? ['Gimnasio Atalanta', 'La Calderona', 'Casa'] : ['Gimnasio', 'Casa'];
    installStoragePatch();
    installIdbPatch();
    installFetchPatch();
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', startSync);
    else setTimeout(startSync, 0);
  }

  async function startSync() {
    injectUi();
    setStatus('syncing', 'Comprobando datos…');
    await refreshFromCloud(true);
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
      rdel(metaKey());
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
      .mh2-pass input{width:100%;box-sizing:border-box;padding:10px 12px;border-radius:10px;border:1px solid rgba(127,127,127,.35);font-size:16px}
      .mh2-pass-msg{font-size:13px}`;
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
        <div class="mh2-acc-row"><span>Consultas de IA hoy</span><b id="mh2Ai">—</b></div>
        <div class="mh2-acc-actions">
          <button type="button" class="primary-small" id="mh2SyncNow">Sincronizar ahora</button>
          <button type="button" class="set-add" id="mh2PassToggle">Cambiar contraseña</button>
          <button type="button" class="set-add" id="mh2Logout">Cerrar sesión</button>
        </div>
        <div class="mh2-pass" id="mh2PassBox" hidden>
          <input type="password" id="mh2P1" placeholder="Contraseña nueva (mínimo 8 caracteres)" autocomplete="new-password">
          <input type="password" id="mh2P2" placeholder="Repite la contraseña nueva" autocomplete="new-password">
          <button type="button" class="primary-small" id="mh2PassSave">Guardar contraseña</button>
          <div class="mh2-pass-msg" id="mh2PassMsg"></div>
        </div>
        <div class="mh2-acc-note">Tus datos se guardan solos en tu cuenta y aparecen en cualquier dispositivo donde entres. Las fotos de progreso, tensión y documentos de medicación, por ahora, se quedan solo en el dispositivo donde las hiciste.</div>
      </div>`;
    if (old && old.parentNode) old.parentNode.insertBefore(panel, old);
    else if (btn && btn.parentNode) btn.parentNode.parentNode.insertBefore(panel, btn.parentNode.nextSibling);
    else document.body.appendChild(panel);
    if (btn) btn.setAttribute('onclick', "var p=document.getElementById('mh2Account');if(p){p.open=!p.open;if(p.open)p.scrollIntoView({behavior:'smooth',block:'center'})}");
    const bSmall = btn && btn.querySelector('b'); if (bSmall) bSmall.textContent = 'Mi cuenta';

    const loadAi = () => aiUsage().then(x => { const el = document.getElementById('mh2Ai'); if (el) el.textContent = x.used + ' de ' + x.limit; }).catch(() => { });
    panel.addEventListener('toggle', () => { if (panel.open) { render(); loadAi(); } });
    panel.querySelector('#mh2SyncNow').addEventListener('click', async () => { lastCheck = 0; await refreshFromCloud(false); render(); loadAi(); });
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
    panel.querySelector('#mh2Logout').addEventListener('click', () => { if (confirm('¿Cerrar sesión en este dispositivo?')) logout(); });

    function render() {
      const dot = document.getElementById('mh2Dot'), st = document.getElementById('mh2State'), last = document.getElementById('mh2Last');
      if (dot) dot.className = 'mh2-dot ' + status.state;
      if (st) st.textContent = status.msg || '—';
      if (last) last.textContent = timeAgo(meta && meta.lastSyncAt);
      if (summary) summary.textContent = (status.state === 'ok' ? '✓ ' : '') + (status.msg || ctx.email);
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
    _dbg: () => ({ pushing: !!pushing, pushTimer: !!pushTimer, pushAgain, lastCheck })
  };
})();
