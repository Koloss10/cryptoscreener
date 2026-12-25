// Вкладка «Бот»: «Звіт на історії» — перевірка стратегії за 7, 30 або 90 днів на кількох монетах.
// Свічки 1 хв — публічний Bybit (сторінки по 1000), рахунок — StratCore.run із профілем, своїми числами й виходами з картки,
// підсумки — js/trade/strat-report.js. Лише читання: нічого не торгує й не зберігає на сервері.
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
    let report = null, unit = 'week';

    const symbols = text => S.normSyms([...new Set(String(text || '').toUpperCase().split(/[\s,;]+/).filter(Boolean).map(x => (/USDT$/.test(x) ? x : x + 'USDT')))]) || [];

    async function page(sym, p, signal) {
        for (let k = 1; ; k++) {
            try {
                const r = await fetch(`${HOST}/v5/market/kline?category=linear&symbol=${sym}&interval=1&limit=${PAGE}&start=${p.start}&end=${p.end}`, { signal: AbortSignal.any([signal, AbortSignal.timeout(15000)]) });
                if (!r.ok) throw new Error(`Bybit відповів ${r.status}`);
                const j = await r.json();
                if (!j || j.retCode !== 0) throw new Error(j && j.retMsg ? `Bybit: ${j.retMsg}` : 'Bybit: помилка');
                return (j.result && j.result.list) || [];
            } catch (e) {
                if (signal.aborted || k >= TRIES) throw e;
                await new Promise(res => setTimeout(res, 700 * k));
            }
        }
    }

    // Уся історія монети; будь-яка невдала сторінка — помилка монети, а не звіт із діркою
    async function history(sym, from, to, signal, tick) {
        const list = R.pages(from, to, PAGE), rows = [];
        let next = 0;
        await Promise.all(Array.from({ length: PARALLEL }, async () => {
            while (next < list.length) { rows.push(...await page(sym, list[next++], signal)); tick(); }
        }));
        return S.columns(rows, Date.now());
    }

    function status(text, err) { const el = $('srMsg'); el.textContent = text; el.classList.toggle('st-err', !!err); }

    async function start() {
        const id = $('srPick').value, days = +$('srDays').value, syms = symbols($('srSyms').value);
        if (!syms.length) { status('Вкажіть хоча б одну монету, наприклад BTC.', true); return; }
        if (syms.length > R.COINS_MAX) { status(`Не більше ${R.COINS_MAX} монет у звіті.`, true); return; }
        const own = window.botStratOwn.report(id), abort = new AbortController();
        const to = Math.floor(Date.now() / 60e3), from = to - days * R.DAY;
        const total = syms.length * R.pages(from - WARMUP, to, PAGE).length;
        let done = 0;
        const trades = [], coins = [], failed = [];
        const mine = job = { abort };
        report = null; render(); buttons();
        for (const sym of syms) {
            try {
                const c = await history(sym, from - WARMUP, to, abort.signal, () => { done++; status(`Завантажую ${base(sym)}: ${Math.round(done / total * 100)} %`); });
                if (c.t.length < 300) throw new Error('замало історії');
                trades.push(...S.run(id, c, own.cfg, from, to, own.exits).map(x => ({ ...x, sym })));
                coins.push({ sym, since: c.t[0] });
            } catch (e) {
                if (abort.signal.aborted) break;
                failed.push(`${base(sym)} (${e && e.message ? e.message : 'помилка мережі'})`);
            }
        }
        if (job !== mine) return;
        job = null; buttons();
        if (abort.signal.aborted) { status('Зупинено.'); return; }
        status(failed.length ? 'Не враховано: ' + failed.join(', ') + '.' : '', true);
        if (!coins.length) return;
        report = { ...R.build({ trades, coins, from, to }), id, title: own.title, ex: !!own.exits };
        if (!report.windows[unit]) unit = 'day';
        render();
    }

    function windowsHtml(r) {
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
        if (!r) { box.innerHTML = ''; return; }
        const x = S.LIST.find(q => q.id === r.id);
        const rows = r.coins.map(c => `<tr><th scope="row">${esc(base(c.sym))}${c.short !== null ? `<span class="st-sm"> з ${day(c.short)}</span>` : ''}</th><td>${c.n}</td><td>${c.n ? nf(c.winPct, 0) + ' %' : '—'}</td>
<td class="${c.n ? cls(c.pnlUsd) : ''}">${c.n ? usd(c.pnlUsd) : '—'}</td><td class="${cls(c.fresh)}">${c.n ? usd(c.fresh) : '—'}</td></tr>`).join('');
        box.innerHTML = `<div class="sr-res" role="status"><h4>${esc(x.name)} · ${esc(r.title)}${r.ex ? ' · свої виходи' : ''}</h4>
<p class="sr-verdict" data-k="${r.verdict}">${esc(VERDICT[r.verdict])}${r.oneCoin ? ` Увесь плюс дала одна монета — ${esc(base(r.oneCoin))}.` : ''}</p>
<div class="st-cols">${cell('Разом', r.total)}${cell(`Раніше, до ${day(r.split)}`, r.before)}${cell(`Свіжий, з ${day(r.split)}`, r.fresh)}</div>
<p class="st-note">По ${R.STAKE} $ на угоду, з комісіями. Найбільша просадка — ${nf(r.total.ddPct)} % від ${R.DEPOSIT} $.</p>
${windowsHtml(r)}
<div class="sr-scroll"><table class="sr-tbl"><thead><tr><th scope="col">Монета</th><th scope="col">Угод</th><th scope="col">У плюс</th><th scope="col">Результат</th><th scope="col">Свіжий</th></tr></thead><tbody>${rows}</tbody></table></div></div>`;
    }

    function buttons() { $('srGo').disabled = !!job; $('srStop').hidden = !job; }

    // Монети стратегії з картки; не вибрано — BTC, ETH, SOL
    function fill(id) {
        const list = window.botStratOwn.report(id).syms.slice(0, R.COINS_MAX);
        $('srSyms').value = (list.length ? list : ['BTCUSDT', 'ETHUSDT', 'SOLUSDT']).map(base).join(', ');
    }

    // Кнопка «Звіт за місяці» на картці стратегії
    window.botReportOpen = id => {
        $('srPick').value = id; fill(id);
        $('srTitle').scrollIntoView({ block: 'start' }); $('srGo').focus({ preventScroll: true });
    };

    window.addEventListener('DOMContentLoaded', () => {
        if (!$('srPick') || !S || !R || !T || !window.botStratOwn) return;
        $('srPick').innerHTML = S.LIST.filter(x => S.canRun(x.id)).map(x => `<option value="${x.id}">${esc(x.name)}</option>`).join('');
        $('srPick').addEventListener('change', () => fill($('srPick').value));
        $('srGo').addEventListener('click', start);
        $('srStop').addEventListener('click', () => { if (job) job.abort.abort(); });
        $('srOut').addEventListener('click', e => { const b = e.target.closest('[data-unit]'); if (b) { unit = b.dataset.unit; render(); $('srOut').querySelector(`[data-unit="${unit}"]`).focus(); } });
        fill($('srPick').value);
    });
})();
