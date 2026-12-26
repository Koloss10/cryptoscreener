// Один запуск серверних алертів (раз на хвилину): правила → потрібні дані ринку → перевірка → події й Telegram.
// Правила й перевірка — alert-rules.js (deps.AlertRules). Уся робота з базою, мережею й Telegram передається через deps, тож запуск тестується без Deno (tests/alerts-server.test.mjs).
import { loadUniverse, loadMarket } from './market.mjs';

export const MAX_HITS_PER_RULE = 10;     // правило на «усі монети» не засипає чат за один запуск
export const MAX_LISTINGS = 10;          // більше нових монет за хвилину — це збій списку, а не лістинги
const TG_LIMIT = 3900;

const ruleFromRow = (R, r) => R.normalizeRule({ name: r.name, type: r.type, params: r.params, scope: r.scope, telegram: r.telegram, cooldownMin: r.cooldown_min });

export function messageFor(lines) {
    let text = '';
    for (const l of lines) {
        if ((text + l).length + 2 > TG_LIMIT) { text += '\n…'; break; }
        text += (text ? '\n\n' : '') + l;
    }
    return text;
}

export async function runAlerts(d) {
    const R = d.AlertRules;
    const now = d.now();
    const rows = (await d.listRules()) || [];
    const tests = (await d.pendingTests()) || [];
    const report = { rules: rows.length, hits: 0, sent: 0, errors: [] };
    if (!rows.length && !tests.length) return report;

    const all = rows.map(row => ({ row, rule: ruleFromRow(R, row) })).filter(x => x.rule);
    const isForm = it => it.rule.type === 'formation', items = all.filter(it => !isForm(it)), formItems = all.filter(isForm);
    let market = null, exchange = null, universe = [];
    if (items.length) {
        try {
            const u = await loadUniverse(d.fetchJson, d.prefer);
            exchange = u.exchange; universe = u.tickers.map(t => t.symbol);
            const need = { klines: new Set(), books: new Set(), oi: new Set() };
            for (const it of items) {
                it.symbols = R.ruleSymbols(it.rule, universe);
                const bag = R.NEEDS_KLINES.has(it.rule.type) ? need.klines : it.rule.type === 'density' ? need.books : it.rule.type === 'oi_change' ? need.oi : null;
                if (bag) it.symbols.forEach(s => bag.add(s));
                if (it.rule.type === 'corr') need.klines.add('BTCUSDT');
            }
            market = await loadMarket({ exchange, tickers: u.tickers, need, fetchJson: d.fetchJson, Metrics: d.Metrics, Density: d.Density, RowExtras: d.RowExtras });
            report.errors.push(...market.errors.slice(0, 10));
        } catch (e) {
            report.errors.push(String((e && e.message) || e).slice(0, 200));
        }
    }

    // Лістинги: порівняння зі списком монет попереднього запуску. Різке скорочення списку — збій, стан не чіпаємо.
    let newListings = [];
    if (market && items.some(it => it.rule.type === 'listing')) {
        const prev = await d.getState(`symbols:${exchange}`);
        const prevList = Array.isArray(prev) ? prev : [];
        if (universe.length >= prevList.length * 0.9) {
            newListings = R.diffListings(prevList, universe);
            if (newListings.length > MAX_LISTINGS) newListings = [];
            await d.setState(`symbols:${exchange}`, universe);
        }
    }

    // Формації рахує функція market за даними Bybit; тут лише читаємо готові сигнали, до біржі не ходимо
    let forms = null;
    if (formItems.length) {
        try { forms = (await d.recentForms(now - R.FORM_MAX_AGE)) || []; }
        catch (e) { report.errors.push('формації: ' + String((e && e.message) || e).slice(0, 200)); }
    }

    const outbox = new Map();     // user_id → рядки для Telegram
    const ready = [...(market ? items : []), ...(forms ? formItems : [])];
    if (ready.length) {
        const ctx = { ...(market ? { rows: market.rows, prices: market.prices, books: market.books, oi: market.oi } : {}), newListings, forms, now };
        for (const it of ready) {
            const res = R.evaluate(it.rule, ctx, it.row.state || {}, it.symbols || []);
            const hits = res.hits.slice(0, MAX_HITS_PER_RULE);
            const changed = hits.length || R.ONE_SHOT.has(it.rule.type) || (isForm(it) && String(res.state.seen) !== String((it.row.state || {}).seen));
            if (changed) await d.saveRule(it.row.id, { state: res.state, ...(hits.length ? { last_fired_at: new Date(now).toISOString() } : {}), ...(res.deactivate ? { active: false } : {}) });
            if (!hits.length) continue;
            report.hits += hits.length;
            const lines = hits.map(h => R.telegramText(it.rule, h, isForm(it) ? 'bybit' : exchange));
            await d.insertEvents(hits.map(h => ({ user_id: it.row.user_id, rule_id: it.row.id, rule_name: it.rule.name, symbol: h.symbol, text: h.text })));
            if (it.rule.telegram) {
                if (!outbox.has(it.row.user_id)) outbox.set(it.row.user_id, []);
                outbox.get(it.row.user_id).push(...lines);
            }
        }
    }

    for (const uid of new Set([...tests, ...outbox.keys()])) {
        const tg = await d.tgFor(uid);
        if (!tg || !tg.token || !tg.chat_id) continue;
        const lines = [...(tests.includes(uid) ? ['✅ Okavo Scope: Telegram підключено, сюди приходитимуть ваші алерти.'] : []), ...(outbox.get(uid) || [])];
        try {
            await d.sendTelegram(tg.token, tg.chat_id, messageFor(lines));
            report.sent++;
            await d.tgResult(uid, true, null, tests.includes(uid));
        } catch (e) {
            await d.tgResult(uid, false, String((e && e.message) || 'помилка').slice(0, 200), tests.includes(uid));
        }
    }
    return report;
}
