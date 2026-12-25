// Вкладка «Бот»: конструктор стратегії «Злам структури» з тими самими розділами, що й у конструкторі з відео.
// Схема, межі й готові набори — js/trade/bos-config.js. Зберігається в налаштуваннях бота (bot_settings.settings.bos)
// через bot.js → RPC bot_save (2FA). Позначка «Торгувати на Bybit Demo» (cfg.live) вмикає стратегію на серверному боті
// (supabase/functions/bot/bos-runner.mjs) — лише з підтвердженням.
// Рядки з when показуються лише тоді, коли потрібні; розклад показано сіткою 7 × 24 год (UTC).
(function () {
    'use strict';

    const C = window.BosConfig;
    const $ = id => document.getElementById(id);
    const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
    let cfg = C.normalize(C.PRESETS.screens.cfg);
    let saved = { live: false };           // що збережено на сервері: підтвердження потрібне лише при вмиканні
    const open = new Set(['where']);

    function part(x) {
        if (typeof x === 'string') return `<span class="bc-t">${esc(x)}</span>`;
        const v = cfg[x.k];
        if (x.t === 'num') return `<input class="bc-num" type="number" data-k="${x.k}" min="${x.min}" max="${x.max}" step="${x.step}" inputmode="decimal" value="${esc(v)}" aria-label="${esc(x.k)}">`;
        if (x.t === 'chk') return `<input class="bc-chk" type="checkbox" data-k="${x.k}"${v ? ' checked' : ''} aria-label="${esc(x.k)}">`;
        if (x.t === 'sym') return `<input class="bc-syms bc-one" type="text" data-k="${x.k}" autocomplete="off" placeholder="Напр. BTC" value="${esc(v.replace(/USDT$/, ''))}" aria-label="Монета">`;
        if (x.t === 'nums') return `<input class="bc-syms" type="text" data-k="${x.k}" autocomplete="off" inputmode="decimal" placeholder="Напр. 30, 30, 20 (дробові — через крапку: 12.5)" value="${esc(v.join(', '))}" aria-label="Частки">`;
        if (x.t === 'days') return `<span class="bc-tags">${C.DAYS.map((d, i) => `<label class="bc-tag"><input type="checkbox" data-k="${x.k}" data-i="${i}"${v[i] ? ' checked' : ''}>${d}</label>`).join('')}</span>`;
        if (x.t === 'tfs') return `<span class="bc-tags">${C.TFS.map(([m, l]) => `<label class="bc-tag"><input type="checkbox" data-k="${x.k}" data-v="${m}"${v.includes(m) ? ' checked' : ''}>${esc(l)}</label>`).join('')}</span>`;
        if (x.t === 'wins') return `<span class="bc-wins">${v.map((w, i) => `<span class="bc-win" data-i="${i}"><span class="bc-t">з</span>` +
            `<input class="bc-num bc-h" type="number" data-w="a" min="0" max="23" step="1" inputmode="numeric" value="${w.a}" aria-label="з години">` +
            `<span class="bc-t">до</span><input class="bc-num bc-h" type="number" data-w="b" min="1" max="24" step="1" inputmode="numeric" value="${w.b}" aria-label="до години">` +
            `<span class="bc-t">UTC</span><button type="button" class="bc-x" data-delwin="${i}" aria-label="Прибрати вікно">×</button></span>`).join('')}` +
            `${v.length < 3 ? '<button type="button" class="lv-btn bc-add" data-addwin>+ Додати вікно</button>' : ''}</span>`;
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

    // Сітка «Коли бот може входити»: дні тижня × години UTC
    function schedGrid() {
        const m = C.schedMask(cfg);
        const hours = Array.from({ length: 24 }, (_, h) => `<span class="bc-hh">${h % 6 ? '' : h}</span>`).join('');
        const rows = C.DAYS.map((d, i) => `<span class="bc-dd">${d}</span>` +
            Array.from({ length: 24 }, (_, h) => `<i class="${!m || m[i * 24 + h] ? 'on' : ''}"></i>`).join('')).join('');
        return `<div class="bc-sched" role="img" aria-label="Коли бот може входити: ${esc(C.summary(cfg).where.split(' · ').pop())}"><span></span>${hours}${rows}</div>`;
    }

    function row(r) {
        if (r.when && !r.when(cfg)) return '';
        const body = r.filters ? filters() : r.sched ? schedGrid() : r.p.map(part).join(' ');
        return `<div class="bc-row${r.off ? ' bc-off' : ''}"><span class="bc-l">${esc(r.l)}</span><div class="bc-p">${body}${r.off ? ` <em class="bc-soon">${esc(r.soon)}</em>` : ''}</div></div>`;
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
        const multi = {};
        document.querySelectorAll('#bcForm [data-k]').forEach(el => {
            const k = el.dataset.k;
            if (el.dataset.i !== undefined && el.type === 'checkbox') { (multi[k] = multi[k] || cfg[k].slice())[+el.dataset.i] = el.checked; return; }
            if (el.dataset.v !== undefined) { if (!multi[k]) multi[k] = []; if (el.checked) multi[k].push(+el.dataset.v); return; }
            raw[k] = el.type === 'checkbox' ? el.checked : k === 'bl' || k === 'shares' ? el.value.split(/[\s,;]+/).filter(Boolean).map(x => (k === 'shares' ? x.replace(',', '.') : x)) : el.value;
        });
        Object.assign(raw, multi);
        const wins = [...document.querySelectorAll('#bcForm .bc-win')].map(el => ({ a: el.querySelector('[data-w="a"]').value, b: el.querySelector('[data-w="b"]').value }));
        if (document.querySelector('#bcForm .bc-wins')) raw.win = wins;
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
            else if (b.dataset.addwin !== undefined) cfg = C.normalize({ ...cfg, win: [...cfg.win, { a: 18, b: 22 }] });
            else if (b.dataset.delwin !== undefined) cfg = C.normalize({ ...cfg, win: cfg.win.filter((_, i) => i !== +b.dataset.delwin) });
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
            const live = $('bcLive').checked;
            if (live && !saved.live && !confirm('Увімкнути торгівлю стратегією «Злам структури»? Бот сам відкриватиме й закриватиме угоди на Bybit Demo (до 100 $ на угоду) на монетах, що проходять ваші фільтри. Працює лише при увімкненому боті. На історії стратегія дала збиток — це спостереження на демо-рахунку.')) {
                $('bcLive').checked = false; return;
            }
            cfg = C.normalize({ ...cfg, live });
            $('bcSave').disabled = true; msg('Зберігаю…');
            try {
                await window.botSaveBos(cfg); saved = { live: cfg.live };
                msg(cfg.live ? 'Збережено. Бот торгує цією стратегією на Bybit Demo (якщо бот увімкнено).' : 'Стратегію збережено. Бот за нею не торгує.');
            }
            catch (e) { msg('Не збережено: ' + (e.message || e)); }
            finally { $('bcSave').disabled = false; }
        });
        render();
    }

    // bot.js викликає після читання налаштувань із бази
    window.botBosFill = raw => {
        cfg = C.normalize(raw || C.PRESETS.screens.cfg); saved = { live: cfg.live };
        if ($('bcLive')) $('bcLive').checked = cfg.live;
        render();
    };
    window.botBosLive = () => saved.live;
    window.botBosRead = () => { read(); return cfg; };
    window.addEventListener('DOMContentLoaded', () => { if ($('bcForm') && C) bind(); });
})();
