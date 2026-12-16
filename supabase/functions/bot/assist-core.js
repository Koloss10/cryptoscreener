// Чисте ядро «Торгового помічника» Scope: сигнал з метрик скрінера і план угоди (напрям, стоп, тейк, сума за ризиком).
// Без DOM і мережі; сам нічого не торгує. План лише заповнює форму у «Торгівлі», ордер надсилає людина (з 2FA і підтвердженням).
// Сигнал — простий імпульс із підтвердженням обсягом; НЕ перевірений на історії, тому завжди показується з цією позначкою.
// Тести: tests/assist-core.test.js.
(function (root) {
    'use strict';

    const DEFAULTS = { deposit: 1000, riskPct: 1, slNatr: 1.5, rr: 2, lev: 3, minMove15: 1, minSpike: 2 };
    const BOUNDS = { deposit: [10, 1e6], riskPct: [0.1, 5], slNatr: [0.5, 5], rr: [0.5, 10], lev: [1, 10] };
    const ORDER = { minNotional: 5, maxNotional: 5000 };     // ті самі межі, що й у trade-core.js (LIMITS)

    const num = v => (typeof v === 'number' && Number.isFinite(v) ? v : null);
    const clamp = (v, [lo, hi]) => Math.min(hi, Math.max(lo, v));

    function normalizeSettings(raw) {
        const o = raw && typeof raw === 'object' ? raw : {};
        const out = {};
        for (const k of Object.keys(BOUNDS)) {
            const v = num(typeof o[k] === 'string' ? parseFloat(o[k]) : o[k]);
            out[k] = v === null ? DEFAULTS[k] : clamp(v, BOUNDS[k]);
        }
        out.lev = Math.round(out.lev);
        return out;
    }

    // Сигнал з рядка скрінера (Metrics.buildRow): рух за 15 хв ≥ minMove15 % у бік 1-годинного руху й сплеск обсягу ≥ minSpike.
    // Повертає { side: 'long' | 'short' | null, reasons: [текст], score }.
    function signalFor(row, opts) {
        const o = { ...DEFAULTS, ...(opts || {}) };
        const r = row || {};
        const m15 = num(r.chg15), m60 = num(r.chg60), spike = num(r.spike), natr = num(r.natr5);
        const reasons = [];
        if (m15 === null || spike === null) return { side: null, reasons: ['Замало даних: потік ще збирає свічки.'], score: 0 };
        const dir = m15 > 0 ? 'long' : m15 < 0 ? 'short' : null;
        const strong = Math.abs(m15) >= o.minMove15;
        const volOk = spike >= o.minSpike;
        const trendOk = m60 === null || (dir === 'long' ? m60 >= 0 : m60 <= 0);
        reasons.push(`Рух за 15 хв ${m15 >= 0 ? '+' : ''}${m15.toFixed(2)}% (поріг ${o.minMove15}%)${strong ? '' : ' — замало'}`);
        reasons.push(`Сплеск обсягу ×${spike.toFixed(1)} (поріг ×${o.minSpike})${volOk ? '' : ' — замало'}`);
        if (m60 !== null) reasons.push(`Рух за 1 год ${m60 >= 0 ? '+' : ''}${m60.toFixed(2)}%${trendOk ? ' — у той самий бік' : ' — проти руху'}`);
        if (natr === null || natr <= 0) reasons.push('Немає NATR: стоп не порахувати.');
        const ok = dir && strong && volOk && trendOk && natr !== null && natr > 0;
        const score = ok ? Math.min(100, Math.round(Math.abs(m15) / o.minMove15 * 25 + spike / o.minSpike * 25)) : 0;
        return { side: ok ? dir : null, reasons, score };
    }

    // План угоди: стоп = NATR × slNatr від ціни, тейк = стоп × rr; сума ордера така, щоб збиток до стопа ≈ riskPct % депозиту,
    // але в межах ордера Scope (5…5000 USDT) і депозит × плече.
    function planTrade(input) {
        const i = input || {};
        const s = normalizeSettings(i.settings);
        const price = num(i.price), natr = num(i.natr);
        const side = i.side === 'short' ? 'short' : i.side === 'long' ? 'long' : null;
        if (!side || price === null || price <= 0 || natr === null || natr <= 0) return null;
        const slPct = natr * s.slNatr;                         // відстань до стопа, %
        const sign = side === 'long' ? 1 : -1;
        const sl = price * (1 - sign * slPct / 100);
        const tp = price * (1 + sign * slPct * s.rr / 100);
        const riskUsd = s.deposit * s.riskPct / 100;
        const warnings = [];
        let notional = riskUsd / (slPct / 100);
        const cap = Math.min(ORDER.maxNotional, s.deposit * s.lev);
        if (notional > cap) { notional = cap; warnings.push(`Сума обмежена до ${cap.toFixed(0)} USDT (депозит × плече або межа ордера Scope): ризик буде меншим за ${s.riskPct}%.`); }
        if (notional < ORDER.minNotional) return { side, price, sl, tp, slPct, notional: 0, lev: s.lev, riskUsd: 0, warnings: [`Сума менша за мінімум ордера ${ORDER.minNotional} USDT: збільште депозит або ризик.`] };
        notional = Math.floor(notional);
        if (slPct > 8) warnings.push(`Стоп далеко: ${slPct.toFixed(1)}% від ціни.`);
        return { side, price, sl, tp, slPct, notional, lev: s.lev, riskUsd: notional * slPct / 100, warnings };
    }

    const api = { DEFAULTS, BOUNDS, ORDER, normalizeSettings, signalFor, planTrade };
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
    else root.AssistCore = api;
})(typeof window !== 'undefined' ? window : globalThis);
