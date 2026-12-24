// Що бот сторожить і чим закінчились сигнали (розділ «Сторожить / Сетапи / Пропуски» вкладки «Бот»).
// bos-runner.mjs передає сюди факти запуску; запис — раз наприкінці: таблиця bot_setups і знімок bot_settings.watch (пише лише сервер).
// Облік ніколи не заважає торгівлі: збій запису лише в журнал функції. Тести: tests/bot-watch.test.mjs.

export const KEEP_DAYS = 7;
export const ITEMS_MAX = 120;       // рядків знімка (стратегія × монета)
const SETUPS_MAX = 100;             // сигналів за один запуск
const BOOK_MIN = 15;                // заявка в стакані дає сигнал щохвилини: пропуск записуємо раз на 15 хв
const short = e => String((e && e.message) || e).slice(0, 160);
const cut = (v, n) => (v ? String(v).slice(0, n) : null);
const num = v => (Number.isFinite(v) ? +v.toPrecision(8) : null);

export function createWatch({ uid, deps, nowMs, bookIds = [] }) {
    const setups = new Map(), items = [];
    let why = null;
    return {
        // Причина, з якої нових входів зараз немає: { code, text }
        hold(code, text) { why = { code, text: cut(text, 200) }; },
        // Чого чекає стратегія на монеті: w — StratCore.liveState(...).watch, DN.bookWatch або { k: 'text', t }
        item(id, sym, w, block = null) { if (w && items.length < ITEMS_MAX) items.push({ id, sym, ...w, ...(block ? { b: block } : {}) }); },
        // Сигнал: out = null — увійшов; { code, text } — пропустив
        setup(id, sym, { dir, sig, price, level }, out) {
            const at = out && bookIds.includes(id) ? Math.floor(sig / BOOK_MIN) * BOOK_MIN : sig;
            setups.set([id, sym, at].join('|'), { strategy: id, symbol: sym, side: dir > 0 ? 'long' : dir < 0 ? 'short' : null, sig: at, price: num(price), level: num(level),
                outcome: out ? 'skipped' : 'entered', reason: out ? out.code : null, note: out ? cut(out.text, 200) : null });
        },
        async flush() {
            const list = [...setups.values()].slice(0, SETUPS_MAX);
            try { if (deps.saveSetups && (list.length || Math.floor(nowMs / 60e3) % 60 === 0)) await deps.saveSetups(uid, list, new Date(nowMs - KEEP_DAYS * 864e5).toISOString()); }
            catch (e) { console.error('bot setups failed:', short(e)); }
            try { if (deps.saveWatch) await deps.saveWatch(uid, { at: new Date(nowMs).toISOString(), why, items }); }
            catch (e) { console.error('bot watch failed:', short(e)); }
        },
    };
}
