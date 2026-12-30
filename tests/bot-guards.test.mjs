// Запобіжники серверного бота (supabase/functions/bot/guards.mjs): входи на монету за добу, пауза після серії збитків,
// блок монети після збитків, пауза на різкому русі BTC, стеля маржі.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { normalizeGuards, guardState, btcMovePct, tpShort, stratLosing, GUARD_DEFAULTS } from '../supabase/functions/bot/guards.mjs';

const NOW = Date.parse('2026-12-21T12:00:00Z');
const ago = min => new Date(NOW - min * 60e3).toISOString();
const loss = (sym, minAgo) => ({ symbol: sym, status: 'closed', pnl: -1, notional: 50, lev: 2, created_at: ago(minAgo + 5), closed_at: ago(minAgo) });
const win = (sym, minAgo) => ({ ...loss(sym, minAgo), pnl: 2 });

test('за замовчуванням усі запобіжники вимкнені — нічого не блокують', () => {
    const g = normalizeGuards({});
    assert.deepEqual(g, GUARD_DEFAULTS);
    const st = guardState(g, [loss('BTCUSDT', 1), loss('BTCUSDT', 2), loss('BTCUSDT', 3)], NOW, 50);
    assert.equal(st.block, null);
    assert.equal(st.coinBlock('BTCUSDT'), null);
    assert.equal(st.marginLeft, Infinity);
});

test('зіпсовані значення обрізаються до меж, від’ємні → вимкнено', () => {
    const g = normalizeGuards({ coinDayMax: 999, stopsN: -3, btcMovePct: '2.5', marginCap: 'abc', stopsWinMin: 1 });
    assert.equal(g.coinDayMax, 20);
    assert.equal(g.stopsN, 0);
    assert.equal(g.btcMovePct, 2.5);
    assert.equal(g.marginCap, 0);
    assert.equal(g.stopsWinMin, 5);
});

test('входи на монету за добу (UTC): ліміт досягнуто — монета зайнята до кінця доби', () => {
    const g = normalizeGuards({ coinDayMax: 2 });
    const yesterday = { symbol: 'SOLUSDT', status: 'closed', created_at: '2026-12-20T23:59:00Z', closed_at: '2026-12-20T23:59:30Z', pnl: 1 };
    const failed = { symbol: 'SOLUSDT', status: 'failed', created_at: ago(30) };
    const st1 = guardState(g, [win('SOLUSDT', 60), yesterday, failed], NOW, null);
    assert.equal(st1.coinBlock('SOLUSDT'), null, 'вчорашній і невдалий вхід не рахуються');
    const st2 = guardState(g, [win('SOLUSDT', 60), win('SOLUSDT', 120)], NOW, null);
    assert.match(st2.coinBlock('SOLUSDT'), /2 входи/);
    assert.equal(st2.coinBlock('ETHUSDT'), null);
});

test('серія збитків: N збиткових угод за вікно → пауза входів, потім знімається сама', () => {
    const g = normalizeGuards({ stopsN: 3, stopsWinMin: 60, stopsPauseMin: 30 });
    const trades = [loss('A1USDT', 50), loss('A2USDT', 30), win('A3USDT', 25), loss('A4USDT', 10)];
    const st = guardState(g, trades, NOW, null);
    assert.match(st.block, /3 збиткові угоди/);
    assert.match(st.block, /20 хв/);           // пауза до 10 + 30 = ще 20 хв
    const later = guardState(g, trades, NOW + 21 * 60e3, null);
    assert.equal(later.block, null);
    const spread = guardState(g, [loss('A1USDT', 200), loss('A2USDT', 100), loss('A4USDT', 10)], NOW, null);
    assert.equal(spread.block, null, 'збитки не в одному вікні');
});

test('подія паузи — лише в запуск одразу після збитку, що її запустив', () => {
    const g = normalizeGuards({ stopsN: 2, stopsWinMin: 60, stopsPauseMin: 30 });
    const fresh = guardState(g, [loss('A1USDT', 20), loss('A2USDT', 1)], NOW, null);
    assert.ok(fresh.event && /пауза/i.test(fresh.event));
    const old = guardState(g, [loss('A1USDT', 20), loss('A2USDT', 5)], NOW, null);
    assert.ok(old.block);
    assert.equal(old.event, null);
});

