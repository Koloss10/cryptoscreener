const test = require('node:test');
const assert = require('node:assert/strict');
const { parseHandler } = require('../actions.js');

test('simple calls with strings, numbers, negative numbers and this are parsed', () => {
    assert.deepEqual(parseHandler("window.openTab('terminal',this)"), [{ fn: 'openTab', args: [{ k: 'lit', v: 'terminal' }, { k: 'this' }] }]);
    assert.deepEqual(parseHandler('window.changeTF("15m","15",this)')[0].args.map(a => a.k), ['lit', 'lit', 'this']);
    assert.deepEqual(parseHandler('window.zoomChart(-1)'), [{ fn: 'zoomChart', args: [{ k: 'lit', v: -1 }] }]);
    assert.deepEqual(parseHandler('window.scanTopN()'), [{ fn: 'scanTopN', args: [] }]);
    assert.deepEqual(parseHandler("window.changeSymbol(this.value)")[0].args, [{ k: 'thisValue' }]);
});

test('arrays, getElementById and several statements are parsed', () => {
    const c = parseHandler("window.applyBtPreset(['a','b',3],'x')");
    assert.deepEqual(c[0].args[0], { k: 'arr', v: [{ k: 'lit', v: 'a' }, { k: 'lit', v: 'b' }, { k: 'lit', v: 3 }] });
    assert.deepEqual(parseHandler("window.openTab('velesbot',document.getElementById('nav-velesbot'))")[0].args[1], { k: 'byId', v: 'nav-velesbot' });
    const two = parseHandler("window.changeSymbol('BTCUSDT');window.openTab('velesbot',document.getElementById('nav-velesbot'))");
    assert.deepEqual(two.map(x => x.fn), ['changeSymbol', 'openTab']);
    assert.equal(parseHandler("window.a(1); ").length, 1);                      // кінцева «;»
    assert.deepEqual(parseHandler('window.f([])')[0].args, [{ k: 'arr', v: [] }]);
});

test('anything that is not a plain window.fn(literal…) call is rejected', () => {
    const bad = [
        "alert(1)", "window.alert(document.cookie)", "window.f(1);eval('x')", "window.f(window)", "window.f(this.parentNode)",
        "window.f(g())", "window.a.b(1)", "window['f'](1)", "javascript:void(0)", "window.f(1) || window.g(2)", "window.f(`x`)",
        "window.f(1,)", "window.f(", "window.f(1", "window.f(1)(2)", "window.f(new Function('x'))", "window.f(document.body)",
        "window.f('a' + 'b')", "window.f(this.value.length)", "", "   ", ";"
    ];
    for (const src of bad) assert.throws(() => parseHandler(src), undefined, JSON.stringify(src));
});

test('very long handlers and strings with escapes are refused', () => {
    assert.throws(() => parseHandler("window.f('" + 'a'.repeat(500) + "')"), /задовгий/);
    assert.throws(() => parseHandler("window.f('a\\'b')"));
});

test('every handler in the markup (index.html and the generated rows in nav.js) uses only allowed actions, and none is left inline', () => {
    const fs = require('node:fs'), path = require('node:path');
    const { ALLOWED } = require('../actions.js');
    const used = new Set();
    for (const f of ['index.html', 'nav.js']) {
        const src = fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
        assert.doesNotMatch(src, /\son(click|change|input|submit|keydown|keyup|load|error|focus|blur)=/i, f + ': inline-обробник');
        for (const m of src.matchAll(/ data-on(?:click|change)="([^"]*)"/g)) {
            const handler = m[1].replace(/\$\{[^}]*\}/g, 'X');                 // шаблонні підстановки в нашому згенерованому HTML
            for (const call of parseHandler(handler)) { used.add(call.fn); assert.ok(ALLOWED.includes(call.fn), call.fn); }
        }
    }
    assert.ok(used.size >= 20);
    for (const name of ALLOWED) assert.ok(used.has(name), 'дозволена, але не використовується: ' + name);   // список не розростається без потреби
});
