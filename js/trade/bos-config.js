// Конструктор стратегії «Злам структури»: ті самі розділи й поля, що й у конструкторі з відео (Где / Каскад / Вход /
// Выход / Деньги), перекладені українською. Чиста логіка без DOM: схема форми, готові набори, перевірка меж,
// короткі підсумки розділів і переклад у параметри рушія js/trade/bos-core.js (runSymbol і portfolio).
// Поля з off: true рушій не вміє (потоку угод і марк-ціни в історії немає) — форма показує їх сірими з поясненням.
// Рядки з when показуються лише тоді, коли потрібні (наприклад, налаштування ретесту — лише в режимі «Ретест»).
(function (root) {
    'use strict';

    // Частини рядка: текст або елемент { k, t: 'num' | 'chk' | 'seg' | 'syms', ... }
    const num = (k, min, max, step, extra = {}) => ({ k, t: 'num', min, max, step, ...extra });
    const chk = k => ({ k, t: 'chk' });
    const seg = (k, o) => ({ k, t: 'seg', o });
    const off = (l, text, soon = 'поки не працює') => ({ l, off: true, soon, p: [text] });
    const TFS = [[1, '1 хв'], [5, '5 хв'], [15, '15 хв'], [60, '1 год'], [240, '4 год']];
    const DAYS = ['Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб', 'Нд'];
    // Сесії бірж за UTC, як у конструкторі з відео
    const SESSIONS = { sAs: [0, 9, 'Азія 00–09'], sEu: [7, 16, 'Європа 07–16'], sUs: [13, 22, 'США 13–22'] };
    const MAX_WINS = 3, MAX_SHARES = 20;

    const SECTIONS = [
        { id: 'where', title: 'Де', groups: [
            { title: 'Ринок', rows: [
                { l: 'Режим', p: [seg('mode', [['market', 'Весь ринок'], ['one', 'Одна монета']])] },
                { l: 'Монета', when: c => c.mode === 'one', p: ['Торгуємо лише', { k: 'coin', t: 'sym' }] },
            ] },
            { title: 'Фільтри скрінера', rows: [{ l: 'Фільтри', filters: true }] },
            { title: 'Винятки', rows: [
                { l: 'Чорний список', p: ['Не торгуємо', { k: 'bl', t: 'syms' }] },
                { l: 'TradFi', p: [chk('tf'), 'Не торгуємо акції, індекси й сировину'] },
            ] },
            { title: 'Розклад', rows: [
                { l: 'Дні', p: [seg('days', [['all', 'Щодня'], ['wd', 'Будні'], ['we', 'Вихідні'], ['own', 'Свої']])] },
                { l: '', when: c => c.days === 'own', p: [{ k: 'dset', t: 'days' }] },
                { l: 'Сесії', p: [chk('sAs'), SESSIONS.sAs[2], chk('sEu'), SESSIONS.sEu[2], chk('sUs'), SESSIONS.sUs[2], 'UTC'] },
                { l: 'Свої години', p: [{ k: 'win', t: 'wins' }] },
                { l: 'Коли входимо', sched: true, p: [] },
            ] },
        ] },
        { id: 'cascade', title: 'Каскад', groups: [
            { rows: [{ l: 'Торгуємо', p: [seg('side', [['long', 'Лонг'], ['short', 'Шорт'], ['both', 'Обидва']]),
                'Лонг — каскад над ціною, шорт — каскад під ціною'] }] },
            { title: 'Які рівні беремо', rows: [
                { l: 'Таймфрейми', p: ['Рівні з', { k: 'tfs', t: 'tfs' }] },
                { l: 'Дотики', p: ['Рівень підтверджено від', num('touch', 1, 10, 1), 'разів (кілька вершин на одній ціні)'] },
                { l: 'Закол', p: [chk('zk'), 'Прощаємо проколотий рівень, якщо свічка закрилась за ним не далі', num('zakol', 0.05, 5, 0.05), '× NATR'] },
            ] },
            { title: 'Який каскад торгуємо', rows: [
                { l: 'Дальність', p: ['Перший рівень не далі', num('first', 0.1, 20, 0.1), '% від ціни'] },
                { l: 'Крок', p: ['Сусідні рівні не далі', num('step', 0.5, 50, 0.5), '× NATR один від одного'] },
                { l: 'Склейка', p: ['Рівні ближче', num('merge', 0, 5, 0.05), '% рахуємо одним'] },
                { l: 'Розмір', p: ['У каскаді від', num('minL', 1, 10, 1), 'рівнів', chk('maxOn'), 'але не більше', num('maxL', 1, 10, 1)] },
                { l: 'Ціль', p: ['Тейк на', seg('tgt', [['top', 'верхньому рівні'], ['n', 'рівні №']])] },
                { l: '', when: c => c.tgt === 'n', p: ['Рівень №', num('tgtN', 2, 10, 1), '(вхідний рівень — №1)'] },
                { l: '', p: ['не доходячи', num('tOff', 0, 10, 0.1), '× NATR'] },
            ] },
        ] },
        { id: 'entry', title: 'Вхід', groups: [
            { rows: [{ l: 'Як входимо', p: [seg('how', [['break', 'Одразу на пробої'], ['retest', 'Ретест'], ['reaction', 'Реакція від рівня']])] }] },
            { title: 'Входимо, коли', rows: [
                { l: 'Підхід', when: c => c.how === 'break', p: [chk('app'), 'Ціна підійшла до рівня не далі', num('appN', 0, 5, 0.05), '× NATR'] },
                { l: 'Пробій', p: [chk('brk'), 'Ціна пройшла рівень на', num('brkN', 0, 5, 0.05), '× NATR'] },
                { l: 'Ретест', when: c => c.how === 'retest', p: ['Після пробою ціна повернулась до рівня в межах ±', num('rtZ', 0.05, 5, 0.05),
                    '× NATR, чекаємо до', num('rtWait', 60, 86400, 60), 'с'] },
                { l: 'Реакція', when: c => c.how === 'reaction', p: ['Після пробою ціна торкнулась рівня не далі', num('reZ', 0.05, 5, 0.05), '× NATR,'] },
                { l: '', when: c => c.how === 'reaction', p: ['потім', num('reN', 0, 10, 1), 'свічок поспіль від рівня', seg('reAnd', [['or', 'або'], ['and', 'і']]),
                    'хід', num('reMove', 0.05, 10, 0.05), '× NATR від дотику; усе за', num('reWin', 1, 1440, 1), 'хв'] },
                off('Стрічка', 'Потік угод у бік пробою прискорився', 'немає даних: потоку угод в історії немає, тому не перевірити'),
            ] },
            { title: 'Тільки якщо', rows: [
                { l: 'Свічки', p: [chk('cd'), 'Не входимо проти останніх', num('cdN', 0, 10, 1), 'свічок'] },
                { l: 'Проторговка', p: [chk('cons'), 'Перед входом ціна', num('consMin', 2, 240, 1), 'хв стояла в діапазоні до', num('consW', 0.1, 20, 0.1), '× NATR'] },
                { l: 'Обсяг', p: [chk('vol'), 'Свічка перед входом у', num('volX', 1.1, 20, 0.1), 'раза більша за середню за', num('volWin', 5, 240, 1), 'хв'] },
                { l: 'Розгін', p: [chk('acc'), 'Ціна підійшла до рівня не різкіше', num('accN', 0.1, 20, 0.1), '× NATR за', num('accMin', 5, 30, 1), 'хв'] },
                { l: 'Зворотний пробій', p: [chk('rev'), 'Не торгуємо поруч із минулим входом'] },
            ] },
            { title: 'Перезаходи', rows: [
                { l: 'Пауза', p: ['Після угоди чекаємо', num('pause', 0, 86400, 60), 'с'] },
                { l: 'Блок монети', p: ['Після', num('blkN', 0, 20, 1), 'стопів підряд блокуємо монету на', num('blkMin', 1, 10080, 1), 'хв'] },
            ] },
        ] },
        { id: 'exit', title: 'Вихід', groups: [
            { title: 'Прибуток', rows: [
                { l: 'Тейк', p: [seg('take', [['one', 'Один тейк'], ['grid', 'Сітка']]), 'до цільового рівня каскаду'] },
                { l: 'Сітка', when: c => c.take === 'grid', p: [num('gridN', 1, 20, 1), 'ступенів', seg('gridMode', [['even', 'рівно до цілі'], ['lv', 'на рівнях каскаду']]),
                    'закриваємо', num('gridPct', 10, 100, 5), '% позиції'] },
                { l: 'Частки', when: c => c.take === 'grid', p: [seg('shareMode', [['eq', 'Порівну'], ['own', 'Свої частки']])] },
                { l: '', when: c => c.take === 'grid' && c.shareMode === 'own', p: ['Частки ступенів, % позиції:', { k: 'shares', t: 'nums' }] },
            ] },
            { title: 'Стоп', rows: [
                { l: 'Де', p: [seg('stop', [['entry', 'Від входу'], ['candle', 'За свічкою пробою'], ['retest', 'За ретест-зоною']])] },
                { l: 'Відступ', p: ['За ретест-зону чи свічку на', num('stopOff', 0, 5, 0.05), '× NATR, запасний стоп (і стоп «від входу»)', num('stopRes', 0.1, 20, 0.1), '%'] },
                { l: 'Ретест-зона', when: c => c.stop === 'retest', p: ['Екстремум останніх', num('swing', 5, 240, 1), 'хв'] },
                off('Спрацювання', 'За біржовою ціною', 'марк-ціна — немає даних в історії, тому не перевірити'),
                { l: 'Таймер', p: [chk('tm'), 'Закриваємо угоду через', num('tmMin', 1, 10080, 1), 'хв'] },
            ] },
            { title: 'Ведення угоди', rows: [
                { l: 'Беззбиток', p: [chk('be'), 'Після часткового тейка переносимо стоп у беззбиток зі ступені №', num('beStep', 1, 20, 1), 'зі зсувом у плюс', num('beOff', 0, 5, 0.01), '%'] },
                { l: 'Беззбиток за ходом', p: [chk('beM'), 'Після ходу ціни на', num('beMN', 0.1, 50, 0.1), '× NATR стоп — у вхід (зсув — як у рядку вище)'] },
                { l: 'Ступені', p: [chk('stepS'), 'Після кожної наступної ступені сітки стоп — на ціну попередньої'] },
                { l: 'Боковик', p: [chk('box'), 'Ціна', num('boxMin', 2, 240, 1), 'хв у діапазоні до', num('boxW', 0.1, 20, 0.1), '× NATR — стоп за його край +', num('boxOff', 0, 5, 0.05), '× NATR'] },
                { l: 'Трейлінг', p: [chk('tr'), 'Стоп їде за ціною на', num('trN', 0.1, 20, 0.1), '× NATR, вмикаємо після ходу', num('trFrom', 0, 50, 0.5), '× NATR'] },
                { l: '', p: [chk('trTp'), 'лише після часткового тейка'] },
            ] },
            { title: 'Аварійні виходи', rows: [
                { l: 'Хибний пробій', p: [chk('fk'), 'Ціна повернулась за вхідний рівень на', num('fkN', 0.1, 10, 0.1), '× NATR', chk('fkFast'), 'швидко — у перші', num('fkMin', 1, 1440, 1), 'хв'] },
                { l: 'Перешкода', p: [chk('ob'), 'Ціна дійшла до рівня каскаду попереду (у плюсі від', num('obMin', 0, 20, 0.1), '× NATR) і відкотилась на',
                    num('obBack', 0.1, 10, 0.1), '× NATR — виходимо (зони — лише рівні каскаду)'] },
                off('Розворот стрічки', 'Потік угод проти позиції прискорився', 'немає даних: потоку угод в історії немає, тому не перевірити'),
            ] },
        ] },
        { id: 'money', title: 'Гроші', groups: [
            { title: 'Біржа й акаунт', rows: [off('Біржа', 'Та сама, що в налаштуваннях бота вище: лише Bybit Demo або Binance Testnet', 'налаштовується вище')] },
            { title: 'Розмір позиції', rows: [
                { l: 'Рахуємо', p: [seg('size', [['usd', 'Сума в $'], ['pct', '% від балансу']])] },
                { l: 'На угоду', when: c => c.size === 'usd', p: ['Вкладаємо', num('usd', 5, 5000, 5), '$ у кожну угоду'] },
                { l: 'На угоду', when: c => c.size === 'pct', p: ['Вкладаємо', num('pct', 0.5, 100, 0.5), '% балансу в кожну угоду (на історії — від 1000 $)'] },
                { l: 'Ліміти', when: c => c.size === 'usd', p: ['Одночасно не більше', num('maxOpen', 1, 20, 1), 'угод, всього в ринку до', num('maxUsd', 5, 100000, 5), '$'] },
                { l: 'Ліміти', when: c => c.size === 'pct', p: ['Одночасно не більше', num('maxOpenP', 1, 20, 1), 'угод, всього в ринку до', num('maxPct', 0.5, 100, 0.5), '% балансу'] },
            ] },
            { title: 'Ризик угоди', rows: [
                { l: 'Стеля стопа', p: ['Стоп не далі', num('cap', 0, 50, 0.5), '% від ціни входу (0 — без стелі)'] },
                { l: '', p: [chk('capSkip'), 'Стоп далі стелі — не входимо (інакше підтягуємо стоп до стелі)'] },
            ] },
            { title: 'Частота входів', rows: [{ l: 'Ліміт входів', p: ['Не більше', num('dayLim', 0, 100, 1), 'угод у монету за добу (0 — без ліміту)'] }] },
            { title: 'Автостоп бота', rows: [
                { l: 'Серія стопів', p: [chk('ser'), 'Після', num('serN', 1, 50, 1), 'стопів у мінус за', num('serWin', 1, 10080, 1), 'хв ставимо входи на паузу на', num('serPause', 1, 10080, 1), 'хв'] },
            ] },
        ] },
    ];

    // Фільтри скрінера: показник, межі «від — до» (порожньо — без межі). Інших показників рушій поки не рахує.
    const METRICS = { natr: { label: 'NATR, %', step: 0.1 }, vol24: { label: 'Обсяг за 24 год, $', step: 1e6 } };
    const MAX_FILTERS = 4, MAX_BL = 30, DEPOSIT = 1000;

    // Бот автора з відео: остаточні знімки (Short, 6 тейків на 80 %, стоп за ретест-зоною, 2 угоди, стеля 5 %, серія 3 стопи / 1440 хв).
    // Видимі фільтри — NATR від 0,8 і обсяг від 5 млн $ (третій фільтр на знімках не видно), закол — 0,3 NATR (пізніший знімок).
    const BASE = Object.freeze({
        mode: 'market', flt: [{ m: 'natr', from: 0.8, to: null }, { m: 'vol24', from: 5e6, to: null }], bl: [], tf: true,
        side: 'short', zk: true, zakol: 0.3, first: 2, step: 8, merge: 0.3, minL: 2, maxOn: true, maxL: 4, tOff: 0,
        how: 'break', app: true, appN: 0.3, brk: false, brkN: 0.2, cd: true, cdN: 1, rev: true, pause: 3600, blkN: 0, blkMin: 60,
        take: 'grid', gridN: 6, gridPct: 80, stop: 'retest', stopOff: 0.2, stopRes: 4, tm: false, tmMin: 60,
        be: true, beStep: 2, beOff: 0.05, tr: true, trN: 1.5, trFrom: 3, trTp: false, fk: true, fkN: 1.5, fkFast: true, fkMin: 10,
        size: 'usd', usd: 200, maxOpen: 2, maxUsd: 600, cap: 5, dayLim: 0, ser: true, serN: 3, serWin: 1440, serPause: 60,
        // Етап 2 (19.12): за замовчуванням усе вимкнено — поведінка та сама, що й до нього (тест «знімок toEngine(BASE)»)
        coin: '', days: 'all', dset: [true, true, true, true, true, true, true], sAs: false, sEu: false, sUs: false, win: [],
        tfs: [1], touch: 1, tgt: 'top', tgtN: 2, rtZ: 0.3, rtWait: 900, reZ: 0.3, reN: 2, reAnd: 'or', reMove: 0.5, reWin: 30,
        cons: false, consMin: 20, consW: 1.5, vol: false, volX: 2, volWin: 20, acc: false, accN: 3, accMin: 15,
        gridMode: 'even', shareMode: 'eq', shares: [], swing: 30, beM: false, beMN: 1, stepS: false,
        box: false, boxMin: 10, boxW: 1, boxOff: 0.1, ob: false, obMin: 0.5, obBack: 0.5,
        pct: 5, maxOpenP: 3, maxPct: 15, capSkip: false,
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
            else if (x.t === 'syms') cfg[x.k] = (Array.isArray(v) ? v : []).map(sym).filter(Boolean)
                .filter((s, i, a) => a.indexOf(s) === i).slice(0, MAX_BL);
            else if (x.t === 'sym') cfg[x.k] = sym(v) || '';
            else if (x.t === 'days') cfg[x.k] = Array.isArray(v) && v.length === 7 ? v.map(b => b === true) : d.slice();
            else if (x.t === 'tfs') {
                const set = (Array.isArray(v) ? v : d).map(Number).filter(tf => TFS.some(([m]) => m === tf));
                cfg[x.k] = set.length ? TFS.map(([m]) => m).filter(m => set.includes(m)) : [1];
            } else if (x.t === 'wins') cfg[x.k] = (Array.isArray(v) ? v : []).map(w => w && [finite(w.a), finite(w.b)])
                .filter(w => w && w[0] !== null && w[1] !== null).slice(0, MAX_WINS)
                .map(([a, b]) => ({ a: clamp(Math.round(a), 0, 23), b: clamp(Math.round(b), 1, 24) })).filter(w => w.a !== w.b);   // 18–18 — порожнє вікно
            else if (x.t === 'nums') {
                let left = 100;
                cfg[x.k] = [];
                for (const n of (Array.isArray(v) ? v : []).map(finite)) {
                    if (n === null || n <= 0 || cfg[x.k].length >= MAX_SHARES) continue;
                    const q = Math.min(left, clamp(Math.round(n * 10) / 10, 0.5, 100));
                    if (q < 0.5) break;
                    cfg[x.k].push(q); left -= q;
                }
            }
        }
        cfg.flt = o.flt === undefined ? BASE.flt.map(f => ({ ...f })) : normFilters(o.flt);
        cfg.live = o.live === true;   // торгувати стратегією на сервері (Bybit Demo) — лише строго true
        return cfg;
    }

    // Назва монети → контракт USDT (BTC → BTCUSDT); невалідна — порожньо
    function sym(v) {
        let s = String(v == null ? '' : v).trim().toUpperCase();
        if (!s) return '';
        if (!/USDT$/.test(s)) s += 'USDT';
        return /^[A-Z0-9]{2,20}USDT$/.test(s) ? s : '';
    }

    // Розклад → 168 позначок (тиждень з понеділка × 24 год UTC); null — без обмежень (щодня й цілодобово)
    function schedMask(raw) {
        const c = normalize(raw);
        const day = { all: [1, 1, 1, 1, 1, 1, 1], wd: [1, 1, 1, 1, 1, 0, 0], we: [0, 0, 0, 0, 0, 1, 1] }[c.days] || c.dset.map(Number);
        const hrs = new Array(24).fill(0), spans = [];
        for (const [k, [a, b]] of Object.entries(SESSIONS)) if (c[k]) spans.push([a, b]);
        for (const w of c.win) spans.push([w.a, w.b]);
        if (!spans.length) hrs.fill(1);
        for (const [a, b] of spans) for (let h = 0; h < 24; h++) if (a < b ? h >= a && h < b : h >= a || h < b) hrs[h] = 1;   // a > b — через північ
        const mask = [];
        for (let dd = 0; dd < 7; dd++) for (let h = 0; h < 24; h++) mask.push(day[dd] && hrs[h] ? 1 : 0);
        return mask.every(Boolean) ? null : mask;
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
        const entry = c.how !== 'break' ? c.how : c.app || !c.brk ? 'approach' : 'break';
        const own = c.take === 'grid' && c.shareMode === 'own' && c.shares.length ? c.shares : null;
        const opt = {
            side: c.side, minNatr, maxNatr, minVol24, maxVol24,
            zakol: c.zk ? c.zakol : 0, firstMax: c.first, stepMax: c.step, merge: c.merge,
            minLevels: c.minL, maxLevels: c.maxOn ? Math.max(c.minL, c.maxL) : 99, targetOff: c.tOff,
            entry, entryNatr: entry === 'approach' ? c.appN : c.brkN,
            levelTfs: c.tfs.slice(), minTouches: c.touch, targetN: c.tgt === 'n' ? c.tgtN : 0,
            rtZone: c.rtZ, rtWait: c.rtWait, reZone: c.reZ, reN: c.reN, reMove: c.reMove, reWin: c.reWin, reAnd: c.reAnd === 'and',
            consMin: c.cons ? c.consMin : 0, consW: c.consW, volX: c.vol ? c.volX : 0, volWin: c.volWin,
            accMin: c.acc ? c.accMin : 0, accN: c.accN, sched: schedMask(c),
            gridLevels: c.take === 'grid' && c.gridMode === 'lv', shares: own ? own.slice() : null, swingWin: c.swing,
            capSkip: c.capSkip, beMove: c.beM ? c.beMN : Infinity, stepStop: c.stepS,
            boxMin: c.box ? c.boxMin : Infinity, boxW: c.boxW, boxOff: c.boxOff, obMin: c.ob ? c.obMin : Infinity, obBack: c.obBack,
            againstCandles: c.cd ? c.cdN : 0, nearPrev: c.rev ? 1 : 0,
            pauseMin: c.pause / 60, coinBlockN: c.blkN, coinBlockMin: c.blkMin, dayLimit: c.dayLim,
            grid: c.take === 'one' ? 1 : own ? own.length : c.gridN, gridPct: c.take === 'one' ? 100 : own ? own.reduce((a, b) => a + b, 0) : c.gridPct,
            stopMode: c.stop, stopOff: c.stopOff, stopReserve: c.stopRes,
            stopCap: c.cap > 0 ? c.cap : Infinity, timerMin: c.tm ? c.tmMin : Infinity,
            beAfter: c.be ? c.beStep : 0, beOff: c.beOff,
            trailNatr: c.tr ? c.trN : Infinity, trailFrom: c.tr ? c.trFrom : Infinity, trailAfterTp: c.trTp,
            fakeNatr: c.fk ? c.fkN : Infinity, fakeMin: c.fk ? (c.fkFast ? c.fkMin : Infinity) : -1,
        };
        const pct = c.size === 'pct';
        const pf = {
            maxOpen: pct ? Math.max(1, Math.min(c.maxOpenP, Math.floor(c.maxPct / c.pct) || 1))
                : Math.max(1, Math.min(c.maxOpen, Math.floor(c.maxUsd / c.usd) || 1)),
            lossN: c.ser ? c.serN : Infinity, lossWin: c.serWin, lossPause: c.serPause,
        };
        // % балансу: на історії — від депозиту DEPOSIT $ без реінвестування; наживо сервер мусить обмежити суму жорсткою стелею в $
        return { opt, pf, stake: pct ? DEPOSIT * c.pct / 100 : c.usd, sizePct: pct ? c.pct : null, bl: c.bl, tradfi: !c.tf,
            coin: c.mode === 'one' && c.coin ? c.coin : null, size: c.size, live: c.live };
    }

    const nf = (v, d = 2) => String(+(+v).toFixed(d)).replace('.', ',');
    const usdTxt = v => (v >= 1e6 ? nf(v / 1e6, 1) + ' млн $' : nf(v, 0) + ' $');

    const TF_TXT = Object.fromEntries(TFS);
    const DAYS_TXT = { all: '', wd: 'будні', we: 'вихідні' };

    // Розклад словами: «будні · Азія 00–09, 18–22 UTC» або «цілодобово»
    function schedTxt(c) {
        if (!schedMask(c)) return 'цілодобово';
        const days = c.days === 'own' ? (c.dset.some(Boolean) ? DAYS.filter((_, i) => c.dset[i]).join(', ') : 'жодного дня') : DAYS_TXT[c.days];
        const hrs = [...Object.keys(SESSIONS).filter(k => c[k]).map(k => SESSIONS[k][2]),
            ...c.win.map(w => `${String(w.a).padStart(2, '0')}–${String(w.b).padStart(2, '0')}`)];
        return [days, hrs.length ? hrs.join(', ') + ' UTC' : 'цілодобово'].filter(Boolean).join(' · ');
    }

    // Підсумок розділу одним рядком — як заголовки розділів у конструкторі з відео
    function summary(raw) {
        const c = normalize(raw);
        const flt = c.flt.map(f => {
            const fmt = f.m === 'vol24' ? usdTxt : v => nf(v);
            const name = f.m === 'vol24' ? 'обсяг' : 'NATR';
            return f.to !== null ? `${name} ${f.from !== null ? fmt(f.from) : '0'}–${fmt(f.to)}` : `${name} від ${fmt(f.from || 0)}`;
        });
        const side = { long: 'лонг', short: 'шорт', both: 'обидва боки' }[c.side];
        const how = c.how === 'retest' ? `на ретесті: пробій на ${nf(c.brkN)} NATR і повернення до рівня в межах ±${nf(c.rtZ)} NATR`
            : c.how === 'reaction' ? `на реакції від рівня після пробою на ${nf(c.brkN)} NATR`
            : c.app || !c.brk ? `на підході до рівня на ${nf(c.appN)} NATR` : `при пробої рівня на ${nf(c.brkN)} NATR`;
        const stop = c.stop === 'entry' ? `стоп ${nf(c.stopRes)} % від входу` : c.stop === 'candle' ? `стоп за свічкою пробою + ${nf(c.stopOff)} NATR`
            : `стоп за ретест-зоною + ${nf(c.stopOff)} NATR`;
        const only = [c.cons && `після боковика ${c.consMin} хв`, c.vol && `зі сплеском обсягу ×${nf(c.volX)}`, c.acc && 'без різкого розгону'].filter(Boolean);
        const own = c.take === 'grid' && c.shareMode === 'own' && c.shares.length;
        const grid = c.take !== 'grid' ? '' : own ? `, сіткою з ${c.shares.length} (свої частки, разом ${nf(c.shares.reduce((a, b) => a + b, 0), 1)} %)`
            : `, сіткою з ${c.gridN}${c.gridMode === 'lv' ? ' на рівнях каскаду' : ''} (закриваємо ${nf(c.gridPct, 0)} %)`;
        const market = c.mode === 'one' ? (c.coin ? `Лише ${c.coin.replace(/USDT$/, '')}` : 'Одна монета — виберіть її') : 'Весь ринок';
        const money = c.size === 'pct' ? `${nf(c.pct)} % балансу на угоду, не більше ${c.maxOpenP} одночасно · всього в ринку до ${nf(c.maxPct)} %`
            : `${nf(c.usd, 0)} $ на угоду, не більше ${c.maxOpen} одночасно · всього в ринку до ${nf(c.maxUsd, 0)} $`;
        return {
            where: `${market} · ${flt.length ? flt.join(' · ') : 'без фільтрів'}${c.tf ? ' · без TradFi' : ''}${c.bl.length ? ` · без ${c.bl.length} монет` : ''} · ${schedTxt(c)}`,
            cascade: `${side}: каскад ${c.minL}${c.maxOn ? '–' + c.maxL : '+'} рівнів на ${c.tfs.map(t => TF_TXT[t]).join(', ')} з кроком до ${nf(c.step)} NATR, ` +
                `рівні ближче ${nf(c.merge)} % склеюємо${c.touch > 1 ? `, від ${c.touch} дотиків` : ''}`,
            entry: `Входимо ${how}${c.how === 'break' && c.cd && c.cdN ? ', не проти останньої свічки' : ''}${c.rev ? ', не поруч із минулим входом' : ''}` +
                `${only.length ? ', ' + only.join(', ') : ''}`,
            exit: `Тейк на ${c.tgt === 'n' ? `рівні №${c.tgtN}` : 'верхньому рівні'}${grid}, ${stop}` +
                `${c.be ? `, беззбиток після ${c.beStep}-го тейка` : ''}${c.beM ? `, беззбиток після ходу ${nf(c.beMN)} NATR` : ''}` +
                `${c.stepS ? ', ступінчастий стоп' : ''}${c.tr ? `, трейлінг ${nf(c.trN)} NATR` : ''}${c.ob ? ', вихід на перешкоді' : ''}`,
            money: money + `${c.cap > 0 ? ` · стоп не далі ${nf(c.cap)} %${c.capSkip ? ' (інакше не входимо)' : ''}` : ''}`,
        };
    }

    // Акції, фонди, індекси, валюти й сировина (TradFi) — автор їх виключав; список складено вручну за назвами контрактів Binance.
    // Потрібен і перевірці на історії (tools/bos-backtest.mjs), і серверному боту (вибір монет наживо).
    const TRADFI = Object.freeze((
        'AAOI AAPL ABBV ACN ADBE AKAM ALAB AMAT AMC AMDL AMD AMGN AMZN ANET ANTHROPIC APLD ARM ASML ASTS AVGO AXTI' + ' ' +
        'BABA BAC BITO BMNR BRKB BYD CCJ CEG CIEN COHR COIN COST CRCL CRDO CRM CRML CRWD CRWV CSCO CSOPSAMSUNG2L' + ' ' +
        'CSOPSKHYNIX2L CVNA CXMT DDOG DELL DIS DJT DKNG EBAY EWJ EWY EWZS EWZ FLNC GDX GEV GLW GME GOOGL GTLB HANA' + ' ' +
        'HANMI HIMS HK0625 HK0700 HK0992 HK1810 HK1888 HOOD HPE HUT HYUNDAI IBIT IBKR IBM IGV INTC IONQ IREN IWM JNJ' + ' ' +
        'JPM KLAC KODEX200 KUAISHOU LGELECTRONICS LITE LLY LRCX MARA MCD MDB MELI MEITUAN META MRK MRNA MRVL MSFT' + ' ' +
        'MSTR MSTU MU MUU NATGAS NAVER NBIS NFLX NIO NKE NOK NOW NVDA NVDL NVO OKLO OPENAI ORCL OXY PANW PDD PFE PLTR' + ' ' +
        'POPMART PYPL QCOM QQQ RDDT RDW RIVN RKLB SAMSUNGEM SAMSUNG SHOP SKHYNIX SKHY SLX SMCI SMH SMR SNDK SNOW SNPS' + ' ' +
        'SOFI SONY SOXL SOXS SOXX SPY SQQQ TEM TENCENT TMF TQQQ TSLA TSLL TSM TTWO TXN TZA UBER UNH UNITREE URNM UVXY' + ' ' +
        'VKTX WDC WMT XBI XIAOMI XLE XOM ZHIPU MINIMAX ZHONGJI CL COPPER BZ XAU XAG XAUT XPT XPD PAXG USDBRL USDC' + ' ' +
        'BTCDOM DEFI'
    ).split(' ').map(x => x + 'USDT'));

    const api = { SECTIONS, TRADFI, METRICS, MAX_FILTERS, BASE, PRESETS, CONTROLS, TFS, DAYS, normalize, toEngine, summary, schedMask };
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
    else root.BosConfig = api;
})(typeof window !== 'undefined' ? window : globalThis);
