// Юніт-тести нагадувань «Психологія»: node --test tests/
const test = require('node:test');
const assert = require('node:assert/strict');
const P = require('../js/psych/psych-core.js');

test('library has 12 rules; normalize clamps and fills defaults', () => {
    assert.equal(P.LIBRARY.length, 12);
    assert.equal(P.normalize({ text: '  ' }), null);
    const r = P.normalize({ text: 'Стоп\nзавжди', every: 1, from: '25:00', to: '7:30', days: [1, 9] });
    assert.deepEqual(r, { id: null, text: 'Стоп завжди', every: 5, from: '09:00', to: '07:30', days: [1], active: true });
});

test('normalizeList: at most 10, unique ids', () => {
    const list = P.normalizeList(Array.from({ length: 14 }, (_, i) => ({ id: 'a', text: 'Правило ' + i })));
    assert.equal(list.length, P.MAX);
    assert.equal(new Set(list.map(r => r.id)).size, P.MAX);
});

test('due: only inside the hour window and weekday, then every N minutes', () => {
    const r = P.normalize({ id: 'x', text: 'Пауза', every: 30, from: '09:00', to: '18:00', days: [1, 2, 3, 4, 5] });
    const mon10 = new Date(2026, 11, 14, 10, 0).getTime();       // понеділок
    assert.equal(P.due([r], {}, mon10).length, 1);
    assert.equal(P.due([r], { x: mon10 }, mon10 + 20 * 60000).length, 0);
    assert.equal(P.due([r], { x: mon10 }, mon10 + 30 * 60000).length, 1);
    assert.equal(P.due([r], {}, new Date(2026, 11, 14, 19, 0).getTime()).length, 0, 'поза вікном');
    assert.equal(P.due([r], {}, new Date(2026, 11, 13, 10, 0).getTime()).length, 0, 'неділя');
    assert.equal(P.due([{ ...r, active: false }], {}, mon10).length, 0);
    const night = P.normalize({ id: 'n', text: 'Ніч', from: '22:00', to: '02:00' });
    assert.equal(P.inWindow(night, new Date(2026, 11, 14, 23, 30)), true);
    assert.equal(P.inWindow(night, new Date(2026, 11, 14, 1, 0)), true);
    assert.equal(P.inWindow(night, new Date(2026, 11, 14, 12, 0)), false);
});
