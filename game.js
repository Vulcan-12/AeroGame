'use strict';
/* =====================================================================
   AeroGame - Phase 2 (game feel)
   Phase 1: delta-time movement, instanced obstacles streamed in chunks,
            swept collisions, preloading.
   Phase 2: particles (engine trail, smoke, explosion, ring burst),
            speed lines + FOV that widens with speed, inertia steering,
            crash slow-mo + screen shake, near-miss bonus, sound (audio.js),
            saved progress (storage.js), pause menu, endless mode with a
            local top-10 scoreboard, score submission hook (leaderboard.js).
   ===================================================================== */

// ---------------------------------------------------------------------
// Settings you can tweak
// ---------------------------------------------------------------------
const INITIAL_SPEED = 0.5;       // units per frame at 60fps (x60 = units per second)
const MAX_SPEED = 5;
const MIN_SPEED = 0.1;

const PILLAR_SPACING = 50;       // distance between obstacle rows
const FIRST_ROW_Z = 60;          // safe zone at the start of a level
const FIELD_HALF_WIDTH = 40;     // obstacles spawn between -40 and 40
const BARRIER_X_LIMIT = 42;      // invisible side walls
const MIN_FREE_GAP = 7;          // every row keeps at least this much room for the plane's centre

// ===== PLANE ROTATION CONTROL =====
// Values are in radians: Math.PI / 2 = 90 degrees, Math.PI = 180 degrees
const PLANE_PERMANENT_ROTATION = { x: 0, y: 0, z: 0 };
const PLANE_MODEL_SCALE = 1;     // 1 = original size, 0.5 = half size, 2 = double size

// Plane hitbox (half sizes). Slightly smaller than the model on purpose: chill game.
const PLANE_HIT = { x: 2.4, y: 0.8, z: 2.5 };
const PLANE_MIN_Y = 1;
const PLANE_MAX_Y = 15;

// How much smaller than the real silhouette an obstacle hitbox is (0.85 = 15% forgiving)
const HITBOX_FORGIVENESS = 0.85;

// View distance / streaming
const SPAWN_AHEAD = 680;         // obstacles appear this far ahead (hidden by fog)
const DESPAWN_BEHIND = 60;
const FOG_NEAR = 120;
const FOG_FAR = 620;
const CAMERA_FAR = 1600;
const SKY_RADIUS = 1200;
const GROUND_SIZE = 1600;
const GROUND_TILE = 100;         // world units covered by one ground texture tile
const MAX_INSTANCES = 192;       // per obstacle type (endless can be dense: ~105 live obstacles)

// Ring
const RING_INNER_RADIUS = 6;
const RING_OUTER_RADIUS = 8;
const RING_HEIGHT = 8;
const RING_OFFSET_FROM_END = 50;
const RING_BONUS = 250;

// ----- Phase 2 feel settings -----
const BASE_FOV = 75;
const MAX_FOV_BOOST = 24;        // extra degrees at top speed
const LATERAL_SPEED = 0.3;       // units per frame at 60fps (A / D)
const VERTICAL_SPEED = 0.1;      // units per frame at 60fps (up / down arrows)
const STEER_RESPONSE = 0.86;     // closer to 1 = heavier, more inertia
const BANK_ANGLE = 0.45;         // roll at full lateral speed (radians)
const PITCH_ANGLE = 0.3;
const YAW_ANGLE = 0.14;

const NEAR_MISS_DIST = 3.2;      // clearance (units) that counts as a near miss
const NEAR_MISS_STREAK_TIME = 4; // seconds to chain near misses into a multiplier
const NEAR_MISS_MAX_MULT = 5;

const SLOWMO_SCALE = 0.22;
const CRASH_TIME = 1.5;          // real seconds from impact to the result card
const FINISH_TIME = 1.9;         // real seconds from ring pass to the result card
const GLIDE_SPEED = 0.6;

// ----- Endless mode -----
const ENDLESS_SEGMENT = 3000;    // distance per biome
const ENDLESS_RAMP = 15000;      // distance at which difficulty is maxed out
const ENDLESS_ORDER = [1, 2, 3, 4, 5];
const BIOME_LEAD = 60;

// Level system
const LEVELS = [
    { number: 1, distance: 3000, unlocked: true },
    { number: 2, distance: 6000, unlocked: false },
    { number: 3, distance: 9000, unlocked: false },
    { number: 4, distance: 12000, unlocked: false },
    { number: 5, distance: 15000, unlocked: false }
];

// ===== DEVELOPER SETTINGS =====
// true  = must complete a level to unlock the next one
// false = every level is unlocked (for testing)
const LOCK_LEVEL = true;

// Level themes.
// horizon = how far down the sky image the horizon sits (0 top .. 1 bottom)
// haze    = distance fog colour, sampled from the sky image at its horizon line
// repeat  = how many times the sky image is mirrored around the dome
const LEVEL_THEMES = {
    1: { name: 'Grass', model: 'log.glb', groundColor: '#3a9d23', groundVariation: { r: 58, g: 157, b: 35 },
         haze: 0x787195, ambientLight: 0xffffff, skyBackground: 'grass.png', horizon: 0.97, repeat: 2 },
    2: { name: 'Ice', model: 'tower.glb', groundColor: '#d0e8f2', groundVariation: { r: 208, g: 232, b: 242 },
         haze: 0xb2babb, ambientLight: 0xe0f0ff, skyBackground: 'ice.png', horizon: 0.94, repeat: 2 },
    3: { name: 'Desert', model: 'cactus.glb', groundColor: '#d4a574', groundVariation: { r: 212, g: 165, b: 116 },
         haze: 0xa79686, ambientLight: 0xfff4e0, skyBackground: 'desert.png', horizon: 0.93, repeat: 2 },
    4: { name: 'Halloween', model: 'dead_tree.glb', groundColor: '#6b2d8f', groundVariation: { r: 107, g: 45, b: 143 },
         haze: 0x1d1540, ambientLight: 0xff8800, skyBackground: 'halloween.png', horizon: 0.86, repeat: 2 },
    5: { name: 'Above Clouds', model: 'tower.glb', groundColor: '#ffffff', groundVariation: { r: 255, g: 255, b: 255 },
         haze: 0xaabfd1, ambientLight: 0xffffff, skyBackground: 'clouds.png', horizon: 0.72, repeat: 2 }
};

const MODEL_FILES = ['Untitled.glb', 'log.glb', 'tower.glb', 'cactus.glb', 'dead_tree.glb'];
const PLANE_MODEL_FILE = 'Untitled.glb';

// ---------------------------------------------------------------------
// State
// ---------------------------------------------------------------------
let scene, camera, renderer, clock;
let plane = null;
let ground = null;
let skyDome = null;
let ambientLight, directionalLight, crashLight;
let goldenRing = null;
let smokePool = null, glowPool = null;

const keys = {};
// loading | menu | playing | paused | crashing | finishing | over
let state = 'loading';
let gameOver = false;            // kept for readability of the old logic
let mode = 'level';              // 'level' | 'endless'

let currentLevel = 1;
let levelDistance = LEVELS[0].distance;
let speed = INITIAL_SPEED;
let score = 0;
let distance = 0;
let runTime = 0;
let planePosition = { x: 0, y: 5, z: 0 };
let prevPlane = { x: 0, y: 5, z: 0 };
const vel = { x: 0, y: 0 };
// Springs give banking / pitch / yaw a little overshoot instead of snapping
const ang = { bank: { p: 0, v: 0 }, pitch: { p: 0, v: 0 }, yaw: { p: 0, v: 0 } };
let cameraAngle = 0;
let firstPersonView = false;
let menuTime = 0;
let godMode = false;             // only reachable through ?debug

let timeScale = 1;               // < 1 during the crash slow-mo
let trauma = 0;                  // screen shake, 0..1
let fovBoost = 0;
let fovKick = 0;
let crash = null;                // { type: 'explode' | 'miss', t }
let finishT = 0;
let pendingResult = null;
let resultOk = false;
let nearStreak = 0;
let lastNearTime = -99;
let nearMissCount = 0;
let crashLightI = 0;

const assets = { models: {}, skies: {} };
const obstacleTypes = {};        // modelFile -> { meshes:[InstancedMesh], footprint, height }
const groundMaterials = {};      // level -> material (built once)
const planeRig = { tail: null, wingL: null, wingR: null };
const dom = {};

const field = { file: null, obstacles: [], nextZ: 0, rng: null, endZ: 0, endless: false, path: 0, biome: 0 };

// ---------------------------------------------------------------------
// Small helpers
// ---------------------------------------------------------------------
function mulberry32(a) {
    return function () {
        a |= 0; a = a + 0x6D2B79F5 | 0;
        let t = Math.imul(a ^ a >>> 15, 1 | a);
        t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
        return ((t ^ t >>> 14) >>> 0) / 4294967296;
    };
}
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const lerp = (a, b, t) => a + (b - a) * t;
const rnd = (a, b) => a + Math.random() * (b - a);
const smooth = (t) => t * t * (3 - 2 * t);
const $ = (id) => document.getElementById(id);
const speedT = () => clamp((speed - INITIAL_SPEED) / (MAX_SPEED - INITIAL_SPEED), 0, 1);

// ---------------------------------------------------------------------
// Particles: one Points object per pool, soft round sprites, CPU simulated
// ---------------------------------------------------------------------
const PARTICLE_VERT = [
    'attribute float size;',
    'attribute vec4 color;',
    'uniform float scale;',
    'varying vec4 vColor;',
    'void main() {',
    '    vColor = color;',
    '    vec4 mv = modelViewMatrix * vec4(position, 1.0);',
    '    gl_PointSize = min(size * scale / max(0.1, -mv.z), 256.0);',
    '    gl_Position = projectionMatrix * mv;',
    '}'
].join('\n');

