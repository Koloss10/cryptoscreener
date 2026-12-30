// Чисте ядро індикаторів графіка монети: ковзні, канали, VWAP, Supertrend, SAR, Ішимоку (на графіку)
// і RSI, MACD, ATR, стохастик, CCI, ADX, MFI, OBV, дельта (панелі під ним).
// Без DOM і мережі. Кожна функція приймає свічки { time, open, high, low, close, volume } і повертає масив тієї ж довжини,
// де значення, яке ще не можна порахувати, — null. Тести: tests/indicators-core.test.js.
(function (root) {
    'use strict';

    const F = typeof module !== 'undefined' && module.exports ? require('./formula-core.js') : root.FormulaCore;   // свої формули

    // Що можна ввімкнути, з межами періодів; на графіку (overlay) чи окремою панеллю (pane)
    const DEFS = {
        sma:  { name: 'SMA', kind: 'overlay', params: { period: [20, 2, 400] } },
        ema:  { name: 'EMA', kind: 'overlay', params: { period: [50, 2, 400] } },
        bb:   { name: 'Боллінджер', kind: 'overlay', params: { period: [20, 5, 200], mult: [2, 0.5, 5] } },
        vwap: { name: 'VWAP', kind: 'overlay', params: {} },
        wma:  { name: 'WMA', kind: 'overlay', params: { period: [20, 2, 400] } },
        kelt: { name: 'Кельтнер', kind: 'overlay', params: { period: [20, 5, 200], mult: [2, 0.5, 5] } },
        donch: { name: 'Дончіан', kind: 'overlay', params: { period: [20, 5, 200] } },
        st:   { name: 'Supertrend', kind: 'overlay', params: { period: [10, 2, 100], mult: [3, 0.5, 10] } },
        sar:  { name: 'Parabolic SAR', kind: 'overlay', params: {} },
        ichi: { name: 'Ішимоку', kind: 'overlay', params: {} },
        rsi:  { name: 'RSI', kind: 'pane', params: { period: [14, 2, 100] } },
        macd: { name: 'MACD', kind: 'pane', params: { fast: [12, 2, 100], slow: [26, 3, 200], signal: [9, 2, 50] } },
        atr:  { name: 'ATR', kind: 'pane', params: { period: [14, 2, 100] } },
        stoch: { name: 'Стохастик', kind: 'pane', params: { period: [14, 3, 100], signal: [3, 2, 20] } },
        cci:  { name: 'CCI', kind: 'pane', params: { period: [20, 5, 100] } },
        adx:  { name: 'ADX', kind: 'pane', params: { period: [14, 3, 50] } },
        mfi:  { name: 'MFI', kind: 'pane', params: { period: [14, 3, 100] } },
        obv:  { name: 'OBV', kind: 'pane', params: {} },
        delta: { name: 'Дельта', kind: 'pane', params: {} },
        // свої формули: де малювати (на графіку чи панеллю), вибирає користувач — kindOf
        own1: { name: 'Формула 1', kind: 'own', params: {} },
        own2: { name: 'Формула 2', kind: 'own', params: {} },
        own3: { name: 'Формула 3', kind: 'own', params: {} },
        own4: { name: 'Формула 4', kind: 'own', params: {} },
        own5: { name: 'Формула 5', kind: 'own', params: {} },
        own6: { name: 'Формула 6', kind: 'own', params: {} }
    };
    const kindOf = (id, item) => (DEFS[id].kind !== 'own' ? DEFS[id].kind : item && item.where === 'overlay' ? 'overlay' : 'pane');
    const ORDER = Object.keys(DEFS);
    const MAX_PANES = 2;   // більше панелей на телефоні не вміщаються: графік ціни стає надто низьким

    const fin = v => typeof v === 'number' && Number.isFinite(v);
    // Обсяг свічки: у потоку й REST поле зветься vol, у тестових рядах — volume
    const volOf = c => (fin(c.vol) ? c.vol : fin(c.volume) ? c.volume : 0);
    const typical = c => (c.high + c.low + c.close) / 3;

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
            if (d.kind === 'own') { item.text = typeof src.text === 'string' ? src.text.slice(0, F.MAX_TEXT) : ''; item.where = src.where === 'overlay' ? 'overlay' : 'pane'; }
            if (item.on && kindOf(id, item) === 'pane') { if (panes >= MAX_PANES) item.on = false; else panes++; }
            out[id] = item;
        }
        return out;
    }
    const activePanes = s => ORDER.filter(id => s[id] && s[id].on && kindOf(id, s[id]) === 'pane');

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
            const v = volOf(c);
            pv += typical(c) * v; vol += v;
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

    // Зважена ковзна: свіжіша свічка важить більше (1…period)
    function wma(values, period) {
        const den = period * (period + 1) / 2;
        return values.map((_, i) => {
            if (i < period - 1) return null;
            let s = 0;
            for (let k = 0; k < period; k++) { const v = values[i - k]; if (!fin(v)) return null; s += v * (period - k); }
            return s / den;
        });
    }
    // Найвище й найнижче за period свічок разом з поточною
    function extremes(candles, period) {
        const hi = [], lo = [];
        for (let i = 0; i < candles.length; i++) {
            if (i < period - 1) { hi.push(null); lo.push(null); continue; }
            let h = -Infinity, l = Infinity;
            for (let k = i - period + 1; k <= i; k++) { h = Math.max(h, candles[k].high); l = Math.min(l, candles[k].low); }
            hi.push(h); lo.push(l);
        }
        return { hi, lo };
    }
    const midOf = (a, b) => a.map((v, i) => (v === null || b[i] === null ? null : (v + b[i]) / 2));
    // Канал Кельтнера: EMA закриття ± mult × ATR
    function keltner(candles, period, mult) {
        const mid = ema(closes(candles), period), a = atr(candles, period);
        const at = k => mid.map((m, i) => (m === null || a[i] === null ? null : m + k * a[i]));
        return { mid, upper: at(mult), lower: at(-mult) };
    }
    // Supertrend: стоп-лінія ATR, що перевертається, коли закриття її перетнуло. dir: 1 — ріст, −1 — падіння
    function supertrend(candles, period, mult) {
        const a = atr(candles, period), n = candles.length;
        const line = new Array(n).fill(null), dir = new Array(n).fill(null);
        let up = null, dn = null, d = 1;
        for (let i = 0; i < n; i++) {
            if (a[i] === null) continue;
            const c = candles[i], m = (c.high + c.low) / 2, bu = m + mult * a[i], bd = m - mult * a[i];
            const prev = i ? candles[i - 1].close : c.close;
            up = up === null || bu < up || prev > up ? bu : up;
            dn = dn === null || bd > dn || prev < dn ? bd : dn;
            if (d === 1 && c.close < dn) d = -1; else if (d === -1 && c.close > up) d = 1;
            line[i] = d === 1 ? dn : up; dir[i] = d;
        }
        return { line, dir };
    }
    // Parabolic SAR за Вайлдером: крок 0,02, межа 0,2
    function psar(candles) {
        const n = candles.length, out = new Array(n).fill(null);
        if (n < 2) return out;
        let up = candles[1].close >= candles[0].close, af = 0.02;
        let ep = up ? candles[0].high : candles[0].low, sar = up ? candles[0].low : candles[0].high;
        for (let i = 1; i < n; i++) {
            const c = candles[i], p = candles[i - 1], pp = candles[Math.max(0, i - 2)];
            sar += af * (ep - sar);
            sar = up ? Math.min(sar, p.low, pp.low) : Math.max(sar, p.high, pp.high);
            if (up ? c.low < sar : c.high > sar) { up = !up; sar = ep; ep = up ? c.high : c.low; af = 0.02; }
            else if (up ? c.high > ep : c.low < ep) { ep = up ? c.high : c.low; af = Math.min(0.2, af + 0.02); }
            out[i] = sar;
        }
        return out;
    }
    // Ішимоку 9/26/52; хмара зсунута на 26 свічок уперед (частина за останньою свічкою не показується)
    function ichimoku(candles) {
        const line = p => { const e = extremes(candles, p); return midOf(e.hi, e.lo); };
        const shift = arr => arr.map((_, i) => (i >= 26 ? arr[i - 26] : null));
        const conv = line(9), base = line(26);
        return { conv, base, a: shift(midOf(conv, base)), b: shift(line(52)) };
    }
    // Стохастик: %K — місце закриття в діапазоні period свічок (0–100), %D — його середнє
    function stochastic(candles, period, signal) {
        const e = extremes(candles, period);
        const k = candles.map((c, i) => (e.hi[i] === null ? null : e.hi[i] === e.lo[i] ? 50 : (c.close - e.lo[i]) / (e.hi[i] - e.lo[i]) * 100));
        return { k, d: sma(k, signal) };
    }
    function cci(candles, period) {
        const tp = candles.map(typical), m = sma(tp, period);
        return tp.map((v, i) => {
            if (m[i] === null) return null;
            let dev = 0;
            for (let k = i - period + 1; k <= i; k++) dev += Math.abs(tp[k] - m[i]);
            return dev === 0 ? 0 : (v - m[i]) / (0.015 * dev / period);
        });
    }
    // ADX за Вайлдером: сила тренду (0–100) без напрямку; +DI і −DI — напрямок
    function adx(candles, period) {
        const n = candles.length, out = { adx: new Array(n).fill(null), plus: new Array(n).fill(null), minus: new Array(n).fill(null) };
        if (n <= period) return out;
        let tr = 0, p = 0, m = 0, a = null, sum = 0, cnt = 0;
        for (let i = 1; i < n; i++) {
            const c = candles[i], q = candles[i - 1], u = c.high - q.high, d = q.low - c.low;
            const t = Math.max(c.high - c.low, Math.abs(c.high - q.close), Math.abs(c.low - q.close));
            const pd = u > d && u > 0 ? u : 0, md = d > u && d > 0 ? d : 0;
            if (i <= period) { tr += t; p += pd; m += md; if (i < period) continue; }
            else { tr += t - tr / period; p += pd - p / period; m += md - m / period; }
            const pi = tr > 0 ? p / tr * 100 : 0, mi = tr > 0 ? m / tr * 100 : 0;
            out.plus[i] = pi; out.minus[i] = mi;
            const dx = pi + mi > 0 ? Math.abs(pi - mi) / (pi + mi) * 100 : 0;
            if (a === null) { sum += dx; if (++cnt === period) a = sum / period; } else a = (a * (period - 1) + dx) / period;
            out.adx[i] = a;
        }
        return out;
    }
    // MFI — RSI, зважений обсягом грошей
    function mfi(candles, period) {
        const tp = candles.map(typical);
        return candles.map((_, i) => {
            if (i < period) return null;
            let up = 0, dn = 0;
            for (let k = i - period + 1; k <= i; k++) { const f = tp[k] * volOf(candles[k]); if (tp[k] > tp[k - 1]) up += f; else if (tp[k] < tp[k - 1]) dn += f; }
            return up + dn === 0 ? 50 : 100 * up / (up + dn);
        });
    }
    function obv(candles) {
        let s = 0;
        return candles.map((c, i) => { if (i) s += Math.sign(c.close - candles[i - 1].close) * volOf(c); return s; });
    }
    // Дельта свічки, $: ринкові покупки мінус продажі. Поле buy (покупки, $) дає лише Binance; без нього — null
    const delta = candles => candles.map(c => (fin(c.buy) && fin(c.quote) ? 2 * c.buy - c.quote : null));

    const LIB = { sma, ema, wma, rsi, atr, vwap, cci, adx, mfi, stochastic, obv, delta };       // чим користуються формули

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
        if (s.wma.on) overlays.push({ id: 'wma', label: `WMA ${s.wma.period}`, lines: [{ key: 'wma', values: wma(closes(c), s.wma.period) }] });
        if (s.kelt.on) {
            const k = keltner(c, s.kelt.period, s.kelt.mult);
            overlays.push({ id: 'kelt', label: `KC ${s.kelt.period} ${s.kelt.mult}`, lines: [{ key: 'keltU', values: k.upper }, { key: 'keltM', values: k.mid }, { key: 'keltL', values: k.lower }] });
        }
        if (s.donch.on) {
            const e = extremes(c, s.donch.period);
            overlays.push({ id: 'donch', label: `DC ${s.donch.period}`, lines: [{ key: 'donchU', values: e.hi }, { key: 'donchM', values: midOf(e.hi, e.lo) }, { key: 'donchL', values: e.lo }] });
        }
        if (s.st.on) {
            const t = supertrend(c, s.st.period, s.st.mult), side = d => t.line.map((v, i) => (t.dir[i] === d ? v : null));
            overlays.push({ id: 'st', label: `ST ${s.st.period} ${s.st.mult}`, lines: [{ key: 'stU', values: side(1) }, { key: 'stD', values: side(-1) }] });
        }
        if (s.sar.on) overlays.push({ id: 'sar', label: 'SAR', lines: [{ key: 'sar', dots: true, values: psar(c) }] });
        if (s.ichi.on) {
            const k = ichimoku(c);
            overlays.push({ id: 'ichi', label: 'Ішимоку', lines: [{ key: 'ichiT', values: k.conv }, { key: 'ichiK', values: k.base }, { key: 'ichiA', values: k.a }, { key: 'ichiB', values: k.b }] });
        }
        if (s.rsi.on) panes.push({ id: 'rsi', label: `RSI ${s.rsi.period}`, min: 0, max: 100, guides: [30, 70], lines: [{ key: 'rsi', values: rsi(c, s.rsi.period) }] });
        if (s.macd.on) {
            const m = macd(c, s.macd.fast, s.macd.slow, s.macd.signal);
            panes.push({ id: 'macd', label: `MACD ${s.macd.fast} ${s.macd.slow} ${s.macd.signal}`, guides: [0], hist: m.hist, lines: [{ key: 'macd', values: m.line }, { key: 'macdS', values: m.signal }] });
        }
        if (s.atr.on) panes.push({ id: 'atr', label: `ATR ${s.atr.period}`, lines: [{ key: 'atr', values: atr(c, s.atr.period) }] });
        if (s.stoch.on) {
            const k = stochastic(c, s.stoch.period, s.stoch.signal);
            panes.push({ id: 'stoch', label: `Стохастик ${s.stoch.period} ${s.stoch.signal}`, min: 0, max: 100, guides: [20, 80], lines: [{ key: 'stochK', values: k.k }, { key: 'stochD', values: k.d }] });
        }
        if (s.cci.on) panes.push({ id: 'cci', label: `CCI ${s.cci.period}`, guides: [-100, 100], lines: [{ key: 'cci', values: cci(c, s.cci.period) }] });
        if (s.adx.on) {
            const a = adx(c, s.adx.period);
            panes.push({ id: 'adx', label: `ADX ${s.adx.period}`, guides: [25], lines: [{ key: 'adx', values: a.adx }, { key: 'adxP', values: a.plus }, { key: 'adxM', values: a.minus }] });
        }
        if (s.mfi.on) panes.push({ id: 'mfi', label: `MFI ${s.mfi.period}`, min: 0, max: 100, guides: [20, 80], lines: [{ key: 'mfi', values: mfi(c, s.mfi.period) }] });
        if (s.obv.on) panes.push({ id: 'obv', label: 'OBV', lines: [{ key: 'obv', values: obv(c) }] });
        if (s.delta.on) {
            const d = delta(c);
            panes.push({ id: 'delta', label: d.some(v => v !== null) ? 'Дельта, $' : 'Дельта: немає даних (лише Binance)', guides: [0], hist: d, lines: [{ key: 'delta', hidden: true, values: d }] });
        }
        for (const id of ORDER.filter(k => DEFS[k].kind === 'own')) {
            if (!s[id].on) continue;
            const { text, where } = s[id], short = text.length > 30 ? text.slice(0, 29) + '…' : text;
            const error = F.check(text), values = error ? new Array(c.length).fill(null) : F.evaluate(F.parse(text), c, LIB);
            (where === 'overlay' ? overlays : panes).push({ id, label: error ? `${DEFS[id].name}: ${error}` : short, lines: [{ key: id, values }] });
        }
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

    const api = { DEFS, ORDER, MAX_PANES, kindOf, normalize, activePanes, sma, ema, bollinger, vwap, rsi, macd, atr, wma, extremes, keltner, supertrend, psar, ichimoku, stochastic, cci, adx, mfi, obv, delta, compute, paneRange };
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
    root.IndicatorsCore = api;
})(typeof window !== 'undefined' ? window : globalThis);
