// Формації: пошук торгових ситуацій на закритих 1m-свічках, відстеження результату й статистика.
// Чисті функції без DOM і мережі. Тести: tests/formations.test.js. Це аналітика, а не рекомендація.
// Свічка: { time, open, high, low, close, vol, quote } — остання в масиві ще формується й не аналізується.
(function (root) {
    'use strict';

    const MIN = 60000;
    const P = {
        lookback: 60,            // рівень = екстремум останніх 60 закритих хвилин
        minHistory: 62,          // потрібно закритих свічок
        atrPeriod: 14,
        volConfirm: 2,           // обсяг свічки пробою ≥ 2× середнього за 20 хв
        retestWindow: 30,        // ретест шукаємо не далі ніж за 30 хв після пробою
        retestTol: 0.0015,       // «торкнулась рівня»: у межах 0.15%
        failTol: 0.002,          // закриття глибше 0.2% за рівень скасовує пробій
        surgeX: 3,               // обсяг 5 хв ≥ 3× середнього 5-хвилинного за попередню годину
        surgeMovePct: 0.6,       // і рух ціни за 5 хв ≥ 0.6%
        bounceTouch: 0.001,      // торкання плотності у межах 0.1%
        bounceNearPct: 0.5,      // плотність не далі 0.5% від ціни
        wallMinAgeMs: 60000,     // плотність мала простояти хоча б хвилину
        rr: 2,                   // тейк = 2 × ризик
        maxRiskPct: 2,           // ризик більший за 2% ціни — сигнал відкидаємо
        cooldownMs: 30 * MIN,    // повторна формація того ж типу й боку по монеті — не раніше ніж за 30 хв
        horizonMs: 60 * MIN,     // скільки чекаємо тейк/стоп, потім «закінчився час»
        coverGapMs: 2 * MIN,     // перша свічка після сигналу має бути не пізніше за це, інакше шлях невідомий
        gapMs: 1.5 * MIN,        // між сусідніми свічками більший розрив = пропуск у даних (сон пристрою, обрив)
        endTolMs: 2 * MIN,       // для закриття «за часом» свічки мають сягати кінця горизонту з цією точністю
        staleMs: 3 * MIN,        // дані старші за це не аналізуємо
        wallFreshMs: 3 * MIN,    // плотність без оновлення довше за 3 хв вважається застарілою
        feePct: 0.1,             // кругова комісія тейкера, % позиції (для «нетто»)
        maxSignals: 500
    };

    // Стилі: таймфрейм свічок і довжина «вікна» рівня. Скальпінг — 1m (як раніше), середньострок — 5m, довгострок — 15m
    // (з 8 годин хвилинної історії потоку виходить ~32 свічки по 15m, тому вікно коротше).
    const STYLES = {
        scalp: { name: 'Скальпінг', tf: 1, lookback: 60, minHistory: 62 },
        mid: { name: 'Середньострок', tf: 5, lookback: 48, minHistory: 62 },
        long: { name: 'Довгострок', tf: 15, lookback: 24, minHistory: 28 }
    };
    const NAMES = {
        breakout: 'Пробій рівня', retest: 'Ретест рівня', surge: 'Сплеск обсягу', bounce: 'Відскок від плотності',
        fakeout: 'Хибний пробій', range: 'Вихід із проторговки', impulse: 'Імпульс', bos: 'Злам структури',
        double: 'Подвійна вершина / дно', engulf: 'Поглинання біля рівня', pin: 'Пін-бар біля рівня', squeeze: 'Піджаття до рівня',
        ema: 'Відкат до EMA 20', trend: 'Похила лінія', knife: 'Падаючий ніж', smc: 'Smart Money'
    };
    // Формації, користь яких на історії не доведена (docs/FORMATIONS.md): сторінка показує біля них мітку
    const EXPERIMENTAL = ['trend', 'knife', 'smc'];
    const styleOf = name => STYLES[name] || STYLES.scalp;
    const paramsFor = name => { const st = styleOf(name); return { ...P, lookback: st.lookback, minHistory: st.minHistory, tf: st.tf, style: STYLES[name] ? name : 'scalp' }; };
    const tfMs = sig => (STYLES[sig && sig.style] ? STYLES[sig.style].tf : 1) * MIN;

    const mean = xs => (xs.length ? xs.reduce((s, x) => s + x, 0) / xs.length : 0);
    const maxHigh = cs => Math.max(...cs.map(c => c.high));
    const minLow = cs => Math.min(...cs.map(c => c.low));

    function atr(cs, period = P.atrPeriod) {
        const tail = cs.slice(-(period + 1));
        const tr = [];
        for (let i = 1; i < tail.length; i++) {
            tr.push(Math.max(tail[i].high - tail[i].low, Math.abs(tail[i].high - tail[i - 1].close), Math.abs(tail[i].low - tail[i - 1].close)));
        }
        return mean(tr);
    }

    function build(symbol, type, side, last, level, stop, p) {
        const entry = last.close;
        const risk = side === 'long' ? entry - stop : stop - entry;
        const maxRisk = P.maxRiskPct * Math.sqrt(p.tf);          // на старших таймфреймах свічки ширші, тож і стоп
        if (!(risk > 0) || (risk / entry) * 100 > maxRisk) return null;
        const take = side === 'long' ? entry + P.rr * risk : entry - P.rr * risk;
        const id = `${symbol}|${type}|${side}|${last.time}` + (p.style === 'scalp' ? '' : `|${p.style}`);   // id 1m-сигналів — як раніше
        const sig = { id, symbol, type, side, time: last.time, level, entry, stop, take, status: 'open', r: null };
        if (p.style !== 'scalp') sig.style = p.style;
        return sig;
    }

    const volOk = (candle, prior) => candle.quote >= P.volConfirm * mean(prior.slice(-20).map(c => c.quote));

    function breakouts(symbol, closed, a, p) {
        const n = closed.length, last = closed[n - 1], before = closed.slice(0, n - 1);
        const window = before.slice(-p.lookback), hi = maxHigh(window), lo = minLow(window);
        if (!volOk(last, before)) return [];
        if (last.close > hi) return [build(symbol, 'breakout', 'long', last, hi, hi - 0.5 * a, p)];
        if (last.close < lo) return [build(symbol, 'breakout', 'short', last, lo, lo + 0.5 * a, p)];
        return [];
    }

    // Знаходить останній пробій у вікні ретесту, який ще не провалився
    function findBrokenLevel(closed, side, p) {
        const n = closed.length;
        for (let j = n - 2; j >= Math.max(p.lookback, n - 1 - P.retestWindow); j--) {
            const window = closed.slice(j - p.lookback, j);
            const level = side === 'long' ? maxHigh(window) : minLow(window);
            const broke = side === 'long' ? closed[j].close > level : closed[j].close < level;
            if (!broke || !volOk(closed[j], closed.slice(0, j))) continue;
            const held = closed.slice(j + 1, n - 1).every(c => (side === 'long' ? c.close >= level * (1 - P.failTol) : c.close <= level * (1 + P.failTol)));
            return held ? level : null;
        }
        return null;
    }

    function retests(symbol, closed, a, p) {
        const last = closed[closed.length - 1], out = [];
        const up = findBrokenLevel(closed, 'long', p);
        if (up !== null && last.low <= up * (1 + P.retestTol) && last.close > up && last.close > last.open) {
            out.push(build(symbol, 'retest', 'long', last, up, Math.min(last.low, up) - 0.3 * a, p));
        }
        const down = findBrokenLevel(closed, 'short', p);
        if (down !== null && last.high >= down * (1 - P.retestTol) && last.close < down && last.close < last.open) {
            out.push(build(symbol, 'retest', 'short', last, down, Math.max(last.high, down) + 0.3 * a, p));
        }
        return out;
    }

    // Вікно сплеску — 5 хвилин (на 1m це 5 свічок, на 5m і 15m — одна свічка) проти 12 таких вікон перед ним
    function surges(symbol, closed, a, p) {
        const w = Math.max(1, Math.round(5 / p.tf)), n = closed.length, need = w * 13;
        if (n < need + 1) return [];
        const sum = cs => cs.reduce((s, c) => s + c.quote, 0);
        const baseline = sum(closed.slice(n - need, n - w)) / 12;
        if (!(baseline > 0)) return [];
        const spike = sum(closed.slice(-w)) / baseline, last = closed[n - 1], ref = closed[n - 1 - w];
        const movePct = (last.close / ref.close - 1) * 100;
        if (spike < P.surgeX || Math.abs(movePct) < P.surgeMovePct * Math.sqrt(p.tf)) return [];
        if (movePct > 0 && last.close > last.open) return [build(symbol, 'surge', 'long', last, ref.close, last.close - 1.5 * a, p)];
        if (movePct < 0 && last.close < last.open) return [build(symbol, 'surge', 'short', last, ref.close, last.close + 1.5 * a, p)];
        return [];
    }

    function bounces(symbol, closed, a, walls, p) {
        const last = closed[closed.length - 1], out = [];
        for (const w of walls || []) {
            if (!(w.ageMs >= P.wallMinAgeMs) || Math.abs(last.close - w.price) / last.close * 100 > P.bounceNearPct) continue;
            if (w.side === 'bid' && last.low <= w.price * (1 + P.bounceTouch) && last.close > w.price && last.close > last.open) {
                out.push(build(symbol, 'bounce', 'long', last, w.price, w.price - 0.5 * a, p));
            } else if (w.side === 'ask' && last.high >= w.price * (1 - P.bounceTouch) && last.close < w.price && last.close < last.open) {
                out.push(build(symbol, 'bounce', 'short', last, w.price, w.price + 0.5 * a, p));
            }
        }
        return out;
    }


    // ---- Дев'ять формацій поверх чотирьох базових. Пороги в ATR, тож однаково працюють на 1m, 5m і 15m ----

    // Локальні екстремуми: свічка i — вершина (дно), якщо її high (low) вищий (нижчий) за radius сусідів зліва й не нижчий (не вищий) за сусідів справа
    function pivots(cs, radius) {
        const highs = [], lows = [];
        for (let i = radius; i < cs.length - radius; i++) {
            let hi = true, lo = true;
            for (let k = i - radius; k <= i + radius; k++) {
                if (k === i) continue;
                // рівні сусіди зліва не дають другої вершини на тому самому плато
                if (k < i ? cs[k].high >= cs[i].high : cs[k].high > cs[i].high) hi = false;
                if (k < i ? cs[k].low <= cs[i].low : cs[k].low < cs[i].low) lo = false;
            }
            if (hi) highs.push(i);
            if (lo) lows.push(i);
        }
        return { highs, lows };
    }

    // Хибний пробій: попередня свічка закрилась за рівнем вікна, остання повернулась назад протилежною свічкою
    function fakeouts(symbol, closed, a, p) {
        const n = closed.length, prev = closed[n - 2], last = closed[n - 1];
        const window = closed.slice(n - 2 - p.lookback, n - 2);
        if (window.length < p.lookback) return [];
        const hi = maxHigh(window), lo = minLow(window);
        if (prev.close > hi && last.close < hi && last.close < last.open) return [build(symbol, 'fakeout', 'short', last, hi, Math.max(prev.high, last.high) + 0.3 * a, p)];
        if (prev.close < lo && last.close > lo && last.close > last.open) return [build(symbol, 'fakeout', 'long', last, lo, Math.min(prev.low, last.low) - 0.3 * a, p)];
        return [];
    }

    // Вихід із проторговки: 30 свічок у вузькому діапазоні (≤ 4 ATR), закриття за ним з обсягом
    function ranges(symbol, closed, a, p) {
        const n = closed.length, last = closed[n - 1], box = closed.slice(n - 31, n - 1);
        if (box.length < 30) return [];
        const hi = maxHigh(box), lo = minLow(box), mid = (hi + lo) / 2;
        if (hi - lo > 4 * a || !volOk(last, closed.slice(0, n - 1))) return [];
        if (last.close > hi) return [build(symbol, 'range', 'long', last, hi, mid, p)];
        if (last.close < lo) return [build(symbol, 'range', 'short', last, lo, mid, p)];
        return [];
    }

    // Імпульс: три свічки поспіль в один бік, тіло кожної ≥ 0.8 ATR, разом ≥ 3 ATR
    function impulses(symbol, closed, a, p) {
        const n = closed.length, three = closed.slice(n - 3);
        const up = three.every(c => c.close > c.open && c.close - c.open >= 0.8 * a);
        const down = three.every(c => c.close < c.open && c.open - c.close >= 0.8 * a);
        const move = three[2].close - three[0].open, last = three[2];
        if (up && move >= 3 * a) return [build(symbol, 'impulse', 'long', last, three[0].open, last.close - 1.5 * a, p)];
        if (down && -move >= 3 * a) return [build(symbol, 'impulse', 'short', last, three[0].open, last.close + 1.5 * a, p)];
        return [];
    }

    // Злам структури: ціна знижувалась (дві останні вершини нижчі одна за одну) і закрилась вище останньої вершини — і навпаки
    function structures(symbol, closed, a, p) {
        const n = closed.length, last = closed[n - 1], prev = closed[n - 2];
        const part = closed.slice(Math.max(0, n - 1 - 2 * p.lookback), n - 1);
        const { highs, lows } = pivots(part, 3);
        const out = [];
        if (highs.length >= 2 && lows.length) {
            const h1 = part[highs[highs.length - 2]].high, h2 = part[highs[highs.length - 1]].high;
            const sl = part[lows[lows.length - 1]].low;
            if (h2 < h1 && prev.close <= h2 && last.close > h2) out.push(build(symbol, 'bos', 'long', last, h2, Math.min(sl, last.low) - 0.2 * a, p));
        }
        if (lows.length >= 2 && highs.length) {
            const l1 = part[lows[lows.length - 2]].low, l2 = part[lows[lows.length - 1]].low;
            const sh = part[highs[highs.length - 1]].high;
            if (l2 > l1 && prev.close >= l2 && last.close < l2) out.push(build(symbol, 'bos', 'short', last, l2, Math.max(sh, last.high) + 0.2 * a, p));
        }
        return out;
    }

    // Подвійна вершина (дно): ціна вдруге дійшла до вершини, що стоїть не ближче за 8 свічок, і відбилась протилежною свічкою
    function doubles(symbol, closed, a, p) {
        const n = closed.length, last = closed[n - 1];
        const part = closed.slice(Math.max(0, n - 1 - p.lookback), n - 1);
        const { highs, lows } = pivots(part, 2);
        const tol = 0.3 * a, out = [];
        const top = highs.filter(i => part.length - i >= 8).map(i => part[i].high).find(h => Math.abs(last.high - h) <= tol && h >= maxHigh(part) - tol);
        if (top !== undefined && last.close < last.open && last.close < top - tol) out.push(build(symbol, 'double', 'short', last, top, Math.max(top, last.high) + 0.3 * a, p));
        const bottom = lows.filter(i => part.length - i >= 8).map(i => part[i].low).find(l => Math.abs(last.low - l) <= tol && l <= minLow(part) + tol);
        if (bottom !== undefined && last.close > last.open && last.close > bottom + tol) out.push(build(symbol, 'double', 'long', last, bottom, Math.min(bottom, last.low) - 0.3 * a, p));
        return out;
    }

    // Поглинання біля краю вікна: тіло останньої свічки повністю накриває тіло попередньої протилежної
    function engulfs(symbol, closed, a, p) {
        const n = closed.length, last = closed[n - 1], prev = closed[n - 2];
        const window = closed.slice(n - 1 - p.lookback, n - 2);
        if (window.length < p.lookback - 1) return [];
        const hi = maxHigh(window), lo = minLow(window);
        const bull = prev.close < prev.open && last.close > last.open && last.close >= prev.open && last.open <= prev.close && last.close - last.open >= 0.5 * a;
        const bear = prev.close > prev.open && last.close < last.open && last.close <= prev.close && last.open >= prev.open && last.open - last.close >= 0.5 * a;
        const low = Math.min(prev.low, last.low), high = Math.max(prev.high, last.high);
        if (bull && low <= lo + 0.3 * a) return [build(symbol, 'engulf', 'long', last, lo, low - 0.2 * a, p)];
        if (bear && high >= hi - 0.3 * a) return [build(symbol, 'engulf', 'short', last, hi, high + 0.2 * a, p)];
        return [];
    }

    // Пін-бар біля краю вікна: довга тінь (≥ 2 тіла і ≥ 60% свічки), свічка не менша за ATR
    function pins(symbol, closed, a, p) {
        const n = closed.length, last = closed[n - 1];
        const window = closed.slice(n - 1 - p.lookback, n - 1);
        if (window.length < p.lookback) return [];
        const range = last.high - last.low, body = Math.abs(last.close - last.open);
        if (range < a) return [];
        const lower = Math.min(last.open, last.close) - last.low, upper = last.high - Math.max(last.open, last.close);
        if (lower >= 2 * body && lower >= 0.6 * range && last.low <= minLow(window) + 0.3 * a) return [build(symbol, 'pin', 'long', last, minLow(window), last.low - 0.2 * a, p)];
        if (upper >= 2 * body && upper >= 0.6 * range && last.high >= maxHigh(window) - 0.3 * a) return [build(symbol, 'pin', 'short', last, maxHigh(window), last.high + 0.2 * a, p)];
        return [];
    }

    // Піджаття: 20 свічок упираються в рівний верх (≥ 3 дотики), мінімуми ростуть; закриття над верхом — і дзеркально
    function squeezes(symbol, closed, a, p) {
        const n = closed.length, last = closed[n - 1], box = closed.slice(n - 21, n - 1);
        if (box.length < 20) return [];
        const hi = maxHigh(box), lo = minLow(box), tol = 0.3 * a;
        const firstLow = minLow(box.slice(0, 7)), lastLow = minLow(box.slice(-7));
        const firstHigh = maxHigh(box.slice(0, 7)), lastHigh = maxHigh(box.slice(-7));
        const touchesTop = box.filter(c => c.high >= hi - tol).length, touchesBottom = box.filter(c => c.low <= lo + tol).length;
        if (touchesTop >= 3 && lastLow - firstLow >= a && last.close > hi) return [build(symbol, 'squeeze', 'long', last, hi, lastLow - 0.2 * a, p)];
        if (touchesBottom >= 3 && firstHigh - lastHigh >= a && last.close < lo) return [build(symbol, 'squeeze', 'short', last, lo, lastHigh + 0.2 * a, p)];
        return [];
    }

    function ema(values, period) {
        const k = 2 / (period + 1);
        let e = values.slice(0, period).reduce((s, x) => s + x, 0) / period;
        for (let i = period; i < values.length; i++) e = values[i] * k + e * (1 - k);
        return e;
    }

    // Відкат до EMA 20 у тренді: EMA20 над EMA50, п'ять свічок до того трималися над EMA20, остання торкнулась і закрилась вище
    function emaPullbacks(symbol, closed, a, p) {
        const n = closed.length;
        if (n < 55) return [];
        const closes = closed.map(c => c.close), last = closed[n - 1];
        const e20 = ema(closes, 20), e50 = ema(closes, 50), e20prev = ema(closes.slice(0, n - 5), 20);
        const before = closed.slice(n - 6, n - 1);
        if (e20 > e50 && e20 > e20prev && before.every(c => c.close > e20) && last.low <= e20 + 0.1 * a && last.close > e20 && last.close > last.open) {
            return [build(symbol, 'ema', 'long', last, e20, Math.min(last.low, e20) - 0.5 * a, p)];
        }
        if (e20 < e50 && e20 < e20prev && before.every(c => c.close < e20) && last.high >= e20 - 0.1 * a && last.close < e20 && last.close < last.open) {
            return [build(symbol, 'ema', 'short', last, e20, Math.max(last.high, e20) + 0.5 * a, p)];
        }
        return [];
    }

    // Похила лінія: пряма через ≥ 3 спадні вершини (зростаючі дна), яку жодна свічка між ними не закрила; остання свічка
    // закрилася за нею з обсягом. Пробій спадної лінії — Long, зростаючої — Short.
    function trendLines(symbol, closed, a, p) {
        const n = closed.length, last = closed[n - 1];
        if (!volOk(last, closed.slice(0, n - 1))) return [];
        const from = Math.max(0, n - 1 - 2 * p.lookback), part = closed.slice(from, n - 1), end = part.length;
        const { highs, lows } = pivots(part, 3), tol = 0.25 * a;
        const broken = (idx, side) => {
            const v = i => (side === 'long' ? part[i].high : part[i].low), sign = side === 'long' ? 1 : -1, pts = idx.slice(-8);
            for (let x = 0; x < pts.length; x++) for (let y = pts.length - 1; y > x + 1; y--) {
                const slope = (v(pts[y]) - v(pts[x])) / (pts[y] - pts[x]), at = i => v(pts[x]) + slope * (i - pts[x]);
                if (slope * sign >= 0 || pts.filter(i => i >= pts[x] && Math.abs(v(i) - at(i)) <= tol).length < 3) continue;
                let held = true;
                for (let i = pts[x]; i < end && held; i++) held = (part[i].close - at(i)) * sign <= tol;
                if (held && (last.close - at(end)) * sign > tol) return at(end);
            }
            return null;
        };
        const up = broken(highs, 'long'), down = broken(lows, 'short'), out = [];
        if (up !== null) out.push(build(symbol, 'trend', 'long', last, up, Math.min(last.low, up) - 0.5 * a, p));
        if (down !== null) out.push(build(symbol, 'trend', 'short', last, down, Math.max(last.high, down) + 0.5 * a, p));
        return out;
    }

    // Падаючий ніж: за ≤ 8 свічок ціна пройшла ≥ 5 ATR в один бік з екстремумом у двох останніх, і остання свічка
    // закрилась за протилежним краєм попередньої — вхід проти руху. ATR береться до падіння, бо воно саме його роздуває.
    function knives(symbol, closed, a, p) {
        const n = closed.length, last = closed[n - 1], prev = closed[n - 2], run = closed.slice(n - 9, n - 1);
        const calm = atr(closed.slice(0, n - 9));
        if (!(calm > 0)) return [];
        const low = Math.min(prev.low, last.low), high = Math.max(prev.high, last.high);
        if (maxHigh(run) - low >= 5 * calm && low <= minLow(run) && last.close > prev.high && last.close > last.open) return [build(symbol, 'knife', 'long', last, low, low - 0.2 * calm, p)];
        if (high - minLow(run) >= 5 * calm && high >= maxHigh(run) && last.close < prev.low && last.close < last.open) return [build(symbol, 'knife', 'short', last, high, high + 0.2 * calm, p)];
        return [];
    }

    // Smart Money: зняття ліквідності й зміна характеру. Свічка тінню зайшла за попереднє дно й закрилась над ним, а не далі
    // ніж за 10 свічок ціна закрилась вище останньої вершини, що була до зняття. Дзеркально — Short.
    function smartMoney(symbol, closed, a, p) {
        const n = closed.length, last = closed[n - 1], prev = closed[n - 2], from = Math.max(0, n - 1 - 2 * p.lookback);
        const out = [];
        for (const side of ['long', 'short']) {
            const long = side === 'long';
            for (let s = n - 2; s >= Math.max(from + 8, n - 11); s--) {
                const { highs, lows } = pivots(closed.slice(from, s), 3);
                if (!highs.length || !lows.length) continue;
                const pool = long ? closed[from + lows[lows.length - 1]].low : closed[from + highs[highs.length - 1]].high;
                const flip = long ? closed[from + highs[highs.length - 1]].high : closed[from + lows[lows.length - 1]].low;
                const c = closed[s], swept = long ? c.low < pool && c.close > pool : c.high > pool && c.close < pool;
                if (!swept) continue;
                const after = closed.slice(s, n);
                const edge = long ? minLow(after) : maxHigh(after);
                const crossed = long ? prev.close <= flip && last.close > flip : prev.close >= flip && last.close < flip;
                if (crossed && edge === (long ? c.low : c.high)) out.push(build(symbol, 'smc', side, last, flip, long ? edge - 0.2 * a : edge + 0.2 * a, p));
                break;
            }
        }
        return out;
    }

    // Формації на останній ЗАКРИТІЙ свічці (остання в масиві — та, що формується, її відкидаємо)
    // ctx.style: scalp (свічки 1m, типово) | mid (5m) | long (15m) — свічки передаються вже потрібного таймфрейму.
    // ctx.types: які формації шукати (типово всі). Плотності (bounce) — лише для скальпінгу: стіни живуть хвилини.
    const DETECTORS = { breakout: breakouts, retest: retests, surge: surges, fakeout: fakeouts, range: ranges, impulse: impulses,
        bos: structures, double: doubles, engulf: engulfs, pin: pins, squeeze: squeezes, ema: emaPullbacks,
        trend: trendLines, knife: knives, smc: smartMoney };
    function detect(symbol, candles, ctx) {
        const p = paramsFor(ctx && ctx.style);
        const closed = candles.slice(0, -1);
        if (closed.length < p.minHistory) return [];
        const a = atr(closed.slice(0, -1));
        if (!(a > 0)) return [];
        const want = ctx && Array.isArray(ctx.types) ? new Set(ctx.types) : null;
        const out = [];
        for (const [type, fn] of Object.entries(DETECTORS)) if (!want || want.has(type)) out.push(...fn(symbol, closed, a, p));
        if (p.style === 'scalp' && (!want || want.has('bounce'))) out.push(...bounces(symbol, closed, a, ctx && ctx.walls, p));
        return out.filter(Boolean);
    }

    // Додає нові сигнали без мутації: дедуп за id і cooldown на (монета, тип, бік)
    function addSignals(state, fresh) {
        let signals = state.signals.slice();
        for (const s of fresh) {
            if (signals.some(x => x.id === s.id)) continue;
            if (signals.some(x => x.symbol === s.symbol && x.type === s.type && x.side === s.side && (x.style || 'scalp') === (s.style || 'scalp')
                && Math.abs(s.time - x.time) < P.cooldownMs * tfMs(s) / MIN)) continue;
            signals.push(s);
        }
        if (signals.length > P.maxSignals) signals = signals.slice(signals.length - P.maxSignals);
        return { ...state, signals };
    }

    // Результат відкритого сигналу за закритими свічками після нього. Стоп і тейк в одній свічці = стоп (консервативно).
    // Пропуск у даних (сон пристрою, обрив зʼєднання) результат не вигадує: сигнал лишається відкритим, а коли час
    // вийшов, а шлях відновити неможливо — «unknown».
    function evaluate(sig, closedCandles, now) {
        const k = tfMs(sig) / MIN;                       // на 5m і 15m горизонт і допустимі пропуски довші в стільки ж разів
        const horizon = P.horizonMs * k;
        const after = closedCandles.filter(c => c.time > sig.time);
        const expired = now - sig.time >= horizon;
        const unresolved = () => (expired ? { status: 'unknown', r: null } : { status: 'open', r: null });
        const risk = Math.abs(sig.entry - sig.stop), reward = Math.abs(sig.take - sig.entry) / risk;
        const long = sig.side === 'long';
        let prev = sig.time, lastInside = null;
        for (const c of after) {
            if (c.time > sig.time + horizon) break;
            if (c.time - prev > (prev === sig.time ? P.coverGapMs : P.gapMs) * k) return unresolved();
            if (long ? c.low <= sig.stop : c.high >= sig.stop) return { status: 'loss', r: -1, closedAt: c.time };
            if (long ? c.high >= sig.take : c.low <= sig.take) return { status: 'win', r: reward, closedAt: c.time };
            prev = c.time; lastInside = c;
        }
        if (!expired) return { status: 'open', r: null };
        if (!lastInside || lastInside.time < sig.time + horizon - P.endTolMs * k) return { status: 'unknown', r: null };
        return { status: 'expired', r: ((long ? lastInside.close - sig.entry : sig.entry - lastInside.close) / risk), closedAt: lastInside.time };
    }

    // Свіжість даних і плотностей: після сну пристрою чи обриву старі свічки/стіни не аналізуємо
    const isFresh = (candles, now) => candles.length > 0 && now - candles[candles.length - 1].time <= P.staleMs;
    const freshWalls = (walls, now) => (walls || []).filter(w => w.updatedAt && now - w.updatedAt <= P.wallFreshMs);

    // Статистика за вікно: winrate = перемоги / (перемоги + програші); avgR — по всіх завершених із відомим результатом;
    // avgNetR — те саме після кругової комісії (feePct % позиції = feePct / ризик% у R)
    function stats(signals, windowMs, now, feePct = P.feePct) {
        const out = {};
        for (const s of signals) {
            if (now - s.time > windowMs) continue;
            const t = out[s.type] || (out[s.type] = { n: 0, open: 0, unknown: 0, wins: 0, losses: 0, expired: 0, winrate: null, avgR: null, avgNetR: null, _r: [], _net: [] });
            t.n++;
            if (s.status === 'open') t.open++;
            else if (s.status === 'unknown') t.unknown++;
            else {
                if (s.status === 'win') t.wins++; else if (s.status === 'loss') t.losses++; else t.expired++;
                if (typeof s.r === 'number') {
                    t._r.push(s.r);
                    const riskPct = Math.abs(s.entry - s.stop) / s.entry * 100;
                    if (riskPct > 0) t._net.push(s.r - feePct / riskPct);
                }
            }
        }
        for (const t of Object.values(out)) {
            t.winrate = t.wins + t.losses ? (t.wins / (t.wins + t.losses)) * 100 : null;
            t.avgR = t._r.length ? mean(t._r) : null;
            t.avgNetR = t._net.length ? mean(t._net) : null;
            delete t._r; delete t._net;
        }
        return out;
    }

    const api = { P, STYLES, NAMES, EXPERIMENTAL, detect, addSignals, evaluate, stats, isFresh, freshWalls, pivots };
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
    else root.Formations = api;
})(typeof window !== 'undefined' ? window : globalThis);