const PARTICLE_FRAG = [
    'varying vec4 vColor;',
    'void main() {',
    '    float d = length(gl_PointCoord - 0.5);',
    '    if (d > 0.5) discard;',
    '    float a = smoothstep(0.5, 0.0, d);',
    '    gl_FragColor = vec4(vColor.rgb, vColor.a * a);',
    '}'
].join('\n');

class ParticlePool {
    constructor(max, additive, renderOrder) {
        this.max = max;
        this.next = 0;
        this.dirty = false;
        this.pos = new Float32Array(max * 3);
        this.vel = new Float32Array(max * 3);
        this.life = new Float32Array(max);
        this.maxLife = new Float32Array(max).fill(1);
        this.s0 = new Float32Array(max);
        this.s1 = new Float32Array(max);
        this.drag = new Float32Array(max);
        this.grav = new Float32Array(max);
        this.c0 = new Float32Array(max * 4);
        this.c1 = new Float32Array(max * 4);

        this.aPos = new THREE.BufferAttribute(this.pos, 3);
        this.aSize = new THREE.BufferAttribute(new Float32Array(max), 1);
        this.aColor = new THREE.BufferAttribute(new Float32Array(max * 4), 4);
        [this.aPos, this.aSize, this.aColor].forEach((a) => a.setUsage(THREE.DynamicDrawUsage));

        const geometry = new THREE.BufferGeometry();
        geometry.setAttribute('position', this.aPos);
        geometry.setAttribute('size', this.aSize);
        geometry.setAttribute('color', this.aColor);

        this.material = new THREE.ShaderMaterial({
            uniforms: { scale: { value: 600 } },
            vertexShader: PARTICLE_VERT,
            fragmentShader: PARTICLE_FRAG,
            transparent: true,
            depthWrite: false,
            blending: additive ? THREE.AdditiveBlending : THREE.NormalBlending
        });
        this.points = new THREE.Points(geometry, this.material);
        this.points.frustumCulled = false;
        this.points.renderOrder = renderOrder;
        scene.add(this.points);
    }

    emit(x, y, z, vx, vy, vz, life, s0, s1, c0, c1, drag, grav) {
        const i = this.next;
        this.next = (i + 1) % this.max;
        const p = i * 3, c = i * 4;
        this.pos[p] = x; this.pos[p + 1] = y; this.pos[p + 2] = z;
        this.vel[p] = vx; this.vel[p + 1] = vy; this.vel[p + 2] = vz;
        this.life[i] = life;
        this.maxLife[i] = life;
        this.s0[i] = s0;
        this.s1[i] = s1;
        this.drag[i] = drag;
        this.grav[i] = grav;
        for (let k = 0; k < 4; k++) { this.c0[c + k] = c0[k]; this.c1[c + k] = c1[k]; }
        this.aSize.array[i] = s0;
        this.dirty = true;
    }

    update(dt) {
        let any = this.dirty;
        const size = this.aSize.array, col = this.aColor.array;
        for (let i = 0; i < this.max; i++) {
            let life = this.life[i];
            if (life <= 0) continue;
            any = true;
            life -= dt;
            const c = i * 4;
            if (life <= 0) {
                this.life[i] = 0;
                size[i] = 0;
                col[c + 3] = 0;
                continue;
            }
            this.life[i] = life;
            const t = 1 - life / this.maxLife[i];
            const p = i * 3;
            const f = Math.exp(-this.drag[i] * dt);
            this.vel[p] *= f;
            this.vel[p + 1] = this.vel[p + 1] * f + this.grav[i] * dt;
            this.vel[p + 2] *= f;
            this.pos[p] += this.vel[p] * dt;
            this.pos[p + 1] += this.vel[p + 1] * dt;
            this.pos[p + 2] += this.vel[p + 2] * dt;
            size[i] = this.s0[i] + (this.s1[i] - this.s0[i]) * t;
            col[c] = this.c0[c] + (this.c1[c] - this.c0[c]) * t;
            col[c + 1] = this.c0[c + 1] + (this.c1[c + 1] - this.c0[c + 1]) * t;
            col[c + 2] = this.c0[c + 2] + (this.c1[c + 2] - this.c0[c + 2]) * t;
            col[c + 3] = this.c0[c + 3] + (this.c1[c + 3] - this.c0[c + 3]) * t;
        }
        if (any) {
            this.aPos.needsUpdate = true;
            this.aSize.needsUpdate = true;
            this.aColor.needsUpdate = true;
        }
        this.dirty = false;
    }

    clear() {
        this.life.fill(0);
        this.aSize.array.fill(0);
        this.aColor.array.fill(0);
        this.aSize.needsUpdate = true;
        this.aColor.needsUpdate = true;
    }

    setScale(s) { this.material.uniforms.scale.value = s; }
}

// colours as [r, g, b, a]
const C = {
    fireA: [1.0, 0.75, 0.3, 0.95], fireB: [1.0, 0.18, 0.02, 0],
    coreA: [1.0, 0.95, 0.75, 1.0], coreB: [1.0, 0.5, 0.1, 0],
    smokeA: [0.88, 0.9, 0.95, 0.3], smokeB: [0.65, 0.68, 0.75, 0],
    darkA: [0.16, 0.15, 0.15, 0.75], darkB: [0.25, 0.24, 0.24, 0],
    wingA: [1, 1, 1, 0.5], wingB: [1, 1, 1, 0],
    goldA: [1.0, 0.85, 0.3, 1.0], goldB: [1.0, 0.5, 0.05, 0],
    greenA: [0.5, 1.0, 0.6, 1.0], greenB: [0.1, 0.9, 0.3, 0],
    whiteA: [1, 1, 1, 1], whiteB: [1, 0.9, 0.6, 0]
};

const _dir = { x: 0, y: 0, z: 0 };
function randDir() {
    const u = Math.random() * 2 - 1, a = Math.random() * Math.PI * 2, s = Math.sqrt(1 - u * u);
    _dir.x = s * Math.cos(a); _dir.y = u; _dir.z = s * Math.sin(a);
    return _dir;
}

// ---- Trails (engine glow, smoke, wingtips) ----
const _cur = new THREE.Vector3();
const _p = new THREE.Vector3();
const trails = {
    engine: { prev: new THREE.Vector3(), valid: false, acc: 0 },
    smoke: { prev: new THREE.Vector3(), valid: false, acc: 0 },
    wingL: { prev: new THREE.Vector3(), valid: false, acc: 0 },
    wingR: { prev: new THREE.Vector3(), valid: false, acc: 0 }
};

function resetTrails() {
    Object.values(trails).forEach((t) => { t.valid = false; t.acc = 0; });
}

// Emits along the path the anchor travelled this frame so fast flight leaves a continuous trail
function emitAlong(tr, local, rate, dt, fn) {
    _cur.copy(local);
    plane.localToWorld(_cur);
    tr.acc += rate * dt;
    const n = Math.min(Math.floor(tr.acc), 12);
    tr.acc -= Math.floor(tr.acc);
    for (let i = 1; i <= n; i++) {
        const f = tr.valid ? i / n : 1;
        _p.set(lerp(tr.prev.x, _cur.x, f), lerp(tr.prev.y, _cur.y, f), lerp(tr.prev.z, _cur.z, f));
        fn(_p);
    }
    tr.prev.copy(_cur);
    tr.valid = true;
}

function emitTrail(dt) {
    if (!plane || dt <= 0) return;
    plane.updateMatrixWorld(true);
    const st = speedT();

    emitAlong(trails.engine, planeRig.tail, 70 + 110 * st, dt, (p) => {
        glowPool.emit(p.x + rnd(-0.15, 0.15), p.y + rnd(-0.15, 0.15), p.z,
            rnd(-1, 1), rnd(-1, 1), rnd(-12, -4), rnd(0.16, 0.3), 1.1 + st * 0.4, 0.15, C.fireA, C.fireB, 2, 0);
    });
    emitAlong(trails.smoke, planeRig.tail, 26 + 34 * st, dt, (p) => {
        smokePool.emit(p.x, p.y, p.z, rnd(-0.8, 0.8), rnd(0.2, 1.2), rnd(-6, -1),
            rnd(1.1, 1.8), 0.7, 3.4, C.smokeA, C.smokeB, 0.6, 0);
    });
    if (st > 0.35) {
        const rate = 40 + 60 * st;
        const wing = (p) => glowPool.emit(p.x, p.y, p.z, 0, 0, rnd(-3, 0), rnd(0.35, 0.6), 0.45, 0.05, C.wingA, C.wingB, 1, 0);
        emitAlong(trails.wingL, planeRig.wingL, rate, dt, wing);
        emitAlong(trails.wingR, planeRig.wingR, rate, dt, wing);
    } else {
        trails.wingL.valid = false;
        trails.wingR.valid = false;
    }
}

function explode(pos) {
    const x = pos.x, y = pos.y, z = pos.z;
    for (let i = 0; i < 14; i++) {                         // blinding core
        const d = randDir();
        glowPool.emit(x + d.x, y + d.y, z + d.z, d.x * 4, d.y * 4, d.z * 4, rnd(0.25, 0.5), 5, 10, C.coreA, C.coreB, 2, 0);
    }
    for (let i = 0; i < 170; i++) {                        // fireball
        const d = randDir(), s = rnd(8, 46);
        glowPool.emit(x, y, z, d.x * s, d.y * s + 4, d.z * s, rnd(0.5, 1.2), rnd(2, 3.6), 0.3, C.fireA, C.fireB, 1.6, -6);
    }
    for (let i = 0; i < 90; i++) {                         // sparks
        const d = randDir(), s = rnd(25, 95);
        glowPool.emit(x, y, z, d.x * s, d.y * s + 6, d.z * s, rnd(0.6, 1.5), rnd(0.45, 0.8), 0.1, C.whiteA, C.fireB, 0.6, -32);
    }
    for (let i = 0; i < 80; i++) {                         // black smoke
        const d = randDir(), s = rnd(3, 18);
        smokePool.emit(x + d.x * 2, y + d.y * 2, z + d.z * 2, d.x * s, d.y * s + 3, d.z * s,
            rnd(1.6, 3.0), 2.6, 8.5, C.darkA, C.darkB, 1.2, 1.5);
    }
    crashLightI = 5;
    crashLight.position.set(x, y + 2, z);
}

