// Конструктор стратегій вкладки «Бот»: вибір будь-якої стратегії й профіль «Свій» — числа поверх готового профілю.
// Межі й перевірка — StratCore (PARAMS, normOwn), назви — StratCatalog.PARAM_TXT, збереження й перевірка на історії — bot-strat.js (window.botStratOwn).
// «Злам структури» має власну форму (bot-bos.js): тут її лише показуємо або ховаємо.
(function () {
    'use strict';

    const S = window.StratCore, T = window.StratCatalog;
    const $ = id => document.getElementById(id);
    const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
    const nf = v => String(+(+v).toFixed(3)).replace('.', ',');
    const SEC = { in: 'Коли входити', out: 'Коли виходити' };
    let cur = 'bos', d = null;              // d — чернетка { id, p, v: { ключ: текст } }: лише змінені числа
    let dirty = false, msg = '', res = null;
    const api = () => window.botStratOwn;
    const fam = id => S.LIST.find(x => x.id === id).family;
    const baseOf = k => S.PROFILES[d.id][d.p][k];
    const bad = () => Object.entries(d.v).find(([k, t]) => { const q = S.paramOf(d.id, k), n = +t; return String(t).trim() === '' || !Number.isFinite(n) || n < q.min || n > q.max; });
    const cfg = () => ({ p: d.p, own: S.normOwn(d.id, d.p, d.v) });

    function load(id) {
        const x = api().get(id);
        d = { id, p: x.p, v: Object.fromEntries(Object.entries(x.own || {}).map(([k, v]) => [k, String(v)])) };
        dirty = false; res = null;
    }

    function row(k) {
        const t = T.paramTxt(k, fam(d.id)), q = S.paramOf(d.id, k), ch = Object.hasOwn(d.v, k), v = ch ? d.v[k] : baseOf(k);
        return `<li class="oc-row${ch ? ' on' : ''}" data-k="${k}"><label for="oc_${k}">${esc(t.label)}${t.hint ? `<small>${esc(t.hint)}</small>` : ''}</label>
<span class="oc-in"><input id="oc_${k}" type="number" inputmode="decimal" min="${q.min}" max="${q.max}" step="any" value="${esc(v)}" aria-describedby="oc_${k}_b"><i>${esc(t.unit)}</i></span>
<span class="oc-base" id="oc_${k}_b">від ${nf(q.min)} до ${nf(q.max)} · у профілі ${nf(baseOf(k))}</span>
<button type="button" class="oc-undo" data-undo="${k}" aria-label="Повернути «${esc(t.label)}» до профілю"${ch ? '' : ' hidden'}>↺</button></li>`;
    }

    function status() {
        const n = Object.keys(d.v).length, b = bad();
        if (b) { const q = S.paramOf(d.id, b[0]); return `«${T.paramTxt(b[0], fam(d.id)).label}»: впишіть число від ${nf(q.min)} до ${nf(q.max)}.`; }
        return n ? `Змінено чисел: ${n}. ${dirty ? 'Ще не збережено.' : 'Збережено.'}` : `Усе як у профілі «${T.PROFILE_TXT[d.p].title}».`;
    }

    function draw() {
        const bos = cur === 'bos';
        $('bcBos').hidden = !bos; $('ocForm').hidden = bos;
        if ($('ocPick').value !== cur) $('ocPick').value = cur;
        if (bos) return;
        const x = api().get(d.id), keys = Object.keys(S.PARAMS[d.id]), can = S.canRun(d.id);
        const list = sec => keys.filter(k => T.PARAM_TXT[k].sec === sec).map(row).join('');
        $('ocForm').innerHTML = `<p class="lv-note">Виберіть готовий профіль як основу й змініть потрібні числа. NATR — звичайний розмах ціни за хвилини, тож відстані самі підлаштовуються під монету.</p>
<div class="oc-top"><span class="oc-l" id="ocBaseL">Основа</span><span class="st-seg" role="radiogroup" aria-labelledby="ocBaseL">${S.PROFS.map(p =>
        `<button type="button" role="radio" data-base="${p}" aria-checked="${p === d.p}">${esc(T.PROFILE_TXT[p].title)}</button>`).join('')}</span></div>
${['in', 'out'].map(s => `<h4 class="oc-h">${SEC[s]}</h4>${s === 'out' && x.exits ? `<p class="lv-note lv-warn">На картці цієї стратегії ввімкнено «Свої виходи»: стоп, тейк і таймер бот бере звідти, а не з цих полів.</p>` : ''}<ul class="oc-list">${list(s)}</ul>`).join('')}
<p id="ocState" class="lv-note" role="status">${esc(status())}</p>
<div class="lv-row"><button type="button" id="ocSave" class="lv-btn lv-on">Зберегти свій варіант</button>
${can ? '<button type="button" id="ocTest" class="lv-btn">Перевірити на історії</button>' : ''}
<button type="button" id="ocReset" class="lv-btn">Повернути до профілю</button></div>
${can ? '' : '<p class="lv-note">Перевірка — у розділі «Звіт на історії»: він бере збережений варіант і записану історію стакана.</p>'}
<p id="ocMsg" class="lv-note" role="status">${esc(msg)}</p><div id="ocRes">${res ? api().resHtml(res, cfg().own ? 'own' : d.p) : ''}</div>
<p class="lv-note">Монети, «Де шукати», «Свої виходи» й увімкнення торгівлі — на картці стратегії вище. Відкритих угод зміни не торкаються.</p>`;
    }

    // Лише стан рядка й підсумок: поле, у якому пишуть, не перемальовується
    function edit(k, text) {
        const v = { ...d.v };
        if (text.trim() !== '' && +text === baseOf(k)) delete v[k]; else v[k] = text;
        d = { ...d, v }; dirty = true; msg = ''; res = null;
        const li = document.querySelector(`#ocForm [data-k="${k}"]`), on = Object.hasOwn(v, k);
        li.classList.toggle('on', on); li.querySelector('.oc-undo').hidden = !on;
        $('ocState').textContent = status(); $('ocMsg').textContent = ''; $('ocRes').innerHTML = '';
    }

    async function save() {
        if (bad()) { msg = ''; $('ocState').textContent = status(); document.getElementById('oc_' + bad()[0]).focus(); return; }
        const x = cfg(), id = d.id;
        $('ocSave').disabled = true; $('ocMsg').textContent = 'Зберігаю…';
        const r = await api().set(id, x);
        if (d.id !== id) return;
        msg = r.msg;
        if (r.ok) { const keep = res; load(id); res = keep; }
        draw();
    }

    async function test() {
        if (bad()) { $('ocState').textContent = status(); return; }
        const id = d.id;
        $('ocTest').disabled = true; $('ocMsg').textContent = 'Завантажую свічки й рахую…';
        const r = await api().check(id, cfg());
        if (d.id !== id) return;
        res = r; msg = ''; draw();
    }

    function pick(id) { cur = id; msg = ''; if (id !== 'bos') load(id); draw(); }

    // Кнопка «Налаштувати» на картці
    window.botOwnOpen = id => {
        if (cur !== id && dirty && cur !== 'bos' && !confirm('Незбережені числа в конструкторі зникнуть. Продовжити?')) return;
        if (cur !== id) pick(id);
        $('bcTitle').scrollIntoView({ behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth', block: 'start' });
    };
    // bot-strat.js: налаштування прочитано з бази або змінено на картці
    window.botOwnDirty = () => dirty && cur !== 'bos';
    // force — показано іншого бота: незбережені числа попереднього не лишаємо
    window.botOwnSync = force => { if ($('ocForm') && cur !== 'bos' && (force || !dirty)) { const keep = res, id = d.id; load(id); res = keep; draw(); } };

    function bind() {
        $('ocPick').innerHTML = '<option value="bos">Злам структури</option>' + S.LIST.filter(x => S.SAVE_IDS.includes(x.id)).map(x => `<option value="${x.id}">${esc(x.name)}</option>`).join('');
        $('ocPick').addEventListener('change', e => {
            if (dirty && cur !== 'bos' && !confirm('Незбережені числа в конструкторі зникнуть. Продовжити?')) { e.target.value = cur; return; }
            pick(e.target.value);
        });
        const box = $('ocForm');
        box.addEventListener('input', e => { const li = e.target.closest('[data-k]'); if (li) edit(li.dataset.k, e.target.value); });
        box.addEventListener('click', e => {
            const b = e.target.closest('button');
            if (!b) return;
            if (b.dataset.base && b.dataset.base !== d.p) {
                // змінені числа лишаються, крім тих, що збіглися з новою основою
                const p = b.dataset.base, v = Object.fromEntries(Object.entries(d.v).filter(([k, t]) => +t !== S.PROFILES[d.id][p][k]));
                d = { ...d, p, v }; dirty = true; res = null; msg = ''; draw();
                box.querySelector(`[data-base="${p}"]`).focus();
            } else if (b.dataset.undo) {
                const k = b.dataset.undo, inp = $('oc_' + k);
                inp.value = baseOf(k); edit(k, inp.value); inp.focus();
            } else if (b.id === 'ocReset') { d = { ...d, v: {} }; dirty = true; res = null; msg = 'Числа повернуто до профілю. Щоб бот їх узяв, натисніть «Зберегти свій варіант».'; draw(); }
            else if (b.id === 'ocSave') save();
            else if (b.id === 'ocTest') test();
        });
        draw();
    }
    window.addEventListener('DOMContentLoaded', () => { if ($('ocForm') && S && T && api()) bind(); });
})();
