// Пряме читання публічних тікерів OKX, Bitget і Gate з браузера (їхні API дозволяють CORS; MEXC — ні, він лишається на знімках збирача).
// Парсери дублюють логіку collector/*.mjs для тікерів: розбіжність ловить tests/exchange-live.test.js (порівняння на однакових даних).
// Рядки мають формат таблиці скринера: { symbol, price, chg24, vol24, oi, funding, wallUsd, wallDist }. Стін (стакан) тут немає.
(function (root) {
    'use strict';

    const num = v => { const n = Number(v); return Number.isFinite(n) ? n : null; };
    const round2 = v => Math.round(v * 100) / 100;
    const row = (symbol, price, chg24, vol24, oi, funding) => ({ symbol, price, chg24, vol24, oi: oi ?? null, funding: funding ?? null, wallUsd: null, wallDist: null });
    const byVolume = rows => rows.sort((a, b) => b.vol24 - a.vol24);

    // ---------- OKX: тікери + відкритий інтерес (фандингу в тікерах немає — він лишається порожнім) ----------
    const OKX_ID = /^([A-Z0-9]+)-USDT-SWAP$/;
    function parseOkx(tickers, openInterest) {
        const oi = {};
        for (const x of openInterest || []) if (OKX_ID.test(x.instId) && num(x.oiUsd) !== null) oi[x.instId] = Math.round(num(x.oiUsd));
        const rows = [];
        for (const t of tickers) {
            const m = OKX_ID.exec(t.instId);
            const last = num(t.last), open = num(t.open24h), coins = num(t.volCcy24h);
            if (!m || !(last > 0) || !(open > 0) || coins === null) continue;
            rows.push(row(m[1] + 'USDT', last, round2((last / open - 1) * 100), Math.round(coins * last), oi[t.instId], null));
        }
        return byVolume(rows);
    }

    // ---------- Bitget: усе в тікерах; зміна — часткою ----------
    function parseBitget(data) {
        const rows = [];
        for (const t of data) {
            const last = num(t.lastPr), chg = num(t.change24h), vol = num(t.usdtVolume ?? t.quoteVolume);
            if (!/^[A-Z0-9]+USDT$/.test(t.symbol) || (t.deliveryTime !== null && t.deliveryTime !== undefined && t.deliveryTime !== '') || !(last > 0) || chg === null || vol === null) continue;
            const hold = num(t.holdingAmount);
            rows.push(row(t.symbol, last, round2(chg * 100), Math.round(vol), hold === null ? null : Math.round(hold * last), num(t.fundingRate)));
        }
        return byVolume(rows);
    }

    // ---------- Gate: розмір у контрактах × quanto_multiplier ----------
    function parseGate(data) {
        const rows = [];
        for (const t of data) {
            const m = /^([A-Z0-9]+)_USDT$/.exec(t.contract || '');
            const last = num(t.last), chg = num(t.change_percentage), vol = num(t.volume_24h_quote), mult = num(t.quanto_multiplier);
            if (!m || !(last > 0) || chg === null || vol === null || !(mult > 0)) continue;
            const size = num(t.total_size), mark = num(t.mark_price) || last;
            rows.push(row(m[1] + 'USDT', last, chg, Math.round(vol), size === null ? null : Math.round(size * mult * mark), num(t.funding_rate)));
        }
        return byVolume(rows);
    }

    const BASES = { okx: 'https://www.okx.com', bitget: 'https://api.bitget.com', gate: 'https://api.gateio.ws' };
    const SUPPORTED = Object.keys(BASES);
    const TIMEOUT_MS = 8000;

    function createLive(ex, fetchImpl) {
        if (!SUPPORTED.includes(ex)) return null;
        const get = async path => {
            const ctl = typeof AbortController !== 'undefined' ? new AbortController() : null;
            const timer = ctl ? setTimeout(() => ctl.abort(), TIMEOUT_MS) : null;
            try {
                const r = await fetchImpl(BASES[ex] + path, ctl ? { signal: ctl.signal } : undefined);
                if (!r.ok) throw new Error('HTTP ' + r.status);
                return await r.json();
            } finally { if (timer) clearTimeout(timer); }
        };
        const checked = (j, ok) => { if (!ok(j)) throw new Error('відповідь біржі з помилкою'); return j.data !== undefined ? j.data : j; };
        if (ex === 'okx') return async () => {
            const [t, oi] = await Promise.all([get('/api/v5/market/tickers?instType=SWAP'), get('/api/v5/public/open-interest?instType=SWAP')]);
            return parseOkx(checked(t, j => j.code === '0'), checked(oi, j => j.code === '0'));
        };
        if (ex === 'bitget') return async () => parseBitget(checked(await get('/api/v2/mix/market/tickers?productType=USDT-FUTURES'), j => j.code === '00000'));
        return async () => {
            const j = await get('/api/v4/futures/usdt/tickers');
            if (!Array.isArray(j)) throw new Error('відповідь біржі з помилкою');
            return parseGate(j);
        };
    }

    const api = { SUPPORTED, parseOkx, parseBitget, parseGate, createLive };
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
    else root.ExchangeLive = api;
})(typeof window !== 'undefined' ? window : globalThis);