function ringBurst(c) {
    for (let i = 0; i < 72; i++) {                         // expanding shockwave ring
        const a = (i / 72) * Math.PI * 2, dx = Math.cos(a), dy = Math.sin(a);
        glowPool.emit(c.x + dx * RING_OUTER_RADIUS, c.y + dy * RING_OUTER_RADIUS, c.z, dx * 24, dy * 24, 0,
            rnd(0.7, 1), 2, 0.3, C.goldA, C.goldB, 1.4, 0);
    }
    for (let i = 0; i < 36; i++) {
        const a = (i / 36) * Math.PI * 2, dx = Math.cos(a), dy = Math.sin(a);
        glowPool.emit(c.x + dx * RING_INNER_RADIUS, c.y + dy * RING_INNER_RADIUS, c.z, dx * 14, dy * 14, 0,
            rnd(0.6, 0.9), 1.6, 0.2, C.greenA, C.greenB, 1.4, 0);
    }
    for (let i = 0; i < 130; i++) {                        // golden burst
        const d = randDir(), s = rnd(8, 44);
        glowPool.emit(c.x, c.y, c.z, d.x * s, d.y * s, d.z * s, rnd(0.7, 1.4), rnd(1.4, 2.6), 0.1, C.goldA, C.goldB, 1.1, 0);
    }
    for (let i = 0; i < 50; i++) {                         // sparkles
        const d = randDir(), s = rnd(20, 60);
        glowPool.emit(c.x, c.y, c.z, d.x * s, d.y * s, d.z * s, rnd(0.8, 1.7), rnd(0.5, 0.9), 0.1, C.whiteA, C.whiteB, 0.8, -8);
    }
}

// ---------------------------------------------------------------------
// Screen feedback helpers
// ---------------------------------------------------------------------
function addTrauma(v) { trauma = Math.min(1, trauma + v); }

function triggerFlash(kind) {
    dom.flash.className = '';
    void dom.flash.offsetWidth;            // restart the CSS animation
    dom.flash.className = 'go ' + kind;
}

function popup(text, cls) {
    const el = document.createElement('div');
    el.className = 'pop ' + (cls || '');
    el.textContent = text;
    dom.popups.appendChild(el);
    el.addEventListener('animationend', () => el.remove());
    while (dom.popups.children.length > 4) dom.popups.firstChild.remove();
}

// Radial speed lines on a 2D canvas, fading in as the FOV widens
const speedFx = { canvas: null, ctx: null, w: 0, h: 0, lines: [], drawn: false };

function initSpeedLines() {
    speedFx.canvas = $('speed-lines');
    speedFx.ctx = speedFx.canvas.getContext('2d');
    for (let i = 0; i < 48; i++) {
        speedFx.lines.push({ a: Math.random() * Math.PI * 2, p: Math.random(), len: rnd(0.5, 1.4), sp: rnd(0.7, 1.5) });
    }
    resizeSpeedLines();
}

function resizeSpeedLines() {
    speedFx.w = speedFx.canvas.width = window.innerWidth;
    speedFx.h = speedFx.canvas.height = window.innerHeight;
    speedFx.drawn = false;
}

function drawSpeedLines(dt, strength) {
    const f = speedFx, g = f.ctx;
    if (strength < 0.02) {
        if (f.drawn) { g.clearRect(0, 0, f.w, f.h); f.drawn = false; }
        return;
    }
    g.clearRect(0, 0, f.w, f.h);
    f.drawn = true;
    const cx = f.w / 2, cy = f.h * 0.46;
    const inner = Math.min(f.w, f.h) * 0.22, maxR = Math.hypot(f.w, f.h) * 0.5;
    g.lineCap = 'round';
    for (let i = 0; i < f.lines.length; i++) {
        const l = f.lines[i];
        l.p = (l.p + dt * l.sp * (0.6 + strength * 1.8)) % 1;
        const r0 = inner + l.p * l.p * (maxR - inner);
        const r1 = r0 + (30 + 260 * l.p * strength) * l.len;
        const alpha = Math.min(1, l.p * 2.5) * (1 - l.p * 0.3) * strength * 0.55;
        const cos = Math.cos(l.a), sin = Math.sin(l.a);
        g.strokeStyle = 'rgba(255,255,255,' + alpha.toFixed(3) + ')';
        g.lineWidth = 1 + l.p * 2.2;
        g.beginPath();
        g.moveTo(cx + cos * r0, cy + sin * r0);
        g.lineTo(cx + cos * r1, cy + sin * r1);
        g.stroke();
    }
}

// ---------------------------------------------------------------------
// Loading
// ---------------------------------------------------------------------
function loadAssets() {
    return new Promise((resolve, reject) => {
        const manager = new THREE.LoadingManager();
        let failed = false;
        manager.onProgress = (url, loaded, total) => {
            dom.loadingBar.style.transform = 'scaleX(' + (loaded / total) + ')';
            dom.loadingText.textContent = 'Loading ' + loaded + ' / ' + total;
        };
        manager.onError = (url) => {
            failed = true;
            reject(new Error('Could not load ' + url));
        };
        manager.onLoad = () => { if (!failed) resolve(); };

        const gltfLoader = new THREE.GLTFLoader(manager);
        MODEL_FILES.forEach((file) => {
            gltfLoader.load(file, (gltf) => { assets.models[file] = gltf; });
        });

        const textureLoader = new THREE.TextureLoader(manager);
        Object.keys(LEVEL_THEMES).forEach((lvl) => {
            const theme = LEVEL_THEMES[lvl];
            textureLoader.load(theme.skyBackground, (tex) => { assets.skies[lvl] = tex; });
        });
    });
}

// ---------------------------------------------------------------------
// Scene setup
// ---------------------------------------------------------------------
function init() {
    cacheDom();

    // Saved progress + settings first, so the UI and audio start in the right state
    Save.load();
    LEVELS.forEach((l, i) => { l.unlocked = i === 0 || Save.isUnlocked(l.number); });
    const settings = Save.settings();
    AeroAudio.init(settings);
    dom.volume.value = Math.round(settings.volume * 100);
    refreshMuteUI();

    scene = new THREE.Scene();
    scene.fog = new THREE.Fog(0x87CEEB, FOG_NEAR, FOG_FAR);
    scene.background = new THREE.Color(0x87CEEB);

    camera = new THREE.PerspectiveCamera(BASE_FOV, window.innerWidth / window.innerHeight, 0.1, CAMERA_FAR);
    camera.position.set(0, 7, -10);
    camera.lookAt(0, 5, 0);

    renderer = new THREE.WebGLRenderer({ antialias: true });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.setSize(window.innerWidth, window.innerHeight);
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    $('game-container').appendChild(renderer.domElement);

    ambientLight = new THREE.AmbientLight(0xffffff, 0.5);
    scene.add(ambientLight);

    directionalLight = new THREE.DirectionalLight(0xffffff, 1.2);
    directionalLight.position.set(50, 100, 50);
    directionalLight.castShadow = true;
    directionalLight.shadow.mapSize.set(2048, 2048);
    directionalLight.shadow.camera.near = 0.5;
    directionalLight.shadow.camera.far = 400;
    directionalLight.shadow.camera.left = -100;
    directionalLight.shadow.camera.right = 100;
    directionalLight.shadow.camera.top = 100;
    directionalLight.shadow.camera.bottom = -100;
    directionalLight.shadow.bias = -0.0001;
    scene.add(directionalLight);
    scene.add(directionalLight.target);   // the target must live in the scene to follow the plane

    // Explosion glow. Created up front (intensity 0) so shaders never recompile mid-game.
    crashLight = new THREE.PointLight(0xff8a33, 0, 110, 1.5);
    scene.add(crashLight);

    createSkyDome();
    createGroundMesh();

    smokePool = new ParticlePool(900, false, 2);
    glowPool = new ParticlePool(1500, true, 3);
    initSpeedLines();

    clock = new THREE.Clock();

    window.addEventListener('resize', onWindowResize);
    window.addEventListener('blur', onWindowBlur);
    document.addEventListener('visibilitychange', () => { if (document.hidden) onWindowBlur(); });
    document.addEventListener('keydown', onKeyDown);
    document.addEventListener('keyup', onKeyUp);
    ['pointerdown', 'keydown'].forEach((evt) => window.addEventListener(evt, () => AeroAudio.unlock(), { passive: true }));
    bindUI();

    animate();

    loadAssets().then(onAssetsReady).catch((err) => {
        console.error(err);
        dom.loadingText.textContent = 'Something failed to load. Is the game served from a web server?';
        dom.loadingBar.parentElement.classList.add('error');
    });
}

function onAssetsReady() {
    buildPlane();
    MODEL_FILES.forEach((file) => { if (file !== PLANE_MODEL_FILE) buildObstacleType(file); });

    // Build every ground texture and upload sky/ground textures now, so the first
    // level start and every endless biome change are free of hitches.
    Object.keys(LEVEL_THEMES).forEach((lvl) => {
        if (!groundMaterials[lvl]) groundMaterials[lvl] = buildGroundMaterial(lvl);
        if (renderer.initTexture) {
            renderer.initTexture(groundMaterials[lvl].map);
            renderer.initTexture(assets.skies[lvl]);
        }
    });

    mode = 'level';
    applyTheme(currentLevel);
    resetRun();
    updateLevelButtons();

    dom.loading.classList.add('hidden');
    dom.corner.classList.remove('hidden');
    state = 'menu';
    dom.menu.classList.remove('hidden');
    AeroAudio.music('menu');
    Leaderboard.flush();
}

