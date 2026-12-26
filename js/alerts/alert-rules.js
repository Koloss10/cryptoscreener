// Алерти Scope на сервері: правила, перевірка умов, тексти повідомлень. Чисті функції без мережі й бази.
// Один файл і для сторінки (форма правил), і для функції alerts (точна копія в supabase/functions/alerts/, перевіряє тест).
// Тести: tests/alerts-server.test.mjs. Одинадцять типів: перетин ціни, перетин трендової лінії, зміна ціни, сплеск обсягу, волатильність (NATR),
// плотність у стакані, відкритий інтерес, кореляція з BTC, фандинг, лістинг, формація (сигнали збирача market).
(function (root) {
    'use strict';
    const TYPES = {
        price_cross: 'Перетин ціни', trend_cross: 'Перетин трендової лінії', price_change: 'Зміна ціни', volume_spike: 'Сплеск обсягу', natr: 'Волатильність (NATR)',
        density: 'Плотність', oi_change: 'Відкритий інтерес', corr: 'Кореляція з BTC', funding: 'Фандинг', listing: 'Лістинг', formation: 'Формація'
    };
    // Яким типам потрібні хвилинні свічки, книга ордерів чи історія відкритого інтересу (вони дорожчі, тож монет менше)
    const NEEDS_KLINES = new Set(['price_change', 'volume_spike', 'natr', 'corr']);
    const LIMITS = { rulesPerUser: 30, symbolsPerRule: 40, allKlines: 40, allBooks: 10, allOi: 20 };
    const PERIODS = { '5m': 5, '15m': 15, '1h': 60, '24h': 1440 };
    const ONE_SHOT = new Set(['price_cross', 'trend_cross']);     // одна монета, спрацьовує раз і вимикається
    // Назви формацій і таймфрейми стилів — ті самі, що у formations.js (перевіряє тест)
    const FORMS = {
        breakout: 'Пробій рівня', retest: 'Ретест рівня', surge: 'Сплеск обсягу', bounce: 'Відскок від плотності',
        fakeout: 'Хибний пробій', range: 'Вихід із проторговки', impulse: 'Імпульс', bos: 'Злам структури',
        double: 'Подвійна вершина / дно', engulf: 'Поглинання біля рівня', pin: 'Пін-бар біля рівня', squeeze: 'Піджаття до рівня',
        ema: 'Відкат до EMA 20', trend: 'Похила лінія', knife: 'Падаючий ніж', smc: 'Smart Money'
    };
    const FORM_TF = { scalp: 1, mid: 5, long: 15 };
    const FORM_MAX_AGE = 40 * 60000;     // сигнал з'являється після закриття свічки (до 15 хв); старіший за 40 хв — уже не новина
    const SYM_RE = /^[A-Z0-9]{1,20}USDT$/;
    const num = v => (v === null || v === undefined || v === '' || !Number.isFinite(+v) ? null : +v);
    const clamp = (v, lo, hi, dflt) => { const n = num(v); return n === null ? dflt : Math.min(hi, Math.max(lo, n)); };

    // Трендова лінія: дві точки «час (мс) — ціна» з різницею хоча б хвилина, раніша — перша. null — лінії немає.
    function normalizeLine(p) {
        const a = { t: num(p.t1), p: num(p.p1) }, b = { t: num(p.t2), p: num(p.p2) };
        if (![a, b].every(x => x.t !== null && x.t > 0 && x.p !== null && x.p > 0) || Math.abs(a.t - b.t) < 60000) return null;
        const [x, y] = a.t < b.t ? [a, b] : [b, a];
        return { t1: Math.round(x.t), p1: x.p, t2: Math.round(y.t), p2: y.p };
    }
    // Ціна лінії в момент t: пряма продовжується праворуч, як промінь на графіку
    const lineAt = (l, t) => l.p1 + (l.p2 - l.p1) * (t - l.t1) / (l.t2 - l.t1);

    // Правило з форми → безпечне правило (невідоме — типове значення, межі обрізаються). null — правило некоректне.
    function normalizeRule(raw) {
        const o = raw && typeof raw === 'object' ? raw : {};
        if (!TYPES[o.type]) return null;
        const p = o.params && typeof o.params === 'object' ? o.params : {};
        const scope = o.scope && typeof o.scope === 'object' ? o.scope : {};
        const mode = ['list', 'all', 'except'].includes(scope.mode) ? scope.mode : 'list';
        const symbols = [...new Set((Array.isArray(scope.symbols) ? scope.symbols : []).filter(s => typeof s === 'string' && SYM_RE.test(s)))].slice(0, LIMITS.symbolsPerRule);
        if (o.type !== 'listing' && mode === 'list' && !symbols.length) return null;
        const dir = ['up', 'down', 'any'].includes(p.dir) ? p.dir : 'any';
        const period = PERIODS[p.period] ? p.period : '15m';
        const line = o.type === 'trend_cross' ? normalizeLine(p) : null;
        const params = {
            price_cross: { price: num(p.price) !== null && +p.price > 0 ? +p.price : null, dir },
            trend_cross: { ...line, dir },
            price_change: { pct: clamp(p.pct, 0.1, 100, 3), period, dir },
            volume_spike: { mult: clamp(p.mult, 1.5, 100, 3) },
            natr: { natr: clamp(p.natr, 0.1, 50, 1) },
            density: { usd: clamp(p.usd, 10000, 1e9, 500000), dist: clamp(p.dist, 0.1, 10, 2) },
            oi_change: { pct: clamp(p.pct, 0.5, 100, 5), period: PERIODS[p.period] && p.period !== '24h' ? p.period : '1h', dir },
            corr: { max: clamp(p.max, -100, 100, 20) },
            funding: { rate: clamp(p.rate, 0.001, 5, 0.05) },
            listing: {},
            formation: { form: FORMS[p.form] ? p.form : 'any', style: FORM_TF[p.style] || p.style === 'any' ? p.style : 'long', side: ['long', 'short'].includes(p.side) ? p.side : 'any' }
        }[o.type];
        if (o.type === 'price_cross' && params.price === null) return null;
        if (o.type === 'trend_cross' && !line) return null;
        if (ONE_SHOT.has(o.type) && (mode !== 'list' || symbols.length !== 1)) return null;        // перетин — для однієї монети
        return {
            name: String(o.name || '').replace(/[\u0000-\u001f<>]/g, '').trim().slice(0, 60) || TYPES[o.type],
            type: o.type, params,
            scope: { mode: o.type === 'listing' ? 'all' : mode, symbols: o.type === 'listing' ? [] : symbols },
            telegram: o.telegram !== false,
            cooldownMin: Math.round(clamp(o.cooldownMin, 1, 1440, 15))
        };
    }

    // Які монети перевіряє правило. universe — монети біржі за обігом (найбільші першими).
    function ruleSymbols(rule, universe) {
        const s = rule.scope;
        if (rule.type === 'listing' || rule.type === 'formation') return [];
        let list = s.mode === 'list' ? s.symbols : universe.filter(x => !(s.mode === 'except' && s.symbols.includes(x)));
        if (s.mode !== 'list') {
            const cap = NEEDS_KLINES.has(rule.type) ? LIMITS.allKlines : rule.type === 'density' ? LIMITS.allBooks : rule.type === 'oi_change' ? LIMITS.allOi : universe.length;
            list = list.slice(0, cap);
        }
        return list;
    }

    const fmtPrice = v => (v >= 100 ? v.toFixed(2) : v >= 1 ? v.toFixed(4) : v.toPrecision(4));
    const usd = v => (v >= 1e9 ? `$${(v / 1e9).toFixed(2)}B` : v >= 1e6 ? `$${(v / 1e6).toFixed(1)}M` : `$${Math.round(v / 1e3)}K`);
    const signed = v => `${v >= 0 ? '+' : ''}${v.toFixed(2)}%`;
    const dirOk = (dir, v) => dir === 'any' || (dir === 'up' ? v > 0 : v < 0);

    // Формації не залежать від списку монет біржі: сигнали вже готові, лишається перевірити монету
    const inScope = (scope, sym) => (scope.mode === 'all' ? true : scope.symbols.includes(sym) === (scope.mode === 'list'));

    // Нові сигнали збирача. Перший запуск лише запам'ятовує наявні; у стані — тільки сигнали, які ще не застаріли.
    function evalForms(rule, ctx, st, hit) {
        const p = rule.params, first = !Array.isArray(st.seen), known = new Set(first ? [] : st.seen);
        const fits = (want, have) => want === 'any' || want === have;
        const live = (ctx.forms || []).filter(s => ctx.now - s.t < FORM_MAX_AGE && inScope(rule.scope, s.symbol)
            && fits(p.form, s.type) && fits(p.style, s.style) && fits(p.side, s.side));
        for (const s of first ? [] : live) {
            if (known.has(s.id)) continue;
            hit(s.symbol, `${s.side === 'long' ? 'LONG' : 'SHORT'} · ${FORMS[s.type] || s.type} · ${FORM_TF[s.style] || '?'}m: вхід ${fmtPrice(s.entry)}, стоп ${fmtPrice(s.stop)}, тейк ${fmtPrice(s.take)}`);
        }
        st.seen = live.map(s => s.id);
    }

    // Перевірка одного правила. ctx: { rows: {SYM: рядок метрик}, prices: {SYM: ціна}, books: {SYM: [стіни]},
    // oi: {SYM: [{time, value}]}, newListings: [SYM], forms: [сигнали formation_signals], now }. state: { last: {SYM: ціна}, fired: {SYM: мс} }.
    // Повертає { hits: [{ symbol, text }], state, deactivate }.
    function evaluate(rule, ctx, state, symbols) {
        const st = { last: { ...(state && state.last) }, fired: { ...(state && state.fired) } };
        const hits = [];
        const cool = rule.cooldownMin * 60000;
        const ready = sym => !(st.fired[sym] && ctx.now - st.fired[sym] < cool);
        const hit = (sym, text) => { if (!ready(sym)) return; hits.push({ symbol: sym, text }); st.fired[sym] = ctx.now; };
        const p = rule.params;
        if (rule.type === 'listing') {
            for (const sym of ctx.newListings || []) hit(sym, `Нова монета на біржі: ${sym}`);
            return { hits, state: st, deactivate: false };
        }
        if (rule.type === 'formation') {
            if (state && Array.isArray(state.seen)) st.seen = state.seen;
            for (const s of Object.keys(st.fired)) if (!(ctx.now - st.fired[s] < cool)) delete st.fired[s];
            evalForms(rule, ctx, st, hit);
            return { hits, state: st, deactivate: false };
        }
        for (const sym of symbols) {
            const r = (ctx.rows && ctx.rows[sym]) || {};
            const price = num(ctx.prices && ctx.prices[sym]) ?? num(r.price);
            switch (rule.type) {
                case 'price_cross': {
                    const prev = num(st.last[sym]);
                    if (price !== null) st.last[sym] = price;
                    if (prev === null || price === null) break;
                    const up = prev < p.price && price >= p.price, down = prev > p.price && price <= p.price;
                    if ((up && p.dir !== 'down') || (down && p.dir !== 'up')) hit(sym, `Ціна перетнула ${fmtPrice(p.price)} ${up ? 'вгору' : 'вниз'}: зараз ${fmtPrice(price)}`);
                    break;
                }
                case 'trend_cross': {
                    // порівнюємо, з якого боку лінії була ціна: лінія рухається, тож сама ціна могла й не змінитися
                    const prev = num(st.last[sym]), line = lineAt(p, ctx.now);
                    if (price === null || !(line > 0)) break;
                    const gap = price - line;
                    st.last[sym] = gap;
                    if (prev === null) break;
                    const up = prev < 0 && gap >= 0, down = prev > 0 && gap <= 0;
                    if ((up && p.dir !== 'down') || (down && p.dir !== 'up')) hit(sym, `Ціна перетнула трендову лінію ${up ? 'вгору' : 'вниз'}: зараз ${fmtPrice(price)}, лінія ${fmtPrice(line)}`);
                    break;
                }
                case 'price_change': {
                    const v = num(r[{ '5m': 'chg5', '15m': 'chg15', '1h': 'chg60', '24h': 'chg24' }[p.period]]);
                    if (v !== null && Math.abs(v) >= p.pct && dirOk(p.dir, v)) hit(sym, `Зміна ціни ${signed(v)} за ${p.period}`);
                    break;
                }
                case 'volume_spike': {
                    const v = num(r.spike);
                    if (v !== null && v >= p.mult) hit(sym, `Обсяг ×${v.toFixed(1)} до середнього за останні 5 хв`);
                    break;
                }
                case 'natr': {
                    const v = num(r.natr5);
                    if (v !== null && v >= p.natr) hit(sym, `Волатильність NATR 5m ${v.toFixed(2)}% (поріг ${p.natr}%)`);
                    break;
                }
                case 'density': {
                    const w = ((ctx.books && ctx.books[sym]) || []).filter(x => x.usd >= p.usd && x.distPct <= p.dist).sort((a, b) => b.usd - a.usd)[0];
                    if (w) hit(sym, `Плотність ${usd(w.usd)} на ${fmtPrice(w.price)} (${w.side === 'bid' ? 'покупці' : 'продавці'}, ${w.distPct.toFixed(2)}% від ціни)`);
                    break;
                }
                case 'oi_change': {
                    const pts = (ctx.oi && ctx.oi[sym]) || [];
                    const back = PERIODS[p.period] * 60000, last = pts[pts.length - 1];
                    const from = last && [...pts].reverse().find(x => last.time - x.time >= back);
                    if (!last || !from || !(from.value > 0)) break;
                    const v = (last.value / from.value - 1) * 100;
                    if (Math.abs(v) >= p.pct && dirOk(p.dir, v)) hit(sym, `Відкритий інтерес ${signed(v)} за ${p.period}`);
                    break;
                }
                case 'corr': {
                    const v = num(r.corrBtc);
                    if (v !== null && sym !== 'BTCUSDT' && v <= p.max) hit(sym, `Кореляція з BTC ${Math.round(v)}% (поріг ${p.max}%)`);
                    break;
                }
                case 'funding': {
                    const v = num(r.funding);
                    if (v !== null && Math.abs(v * 100) >= p.rate) hit(sym, `Фандинг ${(v * 100).toFixed(4)}% (поріг ±${p.rate}%)`);
                    break;
                }
            }
        }
        return { hits, state: st, deactivate: ONE_SHOT.has(rule.type) && hits.length > 0 };
    }

    // Нові лістинги: монети, яких не було в попередньому списку. Перший запуск лише запам'ятовує список.
    function diffListings(prev, current) {
        if (!Array.isArray(prev) || !prev.length) return [];
        const known = new Set(prev);
        return current.filter(s => !known.has(s));
    }

    // Текст повідомлення в Telegram (простий текст, без розмітки)
    function telegramText(rule, hit, exchange) {
        return `🔔 Scope · ${rule.name}\n${hit.symbol.replace(/USDT$/, '')}/USDT · ${exchange === 'binance' ? 'Binance Futures' : 'Bybit'}\n${hit.text}`;
    }

    const api = { TYPES, FORMS, FORM_TF, FORM_MAX_AGE, ONE_SHOT, lineAt, NEEDS_KLINES, LIMITS, normalizeRule, ruleSymbols, evaluate, diffListings, telegramText };
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
    else root.AlertRules = api;
})(typeof window !== 'undefined' ? window : globalThis);
