// Розділ «Результати» вкладки «Бот»: підсумок, календар, розбивка й угоди з причинами. Лише читає bot_trades (RLS), нічого не торгує.
// Логіка — bot-results-core.js. Викликає bot.js: window.botResults.load(client, номер бота) після входу з 2FA, hide() — без нього.
(function () {
    'use strict';

    const R = window.BotResultsCore;
    const $ = id => document.getElementById(id);
    const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
    // план угоди великий (до 16 КБ), тож беремо з нього лише потрібні поля
    const COLS = 'id,symbol,side,status,strategy,notional,lev,qty,fee,entry,sl,tp,exit,pnl,reason,created_at,opened_at,closed_at,'
        + 'level:plan->level,wall:plan->wall,eaten:plan->eaten,target:plan->target,sl_now:plan->slEx';
    const PAGE = 1000, PAGES = 10, STEP = 10;
    const WD = ['Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб', 'Нд'];
    const today = new Date();
    const st = { id: null, gen: 0, rows: null, days: 30, by: 'coin', y: today.getFullYear(), m: today.getMonth(), day: null, show: STEP, cut: false, err: '' };

    const cls = v => (v > 0 ? 'up' : v < 0 ? 'dn' : '');
    const deals = n => `${n} ${R.plural(n, 'угода', 'угоди', 'угод')}`;
    const money = o => (o.known ? R.usd(o.pnl) : '—');
    const dayName = key => { const [y, m, d] = key.split('-').map(Number); return new Date(y, m - 1, d).toLocaleDateString('uk-UA', { day: 'numeric', month: 'long' }); };
    const time = v => new Date(v).toLocaleString('uk-UA', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });

    function drawSum(list) {
        const s = R.sum(list), pct = s.known ? Math.round(s.wins / s.known * 100) : 0;
        $('brSum').innerHTML = `<p class="br-hero ${s.known ? cls(s.pnl) : ''}"><b>${money(s)}</b><span>USDT</span></p>
<p class="br-sub">${deals(s.n)}${s.known ? ` · у плюс ${s.wins} з ${s.known} (${pct}%)` : ''}</p>`
            + (R.feeText(s) ? `<p class="br-fee">${esc(R.feeText(s))}</p>` : '')
            + (s.unknown ? `<p class="br-miss">${deals(s.unknown)} без результату з біржі: у суму не входять.</p>` : '');
    }

    function drawCal() {
        const c = R.calendar(st.rows, st.y, st.m), now = new Date();
        $('brMonth').textContent = new Date(st.y, st.m, 1).toLocaleDateString('uk-UA', { month: 'long', year: 'numeric' });
        $('brMonthSum').textContent = c.total.n ? `${money(c.total)} USDT` : 'угод немає';
        $('brNext').disabled = st.y === now.getFullYear() && st.m === now.getMonth();
        const cur = R.dayKey(now);
        $('brCal').innerHTML = WD.map(d => `<span class="br-wd" aria-hidden="true">${d}</span>`).join('') + c.cells.map(x => {
            if (!x) return '<span></span>';
            if (!x.n) return `<span class="br-day"${x.key === cur ? ' data-now' : ''}><i>${x.day}</i></span>`;
            const p = c.max > 0 ? Math.round(12 + 38 * Math.abs(x.pnl) / c.max) : 0, big = Math.abs(x.pnl) >= 100 ? 0 : Math.abs(x.pnl) >= 10 ? 1 : 2;
            return `<button type="button" class="br-day ${x.known ? cls(x.pnl) : ''}" style="--p:${p}%" data-day="${x.key}"${x.key === cur ? ' data-now' : ''} aria-pressed="${x.key === st.day}"
 aria-label="${esc(dayName(x.key))}: ${x.known ? money(x) + ' USDT' : 'без результату'}, ${deals(x.n)}"><i>${x.day}</i><b>${x.known ? R.usd(x.pnl, big) : '?'}</b></button>`;
        }).join('');
    }

    function drawBy(list) {
        const g = R.group(list, st.by), max = Math.max(0, ...g.map(x => Math.abs(x.pnl)));
        document.querySelectorAll('#brBy [data-by]').forEach(b => b.setAttribute('aria-checked', String(b.dataset.by === st.by)));
        $('brHour').hidden = st.by !== 'hour';
        $('brBars').innerHTML = g.length ? g.map(x => `<li class="br-row"><span class="br-name">${esc(x.label)}<small>${deals(x.n)}${x.known ? `, у плюс ${x.wins}` : ''}${x.unknown ? `, без результату ${x.unknown}` : ''}${x.known > x.noFee ? `, комісії ${R.usd(-x.fees)}` : ''}</small></span>
<span class="br-axis" aria-hidden="true"><i class="${cls(x.pnl)}" style="--w:${max > 0 ? (Math.abs(x.pnl) / max * 50).toFixed(1) : 0}%"></i></span><b class="br-val">${money(x)}</b></li>`).join('')
            : '<li class="lv-empty">За цей час угод не було.</li>';
    }

    const card = t => {
        const p = R.num(t.pnl), long = t.side === 'long', live = t.status !== 'closed';
        return `<li class="br-deal"><div class="br-deal-top"><b>${esc(R.base(t.symbol))}</b><span class="br-side">${long ? 'LONG ↑' : 'SHORT ↓'}</span>
<strong class="${p === null ? '' : cls(p)}">${live ? 'відкрита' : p === null ? 'без результату' : R.usd(p) + ' USDT'}</strong></div>
<p class="br-meta">${esc(R.nameOf(t.strategy))} · ${esc(time(t.opened_at || t.created_at))}${live ? '' : ` · ${R.lasted(t)}`} · ${esc(R.price(t.notional))}\u00a0USDT,\u00a0${esc(t.lev)}×</p>
<dl><dt>Вхід</dt><dd>${t.entry ? `<span class="br-px">${esc(R.price(t.entry))}</span> ` : ''}${esc(R.entryText(t))}</dd>
${live ? '' : `<dt>Вихід</dt><dd>${t.exit ? `<span class="br-px">${esc(R.price(t.exit))}</span> ` : ''}${esc(R.exitText(t))}</dd>${R.feeOf(t) === null ? '' : `<dt>Комісії</dt><dd>${R.usd(-R.feeOf(t))} USDT</dd>`}`}</dl></li>`;
    };

    function drawList(list) {
        const open = R.opened(st.rows);
        $('brOpen').hidden = !open.length;
        $('brOpenList').innerHTML = open.map(card).join('');
        const rows = (st.day ? R.onDay(st.rows, st.day) : list).slice().sort((a, b) => Date.parse(b.closed_at) - Date.parse(a.closed_at));
        $('brDay').hidden = !st.day;
        if (st.day) $('brDay').textContent = `${dayName(st.day)} · показати всі дні ×`;
        $('brList').innerHTML = rows.length ? rows.slice(0, st.show).map(card).join('') : '<li class="lv-empty">За цей час угод не було.</li>';
        $('brMore').hidden = rows.length <= st.show;
        $('brMore').textContent = `Показати ще (${rows.length - st.show})`;
    }

    function draw() {
        $('brErr').textContent = st.err || (st.cut ? `Показано останні ${PAGE * PAGES} угод.` : '');
        $('brErr').hidden = !$('brErr').textContent;
        $('brBody').hidden = !st.rows;
        if (!st.rows) return;
        document.querySelectorAll('#brDays [data-days]').forEach(b => b.setAttribute('aria-checked', String(+b.dataset.days === st.days)));
        const list = R.period(st.rows, st.days, Date.now());
        drawSum(list); drawCal(); drawBy(list); drawList(list);
    }

    async function load(c, id) {
        $('brRoot').hidden = false;
        const gen = ++st.gen;
        if (st.id !== id) { Object.assign(st, { id, rows: null, day: null, show: STEP, err: '' }); draw(); }
        try {
            const rows = [];
            let full = true;
            for (let i = 0; i < PAGES && full; i++) {
                let q = c.from('bot_trades').select(COLS);
                if (id) q = q.eq('bot_id', id);
                const r = await q.in('status', ['open', 'opening', 'closed']).order('id', { ascending: false }).range(i * PAGE, (i + 1) * PAGE - 1);
                if (r.error) throw new Error(r.error.message);
                rows.push(...(r.data || []));
                full = (r.data || []).length === PAGE;
            }
            if (gen !== st.gen) return;
            Object.assign(st, { rows, cut: full, err: '' });
        } catch (e) { if (gen !== st.gen) return; st.err = 'Не вдалося прочитати угоди: ' + (e.message || e); }
        draw();
    }

    function month(d) {
        const x = new Date(st.y, st.m + d, 1);
        Object.assign(st, { y: x.getFullYear(), m: x.getMonth() });
        drawCal();
    }

    function bind() {
        $('brDays').addEventListener('click', e => { const b = e.target.closest('[data-days]'); if (b) { Object.assign(st, { days: +b.dataset.days, day: null, show: STEP }); draw(); } });
        $('brBy').addEventListener('click', e => { const b = e.target.closest('[data-by]'); if (b) { st.by = b.dataset.by; draw(); } });
        $('brPrev').addEventListener('click', () => month(-1));
        $('brNext').addEventListener('click', () => month(1));
        $('brCal').addEventListener('click', e => {
            const b = e.target.closest('[data-day]'); if (!b) return;
            const key = b.dataset.day;
            Object.assign(st, { day: st.day === key ? null : key, show: STEP });
            draw();
            const again = document.querySelector(`#brCal [data-day="${key}"]`); if (again) again.focus({ preventScroll: true });
            if (st.day) $('brDeals').scrollIntoView({ block: 'start', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
        });
        $('brDay').addEventListener('click', () => { Object.assign(st, { day: null, show: STEP }); draw(); });
        $('brMore').addEventListener('click', () => { st.show += STEP * 2; draw(); });
    }

    window.botResults = { load, hide: () => { st.gen++; st.rows = null; if ($('brRoot')) $('brRoot').hidden = true; } };
    window.addEventListener('DOMContentLoaded', () => { if ($('brRoot')) bind(); });
})();
