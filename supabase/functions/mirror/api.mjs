// Додаткові читання Bybit Demo, яких немає в exchanges.ts: номер рахунку й список виконань. host — лише адреса демо з exchanges.ts.
import { bybitPayload, sign } from './sign.js';

const PAGES = 10, TIMEOUT_MS = 10000;
export function reads({ host, key, secret, fetchFn, now = () => Date.now() }) {
    const get = async (path, params) => {
        const ts = now(), recv = 5000, query = new URLSearchParams(params).toString();
        const r = await fetchFn(`${host}${path}${query ? '?' + query : ''}`, { redirect: 'error', signal: AbortSignal.timeout(TIMEOUT_MS),
            headers: { 'X-BAPI-API-KEY': key, 'X-BAPI-TIMESTAMP': String(ts), 'X-BAPI-RECV-WINDOW': String(recv), 'X-BAPI-SIGN': await sign(bybitPayload(ts, key, recv, query), secret) } });
        const j = await r.json();
        if (!r.ok || !j || j.retCode !== 0) throw new Error((j && j.retMsg) || `HTTP ${r.status}`);
        return j.result || {};
    };
    return {
        accountId: async () => { const r = await get('/v5/user/query-api', {}); return r.userID ? String(r.userID) : ''; },
        async executions(start, end) {
            const out = [];
            let cursor = '';
            for (let i = 0; i < PAGES; i++) {
                const r = await get('/v5/execution/list', { category: 'linear', startTime: String(Math.floor(start)), endTime: String(Math.floor(end)), limit: '100', ...(cursor ? { cursor } : {}) }), l = r.list || [];
                out.push(...l.map(e => ({ id: String(e.orderId), symbol: e.symbol, side: e.side === 'Buy' ? 'buy' : 'sell', price: +e.execPrice, qty: +e.execQty, closed: +(e.closedSize || 0), type: e.execType, t: +e.execTime })));
                cursor = decodeURIComponent(r.nextPageCursor || '');
                if (!cursor || !l.length) return out;
            }
            throw new Error('забагато сторінок виконань');
        }
    };
}
