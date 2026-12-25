// Озвучування спрацювань алертів і формацій голосом пристрою (speechSynthesis): без сервера й сторонніх сервісів.
// Вимикач — у вкладці «Алерти»; вибір пам'ятається в цьому браузері. window.scopeVoice: enabled, set, say, status.
(function () {
    'use strict';

    const KEY = 'okavo_scope_voice_v1';
    const synth = window.speechSynthesis || null;
    let on = false;
    try { on = localStorage.getItem(KEY) === '1'; } catch (e) { /* приватний режим — вимкнено */ }

    function speak(text, volume) {
        const u = new window.SpeechSynthesisUtterance(text);
        const v = window.VoiceCore.pickVoice(synth.getVoices());
        u.lang = 'uk-UA'; u.volume = volume;
        if (v) u.voice = v;
        synth.speak(u);
    }

    window.scopeVoice = {
        enabled: () => !!synth && on,
        set(value) {
            on = !!value;
            try { localStorage.setItem(KEY, on ? '1' : '0'); } catch (e) { /* діє до закриття сторінки */ }
            if (!synth) return;
            if (on) speak('Озвучування увімкнено', 1); else synth.cancel();
        },
        say(phrases) { if (synth && on) phrases.forEach(p => speak(p, 1)); },
        status() {
            if (!synth) return 'Цей браузер не вміє говорити. Спробуйте Chrome або Safari.';
            if (!on) return 'Вимкнено.';
            const voices = synth.getVoices();
            return 'Говорить, поки сторінка відкрита.' + (voices.length && !window.VoiceCore.pickVoice(voices)
                ? ' Українського голосу на пристрої немає: додайте його в налаштуваннях телефона (синтез мовлення).' : '');
        }
    };
    // Телефони дозволяють голос лише після дотику: після перезавантаження сторінки перший дотик вмикає його беззвучно
    if (synth && on) window.addEventListener('pointerdown', () => { if (on) speak(' ', 0); }, { once: true });
})();
