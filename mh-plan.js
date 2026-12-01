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
    let html = `<h3>🍽️ Hoy toca <span class="mhp-sub">· semana ${info.week} · ${info.dayName}</span></h3>`;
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
    const b = ev.target.closest && ev.target.closest('.mhp-btn');
    if (!b) return;
    const ref = items[b.dataset.mhp]; if (!ref) return;
    if (b.dataset.act === 'add') register(ref.tipo, ref.item); else unregister(ref.tipo, ref.item);
  });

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
      .mhp-import{cursor:pointer;display:inline-block}`;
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
