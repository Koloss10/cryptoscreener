// Тексти й підсумки «Сторожить / Сетапи / Пропуски» (js/trade/bot-watch-core.js)
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const W = require('../js/trade/bot-watch-core.js');
const NOW = Date.parse('2026-12-23T10:00:00Z');

test('рядок: рівень, лінія, заявка, імпульс, спокійна монета, пояснення', () => {
    const t = x => W.item({ id: 'lvlBounce', sym: 'ETHUSDT', ...x });
    assert.deepEqual([t({ k: 'level', p: 3420, d: 0.4, dir: -1 }).title, t({ k: 'level', p: 3420, d: 0.4, dir: -1 }).text], ['ETH', 'Рівень 3420: до нього 0,4 %, вхід у Short']);
    assert.equal(t({ k: 'line', p: 1.5, d: 1, dir: 1 }).text, 'Похила лінія 1,5: до неї 1 %, вхід у Long');
    assert.equal(t({ k: 'move', now: 1.2, need: 4, win: 5 }).text, 'Рух за 5 хв — 1,2 NATR, потрібно від 4'); assert.equal(t({ k: 'move', now: 1, need: 4, win: 5 }).near, 0.25);
    assert.equal(t({ k: 'movePct', now: 2.5, need: 6.03, win: 119 }).text, 'Рух за 119 хв — 2,5 %, потрібно від 6,03 %');
    assert.equal(t({ k: 'range', now: 12, need: 57.1 }).text, 'Розмах доби 12 %, потрібно від 57,1 %');
    assert.match(t({ k: 'calm', now: 0.1, need: 0.3 }).text, /надто спокійна/); assert.equal(t({ k: 'text', t: 'чекає' }).text, 'чекає');
    assert.equal(t({ k: 'нове' }).text, 'Шукає вхід'); assert.equal(t({ k: 'constructor' }).text, 'Шукає вхід'); assert.equal(t({ k: 'nolevel', b: 'pause' }).block, 'пауза після угоди');
});
test('усі коди сервера мають текст', () => {
    const d = path.join(__dirname, '../supabase/functions/bot'), src = ['bos-runner.mjs'].map(f => fs.readFileSync(path.join(d, f), 'utf8')).join('');
    const codes = new Set([...src.matchAll(/(?:skip\(|code: |holdOn\([^,]*\? )'([a-z]+)'/g)].map(m => m[1]));
    for (const c of ['slots', 'one', 'loss', 'busy', 'guard', 'pause', 'filter', 'price', 'tick', 'small', 'margin', 'exchange', 'unknown']) codes.add(c);
    for (const c of codes) assert.ok(W.REASONS[c], c);
    const core = fs.readFileSync(path.join(d, 'strat-core.js'), 'utf8') + fs.readFileSync(path.join(d, 'den-live.mjs'), 'utf8');
    for (const [, k] of core.matchAll(/\{ k: '([a-z]+)'/g)) assert.notEqual(W.item({ id: 'x', k, p: 1, d: 1, now: 1, need: 1 }).text, 'Шукає вхід', k);
});
test('порядок: ближчі до входу — вище; порожній знімок', () => {
    assert.deepEqual(W.items({ items: [{ id: 'dca', k: 'text', t: 'x' }, { id: 'a', k: 'level', p: 1, d: 2 }, { id: 'b', k: 'level', p: 1, d: 0.1 }, null] }).map(x => x.id), ['b', 'a', 'dca']);
    for (const w of [null, {}, { items: 5 }]) assert.deepEqual(W.items(w), []);
});
test('чому немає входів: вимкнено, ще не писав, застаріло, причина сервера, усе гаразд', () => {
    const at = m => new Date(NOW - m * 60e3).toISOString();
    assert.match(W.why({ at: at(0) }, false, NOW), /вимкнено/); assert.match(W.why(null, true, NOW), /ще не записав/); assert.match(W.why({ at: at(9) }, true, NOW), /9 хв тому/);
    assert.match(W.why({ at: at(1), why: { code: 'slots', text: 'Відкрито 1 з 1.' } }, true, NOW), /Нових входів зараз немає\. Відкрито 1 з 1/); assert.equal(W.why({ at: at(1) }, true, NOW), '');
});
test('пропуски: найчастіша причина перша, входи не рахуються', () => {
    const s = W.skips([{ outcome: 'skipped', reason: 'price' }, { outcome: 'skipped', reason: 'slots' }, { outcome: 'skipped', reason: 'slots' }, { outcome: 'entered', reason: null }]);
    assert.equal(s.list.length, 3); assert.deepEqual(s.groups.map(g => [g.code, g.n]), [['slots', 2], ['price', 1]]); assert.match(s.hint, /Угод одночасно/);
    assert.equal(W.skips([]).hint, '');
});
