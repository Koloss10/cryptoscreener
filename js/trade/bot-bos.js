// Вкладка «Бот»: конструктор стратегії «Злам структури» з тими самими розділами, що й у конструкторі з відео.
// Схема, межі й готові набори — js/trade/bos-config.js. Зберігається в налаштуваннях бота (bot_settings.settings.bos)
// через bot.js → RPC bot_save (2FA). Серверний бот за цими налаштуваннями ще не торгує — так і написано у формі.
(function () {
    'use strict';

    const C = window.BosConfig;
    const $ = id => document.getElementById(id);
    const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
    let cfg = C.normalize(C.PRESETS.screens.cfg);
    const open = new Set(['where']);

    function part(x) {
        if (typeof x === 'string') return `<span class="bc-t">${esc(x)}</span>`;
        const v = cfg[x.k];
        if (x.t === 'num') return `<input class="bc-num" type="number" data-k="${x.k}" min="${x.min}" max="${x.max}" step="${x.step}" inputmode="decimal" value="${esc(v)}" aria-label="${esc(x.k)}">`;
        if (x.t === 'chk') return `<input class="bc-chk" type="checkbox" data-k="${x.k}"${v ? ' checked' : ''} aria-label="${esc(x.k)}">`;
        if (x.t === 'syms') return `<input class="bc-syms" type="text" data-k="${x.k}" autocomplete="off" placeholder="Виберіть монети, напр. PEPE, WIF" value="${esc(v.map(s => s.replace(/USDT$/, '')).join(', '))}">`;
        if (x.t === 'seg') return `<span class="bc-seg" role="radiogroup">${x.o.map(([val, label, dis]) =>
            `<button type="button" role="radio" data-seg="${x.k}" data-v="${val}" aria-checked="${v === val}"${dis ? ' disabled title="Поки не підтримується"' : ''}>${esc(label)}</button>`).join('')}</span>`;
        return '';
    }

    function filters() {
        const opts = m => Object.entries(C.METRICS).map(([k, d]) => `<option value="${k}"${k === m ? ' selected' : ''}>${esc(d.label)}</option>`).join('');
        const val = v => (v === null || v === undefined ? '' : esc(v));
        return `<div class="bc-flts">${cfg.flt.map((f, i) => `<div class="bc-flt" data-i="${i}">
<span class="bc-t">Фільтр ${i + 1}</span><select data-f="m" aria-label="Показник">${opts(f.m)}</select>
<span class="bc-t">від</span><input class="bc-num" type="number" data-f="from" min="0" step="${C.METRICS[f.m].step}" inputmode="decimal" value="${val(f.from)}" aria-label="від">
<span class="bc-t">до</span><input class="bc-num" type="number" data-f="to" min="0" step="${C.METRICS[f.m].step}" inputmode="decimal" value="${val(f.to)}" placeholder="—" aria-label="до">
<button type="button" class="bc-x" data-del="${i}" aria-label="Прибрати фільтр">×</button></div>`).join('')}
${cfg.flt.length < C.MAX_FILTERS ? '<button type="button" class="lv-btn bc-add" data-add>+ Додати фільтр</button>' : ''}</div>`;
    }

    function row(r) {
        const body = r.filters ? filters() : r.p.map(part).join(' ');
        return `<div class="bc-row${r.off ? ' bc-off' : ''}"><span class="bc-l">${esc(r.l)}</span><div class="bc-p">${body}${r.off ? ' <em class="bc-soon">поки не працює</em>' : ''}</div></div>`;
    }

    function render() {
        const box = $('bcForm');
        if (!box) return;
        const sum = C.summary(cfg);
        box.innerHTML = C.SECTIONS.map(s => `<details class="bc-sec" data-sec="${s.id}"${open.has(s.id) ? ' open' : ''}>
<summary><b>${esc(s.title)}</b><span class="bc-sum">${esc(sum[s.id])}</span></summary>
${s.groups.map(g => `<div class="bc-grp">${g.title ? `<h4>${esc(g.title)}</h4>` : ''}${g.rows.map(row).join('')}</div>`).join('')}
</details>`).join('');
    }

    function readFilters() {
        return [...document.querySelectorAll('#bcForm .bc-flt')].map(el => {
            const g = f => el.querySelector(`[data-f="${f}"]`).value;
            return { m: g('m'), from: g('from') === '' ? null : +g('from'), to: g('to') === '' ? null : +g('to') };
        });
    }

    // Форма → конфіг; числа поза межами одразу виправляються і показуються вже виправленими
    function read() {
        const raw = { ...cfg, flt: readFilters() };
        document.querySelectorAll('#bcForm [data-k]').forEach(el => {
            const k = el.dataset.k;
            raw[k] = el.type === 'checkbox' ? el.checked : k === 'bl' ? el.value.split(/[\s,;]+/).filter(Boolean) : el.value;
        });
        cfg = C.normalize(raw);
    }

    function msg(t) { const el = $('bcMsg'); if (el) el.textContent = t; }

    function bind() {
        const box = $('bcForm');
        box.addEventListener('toggle', e => { const s = e.target.dataset && e.target.dataset.sec; if (s) (e.target.open ? open.add(s) : open.delete(s)); }, true);
        box.addEventListener('change', () => { read(); render(); });
        box.addEventListener('click', e => {
            const b = e.target.closest('button');
            if (!b) return;
            read();
            if (b.dataset.seg) cfg = C.normalize({ ...cfg, [b.dataset.seg]: b.dataset.v });
            else if (b.dataset.add !== undefined) cfg = C.normalize({ ...cfg, flt: [...cfg.flt, { m: 'natr', from: null, to: null }] });
            else if (b.dataset.del !== undefined) cfg = C.normalize({ ...cfg, flt: cfg.flt.filter((_, i) => i !== +b.dataset.del) });
            render();
        });
        $('bcPreset').innerHTML = Object.entries(C.PRESETS).map(([k, p]) => `<option value="${k}">${esc(p.label)}</option>`).join('');
        $('bcApply').addEventListener('click', () => {
            cfg = C.normalize(C.PRESETS[$('bcPreset').value].cfg);
            render(); msg('Набір підставлено. Натисніть «Зберегти стратегію», щоб записати.');
        });
        $('bcSave').addEventListener('click', async () => {
            read(); render();
            if (typeof window.botSaveBos !== 'function') return;
            $('bcSave').disabled = true; msg('Зберігаю…');
            try { await window.botSaveBos(cfg); msg('Стратегію збережено. Бот за нею ще не торгує.'); }
            catch (e) { msg('Не збережено: ' + (e.message || e)); }
            finally { $('bcSave').disabled = false; }
        });
        render();
    }

    // bot.js викликає після читання налаштувань із бази
    window.botBosFill = saved => { cfg = C.normalize(saved || C.PRESETS.screens.cfg); render(); };
    window.botBosRead = () => { read(); return cfg; };
    window.addEventListener('DOMContentLoaded', () => { if ($('bcForm') && C) bind(); });
})();
