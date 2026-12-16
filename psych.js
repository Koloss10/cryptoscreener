// Вкладка «Психологія»: до 10 нагадувань-правил за розкладом (psych-core.js). Нагадування спливає поверх будь-якої вкладки,
// поки сторінка відкрита. Усе зберігається лише в цьому браузері.
(function () {
    'use strict';

    const P = window.PsychCore;
    const STORE = 'cs_psych_v1';
    const DAY_NAMES = { 1: 'Пн', 2: 'Вт', 3: 'Ср', 4: 'Чт', 5: 'Пт', 6: 'Сб', 0: 'Нд' };
    const $ = id => document.getElementById(id);
    const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    const state = { list: [], last: {}, sound: false, edit: null, queue: [] };

    function load() {
        try {
            const s = JSON.parse(localStorage.getItem(STORE) || 'null') || {};
            state.list = P.normalizeList(s.list);
            state.last = s.last && typeof s.last === 'object' ? s.last : {};
            state.sound = !!s.sound;
        } catch (e) { /* пошкоджене сховище — починаємо з порожнього списку */ }
    }
    function save() {
        try { localStorage.setItem(STORE, JSON.stringify({ list: state.list, last: state.last, sound: state.sound })); } catch (e) { /* без збереження */ }
    }

    function readForm() {
        return { id: state.edit, text: $('psText').value, every: $('psEvery').value, from: $('psFrom').value, to: $('psTo').value,
            days: [...document.querySelectorAll('#psDays input:checked')].map(x => +x.value) };
    }
    function fillForm(r) {
        $('psText').value = r ? r.text : '';
        $('psEvery').value = r ? r.every : 60;
        $('psFrom').value = r ? r.from : '09:00';
        $('psTo').value = r ? r.to : '22:00';
        document.querySelectorAll('#psDays input').forEach(x => { x.checked = r ? r.days.includes(+x.value) : true; });
    }

    function render() {
        $('psSave').textContent = state.edit ? 'Зберегти зміни' : 'Додати нагадування';
        $('psCancel').hidden = !state.edit;
        $('psSound').checked = state.sound;
        $('psCount').textContent = `${state.list.length} з ${P.MAX}`;
        $('psList').innerHTML = state.list.length ? state.list.map(r => `<tr class="${r.active ? '' : 'sa-off'}">
<td>${esc(r.text)}</td><td>кожні ${r.every} хв, ${esc(r.from)}–${esc(r.to)}</td><td>${r.days.length === 7 ? 'щодня' : r.days.map(d => DAY_NAMES[d]).join(' ')}</td>
<td class="sa-acts"><button type="button" class="lv-btn" data-ps="toggle" data-id="${r.id}">${r.active ? 'Пауза' : 'Увімкнути'}</button>
<button type="button" class="lv-btn" data-ps="edit" data-id="${r.id}">Змінити</button>
<button type="button" class="lv-btn" data-ps="del" data-id="${r.id}">Видалити</button></td></tr>`).join('')
            : '<tr><td colspan="4" class="lv-empty">Нагадувань ще немає. Додайте своє або візьміть правило з бібліотеки нижче.</td></tr>';
        const have = new Set(state.list.map(r => r.text));
        $('psLib').innerHTML = P.LIBRARY.map((t, i) => `<li><span>${esc(t)}</span> <button type="button" class="lv-btn" data-lib="${i}"${have.has(t) || state.list.length >= P.MAX ? ' disabled' : ''}>${have.has(t) ? 'Є' : 'Додати'}</button></li>`).join('');
    }

    function upsert(raw) {
        const r = P.normalize(raw);
        if (!r) { $('psMsg').textContent = 'Напишіть текст нагадування.'; return false; }
        if (state.edit) state.list = state.list.map(x => (x.id === state.edit ? { ...r, id: state.edit } : x));
        else if (state.list.length >= P.MAX) { $('psMsg').textContent = `Не більше ${P.MAX} нагадувань.`; return false; }
        else state.list = P.normalizeList([...state.list, r]);
        state.edit = null; save(); fillForm(null); $('psMsg').textContent = 'Збережено.'; render();
        return true;
    }

    // Спливаюче нагадування поверх сторінки; кілька одночасних — по черзі
    function showNext() {
        const box = $('psToast');
        if (!box || !box.hidden || !state.queue.length) return;
        const r = state.queue.shift();
        $('psToastText').textContent = r.text;
        box.hidden = false;
        if (state.sound && window.beep) window.beep(560);
    }
    function tick() {
        if (document.hidden || !state.list.length) return;
        const now = Date.now();
        const due = P.due(state.list, state.last, now).filter(r => !state.queue.some(q => q.id === r.id));
        if (!due.length) return;
        due.forEach(r => { state.last[r.id] = now; state.queue.push(r); });
        save(); showNext();
    }

    function bind() {
        $('psDays').innerHTML = P.DAYS.map(d => `<label class="lv-check"><input type="checkbox" value="${d}" checked> ${DAY_NAMES[d]}</label>`).join('');
        $('psSave').addEventListener('click', () => upsert(readForm()));
        $('psCancel').addEventListener('click', () => { state.edit = null; fillForm(null); render(); });
        $('psSound').addEventListener('change', e => { state.sound = e.target.checked; save(); });
        $('psList').addEventListener('click', e => {
            const b = e.target.closest('[data-ps]'); if (!b) return;
            const r = state.list.find(x => x.id === b.dataset.id); if (!r) return;
            if (b.dataset.ps === 'edit') { state.edit = r.id; fillForm(r); render(); $('psText').focus(); return; }
            if (b.dataset.ps === 'toggle') state.list = state.list.map(x => (x.id === r.id ? { ...x, active: !x.active } : x));
            if (b.dataset.ps === 'del') state.list = state.list.filter(x => x.id !== r.id);
            save(); render();
        });
        $('psLib').addEventListener('click', e => {
            const b = e.target.closest('[data-lib]'); if (!b) return;
            state.edit = null;
            upsert({ text: P.LIBRARY[+b.dataset.lib], every: 60, from: '09:00', to: '22:00' });
        });
        $('psToastOk').addEventListener('click', () => { $('psToast').hidden = true; showNext(); });
        fillForm(null);
        setInterval(tick, 30000);
        setTimeout(tick, 3000);
    }

    window.renderPsych = render;
    window.psychTick = tick;            // для тестів
    window.addEventListener('DOMContentLoaded', () => { if ($('view-psych') && P) { load(); bind(); render(); } });
})();
