// Стакани MEXC для «Усі біржі»: її API не дозволяє читання з браузера, тому читає сервер. Лише публічні дані.
// Розмір заявок — у контрактах; скільки монет у контракті, читаємо раз на добу. Ціна й кількість зведені до монети Bybit (1000PEPE = PEPE × 1000).
export const MEXC = 'https://contract.mexc.com/api/v1/contract';
export const MEXC_COINS = 30;
const GAP_MS = 120, DAY = 86400000, MAX_FAILS = 4;      // ліміт MEXC — 20 запитів за 2 с
const SYM = /^(1000000|10000|1000)?([A-Z0-9]{1,17})USDT$/;

const data = j => { if (!j || j.success !== true || !j.data) throw new Error((j && j.message) || 'порожня відповідь MEXC'); return j.data; };
const contract = s => { const m = SYM.exec(s); return m ? { id: `${m[2]}_USDT`, k: m[1] ? +m[1] : 1 } : null; };

export async function mexcSizes(d, saved, now) {
    if (saved && now - saved.at < DAY && saved.sizes) return saved;
    const sizes = {};
    for (const c of data(await d.fetchJson(`${MEXC}/detail`))) if (/^[A-Z0-9]+_USDT$/.test(c.symbol) && +c.contractSize > 0) sizes[c.symbol] = +c.contractSize;
    return { at: now, sizes };
}

export function mexcBook(raw, size, k) {
    const side = (list, dir) => (Array.isArray(list) ? list : []).map(l => [+l[0] * k, +l[1] * size / k]).filter(l => l[0] > 0 && l[1] > 0).sort((a, b) => dir * (a[0] - b[0]));
    const bids = side(raw.bids, -1), asks = side(raw.asks, 1);
    return bids.length && asks.length ? { bids, asks } : null;
}

// Книги перших MEXC_COINS монет; після кількох відмов поспіль цього запуску більше не питаємо
export async function mexcBooks(d, symbols, sizes, errors) {
    const books = new Map();
    let fails = 0;
    for (const s of symbols.slice(0, MEXC_COINS)) {
        const c = contract(s);
        if (!c || !sizes[c.id]) continue;
        if (fails >= MAX_FAILS) break;
        try {
            const bk = mexcBook(data(await d.fetchJson(`${MEXC}/depth/${c.id}?limit=200`)), sizes[c.id], c.k);
            if (bk) books.set(s, bk);
            fails = 0;
        } catch (e) { fails++; errors.push(`MEXC ${s}: ${String((e && e.message) || 'помилка').slice(0, 80)}`); }
        await d.sleep(GAP_MS);
    }
    return books;
}
