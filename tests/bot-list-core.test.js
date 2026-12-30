// Кілька ботів на сторінці: підсумки, спільні ліміти, назви, підказки (js/trade/bot-list-core.js): node --test tests/
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const L = require('../js/trade/bot-list-core.js');

const NOW = Date.UTC(2026, 11, 30, 10), at = h => new Date(NOW - h * 3600e3).toISOString();
const closed = (bot_id, pnl, h) => ({ bot_id, status: 'closed', pnl, closed_at: at(h) });
const bots = [{ bot_id: 1, name: 'Бот 1', enabled: true, settings: { deposit: 1000 } }, { bot_id: 2, name: 'Бот 2', enabled: true, settings: { deposit: '500' } }, { bot_id: 3, name: 'Я', enabled: false, settings: { deposit: 10 } }];

test('підсумок кожного бота: без результату в суму не входить, невдалі входи не рахуються', () => {
    const s = L.byBot([closed(1, -2, 1), closed(1, '3.5', 2), closed(1, null, 1), { bot_id: 1, status: 'opening' }, { bot_id: 2, status: 'open' }, { bot_id: 2, status: 'failed' }]);
    assert.deepEqual(s, { 1: { open: 1, n: 3, pnl: 1.5, unknown: 1 }, 2: { open: 1, n: 0, pnl: 0, unknown: 0 } }); assert.deepEqual(L.byBot(null), {});
});
test('рахунок: сьогодні — з 00:00 UTC, стоп від найменшого депозиту серед увімкнених', () => {
    const t = L.total(bots, [closed(1, -10, 1), closed(2, -5, 9.9), closed(1, -99, 10.1), { status: 'open' }], null, NOW);
    assert.deepEqual(t, { open: 1, room: 3, pct: 3, today: -15, limit: 15, full: false, stopped: true });
    assert.equal(L.total(bots, [closed(1, -14.9, 1)], null, NOW).stopped, false);
    const off = L.total([bots[2]], [closed(1, -99, 1)], { max_open: 1, loss_pct: 5 }, NOW);
    assert.equal(off.limit, null); assert.equal(off.stopped, false);
});
test('назва копії — перша вільна; чому не можна прибрати', () => {
    assert.equal(L.nextName([bots[0]]), 'Бот 2'); assert.equal(L.nextName(bots), 'Бот 3');
    assert.match(L.keep(bots[2], [bots[2]], null), /єдиний/); assert.match(L.keep(bots[0], bots, null), /зупиніть/);
    assert.match(L.keep(bots[2], bots, { open: 1 }), /закриття/); assert.equal(L.keep(bots[2], bots, { open: 0 }), '');
});
test('кожна відмова бази має зрозумілий текст', () => {
    const sql = fs.readFileSync(path.join(__dirname, '../supabase/migrations/20261230020000_bots.sql'), 'utf8');
    const other = ['bot stopped', 'bot account full', 'not authenticated', 'mfa required', 'bad settings', 'bad strategy'];
    for (const [, m] of sql.matchAll(/raise exception '([^']+)'/g)) if (!other.includes(m)) assert.ok(L.errText(m), m);
    assert.equal(L.errText('інше'), '');
});
