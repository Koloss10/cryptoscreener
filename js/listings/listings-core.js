// Лістинги: нові ф'ючерсні монети Binance і Bybit за датою запуску контракту. Чисті функції без DOM і мережі.
// Дані — публічні довідники бірж: Binance /fapi/v1/exchangeInfo (onboardDate), Bybit /v5/market/instruments-info (launchTime).
// Тести: tests/listings-core.test.js.
(function (root) {
    'use strict';

    const DAY = 86400000;
    const EXCHANGES = { binance: 'Binance', bybit: 'Bybit' };
    const URLS = {
        binance: 'https://fapi.binance.com/fapi/v1/exchangeInfo',
        bybit: cursor => 'https://api.bybit.com/v5/market/instruments-info?category=linear&limit=1000' + (cursor ? '&cursor=' + encodeURIComponent(cursor) : '')
    };
    const USDT = /^[A-Z0-9]{1,20}USDT$/;

    // Binance: лише безстрокові USDT-контракти, що торгуються
    function parseBinance(info) {
        const list = info && Array.isArray(info.symbols) ? info.symbols : [];
        return list.filter(s => s.contractType === 'PERPETUAL' && s.quoteAsset === 'USDT' && s.status === 'TRADING' && USDT.test(s.symbol) && +s.onboardDate > 0)
            .map(s => ({ symbol: s.symbol, exchange: 'binance', time: +s.onboardDate }));
    }
    // Bybit: сторінка довідника → { items, next }. Лише безстрокові USDT, що торгуються.
    function parseBybit(json) {
        if (!json || json.retCode !== 0 || !json.result) throw new Error((json && json.retMsg) || 'bybit error');
        const list = Array.isArray(json.result.list) ? json.result.list : [];
        const items = list.filter(s => s.contractType === 'LinearPerpetual' && s.quoteCoin === 'USDT' && s.status === 'Trading' && USDT.test(s.symbol) && +s.launchTime > 0)
            .map(s => ({ symbol: s.symbol, exchange: 'bybit', time: +s.launchTime }));
        return { items, next: json.result.nextPageCursor || '' };
    }

    // Одна монета на обох біржах — один рядок: перший запуск і всі біржі з часом кожної
    function merge(items) {
        const by = new Map();
        for (const it of items) {
            const m = by.get(it.symbol) || { symbol: it.symbol, time: Infinity, on: {} };
            m.on[it.exchange] = it.time;
            m.time = Math.min(m.time, it.time);
            by.set(it.symbol, m);
        }
        return [...by.values()].sort((a, b) => b.time - a.time || a.symbol.localeCompare(b.symbol));
    }

    // Лістинги за останні days днів (майбутні — анонсовані наперед — окремо: future true)
    function recent(merged, days, now, exchange) {
        return merged.filter(m => (!exchange || exchange === 'all' || m.on[exchange] !== undefined))
            .map(m => ({ ...m, at: exchange && exchange !== 'all' ? m.on[exchange] : m.time }))
            .filter(m => m.at > now - days * DAY)
            .map(m => ({ ...m, future: m.at > now }))
            .sort((a, b) => b.at - a.at);
    }

    // Лічильники за 24 год, 7 і 30 днів для кожної біржі (контракти, не монети: монета на обох біржах рахується двічі)
    function counts(items, now) {
        const out = {};
        for (const ex of Object.keys(EXCHANGES)) out[ex] = { d1: 0, d7: 0, d30: 0 };
        for (const it of items) {
            const age = now - it.time, c = out[it.exchange];
            if (!c || age < 0) continue;
            if (age <= DAY) c.d1++;
            if (age <= 7 * DAY) c.d7++;
            if (age <= 30 * DAY) c.d30++;
        }
        return out;
    }

    // По днях (UTC) за останні days днів: [{ day, binance, bybit }] від старого до сьогодні
    function byDay(items, days, now) {
        const today = Math.floor(now / DAY) * DAY;
        const rows = Array.from({ length: days }, (_, i) => ({ day: today - (days - 1 - i) * DAY, binance: 0, bybit: 0 }));
        for (const it of items) {
            const d = Math.floor(it.time / DAY) * DAY, idx = (d - rows[0].day) / DAY;
            if (idx >= 0 && idx < days && it.time <= now && rows[idx][it.exchange] !== undefined) rows[idx][it.exchange]++;
        }
        return rows;
    }

    // Нові з останнього перегляду: символи, яких не було у знімку
    function fresh(prevSymbols, merged) {
        if (!Array.isArray(prevSymbols) || !prevSymbols.length) return [];
        const known = new Set(prevSymbols);
        return merged.filter(m => !known.has(m.symbol)).map(m => m.symbol);
    }

    const api = { DAY, EXCHANGES, URLS, parseBinance, parseBybit, merge, recent, counts, byDay, fresh };
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
    else root.ListingsCore = api;
})(typeof window !== 'undefined' ? window : globalThis);
