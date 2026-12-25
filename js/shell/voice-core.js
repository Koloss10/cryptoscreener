// Чисте ядро озвучування: що саме вимовляти про спрацювання алертів і формації. Без DOM. Тести: tests/voice-core.test.js.
(function (root) {
    'use strict';

    const MAX_SPOKEN = 3;                // більше за раз не вимовляємо: решту називаємо числом
    const MAX_LEN = 160;
    const UNIT = { K: 'тисяч', M: 'мільйонів', B: 'мільярдів' };

    // «1000PEPEUSDT» → «1000 PEPE»
    const coin = s => String(s || '').replace(/USDT$/, '').replace(/^(\d+)(?=[A-Z])/, '$1 ');

    // Текст з екрана → текст для голосу: без символів, які синтезатор читає дивно, і без зайвих нулів
    function plain(text) {
        return String(text || '').replace(/(\.\d*?[1-9])0+(?!\d)/g, '$1').replace(/\.0+(?!\d)/g, '')
            .replace(/≥\s*/g, 'від ').replace(/≤\s*/g, 'до ').replace(/±\s*/g, 'плюс мінус ').replace(/×\s*(?=\d)/g, 'у ')
            .replace(/\$\s*(\d[\d.,]*(?:[ \u00a0\u202f]\d{3})*)\s*([KMB](?![A-Za-z]))?/g, (m, n, u) => `${n.replace(/[ \u00a0\u202f]/g, '')} ${u ? UNIT[u] + ' ' : ''}доларів`).replace(/→/g, ' до ').replace(/−/g, '-').replace(/[·•|()]/g, ', ')
            .replace(/\s+,/g, ',').replace(/(,\s*)+/g, ', ').replace(/\s+/g, ' ').replace(/[,\s]+$/, '').trim().slice(0, MAX_LEN);
    }

    const limited = (parts, rest) => {
        const out = parts.slice(0, MAX_SPOKEN), left = parts.length - out.length;
        return left > 0 ? [...out, `${rest}: ще ${left}`] : out;
    };
    // Спрацювання алертів (старіші першими) → фрази
    const alertPhrases = events => limited((events || []).map(e => [coin(e.symbol), plain(e.text) || plain(e.rule_name)].filter(Boolean).join(': ')).filter(Boolean), 'Спрацювань');
    // Нові формації → фрази; labels — назви типів
    const formationPhrases = (signals, labels) => limited((signals || []).map(s =>
        `${coin(s.symbol)}: ${plain(labels[s.type] || s.type)}, ${s.side === 'long' ? 'лонг' : 'шорт'}`), 'Формацій');

    // Голос: український, інакше null (тоді говорить типовий голос пристрою)
    const pickVoice = voices => (voices || []).find(v => /^uk([-_]|$)/i.test(v.lang || '')) || null;

    const api = { MAX_SPOKEN, coin, plain, alertPhrases, formationPhrases, pickVoice };
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
    else root.VoiceCore = api;
})(typeof window !== 'undefined' ? window : globalThis);
