// Ринкові дані для серверного бота: хвилинні свічки й тікер 24г з тієї самої біржі, де бот торгує
// (Bybit Demo або Binance Futures Testnet), щоб стоп і тейк рахувались від цін, за якими виконуються ордери.
// Лише публічні запити, без ключів. Парсери чисті; мережа передається як fetchJson. Тести: tests/bot-market.test.mjs.

export const HOSTS = { bybit: 'https://api-demo.bybit.com', binance: 'https://testnet.binancefuture.com' };
export const CANDLES = 130;        // як у потоці скрінера: NATR 5m/14, сплеск обсягу, зміна за 1 год

// Bybit v5 kline: list новіші першими, [start, open, high, low, close, volume, turnover]
export function parseBybitKlines(result) {
    const list = result && Array.isArray(result.list) ? result.list : [];
    return list.map(k => ({ time: +k[0], open: +k[1], high: +k[2], low: +k[3], close: +k[4], vol: +k[5], quote: +k[6] }))
        .filter(c => Number.isFinite(c.time) && c.close > 0)
        .sort((a, b) => a.time - b.time);
}

// Binance fapi klines: [openTime, open, high, low, close, volume, closeTime, quoteVolume, …], старіші першими
export function parseBinanceKlines(arr) {
    return (Array.isArray(arr) ? arr : []).map(k => ({ time: +k[0], open: +k[1], high: +k[2], low: +k[3], close: +k[4], vol: +k[5], quote: +k[7] }))
        .filter(c => Number.isFinite(c.time) && c.close > 0);
}

export function parseBybitTicker(result) {
    const t = result && Array.isArray(result.list) ? result.list[0] : null;
    return t ? { lastPrice: t.lastPrice, priceChangePercent: t.price24hPcnt !== undefined ? String(+t.price24hPcnt * 100) : null, quoteVolume: t.turnover24h } : null;
}

const bybitResult = j => { if (!j || j.retCode !== 0) throw new Error((j && j.retMsg) || 'bybit market error'); return j.result; };

// Рядки метрик для пар бота: { SYMBOL: Metrics.buildRow(...) }. Пара, для якої дані не прийшли, пропускається (бот по ній не торгує).
export async function marketRows(exchange, symbols, fetchJson, Metrics) {
    const host = HOSTS[exchange];
    if (!host) throw new Error('unknown exchange');
    const out = {}, errors = [];
    for (const sym of symbols) {
        try {
            let candles, ticker;
            if (exchange === 'bybit') {
                candles = parseBybitKlines(bybitResult(await fetchJson(`${host}/v5/market/kline?category=linear&symbol=${sym}&interval=1&limit=${CANDLES}`)));
                ticker = parseBybitTicker(bybitResult(await fetchJson(`${host}/v5/market/tickers?category=linear&symbol=${sym}`)));
            } else {
                candles = parseBinanceKlines(await fetchJson(`${host}/fapi/v1/klines?symbol=${sym}&interval=1m&limit=${CANDLES}`));
                ticker = await fetchJson(`${host}/fapi/v1/ticker/24hr?symbol=${sym}`);
            }
            if (candles.length < 20) { errors.push(`${sym}: замало свічок`); continue; }
            out[sym] = Metrics.buildRow(sym, candles, ticker, null);
        } catch (e) {
            errors.push(`${sym}: ${e && e.message ? String(e.message).slice(0, 80) : 'помилка'}`);
        }
    }
    return { rows: out, errors };
}

// «Злам структури»: вікно хвилинних свічок Bybit (дві сторінки по 1000 — більше біржа за раз не віддає) у сирому вигляді
// (bos-live.mjs toColumns сам відкидає свічку, що формується) і тікери всього ринку для вибору монет.
export const KLINE_PAGE = 1000;
export async function bybitWindow(sym, fetchJson, pages = 2) {
    const host = HOSTS.bybit, all = [];
    let end = null;
    for (let k = 0; k < pages; k++) {
        const list = bybitResult(await fetchJson(`${host}/v5/market/kline?category=linear&symbol=${sym}&interval=1&limit=${KLINE_PAGE}${end ? `&end=${end}` : ''}`)).list || [];
        all.push(...list);
        if (list.length < KLINE_PAGE) break;
        end = Math.min(...list.map(x => +x[0])) - 1;
    }
    return all;
}
export async function bybitTickers(fetchJson) {
    return bybitResult(await fetchJson(`${HOSTS.bybit}/v5/market/tickers?category=linear`)).list || [];
}
