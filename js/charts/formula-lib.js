// Готові індикатори-формули й обмін кодом: код — звичайний текст «scope1|панель чи графік|формула», його можна надіслати й вставити.
// Чисте ядро; тести — tests/formula-core.test.js.
(function (root) {
    'use strict';

    const F = typeof module !== 'undefined' && module.exports ? require('./formula-core.js') : root.FormulaCore;
    const P = 'pane', G = 'overlay';
    const TEMPLATES = [
        { name: 'Різниця двох EMA', where: P, text: 'ema(close, 9) - ema(close, 21)' },
        { name: 'Відхилення від середньої, %', where: P, text: '(close - sma(close, 50)) / sma(close, 50) * 100' },
        { name: 'Z-оцінка ціни', where: P, text: '(close - sma(close, 20)) / stdev(close, 20)' },
        { name: 'Сплеск обсягу', where: P, text: 'volume / sma(volume, 20)' },
        { name: 'NATR, %', where: P, text: 'atr(14) / close * 100' },
        { name: 'Моментум (ROC), %', where: P, text: 'roc(close, 12)' },
        { name: 'Awesome Oscillator', where: P, text: 'sma(hl2, 5) - sma(hl2, 34)' },
        { name: 'Williams %R', where: P, text: '(highest(high, 14) - close) / (highest(high, 14) - lowest(low, 14)) * -100' },
        { name: 'Чайкін: грошовий потік (CMF)', where: P, text: 'sum(((close - low) - (high - close)) / (high - low) * volume, 20) / sum(volume, 20)' },
        { name: 'TRIX', where: P, text: 'roc(ema(ema(ema(close, 15), 15), 15), 1)' },
        { name: 'Сила тіла свічки', where: P, text: 'abs(close - open) / (high - low)' },
        { name: 'Ширина Боллінджера, %', where: P, text: 'stdev(close, 20) * 4 / sma(close, 20) * 100' },
        { name: 'Стохастичний RSI', where: P, text: '(rsi(close, 14) - lowest(rsi(close, 14), 14)) / (highest(rsi(close, 14), 14) - lowest(rsi(close, 14), 14)) * 100' },
        { name: 'Перетин EMA 9 і 21 (1 — вгору, −1 — вниз)', where: P, text: 'crossup(ema(close, 9), ema(close, 21)) - crossdown(ema(close, 9), ema(close, 21))' },
        { name: 'Середня Галла (HMA 20)', where: G, text: 'wma(2 * wma(close, 10) - wma(close, 20), 4)' },
        { name: 'DEMA 21', where: G, text: '2 * ema(close, 21) - ema(ema(close, 21), 21)' },
        { name: 'TEMA 21', where: G, text: '3 * ema(close, 21) - 3 * ema(ema(close, 21), 21) + ema(ema(ema(close, 21), 21), 21)' },
        { name: 'Середня за обсягом (VWMA 20)', where: G, text: 'sum(close * volume, 20) / sum(volume, 20)' },
        { name: 'Люстра: вихід із лонга', where: G, text: 'highest(high, 22) - atr(22) * 3' },
        { name: 'Люстра: вихід із шорта', where: G, text: 'lowest(low, 22) + atr(22) * 3' },
        { name: 'Опір за 50 свічок', where: G, text: 'prev(highest(high, 50), 1)' },
        { name: 'Підтримка за 50 свічок', where: G, text: 'prev(lowest(low, 50), 1)' }
    ];

    const encode = it => `scope1|${it.where === G ? G : P}|${it.text}`;
    // Код або просто формула → { where, text }; помилка — Error українською
    function decode(raw) {
        const s = String(raw || '').trim(), m = /^scope1\|(pane|overlay)\|([\s\S]+)$/.exec(s);
        if (/^scope\d*\|/.test(s) && !m) throw new Error('код індикатора пошкоджено');
        const text = (m ? m[2] : s).trim(), err = F.check(text);
        if (err) throw new Error(err);
        return { where: m ? m[1] : P, text };
    }

    const api = { TEMPLATES, encode, decode };
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
    root.FormulaLib = api;
})(typeof window !== 'undefined' ? window : globalThis);
