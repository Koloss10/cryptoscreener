// Серверний збирач → формат сторінки: node --test tests/market-core.test.js
const test = require('node:test');
const assert = require('node:assert/strict');
const M = require('../js/shell/market-core.js');
const F = require('../js/formations/formations.js');

const NOW = 1_800_000_000_000;
const wall = { symbol: 'BTCUSDT', side: 'bid', price: 100, qty: 5, usd: 500, ratio: 9, distPct: 0.4, eatMin: 2, firstSeen: NOW - 7200000, seenAt: NOW - 30000 };

test('walls: вік рахується від першої появи, глибина — з cover, зіпсовані записи відкидаються', () => {
    const [w, ...rest] = M.walls({ walls: [wall, { ...wall, side: 'x' }, { ...wall, usd: '5' }, null], cover: { BTCUSDT: [0.5, 0.7] } }, NOW);
    assert.equal(rest.length, 0);
    assert.equal(w.ageMs, 7200000); assert.equal(w.updatedAt, NOW - 30000);
    assert.deepEqual(w.coverage, { bidPct: 0.5, askPct: 0.7 });
    assert.equal(M.walls({ walls: [wall] }, NOW)[0].coverage, null);
    assert.deepEqual(M.walls(null, NOW), []);
});

test('stats: рядки свого стилю розкладаються за періодами; winrate — без угод, закритих за часом', () => {
    const row = { style: 'mid', type: 'bos', days: 7, n: 10, open: 1, unknown: 1, wins: 2, losses: 3, expired: 3, avg_r: 0.1, avg_net_r: -0.2 };
    const s = M.stats({ rows: [row, { ...row, style: 'all', n: 99 }, { ...row, days: 5 }] }, 'mid');
    assert.equal(s[7].bos.winrate, 40); assert.equal(s[7].bos.avgNetR, -0.2); assert.equal(s[7].bos.n, 10);
    assert.deepEqual(s[1], {});
    assert.equal(M.stats({ rows: [{ ...row, wins: 0, losses: 0, avg_r: null }] }, 'mid')[7].bos.winrate, null);
    assert.deepEqual(M.stats(null, 'all'), { 1: {}, 7: {}, 30: {} });
});

test('signals: невідомий тип, бік чи завершений сигнал без результату не показуються', () => {
    const r = { id: 'a', symbol: 'BTCUSDT', type: 'bos', side: 'long', style: 'mid', t: NOW, entry: 1, stop: 0.9, take: 1.2, status: 'win', r: 2 };
    const out = M.signals([r, { ...r, type: 'zzz' }, { ...r, side: 'up' }, { ...r, r: null }, { ...r, status: 'open', r: null }], F.NAMES);
    assert.deepEqual(out.map(x => x.status), ['win', 'open']); assert.equal(out[0].time, NOW);
});

test('ageText і застарілість', () => {
    assert.deepEqual([30000, 5 * 60000, 3 * 3600000, 72 * 3600000].map(M.ageText), ['30 с', '5 хв', '3 год', '3 дн']);
    assert.equal(M.isStale(NOW - 4 * 60000, NOW), false); assert.equal(M.isStale(NOW - 6 * 60000, NOW), true); assert.equal(M.isStale(undefined, NOW), true);
});
