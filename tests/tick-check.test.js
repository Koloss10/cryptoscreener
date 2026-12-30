// Перевірка угод по тиках: node --test tests/tick-check.test.js
const test = require('node:test');
const assert = require('node:assert/strict');
const B = require('../js/trade/bos-core.js'), S = require('../js/trade/strat-core.js'), K = require('../js/trade/tick-check.js');

const plan = { i: 0, dir: 1, entry: 100, stop: 99, target: 102, natr: 1, u: 1, level: 100, cas: [], takes: [102] };
const opt = S.mgOpt(S.profile('lvlBounce', { p: 'mid' }), null, plan, 0);
const c = { t: [10, 11, 12, 13], o: [100, 100, 100, 100], h: [100.2, 100.3, 102.5, 100], l: [99.8, 99.9, 98.5, 100], c: [100, 100, 100, 100], v: [1, 1, 1, 1] };
const byCandle = B.manage(c, plan, opt);

test('в одній свічці і стоп, і тейк: свічка каже «стоп», тики — як було насправді', async () => {
    assert.equal(byCandle.reason, 'stop');
    const asked = [], ticks = first => async m => { asked.push(m); return m === 12 ? first : [100, 100.1]; };
    const up = await K.replay(B, c, plan, opt, ticks([100, 101, 102.1, 98.5]));
    assert.equal(up.reason, 'takes'); assert.ok(up.ret > 1.8); assert.equal(up.tx, 12);
    const dn = await K.replay(B, c, plan, opt, ticks([100, 99.5, 98.9, 102.5]));
    assert.equal(dn.reason, 'stop'); assert.ok(Math.abs(dn.ret - byCandle.ret) < 0.01);
    assert.deepEqual([...new Set(asked)], [10, 12], 'хвилина 11 нічого не вирішує — її не питаємо');
});

test('тиків немає — результат той самий, що й за свічками', async () => {
    const r = await K.replay(B, c, plan, opt, async () => null);
    assert.equal(r.reason, byCandle.reason); assert.ok(Math.abs(r.ret - byCandle.ret) < 1e-9);
});

test('таймер спрацьовує наприкінці хвилини, а не на першому тику', async () => {
    const o = { ...opt, timerMin: 2 }, flat = { t: [10, 11, 12, 13], o: [100, 100, 100, 100], h: [100, 100, 101.99, 100], l: [100, 100, 99.01, 100], c: [100, 100, 101, 100], v: [1, 1, 1, 1] };
    const r = await K.replay(B, flat, { ...plan, takes: [101.9] }, o, async m => (m === 12 ? [100, 101.95, 101] : [100]));
    assert.equal(r.reason, 'takes');
});

test('читач: сторінки за номером угоди, лише потрібна хвилина, помилка біржі видно', async () => {
    const urls = [], full = Array.from({ length: 1000 }, (_, i) => ({ a: i, p: '100', T: 600000 + i }));
    const read = K.binanceTicks({ sleep: async () => {}, fetchImpl: async u => { urls.push(u); return { ok: true, json: async () => (urls.length === 1 ? full : [{ a: 1000, p: '101', T: 659000 }, { a: 1001, p: '999', T: 660001 }]) }; } });
    const t = await read('BTCUSDT', 10);
    assert.equal(t.length, 1001); assert.equal(t[1000], 101);
    assert.match(urls[0], /startTime=600000&endTime=659999/); assert.match(urls[1], /fromId=1000$/);
    await assert.rejects(K.binanceTicks({ sleep: async () => {}, fetchImpl: async () => ({ ok: false, status: 429 }) })('BTCUSDT', 10), /429/);
    assert.deepEqual(K.summary([{ was: 1, now: 2 }, { was: 1, now: 0 }, { was: 1, now: 1 }]), { n: 3, was: 3, now: 3, better: 1, worse: 1 });
});
