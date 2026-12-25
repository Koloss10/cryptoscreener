// Логіка серверного бота Scope без мережі й бази: налаштування, рішення «відкрити / закрити», межі ризику.
// Сигнал і план угоди — ті самі, що й у «Торговому помічнику» (assist-core.js, копія поруч), передаються як A.
// Тести: tests/bot-core.test.mjs.
//
// Правила безпеки:
// - Бот вимкнений за замовчуванням (enabled = false); вимкнений бот не відкриває нових угод, але супроводжує відкриті до стопа/тейку.
// - Не більше maxOpen угод одночасно, одна угода на пару, пауза cooldownMin після кожного входу.
// - Денний збиток ≥ dailyLossPct % депозиту → нових угод до кінця доби (UTC) немає.
// - Угода, що висить довше maxHoldH годин, закривається.
// - Просадка закритих угод від піку ≥ ddPausePct % депозиту → бот на паузі (нових угод немає), поки власник не натисне «Відновити».

import { normalizeGuards } from './guards.mjs';

export const SYMBOLS_MAX = 10;
export const DEFAULT_SYMBOLS = ['BTCUSDT', 'ETHUSDT', 'SOLUSDT'];
export const EXCHANGES = ['bybit', 'binance'];
const BOUNDS = { maxOpen: [1, 10], dailyLossPct: [0.5, 10], cooldownMin: [1, 240], maxHoldH: [1, 72], ddPausePct: [2, 50] };
const DEFAULTS = { maxOpen: 1, dailyLossPct: 3, cooldownMin: 15, maxHoldH: 24, ddPausePct: 10 };
const SYM = /^[A-Z0-9]{2,20}USDT$/;

const num = v => (typeof v === 'number' && Number.isFinite(v) ? v : typeof v === 'string' && v.trim() !== '' && Number.isFinite(+v) ? +v : null);
const clamp = (v, [lo, hi]) => Math.min(hi, Math.max(lo, v));

// Налаштування бота з бази або форми. Усе невідоме чи зіпсоване → безпечне значення; enabled лише строго true.
export function normalizeBot(raw, A) {
    const o = raw && typeof raw === 'object' ? raw : {};
    const symbols = Array.isArray(o.symbols)
        ? [...new Set(o.symbols.map(s => String(s).toUpperCase().trim()).filter(s => SYM.test(s)))].slice(0, SYMBOLS_MAX)
        : [];
    const out = {
        enabled: o.enabled === true,
        exchange: EXCHANGES.includes(o.exchange) ? o.exchange : 'bybit',
        symbols: symbols.length ? symbols : DEFAULT_SYMBOLS.slice(),
        ...A.normalizeSettings(o),
        ...normalizeGuards(o)
    };
    for (const k of Object.keys(BOUNDS)) { const v = num(o[k]); out[k] = v === null ? DEFAULTS[k] : clamp(v, BOUNDS[k]); }
    out.maxOpen = Math.round(out.maxOpen);
    return out;
}

// Ідентифікатор ордера бота: «cb» + 20 hex (Scope руками використовує «cs»)
export function newLink(rand) {
    const bytes = rand ? rand(10) : Array.from({ length: 10 }, () => Math.floor(Math.random() * 256));
    return 'cb' + Array.from(bytes, b => (b & 255).toString(16).padStart(2, '0')).join('');
}
export const LINK_RE = /^cb[0-9a-f]{20}$/;

// Прибуток угоди у USDT за ціною виходу (без комісій)
export function pnlUsd(t, exit) {
    if (!(t.entry > 0) || !(exit > 0) || !(t.notional > 0)) return 0;
    const ch = (exit - t.entry) / t.entry;
    return t.notional * (t.side === 'short' ? -ch : ch);
}

// Причина закрити угоду за поточною ціною або null
export function exitReason(t, price, now, maxHoldH) {
    if (!(price > 0)) return null;
    const long = t.side !== 'short';
    if (t.sl > 0 && (long ? price <= t.sl : price >= t.sl)) return 'sl';
    if (t.tp > 0 && (long ? price >= t.tp : price <= t.tp)) return 'tp';
    if (t.opened_at && now - Date.parse(t.opened_at) > maxHoldH * 3600e3) return 'time';
    return null;
}

const dayStart = now => { const d = new Date(now); d.setUTCHours(0, 0, 0, 0); return d.getTime(); };

