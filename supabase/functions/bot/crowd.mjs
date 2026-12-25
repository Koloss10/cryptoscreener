// Серверна частина «Натовп і великі»: дані монети раз на запуск і звіт CFTC у спільній таблиці market_facts
// (CFTC не дозволяє читати себе з браузера, тому звіт бере сервер). Розбір — crowd-core.js. Тести: tests/bot-crowd.test.mjs.

const OK_MS = 6 * 3600e3, FAIL_MS = 30 * 60e3, LIMIT_MS = 6000;
const short = e => String((e && e.message) || e).slice(0, 160);

// sym → { crowd, top }: один запит на монету за запуск, не довше LIMIT_MS; без модуля чи відповіді — порожньо (фільтр тоді не пропускає вхід)
export function crowdReader({ C, fetchJson, nowMs, limitMs = LIMIT_MS }) {
    const cache = new Map(), none = { crowd: null, top: null };
    return sym => {
        if (!C) return Promise.resolve(none);
        if (!cache.has(sym)) {
            let id;
            const late = new Promise(r => { id = setTimeout(() => r(none), limitMs); });
            cache.set(sym, Promise.race([C.load(fetchJson, sym, nowMs), late]).finally(() => clearTimeout(id)));
        }
        return cache.get(sym);
    };
}

// Звіт виходить раз на тиждень: питаємо раз на 6 годин, після збою — через 30 хв. Збій не псує збереженого звіту й не заважає боту.
export async function refreshFunds({ C, fetchJson, loadFacts, saveFacts, nowMs }) {
    try {
        const was = await loadFacts('cot');
        if (was && was.next > nowMs) return false;
        let list = [];
        try { list = C.parseFunds(await fetchJson(C.FUND_URL)); } catch (e) { console.error('cftc failed:', short(e)); }
        await saveFacts('cot', { next: nowMs + (list.length ? OK_MS : FAIL_MS), list: list.length ? list : (was && was.list) || [] });
        return list.length > 0;
    } catch (e) { console.error('funds failed:', short(e)); return false; }
}
