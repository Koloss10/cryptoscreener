// Чисте ядро вкладки «Монети»: список монет з метриками, сортування, гортання, підсвітка за порогами,
// відкритий інтерес з біржі. Без DOM і мережі. Тести: tests/coins-core.test.js.
(function (root) {
    'use strict';

    const MORE = typeof module !== 'undefined' && module.exports ? require('./coins-metrics.js') : root.CoinsMetrics;

    // Колонки списку: ключ рядка (Metrics.buildRow + row-extras.js), підпис, як показувати
    const COLS = [
        { key: 'price', label: 'Ціна', fmt: 'price' },
        { key: 'chg1', label: '1хв', fmt: 'pct' },
        { key: 'chg5', label: '5хв', fmt: 'pct' },
        { key: 'chg15', label: '15хв', fmt: 'pct' },
        { key: 'chg30', label: '30хв', fmt: 'pct' },
        { key: 'chg60', label: '1г', fmt: 'pct' },
        { key: 'chg240', label: '4г', fmt: 'pct' },
        { key: 'chg24', label: '24г', fmt: 'pct' },
        { key: 'vol1h', label: 'Обсяг 1г', fmt: 'usd' },
        { key: 'natr5', label: 'NATR', fmt: 'natr' },
        { key: 'natr1', label: 'NATR 1m', fmt: 'natr' },
        { key: 'rsi5', label: 'RSI 5m', fmt: 'int' },
        { key: 'pos24', label: 'У діапазоні 24г', fmt: 'corr' },
        { key: 'vsBtc', label: 'До BTC 1г', fmt: 'pct' },
        { key: 'spike', label: 'Сплеск', fmt: 'x' },
        { key: 'levelDist', label: 'До рівня', fmt: 'dist' },
        { key: 'wallDist', label: 'До плотн.', fmt: 'dist' },
        { key: 'trades5', label: 'Угоди 5хв', fmt: 'count' },
        { key: 'trades1h', label: 'Угоди 1г', fmt: 'count' },
        { key: 'corrBtc', label: 'Кор BTC', fmt: 'corr' },
        { key: 'funding', label: 'Фандинг', fmt: 'fund' }
    ];
    // Усі метрики на вибір: основні (COLS) і додаткові (coins-metrics.js); без вибору видно основні
    const ALL_COLS = [...COLS.map(c => ({ ...c, group: 'Основні' })), ...MORE.LIST];
    const DEFAULT_COLS = COLS.map(c => c.key);
    const colsOf = keys => ALL_COLS.filter(c => keys.includes(c.key));
    function toggleCol(keys, key, on) {
        const next = on ? [...keys, key] : keys.filter(k => k !== key);
        return next.length ? ALL_COLS.map(c => c.key).filter(k => next.includes(k)) : keys;      // хоч одна колонка лишається
    }
    // Підсвітка: колонка → поріг у одиницях поля (обсяг у млн $); |зміна| для відсотків зміни
    const HIGHLIGHT = {
        chg5: { label: '|5хв| від, %', unit: 1, abs: true }, chg24: { label: '|24г| від, %', unit: 1, abs: true },
        vol1h: { label: 'Обсяг 1г від, млн $', unit: 1e6 }, natr5: { label: 'NATR від, %', unit: 1 }, spike: { label: 'Сплеск від, ×', unit: 1 }
    };
    // Таймфрейми великого графіка й гарячі клавіші Alt+1…6; режим «4 графіки» — ці чотири
    const SEC_TFS = ['1s', '5s', '15s'];                        // лише на великому графіку: з угод (seconds.js)
    const TFS = [...SEC_TFS, '1m', '3m', '5m', '15m', '30m', '1h', '2h', '4h', '6h', '12h', '1d', '1w', '1M'];
    const HOT_TFS = ['1m', '5m', '15m', '1h', '4h', '1d'];      // Alt+1…6
    const QUAD = ['1m', '5m', '15m', '4h'];
    const SYM_RE = /^[A-Z0-9]{2,20}USDT$/;
    const num = v => (typeof v === 'number' && Number.isFinite(v) ? v : null);

    function sortList(rows, key, dir) {
        const sign = dir === 'asc' ? 1 : -1;
        const list = (rows || []).filter(r => r && typeof r.symbol === 'string');
        if (key === 'symbol') return list.slice().sort((a, b) => sign * a.symbol.localeCompare(b.symbol));
        return list.slice().sort((a, b) => {
            const av = num(a[key]), bv = num(b[key]);
            if (av === null) return bv === null ? a.symbol.localeCompare(b.symbol) : 1;
            if (bv === null) return -1;
            return av === bv ? a.symbol.localeCompare(b.symbol) : sign * (av - bv);
        });
    }

    function filterList(rows, search) {
        const q = String(search || '').trim().toUpperCase();
        return q ? rows.filter(r => r.symbol.includes(q)) : rows;
    }

    // Наступна (step = 1) чи попередня (−1) монета списку; по колу. Монети немає в списку — перша.
    function nextSym(list, sym, step) {
        if (!list.length) return null;
        const i = list.findIndex(r => r.symbol === sym);
        if (i < 0) return list[0].symbol;
        return list[(i + step + list.length) % list.length].symbol;
    }

    // Чи підсвітити клітинку: значення не менше порогу (для зміни — за модулем)
    function hot(row, key, thresholds) {
        const h = HIGHLIGHT[key], t = thresholds && num(thresholds[key]);
        if (!h || t === null || t <= 0) return false;
        const v = num(row[key]);
        if (v === null) return false;
        return (h.abs ? Math.abs(v) : v) >= t * h.unit;
    }

    // Відкритий інтерес: період за таймфреймом графіка (у бірж немає 1-хвилинного)
    const OI_PERIOD = { '1s': ['5m', '5min'], '5s': ['5m', '5min'], '15s': ['5m', '5min'], '1m': ['5m', '5min'], '3m': ['5m', '5min'], '5m': ['5m', '5min'], '15m': ['15m', '15min'], '30m': ['30m', '30min'], '1h': ['1h', '1h'], '2h': ['2h', '1h'],
        '4h': ['4h', '4h'], '6h': ['6h', '4h'], '12h': ['12h', '4h'], '1d': ['1d', '1d'], '1w': ['1d', '1d'], '1M': ['1d', '1d'] };
    function oiUrl(source, sym, tf, limit = 200) {
        if (!SYM_RE.test(sym) || !OI_PERIOD[tf]) return null;
        const n = Math.max(1, Math.min(200, limit | 0));
        return source === 'bybit'
            ? `https://api.bybit.com/v5/market/open-interest?category=linear&symbol=${sym}&intervalTime=${OI_PERIOD[tf][1]}&limit=${n}`
            : `https://fapi.binance.com/futures/data/openInterestHist?symbol=${sym}&period=${OI_PERIOD[tf][0]}&limit=${n}`;
    }
    // Відповідь → [{ time, value }] у доларах, старіші першими. Bybit дає кількість монет — множимо на ціну (приблизно).
    function parseOi(source, json, price) {
        let out = [];
        if (source === 'bybit') {
            const list = json && json.retCode === 0 && json.result && json.result.list;
            if (Array.isArray(list) && num(price) !== null) out = list.map(x => ({ time: +x.timestamp, value: +x.openInterest * price }));
        } else if (Array.isArray(json)) {
            out = json.map(x => ({ time: +x.timestamp, value: +x.sumOpenInterestValue }));
        }
        return out.filter(p => Number.isFinite(p.time) && Number.isFinite(p.value) && p.value > 0).sort((a, b) => a.time - b.time);
    }
    // Зміна відкритого інтересу за весь ряд, %
    function oiChange(points) {
        if (!points || points.length < 2) return null;
        const a = points[0].value, b = points[points.length - 1].value;
        return a > 0 ? (b / a - 1) * 100 : null;
    }

    // Стан вкладки зі сховища
    function normalizeState(raw) {
        const o = raw && typeof raw === 'object' ? raw : {};
        const thresholds = {};
        for (const k of Object.keys(HIGHLIGHT)) { const v = o.thresholds && num(o.thresholds[k]); if (v !== null && v > 0) thresholds[k] = v; }
        const cols = Array.isArray(o.cols) ? colsOf(o.cols).map(c => c.key) : [];
        const shown = cols.length ? cols : DEFAULT_COLS;
        return {
            cols: shown,
            sym: SYM_RE.test(o.sym) ? o.sym : 'BTCUSDT',
            tf: TFS.includes(o.tf) ? o.tf : '15m',
            quad: !!o.quad,
            sortKey: o.sortKey === 'symbol' || shown.includes(o.sortKey) ? o.sortKey : shown.includes('vol1h') ? 'vol1h' : 'symbol',
            sortDir: o.sortDir === 'asc' ? 'asc' : 'desc',
            thresholds: Object.keys(o.thresholds || {}).length ? thresholds : { natr5: 2, spike: 3 },
            showOi: o.showOi === undefined ? true : !!o.showOi
        };
    }

    // Гаряча клавіша вкладки: { kind: 'next' | 'prev' | 'tf', tf } або null
    function keyAction(e) {
        if (!e || e.ctrlKey || e.metaKey) return null;
        if (e.altKey) {
            const m = /^Digit([1-6])$/.exec(e.code || '') || /^([1-6])$/.exec(e.key || '');
            return m ? { kind: 'tf', tf: HOT_TFS[+m[1] - 1] } : null;
        }
        if (e.code === 'KeyS' && !e.shiftKey) return { kind: 'shot' };
        if (e.key === ' ' || e.key === 'ArrowDown') return { kind: 'next' };
        if (e.key === 'ArrowUp') return { kind: 'prev' };
        return null;
    }

    const api = { COLS, ALL_COLS, DEFAULT_COLS, colsOf, toggleCol, HOT_TFS, HIGHLIGHT, TFS, SEC_TFS, QUAD, sortList, filterList, nextSym, hot, oiUrl, parseOi, oiChange, normalizeState, keyAction };
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
    else root.CoinsCore = api;
})(typeof window !== 'undefined' ? window : globalThis);
