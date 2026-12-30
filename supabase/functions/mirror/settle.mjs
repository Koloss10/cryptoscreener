// Результат закритої угоди з біржі (Bybit closed-pnl, уже з комісіями). Без Deno й бази: fetch і deps передаються.
// Біржа записує результат із затримкою: одразу після закриття ринком запису ще немає. Тому bos-runner.mjs питає кілька разів,
// а чого не дочекався — дочитує settle() наступними запусками. Порожній результат ліміти збитку рахували б як 0.
// Тести: tests/bot-settle.test.mjs.
import { bybitPayload, sign } from './sign.js';

const MIN = 60e3, DAY = 864e5;
export const KEEP_MS = 7 * DAY - 10 * MIN;  // Bybit віддає щонайбільше 7 днів за запит
export const TAIL_MS = 3 * MIN;             // closed_at — початок запуску; сам ордер виконується трохи пізніше
export const FRESH_MS = 10 * MIN;           // свіжі угоди питаємо щохвилини, давніші — раз на SLOW_MIN хв
export const SLOW_MIN = 15;
export const PARTIAL_MS = 60 * MIN;         // за годину записів уже не додасться — беремо ті, що є
export const SYMS_MAX = 5;                  // монет за один запуск
const PAGE = 100, PAGES = 10, TIMEOUT_MS = 10000;
const ms = v => (v ? Date.parse(v) : NaN);
export const openedMs = t => ms(t.opened_at || t.created_at);

// Кількість, яку мають покрити записи: вхід, а в усереднення — остання відома позиція
export const needQty = t => Math.max(+t.qty || 0, +(t.plan && t.plan.tpQty) || 0);

// Записи біржі в проміжку [from, to) → { pnl, exit, fee, full } або null; fee — комісії, USDT (null — біржа їх не віддала); exit — середня ціна за кількістю
export function resultOf(list, { from, to = Infinity, qty = 0 }) {
    const mine = (list || []).filter(x => x.t >= from && x.t < to && Number.isFinite(x.pnl));
    if (!mine.length) return null;
    const q = mine.reduce((a, x) => a + (x.q || 0), 0);
    const exit = q > 0 ? mine.reduce((a, x) => a + (x.q || 0) * x.px, 0) / q : mine[0].px;
    const fee = mine.every(x => Number.isFinite(x.fee)) ? +mine.reduce((a, x) => a + x.fee, 0).toFixed(8) : null;
    return { pnl: +mine.reduce((a, x) => a + x.pnl, 0).toFixed(8), exit: exit > 0 ? +exit.toPrecision(10) : null, fee, full: q >= qty * 0.999 };
}

// Комісія запису: вхід + вихід. Немає хоч одного поля — null, а не нуль
const feeOf = x => ([x.openFee, x.closeFee].every(v => v !== undefined && v !== null && v !== '' && Number.isFinite(+v)) ? +x.openFee + +x.closeFee : null);

// Закриття монети за проміжок, усі сторінки. host — адреса біржі з exchanges.ts (лише Bybit Demo)
export function closedRange({ host, key, secret, fetchFn, now = () => Date.now() }) {
    return async (symbol, start, end) => {
        const out = [];
        let cursor = '';
        for (let i = 0; i < PAGES; i++) {
            const ts = now(), recv = 5000;
            const query = new URLSearchParams({ category: 'linear', symbol, startTime: String(Math.floor(start)), endTime: String(Math.floor(end)), limit: String(PAGE), ...(cursor ? { cursor } : {}) }).toString();
            const r = await fetchFn(`${host}/v5/position/closed-pnl?${query}`, { redirect: 'error', signal: AbortSignal.timeout(TIMEOUT_MS),
                headers: { 'X-BAPI-API-KEY': key, 'X-BAPI-TIMESTAMP': String(ts), 'X-BAPI-RECV-WINDOW': String(recv), 'X-BAPI-SIGN': await sign(bybitPayload(ts, key, recv, query), secret) } });
            const j = await r.json();
            if (!r.ok || !j || j.retCode !== 0) throw new Error((j && j.retMsg) || `HTTP ${r.status}`);
            const l = (j.result && j.result.list) || [];
            out.push(...l.map(x => ({ t: +x.updatedTime, pnl: +x.closedPnl, q: +(x.closedSize || x.qty), px: +x.avgExitPrice, fee: feeOf(x) })));
            cursor = decodeURIComponent((j.result && j.result.nextPageCursor) || '');   // біржа віддає його вже закодованим
            if (!cursor || !l.length) return out;
        }
        throw new Error('забагато сторінок результатів');
    };
}

// Дочитати результати закритих угод стратегій. Повертає { n, sum } — скільки записано й на яку суму.
// deps.unsettled(uid, since) — закриті без pnl; deps.openedAfter(uid, symbols, since) — входи на тих самих монетах (межі проміжків).
export async function settle(uid, ex, deps, nowMs) {
    const done = { n: 0, sum: 0 };
    if (!ex.closedRange || !deps.unsettled || !deps.openedAfter) return done;
    const slow = Math.floor(nowMs / MIN) % SLOW_MIN === 0;
    const wait = (await deps.unsettled(uid, new Date(nowMs - KEEP_MS).toISOString()))
        .filter(t => Number.isFinite(openedMs(t)) && (slow || nowMs - ms(t.closed_at) < FRESH_MS));
    if (!wait.length) return done;
    const syms = [...new Set(wait.map(t => t.symbol))].slice(0, SYMS_MAX);
    const since = Math.min(...wait.map(openedMs));
    const entries = await deps.openedAfter(uid, syms, new Date(since).toISOString());
    let failed = null;
    for (const sym of syms) {
        const mine = wait.filter(t => t.symbol === sym);
        const start = Math.max(Math.min(...mine.map(openedMs)), nowMs - KEEP_MS);
        const end = Math.min(Math.max(...mine.map(t => ms(t.closed_at))) + TAIL_MS, nowMs + MIN);
        let list;
        try { list = await ex.closedRange(sym, start, end); } catch (e) { failed = e; continue; }   // інші монети — далі
        const starts = entries.filter(x => x.symbol === sym).map(openedMs).sort((a, b) => a - b);
        for (const t of mine) {
            const from = openedMs(t), next = starts.find(x => x > from);
            const r = resultOf(list, { from, to: Math.min(ms(t.closed_at) + TAIL_MS, next || Infinity), qty: needQty(t) });
            if (!r || (!r.full && nowMs - ms(t.closed_at) < PARTIAL_MS)) continue;
            await deps.updateTrade(t.id, { pnl: r.pnl, exit: r.exit, fee: r.fee });
            done.n++; done.sum += r.pnl;
        }
    }
    if (failed) done.error = failed;
    return done;
}
