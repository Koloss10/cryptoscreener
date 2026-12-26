// Опитувач книг ордерів Binance Futures (або Bybit, коли скрінер працює на запасному джерелі) для карти плотностей. Мережа, годинник і джерело символів
// підміняються параметрами (див. tests/density-feed.test.js). Один запит на тік, по колу.
(function (root) {
    'use strict';

    const REST_BASE = 'https://fapi.binance.com/fapi/v1';
    const BYBIT_BASE = 'https://api.bybit.com/v5/market';
    const LEVEL_FRESH_MS = 180000;      // повне коло опитування ≈ 75 с; старіша плотність могла вже зникнути
    const DEFAULTS = {
        intervalMs: 2500,        // 1 запит / 2.5 с; глибина 1000 важить 20 → ≈ 480 з 2400 ваги на хвилину
        depthLimit: 1000,        // допустимі значення Binance Futures: 5, 10, 20, 50, 100, 500, 1000
        bybitLimit: 500,         // Bybit linear: найбільше 500 рівнів на бік
        priorityEvery: 3,        // кожен 3-й запит — символ поточного графіка
        limitPauseMs: 60000,     // пауза після HTTP 429
        banPauseMs: 300000,      // пауза після HTTP 418 (IP тимчасово заблоковано)
        errorAfter: 3,           // стільки невдач поспіль → статус «помилка»
        absentMs: 600000,        // монети немає на біржі → не питаємо її стільки
        fetchTimeoutMs: 8000
    };

    function createDensityFeed(options) {
        const o = { ...DEFAULTS, ...options };
        const Density = o.Density;
        let walls = new Map();        // key → стіна з firstSeen
        const coverage = new Map();   // symbol → { bidPct, askPct }
        const updatedAt = new Map();
        const absentUntil = new Map(); // лише для loadBook: монети, яких на біржі немає
        let lastSource = null;
        let cursor = 0, ticks = 0, failures = 0, pausedUntil = 0, timer = null, inFlight = false, lastStatus = '';

        const setStatus = (s, detail) => {
            const key = s + '|' + (detail || '');
            if (key === lastStatus) return;
            lastStatus = key;
            if (o.onStatus) o.onStatus(s, detail);
        };

        const source = () => (o.getSource && o.getSource() === 'bybit' ? 'bybit' : 'binance');
        function fetchBook(symbol, src) {
            const ctl = typeof AbortController !== 'undefined' ? new AbortController() : null;
            const t = ctl ? setTimeout(() => ctl.abort(), o.fetchTimeoutMs) : null;
            const url = src === 'bybit'
                ? `${BYBIT_BASE}/orderbook?category=linear&symbol=${symbol}&limit=${o.bybitLimit}`
                : `${REST_BASE}/depth?symbol=${symbol}&limit=${o.depthLimit}`;
            return o.fetchImpl(url, ctl ? { signal: ctl.signal } : undefined)
                .finally(() => { if (t) clearTimeout(t); });
        }
        // Відповідь Bybit v5 → формат Binance ({ bids, asks }), який розуміє Density.parseBook
        const toBinance = (src, j) => (src === 'bybit'
            ? (j && j.retCode === 0 && j.result ? { bids: j.result.b, asks: j.result.a, T: j.result.ts } : null)
            : j);

        function nextSymbol(list) {
            ticks++;
            const priority = o.getPriority && o.getPriority();
            if (priority && ticks % o.priorityEvery === 0 && list.some(s => s.symbol === priority)) return priority;
            const sym = list[cursor % list.length].symbol;
            cursor++;
            return sym;
        }

        function prune(list) {
            const alive = new Set(list.map(s => s.symbol));
            for (const [k, w] of walls) if (!alive.has(w.symbol)) walls.delete(k);
        }

        function fail(reason) {
            failures++;
            if (failures >= o.errorAfter) setStatus('error', reason);
        }

        // Книга з довільної біржі (o.loadBook — exchange-books.js): null — монети там немає, помилка мережі — виняток
        async function pollCustom(symbol) {
            const book = await o.loadBook(symbol);
            if (!book) { absentUntil.set(symbol, o.now() + o.absentMs); failures = 0; setStatus('live'); return; }
            store(symbol, book);
        }
        function store(symbol, book) {
            failures = 0;
            walls = Density.track(walls, symbol, Density.detect(book, o.opts), o.now());
            coverage.set(symbol, Density.coverage(book));
            updatedAt.set(symbol, o.now());
            setStatus('live');
            if (o.onUpdate) o.onUpdate();
        }

        async function pollOnce() {
            const list = ((o.getSymbols && o.getSymbols()) || []).filter(s => !(absentUntil.get(s.symbol) > o.now()));
            if (!o.isActive() || !list.length) { setStatus('idle'); return; }
            if (o.now() < pausedUntil) return;
            prune(list);
            const symbol = nextSymbol(list);
            const src = source();
            if (lastSource !== null && src !== lastSource) walls = new Map();      // інша біржа — старі плотності вже не її
            lastSource = src;
            try {
                if (o.loadBook) { await pollCustom(symbol); return; }
                const res = await fetchBook(symbol, src);
                if (res.status === 429 || res.status === 418) {
                    pausedUntil = o.now() + (res.status === 418 ? o.banPauseMs : o.limitPauseMs);
                    setStatus('limited', 'HTTP ' + res.status);
                    return;
                }
                if (!res.ok) { fail('HTTP ' + res.status); return; }
                const book = Density.parseBook(toBinance(src, await res.json()));
                if (!book) { fail('некоректна книга ордерів'); return; }
                store(symbol, book);
            } catch (e) {
                if (e.status === 429 || e.status === 418) { pausedUntil = o.now() + (e.status === 418 ? o.banPauseMs : o.limitPauseMs); setStatus('limited', 'HTTP ' + e.status); return; }
                fail(e.name === 'AbortError' ? 'таймаут запиту' : e.message);
            }
        }

        // Метадані монет (обсяг) беремо один раз на весь список плотностей, а не окремим запитом на кожну плотність
        const symbolMeta = () => new Map(((o.getSymbols && o.getSymbols()) || []).map(s => [s.symbol, s]));
        function enrich(w, metaBy) {
            const meta = metaBy.get(w.symbol) || {};
            const perMin = meta.vol1h > 0 ? meta.vol1h / 60 : (meta.vol24 > 0 ? meta.vol24 / 1440 : 0);
            return { ...w, ageMs: o.now() - w.firstSeen, eatMin: Density.eatMinutes(w.usd, perMin), coverage: coverage.get(w.symbol) || null, updatedAt: updatedAt.get(w.symbol) || null };
        }

        const getAll = () => { const m = symbolMeta(); return [...walls.values()].map(w => enrich(w, m)); };
        const forSymbol = sym => {
            const mine = [...walls.values()].filter(w => w.symbol === sym);
            if (!mine.length) return [];
            const m = symbolMeta();
            return mine.map(w => enrich(w, m));
        };

        // Ціни плотностей монети, побачених не давніше за LEVEL_FRESH_MS. Без метаданих обсягу: рядки скринера питають це
        // під час свого підрахунку, а метадані самі беруться з тих рядків.
        const priceLevels = sym => [...walls.values()].filter(w => w.symbol === sym && o.now() - w.seenAt <= LEVEL_FRESH_MS).map(w => ({ price: w.price }));

        function start() {
            if (timer) return;
            timer = setInterval(() => {
                if (inFlight) return;                       // не накладаємо запити, якщо попередній ще йде
                inFlight = true;
                pollOnce().finally(() => { inFlight = false; });
            }, o.intervalMs);
        }
        function stop() { clearInterval(timer); timer = null; }

        return { start, stop, pollOnce, getAll, forSymbol, priceLevels };
    }

    const api = { createDensityFeed, DEFAULTS };
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
    else root.DensityFeed = api;
})(typeof window !== 'undefined' ? window : globalThis);
