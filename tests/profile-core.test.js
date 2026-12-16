// Юніт-тести ядра меню профілю: node --test tests/
const test = require('node:test');
const assert = require('node:assert/strict');
const P = require('../profile-core.js');

test('normalizeProfile repairs broken storage and strips markup from the name', () => {
    assert.deepEqual(P.normalizeProfile(null), { name: '', color: 'pink', startTab: 'live' });
    const p = P.normalizeProfile({ name: '  <b>Андрій</b>  ', color: 'nope', startTab: 'trade' });
    assert.equal(p.name, 'bАндрій/b');
    assert.equal(p.color, 'pink');
    assert.equal(p.startTab, 'live');            // «Торгівля» не може бути стартовою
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
    const p = P.normalizeProfile({ startTab: 'charts' });
    assert.equal(P.startTabFor(p, ''), 'charts');
    assert.equal(P.startTabFor(p, '#dens'), null);
    assert.equal(P.startTabFor(P.normalizeProfile({}), ''), null);
});

test('Pilot link points to the Okavo Pilot site on the same domain', () => {
    assert.equal(new URL(P.PILOT_URL).host, 'koloss10.github.io');
});
