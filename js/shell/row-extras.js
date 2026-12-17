// Додаткові метрики рядка скрінера, яких немає в Metrics.buildRow: обсяг за 5 і 15 хв, кількість угод за годину,
// денні максимум і мінімум, кореляція з BTC. Окремо від metrics.js, бо той файл побайтово скопійовано в серверного бота.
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
    function extendRows(rows, getCandles, getTicker, aggregate) {
        const btc = getCandles('BTCUSDT');
        const btc5 = btc && btc.length && aggregate ? aggregate(btc, 5) : null;
        return (rows || []).map(r => {
            const cs = getCandles(r.symbol) || [];
            const t = getTicker(r.symbol) || {};
            let corrBtc = null;
            if (r.symbol === 'BTCUSDT') corrBtc = btc5 ? 100 : null;
            else if (btc5 && aggregate) corrBtc = correlation(aggregate(cs, 5), btc5);
            return {
                ...r,
                vol5: quoteVolume(cs, 5),
                vol15: quoteVolume(cs, 15),
                trades1h: tradeCount(cs, 60),
                high24: num(t.highPrice),
                low24: num(t.lowPrice),
                corrBtc
            };
        });
    }

    const api = { quoteVolume, tradeCount, correlation, extendRows };
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
    else root.RowExtras = api;
})(typeof window !== 'undefined' ? window : globalThis);
