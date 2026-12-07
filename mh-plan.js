/* MicroHealth · Plan nutricional: «Hoy toca» en Mi día
 * El plan se guarda en los datos de cada usuario (clave micro-health-nutrition-plan-v1),
 * así que se sincroniza con su cuenta y cada persona puede tener el suyo.
 * Apartado propio «Plan» en la barra inferior (el Golf pasa a estar dentro de Entrenar).
 * Se carga importando el PDF de la nutricionista (o un .json) desde Plan → Mi plan.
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
  let dayOpen = false;   // «Hoy toca» empieza plegado cada vez que se abre la app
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
    const short = t => { t = String(t || ''); return t.length > 42 ? t.slice(0, 40).trim() + '…' : t; };
    let html = `<button type="button" class="mhp-toggle" aria-expanded="${dayOpen}"><span class="mhp-chev">${dayOpen ? '▾' : '▸'}</span><h3>🍽️ Hoy toca <span class="mhp-sub">· semana ${info.week} · ${info.dayName}</span></h3></button>
      <div class="mhp-peek"${dayOpen ? ' hidden' : ''}><div>🍽️ ${esc(short(info.menu.comida.texto))}</div><div>🌙 ${esc(short(info.menu.cena.texto))}</div></div>
      <div class="mhp-body"${dayOpen ? '' : ' hidden'}><div class="mhp-head-btns mhp-head-btns2"><button type="button" class="set-add mhp-plan-open">📖 Ver plan</button><button type="button" class="set-add mhp-shop-open">🛒 Compra</button></div>`;
    if (plan.preEntreno) {
      const pe = plan.preEntreno, done = has(pe.tipo || 'desayuno', pe);
      html += `<div class="mhp-slot"><div class="mhp-label">🍌 Antes de entrenar <span class="mhp-note">${esc(pe.cuando || '')}</span></div>${rowItem(pe.tipo || 'desayuno', pe, { done })}</div>`;
    }
    for (const s of SLOTS) {
      let block = '';
      if (s.tipo === 'comida' || s.tipo === 'cena') {
        const it = info.menu[s.tipo];
        const alts = mealDishes(fecha, s.tipo).filter(d => d && d.source === 'plan' && String(d.text || '').trim() !== it.texto && !(plan.preEntreno && String(d.text || '').trim() === plan.preEntreno.texto));
        if (alts.length) {
          block = alts.map(d => rowItem(s.tipo, { texto: String(d.text || '').trim() }, { done: true })).join('') + `<div class="mhp-hint">En lugar de: ${esc(it.texto)}</div>`;
        } else block = rowItem(s.tipo, it, { done: has(s.tipo, it) });
        block += `<button type="button" class="mhp-alt-btn" data-alt="${s.tipo}">🔄 Alternativas</button>`;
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
    html += `<p class="mhp-foot">Las calorías y proteínas son aproximadas, calculadas con las raciones del plan. Si cambias algo, edítalo después en Comidas.</p></div>`;
    const openOpts = [...box.querySelectorAll('details.mhp-opts')].map(d => d.open);
    box.innerHTML = html;
    box.querySelectorAll('details.mhp-opts').forEach((d, i) => { if (openOpts[i]) d.open = true; });
  }
  document.addEventListener('click', ev => {
    const tg = ev.target.closest && ev.target.closest('#mhPlanDay .mhp-toggle');
    if (tg) {
      dayOpen = !dayOpen; const box = document.getElementById('mhPlanDay');
      tg.setAttribute('aria-expanded', dayOpen); tg.querySelector('.mhp-chev').textContent = dayOpen ? '▾' : '▸';
      box.querySelector('.mhp-body').hidden = !dayOpen; box.querySelector('.mhp-peek').hidden = dayOpen; return;
    }
    if (ev.target.closest && ev.target.closest('.mhp-shop-open')) { openShop(); return; }
    if (ev.target.closest && ev.target.closest('.mhp-plan-open')) { openPlan('semana'); return; }
    const ab = ev.target.closest && ev.target.closest('.mhp-alt-btn'); if (ab) { openAlt(ab.dataset.alt); return; }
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
  function openShop(view) {
    const plan = getPlan(); if (!plan) return;
    const thisMon = mondayOf(todayIso());
    shopState = shopState || { monday: thisMon };
    shopState.view = view === 'history' ? 'history' : 'list';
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

  /* =====================================================================
   * APARTADO «PLAN» (sustituye a la pestaña Golf; el Golf pasa a Entrenar)
   * ===================================================================== */
  const PAGE_TABS = [
    ['semana', '📅 Semana'], ['fuera', '🍱 Comer fuera'], ['super', '🛍️ Súper'], ['intercambios', '🔁 Intercambios'],
    ['recetas', '👩‍🍳 Recetas'], ['pautas', '📌 Pautas'], ['compra', '🛒 Compra'], ['miplan', '⚙️ Mi plan']
  ];
  const pageState = { tab: 'semana', wk: 0, calc: { toma: 'comida', g: 0, a: 0, b: 1, f: 1 } };
  try { const t = localStorage.getItem('mhp-plan-tab'); if (t && PAGE_TABS.some(x => x[0] === t)) pageState.tab = t; } catch (e) { }
  const guiaOf = plan => (plan && plan.guia && typeof plan.guia === 'object') ? plan.guia : {};
  function tabHasData(plan, t) {
    const g = guiaOf(plan);
    if (t === 'fuera') return !!(g.restaurantes && ((g.restaurantes.locales || []).length || (g.restaurantes.montar || []).length));
    if (t === 'super') return !!(g.super && (g.super.productos || []).length);
    if (t === 'intercambios') return !!(g.intercambios && (g.intercambios.grupos || []).some(x => (x.items || []).length));
    if (t === 'recetas') return !!(g.recetas || []).length;
    if (t === 'pautas') return !!((g.pautas || []).length || (g.estructura || []).length || (g.objetivos || []).length);
    return true;
  }
  const hasGuide = plan => ['fuera', 'super', 'intercambios', 'recetas', 'pautas'].some(t => tabHasData(plan, t));

  function ensureSection() {
    let sec = document.getElementById('plan');
    if (sec) return sec;
    const main = document.querySelector('main') || (document.getElementById('entreno') || {}).parentNode;
    if (!main) return null;
    sec = document.createElement('section'); sec.id = 'plan'; sec.setAttribute('aria-label', 'Plan nutricional');
    sec.innerHTML = '<div id="mhpPage" class="mhp-page"></div>';
    main.appendChild(sec);
    sec.addEventListener('click', onPageClick);
    sec.addEventListener('change', onPageChange);
    return sec;
  }
  function selectTab(name) {
    document.querySelectorAll('#mh23-tabs button').forEach(b => b.classList.toggle('mh23-selected', b.dataset.mh23 === name));
  }
  function openPlan(tab) {
    const sec = ensureSection(); if (!sec) return;
    if (tab) pageState.tab = tab;
    const sheet = document.getElementById('mh23-sheet'); if (sheet) sheet.hidden = true;
    document.querySelectorAll('main > section').forEach(s => s.classList.remove('active'));
    document.querySelectorAll('nav button[data-sec]').forEach(b => b.classList.remove('active'));
    sec.classList.add('active');
    selectTab('plan');
    renderPage();
    try { window.scrollTo({ top: 0, behavior: 'smooth' }); } catch (e) { window.scrollTo(0, 0); }
  }

  /* ---- barra inferior: Golf → Plan, y botón de Golf dentro de Entrenar ---- */
  function hookNav() {
    const gb = document.querySelector('#mh23-tabs button[data-mh23="golf"]');
    if (gb) { gb.dataset.mh23 = 'plan'; gb.innerHTML = '<span>🥗</span>Plan'; gb.setAttribute('aria-label', 'Plan nutricional'); }
    if (typeof window.mh23Open === 'function' && !window.mh23Open.__mhp) {
      const orig = window.mh23Open;
      window.mh23Open = function (which) {
        if (which === 'plan') { openPlan(); return; }
        const r = orig.apply(this, arguments);
        if (which === 'golf') selectTab('entreno');
        return r;
      };
      window.mh23Open.__mhp = true;
    }
    ensureSection();
    const ent = document.getElementById('entreno');
    if (ent && !document.getElementById('mhpGolfLink')) {
      const b = document.createElement('button');
      b.type = 'button'; b.id = 'mhpGolfLink'; b.className = 'mhp-golf-link';
      b.innerHTML = '<span class="mhp-golf-ico">⛳</span><span><b>Golf</b><small>Partidas, campos y tarjetas</small></span><span class="mhp-golf-go">›</span>';
      ent.insertBefore(b, ent.firstChild);
    }
    const golf = document.getElementById('golf');
    if (golf && !document.getElementById('mhpGolfBack')) {
      const b = document.createElement('button');
      b.type = 'button'; b.id = 'mhpGolfBack'; b.className = 'set-add mhp-golf-back'; b.textContent = '← Volver a Entrenar';
      golf.insertBefore(b, golf.firstChild);
    }
  }
  function goGolf() {
    if (typeof window.mh23Open === 'function') window.mh23Open('golf');
    else { const n = document.querySelector('nav button[data-sec="golf"]'); if (n) n.click(); }
    selectTab('entreno');
  }
  function goEntreno() {
    if (typeof window.mh23Open === 'function') window.mh23Open('entreno');
    else { const n = document.querySelector('nav button[data-sec="entreno"]'); if (n) n.click(); }
    selectTab('entreno');
  }
  document.addEventListener('click', ev => {
    if (!ev.target.closest) return;
    if (ev.target.closest('#mhpGolfLink')) { goGolf(); try { window.scrollTo({ top: 0, behavior: 'smooth' }); } catch (e) { } return; }
    if (ev.target.closest('#mhpGolfBack')) { goEntreno(); return; }
    // si alguna otra parte de la app abre el Golf, la pestaña marcada es Entrenar
    setTimeout(() => { const g = document.getElementById('golf'); if (g && g.classList.contains('active')) selectTab('entreno'); }, 0);
  });

  /* ---- pintar el apartado ---- */
  const card = (title, body, cls) => `<div class="mhp-box${cls ? ' ' + cls : ''}">${title ? `<h4>${title}</h4>` : ''}${body}</div>`;
  const noGuide = '<p class="mhp-empty">Tu plan no trae esta parte. Si el PDF de tu nutricionista la tiene, ve a <button type="button" class="mhp-link" data-tab="miplan">Mi plan</button> y pulsa «Leer guías del PDF».</p>';
  function renderPage() {
    const root = document.getElementById('mhpPage'); if (!root) return;
    const plan = getPlan();
    let h = `<div class="mhp-page-head"><h2>🥗 Plan nutricional</h2><p class="mhp-note">${plan ? esc(plan.nombre || 'Tu plan') : 'Aquí verás el plan de tu nutricionista: menú, comer fuera, intercambios, recetas y lista de la compra.'}</p></div>`;
    if (!plan) {
      root.innerHTML = h + card('Carga tu plan', importHtml(null));
      bindImport(root); return;
    }
    const tabs = PAGE_TABS.filter(([t]) => tabHasData(plan, t));
    if (!tabs.some(x => x[0] === pageState.tab)) pageState.tab = 'semana';
    h += `<div class="mhp-tabs" role="tablist">${tabs.map(([t, l]) => `<button type="button" role="tab" data-tab="${t}" class="${t === pageState.tab ? 'is-on' : ''}">${l}</button>`).join('')}</div>`;
    const g = guiaOf(plan), t = pageState.tab;
    let body = '';
    if (t === 'semana') body = pageSemana(plan);
    else if (t === 'fuera') body = pageFuera(g);
    else if (t === 'super') body = pageSuper(g);
    else if (t === 'intercambios') body = pageInter(g);
    else if (t === 'recetas') body = pageRecetas(g);
    else if (t === 'pautas') body = pagePautas(plan, g);
    else if (t === 'compra') body = pageCompra(plan);
    else body = card('Tu plan', importHtml(plan));
    root.innerHTML = h + `<div class="mhp-page-body">${body}</div>`;
    const on = root.querySelector('.mhp-tabs .is-on'); if (on && on.scrollIntoView) try { on.scrollIntoView({ block: 'nearest', inline: 'center' }); } catch (e) { }
    if (t === 'miplan') bindImport(root);
    if (t === 'intercambios') renderCalc();
  }

  function pageSemana(plan) {
    const tIso = todayIso(), mon = isoAdd(mondayOf(tIso), pageState.wk * 7), info0 = dayInfo(plan, mon);
    const lbl = pageState.wk === 0 ? 'Esta semana' : pageState.wk === 1 ? 'Próxima semana' : pageState.wk === -1 ? 'Semana pasada' : (pageState.wk > 0 ? 'Dentro de ' + pageState.wk + ' semanas' : 'Hace ' + (-pageState.wk) + ' semanas');
    let h = `<div class="mhp-weeknav"><button type="button" class="mhp-wk" data-wk="-1" aria-label="Semana anterior">‹</button>
      <div><b>${lbl}</b><small>Semana ${info0.week} del ciclo · ${fmtDate(mon)} – ${fmtDate(isoAdd(mon, 6))}</small></div>
      <button type="button" class="mhp-wk" data-wk="1" aria-label="Semana siguiente">›</button></div>`;
    if (pageState.wk !== 0) h += `<button type="button" class="mhp-link mhp-wk-today" data-wk="0">Volver a esta semana</button>`;
    for (let i = 0; i < 7; i++) {
      const iso = isoAdd(mon, i), d = dayInfo(plan, iso), isT = iso === tIso;
      const dish = (it, tipo) => `<div class="mhp-day-row"><span class="mhp-day-k">${tipo === 'comida' ? '🍽️ Comida' : '🌙 Cena'}</span><span>${esc(it.texto)}${isFuera(it) ? ' <span class="mhp-badge">fuera</span>' : ''}${it.nota ? `<span class="mhp-note"> · ${esc(it.nota)}</span>` : ''}</span></div>`;
      h += `<div class="mhp-day${isT ? ' is-today' : ''}"><div class="mhp-day-h">${d.dayName.charAt(0).toUpperCase() + d.dayName.slice(1)} ${fmtDate(iso)}${isT ? ' <span class="mhp-badge mhp-badge-on">hoy</span>' : ''}</div>${dish(d.menu.comida, 'comida')}${dish(d.menu.cena, 'cena')}</div>`;
    }
    const optHtml = [['desayuno', '☕ Desayuno'], ['almuerzo', '🍎 Media mañana'], ['merienda', '🥪 Merienda']].map(([k, l]) => {
      const list = plan.opciones[k] || []; if (!list.length) return '';
      return `<div class="mhp-optgrp"><b>${l}</b><ul>${list.map(o => `<li>${esc(o.texto)}${o.nota ? `<span class="mhp-note"> · ${esc(o.nota)}</span>` : ''}</li>`).join('')}</ul>${plan.notas && plan.notas[k] ? `<div class="mhp-hint">${esc(plan.notas[k])}</div>` : ''}</div>`;
    }).join('');
    h += `<details class="mhp-box mhp-fold"><summary>Desayunos, medias mañanas y meriendas <span class="mhp-note">(a elegir cada día)</span></summary>${plan.preEntreno ? `<div class="mhp-optgrp"><b>🍌 Antes de entrenar</b><ul><li>${esc(plan.preEntreno.texto)}${plan.preEntreno.cuando ? `<span class="mhp-note"> · ${esc(plan.preEntreno.cuando)}</span>` : ''}</li></ul></div>` : ''}${optHtml}</details>`;
    if ((plan.aversiones || []).length) h += `<p class="mhp-note">Sin: ${plan.aversiones.map(esc).join(', ')}.</p>`;
    return h;
  }
  const mapsLink = (n, d) => 'https://www.google.com/maps/search/?api=1&query=' + encodeURIComponent(n + ' ' + (d || '') + ' Valencia');
  function pageFuera(g) {
    const R = g.restaurantes || {}; if (!tabHasData(getPlan(), 'fuera')) return noGuide;
    let h = R.intro ? `<p class="mhp-intro">${esc(R.intro)}</p>` : '';
    if ((R.montar || []).length) h += card('🥗 Cómo montar el poke o el bowl', `<ol class="mhp-steps">${R.montar.map(m => `<li><b>${esc(m.paso)}.</b> ${esc(m.texto)}</li>`).join('')}</ol>`);
    for (const l of (R.locales || [])) {
      h += card(`${esc(l.nombre)}`, `${l.direccion ? `<a class="mhp-addr" href="${mapsLink(l.nombre, l.direccion)}" target="_blank" rel="noopener">📍 ${esc(l.direccion)}</a>` : ''}
        ${l.pedir ? `<p class="mhp-ok"><b>✅ Pedir:</b> ${esc(l.pedir)}</p>` : ''}${l.evitar ? `<p class="mhp-no"><b>✋ Evitar:</b> ${esc(l.evitar)}</p>` : ''}`);
    }
    return h;
  }
  function pageSuper(g) {
    const S = g.super || {}; if (!tabHasData(getPlan(), 'super')) return noGuide;
    return (S.intro ? `<p class="mhp-intro">${esc(S.intro)}</p>` : '') + S.productos.map(p => card(esc(p.producto), `<p>${esc(p.uso)}</p>`)).join('');
  }

  /* intercambios + calculadora */
  function scaleQty(txt, f) {
    if (!txt || f === 1) return txt || '';
    return String(txt).replace(/\d+(?:[.,]\d+)?/g, m => {
      let v = parseFloat(m.replace(',', '.')) * f;
      v = v >= 20 ? Math.round(v / 5) * 5 : Math.round(v * 2) / 2;
      return String(v).replace('.', ',');
    });
  }
  function calcGroups() {
    const plan = getPlan(), G = (guiaOf(plan).intercambios || {}).grupos || [];
    return G.filter(x => (x.items || []).length);
  }
  function pageInter(g) {
    const I = g.intercambios || {}; if (!tabHasData(getPlan(), 'intercambios')) return noGuide;
    const G = calcGroups();
    let h = `<div class="mhp-box mhp-calc"><h4>🧮 Calculadora de intercambios</h4><p class="mhp-note">Elige lo que pone tu plan y por qué lo quieres cambiar.</p><div id="mhpCalc"></div></div>`;
    if (I.nota) h += `<p class="mhp-intro">${esc(I.nota)}</p>`;
    for (const grp of (I.grupos || [])) {
      const items = grp.items || [], cena = !grp.solo && items.some(x => x.cena);
      h += card(esc(grp.nombre), (items.length ? `<table class="mhp-table"><thead><tr><th>Alimento</th><th>Comida</th>${cena ? '<th>Cena</th>' : ''}</tr></thead><tbody>${items.map(x => `<tr><td>${esc(x.alimento)}</td><td>${esc(x.comida)}</td>${cena ? `<td>${esc(x.cena || '—')}</td>` : ''}</tr>`).join('')}</tbody></table>` : '') + (grp.nota ? `<p class="mhp-hint">${esc(grp.nota)}</p>` : ''));
    }
    return h;
  }
  function renderCalc() {
    const box = document.getElementById('mhpCalc'); if (!box) return;
    const G = calcGroups(); if (!G.length) { box.innerHTML = ''; return; }
    const c = pageState.calc;
    if (c.g >= G.length) c.g = 0;
    const grp = G[c.g], items = grp.items;
    const cenaOk = !grp.solo && items.some(x => x.cena);
    if (!cenaOk) c.toma = 'comida';
    if (c.a >= items.length) c.a = 0; if (c.b >= items.length) c.b = Math.min(1, items.length - 1);
    const qty = it => (c.toma === 'cena' ? it.cena : it.comida) || it.comida || '';
    const opt = (sel) => items.map((it, i) => `<option value="${i}"${i === sel ? ' selected' : ''}>${esc(it.alimento)}</option>`).join('');
    const A = items[c.a], B = items[c.b];
    box.innerHTML = `<div class="mhp-calc-grid">
      <label>Grupo<select data-calc="g">${G.map((x, i) => `<option value="${i}"${i === c.g ? ' selected' : ''}>${esc(x.nombre)}</option>`).join('')}</select></label>
      <label>Toma<select data-calc="toma"><option value="comida"${c.toma === 'comida' ? ' selected' : ''}>Comida</option>${cenaOk ? `<option value="cena"${c.toma === 'cena' ? ' selected' : ''}>Cena</option>` : ''}</select></label>
      <label class="mhp-wide">En mi plan pone<select data-calc="a">${opt(c.a)}</select></label>
      <label class="mhp-wide">Lo cambio por<select data-calc="b">${opt(c.b)}</select></label>
      <label>Raciones<select data-calc="f">${[[0.5, '½'], [1, '1'], [1.5, '1½'], [2, '2']].map(([v, l]) => `<option value="${v}"${v === c.f ? ' selected' : ''}>${l}</option>`).join('')}</select></label>
    </div>
    <div class="mhp-calc-res"><span>${esc(scaleQty(qty(A), c.f))} de ${esc(A.alimento.toLowerCase())}</span><b>⇄</b><span><strong>${esc(scaleQty(qty(B), c.f))}</strong> de ${esc(B.alimento.toLowerCase())}</span></div>
    ${grp.solo === 'comida' ? '<p class="mhp-hint">Este grupo solo va en la comida: en la cena no se toman hidratos.</p>' : ''}`;
  }
  function pageRecetas(g) {
    if (!tabHasData(getPlan(), 'recetas')) return noGuide;
    const tipoL = { comida: 'Comida', cena: 'Cena', otro: '' };
    return g.recetas.map(r => `<details class="mhp-box mhp-fold"><summary>${esc(r.titulo)}${tipoL[r.tipo] ? ` <span class="mhp-badge">${tipoL[r.tipo]}</span>` : ''}</summary>
      ${r.ingredientes ? `<p><b>Ingredientes:</b> ${esc(r.ingredientes)}</p>` : ''}${(r.pasos || []).length ? `<ol class="mhp-steps">${r.pasos.map(p => `<li>${esc(p)}</li>`).join('')}</ol>` : ''}</details>`).join('')
      + '<p class="mhp-note">Las cantidades de cada ingrediente son las de tus raciones (mira Intercambios).</p>';
  }
  function pagePautas(plan, g) {
    if (!tabHasData(plan, 'pautas')) return noGuide;
    let h = '';
    if ((g.objetivos || []).length) h += card('🎯 Objetivos', `<ul>${g.objetivos.map(o => `<li>${esc(o)}</li>`).join('')}</ul>`);
    if ((g.estructura || []).length) h += card('🍽️ Cómo es cada toma', g.estructura.map(x => `<p><b>${esc(x.titulo)}:</b> ${esc(x.texto)}</p>`).join(''));
    if ((g.pautas || []).length) h += card('📌 Pautas generales', g.pautas.map(x => `<p><b>${esc(x.titulo)}.</b> ${esc(x.texto)}</p>`).join(''));
    return h;
  }
  function pageCompra(plan) {
    const mon = mondayOf(todayIso()), w = loadShop()[mon];
    let st = 'Aún no has preparado la lista de esta semana.';
    if (w && w.snap) { const total = w.snap.length, done = (w.checked || []).length; st = done + ' de ' + total + ' productos comprados esta semana.'; }
    return card('🛒 Lista de la compra', `<p>${esc(st)}</p><p class="mhp-note">Se prepara con el menú de la semana y las opciones que sueles elegir. Puedes ajustarla, marcar lo comprado y anotar lo que compras de verdad.</p>
      <div class="mhp-data-actions"><button type="button" class="primary-small" data-shop="list">Abrir la lista</button><button type="button" class="set-add" data-shop="history">🗂️ Historial (12 semanas)</button></div>`);
  }

  function onPageClick(ev) {
    const t = ev.target.closest('[data-tab]');
    if (t) { pageState.tab = t.dataset.tab; try { localStorage.setItem('mhp-plan-tab', pageState.tab); } catch (e) { } renderPage(); return; }
    const wk = ev.target.closest('[data-wk]');
    if (wk) { const d = Number(wk.dataset.wk); pageState.wk = d === 0 ? 0 : Math.max(-8, Math.min(8, pageState.wk + d)); renderPage(); return; }
    const sh = ev.target.closest('[data-shop]'); if (sh) { openShop(sh.dataset.shop); return; }
  }
  function onPageChange(ev) {
    const s = ev.target.closest('[data-calc]'); if (!s) return;
    const k = s.dataset.calc, c = pageState.calc;
    if (k === 'toma') c.toma = s.value; else if (k === 'f') c.f = Number(s.value) || 1;
    else { c[k] = Number(s.value) || 0; if (k === 'g') { c.a = 0; c.b = 1; } }
    renderCalc();
  }

  /* ---- Mi plan: importar / guías / quitar ---- */
  function importHtml(plan) {
    const g = plan && hasGuide(plan);
    return `<p id="mhPlanDataInfo" class="mhp-note">${plan ? esc(plan.nombre || 'Plan cargado') + ' · ciclo de ' + plan.ciclo.length + ' semana' + (plan.ciclo.length > 1 ? 's' : '') + ' desde el ' + plan.inicio.split('-').reverse().join('/') + (g ? ' · con guías' : '') : 'No tienes ningún plan cargado. Sube el PDF que te dio tu nutricionista y la IA lo pasará a la app.'}</p>
      <div class="mhp-data-actions">
        <label class="primary-small mhp-import">${plan ? 'Importar un PDF nuevo' : 'Importar PDF de mi nutricionista'}<input type="file" id="mhPlanPdf" accept=".pdf,application/pdf" hidden></label>
        ${plan ? `<label class="set-add mhp-import">${g ? 'Volver a leer las guías del PDF' : 'Leer guías del PDF'}<input type="file" id="mhPlanGuidePdf" accept=".pdf,application/pdf" hidden></label>` : ''}
        <label class="set-add mhp-import">Importar archivo .json<input type="file" id="mhPlanFile" accept=".json,application/json" hidden></label>
        ${plan ? '<button type="button" class="set-add" id="mhPlanRemove">Quitar plan</button>' : ''}
      </div>
      <p id="mhPlanPdfStatus" class="mhp-status"></p>
      <div id="mhPlanReview"></div>
      <p class="mhp-note">Al importar el PDF, la IA lee el menú y las guías: cuenta como dos consultas de IA.</p>
      ${plan && !g ? '<p class="mhp-note">Las guías (comer fuera, súper, intercambios, recetas y pautas) se leen del mismo PDF con «Leer guías del PDF».</p>' : ''}`;
  }
  const aiBase = () => window.MHPLAN_AI_URL || (typeof getAiBackendUrl === 'function' ? getAiBackendUrl() : 'https://mi-evolucion-foof-ai.miguel-ferrer.workers.dev');
  const readDataUrl = f => new Promise((ok, ko) => { const r = new FileReader(); r.onload = () => ok(String(r.result).replace(/^data:[^;]*;/, 'data:application/pdf;')); r.onerror = () => ko(r.error); r.readAsDataURL(f); });
  async function aiPost(path, dataUrl) {
    const resp = await fetch(aiBase() + path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ pdfDataUrl: dataUrl }) });
    const out = await resp.json().catch(() => ({}));
    if (!resp.ok) throw new Error(out.error || ('Error ' + resp.status));
    return out;
  }
  const refreshAll = () => { paint(); if (document.getElementById('plan') && document.getElementById('plan').classList.contains('active')) renderPage(); };
  function bindImport(root) {
    const say = t => { const el = root.querySelector('#mhPlanPdfStatus'); if (el) el.textContent = t; };
    const f1 = root.querySelector('#mhPlanFile');
    if (f1) f1.addEventListener('change', async ev => {
      const f = ev.target.files && ev.target.files[0]; ev.target.value = '';
      if (!f) return;
      try {
        const p = JSON.parse(await f.text());
        if (!validPlan(p)) throw new Error('formato');
        localStorage.setItem(PLAN_KEY, JSON.stringify(p));
        pageState.tab = 'semana'; refreshAll();
        alert('Plan cargado. Lo verás aquí y en Mi día, en «Hoy toca».');
      } catch (e) { alert('Ese archivo no es un plan nutricional válido para MicroHealth.'); }
    });
    const f2 = root.querySelector('#mhPlanPdf');
    if (f2) f2.addEventListener('change', async ev => {
      const f = ev.target.files && ev.target.files[0]; ev.target.value = '';
      if (!f) return;
      if (f.size > 10 * 1024 * 1024) { say('El PDF es demasiado grande (máximo 10 MB).'); return; }
      const box = root.querySelector('#mhPlanReview'); if (box) box.innerHTML = '';
      try {
        say('⏳ Leyendo el plan con la IA… puede tardar uno o dos minutos. No cierres la app.');
        const dataUrl = await readDataUrl(f);
        const [outPlan, outGuide] = await Promise.all([aiPost('/parse-nutrition-plan', dataUrl), aiPost('/parse-nutrition-guide', dataUrl).catch(() => null)]);
        if (!outPlan.plan) throw new Error('La IA no devolvió el plan.');
        const plan = outPlan.plan;
        if (outGuide && outGuide.guia) plan.guia = outGuide.guia;
        say('');
        showReview(root, plan);
      } catch (e) { say('❌ No se pudo importar el plan: ' + (e && e.message ? e.message : e)); }
    });
    const f3 = root.querySelector('#mhPlanGuidePdf');
    if (f3) f3.addEventListener('change', async ev => {
      const f = ev.target.files && ev.target.files[0]; ev.target.value = '';
      if (!f) return;
      if (f.size > 10 * 1024 * 1024) { say('El PDF es demasiado grande (máximo 10 MB).'); return; }
      try {
        say('⏳ Leyendo las guías con la IA… Tu menú no cambia.');
        const out = await aiPost('/parse-nutrition-guide', await readDataUrl(f));
        const plan = getPlan(); if (!plan || !out.guia) throw new Error('No se pudieron leer.');
        plan.guia = out.guia; localStorage.setItem(PLAN_KEY, JSON.stringify(plan));
        refreshAll();
        const st = document.querySelector('#mhPlanPdfStatus');
        if (st) st.textContent = hasGuide(plan) ? '✅ Guías guardadas. Las tienes en las pestañas de arriba.' : 'El PDF no parece tener guías aparte del menú.';
      } catch (e) { say('❌ No se pudieron leer las guías: ' + (e && e.message ? e.message : e)); }
    });
    const rm = root.querySelector('#mhPlanRemove');
    if (rm) rm.addEventListener('click', () => {
      if (!confirm('¿Quitar el plan nutricional? Lo que ya registraste en Comidas no se borra.')) return;
      localStorage.removeItem(PLAN_KEY); refreshAll();
    });
  }
  /* Revisión del plan leído, dentro de la página (sin ventanas emergentes, que algunos navegadores bloquean) */
  function showReview(root, plan) {
    const box = root.querySelector('#mhPlanReview'); if (!box) return;
    const n = plan.ciclo.length, lunes = plan.menus[plan.ciclo[0]][1] || plan.menus[plan.ciclo[0]]['1'];
    const opts = ['desayuno', 'almuerzo', 'merienda'].map(k => (plan.opciones[k] || []).length), gd = plan.guia || {};
    let week = 1;
    box.innerHTML = `<div class="mhp-review">
      <h4>✅ Plan leído: ${esc(plan.nombre || 'Plan nutricional')}</h4>
      <ul>
        <li>Ciclo de ${n} semana${n > 1 ? 's' : ''}</li>
        <li>Opciones: ${opts[0]} de desayuno, ${opts[1]} de media mañana y ${opts[2]} de merienda</li>
        <li>Ejemplo, lunes: ${esc(lunes.comida.texto)} / ${esc(lunes.cena.texto)}</li>
        <li>${plan.guia ? 'Guías: ' + ((gd.restaurantes || {}).locales || []).length + ' restaurantes, ' + ((gd.super || {}).productos || []).length + ' productos de súper, ' + (gd.recetas || []).length + ' recetas' : 'No se pudieron leer las guías (podrás intentarlo luego con «Leer guías del PDF»)'}</li>
      </ul>
      ${n > 1 ? `<p><b>¿Qué semana del ciclo estás haciendo esta semana?</b></p><div class="mhp-weekpick">${Array.from({ length: n }, (_, i) => `<button type="button" data-wpick="${i + 1}" class="${i === 0 ? 'is-on' : ''}">Semana ${i + 1}</button>`).join('')}</div><p class="mhp-note">Si empiezas el plan ahora, es la semana 1.</p>` : ''}
      <div class="mhp-data-actions"><button type="button" class="primary-small" data-rsave>Guardar plan</button><button type="button" class="set-add" data-rcancel>Descartar</button></div>
      ${getPlan() ? '<p class="mhp-note">Sustituirá al plan que tienes ahora.</p>' : ''}
    </div>`;
    box.onclick = ev => {
      const w = ev.target.closest('[data-wpick]');
      if (w) { week = Number(w.dataset.wpick); box.querySelectorAll('[data-wpick]').forEach(b => b.classList.toggle('is-on', b === w)); return; }
      if (ev.target.closest('[data-rcancel]')) { box.innerHTML = ''; const st = root.querySelector('#mhPlanPdfStatus'); if (st) st.textContent = 'No se ha guardado.'; return; }
      if (ev.target.closest('[data-rsave]')) {
        const t = Date.parse(todayIso() + 'T12:00:00Z'), dow = (new Date(t).getUTCDay() + 6) % 7;   // 0 = lunes
        plan.inicio = new Date(t - (dow + (week - 1) * 7) * 86400000).toISOString().slice(0, 10);
        if (!validPlan(plan)) { const st = root.querySelector('#mhPlanPdfStatus'); if (st) st.textContent = '❌ El plan leído no está completo. Prueba a importarlo otra vez.'; return; }
        localStorage.setItem(PLAN_KEY, JSON.stringify(plan));
        pageState.tab = 'semana'; refreshAll();
      }
    };
  }
  /* En Datos queda un acceso directo, por si alguien lo busca allí */
  function injectDataPanel() {
    if (document.getElementById('mhPlanData')) return;
    const after = document.getElementById('mh2Account');
    if (!after || !after.parentNode) return;
    const d = document.createElement('details');
    d.id = 'mhPlanData'; d.className = 'data-edit-details';
    d.innerHTML = `<summary>Plan nutricional</summary><div class="data-edit-body mhp-data"><p class="mhp-note">El plan de tu nutricionista tiene ahora su propio apartado, «Plan», en la barra de abajo.</p><button type="button" class="primary-small mhp-goplan">Ir a Plan → Mi plan</button></div>`;
    after.parentNode.insertBefore(d, after.nextSibling);
    d.querySelector('.mhp-goplan').addEventListener('click', () => openPlan('miplan'));
  }

  /* ---- Alternativas para la comida o la cena de hoy ---- */
  function openAlt(tipo) {
    const plan = getPlan(); if (!plan || !appReady()) return;
    const fecha = todayIso(), info = dayInfo(plan, fecha), planned = info.menu[tipo], g = guiaOf(plan);
    const alts = []; // {grp, texto, sub, est}
    const mon = mondayOf(fecha);
    const seen = new Set([planned.texto]);
    for (let i = 0; i < 7; i++) {
      const d = dayInfo(plan, isoAdd(mon, i)), it = d.menu[tipo];
      if (!it || isFuera(it) || seen.has(it.texto)) continue; seen.add(it.texto);
      alts.push({ grp: 'dia', texto: it.texto, sub: 'El del ' + d.dayName, est: it.est, nota: it.nota });
    }
    if (tipo === 'comida') {
      for (const l of ((g.restaurantes || {}).locales || [])) alts.push({ grp: 'fuera', texto: 'Comida fuera · ' + l.nombre, sub: l.pedir, est: planned.est });
      for (const p of ((g.super || {}).productos || [])) alts.push({ grp: 'super', texto: 'Súper · ' + p.producto, sub: p.uso, est: planned.est });
    } else {
      alts.push({ grp: 'fuera', texto: 'Cena fuera · proteína a la plancha + verdura', sub: 'Pescado, carne o huevos a la plancha con verdura o ensalada. Sin pan, patata ni arroz. Salsas aparte.', est: planned.est });
    }
    altState = { tipo, planned, alts };
    let ov = document.getElementById('mhpAlt');
    if (!ov) {
      ov = document.createElement('div'); ov.id = 'mhpAlt'; ov.className = 'mhp-shop';
      ov.addEventListener('click', ev => {
        if (ev.target === ov || ev.target.closest('.mhp-shop-close')) { ov.remove(); return; }
        const tb = ev.target.closest('[data-gotab]'); if (tb) { ov.remove(); openPlan(tb.dataset.gotab); return; }
        const b = ev.target.closest('[data-altreg]'); if (!b || !altState) return;
        const a = altState.alts[Number(b.dataset.altreg)]; if (!a) return;
        const fe = todayIso();
        const current = mealDishes(fe, altState.tipo).filter(d => d && d.source === 'plan' && !(plan.preEntreno && String(d.text || '').trim() === plan.preEntreno.texto));
        current.forEach(d => unregister(altState.tipo, { texto: String(d.text || '').trim() }));
        register(altState.tipo, { texto: a.texto, est: a.est });
        ov.remove();
      });
      document.body.appendChild(ov);
    }
    const grp = (key, title) => {
      const list = alts.map((a, i) => [a, i]).filter(([a]) => a.grp === key); if (!list.length) return '';
      return `<div class="mhp-shop-sec"><h4>${title}</h4>${list.map(([a, i]) => `<div class="mhp-alt-item"><div><b>${esc(a.texto.replace(/^(Comida fuera|Súper) · /, ''))}</b>${a.sub ? `<small>${esc(a.sub)}</small>` : ''}</div><button type="button" class="primary-small" data-altreg="${i}">Registrar</button></div>`).join('')}</div>`;
    };
    ov.innerHTML = `<div class="mhp-shop-panel" role="dialog" aria-label="Alternativas">
      <div class="mhp-shop-top"><h3>🔄 Alternativas · ${tipo === 'comida' ? 'comida' : 'cena'}</h3><button type="button" class="mhp-shop-close" aria-label="Cerrar">✕</button></div>
      <p class="mhp-note">Hoy toca: <b>${esc(planned.texto)}</b>. Si eliges otra cosa, se registra en Comidas en su lugar.</p>
      ${grp('dia', '📅 Cambiar por otro día de esta semana')}
      ${grp('fuera', tipo === 'comida' ? '🍱 Comer fuera' : '🍽️ Cenar fuera')}
      ${grp('super', '🛍️ Del súper')}
      <div class="mhp-data-actions mhp-alt-foot">${tabHasData(plan, 'intercambios') ? '<button type="button" class="set-add" data-gotab="intercambios">🔁 Cambiar solo un ingrediente</button>' : ''}${tabHasData(plan, 'fuera') ? '<button type="button" class="set-add" data-gotab="fuera">🥗 Cómo pedir fuera</button>' : ''}</div>
      <p class="mhp-foot">Las calorías de las alternativas de fuera y del súper se apuntan iguales a las del plato del plan (aproximadas). Puedes corregirlas en Comidas.</p></div>`;
  }
  let altState = null;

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
      .mhp-shop-empty{font-size:14px}
      .mhp-head-btns{display:flex;gap:6px;flex-wrap:wrap}
      .mhp-status{font-size:13.5px;font-weight:600;margin:8px 0 0}
      .mhp-status:empty{display:none}
      .mhp-review{border:2px solid #0f5f57;border-radius:14px;padding:10px 12px;margin:10px 0;background:#f3faf7;font-size:13.5px}
      .mhp-review h4{margin:0 0 4px}
      .mhp-review ul{margin:4px 0 8px;padding-left:18px}
      .mhp-weekpick{display:flex;gap:6px;flex-wrap:wrap;margin:6px 0}
      .mhp-weekpick button{border:1px solid #c9e4da;background:#fff;border-radius:999px;padding:7px 13px;cursor:pointer;color:inherit;font:inherit}
      .mhp-weekpick button.is-on{background:#0f5f57;border-color:#0f5f57;color:#fff;font-weight:700}
      .mhp-toggle{display:flex;align-items:center;gap:8px;width:100%;background:none;border:0;padding:0;margin:0;text-align:left;cursor:pointer;color:inherit;font:inherit}
      .mhp-toggle h3{margin:0}
      .mhp-chev{font-size:14px;opacity:.6;width:12px}
      .mhp-peek{font-size:13px;opacity:.75;margin:6px 0 0 20px;line-height:1.45}
      .mhp-peek div{white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
      .mhp-head-btns2{margin:10px 0 4px}
      .mhp-alt-btn{border:0;background:none;color:#0f5f57;font-weight:700;font-size:12.5px;padding:4px 0;cursor:pointer}
      .mhp-alt-item{display:flex;justify-content:space-between;align-items:center;gap:10px;padding:8px 2px;border-bottom:1px solid #f0f3f2;font-size:14px}
      .mhp-alt-item small{display:block;font-size:12px;opacity:.68;margin-top:2px;line-height:1.35}
      .mhp-alt-item button{flex:0 0 auto;padding:6px 12px}
      .mhp-alt-foot{margin-top:14px}
      .mhp-golf-link{display:flex;align-items:center;gap:12px;width:100%;text-align:left;background:#f3faf7;border:1px solid #c9e4da;border-radius:15px;padding:10px 14px;margin:0 0 12px;cursor:pointer;color:inherit;font:inherit}
      .mhp-golf-link small{display:block;font-size:12px;opacity:.65}
      .mhp-golf-ico{font-size:24px}
      .mhp-golf-go{margin-left:auto;font-size:22px;opacity:.5}
      .mhp-golf-back{margin:0 0 12px}
      #plan:not(.active){display:none}
      .mhp-page{max-width:760px;margin:0 auto}
      .mhp-page-head h2{margin:4px 0 2px}
      .mhp-page-head p{margin:0 0 10px}
      .mhp-tabs{display:flex;gap:6px;overflow-x:auto;padding:2px 0 8px;margin:0 0 6px;scrollbar-width:none;-webkit-overflow-scrolling:touch}
      .mhp-tabs::-webkit-scrollbar{display:none}
      .mhp-tabs button{flex:0 0 auto;border:1px solid #c9e4da;background:#fff;border-radius:999px;padding:7px 13px;font-size:13.5px;cursor:pointer;color:inherit;white-space:nowrap}
      .mhp-tabs button.is-on{background:#0f5f57;border-color:#0f5f57;color:#fff;font-weight:700}
      .mhp-box{background:#fff;border:1px solid #e3ece8;border-radius:14px;padding:12px 14px;margin:0 0 10px;font-size:14px;line-height:1.45}
      .mhp-box h4{margin:0 0 6px;font-size:15px}
      .mhp-box p{margin:6px 0}
      .mhp-box ul,.mhp-box ol{margin:4px 0;padding-left:20px}
      .mhp-box li{margin:3px 0}
      .mhp-fold summary{cursor:pointer;font-weight:700}
      .mhp-fold[open] summary{margin-bottom:6px}
      .mhp-intro{font-size:13.5px;opacity:.8;margin:2px 0 10px;line-height:1.45}
      .mhp-empty{font-size:14px;background:#fff7e6;border:1px solid #f1dcae;border-radius:12px;padding:10px 12px}
      .mhp-link{border:0;background:none;color:#0f5f57;font-weight:700;text-decoration:underline;cursor:pointer;padding:0;font:inherit}
      .mhp-weeknav{display:flex;align-items:center;justify-content:space-between;gap:8px;background:#f3faf7;border:1px solid #c9e4da;border-radius:14px;padding:8px;margin-bottom:8px;text-align:center}
      .mhp-weeknav small{display:block;font-size:12px;opacity:.7}
      .mhp-wk{width:38px;height:38px;border-radius:10px;border:1px solid #c9e4da;background:#fff;font-size:20px;cursor:pointer;color:inherit}
      .mhp-wk-today{display:block;margin:0 auto 8px;font-size:13px}
      .mhp-day{background:#fff;border:1px solid #e3ece8;border-radius:14px;padding:9px 12px;margin-bottom:8px}
      .mhp-day.is-today{border:2px solid #0f5f57;background:#f3faf7}
      .mhp-day-h{font-weight:700;font-size:14px;margin-bottom:4px}
      .mhp-day-row{display:flex;gap:8px;font-size:13.5px;line-height:1.4;padding:2px 0}
      .mhp-day-k{flex:0 0 78px;opacity:.7;font-size:12.5px}
      .mhp-badge{display:inline-block;font-size:11px;font-weight:700;background:#eef4f2;border-radius:999px;padding:1px 7px;vertical-align:1px}
      .mhp-badge-on{background:#0f5f57;color:#fff}
      .mhp-optgrp{margin:8px 0}
      .mhp-addr{display:inline-block;font-size:13px;color:#0f5f57;margin-bottom:2px}
      .mhp-ok{background:#f0f9f4;border-radius:10px;padding:7px 9px}
      .mhp-no{background:#fdf3f1;border-radius:10px;padding:7px 9px}
      .mhp-steps li{margin:4px 0}
      .mhp-table{width:100%;border-collapse:collapse;font-size:13px}
      .mhp-table th{text-align:left;font-size:12px;opacity:.7;font-weight:600;padding:4px 4px;border-bottom:1px solid #e3ece8}
      .mhp-table td{padding:6px 4px;border-bottom:1px solid #f0f3f2;vertical-align:top}
      .mhp-table td:not(:first-child){font-weight:700;width:30%}
      .mhp-table td{overflow-wrap:anywhere}
      .mhp-box{min-width:0;max-width:100%;box-sizing:border-box}
      .mhp-page{min-width:0;box-sizing:border-box;width:100%}
      .mhp-calc{background:#f3faf7;border-color:#c9e4da}
      .mhp-calc-grid{display:grid;grid-template-columns:1fr 1fr;gap:8px;margin-top:6px}
      .mhp-calc-grid label{display:flex;flex-direction:column;font-size:12px;font-weight:600;gap:3px;min-width:0}
      .mhp-calc-grid .mhp-wide{grid-column:1 / -1}
      .mhp-calc-grid select{font:inherit;font-size:14px;padding:7px;border-radius:9px;border:1px solid #c9e4da;background:#fff;color:inherit;width:100%;min-width:0}
      .mhp-calc-res{display:flex;align-items:center;gap:10px;background:#fff;border-radius:12px;padding:10px 12px;margin-top:10px;font-size:14px}
      .mhp-calc-res span{flex:1}
      .mhp-calc-res b{font-size:18px;color:#0f5f57}
      .mhp-calc-res strong{font-size:16px;color:#0f5f57}`;
    document.head.appendChild(st);
  }

  /* ---- arranque ---- */
  function start() {
    injectCss(); injectDataPanel(); hookNav(); paint();
    if (typeof render === 'function' && !render.__mhp) {
      const orig = render;
      render = function () { const r = orig.apply(this, arguments); try { paint(); } catch (e) { } return r; };
      render.__mhp = true;
    }
    document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') paint(); });
    setInterval(() => { if (document.visibilityState === 'visible') { injectDataPanel(); hookNav(); paint(); } }, 60000);
    setTimeout(() => { injectDataPanel(); hookNav(); }, 1500);
    setTimeout(hookNav, 4000);
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start); else start();
  window.MHPlan = { paint, getPlan, dayInfo, openPlan, openAlt };
})();

/* ===================================================================
 * Mi día más corto: «Orientación nutricional», «Próximos hitos» y
 * «Alertas y señales» salen plegadas, con una línea de resumen.
 * Se despliegan tocando el título. Cada vez que se abre la app vuelven a salir plegadas.
 * =================================================================== */
(function () {
  const FOLD = [
    { id: 'mh23-day-nutrition', peek: g => { const a = g.querySelector('.nutrition-guidance-action'); return a ? a.textContent.replace(/\s+/g, ' ').replace(/^\s*Siguiente paso\s*/i, '') : ''; } },
    { id: 'mh43-milestones' },
    { id: 'mh43-alerts' }
  ];
  const open = {};   // solo durante esta sesión
  const firstLine = (g, h3) => {
    const title = (h3.textContent || '').replace(/[▸▾]/g, '').replace(/^[^A-Za-zÁÉÍÓÚáéíóúÑñ]+/, '').trim().toLowerCase();
    const bits = [];
    for (const c of g.children) {
      if (c === h3 || c.classList.contains('mhf-peek')) continue;
      c.querySelectorAll('*').forEach(e => {
        if (e.children.length || /^(SCRIPT|STYLE|BUTTON|svg)$/i.test(e.tagName)) return;
        const t = (e.textContent || '').trim();
        if (t && t.length > 3 && t.toLowerCase() !== title) bits.push(t);
      });
      if (!c.children.length) { const t = (c.textContent || '').trim(); if (t && t.toLowerCase() !== title) bits.push(t); }
    }
    return bits[0] || '';
  };
  function setup() {
    for (const f of FOLD) {
      const g = document.getElementById(f.id); if (!g) continue;
      const h3 = g.querySelector(':scope > h3'); if (!h3) continue;
      if (!g.dataset.mhfold) {
        g.dataset.mhfold = '1';
        h3.classList.add('mhf-h');
        h3.setAttribute('role', 'button'); h3.setAttribute('tabindex', '0');
        const chev = document.createElement('span'); chev.className = 'mhf-chev'; h3.insertBefore(chev, h3.firstChild);
        const peek = document.createElement('div'); peek.className = 'mhf-peek'; h3.after(peek);
        const toggle = () => { open[f.id] = !open[f.id]; apply(); };
        h3.addEventListener('click', toggle);
        h3.addEventListener('keydown', ev => { if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); toggle(); } });
      }
    }
    apply();
  }
  function apply() {
    for (const f of FOLD) {
      const g = document.getElementById(f.id); if (!g || !g.dataset.mhfold) continue;
      const h3 = g.querySelector(':scope > h3'), peek = g.querySelector(':scope > .mhf-peek'), chev = h3 && h3.querySelector('.mhf-chev');
      const isOpen = !!open[f.id];
      g.classList.toggle('mhf-closed', !isOpen);
      if (h3) h3.setAttribute('aria-expanded', isOpen);
      if (chev && chev.textContent !== (isOpen ? '▾' : '▸')) chev.textContent = isOpen ? '▾' : '▸';
      if (peek && !isOpen) {
        let t = '';
        try { t = (f.peek && f.peek(g)) || ''; } catch (e) { }
        if (!t) t = firstLine(g, h3);
        t = t.replace(/\s+/g, ' ').trim();
        const v = t ? (t.length > 110 ? t.slice(0, 108).trim() + '…' : t) : 'Toca para ver';
        if (peek.textContent !== v) peek.textContent = v;
      }
    }
  }
  const css = document.createElement('style');
  css.textContent = `
    .mhf-h{cursor:pointer;user-select:none;-webkit-tap-highlight-color:transparent;display:flex;align-items:center;gap:8px}
    .mhf-chev{font-size:14px;opacity:.6;width:12px;flex:0 0 12px}
    .mhf-peek{font-size:13px;opacity:.72;margin:2px 0 4px 20px;line-height:1.4;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}
    ${FOLD.map(f => `#${f.id}#${f.id}.mhf-closed > :not(h3):not(.mhf-peek)`).join(',')}{display:none !important}
    ${FOLD.map(f => `#${f.id}#${f.id}:not(.mhf-closed) > .mhf-peek`).join(',')}{display:none !important}`;
  const boot = () => {
    document.head.appendChild(css);
    setup();
    // el contenido se rellena y se actualiza después: se recoloca y se refresca el resumen
    let t = null;
    const later = () => { clearTimeout(t); t = setTimeout(setup, 250); };
    const md = document.getElementById('miDia');
    const mine = n => n && n.nodeType === 1 ? (n.classList.contains('mhf-peek') || n.classList.contains('mhf-chev')) : (n && n.parentElement && mine(n.parentElement));
    if (md) new MutationObserver(ms => { if (ms.some(m => !mine(m.target))) later(); }).observe(md, { childList: true, subtree: true, characterData: true });
    setTimeout(setup, 1500); setTimeout(setup, 4000);
  };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot); else boot();
})();

/* ===================================================================
 * Botones rápidos en Mi día: 🍽️ comida · ⚖️ peso · 🚶 pasos · 🏋️ rutina
 * (las funciones de agua y favoritos se quedan por si se vuelven a usar)
 * =================================================================== */
(function () {
  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const ok = () => typeof db !== 'undefined' && db && typeof KEY !== 'undefined';
  const todayISO = () => (typeof today === 'function' ? today() : new Date().toISOString().slice(0, 10));
  const persist = () => { try { localStorage.setItem(KEY, JSON.stringify(db)); } catch (e) { } };
  const refresh = () => {
    try { if (typeof updateWaterDisplay === 'function') updateWaterDisplay(); } catch (e) { }
    try { if (typeof smartHomeStatus === 'function') smartHomeStatus(); } catch (e) { }
    try { if (typeof render === 'function') render(); } catch (e) { }
    paintRow();
  };
  const liters = ml => (ml / 1000).toLocaleString('es-ES', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + ' L';
  const waterToday = () => Number((db.waterDaily || {})[todayISO()]) || 0;

  /* aviso breve con «Deshacer» */
  let toastT = null;
  function toast(msg, undo) {
    let t = document.getElementById('mhqToast');
    if (!t) { t = document.createElement('div'); t.id = 'mhqToast'; document.body.appendChild(t); }
    t.innerHTML = `<span>${msg}</span>${undo ? '<button type="button">Deshacer</button>' : ''}`;
    t.classList.add('on');
    if (undo) t.querySelector('button').onclick = () => { undo(); t.classList.remove('on'); };
    clearTimeout(toastT); toastT = setTimeout(() => t.classList.remove('on'), 4000);
  }

  function addWaterNow(ml) {
    if (!ok()) return;
    const d = todayISO();
    if (!db.waterDaily || typeof db.waterDaily !== 'object') db.waterDaily = {};
    const before = Number(db.waterDaily[d]) || 0;
    db.waterDaily[d] = Math.round(before + ml);
    persist(); refresh();
    const goal = Number(db.waterGoalMl) || 2000;
    toast(`💧 Agua de hoy: <b>${liters(db.waterDaily[d])}</b> de ${liters(goal)}`, () => { db.waterDaily[d] = before; persist(); refresh(); });
  }

  function openWeight() {
    if (typeof goSection === 'function') goSection('peso');
    const det = document.querySelector('#peso details'); if (det) det.open = true;
    const f = document.getElementById('pFecha'); if (f && typeof fechaES === 'function') f.value = fechaES(todayISO());
    const p = document.getElementById('pPeso');
    if (p) { p.focus({ preventScroll: true }); setTimeout(() => p.scrollIntoView({ behavior: 'smooth', block: 'center' }), 50); }
  }

  const mealByHour = () => { const h = new Date().getHours() + new Date().getMinutes() / 60; return h < 10.5 ? 'desayuno' : h < 12.5 ? 'almuerzo' : h < 16.5 ? 'comida' : h < 20 ? 'merienda' : 'cena'; };
  const TIPOS = [['desayuno', 'Desayuno'], ['almuerzo', 'Media mañana'], ['comida', 'Comida'], ['merienda', 'Merienda'], ['cena', 'Cena']];
  let favTipo = null;
  function openFavs() {
    if (!ok()) return;
    favTipo = mealByHour();
    let ov = document.getElementById('mhqFav');
    if (!ov) {
      ov = document.createElement('div'); ov.id = 'mhqFav'; ov.className = 'mhp-shop';
      ov.addEventListener('click', ev => {
        if (ev.target === ov || ev.target.closest('.mhp-shop-close')) { ov.remove(); return; }
        const t = ev.target.closest('[data-qtipo]'); if (t) { favTipo = t.dataset.qtipo; drawFavs(); return; }
        const go = ev.target.closest('[data-qgo]'); if (go) { ov.remove(); if (typeof goSection === 'function') goSection('comidas'); return; }
        const b = ev.target.closest('[data-qfav]'); if (b) { useFav(b.dataset.qfav); ov.remove(); }
      });
      document.body.appendChild(ov);
    }
    drawFavs();
  }
  function drawFavs() {
    const ov = document.getElementById('mhqFav'); if (!ov) return;
    const favs = (db.mealFavorites || []).slice();
    const label = f => (typeof favoriteMealLabel === 'function' ? favoriteMealLabel(f) : '') || f.nombre || f.desc || 'Favorito';
    ov.innerHTML = `<div class="mhp-shop-panel" role="dialog" aria-label="Añadir un favorito">
      <div class="mhp-shop-top"><h3>⭐ Añadir un favorito</h3><button type="button" class="mhp-shop-close" aria-label="Cerrar">✕</button></div>
      <div class="mhq-tipos">${TIPOS.map(([k, l]) => `<button type="button" data-qtipo="${k}" class="${k === favTipo ? 'is-on' : ''}">${l}</button>`).join('')}</div>
      ${favs.length ? favs.map(f => `<div class="mhp-alt-item"><div><b>${esc(label(f))}</b><small>${Math.round(Number(f.kcal) || 0)} kcal · ${Math.round(Number(f.prot) || 0)} g proteína</small></div><button type="button" class="primary-small" data-qfav="${esc(f.id)}">Añadir</button></div>`).join('')
        : `<p class="mhp-note">Aún no tienes favoritos. Cuando registres un plato en Comidas, pulsa <b>☆ Guardar como favorito</b> y aparecerá aquí.</p><div class="mhp-data-actions"><button type="button" class="set-add" data-qgo="1">Ir a Comidas</button></div>`}
      <p class="mhp-foot">Se apunta hoy, en la comida que elijas arriba.</p></div>`;
  }
  function useFav(id) {
    if (typeof useMealFavorite !== 'function') return;
    const f = document.getElementById('cFecha'), prev = f ? f.value : null;
    const fav = (db.mealFavorites || []).find(x => String(x.id) === String(id));
    const key = typeof mealKey === 'function' ? mealKey(todayISO(), favTipo) : null;
    const before = key && db.meals && db.meals[key] ? JSON.parse(JSON.stringify(db.meals[key])) : null;
    try {
      if (f && typeof fechaES === 'function') f.value = fechaES(todayISO());
      useMealFavorite(id, favTipo);
    } finally { if (f && prev != null) f.value = prev; }
    refresh();
    if (f && !f.value && typeof fechaES === 'function') f.value = prev || fechaES(todayISO());
    const tl = (TIPOS.find(t => t[0] === favTipo) || [, ''])[1];
    toast(`⭐ ${esc((fav && (fav.nombre || fav.desc)) || 'Favorito')} → <b>${tl}</b>`, key ? () => {
      if (before) db.meals[key] = before; else delete db.meals[key];
      persist(); try { if (typeof renderMeals === 'function') renderMeals(); } catch (e) { } refresh();
    } : null);
  }

  function openMeal() {
    if (typeof goSection === 'function') goSection('comidas');
    if (typeof startMealRegistration === 'function') { try { startMealRegistration(null, todayISO()); return; } catch (e) { } }
    const b = [...document.querySelectorAll('#comidas button')].find(x => /Registrar comida/.test(x.textContent)); if (b) b.click();
  }
  function openSteps() {
    if (typeof window.mh23DayEditor === 'function') window.mh23DayEditor('steps');
    else if (typeof goSection === 'function') goSection('miDia');
    // el foco en el mismo toque, para que el iPhone abra el teclado numérico
    const i = document.getElementById('dailyStepsInput');
    if (i) i.focus({ preventScroll: true });
    setTimeout(() => { const j = document.getElementById('dailyStepsInput'); if (j) { if (document.activeElement !== j) j.focus({ preventScroll: true }); j.scrollIntoView({ behavior: 'smooth', block: 'center' }); } }, 120);
  }
  function routineBtn() { return document.querySelector('#mh50-day-routine .mh50-actions button'); }
  function startRoutine() {
    const b = routineBtn();
    if (b) { b.click(); return; }
    if (typeof goSection === 'function') goSection('entreno');
  }

  function paintRow() {
    const md = document.getElementById('miDia'); if (!md || !ok()) return;
    let row = document.getElementById('mhqRow');
    if (!row) {
      row = document.createElement('div'); row.id = 'mhqRow'; row.className = 'mhq-row';
      row.addEventListener('click', ev => {
        const b = ev.target.closest('[data-q]'); if (!b) return;
        const q = b.dataset.q;
        if (q === 'water') addWaterNow(250);
        else if (q === 'meal') openMeal();
        else if (q === 'steps') openSteps();
        else if (q === 'weight') openWeight();
        else if (q === 'fav') openFavs();
        else if (q === 'routine') startRoutine();
      });
    }
    if (md.firstElementChild !== row) md.insertBefore(row, md.firstElementChild);
    const rb = routineBtn(), rt = rb ? rb.textContent.trim() : '';
    const rLabel = /continuar/i.test(rt) ? 'Continuar' : /iniciar/i.test(rt) ? 'Entrenar' : 'Rutinas';
    const html = `
      <button type="button" data-q="meal"><span class="mhq-ico">🍽️</span><span><b>Comida</b><small>Registrar</small></span></button>
      <button type="button" data-q="weight"><span class="mhq-ico">⚖️</span><span><b>Peso</b><small>Apuntar</small></span></button>
      <button type="button" data-q="steps"><span class="mhq-ico">🚶</span><span><b>Pasos</b><small>Apuntar</small></span></button>
      <button type="button" data-q="routine"><span class="mhq-ico">🏋️</span><span><b>${rLabel}</b><small>${rLabel === 'Rutinas' ? 'Ver' : 'Rutina'}</small></span></button>`;
    if (row.dataset.h !== html) { row.innerHTML = html; row.dataset.h = html; }
  }

  const css = document.createElement('style');
  css.textContent = `
    .mhq-row{display:grid;grid-template-columns:repeat(4,1fr);gap:8px;margin:0 0 12px}
    .mhq-row button{display:flex;flex-direction:column;align-items:center;gap:2px;border:1px solid #c9e4da;background:#fff;border-radius:14px;padding:9px 4px 8px;cursor:pointer;color:inherit;font:inherit;-webkit-tap-highlight-color:transparent;touch-action:manipulation;min-height:64px}
    .mhq-row button:active{transform:scale(.96);background:#f3faf7}
    .mhq-row b{display:block;font-size:13px;line-height:1.15;text-align:center}
    .mhq-row small{display:block;font-size:11px;opacity:.65;text-align:center}
    .mhq-ico{font-size:20px;line-height:1}
    .mhq-tipos{display:flex;gap:6px;overflow-x:auto;padding:2px 0 10px;scrollbar-width:none}
    .mhq-tipos button{flex:0 0 auto;border:1px solid #c9e4da;background:#fff;border-radius:999px;padding:6px 11px;font:inherit;font-size:13px;cursor:pointer;color:inherit}
    .mhq-tipos button.is-on{background:#0f5f57;border-color:#0f5f57;color:#fff;font-weight:700}
    #mhqToast{position:fixed;left:12px;right:12px;bottom:calc(84px + env(safe-area-inset-bottom));z-index:99998;max-width:520px;margin:0 auto;display:flex;align-items:center;justify-content:space-between;gap:10px;background:#16302c;color:#fff;border-radius:14px;padding:11px 14px;font-size:14px;box-shadow:0 6px 20px rgba(0,0,0,.25);opacity:0;transform:translateY(10px);pointer-events:none;transition:opacity .2s,transform .2s}
    #mhqToast.on{opacity:1;transform:none;pointer-events:auto}
    #mhqToast button{border:0;background:none;color:#9be3cf;font:700 14px system-ui,sans-serif;padding:4px 2px;cursor:pointer}`;
  const boot = () => {
    document.head.appendChild(css);
    paintRow();
    setTimeout(paintRow, 1200); setTimeout(paintRow, 3500);
    document.addEventListener('click', ev => { if (ev.target.closest && ev.target.closest('#mh23-tabs button')) setTimeout(paintRow, 150); });
    setInterval(() => { if (document.visibilityState === 'visible') paintRow(); }, 30000);
  };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot); else boot();
  window.MHQuick = { paintRow, addWaterNow, openFavs };
})();
