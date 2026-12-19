'use strict';
/* =====================================================================
   AeroGame - Phase 1 (foundation)
   - delta-time movement (same speed on any monitor refresh rate)
   - instanced obstacles, spawned in chunks ahead of the plane
   - small ground that follows the player, sky dome that follows the camera
   - swept collisions with hitboxes measured from the real models
   - everything is preloaded behind a loading screen, nothing is leaked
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
const MAX_INSTANCES = 96;        // per obstacle type (about 20 rows * 3 + slack)

// Ring
const RING_INNER_RADIUS = 6;
const RING_OUTER_RADIUS = 8;
const RING_HEIGHT = 8;
const RING_OFFSET_FROM_END = 50;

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
let ambientLight, directionalLight;
let goldenRing = null;

const keys = {};
let state = 'loading';           // loading | menu | playing | over
let gameOver = false;            // kept for readability of the old logic

let currentLevel = 1;
let levelDistance = LEVELS[0].distance;
let speed = INITIAL_SPEED;
let score = 0;
let distance = 0;
let planeRotation = { x: 0, y: 0, z: 0 };
let planePosition = { x: 0, y: 5, z: 0 };
let prevPlane = { x: 0, y: 5, z: 0 };
let cameraAngle = 0;
let firstPersonView = false;
let menuTime = 0;
let godMode = false;             // only reachable through ?debug

const assets = { models: {}, skies: {} };
const obstacleTypes = {};        // modelFile -> { meshes:[InstancedMesh], footprint, height }
const groundMaterials = {};      // level -> material (built once)
const dom = {};

const field = { type: null, obstacles: [], nextRow: 0, rng: null, endZ: 0 };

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
const $ = (id) => document.getElementById(id);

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

    scene = new THREE.Scene();
    scene.fog = new THREE.Fog(0x87CEEB, FOG_NEAR, FOG_FAR);
    scene.background = new THREE.Color(0x87CEEB);

    camera = new THREE.PerspectiveCamera(75, window.innerWidth / window.innerHeight, 0.1, CAMERA_FAR);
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

    createSkyDome();
    createGroundMesh();

    clock = new THREE.Clock();

    window.addEventListener('resize', onWindowResize);
    window.addEventListener('blur', () => { for (const k in keys) keys[k] = false; });
    document.addEventListener('keydown', onKeyDown);
    document.addEventListener('keyup', onKeyUp);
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

    applyTheme(currentLevel);
    resetRun();
    updateLevelButtons();

    dom.loading.classList.add('hidden');
    state = 'menu';
    dom.menu.classList.remove('hidden');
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

function writeInstances() {
    const type = field.type;
    if (!type) return;
    const list = field.obstacles;
    type.meshes.forEach((inst) => {
        for (let i = 0; i < list.length; i++) {
            _m4.makeTranslation(list[i].x, 0, list[i].z);
            inst.setMatrixAt(i, _m4);
        }
        inst.count = list.length;
        inst.instanceMatrix.needsUpdate = true;
    });
}

// A row is only accepted if the plane can still squeeze through somewhere
function rowHasGap(xs, fp) {
    const lo = -(BARRIER_X_LIMIT - 3), hi = BARRIER_X_LIMIT - 3;   // where the plane centre may be
    const blocked = xs.map((x) => {
        const c = x + fp.cx;
        return [c - fp.hx - PLANE_HIT.x, c + fp.hx + PLANE_HIT.x];
    }).sort((a, b) => a[0] - b[0]);

    let cursor = lo;
    for (const [a, b] of blocked) {
        if (a - cursor >= MIN_FREE_GAP) return true;
        cursor = Math.max(cursor, b);
    }
    return hi - cursor >= MIN_FREE_GAP;
}

function spawnRow(rowIndex) {
    const z = FIRST_ROW_Z + rowIndex * PILLAR_SPACING;
    const fp = field.type.footprint;
    const rng = field.rng;
    let xs = null;

    for (let attempt = 0; attempt < 8 && !xs; attempt++) {
        const count = attempt < 6 ? Math.floor(rng() * 3) + 1 : 1;   // 1-3 per row, fall back to 1
        const candidate = [];
        for (let i = 0; i < count; i++) candidate.push((rng() - 0.5) * FIELD_HALF_WIDTH * 2);
        if (rowHasGap(candidate, fp)) xs = candidate;
    }
    if (!xs) xs = [(rng() - 0.5) * FIELD_HALF_WIDTH * 2];

    xs.forEach((x) => {
        field.obstacles.push({
            x, z, passed: false,
            minX: x + fp.cx - fp.hx, maxX: x + fp.cx + fp.hx,
            minZ: z + fp.cz - fp.hz, maxZ: z + fp.cz + fp.hz,
            height: field.type.height
        });
    });
}

function resetField(level) {
    Object.values(obstacleTypes).forEach((t) => t.meshes.forEach((m) => { m.visible = false; m.count = 0; }));

    field.type = obstacleTypes[LEVEL_THEMES[level].model];
    field.type.meshes.forEach((m) => { m.visible = true; });
    field.obstacles = [];
    field.nextRow = 0;
    field.rng = mulberry32((Date.now() ^ (level * 7919)) >>> 0);
    field.endZ = levelDistance - 100;     // same as before: no obstacles right before the ring
    updateField(0);
}

function updateField(planeZ) {
    let changed = false;
    const limit = Math.min(planeZ + SPAWN_AHEAD, field.endZ);
    while (FIRST_ROW_Z + field.nextRow * PILLAR_SPACING < limit) {
        spawnRow(field.nextRow++);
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

    const group = new THREE.Group();

    const outer = new THREE.Mesh(
        new THREE.TorusGeometry(RING_OUTER_RADIUS, 0.5, 16, 32),
        new THREE.MeshStandardMaterial({
            color: 0xFFD700, emissive: 0xFFD700, emissiveIntensity: 0.5,
            roughness: 0.2, metalness: 0.9, fog: false     // stays visible from far away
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
    keys[key] = true;

    if (state === 'playing' || state === 'menu') {
        if (key === 'c' && plane && state === 'playing') {
            firstPersonView = !firstPersonView;
            plane.visible = !firstPersonView;
        }
        if (key === 'h' && state === 'playing') toggleHint();
    }
    if (state === 'playing' && key.indexOf('arrow') === 0) event.preventDefault();
}

function onKeyUp(event) {
    keys[event.key.toLowerCase()] = false;
}

function onWindowResize() {
    camera.aspect = window.innerWidth / window.innerHeight;
    camera.updateProjectionMatrix();
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.setSize(window.innerWidth, window.innerHeight);
}

// ---------------------------------------------------------------------
// UI
// ---------------------------------------------------------------------
function cacheDom() {
    ['loading', 'loading-bar', 'loading-text', 'menu', 'hud', 'hint', 'result', 'result-title', 'result-reason',
     'final-score', 'final-distance', 'next-btn', 'retry-btn', 'menu-btn', 'speed-display', 'score-display',
     'level-name', 'remaining-display', 'track-fill', 'track-plane'
    ].forEach((id) => {
        dom[id.replace(/-([a-z])/g, (m, c) => c.toUpperCase())] = $(id);
    });
}

function bindUI() {
    document.querySelectorAll('.level-btn').forEach((btn) => {
        btn.addEventListener('click', () => selectLevel(parseInt(btn.dataset.level, 10)));
    });
    dom.nextBtn.addEventListener('click', continueGame);
    dom.retryBtn.addEventListener('click', () => startLevel(currentLevel));
    dom.menuBtn.addEventListener('click', returnToMainMenu);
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

const lastHud = { speed: '', score: '', remaining: '', progress: -1 };
function updateUI(force) {
    const s = String(Math.floor(speed * 100));
    const sc = String(score);
    const rem = String(Math.max(0, levelDistance - Math.floor(distance)));
    const progress = clamp(distance / (levelDistance - RING_OFFSET_FROM_END), 0, 1);

    if (force || s !== lastHud.speed) { dom.speedDisplay.textContent = s; lastHud.speed = s; }
    if (force || sc !== lastHud.score) { dom.scoreDisplay.textContent = sc; lastHud.score = sc; }
    if (force || rem !== lastHud.remaining) { dom.remainingDisplay.textContent = rem; lastHud.remaining = rem; }
    if (force || Math.abs(progress - lastHud.progress) > 0.001) {
        dom.trackFill.style.transform = 'scaleX(' + progress + ')';
        dom.trackPlane.style.left = (progress * 100) + '%';
        lastHud.progress = progress;
    }
}

function updateLevelButtons() {
    document.querySelectorAll('.level-btn').forEach((btn, index) => {
        const open = !LOCK_LEVEL || LEVELS[index].unlocked;
        btn.classList.toggle('locked', !open);
        btn.disabled = !open;
    });
}

// ---------------------------------------------------------------------
// Game flow
// ---------------------------------------------------------------------
function selectLevel(levelNum) {
    const level = LEVELS[levelNum - 1];
    if (!level || (LOCK_LEVEL && !level.unlocked)) return;
    startLevel(levelNum);
}

function startLevel(levelNum) {
    currentLevel = levelNum;
    levelDistance = LEVELS[levelNum - 1].distance;
    applyTheme(currentLevel);
    resetRun();

    dom.menu.classList.add('hidden');
    dom.result.classList.add('hidden');
    dom.hud.classList.remove('hidden');
    showHint();
    state = 'playing';
    gameOver = false;
}

function continueGame() {
    if (dom.nextBtn.dataset.mode === 'next' && currentLevel < LEVELS.length) startLevel(currentLevel + 1);
    else startLevel(currentLevel);
}

// Puts everything back to the start of the current level
function resetRun() {
    speed = INITIAL_SPEED;
    score = 0;
    distance = 0;
    planePosition = { x: 0, y: 5, z: 0 };
    prevPlane = { x: 0, y: 5, z: 0 };
    planeRotation = { x: 0, y: 0, z: 0 };
    cameraAngle = 0;
    firstPersonView = false;
    menuTime = 0;
    levelDistance = LEVELS[currentLevel - 1].distance;
    dom.levelName.textContent = 'Level ' + currentLevel + ' \u00b7 ' + LEVEL_THEMES[currentLevel].name;

    if (plane) {
        plane.position.set(0, 5, 0);
        plane.rotation.set(PLANE_PERMANENT_ROTATION.x, PLANE_PERMANENT_ROTATION.y, PLANE_PERMANENT_ROTATION.z);
        plane.visible = true;
    }

    resetField(currentLevel);
    createGoldenRing();
    updateUI(true);
    updateCamera();
    updateLight();
}

function returnToMainMenu() {
    state = 'menu';
    gameOver = false;
    resetRun();
    dom.result.classList.add('hidden');
    dom.hud.classList.add('hidden');
    dom.menu.classList.remove('hidden');
    updateLevelButtons();
}

function endGame(reason) {
    if (state !== 'playing') return;
    state = 'over';
    gameOver = true;

    dom.result.classList.remove('success');
    dom.resultTitle.textContent = 'Crashed';
    dom.resultReason.textContent = reason === 'ring' ? 'You missed the golden ring.' : 'You hit an obstacle.';
    dom.nextBtn.textContent = 'Try again';
    dom.nextBtn.dataset.mode = 'retry';
    dom.retryBtn.classList.add('hidden');
    showResult();
}

function completeLevel() {
    if (state !== 'playing') return;
    state = 'over';
    gameOver = true;

    if (currentLevel < LEVELS.length) {
        LEVELS[currentLevel].unlocked = true;
        updateLevelButtons();
    }

    const last = currentLevel === LEVELS.length;
    dom.result.classList.add('success');
    dom.resultTitle.textContent = last ? 'All levels complete' : 'Ring cleared';
    dom.resultReason.textContent = last ? 'You flew through every ring.' : 'Nice flying.';
    dom.nextBtn.textContent = last ? 'Play again' : 'Next level';
    dom.nextBtn.dataset.mode = last ? 'retry' : 'next';
    dom.retryBtn.classList.remove('hidden');
    showResult();
}

function showResult() {
    dom.finalScore.textContent = score;
    dom.finalDistance.textContent = Math.floor(distance);
    dom.hud.classList.add('hidden');
    dom.result.classList.remove('hidden');
}

// ---------------------------------------------------------------------
// Update loop (delta time: k = 1 means "one frame at 60fps")
// ---------------------------------------------------------------------
function stepPlay(k) {
    // Speed
    if (keys['w']) speed = Math.min(speed + 0.01 * k, MAX_SPEED);
    if (keys['s']) speed = Math.max(speed - 0.01 * k, MIN_SPEED);

    // Steering (D = right, A = left; the camera looks down +z so x is mirrored)
    if (keys['d']) {
        planePosition.x -= 0.3 * k;
        planeRotation.z = Math.min(planeRotation.z + 0.02 * k, 0.3);
    } else if (keys['a']) {
        planePosition.x += 0.3 * k;
        planeRotation.z = Math.max(planeRotation.z - 0.02 * k, -0.3);
    } else {
        planeRotation.z *= Math.pow(0.9, k);
    }

    // Pitch
    if (keys['arrowup']) {
        planePosition.y = Math.max(planePosition.y - 0.1 * k, PLANE_MIN_Y);
        planeRotation.x = Math.min(planeRotation.x + 0.02 * k, 0.3);
    } else if (keys['arrowdown']) {
        planePosition.y = Math.min(planePosition.y + 0.1 * k, PLANE_MAX_Y);
        planeRotation.x = Math.max(planeRotation.x - 0.02 * k, -0.3);
    } else {
        planeRotation.x *= Math.pow(0.9, k);
    }

    // Camera orbit
    if (keys['arrowright']) cameraAngle += 0.02 * k;
    else if (keys['arrowleft']) cameraAngle -= 0.02 * k;

    // Side walls
    const limit = BARRIER_X_LIMIT - 3;
    planePosition.x = clamp(planePosition.x, -limit, limit);

    // Move forward
    prevPlane.x = planePosition.x; // x/y barely move per frame, z is what matters for sweeping
    prevPlane.y = planePosition.y;
    prevPlane.z = planePosition.z;
    const step = speed * k;
    planePosition.z += step;
    distance += step;

    plane.position.set(planePosition.x, planePosition.y, planePosition.z);
    plane.rotation.x = PLANE_PERMANENT_ROTATION.x + planeRotation.x;
    plane.rotation.y = PLANE_PERMANENT_ROTATION.y;
    plane.rotation.z = PLANE_PERMANENT_ROTATION.z + planeRotation.z;

    // Stream obstacles in and out, count the ones we passed
    updateField(planePosition.z);
    const obstacles = field.obstacles;
    for (let i = 0; i < obstacles.length; i++) {
        const o = obstacles[i];
        if (!o.passed && o.z < planePosition.z) { o.passed = true; score += 10; }
    }

    if (checkCollisions()) { endGame('obstacle'); return; }
    checkRing();
}

// Swept box test: the plane box is stretched over everything it travelled through this frame,
// so even at top speed it can't jump over an obstacle.
function checkCollisions() {
    if (godMode) return false;

    const x0 = planePosition.x - PLANE_HIT.x, x1 = planePosition.x + PLANE_HIT.x;
    const y0 = planePosition.y - PLANE_HIT.y, y1 = planePosition.y + PLANE_HIT.y;
    const z0 = prevPlane.z - PLANE_HIT.z, z1 = planePosition.z + PLANE_HIT.z;

    const obstacles = field.obstacles;
    for (let i = 0; i < obstacles.length; i++) {
        const o = obstacles[i];
        if (o.maxZ < z0 || o.minZ > z1) continue;
        if (o.maxX < x0 || o.minX > x1) continue;
        if (y1 < 0 || y0 > o.height) continue;
        return true;
    }

    if (planePosition.y < 0.5) return true;   // ground
    return false;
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
        if (d <= RING_INNER_RADIUS) completeLevel();
        else endGame('ring');
    }
}

function updateCamera() {
    if (!plane) return;
    if (firstPersonView) {
        camera.position.set(plane.position.x, plane.position.y, plane.position.z + 3);
        camera.lookAt(plane.position.x, plane.position.y, plane.position.z + 100);
    } else {
        const dist = 12, height = 3;
        camera.position.set(
            plane.position.x + Math.sin(cameraAngle) * dist,
            plane.position.y + height,
            plane.position.z - Math.cos(cameraAngle) * dist
        );
        camera.lookAt(plane.position.x, plane.position.y, plane.position.z);
    }
}

function updateLight() {
    if (!plane) return;
    directionalLight.position.set(plane.position.x + 50, 100, plane.position.z + 50);
    directionalLight.target.position.set(plane.position.x, 0, plane.position.z);
    directionalLight.target.updateMatrixWorld();
}

function update(dt) {
    const k = dt * 60;

    if (state === 'playing') {
        stepPlay(k);
        updateCamera();
        updateLight();
        updateUI(false);
    } else if (state === 'menu' && plane) {
        // Calm idle on the title screen: the plane floats, the camera drifts around it
        menuTime += dt;
        cameraAngle += 0.004 * k;
        plane.position.y = 5 + Math.sin(menuTime * 1.2) * 0.25;
        plane.rotation.z = Math.sin(menuTime * 0.8) * 0.06;
        updateCamera();
    }

    // Sky follows the camera, ground follows the plane (snapped so the texture never slides)
    skyDome.position.copy(camera.position);
    if (plane) {
        ground.position.set(0, 0, Math.floor(plane.position.z / GROUND_TILE) * GROUND_TILE);
    }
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
        get obstacles() { return field.obstacles; },
        get plane() { return planePosition; },
        get score() { return score; },
        get distance() { return distance; },
        get info() { return { footprints: Object.fromEntries(Object.entries(obstacleTypes).map(([k, v]) => [k, v.footprint])), calls: renderer.info.render.calls, tris: renderer.info.render.triangles, geometries: renderer.info.memory.geometries, textures: renderer.info.memory.textures }; },
        setGod(v) { godMode = v; },
        setSpeed(v) { speed = v; },
        setPlane(x, y, z) { planePosition.x = x; planePosition.y = y; if (z !== undefined) { planePosition.z = z; prevPlane.z = z; distance = z; } },
        start: (n) => startLevel(n),
        unlockAll() { LEVELS.forEach((l) => { l.unlocked = true; }); updateLevelButtons(); }
    };
}

window.addEventListener('load', init);
