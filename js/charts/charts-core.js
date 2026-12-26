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
        fundLo: { label: 'Фандинг вниз', key: 'funding', dir: 'asc' },
        move5: { label: 'Рух 5хв', key: 'abs5', dir: 'desc' },
        gain1h: { label: 'Ріст 1г', key: 'chg60', dir: 'desc' },
        vol5: { label: 'Обсяг 5хв', key: 'vol5', dir: 'desc' },
        trades: { label: 'Угоди 1г', key: 'trades1h', dir: 'desc' },
        corrLo: { label: 'Найменша кореляція з BTC', key: 'corrBtc', dir: 'asc' },
        corrHi: { label: 'Найбільша кореляція з BTC', key: 'corrBtc', dir: 'desc' },
        trades5: { label: 'Угоди 5хв', key: 'trades5', dir: 'desc' },
        gain4h: { label: 'Ріст 4г', key: 'chg240', dir: 'desc' },
        loss4h: { label: 'Падіння 4г', key: 'chg240', dir: 'asc' },
        nearLevel: { label: 'Найближче до рівня', key: 'levelDist', dir: 'asc' },
        nearWall: { label: 'Найближче до плотності', key: 'wallDist', dir: 'asc' },
        natr1: { label: 'NATR 1m', key: 'natr1', dir: 'desc' },
        rsiHi: { label: 'RSI 5m: перекупленість', key: 'rsi5', dir: 'desc' },
        rsiLo: { label: 'RSI 5m: перепроданість', key: 'rsi5', dir: 'asc' },
        nearHigh: { label: 'Біля максимуму 24г', key: 'pos24', dir: 'desc' },
        nearLow: { label: 'Біля мінімуму 24г', key: 'pos24', dir: 'asc' },
        strong: { label: 'Сильніші за BTC (1г)', key: 'vsBtc', dir: 'desc' },
        weak: { label: 'Слабші за BTC (1г)', key: 'vsBtc', dir: 'asc' },
        alpha: { label: 'За алфавітом', key: 'symbol', dir: 'asc' }
    };
    const MAX_SORTS = 3;
    // Як часто пересортовувати сітку, с: 0 — з кожним оновленням (раз на 2 с), -1 — лише кнопкою
    const RESORTS = [0, 30, 60, 300, -1];

    // Метрики для фільтрів «від–до». unit — скільки «сирих» одиниць в одиниці поля (обсяг у млн $, фандинг у %).
    const FILTERS = {
        chg1: { label: 'Зміна 1хв, %', unit: 1 }, chg30: { label: 'Зміна 30хв, %', unit: 1 }, chg240: { label: 'Зміна 4г, %', unit: 1 },
        trades5: { label: 'Угоди 5хв, тис.', unit: 1e3 }, trades15: { label: 'Угоди 15хв, тис.', unit: 1e3 },
        levelDist: { label: 'До рівня, %', unit: 1 }, wallDist: { label: 'До плотності, %', unit: 1 },
        chg5: { label: 'Зміна 5хв, %', unit: 1 }, chg15: { label: 'Зміна 15хв, %', unit: 1 },
        chg60: { label: 'Зміна 1г, %', unit: 1 }, chg24: { label: 'Зміна 24г, %', unit: 1 },
        vol5: { label: 'Обсяг 5хв, млн $', unit: 1e6 }, vol15: { label: 'Обсяг 15хв, млн $', unit: 1e6 },
        vol1h: { label: 'Обсяг 1г, млн $', unit: 1e6 }, vol24: { label: 'Обсяг 24г, млн $', unit: 1e6 },
        trades1h: { label: 'Угоди 1г, тис.', unit: 1e3 }, natr5: { label: 'NATR 5m, %', unit: 1 },
        spike: { label: 'Сплеск обсягу, ×', unit: 1 }, corrBtc: { label: 'Кореляція з BTC (−100…100)', unit: 1 },
        natr1: { label: 'NATR 1m, %', unit: 1 }, rsi5: { label: 'RSI 5m (0…100)', unit: 1 },
        pos24: { label: 'У діапазоні 24г, % (0 — мінімум, 100 — максимум)', unit: 1 }, vsBtc: { label: 'Різниця з BTC за 1г, %', unit: 1 },
        funding: { label: 'Фандинг, %', unit: 0.01 }
    };
    const MAX_FILTERS = 8;
    // Підсвітка карток, де свіжа формація (вкладка «Формації»): типи — як у formations.js
    const FORMATIONS = { none: 'Без підсвітки', any: 'Будь-яка формація', breakout: 'Пробій рівня', retest: 'Ретест рівня', surge: 'Сплеск обсягу', bounce: 'Відскок від плотності',
        fakeout: 'Хибний пробій', range: 'Вихід із проторговки', impulse: 'Імпульс', bos: 'Злам структури', double: 'Подвійна вершина / дно',
        engulf: 'Поглинання біля рівня', pin: 'Пін-бар біля рівня', squeeze: 'Піджаття до рівня', ema: 'Відкат до EMA 20',
        trend: 'Похила лінія', knife: 'Падаючий ніж', smc: 'Smart Money' };
    const EMAS = [20, 50, 200];
    // Готові розміри сітки: колонок × рядків
    const GRIDS = [[2, 2], [3, 3], [4, 3], [4, 4], [5, 4], [6, 4]];
    // Таймфрейми карток: хвилин у свічці. 1m–30m — з потоку 1m (~8 год історії на монету); давнішу історію
    // для них картка дочитує з REST біржі лише тоді, коли потрібно більше свічок, ніж є в потоці.
    // 1h і старші потік не вміщує, тому їх свічки картка завжди бере з REST (HTF, klineUrl, parseKlines).
    const TFS = { '1m': 1, '3m': 3, '5m': 5, '15m': 15, '30m': 30, '1h': 60, '2h': 120, '4h': 240, '6h': 360, '12h': 720, '1d': 1440, '1w': 10080, '1M': 43200 };
    const INTERVALS = {
        '1m': { binance: '1m', bybit: '1' }, '3m': { binance: '3m', bybit: '3' }, '5m': { binance: '5m', bybit: '5' },
        '15m': { binance: '15m', bybit: '15' }, '30m': { binance: '30m', bybit: '30' }, '1h': { binance: '1h', bybit: '60' },
        '2h': { binance: '2h', bybit: '120' }, '4h': { binance: '4h', bybit: '240' }, '6h': { binance: '6h', bybit: '360' },
        '12h': { binance: '12h', bybit: '720' }, '1d': { binance: '1d', bybit: 'D' }, '1w': { binance: '1w', bybit: 'W' }, '1M': { binance: '1M', bybit: 'M' }
    };
    const HTF = Object.fromEntries(Object.entries(INTERVALS).filter(([tf]) => TFS[tf] >= 60));
    const isHtf = tf => Object.prototype.hasOwnProperty.call(HTF, tf);
    const SYM_RE = /^[A-Z0-9]{2,20}USDT$/;
    const MAX_HISTORY = 1000;            // більше свічок біржа за один запит не дає (Bybit — 1000)

    // Адреса свічок таймфрейму tf: Binance Futures або Bybit (запасне джерело), до 1000 штук
    function klineUrl(source, symbol, tf, limit = 60) {
        if (!INTERVALS[tf] || !SYM_RE.test(symbol)) return null;
        const n = Math.max(1, Math.min(MAX_HISTORY, limit | 0));
        return source === 'bybit'
            ? `https://api.bybit.com/v5/market/kline?category=linear&symbol=${symbol}&interval=${INTERVALS[tf].bybit}&limit=${n}`
            : `https://fapi.binance.com/fapi/v1/klines?symbol=${symbol}&interval=${INTERVALS[tf].binance}&limit=${n}`;
    }

    // Історія з біржі + свічки з потоку: за часом, без повторів; свічка з потоку свіжіша, тож вона перемагає
    function mergeCandles(history, live) {
        const m = new Map();
        for (const c of history || []) if (c && Number.isFinite(c.time)) m.set(c.time, c);
        for (const c of live || []) if (c && Number.isFinite(c.time)) m.set(c.time, c);
        return [...m.values()].sort((a, b) => a.time - b.time);
    }

    // ---------- масштаб і прокрутка картки ----------
    // Вид картки: bars — скільки свічок видно, end — на скільки свічок вид зсунутий від останньої (0 — видно останні).
    const MIN_BARS = 15;
    function clampView(view, total) {
        const t = Math.max(0, total | 0);
        const v = view && typeof view === 'object' ? view : {};
        const lo = Math.min(MIN_BARS, t);
        const bars = Math.max(lo, Math.min(t, Math.round(num(v.bars) || 60)));
        const end = Math.max(0, Math.min(t - bars, Math.round(num(v.end) || 0)));
        return { bars, end };
    }
    // Масштаб: factor > 1 — віддалити (більше свічок), < 1 — наблизити. anchor — місце курсора від лівого краю (0…1):
    // свічка під курсором лишається під курсором.
    function zoomView(view, total, factor, anchor = 1) {
        const v = clampView(view, total);
        const a = Math.max(0, Math.min(1, num(anchor) === null ? 1 : anchor));
        const bars = Math.max(Math.min(MIN_BARS, total), Math.min(total, Math.round(v.bars * (num(factor) || 1))));
        const fromRight = v.end + (1 - a) * v.bars;          // скільки свічок від останньої до курсора
        return clampView({ bars, end: fromRight - (1 - a) * bars }, total);
    }
    // Прокрутка: deltaBars > 0 — до давніших свічок (тягнемо графік управо), < 0 — до свіжіших
    function panView(view, total, deltaBars) {
        const v = clampView(view, total);
        return clampView({ bars: v.bars, end: v.end + (num(deltaBars) || 0) }, total);
    }
    // Видимі свічки виду
    function sliceView(candles, view) {
        const list = Array.isArray(candles) ? candles : [];
        const v = clampView(view, list.length);
        return list.slice(list.length - v.end - v.bars, list.length - v.end);
    }
    // Вид упирається в найдавнішу завантажену свічку — час дочитати історію з біржі
    const atOldest = (view, total) => { const v = clampView(view, total); return total > 0 && v.end + v.bars >= total; };

    // Відповідь біржі → свічки (старіші першими). Binance: масив рядків; Bybit: { result: { list } }, новіші першими.
    function parseKlines(source, json) {
        const list = source === 'bybit' ? (json && json.retCode === 0 && json.result && json.result.list) : json;
        if (!Array.isArray(list)) return [];
        // Binance віддає ще й кількість угод у свічці (k[8]) — для «Уг 24г» на картці — і ринкові покупки, $ (k[10]); у Bybit їх немає
        return list.map(k => {
            const c = { time: +k[0], open: +k[1], high: +k[2], low: +k[3], close: +k[4], vol: +k[5], quote: +(source === 'bybit' ? k[6] : k[7]) };
            if (source !== 'bybit' && k[8] !== undefined && Number.isFinite(+k[8])) c.trades = +k[8];
            if (source !== 'bybit' && Number.isFinite(+k[10])) c.buy = +k[10];
            return c;
        })
            .filter(c => Number.isFinite(c.time) && [c.open, c.high, c.low, c.close].every(v => Number.isFinite(v) && v > 0))
            .sort((a, b) => a.time - b.time);
    }
    // Підписи таймфреймів кирилицею, як у Digash (1м, 5м, 15м, 1г…); ключі лишаються латиницею (сховище, адреси бірж)
    const TF_LABELS = { '1m': '1м', '3m': '3м', '5m': '5м', '15m': '15м', '30m': '30м', '1h': '1г', '2h': '2г', '4h': '4г', '6h': '6г', '12h': '12г', '1d': '1д', '1w': '1т', '1M': '1міс' };
    const tfLabel = tf => TF_LABELS[tf] || String(tf);
    // Метрики картки за добу (як «Сд (24h)» і «Кор (24h)» у Digash) з 5-хвилинних свічок біржі: 288 свічок = 24 год.
    // trades — сума угод (лише якщо біржа дала їх у кожній свічці, інакше null); corr — кореляція з BTC (corrFn з row-extras.js).
    const DAY_5M = 288;
    function stats24(cs, btc, corrFn, isBtc) {
        const day = (cs || []).slice(-DAY_5M);
        let trades = null;
        if (day.length && day.every(c => Number.isFinite(c.trades))) trades = day.reduce((s, c) => s + c.trades, 0);
        let corr = null;
        if (isBtc) corr = day.length ? 100 : null;
        else if (day.length && btc && btc.length && typeof corrFn === 'function') corr = corrFn(day, btc.slice(-DAY_5M));
        return { trades, corr };
    }
    const COLS = [1, 2, 3, 4, 5, 6];
    const LIMITS = [4, 6, 9, 12, 16, 20, 24, 40];
    const BARS = [50, 60, 100, 200, 500, 1000];     // скільки свічок показує картка без масштабу
    const MAX_SPACES = 8;

    const num = v => (typeof v === 'number' && Number.isFinite(v) ? v : null);

    function sortValue(row, key) {
        if (key === 'abs15') return num(row.chg15) === null ? null : Math.abs(row.chg15);
        if (key === 'abs5') return num(row.chg5) === null ? null : Math.abs(row.chg5);
        return num(row[key]);
    }

    // Фільтр «від–до»: порожня межа не діє; монета без значення метрики не проходить активний фільтр
    function passFilter(row, f) {
        const def = FILTERS[f.key];
        if (!def) return true;
        const lo = num(f.min), hi = num(f.max);
        if (lo === null && hi === null) return true;
        const v = num(row[f.key]);
        if (v === null) return false;
        return (lo === null || v >= lo * def.unit) && (hi === null || v <= hi * def.unit);
    }

    // Порядок за одним правилом: монети без значення — у кінець, рівні — за алфавітом
    function sortBy(list, sortKey) {
        const sort = SORTS[sortKey] || SORTS.gain24;
        const sign = sort.dir === 'asc' ? 1 : -1;
        return list.slice().sort((a, b) => {
            if (sort.key === 'symbol') return a.symbol.localeCompare(b.symbol);
            const av = sortValue(a, sort.key), bv = sortValue(b, sort.key);
            if (av === null) return bv === null ? a.symbol.localeCompare(b.symbol) : 1;
            if (bv === null) return -1;
            return av === bv ? a.symbol.localeCompare(b.symbol) : sign * (av - bv);
        });
    }

    // Відбір рядків для сітки: пошук, мінімальний обсяг за годину, мінімальний NATR, фільтри «від–до», лише обране;
    // потім сортування (кілька правил — за середнім місцем у кожному). Повертає весь відсортований список.
    function rankRows(rows, ws, favs) {
        const search = String(ws.search || '').trim().toUpperCase();
        const favSet = new Set(favs || []);
        const minVol = num(ws.minVol1h) || 0, minNatr = num(ws.minNatr) || 0;
        const filters = Array.isArray(ws.filters) ? ws.filters : [];
        const list = (rows || []).filter(r => {
            if (!r || typeof r.symbol !== 'string') return false;
            if (search && !r.symbol.includes(search)) return false;
            if (ws.favOnly && !favSet.has(r.symbol)) return false;
            if (minVol && !(num(r.vol1h) !== null && r.vol1h >= minVol)) return false;
            if (minNatr && !(num(r.natr5) !== null && r.natr5 >= minNatr)) return false;
            return filters.every(f => passFilter(r, f));
        });
        const sorts = (Array.isArray(ws.sorts) && ws.sorts.length ? ws.sorts : [ws.sort]).filter(k => SORTS[k]);
        if (sorts.length <= 1) return sortBy(list, sorts[0] || 'gain24');
        // кілька правил: місце монети в кожному, середнє місце — менше краще
        const rank = new Map(list.map(r => [r.symbol, 0]));
        for (const k of sorts) sortBy(list, k).forEach((r, i) => rank.set(r.symbol, rank.get(r.symbol) + i));
        return list.slice().sort((a, b) => (rank.get(a.symbol) - rank.get(b.symbol)) || a.symbol.localeCompare(b.symbol));
    }

    // Порядок «заморожений» до наступного пересортування: монети з попереднього порядку на своїх місцях,
    // нові — після них у свіжому порядку; монети, що випали з фільтрів, зникають
    function keepOrder(ranked, frozen) {
        if (!Array.isArray(frozen) || !frozen.length) return ranked;
        const pos = new Map(frozen.map((s, i) => [s, i]));
        const old = ranked.filter(r => pos.has(r.symbol)).sort((a, b) => pos.get(a.symbol) - pos.get(b.symbol));
        return [...old, ...ranked.filter(r => !pos.has(r.symbol))];
    }

    function pickRows(rows, ws, favs, frozen) {
        const limit = LIMITS.includes(ws.limit) ? ws.limit : 9;
        return keepOrder(rankRows(rows, ws, favs), frozen).slice(0, limit);
    }

    // Свіжі формації для підсвітки: монета → тип найсвіжішої формації вибраного типу за останні maxAgeMs
    // Волатильність за 24 год: розмах (макс − мін) у % від мінімуму; без даних — null
    function vola24(row) {
        const hi = row && row.high24, lo = row && row.low24;
        return typeof hi === 'number' && typeof lo === 'number' && lo > 0 && hi >= lo ? (hi - lo) / lo * 100 : null;
    }

    function formationMarks(signals, kind, now, maxAgeMs = 30 * 60000) {
        const out = new Map();
        if (!kind || kind === 'none' || !Array.isArray(signals)) return out;
        for (const sg of signals) {
            if (!sg || typeof sg.symbol !== 'string' || !FORMATIONS[sg.type] || !Number.isFinite(sg.time)) continue;
            if (kind !== 'any' && sg.type !== kind) continue;
            if (now - sg.time > maxAgeMs || sg.time > now + 60000) continue;
            const prev = out.get(sg.symbol);
            if (!prev || sg.time > prev.time) out.set(sg.symbol, { type: sg.type, side: sg.side, time: sg.time });
        }
        return out;
    }

    // EMA за закриттями; перші period−1 значень — null
    function emaLine(candles, period) {
        const out = new Array((candles || []).length).fill(null);
        if (!candles || candles.length < period) return out;
        const k = 2 / (period + 1);
        let e = candles.slice(0, period).reduce((s, c) => s + c.close, 0) / period;
        out[period - 1] = e;
        for (let i = period; i < candles.length; i++) { e = candles[i].close * k + e * (1 - k); out[i] = e; }
        return out;
    }

    // Свічки таймфрейму tf з 1-хвилинних (Metrics.aggregate), останні max штук
    function candlesFor(candles1m, tf, aggregate, max = 60) {
        const n = TFS[tf] || 5;
        const src = Array.isArray(candles1m) ? candles1m : [];
        let out = n === 1 ? src.slice() : aggregate(src, n);
        if (n > 1 && src.length && num(src[src.length - 1].buy) !== null) {      // aggregate не знає про ринкові покупки (buy)
            const span = n * 60000, sums = new Map();
            for (const c of src) { const k = Math.floor(c.time / span) * span; sums.set(k, (sums.get(k) || 0) + (num(c.buy) || 0)); }
            out = out.map(c => ({ ...c, buy: sums.get(c.time) }));
        }
        return out.slice(-max);
    }

    // Розкладка свічок у прямокутнику w×h (пікселі, y вниз). Повертає тіла й тіні свічок і межі цін.
    // volH > 0 — нижня смуга такої висоти під стовпчики обсягу (vy, vh у кожної свічки), ціни — над нею.
    // Порожній масив або нульовий діапазон цін — без ділення на нуль (лінія посередині).
    // range — ручна шкала ціни { min, max } (перетягування шкали, як у TradingView); без неї — автомасштаб за видимими свічками
    function layout(candles, w, h, pad = 4, volH = 0, range = null) {
        const list = (candles || []).filter(c => c && [c.open, c.high, c.low, c.close].every(v => num(v) !== null));
        if (!list.length || w <= 0 || h <= 0) return { items: [], min: null, max: null };
        let min = Infinity, max = -Infinity, maxVol = 0;
        const volOf = c => num(c.quote) || num(c.vol) || 0;
        for (const c of list) { if (c.low < min) min = c.low; if (c.high > max) max = c.high; maxVol = Math.max(maxVol, volOf(c)); }
        if (range && num(range.min) !== null && num(range.max) !== null && range.max > range.min) { min = range.min; max = range.max; }
        const span = max - min;
        const vH = Math.max(0, Math.min(h / 2, volH));
        const innerH = Math.max(1, h - vH - 2 * pad);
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
                up: c.close >= c.open,
                vh: vH && maxVol > 0 ? Math.max(1, volOf(c) / maxVol * (vH - 2)) : 0,
                vy: h - (vH && maxVol > 0 ? Math.max(1, volOf(c) / maxVol * (vH - 2)) : 0)
            };
        });
        return { items, min, max, lastY: y(list[list.length - 1].close), pad, innerH, step, span };
    }
    // Хрестик: ціна на висоті y і номер свічки на відстані x від лівого краю (для підписів під курсором)
    function priceAtY(L, y) {
        if (!L || L.min === null) return null;
        return L.span > 0 ? L.max - (y - L.pad) / L.innerH * L.span : L.min;
    }
    function indexAtX(L, x) {
        if (!L || !L.items || !L.items.length) return -1;
        return Math.max(0, Math.min(L.items.length - 1, Math.floor(x / L.step)));
    }

    // ---------- шкала ціни й малювання (як у TradingView, мінімальний набір) ----------
    // Розтягнути або стиснути шкалу ціни навколо середини: factor > 1 — ширший діапазон (свічки менші)
    function scaleRange(r, factor) {
        if (!r || !(r.max > r.min)) return r;
        const f = Math.max(0.05, Math.min(20, num(factor) || 1));
        const mid = (r.max + r.min) / 2, half = (r.max - r.min) / 2 * f;
        return { min: mid - half, max: mid + half };
    }
    // Зсунути шкалу на dy пікселів (вниз — додатне) при висоті області innerH
    function panRange(r, dy, innerH) {
        if (!r || !(r.max > r.min) || !(innerH > 0)) return r;
        const d = (num(dy) || 0) / innerH * (r.max - r.min);
        return { min: r.min + d, max: r.max + d };
    }
    // x точки з часом t у видимих свічках (крок step): між свічками — пропорційно, поза ними — продовжено
    function xAtTime(candles, t, step) {
        const list = candles || [];
        if (!list.length || !(step > 0) || num(t) === null) return null;
        const t0 = list[0].time;
        const dt = list.length > 1 ? (list[list.length - 1].time - t0) / (list.length - 1) : 60000;
        if (!(dt > 0)) return null;
        return ((t - t0) / dt + 0.5) * step;
    }
    function timeAtX(candles, x, step) {
        const list = candles || [];
        if (!list.length || !(step > 0)) return null;
        const t0 = list[0].time;
        const dt = list.length > 1 ? (list[list.length - 1].time - t0) / (list.length - 1) : 60000;
        return Math.round(t0 + (x / step - 0.5) * dt);
    }
    // Малюнки на графіку монети: горизонтальна лінія { type: 'h', price } і трендова { type: 't', t1, p1, t2, p2 }.
    // Зберігаються по монеті; зіпсовані відкидаються, не більше MAX_DRAWINGS на монету.
    const MAX_DRAWINGS = 30;
    function normalizeDrawings(list) {
        const pos = v => num(v) !== null && +v > 0;
        return (Array.isArray(list) ? list : []).filter(d => d && (
            (d.type === 'h' && pos(d.price)) ||
            (d.type === 't' && pos(d.p1) && pos(d.p2) && num(d.t1) !== null && num(d.t2) !== null && d.t1 !== d.t2)
        )).slice(-MAX_DRAWINGS).map(d => d.type === 'h' ? { type: 'h', price: +d.price } : { type: 't', t1: +d.t1, p1: +d.p1, t2: +d.t2, p2: +d.p2 });
    }

    // Робочий простір: назва + налаштування сітки. Невідомі або зіпсовані значення замінюються типовими.
    function normalizeSpace(s, i) {
        const o = s && typeof s === 'object' ? s : {};
        const name = String(o.name || '').trim().slice(0, 24) || `Простір ${i + 1}`;
        // правила сортування: нове поле sorts (до трьох) або старе одне sort
        const sorts = [...new Set((Array.isArray(o.sorts) ? o.sorts : [o.sort]).filter(k => SORTS[k]))].slice(0, MAX_SORTS);
        if (!sorts.length) sorts.push('gain24');
        return {
            name,
            sort: sorts[0],
            tf: TFS[o.tf] ? o.tf : '5m',
            cols: COLS.includes(o.cols) ? o.cols : 3,
            limit: LIMITS.includes(o.limit) ? o.limit : 9,
            bars: BARS.includes(o.bars) ? o.bars : 60,
            sorts,
            resort: RESORTS.includes(o.resort) ? o.resort : 0,
            filters: (Array.isArray(o.filters) ? o.filters : [])
                .filter(f => f && FILTERS[f.key] && (num(f.min) !== null || num(f.max) !== null))
                .slice(0, MAX_FILTERS).map(f => ({ key: f.key, min: num(f.min), max: num(f.max) })),
            formation: FORMATIONS[o.formation] ? o.formation : 'none',
            ema: EMAS.filter(n => Array.isArray(o.ema) && o.ema.includes(n)),
            dayRange: o.dayRange === undefined ? true : !!o.dayRange,
            levels: o.levels === undefined ? true : !!o.levels,          // горизонтальні рівні (levels-core.js)
            trends: !!o.trends,                                          // трендові лінії
            walls: o.walls === undefined ? true : !!o.walls,             // плотності зі стакану (density-feed.js)
            minTouches: [2, 3, 4, 5].includes(o.minTouches) ? o.minTouches : 3,
            showVol: o.showVol === undefined ? true : !!o.showVol,
            search: String(o.search || '').slice(0, 16),
            minVol1h: Math.max(0, num(o.minVol1h) || 0),
            minNatr: Math.max(0, num(o.minNatr) || 0),
            favOnly: !!o.favOnly,
            locked: !!o.locked                                           // 🔒 — простір не змінюється й не видаляється (як замок у Digash)
        };
    }

    function defaultSpaces() {
        return [
            normalizeSpace({ name: 'Топ росту', sort: 'gain24', tf: '5m' }, 0),
            normalizeSpace({ name: 'Угоди', sort: 'trades', tf: '5m' }, 1)
        ];
    }

    // Стан сітки зі сховища: простори, активний, обране. Будь-що зіпсоване → типовий стан.
    function normalizeState(raw) {
        const o = raw && typeof raw === 'object' ? raw : {};
        const spaces = Array.isArray(o.spaces) && o.spaces.length ? o.spaces.slice(0, MAX_SPACES).map(normalizeSpace) : defaultSpaces();
        const active = Number.isInteger(o.active) && o.active >= 0 && o.active < spaces.length ? o.active : 0;
        const favs = Array.isArray(o.favs) ? [...new Set(o.favs.filter(x => typeof x === 'string' && /^[A-Z0-9]{2,20}$/.test(x)))].slice(0, 100) : [];
        // Як у Digash (з 20.12.2026): шапки карток видно завжди, ☰ їх ховає (hideHeads — тоді на компʼютері шапка при наведенні);
        // спільний хрестик на всіх графіках увімкнено одразу (crossSync). Старі поля heads і sync (типово вимкнені) не читаємо,
        // щоб усі отримали нові типові. alertsOnly — лише монети з серверних алертів, folded — панель над сіткою згорнута.
        return { spaces, active, favs, compact: !!o.compact, hideHeads: !!o.hideHeads, crossSync: o.crossSync === undefined ? true : !!o.crossSync, alertsOnly: !!o.alertsOnly, folded: !!o.folded };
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

    const api = {
        SORTS, MAX_SORTS, RESORTS, FILTERS, MAX_FILTERS, FORMATIONS, EMAS, GRIDS, rankRows, keepOrder, passFilter, formationMarks, emaLine, vola24,
        TFS, TF_LABELS, tfLabel, stats24, DAY_5M, HTF, isHtf, klineUrl, parseKlines, mergeCandles, MAX_HISTORY, COLS, LIMITS, BARS, MAX_SPACES, MIN_BARS,
        pickRows, candlesFor, layout, priceAtY, indexAtX, scaleRange, panRange, xAtTime, timeAtX, normalizeDrawings, MAX_DRAWINGS, clampView, zoomView, panView, sliceView, atOldest,
        normalizeSpace, normalizeState, defaultSpaces, addSpace, removeSpace, toggleFav
    };
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
    else root.ChartsCore = api;
})(typeof window !== 'undefined' ? window : globalThis);
