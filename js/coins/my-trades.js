// «Мої угоди» на графіку «Монет»: угоди серверного бота Scope (bot_trades) і решта ордерів демо-рахунку — ручні й ботів Pilot (manual_fills), RLS — лише свої. Лише читання; вмикає користувач.
// Логіка — my-trades-core.js, малює charts.js через window.myTrades.paint.
(function () {
    'use strict';

    const K = window.MyTradesCore;
    const KEY = 'okavo_scope_my_trades_v1', TTL = 60e3, LIMIT = 200;
    const COLS = 'symbol,side,status,entry,exit,sl,tp,pnl,created_at,opened_at,closed_at';
    const cache = new Map();                 // монета → { at, marks }
    let on = false, busy = '';
    try { on = localStorage.getItem(KEY) === '1'; } catch (e) { /* приватний режим */ }

    const changed = () => window.dispatchEvent(new Event('scope:my-trades'));

    async function load(sym) {
        const c = cache.get(sym);
        if (!on || !sym || busy === sym || (c && Date.now() - c.at < TTL)) return;
        busy = sym;
        let marks = c ? c.marks : [], fills = c ? c.fills : [], text = '';
        try {
            const auth = window.scopeAuth ? await window.scopeAuth.status() : null;
            if (!auth || !auth.aal2) { marks = []; fills = []; text = 'Щоб бачити угоди, увійдіть і підтвердіть 2FA у вкладці «Торгівля».'; }
            else {
                const db = window.scopeAuth.client(), r = await db.from('bot_trades').select(COLS).eq('symbol', sym).in('status', ['open', 'closed'])
                    .order('created_at', { ascending: false }).limit(LIMIT);
                if (r.error) throw new Error(r.error.message);
                marks = K.marks(r.data, sym);
                const f = await db.from('manual_fills').select('symbol,side,price,closing,t').eq('symbol', sym).order('t', { ascending: false }).limit(LIMIT);
                fills = K.fills(f.data, sym);
                text = f.error ? 'Ручні угоди не прочитано: ' + f.error.message : marks.length || fills.length ? '' : 'Угод із цією монетою на демо-рахунку немає.';
            }
        } catch (e) { text = 'Не вдалося прочитати угоди: ' + (e.message || e); }
        cache.set(sym, { at: Date.now(), marks, fills, text });
        if (busy === sym) busy = '';
        changed();
    }

    // g: { candles, step, plotW, min, max, yOf, up, down, muted, price }
    function paint(ctx, sym, g) {
        const c = on && cache.get(sym);
        if (!c || !(c.marks.length + c.fills.length)) return;
        const at = p => { const i = K.candleTime(g.candles, p.t); return i === null || p.p < g.min || p.p > g.max ? null : { x: (i + 0.5) * g.step, y: g.yOf(p.p) }; };
        ctx.save();
        ctx.beginPath(); ctx.rect(0, 0, g.plotW, ctx.canvas.height); ctx.clip();
        ctx.font = '10px "JetBrains Mono", monospace'; ctx.lineWidth = 1.5;
        for (const f of c.fills) {                                              // ручні: кружок, порожній — закриття
            const a = at(f), y = a && a.y + (f.buy ? 12 : -12);
            if (!a) continue;
            ctx.fillStyle = ctx.strokeStyle = f.buy ? g.up : g.down;
            ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(a.x, y); ctx.stroke();
            ctx.beginPath(); ctx.arc(a.x, y, 4, 0, Math.PI * 2); if (f.closing) ctx.stroke(); else ctx.fill();
        }
        for (const m of c.marks) {
            const col = m.long ? g.up : g.down, a = at(m.entry), b = m.exit && at(m.exit), res = m.pnl > 0 ? g.up : m.pnl < 0 ? g.down : g.muted;
            if (a && b) { ctx.strokeStyle = res; ctx.setLineDash([3, 3]); ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.stroke(); ctx.setLineDash([]); }
            if (a) {
                const s = m.long ? 1 : -1;                                       // трикутник вістрям до ціни: LONG знизу, SHORT згори
                ctx.fillStyle = col; ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(a.x - 5, a.y + 9 * s); ctx.lineTo(a.x + 5, a.y + 9 * s); ctx.closePath(); ctx.fill();
            }
            if (b) {
                ctx.strokeStyle = res; ctx.beginPath(); ctx.moveTo(b.x - 4, b.y - 4); ctx.lineTo(b.x + 4, b.y + 4); ctx.moveTo(b.x + 4, b.y - 4); ctx.lineTo(b.x - 4, b.y + 4); ctx.stroke();
                if (m.pnl !== null) { ctx.fillStyle = res; ctx.textAlign = b.x > g.plotW - 60 ? 'right' : 'left'; ctx.fillText(`${m.pnl > 0 ? '+' : m.pnl < 0 ? '−' : ''}${Math.abs(m.pnl).toFixed(2)}`, b.x + (b.x > g.plotW - 60 ? -7 : 7), b.y - 5); }
            }
            if (!m.open) continue;
            for (const [p, name, k] of [[m.entry.p, 'вхід', g.muted], [m.sl, 'стоп', g.down], [m.tp, 'тейк', g.up]]) {
                if (!p || p < g.min || p > g.max) continue;
                const y = Math.round(g.yOf(p)) + 0.5;
                ctx.strokeStyle = k; ctx.setLineDash([6, 3]); ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(g.plotW, y); ctx.stroke(); ctx.setLineDash([]);
                ctx.fillStyle = k; ctx.textAlign = 'left'; ctx.fillText(`${name} ${g.price(p)}`, 60, y - 3);
            }
        }
        ctx.restore();
    }

    window.myTrades = {
        isOn: () => on, load, paint,
        note: sym => { const c = cache.get(sym); return !on ? '' : c ? c.text : 'Читаю угоди…'; },
        toggle(sym) {
            on = !on; cache.clear(); busy = '';
            try { localStorage.setItem(KEY, on ? '1' : '0'); } catch (e) { /* приватний режим */ }
            changed(); load(sym);
        }
    };
})();
