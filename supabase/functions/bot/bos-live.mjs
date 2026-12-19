// Стратегія «Злам структури» наживо (серверний бот Scope, лише Bybit Demo). Чиста логіка без мережі й бази:
// що підтримується наживо, вибір монет, свічки, сигнал, частини тейків, ведення угоди по закритих свічках.
// Рушій і конструктор — побайтні копії js/trade/bos-core.js і bos-config.js (передаються як B і BC).
// Тести: tests/bot-bos-live.test.mjs.
//
// Правила:
// - Вмикається лише строго bos.live === true (зберігається через bot_save з 2FA) і лише при увімкненому боті.
// - Усе, чого сервер не вміє, — без входів, причина в журналі (last_note). Відкриті угоди однаково супроводжуються.
// - Сума угоди в $, не більше BOS_MAX_USD незалежно від налаштувань.
// - Модель (bos-core tradeStep по закритих свічках) вирішує, біржа виконує: стоп позиції на біржі = стоп моделі,
//   тейки — лімітні reduceOnly з ідентифікаторами <link>t<k> (повтор → 110072, тобто вже стоїть).

export const BOS_MAX_USD = 100;          // стеля суми однієї угоди, USDT
export const BOS_WINDOW = 2000;          // хвилинних свічок у вікні (перевірено на історії: сигнали ті самі, що й на повній)
export const BOS_UNIVERSE = 10;          // монет на запуск (вибір з усього ринку за фільтрами стратегії)
export const LIVE_TFS = [1, 5, 15];      // ТФ рівнів, для яких вікна досить (1 год і 4 год потребують кількох діб історії)
export const BOS_HOLD_MIN = BOS_WINDOW - 120;   // угода не довша за вікно: інакше свічка входу випадає й модель сліпне

const MIN = 60e3;

// Чому стратегію не можна запускати наживо (порожньо — можна). eng — BC.toEngine(cfg).
export function liveIssues(eng, exchange) {
    const out = [];
    if (exchange !== 'bybit') out.push('стратегія торгує лише на Bybit Demo — виберіть Bybit у налаштуваннях бота');
    if (eng.size !== 'usd') out.push('сума угоди має бути в $ (не % балансу)');
    if (eng.opt.entry !== 'approach' && eng.opt.entry !== 'break') out.push('вхід на ретесті й реакції поки лише на історії');
    if (eng.opt.volX > 0) out.push('фільтр обсягу свічки поки лише на історії');
    if (eng.opt.levelTfs.some(tf => !LIVE_TFS.includes(tf))) out.push('рівні з графіків 1 год і 4 год поки лише на історії');
    return out;
}

// Монети запуску: одна вибрана або до BOS_UNIVERSE з усього ринку — обіг у межах фільтра, без чорного списку й TradFi,
// найбільший діапазон ціни за добу першими (найближче до фільтра NATR, який рушій перевірить за свічками)
export function pickUniverse(tickers, eng, TRADFI) {
    if (eng.coin) return [eng.coin];
    const tf = new Set(TRADFI), bl = new Set(eng.bl), o = eng.opt;
    return (tickers || [])
        .filter(t => /^[A-Z0-9]{2,20}USDT$/.test(t.symbol) && !bl.has(t.symbol) && (eng.tradfi || !tf.has(t.symbol)))
        .map(t => ({ s: t.symbol, vol: +t.turnover24h, rng: (+t.highPrice24h - +t.lowPrice24h) / +t.lowPrice24h }))
        .filter(t => t.vol >= o.minVol24 && t.vol <= o.maxVol24 && t.rng > 0)
        .sort((a, b) => b.rng - a.rng || (a.s < b.s ? -1 : 1))
        .slice(0, BOS_UNIVERSE).map(t => t.s);
}

// Свічки Bybit v5 ([start, open, high, low, close, volume, turnover], будь-який порядок, можна кілька сторінок) →
// масиви рушія: t — хвилини Unix, v — обіг у $. Свічка, що ще формується (start + 1 хв > now), відкидається.
export function toColumns(list, now) {
    const seen = new Set();
    const rows = (list || []).map(k => [+k[0], +k[1], +k[2], +k[3], +k[4], +k[6]])
        .filter(r => Number.isFinite(r[0]) && r[4] > 0 && r[0] + MIN <= now && !seen.has(r[0]) && seen.add(r[0]))
        .sort((a, b) => a[0] - b[0]);
    const n = rows.length, c = { t: new Float64Array(n), o: new Float64Array(n), h: new Float64Array(n), l: new Float64Array(n), c: new Float64Array(n), v: new Float64Array(n) };
    rows.forEach((r, i) => { c.t[i] = r[0] / MIN; c.o[i] = r[1]; c.h[i] = r[2]; c.l[i] = r[3]; c.c[i] = r[4]; c.v[i] = r[5]; });
    return c;
}

