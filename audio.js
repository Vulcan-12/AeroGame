'use strict';
/* =====================================================================
   AeroAudio - every sound is synthesised with the Web Audio API, so the
   game needs no audio files (nothing to license, nothing to download).

   - Jet engine: detuned saw + square body, a turbine whine and filtered
     noise; pitch, filter and loudness follow the plane's speed.
   - SFX: crash, ring, near-miss, miss, whoosh, click.
   - Music: a generative ambient loop per level (pad chords + soft plucks
     through an echo), built from the theme tables below.
   Browsers only allow audio after a user gesture, so unlock() is called
   from the first key press / click.
   ===================================================================== */
const AeroAudio = (() => {
    let ctx = null, master = null, musicBus = null, sfxBus = null, engineBus = null;
    let muted = false, volume = 0.7;
    let noiseBuf = null;
    let engine = null, lastEngineT = -1, lastEngineAt = 0;
    let wantedMusic = null, session = null, musicTimer = 0, duckLevel = 1;

    const MUSIC_LEVEL = 0.34;
    const mtof = (n) => 440 * Math.pow(2, (n - 69) / 12);

    // root = MIDI note, chords = semitone offsets from root, one chord per 16 eighth-notes
    const THEMES = {
        menu:    { root: 60, tempo: 68,  wave: 'sine',     cutoff: 1800, density: 0.35, bass: false,
                   chords: [[0, 4, 7, 11], [5, 9, 12, 16], [9, 12, 16, 19], [7, 11, 14, 17]] },
        1:       { root: 57, tempo: 88,  wave: 'triangle', cutoff: 1700, density: 0.5,  bass: false,
                   chords: [[0, 4, 7], [5, 9, 12], [7, 11, 14], [9, 12, 16]] },
        2:       { root: 62, tempo: 62,  wave: 'sine',     cutoff: 2600, density: 0.42, bass: false,
                   chords: [[0, 7, 11, 14], [5, 9, 12, 16], [2, 7, 9, 14], [7, 11, 14, 18]] },
        3:       { root: 52, tempo: 92,  wave: 'triangle', cutoff: 1500, density: 0.5,  bass: true,
                   chords: [[0, 3, 7], [1, 5, 8], [0, 3, 7], [-2, 2, 5]] },
        4:       { root: 50, tempo: 74,  wave: 'sawtooth', cutoff: 750,  density: 0.3,  bass: true,
                   chords: [[0, 3, 6], [8, 12, 15], [5, 8, 12], [7, 10, 13]] },
        5:       { root: 60, tempo: 76,  wave: 'sine',     cutoff: 2200, density: 0.45, bass: false,
                   chords: [[0, 4, 7, 11], [5, 9, 12, 16], [9, 12, 16, 19], [7, 11, 14, 17]] },
        endless: { root: 55, tempo: 104, wave: 'triangle', cutoff: 1900, density: 0.65, bass: true,
                   chords: [[0, 3, 7], [8, 12, 15], [3, 7, 10], [10, 14, 17]] }
    };

    // ------------------------------------------------------------------
    // Setup
    // ------------------------------------------------------------------
    function ensure() {
        if (ctx) return ctx;
        const AC = window.AudioContext || window.webkitAudioContext;
        if (!AC) return null;
        try { ctx = new AC(); } catch (e) { ctx = null; return null; }

        master = ctx.createGain();
        master.gain.value = muted ? 0 : volume;
        const limiter = ctx.createDynamicsCompressor();
        limiter.threshold.value = -12;
        limiter.knee.value = 12;
        limiter.ratio.value = 6;
        master.connect(limiter);
        limiter.connect(ctx.destination);

        musicBus = ctx.createGain();  musicBus.gain.value = MUSIC_LEVEL * duckLevel;  musicBus.connect(master);
        sfxBus = ctx.createGain();    sfxBus.gain.value = 0.9;                         sfxBus.connect(master);
        engineBus = ctx.createGain(); engineBus.gain.value = 0.55;                     engineBus.connect(master);

        noiseBuf = makeNoise(2);
        buildEngine();
        return ctx;
    }

    function makeNoise(seconds) {
        const len = Math.floor(ctx.sampleRate * seconds);
        const buf = ctx.createBuffer(1, len, ctx.sampleRate);
        const d = buf.getChannelData(0);
        for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
        return buf;
    }

    function unlock() {
        if (!ensure()) return;
        if (ctx.state === 'suspended') ctx.resume();
        if (wantedMusic !== null && !session) startMusic(wantedMusic);
    }

    // ------------------------------------------------------------------
    // Engine
    // ------------------------------------------------------------------
    function buildEngine() {
        const out = ctx.createGain();
        out.gain.value = 0;
        out.connect(engineBus);

        const body = ctx.createBiquadFilter();
        body.type = 'lowpass';
        body.frequency.value = 600;
        body.Q.value = 1.2;
        body.connect(out);

        const mkOsc = (type, freq, vol, dest) => {
            const o = ctx.createOscillator();
            o.type = type;
            o.frequency.value = freq;
            const g = ctx.createGain();
            g.gain.value = vol;
            o.connect(g);
            g.connect(dest);
            o.start();
            return o;
        };
        const saw = mkOsc('sawtooth', 60, 0.35, body);
        const sub = mkOsc('square', 30, 0.22, body);
        const whine = mkOsc('sine', 500, 0.03, out);
        const whine2 = mkOsc('triangle', 1000, 0.012, out);

        const rush = ctx.createBufferSource();
        rush.buffer = noiseBuf;
        rush.loop = true;
        const band = ctx.createBiquadFilter();
        band.type = 'bandpass';
        band.frequency.value = 1500;
        band.Q.value = 0.8;
        const rushGain = ctx.createGain();
        rushGain.gain.value = 0.1;
        rush.connect(band);
        band.connect(rushGain);
        rushGain.connect(out);
        rush.start();

        engine = { out, body, saw, sub, whine, whine2, band, rushGain };
    }

    // t: 0 (slowest) .. 1 (fastest). Safe to call every frame.
    function setEngine(t) {
        if (!ctx || !engine) return;
        const now = ctx.currentTime;
        if (Math.abs(t - lastEngineT) < 0.004 && now - lastEngineAt < 0.25) return;
        lastEngineT = t;
        lastEngineAt = now;

        const e = engine;
        e.out.gain.setTargetAtTime(0.22 + 0.4 * t, now, 0.1);
        e.saw.frequency.setTargetAtTime(52 + 150 * t, now, 0.08);
        e.sub.frequency.setTargetAtTime(26 + 75 * t, now, 0.08);
        e.whine.frequency.setTargetAtTime(380 + 1500 * t, now, 0.08);
        e.whine2.frequency.setTargetAtTime(760 + 2900 * t, now, 0.08);
        e.body.frequency.setTargetAtTime(450 + 2600 * t, now, 0.1);
        e.band.frequency.setTargetAtTime(900 + 3200 * t, now, 0.1);
        e.rushGain.gain.setTargetAtTime(0.1 + 0.42 * t, now, 0.1);
    }

    function engineOff() {
        if (!ctx || !engine) return;
        engine.out.gain.setTargetAtTime(0, ctx.currentTime, 0.1);
        lastEngineT = -1;
    }

    // ------------------------------------------------------------------
    // One-shot building blocks
    // ------------------------------------------------------------------
    function noise(t, dur, type, f0, f1, vol, q) {
        const src = ctx.createBufferSource();
        src.buffer = noiseBuf;
        src.loop = true;
        const f = ctx.createBiquadFilter();
        f.type = type;
        f.Q.value = q || 0.7;
        f.frequency.setValueAtTime(f0, t);
        f.frequency.exponentialRampToValueAtTime(Math.max(20, f1), t + dur);
        const g = ctx.createGain();
        g.gain.setValueAtTime(vol, t);
        g.gain.exponentialRampToValueAtTime(0.001, t + dur);
        src.connect(f);
        f.connect(g);
        g.connect(sfxBus);
        src.start(t, Math.random() * 1.5);
        src.stop(t + dur + 0.05);
    }

    function tone(t, type, f0, f1, dur, vol, attack) {
        const o = ctx.createOscillator();
        o.type = type;
        o.frequency.setValueAtTime(f0, t);
        if (f1 !== f0) o.frequency.exponentialRampToValueAtTime(Math.max(10, f1), t + dur);
        const g = ctx.createGain();
        g.gain.setValueAtTime(0.0001, t);
        g.gain.linearRampToValueAtTime(vol, t + (attack || 0.005));
        g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
        o.connect(g);
        g.connect(sfxBus);
        o.start(t);
        o.stop(t + dur + 0.05);
    }

    const SFX = {
        crash(t) {
            noise(t, 1.7, 'lowpass', 2800, 90, 1.0, 0.8);
            noise(t, 0.5, 'bandpass', 1000, 200, 0.6, 1);
            tone(t, 'sine', 150, 28, 1.1, 0.9);
            tone(t, 'sawtooth', 95, 30, 0.7, 0.3);
        },
        ring(t) {
            [523.25, 659.25, 783.99, 1046.5, 1318.5].forEach((f, i) => {
                tone(t + i * 0.07, 'triangle', f, f, 0.7, 0.26);
                tone(t + i * 0.07, 'sine', f * 2, f * 2, 0.5, 0.09);
            });
            noise(t, 0.8, 'highpass', 4000, 9000, 0.1, 0.7);
        },
        near(t) {
            noise(t, 0.4, 'bandpass', 500, 3200, 0.55, 2.5);
            tone(t, 'sine', 1100, 380, 0.3, 0.1);
        },
        miss(t) {
            tone(t, 'sawtooth', 330, 110, 0.75, 0.22);
            tone(t + 0.05, 'square', 280, 90, 0.75, 0.1);
        },
        whoosh(t) {
            noise(t, 0.8, 'bandpass', 300, 2500, 0.4, 1.2);
        },
        click(t) {
            tone(t, 'triangle', 720, 900, 0.09, 0.2);
        }
    };

    function sfx(name) {
        if (!ctx || ctx.state !== 'running' || !SFX[name]) return;
        SFX[name](ctx.currentTime + 0.01);
    }

    // ------------------------------------------------------------------
    // Music
    // ------------------------------------------------------------------
    function pad(s, t, dur, chord) {
        const th = s.theme;
        const filter = ctx.createBiquadFilter();
        filter.type = 'lowpass';
        filter.frequency.value = th.cutoff;
        filter.connect(s.out);

        const voices = chord.length * 2;
        const vol = 0.2 / Math.sqrt(voices);
        chord.forEach((n) => {
            [-6, 6].forEach((det) => {
                const o = ctx.createOscillator();
                o.type = th.wave === 'sawtooth' ? 'sawtooth' : 'triangle';
                o.frequency.value = mtof(th.root + n);
                o.detune.value = det;
                const g = ctx.createGain();
                g.gain.setValueAtTime(0.0001, t);
                g.gain.linearRampToValueAtTime(vol, t + dur * 0.3);
                g.gain.linearRampToValueAtTime(vol * 0.8, t + dur * 0.8);
                g.gain.linearRampToValueAtTime(0.0001, t + dur + 0.5);
                o.connect(g);
                g.connect(filter);
                o.start(t);
                o.stop(t + dur + 0.6);
            });
        });

        // low root underneath
        const lo = ctx.createOscillator();
        lo.type = 'sine';
        lo.frequency.value = mtof(th.root - 12);
        const lg = ctx.createGain();
        lg.gain.setValueAtTime(0.0001, t);
        lg.gain.linearRampToValueAtTime(0.1, t + dur * 0.3);
        lg.gain.linearRampToValueAtTime(0.0001, t + dur + 0.5);
        lo.connect(lg);
        lg.connect(s.out);
        lo.start(t);
        lo.stop(t + dur + 0.6);
    }

    function pluck(s, t, freq, vol, wave, decay) {
        const o = ctx.createOscillator();
        o.type = wave;
        o.frequency.value = freq;
        const g = ctx.createGain();
        g.gain.setValueAtTime(0.0001, t);
        g.gain.linearRampToValueAtTime(vol, t + 0.01);
        g.gain.exponentialRampToValueAtTime(0.0001, t + decay);
        o.connect(g);
        g.connect(s.out);
        if (s.delay) g.connect(s.delay);
        o.start(t);
        o.stop(t + decay + 0.05);
    }

    function playStep(s) {
        const th = s.theme;
        const stepInChord = s.step % 16;
        const chord = th.chords[Math.floor(s.step / 16) % th.chords.length];
        const t = s.next;

        if (stepInChord === 0) pad(s, t, 16 * s.stepDur, chord);

        if (th.bass && stepInChord % 4 === 0) {
            pluck(s, t, mtof(th.root + chord[0] - 24), 0.16, 'sine', 0.55);
        }
        if (Math.random() < th.density && stepInChord % 2 === 0 || Math.random() < th.density * 0.25) {
            const note = chord[Math.floor(Math.random() * chord.length)] + (Math.random() < 0.5 ? 12 : 24);
            pluck(s, t, mtof(th.root + note), 0.07, th.wave === 'sawtooth' ? 'triangle' : th.wave, 1.1);
        }

        s.next += s.stepDur;
        s.step++;
    }

    function tick() {
        const s = session;
        if (!s || !ctx || ctx.state !== 'running') return;
        if (s.next < ctx.currentTime - 0.1) s.next = ctx.currentTime + 0.05;   // we fell behind (tab throttled): skip, don't burst
        while (s.next < ctx.currentTime + 0.4) playStep(s);
    }

    function startMusic(key) {
        stopSession();
        const theme = THEMES[key];
        if (!theme || !ctx) return;
        const now = ctx.currentTime;

        const out = ctx.createGain();
        out.gain.setValueAtTime(0.0001, now);
        out.gain.linearRampToValueAtTime(1, now + 1.4);
        out.connect(musicBus);

        const delay = ctx.createDelay(2);
        delay.delayTime.value = (60 / theme.tempo) * 0.75;
        const fb = ctx.createGain();
        fb.gain.value = 0.36;
        const wet = ctx.createGain();
        wet.gain.value = 0.45;
        delay.connect(fb);
        fb.connect(delay);
        delay.connect(wet);
        wet.connect(out);

        session = { key, theme, out, delay, step: 0, next: now + 0.15, stepDur: 60 / theme.tempo / 2 };
        musicTimer = setInterval(tick, 120);
        tick();
    }

    function stopSession() {
        clearInterval(musicTimer);
        musicTimer = 0;
        if (!session || !ctx) { session = null; return; }
        const old = session;
        session = null;
        const now = ctx.currentTime;
        old.out.gain.cancelScheduledValues(now);
        old.out.gain.setTargetAtTime(0, now, 0.25);
        setTimeout(() => { try { old.out.disconnect(); old.delay.disconnect(); } catch (e) { /* already gone */ } }, 1800);
    }

    // key: 'menu' | 1..5 | 'endless' | null (silence)
    function music(key) {
        wantedMusic = key;
        if (!ctx) return;                 // starts in unlock()
        if (key === null) { stopSession(); return; }
        if (session && session.key === key) return;
        startMusic(key);
    }

    // 1 = normal, lower = quieter (pause menu, result screen)
    function duck(level) {
        duckLevel = level;
        if (ctx) musicBus.gain.setTargetAtTime(MUSIC_LEVEL * level, ctx.currentTime, 0.15);
    }

    // ------------------------------------------------------------------
    // Settings
    // ------------------------------------------------------------------
    function applyMaster() {
        if (ctx) master.gain.setTargetAtTime(muted ? 0 : volume, ctx.currentTime, 0.03);
    }

    document.addEventListener('visibilitychange', () => {
        if (!ctx) return;
        if (document.hidden) ctx.suspend(); else ctx.resume();
    });

    return {
        init(settings) {
            muted = !!settings.muted;
            volume = Math.max(0, Math.min(1, settings.volume));
        },
        unlock,
        setEngine,
        engineOff,
        sfx,
        music,
        duck,
        setMuted(v) { muted = !!v; applyMaster(); },
        toggleMuted() { muted = !muted; applyMaster(); return muted; },
        isMuted() { return muted; },
        setVolume(v) { volume = Math.max(0, Math.min(1, v)); applyMaster(); },
        getVolume() { return volume; }
    };
})();
