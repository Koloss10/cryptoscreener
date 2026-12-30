// Свій індикатор за формулою: «ema(close, 9) - ema(close, 21)». Власний розбір тексту, без eval і без виконання коду:
// дозволені лише ряди, числа, дії й функції з переліку нижче. Чисте ядро, тести — tests/formula-core.test.js.
(function (root) {
    'use strict';

    const MAX_TEXT = 200, MAX_PERIOD = 400;
    const fin = v => typeof v === 'number' && Number.isFinite(v);
    const vol = c => (fin(c.vol) ? c.vol : fin(c.volume) ? c.volume : 0);
    const SERIES = {
        open: c => c.open, high: c => c.high, low: c => c.low, close: c => c.close, volume: vol,
        hl2: c => (c.high + c.low) / 2, hlc3: c => (c.high + c.low + c.close) / 3
    };
    // Функція → типи аргументів: s — ряд або вираз, n — ціле число (період)
    const FUNCS = {
        sma: 'sn', ema: 'sn', wma: 'sn', rsi: 'sn', atr: 'n', highest: 'sn', lowest: 'sn', stdev: 'sn', prev: 'sn', change: 'sn',
        sum: 'sn', roc: 'sn', crossup: 'ss', crossdown: 'ss', when: 'sss', cci: 'n', adx: 'n', mfi: 'n', stoch: 'n', obv: '', delta: '',
        vwap: '', abs: 's', sqrt: 's', max: 'ss', min: 'ss'
    };

    function tokens(text) {
        const out = [], re = /\s*(?:(\d+(?:\.\d+)?|\.\d+)|([a-z]\w*)|([-+*/(),<>]))/iy;
        const src = text.trimEnd();
        while (re.lastIndex < src.length) {
            const at = re.lastIndex, m = re.exec(src);
            if (!m) throw new Error(`незрозумілий символ «${src.slice(at).trim()[0]}»`);
            out.push(m[1] ? { num: +m[1] } : m[2] ? { name: m[2].toLowerCase() } : { op: m[3] });
        }
        return out;
    }

    // Текст → дерево. Помилка — Error з поясненням українською
    function parse(text) {
        const src = String(text === null || text === undefined ? '' : text);
        if (!src.trim()) throw new Error('формула порожня');
        if (src.length > MAX_TEXT) throw new Error(`формула довша за ${MAX_TEXT} символів`);
        const ts = tokens(src);
        let i = 0;
        const isOp = (...ops) => ts[i] && ops.includes(ts[i].op);
        const need = op => { if (!isOp(op)) throw new Error(`бракує «${op}»`); i++; };
        const binary = (next, ...ops) => () => { let a = next(); while (isOp(...ops)) { const op = ts[i++].op; a = { op, a, b: next() }; } return a; };
        function call(name) {
            const sig = FUNCS[name], args = [];
            need('(');
            for (let k = 0; k < sig.length; k++) {
                if (k) need(',');
                const a = expr();
                if (sig[k] === 'n' && !(Number.isInteger(a.num) && a.num >= 1 && a.num <= MAX_PERIOD)) throw new Error(`${name}: період — ціле число від 1 до ${MAX_PERIOD}`);
                args.push(sig[k] === 'n' ? a.num : a);
            }
            need(')');
            return { fn: name, args };
        }
        function atom() {
            const t = ts[i++];
            if (!t) throw new Error('формула обривається');
            if (t.num !== undefined) return { num: t.num };
            if (t.op === '-') return { op: '-', a: { num: 0 }, b: atom() };
            if (t.op === '(') { const e = expr(); need(')'); return e; }
            if (t.name) {
                if (Object.prototype.hasOwnProperty.call(FUNCS, t.name)) return call(t.name);
                if (Object.prototype.hasOwnProperty.call(SERIES, t.name)) return { series: t.name };
                throw new Error(`невідоме слово «${t.name}»`);
            }
            throw new Error(`зайвий знак «${t.op}»`);
        }
        const mul = binary(atom, '*', '/'), add = binary(mul, '+', '-'), expr = binary(add, '>', '<');
        const tree = expr();
        if (i < ts.length) throw new Error(`зайве після формули: «${ts[i].name || ts[i].op || ts[i].num}»`);
        return tree;
    }

    const OPS = { '+': (a, b) => a + b, '-': (a, b) => a - b, '*': (a, b) => a * b, '/': (a, b) => a / b, '>': (a, b) => (a > b ? 1 : 0), '<': (a, b) => (a < b ? 1 : 0) };
    const zip = (a, b, f) => a.map((v, i) => { const r = fin(v) && fin(b[i]) ? f(v, b[i]) : null; return fin(r) ? r : null; });
    const each = (a, f) => zip(a, a, f);
    const windowed = (a, n, f) => a.map((_, i) => { if (i < n - 1) return null; const w = a.slice(i - n + 1, i + 1); return w.every(fin) ? f(w) : null; });
    // RSI рахується від першого відомого значення ряду; пропуск усередині — попереднє значення
    function rsiOf(a, n, lib) {
        const from = a.findIndex(fin);
        if (from < 0) return a;
        let last = a[from];
        const out = lib.rsi(a.slice(from).map(v => ({ close: last = fin(v) ? v : last })), n);
        return [...new Array(from).fill(null), ...out];
    }

    // Дерево й свічки → ряд значень (null там, де порахувати ще не можна). lib — IndicatorsCore
    function evaluate(tree, candles, lib) {
        const run = t => {
            if (t.num !== undefined) return candles.map(() => t.num);
            if (t.series) return candles.map(SERIES[t.series]);
            if (t.op) return zip(run(t.a), run(t.b), OPS[t.op]);
            const [x, n] = t.args;
            switch (t.fn) {
                case 'atr': return lib.atr(candles, x);
                case 'vwap': return lib.vwap(candles);
                case 'rsi': return rsiOf(run(x), n, lib);
                case 'highest': return windowed(run(x), n, w => Math.max(...w));
                case 'lowest': return windowed(run(x), n, w => Math.min(...w));
                case 'stdev': return windowed(run(x), n, w => { const m = w.reduce((s, v) => s + v, 0) / n; return Math.sqrt(w.reduce((s, v) => s + (v - m) ** 2, 0) / n); });
                case 'prev': { const a = run(x); return a.map((_, i) => (i >= n ? a[i - n] : null)); }
                case 'change': { const a = run(x); return a.map((v, i) => (i >= n && fin(v) && fin(a[i - n]) ? v - a[i - n] : null)); }
                case 'sum': return windowed(run(x), n, w => w.reduce((s, v) => s + v, 0));
                case 'roc': { const a = run(x); return a.map((v, i) => { const r = i >= n && fin(v) && fin(a[i - n]) ? (v / a[i - n] - 1) * 100 : null; return fin(r) ? r : null; }); }
                case 'crossup': case 'crossdown': {
                    const a = run(x), b = run(n), k = t.fn === 'crossup' ? 1 : -1;
                    return a.map((v, i) => (i && [v, b[i], a[i - 1], b[i - 1]].every(fin) ? ((v - b[i]) * k > 0 && (a[i - 1] - b[i - 1]) * k <= 0 ? 1 : 0) : null));
                }
                case 'when': { const c = run(x), a = run(n), b = run(t.args[2]); return c.map((v, i) => (fin(v) ? (v ? a[i] : b[i]) : null)); }
                case 'cci': return lib.cci(candles, x);
                case 'adx': return lib.adx(candles, x).adx;
                case 'mfi': return lib.mfi(candles, x);
                case 'stoch': return lib.stochastic(candles, x, 1).k;
                case 'obv': return lib.obv(candles);
                case 'delta': return lib.delta(candles);
                case 'abs': return each(run(x), Math.abs);
                case 'sqrt': return each(run(x), v => Math.sqrt(v));
                case 'max': return zip(run(x), run(n), Math.max);
                case 'min': return zip(run(x), run(n), Math.min);
                default: return lib[t.fn](run(x), n);       // sma, ema, wma
            }
        };
        return run(tree);
    }

    function check(text) { try { parse(text); return ''; } catch (e) { return e.message; } }

    const api = { MAX_TEXT, MAX_PERIOD, SERIES: Object.keys(SERIES), FUNCS, parse, evaluate, check };
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
    root.FormulaCore = api;
})(typeof window !== 'undefined' ? window : globalThis);
