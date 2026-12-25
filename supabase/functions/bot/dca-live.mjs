// Усереднення (DCA) наживо на Bybit Demo: перший ордер ринком, страхувальні — лімітами нижче (для Short — вище),
// тейк — лімітний reduceOnly від середньої ціни позиції, стоп позиції на біржі — від першого входу (як у runDca strat-core.js);
// профіль без стопу (slPct = 0) стопа на біржі не ставить — угоду закриває тейк або «Макс. час угоди» бота.
// Без мережі й бази: усе через env. Тести: tests/bot-dca-live.test.mjs.
//
// Правила безпеки:
// - Страхувальні ордери не reduceOnly: після кінця угоди кожен з них треба зняти. Угода позначається закритою лише тоді,
//   коли всі її ордери знято (ордера вже немає — теж знято); інакше спроба повториться наступного запуску.
// - Кінець угоди: тейк виконано (за ідентифікатором), позиції немає, надто довга угода або стоп не поставився.
//   Спершу знімаємо ордери, потім закриваємо залишок позиції ринком.
// - Стоп звіряється з позицією біржі (pos.sl): після повторного відкриття позиції стоп ставиться знову.
// - Ідентифікатори ордерів детерміновані (<link>d<k> — страхувальний k, <link>p<n> — тейк покоління n): повтор після
//   збою мережі біржа відхилить як дубль (110072), другого ордера не буде.
import { roundTick, exitLink } from './bos-live.mjs';

const DUP = 110072;
export const DCA_MIN_PAD = 1.02;   // перший ордер має бути хоч трохи більшим за мінімум біржі (кількість округлюється вниз)
const floorStep = (v, step) => (step > 0 ? +(Math.floor(v / step + 1e-9) * step).toPrecision(12) : v);
const short = e => (e && e.message ? String(e.message).slice(0, 160) : 'error');
export const rungLink = (link, k) => `${link}d${k}`;
export const tpLink = (link, n) => `${link}p${n}`;
const filledAll = f => !!f && /^filled$/i.test(String(f.status || ''));

// Бюджет угоди DCA разом із докупівлями, $: записаний у плані або (старі угоди) перший ордер × сума обсягів
export function dcaBudgetOf(SC, plan) {
    if (plan && +plan.budget > 0) return +plan.budget;
    return (+(plan && plan.first) || 0) * (1 + ((plan && plan.steps) || []).reduce((a, x) => a + (+x.v || 0), 0));
}

// Розмір угоди перед входом: { first, budget, loss, over } або { skip: текст }.
// Бюджет — за ризиком бота (dcaSize); якщо перший ордер виходить меншим за мінімум біржі, він піднімається до мінімуму
// (власник дозволив 20.12.2026). Стеля спільна для ВСІХ угод «Усереднення»: разом не більше min(DCA_MAX_USD, депозит);
// used — бюджети вже відкритих угод DCA. loss — найгірший випадок (усі докупівлі, потім стоп), $; over — більше за ризик бота.
export function dcaEntrySize(SC, prof, s, F, price, used = 0) {
    const pr = SC.profile(SC.DCA_ID, prof), total = Math.min(SC.DCA_MAX_USD, s.deposit), cap = total - used;
    const busy = `уже зайнято ${Math.floor(used)} USDT`;
    if (!(cap > 0)) return { skip: `усі угоди «Усереднення» разом уже займають стелю ${Math.floor(total)} USDT (${busy})` };
    const z = SC.dcaSize(pr, s.deposit, s.riskPct, cap);
    const min = Math.max(F.minN || 0, (F.minQty || 0) * price) * DCA_MIN_PAD;
    let first = z.first, budget = z.budget;
    if (!(first >= min)) {
        first = Math.ceil(min * 100) / 100;
        budget = first * z.sumV;
        if (!(budget <= cap)) return { skip: used > 0
            ? `усі угоди «Усереднення» разом вийшли б ${Math.floor(used + budget)} USDT — більше за стелю ${Math.floor(total)} USDT (${busy})`
            : `для мінімуму біржі вся угода вийшла б ${Math.floor(budget)} USDT — більше за стелю ${Math.floor(cap)} USDT (перший ордер ${first.toFixed(2)} USDT, усього ${z.rungs.length + 1} ордерів)` };
    }
    const loss = budget * z.lossFrac;
    return { first, budget, loss, over: loss > s.deposit * s.riskPct / 100 + 1e-9, pr, z };
}

// План угоди при записі в базу (до ордера): параметри профілю фіксуються в угоді
export function dcaNewPlan(SC, prof, nowMin, first) {
    const pr = SC.profile(SC.DCA_ID, prof), z = SC.dcaSize(pr, 1, 1, Infinity);
    return { v: 1, kind: 'dca', strat: SC.DCA_ID, prof: prof && typeof prof === 'object' ? (prof.own ? 'own' : prof.p) : prof, t: nowMin, dir: pr.side === 'short' ? -1 : 1, tpPct: pr.tp, slPct: pr.sl, first,
        steps: z.rungs.map(x => ({ k: x.k, dev: x.dev, v: x.v })), gen: 0 };
}

// Драбина від фактичної ціни входу: [{ k, px, qty, on }]; ордер менший за мінімум біржі не ставиться (on: 'small')
export function dcaRungs(plan, e0, F) {
    return plan.steps.map(x => {
        const px = roundTick(e0 * (1 - plan.dir * x.dev / 100), F.tick), qty = floorStep(plan.first * x.v / px, F.step);
        const ok = qty >= Math.max(F.minQty || 0, F.step || 0) && qty * px >= (F.minN || 0);
        return { k: x.k, px, qty, on: ok ? false : 'small' };
    });
}

