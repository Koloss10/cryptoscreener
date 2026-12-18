// Конструктор стратегії «Злам структури»: ті самі розділи й поля, що й у конструкторі з відео (Где / Каскад / Вход /
// Выход / Деньги), перекладені українською. Чиста логіка без DOM: схема форми, готові набори, перевірка меж,
// короткі підсумки розділів і переклад у параметри рушія js/trade/bos-core.js (runSymbol і portfolio).
// Поля з off: true рушій поки не вміє — форма показує їх сірими, у налаштування вони не потрапляють.
(function (root) {
    'use strict';

    // Частини рядка: текст або елемент { k, t: 'num' | 'chk' | 'seg' | 'syms', ... }
    const num = (k, min, max, step, extra = {}) => ({ k, t: 'num', min, max, step, ...extra });
    const chk = k => ({ k, t: 'chk' });
    const seg = (k, o) => ({ k, t: 'seg', o });
    const off = (l, text) => ({ l, off: true, p: [text] });

    const SECTIONS = [
        { id: 'where', title: 'Де', groups: [
            { title: 'Ринок', rows: [
                { l: 'Режим', p: [seg('mode', [['market', 'Весь ринок'], ['one', 'Одна монета', true]])] },
            ] },
            { title: 'Фільтри скрінера', rows: [{ l: 'Фільтри', filters: true }] },
            { title: 'Винятки', rows: [
                { l: 'Чорний список', p: ['Не торгуємо', { k: 'bl', t: 'syms' }] },
                { l: 'TradFi', p: [chk('tf'), 'Не торгуємо акції, індекси й сировину'] },
            ] },
            { title: 'Розклад', rows: [
                off('Дні', 'Щодня (будні, вихідні й свої дні — поки ні)'),
                off('Сесії', 'Азія, Європа, США — поки ні, торгуємо цілодобово'),
            ] },
        ] },
        { id: 'cascade', title: 'Каскад', groups: [
            { rows: [{ l: 'Торгуємо', p: [seg('side', [['long', 'Лонг'], ['short', 'Шорт'], ['both', 'Обидва']]),
                'Лонг — каскад над ціною, шорт — каскад під ціною'] }] },
            { title: 'Які рівні беремо', rows: [
                off('Таймфрейми', 'Рівні з 1 хв (інші — поки ні)'),
                off('Дотики', 'Ціна торкалась рівня від 1 разу'),
                { l: 'Закол', p: [chk('zk'), 'Прощаємо проколотий рівень, якщо свічка закрилась за ним не далі', num('zakol', 0.05, 5, 0.05), '× NATR'] },
            ] },
            { title: 'Який каскад торгуємо', rows: [
                { l: 'Дальність', p: ['Перший рівень не далі', num('first', 0.1, 20, 0.1), '% від ціни'] },
                { l: 'Крок', p: ['Сусідні рівні не далі', num('step', 0.5, 50, 0.5), '× NATR один від одного'] },
                { l: 'Склейка', p: ['Рівні ближче', num('merge', 0, 5, 0.05), '% рахуємо одним'] },
                { l: 'Розмір', p: ['У каскаді від', num('minL', 1, 10, 1), 'рівнів', chk('maxOn'), 'але не більше', num('maxL', 1, 10, 1)] },
                { l: 'Ціль', p: ['Тейк на верхньому рівні, не доходячи', num('tOff', 0, 10, 0.1), '× NATR'] },
            ] },
        ] },
        { id: 'entry', title: 'Вхід', groups: [
            { rows: [{ l: 'Як входимо', p: [seg('how', [['break', 'Одразу на пробої'], ['retest', 'Ретест', true], ['reaction', 'Реакція від рівня', true]])] }] },
            { title: 'Входимо, коли', rows: [
                { l: 'Підхід', p: [chk('app'), 'Ціна підійшла до рівня не далі', num('appN', 0, 5, 0.05), '× NATR'] },
                { l: 'Пробій', p: [chk('brk'), 'Ціна пройшла рівень на', num('brkN', 0, 5, 0.05), '× NATR'] },
                off('Стрічка', 'Потік угод у бік пробою прискорився — поки ні'),
            ] },
            { title: 'Тільки якщо', rows: [
                { l: 'Свічки', p: [chk('cd'), 'Не входимо проти останніх', num('cdN', 0, 10, 1), 'свічок'] },
                off('Проторговка', 'Перед пробоєм ціна стояла в боковику — поки ні'),
                off('Обсяг', 'Сплеск обсягу — поки ні'),
                off('Розгін', 'Ціна підійшла до рівня не різко — поки ні'),
                { l: 'Зворотний пробій', p: [chk('rev'), 'Не торгуємо поруч із минулим входом'] },
            ] },
            { title: 'Перезаходи', rows: [
                { l: 'Пауза', p: ['Після угоди чекаємо', num('pause', 0, 86400, 60), 'с'] },
                { l: 'Блок монети', p: ['Після', num('blkN', 0, 20, 1), 'стопів підряд блокуємо монету на', num('blkMin', 1, 10080, 1), 'хв'] },
            ] },
        ] },
        { id: 'exit', title: 'Вихід', groups: [
            { title: 'Прибуток', rows: [
                { l: 'Тейк', p: [seg('take', [['one', 'Один тейк'], ['grid', 'Сітка']]), 'по рівнях каскаду'] },
                { l: 'Сітка', p: [num('gridN', 1, 20, 1), 'ступенів до цілі, закриваємо', num('gridPct', 10, 100, 5), '% позиції'] },
                off('Частки', 'Порівну (свої частки — поки ні)'),
            ] },
            { title: 'Стоп', rows: [
                { l: 'Де', p: [seg('stop', [['entry', 'Від входу'], ['candle', 'За свічкою пробою', true], ['retest', 'За ретест-зоною']])] },
                { l: 'Відступ', p: ['За ретест-зону на', num('stopOff', 0, 5, 0.05), '× NATR, запасний стоп (і стоп «від входу»)', num('stopRes', 0.1, 20, 0.1), '%'] },
                off('Ретест-зона', 'Авто: екстремум останніх 30 хв'),
                off('Спрацювання', 'За біржовою ціною'),
                { l: 'Таймер', p: [chk('tm'), 'Закриваємо угоду через', num('tmMin', 1, 10080, 1), 'хв'] },
            ] },
            { title: 'Ведення угоди', rows: [
                { l: 'Беззбиток', p: [chk('be'), 'Після часткового тейка переносимо стоп у беззбиток зі ступені №', num('beStep', 1, 20, 1), 'зі зсувом у плюс', num('beOff', 0, 5, 0.01), '%'] },
                off('Беззбиток за ходом', 'Після ходу ціни на X % — поки ні'),
                off('Ступені', 'Підтягуємо стоп за сіткою — поки ні'),
                { l: 'Трейлінг', p: [chk('tr'), 'Стоп їде за ціною на', num('trN', 0.1, 20, 0.1), '× NATR, вмикаємо після ходу', num('trFrom', 0, 50, 0.5), '× NATR'] },
                { l: '', p: [chk('trTp'), 'лише після часткового тейка'] },
            ] },
            { title: 'Аварійні виходи', rows: [
                { l: 'Хибний пробій', p: [chk('fk'), 'Ціна повернулась за вхідний рівень на', num('fkN', 0.1, 10, 0.1), '× NATR', chk('fkFast'), 'швидко — у перші', num('fkMin', 1, 1440, 1), 'хв'] },
                off('Перешкода', 'Ціна дійшла до зони попереду й відштовхнулась — поки ні'),
                off('Розворот стрічки', 'Потік угод проти позиції — поки ні'),
            ] },
        ] },
        { id: 'money', title: 'Гроші', groups: [
            { title: 'Біржа й акаунт', rows: [off('Біржа', 'Та сама, що в налаштуваннях бота вище: лише Bybit Demo або Binance Testnet')] },
            { title: 'Розмір позиції', rows: [
                { l: 'Рахуємо', p: [seg('size', [['usd', 'Сума в $'], ['pct', '% від балансу', true]])] },
                { l: 'На угоду', p: ['Вкладаємо', num('usd', 5, 5000, 5), '$ у кожну угоду'] },
                { l: 'Ліміти', p: ['Одночасно не більше', num('maxOpen', 1, 20, 1), 'угод, всього в ринку до', num('maxUsd', 5, 100000, 5), '$'] },
            ] },
            { title: 'Ризик угоди', rows: [{ l: 'Стеля стопа', p: ['Стоп не далі', num('cap', 0, 50, 0.5), '% від ціни входу (0 — без стелі)'] }] },
            { title: 'Частота входів', rows: [{ l: 'Ліміт входів', p: ['Не більше', num('dayLim', 0, 100, 1), 'угод у монету за добу (0 — без ліміту)'] }] },
            { title: 'Автостоп бота', rows: [
                { l: 'Серія стопів', p: [chk('ser'), 'Після', num('serN', 1, 50, 1), 'стопів у мінус за', num('serWin', 1, 10080, 1), 'хв ставимо входи на паузу на', num('serPause', 1, 10080, 1), 'хв'] },
            ] },
        ] },
    ];

    // Фільтри скрінера: показник, межі «від — до» (порожньо — без межі). Інших показників рушій поки не рахує.
    const METRICS = { natr: { label: 'NATR, %', step: 0.1 }, vol24: { label: 'Обсяг за 24 год, $', step: 1e6 } };
    const MAX_FILTERS = 4, MAX_BL = 30;

    // Бот автора з відео: остаточні знімки (Short, 6 тейків на 80 %, стоп за ретест-зоною, 2 угоди, стеля 5 %, серія 3 стопи / 1440 хв).
    // Видимі фільтри — NATR від 0,8 і обсяг від 5 млн $ (третій фільтр на знімках не видно), закол — 0,3 NATR (пізніший знімок).
    const BASE = Object.freeze({
        mode: 'market', flt: [{ m: 'natr', from: 0.8, to: null }, { m: 'vol24', from: 5e6, to: null }], bl: [], tf: true,
        side: 'short', zk: true, zakol: 0.3, first: 2, step: 8, merge: 0.3, minL: 2, maxOn: true, maxL: 4, tOff: 0,
        how: 'break', app: true, appN: 0.3, brk: false, brkN: 0.2, cd: true, cdN: 1, rev: true, pause: 3600, blkN: 0, blkMin: 60,
        take: 'grid', gridN: 6, gridPct: 80, stop: 'retest', stopOff: 0.2, stopRes: 4, tm: false, tmMin: 60,
        be: true, beStep: 2, beOff: 0.05, tr: true, trN: 1.5, trFrom: 3, trTp: false, fk: true, fkN: 1.5, fkFast: true, fkMin: 10,
        size: 'usd', usd: 200, maxOpen: 2, maxUsd: 600, cap: 5, dayLim: 0, ser: true, serN: 3, serWin: 1440, serPause: 60,
    });
    const PRESETS = {
        screens: { label: 'Як на знімках (NATR від 0,8, обсяг від 5 млн $)', cfg: BASE },
        speech: { label: 'Як автор казав у відео (NATR 2–4, обсяг від 75 млн $)',
            cfg: { ...BASE, flt: [{ m: 'natr', from: 2, to: 4 }, { m: 'vol24', from: 75e6, to: null }] } },
    };

    function controls() {
        const out = [];
        for (const s of SECTIONS) for (const g of s.groups) for (const r of g.rows) for (const x of r.p || []) if (x && x.k) out.push(x);
        return out;
    }
    const CONTROLS = controls();

    const finite = v => (typeof v === 'number' && Number.isFinite(v) ? v : typeof v === 'string' && v.trim() !== '' && Number.isFinite(+v) ? +v : null);
    const clamp = (v, a, b) => Math.min(b, Math.max(a, v));

    function normFilters(list) {
        const out = [];
        for (const f of Array.isArray(list) ? list : []) {
            if (!f || !METRICS[f.m] || out.length >= MAX_FILTERS) continue;
            const from = finite(f.from), to = finite(f.to);
            out.push({ m: f.m, from: from === null ? null : Math.max(0, from), to: to === null ? null : Math.max(0, to) });
        }
        return out;
    }

    // Будь-які дані (з форми чи з бази) → коректний конфіг: невідомі ключі відкинуто, числа в межах, вибір — лише дозволений
    function normalize(raw) {
        const o = raw && typeof raw === 'object' ? raw : {};
        const cfg = {};
        for (const x of CONTROLS) {
            const d = BASE[x.k], v = o[x.k];
            if (x.t === 'num') { const n = finite(v); cfg[x.k] = n === null ? d : clamp(n, x.min, x.max); }
            else if (x.t === 'chk') cfg[x.k] = typeof v === 'boolean' ? v : d;
            else if (x.t === 'seg') cfg[x.k] = x.o.some(([val, , dis]) => val === v && !dis) ? v : d;
            else if (x.t === 'syms') cfg[x.k] = (Array.isArray(v) ? v : []).map(s => String(s).trim().toUpperCase())
                .map(s => (/USDT$/.test(s) ? s : s + 'USDT')).filter(s => /^[A-Z0-9]{2,20}USDT$/.test(s))
                .filter((s, i, a) => a.indexOf(s) === i).slice(0, MAX_BL);
        }
        cfg.flt = o.flt === undefined ? BASE.flt.map(f => ({ ...f })) : normFilters(o.flt);
        return cfg;
    }

    // Межі фільтра: найсуворіша з однакових показників
    function bounds(cfg, m) {
        let lo = 0, hi = Infinity;
        for (const f of cfg.flt) if (f.m === m) { if (f.from !== null) lo = Math.max(lo, f.from); if (f.to !== null) hi = Math.min(hi, f.to); }
        return [lo, hi];
    }

    // Конфіг → параметри рушія. opt — для runSymbol, pf — для portfolio, bl — монети, які не торгуємо, tradfi — без акцій і сировини
    function toEngine(raw) {
        const c = normalize(raw);
        const [minNatr, maxNatr] = bounds(c, 'natr'), [minVol24, maxVol24] = bounds(c, 'vol24');
        const entry = c.app || !c.brk ? 'approach' : 'break';
        const opt = {
            side: c.side, minNatr, maxNatr, minVol24, maxVol24,
            zakol: c.zk ? c.zakol : 0, firstMax: c.first, stepMax: c.step, merge: c.merge,
            minLevels: c.minL, maxLevels: c.maxOn ? Math.max(c.minL, c.maxL) : 99, targetOff: c.tOff,
            entry, entryNatr: entry === 'approach' ? c.appN : c.brkN,
            againstCandles: c.cd ? c.cdN : 0, nearPrev: c.rev ? 1 : 0,
            pauseMin: c.pause / 60, coinBlockN: c.blkN, coinBlockMin: c.blkMin, dayLimit: c.dayLim,
            grid: c.take === 'one' ? 1 : c.gridN, gridPct: c.take === 'one' ? 100 : c.gridPct,
            stopMode: c.stop === 'entry' ? 'entry' : 'retest', stopOff: c.stopOff, stopReserve: c.stopRes,
            stopCap: c.cap > 0 ? c.cap : Infinity, timerMin: c.tm ? c.tmMin : Infinity,
            beAfter: c.be ? c.beStep : 0, beOff: c.beOff,
            trailNatr: c.tr ? c.trN : Infinity, trailFrom: c.tr ? c.trFrom : Infinity, trailAfterTp: c.trTp,
            fakeNatr: c.fk ? c.fkN : Infinity, fakeMin: c.fk ? (c.fkFast ? c.fkMin : Infinity) : -1,
        };
        const pf = {
            maxOpen: Math.max(1, Math.min(c.maxOpen, Math.floor(c.maxUsd / c.usd) || 1)),
            lossN: c.ser ? c.serN : Infinity, lossWin: c.serWin, lossPause: c.serPause,
        };
        return { opt, pf, stake: c.usd, bl: c.bl, tradfi: !c.tf };
    }

    const nf = (v, d = 2) => String(+(+v).toFixed(d)).replace('.', ',');
    const usdTxt = v => (v >= 1e6 ? nf(v / 1e6, 1) + ' млн $' : nf(v, 0) + ' $');

    // Підсумок розділу одним рядком — як заголовки розділів у конструкторі з відео
    function summary(raw) {
        const c = normalize(raw);
        const flt = c.flt.map(f => {
            const fmt = f.m === 'vol24' ? usdTxt : v => nf(v);
            const name = f.m === 'vol24' ? 'обсяг' : 'NATR';
            return f.to !== null ? `${name} ${f.from !== null ? fmt(f.from) : '0'}–${fmt(f.to)}` : `${name} від ${fmt(f.from || 0)}`;
        });
        const side = { long: 'лонг', short: 'шорт', both: 'обидва боки' }[c.side];
        const how = c.app || !c.brk ? `на підході до рівня на ${nf(c.appN)} NATR` : `при пробої рівня на ${nf(c.brkN)} NATR`;
        const stop = c.stop === 'entry' ? `стоп ${nf(c.stopRes)} % від входу` : `стоп за ретест-зоною + ${nf(c.stopOff)} NATR`;
        return {
            where: `Весь ринок · ${flt.length ? flt.join(' · ') : 'без фільтрів'}${c.tf ? ' · без TradFi' : ''}${c.bl.length ? ` · без ${c.bl.length} монет` : ''} · цілодобово`,
            cascade: `${side}: каскад ${c.minL}${c.maxOn ? '–' + c.maxL : '+'} рівнів на 1 хв з кроком до ${nf(c.step)} NATR, рівні ближче ${nf(c.merge)} % склеюємо`,
            entry: `Входимо ${how}${c.cd && c.cdN ? ', не проти останньої свічки' : ''}${c.rev ? ', не поруч із минулим входом' : ''}`,
            exit: `Тейк на верхньому рівні${c.take === 'grid' ? `, сіткою з ${c.gridN} (закриваємо ${nf(c.gridPct, 0)} %)` : ''}, ${stop}` +
                `${c.be ? `, беззбиток після ${c.beStep}-го тейка` : ''}${c.tr ? `, трейлінг ${nf(c.trN)} NATR` : ''}`,
            money: `${nf(c.usd, 0)} $ на угоду, не більше ${c.maxOpen} одночасно · всього в ринку до ${nf(c.maxUsd, 0)} $` +
                `${c.cap > 0 ? ` · стоп не далі ${nf(c.cap)} %` : ''}`,
        };
    }

    const api = { SECTIONS, METRICS, MAX_FILTERS, BASE, PRESETS, CONTROLS, normalize, toEngine, summary };
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
    else root.BosConfig = api;
})(typeof window !== 'undefined' ? window : globalThis);
