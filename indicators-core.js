// Чисте ядро індикаторів графіка монети: SMA, EMA, смуги Боллінджера, VWAP (на графіку) і RSI, MACD, ATR (панелі під ним).
// Без DOM і мережі. Кожна функція приймає свічки { time, open, high, low, close, volume } і повертає масив тієї ж довжини,
// де значення, яке ще не можна порахувати, — null. Тести: tests/indicators-core.test.js.
(function (root) {
    'use strict';

    // Що можна ввімкнути, з межами періодів; на графіку (overlay) чи окремою панеллю (pane)
    const DEFS = {
        sma:  { name: 'SMA', kind: 'overlay', params: { period: [20, 2, 400] } },
        ema:  { name: 'EMA', kind: 'overlay', params: { period: [50, 2, 400] } },
        bb:   { name: 'Боллінджер', kind: 'overlay', params: { period: [20, 5, 200], mult: [2, 0.5, 5] } },
        vwap: { name: 'VWAP', kind: 'overlay', params: {} },
        rsi:  { name: 'RSI', kind: 'pane', params: { period: [14, 2, 100] } },
        macd: { name: 'MACD', kind: 'pane', params: { fast: [12, 2, 100], slow: [26, 3, 200], signal: [9, 2, 50] } },
        atr:  { name: 'ATR', kind: 'pane', params: { period: [14, 2, 100] } }
    };
    const ORDER = Object.keys(DEFS);
    const MAX_PANES = 2;   // більше панелей на телефоні не вміщаються: графік ціни стає надто низьким

    const fin = v => typeof v === 'number' && Number.isFinite(v);

    // Налаштування з localStorage → безпечний вигляд: невідоме відкидається, періоди — у межах, панелей не більше MAX_PANES
    function normalize(raw) {
        const o = raw && typeof raw === 'object' ? raw : {};
        const out = {};
        let panes = 0;
        for (const id of ORDER) {
            const d = DEFS[id], src = o[id] && typeof o[id] === 'object' ? o[id] : {};
            const item = { on: !!src.on };
            for (const [k, [def, min, max]] of Object.entries(d.params)) {
                const n = Number(src[k]);
                const v = Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : def;
                item[k] = k === 'mult' ? Math.round(v * 10) / 10 : Math.round(v);
            }
            if (id === 'macd' && item.fast >= item.slow) item.slow = Math.min(DEFS.macd.params.slow[2], item.fast + 1);
            if (item.on && d.kind === 'pane') { if (panes >= MAX_PANES) item.on = false; else panes++; }
            out[id] = item;
        }
        return out;
    }
    const activePanes = s => ORDER.filter(id => DEFS[id].kind === 'pane' && s[id] && s[id].on);

    function sma(values, period) {
        const out = new Array(values.length).fill(null);
        let sum = 0, cnt = 0;
        for (let i = 0; i < values.length; i++) {
            const v = values[i];
            if (!fin(v)) { sum = 0; cnt = 0; continue; }
            sum += v; cnt++;
            if (cnt > period) { sum -= values[i - period]; cnt = period; }
            if (cnt === period) out[i] = sum / period;
        }
        return out;
    }
    // EMA ряду значень; старт — середнє перших period значень (як у більшості терміналів)
    function ema(values, period) {
        const out = new Array(values.length).fill(null);
        const k = 2 / (period + 1);
        let e = null, sum = 0, cnt = 0;
        for (let i = 0; i < values.length; i++) {
            const v = values[i];
            if (!fin(v)) continue;
            if (e === null) { sum += v; cnt++; if (cnt === period) { e = sum / period; out[i] = e; } continue; }
            e = v * k + e * (1 - k); out[i] = e;
        }
        return out;
    }
    const closes = c => (c || []).map(x => x.close);

    function bollinger(candles, period, mult) {
        const cl = closes(candles), mid = sma(cl, period);
        const upper = new Array(cl.length).fill(null), lower = new Array(cl.length).fill(null);
        for (let i = period - 1; i < cl.length; i++) {
            if (mid[i] === null) continue;
            let s = 0;
            for (let j = i - period + 1; j <= i; j++) s += (cl[j] - mid[i]) ** 2;
            const sd = Math.sqrt(s / period);
            upper[i] = mid[i] + mult * sd; lower[i] = mid[i] - mult * sd;
        }
        return { mid, upper, lower };
    }

    // VWAP з початку доби UTC: Σ(типова ціна × обсяг) / Σ обсяг; нова доба — новий відлік
    function vwap(candles) {
        const out = new Array((candles || []).length).fill(null);
        let pv = 0, vol = 0, day = null;
        candles.forEach((c, i) => {
            const d = fin(c.time) ? Math.floor(c.time / 86400000) : day;
            if (d !== day) { pv = 0; vol = 0; day = d; }
            const v = fin(c.volume) ? c.volume : 0;
            pv += (c.high + c.low + c.close) / 3 * v; vol += v;
            out[i] = vol > 0 ? pv / vol : null;
        });
        return out;
    }

    // RSI за Вайлдером: перше середнє — просте за period змін, далі згладжування (n−1)/n
    function rsi(candles, period) {
        const cl = closes(candles), out = new Array(cl.length).fill(null);
        if (cl.length <= period) return out;
        let g = 0, l = 0;
        for (let i = 1; i <= period; i++) { const d = cl[i] - cl[i - 1]; if (d > 0) g += d; else l -= d; }
        g /= period; l /= period;
        const val = () => (l === 0 ? (g === 0 ? 50 : 100) : 100 - 100 / (1 + g / l));
        out[period] = val();
        for (let i = period + 1; i < cl.length; i++) {
            const d = cl[i] - cl[i - 1];
            g = (g * (period - 1) + Math.max(d, 0)) / period;
            l = (l * (period - 1) + Math.max(-d, 0)) / period;
            out[i] = val();
        }
        return out;
    }

    function macd(candles, fast, slow, signal) {
        const cl = closes(candles), f = ema(cl, fast), s = ema(cl, slow);
        const line = cl.map((_, i) => (f[i] !== null && s[i] !== null ? f[i] - s[i] : null));
        const sig = ema(line, signal);
        const hist = line.map((v, i) => (v !== null && sig[i] !== null ? v - sig[i] : null));
        return { line, signal: sig, hist };
    }

    // ATR за Вайлдером; справжній діапазон враховує розрив від попереднього закриття
    function atr(candles, period) {
        const n = (candles || []).length, out = new Array(n).fill(null);
        if (n < period) return out;
        const tr = candles.map((c, i) => (i ? Math.max(c.high - c.low, Math.abs(c.high - candles[i - 1].close), Math.abs(c.low - candles[i - 1].close)) : c.high - c.low));
        let a = tr.slice(0, period).reduce((s, v) => s + v, 0) / period;
        out[period - 1] = a;
        for (let i = period; i < n; i++) { a = (a * (period - 1) + tr[i]) / period; out[i] = a; }
        return out;
    }

    // Усі ввімкнені індикатори для свічок; повертає { overlays: [{id, lines:[{key, values}]}], panes: [{id, ...}] }
    function compute(candles, settings) {
        const s = normalize(settings), c = Array.isArray(candles) ? candles : [];
        const overlays = [], panes = [];
        if (s.sma.on) overlays.push({ id: 'sma', label: `SMA ${s.sma.period}`, lines: [{ key: 'sma', values: sma(closes(c), s.sma.period) }] });
        if (s.ema.on) overlays.push({ id: 'ema', label: `EMA ${s.ema.period}`, lines: [{ key: 'ema', values: ema(closes(c), s.ema.period) }] });
        if (s.bb.on) {
            const b = bollinger(c, s.bb.period, s.bb.mult);
            overlays.push({ id: 'bb', label: `BB ${s.bb.period} ${s.bb.mult}`, lines: [{ key: 'bbU', values: b.upper }, { key: 'bbM', values: b.mid }, { key: 'bbL', values: b.lower }] });
        }
        if (s.vwap.on) overlays.push({ id: 'vwap', label: 'VWAP', lines: [{ key: 'vwap', values: vwap(c) }] });
        if (s.rsi.on) panes.push({ id: 'rsi', label: `RSI ${s.rsi.period}`, min: 0, max: 100, guides: [30, 70], lines: [{ key: 'rsi', values: rsi(c, s.rsi.period) }] });
        if (s.macd.on) {
            const m = macd(c, s.macd.fast, s.macd.slow, s.macd.signal);
            panes.push({ id: 'macd', label: `MACD ${s.macd.fast} ${s.macd.slow} ${s.macd.signal}`, guides: [0], hist: m.hist, lines: [{ key: 'macd', values: m.line }, { key: 'macdS', values: m.signal }] });
        }
        if (s.atr.on) panes.push({ id: 'atr', label: `ATR ${s.atr.period}`, lines: [{ key: 'atr', values: atr(c, s.atr.period) }] });
        return { overlays, panes };
    }

    // Межі панелі за видимими значеннями (ліній і гістограми); фіксовані min/max (RSI) не змінюються
    function paneRange(pane, from, to) {
        if (fin(pane.min) && fin(pane.max)) return { min: pane.min, max: pane.max };
        let lo = Infinity, hi = -Infinity;
        const take = arr => { for (let i = from; i < to; i++) { const v = arr[i]; if (fin(v)) { if (v < lo) lo = v; if (v > hi) hi = v; } } };
        pane.lines.forEach(l => take(l.values));
        if (pane.hist) take(pane.hist);
        if (pane.guides) pane.guides.forEach(g => { if (lo !== Infinity) { lo = Math.min(lo, g); hi = Math.max(hi, g); } });
        if (lo === Infinity) return null;
        if (hi === lo) { hi += 1; lo -= 1; }
        return { min: lo, max: hi };
    }

    const api = { DEFS, ORDER, MAX_PANES, normalize, activePanes, sma, ema, bollinger, vwap, rsi, macd, atr, compute, paneRange };
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
    root.IndicatorsCore = api;
})(typeof window !== 'undefined' ? window : globalThis);