function buildPlane() {
    const model = assets.models[PLANE_MODEL_FILE].scene;
    model.traverse((child) => {
        if (child.isMesh) { child.castShadow = true; child.receiveShadow = true; }
    });
    model.scale.set(PLANE_MODEL_SCALE, PLANE_MODEL_SCALE, PLANE_MODEL_SCALE);
    model.position.set(planePosition.x, planePosition.y, planePosition.z);
    model.rotation.set(PLANE_PERMANENT_ROTATION.x, PLANE_PERMANENT_ROTATION.y, PLANE_PERMANENT_ROTATION.z);
    scene.add(model);
    plane = model;

    // Where the exhaust and wingtip trails come from, measured from the real model
    model.updateMatrixWorld(true);
    const box = new THREE.Box3().setFromObject(model);
    const sz = box.getSize(new THREE.Vector3());
    const ctr = box.getCenter(new THREE.Vector3());
    const s = PLANE_MODEL_SCALE || 1;
    const cy = (ctr.y - model.position.y) / s;
    const cz = (ctr.z - model.position.z) / s;
    planeRig.tail = new THREE.Vector3(0, cy, (box.min.z - model.position.z) / s + 0.4);
    planeRig.wingL = new THREE.Vector3((sz.x / 2) / s * 0.96, cy, cz);
    planeRig.wingR = new THREE.Vector3(-(sz.x / 2) / s * 0.96, cy, cz);
}

// ---------------------------------------------------------------------
// Obstacles: one InstancedMesh per model part, hitbox measured from the model
// ---------------------------------------------------------------------
function tuneMaterial(mat) {
    // Same look as before: lift dark colours, softer metal, a little glow so it reads in shadow
    mat.needsUpdate = true;
    if (mat.color) {
        const brightness = (mat.color.r + mat.color.g + mat.color.b) / 3;
        if (brightness < 0.3) mat.color.multiplyScalar(5);
        else if (brightness < 0.5) mat.color.multiplyScalar(2);
    }
    if (mat.metalness !== undefined) mat.metalness = 0.1;
    if (mat.roughness !== undefined) mat.roughness = 0.9;
    if (mat.emissive && mat.color) {
        mat.emissive.copy(mat.color).multiplyScalar(0.3);
        mat.emissiveIntensity = 0.5;
    }
    return mat;
}

function buildObstacleType(file) {
    const root = assets.models[file].scene;
    root.updateMatrixWorld(true);

    const meshes = [];
    let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity, height = 0;
    const flightTop = PLANE_MAX_Y + PLANE_HIT.y + 1;   // only the part the plane can actually reach counts

    root.traverse((child) => {
        if (!child.isMesh) return;
        const geometry = child.geometry.clone();
        geometry.applyMatrix4(child.matrixWorld);       // bake the node transforms once

        const pos = geometry.attributes.position;
        for (let i = 0; i < pos.count; i++) {
            const y = pos.getY(i);
            if (y > height) height = y;
            if (y <= flightTop) {
                const x = pos.getX(i), z = pos.getZ(i);
                if (x < minX) minX = x; if (x > maxX) maxX = x;
                if (z < minZ) minZ = z; if (z > maxZ) maxZ = z;
            }
        }

        const material = tuneMaterial(Array.isArray(child.material) ? child.material[0].clone() : child.material.clone());
        const inst = new THREE.InstancedMesh(geometry, material, MAX_INSTANCES);
        inst.castShadow = true;
        inst.receiveShadow = true;
        inst.frustumCulled = false;     // instances live all over the place, the base bounds would cull them
        inst.count = 0;
        inst.visible = false;
        scene.add(inst);
        meshes.push(inst);
    });

    if (!isFinite(minX)) { minX = -1; maxX = 1; minZ = -1; maxZ = 1; }
    const f = HITBOX_FORGIVENESS;
    obstacleTypes[file] = {
        meshes,
        height,
        footprint: {
            cx: (minX + maxX) / 2,
            cz: (minZ + maxZ) / 2,
            hx: Math.max(0.8, (maxX - minX) / 2 * f),
            hz: Math.max(0.8, (maxZ - minZ) / 2 * f)
        }
    };
}

const _m4 = new THREE.Matrix4();

// Writes every live obstacle into the instanced meshes of its own model type
function writeInstances() {
    const byFile = {};
    field.obstacles.forEach((o) => { (byFile[o.file] || (byFile[o.file] = [])).push(o); });

    Object.keys(obstacleTypes).forEach((file) => {
        const list = byFile[file] || [];
        const n = Math.min(list.length, MAX_INSTANCES);
        obstacleTypes[file].meshes.forEach((inst) => {
            for (let i = 0; i < n; i++) {
                _m4.makeTranslation(list[i].x, 0, list[i].z);
                inst.setMatrixAt(i, _m4);
            }
            inst.count = n;
            inst.visible = n > 0;
            inst.instanceMatrix.needsUpdate = true;
        });
    });
}

// A row is only accepted if the plane can still squeeze through somewhere (level mode)
function rowHasGap(xs, fp, minGap) {
    const lo = -(BARRIER_X_LIMIT - 3), hi = BARRIER_X_LIMIT - 3;   // where the plane centre may be
    const blocked = xs.map((x) => {
        const c = x + fp.cx;
        return [c - fp.hx - PLANE_HIT.x, c + fp.hx + PLANE_HIT.x];
    }).sort((a, b) => a[0] - b[0]);

    let cursor = lo;
    for (const [a, b] of blocked) {
        if (a - cursor >= minGap) return true;
        cursor = Math.max(cursor, b);
    }
    return hi - cursor >= minGap;
}

// ---- Endless difficulty ----
function biomeIndexAt(z) { return Math.floor((z + BIOME_LEAD) / ENDLESS_SEGMENT); }
function biomeLevel(idx) { return ENDLESS_ORDER[idx % ENDLESS_ORDER.length]; }
function endlessDifficulty(dist) { return clamp(dist / ENDLESS_RAMP, 0, 1); }
function endlessSpeedFloor(dist) { return lerp(INITIAL_SPEED + 0.05, 1.5, endlessDifficulty(dist)); }

function rowParams(z) {
    if (!field.endless) return { spacing: PILLAR_SPACING, min: 1, max: 3, gap: MIN_FREE_GAP, margin: 0, speedRef: INITIAL_SPEED };
    const d = endlessDifficulty(z);
    return {
        spacing: lerp(50, 38, d),                  // rows get closer
        min: 1 + Math.round(d),                    // and busier
        max: 3 + Math.round(d * 2),
        margin: lerp(4.5, 1.8, d),                 // the safe corridor gets tighter
        speedRef: endlessSpeedFloor(z),
        gap: 0
    };
}

// Endless rows follow a wandering "safe corridor" that the plane can always reach
// in time, so the game can get dense and fast without ever becoming impossible.
function endlessRow(p, fp, rng) {
    const lim = BARRIER_X_LIMIT - 5;
    const reach = 0.165 * p.spacing / p.speedRef;    // 55% of what the plane can cover sideways between rows
    field.path = clamp(field.path + (rng() * 2 - 1) * reach, -lim, lim);

    const clear = fp.hx + PLANE_HIT.x + p.margin;    // half width of the corridor
    const count = p.min + Math.floor(rng() * (p.max - p.min + 1));
    const xs = [];
    for (let i = 0; i < count; i++) {
        const x = (rng() - 0.5) * FIELD_HALF_WIDTH * 2;
        if (Math.abs(x + fp.cx - field.path) >= clear) xs.push(x);   // skip anything that would block the corridor
    }
    if (!xs.length) {
        const side = rng() < 0.5 ? -1 : 1;
        xs.push(field.path - fp.cx + side * (clear + 2 + rng() * 14));
    }
    return xs;
}

function spawnRow() {
    const z = field.nextZ;
    const p = rowParams(z);
    const file = field.endless ? LEVEL_THEMES[biomeLevel(biomeIndexAt(z))].model : field.file;
    const type = obstacleTypes[file];
    const fp = type.footprint;
    const rng = field.rng;
    let xs = null;

    if (field.endless) {
        xs = endlessRow(p, fp, rng);
    } else {
        for (let attempt = 0; attempt < 8 && !xs; attempt++) {
            const count = attempt < 6 ? Math.floor(rng() * 3) + 1 : 1;   // 1-3 per row, fall back to 1
            const candidate = [];
            for (let i = 0; i < count; i++) candidate.push((rng() - 0.5) * FIELD_HALF_WIDTH * 2);
            if (rowHasGap(candidate, fp, p.gap)) xs = candidate;
        }
        if (!xs) xs = [(rng() - 0.5) * FIELD_HALF_WIDTH * 2];
    }

    xs.forEach((x) => {
        field.obstacles.push({
            x, z, file, passed: false, awarded: false, minGap: Infinity,
            minX: x + fp.cx - fp.hx, maxX: x + fp.cx + fp.hx,
            minZ: z + fp.cz - fp.hz, maxZ: z + fp.cz + fp.hz,
            height: type.height
        });
    });
    field.nextZ += p.spacing;
}

function resetField(level) {
    field.endless = mode === 'endless';
    field.file = LEVEL_THEMES[level].model;
    field.obstacles = [];
    field.nextZ = FIRST_ROW_Z;
    field.path = 0;
    field.biome = 0;
    field.rng = mulberry32((Date.now() ^ (level * 7919)) >>> 0);
    field.endZ = field.endless ? Infinity : levelDistance - 100;     // no obstacles right before the ring
    writeInstances();
    updateField(0);
}

function updateField(planeZ) {
    let changed = false;
    const limit = Math.min(planeZ + SPAWN_AHEAD, field.endZ);
    while (field.nextZ < limit) {
        spawnRow();
        changed = true;
    }
    let removed = 0;
    while (removed < field.obstacles.length && field.obstacles[removed].z < planeZ - DESPAWN_BEHIND) removed++;
    if (removed) { field.obstacles.splice(0, removed); changed = true; }
    if (changed) writeInstances();
}

