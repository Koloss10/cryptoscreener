// «Опціони»: підсумок ринку опціонів Deribit на BTC та ETH — очікуваний рух, згоряння, співвідношення путів і колів.
// Публічні дані без ключа; лише для показу, бот їх не читає. Сторінка — options.js. Тести: tests/options-core.test.js.
(function (root) {
    'use strict';

    const HOUR = 3600e3, DAY = 24 * HOUR;
    const COINS = Object.freeze(['BTC', 'ETH']);
    const EXPIRY_UTC_H = 8;         // опціони Deribit згорають о 08:00 UTC
    const MONTH = 35 * DAY;         // «найбільше згоряння» шукаємо серед найближчих 35 днів
    const SOON = 48 * HOUR, BIG = 0.2;   // попереджаємо: протягом 2 діб згорає щонайменше 20 % відкритих опціонів
    const STALE = 6 * HOUR;
    const MONTHS = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];
    const API = 'https://www.deribit.com/api/v2/public/';
    const num = v => (v !== null && v !== undefined && v !== '' && Number.isFinite(+v) ? +v : null);

    const bookUrl = c => `${API}get_book_summary_by_currency?currency=${c}&kind=option`;
    const volUrl = (c, now) => `${API}get_volatility_index_data?currency=${c}&resolution=3600&start_timestamp=${now - 25 * HOUR}&end_timestamp=${now}`;

    // 'BTC-25DEC26-60000-C' → { at: мить згоряння, put }; інакше null
    function parseName(name) {
        const m = /^[A-Z]+-(\d{1,2})([A-Z]{3})(\d\d)-[\d.d]+-([CP])$/.exec(String(name)), mon = m ? MONTHS.indexOf(m[2]) : -1;
        return mon < 0 ? null : { at: Date.UTC(2000 + +m[3], mon, +m[1], EXPIRY_UTC_H), put: m[4] === 'P' };
    }

    // → { pc: путів на 1 кол, next, big: { at, usd, part } } або null; part — частка всіх відкритих опціонів монети
    function parseBook(j, now) {
        const by = new Map(); let put = 0, call = 0, price = null;
        for (const x of (j && Array.isArray(j.result) && j.result) || []) {
            const n = x && parseName(x.instrument_name), oi = x && num(x.open_interest);
            if (!n || !(oi > 0) || n.at <= now) continue;
            if (num(x.estimated_delivery_price) > 0) price = +x.estimated_delivery_price;
            if (n.put) put += oi; else call += oi;
            by.set(n.at, (by.get(n.at) || 0) + oi);
        }
        const all = put + call;
        if (!all) return null;
        const list = [...by].map(([at, oi]) => ({ at, usd: price ? oi * price : null, part: oi / all })).sort((a, b) => a.at - b.at);
        const big = list.filter(x => x.at - now <= MONTH).reduce((a, x) => (!a || x.part > a.part ? x : a), null);
        return { pc: call ? put / call : null, next: list[0], big };
    }

    // DVOL: очікувана річна мінливість, % → { v, d: зміна за добу або null, day: типовий рух за добу, % }
    function parseVol(j, now) {
        const a = ((j && j.result && Array.isArray(j.result.data) && j.result.data) || []).map(x => ({ t: num(x[0]), v: num(x[4]) }))
            .filter(x => x.t && x.v > 0).sort((x, y) => x.t - y.t), z = a[a.length - 1];
        if (!z || now - z.t > STALE) return null;
        const old = a.find(x => Math.abs(z.t - DAY - x.t) <= HOUR);
        return { v: z.v, d: old ? z.v - old.v : null, day: z.v / Math.sqrt(365) };
    }

    const soon = (b, now) => !!(b && b.big && b.big.part >= BIG && b.big.at > now && b.big.at - now <= SOON);

    // Одне джерело не відповіло — null на його місці
    async function load(fetchJson, coin, now) {
        const get = async (url, parse) => { try { return parse(await fetchJson(url), now); } catch { return null; } };
        const [book, vol] = await Promise.all([get(bookUrl(coin), parseBook), get(volUrl(coin, now), parseVol)]);
        return { book, vol };
    }

    const api = { COINS, bookUrl, volUrl, parseName, parseBook, parseVol, soon, load };
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
    else root.OptionsCore = api;
})(typeof window !== 'undefined' ? window : globalThis);
