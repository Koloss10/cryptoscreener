// Запасне джерело даних для «Графіків» і «Скринера», коли Binance Futures не відповідає (блок за регіоном, збій):
// публічний REST Bybit (USDT-перпетуали, category=linear) без ключів. Той самий інтерфейс, що й у feed.js:
// { start, stop, getRows, getCandles, tick }, рядки — Metrics.buildRow, тож сітка й таблиця працюють без змін.
// WebSocket не потрібен: раз на refreshMs дочитуємо останні хвилинні свічки й тікери. Тести: tests/bybit-feed.test.js.
(function (root) {
    'use strict';

    const BASE = 'https://api.bybit.com/v5/market';
    const DEFAULTS = {
        topN: 40,
        historyCap: 480,          // як у feed.js: 8 год хвилинних свічок для 15m-графіків
        refreshMs: 15000,
        tailLimit: 3,             // скільки останніх свічок дочитувати при оновленні
        concurrency: 5,
        fetchTimeoutMs: 8000
    };

    // Тікери Bybit → { symbol, ticker (формат feed.js), funding }, лише USDT-перпетуали, найбільші за обігом
    function pickTickers(list, topN) {
        return (Array.isArray(list) ? list : [])
            .filter(t => t && /^[A-Z0-9]{2,20}USDT$/.test(t.symbol))
            .map(t => ({
                symbol: t.symbol,
                turnover: +t.turnover24h || 0,
                ticker: { lastPrice: t.lastPrice, priceChangePercent: t.price24hPcnt === undefined || t.price24hPcnt === '' ? null : String(+t.price24hPcnt * 100), quoteVolume: t.turnover24h, highPrice: t.highPrice24h, lowPrice: t.lowPrice24h },
                funding: t.fundingRate === undefined || t.fundingRate === '' ? null : +t.fundingRate
            }))
            .sort((a, b) => b.turnover - a.turnover)
            .slice(0, topN);
    }

    // Свічки Bybit v5: list новіші першими, [start, open, high, low, close, volume, turnover] → старіші першими
    function parseKlines(list) {
        return (Array.isArray(list) ? list : [])
            .map(k => ({ time: +k[0], open: +k[1], high: +k[2], low: +k[3], close: +k[4], vol: +k[5], quote: +k[6] }))
            .filter(c => Number.isFinite(c.time) && c.close > 0)
            .sort((a, b) => a.time - b.time);
    }

    function createBybitFeed(options) {
        const o = { ...DEFAULTS, ...options };
        const Metrics = o.Metrics;
        const candles = new Map(), tickers = new Map(), funding = new Map();
        let symbols = [], running = false, timer = null, generation = 0, busy = false;
        let version = 0;             // росте з кожним циклом опитування, що змінив дані
        const setStatus = (s, d) => o.onStatus && o.onStatus(s, d);

        async function get(path) {
            const ctl = typeof AbortController !== 'undefined' ? new AbortController() : null;
            const t = ctl ? setTimeout(() => ctl.abort(), o.fetchTimeoutMs) : null;
            try {
                const r = await o.fetchImpl(BASE + path, ctl ? { signal: ctl.signal } : undefined);
                if (!r.ok) throw new Error('HTTP ' + r.status);
                const j = await r.json();
                if (!j || j.retCode !== 0) throw new Error((j && j.retMsg) || 'помилка Bybit');
                return j.result || {};
            } finally { if (t) clearTimeout(t); }
        }

        async function cycle(gen) {
            const res = await get('/tickers?category=linear');
            if (gen !== generation) return;
            const picked = pickTickers(res.list, o.topN);
            if (!picked.length) throw new Error('порожній список тікерів');
            symbols = picked.map(p => p.symbol);
            version++;
            for (const p of picked) { tickers.set(p.symbol, p.ticker); if (p.funding !== null) funding.set(p.symbol, p.funding); }
            const queue = symbols.slice();
            const worker = async () => {
                while (queue.length && gen === generation) {
                    const sym = queue.shift();
                    const have = candles.get(sym);
                    const limit = have && have.length ? o.tailLimit : o.historyCap;
                    try {
                        const k = parseKlines((await get(`/kline?category=linear&symbol=${sym}&interval=1&limit=${limit}`)).list);
                        if (gen !== generation) return;
                        let next = have && have.length ? have : [];
                        if (next.length) for (const c of k) next = Metrics.applyKline(next, c, o.historyCap);
                        else next = k.slice(-o.historyCap);
                        candles.set(sym, next);
                        version++;
                    } catch (e) { if (!candles.has(sym)) { candles.set(sym, []); version++; } }
                }
            };
            await Promise.all(Array.from({ length: o.concurrency }, worker));
            if (gen !== generation) return;
            if (symbols.every(s => !(candles.get(s) || []).length)) throw new Error('свічки не завантажено');
            setStatus('live');
            if (o.onRows) o.onRows(getRows());
        }

        async function tick() {
            if (busy) return;
            busy = true;
            const gen = generation;
            try { await cycle(gen); }
            catch (e) { if (gen === generation) setStatus('error', e && e.message ? e.message : 'помилка'); }
            finally { busy = false; }
        }

        // Як у feed.js: метрики рахуємо раз на оновлення даних (цикл опитування), а не на кожен виклик getRows
        let rowsCache = null;
        function getRows() {
            if (rowsCache && rowsCache.version === version) return rowsCache.rows.slice();
            const base = symbols.filter(s => candles.has(s))
                .map(s => Metrics.buildRow(s, candles.get(s), tickers.get(s), funding.has(s) ? funding.get(s) : null));
            const Extras = o.RowExtras || root.RowExtras;     // додаткові метрики (row-extras.js): кореляція з BTC тощо
            const rows = Extras ? Extras.extendRows(base, s => candles.get(s), s => tickers.get(s), Metrics.aggregate, Extras.pageExtra(root)) : base;
            rowsCache = { version, rows };
            return rows.slice();
        }

        function start() {
            if (running) return;
            running = true;
            setStatus('connecting');
            tick();
            timer = setInterval(tick, o.refreshMs);
        }
        function stop() { running = false; generation++; clearInterval(timer); }
        const getCandles = s => candles.get(s) || [];

        return { start, stop, getRows, getCandles, tick, source: 'bybit' };
    }

    const api = { createBybitFeed, pickTickers, parseKlines, DEFAULTS, BASE };
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
    else root.BybitFeed = api;
})(typeof window !== 'undefined' ? window : globalThis);