// ---------------------------------------------------------------------
// Ground, sky, ring, theme
// ---------------------------------------------------------------------
function createGroundMesh() {
    const geometry = new THREE.PlaneGeometry(GROUND_SIZE, GROUND_SIZE, 1, 1);
    geometry.rotateX(-Math.PI / 2);
    ground = new THREE.Mesh(geometry, new THREE.MeshStandardMaterial({ color: 0x3a9d23 }));
    ground.receiveShadow = true;
    scene.add(ground);
}

function buildGroundMaterial(level) {
    level = Number(level);
    const theme = LEVEL_THEMES[level];
    const canvas = document.createElement('canvas');
    canvas.width = 512;
    canvas.height = 512;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = theme.groundColor;
    ctx.fillRect(0, 0, 512, 512);
    const v = theme.groundVariation;

    if (level === 1) { // Grass
        for (let i = 0; i < 8000; i++) {
            const shade = Math.random() * 0.3 + 0.7;
            ctx.fillStyle = 'rgb(' + Math.floor(v.r * shade) + ',' + Math.floor(v.g * shade) + ',' + Math.floor(v.b * shade) + ')';
            ctx.fillRect(Math.random() * 512, Math.random() * 512, 2, 2);
        }
        for (let i = 0; i < 50; i++) {
            const x = Math.random() * 512, y = Math.random() * 512, r = Math.random() * 20 + 10;
            const g = ctx.createRadialGradient(x, y, 0, x, y, r);
            g.addColorStop(0, 'rgba(45, 122, 31, 0.3)');
            g.addColorStop(1, 'rgba(45, 122, 31, 0)');
            ctx.fillStyle = g;
            ctx.fillRect(x - r, y - r, r * 2, r * 2);
        }
    } else if (level === 2) { // Ice
        for (let i = 0; i < 100; i++) {
            const x = Math.random() * 512, y = Math.random() * 512;
            const len = Math.random() * 50 + 20, a = Math.random() * Math.PI * 2;
            ctx.strokeStyle = 'rgba(180, 220, 240, 0.5)';
            ctx.lineWidth = 1;
            ctx.beginPath();
            ctx.moveTo(x, y);
            ctx.lineTo(x + Math.cos(a) * len, y + Math.sin(a) * len);
            ctx.stroke();
        }
        ctx.fillStyle = 'rgba(255, 255, 255, 0.3)';
        for (let i = 0; i < 3000; i++) ctx.fillRect(Math.random() * 512, Math.random() * 512, 1, 1);
    } else if (level === 3) { // Desert
        for (let i = 0; i < 10000; i++) {
            const shade = Math.random() * 0.2 + 0.8;
            ctx.fillStyle = 'rgb(' + Math.floor(v.r * shade) + ',' + Math.floor(v.g * shade) + ',' + Math.floor(v.b * shade) + ')';
            ctx.fillRect(Math.random() * 512, Math.random() * 512, 1, 1);
        }
        ctx.strokeStyle = 'rgba(200, 150, 100, 0.2)';
        ctx.lineWidth = 3;
        for (let i = 0; i < 30; i++) {
            const y = Math.random() * 512;
            ctx.beginPath();
            ctx.moveTo(0, y);
            for (let x = 0; x < 512; x += 10) ctx.lineTo(x, y + Math.sin(x * 0.1) * 5);
            ctx.stroke();
        }
    } else if (level === 4) { // Halloween
        for (let i = 0; i < 5000; i++) {
            const shade = Math.random() * 0.3 + 0.7;
            ctx.fillStyle = 'rgb(' + Math.floor(v.r * shade) + ',' + Math.floor(v.g * shade) + ',' + Math.floor(v.b * shade) + ')';
            ctx.fillRect(Math.random() * 512, Math.random() * 512, 2, 2);
        }
        for (let i = 0; i < 50; i++) {
            const x = Math.random() * 512, y = Math.random() * 512, r = Math.random() * 15 + 5;
            const g = ctx.createRadialGradient(x, y, 0, x, y, r);
            g.addColorStop(0, 'rgba(255, 136, 0, 0.4)');
            g.addColorStop(1, 'rgba(255, 136, 0, 0)');
            ctx.fillStyle = g;
            ctx.fillRect(x - r, y - r, r * 2, r * 2);
        }
    } else if (level === 5) { // Above clouds
        for (let i = 0; i < 100; i++) {
            const x = Math.random() * 512, y = Math.random() * 512, r = Math.random() * 40 + 20;
            const g = ctx.createRadialGradient(x, y, 0, x, y, r);
            g.addColorStop(0, 'rgba(255, 255, 255, 1)');
            g.addColorStop(0.5, 'rgba(240, 240, 255, 0.8)');
            g.addColorStop(1, 'rgba(220, 220, 240, 0)');
            ctx.fillStyle = g;
            ctx.beginPath();
            ctx.arc(x, y, r, 0, Math.PI * 2);
            ctx.fill();
        }
        ctx.fillStyle = 'rgba(200, 200, 220, 0.2)';
        for (let i = 0; i < 50; i++) {
            ctx.beginPath();
            ctx.arc(Math.random() * 512, Math.random() * 512, Math.random() * 30 + 10, 0, Math.PI * 2);
            ctx.fill();
        }
    }

    const texture = new THREE.CanvasTexture(canvas);
    texture.wrapS = THREE.RepeatWrapping;
    texture.wrapT = THREE.RepeatWrapping;
    texture.repeat.set(GROUND_SIZE / GROUND_TILE, GROUND_SIZE / GROUND_TILE);
    texture.anisotropy = Math.min(8, renderer.capabilities.getMaxAnisotropy());

    return new THREE.MeshStandardMaterial({
        map: texture,
        roughness: level === 2 ? 0.2 : 0.8,   // ice is smoother
        metalness: level === 2 ? 0.3 : 0.1
    });
}

function createSkyDome() {
    // Hemisphere (a little past the horizon). UVs are rewritten per level through the texture transform.
    const geometry = new THREE.SphereGeometry(SKY_RADIUS, 64, 24, 0, Math.PI * 2, 0, Math.PI / 2 + 0.06);
    const pos = geometry.attributes.position;
    const uv = geometry.attributes.uv;
    for (let i = 0; i < pos.count; i++) {
        const theta = Math.acos(clamp(pos.getY(i) / SKY_RADIUS, -1, 1));   // 0 at the top, PI/2 at the horizon
        uv.setY(i, theta / (Math.PI / 2));                                  // 0..1 down to the horizon
    }
    const material = new THREE.MeshBasicMaterial({ side: THREE.BackSide, depthWrite: false, fog: false });
    skyDome = new THREE.Mesh(geometry, material);
    skyDome.renderOrder = -1;
    skyDome.frustumCulled = false;
    scene.add(skyDome);
}

function applyTheme(level) {
    const theme = LEVEL_THEMES[level];

    scene.background.set(theme.haze);
    scene.fog.color.set(theme.haze);
    ambientLight.color.set(theme.ambientLight);

    if (!groundMaterials[level]) groundMaterials[level] = buildGroundMaterial(level);
    ground.material = groundMaterials[level];

    const sky = assets.skies[level];
    sky.wrapS = THREE.MirroredRepeatWrapping;        // mirrored so the dome has no visible seam
    sky.wrapT = THREE.ClampToEdgeWrapping;
    sky.repeat.set(theme.repeat, -theme.horizon);    // v: 1 - horizon * (0..1)
    sky.offset.set(0, 1);
    skyDome.material.map = sky;
    skyDome.material.needsUpdate = true;
}

function createGoldenRing() {
    if (goldenRing) {
        goldenRing.traverse((c) => { if (c.geometry) c.geometry.dispose(); if (c.material) c.material.dispose(); });
        scene.remove(goldenRing);
        goldenRing = null;
    }
    if (mode === 'endless') return;            // endless has no finish line

    const group = new THREE.Group();

    const outer = new THREE.Mesh(
        new THREE.TorusGeometry(RING_OUTER_RADIUS, 0.5, 16, 32),
        new THREE.MeshStandardMaterial({
            color: 0xFFD700, emissive: 0xFFD700, emissiveIntensity: 0.5,
            roughness: 0.2, metalness: 0.9, fog: false,     // stays visible from far away
            transparent: true, opacity: 1                    // so it can fade out after the pass effect
        })
    );
    outer.castShadow = true;
    group.add(outer);

    const inner = new THREE.Mesh(
        new THREE.TorusGeometry(RING_INNER_RADIUS, 0.3, 16, 32),
        new THREE.MeshStandardMaterial({
            color: 0x00ff00, emissive: 0x00ff00, emissiveIntensity: 0.3,
            transparent: true, opacity: 0.6, roughness: 0.4, metalness: 0.6, fog: false
        })
    );
    group.add(inner);

    group.position.set(0, RING_HEIGHT, levelDistance - RING_OFFSET_FROM_END);
    group.userData = { zPosition: levelDistance - RING_OFFSET_FROM_END };
    scene.add(group);
    goldenRing = group;
}

// ---------------------------------------------------------------------
// Input
// ---------------------------------------------------------------------
function onKeyDown(event) {
    const key = event.key.toLowerCase();
    if (event.target && event.target.tagName === 'INPUT' && event.target.type === 'text') return;   // typing a name
    keys[key] = true;

    if (key === 'm') toggleMute();

    if (key === 'escape' || key === 'p') {
        if (state === 'playing') pauseGame();
        else if (state === 'paused') resumeGame();
        else if (key === 'escape' && !dom.scoreboard.classList.contains('hidden')) hideScoreboard();
    }
    if (state === 'playing') {
        if (key === 'c' && plane) {
            firstPersonView = !firstPersonView;
            plane.visible = !firstPersonView;
        }
        if (key === 'h') toggleHint();
        if (key.indexOf('arrow') === 0) event.preventDefault();
    }
}

function onKeyUp(event) {
    keys[event.key.toLowerCase()] = false;
}

function onWindowBlur() {
    for (const k in keys) keys[k] = false;
    if (state === 'playing') pauseGame();
}