test('блок монети після N збитків на ній за M хв', () => {
    const g = normalizeGuards({ coinStopsN: 2, coinBlockMin: 120 });
    const st = guardState(g, [loss('XRPUSDT', 100), loss('XRPUSDT', 40), loss('ADAUSDT', 10)], NOW, null);
    assert.match(st.coinBlock('XRPUSDT'), /збитки/);
    assert.equal(st.coinBlock('ADAUSDT'), null);
    assert.equal(guardState(g, [loss('XRPUSDT', 200), loss('XRPUSDT', 40)], NOW, null).coinBlock('XRPUSDT'), null);
});

test('різкий рух BTC: |зміна| ≥ поріг → нових входів немає', () => {
    const g = normalizeGuards({ btcMovePct: 2, btcWinMin: 15 });
    assert.match(guardState(g, [], NOW, -2.4).block, /BTC/);
    assert.equal(guardState(g, [], NOW, 1.5).block, null);
    assert.match(guardState(g, [], NOW, null).block, /BTC/, 'не прочитали BTC — у сумніві не входимо');
});

test('зміна BTC за вікно з хвилинних закриттів', () => {
    const c = Float64Array.from([100, 101, 102, 103, 104, 105]);
    assert.equal(btcMovePct(c, 5), 5);
    assert.equal(btcMovePct(c, 2), (105 - 103) / 103 * 100);
    assert.equal(btcMovePct(Float64Array.from([100]), 5), null);
});

test('стеля маржі: відкриті угоди займають маржу (сума / плече)', () => {
    const g = normalizeGuards({ marginCap: 100 });
    const open = [{ symbol: 'BTCUSDT', status: 'open', notional: 100, lev: 2, created_at: ago(10) },
        { symbol: 'ETHUSDT', status: 'opening', notional: 60, lev: 3, created_at: ago(1) },
        { symbol: 'SOLUSDT', status: 'closed', notional: 500, lev: 1, created_at: ago(30), closed_at: ago(20), pnl: 1 }];
    assert.equal(guardState(g, open, NOW, null).marginLeft, 30);
    assert.equal(guardState(g, [{ ...open[0], notional: 300 }], NOW, null).marginLeft, 0);
});

test('стеля маржі: відкрита угода усереднення займає весь бюджет, а не лише перший ордер', () => {
    const g = normalizeGuards({ marginCap: 200 });
    const dca = { symbol: 'SOLUSDT', status: 'open', notional: 40, lev: 2, created_at: ago(10), plan: { kind: 'dca', budget: 300 } };
    assert.equal(guardState(g, [dca], NOW, null).marginLeft, 50);
    assert.equal(guardState(g, [{ ...dca, plan: { kind: 'dca' } }], NOW, null).marginLeft, 180, 'без бюджету — сума входу');
});

test('функція bot: guards.mjs у переліку файлів, число в шапці index.ts = файлів у теці', () => {
    const dir = new URL('../supabase/functions/bot/', import.meta.url);
    const src = fs.readFileSync(new URL('index.ts', dir), 'utf8');
    const n = fs.readdirSync(dir).filter(f => !f.startsWith('.')).length;
    assert.match(src, new RegExp(`Розгортати ВСІ файли теки разом \\(${n}\\):[^\\n]*guards\\.mjs`));
});

test('тейк проти комісій: замалий — причина; вимкнено, досить або тейка немає — null', () => {
    const g = normalizeGuards({ tpFeeX: 3 });
    assert.match(tpShort(g, 100, 100.3), /тейк 0\.30 % замалий для комісій \(треба від 0\.33 %\)/);
    assert.ok(tpShort(g, 100, 99.8), 'SHORT');
    for (const [q, p, t] of [[g, 100, 100.4], [g, 100, null], [g, 100, Infinity], [normalizeGuards({}), 100, 100.01]]) assert.equal(tpShort(q, p, t), null);
});

test('автопауза: лише повна кількість угод і мінус не менший за межу', () => {
    const g = normalizeGuards({ stratN: 5, stratLoss: 2 }), T = (n, pnl) => Array.from({ length: n }, () => ({ pnl }));
    assert.match(stratLosing(g, T(5, -0.4)), /останні 5 угод разом дали -2\.00 USDT/);
    assert.equal(stratLosing(g, T(4, -5)), null);
    assert.equal(stratLosing(g, T(5, -0.39)), null);
    assert.equal(stratLosing(normalizeGuards({ stratN: 5, stratLoss: 0 }), T(5, 0)), null, 'нуль — не збиток');
    assert.equal(stratLosing(normalizeGuards({}), T(50, -5)), null);
    assert.equal(normalizeGuards({ stratN: 1 }).stratN, 5);
    assert.equal(normalizeGuards({ stratN: 0 }).stratN, 0);
});
