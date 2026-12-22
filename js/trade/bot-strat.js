// Вкладка «Бот»: каталог стратегій (картки з профілями «Спокійний / Помірний / Агресивний» і перевіркою на історії).
// Логіка — js/trade/strat-core.js, тексти — js/trade/strat-catalog.js. Перевірка: хвилинні свічки публічного Bybit
// (до 5 сторінок по 1000 ≈ 3,5 доби) для однієї монети, усі три профілі одразу. Перемикач «Торгувати на Bybit Demo»
// (стратегії S.SAVE_IDS: за сигналом — S.LIVE_IDS, усереднення — S.DCA_ID) зберігає settings.strat = { id: { p, live, syms } } через bot.js → bot_save (2FA); сервер торгує
// лише live === true. exits — свої виходи (S.normExits; не для DCA) замість виходів профілю, і на історії, і на сервері. syms — свої монети стратегії (будь-які пари USDT Bybit, до S.STRAT_SYMS_MAX; не вибрано — пари бота).
// Профіль і монети стратегії, що торгує, зберігаються на сервері одразу; решта — лише в цьому браузері, доки торгівлю не ввімкнуто.
(function () {
    'use strict';

    const S = window.StratCore, T = window.StratCatalog, St = window.StratStats;
    const $ = id => document.getElementById(id);
    const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
    const nf = (v, d = 1) => (+v).toLocaleString('uk-UA', { minimumFractionDigits: d, maximumFractionDigits: d });
    const sign = v => (v > 0 ? '+' : v < 0 ? '−' : '') + nf(Math.abs(v));
    const HOST = 'https://api.bybit.com', PAGES = 5, PAGE = 1000, CACHE_MS = 5 * 60e3, STORE = 'stProf', SYMS_STORE = 'stSyms';
    const cache = new Map();
    const results = {};                    // id → { sym, res: { calm, mid, agro } } | { err } | { busy }
    let prof = {};
    try { prof = JSON.parse(localStorage.getItem(STORE) || '{}') || {}; } catch (e) { prof = {}; }
    let coins = {};                        // id → [монети] у цьому браузері (для стратегії, що торгує, — як на сервері)
    try { coins = JSON.parse(localStorage.getItem(SYMS_STORE) || '{}') || {}; } catch (e) { coins = {}; }
    // Свої виходи (S.normExits) у вигляді полів форми: id → { on, slU, slV, tpV, tpU, grid, gridPct, be, beOff, trU, trV, trFromV, trFromU, tmr }
    const EXITS_STORE = 'stExits';
    let xs = {};
    try { xs = JSON.parse(localStorage.getItem(EXITS_STORE) || '{}') || {}; } catch (e) { xs = {}; }
    const openEx = new Set();
    let allSyms = null, allLoading = null;  // усі пари USDT Bybit (для підказки й перевірки назви)
    let saved = {};                        // що збережено на сервері: { id: { p, live, syms } }
    const msgs = {};
    let stats = null;                      // підсумки угод стратегій на Bybit Demo (bot.js → botStratStats), null — ще не прочитано
    const profOf = id => S.normProfile(saved[id] && saved[id].live ? saved[id].p : prof[id]);
    const isLive = id => !!(saved[id] && saved[id].live);
    const coinsOf = id => S.normSyms(coins[id]) || [];
    const base = x => x.replace(/USDT$/, '');
    const coinsTxt = id => { const l = coinsOf(id); return l.length ? 'монетах ' + l.map(base).join(', ') : 'парах із налаштувань бота'; };
    const hasExits = id => id !== S.DCA_ID && S.SAVE_IDS.includes(id);
    const exitsOf = id => (hasExits(id) && xs[id] ? S.normExits(toExits(xs[id])) : null);
    const entry = (id, live, p = profOf(id)) => { const l = coinsOf(id), e = exitsOf(id); return { p, live, ...(l.length ? { syms: l } : {}), ...(e ? { exits: e } : {}) }; };

    // Поля форми ↔ виходи. Без своїх виходів поля заповнено з профілю (щоб було від чого почати)
    function toExits(f) {
        const d = (u, v) => (u && u !== 'off' && u !== 'struct' ? { v: +v, u } : null);
        return { on: f.on === true, sl: d(f.slU, f.slV), tp: d(f.tpU, f.tpV), grid: +f.grid, gridPct: +f.gridPct, be: +f.be, beOff: +f.beOff,
            tr: d(f.trU, f.trV), trFrom: d(f.trFromU, f.trFromV), tmr: +f.tmr };
    }
    function fromExits(e, on) {
        return { on, slU: e.sl ? e.sl.u : 'struct', slV: e.sl ? e.sl.v : 1, tpV: e.tp.v, tpU: e.tp.u, grid: e.grid, gridPct: e.gridPct, be: e.be, beOff: e.beOff,
            trU: e.tr ? e.tr.u : 'off', trV: e.tr ? e.tr.v : 1, trFromV: e.trFrom.v, trFromU: e.trFrom.u, tmr: e.tmr };
    }
    function formOf(id) {
        if (xs[id]) return xs[id];
        const pr = S.profile(id, profOf(id)) || {}, D = S.EXITS_DEFAULT;
        return fromExits({ ...D, tp: { v: pr.rr || D.tp.v, u: 'rr' }, grid: pr.grid || 1, gridPct: pr.gridPct || 100, be: pr.be || 0,
            tr: pr.trail ? { v: pr.trail, u: 'natr' } : null, trFrom: { v: pr.trailFrom || D.trFrom.v, u: 'natr' }, tmr: pr.tmr || 0 }, false);
    }

    function badge(x) {
        if (isLive(x.id)) return '<span class="st-badge" data-k="live">Торгує на Bybit Demo</span>';
        if (x.needs === 'book') return '<span class="st-badge" data-k="book">Лише наживо</span>';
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
<p class="st-note">${esc(r.sym.replace(/USDT$/, ''))}, ${esc(r.span)} хвилинних свічок Bybit${r.ex ? ', зі своїми виходами' : ''}. Сума % — разом за всі угоди, від суми угоди, з комісіями.</p>
<div class="st-cols">${cols}</div></div>`;
    }

    function card(x) {
        const t = T.TEXT[x.id], fam = T.FAMILIES[x.family], p = profOf(x.id);
        const seg = S.PROFS.map(q => `<button type="button" role="radio" data-prof="${q}" aria-checked="${q === p}" title="${esc(T.PROFILE_TXT[q].hint)}">${esc(T.PROFILE_TXT[q].title)}</button>`).join('');
        const ex = exitsOf(x.id);
        const facts = [...T.facts(x.id, S.profile(x.id, p)), ...(ex ? [T.exitsTxt(ex)] : [])].map(f => `<li>${esc(f)}</li>`).join('');
        const act = (x.needs === 'book'
            ? '<p class="st-note">На історії не перевірити: історії стакану в Scope немає. Бот дивиться стакан Bybit раз на хвилину — це спрощена версія стратегії.</p>'
            : `<button type="button" class="lv-btn" data-test>Перевірити на історії</button>`) + (S.SAVE_IDS.includes(x.id)
                ? coinsHtml(x) + (hasExits(x.id) ? exitsHtml(x) : '') + `<label class="st-live"><input type="checkbox" data-live${isLive(x.id) ? ' checked' : ''}> Торгувати на Bybit Demo</label>`
                : '')
            + (msgs[x.id] ? `<p class="st-note" role="status">${esc(msgs[x.id])}</p>` : '');
        return `<article class="st-card" data-id="${x.id}" data-fam="${x.family}">
<header><span class="st-fam"><span aria-hidden="true">${fam.icon}</span> ${esc(fam.title)}</span>${badge(x)}</header>
<h4>${esc(x.name)}</h4><p class="st-short">${esc(t.short)}</p>
<span class="st-seg" role="radiogroup" aria-label="Профіль ризику">${seg}</span>
<ul class="st-facts">${facts}</ul>
<details class="st-how"><summary>Як працює</summary><ol>${t.how.map(h => `<li>${esc(h)}</li>`).join('')}</ol></details>
${act}${statsHtml(x.id)}<div class="st-out">${resHtml(x.id)}</div></article>`;
    }

    // Результат стратегії на Bybit Demo за 30 днів: показуємо, якщо стратегія торгує або вже мала угоди
    function statsHtml(id) {
        const x = stats && stats[id];
        if (!St || !stats || (!x && !isLive(id))) return '';
        return `<p class="st-live-res ${St.sign(x)}" role="status"><b>На Bybit Demo за 30 днів:</b> ${esc(St.line(x))}</p>`;
    }

    // «Свої виходи»: стоп, тейк, сітка й частка позиції, беззбиток, трейлінг, таймер — у %, × NATR або тіках
    function exitsHtml(x) {
        const f = formOf(x.id), id = x.id;
        const opt = (k, list) => `<select data-x="${k}" aria-label="${esc(list.label)}">${list.o.map(([v, t]) => `<option value="${v}"${String(f[k]) === v ? ' selected' : ''}>${esc(t)}</option>`).join('')}</select>`;
        const off = k => (k === 'slV' && f.slU === 'struct') || ((k === 'trV' || k === 'trFromV' || k === 'trFromU') && f.trU === 'off');
        const num = (k, min, max, step, label) => `<input type="number" inputmode="decimal" data-x="${k}" min="${min}" max="${max}" step="${step}" value="${esc(f[k])}" aria-label="${esc(label)}"${off(k) ? ' hidden' : ''}>`;
        const U = [['pct', '% ціни'], ['natr', '× NATR'], ['tick', 'тіків']];
        return `<details class="st-exits"${openEx.has(id) ? ' open' : ''}><summary>Свої виходи${exitsOf(id) ? ' — увімкнено' : ''}</summary>
<label class="st-live"><input type="checkbox" data-x="on"${f.on ? ' checked' : ''}> Свої виходи замість профілю</label>
<div class="st-x">
<span class="st-xl">Стоп</span><span class="st-xr">${opt('slU', { label: 'Стоп: де', o: [['struct', 'за структурою'], ...U] })}${num('slV', 0.05, 10000, 'any', 'Стоп: відстань')}</span>
<span class="st-xl">Тейк</span><span class="st-xr">${num('tpV', 0.05, 10000, 'any', 'Тейк: відстань')}${opt('tpU', { label: 'Тейк: одиниці', o: [['rr', 'стопів'], ...U] })}</span>
<span class="st-xl">Сітка</span><span class="st-xr">${num('grid', 1, 10, 1, 'Тейків сіткою')}<i>тейків закривають</i>${num('gridPct', 10, 100, 5, 'Частка позиції, %')}<i>% позиції</i></span>
<span class="st-xl">Беззбиток</span><span class="st-xr"><i>після тейка №</i>${num('be', 0, 10, 1, 'Беззбиток після тейка №')}<i>+</i>${num('beOff', 0, 5, 0.01, 'Зсув беззбитку, %')}<i>%</i></span>
<span class="st-xl">Трейлінг</span><span class="st-xr">${opt('trU', { label: 'Трейлінг: одиниці', o: [['off', 'без трейлінгу'], ...U] })}${num('trV', 0.05, 10000, 'any', 'Трейлінг: відстань')}</span>
<span class="st-xl"></span><span class="st-xr" data-xtr${f.trU === 'off' ? ' hidden' : ''}><i>вмикати після ходу</i>${num('trFromV', 0.05, 10000, 'any', 'Трейлінг після ходу')}${opt('trFromU', { label: 'Хід: одиниці', o: U })}</span>
<span class="st-xl">Таймер</span><span class="st-xr">${num('tmr', 0, 10080, 1, 'Таймер, хв')}<i>хв (0 — без таймера)</i></span>
</div>
<p class="st-note">Відстані — від ціни входу. Тік — крок ціни біржі (на історії його оцінено за свічками). Стоп — не далі 5 % від входу: далі бот підтягує його до 5 %. Решту позиції після сітки закриває стоп, трейлінг або таймер.</p>
<button type="button" class="lv-btn" data-xsave>Зберегти виходи</button></details>`;
    }
    function readForm(card) {
        const f = {};
        for (const el of card.querySelectorAll('[data-x]')) f[el.dataset.x] = el.type === 'checkbox' ? el.checked : el.value;
        return f;
    }
    function saveExits(id, card) {
        const f = readForm(card), e = S.normExits(toExits(f));
        xs = { ...xs, [id]: e ? fromExits(e, true) : { ...f, on: false } };
        try { localStorage.setItem(EXITS_STORE, JSON.stringify(xs)); } catch (err) { /* лише зручність цього браузера */ }
        if (isLive(id)) save(id, entry(id, true), e ? 'Виходи збережено: бот веде з ними нові угоди (відкриті — як були).' : 'Виходи — як у профілі. Збережено.');
        else { msgs[id] = e ? 'Виходи збережено в цьому браузері; на сервер — коли ввімкнете «Торгувати на Bybit Demo». Перевірка на історії вже бере їх.' : 'Виходи — як у профілі.'; render(); }
    }

    function coinsHtml(x) {
        const l = coinsOf(x.id);
        const chips = l.map(c => `<li><span>${esc(base(c))}</span><button type="button" data-rm="${esc(c)}" aria-label="Прибрати ${esc(base(c))}">×</button></li>`).join('');
        return `<div class="st-coins"><span class="st-note">${l.length ? `Монети стратегії (${l.length} з ${S.STRAT_SYMS_MAX}):` : 'Монети: не вибрано — бот бере пари з налаштувань бота.'}</span>
${l.length ? `<ul class="st-chips">${chips}</ul>` : ''}<span class="st-add"><input type="text" list="stAll" data-coin autocomplete="off" spellcheck="false" placeholder="Монета, напр. DOGE" aria-label="Додати монету для «${esc(x.name)}»"><button type="button" class="lv-btn" data-add>Додати</button></span></div>`;
    }

    // Усі пари USDT Bybit (публічний список, без ключів) — підказка в полі «Монета» і перевірка назви
    function loadAll() {
        if (allSyms || allLoading) return allLoading;
        allLoading = (async () => {
            const out = [];
            let cursor = '';
            for (let k = 0; k < 5; k++) {
                const r = await fetch(`${HOST}/v5/market/instruments-info?category=linear&limit=1000${cursor ? '&cursor=' + encodeURIComponent(cursor) : ''}`, { signal: AbortSignal.timeout(15000) });
                const j = r.ok ? await r.json() : null;
                if (!j || j.retCode !== 0) throw new Error('список монет недоступний');
                for (const x of (j.result && j.result.list) || []) if (x.quoteCoin === 'USDT' && x.status === 'Trading' && /^[A-Z0-9]{2,20}USDT$/.test(x.symbol)) out.push(x.symbol);
                cursor = j.result && j.result.nextPageCursor;
                if (!cursor) break;
            }
            allSyms = new Set(out);
            const dl = $('stAll');
            if (dl) dl.innerHTML = [...allSyms].sort().map(x => `<option value="${esc(base(x))}"></option>`).join('');
        })().catch(() => { allLoading = null; });
        return allLoading;
    }

    function setCoins(id, list, text) {
        coins = { ...coins, [id]: list };
        try { localStorage.setItem(SYMS_STORE, JSON.stringify(coins)); } catch (err) { /* лише зручність цього браузера */ }
        if (isLive(id)) save(id, entry(id, true), text + ' Бот торгує на них.');
        else { msgs[id] = text + ' Збережуться на сервері, коли ввімкнете «Торгувати на Bybit Demo».'; render(); }
    }

    function addCoin(id) {
        const inp = document.querySelector(`.st-card[data-id="${id}"] [data-coin]`), c = sym(inp && inp.value), l = coinsOf(id);
        if (!c) { msgs[id] = 'Вкажіть монету, наприклад DOGE.'; render(); return; }
        if (allSyms && !allSyms.has(c)) { msgs[id] = `${base(c)}: такої пари USDT на Bybit немає.`; render(); return; }
        if (l.includes(c)) { msgs[id] = `${base(c)} уже вибрано.`; render(); return; }
        if (l.length >= S.STRAT_SYMS_MAX) { msgs[id] = `Не більше ${S.STRAT_SYMS_MAX} монет на стратегію.`; render(); return; }
        setCoins(id, [...l, c], `Додано ${base(c)}.`);
        const again = document.querySelector(`.st-card[data-id="${id}"] [data-coin]`);
        if (again) again.focus();
    }

    function render() {
        const box = $('stGrid');
        if (!box) return;
        box.innerHTML = S.LIST.map(card).join('') + `<article class="st-card" data-fam="bos">
<header><span class="st-fam"><span aria-hidden="true">🏗️</span> Структура</span><span class="st-badge" data-k="check">Конструктор нижче</span></header>
<h4>Злам структури</h4><p class="st-short">Каскад рівнів і вхід на підході до першого з них. Повний конструктор з усіма налаштуваннями — нижче.</p>
<button type="button" class="lv-btn" data-bos>Відкрити конструктор</button>${statsHtml('bos')}</article>`;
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
            for (const p of S.PROFS) res[p] = S.summary(S.run(id, c, p, -Infinity, Infinity, exitsOf(id)), 100, 1000);
            results[id] = { sym: s, span: span(c), res, ex: !!exitsOf(id) };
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
                if (isLive(id)) save(id, entry(id, true, b.dataset.prof), 'Профіль збережено: бот торгує з ним.');
                render(); return;
            }
            if (b.dataset.test !== undefined) test(id);
            if (b.dataset.add !== undefined) addCoin(id);
            if (b.dataset.xsave !== undefined) saveExits(id, el);
            if (b.dataset.rm) setCoins(id, coinsOf(id).filter(c => c !== b.dataset.rm), `Прибрано ${base(b.dataset.rm)}.`);
        });
        box.addEventListener('keydown', e => {
            const el = e.target.closest('[data-coin]'), card = el && el.closest('.st-card');
            if (card && e.key === 'Enter') { e.preventDefault(); addCoin(card.dataset.id); }
        });
        // поля, що не мають сенсу (відстань стопа «за структурою», трейлінг вимкнено), ховаються
        box.addEventListener('change', e => {
            const el = e.target.closest('[data-x="slU"], [data-x="trU"]'), card = el && el.closest('.st-card');
            if (!card) return;
            if (el.dataset.x === 'slU') card.querySelector('[data-x="slV"]').hidden = el.value === 'struct';
            else { card.querySelector('[data-x="trV"]').hidden = el.value === 'off'; card.querySelector('[data-xtr]').hidden = el.value === 'off'; }
        });
        box.addEventListener('toggle', e => {
            const d = e.target, card = d.classList && d.classList.contains('st-exits') && d.closest('.st-card');
            if (card) { if (d.open) openEx.add(card.dataset.id); else openEx.delete(card.dataset.id); }
        }, true);
        document.addEventListener('focusin', e => { if (e.target.closest && e.target.closest('[data-coin], #stSym')) loadAll(); });
        box.addEventListener('change', e => {
            const el = e.target.closest('[data-live]'), card = el && el.closest('.st-card');
            if (!card) return;
            const id = card.dataset.id, on = el.checked, name = (S.LIST.find(x => x.id === id) || {}).name;
            if (on && !confirm(confirmText(id, name))) {
                el.checked = false; return;
            }
            save(id, entry(id, on), on ? 'Збережено. Бот торгує цією стратегією на Bybit Demo (якщо бот увімкнено).' : 'Збережено. Бот цією стратегією більше не входить; відкриті угоди доведе до кінця.');
        });
        render();
    }

    const ASSIST = 'Поки торгує будь-яка стратегія, помічник бота власних нових угод не відкриває.';
    function confirmText(id, name) {
        const p = profOf(id), title = T.PROFILE_TXT[p].title;
        if (S.BOOK_IDS.includes(id)) return `Увімкнути торгівлю стратегією «${name}» (профіль «${title}»)? Бот дивитиметься стакан Bybit на ${coinsTxt(id)} раз на хвилину і входитиме від великої заявки на Bybit Demo, до 100 $ на угоду, на одній монеті — не більше однієї угоди, сума — за вашим ризиком. Увага: цю стратегію не перевірено на історії (історії стакану немає), а справжні трейдери дивляться стакан щосекунди — тут лише спрощена версія. Працює лише при увімкненому боті. ${ASSIST}`;
        if (id !== S.DCA_ID) return `Увімкнути торгівлю стратегією «${name}» (профіль «${title}»)? Бот сам відкриватиме й закриватиме угоди на Bybit Demo на ${coinsTxt(id)}, до 100 $ на угоду, на одній монеті — не більше однієї угоди, сума — за вашим ризиком. Працює лише при увімкненому боті. ${ASSIST} Профілі не перевірені на довгій історії — це спостереження на демо-рахунку.`;
        const pr = S.profile(id, p), worst = Math.ceil(S.DCA_MAX_USD * S.dcaSize(pr, 1, 1, Infinity).lossFrac);
        return `Увімкнути «${name}» (профіль «${title}»)? Сигналу тут немає: бот одразу купить на першій вільній з ${coinsOf(id).length ? 'вибраних монет (' + coinsOf(id).map(base).join(', ') + ')' : 'пар із налаштувань бота'} на Bybit Demo і поставить докупівлі нижче. Сума угоди — за вашим ризиком; якщо перший ордер виходить меншим за мінімум біржі, бот збільшує його до мінімуму, але вся угода разом із докупівлями — не більше ${S.DCA_MAX_USD} $ і не більше депозиту з налаштувань бота. Тоді збиток може бути більшим за ваш ризик: у найгіршому випадку (купив усі докупівлі, потім стоп) — до ${worst} $. Стоп на біржі на ${pr.sl} % нижче першої покупки. Кілька таких угод можуть іти одночасно на різних монетах (скільки — задає «Угод одночасно» в налаштуваннях бота; поруч з іншими стратегіями усереднення лишає їм хоча б одне місце), але всі угоди усереднення разом — не більше ${S.DCA_MAX_USD} $ і не більше депозиту, тож і найгірший збиток для всіх разом — до ${worst} $. Угода, довша за «Макс. час угоди» бота, закривається ринком (можливо, у мінусі). Якщо цієї стелі замало для мінімуму біржі на парі, бот її пропускає і пише чому. ${ASSIST}`;
    }

    async function save(id, v, ok) {
        if (typeof window.botSaveStrat !== 'function') return;
        const next = { ...saved, [id]: v };
        msgs[id] = 'Зберігаю…'; render();
        try { await window.botSaveStrat(next); saved = S.normLive(next); msgs[id] = ok; }
        catch (e) { msgs[id] = 'Не збережено: ' + (e && e.message ? e.message : e); }
        render();
    }

    // bot.js викликає після читання угод стратегій (за 30 днів і відкриті)
    window.botStratStats = rows => { stats = St ? St.byStrategy(rows) : null; render(); };

    // bot.js викликає після читання налаштувань із бази
    window.botStratFill = raw => {
        saved = S.normLive(raw);
        for (const [id, x] of Object.entries(saved)) {
            if (x.live || x.syms) coins = { ...coins, [id]: x.syms || [] };   // сервер головний
            if (x.live && hasExits(id)) xs = { ...xs, [id]: x.exits ? fromExits(x.exits, true) : { ...formOf(id), on: false } };
        }
        render();
    };

    window.addEventListener('DOMContentLoaded', () => { if ($('stGrid') && S && T) bind(); });
})();
