// Вкладка «Бот»: каталог стратегій (картки з профілями «Спокійний / Помірний / Агресивний» і перевіркою на історії).
// Логіка — js/trade/strat-core.js, тексти — js/trade/strat-catalog.js. Перевірка: хвилинні свічки публічного Bybit
// (до 5 сторінок по 1000 ≈ 3,5 доби) для однієї монети, усі три профілі одразу. Перемикач «Торгувати на Bybit Demo»
// (стратегії S.SAVE_IDS: за сигналом — S.LIVE_IDS, усереднення — S.DCA_ID) зберігає settings.strat = { id: { p, live, own, syms } } через bot.js → bot_save (2FA); сервер торгує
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
    // Профіль «Свій»: id → { on, p, v } — основа й змінені числа (S.normOwn); редагує конструктор (bot-own.js)
    const OWN_STORE = 'stOwn';
    let owns = {};
    try { owns = JSON.parse(localStorage.getItem(OWN_STORE) || '{}') || {}; } catch (e) { owns = {}; }
    // «Де шукати» (window.ScanCore): чернетка форми id → { on, mode, flt: [{ m, from, to }] у одиницях форми, bl: текст, tf, days, ses, h1, h2 }
    const X = window.ScanCore, SCAN_STORE = 'stScan';
    let ws = {};                           // збережене в цьому браузері (для стратегії, що торгує, — як на сервері), вигляд X.normScan
    try { ws = JSON.parse(localStorage.getItem(SCAN_STORE) || '{}') || {}; } catch (e) { ws = {}; }
    const drafts = {}, openScan = new Set();
    let allSyms = null, allLoading = null;  // усі пари USDT Bybit (для підказки й перевірки назви)
    let saved = {};                        // що збережено на сервері: { id: { p, live, syms } }
    const msgs = {};
    let stats = null;                      // підсумки угод стратегій на Bybit Demo (bot.js → botStratStats), null — ще не прочитано
    let pauses = {};                       // автопауза збиткових стратегій (bot_settings.strat_pause): { id: { at, note } }
    const profOf = id => S.normProfile(saved[id] && saved[id].live ? saved[id].p : prof[id]);   // для «Свого» — основа
    const isLive = id => !!(saved[id] && saved[id].live);
    const ownOf = id => (isLive(id) ? saved[id].own || null : owns[id] && owns[id].on ? S.normOwn(id, profOf(id), owns[id].v) : null);
    const cfgOf = id => { const own = ownOf(id); return { p: profOf(id), ...(own ? { own } : {}) }; };
    const coinsOf = id => S.normSyms(coins[id]) || [];
    const base = x => x.replace(/USDT$/, '');
    const scanOf = id => X.normScan(ws[id], { market: id !== S.DCA_ID });
    const isMarket = id => (scanOf(id) || {}).mode === 'market';
    const coinsTxt = id => { if (isMarket(id)) return `монетах з усього ринку Bybit (до ${X.MARKET_MAX} за запуск, за вашими фільтрами)`; const l = coinsOf(id); return l.length ? 'монетах ' + l.map(base).join(', ') : 'парах із налаштувань бота'; };
    const hasExits = id => id !== S.DCA_ID && S.SAVE_IDS.includes(id);
    const exitsOf = id => (hasExits(id) && xs[id] ? S.normExits(toExits(xs[id])) : null);
    const entry = (id, live, c = cfgOf(id)) => { const l = coinsOf(id), e = exitsOf(id), w = scanOf(id); return { p: c.p, live, ...(c.own ? { own: c.own } : {}), ...(l.length ? { syms: l } : {}), ...(e ? { exits: e } : {}), ...(w ? { scan: w } : {}) }; };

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
        const pr = S.profile(id, cfgOf(id)) || {}, D = S.EXITS_DEFAULT;
        return fromExits({ ...D, tp: { v: pr.rr || D.tp.v, u: 'rr' }, grid: pr.grid || 1, gridPct: pr.gridPct || 100, be: pr.be || 0,
            tr: pr.trail ? { v: pr.trail, u: 'natr' } : null, trFrom: { v: pr.trailFrom || D.trFrom.v, u: 'natr' }, tmr: pr.tmr || 0 }, false);
    }

    function badge(x) {
        if (isLive(x.id)) return '<span class="st-badge" data-k="live">Торгує на Bybit Demo</span>';
        if (x.needs === 'book') return '<span class="st-badge" data-k="book">Лише наживо</span>';
        return `<span class="st-badge" data-k="check">${S.SAVE_IDS.includes(x.id) ? 'Перевірка й торгівля' : 'Перевірка на історії'}</span>`;
    }

    // active — чий стовпчик виділити: профіль або 'own'
    function resHtml(r, active) {
        if (!r) return '';
        if (r.busy) return '<p class="st-note" role="status">Завантажую свічки й рахую…</p>';
        if (r.err) return `<p class="st-note st-err" role="status">${esc(r.err)}</p>`;
        const list = Object.keys(r.res), max = Math.max(1, ...list.map(p => Math.abs(r.res[p].sumPct)));
        const cols = list.map(p => {
            const x = r.res[p], cls = x.sumPct > 0 ? 'up' : x.sumPct < 0 ? 'dn' : '';
            return `<div class="st-col${p === active ? ' on' : ''}"><b>${esc(T.PROFILE_TXT[p].title)}</b>
<span class="st-big ${cls}">${x.n ? sign(x.sumPct) + ' %' : '—'}</span>
<span class="st-bar"><i class="${cls}" style="--w:${(Math.abs(x.sumPct) / max * 100).toFixed(0)}%"></i></span>
<span class="st-sm">${x.n} угод · ${x.n ? nf(x.winPct, 0) + ' % у плюс' : 'сигналів не було'}</span></div>`;
        }).join('');
        return `<div class="st-res" role="status" aria-label="Перевірка на історії ${esc(r.sym)}">
<p class="st-note">${esc(r.sym.replace(/USDT$/, ''))}, ${esc(r.span)} хвилинних свічок Bybit${r.ex ? ', зі своїми виходами' : ''}. Сума % — разом за всі угоди, від суми угоди, з комісіями.</p>
<div class="st-cols${list.length > 3 ? ' four' : ''}">${cols}</div></div>`;
    }

    function card(x) {
        const t = T.TEXT[x.id], fam = T.FAMILIES[x.family], own = ownOf(x.id), p = own ? 'own' : profOf(x.id);
        const seg = [...S.PROFS, ...(S.SAVE_IDS.includes(x.id) ? ['own'] : [])].map(q => `<button type="button" role="radio" data-prof="${q}" aria-checked="${q === p}" title="${esc(T.PROFILE_TXT[q].hint)}">${esc(T.PROFILE_TXT[q].title)}</button>`).join('');
        const ex = exitsOf(x.id);
        const facts = [...T.facts(x.id, S.profile(x.id, cfgOf(x.id))), ...(ex ? [T.exitsTxt(ex)] : []), ...(scanOf(x.id) ? [X.summary(scanOf(x.id))] : [])].map(f => `<li>${esc(f)}</li>`).join('');
        const act = (x.needs === 'book'
            ? '<p class="st-note">На історії не перевірити: історії стакану в Scope немає. Бот дивиться стакан Bybit раз на хвилину — це спрощена версія стратегії.</p>'
            : `<button type="button" class="lv-btn" data-test>Перевірити на історії</button><button type="button" class="lv-btn" data-report>Звіт за тижні й місяці</button>`) + (S.SAVE_IDS.includes(x.id)
                ? (isMarket(x.id) ? '' : coinsHtml(x)) + scanHtml(x.id) + (hasExits(x.id) ? exitsHtml(x) : '') + `<label class="st-live"><input type="checkbox" data-live${isLive(x.id) ? ' checked' : ''}> Торгувати на Bybit Demo</label>`
                : '')
            + (S.SAVE_IDS.includes(x.id) ? '<button type="button" class="lv-btn" data-own>Налаштувати в конструкторі</button>' : '') + (msgs[x.id] ? `<p class="st-note" role="status">${esc(msgs[x.id])}</p>` : '');
        return `<article class="st-card" data-id="${x.id}" data-fam="${x.family}">
<header><span class="st-fam"><span aria-hidden="true">${fam.icon}</span> ${esc(fam.title)}</span>${badge(x)}</header>
<h4>${esc(x.name)}</h4><p class="st-short">${esc(t.short)}</p>
<span class="st-seg" role="radiogroup" aria-label="Профіль ризику">${seg}</span>
<ul class="st-facts">${facts}</ul>
<details class="st-how"><summary>Як працює</summary><ol>${t.how.map(h => `<li>${esc(h)}</li>`).join('')}</ol></details>
${act}${pauseHtml(x.id)}${stopHtml(x.id, isLive(x.id))}${statsHtml(x.id)}<div class="st-out">${resHtml(results[x.id], p)}</div></article>`;
    }

    // «Зупинити й чекати» / «Закрити зараз» цієї стратегії (bot-stop.js)
    const stopHtml = (id, live) => (window.botStop ? window.botStop.card(id, live) : '');

    // Стратегію зупинила автопауза: причина й «Відновити» (bot.js)
    const pauseHtml = id => (Object.hasOwn(pauses, id) && pauses[id] && pauses[id].at
        ? `<div class="bo-pause" role="status"><p>${esc(pauses[id].note || 'Стратегія на паузі через збитки.')} Нових угод вона не відкриває, відкриті бот веде далі.</p><button type="button" class="lv-btn lv-on" data-strat-resume="${esc(id)}">Відновити</button></div>` : '');

    // Результат стратегії на Bybit Demo за 30 днів: показуємо, якщо стратегія торгує або вже мала угоди
    function statsHtml(id) {
        const x = stats && stats[id];
        if (!St || !stats || (!x && !isLive(id))) return '';
        return `<p class="st-live-res ${St.sign(x)}" role="status"><b>На Bybit Demo за 30 днів:</b> ${esc(St.line(x))}${x && St.fees(x) ? `<br>${esc(St.fees(x))}` : ''}</p>`;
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
    // «Де шукати»: свої монети чи весь ринок, фільтри скрінера, винятки, розклад
    function draftOf(id) {
        if (drafts[id]) return drafts[id];
        const w = scanOf(id) || {}, show = (m, v) => (v === null || v === undefined ? '' : String(+(v / X.METRICS[m].mul).toFixed(6)));
        return { on: !!w.on, mode: w.mode || 'list', flt: (w.flt || [{ m: 'vol24', from: 1e7, to: null }]).map(f => ({ m: f.m, from: show(f.m, f.from), to: show(f.m, f.to) })),
            bl: (w.bl || []).map(base).join(', '), tf: w.tf !== false, days: w.days || 'all', ses: w.ses || [], h1: w.h ? w.h[0] : '', h2: w.h ? w.h[1] : '' };
    }
    function scanHtml(id) {
        const f = draftOf(id), M = X.METRICS, sel = (a, b) => (a === b ? ' selected' : '');
        const row = (q, i) => `<li><select data-f="m" aria-label="Фільтр ${i + 1}: показник">${Object.entries(M).map(([k, m]) => `<option value="${k}"${sel(k, q.m)}>${esc(m.label)}</option>`).join('')}</select>
<span class="st-xr"><i>від</i><input type="text" inputmode="text" data-f="from" value="${esc(q.from)}" aria-label="Фільтр ${i + 1}: від"><i>до</i><input type="text" inputmode="text" data-f="to" value="${esc(q.to)}" aria-label="Фільтр ${i + 1}: до"><i>${esc(M[q.m].unit)}</i><button type="button" data-frm="${i}" aria-label="Прибрати фільтр ${i + 1}">×</button></span></li>`;
        const market = id !== S.DCA_ID && f.mode === 'market';
        return `<details class="st-scan"${openScan.has(id) ? ' open' : ''}><summary>Де шукати${scanOf(id) ? ' — увімкнено' : ''}</summary>
<label class="st-live"><input type="checkbox" data-w="on"${f.on ? ' checked' : ''}> Свої фільтри й розклад</label>
<div class="st-x">
${id === S.DCA_ID ? '' : `<span class="st-xl">Монети</span><span class="st-xr"><select data-w="mode" aria-label="Монети: де шукати"><option value="list"${sel(f.mode, 'list')}>свій список</option><option value="market"${sel(f.mode, 'market')}>весь ринок Bybit</option></select></span>`}
<span class="st-xl">Фільтри</span><span class="st-xr"><i>${f.flt.length ? 'мають виконуватись усі' : 'немає'}</i></span>
<ul class="st-flt">${f.flt.map(row).join('')}</ul>
${f.flt.length < X.MAX_FILTERS ? '<button type="button" class="lv-btn st-wide" data-fadd>Додати фільтр</button>' : ''}
${market ? `<span class="st-xl">Не торгуємо</span><span class="st-xr"><input type="text" class="st-bl" data-w="bl" value="${esc(f.bl)}" placeholder="PEPE, DOGE" autocomplete="off" spellcheck="false" aria-label="Чорний список монет через кому"></span>
<span class="st-xl"></span><label class="st-live"><input type="checkbox" data-w="tf"${f.tf ? ' checked' : ''}> Без акцій, індексів і сировини</label>` : ''}
<span class="st-xl">Дні</span><span class="st-xr"><select data-w="days" aria-label="Дні">${Object.entries(X.DAYS).map(([k, t]) => `<option value="${k}"${sel(k, f.days)}>${esc(t)}</option>`).join('')}</select></span>
<span class="st-xl">Сесії</span><span class="st-xr">${Object.entries(X.SESSIONS).map(([k, t]) => `<label class="st-ses"><input type="checkbox" data-ses="${k}"${f.ses.includes(k) ? ' checked' : ''}> ${esc(t)}</label>`).join('')}</span>
<span class="st-xl">Свої години</span><span class="st-xr"><i>з</i><input type="number" inputmode="numeric" min="0" max="23" step="1" data-w="h1" value="${esc(f.h1)}" aria-label="Година початку, UTC"><i>до</i><input type="number" inputmode="numeric" min="1" max="24" step="1" data-w="h2" value="${esc(f.h2)}" aria-label="Година кінця, UTC"><i>UTC</i></span>
</div>
<p class="st-note">Час — UTC (у Києві взимку +2 год, улітку +3). Без сесій і годин — цілодобово. Фільтри й розклад стосуються лише нових угод: відкриті бот веде далі. Натовп і великі — частка тих, хто стоїть у той самий бік, що й угода: «до 70» не пустить туди, де вже всі. Якщо даних для фільтра немає, бот не входить. Перевірка на історії цих налаштувань не враховує.</p>
<p class="st-note st-werr" role="alert" data-werr hidden></p>
<button type="button" class="lv-btn" data-wsave>Зберегти пошук</button></details>`;
    }
    const wIn = v => String(v === undefined ? '' : v).trim().replace(/\s/g, '').replace(',', '.').replace('−', '-');
    function readScan(box) {
        const v = k => box.querySelector(`[data-w="${k}"]`), val = (k, d) => (v(k) ? (v(k).type === 'checkbox' ? v(k).checked : v(k).value) : d);
        const id = box.closest('.st-card').dataset.id, was = draftOf(id);
        return { on: val('on', false), mode: val('mode', 'list'), days: val('days', 'all'), bl: val('bl', was.bl), tf: val('tf', was.tf), h1: val('h1', ''), h2: val('h2', ''),
            ses: [...box.querySelectorAll('[data-ses]:checked')].map(el => el.dataset.ses),
            flt: [...box.querySelectorAll('.st-flt li')].map(li => Object.fromEntries([...li.querySelectorAll('[data-f]')].map(el => [el.dataset.f, el.value]))) };
    }
    // Перемалювати лише цю форму: незбережене в інших картках лишається
    function redrawScan(id, box, draft) { drafts[id] = draft; openScan.add(id); box.outerHTML = scanHtml(id); }
    // Чернетка → { raw } для X.normScan або { err }
    function parseScan(f) {
        const flt = [];
        for (const [i, q] of f.flt.entries()) {
            const M = X.METRICS[q.m], from = wIn(q.from), to = wIn(q.to);
            if (from === '' && to === '') continue;
            if ([from, to].some(x => x !== '' && !Number.isFinite(+x))) return { err: `Фільтр ${i + 1} («${M.label}»): впишіть число.` };
            if (from !== '' && to !== '' && +from > +to) return { err: `Фільтр ${i + 1} («${M.label}»): «від» більше за «до».` };
            flt.push({ m: q.m, from: from === '' ? null : +from * M.mul, to: to === '' ? null : +to * M.mul });
        }
        const names = f.bl.split(/[\s,;]+/).filter(Boolean), bl = names.map(sym);
        if (f.mode === 'market' && bl.some(x => !x)) return { err: `«${names[bl.indexOf('')]}» — не схоже на назву монети.` };
        if (f.mode === 'market' && bl.length > X.MAX_BL) return { err: `У чорному списку не більше ${X.MAX_BL} монет.` };
        const h = f.h1 === '' && f.h2 === '' ? null : [+f.h1, +f.h2];
        if (h && (f.h1 === '' || f.h2 === '' || !Number.isInteger(h[0]) || !Number.isInteger(h[1]) || h[0] < 0 || h[0] > 23 || h[1] < 1 || h[1] > 24 || h[0] === h[1])) return { err: 'Свої години: початок 0–23, кінець 1–24, різні числа.' };
        return { raw: { on: f.on, mode: f.mode, flt, bl, tf: f.tf, days: f.days, ses: f.ses, h } };
    }
    function saveScan(id, box) {
        const f = readScan(box), r = f.on ? parseScan(f) : { raw: { on: false } };
        const w = r.err ? null : X.normScan(r.raw, { market: id !== S.DCA_ID });
        const err = r.err || (f.on && !w ? 'Нічого не задано: додайте фільтр, розклад або виберіть весь ринок.' : '');
        if (err) { const p = box.querySelector('[data-werr]'); p.textContent = err; p.hidden = false; return; }
        delete drafts[id];
        ws = { ...ws, [id]: w };
        try { localStorage.setItem(SCAN_STORE, JSON.stringify(ws)); } catch (e) { /* лише зручність цього браузера */ }
        if (isLive(id)) save(id, entry(id, true), w ? 'Пошук збережено: бот шукає нові угоди за ним.' : 'Свої фільтри вимкнено. Збережено.');
        else { msgs[id] = w ? 'Пошук збережено в цьому браузері; на сервер — коли ввімкнете «Торгувати на Bybit Demo».' : 'Свої фільтри вимкнено.'; render(); }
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
<button type="button" class="lv-btn" data-bos>Відкрити конструктор</button>${pauseHtml('bos')}${stopHtml('bos', !!(window.botBosLive && window.botBosLive()))}${statsHtml('bos')}</article>`;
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

    async function compute(id, s, cfg) {
        const c = await candles(s);
        if (c.t.length < 300) throw new Error('Замало свічок для перевірки.');
        const ex = exitsOf(id), one = x => S.summary(S.run(id, c, x, -Infinity, Infinity, ex), 100, 1000);
        const res = Object.fromEntries([...S.PROFS.map(p => [p, one(p)]), ...(cfg.own ? [['own', one(cfg)]] : [])]);
        return { sym: s, span: span(c), res, ex: !!ex };
    }
    async function test(id) { results[id] = { busy: true }; render(); results[id] = await check(id, cfgOf(id)); render(); }
    // Три готові профілі й свій варіант cfg = { p, own } на історії монети з поля «Монета для перевірки»
    async function check(id, cfg) {
        const s = sym($('stSym') && $('stSym').value);
        if (!s) return { err: 'Вкажіть монету, наприклад BTC.' };
        try {
            return await compute(id, s, cfg);
        } catch (e) { return { err: 'Не вдалося перевірити: ' + (e && e.message ? e.message : 'помилка мережі') }; }
    }

    function bind() {
        const box = $('stGrid');
        box.addEventListener('click', e => {
            const b = e.target.closest('button');
            const el = b && b.closest('.st-card');
            if (!b || !el) return;
            if (b.dataset.bos !== undefined) { if (window.botOwnOpen) window.botOwnOpen('bos'); return; }
            const id = el.dataset.id;
            if (b.dataset.report !== undefined) { if (window.botReportOpen) window.botReportOpen(id); return; }
            if (b.dataset.own !== undefined && window.botOwnOpen) { window.botOwnOpen(id); return; }
            if (b.dataset.prof) { chooseProfile(id, b.dataset.prof); return; }
            if (b.dataset.test !== undefined) test(id);
            if (b.dataset.add !== undefined) addCoin(id);
            if (b.dataset.xsave !== undefined) saveExits(id, el);
            const sc = b.closest('.st-scan');
            if (sc && b.dataset.wsave !== undefined) saveScan(id, sc);
            if (sc && b.dataset.fadd !== undefined) { const d = readScan(sc); redrawScan(id, sc, { ...d, flt: [...d.flt, { m: 'natr', from: '', to: '' }] }); }
            if (sc && b.dataset.frm !== undefined) { const d = readScan(sc); redrawScan(id, sc, { ...d, flt: d.flt.filter((_, i) => i !== +b.dataset.frm) }); }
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
        // «Де шукати»: інший показник — інші одиниці, інший режим — інші поля; решта лише запам'ятовується
        box.addEventListener('change', e => {
            const sc = e.target.closest('.st-scan');
            if (!sc) return;
            const id = sc.closest('.st-card').dataset.id, d = readScan(sc), k = e.target.dataset;
            if (k.f === 'm' || k.w === 'mode') {
                const at = [...sc.querySelectorAll('select')].indexOf(e.target);
                redrawScan(id, sc, d);
                box.querySelectorAll(`.st-card[data-id="${id}"] .st-scan select`)[at].focus();
            } else drafts[id] = d;
        });
        box.addEventListener('toggle', e => {
            const d = e.target, card = d.classList && d.classList.contains('st-exits') && d.closest('.st-card');
            const sc = d.classList && d.classList.contains('st-scan') && d.closest('.st-card');
            if (sc) { if (d.open) openScan.add(sc.dataset.id); else openScan.delete(sc.dataset.id); }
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

    const keep = (key, v) => { try { localStorage.setItem(key, JSON.stringify(v)); } catch (err) { /* лише зручність цього браузера */ } };
    // «Свій» без чисел відкриває конструктор; готовий профіль вимикає свої числа, але в браузері вони лишаються
    function chooseProfile(id, q) {
        const mine = owns[id], own = q === 'own' ? S.normOwn(id, mine && mine.p, mine && mine.v) : null;
        if (q === 'own' && !own) { if (window.botOwnOpen) window.botOwnOpen(id); return; }
        setProfile(id, own ? { p: S.normProfile(mine.p), own } : { p: q }, 'Профіль збережено: бот торгує з ним.');
        render();
    }
    function setProfile(id, c, ok) {
        prof = { ...prof, [id]: c.p }; keep(STORE, prof);
        owns = { ...owns, [id]: c.own ? { on: true, p: c.p, v: c.own } : { ...owns[id], on: false } }; keep(OWN_STORE, owns);
        return isLive(id) ? save(id, entry(id, true, c), ok) : null;
    }
    // Для конструктора (bot-own.js)
    window.botStratOwn = {
        get: id => ({ ...cfgOf(id), live: isLive(id), exits: !!exitsOf(id) }),
        check, resHtml,
        // для звіту (bot-report.js): те, з чим стратегія торгувала б зараз
        report: id => ({ cfg: cfgOf(id), exits: exitsOf(id), syms: isMarket(id) ? [] : coinsOf(id), title: T.PROFILE_TXT[ownOf(id) ? 'own' : profOf(id)].title }),
        async set(id, c) {
            const what = c.own ? 'Свій варіант' : `Профіль «${T.PROFILE_TXT[c.p].title}»`;
            if (!isLive(id)) {
                setProfile(id, c); msgs[id] = ''; render();
                return { ok: true, msg: `${what} збережено в цьому браузері; на сервер — коли ввімкнете «Торгувати на Bybit Demo» на картці.` };
            }
            const was = [prof, owns], ok = await setProfile(id, c, `${what} збережено: бот бере його для нових угод.`);
            if (!ok) { [prof, owns] = was; keep(STORE, prof); keep(OWN_STORE, owns); render(); }
            return { ok, msg: msgs[id] };
        },
    };

    const ASSIST = 'Поки торгує будь-яка стратегія, помічник бота власних нових угод не відкриває.';
    function confirmText(id, name) {
        const title = T.PROFILE_TXT[ownOf(id) ? 'own' : profOf(id)].title;
        if (S.BOOK_IDS.includes(id)) return `Увімкнути торгівлю стратегією «${name}» (профіль «${title}»)? Бот дивитиметься стакан Bybit на ${coinsTxt(id)} раз на хвилину і входитиме від великої заявки на Bybit Demo, до 100 $ на угоду, на одній монеті — не більше однієї угоди, сума — за вашим ризиком. Увага: цю стратегію не перевірено на історії (історії стакану немає), а справжні трейдери дивляться стакан щосекунди — тут лише спрощена версія. Працює лише при увімкненому боті. ${ASSIST}`;
        if (id !== S.DCA_ID) return `Увімкнути торгівлю стратегією «${name}» (профіль «${title}»)? Бот сам відкриватиме й закриватиме угоди на Bybit Demo на ${coinsTxt(id)}, до 100 $ на угоду, на одній монеті — не більше однієї угоди, сума — за вашим ризиком. Працює лише при увімкненому боті. ${ASSIST} Профілі не перевірені на довгій історії — це спостереження на демо-рахунку.`;
        const pr = S.profile(id, cfgOf(id)), worst = Math.ceil(S.DCA_MAX_USD * S.dcaSize(pr, 1, 1, Infinity).lossFrac);
        return `Увімкнути «${name}» (профіль «${title}»)? Сигналу тут немає: бот одразу купить на першій вільній з ${coinsOf(id).length ? 'вибраних монет (' + coinsOf(id).map(base).join(', ') + ')' : 'пар із налаштувань бота'} на Bybit Demo і поставить докупівлі нижче. Сума угоди — за вашим ризиком; якщо перший ордер виходить меншим за мінімум біржі, бот збільшує його до мінімуму, але вся угода разом із докупівлями — не більше ${S.DCA_MAX_USD} $ і не більше депозиту з налаштувань бота. Тоді збиток може бути більшим за ваш ризик: у найгіршому випадку (купив усі докупівлі, потім стоп) — до ${worst} $. Стоп на біржі на ${pr.sl} % нижче першої покупки. Кілька таких угод можуть іти одночасно на різних монетах (скільки — задає «Угод одночасно» в налаштуваннях бота; поруч з іншими стратегіями усереднення лишає їм хоча б одне місце), але всі угоди усереднення разом — не більше ${S.DCA_MAX_USD} $ і не більше депозиту, тож і найгірший збиток для всіх разом — до ${worst} $. Угода, довша за «Макс. час угоди» бота, закривається ринком (можливо, у мінусі). Якщо цієї стелі замало для мінімуму біржі на парі, бот її пропускає і пише чому. ${ASSIST}`;
    }

    async function save(id, v, ok) {
        if (typeof window.botSaveStrat !== 'function') return false;
        const next = { ...saved, [id]: v };
        let done = false;
        msgs[id] = 'Зберігаю…'; render();
        try { await window.botSaveStrat(next); saved = S.normLive(next); msgs[id] = ok; done = true; }
        catch (e) { msgs[id] = 'Не збережено: ' + (e && e.message ? e.message : e); }
        render();
        if (window.botOwnSync) window.botOwnSync();
        return done;
    }

    // bot.js викликає після читання угод стратегій (за 30 днів і відкриті)
    window.botStratPause = p => { pauses = p && typeof p === 'object' ? p : {}; render(); };
    window.botStratStats = rows => { stats = St && rows ? St.byStrategy(rows) : null; render(); };

    // bot.js викликає після читання налаштувань із бази. other — це інший бот: налаштування попереднього, що лишились у браузері,
    // не мають потрапити до нього, тож беремо лише збережене на сервері
    window.botStratFill = (raw, other) => {
        saved = S.normLive(raw);
        if (other) {
            prof = Object.fromEntries(Object.entries(saved).map(([id, x]) => [id, x.p])); coins = {}; xs = {}; owns = {}; ws = {};
            for (const id of Object.keys(drafts)) delete drafts[id];
            for (const id of Object.keys(msgs)) delete msgs[id];
        }
        for (const [id, x] of Object.entries(saved)) {
            if (x.live || x.syms) coins = { ...coins, [id]: x.syms || [] };   // сервер головний
            // стратегія торгує — головний сервер; вимкнена — із сервера, якщо в цьому браузері своїх налаштувань ще немає
            const take = (mine, v) => x.live || (v && !Object.hasOwn(mine, id));
            if (take(owns, x.own)) owns = { ...owns, [id]: x.own ? { on: true, p: x.p, v: x.own } : { ...owns[id], on: false } };
            if (!x.live && x.own && owns[id].on) prof = { ...prof, [id]: owns[id].p };
            if (take(ws, x.scan)) { ws = { ...ws, [id]: x.scan || null }; delete drafts[id]; }
            if (take(xs, x.exits) && hasExits(id)) xs = { ...xs, [id]: x.exits ? fromExits(x.exits, true) : { ...formOf(id), on: false } };
        }
        if (other) for (const [k, v] of [[STORE, prof], [SYMS_STORE, coins], [EXITS_STORE, xs], [OWN_STORE, owns], [SCAN_STORE, ws]]) keep(k, v);
        render();
        if (window.botOwnSync) window.botOwnSync(!!other);
    };

    window.addEventListener('DOMContentLoaded', () => { if ($('stGrid') && S && T && X) bind(); });
})();
