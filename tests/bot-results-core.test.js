// Розділ «Результати» вкладки «Бот» (js/trade/bot-results-core.js)
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const R = require('../js/trade/bot-results-core.js');

const at = (d, h = 12, m = 0) => new Date(2026, 11, d, h, m).toISOString();     // місцевий час, як у модулі
const deal = (d, pnl, o = {}) => ({ status: 'closed', symbol: 'APTUSDT', side: 'long', strategy: 'denBounce', opened_at: at(d, 11), closed_at: at(d), pnl, ...o });

test('підсумок: угода без результату не нуль, а окремий рахунок; частка в плюс — лише з відомих', () => {
    assert.deepEqual(R.sum([deal(1, '0.1'), deal(1, '0.2'), deal(1, -1), deal(1, null)]), { n: 4, known: 3, unknown: 1, wins: 2, pnl: -0.7, fees: 0, noFee: 3, move: 0 });
});

test('період: 7 днів — сьогодні й шість попередніх, від півночі; відкриті не входять', () => {
    const rows = [deal(23, 1), deal(17, 1, { closed_at: at(17, 0, 1) }), deal(16, 1, { closed_at: at(16, 23, 59) }), { ...deal(23, 1), status: 'open' }];
    const now = new Date(2026, 11, 23, 9).getTime();
    assert.equal(R.period(rows, 7, now).length, 2); assert.equal(R.period(rows, 0, now).length, 3);
    assert.equal(R.onDay(rows, '2026-12-16').length, 1);
});

test('календар: тижні з понеділка, сума дня й місяця, день лише без результату видно', () => {
    const c = R.calendar([deal(1, 2), deal(1, -0.5), deal(5, null), deal(31, -3)], 2026, 11);
    assert.equal(c.cells.length, 35); assert.equal(c.cells[0], null);                  // 1 грудня 2026 — вівторок
    assert.deepEqual(c.cells[1], { key: '2026-12-01', day: 1, n: 2, known: 2, unknown: 0, wins: 1, pnl: 1.5, fees: 0, noFee: 2, move: 0 });
    assert.equal(c.cells[5].known, 0); assert.equal(c.cells[5].n, 1);
    assert.equal(c.total.pnl, -1.5); assert.equal(c.max, 3);
    assert.equal(R.calendar([], 2027, 1).cells.length, 28);                            // лютий 2027 — рівно чотири тижні
});

test('розбивка: монети від кращої, лише без результату — наприкінці; години по порядку', () => {
    const rows = [deal(1, -1), deal(1, 2, { symbol: 'BNBUSDT', strategy: null, opened_at: at(1, 9) }), deal(1, null, { symbol: 'ETHUSDT', opened_at: at(1, 23) })];
    assert.deepEqual(R.group(rows, 'coin').map(x => x.label), ['BNB', 'APT', 'ETH']);
    assert.deepEqual(R.group(rows, 'hour').map(x => x.label), ['09:00–10:00', '11:00–12:00', '23:00–00:00']);
    assert.deepEqual(R.group(rows, 'strat').map(x => x.label), ['Торговий помічник', 'Відскок від плотності']);
});

test('причина входу: заявка, рівень, старі угоди без деталей', () => {
    assert.equal(R.entryText({ strategy: 'denBounce', side: 'long', wall: { side: 'bid', price: 0.3413, qty: 177231.96 } }), 'велика заявка на купівлю 0,3413 (≈ 60 тис. $), вхід від неї');
    assert.equal(R.entryText({ strategy: 'denBreak', side: 'short', level: 448.08, eaten: 72 }), 'велику заявку на купівлю 448,08 виконано на 72%, вхід у бік пробою');
    assert.equal(R.entryText({ strategy: 'denBreak', side: 'long', level: 448.08 }), 'велику заявку на продаж 448,08 виконано, вхід у бік пробою');
    assert.equal(R.entryText({ strategy: 'trBounce', side: 'long', level: 101.5 }), 'відскок від похилої лінії біля 101,5');
    assert.equal(R.entryText({ strategy: null }), 'сигнал помічника: рух за 15 хв і сплеск обсягу');
    for (const id of Object.keys(R.NAMES)) assert.ok(!/undefined|null|NaN/.test(R.entryText({ strategy: id, side: 'long' })), id);
});

test('причина виходу: закриття біржею — тейк чи стоп за ціною, не ясно — так і сказано', () => {
    const t = { status: 'closed', reason: 'exchange', target: 450.8, sl_now: 448.16 };
    assert.equal(R.exitText({ ...t, exit: '450.81' }), 'виконано тейк на біржі');
    assert.equal(R.exitText({ ...t, exit: '448.1' }), 'спрацював стоп на біржі');
    assert.equal(R.exitText({ ...t, exit: '449.5' }), 'закрито на біржі: стоп, тейк або вручну');
    assert.equal(R.exitText({ ...t, exit: null }), 'закрито на біржі: стоп, тейк або вручну');
    assert.equal(R.exitText({ status: 'closed', reason: 'wall' }), 'зникла заявка, від якої входили');
    assert.equal(R.exitText({ status: 'open' }), '');
});

test('усі коди причин сервера мають переклад; назви стратегій — як у каталозі', async () => {
    const dir = path.join(__dirname, '../supabase/functions/bot');
    const { REASON_UA } = await import('../supabase/functions/bot/bos-live.mjs');
    for (const k of [...Object.keys(REASON_UA), 'wall', 'sl_fail', 'tp', 'sl', 'time', 'external']) assert.notEqual(R.exitText({ status: 'closed', reason: k }), k);
    assert.ok(fs.readFileSync(path.join(dir, 'dca-live.mjs'), 'utf8').includes("'sl_fail'"));
    for (const s of require('../js/trade/strat-core.js').LIST) assert.equal(R.NAMES[s.id], s.name);
});

test('числа: знак завжди видно, нуль без знака; тривалість', () => {
    assert.equal(R.usd(1.234), '+1,23'); assert.equal(R.usd(-0.456), '−0,46'); assert.equal(R.usd(-0.001), '0,00');
    assert.equal(R.lasted({ opened_at: at(1, 10), closed_at: at(1, 13, 5) }), '3 год 5 хв'); assert.equal(R.lasted({ opened_at: at(1, 10), closed_at: at(1, 10) }), '1 хв');
});

test('комісії: з біржі, для давніших угод — різниця руху ціни й результату; де не порахувати — null, а не нуль', () => {
    const t = { strategy: 'denBreak', side: 'long', status: 'closed', qty: 2, entry: 100, exit: 101, pnl: 1.78 };
    assert.equal(R.feeOf({ ...t, fee: '0.3' }), 0.3);
    assert.equal(R.feeOf(t), 0.22);
    assert.equal(R.feeOf({ ...t, side: 'short', pnl: -2.22 }), 0.22);
    for (const bad of [{ strategy: null }, { strategy: 'dca' }, { pnl: null }, { qty: null }, { exit: null }, { pnl: 3 }, { pnl: -5 }]) assert.equal(R.feeOf({ ...t, ...bad }), null, JSON.stringify(bad));
    assert.equal(R.feeOf({ ...t, strategy: 'dca', fee: 0.1 }), 0.1);
    const s = R.sum([t, { ...t, pnl: -5 }]);
    assert.deepEqual([s.fees, s.move, s.noFee, s.known], [0.22, 2, 1, 2]);
    assert.equal(R.feeText(s), 'Рух ціни +2,00 · комісії −0,22 USDT (без 1 угоди, де комісія невідома)');
    assert.equal(R.feeText(R.sum([{ ...t, strategy: null }])), '');
});
