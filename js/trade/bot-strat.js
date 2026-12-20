// Вкладка «Бот»: каталог стратегій (картки з профілями «Спокійний / Помірний / Агресивний» і перевіркою на історії).
// Логіка — js/trade/strat-core.js, тексти — js/trade/strat-catalog.js. Перевірка: хвилинні свічки публічного Bybit
// (до 5 сторінок по 1000 ≈ 3,5 доби) для однієї монети, усі три профілі одразу. Перемикач «Торгувати на Bybit Demo»
// (стратегії S.SAVE_IDS: за сигналом — S.LIVE_IDS, усереднення — S.DCA_ID) зберігає settings.strat = { id: { p, live } } через bot.js → bot_save (2FA); сервер торгує
// лише live === true. Профіль стратегії, що торгує, теж зберігається на сервері; решта — лише в цьому браузері.
(function () {
    'use strict';

    const S = window.StratCore, T = window.StratCatalog;
    const $ = id => document.getElementById(id);
    const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
    const nf = (v, d = 1) => (+v).toLocaleString('uk-UA', { minimumFractionDigits: d, maximumFractionDigits: d });
    const sign = v => (v > 0 ? '+' : v < 0 ? '−' : '') + nf(Math.abs(v));
    const HOST = 'https://api.bybit.com', PAGES = 5, PAGE = 1000, CACHE_MS = 5 * 60e3, STORE = 'stProf';
    const cache = new Map();
    const results = {};                    // id → { sym, res: { calm, mid, agro } } | { err } | { busy }
    let prof = {};
    try { prof = JSON.parse(localStorage.getItem(STORE) || '{}') || {}; } catch (e) { prof = {}; }
    let saved = {};                        // що збережено на сервері: { id: { p, live } }
    const msgs = {};
    const profOf = id => S.normProfile(saved[id] && saved[id].live ? saved[id].p : prof[id]);
    const isLive = id => !!(saved[id] && saved[id].live);

    function badge(x) {
        if (x.needs === 'book') return '<span class="st-badge" data-k="book">Лише опис</span>';
        if (isLive(x.id)) return '<span class="st-badge" data-k="live">Торгує на Bybit Demo</span>';
        return `<span class="st-badge" data-k="check">${S.SAVE_IDS.includes(x.id) ? 'Перевірка й торгівля' : 'Перевірка на історії'}</span>`;
    }

    function resHtml(id) {
        const r = results[id];
        if (!r) return '';
        if (r.busy) return '<p class="st-note" role="status">Завантажую свічки й рахую…</p>';
        if (r.err) return `<p class="st-note st-err" role="status">${esc(r.err)}</p>`;
        const max = Math.max(1, ...S.PROFS.map(p => Math.abs(r.res[p].sumPct)));
        const cols = S.PROFS.map(p => {
            const x = r.res[p], cls = x.sumPct > 0 ? 'up' : x.sumPct < 0 ? 'dn' : '';
            return `<div class="st-col${p === profOf(id) ? ' on' : ''}"><b>${esc(T.PROFILE_TXT[p].title)}</b>
<span class="st-big ${cls}">${x.n ? sign(x.sumPct) + ' %' : '—'}</span>
<span class="st-bar"><i class="${cls}" style="--w:${(Math.abs(x.sumPct) / max * 100).toFixed(0)}%"></i></span>
<span class="st-sm">${x.n} угод · ${x.n ? nf(x.winPct, 0) + ' % у плюс' : 'сигналів не було'}</span></div>`;
        }).join('');
        return `<div class="st-res" role="status" aria-label="Перевірка на історії ${esc(r.sym)}">
<p class="st-note">${esc(r.sym.replace(/USDT$/, ''))}, ${esc(r.span)} хвилинних свічок Bybit. Сума % — разом за всі угоди, від суми угоди, з комісіями.</p>
<div class="st-cols">${cols}</div></div>`;
    }

    function card(x) {
        const t = T.TEXT[x.id], fam = T.FAMILIES[x.family], p = profOf(x.id);
        const seg = S.PROFS.map(q => `<button type="button" role="radio" data-prof="${q}" aria-checked="${q === p}" title="${esc(T.PROFILE_TXT[q].hint)}">${esc(T.PROFILE_TXT[q].title)}</button>`).join('');
        const facts = T.facts(x.id, S.profile(x.id, p)).map(f => `<li>${esc(f)}</li>`).join('');
        const act = x.needs === 'book'
            ? '<p class="st-note">Потрібна історія стакану, якої в Scope немає, тож ні перевірити на історії, ні торгувати цією стратегією поки не можна.</p>'
            : `<button type="button" class="lv-btn" data-test>Перевірити на історії</button>` + (S.SAVE_IDS.includes(x.id)
                ? `<label class="st-live"><input type="checkbox" data-live${isLive(x.id) ? ' checked' : ''}> Торгувати на Bybit Demo</label>`
                : '')
            + (msgs[x.id] ? `<p class="st-note" role="status">${esc(msgs[x.id])}</p>` : '');
        return `<article class="st-card" data-id="${x.id}" data-fam="${x.family}">
<header><span class="st-fam"><span aria-hidden="true">${fam.icon}</span> ${esc(fam.title)}</span>${badge(x)}</header>
<h4>${esc(x.name)}</h4><p class="st-short">${esc(t.short)}</p>
<span class="st-seg" role="radiogroup" aria-label="Профіль ризику">${seg}</span>
<ul class="st-facts">${facts}</ul>
<details class="st-how"><summary>Як працює</summary><ol>${t.how.map(h => `<li>${esc(h)}</li>`).join('')}</ol></details>
${act}<div class="st-out">${resHtml(x.id)}</div></article>`;
    }

    function render() {
        const box = $('stGrid');
        if (!box) return;
        box.innerHTML = S.LIST.map(card).join('') + `<article class="st-card" data-fam="bos">
<header><span class="st-fam"><span aria-hidden="true">🏗️</span> Структура</span><span class="st-badge" data-k="check">Конструктор нижче</span></header>
<h4>Злам структури</h4><p class="st-short">Каскад рівнів і вхід на підході до першого з них. Повний конструктор з усіма налаштуваннями — нижче.</p>
<button type="button" class="lv-btn" data-bos>Відкрити конструктор</button></article>`;
    }

    function sym(v) {
        let s = String(v || '').trim().toUpperCase();
        if (s && !/USDT$/.test(s)) s += 'USDT';
        return /^[A-Z0-9]{2,20}USDT$/.test(s) ? s : '';
    }

    async function candles(s) {
        const hit = cache.get(s);
        if (hit && Date.now() - hit.at < CACHE_MS) return hit.c;
        const all = [];
        let end = null;
        for (let k = 0; k < PAGES; k++) {
            const r = await fetch(`${HOST}/v5/market/kline?category=linear&symbol=${s}&interval=1&limit=${PAGE}${end ? `&end=${end}` : ''}`, { signal: AbortSignal.timeout(15000) });
            if (!r.ok) throw new Error(`Bybit відповів ${r.status}`);
            const j = await r.json();
            if (!j || j.retCode !== 0) throw new Error(j && j.retMsg ? `Bybit: ${j.retMsg}` : 'Bybit: помилка');
            const list = (j.result && j.result.list) || [];
            all.push(...list);
            if (list.length < PAGE) break;
            end = Math.min(...list.map(x => +x[0])) - 1;
        }
        const c = S.columns(all, Date.now());
        cache.set(s, { at: Date.now(), c });
        return c;
    }

    const span = c => { const h = c.t.length / 60; return h >= 48 ? nf(h / 24, 1) + ' доби' : nf(h, 0) + ' год'; };

    async function test(id) {
        const s = sym($('stSym') && $('stSym').value);
        if (!s) { results[id] = { err: 'Вкажіть монету, наприклад BTC.' }; render(); return; }
        results[id] = { busy: true }; render();
        try {
            const c = await candles(s);
            if (c.t.length < 300) throw new Error('Замало свічок для перевірки.');
            const res = {};
            for (const p of S.PROFS) res[p] = S.summary(S.run(id, c, p), 100, 1000);
            results[id] = { sym: s, span: span(c), res };
        } catch (e) {
            results[id] = { err: 'Не вдалося перевірити: ' + (e && e.message ? e.message : 'помилка мережі') };
        }
        render();
    }

    function bind() {
        const box = $('stGrid');
        box.addEventListener('click', e => {
            const b = e.target.closest('button');
            const el = b && b.closest('.st-card');
            if (!b || !el) return;
            if (b.dataset.bos !== undefined) { const t = $('bcTitle'); if (t) t.scrollIntoView({ behavior: 'smooth', block: 'start' }); return; }
            const id = el.dataset.id;
            if (b.dataset.prof) {
                prof = { ...prof, [id]: b.dataset.prof };
                try { localStorage.setItem(STORE, JSON.stringify(prof)); } catch (err) { /* лише зручність цього браузера */ }
                if (isLive(id)) save(id, { p: b.dataset.prof, live: true }, 'Профіль збережено: бот торгує з ним.');
                render(); return;
            }
            if (b.dataset.test !== undefined) test(id);
        });
        box.addEventListener('change', e => {
            const el = e.target.closest('[data-live]'), card = el && el.closest('.st-card');
            if (!card) return;
            const id = card.dataset.id, on = el.checked, name = (S.LIST.find(x => x.id === id) || {}).name;
            if (on && !confirm(confirmText(id, name))) {
                el.checked = false; return;
            }
            save(id, { p: profOf(id), live: on }, on ? 'Збережено. Бот торгує цією стратегією на Bybit Demo (якщо бот увімкнено).' : 'Збережено. Бот цією стратегією більше не входить; відкриті угоди доведе до кінця.');
        });
        render();
    }

    const ASSIST = 'Поки торгує будь-яка стратегія, помічник бота власних нових угод не відкриває.';
    function confirmText(id, name) {
        const p = profOf(id), title = T.PROFILE_TXT[p].title;
        if (id !== S.DCA_ID) return `Увімкнути торгівлю стратегією «${name}» (профіль «${title}»)? Бот сам відкриватиме й закриватиме угоди на Bybit Demo на парах із налаштувань бота, до 100 $ на угоду, сума — за вашим ризиком. Працює лише при увімкненому боті. ${ASSIST} Профілі не перевірені на довгій історії — це спостереження на демо-рахунку.`;
        const pr = S.profile(id, p), worst = Math.ceil(S.DCA_MAX_USD * S.dcaSize(pr, 1, 1, Infinity).lossFrac);
        return `Увімкнути «${name}» (профіль «${title}»)? Сигналу тут немає: бот одразу купить на першій вільній парі з налаштувань бота на Bybit Demo і поставить докупівлі нижче. Сума угоди — за вашим ризиком; якщо перший ордер виходить меншим за мінімум біржі, бот збільшує його до мінімуму, але вся угода разом із докупівлями — не більше ${S.DCA_MAX_USD} $ і не більше депозиту з налаштувань бота. Тоді збиток може бути більшим за ваш ризик: у найгіршому випадку (купив усі докупівлі, потім стоп) — до ${worst} $. Стоп на біржі на ${pr.sl} % нижче першої покупки. Одна така угода за раз; поруч з іншими стратегіями — лише коли «Угод одночасно» більше за 1. Угода, довша за «Макс. час угоди» бота, закривається ринком (можливо, у мінусі). Якщо цієї стелі замало для мінімуму біржі на парі, бот її пропускає і пише чому. ${ASSIST}`;
    }

    async function save(id, v, ok) {
        if (typeof window.botSaveStrat !== 'function') return;
        const next = { ...saved, [id]: v };
        msgs[id] = 'Зберігаю…'; render();
        try { await window.botSaveStrat(next); saved = S.normLive(next); msgs[id] = ok; }
        catch (e) { msgs[id] = 'Не збережено: ' + (e && e.message ? e.message : e); }
        render();
    }

    // bot.js викликає після читання налаштувань із бази
    window.botStratFill = raw => { saved = S.normLive(raw); render(); };

    window.addEventListener('DOMContentLoaded', () => { if ($('stGrid') && S && T) bind(); });
})();