function onWindowResize() {
    camera.aspect = window.innerWidth / window.innerHeight;
    camera.updateProjectionMatrix();
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.setSize(window.innerWidth, window.innerHeight);
    resizeSpeedLines();
}

// ---------------------------------------------------------------------
// UI
// ---------------------------------------------------------------------
function cacheDom() {
    ['loading', 'loading-bar', 'loading-text', 'menu', 'hud', 'hint', 'result', 'result-title', 'result-reason', 'result-note',
     'final-score', 'final-distance', 'next-btn', 'retry-btn', 'menu-btn', 'speed-display', 'score-display', 'best-display',
     'level-name', 'remaining-display', 'remaining-label', 'track-fill', 'track-plane',
     'flash', 'popups', 'corner', 'pause-btn', 'mute-btn', 'pause', 'resume-btn', 'restart-btn', 'quit-btn', 'volume',
     'endless-btn', 'scores-btn', 'scoreboard', 'score-list', 'name-input', 'scores-back'
    ].forEach((id) => {
        dom[id.replace(/-([a-z])/g, (m, c) => c.toUpperCase())] = $(id);
    });
}

function bindUI() {
    const click = (el, fn) => el.addEventListener('click', () => { AeroAudio.sfx('click'); el.blur(); fn(); });

    document.querySelectorAll('.level-btn[data-level]').forEach((btn) => {
        click(btn, () => selectLevel(parseInt(btn.dataset.level, 10)));
    });
    click(dom.endlessBtn, () => startRun('endless', 1));
    click(dom.scoresBtn, showScoreboard);
    click(dom.scoresBack, hideScoreboard);

    click(dom.nextBtn, continueGame);
    click(dom.retryBtn, () => startRun(mode, currentLevel));
    click(dom.menuBtn, returnToMainMenu);

    click(dom.pauseBtn, pauseGame);
    click(dom.resumeBtn, resumeGame);
    click(dom.restartBtn, () => startRun(mode, currentLevel));
    click(dom.quitBtn, returnToMainMenu);
    click(dom.muteBtn, toggleMute);

    dom.volume.addEventListener('input', () => {
        const v = parseInt(dom.volume.value, 10) / 100;
        AeroAudio.setVolume(v);
        Save.setSetting('volume', v);
    });
    dom.volume.addEventListener('change', () => dom.volume.blur());
    dom.nameInput.addEventListener('input', () => Save.setName(dom.nameInput.value));
    dom.nameInput.addEventListener('keydown', (e) => { if (e.key === 'Enter') dom.nameInput.blur(); });
}

function toggleMute() {
    const m = AeroAudio.toggleMuted();
    Save.setSetting('muted', m);
    refreshMuteUI();
}

function refreshMuteUI() {
    const m = AeroAudio.isMuted();
    dom.muteBtn.classList.toggle('muted', m);
    dom.muteBtn.setAttribute('aria-label', m ? 'Unmute' : 'Mute');
}

let hintTimer = 0;
function showHint() {
    dom.hint.classList.remove('faded');
    clearTimeout(hintTimer);
    hintTimer = setTimeout(() => dom.hint.classList.add('faded'), 9000);
}
function toggleHint() {
    if (dom.hint.classList.contains('faded')) showHint();
    else { clearTimeout(hintTimer); dom.hint.classList.add('faded'); }
}

function setLevelName() {
    if (mode === 'endless') {
        const lvl = biomeLevel(field.biome);
        dom.levelName.textContent = 'Endless \u00b7 ' + LEVEL_THEMES[lvl].name;
    } else {
        dom.levelName.textContent = 'Level ' + currentLevel + ' \u00b7 ' + LEVEL_THEMES[currentLevel].name;
    }
}

function bestForCurrent() {
    return mode === 'endless' ? Save.endlessBest() : Save.bestScore(currentLevel);
}

const lastHud = { speed: '', score: '', remaining: '', progress: -1 };
function updateUI(force) {
    const s = String(Math.floor(speed * 100));
    const sc = String(Math.floor(score));
    const endless = mode === 'endless';
    const rem = String(endless ? Math.floor(distance) : Math.max(0, levelDistance - Math.floor(distance)));
    const progress = endless ? 0 : clamp(distance / (levelDistance - RING_OFFSET_FROM_END), 0, 1);

    if (force || s !== lastHud.speed) { dom.speedDisplay.textContent = s; lastHud.speed = s; }
    if (force || sc !== lastHud.score) { dom.scoreDisplay.textContent = sc; lastHud.score = sc; }
    if (force || rem !== lastHud.remaining) { dom.remainingDisplay.textContent = rem; lastHud.remaining = rem; }
    if (force || Math.abs(progress - lastHud.progress) > 0.001) {
        dom.trackFill.style.transform = 'scaleX(' + progress + ')';
        dom.trackPlane.style.left = (progress * 100) + '%';
        lastHud.progress = progress;
    }
    if (force) {
        dom.remainingLabel.textContent = endless ? 'm flown' : 'm to go';
        dom.bestDisplay.textContent = String(bestForCurrent());
    }
}

function updateLevelButtons() {
    document.querySelectorAll('.level-btn[data-level]').forEach((btn, index) => {
        const open = !LOCK_LEVEL || LEVELS[index].unlocked;
        btn.classList.toggle('locked', !open);
        btn.disabled = !open;
        const best = Save.bestScore(index + 1);
        const el = btn.querySelector('.lv-best');
        if (el) el.textContent = best > 0 ? 'Best ' + best : '';
    });
    const eb = dom.endlessBtn.querySelector('.lv-best');
    const top = Save.endlessBest();
    eb.textContent = top > 0 ? 'Best ' + top : '';
}

function renderScoreboard() {
    const list = dom.scoreList;
    list.textContent = '';
    const top = Save.endlessTop();
    if (!top.length) {
        const li = document.createElement('li');
        li.className = 'empty';
        li.textContent = 'No runs yet. Try Endless mode.';
        list.appendChild(li);
        return;
    }
    top.forEach((e, i) => {
        const li = document.createElement('li');
        const mk = (cls, text) => { const s = document.createElement('span'); s.className = cls; s.textContent = text; li.appendChild(s); };
        mk('rank', String(i + 1));
        mk('who', e.name);
        mk('pts', String(e.score));
        mk('dst', e.distance + ' m');
        list.appendChild(li);
    });
}

function showScoreboard() {
    dom.nameInput.value = Save.getName();
    renderScoreboard();
    dom.menu.classList.add('hidden');
    dom.scoreboard.classList.remove('hidden');
}

function hideScoreboard() {
    dom.scoreboard.classList.add('hidden');
    dom.menu.classList.remove('hidden');
}

// ---------------------------------------------------------------------
// Game flow
// ---------------------------------------------------------------------
function selectLevel(levelNum) {
    const level = LEVELS[levelNum - 1];
    if (!level || (LOCK_LEVEL && !level.unlocked)) return;
    startRun('level', levelNum);
}

function startRun(newMode, levelNum) {
    mode = newMode;
    currentLevel = levelNum;
    field.biome = 0;
    applyTheme(mode === 'endless' ? ENDLESS_ORDER[0] : currentLevel);
    resetRun();

    dom.menu.classList.add('hidden');
    dom.result.classList.add('hidden');
    dom.pause.classList.add('hidden');
    dom.scoreboard.classList.add('hidden');
    dom.hud.classList.remove('hidden');
    dom.hud.classList.toggle('endless', mode === 'endless');
    dom.pauseBtn.classList.remove('hidden');
    showHint();

    timeScale = 1;
    state = 'playing';
    gameOver = false;
    AeroAudio.duck(1);
    AeroAudio.music(mode === 'endless' ? 'endless' : currentLevel);
}

function continueGame() {
    if (dom.nextBtn.dataset.mode === 'next' && currentLevel < LEVELS.length) startRun('level', currentLevel + 1);
    else startRun(mode, currentLevel);
}

// Puts everything back to the start of the current level / endless run
function resetRun() {
    speed = mode === 'endless' ? endlessSpeedFloor(0) : INITIAL_SPEED;
    score = 0;
    distance = 0;
    runTime = 0;
    planePosition = { x: 0, y: 5, z: 0 };
    prevPlane = { x: 0, y: 5, z: 0 };
    vel.x = 0; vel.y = 0;
    ['bank', 'pitch', 'yaw'].forEach((k) => { ang[k].p = 0; ang[k].v = 0; });
    cameraAngle = 0;
    firstPersonView = false;
    menuTime = 0;
    trauma = 0;
    fovBoost = 0;
    fovKick = 0;
    crash = null;
    finishT = 0;
    nearStreak = 0;
    lastNearTime = -99;
    nearMissCount = 0;
    crashLightI = 0;
    crashLight.intensity = 0;
    pendingResult = null;
    levelDistance = mode === 'endless' ? Infinity : LEVELS[currentLevel - 1].distance;

    if (plane) {
        plane.position.set(0, 5, 0);
        plane.rotation.set(PLANE_PERMANENT_ROTATION.x, PLANE_PERMANENT_ROTATION.y, PLANE_PERMANENT_ROTATION.z);
        plane.visible = true;
    }

    smokePool.clear();
    glowPool.clear();
    resetTrails();
    dom.popups.textContent = '';
    dom.flash.className = '';

    resetField(mode === 'endless' ? ENDLESS_ORDER[0] : currentLevel);
    createGoldenRing();
    setLevelName();
    updateUI(true);
    camera.fov = BASE_FOV;
    camera.updateProjectionMatrix();
    updateCamera();
    updateLight();
}

function returnToMainMenu() {
    mode = 'level';
    state = 'menu';
    gameOver = false;
    timeScale = 1;
    AeroAudio.engineOff();
    AeroAudio.duck(1);
    AeroAudio.music('menu');
    applyTheme(currentLevel);
    resetRun();
    dom.result.classList.add('hidden');
    dom.pause.classList.add('hidden');
    dom.hud.classList.add('hidden');
    dom.pauseBtn.classList.add('hidden');
    dom.scoreboard.classList.add('hidden');
    dom.menu.classList.remove('hidden');
    updateLevelButtons();
}

