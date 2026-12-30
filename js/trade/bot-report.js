// Вкладка «Бот»: «Звіт на історії» — перевірка стратегії за 7, 30 або 90 днів на кількох монетах.
// Свічки 1 хв — публічний Bybit (сторінки по 1000), рахунок — StratCore.run із профілем, своїми числами й виходами з картки,
// підсумки — js/trade/strat-report.js. Лише читання: нічого не торгує й не зберігає на сервері.
// Стратегії від плотності — на зібраній історії стакана (book-history.js, den-replay.js). «Точність: тики» — свічки й угоди Binance Futures,
// останні угоди перераховуються тик за тиком (tick-check.js). «Усі стратегії» — рейтинг усіх профілів на тих самих монетах.
(function () {
    'use strict';

    const S = window.StratCore, R = window.StratReport, T = window.StratCatalog;
    const $ = id => document.getElementById(id);
    const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
    const nf = (v, d = 1) => (+v).toLocaleString('uk-UA', { minimumFractionDigits: d, maximumFractionDigits: d });
    const usd = v => (v > 0 ? '+' : v < 0 ? '−' : '') + nf(Math.abs(v)) + ' $';
    const cls = v => (v > 0 ? 'up' : v < 0 ? 'dn' : '');
    const day = m => new Date(m * 60e3).toLocaleDateString('uk-UA', { day: '2-digit', month: '2-digit' });
    const base = s => s.replace(/USDT$/, '');
    const HOST = 'https://api.bybit.com', PAGE = 1000, PARALLEL = 5, TRIES = 3, WARMUP = R ? R.DAY : 0;   // доба до початку — для рівнів і волатильності
    const UNIT_TXT = { day: ['Дні', 'днів', 'по 1 дню'], week: ['Тижні', 'тижнів', 'по 7 днів'], month: ['Місяці', 'місяців', 'по 30 днів'] };
    const VERDICT = {
        few: `Замало угод для висновку: потрібно щонайменше ${R ? R.MIN_ALL : 30}, із них ${R ? R.MIN_FRESH : 10} у свіжому періоді.`,
        both: 'У плюсі й раніше, і у свіжому періоді. Це ще не гарантія: далі перевіряйте на Bybit Demo.',
        faded: 'Раніше плюс, а у свіжому періоді вже ні. Схоже, перевага зникла або її й не було.',
        late: 'Плюс лише у свіжому періоді, раніше був мінус. Це може бути випадковість.',
        minus: 'Мінус в обох періодах. Із цими налаштуваннями стратегія не заробляє.'
    };
    let job = null;                        // { abort } — звіт, що складається
    let report = null, unit = 'week', rank = null;
    const isBook = id => S.BOOK_IDS.includes(id);
    let denLive = null;                    // той самий модуль, що на сервері бота
    const loadDen = () => denLive || (denLive = import('../../supabase/functions/bot/den-live.mjs').catch(e => { denLive = null; throw e; }));

    const symbols = text => S.normSyms([...new Set(String(text || '').toUpperCase().split(/[\s,;]+/).filter(Boolean).map(x => (/USDT$/.test(x) ? x : x + 'USDT')))]) || [];

    const KLINES = {
        bybit: { url: (s, p) => `${HOST}/v5/market/kline?category=linear&symbol=${s}&interval=1&limit=${PAGE}&start=${p.start}&end=${p.end}`, name: 'Bybit',
            list: j => { if (!j || j.retCode !== 0) throw new Error(j && j.retMsg ? `Bybit: ${j.retMsg}` : 'Bybit: помилка'); return (j.result && j.result.list) || []; } },
        // у Binance обіг у $ — сьоме поле, у Bybit — шосте
        binance: { url: (s, p) => `https://fapi.binance.com/fapi/v1/klines?symbol=${s}&interval=1m&limit=${PAGE}&startTime=${p.start}&endTime=${p.end}`, name: 'Binance',
            list: j => { if (!Array.isArray(j)) throw new Error('Binance: помилка'); return j.map(k => [k[0], k[1], k[2], k[3], k[4], k[5], k[7]]); } }
    };
    async function page(sym, p, signal, src) {
        const K = KLINES[src];
        for (let k = 1; ; k++) {
            try {
                const r = await fetch(K.url(sym, p), { signal: AbortSignal.any([signal, AbortSignal.timeout(15000)]) });
                if (!r.ok) throw new Error(`${K.name} відповів ${r.status}`);
                return K.list(await r.json());
            } catch (e) {
                if (signal.aborted || k >= TRIES) throw e;
                await new Promise(res => setTimeout(res, 700 * k));
            }
        }
    }

    // Уся історія монети; будь-яка невдала сторінка — помилка монети, а не звіт із діркою
    async function history(sym, from, to, signal, tick, src = 'bybit') {
        const list = R.pages(from, to, PAGE), rows = [];
        let next = 0;
        await Promise.all(Array.from({ length: PARALLEL }, async () => {
            while (next < list.length) { rows.push(...await page(sym, list[next++], signal, src)); tick(); }
        }));
        return S.columns(rows, Date.now());
    }

    function status(text, err) { const el = $('srMsg'); el.textContent = text; el.classList.toggle('st-err', !!err); }

    async function start() {
        const id = $('srPick').value, days = +$('srDays').value, syms = symbols($('srSyms').value);
        if (!syms.length) { status('Вкажіть хоча б одну монету, наприклад BTC.', true); return; }
        if (syms.length > R.COINS_MAX) { status(`Не більше ${R.COINS_MAX} монет у звіті.`, true); return; }
        const all = id === 'all', own = all ? null : window.botStratOwn.report(id), abort = new AbortController(), ticks = $('srMode').value === 'ticks' && canTick(id), src = ticks ? 'binance' : 'bybit';
        const to = Math.floor(Date.now() / 60e3);
        let from = to - days * R.DAY, DN = null;
        let done = 0;
        const trades = [], coins = [], failed = [];
        const mine = job = { abort };
        report = rank = null; render(); buttons();
        if (isBook(id)) {
            try {
                status('Читаю історію стакана…');
                DN = await loadDen();
                const since = await window.bookHistory.since();
                if (since === null) throw new Error('її ще немає');
                from = Math.max(from, since);
            } catch (e) { if (job === mine) { job = null; buttons(); status('Історію стакана не прочитано: ' + (e && e.message ? e.message : e) + '.', true); } return; }
        }
        const total = syms.length * (R.pages(from - WARMUP, to, PAGE).length + (isBook(id) ? Math.ceil((to - from) / window.bookHistory.PAGE) : 0));
        const by = new Map(), series = new Map();
        let minutes = 0;
        for (const sym of syms) {
            try {
                const tick = () => { done++; status(`Завантажую ${base(sym)}: ${Math.round(done / total * 100)} %`); };
                const snaps = isBook(id) ? await window.bookHistory.load(sym, from, to, { signal: abort.signal, tick }) : null;
                const c = await history(sym, from - WARMUP, to, abort.signal, tick, src);
                if (c.t.length < 300) throw new Error('замало історії');
                if (all) await rankCoin(by, c, sym, from, to);
                else if (snaps) { minutes += snaps.size; trades.push(...window.DenReplay.run({ S, B: window.BosCore, DN }, id, c, snaps, own.cfg, from, to, own.exits).map(x => ({ ...x, sym }))); }
                else trades.push(...S.run(id, c, own.cfg, from, to, own.exits).map(x => ({ ...x, sym })));
                if (ticks) series.set(sym, c);
                coins.push({ sym, since: c.t[0] });
            } catch (e) {
                if (abort.signal.aborted) break;
                failed.push(`${base(sym)} (${e && e.message ? e.message : 'помилка мережі'})`);
            }
        }
        let checked = null, tickErr = '';
        if (ticks && !abort.signal.aborted && trades.length) {
            try { checked = await tickCheck(id, own, trades, series, abort.signal); }
            catch (e) { if (!abort.signal.aborted) tickErr = `Перевірка по тиках не вдалась: ${e && e.message ? e.message : e}. Нижче — розрахунок за хвилинними свічками. `; }
        }
        if (job !== mine) return;
        job = null; buttons();
        if (abort.signal.aborted) { status('Зупинено.'); return; }
        status(tickErr + (failed.length ? 'Не враховано: ' + failed.join(', ') + '.' : ''), true);
        if (!coins.length) return;
        if (all) { rank = { days, syms: coins.map(x => x.sym), rows: rankRows(by, from, to) }; render(); return; }
        report = { ...R.build({ trades, coins, from, to }), id, title: own.title, ex: !!own.exits, checked,
            book: isBook(id) ? { from, full: Math.min(100, Math.round(minutes / coins.length / Math.max(1, to - from) * 100)) } : null };
        if (!report.windows[unit]) unit = Object.keys(report.windows)[0] || 'week';
        render();
    }

    // ---------- рейтинг усіх стратегій і профілів ----------
    async function rankCoin(by, c, sym, from, to) {
        for (const x of S.LIST.filter(q => S.canRun(q.id))) for (const p of S.PROFS) {
            const key = x.id + '|' + p;
            by.set(key, [...(by.get(key) || []), ...S.run(x.id, c, { p }, from, to).map(q => ({ ...q, sym }))]);
            await new Promise(r => setTimeout(r));                         // не блокуємо сторінку й кнопку «Зупинити»
            if (job && job.abort.signal.aborted) throw new Error('зупинено');
        }
    }
    const rankRows = (by, from, to) => [...by].map(([key, trades]) => {
        const [id, p] = key.split('|'), r = R.build({ trades, coins: [], from, to });
        return { id, p, total: r.total, fresh: r.fresh, verdict: r.verdict };
    }).sort((a, b) => !!b.total.n - !!a.total.n || b.total.pnlUsd - a.total.pnlUsd);

    function rankHtml(r) {
        const rows = r.rows.map(x => {
            const live = window.botStratOwn.get(x.id).live;
            return `<tr><th scope="row">${esc(S.LIST.find(q => q.id === x.id).name)}<span class="st-sm">${esc(T.PROFILE_TXT[x.p].title)}</span>${live ? '<span class="st-sm">уже торгує</span>' : `<button type="button" class="lv-btn" data-take="${x.id}|${x.p}">Взяти</button>`}</th><td class="${cls(x.total.pnlUsd)}">${x.total.n ? usd(x.total.pnlUsd) : '—'}</td>
<td class="${cls(x.fresh.pnlUsd)}">${x.fresh.n ? usd(x.fresh.pnlUsd) : '—'}</td><td>${x.total.n}</td><td>${x.total.n ? nf(x.total.winPct, 0) + ' %' : '—'}</td></tr>`;
        }).join('');
        const good = r.rows.filter(x => x.verdict === 'both').length;
        return `<div class="sr-res" role="status"><h4>Усі стратегії за ${r.days} днів · ${esc(r.syms.map(base).join(', '))}</h4>
<p class="sr-verdict" data-k="${good ? 'late' : 'minus'}">${good ? `У плюсі й раніше, і у свіжому періоді: ${good} з ${r.rows.length}. Коли порівнюють стільки варіантів, кілька вийдуть у плюс випадково, тож спершу перевірте вибрану на інших монетах і на Bybit Demo.`
        : 'Жодна не була в плюсі і раніше, і у свіжому періоді з достатньою кількістю угод.'}</p>
<div class="sr-scroll"><table class="sr-tbl sr-rank"><thead><tr><th scope="col">Стратегія</th><th scope="col">Результат</th><th scope="col">Свіжий</th><th scope="col">Угод</th><th scope="col">У плюс</th></tr></thead><tbody>${rows}</tbody></table></div>
<p class="st-note">По ${R.STAKE} $ на угоду, з комісіями. «Взяти» ставить профіль на картку стратегії, торгівлю не вмикає.</p></div>`;
    }

    // ---------- перевірка останніх угод по тиках ----------
    const canTick = id => S.LIVE_IDS.includes(id);
    async function tickCheck(id, own, trades, series, signal) {
        const K = window.TickCheck, pr = S.profile(id, own.cfg), last = trades.slice().sort((a, b) => a.t - b.t).slice(-K.LAST);
        let asked = 0;
        const read = K.binanceTicks({ fetchImpl: (u, o) => fetch(u, o), signal, sleep: ms => new Promise(r => setTimeout(r, ms)), onRequest: () => { asked++; } }), pairs = [];
        for (const [k, x] of last.entries()) {
            if (signal.aborted) throw new Error('зупинено');
            status(`Перевіряю по тиках: угода ${k + 1} з ${last.length}…`);
            const c = series.get(x.sym), i = c.t.indexOf(x.t), n = own.exits ? own.exits.grid : pr.grid || 1, u = x.natr / 100 * x.entry;
            const plan = { i, dir: x.dir, entry: x.entry, stop: x.stop, target: x.target, natr: x.natr, u, level: x.entry, cas: [], takes: Array.from({ length: n }, (_, q) => x.entry + (x.target - x.entry) * (q + 1) / n) };
            const opt = S.mgOpt(pr, own.exits, plan, own.exits ? S.tickOf(c) : 0);
            const r = await K.replay(window.BosCore, c, plan, opt, m => read(x.sym, m));
            pairs.push({ was: x.ret, now: r.ret });
        }
        return { ...K.summary(pairs), asked };
    }
    const checkHtml = k => (!k ? '' : `<p class="st-note sr-ticks"><b>Перевірка по тиках, останні ${k.n} угод:</b> за свічками ${usd(k.was * R.STAKE / 100)}, по справжніх угодах біржі ${usd(k.now * R.STAKE / 100)}. Краще — ${k.better}, гірше — ${k.worse}, решта без змін.</p>`);

    function windowsHtml(r) {
        if (!Object.keys(r.windows).length) return '<p class="st-note">Для розбивки на дні й тижні історії ще замало.</p>';
        const w = r.windows[unit], [, many, size] = UNIT_TXT[unit], max = Math.max(1e-9, ...w.list.map(x => Math.abs(x.pnlUsd)));
        const tabs = Object.keys(r.windows).map(k => `<button type="button" role="radio" data-unit="${k}" aria-checked="${k === unit}">${UNIT_TXT[k][0]}</button>`).join('');
        const bars = w.list.map(x => {
            const text = `${day(x.from)}–${day(x.to)}: ${x.n ? `${usd(x.pnlUsd)}, угод ${x.n}` : 'угод не було'}`;
            return `<li class="${cls(x.pnlUsd)}" title="${esc(text)}" style="--h:${(Math.abs(x.pnlUsd) / max * 100).toFixed(0)}%"><i></i><span class="sr-only">${esc(text)}</span></li>`;
        }).join('');
        const last = w.list[w.list.length - 1];
        return `<div class="sr-win"><span class="st-seg" role="radiogroup" aria-label="Розмір вікна">${tabs}</span>
<p class="sr-count"><b>${w.plus} з ${w.active}</b> вікон у плюсі</p>
<p class="st-note">Вікна ${size}, від сьогодні назад${w.empty ? `; ще ${w.empty} без угод` : ''}${w.skipped ? `; найстаріші ${w.skipped} дн. не склали повного вікна` : ''}.</p>
<ol class="sr-bars" aria-label="Результат ${esc(many)}">${bars}</ol>
<p class="sr-axis st-note"><span>${day(w.list[0].from)}</span><span>${day(last.to)}</span></p></div>`;
    }

    const cell = (name, x) => `<div class="st-col"><b>${esc(name)}</b><span class="st-big ${cls(x.pnlUsd)}">${x.n ? usd(x.pnlUsd) : '—'}</span>
<span class="st-sm">${x.n ? `угод ${x.n} · ${nf(x.winPct, 0)} % у плюс · PF ${Number.isFinite(x.pf) ? nf(x.pf, 2) : '∞'}` : 'угод не було'}</span></div>`;

    function render() {
        const r = report, box = $('srOut');
        if (rank) { box.innerHTML = rankHtml(rank); return; }
        if (!r) { box.innerHTML = ''; return; }
        const x = S.LIST.find(q => q.id === r.id);
        const rows = r.coins.map(c => `<tr><th scope="row">${esc(base(c.sym))}${c.short !== null ? `<span class="st-sm"> з ${day(c.short)}</span>` : ''}</th><td>${c.n}</td><td>${c.n ? nf(c.winPct, 0) + ' %' : '—'}</td>
<td class="${c.n ? cls(c.pnlUsd) : ''}">${c.n ? usd(c.pnlUsd) : '—'}</td><td class="${cls(c.fresh)}">${c.n ? usd(c.fresh) : '—'}</td></tr>`).join('');
        box.innerHTML = `<div class="sr-res" role="status"><h4>${esc(x.name)} · ${esc(r.title)}${r.ex ? ' · свої виходи' : ''}</h4>
<p class="sr-verdict" data-k="${r.verdict}">${esc(VERDICT[r.verdict])}${r.oneCoin ? ` Увесь плюс дала одна монета — ${esc(base(r.oneCoin))}.` : ''}</p>
<div class="st-cols">${cell('Разом', r.total)}${cell(`Раніше, до ${day(r.split)}`, r.before)}${cell(`Свіжий, з ${day(r.split)}`, r.fresh)}</div>
<p class="st-note">По ${R.STAKE} $ на угоду, з комісіями. Найбільша просадка — ${nf(r.total.ddPct)} % від ${R.DEPOSIT} $.</p>
${r.book ? `<p class="st-note">Стакан записується з ${day(r.book.from)}: є ${r.book.full} % хвилин. Знімок раз на хвилину, тож швидких змін заявок не видно.</p>` : ''}${checkHtml(r.checked)}
${windowsHtml(r)}
<div class="sr-scroll"><table class="sr-tbl"><thead><tr><th scope="col">Монета</th><th scope="col">Угод</th><th scope="col">У плюс</th><th scope="col">Результат</th><th scope="col">Свіжий</th></tr></thead><tbody>${rows}</tbody></table></div></div>`;
    }

    function buttons() { $('srGo').disabled = !!job; $('srStop').hidden = !job; }

    // Монети стратегії з картки; не вибрано — BTC, ETH, SOL
    function fill(id) {
        $('srModeWrap').hidden = !canTick(id);
        if (id === 'all') { if (!$('srSyms').value) $('srSyms').value = 'BTC, ETH, SOL'; return; }
        const list = window.botStratOwn.report(id).syms.slice(0, R.COINS_MAX);
        $('srSyms').value = (list.length ? list.filter(s => !isBook(id) || window.bookHistory.COINS.includes(s)) : ['BTCUSDT', 'ETHUSDT', 'SOLUSDT']).map(base).join(', ');
    }

    // Кнопка «Звіт за місяці» на картці стратегії
    window.botReportOpen = id => {
        $('srPick').value = id; fill(id);
        $('srTitle').scrollIntoView({ block: 'start' }); $('srGo').focus({ preventScroll: true });
    };

    window.addEventListener('DOMContentLoaded', () => {
        if (!$('srPick') || !S || !R || !T || !window.botStratOwn) return;
        $('srPick').innerHTML = '<option value="all">Усі стратегії: рейтинг</option>' + S.LIST.map(x => `<option value="${x.id}">${esc(x.name)}</option>`).join('');
        $('srPick').addEventListener('change', () => fill($('srPick').value));
        $('srGo').addEventListener('click', start);
        $('srStop').addEventListener('click', () => { if (job) job.abort.abort(); });
        $('srOut').addEventListener('click', async e => {
            const t = e.target.closest('[data-take]');
            if (!t) return;
            const [id, p] = t.dataset.take.split('|');
            if (window.botStratOwn.get(id).live) { status('Ця стратегія вже торгує: профіль змінюйте на її картці.', true); return; }
            status((await window.botStratOwn.set(id, { p, own: null })).msg);
        });
        $('srPick').value = 'impFade';
        $('srOut').addEventListener('click', e => { const b = e.target.closest('[data-unit]'); if (b) { unit = b.dataset.unit; render(); $('srOut').querySelector(`[data-unit="${unit}"]`).focus(); } });
        fill($('srPick').value);
    });
})();
