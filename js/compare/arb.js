// «Арбітраж» → «На вашу суму»: читає книги ордерів семи бірж одночасно й показує найкращі зв'язки після комісій.
// Лише аналітика: нічого не купує. Рахунок — arb-core.js, книги — exchange-books.js.
(function () {
    'use strict';

    const A = window.ArbCore, B = window.ExchangeBooks;
    const KEY = 'okavo_scope_arb_v1';
    const REFRESH_MS = 15000, SHOW = 6, MIN_USD = 10, MAX_USD = 1e6;
    const $ = id => document.getElementById(id);
    const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    const visible = () => { const v = $('view-cmp'); return !!v && !v.classList.contains('hidden') && !document.hidden; };
    const st = load();
    let books = null, res = null, run = 0, timer = null, busy = false;

    function load() {
        let o = null;
        try { o = JSON.parse(localStorage.getItem(KEY) || 'null'); } catch (e) { /* пошкоджено — з нуля */ }
        const usd = Number(o && o.usd);
        return { usd: usd >= MIN_USD && usd <= MAX_USD ? usd : 1000, fees: A.normalizeFees(o && o.fees) };
    }
    function save() { try { localStorage.setItem(KEY, JSON.stringify(st)); } catch (e) { /* приватний режим */ } }
    const pct = (v, d = 3) => (v === null ? '—' : (v > 0 ? '+' : v < 0 ? '−' : '') + Math.abs(v).toFixed(d) + '%');
    const money = v => (v > 0 ? '+' : v < 0 ? '−' : '') + '$' + Math.abs(v).toFixed(2);
    const tone = v => (v > 0 ? 'lv-up' : v < 0 ? 'lv-dn' : '');

    async function refresh() {
        if (busy) return;
        busy = true;
        const id = ++run, symbol = window.compareSymbol();
        $('arState').textContent = 'Читаю стакани…';
        const got = {}, errors = {}, missing = [];
        await Promise.all(B.EXCHANGES.map(async ex => {
            try { const b = await books.load(ex, symbol); if (b) got[ex] = b; else missing.push(ex); }
            catch (e) { errors[ex] = e.message; }
        }));
        missing.sort((a, b) => B.EXCHANGES.indexOf(a) - B.EXCHANGES.indexOf(b));       // сталий порядок, а не «хто відповів першим»
        busy = false;
        if (id !== run) return;
        if (symbol !== window.compareSymbol()) { refresh(); return; }        // монету змінили, поки читали
        res = { symbol, books: got, errors, missing, at: Date.now() };
        render();
    }

    function render() {
        if (!res) return;
        const { legs, routes } = A.plan({ books: res.books, usd: st.usd, fees: st.fees, funding: window.compareFunding ? window.compareFunding() : {} });
        const names = list => list.map(ex => B.NAMES[ex]).join(', ');
        const good = routes.filter(r => r.full), best = good[0];
        const time = new Date(res.at).toLocaleTimeString('uk-UA');
        $('arState').textContent = `${legs.length} з ${B.EXCHANGES.length} бірж · ${time}`;
        $('arBest').innerHTML = legs.length < 2 ? 'Потрібні стакани хоча б двох бірж.'
            : !best ? `У жодній парі бірж немає заявок на $${esc(st.usd)} у видимій частині стакана. Зменште суму.`
                : best.net > 0
                    ? `Купити на <b>${esc(B.NAMES[best.buy])}</b>, продати на <b>${esc(B.NAMES[best.sell])}</b>: після комісій <b class="lv-up">${esc(money(best.netUsd))}</b> (${esc(pct(best.net))}), якщо ціни зійдуться.`
                    : `Зараз вигоди немає: найкраща пара (${esc(B.NAMES[best.buy])} → ${esc(B.NAMES[best.sell])}) після комісій дає <b class="lv-dn">${esc(money(best.netUsd))}</b>.`;
        $('arBody').innerHTML = routes.slice(0, SHOW).map(r => `<tr><td>${esc(B.NAMES[r.buy])}</td><td>${esc(B.NAMES[r.sell])}</td><td>$${esc(window.fmt(r.buyPx))}</td><td>$${esc(window.fmt(r.sellPx))}</td>`
            + `<td>${esc(pct(r.gross))}</td><td>${esc(r.fees.toFixed(3))}%</td>`
            + (r.full ? `<td class="${tone(r.net)}">${esc(pct(r.net))}</td><td class="${tone(r.net)}">${esc(money(r.netUsd))}</td>` : '<td colspan="2" class="lv-mu">замало заявок</td>')
            + `<td class="${tone(r.funding)}">${esc(pct(r.funding, 4))}</td></tr>`).join('') || '<tr><td colspan="9" class="lv-empty">Немає даних.</td></tr>';
        const odd = legs.filter(l => l.odd).map(l => l.ex), notes = [];
        if (res.missing.length) notes.push(`Монети немає: ${names(res.missing)}.`);
        if (odd.length) notes.push(`Не враховано ${names(odd)}: ціна надто далека, схоже на іншу монету.`);
        const failed = Object.entries(res.errors);
        if (failed.length) notes.push(`Не відповіли: ${failed.map(([ex, e]) => `${B.NAMES[ex]} (${e})`).join(', ')}.`);
        $('arNote').textContent = notes.join(' ');
    }

    function start() {
        if (!$('arPanel')) return;
        books = B.createBooks({ fetchImpl: (u, o) => fetch(u, o) });
        $('arUsd').value = st.usd;
        $('arFees').innerHTML = B.EXCHANGES.map(ex => `<label>${esc(B.NAMES[ex])}, %<input type="number" min="0" max="1" step="0.005" inputmode="decimal" data-fee="${ex}" value="${st.fees[ex]}"></label>`).join('');
        $('arUsd').addEventListener('change', e => {
            const v = Number(e.target.value);
            if (!(v >= MIN_USD && v <= MAX_USD)) { $('arNote').textContent = `Сума — від $${MIN_USD} до $${MAX_USD}.`; e.target.value = st.usd; return; }
            st.usd = v; save(); render();
        });
        $('arFees').addEventListener('change', e => {
            const ex = e.target.dataset.fee; if (!ex) return;
            st.fees = A.normalizeFees({ ...st.fees, [ex]: e.target.value }); e.target.value = st.fees[ex]; save(); render();
        });
        $('arGo').addEventListener('click', () => {
            if (timer) { clearInterval(timer); timer = null; $('arGo').textContent = 'Порахувати'; $('arState').textContent += ' · зупинено'; return; }
            $('arGo').textContent = 'Зупинити';
            refresh();
            timer = setInterval(() => { if (visible()) refresh(); }, REFRESH_MS);
        });
        window.addEventListener('scope:cmp-symbol', () => { if (timer) refresh(); });
    }
    window.addEventListener('DOMContentLoaded', start);
})();