function pauseGame() {
    if (state !== 'playing') return;
    state = 'paused';
    AeroAudio.engineOff();
    AeroAudio.duck(0.35);
    dom.pause.classList.remove('hidden');
}

function resumeGame() {
    if (state !== 'paused') return;
    state = 'playing';
    dom.pause.classList.add('hidden');
    AeroAudio.duck(1);
    if (document.activeElement && document.activeElement.blur) document.activeElement.blur();
}

// Called once when the outcome of a run is known: records scores, unlocks, submits
function finishRun(ok) {
    const sc = Math.floor(score), dist = Math.floor(distance);
    const res = { score: sc, distance: dist, newBest: false, rank: 0 };

    if (mode === 'endless') {
        const name = Save.getName();
        res.rank = Save.addEndless({ name, score: sc, distance: dist, date: Date.now() });
        res.newBest = res.rank === 1;
        Leaderboard.submit({ name, score: sc, distance: dist, nearMisses: nearMissCount, seconds: Math.round(runTime) });
    } else {
        res.newBest = Save.setBest(currentLevel, sc);
        if (ok && currentLevel < LEVELS.length) {
            LEVELS[currentLevel].unlocked = true;
            Save.unlock(currentLevel + 1);
        }
    }
    pendingResult = res;
    resultOk = ok;
    updateLevelButtons();
    return res;
}

function beginCrash(reason) {
    if (state !== 'playing') return;
    state = 'crashing';
    gameOver = true;
    crash = { type: reason === 'ring' ? 'miss' : 'explode', reason, t: 0 };
    finishRun(false);

    AeroAudio.engineOff();
    if (crash.type === 'explode') {
        plane.visible = false;
        explode(plane.position);
        addTrauma(1);
        triggerFlash('red');
        AeroAudio.sfx('crash');
    } else {
        addTrauma(0.3);
        AeroAudio.sfx('miss');
    }
    timeScale = SLOWMO_SCALE;
    AeroAudio.duck(0.4);

    const reasons = {
        obstacle: 'You hit an obstacle.',
        ground: 'You hit the ground.',
        ring: 'You missed the golden ring.'
    };
    dom.result.classList.remove('success');
    dom.resultTitle.textContent = 'Crashed';
    dom.resultReason.textContent = reasons[reason] || reasons.obstacle;
    dom.nextBtn.textContent = 'Try again';
    dom.nextBtn.dataset.mode = 'retry';
    dom.retryBtn.classList.add('hidden');
}

function passRing() {
    if (state !== 'playing') return;
    state = 'finishing';
    gameOver = true;
    finishT = 0;
    score += RING_BONUS;
    finishRun(true);

    ringBurst(goldenRing.position);
    triggerFlash('gold');
    fovKick = 14;
    addTrauma(0.25);
    AeroAudio.sfx('ring');
    popup('Ring cleared +' + RING_BONUS, 'gold');

    const last = currentLevel === LEVELS.length;
    dom.result.classList.add('success');
    dom.resultTitle.textContent = last ? 'All levels complete' : 'Ring cleared';
    dom.resultReason.textContent = last ? 'You flew through every ring.' : 'Nice flying.';
    dom.nextBtn.textContent = last ? 'Play again' : 'Next level';
    dom.nextBtn.dataset.mode = last ? 'retry' : 'next';
    dom.retryBtn.classList.remove('hidden');
}

function presentResult() {
    const res = pendingResult || { score: Math.floor(score), distance: Math.floor(distance), newBest: false, rank: 0 };
    dom.finalScore.textContent = res.score;
    dom.finalDistance.textContent = res.distance;

    let note = '';
    if (mode === 'endless') {
        if (res.rank === 1) note = 'New top score';
        else if (res.rank > 1) note = 'Scoreboard rank #' + res.rank;
        else note = 'Best ' + Save.endlessBest();
    } else {
        note = res.newBest ? 'New best' : 'Best ' + Save.bestScore(currentLevel);
    }
    dom.resultNote.textContent = note;
    dom.resultNote.classList.toggle('highlight', !!res.newBest || res.rank === 1);

    dom.hud.classList.add('hidden');
    dom.pauseBtn.classList.add('hidden');
    dom.result.classList.remove('hidden');
    AeroAudio.duck(0.5);
}

// ---------------------------------------------------------------------
// Update loop (delta time: k = 1 means "one frame at 60fps")
// ---------------------------------------------------------------------
function springStep(s, target, k, stiffness, damping) {
    s.v += (target - s.p) * stiffness * k;
    s.v *= Math.pow(damping, k);
    s.p += s.v * k;
}

function applyPlaneTransform() {
    plane.position.set(planePosition.x, planePosition.y, planePosition.z);
    plane.rotation.x = PLANE_PERMANENT_ROTATION.x + ang.pitch.p;
    plane.rotation.y = PLANE_PERMANENT_ROTATION.y + ang.yaw.p;
    plane.rotation.z = PLANE_PERMANENT_ROTATION.z + ang.bank.p;
}

function stepPlay(dt, k) {
    runTime += dt;

    // Speed
    if (keys['w']) speed = Math.min(speed + 0.01 * k, MAX_SPEED);
    if (keys['s']) speed = Math.max(speed - 0.01 * k, MIN_SPEED);
    if (mode === 'endless') {
        const floor = endlessSpeedFloor(distance);       // endless keeps getting faster
        if (speed < floor) speed = Math.min(floor, speed + 0.004 * k);
    }

    prevPlane.x = planePosition.x;
    prevPlane.y = planePosition.y;
    prevPlane.z = planePosition.z;

    // Steering with inertia: velocity eases towards the input (D = right, A = left; the camera
    // looks down +z so x is mirrored)
    const steerDir = (keys['a'] ? 1 : 0) - (keys['d'] ? 1 : 0);
    const easing = 1 - Math.pow(STEER_RESPONSE, k);
    vel.x += (steerDir * LATERAL_SPEED - vel.x) * easing;
    planePosition.x += vel.x * k;

    const climbDir = (keys['arrowdown'] ? 1 : 0) - (keys['arrowup'] ? 1 : 0);
    vel.y += (climbDir * VERTICAL_SPEED - vel.y) * easing;
    planePosition.y += vel.y * k;

    // Side walls and ceiling / floor of the flight envelope
    const limit = BARRIER_X_LIMIT - 3;
    if (planePosition.x <= -limit || planePosition.x >= limit) { planePosition.x = clamp(planePosition.x, -limit, limit); vel.x = 0; }
    if (planePosition.y <= PLANE_MIN_Y || planePosition.y >= PLANE_MAX_Y) { planePosition.y = clamp(planePosition.y, PLANE_MIN_Y, PLANE_MAX_Y); vel.y = 0; }

    // Banking, pitch and yaw follow the motion through springs (a little overshoot = weight)
    springStep(ang.bank, -vel.x / LATERAL_SPEED * BANK_ANGLE, k, 0.06, 0.82);
    springStep(ang.pitch, -vel.y / VERTICAL_SPEED * PITCH_ANGLE, k, 0.06, 0.82);
    springStep(ang.yaw, vel.x / LATERAL_SPEED * YAW_ANGLE, k, 0.05, 0.8);

    // Camera orbit
    if (keys['arrowright']) cameraAngle += 0.02 * k;
    else if (keys['arrowleft']) cameraAngle -= 0.02 * k;

    // Move forward
    const step = speed * k;
    planePosition.z += step;
    distance += step;
    if (mode === 'endless') score += step * 0.1;      // 1 point per 10 m

    applyPlaneTransform();
    emitTrail(dt);
    AeroAudio.setEngine(clamp((speed - MIN_SPEED) / (MAX_SPEED - MIN_SPEED), 0, 1));

    // Endless: change biome as the plane crosses into the next segment
    if (mode === 'endless') {
        const bi = biomeIndexAt(planePosition.z);
        if (bi !== field.biome) changeBiome(bi);
    }

    // Stream obstacles in and out, score the passed ones, track near misses
    updateField(planePosition.z);
    processObstacles();

    const hit = checkCollisions();
    if (hit) { beginCrash(hit); return; }
    checkRing();
}

function changeBiome(idx) {
    field.biome = idx;
    const lvl = biomeLevel(idx);
    applyTheme(lvl);
    setLevelName();
    triggerFlash('white');
    AeroAudio.sfx('whoosh');
    popup(LEVEL_THEMES[lvl].name, 'biome');
}

// Passing score + near-miss detection. The closest distance between the plane box and an
// obstacle is tracked while their z ranges overlap; once the plane is clear, a small
// enough gap pays out a bonus.
function processObstacles() {
    const px = planePosition.x, py = planePosition.y, pz = planePosition.z;
    const x0 = px - PLANE_HIT.x, x1 = px + PLANE_HIT.x, y0 = py - PLANE_HIT.y;
    const z0 = prevPlane.z - PLANE_HIT.z, z1 = pz + PLANE_HIT.z;

    const obstacles = field.obstacles;
    for (let i = 0; i < obstacles.length; i++) {
        const o = obstacles[i];
        if (!o.passed && o.z < pz) { o.passed = true; score += 10; }

        if (o.maxZ >= z0 && o.minZ <= z1) {
            const gx = Math.max(0, o.minX - x1, x0 - o.maxX);
            const gy = Math.max(0, y0 - o.height);
            const gap = Math.hypot(gx, gy);
            if (gap < o.minGap) o.minGap = gap;
        } else if (!o.awarded && o.minGap !== Infinity && o.maxZ < z0) {
            o.awarded = true;
            if (o.minGap > 0 && o.minGap < NEAR_MISS_DIST) nearMiss(o.minGap);
        }
    }
}

