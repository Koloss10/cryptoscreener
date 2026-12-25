const test = require('node:test');
const assert = require('node:assert/strict');
const V = require('../js/shell/voice-core.js');

test('plain: символи й зайві нулі прибрано, цілі числа не псуються', () => {
    assert.equal(V.plain('Фандинг 0.2000% (поріг ±0.1%)'), 'Фандинг 0.2%, поріг плюс мінус 0.1%');
    assert.equal(V.plain('зміна ≥ 3.00% · $500 000'), 'зміна від 3%, 500000 доларів');
    assert.equal(V.plain('плотність $1.20M на 2%'), 'плотність 1.2 мільйонів доларів на 2%');
    assert.equal(V.plain('ціна 100 і 1200'), 'ціна 100 і 1200'); assert.equal(V.plain('10.05'), '10.05'); assert.equal(V.plain(null), '');
    assert.equal(V.plain('обсяг ×3.5'), 'обсяг у 3.5');
});

test('alertPhrases: не більше трьох і кількість решти; порожній текст — назва правила', () => {
    const e = i => ({ symbol: i + 'USDT', text: 'рух' });
    assert.deepEqual(V.alertPhrases(['A', 'B', 'C', 'D', 'E'].map(e)), ['A: рух', 'B: рух', 'C: рух', 'Спрацювань: ще 2']);
    assert.deepEqual(V.alertPhrases([{ symbol: '1000PEPEUSDT', text: '', rule_name: 'Моє' }]), ['1000 PEPE: Моє']);
    assert.deepEqual(V.alertPhrases([]), []);
});

test('formationPhrases і вибір голосу', () => {
    assert.deepEqual(V.formationPhrases([{ symbol: 'BTCUSDT', type: 'bos', side: 'short' }], { bos: 'Злам структури' }), ['BTC: Злам структури, шорт']);
    assert.equal(V.pickVoice([{ lang: 'en-US' }, { lang: 'uk_UA', n: 1 }]).n, 1);
    assert.equal(V.pickVoice([{ lang: 'ru-RU' }]), null);
});
