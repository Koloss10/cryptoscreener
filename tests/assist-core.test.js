// Юніт-тести ядра торгового помічника: node --test tests/
const test = require('node:test');
const assert = require('node:assert/strict');
const A = require('../js/trade/assist-core.js');
const TC = require('../js/trade/trade-core.js');

test('order limits match trade-core.js', () => {
    assert.equal(A.ORDER.minNotional, TC.LIMITS.minNotional);
    assert.equal(A.ORDER.maxNotional, TC.LIMITS.maxNotional);
    assert.equal(A.BOUNDS.lev[1], TC.LIMITS.maxLeverage);
});

test('signalFor: a strong 15m move with a volume spike in the hourly direction gives a side', () => {
    const up = A.signalFor({ chg15: 1.8, chg60: 2.5, spike: 3.2, natr5: 0.6 });
    assert.equal(up.side, 'long'); assert.ok(up.score > 0);
    const dn = A.signalFor({ chg15: -1.4, chg60: -0.3, spike: 2.4, natr5: 0.6 });
    assert.equal(dn.side, 'short');
});

test('signalFor: no side when the move is small, volume is quiet, the hour disagrees, or NATR is missing', () => {
    assert.equal(A.signalFor({ chg15: 0.4, chg60: 1, spike: 5, natr5: 0.5 }).side, null);
    assert.equal(A.signalFor({ chg15: 2, chg60: 1, spike: 1.2, natr5: 0.5 }).side, null);
    assert.equal(A.signalFor({ chg15: 2, chg60: -1, spike: 4, natr5: 0.5 }).side, null);
    assert.equal(A.signalFor({ chg15: 2, chg60: 1, spike: 4, natr5: null }).side, null);
    const empty = A.signalFor({});
    assert.equal(empty.side, null); assert.match(empty.reasons[0], /Замало даних/);
});

test('planTrade: stop from NATR, take from R:R, size from risk', () => {
    const p = A.planTrade({ side: 'long', price: 100, natr: 1, settings: { deposit: 1000, riskPct: 1, slNatr: 2, rr: 2, lev: 5 } });
    assert.ok(Math.abs(p.sl - 98) < 1e-9);          // 2% нижче
    assert.ok(Math.abs(p.tp - 104) < 1e-9);         // 4% вище
    assert.equal(p.notional, 500);                  // 10 USDT ризику / 2%
    assert.ok(Math.abs(p.riskUsd - 10) < 1e-9);
    assert.equal(p.lev, 5);
    const s = A.planTrade({ side: 'short', price: 100, natr: 1, settings: { slNatr: 2, rr: 2 } });
    assert.ok(s.sl > 100 && s.tp < 100);
});

test('planTrade caps the size by deposit × leverage and by the Scope order limit, and warns', () => {
    const p = A.planTrade({ side: 'long', price: 50, natr: 0.1, settings: { deposit: 1000, riskPct: 2, slNatr: 1, lev: 3 } });
    assert.equal(p.notional, 3000);
    assert.match(p.warnings[0], /обмежена до 3000/);
    const big = A.planTrade({ side: 'long', price: 50, natr: 0.1, settings: { deposit: 100000, riskPct: 2, slNatr: 1, lev: 10 } });
    assert.equal(big.notional, 5000);
    assert.ok(big.riskUsd < 100000 * 0.02);
});

test('planTrade refuses bad input and too small orders', () => {
    assert.equal(A.planTrade({ side: 'long', price: 0, natr: 1 }), null);
    assert.equal(A.planTrade({ side: 'up', price: 10, natr: 1 }), null);
    assert.equal(A.planTrade({ side: 'long', price: 10, natr: null }), null);
    const tiny = A.planTrade({ side: 'long', price: 10, natr: 4, settings: { deposit: 10, riskPct: 0.1, slNatr: 5 } });
    assert.equal(tiny.notional, 0); assert.match(tiny.warnings[0], /мінімум/);
});

test('normalizeSettings clamps values and repairs junk', () => {
    const s = A.normalizeSettings({ deposit: '-5', riskPct: 50, lev: 2.6, rr: 'x' });
    assert.equal(s.deposit, 10); assert.equal(s.riskPct, 5); assert.equal(s.lev, 3); assert.equal(s.rr, A.DEFAULTS.rr);
    assert.deepEqual(A.normalizeSettings(null), A.normalizeSettings({}));
});