function nearMiss(gap) {
    if (runTime - lastNearTime > NEAR_MISS_STREAK_TIME) nearStreak = 0;
    nearStreak++;
    lastNearTime = runTime;
    nearMissCount++;

    const mult = Math.min(nearStreak, NEAR_MISS_MAX_MULT);
    const bonus = (gap < 1.2 ? 100 : 50) * mult;
    score += bonus;

    popup((gap < 1.2 ? 'Razor close' : 'Near miss') + (mult > 1 ? ' x' + mult : '') + '  +' + bonus, 'near');
    AeroAudio.sfx('near');
    addTrauma(0.1);
    fovKick = Math.max(fovKick, 4);
}

// Swept box test: the plane box is stretched over everything it travelled through this frame,
// so even at top speed it can't jump over an obstacle. Returns the reason or null.
function checkCollisions() {
    if (godMode) return null;

    const x0 = planePosition.x - PLANE_HIT.x, x1 = planePosition.x + PLANE_HIT.x;
    const y0 = planePosition.y - PLANE_HIT.y, y1 = planePosition.y + PLANE_HIT.y;
    const z0 = prevPlane.z - PLANE_HIT.z, z1 = planePosition.z + PLANE_HIT.z;

    const obstacles = field.obstacles;
    for (let i = 0; i < obstacles.length; i++) {
        const o = obstacles[i];
        if (o.maxZ < z0 || o.minZ > z1) continue;
        if (o.maxX < x0 || o.minX > x1) continue;
        if (y1 < 0 || y0 > o.height) continue;
        return 'obstacle';
    }

    if (planePosition.y < 0.5) return 'ground';
    return null;
}

function checkRing() {
    if (!goldenRing) return;
    const ringZ = goldenRing.userData.zPosition;
    if (prevPlane.z < ringZ && planePosition.z >= ringZ) {
        // Where was the plane when it crossed the ring's plane?
        const t = (ringZ - prevPlane.z) / Math.max(1e-6, planePosition.z - prevPlane.z);
        const cx = prevPlane.x + (planePosition.x - prevPlane.x) * t;
        const cy = prevPlane.y + (planePosition.y - prevPlane.y) * t;
        const d = Math.hypot(cx - goldenRing.position.x, cy - goldenRing.position.y);
        if (d <= RING_INNER_RADIUS) passRing();
        else beginCrash('ring');
    }
}

// After a ring pass (and after missing the ring) the plane keeps gliding forward, losing speed
function glide(dt, k) {
    speed += (GLIDE_SPEED - speed) * (1 - Math.pow(0.97, k));
    vel.x *= Math.pow(0.94, k);
    vel.y *= Math.pow(0.94, k);
    planePosition.x = clamp(planePosition.x + vel.x * k, -(BARRIER_X_LIMIT - 3), BARRIER_X_LIMIT - 3);
    planePosition.y = clamp(planePosition.y + vel.y * k, PLANE_MIN_Y, PLANE_MAX_Y);
    springStep(ang.bank, 0, k, 0.06, 0.82);
    springStep(ang.pitch, 0, k, 0.06, 0.82);
    springStep(ang.yaw, 0, k, 0.05, 0.8);
    const step = speed * k;
    planePosition.z += step;
    distance += step;
    applyPlaneTransform();
    updateField(planePosition.z);
    emitTrail(dt);
    AeroAudio.setEngine(clamp((speed - MIN_SPEED) / (MAX_SPEED - MIN_SPEED), 0, 1));
}

function stepFinish(dt) {
    finishT += dt;
    glide(dt, dt * 60);

    // The ring swells and fades out after the pass
    if (goldenRing) {
        const u = clamp(finishT / 0.7, 0, 1);
        goldenRing.scale.setScalar(1 + 0.9 * (1 - Math.pow(1 - u, 3)));
        const fade = 1 - clamp((finishT - 0.25) / 0.9, 0, 1);
        goldenRing.children[0].material.opacity = fade;
        goldenRing.children[1].material.opacity = 0.6 * fade;
    }
    if (finishT >= FINISH_TIME) {
        state = 'over';
        AeroAudio.engineOff();
        presentResult();
    }
}

function stepCrash(dt) {
    crash.t += dt;
    const u = clamp((crash.t - 0.8) / 0.6, 0, 1);
    timeScale = lerp(SLOWMO_SCALE, 1, smooth(u));
    if (crash.type === 'miss') glide(dt * timeScale, dt * timeScale * 60);

    if (crash.t >= CRASH_TIME) {
        timeScale = 1;
        state = 'over';
        presentResult();
    }
}

function updateCamera() {
    if (!plane) return;
    const st = speedT();
    if (firstPersonView) {
        camera.position.set(plane.position.x, plane.position.y, plane.position.z + 3);
        camera.lookAt(plane.position.x, plane.position.y, plane.position.z + 100);
        camera.rotateZ(-ang.bank.p * 0.5);
    } else {
        const dist = 12 + st * 3, height = 3;
        camera.position.set(
            plane.position.x + Math.sin(cameraAngle) * dist,
            plane.position.y + height,
            plane.position.z - Math.cos(cameraAngle) * dist
        );
        camera.lookAt(plane.position.x, plane.position.y, plane.position.z);
        camera.rotateZ(-ang.bank.p * 0.3 * Math.cos(cameraAngle));   // the horizon leans with the plane
    }

    if (trauma > 0.002) {                                            // screen shake
        const s = trauma * trauma;
        camera.position.x += (Math.random() - 0.5) * 2 * 1.1 * s;
        camera.position.y += (Math.random() - 0.5) * 2 * 1.1 * s;
        camera.position.z += (Math.random() - 0.5) * 2 * 0.6 * s;
        camera.rotateZ((Math.random() - 0.5) * 0.06 * s);
    }
}

function updateLight() {
    if (!plane) return;
    directionalLight.position.set(plane.position.x + 50, 100, plane.position.z + 50);
    directionalLight.target.position.set(plane.position.x, 0, plane.position.z);
    directionalLight.target.updateMatrixWorld();
}

function updateEffects(fdt, k) {
    smokePool.update(fdt);
    glowPool.update(fdt);

    trauma = Math.max(0, trauma - 1.5 * fdt);
    fovKick *= Math.pow(0.9, k);
    if (crashLightI > 0.01) {
        crashLightI *= Math.exp(-3.2 * fdt);
        crashLight.intensity = crashLightI;
    } else if (crashLight.intensity !== 0) {
        crashLight.intensity = 0;
    }

    // FOV widens with speed
    const flying = state === 'playing' || state === 'finishing' || (state === 'crashing' && crash && crash.type === 'miss');
    const target = flying ? Math.pow(speedT(), 0.85) * MAX_FOV_BOOST : 0;
    fovBoost += (target - fovBoost) * (1 - Math.pow(0.92, k));
    const fov = BASE_FOV + fovBoost + fovKick;
    if (Math.abs(fov - camera.fov) > 0.01) {
        camera.fov = fov;
        camera.updateProjectionMatrix();
    }
    const pxScale = renderer.domElement.height / (2 * Math.tan(THREE.MathUtils.degToRad(camera.fov) / 2));
    smokePool.setScale(pxScale);
    glowPool.setScale(pxScale);
}

function update(dt) {
    if (state === 'paused') return;               // everything freezes, the frame is just re-rendered

    const k = dt * 60;
    const fdt = state === 'crashing' ? dt * timeScale : dt;
    const fk = fdt * 60;

    if (state === 'playing') {
        stepPlay(dt, k);
    } else if (state === 'finishing') {
        stepFinish(dt);
    } else if (state === 'crashing') {
        stepCrash(dt);
    } else if (state === 'over' && plane) {
        cameraAngle += 0.003 * k;                 // slow orbit around the wreck / the finish
    } else if (state === 'menu' && plane) {
        // Calm idle on the title screen: the plane floats, the camera drifts around it
        menuTime += dt;
        cameraAngle += 0.004 * k;
        plane.position.y = 5 + Math.sin(menuTime * 1.2) * 0.25;
        plane.rotation.z = Math.sin(menuTime * 0.8) * 0.06;
    }

    if (camera && smokePool) updateEffects(fdt, fk);
    if (state !== 'loading') {
        updateCamera();
        updateLight();
        if (state === 'playing') updateUI(false);
    }

    // Sky follows the camera, ground follows the plane (snapped so the texture never slides)
    skyDome.position.copy(camera.position);
    if (plane) {
        ground.position.set(0, 0, Math.floor(plane.position.z / GROUND_TILE) * GROUND_TILE);
    }

    drawSpeedLines(dt, clamp((fovBoost / MAX_FOV_BOOST - 0.15) / 0.85, 0, 1));
}

function animate() {
    requestAnimationFrame(animate);
    const dt = Math.min(clock.getDelta(), 0.05);   // clamp: a lag spike or a hidden tab must not teleport the plane
    update(dt);
    renderer.render(scene, camera);
}

// ---------------------------------------------------------------------
// Debug hooks (only with ?debug in the URL)
// ---------------------------------------------------------------------
if (/[?&]debug/.test(location.search)) {
    window.__aero = {
        get state() { return state; },
        get mode() { return mode; },
        get obstacles() { return field.obstacles; },
        get plane() { return planePosition; },
        get score() { return score; },
        get distance() { return distance; },
        get info() { return { footprints: Object.fromEntries(Object.entries(obstacleTypes).map(([k, v]) => [k, v.footprint])), calls: renderer.info.render.calls, tris: renderer.info.render.triangles, geometries: renderer.info.memory.geometries, textures: renderer.info.memory.textures }; },
        setGod(v) { godMode = v; },
        setSpeed(v) { speed = v; },
        setPlane(x, y, z) { planePosition.x = x; planePosition.y = y; if (z !== undefined) { planePosition.z = z; prevPlane.z = z; distance = z; } },
        start: (n) => startRun('level', n),
        startEndless: () => startRun('endless', 1),
        unlockAll() { LEVELS.forEach((l) => { l.unlocked = true; }); updateLevelButtons(); }
    };
}

window.addEventListener('load', init);