// Угоди бота «Злам структури» на монеті → стан для liveSignal (пауза, минулий вхід, серія стопів)
export function tradeCtx(rows) {
    return (rows || []).filter(r => r.plan && r.status !== 'failed').map(r => ({
        t: r.plan.t, p: r.plan.entry,
        tx: r.status === 'closed' ? Math.floor(Date.parse(r.closed_at) / MIN) : null,
        ret: r.status === 'closed' && r.notional > 0 ? (+r.pnl || 0) / r.notional * 100 : 0,
    }));
}

// Пауза після серії стопів (як portfolio у рушії): lossN збиткових угод за lossWin хв → без входів lossPause хв
export function seriesPausedUntil(closed, pf) {
    const losses = [];
    let until = -Infinity;
    for (const x of closed.filter(x => x.tx !== null).sort((a, b) => a.tx - b.tx)) {
        if (!(x.ret < 0)) continue;
        losses.push(x.tx);
        while (losses.length && losses[0] < x.tx - pf.lossWin) losses.shift();
        if (losses.length >= pf.lossN) { until = x.tx + pf.lossPause; losses.length = 0; }
    }
    return until;
}

// Сигнал на останній закритій свічці + перевірка поточної ціни. Повертає { plan } або { skip: причина } або null.
export function entryFor(B, c, eng, ctx, price) {
    const p = B.liveSignal(c, eng.opt, ctx);
    if (!p) return null;
    const d = p.dir, t = c.t[p.i];
    if (!(price > 0)) return { skip: 'немає ціни' };
    if ((price - p.stop) * d <= 0) return { skip: 'ціна вже за стопом' };
    if ((p.takes[0] - price) * d <= 0) return { skip: 'ціна вже за першим тейком' };
    return { plan: { v: 1, t, sig: t, dir: d, entry: p.entry, stop: p.stop, target: p.target, takes: p.takes, level: p.level, cas: p.cas, natr: p.natr, u: p.u } };
}

const floorStep = (v, step) => (step > 0 ? Math.floor(v / step + 1e-9) * step : v);
const fix = v => +(+v).toPrecision(12);
export const roundTick = (v, tick) => (tick > 0 ? fix(Math.round(v / tick) * tick) : v);

// Частини тейків: накопичувально за кроком кількості; частина менша за мінімум переходить у наступну.
// Повертає [{ k, qty, px }] (k — номер тейка моделі, ціна — за кроком ціни).
export function takeLegs(qty, plan, shares, F) {
    const out = [];
    let cum = 0, placed = 0;
    for (let k = 0; k < plan.takes.length; k++) {
        cum += shares[k] || 0;
        const want = Math.min(floorStep(qty * Math.min(1, cum + 1e-12), F.step), floorStep(qty, F.step));
        const leg = fix(want - placed);
        if (leg >= Math.max(F.minQty, F.step) && leg > 0) { out.push({ k, qty: leg, px: roundTick(plan.takes[k], F.tick) }); placed = fix(placed + leg); }
    }
    return out;
}
export const legLink = (link, k) => `${link}t${k}`;
export const exitLink = link => `${link}x`;

// Ведення угоди: кожна нова закрита свічка — рівно один раз (plan.last — час останньої обробленої).
// Повертає { plan (новий), done, reason } — reason моделі: stop/be/trail/step/box/takes/fake/timer/obstacle або 'hold'.
export function manage(B, c, plan, eng, nowMin) {
    const opt = Object.assign({}, B.DEFAULTS, eng.opt);
    const i = c.t.indexOf(plan.t);
    if (nowMin - plan.t > BOS_HOLD_MIN) return { plan, done: true, reason: 'hold' };
    if (i < 0) return { plan, done: false, reason: null };                 // свічки входу ще немає у вікні (запізнення біржі)
    const p = { i, dir: plan.dir, entry: plan.entry, stop: plan.stop, target: plan.target, takes: plan.takes, level: plan.level, cas: plan.cas, natr: plan.natr, u: plan.u };
    const ts = B.openTrade(p, opt);
    if (plan.ts) Object.assign(ts, plan.ts);
    let reason = null;
    for (let j = i; j < c.t.length; j++) {
        if (plan.last != null && c.t[j] <= plan.last) continue;
        if (B.tradeStep(ts, c, j, opt)) { reason = ts.reason; break; }
    }
    const last = c.t.length ? c.t[reason ? ts.exitI : c.t.length - 1] : plan.last;
    const next = { ...plan, last: Math.max(plan.last ?? -Infinity, last), ts: { left: ts.left, pnl: ts.pnl, fills: ts.fills, stop: ts.stop, kind: ts.kind, best: ts.best, ob: ts.ob } };
    return { plan: next, done: !!reason, reason };
}

export const REASON_UA = { stop: 'стоп', be: 'беззбиток', trail: 'трейлінг', step: 'стоп за сіткою', box: 'стоп за боковиком',
    takes: 'усі тейки', fake: 'аварійний вихід', timer: 'таймер', obstacle: 'перешкода', hold: 'надто довга угода' };
