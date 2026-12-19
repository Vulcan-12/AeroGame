'use strict';
/* =====================================================================
   Save - everything that persists between visits lives under ONE
   localStorage key. If storage is blocked (private mode, quota) the game
   simply keeps working with in-memory data.
   ===================================================================== */
const Save = (() => {
    const KEY = 'aerogame.save.v1';
    const MAX_NAME = 12;
    const MAX_LEVEL = 5;
    const TOP_SIZE = 10;
    const MAX_PENDING = 20;

    const defaults = () => ({
        version: 1,
        playerId: '',
        name: 'Pilot',
        unlocked: [1],
        best: {},                                  // level number -> best score
        endless: [],                               // top 10: { name, score, distance, date }
        settings: { muted: false, volume: 0.7 },
        pending: []                                // score submissions that could not be sent yet
    });

    let data = defaults();

    const finite = (v, fallback) => (typeof v === 'number' && isFinite(v) ? v : fallback);

    function cleanName(n) {
        const s = String(n == null ? '' : n).replace(/[^\p{L}\p{N} _.\-]/gu, '').trim().slice(0, MAX_NAME);
        return s || 'Pilot';
    }

    function newId() {
        try { if (window.crypto && crypto.randomUUID) return crypto.randomUUID(); } catch (e) { /* fall through */ }
        return 'p' + Date.now().toString(36) + Math.random().toString(36).slice(2, 10);
    }

    function sanitize(raw) {
        const d = defaults();
        if (!raw || typeof raw !== 'object') return d;

        d.playerId = typeof raw.playerId === 'string' ? raw.playerId.slice(0, 64) : '';
        d.name = cleanName(raw.name);

        const unlocked = Array.isArray(raw.unlocked) ? raw.unlocked : [];
        const set = new Set([1]);
        unlocked.forEach((n) => { if (Number.isInteger(n) && n >= 1 && n <= MAX_LEVEL) set.add(n); });
        d.unlocked = Array.from(set).sort((a, b) => a - b);

        if (raw.best && typeof raw.best === 'object') {
            for (let l = 1; l <= MAX_LEVEL; l++) {
                const v = finite(raw.best[l], 0);
                if (v > 0) d.best[l] = Math.floor(v);
            }
        }

        if (Array.isArray(raw.endless)) {
            d.endless = raw.endless
                .filter((e) => e && finite(e.score, -1) >= 0)
                .map((e) => ({
                    name: cleanName(e.name),
                    score: Math.floor(e.score),
                    distance: Math.floor(finite(e.distance, 0)),
                    date: finite(e.date, 0)
                }))
                .sort((a, b) => b.score - a.score)
                .slice(0, TOP_SIZE);
        }

        if (raw.settings && typeof raw.settings === 'object') {
            d.settings.muted = !!raw.settings.muted;
            d.settings.volume = Math.max(0, Math.min(1, finite(raw.settings.volume, 0.7)));
        }

        if (Array.isArray(raw.pending)) d.pending = raw.pending.slice(-MAX_PENDING);
        return d;
    }

    function load() {
        let raw = null;
        try {
            const text = localStorage.getItem(KEY);
            if (text) raw = JSON.parse(text);
        } catch (e) { raw = null; }
        data = sanitize(raw);
        if (!data.playerId) { data.playerId = newId(); persist(); }
        return data;
    }

    function persist() {
        try { localStorage.setItem(KEY, JSON.stringify(data)); } catch (e) { /* storage full or blocked */ }
    }

    return {
        load,
        reset() { data = defaults(); data.playerId = newId(); persist(); },

        playerId() { return data.playerId; },
        getName() { return data.name; },
        setName(n) { data.name = cleanName(n); persist(); },

        // Levels
        isUnlocked(n) { return data.unlocked.indexOf(n) !== -1; },
        unlock(n) {
            if (n < 1 || n > MAX_LEVEL || this.isUnlocked(n)) return;
            data.unlocked.push(n);
            data.unlocked.sort((a, b) => a - b);
            persist();
        },
        bestScore(level) { return data.best[level] || 0; },
        setBest(level, score) {                       // returns true when it is a new best
            const s = Math.floor(score);
            if (s > 0 && s > (data.best[level] || 0)) { data.best[level] = s; persist(); return true; }
            return false;
        },

        // Endless scoreboard (local top 10)
        endlessTop() { return data.endless.slice(); },
        endlessBest() { return data.endless.length ? data.endless[0].score : 0; },
        addEndless(entry) {                           // returns the 1-based rank, or 0 if it did not make the list
            const e = {
                name: cleanName(entry.name),
                score: Math.floor(entry.score),
                distance: Math.floor(entry.distance || 0),
                date: entry.date || Date.now()
            };
            if (e.score < 1) return 0;
            const list = data.endless.slice();
            list.push(e);
            list.sort((a, b) => b.score - a.score || a.date - b.date);   // older run wins ties
            const rank = list.indexOf(e) + 1;
            data.endless = list.slice(0, TOP_SIZE);
            persist();
            return rank <= TOP_SIZE ? rank : 0;
        },

        // Settings
        settings() { return Object.assign({}, data.settings); },
        setSetting(key, value) { data.settings[key] = value; persist(); },

        // Score submissions waiting for a backend (see leaderboard.js)
        pending() { return data.pending.slice(); },
        queueScore(payload) {
            data.pending.push(payload);
            if (data.pending.length > MAX_PENDING) data.pending.shift();
            persist();
        },
        setPending(list) { data.pending = list.slice(-MAX_PENDING); persist(); }
    };
})();
