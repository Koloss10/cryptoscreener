// Чисте ядро вкладки «Графіки» (сітка міні-графіків): відбір і сортування монет, свічки потрібного таймфрейму,
// розкладка свічок на полотні, робочі простори. Без DOM і мережі. Тести: tests/charts-core.test.js.
// Рядок монети — результат Metrics.buildRow (feed.js): symbol, price, chg24, chg5, chg15, chg60, vol24, vol1h, spike, natr5, funding.
(function (root) {
    'use strict';

    // Правила сортування сітки: ключ метрики й напрям. «Падіння» — той самий chg24, але за зростанням.
    const SORTS = {
        gain24: { label: 'Ріст 24г', key: 'chg24', dir: 'desc' },
        loss24: { label: 'Падіння 24г', key: 'chg24', dir: 'asc' },
        move15: { label: 'Рух 15хв', key: 'abs15', dir: 'desc' },
        vol1h: { label: 'Обсяг 1г', key: 'vol1h', dir: 'desc' },
        vol24: { label: 'Обсяг 24г', key: 'vol24', dir: 'desc' },
        natr: { label: 'Волатильність (NATR)', key: 'natr5', dir: 'desc' },
        spike: { label: 'Сплеск обсягу', key: 'spike', dir: 'desc' },
        fundHi: { label: 'Фандинг вгору', key: 'funding', dir: 'desc' },
        fundLo: { label: 'Фандинг вниз', key: 'funding', dir: 'asc' }
    };
    // Таймфрейми карток: хвилин у свічці (з потоку 1m). 1г не даємо: потік тримає ~8 год історії на монету.
    const TFS = { '1m': 1, '5m': 5, '15m': 15 };
    const COLS = [1, 2, 3, 4];
    const LIMITS = [6, 9, 12, 20, 40];
    const MAX_SPACES = 8;

    const num = v => (typeof v === 'number' && Number.isFinite(v) ? v : null);

    function sortValue(row, key) {
        if (key === 'abs15') return num(row.chg15) === null ? null : Math.abs(row.chg15);
        return num(row[key]);
    }

    // Відбір рядків для сітки: пошук, мінімальний обсяг за годину, мінімальний NATR, лише обране; потім сортування й обмеження.
    // Монети без значення метрики сортування йдуть у кінець, а не випадають.
    function pickRows(rows, ws, favs) {
        const sort = SORTS[ws.sort] || SORTS.gain24;
        const search = String(ws.search || '').trim().toUpperCase();
        const favSet = new Set(favs || []);
        const minVol = num(ws.minVol1h) || 0, minNatr = num(ws.minNatr) || 0;
        const list = (rows || []).filter(r => {
            if (!r || typeof r.symbol !== 'string') return false;
            if (search && !r.symbol.includes(search)) return false;
            if (ws.favOnly && !favSet.has(r.symbol)) return false;
            if (minVol && !(num(r.vol1h) !== null && r.vol1h >= minVol)) return false;
            if (minNatr && !(num(r.natr5) !== null && r.natr5 >= minNatr)) return false;
            return true;
        });
        const sign = sort.dir === 'asc' ? 1 : -1;
        list.sort((a, b) => {
            const av = sortValue(a, sort.key), bv = sortValue(b, sort.key);
            if (av === null) return bv === null ? a.symbol.localeCompare(b.symbol) : 1;
            if (bv === null) return -1;
            return av === bv ? a.symbol.localeCompare(b.symbol) : sign * (av - bv);
        });
        const limit = LIMITS.includes(ws.limit) ? ws.limit : 9;
        return list.slice(0, limit);
    }

    // Свічки таймфрейму tf з 1-хвилинних (Metrics.aggregate), останні max штук
    function candlesFor(candles1m, tf, aggregate, max = 60) {
        const n = TFS[tf] || 5;
        const src = Array.isArray(candles1m) ? candles1m : [];
        const out = n === 1 ? src.slice() : aggregate(src, n);
        return out.slice(-max);
    }

    // Розкладка свічок у прямокутнику w×h (пікселі, y вниз). Повертає тіла й тіні свічок і межі цін.
    // Порожній масив або нульовий діапазон цін — без ділення на нуль (лінія посередині).
    function layout(candles, w, h, pad = 4) {
        const list = (candles || []).filter(c => c && [c.open, c.high, c.low, c.close].every(v => num(v) !== null));
        if (!list.length || w <= 0 || h <= 0) return { items: [], min: null, max: null };
        let min = Infinity, max = -Infinity;
        for (const c of list) { if (c.low < min) min = c.low; if (c.high > max) max = c.high; }
        const span = max - min;
        const innerH = Math.max(1, h - 2 * pad);
        const y = v => span > 0 ? pad + (max - v) / span * innerH : pad + innerH / 2;
        const step = w / list.length;
        const bodyW = Math.max(1, Math.min(14, step * 0.7));
        const items = list.map((c, i) => {
            const cx = step * i + step / 2;
            const top = y(Math.max(c.open, c.close)), bottom = y(Math.min(c.open, c.close));
            return {
                x: cx - bodyW / 2, w: bodyW, cx,
                y: top, h: Math.max(1, bottom - top),
                hi: y(c.high), lo: y(c.low),
                up: c.close >= c.open
            };
        });
        return { items, min, max, lastY: y(list[list.length - 1].close) };
    }

    // Робочий простір: назва + налаштування сітки. Невідомі або зіпсовані значення замінюються типовими.
    function normalizeSpace(s, i) {
        const o = s && typeof s === 'object' ? s : {};
        const name = String(o.name || '').trim().slice(0, 24) || `Простір ${i + 1}`;
        return {
            name,
            sort: SORTS[o.sort] ? o.sort : 'gain24',
            tf: TFS[o.tf] ? o.tf : '5m',
            cols: COLS.includes(o.cols) ? o.cols : 3,
            limit: LIMITS.includes(o.limit) ? o.limit : 9,
            search: String(o.search || '').slice(0, 16),
            minVol1h: Math.max(0, num(o.minVol1h) || 0),
            minNatr: Math.max(0, num(o.minNatr) || 0),
            favOnly: !!o.favOnly
        };
    }

    function defaultSpaces() {
        return [
            normalizeSpace({ name: 'Ріст', sort: 'gain24' }, 0),
            normalizeSpace({ name: 'Обсяг', sort: 'vol1h', tf: '1m' }, 1),
            normalizeSpace({ name: 'Волатильні', sort: 'natr', tf: '5m' }, 2)
        ];
    }

    // Стан сітки зі сховища: простори, активний, обране. Будь-що зіпсоване → типовий стан.
    function normalizeState(raw) {
        const o = raw && typeof raw === 'object' ? raw : {};
        const spaces = Array.isArray(o.spaces) && o.spaces.length ? o.spaces.slice(0, MAX_SPACES).map(normalizeSpace) : defaultSpaces();
        const active = Number.isInteger(o.active) && o.active >= 0 && o.active < spaces.length ? o.active : 0;
        const favs = Array.isArray(o.favs) ? [...new Set(o.favs.filter(x => typeof x === 'string' && /^[A-Z0-9]{2,20}$/.test(x)))].slice(0, 100) : [];
        return { spaces, active, favs, compact: !!o.compact };
    }

    function addSpace(state, name) {
        if (state.spaces.length >= MAX_SPACES) return state;
        const base = state.spaces[state.active] || normalizeSpace({}, 0);
        const spaces = [...state.spaces, normalizeSpace({ ...base, name: name || '' }, state.spaces.length)];
        return { ...state, spaces, active: spaces.length - 1 };
    }

    function removeSpace(state, i) {
        if (state.spaces.length <= 1 || i < 0 || i >= state.spaces.length) return state;
        const spaces = state.spaces.filter((_, k) => k !== i);
        const active = Math.min(state.active > i ? state.active - 1 : state.active, spaces.length - 1);
        return { ...state, spaces, active };
    }

    function toggleFav(state, sym) {
        const has = state.favs.includes(sym);
        return { ...state, favs: has ? state.favs.filter(x => x !== sym) : [...state.favs, sym].slice(-100) };
    }

    const api = { SORTS, TFS, COLS, LIMITS, MAX_SPACES, pickRows, candlesFor, layout, normalizeSpace, normalizeState, defaultSpaces, addSpace, removeSpace, toggleFav };
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
    else root.ChartsCore = api;
})(typeof window !== 'undefined' ? window : globalThis);