// Рішення одного запуску для одного користувача.
// input: { settings (normalizeBot), rows: { SYMBOL: рядок Metrics.buildRow }, trades: відкриті угоди бота
//          [{ symbol, side, entry, sl, tp, notional, opened_at }], closedToday: [{ pnl, closed_at }], lastOpenAt (мс | null), now (мс),
//          busySymbols: пари з іншими позиціями на біржі, coinBlock(sym) → причина | null, marginLeft: вільна маржа (USDT) }
// Повертає { actions: [{ type: 'close', symbol, reason } | { type: 'open', symbol, side, notional, lev, sl, tp, score }], notes: [текст] }
export function decide(input, A) {
    const s = input.settings, now = input.now;
    const rows = input.rows || {}, trades = input.trades || [];
    const actions = [], notes = [];

    for (const t of trades) {
        const r = rows[t.symbol];
        const why = exitReason(t, r && r.price, now, s.maxHoldH);
        if (why) actions.push({ type: 'close', symbol: t.symbol, reason: why });
    }
    const stillOpen = trades.length - actions.length;

    if (!s.enabled) { notes.push('Бот вимкнено: нові угоди не відкриваються.'); return { actions, notes }; }
    if (stillOpen >= s.maxOpen) { notes.push(`Відкрито ${stillOpen} з ${s.maxOpen} угод.`); return { actions, notes }; }
    if (input.lastOpenAt && now - input.lastOpenAt < s.cooldownMin * 60e3) { notes.push('Пауза після попереднього входу.'); return { actions, notes }; }
    const lossToday = -(input.closedToday || []).filter(c => !c.closed_at || Date.parse(c.closed_at) >= dayStart(now)).reduce((a, c) => a + (num(c.pnl) || 0), 0);
    if (lossToday >= s.deposit * s.dailyLossPct / 100) { notes.push(`Денний ліміт збитку ${s.dailyLossPct}% досягнуто: нових угод до кінця доби немає.`); return { actions, notes }; }

    const busy = new Set([...trades.map(t => t.symbol), ...(input.busySymbols || [])]);   // і пари з позицією на біржі, відкритою не ботом
    let best = null;
    for (const sym of s.symbols) {
        if (busy.has(sym)) continue;
        const cb = input.coinBlock ? input.coinBlock(sym) : null;
        if (cb) { notes.push(`${sym}: ${cb}.`); continue; }
        const r = rows[sym];
        if (!r) continue;
        const sig = A.signalFor(r, { minMove15: A.DEFAULTS.minMove15, minSpike: A.DEFAULTS.minSpike });
        if (!sig.side) continue;
        const plan = A.planTrade({ side: sig.side, price: r.price, natr: r.natr5, settings: s });
        if (!plan || !(plan.notional > 0)) continue;
        if (input.marginLeft !== undefined && plan.notional / Math.max(1, plan.lev || 1) > input.marginLeft) { notes.push(`${sym}: сигнал пропущено — не вистачає маржі до стелі (вільно ${input.marginLeft.toFixed(0)} USDT).`); continue; }
        if (!best || sig.score > best.score) best = { type: 'open', symbol: sym, side: sig.side, notional: plan.notional, lev: plan.lev, sl: plan.sl, tp: plan.tp, score: sig.score };
    }
    if (best) actions.push(best); else notes.push('Сигналу немає.');
    return { actions, notes };
}

// Просадка закритих угод, USDT: наскільки сукупний результат (у порядку закриття) зараз нижчий за свій пік (пік не менший за 0)
export function drawdownUsd(closed) {
    const rows = (closed || []).filter(c => c && c.closed_at).slice().sort((a, b) => Date.parse(a.closed_at) - Date.parse(b.closed_at));
    let sum = 0, peak = 0;
    for (const c of rows) { sum += num(c.pnl) || 0; if (sum > peak) peak = sum; }
    return Math.max(0, peak - sum);
}

// Чи досягнуто межі просадки для паузи (налаштування з normalizeBot)
export const ddLimitHit = (closed, s) => drawdownUsd(closed) >= s.deposit * s.ddPausePct / 100;

// «Закрити зараз»: закрити позицію ринком і переконатися, що її немає. left — що лишилось (частково або біржа ще не оновила) → повторити
export async function closeFully(ex, deps, symbol) {
    const f = await deps.closePosition(ex, symbol, newLink(deps.rand));       // reduceOnly: повтор не відкриє нової позиції
    const left = (await ex.positions(symbol)).find(p => p.symbol === symbol && p.amt !== 0);
    return { f, left: left ? Math.abs(left.amt) : 0 };
}
// Власник зупинив бота або стратегію, поки тривав запуск: база не дала записати угоду, ордер не надсилали (bot_trade_guard)
export const isStopped = e => /bot stopped/.test(String((e && e.message) || ''));
