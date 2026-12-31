// Юніт-тести ядра меню профілю: node --test tests/
const test = require('node:test');
const assert = require('node:assert/strict');
const P = require('../js/profile/profile-core.js');

test('normalizeProfile repairs broken storage and strips markup from the name', () => {
    assert.deepEqual(P.normalizeProfile(null), { name: '', color: 'pink', startTab: 'charts', theme: 'dark', look: 'terminal', v: 2 });
    const p = P.normalizeProfile({ name: '  <b>Андрій</b>  ', color: 'nope', startTab: 'trade' });
    assert.equal(p.name, 'bАндрій/b');
    assert.equal(p.color, 'pink');
    assert.equal(p.startTab, 'charts');          // «Торгівля» не може бути стартовою → за замовчуванням «Графіки»
    assert.equal(P.normalizeProfile({ name: 'x'.repeat(80) }).name.length, 32);
    assert.equal(P.normalizeProfile({ color: 'cyan', startTab: 'charts' }).startTab, 'charts');
});

test('initials take the first letters of up to two words', () => {
    assert.equal(P.initials('андрій'), 'А');
    assert.equal(P.initials('Андрій Коваль'), 'АК');
    assert.equal(P.initials('  '), '?');
    assert.equal(P.initials(''), '?');
});

test('displayName falls back to a guest label', () => {
    assert.equal(P.displayName(P.normalizeProfile({})), 'Гість');
    assert.equal(P.displayName(P.normalizeProfile({ name: 'Андрій' })), 'Андрій');
});

test('startTabFor respects a tab link in the address and skips the default tab', () => {
    const p = P.normalizeProfile({ startTab: 'dens', v: 2 });
    assert.equal(P.startTabFor(p, ''), 'dens');
    assert.equal(P.startTabFor(p, '#live'), null);
    assert.equal(P.startTabFor(P.normalizeProfile({}), ''), null);                   // «Графіки» вже відкриті розміткою
    assert.equal(P.startTabFor(P.normalizeProfile({ startTab: 'alerts', v: 2 }), ''), 'alerts');
});

test('accountLine shows guest, signed in without 2FA and with 2FA, with a masked email', () => {
    assert.equal(P.accountLine(null).tone, 'guest');
    assert.match(P.accountLine({ signedIn: false }).action, /Увійти/);
    const w = P.accountLine({ signedIn: true, aal2: false, email: 'andrii@gmail.com' });
    assert.equal(w.tone, 'warn'); assert.match(w.text, /a…@gmail\.com/); assert.doesNotMatch(w.text, /andrii/);
    const ok = P.accountLine({ signedIn: true, aal2: true, email: '' });
    assert.equal(ok.tone, 'ok'); assert.match(ok.text, /акаунт Scope · 2FA ✓/);
    assert.equal(P.maskEmail('not-an-email'), '');
});

test('old profiles: the former default «Скринер» moves to «Графіки», other choices stay', () => {
    assert.equal(P.normalizeProfile({ name: 'А', startTab: 'live' }).startTab, 'charts');           // прибрані вкладки → «Скринер»
    assert.equal(P.normalizeProfile({ startTab: 'terminal', v: 2 }).startTab, 'charts');
    assert.equal(P.normalizeProfile({ startTab: 'sig', v: 2 }).startTab, 'charts');
    assert.equal(P.normalizeProfile({ startTab: 'dens' }).startTab, 'dens');
    assert.equal(P.normalizeProfile({ startTab: 'sim', v: 2 }).startTab, 'sim');
});

test('themes: known theme kept, unknown falls back to dark; every theme has a name, tone and colours', () => {
    assert.equal(P.normalizeProfile({ theme: 'ocean' }).theme, 'ocean');
    assert.equal(P.normalizeProfile({ theme: 'light' }).theme, 'light');
    assert.equal(P.normalizeProfile({ theme: '<x>' }).theme, 'dark');
    assert.equal(P.normalizeProfile({ theme: 'toString' }).theme, 'dark');
    assert.ok(Object.keys(P.THEMES).length >= 8);
    for (const t of Object.values(P.THEMES)) {
        assert.ok(t.name && ['dark', 'light'].includes(t.tone));
        assert.match(t.bg, /^#[0-9A-F]{6}$/i);
        t.sw.forEach(c => assert.match(c, /^#[0-9A-F]{6}$/i));
    }
});

test('every theme except the default has its palette in theme.css', () => {
    const css = require('fs').readFileSync(require('path').join(__dirname, '..', 'css', 'theme.css'), 'utf8');
    for (const k of Object.keys(P.THEMES)) if (k !== 'dark') assert.ok(css.includes(`:root[data-theme="${k}"]`), k);
});

test('вигляд: типовий «Термінал», відомі значення зберігаються, «Стрічка» світла', () => {
    assert.equal(P.normalizeProfile({}).look, 'terminal');
    assert.equal(P.normalizeProfile({ look: 'grid' }).look, 'grid');
    assert.equal(P.normalizeProfile({ look: 'x' }).look, 'terminal');
    assert.equal(P.LOOKS.feed.tone, 'light');
});
