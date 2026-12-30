// Перемикач ботів угорі вкладки «Бот», «Копія бота», назва, «Прибрати» і спільні ліміти («Усі боти разом»).
// Читає свої рядки (RLS); змінює лише через RPC bot_copy / bot_rename / bot_remove / bot_limits (сервер вимагає 2FA).
// Копія завжди вимкнена. Логіка — bot-list-core.js. Викликає bot.js: await window.botList.load(client) → рядок вибраного бота або null.
(function () {
    'use strict';

    const L = window.BotListCore, R = window.BotResultsCore;
    const $ = id => document.getElementById(id);
    const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
    const COLS = 'bot_id,name,enabled,settings,last_run_at,last_note,paused_at,pause_note,strat_pause', DAYS = 30, STORE = 'okavoBot';
    const st = { c: null, bots: [], id: null, trades: null, acc: null, busy: false, msg: '', bad: false, form: false, ask: '', gen: 0 };
    try { st.id = +localStorage.getItem(STORE) || null; } catch (e) { /* приватний режим: вибір діє до закриття сторінки */ }

    const cur = () => st.bots.find(b => b.bot_id === st.id) || null;
    const cls = v => (v > 0 ? 'up' : v < 0 ? 'dn' : '');
    const usd = v => `<b class="${cls(v)}">${esc(R.usd(v))}</b>`;

    function draw() {
        $('blRoot').hidden = !st.bots.length;
        if (!st.bots.length) return;
        const by = L.byBot(st.trades), b = cur(), focus = document.activeElement && document.activeElement.dataset ? document.activeElement.dataset.bot : null;
        $('blTabs').innerHTML = st.bots.map(x => {
            const s = by[x.bot_id] || { open: 0, pnl: 0, n: 0 }, on = x.bot_id === st.id;
            return `<button type="button" role="radio" class="bl-bot" data-bot="${x.bot_id}" aria-checked="${on}" tabindex="${on ? 0 : -1}"${st.busy ? ' disabled' : ''}>
<strong>${esc(x.name)}</strong><span class="bl-st" data-s="${x.paused_at ? 'pause' : x.enabled ? 'on' : 'off'}">${L.stateOf(x)}</span>
<span class="bl-sum">${st.trades ? `${usd(s.pnl)} USDT за ${DAYS} днів${s.open ? ` · відкрито ${s.open}` : ''}` : 'угоди не прочитано'}</span></button>`;
        }).join('');
        if (focus) { const f = $('blTabs').querySelector(`[data-bot="${focus}"]`); if (f) f.focus({ preventScroll: true }); }
        const why = L.keep(b, st.bots, by[b.bot_id]), full = st.bots.length >= L.MAX;
        $('blCopy').disabled = st.busy || full; $('blName').disabled = st.busy; $('blDrop').disabled = st.busy || !!why; $('blDrop').hidden = st.bots.length < 2;
        $('blHint').textContent = full ? `Більше ${L.MAX} ботів не можна: сервер має встигнути всіх за хвилину.` : st.bots.length > 1 && why ? `Прибрати «${b.name}» поки не можна. ${why}` : '';
        $('blHint').hidden = !$('blHint').textContent;
        const t = L.total(st.bots, st.trades, st.acc, Date.now());
        $('blAll').innerHTML = !st.trades ? 'Угоди не прочитано.' : `Відкрито ${t.open} з ${t.room} · сьогодні ${usd(t.today)} USDT${t.limit === null ? '' : `, стоп після −${esc(R.usd(t.limit).replace(/^\+/, ''))}`}`;
        $('blStop').textContent = !st.trades ? '' : t.stopped ? 'Спільний ліміт збитку досягнуто: нових угод немає в жодного бота до 00:00 UTC.' : t.full ? 'Усі спільні місця зайняті: нові угоди почекають.' : '';
        $('blStop').hidden = !$('blStop').textContent;
        $('blEdit').setAttribute('aria-expanded', String(st.form)); $('blForm').hidden = !st.form; $('blSave').disabled = st.busy;
        $('blMsg').textContent = st.msg; $('blMsg').classList.toggle('lv-warn', st.bad); $('blMsg').hidden = !st.msg;
    }

    // Угоди за 30 днів і всі відкриті, разом зі спільними лімітами. Збій тут не заважає решті вкладки
    async function sums() {
        const c = st.c, gen = ++st.gen;
        try {
            const since = new Date(Date.now() - DAYS * 864e5).toISOString();
            const [t, a] = await Promise.all([
                c.from('bot_trades').select('bot_id,status,pnl,closed_at').or(`status.in.(open,opening),closed_at.gte.${since}`).order('id', { ascending: false }).limit(1000),
                c.from('bot_account').select('max_open,loss_pct').limit(1),
            ]);
            if (t.error || a.error) throw new Error((t.error || a.error).message);
            if (gen !== st.gen) return;
            Object.assign(st, { trades: t.data || [], acc: (a.data && a.data[0]) || null });
        } catch (e) { if (gen !== st.gen) return; Object.assign(st, { trades: null, msg: 'Не вдалося прочитати спільні підсумки: ' + (e.message || e), bad: true }); }
        draw();
    }

    async function load(c) {
        st.c = c;
        const r = await c.from('bot_settings').select(COLS).is('removed_at', null).order('bot_id');
        if (r.error) throw new Error(r.error.message);
        st.bots = r.data || [];
        if (!cur()) st.id = st.bots.length ? st.bots[0].bot_id : null;
        draw(); if (st.bots.length) sums();
        return cur();
    }

    // Незбережене в налаштуваннях чи конструкторі належить теперішньому боту: перед перемиканням питаємо
    const canLeave = () => !(window.botDirty && window.botDirty()) || confirm('Незбережені зміни цього бота зникнуть. Продовжити?');
    async function choose(id) {
        if (st.busy || id === st.id || !canLeave()) { draw(); return; }
        st.id = id; st.msg = '';
        try { localStorage.setItem(STORE, String(id)); } catch (e) { /* вибір діє до закриття сторінки */ }
        draw();
        if (window.botStop) window.botStop.hide();          // поки читаємо іншого бота, кнопок «Закрити зараз» попереднього не видно
        await window.renderBot();
    }

    // Один виклик RPC; повертає { ok, data }
    async function call(fn, args, done) {
        if (st.busy) return { ok: false };
        Object.assign(st, { busy: true, msg: 'Зберігаю…', bad: false }); draw();
        let out = { ok: false };
        try {
            const r = await st.c.rpc(fn, args);
            if (r.error) throw new Error(L.errText(r.error.message) || (window.botRpcMsg ? window.botRpcMsg(r.error) : r.error.message));
            out = { ok: true, data: r.data }; Object.assign(st, { msg: done, bad: false });
        } catch (e) { Object.assign(st, { msg: 'Не вдалося: ' + (e.message || e), bad: true }); }
        st.busy = false; draw();
        return out;
    }

    const ASK = {
        copy: b => ({ title: `Копія бота «${b.name}»`, yes: 'Створити копію', name: L.nextName(st.bots),
            what: 'Копія бере всі налаштування, але не угоди. Вона вимкнена, доки ви самі її не ввімкнете. Дайте їй інші монети або стратегії: рахунок один, тому одну монету тримає лише один бот.' }),
        name: b => ({ title: 'Назва бота', yes: 'Зберегти назву', name: b.name, what: '' }),
        drop: b => ({ title: `Прибрати «${b.name}»?`, yes: 'Так, прибрати', name: null, what: 'Бот зникне зі списку разом із налаштуваннями, повернути його тут не можна. Його угоди лишаться в базі й на графіках монет.' }),
    };
    function ask(kind) {
        if (kind === 'copy' && !canLeave()) return;
        const a = ASK[kind](cur());
        st.ask = kind;
        $('blTitle').textContent = a.title; $('blWhat').textContent = a.what; $('blWhat').hidden = !a.what; $('blYes').textContent = a.yes;
        $('blYes').classList.toggle('lv-sell', kind === 'drop'); $('blField').hidden = a.name === null; $('blIn').required = a.name !== null; $('blIn').value = a.name || '';
        $('blDlg').showModal();
        if (a.name === null) $('blNo').focus(); else $('blIn').select();
    }
    async function answer() {
        const kind = st.ask, id = st.id, name = $('blIn').value.trim();
        $('blDlg').close();
        if (kind === 'copy') {
            const r = await call('bot_copy', { p_bot: id, p_name: name }, `Створено «${name}». Бот вимкнений: перевірте монети й стратегії, потім увімкніть.`);
            if (r.ok && Number.isFinite(+r.data)) { st.id = +r.data; try { localStorage.setItem(STORE, String(st.id)); } catch (e) { /* вибір діє до закриття сторінки */ } }
            if (!r.ok) return;
        } else if (!(await call(kind === 'name' ? 'bot_rename' : 'bot_remove', kind === 'name' ? { p_bot: id, p_name: name } : { p_bot: id }, kind === 'name' ? 'Назву збережено.' : 'Бота прибрано.')).ok) return;
        if (kind === 'name') { st.bots = st.bots.map(b => (b.bot_id === id ? { ...b, name } : b)); draw(); } else await window.renderBot();
    }

    async function saveLimits() {
        const n = +$('blMax').value, p = +String($('blLoss').value).replace(',', '.');
        const r = await call('bot_limits', { p_max_open: Math.round(n), p_loss_pct: p }, 'Спільні ліміти збережено.');
        if (r.ok) { st.acc = { max_open: Math.round(n), loss_pct: p }; st.form = false; draw(); $('blEdit').focus(); }
    }

    function bind() {
        const tabs = $('blTabs');
        tabs.addEventListener('click', e => { const b = e.target.closest('[data-bot]'); if (b) choose(+b.dataset.bot); });
        tabs.addEventListener('keydown', e => {
            const d = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.key]; if (!d || st.bots.length < 2) return;
            e.preventDefault();
            const i = st.bots.findIndex(b => b.bot_id === +(document.activeElement.dataset.bot || st.id)), n = st.bots[(i + d + st.bots.length) % st.bots.length];
            tabs.querySelector(`[data-bot="${n.bot_id}"]`).focus();          // вибір — пробілом чи Enter: перемикання перечитує всю вкладку
        });
        $('blCopy').addEventListener('click', () => ask('copy')); $('blName').addEventListener('click', () => ask('name')); $('blDrop').addEventListener('click', () => ask('drop'));
        $('blNo').addEventListener('click', () => $('blDlg').close());
        $('blAsk').addEventListener('submit', e => { e.preventDefault(); answer(); });
        $('blEdit').addEventListener('click', () => {
            const t = L.total(st.bots, st.trades, st.acc, Date.now());
            st.form = !st.form; $('blMax').value = t.room; $('blLoss').value = t.pct; draw(); if (st.form) $('blMax').focus();
        });
        $('blForm').addEventListener('submit', e => { e.preventDefault(); saveLimits(); });
    }

    window.botList = {
        load,
        // бот змінився на сервері (увімкнено, збережено): оновити рядок без нового читання
        patch: (id, p) => { st.bots = st.bots.map(b => (b.bot_id === id ? { ...b, ...p } : b)); draw(); },
        hide: () => { st.gen++; Object.assign(st, { bots: [], trades: null, acc: null, msg: '', form: false }); if ($('blRoot')) draw(); },
    };
    window.addEventListener('DOMContentLoaded', () => { if ($('blRoot')) bind(); });
})();
