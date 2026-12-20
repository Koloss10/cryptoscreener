// Тести логіки серверного бота Scope: node --test tests/
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { decide, normalizeBot, exitReason, pnlUsd, newLink, LINK_RE, DEFAULT_SYMBOLS } from '../supabase/functions/bot/core.mjs';
const require = createRequire(import.meta.url);
const A = require('../js/trade/assist-core.js');

const NOW = Date.UTC(2026, 11, 16, 12, 0, 0);
const sig = (o = {}) => ({ symbol: 'ETHUSDT', price: 100, chg15: 1.5, chg60: 2, spike: 3, natr5: 0.5, ...o });
const flat = (o = {}) => ({ symbol: 'BTCUSDT', price: 50000, chg15: 0.1, chg60: 0.2, spike: 1, natr5: 0.3, ...o });
const S = (o = {}) => normalizeBot({ enabled: true, symbols: ['BTCUSDT', 'ETHUSDT'], ...o }, A);

test('normalizeBot: off by default, safe symbols and bounds', () => {
    const d = normalizeBot(null, A);
    assert.equal(d.enabled, false);
    assert.deepEqual(d.symbols, DEFAULT_SYMBOLS);
    assert.equal(d.exchange, 'bybit');
    assert.equal(normalizeBot({ enabled: 'true' }, A).enabled, false);          // лише строго true
    const s = normalizeBot({ exchange: 'okx', symbols: ['eth', 'ETHUSDT', 'ethusdt', '<x>', ...Array.from({ length: 20 }, (_, i) => `C${i}USDT`)], maxOpen: 19, dailyLossPct: 50, riskPct: 40, lev: 50 }, A);
    assert.equal(s.exchange, 'bybit');
    assert.equal(s.symbols[0], 'ETHUSDT'); assert.equal(s.symbols.length, 10);
    assert.equal(s.maxOpen, 10); assert.equal(s.dailyLossPct, 10); assert.equal(s.riskPct, 5); assert.equal(s.lev, 10);
});

test('decide opens the strongest signal with a risk-sized plan', () => {
    const { actions } = decide({ settings: S(), rows: { ETHUSDT: sig(), BTCUSDT: flat() }, trades: [], now: NOW }, A);
    assert.equal(actions.length, 1);
    const o = actions[0];
    assert.equal(o.type, 'open'); assert.equal(o.symbol, 'ETHUSDT'); assert.equal(o.side, 'long');
    assert.ok(o.sl < 100 && o.tp > 100 && o.notional > 0 && o.notional <= 5000);
});

test('decide does nothing new when disabled, but still closes on stop', () => {
    const t = { symbol: 'ETHUSDT', side: 'long', entry: 100, sl: 99, tp: 102, notional: 500, opened_at: new Date(NOW - 60e3).toISOString() };
    const r = decide({ settings: S({ enabled: false }), rows: { ETHUSDT: sig({ price: 98.9 }), BTCUSDT: flat() }, trades: [t], now: NOW }, A);
    assert.deepEqual(r.actions, [{ type: 'close', symbol: 'ETHUSDT', reason: 'sl' }]);
    assert.match(r.notes[0], /вимкнено/);
    assert.deepEqual(decide({ settings: S({ enabled: false }), rows: { ETHUSDT: sig() }, trades: [], now: NOW }, A).actions, []);
});

test('decide respects max open trades, one trade per pair, busy pairs and the cooldown', () => {
    const t = { symbol: 'BTCUSDT', side: 'long', entry: 50000, sl: 49000, tp: 52000, notional: 500, opened_at: new Date(NOW).toISOString() };
    assert.deepEqual(decide({ settings: S(), rows: { ETHUSDT: sig(), BTCUSDT: flat() }, trades: [t], now: NOW }, A).actions, []);       // maxOpen 1
    assert.equal(decide({ settings: S({ maxOpen: 2 }), rows: { ETHUSDT: sig(), BTCUSDT: flat() }, trades: [t], now: NOW }, A).actions[0].symbol, 'ETHUSDT');
    assert.deepEqual(decide({ settings: S(), rows: { ETHUSDT: sig() }, trades: [], busySymbols: ['ETHUSDT'], now: NOW }, A).actions, []);
    const cool = decide({ settings: S({ cooldownMin: 15 }), rows: { ETHUSDT: sig() }, trades: [], lastOpenAt: NOW - 5 * 60e3, now: NOW }, A);
    assert.deepEqual(cool.actions, []); assert.match(cool.notes[0], /Пауза/);
    assert.equal(decide({ settings: S({ cooldownMin: 15 }), rows: { ETHUSDT: sig() }, trades: [], lastOpenAt: NOW - 20 * 60e3, now: NOW }, A).actions.length, 1);
});

