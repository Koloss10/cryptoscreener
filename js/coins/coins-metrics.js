// Додаткові метрики списку «Монети» (понад Metrics.buildRow і row-extras.js): кожна колонка описана одним рядком
// і рахується лише тоді, коли її вибрано. Джерело — хвилинні свічки потоку (до 8 год). Без DOM і мережі.
// Тести: tests/coins-metrics.test.js.
(function (root) {
    'use strict';

    const req = (file, name) => (typeof module !== 'undefined' && module.exports ? require(file) : root[name]);
    const M = req('../shell/metrics.js', 'Metrics');
    const X = req('../shell/row-extras.js', 'RowExtras');
    const I = req('../charts/indicators-core.js', 'IndicatorsCore');

    const fin = v => typeof v === 'number' && Number.isFinite(v);
    const last = a => { const v = a.length ? a[a.length - 1] : null; return fin(v) ? v : null; };
    const div = (a, b) => (fin(a) && fin(b) && b > 0 ? a / b : null);
    const diff = (a, b) => (fin(a) && fin(b) ? a - b : null);
    const offPct = (price, base) => { const r = div(price, base); return r === null ? null : (r - 1) * 100; };

    // Сума поля свічок за n хвилин; бракує хоч одного значення — null (Bybit не дає угод і ринкових покупок)
    function sumOf(cs, n, key) {
        if (cs.length < n) return null;
        let s = 0;
        for (let i = cs.length - n; i < cs.length; i++) { const v = cs[i][key]; if (!fin(v)) return null; s += v; }
        return s;
    }
    function range(cs, n) {
        if (cs.length < n) return null;
        let high = -Infinity, low = Infinity, highAt = 0, lowAt = 0;
        for (let i = cs.length - n; i < cs.length; i++) {
            if (cs[i].high >= high) { high = cs[i].high; highAt = i; }
            if (cs[i].low <= low) { low = cs[i].low; lowAt = i; }
        }
        return { high, low, sinceHigh: cs.length - 1 - highAt, sinceLow: cs.length - 1 - lowAt };
    }
    // Скільки останніх свічок поспіль одного кольору: + ростуть, − падають
    function streak(cs) {
        let n = 0;
        for (let i = cs.length - 1; i >= 0; i--) {
            const s = Math.sign(cs[i].close - cs[i].open);
            if (!s || (n && s !== Math.sign(n))) break;
            n += s;
        }
        return n;
    }
    // Бета до BTC: на скільки відсотків рухається монета, коли BTC рухається на 1 %
    function beta(a, b) {
        const at = new Map(b.map(c => [c.time, c.close]));
        const xs = [], ys = [];
        for (let i = 1; i < a.length; i++) {
            const p = at.get(a[i - 1].time), q = at.get(a[i].time);
            if (p > 0 && q > 0 && a[i - 1].close > 0) { xs.push(q / p - 1); ys.push(a[i].close / a[i - 1].close - 1); }
        }
        if (xs.length < 12) return null;
        const mx = xs.reduce((s, v) => s + v, 0) / xs.length, my = ys.reduce((s, v) => s + v, 0) / ys.length;
        let cov = 0, vr = 0;
        xs.forEach((x, i) => { cov += (x - mx) * (ys[i] - my); vr += (x - mx) ** 2; });
        return vr > 0 ? cov / vr : null;
    }

    // Дані однієї монети: свічки старших таймфреймів рахуються при першому зверненні
    function context(row, candles, btc) {
        const memo = new Map();
        const once = (k, f) => { if (!memo.has(k)) memo.set(k, f()); return memo.get(k); };
        return {
            r: row, cs: candles, btc, price: candles.length ? candles[candles.length - 1].close : null,
            tf: n => once('tf' + n, () => (n === 1 ? candles : M.aggregate(candles, n))),
            range: n => once('rg' + n, () => range(candles, n)),
            adx: () => once('adx', () => I.adx(M.aggregate(candles, 5), 14))
        };
    }

    const LIST = [];
    const add = (group, key, label, fmt, calc, hint) => LIST.push({ group, key, label, fmt, calc, hint });
    const field = (group, key, label, fmt, hint) => add(group, key, label, fmt, c => (fin(c.r[key]) ? c.r[key] : null), hint);
    const NAMES = { 1: '1хв', 5: '5хв', 15: '15хв', 60: '1г', 240: '4г' };

    for (const [k, n, l] of [['chg3', 3, '3хв'], ['chg120', 120, '2г'], ['chg360', 360, '6г']]) add('Зміна ціни', k, l, 'pct', c => M.pctChange(c.cs, n));

    add('Обсяг і угоди', 'vol1', 'Обсяг 1хв', 'usd', c => sumOf(c.cs, 1, 'quote'));
    field('Обсяг і угоди', 'vol5', 'Обсяг 5хв', 'usd');
    field('Обсяг і угоди', 'vol15', 'Обсяг 15хв', 'usd');
    add('Обсяг і угоди', 'vol30', 'Обсяг 30хв', 'usd', c => sumOf(c.cs, 30, 'quote'));
    add('Обсяг і угоди', 'vol240', 'Обсяг 4г', 'usd', c => sumOf(c.cs, 240, 'quote'));
    field('Обсяг і угоди', 'vol24', 'Обсяг 24г', 'usd');
    add('Обсяг і угоди', 'spike1', 'Сплеск 1хв', 'x', c => M.volumeSpike(c.cs, 1, 20), 'Обсяг останньої хвилини проти середнього за 20 попередніх');
    add('Обсяг і угоди', 'spike15', 'Сплеск 15хв', 'x', c => M.volumeSpike(c.cs, 15, 12));
    add('Обсяг і угоди', 'spike60', 'Сплеск 1г', 'x', c => M.volumeSpike(c.cs, 60, 6));
    add('Обсяг і угоди', 'volPace', 'Темп обсягу', 'x', c => { const p = div(c.r.vol1h, c.r.vol24); return p === null ? null : p * 24; }, 'Обсяг останньої години проти середньої години доби');
    field('Обсяг і угоди', 'trades15', 'Угоди 15хв', 'count');
    add('Обсяг і угоди', 'tradeAvg5', 'Сер. угода 5хв', 'usd', c => div(c.r.vol5, c.r.trades5));
    add('Обсяг і угоди', 'tradeAvg60', 'Сер. угода 1г', 'usd', c => div(c.r.vol1h, c.r.trades1h));
    add('Обсяг і угоди', 'tradePace', 'Темп угод', 'x', c => { const p = div(c.r.trades5, c.r.trades1h); return p === null ? null : p * 12; }, 'Угоди за 5 хв проти середніх п\'яти хвилин години');

    for (const n of [5, 15, 60, 240]) {
        add('Покупці й продавці', 'buy' + n, 'Покупки ' + NAMES[n], 'part', c => { const p = div(sumOf(c.cs, n, 'buy'), sumOf(c.cs, n, 'quote')); return p === null ? null : p * 100; }, 'Частка ринкових покупок в обсязі; більше 50 % — тиснуть покупці. Лише Binance');
        add('Покупці й продавці', 'delta' + n, 'Дельта ' + NAMES[n], 'usdSign', c => { const b = sumOf(c.cs, n, 'buy'), q = sumOf(c.cs, n, 'quote'); return b === null || q === null ? null : 2 * b - q; }, 'Ринкові покупки мінус продажі, $. Лише Binance');
    }

    add('Волатильність', 'natr15', 'NATR 15m', 'natr', c => M.natr(c.tf(15), 14));
    for (const n of [5, 15, 60, 240]) add('Волатильність', 'rng' + n, 'Розмах ' + NAMES[n], 'natr', c => { const g = c.range(n); return g ? offPct(g.high, g.low) : null; }, 'Від мінімуму до максимуму за цей час');
    add('Волатильність', 'vola24', 'Розмах 24г', 'natr', c => offPct(c.r.high24, c.r.low24));

    add('Індикатори', 'rsi1', 'RSI 1m', 'int', c => last(I.rsi(c.cs, 14)));
    add('Індикатори', 'rsi15', 'RSI 15m', 'int', c => last(I.rsi(c.tf(15), 14)));
    add('Індикатори', 'stoch5', 'Стохастик 5m', 'int', c => last(I.stochastic(c.tf(5), 14, 3).k));
    add('Індикатори', 'stoch15', 'Стохастик 15m', 'int', c => last(I.stochastic(c.tf(15), 14, 3).k));
    add('Індикатори', 'cci5', 'CCI 5m', 'int', c => last(I.cci(c.tf(5), 20)));
    add('Індикатори', 'mfi5', 'MFI 5m', 'int', c => last(I.mfi(c.tf(5), 14)));
    add('Індикатори', 'adx5', 'ADX 5m', 'int', c => last(c.adx().adx), 'Сила тренду; від 25 — тренд є');
    add('Індикатори', 'di5', '+DI − −DI', 'signInt', c => diff(last(c.adx().plus), last(c.adx().minus)), 'Напрямок тренду: плюс — ростуть, мінус — падають');
    add('Індикатори', 'macd5', 'MACD 5m', 'pct', c => { const h = last(I.macd(c.tf(5), 12, 26, 9).hist), p = div(h, c.price); return p === null ? null : p * 100; }, 'Гістограма MACD у відсотках ціни');
    add('Індикатори', 'st5', 'Supertrend 5m', 'pct', c => offPct(c.price, last(I.supertrend(c.tf(5), 10, 3).line)), 'Відстань до лінії Supertrend: плюс — ціна над нею');
    for (const n of [20, 50]) add('Індикатори', `ema${n}d`, `До EMA ${n} 5m`, 'pct', c => offPct(c.price, last(I.ema(c.tf(5).map(x => x.close), n))));
    add('Індикатори', 'ema200d', 'До EMA 200 1m', 'pct', c => offPct(c.price, last(I.ema(c.cs.map(x => x.close), 200))));
    add('Індикатори', 'vwapD', 'До VWAP доби', 'pct', c => offPct(c.price, last(I.vwap(c.cs))), 'VWAP з початку доби UTC, але не більше 8 год історії потоку');
    add('Індикатори', 'streak5', 'Поспіль 5m', 'signInt', c => (c.cs.length ? streak(c.tf(5)) : null), 'Скільки свічок поспіль одного кольору');
    add('Індикатори', 'streak15', 'Поспіль 15m', 'signInt', c => (c.cs.length ? streak(c.tf(15)) : null));

    for (const n of [60, 240]) {
        add('Місце в діапазоні', 'pos' + n, 'У діапазоні ' + NAMES[n], 'corr', c => { const g = c.range(n); return g ? X.rangePosition(c.price, g.low, g.high) : null; });
        add('Місце в діапазоні', 'toHigh' + n, 'До макс ' + NAMES[n], 'natr', c => { const g = c.range(n); return g ? offPct(g.high, c.price) : null; });
        add('Місце в діапазоні', 'toLow' + n, 'До мін ' + NAMES[n], 'natr', c => { const g = c.range(n); return g ? offPct(c.price, g.low) : null; });
        add('Місце в діапазоні', 'sinceHigh' + n, 'Хв від макс ' + NAMES[n], 'int', c => { const g = c.range(n); return g ? g.sinceHigh : null; });
        add('Місце в діапазоні', 'sinceLow' + n, 'Хв від мін ' + NAMES[n], 'int', c => { const g = c.range(n); return g ? g.sinceLow : null; });
    }
    add('Місце в діапазоні', 'toHigh24', 'До макс 24г', 'natr', c => offPct(c.r.high24, c.price));
    add('Місце в діапазоні', 'toLow24', 'До мін 24г', 'natr', c => offPct(c.price, c.r.low24));

    for (const n of [5, 15, 240]) add('До BTC', 'vsBtc' + n, 'До BTC ' + NAMES[n], 'pct', c => diff(M.pctChange(c.cs, n), M.pctChange(c.btc, n)));
    add('До BTC', 'corr60', 'Кор BTC 1г', 'corr', c => { const v = X.correlation(c.cs.slice(-61), c.btc.slice(-61)); return fin(v) ? v : null; });
    add('До BTC', 'beta', 'Бета до BTC', 'num2', c => beta(c.tf(5), M.aggregate(c.btc, 5)), 'На скільки % рухається монета, коли BTC рухається на 1 %');
    add('Фандинг', 'fundYear', 'Фандинг за рік', 'pct', c => (fin(c.r.funding) ? c.r.funding * 3 * 365 * 100 : null), 'Якщо ставка не зміниться й нараховується тричі на добу');

    const BY_KEY = Object.fromEntries(LIST.map(m => [m.key, m]));

    // Рядки з порахованими колонками keys (решта полів без змін)
    function extend(rows, getCandles, keys) {
        const need = keys.map(k => BY_KEY[k]).filter(Boolean);
        if (!need.length) return rows;
        const btc = getCandles('BTCUSDT') || [];
        return rows.map(r => {
            const c = context(r, getCandles(r.symbol) || [], btc);
            const out = { ...r };
            for (const m of need) { const v = m.calc(c); out[m.key] = fin(v) ? v : null; }
            return out;
        });
    }

    const api = { LIST, BY_KEY, extend, streak, beta, range };
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
    else root.CoinsMetrics = api;
})(typeof window !== 'undefined' ? window : globalThis);
