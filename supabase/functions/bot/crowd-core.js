// «Натовп і великі»: частка акаунтів у Long (Bybit, account-ratio), частка позицій топ-трейдерів у Long (Binance Futures: 20 % найбільших рахунків)
// і тижневий звіт CFTC про ф'ючерси CME на BTC та ETH. Публічні дані без ключів; мережа — параметром fetchJson(url).
// Використовують сторінка (crowd.js) і сервер бота (побайтна копія в supabase/functions/bot/). Тести: tests/crowd-core.test.js.
(function (root) {
    'use strict';

    const MIN = 60e3, SPAN = 240 * MIN, SLACK = 15 * MIN, STALE = 45 * MIN;
    const POINTS = 49;              // 5-хвилинні точки: 4 години плюс остання
    const SYM_RE = /^[A-Z0-9]{2,20}USDT$/;
    const EVEN = 2;                 // ближче ніж 2 п. п. до 50 % — боку немає
    const COINS_MAX = 12;
    const num = v => (v !== null && v !== undefined && v !== '' && Number.isFinite(+v) ? +v : null);
    const r1 = v => +v.toFixed(1);

    const crowdUrl = s => `https://api.bybit.com/v5/market/account-ratio?category=linear&symbol=${s}&period=5min&limit=${POINTS}`;
    const topUrl = s => `https://fapi.binance.com/futures/data/topLongShortPositionRatio?symbol=${s}&period=5m&limit=${POINTS}`;

    // [{ time, long }] → { v: % у Long зараз, d: зміна за 4 год у п. п. або null }; застарілі чи порожні дані → null
    function facts(list, now) {
        const a = list.filter(x => x.time > 0 && x.long !== null && x.long >= 0 && x.long <= 1).sort((x, y) => x.time - y.time), z = a[a.length - 1];
        if (!z || now - z.time > STALE) return null;
        const old = a.filter(x => Math.abs(z.time - SPAN - x.time) <= SLACK).sort((x, y) => Math.abs(z.time - SPAN - x.time) - Math.abs(z.time - SPAN - y.time))[0];
        return { v: r1(z.long * 100), d: old ? r1((z.long - old.long) * 100) : null };
    }
    function parseCrowd(j, now) {
        const l = j && j.retCode === 0 && j.result && Array.isArray(j.result.list) ? j.result.list : [];
        return facts(l.map(x => ({ time: +x.timestamp, long: num(x.buyRatio) })), now);
    }
    const parseTop = (j, now) => facts((Array.isArray(j) ? j : []).map(x => ({ time: +x.timestamp, long: num(x.longAccount) })), now);

    // Монета → { crowd, top }; джерело не відповіло або монети там немає — null на його місці
    async function load(fetchJson, sym, now) {
        if (!SYM_RE.test(sym)) return { crowd: null, top: null };
        const get = async (url, parse) => { try { return parse(await fetchJson(url), now); } catch { return null; } };
        const [crowd, top] = await Promise.all([get(crowdUrl(sym), parseCrowd), get(topUrl(sym), parseTop)]);
        return { crowd, top };
    }

    // Показники фільтрів «Де шукати» (ScanCore.METRICS, src 'crowd') у бік угоди: dir 1 — лонг, −1 — шорт
    function sideMetrics(f, dir) {
        const part = x => (x ? (dir > 0 ? x.v : r1(100 - x.v)) : null), c = f && f.crowd;
        return { crowd: part(c), crowd4h: c && c.d !== null ? c.d * dir : null, top: part(f && f.top) };
    }

    const side = x => (!x || Math.abs(x.v - 50) < EVEN ? 0 : x.v > 50 ? 1 : -1);
    // Натовп і великі стоять у різні боки
    const apart = f => side(f.crowd) * side(f.top) === -1;

    // Монети для показу: ті, що бот перевіряв останнім запуском, інакше — пари з його налаштувань
    function coinsOf(watch, symbols) {
        const w = ((watch && Array.isArray(watch.items) && watch.items) || []).map(x => x && x.sym), all = w.some(Boolean) ? w : symbols;
        return [...new Set((Array.isArray(all) ? all : []).filter(s => typeof s === 'string' && SYM_RE.test(s)))].slice(0, COINS_MAX);
    }

    // ---------- CFTC, звіт TFF (лише ф'ючерси): хто тримає ф'ючерси CME на BTC та ETH ----------
    const FUND_CODES = Object.freeze({ 133741: 'BTC', 146021: 'ETH' });
    const FUND_URL = 'https://publicreporting.cftc.gov/resource/gpe5-46if.json?$limit=4&$order=report_date_as_yyyy_mm_dd%20DESC&$where=cftc_contract_market_code%20in(%27'
        + Object.keys(FUND_CODES).join('%27,%27') + '%27)';
    // [ключ, назва, поля long, short, зміна long, зміна short]
    const GROUPS = [
        ['am', 'Керуючі активами', 'asset_mgr_positions_long', 'asset_mgr_positions_short', 'change_in_asset_mgr_long', 'change_in_asset_mgr_short'],
        ['lf', 'Хедж-фонди', 'lev_money_positions_long', 'lev_money_positions_short', 'change_in_lev_money_long', 'change_in_lev_money_short'],
        ['dl', 'Дилери (банки)', 'dealer_positions_long_all', 'dealer_positions_short_all', 'change_in_dealer_long_all', 'change_in_dealer_short_all'],
        ['sm', 'Дрібні трейдери', 'nonrept_positions_long_all', 'nonrept_positions_short_all', 'change_in_nonrept_long_all', 'change_in_nonrept_short_all'],
    ];
    const FUND_NAMES = Object.freeze(Object.fromEntries(GROUPS.map(g => [g[0], g[1]])));
    // → [{ coin, date: 'YYYY-MM-DD', g: [{ k, l, s, d }] }] — найновіший звіт кожної монети; d — зміна чистої позиції (long − short) від минулого звіту
    function parseFunds(arr) {
        const out = new Map();
        for (const x of Array.isArray(arr) ? arr : []) {
            const coin = x && FUND_CODES[x.cftc_contract_market_code], date = String((x && x.report_date_as_yyyy_mm_dd) || '').slice(0, 10);
            if (!coin || !/^\d{4}-\d\d-\d\d$/.test(date) || (out.has(coin) && out.get(coin).date >= date)) continue;
            const g = GROUPS.map(([k, , l, s, dl, ds]) => ({ k, l: num(x[l]), s: num(x[s]), d: num(x[dl]) === null || num(x[ds]) === null ? null : num(x[dl]) - num(x[ds]) }))
                .filter(q => q.l !== null && q.s !== null);
            if (g.length) out.set(coin, { coin, date, g });
        }
        return Object.values(FUND_CODES).map(c => out.get(c)).filter(Boolean);
    }

    const api = { COINS_MAX, FUND_URL, FUND_NAMES, crowdUrl, topUrl, parseCrowd, parseTop, load, sideMetrics, side, apart, coinsOf, parseFunds };
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
    else root.CrowdCore = api;
})(typeof window !== 'undefined' ? window : globalThis);
