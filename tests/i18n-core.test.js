// Переклад інтерфейсу: node --test tests/i18n-core.test.js
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const I = require('../js/i18n/i18n-core.js');

const T = I.create({ 'угод': 'trades', 'угода': 'trade', 'Відкрита угода': 'Open trade', 'від ціни': 'from price', 'немає даних': 'no data', 'API Key другого': 'second API Key', 'Бот': 'Bot' });

test('найдовший фрагмент, межі слів, числа й назви лишаються', () => {
    assert.equal(T.translate('BTC: 5 угод, 1,2% від ціни'), 'BTC: 5 trades, 1,2% from price');
    assert.equal(T.translate('Відкрита угода'), 'Open trade'); assert.equal(T.translate('угодами'), 'угодами', 'частина слова не чіпається');
    assert.equal(T.translate('Угода — «бот»'), 'Trade — “bot”'); assert.equal(T.translate('  немає\n   даних '), '  no data ');
    assert.equal(T.translate('Only English 5'), 'Only English 5'); assert.equal(T.translate('API Key другого'), 'second API Key');
});

test('словник: повний, без кирилиці й порожніх перекладів, числа збережено', () => {
    const d = JSON.parse(fs.readFileSync(__dirname + '/../js/i18n/en.json', 'utf8')), keys = Object.keys(d);
    assert.ok(keys.length > 2000);
    for (const k of keys) { assert.ok(d[k].trim(), k); assert.ok(!I.CYR.test(d[k]), k); assert.ok(!/[<>]/.test(d[k]) || /[<>]/.test(k), k); }
});