// Одна відкрита угода DCA за запуск. env: { ex, deps, s, nowMs, log, pos, save(plan), finish(t, reason, text) }
export async function manageDca(t, env) {
    const { ex, s, nowMs, log, pos } = env;
    const sym = t.symbol, F = await ex.filt(sym);
    if (!F) throw new Error('немає правил кількості');
    let plan = t.plan;
    const e0 = plan.e0 || +t.entry;
    if (!plan.rungs) {
        plan = { ...plan, e0, sl: plan.slPct > 0 ? roundTick(e0 * (1 - plan.dir * plan.slPct / 100), F.tick) : 0, rungs: dcaRungs(plan, e0, F) };
        await env.save(plan);
    }
    // 1) кінець угоди?
    let end = null;
    const tpDone = plan.tpLink && !plan.tpWait ? filledAll(await ex.byLink(sym, plan.tpLink)) : false;
    if (tpDone) end = ['tp', 'закрито: тейк'];
    else if (!pos) end = ['exchange', 'позиції на біржі вже немає (стоп біржі або закрито вручну)'];
    else if (t.opened_at && nowMs - Date.parse(t.opened_at) > s.maxHoldH * 3600e3) end = ['hold', `закрито: угода довша за ${s.maxHoldH} год`];
    if (end) return endDeal(t, plan, end[0], end[1], !!pos, env);

    // 2) стоп позиції на біржі = стоп угоди (від першого входу); без стопу в профілі — не ставимо
    if (plan.sl > 0 && roundTick(+pos.sl || 0, F.tick) !== plan.sl) {
        try { await ex.tradingStop(sym, { tp: 0, sl: plan.sl }); }
        catch (e) {
            log.push(`${sym}: стоп на біржі не встановлено (${short(e)}) — закриваю угоду`);
            return endDeal(t, plan, 'sl_fail', 'закрито: не вдалося поставити стоп', true, env);
        }
    }
    // 3) страхувальні ордери (один раз кожен)
    const side = plan.dir > 0 ? 'BUY' : 'SELL';
    let rungs = plan.rungs;
    for (const r of rungs.filter(x => x.on === false)) {
        let on = true;
        try { await ex.limit(sym, side, r.qty, r.px, rungLink(t.link, r.k), false); }
        catch (e) {
            if (!(e && e.code === DUP)) {
                if (e && e.expose === true) { on = 'rejected'; log.push(`${sym}: страхувальний ордер ${r.k} не прийнято (${short(e)})`); }
                else { await env.save({ ...plan, rungs }); return; }      // мережа: стан невідомий, повторимо з тим самим ідентифікатором
            }
        }
        rungs = rungs.map(x => (x.k === r.k ? { ...x, on } : x));
    }
    plan = { ...plan, rungs };
    // 4) тейк на всю позицію від середньої ціни біржі; змінилась позиція — нове покоління тейка
    const qty = floorStep(Math.abs(pos.amt), F.step), px = roundTick(pos.entry * (1 + plan.dir * plan.tpPct / 100), F.tick);
    if (qty > 0 && (plan.tpQty !== qty || plan.tpPx !== px || plan.tpWait)) {
        if (plan.tpLink && !plan.tpWait) {
            try { await ex.cancel(sym, plan.tpLink); }
            catch (e) { log.push(`${sym}: старий тейк не знято (${short(e)}), повторю`); return env.save(plan); }
        }
        const gen = plan.tpWait ? plan.gen : plan.gen + 1, link = tpLink(t.link, gen);
        plan = { ...plan, gen, tpLink: link, tpQty: qty, tpPx: px, tpWait: true };
        await env.save(plan);                                               // до ордера: повтор піде з тим самим ідентифікатором
        try { await ex.limit(sym, side === 'BUY' ? 'SELL' : 'BUY', qty, px, link, true); }
        catch (e) {
            if (!(e && e.code === DUP)) {
                if (e && e.expose === true) log.push(`${sym}: тейк не прийнято (${short(e)}), повторю`);
                return;
            }
        }
        plan = { ...plan, tpWait: false };
    }
    await env.save(plan);
}

// Зняти всі ордери угоди; повертає, скількох зняти не вдалося
export async function dropOrders(t, plan, { ex, log }) {
    // усі страхувальні, незалежно від позначки: ордер, відповідь на який загубилась (on: false), може бути на біржі;
    // ордера немає — біржа відповідає 110001, cancel вважає це знятим
    const links = [...(plan.steps || []).map(x => rungLink(t.link, x.k)), ...(plan.tpLink ? [plan.tpLink] : [])];
    let failed = 0;
    for (const l of links) {
        try { await ex.cancel(t.symbol, l); } catch (e) { failed++; log.push(`${t.symbol}: ордер ${l.slice(-3)} не знято (${short(e)})`); }
    }
    if (failed) log.push(`${t.symbol}: угоду DCA ще не закрито — не всі ордери знято, повторю наступного запуску`);
    return failed;
}

// Зняти всі ордери угоди, потім закрити залишок позиції й записати результат. Не вдалося зняти — угода лишається відкритою.
async function endDeal(t, plan, reason, text, hasPos, env) {
    const { ex, deps } = env, sym = t.symbol;
    if (await dropOrders(t, plan, env)) return env.save(plan);
    if (hasPos) {
        try { await deps.closePosition(ex, sym, exitLink(t.link)); }
        catch (e) { if (e && e.code !== DUP) throw e; }
    }
    return env.finish({ ...t, plan: { ...plan, legs: [] } }, reason, text);
}
