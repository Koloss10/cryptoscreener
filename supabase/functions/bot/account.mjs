// Кілька ботів на одному рахунку біржі: черга, спільні ліміти й зайняті монети. Без мережі й бази. Тести: tests/bots.test.mjs.
// Рахунок один, тож дві угоди на одній монеті злились би в одну позицію: монету тримає лише один бот.
// Остання межа — у базі (bot_trades_one_coin і bot_trade_guard, міграція *_bots.sql): вона діє, навіть якщо тут щось не враховано.

const MIN = 60e3;

// Рядки bot_due_users → [[боти користувача], …]; щохвилини починає інший бот, щоб перший у списку не мав переваги
export function queues(rows, now) {
    const by = new Map();
    for (const r of rows || []) by.set(r.user_id, [...(by.get(r.user_id) || []), r]);
    return [...by.values()].map(list => { const k = Math.floor(now / MIN) % list.length; return [...list.slice(k), ...list.slice(0, k)]; });
}

// Скільки можна шукати входи цьому боту: решту часу запуску ділимо порівну між ботами, що ще чекають
export const deadline = (now, end, left) => now + Math.max(0, end - now) / Math.max(1, left);

// Стан рахунку для бота u перед пошуком входів.
// st: { open: [{ bot_id, symbol, exchange }], today: [{ pnl }] } — угоди ВСІХ ботів користувача; bots: [{ bot_id, name, enabled, deposit }] — боти цього користувача
// (deposit уже з normalizeBot).
// Повертає { block: { code, text } | null, holder(symbol) → назва іншого бота, що тримає монету, або null }
export function accountGate(u, bots, st, exchange) {
    const nameOf = id => { const b = bots.find(x => x.bot_id === id); return b && b.name ? `«${b.name}»` : 'інший бот'; };
    const held = new Map(st.open.filter(t => t.bot_id !== u.bot_id && (t.exchange || 'bybit') === exchange).map(t => [t.symbol, nameOf(t.bot_id)]));
    const holder = sym => held.get(sym) || null;
    const room = +u.max_open || 3, pct = +u.loss_pct || 3;
    if (st.open.length >= room) return { holder, block: { code: 'account', text: `Спільний ліміт: в усіх ботів разом відкрито ${st.open.length} з ${room} угод.` } };
    const deposits = bots.filter(b => b.enabled).map(b => b.deposit);
    const limit = (deposits.length ? Math.min(...deposits) : 0) * pct / 100;
    const loss = -st.today.reduce((a, x) => a + (+x.pnl || 0), 0);
    if (limit > 0 && loss >= limit) return { holder, block: { code: 'account', text: `Спільний ліміт збитку за добу досягнуто: ${loss.toFixed(2)} з ${limit.toFixed(2)} USDT. Нових угод до кінця доби немає.` } };
    return { holder, block: null };
}

// База не дала записати угоду, ордер не надсилали: { code, text } або null (інша помилка)
export function refusal(e) {
    const m = String((e && e.message) || '');
    if (/bot stopped/.test(m)) return { code: 'off', text: 'щойно зупинено' };
    if (/bot account full/.test(m)) return { code: 'account', text: 'в усіх ботів разом уже немає місця' };
    if (/bot_trades_one_coin/.test(m)) return { code: 'other', text: 'монету вже тримає інший бот' };
    return null;
}