test('decide stops opening after the daily loss limit (today only, UTC)', () => {
    const s = S({ deposit: 1000, dailyLossPct: 3 });
    const today = new Date(NOW - 3600e3).toISOString(), yesterday = new Date(NOW - 20 * 3600e3).toISOString();
    const hit = decide({ settings: s, rows: { ETHUSDT: sig() }, trades: [], closedToday: [{ pnl: -20, closed_at: today }, { pnl: -15, closed_at: today }], now: NOW }, A);
    assert.deepEqual(hit.actions, []); assert.match(hit.notes[0], /Денний ліміт/);
    assert.equal(decide({ settings: s, rows: { ETHUSDT: sig() }, trades: [], closedToday: [{ pnl: -35, closed_at: yesterday }], now: NOW }, A).actions.length, 1);
});

test('exitReason: stop, take and time for long and short', () => {
    const L = { side: 'long', sl: 99, tp: 102, opened_at: new Date(NOW - 3600e3).toISOString() };
    assert.equal(exitReason(L, 98.5, NOW, 24), 'sl');
    assert.equal(exitReason(L, 102.1, NOW, 24), 'tp');
    assert.equal(exitReason(L, 100, NOW, 24), null);
    assert.equal(exitReason(L, 100, NOW + 30 * 3600e3, 24), 'time');
    const Sh = { side: 'short', sl: 101, tp: 98 };
    assert.equal(exitReason(Sh, 101.2, NOW, 24), 'sl');
    assert.equal(exitReason(Sh, 97.9, NOW, 24), 'tp');
    assert.equal(exitReason(Sh, null, NOW, 24), null);
});

test('pnlUsd and links', () => {
    assert.equal(pnlUsd({ side: 'long', entry: 100, notional: 500 }, 102), 10);
    assert.equal(pnlUsd({ side: 'short', entry: 100, notional: 500 }, 102), -10);
    assert.equal(pnlUsd({ side: 'long', entry: 0, notional: 500 }, 102), 0);
    assert.match(newLink(), LINK_RE);
    assert.equal(newLink(n => new Uint8Array(n).fill(255)), 'cb' + 'ff'.repeat(10));
});

// ---- Пауза на просадці (19.12) ----
import { drawdownUsd, ddLimitHit } from '../supabase/functions/bot/core.mjs';

test('drawdownUsd: drop of cumulative closed P&L from its peak, in closing order', () => {
    const at = m => new Date(NOW + m * 60e3).toISOString();
    assert.equal(drawdownUsd([]), 0);
    assert.equal(drawdownUsd([{ pnl: 5, closed_at: at(1) }, { pnl: 3, closed_at: at(2) }]), 0);
    // +10, −4, −8, +2 → пік 10, мінімум −2 → просадка 12, зараз 10 від піку
    const rows = [{ pnl: -8, closed_at: at(3) }, { pnl: 10, closed_at: at(1) }, { pnl: 2, closed_at: at(4) }, { pnl: -4, closed_at: at(2) }];
    assert.equal(drawdownUsd(rows), 10);
    // збиток з самого початку теж просадка (пік = 0)
    assert.equal(drawdownUsd([{ pnl: -3, closed_at: at(1) }, { pnl: null, closed_at: at(2) }]), 3);
});

test('ddLimitHit: pause when the drop reaches ddPausePct of the deposit; bounds of the setting', () => {
    const s = S({ deposit: 1000, ddPausePct: 5 });
    assert.equal(s.ddPausePct, 5);
    assert.equal(ddLimitHit([{ pnl: -49, closed_at: new Date(NOW).toISOString() }], s), false);
    assert.equal(ddLimitHit([{ pnl: -50, closed_at: new Date(NOW).toISOString() }], s), true);
    assert.equal(normalizeBot({}, A).ddPausePct, 10);
    assert.equal(normalizeBot({ ddPausePct: 0.1 }, A).ddPausePct, 2);
    assert.equal(normalizeBot({ ddPausePct: 99 }, A).ddPausePct, 50);
});
