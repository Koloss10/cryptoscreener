// «Де шукати» для стратегій каталогу бота: свої монети чи весь ринок Bybit, фільтри скрінера, винятки й розклад.
// settings.strat[id].scan (лише те, що відрізняється від звичайного): { on: true, mode?: 'market', flt?: [{ m, from, to }], bl?, tf?: false,
// days?: 'wd' | 'we', ses?: ['sAs', 'sEu', 'sUs'], h?: [з, до] }. Немає scan — стратегія працює, як раніше.
// Правило: показник не пораховано (немає даних) → фільтр не пройдено, входу немає.
// Показники src: 'tick' — з тікерів біржі (до завантаження свічок), 'candle' — за хвилинними свічками (перевіряються на сигналі),
// 'crowd' — натовп і великі гравці (crowd-core.js, теж на сигналі).
// Без DOM і мережі; побайтна копія — у supabase/functions/bot/. Тести: tests/scan-core.test.js.
(function (root) {
    'use strict';

    const bosConfig = () => root.BosConfig || (typeof require === 'function' ? require('./bos-config.js') : null);
    const bosCore = () => root.BosCore || (typeof require === 'function' ? require('./bos-core.js') : null);

    const MARKET_MAX = 15;       // монет ринку на стратегію за запуск (на кожну — два запити свічок)
    const MAX_FILTERS = 6, MAX_BL = 15;
    const SYM_RE = /^[A-Z0-9]{2,20}USDT$/;
    const HOUR = 60, VOL_WIN = 5, VOL_BASE = 60, NATR_WIN = 15, NATR_BASE = 240;
    // mul — у скільки разів число у формі менше за збережене (обсяг вводимо в млн $)
    const METRICS = Object.freeze({
        vol24: { label: 'Обсяг за 24 год', unit: 'млн $', mul: 1e6, min: 0, max: 1e12, src: 'tick' },
        natr: { label: 'Волатильність (NATR)', unit: '%', mul: 1, min: 0, max: 100, src: 'candle' },
        volX: { label: 'Прискорення обсягу', unit: 'разів', mul: 1, min: 0, max: 1000, src: 'candle' },
        natrX: { label: 'Прискорення волатильності', unit: 'разів', mul: 1, min: 0, max: 1000, src: 'candle' },
        rng24: { label: 'Розмах ціни за 24 год', unit: '%', mul: 1, min: 0, max: 10000, src: 'tick' },
        pos24: { label: 'Місце в денному діапазоні', unit: '% (0 — дно, 100 — верх)', mul: 1, min: 0, max: 100, src: 'tick' },
        chg24: { label: 'Зміна ціни за 24 год', unit: '%', mul: 1, min: -100, max: 10000, src: 'tick' },
        chg1h: { label: 'Зміна ціни за 1 год', unit: '%', mul: 1, min: -100, max: 10000, src: 'candle' },
        dir4h: { label: 'Тренд 4 год у бік угоди', unit: '%', mul: 1, min: -100, max: 10000, src: 'candle' },
        alts24: { label: 'Рух альтів за 24 год', unit: '%', mul: 1, min: -100, max: 10000, src: 'tick' },
        crowd: { label: 'Натовп у бік угоди', unit: '% акаунтів', mul: 1, min: 0, max: 100, src: 'crowd' },
        crowd4h: { label: 'Приплив натовпу в бік угоди за 4 год', unit: 'п. п.', mul: 1, min: -100, max: 100, src: 'crowd' },
        top: { label: 'Великі в бік угоди', unit: '% позицій', mul: 1, min: 0, max: 100, src: 'crowd' },
    });
    const DAYS = Object.freeze({ all: 'щодня', wd: 'будні', we: 'вихідні' });
    const SESSIONS = Object.freeze({ sAs: 'Азія 00–09', sEu: 'Європа 07–16', sUs: 'США 13–22' });

    const num = v => (typeof v === 'number' && Number.isFinite(v) ? v : typeof v === 'string' && v.trim() !== '' && Number.isFinite(+v) ? +v : null);

    function normFilters(list) {
        const out = [];
        for (const f of Array.isArray(list) ? list : []) {
            const M = f && Object.hasOwn(METRICS, f.m) ? METRICS[f.m] : null;
            if (!M || out.length >= MAX_FILTERS) continue;
            const lim = v => { const n = num(v); return n === null ? null : Math.min(M.max, Math.max(M.min, n)); };
            const from = lim(f.from), to = lim(f.to);
            if (from !== null || to !== null) out.push({ m: f.m, from, to });
        }
        return out;
    }
    const normSyms = v => [...new Set((Array.isArray(v) ? v : []).filter(x => typeof x === 'string').map(x => x.trim().toUpperCase())
        .filter(x => SYM_RE.test(x)))].slice(0, MAX_BL);
    function normHours(v) {
        if (!Array.isArray(v) || v.length !== 2) return null;
        const a = num(v[0]), b = num(v[1]);
        if (!Number.isInteger(a) || !Number.isInteger(b) || a < 0 || a > 23 || b < 1 || b > 24 || a === b || (a === 0 && b === 24)) return null;
        return [a, b];
    }

    // Будь-які дані → налаштування без зайвого або null (нічого не задано). market: false — лише свій список монет (усереднення)
    function normScan(raw, { market = true } = {}) {
        if (!raw || typeof raw !== 'object' || raw.on !== true) return null;
        const all = market && raw.mode === 'market', flt = normFilters(raw.flt), bl = all ? normSyms(raw.bl) : [], h = normHours(raw.h);
        const ses = Object.keys(SESSIONS).filter(k => Array.isArray(raw.ses) && raw.ses.includes(k));
        const days = raw.days === 'wd' || raw.days === 'we' ? raw.days : null;
        const out = { on: true, ...(all ? { mode: 'market' } : {}), ...(flt.length ? { flt } : {}), ...(bl.length ? { bl } : {}),
            ...(all && raw.tf === false ? { tf: false } : {}), ...(days ? { days } : {}), ...(ses.length ? { ses } : {}), ...(h ? { h } : {}) };
        return Object.keys(out).length > 1 ? out : null;
    }

    // Чи дозволяє розклад вхід зараз (UTC); сесії й свої години додаються одна до одної
    function schedOpen(scan, nowMs) {
        if (!scan || !(scan.days || scan.ses || scan.h)) return true;
        const ses = scan.ses || [];
        const mask = bosConfig().schedMask({ days: scan.days || 'all', sAs: ses.includes('sAs'), sEu: ses.includes('sEu'), sUs: ses.includes('sUs'),
            win: scan.h ? [{ a: scan.h[0], b: scan.h[1] }] : [] });
        const d = new Date(nowMs);
        return !mask || !!mask[(d.getUTCDay() + 6) % 7 * 24 + d.getUTCHours()];
    }

    const median = a => { const s = a.slice().sort((x, y) => x - y), k = s.length >> 1; return s.length ? (s.length % 2 ? s[k] : (s[k - 1] + s[k]) / 2) : null; };
    const div = (a, b) => (b > 0 && Number.isFinite(a) ? a / b : null);
    const pos = v => { const n = num(v); return n !== null && n > 0 ? n : null; };

    // Рух альтів: медіана зміни ціни за добу серед пар USDT без BTC і TradFi
    function altsMove(tickers) {
        const tf = new Set(bosConfig().TRADFI);
        return median((tickers || []).filter(t => SYM_RE.test(t.symbol) && t.symbol !== 'BTCUSDT' && !tf.has(t.symbol))
            .map(t => num(t.price24hPcnt)).filter(v => v !== null).map(v => v * 100));
    }
    function tickMetrics(t, alts) {
        const hi = pos(t && t.highPrice24h), lo = pos(t && t.lowPrice24h), px = pos(t && t.lastPrice), ch = num(t && t.price24hPcnt);
        return {
            vol24: num(t && t.turnover24h), chg24: ch === null ? null : ch * 100, alts24: alts === undefined ? null : alts,
            rng24: hi && lo ? (hi / lo - 1) * 100 : null,
            pos24: hi && lo && px && hi > lo ? Math.min(100, Math.max(0, (px - lo) / (hi - lo) * 100)) : null,
        };
    }

    // Середнє f(i) за n свічок, що закінчуються перед end; null — свічок замало або є пропуски в часі
    function mean(c, end, n, f) {
        if (end - n < 0 || c.t[end - 1] - c.t[end - n] !== n - 1) return null;
        let s = 0;
        for (let i = end - n; i < end; i++) s += f(i);
        return s / n;
    }
    function change(c, min) {
        const k = c.t.length - 1;
        return k - min >= 0 && c.t[k] - c.t[k - min] === min ? (c.c[k] / c.c[k - min] - 1) * 100 : null;
    }
    // c — закриті хвилинні свічки (масиви рушія), dir — напрям угоди: 1 лонг, −1 шорт
    function candleMetrics(c, dir) {
        const n = c.t.length, rng = i => (c.h[i] - c.l[i]) / c.c[i], ns = bosCore().natrSeries(c, 14, 5), natr = n ? ns[n - 1] : NaN;
        const ch4 = change(c, 4 * HOUR);
        return {
            natr: Number.isFinite(natr) ? natr : null,
            volX: div(mean(c, n, VOL_WIN, i => c.v[i]), mean(c, n - VOL_WIN, VOL_BASE, i => c.v[i])),
            natrX: div(mean(c, n, NATR_WIN, rng), mean(c, n - NATR_WIN, NATR_BASE, rng)),
            chg1h: change(c, HOUR), dir4h: ch4 === null ? null : ch4 * dir,
        };
    }

    const nf = v => String(+(+v).toFixed(2)).replace('.', ',').replace('-', '−');
    const unitTxt = m => METRICS[m].unit.replace(/ \(.*/, '');
    function fltTxt(f) {
        const M = METRICS[f.m], v = x => nf(x / M.mul);
        const lim = [f.from !== null ? `від ${v(f.from)}` : '', f.to !== null ? `до ${v(f.to)}` : ''].filter(Boolean).join(' ');
        return `${M.label.toLowerCase().replace('natr', 'NATR')} ${lim} ${unitTxt(f.m)}`;
    }
    // Перший фільтр джерела src, який не пройдено, — причина текстом; null — усі пройдено
    function failed(scan, src, vals) {
        for (const f of (scan && scan.flt) || []) {
            if (METRICS[f.m].src !== src) continue;
            const v = vals[f.m];
            if (v === null || v === undefined || !Number.isFinite(v)) return `${METRICS[f.m].label}: немає даних`;
            if ((f.from !== null && v < f.from) || (f.to !== null && v > f.to)) return `${METRICS[f.m].label}: ${nf(v / METRICS[f.m].mul)} ${unitTxt(f.m)} (треба${fltTxt({ ...f }).slice(METRICS[f.m].label.length)})`;
        }
        return null;
    }

    const needs = (scan, src) => ((scan && scan.flt) || []).some(f => METRICS[f.m].src === src);

    // Монети запуску. listSyms — свій список стратегії (або пари бота); на всьому ринку — до MARKET_MAX з найбільшим розмахом за добу
    function pickCoins(scan, listSyms, tickers) {
        if (!scan) return listSyms;
        const by = new Map((tickers || []).map(t => [t.symbol, t]));
        const alts = (scan.flt || []).some(f => f.m === 'alts24') ? altsMove(tickers) : null;
        const pass = s => failed(scan, 'tick', tickMetrics(by.get(s), alts)) === null;
        if (scan.mode !== 'market') return listSyms.filter(pass);
        const skip = new Set([...(scan.bl || []), ...(scan.tf === false ? [] : bosConfig().TRADFI)]);
        return [...by.keys()].filter(s => SYM_RE.test(s) && !skip.has(s) && pos(by.get(s).lastPrice) && pass(s))
            .map(s => ({ s, r: tickMetrics(by.get(s)).rng24 || 0 }))
            .sort((a, b) => b.r - a.r || (a.s < b.s ? -1 : 1)).slice(0, MARKET_MAX).map(x => x.s);
    }

    // Одним рядком для картки; '' — нічого не задано
    function summary(scan) {
        if (!scan) return '';
        const hrs = [...(scan.ses || []).map(k => SESSIONS[k]), ...(scan.h ? [`${scan.h[0]}–${scan.h[1]}`] : [])];
        const bl = scan.bl ? `без ${scan.bl.map(s => s.replace(/USDT$/, '')).join(', ')}` : '';
        return 'Де шукає: ' + [scan.mode === 'market' ? 'весь ринок Bybit' : 'свої монети', ...(scan.flt || []).map(fltTxt), bl,
            scan.tf === false ? 'разом з акціями й сировиною' : '', scan.days ? DAYS[scan.days] : '', hrs.length ? hrs.join(', ') + ' UTC' : ''].filter(Boolean).join('; ');
    }

    const api = { METRICS, DAYS, SESSIONS, MARKET_MAX, MAX_FILTERS, MAX_BL, normScan, schedOpen, altsMove, tickMetrics, candleMetrics, failed, needs, pickCoins, summary };
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
    else root.ScanCore = api;
})(typeof window !== 'undefined' ? window : globalThis);
