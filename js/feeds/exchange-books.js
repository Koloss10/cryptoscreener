// Публічні книги ордерів семи бірж прямо з браузера, в одному вигляді: { bids, asks } — [[ціна, монет]…], кращі першими.
// Для «Арбітражу» (compare.js) і «Плотностей» усіх бірж (dens.js). MEXC немає: її API не дозволяє читання з браузера.
// Ціна й кількість зведені до монети Binance: 1000PEPE на Binance = PEPE × 1000 на OKX, Bitget і Gate = kPEPE на Hyperliquid.
// Тести: tests/exchange-books.test.js.
(function (root) {
    'use strict';

    const NAMES = { binance: 'Binance', bybit: 'Bybit', okx: 'OKX', bitget: 'Bitget', gate: 'Gate', hyper: 'Hyperliquid', aster: 'Aster' };
    const EXCHANGES = Object.keys(NAMES);
    const TIMEOUT_MS = 8000;
    const SYM_RE = /^(1000000|10000|1000)?([A-Z0-9]{1,17})USDT$/;
    const OKX = 'https://www.okx.com/api/v5', GATE = 'https://api.gateio.ws/api/v4/futures/usdt';

    // Назва монети на біржі й у скільки разів контракт Binance більший за тамтешній
    function market(ex, symbol) {
        const m = SYM_RE.exec(symbol);
        if (!m || !NAMES[ex]) return null;
        const k = m[1] ? +m[1] : 1, coin = m[2];
        if (ex === 'binance' || ex === 'bybit' || ex === 'aster') return { id: symbol, k: 1 };
        if (ex === 'okx') return { id: `${coin}-USDT-SWAP`, k };
        if (ex === 'bitget') return { id: `${coin}USDT`, k };
        if (ex === 'gate') return { id: `${coin}_USDT`, k };
        return k === 1 ? { id: coin, k } : k === 1000 ? { id: 'k' + coin, k: 1 } : null;
    }

    // size — скільки монет в одиниці розміру (контракт OKX чи Gate); k — множник назви
    function normalize(bids, asks, size, k) {
        const side = (raw, dir) => (Array.isArray(raw) ? raw : [])
            .map(l => (Array.isArray(l) ? [+l[0], +l[1]] : [+(l.px ?? l.p), +(l.sz ?? l.s)]))
            .filter(([p, q]) => p > 0 && q > 0 && Number.isFinite(p) && Number.isFinite(q))
            .map(([p, q]) => [p * k, q * size / k])
            .sort((a, b) => dir * (a[0] - b[0]));
        const book = { bids: side(bids, -1), asks: side(asks, 1) };
        return book.bids.length && book.asks.length ? book : null;
    }

    function createBooks({ fetchImpl }) {
        const sizes = {};                // біржа → Promise розмірів контрактів (читаємо раз; збій — пробуємо знову)
        async function get(url, body) {
            const ctl = typeof AbortController !== 'undefined' ? new AbortController() : null;
            const t = ctl ? setTimeout(() => ctl.abort(), TIMEOUT_MS) : null;
            try {
                const init = { ...(ctl ? { signal: ctl.signal } : {}), ...(body ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {}) };
                const r = await fetchImpl(url, init);
                if (!r.ok) { const e = new Error('HTTP ' + r.status); e.status = r.status; throw e; }
                return await r.json();
            } catch (e) {
                if (e.name === 'AbortError') throw new Error('біржа не відповіла вчасно');
                if (e.name === 'TypeError') throw new Error('немає зв’язку');           // браузер: «Failed to fetch»
                throw e;
            } finally { if (t) clearTimeout(t); }
        }
        const LOAD_SIZES = {
            okx: async () => new Map((await get(`${OKX}/public/instruments?instType=SWAP`)).data.map(x => [x.instId, +x.ctVal])),
            gate: async () => new Map((await get(`${GATE}/tickers`)).map(x => [x.contract, +x.quanto_multiplier]))
        };
        async function sizeOf(ex, id) {
            if (!sizes[ex]) sizes[ex] = LOAD_SIZES[ex]().catch(e => { delete sizes[ex]; throw e; });
            const v = (await sizes[ex]).get(id);
            return v > 0 ? v : null;
        }

        // Книга монети; null — монети на біржі немає. wide — ширша книга Hyperliquid (рівні згруповано), інакше 20 точних рівнів
        async function load(ex, symbol, { wide = false } = {}) {
            const m = market(ex, symbol);
            if (!m) return null;
            try {
                if (ex === 'binance') { const j = await get(`https://fapi.binance.com/fapi/v1/depth?symbol=${m.id}&limit=1000`); return normalize(j.bids, j.asks, 1, 1); }
                if (ex === 'aster') { const j = await get(`https://fapi.asterdex.com/fapi/v1/depth?symbol=${m.id}&limit=1000`); return normalize(j.bids, j.asks, 1, 1); }
                if (ex === 'bybit') { const j = await get(`https://api.bybit.com/v5/market/orderbook?category=linear&symbol=${m.id}&limit=500`); return j.retCode === 0 ? normalize(j.result.b, j.result.a, 1, 1) : null; }
                if (ex === 'bitget') {
                    const j = await get(`https://api.bitget.com/api/v2/mix/market/merge-depth?symbol=${m.id}&productType=USDT-FUTURES&precision=scale0&limit=max`);
                    return j.code === '00000' ? normalize(j.data.bids, j.data.asks, 1, m.k) : null;
                }
                if (ex === 'hyper') {
                    const j = await get('https://api.hyperliquid.xyz/info', { type: 'l2Book', coin: m.id, ...(wide ? { nSigFigs: 4 } : {}) });
                    return j && Array.isArray(j.levels) ? normalize(j.levels[0], j.levels[1], 1, m.k) : null;
                }
                const size = await sizeOf(ex, m.id);
                if (!size) return null;
                if (ex === 'okx') { const j = await get(`${OKX}/market/books?instId=${m.id}&sz=400`); return j.code === '0' && j.data[0] ? normalize(j.data[0].bids, j.data[0].asks, size, m.k) : null; }
                const j = await get(`${GATE}/order_book?contract=${m.id}&limit=300`);
                return normalize(j.bids, j.asks, size, m.k);
            } catch (e) {
                if (e.status === 400 || e.status === 404) return null;        // так біржі відповідають на невідому монету
                throw e;
            }
        }
        return { load };
    }

    const api = { NAMES, EXCHANGES, market, normalize, createBooks };
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
    else root.ExchangeBooks = api;
})(typeof window !== 'undefined' ? window : globalThis);
