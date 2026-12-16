// Майстер робочого простору вкладки «Графіки»: 6 кроків — 1) назва й розмір сітки, 2) підсвітка формацій,
// 3) фільтри «від–до», 4) сортування й як часто пересортовувати, 5) вигляд графіка, 6) індикатори.
// window.openSpaceWizard(space, { title, step }) → Promise з новим простором (ChartsCore.normalizeSpace) або null.
(function () {
    'use strict';

    const C = window.ChartsCore;
    const STEPS = ['Назва й сітка', 'Підсвітка формацій', 'Фільтри', 'Сортування', 'Графік', 'Індикатори'];
    const RESORT_NAMES = { 0: 'з кожним оновленням (2 с)', 30: 'раз на 30 с', 60: 'раз на хвилину', 300: 'раз на 5 хвилин', '-1': 'лише кнопкою «Пересортувати»' };
    const esc = s => String(s).replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
    const $ = id => document.getElementById(id);
    const opt = (v, label, sel) => `<option value="${esc(v)}"${sel ? ' selected' : ''}>${esc(label)}</option>`;
    const numOrNull = v => { const t = String(v).trim().replace(',', '.'); return t === '' || !Number.isFinite(+t) ? null : +t; };

    let draft = null, step = 0, resolveFn = null;

    function stepHtml() {
        const s = draft;
        if (step === 0) {
            const grid = C.GRIDS.map(([c, r]) => {
                const on = s.cols === c && s.limit === c * r;
                return `<button type="button" class="ch-chip${on ? ' ch-on' : ''}" data-grid="${c}x${r}" aria-pressed="${on}">${c}×${r}</button>`;
            }).join('');
            return `<label>Назва<input id="wzName" type="text" maxlength="24" value="${esc(s.name)}" autocomplete="off"></label>
<div class="ch-bar"><span class="lv-mu">Розмір сітки</span><span class="ch-group" role="group" aria-label="Розмір сітки">${grid}</span></div>
<p class="lv-note">Зараз: ${s.cols} колонок, ${s.limit} монет. 3×3 — свічки добре видно; 6×4 — огляд, де важливіше помітити рух.</p>`;
        }
        if (step === 1) {
            return `<p class="lv-note">Картки монет, де за останні 30 хвилин знайшлася формація, отримають рамку й позначку. Формації шукає вкладка «Формації» на 1-хвилинних свічках.</p>
<div class="wz-list">${Object.entries(C.FORMATIONS).map(([k, v]) => `<label class="ch-check"><input type="radio" name="wzForm" value="${k}"${s.formation === k ? ' checked' : ''}> ${esc(v)}</label>`).join('')}</div>`;
        }
        if (step === 2) {
            const rows = s.filters.map((f, i) => `<div class="wz-filter" data-i="${i}">
  <select data-f="key" aria-label="Метрика">${Object.entries(C.FILTERS).map(([k, d]) => opt(k, d.label, k === f.key)).join('')}</select>
  <input data-f="min" type="number" step="any" inputmode="decimal" placeholder="від" aria-label="Від" value="${f.min === null ? '' : f.min}">
  <input data-f="max" type="number" step="any" inputmode="decimal" placeholder="до" aria-label="До" value="${f.max === null ? '' : f.max}">
  <button type="button" class="pf-x" data-del-filter aria-label="Прибрати фільтр">✕</button>
</div>`).join('');
            return `<p class="lv-note">Порожня межа не діє. Монета без значення метрики не проходить фільтр (наприклад, угод немає в даних Bybit).</p>
<div id="wzFilters">${rows || '<p class="lv-mu">Фільтрів немає — у сітку йдуть усі монети потоку.</p>'}</div>
<div class="ch-bar">${s.filters.length < C.MAX_FILTERS ? '<button type="button" class="lv-btn" data-add-filter>+ Додати фільтр</button>' : ''}
<label class="ch-check"><input id="wzFav" type="checkbox"${s.favOnly ? ' checked' : ''}> Лише обране</label></div>`;
        }
        if (step === 3) {
            const sel = (i) => `<label>${i === 0 ? 'Головне правило' : `Ще правило ${i + 1}`}<select data-sort="${i}">${i ? opt('', '— немає —', !s.sorts[i]) : ''}${Object.entries(C.SORTS).map(([k, v]) => opt(k, v.label, s.sorts[i] === k)).join('')}</select></label>`;
            return `<div class="lv-filters">${[0, 1, 2].map(sel).join('')}
<label>Пересортовувати<select id="wzResort">${C.RESORTS.map(r => opt(r, RESORT_NAMES[r], s.resort === r)).join('')}</select></label></div>
<p class="lv-note">Кілька правил: угорі монети з найкращим середнім місцем за всіма правилами. Рідше пересортування не дає сітці «стрибати» перед очима.</p>`;
        }
        if (step === 4) {
            return `<div class="ch-bar"><span class="lv-mu">Таймфрейм</span><span class="ch-group" role="group" aria-label="Таймфрейм">${Object.keys(C.TFS).map(t => `<button type="button" class="ch-chip${t === s.tf ? ' ch-on' : ''}" data-wtf="${t}" aria-pressed="${t === s.tf}">${t}</button>`).join('')}</span></div>
<div class="lv-filters"><label>Свічок на картці<select id="wzBars">${C.BARS.map(n => opt(n, n, n === s.bars)).join('')}</select></label></div>
<label class="ch-check"><input id="wzDay" type="checkbox"${s.dayRange ? ' checked' : ''}> Денний максимум і мінімум (24 год) лініями</label>
<label class="ch-check"><input id="wzVol" type="checkbox"${s.showVol ? ' checked' : ''}> Обсяг стовпчиками внизу</label>
<label class="ch-check"><input id="wzLevels" type="checkbox"${s.levels ? ' checked' : ''}> Горизонтальні рівні (автоматично)</label>
<div class="lv-filters"><label>Дотиків до рівня від<select id="wzTouches">${[2, 3, 4, 5].map(n => opt(n, n, n === s.minTouches)).join('')}</select></label></div>
<label class="ch-check"><input id="wzTrends" type="checkbox"${s.trends ? ' checked' : ''}> Трендові лінії (через три екстремуми)</label>
<label class="ch-check"><input id="wzWalls" type="checkbox"${s.walls ? ' checked' : ''}> Плотності зі стакану: сума й час роз'їдання</label>
<p class="lv-note">Плотності опитуються по колу для 30 найліквідніших монет, тож на картці вони з'являються з затримкою до хвилини.</p>`;
        }
        return `<p class="lv-note">Ковзні середні на закриттях свічок картки.</p>
<div class="wz-list">${C.EMAS.map(n => `<label class="ch-check"><input type="checkbox" data-ema="${n}"${s.ema.includes(n) ? ' checked' : ''}> EMA ${n}</label>`).join('')}</div>`;
    }

    // Поля поточного кроку → чернетка
    function collect() {
        const s = draft;
        if (step === 0 && $('wzName')) s.name = $('wzName').value;
        if (step === 1) { const r = document.querySelector('input[name="wzForm"]:checked'); if (r) s.formation = r.value; }
        if (step === 2) {
            s.filters = [...document.querySelectorAll('#wzFilters .wz-filter')].map(el => ({
                key: el.querySelector('[data-f="key"]').value,
                min: numOrNull(el.querySelector('[data-f="min"]').value),
                max: numOrNull(el.querySelector('[data-f="max"]').value)
            }));
            if ($('wzFav')) s.favOnly = $('wzFav').checked;
        }
        if (step === 3) {
            const picked = [0, 1, 2].map(i => { const el = document.querySelector(`[data-sort="${i}"]`); return el ? el.value : ''; }).filter(Boolean);
            s.sorts = [...new Set(picked)];
            if ($('wzResort')) s.resort = +$('wzResort').value;
        }
        if (step === 4) {
            if ($('wzBars')) s.bars = +$('wzBars').value;
            if ($('wzDay')) s.dayRange = $('wzDay').checked;
            if ($('wzVol')) s.showVol = $('wzVol').checked;
            if ($('wzLevels')) s.levels = $('wzLevels').checked;
            if ($('wzTouches')) s.minTouches = +$('wzTouches').value;
            if ($('wzTrends')) s.trends = $('wzTrends').checked;
            if ($('wzWalls')) s.walls = $('wzWalls').checked;
        }
        if (step === 5) s.ema = [...document.querySelectorAll('[data-ema]')].filter(x => x.checked).map(x => +x.dataset.ema);
    }

    function paint() {
        $('wzSteps').innerHTML = STEPS.map((t, i) => `<li class="${i === step ? 'ch-on' : ''}"><button type="button" data-step="${i}"${i === step ? ' aria-current="step"' : ''}>${i + 1}. ${esc(t)}</button></li>`).join('');
        $('wzBody').innerHTML = stepHtml();
        $('wzBack').disabled = step === 0;
        $('wzNext').hidden = step === STEPS.length - 1;
    }

    function go(n) { collect(); step = Math.max(0, Math.min(STEPS.length - 1, n)); paint(); }

    function finish(result) {
        const dlg = $('chWiz');
        if (dlg.open) dlg.close();
        const r = resolveFn; resolveFn = null;
        if (r) r(result);
    }

    function bind() {
        const dlg = $('chWiz');
        dlg.addEventListener('click', e => {
            const b = e.target.closest('button');
            if (!b) return;
            if (b.dataset.step !== undefined) return go(+b.dataset.step);
            if (b.dataset.grid) {
                const [c, r] = b.dataset.grid.split('x').map(Number);
                collect(); draft.cols = c; draft.limit = c * r; paint(); return;
            }
            if (b.dataset.wtf) { collect(); draft.tf = b.dataset.wtf; paint(); return; }
            if (b.hasAttribute('data-add-filter')) { collect(); draft.filters.push({ key: 'vol24', min: null, max: null }); paint(); return; }
            if (b.hasAttribute('data-del-filter')) { collect(); draft.filters.splice(+b.closest('.wz-filter').dataset.i, 1); paint(); return; }
        });
        $('wzBack').addEventListener('click', () => go(step - 1));
        $('wzNext').addEventListener('click', () => go(step + 1));
        $('wzCancel').addEventListener('click', () => finish(null));
        $('wzSave').addEventListener('click', () => { collect(); finish(C.normalizeSpace(draft, 0)); });
        dlg.addEventListener('cancel', e => { e.preventDefault(); finish(null); });   // Esc
    }

    window.openSpaceWizard = function (space, opts = {}) {
        const dlg = $('chWiz');
        if (!dlg) return Promise.resolve(null);
        if (resolveFn) finish(null);
        const base = C.normalizeSpace(space, 0);
        draft = { ...base, filters: base.filters.map(f => ({ ...f, min: f.min, max: f.max })), sorts: base.sorts.slice(), ema: base.ema.slice() };
        step = Math.max(0, Math.min(STEPS.length - 1, opts.step || 0));
        $('wzTitle').textContent = opts.title || 'Робочий простір';
        paint();
        if (typeof dlg.showModal === 'function') dlg.showModal(); else dlg.setAttribute('open', '');
        return new Promise(res => { resolveFn = res; });
    };

    window.addEventListener('DOMContentLoaded', () => { if ($('chWiz')) bind(); });
})();
