// Ринкові дані для серверних алертів: публічні запити без ключів до основних бірж (не demo — алерти дивляться на справжній ринок).
// Спершу Bybit, якщо він недоступний з регіону сервера — Binance Futures. Парсери чисті; мережа передається як fetchJson.
// Тести: tests/alerts-server.test.mjs.

export const HOSTS = { bybit: 'https://api.bybit.com', binance: 'https://fapi.binance.com' };
export const CANDLES = 130;
const USDT = /^[A-Z0-9]{1,20}USDT$/;
const n = v => (v === null || v === undefined || v === '' || !Number.isFinite(+v) ? null : +v);
const bybitResult = j => { if (!j || j.retCode !== 0) throw new Error((j && j.retMsg) || 'bybit market error'); return j.result; };

// Тікери → [{ symbol, price, chg24, vol24, funding }] найбільші за обігом першими
export function parseBybitTickers(result) {
    const list = result && Array.isArray(result.list) ? result.list : [];
    return list.filter(t => USDT.test(t.symbol) && n(t.lastPrice) > 0)
        .map(t => ({ symbol: t.symbol, price: +t.lastPrice, chg24: n(t.price24hPcnt) === null ? null : +t.price24hPcnt * 100, vol24: n(t.turnover24h), funding: n(t.fundingRate) }))
        .sort((a, b) => (b.vol24 || 0) - (a.vol24 || 0));
}
export function parseBinanceTickers(t24, premium) {
    const fund = new Map((Array.isArray(premium) ? premium : []).map(p => [p.symbol, n(p.lastFundingRate)]));
    return (Array.isArray(t24) ? t24 : []).filter(t => USDT.test(t.symbol) && n(t.lastPrice) > 0 && fund.has(t.symbol))
        .map(t => ({ symbol: t.symbol, price: +t.lastPrice, chg24: n(t.priceChangePercent), vol24: n(t.quoteVolume), funding: fund.get(t.symbol) }))
        .sort((a, b) => (b.vol24 || 0) - (a.vol24 || 0));
}
export function parseBybitKlines(result) {
    const list = result && Array.isArray(result.list) ? result.list : [];
    return list.map(k => ({ time: +k[0], open: +k[1], high: +k[2], low: +k[3], close: +k[4], vol: +k[5], quote: +k[6] }))
        .filter(c => Number.isFinite(c.time) && c.close > 0).sort((a, b) => a.time - b.time);
}
export function parseBinanceKlines(arr) {
    return (Array.isArray(arr) ? arr : []).map(k => ({ time: +k[0], open: +k[1], high: +k[2], low: +k[3], close: +k[4], vol: +k[5], quote: +k[7] }))
        .filter(c => Number.isFinite(c.time) && c.close > 0);
}
// Книга Bybit { b: [[ціна, к-сть]], a: […] } → формат Binance { bids, asks } для Density.parseBook
export const bybitBook = r => (r ? { bids: r.b, asks: r.a, T: r.ts } : null);
// Історія відкритого інтересу → [{ time, value }] від старих до нових
export function parseBybitOi(result) {
    const list = result && Array.isArray(result.list) ? result.list : [];
    return list.map(x => ({ time: +x.timestamp, value: +x.openInterest })).filter(x => x.time > 0 && x.value > 0).sort((a, b) => a.time - b.time);
}
export function parseBinanceOi(arr) {
    return (Array.isArray(arr) ? arr : []).map(x => ({ time: +x.timestamp, value: +x.sumOpenInterest })).filter(x => x.time > 0 && x.value > 0).sort((a, b) => a.time - b.time);
}

async function tickers(exchange, fetchJson) {
    const h = HOSTS[exchange];
    if (exchange === 'bybit') return parseBybitTickers(bybitResult(await fetchJson(`${h}/v5/market/tickers?category=linear`)));
    const [t24, prem] = await Promise.all([fetchJson(`${h}/fapi/v1/ticker/24hr`), fetchJson(`${h}/fapi/v1/premiumIndex`)]);
    return parseBinanceTickers(t24, prem);
}
const klinesUrl = (ex, sym) => (ex === 'bybit'
    ? `${HOSTS.bybit}/v5/market/kline?category=linear&symbol=${sym}&interval=1&limit=${CANDLES}`
    : `${HOSTS.binance}/fapi/v1/klines?symbol=${sym}&interval=1m&limit=${CANDLES}`);
