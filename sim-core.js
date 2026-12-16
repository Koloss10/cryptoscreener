// Симулятор ринку: прокрутка історії свічка за свічкою з паперовими угодами. Чисті функції без DOM і мережі.
// Тести: tests/sim-core.test.js. Майбутні свічки не показуються, доки до них не дійде курсор.
(function (root) {
    'use strict';

    const TFS = { '1m': 1, '5m': 5, '15m': 15, '1h': 60, '4h': 240, '1d': 1440 };
    const IV = { '1m': ['1m', '1'], '5m': ['5m', '5'], '15m': ['15m', '15'], '1h': ['1h', '60'], '4h': ['4h', '240'], '1d': ['1d', 'D'] };
    const SPEEDS = [1, 2, 5, 10, 20];      // свічок за секунду
    const LIMIT = 1000;
    const WARMUP = 120;                     // скільки свічок історії видно до старту
    const SYM = /^[A-Z0-9]{1,20}USDT$/;

    // Свічки, що закінчуються не пізніше за endMs (старт + запас для прокрутки вперед)
    function klineUrl(source, sym, tf, endMs, limit = LIMIT) {
        if (!IV[tf] || !SYM.test(sym) || !(endMs > 0)) return null;
        const n = Math.max(10, Math.min(LIMIT, limit | 0)), e = Math.floor(endMs);
        return source === 'bybit'
            ? `https://api.bybit.com/v5/market/kline?category=linear&symbol=${sym}&interval=${IV[tf][1]}&limit=${n}&end=${e}`
            : `https://fapi.binance.com/fapi/v1/klines?symbol=${sym}&interval=${IV[tf][0]}&limit=${n}&endTime=${e}`;
    }
    // Кінець вікна: старт плюс скільки свічок «вперед» влізе в ліміт після розминки
    const windowEnd = (startMs, tf, now) => Math.min(now, startMs + (LIMIT - WARMUP) * TFS[tf] * 60000);

    // Нова сесія: курсор на останній свічці до старту (розминка видна одразу)
    function session(candles, startMs) {
        const cs = (candles || []).filter(c => Number.isFinite(c.time) && c.close > 0).sort((a, b) => a.time - b.time);
        let cursor = cs.findIndex(c => c.time >= startMs) - 1;
        if (cursor < 0) cursor = Math.min(cs.length - 1, WARMUP - 1);
        return { candles: cs, cursor: Math.max(0, cursor), start: Math.max(0, cursor), pos: null, trades: [] };
    }
    const visible = s => s.candles.slice(0, s.cursor + 1);
    const current = s => s.candles[s.cursor];
    const atEnd = s => s.cursor >= s.candles.length - 1;

    // Крок вперед або назад. Назад — лише до старту, і відкриту угоду це не скасовує (вона вже в журналі).
    function step(s, n = 1) {
        const target = Math.max(s.start, Math.min(s.candles.length - 1, s.cursor + n));
        if (target <= s.cursor) return { ...s, cursor: target };
        let next = s;
        for (let i = s.cursor + 1; i <= target; i++) {        // кожну пройдену свічку перевіряємо на стоп і тейк
            next = { ...next, cursor: i };
            if (next.pos) next = checkExit(next);
        }
        return next;
    }

    // Стоп і тейк (у % від входу) спрацьовують на свічках після входу; обидва в одній свічці — стоп
    function checkExit(s) {
        const p = s.pos, c = current(s);
        if (!p || c.time <= p.time) return s;
        const long = p.side === 'long';
        const sl = p.slPct ? p.entry * (1 + (long ? -1 : 1) * p.slPct / 100) : null;
        const tp = p.tpPct ? p.entry * (1 + (long ? 1 : -1) * p.tpPct / 100) : null;
        if (sl !== null && (long ? c.low <= sl : c.high >= sl)) return closeAt(s, sl, 'стоп');
        if (tp !== null && (long ? c.high >= tp : c.low <= tp)) return closeAt(s, tp, 'тейк');
        return s;
    }

    function open(s, side, slPct, tpPct) {
        if (s.pos || (side !== 'long' && side !== 'short')) return s;
        const c = current(s);
        const pct = v => (Number.isFinite(+v) && +v > 0 ? Math.min(50, +v) : null);
        return { ...s, pos: { side, entry: c.close, time: c.time, slPct: pct(slPct), tpPct: pct(tpPct) } };
    }
    function closeAt(s, price, why) {
        const p = s.pos;
        if (!p) return s;
        const pnl = ((price / p.entry - 1) * 100) * (p.side === 'long' ? 1 : -1) + 0;     // + 0: без «−0»
        return { ...s, pos: null, trades: [...s.trades, { side: p.side, entry: p.entry, exit: price, openTime: p.time, closeTime: current(s).time, pnl, why }] };
    }
    const close = s => closeAt(s, current(s).close, 'вручну');
    const openPnl = s => (s.pos ? ((current(s).close / s.pos.entry - 1) * 100) * (s.pos.side === 'long' ? 1 : -1) : null);

    function stats(trades) {
        const n = trades.length, wins = trades.filter(t => t.pnl > 0).length;
        return { n, wins, winrate: n ? (wins / n) * 100 : null, total: trades.reduce((a, t) => a + t.pnl, 0) };
    }

    const api = { TFS, SPEEDS, LIMIT, WARMUP, klineUrl, windowEnd, session, visible, current, atEnd, step, open, close, openPnl, stats };
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
    else root.SimCore = api;
})(typeof window !== 'undefined' ? window : globalThis);
