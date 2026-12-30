// Вкладка «Бот»: «Копія угод на другий рахунок» — бот торгує на основному Bybit Demo, сервер (функція mirror) повторює його угоди на другому демо-рахунку.
// Ключ іде лише в RPC mirror_save_key (Vault). Вимикач, частка розміру й видалення — mirror_set / mirror_delete, сервер вимагає 2FA.
(function () {
    'use strict';

    const $ = id => document.getElementById(id);
    const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
    const nf = (v, d) => (+v).toLocaleString('uk-UA', { minimumFractionDigits: d, maximumFractionDigits: d });
    const STATUS = { opening: 'відкривається', open: 'відкрита', closed: 'закрита', failed: 'не вдалась', skipped: 'пропущена' };
    const ACC = { pending: 'Ключ перевіряється: до хвилини.', invalid: 'Біржа не приймає ключ. Внесіть новий.', rejected: 'Ключ відхилено.', ok: '' };
    const ERR = [[/mirror has trades/, 'спершу дочекайтесь, поки закриються відкриті копії'], [/mirror not checked/, 'ключ ще не перевірено'], [/mfa required/, 'підтвердіть 2FA у вкладці «Торгівля»'], [/invalid key format/, 'ключ має складатися лише з латинських літер і цифр'], [/bad share/, 'частка — від 0,1 до 3']];
    const POLL_MS = 20000;
    const st = { c: null, acc: null, trades: [], busy: false, msg: '', bad: false, timer: 0 };

    const errText = m => (ERR.find(([re]) => re.test(m)) || [0, m])[1];
    const share = () => Number(String($('mrShare').value).replace(',', '.'));

    function draw() {
        const a = st.acc, on = !!(a && a.enabled);
        $('mrRoot').hidden = !st.c;
        $('mrState').textContent = !a ? 'Немає ключа' : on ? 'Копіює' : 'Вимкнено'; $('mrState').dataset.s = on ? 'live' : 'connecting';
        $('mrCtl').hidden = !a; $('mrKeyBox').open = !a || a.status === 'invalid' || a.status === 'rejected' || $('mrKeyBox').open;
        $('mrToggle').textContent = on ? 'Вимкнути копіювання' : 'Увімкнути копіювання';
        $('mrToggle').disabled = st.busy || !a || (!on && a.status !== 'ok'); $('mrSaveShare').disabled = $('mrDel').disabled = $('mrSaveKey').disabled = st.busy;
        $('mrNote').textContent = !a ? '' : [`Ключ …${a.key_hint}.`, ACC[a.status], a.note].filter(Boolean).join(' ');
        $('mrMsg').textContent = st.msg; $('mrMsg').classList.toggle('lv-warn', st.bad);
        const pnl = st.trades.reduce((s, t) => s + (+t.pnl || 0), 0), done = st.trades.filter(t => t.status === 'closed').length;
        $('mrSum').textContent = done ? `Останні копії: закрито ${done}, разом ${pnl > 0 ? '+' : pnl < 0 ? '−' : ''}${nf(Math.abs(pnl), 2)} USDT.` : '';
        $('mrList').innerHTML = st.trades.map(t => `<li><b>${esc(t.symbol.replace(/USDT$/, ''))} ${t.side === 'long' ? 'LONG' : 'SHORT'}</b> · ${STATUS[t.status] || ''}${t.pnl === null ? '' : ` · <span class="${t.pnl > 0 ? 'lv-up' : 'lv-dn'}">${t.pnl > 0 ? '+' : '−'}${nf(Math.abs(t.pnl), 2)} USDT</span>`}
<small>${esc(new Date(t.created_at).toLocaleString('uk-UA', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }))}${t.note ? ' · ' + esc(t.note) : ''}</small></li>`).join('');
    }

    async function read() {
        const c = st.c;
        try {
            const [a, t] = await Promise.all([c.from('mirror_accounts').select('key_hint,status,enabled,share,note,last_run_at').limit(1),
                c.from('mirror_trades').select('id,symbol,side,status,pnl,note,created_at').order('id', { ascending: false }).limit(20)]);
            if (a.error || t.error) throw new Error((a.error || t.error).message);
            if (c !== st.c) return;
            const first = !st.acc; st.acc = a.data[0] || null; st.trades = t.data || [];
            if (st.acc && (first || document.activeElement !== $('mrShare'))) $('mrShare').value = nf(st.acc.share, 2).replace(/,?0+$/, '');
        } catch (e) { if (c !== st.c) return; st.msg = 'Копію угод не прочитано: ' + (e.message || e); st.bad = true; }
        draw();
        clearTimeout(st.timer);                         // перевірка ключа триває до хвилини: стан оновлюється сам, поки вкладку видно
        if (st.acc && st.acc.status === 'pending' && !$('view-bot').classList.contains('hidden')) st.timer = setTimeout(read, POLL_MS);
    }

    async function call(fn, args, done) {
        if (st.busy || !st.c) return;
        Object.assign(st, { busy: true, msg: 'Зберігаю…', bad: false }); draw();
        try { const r = await st.c.rpc(fn, args); if (r.error) throw new Error(errText(r.error.message)); st.msg = done; }
        catch (e) { Object.assign(st, { msg: 'Не вдалося: ' + (e.message || e), bad: true }); }
        st.busy = false; await read();
    }

    function bind() {
        $('mrKeyForm').addEventListener('submit', e => {
            e.preventDefault();
            const key = $('mrKey').value.trim(), secret = $('mrSecret').value.trim();
            $('mrKey').value = ''; $('mrSecret').value = '';                 // поля очищаємо одразу, до будь-яких запитів
            if (!key || !secret) { Object.assign(st, { msg: 'Вставте обидва ключі: API Key і Secret.', bad: true }); draw(); return; }
            call('mirror_save_key', { p_key: key, p_secret: secret }, 'Ключ збережено. Сервер перевірить його протягом хвилини.');
        });
        $('mrToggle').addEventListener('click', () => {
            const on = !st.acc.enabled;
            if (!(share() >= 0.1 && share() <= 3)) { Object.assign(st, { msg: 'Частка розміру — від 0,1 до 3.', bad: true }); draw(); return; }
            if (on && !confirm(`Увімкнути копіювання? Кожну нову угоду бота сервер відкриє й на другому демо-рахунку, розмір × ${nf(share(), 2)}. Гроші віртуальні.`)) return;
            call('mirror_set', { p_enabled: on, p_share: share() }, on ? 'Копіювання ввімкнено: діє для нових угод бота.' : 'Копіювання вимкнено. Відкриті копії сервер доведе до кінця.');
        });
        $('mrSaveShare').addEventListener('click', () => call('mirror_set', { p_enabled: !!st.acc.enabled, p_share: share() || 0 }, 'Частку збережено.'));
        $('mrDel').addEventListener('click', () => { if (confirm('Видалити ключ другого рахунку із сервера?')) call('mirror_delete', {}, 'Ключ видалено.'); });
    }

    window.mirror = {
        load(c) { st.c = c; draw(); return read(); },
        hide() { clearTimeout(st.timer); Object.assign(st, { c: null, acc: null, trades: [], msg: '' }); $('mrRoot').hidden = true; }
    };
    window.addEventListener('DOMContentLoaded', () => { if ($('mrRoot')) bind(); });
})();
