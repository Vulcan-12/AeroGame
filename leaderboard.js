'use strict';
/* =====================================================================
   Leaderboard - global score submission, READY BUT SWITCHED OFF.

   To connect it later: set CONFIG.url to your backend, e.g.
       url: 'https://aerogame-scores.example.workers.dev'
   While url is '' every call here is a harmless no-op, so the game
   behaves exactly like local-only.

   The backend contract (works on Cloudflare Workers + D1/KV, Supabase,
   Firebase Functions, or a tiny Express + SQLite server):

     POST {url}/scores
       body : { game, version, playerId, name, score, distance, mode,
                nearMisses, seconds, ts }
       reply: 200 { rank: <number>, total: <number> }   (extra fields are ignored)

     GET  {url}/scores?mode=endless&limit=10
       reply: 200 { scores: [ { name, score, distance, date } ] }

   Anything a browser sends can be faked, so the SERVER should sanity-check:
     - distance / seconds must be physically possible (max speed is 300 units/s)
     - score must be plausible for that distance and near-miss count
     - rate-limit per playerId / IP, cap the name length, strip markup
   Failed submissions are queued in the save file and retried on the next
   page load / next submission (flush()).
   ===================================================================== */
const Leaderboard = (() => {
    const CONFIG = {
        url: '',                 // <- put your backend URL here
        game: 'aerogame',
        version: 2,
        timeoutMs: 6000
    };

    const enabled = () => typeof CONFIG.url === 'string' && CONFIG.url.length > 0;

    async function request(method, path, body) {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), CONFIG.timeoutMs);
        try {
            const res = await fetch(CONFIG.url.replace(/\/+$/, '') + path, {
                method,
                headers: body ? { 'Content-Type': 'application/json' } : undefined,
                body: body ? JSON.stringify(body) : undefined,
                signal: controller.signal
            });
            if (!res.ok) throw new Error('HTTP ' + res.status);
            return await res.json();
        } finally {
            clearTimeout(timer);
        }
    }

    function buildPayload(entry) {
        return {
            game: CONFIG.game,
            version: CONFIG.version,
            playerId: Save.playerId(),
            name: entry.name,
            score: Math.floor(entry.score),
            distance: Math.floor(entry.distance),
            mode: 'endless',
            nearMisses: entry.nearMisses | 0,
            seconds: entry.seconds | 0,
            ts: Date.now()
        };
    }

    // Retry anything that failed earlier. Safe to call any time.
    async function flush() {
        if (!enabled()) return;
        const queue = Save.pending();
        if (!queue.length) return;
        const left = [];
        for (const payload of queue) {
            try { await request('POST', '/scores', payload); }
            catch (e) { left.push(payload); }
        }
        Save.setPending(left);
    }

    // Fire-and-forget from the game. Never throws.
    async function submit(entry) {
        if (!enabled()) return { ok: false, disabled: true };
        const payload = buildPayload(entry);
        try {
            const reply = await request('POST', '/scores', payload);
            flush();
            return { ok: true, rank: reply && reply.rank, total: reply && reply.total };
        } catch (e) {
            Save.queueScore(payload);
            return { ok: false, queued: true };
        }
    }

    async function top(limit) {
        if (!enabled()) return [];
        try {
            const reply = await request('GET', '/scores?mode=endless&limit=' + (limit || 10));
            return Array.isArray(reply && reply.scores) ? reply.scores : [];
        } catch (e) {
            return [];
        }
    }

    return { CONFIG, enabled, submit, flush, top };
})();
