// Стратегії від плотностей наживо (серверний бот Scope, лише Bybit Demo): «Відскок від плотності» і «Пробій плотності».
// Стакан — публічний Bybit (api.bybit.com, як у функції alerts: ціни демо-рахунку йдуть за основним ринком), раз на запуск
// (раз на хвилину) — це спрощена версія стратегії, що в житті дивиться на стакан щосекунди. На історії не перевірено:
// історії стакану немає. Пошук заявок — js/density/density.js (копія поруч, D). Без мережі й бази: fetchJson передається.
// Тести: tests/bot-den-live.test.mjs.
//
// Відскок: велика заявка-покупець нижче ціни (продавець — вище) у межах pr.dist % → вхід від неї, стоп за заявкою на pr.sl %,
//   тейк — pr.rr стопів; заявка зникла (лишилось < WALL_GONE) — вихід (bos-runner.mjs).
// Пробій: заявки пам'ятаються між запусками (bot_settings.walls, пише лише сервер); коли ціна біля заявки і з неї
//   виконано ≥ pr.eat % — вхід у бік пробою, стоп назад за рівень заявки на pr.sl %. Заявку зняли, поки ціна далеко, — забуваємо.

export const BOOK_HOST = 'https://api.bybit.com';
export const BOOK_LIMIT = 200;      // рівнів на бік (Bybit linear — до 500)
export const WALL_MIN_USD = 50000;  // заявка менша за 50 тис. $ — не плотність
export const WALL_FAR_PCT = 3;      // шукаємо заявки не далі 3 % від ціни
export const AT_WALL_PCT = 0.15;    // ціна «біля заявки»
export const WALL_GONE = 0.3;       // лишилось менше 30 % — заявки вже немає
export const WALL_TTL_MIN = 180;    // скільки хвилин пам'ятаємо заявку для пробою
export const WALL_KEEP = 4;         // заявок на бік, які стежимо

export async function bybitBook(sym, fetchJson, D) {
    const j = await fetchJson(`${BOOK_HOST}/v5/market/orderbook?category=linear&symbol=${sym}&limit=${BOOK_LIMIT}`);
    if (!j || j.retCode !== 0 || !j.result) throw new Error((j && j.retMsg) || 'стакан недоступний');
    const bk = D.parseBook({ bids: j.result.b, asks: j.result.a });
    if (!bk) throw new Error('стакан порожній');
    return bk;
}

const walls = (D, bk, pr) => D.detect(bk, { minUsd: WALL_MIN_USD, minRatio: pr.wallX, maxDistPct: WALL_FAR_PCT, perSide: WALL_KEEP });
const sideOf = (bk, side) => (side === 'bid' ? bk.bids : bk.asks);
// Кількість на рівні price; null — стакан не сягає цієї ціни (невідомо)
function qtyAt(bk, side, price) {
    const lv = sideOf(bk, side);
    if (!lv.length) return null;
    const far = lv[lv.length - 1][0];
    if (side === 'bid' ? price < far : price > far) return null;
    const hit = lv.find(l => l[0] === price);
    return hit ? hit[1] : 0;
}

export function bounceSig(D, bk, price, pr) {
    const near = walls(D, bk, pr)
        .filter(w => (w.side === 'bid' ? w.price < price : w.price > price))
        .map(w => ({ w, d: Math.abs(price - w.price) / price * 100 }))
        .filter(x => x.d <= pr.dist)
        .sort((a, b) => a.d - b.d || b.w.usd - a.w.usd);
    if (!near.length) return null;
    const w = near[0].w, dir = w.side === 'bid' ? 1 : -1;
    return { dir, stop: w.price * (1 - dir * pr.sl / 100), rr: pr.rr, level: w.price, wall: { side: w.side, price: w.price, qty: w.qty } };
}

// «Сторожить»: найближча велика заявка; dir — куди був би вхід (відскок — від неї, пробій — крізь неї)
export function bookWatch(D, bk, price, pr, breaks) {
    const w = walls(D, bk, pr).map(q => ({ q, d: Math.abs(q.price / price - 1) * 100 })).sort((a, b) => a.d - b.d)[0];
    return w ? { k: 'wall', p: w.q.price, d: +w.d.toFixed(2), dir: (w.q.side === 'bid' ? 1 : -1) * (breaks ? -1 : 1) } : { k: 'nowall' };
}

export function wallGone(bk, wall) {
    const q = qtyAt(bk, wall.side, wall.price);
    return q !== null && q < WALL_GONE * wall.qty;
}

// Один запуск «Пробою»: prev — заявки з минулого запуску [{ side, price, q0, at }]. Повертає { list (на наступний раз), sig | null }
export function breakStep(D, bk, price, pr, prev, nowMin) {
    const list = [], seen = new Set();
    let sig = null;
    for (const w of Array.isArray(prev) ? prev : []) {
        if (!w || !(w.q0 > 0) || !(w.price > 0) || nowMin - w.at > WALL_TTL_MIN) continue;
        const key = w.side + '|' + w.price, q = qtyAt(bk, w.side, w.price);
        if (q === null) { list.push(w); seen.add(key); continue; }
        const near = Math.abs(price - w.price) / price * 100 <= AT_WALL_PCT, eaten = 1 - q / w.q0;
        if (!sig && near && eaten >= pr.eat / 100) {
            const dir = w.side === 'ask' ? 1 : -1;                     // з'їли продавця — ціна йде вгору
            sig = { dir, stop: w.price * (1 - dir * pr.sl / 100), rr: pr.rr, level: w.price, eaten: Math.round(eaten * 100) };
            continue;
        }
        if (!near && q < WALL_GONE * w.q0) continue;                    // зняли, а не з'їли
        list.push({ ...w, q0: Math.max(w.q0, q) }); seen.add(key);
    }
    for (const w of walls(D, bk, pr)) if (!seen.has(w.side + '|' + w.price)) list.push({ side: w.side, price: w.price, q0: w.qty, at: nowMin });
    return { list: list.slice(-2 * WALL_KEEP), sig };
}