const bookUrl = (ex, sym) => (ex === 'bybit'
    ? `${HOSTS.bybit}/v5/market/orderbook?category=linear&symbol=${sym}&limit=200`
    : `${HOSTS.binance}/fapi/v1/depth?symbol=${sym}&limit=500`);
const oiUrl = (ex, sym) => (ex === 'bybit'
    ? `${HOSTS.bybit}/v5/market/open-interest?category=linear&symbol=${sym}&intervalTime=5min&limit=48`
    : `${HOSTS.binance}/futures/data/openInterestHist?symbol=${sym}&period=5m&limit=48`);

// Виконує задачі з обмеженою кількістю одночасних запитів; помилка однієї не зупиняє інших
async function pool(items, limit, fn) {
    const out = new Map(), errors = [];
    let i = 0;
    const worker = async () => {
        while (i < items.length) {
            const item = items[i++];
            try { out.set(item, await fn(item)); } catch (e) { errors.push(`${item}: ${String((e && e.message) || 'помилка').slice(0, 80)}`); }
        }
    };
    await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
    return { out, errors };
}

// Тікери всієї біржі: спершу бажана, потім запасна. Повертає { exchange, tickers } або кидає, якщо не відповіла жодна.
export async function loadUniverse(fetchJson, prefer = 'bybit') {
    const order = prefer === 'binance' ? ['binance', 'bybit'] : ['bybit', 'binance'];
    const errs = [];
    for (const ex of order) {
        try {
            const t = await tickers(ex, fetchJson);
            if (t.length >= 20) return { exchange: ex, tickers: t };
            errs.push(`${ex}: замало монет`);
        } catch (e) { errs.push(`${ex}: ${String((e && e.message) || 'помилка').slice(0, 80)}`); }
    }
    throw new Error(`ринок недоступний (${errs.join('; ')})`);
}

// Дані під правила: need = { klines: Set, books: Set, oi: Set }. Повертає контекст для core.evaluate.
export async function loadMarket({ exchange, tickers: tk, need, fetchJson, Metrics, Density, RowExtras, concurrency = 8 }) {
    const byS = new Map(tk.map(t => [t.symbol, t]));
    const rows = {}, prices = {}, books = {}, oi = {}, errors = [];
    for (const t of tk) { prices[t.symbol] = t.price; rows[t.symbol] = { symbol: t.symbol, price: t.price, chg24: t.chg24, vol24: t.vol24, funding: t.funding }; }
    const ok = s => byS.has(s);
    const kl = await pool([...need.klines].filter(ok), concurrency, async s => {
        const j = await fetchJson(klinesUrl(exchange, s));
        return exchange === 'bybit' ? parseBybitKlines(bybitResult(j)) : parseBinanceKlines(j);
    });
    errors.push(...kl.errors);
    const btc = kl.out.get('BTCUSDT');
    const btc5 = btc && btc.length ? Metrics.aggregate(btc, 5) : null;
    for (const [s, cs] of kl.out) {
        if (cs.length < 20) { errors.push(`${s}: замало свічок`); continue; }
        const t = byS.get(s);
        const row = Metrics.buildRow(s, cs, { lastPrice: t.price, priceChangePercent: t.chg24, quoteVolume: t.vol24 }, t.funding);
        row.corrBtc = s === 'BTCUSDT' ? 100 : btc5 ? RowExtras.correlation(Metrics.aggregate(cs, 5), btc5) : null;
        rows[s] = row;
    }
    const bk = await pool([...need.books].filter(ok), Math.min(concurrency, 4), async s => {
        const j = await fetchJson(bookUrl(exchange, s));
        const book = Density.parseBook(exchange === 'bybit' ? bybitBook(bybitResult(j)) : j);
        return book ? Density.detect(book, { minUsd: 10000, maxDistPct: 10, perSide: 5 }) : [];
    });
    errors.push(...bk.errors);
    for (const [s, w] of bk.out) books[s] = w;
    const oh = await pool([...need.oi].filter(ok), concurrency, async s => {
        const j = await fetchJson(oiUrl(exchange, s));
        return exchange === 'bybit' ? parseBybitOi(bybitResult(j)) : parseBinanceOi(j);
    });
    errors.push(...oh.errors);
    for (const [s, pts] of oh.out) oi[s] = pts;
    return { rows, prices, books, oi, errors };
}
