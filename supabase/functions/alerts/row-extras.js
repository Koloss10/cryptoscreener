// Додаткові метрики рядка скрінера, яких немає в Metrics.buildRow: обсяг за 5 і 15 хв, кількість угод за 5 хв, 15 хв і годину,
// зміна ціни за 1 хв, 30 хв і 4 год, денні максимум і мінімум, кореляція з BTC, відстань до найближчого рівня й плотності. Окремо від metrics.js, бо той файл побайтово скопійовано в серверного бота.
// Без DOM і мережі. Тести: tests/row-extras.test.js.
(function (root) {
    'use strict';

    const num = v => (v === undefined || v === null || v === '' || Number.isNaN(+v) ? null : +v);

    function quoteVolume(candles, minutes) {
        if (!Array.isArray(candles) || candles.length < minutes) return null;
        let sum = 0;
        for (let i = candles.length - minutes; i < candles.length; i++) sum += candles[i].quote;
        return Number.isFinite(sum) ? sum : null;
    }

    // Кількість угод за останні minutes хвилин. Binance дає її в кожній 1m-свічці, Bybit — ні (тоді null).
    function tradeCount(candles, minutes) {
        if (!Array.isArray(candles) || candles.length < minutes) return null;
        let sum = 0;
        for (let i = candles.length - minutes; i < candles.length; i++) {
            const n = candles[i].trades;
            if (typeof n !== 'number' || !Number.isFinite(n)) return null;
            sum += n;
        }
        return sum;
    }

    // Зміна ціни за останні minutes хвилин, %
    function pctChange(candles, minutes) {
        if (!Array.isArray(candles) || candles.length <= minutes) return null;
        const past = candles[candles.length - 1 - minutes].close;
        return past > 0 ? (candles[candles.length - 1].close / past - 1) * 100 : null;
    }

    // Відстань від ціни до найближчої з цін, % (без знака); немає цін — null
    function nearestPct(price, prices) {
        if (!(price > 0)) return null;
        const ds = (prices || []).filter(p => p > 0).map(p => Math.abs(p - price) / price * 100);
        return ds.length ? Math.min(...ds) : null;
    }

    // Де ціна в діапазоні доби: 0 % — біля мінімуму, 100 % — біля максимуму
    function rangePosition(price, low, high) {
        if (!(price > 0) || !(low > 0) || !(high > low)) return null;
        return Math.max(0, Math.min(100, (price - low) / (high - low) * 100));
    }

    // Кореляція Пірсона логарифмічних доходностей двох рядів свічок, вирівняних за часом, × 100 (від −100 до +100).
    // Менше ніж minPoints спільних доходностей або нульовий розкид — null.
    function correlation(a, b, minPoints = 12) {
        const bt = new Map((b || []).map(c => [c.time, c.close]));
        const pa = [], pb = [];
        let prevA = null, prevB = null;
        for (const c of a || []) {
            const cb = bt.get(c.time);
            if (!(c.close > 0) || !(cb > 0)) { prevA = prevB = null; continue; }
            if (prevA !== null) { pa.push(Math.log(c.close / prevA)); pb.push(Math.log(cb / prevB)); }
            prevA = c.close; prevB = cb;
        }
        const n = pa.length;
        if (n < minPoints) return null;
        const ma = pa.reduce((s, x) => s + x, 0) / n, mb = pb.reduce((s, x) => s + x, 0) / n;
        let sab = 0, saa = 0, sbb = 0;
        for (let i = 0; i < n; i++) { const da = pa[i] - ma, db = pb[i] - mb; sab += da * db; saa += da * da; sbb += db * db; }
        if (!(saa > 0) || !(sbb > 0)) return null;
        return Math.max(-100, Math.min(100, sab / Math.sqrt(saa * sbb) * 100));
    }

    // Рядки зі свічками й тікерами → ті самі рядки з додатковими полями.
    // Кореляція — на 5-хвилинних свічках за весь потік (до ~8 год), з BTCUSDT; у самого BTC — 100.
    // extra.levels(свічки 5m) → [{ price }] і extra.walls(монета) → [{ price }] — лише на сторінці; на сервері їх немає (null).
    function extendRows(rows, getCandles, getTicker, aggregate, extra = {}) {
        const btc = getCandles('BTCUSDT');
        const btc60 = pctChange(btc, 60);
        const btc5 = btc && btc.length && aggregate ? aggregate(btc, 5) : null;
        return (rows || []).map(r => {
            const cs = getCandles(r.symbol) || [];
            const t = getTicker(r.symbol) || {};
            const last = cs.length ? cs[cs.length - 1].close : null;
            const cs5 = aggregate ? aggregate(cs, 5) : [];
            let corrBtc = null;
            if (r.symbol === 'BTCUSDT') corrBtc = btc5 ? 100 : null;
            else if (btc5 && aggregate) corrBtc = correlation(cs5, btc5);
            const chg60 = pctChange(cs, 60), rsi = extra.rsi ? extra.rsi(cs5) : null;
            return {
                ...r,
                vol5: quoteVolume(cs, 5),
                vol15: quoteVolume(cs, 15),
                trades5: tradeCount(cs, 5),
                trades15: tradeCount(cs, 15),
                trades1h: tradeCount(cs, 60),
                chg1: pctChange(cs, 1),
                chg30: pctChange(cs, 30),
                chg240: pctChange(cs, 240),
                levelDist: extra.levels ? nearestPct(last, extra.levels(cs5).map(l => l.price)) : null,
                wallDist: extra.walls ? nearestPct(last, extra.walls(r.symbol).map(w => w.price)) : null,
                high24: num(t.highPrice),
                low24: num(t.lowPrice),
                natr1: extra.natr ? extra.natr(cs) : null,
                rsi5: num(rsi),
                pos24: rangePosition(last, num(t.lowPrice), num(t.highPrice)),
                vsBtc: chg60 === null || btc60 === null ? null : chg60 - btc60,
                corrBtc
            };
        });
    }

    // Джерела рівнів і плотностей для сторінки (root — window). Рівні — ті самі, що на графіку 5m, від двох дотиків.
    function pageExtra(root) {
        return {
            natr: root.Metrics ? cs => root.Metrics.natr(cs, 14) : null,
            rsi: root.IndicatorsCore ? cs5 => root.IndicatorsCore.rsi(cs5, 14).pop() : null,
            levels: root.LevelsCore ? cs5 => root.LevelsCore.findLevels(cs5, { tf: '5m', minTouches: 2 }) : null,
            walls: sym => (root.densFeed && root.densFeed.priceLevels ? root.densFeed.priceLevels(sym) : [])
        };
    }

    const api = { quoteVolume, tradeCount, pctChange, nearestPct, rangePosition, pageExtra, correlation, extendRows };
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
    else root.RowExtras = api;
})(typeof window !== 'undefined' ? window : globalThis);
