/* MicroHealth · Plan nutricional: «Hoy toca» en Mi día
 * El plan se guarda en los datos de cada usuario (clave micro-health-nutrition-plan-v1),
 * así que se sincroniza con su cuenta y cada persona puede tener el suyo.
 * Se carga importando un archivo .json desde Datos → Plan nutricional.
 */
(function () {
  'use strict';
  const PLAN_KEY = 'micro-health-nutrition-plan-v1';
  const DAYS = ['domingo', 'lunes', 'martes', 'miércoles', 'jueves', 'viernes', 'sábado'];
  const SLOTS = [
    { tipo: 'desayuno', label: 'Desayuno', icon: '☕' },
    { tipo: 'almuerzo', label: 'Media mañana', icon: '🍎' },
    { tipo: 'comida', label: 'Comida', icon: '🍽️' },
    { tipo: 'merienda', label: 'Merienda', icon: '🥪' },
    { tipo: 'cena', label: 'Cena', icon: '🌙' }
  ];
  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const appReady = () => typeof db !== 'undefined' && typeof mealKey === 'function' && typeof getMeal === 'function' && typeof normalizeDish === 'function';
  const todayIso = () => (typeof today === 'function' ? today() : new Date().toISOString().slice(0, 10));

  function getPlan() {
    try { const p = JSON.parse(localStorage.getItem(PLAN_KEY) || 'null'); return validPlan(p) ? p : null; } catch (e) { return null; }
  }
  function validPlan(p) {
    if (!p || typeof p !== 'object' || !p.menus || !p.opciones || !/^\d{4}-\d{2}-\d{2}$/.test(p.inicio || '')) return false;
    const letters = new Set(p.ciclo || []);
    if (!letters.size) return false;
    for (const L of letters) for (let d = 1; d <= 7; d++) { const m = p.menus[L] && p.menus[L][d]; if (!m || !m.comida || !m.cena) return false; }
    return true;
  }
  function dayInfo(plan, iso) {
    const t = Date.parse(iso + 'T12:00:00Z'), t0 = Date.parse(plan.inicio + 'T12:00:00Z');
    const days = Math.round((t - t0) / 86400000);
    const n = plan.ciclo.length, w = ((Math.floor(days / 7) % n) + n) % n;
    const dow = new Date(t).getUTCDay();                        // 0 domingo … 6 sábado
    const key = String(dow === 0 ? 7 : dow);                    // 1 lunes … 7 domingo
    return { week: w + 1, letter: plan.ciclo[w], dayName: DAYS[dow], menu: plan.menus[plan.ciclo[w]][key] };
  }

  /* ---- registrar en Comidas ---- */
  function mealDishes(fecha, tipo) {
    const cur = getMeal(fecha, tipo);
    return Array.isArray(cur.dishes) ? cur.dishes : [];
  }
  const isFromPlan = (d, item) => d && d.source === 'plan' && String(d.text || '').trim() === item.texto;
  function saveMealDishes(fecha, tipo, dishes) {
    const key = mealKey(fecha, tipo), cur = getMeal(fecha, tipo);
    const active = dishes.filter(d => String(d.text || '').trim() || d.kcal > 0 || d.prot > 0);
    const sum = f => active.reduce((s, d) => s + (Number(d[f]) || 0), 0);
    const hora = cur.hora || ((typeof MEALS !== 'undefined' && MEALS.find(m => m.key === tipo)) || {}).time || '';
    if (!active.length) { delete db.meals[key]; }
    else db.meals[key] = Object.assign({}, cur, {
      fecha, tipo, hora, dishes: active,
      desc: active.map(d => String(d.text || '').trim()).filter(Boolean).join(' + '),
      kcal: sum('kcal'), prot: sum('prot'), carbs: sum('carbs'), sugars: sum('sugars'), fat: sum('fat'), fiber: sum('fiber'),
      breakdown: active.flatMap(d => (d.breakdown || []).map(x => Object.assign({}, x, { dishId: d.id, partId: d.id })))
    });
    if (typeof save === 'function') save(); else localStorage.setItem('miguel-evolucion-v4', JSON.stringify(db));
    try { if (typeof renderMeals === 'function') renderMeals(); } catch (e) { }
  }
  function register(tipo, item) {
    if (!appReady()) return;
    const fecha = todayIso();
    let dishes = typeof ensureMealDishes === 'function' ? ensureMealDishes(fecha, tipo) : mealDishes(fecha, tipo).map(normalizeDish);
    if (dishes.length === 1 && !String(dishes[0].text || '').trim() && !dishes[0].kcal && !dishes[0].prot) dishes = [];
    if (dishes.some(d => isFromPlan(d, item))) return;
    const e = item.est || {};
    dishes.push(normalizeDish({ text: item.texto, kcal: e.kcal, prot: e.prot, carbs: e.carbs, sugars: e.sugars, fat: e.fat, fiber: e.fiber, source: 'plan', breakdown: [] }));
    saveMealDishes(fecha, tipo, dishes);
    paint();
  }
  function unregister(tipo, item) {
    if (!appReady()) return;
    const fecha = todayIso();
    const dishes = (typeof ensureMealDishes === 'function' ? ensureMealDishes(fecha, tipo) : mealDishes(fecha, tipo).map(normalizeDish)).filter(d => !isFromPlan(d, item));
    saveMealDishes(fecha, tipo, dishes);
    paint();
  }

  /* ---- pintar la tarjeta ---- */
  let items = {};   // id -> {tipo, item}
  const estTxt = it => it && it.est ? '≈ ' + it.est.kcal + ' kcal · ' + it.est.prot + ' g prot.' : '';
  function rowItem(tipo, item, opts) {
    const id = 'p' + Object.keys(items).length; items[id] = { tipo, item };
    const done = opts.done;
    return `<div class="mhp-item${done ? ' is-done' : ''}">
      <div class="mhp-text">${done ? '✓ ' : ''}${esc(item.texto)}${item.nota ? ` <span class="mhp-note">· ${esc(item.nota)}</span>` : ''}<div class="mhp-est">${esc(estTxt(item))}</div></div>
      <button type="button" class="${done ? 'set-add' : 'primary-small'} mhp-btn" data-mhp="${id}" data-act="${done ? 'del' : 'add'}">${done ? 'Quitar' : 'Registrar'}</button>
    </div>`;
  }
  function paint() {
    let box = document.getElementById('mhPlanDay');
    const anchor = document.getElementById('mh47-day-appointment');
    if (!box) {
      if (!anchor || !anchor.parentNode) return;
      box = document.createElement('div'); box.id = 'mhPlanDay'; box.className = 'mhp-card';
      anchor.parentNode.insertBefore(box, anchor.nextSibling);
    }
    const plan = getPlan();
    if (!plan || !appReady()) { box.hidden = true; box.innerHTML = ''; return; }
    box.hidden = false; items = {};
    const fecha = todayIso(), info = dayInfo(plan, fecha);
    const has = (tipo, item) => mealDishes(fecha, tipo).some(d => isFromPlan(d, item));
    let html = `<div class="mhp-head"><h3>🍽️ Hoy toca <span class="mhp-sub">· semana ${info.week} · ${info.dayName}</span></h3><button type="button" class="set-add mhp-shop-open">🛒 Lista de la compra</button></div>`;
    if (plan.preEntreno) {
      const pe = plan.preEntreno, done = has(pe.tipo || 'desayuno', pe);
      html += `<div class="mhp-slot"><div class="mhp-label">🍌 Antes de entrenar <span class="mhp-note">${esc(pe.cuando || '')}</span></div>${rowItem(pe.tipo || 'desayuno', pe, { done })}</div>`;
    }
    for (const s of SLOTS) {
      let block = '';
      if (s.tipo === 'comida' || s.tipo === 'cena') {
        const it = info.menu[s.tipo];
        block = rowItem(s.tipo, it, { done: has(s.tipo, it) });
        if (plan.notas && plan.notas[s.tipo]) block += `<div class="mhp-hint">${esc(plan.notas[s.tipo])}</div>`;
      } else {
        const list = (plan.opciones[s.tipo] || []);
        const chosen = list.filter(o => has(s.tipo, o));
        if (chosen.length) block = chosen.map(o => rowItem(s.tipo, o, { done: true })).join('');
        const rest = list.filter(o => !chosen.includes(o));
        if (rest.length) block += `<details class="mhp-opts"${chosen.length ? '' : ''}><summary>${chosen.length ? 'Otras opciones' : 'Elegir opción (' + rest.length + ')'}</summary>${rest.map(o => rowItem(s.tipo, o, { done: false })).join('')}</details>`;
        if (plan.notas && plan.notas[s.tipo]) block += `<div class="mhp-hint">${esc(plan.notas[s.tipo])}</div>`;
      }
      html += `<div class="mhp-slot"><div class="mhp-label">${s.icon} ${s.label}</div>${block}</div>`;
    }
    html += `<p class="mhp-foot">Las calorías y proteínas son aproximadas, calculadas con las raciones del plan. Si cambias algo, edítalo después en Comidas.</p>`;
    const openOpts = [...box.querySelectorAll('details.mhp-opts')].map(d => d.open);
    box.innerHTML = html;
    box.querySelectorAll('details.mhp-opts').forEach((d, i) => { if (openOpts[i]) d.open = true; });
  }
  document.addEventListener('click', ev => {
    if (ev.target.closest && ev.target.closest('.mhp-shop-open')) { openShop(); return; }
    const b = ev.target.closest && ev.target.closest('.mhp-btn');
    if (!b) return;
    const ref = items[b.dataset.mhp]; if (!ref) return;
    if (b.dataset.act === 'add') register(ref.tipo, ref.item); else unregister(ref.tipo, ref.item);
  });


  /* =====================================================================
   * LISTA DE LA COMPRA SEMANAL
   * ===================================================================== */
  const SHOP_KEY = 'micro-health-shopping-v1';
  const SECTIONS = [
    ['carne', '🥩 Carne'], ['pescado', '🐟 Pescado y marisco'], ['fruta_verdura', '🥦 Fruta y verdura'],
    ['lacteos', '🥚 Lácteos y huevos'], ['pan', '🍞 Pan'], ['despensa', '🥫 Despensa y conservas'],
    ['congelados', '❄️ Congelados'], ['otros', '🛒 Otros'], ['basicos', '🧂 Revisa si te queda'], ['extra', '➕ Comprado fuera de la lista']
  ];
  const OPT_SLOTS = [['desayuno', 'Desayuno'], ['almuerzo', 'Media mañana'], ['merienda', 'Merienda']];
  const isoAdd = (iso, n) => new Date(Date.parse(iso + 'T12:00:00Z') + n * 86400000).toISOString().slice(0, 10);
  const mondayOf = iso => isoAdd(iso, -((new Date(Date.parse(iso + 'T12:00:00Z')).getUTCDay() + 6) % 7));
  const fmtDate = iso => iso.slice(8, 10) + '/' + iso.slice(5, 7);
  const isFuera = it => !!(it && (it.fuera || /^comida fuera/i.test(it.texto || '')));
  const planHasIng = plan => Object.values(plan.menus).some(m => Object.values(m).some(d => Array.isArray(d.comida.ing) || Array.isArray(d.cena.ing)));
  function loadShop() { try { return JSON.parse(localStorage.getItem(SHOP_KEY) || '{}') || {}; } catch (e) { return {}; } }
  function saveShop(st) {
    const keys = Object.keys(st).sort(); while (keys.length > 12) delete st[keys.shift()];
    localStorage.setItem(SHOP_KEY, JSON.stringify(st));
  }
  function proposeCounts(plan) {
    const from = isoAdd(todayIso(), -28), out = {};
    const hist = (tipo, list) => {
      const c = {}; list.forEach(o => c[o.id] = 0);
      for (const m of Object.values(db.meals || {})) {
        if (!m || m.tipo !== tipo || !(m.fecha >= from)) continue;
        for (const d of (m.dishes || [])) { const o = list.find(o => d.source === 'plan' && String(d.text || '').trim() === o.texto); if (o) c[o.id]++; }
      }
      return c;
    };
    for (const [tipo] of OPT_SLOTS) {
      const list = plan.opciones[tipo] || []; if (!list.length) continue;
      const h = hist(tipo, list), total = Object.values(h).reduce((a, b) => a + b, 0), res = {};
      if (total) {
        const raw = list.map(o => ({ id: o.id, v: 7 * h[o.id] / total }));
        raw.forEach(r => res[r.id] = Math.floor(r.v));
        let left = 7 - Object.values(res).reduce((a, b) => a + b, 0);
        raw.sort((a, b) => (b.v % 1) - (a.v % 1)).forEach(r => { if (left > 0) { res[r.id]++; left--; } });
      } else {
        list.forEach(o => res[o.id] = 0);
        const def = list.find(o => !/m[aá]ximo/i.test(o.nota || '')) || list[0];
        res[def.id] = 7;
      }
      out[tipo] = res;
    }
    if (plan.preEntreno) {
      let n = 0;
      for (const m of Object.values(db.meals || {})) if (m && m.fecha >= from) n += (m.dishes || []).filter(d => d.source === 'plan' && String(d.text || '').trim() === plan.preEntreno.texto).length;
      out.pre = n ? Math.min(7, Math.round(n / 4)) : 4;
    }
    return out;
  }
  function buildList(plan, monday, counts) {
    const agg = new Map();
    const add = (ing, times) => {
      for (const x of ing || []) {
        if (!x || !x.n) continue;
        const sec = SECTIONS.some(s => s[0] === x.s) ? x.s : 'otros';
        const key = sec + '|' + x.n.toLowerCase() + '|' + (x.u || '');
        const cur = agg.get(key) || { key, n: x.n, u: x.u || null, s: sec, q: 0 };
        if (x.q != null && Number.isFinite(Number(x.q))) cur.q += Number(x.q) * times;
        agg.set(key, cur);
      }
    };
    for (let i = 0; i < 7; i++) {
      const info = dayInfo(plan, isoAdd(monday, i));
      if (!isFuera(info.menu.comida)) add(info.menu.comida.ing, 1);
      add(info.menu.cena.ing, 1);
    }
    for (const [tipo] of OPT_SLOTS) for (const o of plan.opciones[tipo] || []) { const n = (counts[tipo] || {})[o.id] || 0; if (n) add(o.ing, n); }
    if (plan.preEntreno && counts.pre) add(plan.preEntreno.ing, counts.pre);
    return [...agg.values()];
  }
  function fmtQty(it) {
    if (it.s === 'basicos' || !it.q) return '';
    const nf = (v, d) => v.toLocaleString('es-ES', { maximumFractionDigits: d });
    if (it.u === 'g') return it.q >= 1000 ? nf(Math.round(it.q / 100) / 10, 1) + ' kg' : nf(it.q < 100 ? Math.round(it.q / 5) * 5 : Math.round(it.q / 10) * 10, 0) + ' g';
    if (it.u === 'ml') return it.q >= 1000 ? nf(Math.round(it.q / 100) / 10, 1) + ' l' : Math.round(it.q / 10) * 10 + ' ml';
    if (it.u === 'lata') { const n = Math.ceil(it.q); return n + (n === 1 ? ' lata' : ' latas'); }
    if (it.u === 'ud') { const n = Math.ceil(it.q); return n + (n === 1 ? ' ud.' : ' uds.'); }
    return nf(it.q, 1) + (it.u ? ' ' + it.u : '');
  }
  function shopText(plan, monday, items) {
    const lines = ['🛒 Lista de la compra · semana del ' + fmtDate(monday) + ' al ' + fmtDate(isoAdd(monday, 6)), ''];
    for (const [sec, label] of SECTIONS) {
      const l = items.filter(i => i.s === sec).sort((a, b) => a.n.localeCompare(b.n, 'es')); if (!l.length) continue;
      lines.push(label.replace(/^\S+\s/, '').toUpperCase());
      l.forEach(i => lines.push('- ' + i.n + (fmtQty(i) ? ': ' + fmtQty(i) : '')));
      lines.push('');
    }
    return lines.join('\n').trim();
  }
  let shopState = null;   // {monday}
  function openShop() {
    const plan = getPlan(); if (!plan) return;
    const thisMon = mondayOf(todayIso());
    shopState = shopState || { monday: thisMon };
    let ov = document.getElementById('mhpShop');
    if (!ov) {
      ov = document.createElement('div'); ov.id = 'mhpShop'; ov.className = 'mhp-shop';
      ov.addEventListener('click', ev => {
        if (ev.target === ov || ev.target.closest('.mhp-shop-close')) { ov.remove(); return; }
        const wk = ev.target.closest('[data-week]'); if (wk) { shopState.monday = wk.dataset.week; shopState.view = 'list'; renderShop(); return; }
        const st = ev.target.closest('[data-step]');
        if (st) {
          const all = loadShop(), w = all[shopState.monday] || {}; w.counts = w.counts || proposeCounts(plan);
          const [tipo, id, delta] = st.dataset.step.split('|'), d = Number(delta);
          if (tipo === 'pre') w.counts.pre = Math.max(0, Math.min(7, (w.counts.pre || 0) + d));
          else { w.counts[tipo] = w.counts[tipo] || {}; w.counts[tipo][id] = Math.max(0, Math.min(7, (w.counts[tipo][id] || 0) + d)); }
          all[shopState.monday] = w; saveShop(all); renderShop(); return;
        }
        if (ev.target.closest('[data-reset]')) { const all = loadShop(); const w = all[shopState.monday] || {}; w.counts = proposeCounts(plan); all[shopState.monday] = w; saveShop(all); renderShop(); return; }
        if (ev.target.closest('[data-share]')) { shareShop(); return; }
        const fl = ev.target.closest('[data-filter]'); if (fl) { shopState.filter = fl.dataset.filter; renderShop(); return; }
        const ed = ev.target.closest('[data-edit]');
        if (ed) {
          const key = ed.dataset.edit, it = currentShop().items.find(i => i.key === key); if (!it) return;
          const all = loadShop(), w = all[shopState.monday] || {}; w.real = w.real || {};
          const v = prompt('¿Cuánto has comprado de «' + it.n + '»?\nEn la lista: ' + fmtQty(it) + '\n(Escribe por ejemplo «750 g» o «2 bandejas». Déjalo vacío para quitar la anotación.)', w.real[key] || '');
          if (v === null) return;
          if (v.trim()) w.real[key] = v.trim().slice(0, 40); else delete w.real[key];
          all[shopState.monday] = w; saveShop(all); renderShop(); return;
        }
        if (ev.target.closest('[data-addx]')) {
          const n = prompt('¿Qué has comprado que no estaba en la lista?'); if (!n || !n.trim()) return;
          const q = prompt('Cantidad (opcional, por ejemplo «1 kg» o «2 paquetes»):', '') || '';
          const all = loadShop(), w = all[shopState.monday] || {};
          w.extras = w.extras || []; w.extras.push({ id: Date.now().toString(36), n: n.trim().slice(0, 60), q: q.trim().slice(0, 40) });
          all[shopState.monday] = w; saveShop(all); renderShop(); return;
        }
        const dx = ev.target.closest('[data-delx]');
        if (dx) {
          const all = loadShop(), w = all[shopState.monday] || {}, id = dx.dataset.delx.slice(6);
          w.extras = (w.extras || []).filter(x => x.id !== id); all[shopState.monday] = w; saveShop(all); renderShop(); return;
        }
        const pdf = ev.target.closest('[data-pdf]'); if (pdf) { printShop(pdf.dataset.pdf || shopState.monday); return; }
        if (ev.target.closest('[data-history]')) { shopState.view = 'history'; renderShop(); return; }
        const open = ev.target.closest('[data-open]'); if (open) { shopState.monday = open.dataset.open; shopState.view = 'list'; renderShop(); return; }
      });
      ov.addEventListener('change', ev => {
        const cb = ev.target.closest('input[data-item]'); if (!cb) return;
        const all = loadShop(), w = all[shopState.monday] || {}; const set = new Set(w.checked || []);
        cb.checked ? set.add(cb.dataset.item) : set.delete(cb.dataset.item); w.checked = [...set];
        if (!cb.checked && w.real) delete w.real[cb.dataset.item];
        all[shopState.monday] = w; saveShop(all);
        renderShop();
      });
      document.body.appendChild(ov);
    }
    renderShop();
  }
  const snapItems = items => items.map(i => [i.n, i.q ? Math.round(i.q * 10) / 10 : 0, i.u, i.s]);
  const unsnap = arr => (arr || []).map(([n, q, u, s]) => ({ key: s + '|' + String(n).toLowerCase() + '|' + (u || ''), n, q, u, s }));
  const isPast = mon => mon < mondayOf(todayIso());
  function weekData(mon) {
    const plan = getPlan(), all = loadShop(), w = all[mon] || {};
    const counts = w.counts || (plan ? proposeCounts(plan) : {});
    let items;
    if (isPast(mon) && w.snap) items = unsnap(w.snap);
    else if (plan && planHasIng(plan)) items = buildList(plan, mon, counts);
    else items = unsnap(w.snap);
    for (const x of w.extras || []) items.push({ key: 'extra|' + x.id, n: x.n, txt: x.q || '', s: 'extra', extra: true });
    return { plan, counts, checked: new Set(w.checked || []), real: w.real || {}, items, past: isPast(mon) };
  }
  const isExtraKey = k => String(k).startsWith('extra|');
  function weekStats(w) {
    const total = (w.snap || []).length, checked = (w.checked || []).filter(k => !isExtraKey(k));
    return { total, bought: checked.length, extras: (w.extras || []).length };
  }
  const qtyText = i => i.extra ? (i.txt || '') : fmtQty(i);
  function currentShop() { return weekData(shopState.monday); }
  function storeSnap(mon, items) {
    if (isPast(mon) || !items.length) return;
    const all = loadShop(), w = all[mon] || {}, snap = snapItems(items);
    if (JSON.stringify(w.snap) === JSON.stringify(snap)) return;
    w.snap = snap; all[mon] = w; saveShop(all);
  }
  function renderHistory(ov, thisMon) {
    const all = loadShop();
    const weeks = Object.keys(all).filter(k => all[k] && (all[k].snap || all[k].checked)).sort().reverse();
    let h = `<div class="mhp-shop-panel" role="dialog" aria-label="Historial de listas">
      <div class="mhp-shop-top"><h3>🗂️ Historial de listas</h3><button type="button" class="mhp-shop-close" aria-label="Cerrar">✕</button></div>
      <button type="button" class="set-add mhp-shop-back" data-week="${thisMon}">← Volver a la lista de esta semana</button>`;
    if (!weeks.length) h += `<p class="mhp-shop-empty">Aún no hay listas guardadas. Cada lista que abras se guarda aquí durante 12 semanas.</p>`;
    weeks.forEach(mon => {
      const w = all[mon], st = weekStats(w), total = st.total, done = st.bought;
      const tag = mon === thisMon ? ' · esta semana' : (mon > thisMon ? ' · próxima' : '');
      h += `<div class="mhp-hist-row"><div><b>Semana del ${fmtDate(mon)} al ${fmtDate(isoAdd(mon, 6))}</b>${tag}<div class="mhp-note">${total ? done + ' de ' + total + ' comprados' : 'Sin productos guardados'}${st.extras ? ' · ' + st.extras + ' fuera de la lista' : ''}</div></div>
        <div class="mhp-hist-btns"><button type="button" class="set-add" data-open="${mon}">Ver</button><button type="button" class="set-add" data-pdf="${mon}">PDF</button></div></div>`;
    });
    h += `</div>`;
    ov.innerHTML = h;
  }
  function renderShop() {
    const ov = document.getElementById('mhpShop'); if (!ov) return;
    const thisMon = mondayOf(todayIso()), nextMon = isoAdd(thisMon, 7), m = shopState.monday;
    if (shopState.view === 'history') return renderHistory(ov, thisMon);
    const { plan, counts, checked, real, items, past } = currentShop();
    if (!past) storeSnap(m, items);
    const wkLabel = mon => 'semana ' + dayInfo(plan, mon).week + ' · ' + fmtDate(mon) + '–' + fmtDate(isoAdd(mon, 6));
    let h = `<div class="mhp-shop-panel" role="dialog" aria-label="Lista de la compra">
      <div class="mhp-shop-top"><h3>🛒 Lista de la compra</h3><button type="button" class="mhp-shop-close" aria-label="Cerrar">✕</button></div>
      <div class="mhp-shop-weeks">
        <button type="button" data-week="${thisMon}" class="${m === thisMon ? 'is-on' : ''}">Esta semana<small>${wkLabel(thisMon)}</small></button>
        <button type="button" data-week="${nextMon}" class="${m === nextMon ? 'is-on' : ''}">Próxima<small>${wkLabel(nextMon)}</small></button>
      </div>
      <button type="button" class="set-add mhp-shop-hist" data-history>🗂️ Historial de listas</button>`;
    if (past) {
      h += `<p class="mhp-shop-pastnote">Lista guardada de la semana del <b>${fmtDate(m)} al ${fmtDate(isoAdd(m, 6))}</b>.</p>`;
      if (!items.length) h += `<p class="mhp-shop-empty">No hay productos guardados de esa semana.</p>`;
      h += sectionsHtml(items, checked, real) + `<div class="mhp-shop-actions"><button type="button" class="primary-small" data-pdf>Descargar PDF</button><button type="button" class="set-add" data-share>Compartir lista</button></div></div>`;
      ov.innerHTML = h; return;
    }
    if (!planHasIng(plan)) {
      h += `<p class="mhp-shop-empty">Tu plan no incluye los ingredientes de cada plato. Vuelve a importarlo (desde el PDF o el archivo .json actualizado) para poder generar la lista.</p></div>`;
      ov.innerHTML = h; return;
    }
    const fuera = []; for (let i = 0; i < 7; i++) { const inf = dayInfo(plan, isoAdd(m, i)); if (isFuera(inf.menu.comida)) fuera.push(inf.dayName); }
    h += `<details class="mhp-shop-opts"><summary>Desayunos, medias mañanas y meriendas <span>(propuesta según lo que sueles tomar)</span></summary>`;
    const step = (key, n) => `<span class="mhp-step"><button type="button" data-step="${key}|-1">−</button><b>${n}</b><button type="button" data-step="${key}|1">+</button></span>`;
    for (const [tipo, label] of OPT_SLOTS) {
      const list = plan.opciones[tipo] || []; if (!list.length) continue;
      const c = counts[tipo] || {}, tot = list.reduce((a, o) => a + (c[o.id] || 0), 0);
      h += `<div class="mhp-shop-slot"><div class="mhp-label">${label} <span class="mhp-note">· ${tot} de 7 días</span></div>`;
      list.forEach(o => { h += `<div class="mhp-shop-opt"><span>${esc(o.texto.length > 90 ? o.texto.slice(0, 88) + '…' : o.texto)}</span>${step(tipo + '|' + o.id, c[o.id] || 0)}</div>`; });
      h += `</div>`;
    }
    if (plan.preEntreno) h += `<div class="mhp-shop-slot"><div class="mhp-label">Antes de entrenar</div><div class="mhp-shop-opt"><span>${esc(plan.preEntreno.texto)} <span class="mhp-note">· días de entreno</span></span>${step('pre|pre', counts.pre || 0)}</div></div>`;
    h += `<button type="button" class="set-add" data-reset>Volver a la propuesta</button></details>`;
    if (fuera.length) h += `<p class="mhp-note">No se cuenta la comida del ${fuera.join(' ni la del ')}: es «comida fuera».</p>`;
    h += sectionsHtml(items, checked, real);
    h += `<p class="mhp-foot">Cantidades en crudo para una persona, sumadas de los platos de la semana y redondeadas.</p>
      <div class="mhp-shop-actions"><button type="button" class="primary-small" data-pdf>Descargar PDF</button><button type="button" class="set-add" data-share>Compartir lista</button></div></div>`;
    const keepOpen = ov.querySelector('details.mhp-shop-opts') && ov.querySelector('details.mhp-shop-opts').open;
    const sc = ov.querySelector('.mhp-shop-panel') ? ov.querySelector('.mhp-shop-panel').scrollTop : 0;
    ov.innerHTML = h;
    if (keepOpen) ov.querySelector('details.mhp-shop-opts').open = true;
    ov.querySelector('.mhp-shop-panel').scrollTop = sc;
  }
  function sectionsHtml(items, checked, real) {
    real = real || {};
    const f = shopState.filter || 'all';
    const planned = items.filter(i => !i.extra && i.s !== 'basicos');
    const nb = planned.filter(i => checked.has(i.key)).length, ne = items.filter(i => i.extra).length;
    const tab = (k, t) => `<button type="button" data-filter="${k}" class="${f === k ? 'is-on' : ''}">${t}</button>`;
    let h = `<div class="mhp-shop-filter">${tab('all', 'Toda la lista')}${tab('bought', 'Comprado (' + (nb + ne) + ')')}${tab('pending', 'Pendiente (' + (planned.length - nb) + ')')}</div>`;
    h += `<p class="mhp-note mhp-shop-help">Marca lo que compras. Si compras otra cantidad, pulsa ✎ para anotarla.</p>`;
    let shown = 0;
    for (const [sec, label] of SECTIONS) {
      let l = items.filter(i => i.s === sec).sort((a, b) => a.n.localeCompare(b.n, 'es'));
      if (f === 'bought') l = l.filter(i => checked.has(i.key) || i.extra);
      if (f === 'pending') l = l.filter(i => !checked.has(i.key) && !i.extra);
      if (!l.length) continue;
      h += `<div class="mhp-shop-sec"><h4>${label}</h4>`;
      l.forEach(i => {
        shown++;
        const on = checked.has(i.key) || i.extra, r = real[i.key];
        const qty = i.extra ? `<span class="mhp-shop-q">${esc(i.txt || '')}</span>`
          : `<span class="mhp-shop-q">${r ? `<s>${esc(fmtQty(i))}</s> ${esc(r)}` : esc(fmtQty(i))}</span>`;
        const btn = i.extra ? `<button type="button" class="mhp-shop-mini" data-delx="${esc(i.key)}" aria-label="Quitar">✕</button>`
          : (on ? `<button type="button" class="mhp-shop-mini" data-edit="${esc(i.key)}" aria-label="Cantidad comprada">✎</button>` : `<span class="mhp-shop-mini-sp"></span>`);
        h += `<div class="mhp-shop-item${on ? ' is-checked' : ''}${f === 'bought' ? ' no-strike' : ''}"><label><input type="checkbox" data-item="${esc(i.key)}"${on ? ' checked' : ''}${i.extra ? ' disabled' : ''}><span class="mhp-shop-name">${esc(i.n)}${r ? '<small>cantidad comprada</small>' : ''}</span></label>${qty}${btn}</div>`;
      });
      h += `</div>`;
    }
    if (!shown) h += `<p class="mhp-shop-empty">${f === 'bought' ? 'Todavía no has marcado nada como comprado.' : f === 'pending' ? '¡Ya lo tienes todo!' : 'La lista está vacía.'}</p>`;
    h += `<button type="button" class="set-add mhp-shop-addx" data-addx>➕ Añadir algo que no estaba en la lista</button>`;
    return h;
  }
  function printShop(mon) {
    const win = window.open('', '_blank');
    if (!win) { alert('El navegador ha bloqueado la ventana del PDF. Permite las ventanas emergentes para esta página y vuelve a intentarlo.'); return; }
    const { plan, checked, real, items } = weekData(mon);
    let body = '';
    const planned = items.filter(i => !i.extra && i.s !== 'basicos'), nb = planned.filter(i => checked.has(i.key)).length;
    for (const [sec, label] of SECTIONS) {
      const l = items.filter(i => i.s === sec).sort((a, b) => a.n.localeCompare(b.n, 'es')); if (!l.length) continue;
      body += `<h2>${esc(label.replace(/^\S+\s/, ''))}</h2><table><tr class="hd"><th></th><th>Producto</th><th class="q">En la lista</th><th class="q">Comprado</th></tr>` + l.map(i => {
        const on = checked.has(i.key) || i.extra;
        const bought = i.extra ? (i.txt || '✓') : (on ? (real[i.key] || '✓') : '');
        return `<tr class="${on ? 'done' : ''}"><td class="box">${on ? '☑' : '☐'}</td><td>${esc(i.n)}</td><td class="q plan">${i.extra ? '—' : esc(fmtQty(i))}</td><td class="q">${esc(bought)}</td></tr>`;
      }).join('') + `</table>`;
    }
    const title = 'Lista de la compra · semana del ' + fmtDate(mon) + ' al ' + fmtDate(isoAdd(mon, 6));
    win.document.open();
    win.document.write(`<!doctype html><html lang="es"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(title)} · MicroHealth</title>
      <style>body{font:14px/1.4 Arial,Helvetica,sans-serif;color:#17322e;margin:24px;max-width:720px}
      .banner{display:flex;justify-content:space-between;align-items:baseline;border-bottom:3px solid #0f5f57;padding-bottom:8px;margin-bottom:6px}
      .banner b{font-size:20px;color:#0f5f57}h1{font-size:17px;margin:10px 0 2px}.sub{color:#5b6f6b;font-size:12px;margin-bottom:8px}
      h2{font-size:14px;margin:16px 0 4px;color:#0f5f57;border-bottom:1px solid #d6e6e0;padding-bottom:3px;break-after:avoid}
      table{width:100%;border-collapse:collapse}td{padding:5px 4px;border-bottom:1px solid #eef3f1}td.box{width:22px;font-size:16px}td.q{text-align:right;font-weight:700;white-space:nowrap}
      th{font-size:11px;color:#7a8b87;font-weight:600;text-align:left;padding:2px 4px}th.q{text-align:right}td.plan{font-weight:400;color:#5b6f6b}
      .actions{margin:18px 0;text-align:center}.actions button{padding:12px 22px;border:0;border-radius:10px;background:#0f5f57;color:#fff;font-weight:700;font-size:15px;margin:4px}
      .foot{color:#7a8b87;font-size:11px;margin-top:14px}@media print{.actions{display:none}body{margin:12mm}}</style></head>
      <body><div class="banner"><b>MicroHealth</b><span>${esc(plan ? plan.nombre || '' : '')}</span></div>
      <h1>${esc(title)}</h1><div class="sub">Cantidades en crudo para una persona · Comprado: ${nb} de ${planned.length}${items.some(i => i.extra) ? ' · ' + items.filter(i => i.extra).length + ' fuera de la lista' : ''}</div>
      <div class="actions"><button onclick="window.print()">Imprimir / Guardar como PDF</button><button onclick="window.close()">Cerrar</button></div>
      ${body || '<p>No hay productos en esta lista.</p>'}
      <p class="foot">Generado el ${esc(new Date().toLocaleDateString('es-ES'))} con MicroHealth.</p></body></html>`);
    win.document.close();
  }
  async function shareShop() {
    const { plan, items } = currentShop(), text = shopText(plan, shopState.monday, items);
    try { if (navigator.share) { await navigator.share({ title: 'Lista de la compra', text }); return; } } catch (e) { if (e && e.name === 'AbortError') return; }
    try { await navigator.clipboard.writeText(text); alert('Lista copiada. Pégala donde quieras (WhatsApp, Notas…).'); }
    catch (e) { prompt('Copia la lista:', text); }
  }

  /* ---- Datos → Plan nutricional (importar / quitar) ---- */
  function injectDataPanel() {
    if (document.getElementById('mhPlanData')) return;
    const after = document.getElementById('mh2Account');
    if (!after || !after.parentNode) return;
    const d = document.createElement('details');
    d.id = 'mhPlanData'; d.className = 'data-edit-details';
    d.innerHTML = `<summary>Plan nutricional</summary><div class="data-edit-body mhp-data">
      <p id="mhPlanDataInfo" class="mhp-note"></p>
      <div class="mhp-data-actions">
        <label class="primary-small mhp-import">Importar PDF de mi nutricionista<input type="file" id="mhPlanPdf" accept=".pdf,application/pdf" hidden></label>
        <label class="set-add mhp-import">Importar archivo .json<input type="file" id="mhPlanFile" accept=".json,application/json" hidden></label>
        <button type="button" class="set-add" id="mhPlanRemove">Quitar plan</button>
      </div>
      <p id="mhPlanPdfStatus" class="mhp-note"></p></div>`;
    after.parentNode.insertBefore(d, after.nextSibling);
    const info = () => {
      const p = getPlan(), el = document.getElementById('mhPlanDataInfo');
      if (el) el.textContent = p ? (p.nombre || 'Plan cargado') + ' · ciclo de ' + p.ciclo.length + ' semanas desde el ' + p.inicio.split('-').reverse().join('/') : 'No tienes ningún plan cargado.';
      const rm = document.getElementById('mhPlanRemove'); if (rm) rm.hidden = !p;
    };
    info();
    d.querySelector('#mhPlanFile').addEventListener('change', async ev => {
      const f = ev.target.files && ev.target.files[0]; ev.target.value = '';
      if (!f) return;
      try {
        const p = JSON.parse(await f.text());
        if (!validPlan(p)) throw new Error('formato');
        localStorage.setItem(PLAN_KEY, JSON.stringify(p));
        info(); paint();
        alert('Plan cargado. Lo verás en Mi día, en «Hoy toca».');
      } catch (e) { alert('Ese archivo no es un plan nutricional válido para MicroHealth.'); }
    });
    d.querySelector('#mhPlanPdf').addEventListener('change', async ev => {
      const f = ev.target.files && ev.target.files[0]; ev.target.value = '';
      if (!f) return;
      const stEl = document.getElementById('mhPlanPdfStatus');
      const say = t => { if (stEl) stEl.textContent = t; };
      if (f.size > 10 * 1024 * 1024) { alert('El PDF es demasiado grande (máximo 10 MB).'); return; }
      if (!confirm('El PDF se enviará a la IA de MicroHealth para leerlo y pasarlo al formato de la app. Cuenta como una consulta de IA.\n\n¿Continuar?')) return;
      try {
        say('Leyendo el plan con la IA… puede tardar hasta un minuto.');
        const dataUrl = await new Promise((ok, ko) => { const r = new FileReader(); r.onload = () => ok(r.result); r.onerror = () => ko(r.error); r.readAsDataURL(f); });
        const base = window.MHPLAN_AI_URL || (typeof getAiBackendUrl === 'function' ? getAiBackendUrl() : 'https://mi-evolucion-foof-ai.miguel-ferrer.workers.dev');
        const resp = await fetch(base + '/parse-nutrition-plan', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ pdfDataUrl: String(dataUrl).replace(/^data:[^;]*;/, 'data:application/pdf;') }) });
        const out = await resp.json().catch(() => ({}));
        if (!resp.ok || !out.plan) throw new Error(out.error || ('Error ' + resp.status));
        const plan = out.plan, n = plan.ciclo.length;
        let w = 1;
        if (n > 1) {
          const a = prompt('Este plan tiene un ciclo de ' + n + ' semanas.\n¿Qué semana del ciclo estás haciendo ESTA semana? (1 a ' + n + ')', '1');
          if (a === null) { say('Importación cancelada.'); return; }
          w = Math.min(n, Math.max(1, parseInt(a, 10) || 1));
        }
        const t = Date.parse(todayIso() + 'T12:00:00Z'), dow = (new Date(t).getUTCDay() + 6) % 7;   // 0 = lunes
        plan.inicio = new Date(t - (dow + (w - 1) * 7) * 86400000).toISOString().slice(0, 10);
        if (!validPlan(plan)) throw new Error('El plan leído no está completo.');
        const lunes = plan.menus[plan.ciclo[0]][1];
        const opts = ['desayuno', 'almuerzo', 'merienda'].map(k => (plan.opciones[k] || []).length);
        const ok = confirm('Plan leído: ' + plan.nombre + '\n\n· Ciclo de ' + n + ' semana' + (n > 1 ? 's' : '') + ' (esta semana es la ' + w + ')\n· Opciones: ' + opts[0] + ' de desayuno, ' + opts[1] + ' de media mañana, ' + opts[2] + ' de merienda\n· Ejemplo, lunes: ' + lunes.comida.texto + ' / ' + lunes.cena.texto + '\n\n¿Guardar este plan?' + (getPlan() ? ' Sustituirá al que tienes ahora.' : ''));
        if (!ok) { say('No se ha guardado.'); return; }
        localStorage.setItem(PLAN_KEY, JSON.stringify(plan));
        info(); paint(); say('');
        alert('Plan guardado. Lo verás en Mi día, en «Hoy toca». Revisa los primeros días que los platos coinciden con tu PDF.');
      } catch (e) { say(''); alert('No se pudo importar el plan: ' + (e && e.message ? e.message : e)); }
    });
    d.querySelector('#mhPlanRemove').addEventListener('click', () => {
      if (!confirm('¿Quitar el plan nutricional? Lo que ya registraste en Comidas no se borra.')) return;
      localStorage.removeItem(PLAN_KEY); info(); paint();
    });
  }

  function injectCss() {
    const st = document.createElement('style');
    st.textContent = `
      .mhp-card{background:#f3faf7;border:1px solid #c9e4da;border-radius:15px;padding:14px 16px;margin:12px 0}
      .mhp-card h3{margin:0 0 6px}
      .mhp-card h3 .mhp-sub{font-weight:500;opacity:.65;font-size:.85em}
      .mhp-slot{padding:8px 0;border-top:1px solid rgba(127,127,127,.18)}
      .mhp-slot:first-of-type{border-top:0}
      .mhp-label{font-weight:700;font-size:13.5px;margin-bottom:4px}
      .mhp-item{display:flex;gap:10px;align-items:center;justify-content:space-between;padding:4px 0}
      .mhp-item.is-done .mhp-text{opacity:.75}
      .mhp-text{font-size:14px;line-height:1.35}
      .mhp-est{font-size:12px;opacity:.65;margin-top:2px}
      .mhp-note{font-weight:400;font-size:12px;opacity:.7}
      .mhp-hint{font-size:12px;opacity:.65;margin-top:2px}
      .mhp-btn{flex:0 0 auto;padding:6px 12px}
      .mhp-opts summary{cursor:pointer;font-size:13.5px;padding:4px 0;opacity:.85}
      .mhp-foot{font-size:11.5px;opacity:.6;margin:8px 0 0}
      .mhp-data-actions{display:flex;gap:8px;flex-wrap:wrap;margin-top:6px}
      .mhp-import{cursor:pointer;display:inline-block}
      .mhp-head{display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap}
      .mhp-shop-open{padding:6px 12px}
      .mhp-shop{position:fixed;inset:0;z-index:9000;background:rgba(15,23,42,.45);display:flex;align-items:flex-end;justify-content:center}
      @media (min-width:700px){.mhp-shop{align-items:center}}
      .mhp-shop-panel{background:#fff;color:#0b2f3a;width:100%;max-width:560px;max-height:92vh;overflow:auto;border-radius:18px 18px 0 0;padding:16px 16px calc(16px + env(safe-area-inset-bottom,0px));box-shadow:0 -10px 30px rgba(0,0,0,.15)}
      @media (min-width:700px){.mhp-shop-panel{border-radius:18px}}
      .mhp-shop-top{display:flex;justify-content:space-between;align-items:center}
      .mhp-shop-top h3{margin:0}
      .mhp-shop-close{border:0;background:#eef4f2;border-radius:50%;width:34px;height:34px;font-size:16px;cursor:pointer}
      .mhp-shop-weeks{display:flex;gap:8px;margin:12px 0}
      .mhp-shop-weeks button{flex:1;border:1px solid #c9e4da;background:#f3faf7;border-radius:12px;padding:8px;font-weight:700;cursor:pointer;color:inherit}
      .mhp-shop-weeks button small{display:block;font-weight:400;font-size:11.5px;opacity:.7;margin-top:2px}
      .mhp-shop-weeks button.is-on{background:#0f5f57;color:#fff;border-color:#0f5f57}
      .mhp-shop-opts{border:1px solid #e3ece8;border-radius:12px;padding:8px 10px;margin-bottom:10px}
      .mhp-shop-opts summary{cursor:pointer;font-weight:700;font-size:14px}
      .mhp-shop-opts summary span{font-weight:400;font-size:12px;opacity:.65}
      .mhp-shop-slot{padding:6px 0;border-top:1px solid #eef2f1}
      .mhp-shop-opt{display:flex;justify-content:space-between;align-items:center;gap:10px;font-size:13px;padding:3px 0}
      .mhp-step{display:inline-flex;align-items:center;gap:6px;flex:0 0 auto}
      .mhp-step button{width:28px;height:28px;border-radius:8px;border:1px solid #c9e4da;background:#f3faf7;font-size:16px;cursor:pointer;color:inherit}
      .mhp-step b{min-width:14px;text-align:center}
      .mhp-shop-sec h4{margin:14px 0 4px;font-size:14px}
      .mhp-shop-item{display:flex;align-items:center;gap:10px;padding:7px 2px;border-bottom:1px solid #f0f3f2;font-size:14.5px;cursor:pointer}
      .mhp-shop-item input{width:20px;height:20px;flex:0 0 auto}
      .mhp-shop-name{flex:1}
      .mhp-shop-q{font-weight:700;white-space:nowrap}
      .mhp-shop-item.is-checked .mhp-shop-name,.mhp-shop-item.is-checked .mhp-shop-q{text-decoration:line-through;opacity:.45}
      .mhp-shop-actions{display:flex;gap:8px;margin-top:12px;flex-wrap:wrap}
      .mhp-shop-hist{width:100%;margin:0 0 10px;padding:8px}
      .mhp-shop-filter{display:flex;gap:6px;margin:10px 0 4px;flex-wrap:wrap}
      .mhp-shop-filter button{border:1px solid #c9e4da;background:#fff;border-radius:999px;padding:6px 12px;font-size:13px;cursor:pointer;color:inherit}
      .mhp-shop-filter button.is-on{background:#0f5f57;border-color:#0f5f57;color:#fff;font-weight:700}
      .mhp-shop-help{margin:2px 0 4px}
      .mhp-shop-item label{display:flex;align-items:center;gap:10px;flex:1;cursor:pointer;min-width:0}
      .mhp-shop-name small{display:block;font-size:11px;opacity:.6;font-weight:400}
      .mhp-shop-q s{opacity:.5;font-weight:400;margin-right:4px}
      .mhp-shop-mini{flex:0 0 auto;width:30px;height:30px;border-radius:8px;border:1px solid #c9e4da;background:#f3faf7;cursor:pointer;color:inherit;font-size:14px}
      .mhp-shop-mini-sp{flex:0 0 30px}
      .mhp-shop-item.no-strike .mhp-shop-name,.mhp-shop-item.no-strike .mhp-shop-q{text-decoration:none;opacity:1}
      .mhp-shop-addx{width:100%;margin-top:12px;padding:9px}
      .mhp-shop-back{margin:10px 0}
      .mhp-shop-pastnote{font-size:13px;background:#fff7e6;border:1px solid #f1dcae;border-radius:10px;padding:8px 10px}
      .mhp-hist-row{display:flex;justify-content:space-between;align-items:center;gap:10px;padding:10px 2px;border-bottom:1px solid #eef2f1;font-size:14px}
      .mhp-hist-btns{display:flex;gap:6px;flex:0 0 auto}.mhp-hist-btns button{padding:6px 12px}
      .mhp-shop-empty{font-size:14px}`;
    document.head.appendChild(st);
  }

  /* ---- arranque ---- */
  function start() {
    injectCss(); injectDataPanel(); paint();
    if (typeof render === 'function' && !render.__mhp) {
      const orig = render;
      render = function () { const r = orig.apply(this, arguments); try { paint(); } catch (e) { } return r; };
      render.__mhp = true;
    }
    document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') paint(); });
    setInterval(() => { if (document.visibilityState === 'visible') { injectDataPanel(); paint(); } }, 60000);
    setTimeout(injectDataPanel, 1500);
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start); else start();
  window.MHPlan = { paint, getPlan, dayInfo };
})();
