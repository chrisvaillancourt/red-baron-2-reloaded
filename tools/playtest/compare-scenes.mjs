// The fixed scenes `pnpm compare:builds` draws in both builds. Add to the end of the list; later
// steps of docs/visuals.md add their own. A scene is one of:
//
//   page 'world'   dev/world.html, the world harness. `query` is its URL (see worldHarness.ts): place,
//                  camera, date, time of day and weather. `q` (graphics) is added by the tool.
//   page 'flight'  the real game: the seeded twelve-aircraft fight of perf-check.mjs, held at its
//                  first frame. `view` is a camera command, or `camera` a function placing the camera.
//   page 'defense' Airfield Defense with seed 1917, held at its first frame.
//   page 'hangar'  dev/hangar.html, one aircraft on its own. `act` shows it (window.__hangar) and
//                  may reach the three.js scene as window.__compareScene.
//
// Optional on any scene:
//   act(arg)       runs in the page once it has loaded, with the clock held and Math.random seeded.
//                  For effects: window.__harness (world pages) or window.__rb2 (flights).
//   seconds        how long the held clock then runs, in 1/30 s steps, before the picture.
//   move(t)        films only: runs in the page before each frame, t in seconds, to move the camera.
//   filmSeconds    films only: default length.
//   filmOnly       not part of the default picture set.
//   optIn          pictures only when named by name or tag (the ground scenes of visuals step 6).
//   subject        what the picture is of, judged closely (--max-subject over 4x4 blocks inside it):
//                  [x0, y0, x1, y1] in fractions of the picture, or { helper, arg } naming a
//                  function of PAGE_HELPERS that returns a box in pixels, run after the last step.
//
// Functions run inside the page: they may use only their argument and the page's globals.

/** The seeded fight of tools/playtest/perf-check.mjs. */
export const FIGHT = {
  playerAircraft: 'sopwith_camel',
  enemyAircraft: 'fokker_dvii',
  enemyCount: 8,
  wingmen: 3,
  enemySkill: 'veteran',
  wingmanSkill: 'veteran',
  altitudeM: 1500,
  startPosition: 'head-on',
  timeOfDay: 'afternoon',
  cloudCover: 0.45,
  type: 'dogfight',
  date: '1918-08-08',
};
export const FIGHT_SEED = 1917;
export const DEFENSE_OPTIONS = { seed: 1917, difficulty: 'regular', aimAssist: false };

const ARRAS = { town: 'Arras', alt: 800, pitch: -14, date: '1917-06-01', tod: 'morning', cover: 0.35 };

/** Effects are set off a fixed distance in front of the world harness's camera. */
function ahead(dist) {
  const h = window.__harness;
  const V = h.camera.position.constructor;
  const f = new V(0, 0, -1).applyQuaternion(h.camera.quaternion);
  return h.camera.position.clone().addScaledVector(f, dist);
}

/** The enemy the aircraft scenes look at: the first by id. */
function firstEnemy() {
  const s = window.__rb2.session;
  const w = s.world;
  const all = w.aircraft ?? w.allAircraft();
  return all.filter((a) => a.side !== s.player.side).sort((a, b) => a.id - b.id)[0];
}

/** Note the flight camera each frame, for enemySubject. */
function watchCamera() {
  window.__rb2render.debugCameraHook = (c) => (window.__compareCamera = c);
}

/** The box, in pixels, round firstEnemy as the flight camera last drew it: its span, and at least `minPx` each way. */
function enemySubject(minPx) {
  const enemy = firstEnemy();
  const c = window.__compareCamera;
  const canvas = document.querySelector('canvas');
  const W = canvas.clientWidth;
  const H = canvas.clientHeight;
  const p = enemy.state.position.clone().project(c);
  const x = ((p.x + 1) / 2) * W;
  const y = ((1 - p.y) / 2) * H;
  const dist = enemy.state.position.distanceTo(c.position);
  const span = enemy.spec?.geometry?.span ?? 10;
  const r = Math.max(minPx, (span / (2 * dist * Math.tan(((c.fov ?? 60) * Math.PI) / 360))) * (H / 2) * 1.3);
  return { x0: x - r, y0: y - r, x1: x + r, y1: y + r };
}

/** Place the flight camera `d` metres to the side of firstEnemy, looking at it. */
function besideEnemy(d) {
  const s = window.__rb2.session;
  const enemy = window.firstEnemy();
  const p = enemy.state.position;
  const V = p.constructor;
  const side = new V(1, 0, 0).applyQuaternion(enemy.state.orientation);
  side.y = 0;
  side.normalize();
  const eye = p
    .clone()
    .addScaledVector(side, d)
    .add(new V(0, d * 0.08, 0));
  const target = p.clone();
  s.command('viewChase');
  window.__rb2render.debugCameraHook = (c) => {
    window.__compareCamera = c;
    c.position.copy(eye);
    c.up.set(0, 1, 0);
    c.lookAt(target);
  };
}

export const SCENES = [
  // Seasons: one place, four dates.
  { name: 'winter', tags: ['seasons'], title: 'Winter, Arras from 800 m', page: 'world', query: { ...ARRAS, date: '1917-01-15' } },
  { name: 'spring', tags: ['seasons'], title: 'Spring, Arras from 800 m', page: 'world', query: { ...ARRAS, date: '1917-04-20' } },
  { name: 'summer', tags: ['seasons'], title: 'Summer, Arras from 800 m', page: 'world', query: { ...ARRAS, date: '1917-07-15' } },
  { name: 'autumn', tags: ['seasons'], title: 'Autumn, Arras from 800 m', page: 'world', query: { ...ARRAS, date: '1917-10-20' } },
  // Weather and light.
  {
    name: 'clear',
    tags: ['weather'],
    title: 'Clear sky, Amiens from 1,200 m',
    page: 'world',
    query: { town: 'Amiens', alt: 1200, pitch: -6, yaw: 80, date: '1917-07-01', tod: 'midday', cover: 0, back: 2000 },
  },
  {
    name: 'broken-cloud',
    tags: ['weather'],
    title: 'Broken cloud, Amiens from 1,200 m',
    page: 'world',
    query: { town: 'Amiens', alt: 1200, pitch: -2, yaw: 80, date: '1917-07-01', tod: 'midday', cover: 0.55, base: 1500, back: 2000 },
  },
  {
    name: 'overcast',
    tags: ['weather'],
    title: 'Overcast, Lille from 500 m',
    page: 'world',
    query: { town: 'Lille', alt: 500, pitch: -8, date: '1917-10-10', tod: 'afternoon', cover: 0.9, base: 900, vis: 12000, back: 3000 },
  },
  {
    name: 'dawn',
    tags: ['weather'],
    title: 'Dawn, Amiens from 800 m',
    page: 'world',
    query: { town: 'Amiens', alt: 800, pitch: -4, yaw: 80, date: '1917-07-01', tod: 'dawn', cover: 0.35, back: 0 },
  },
  {
    name: 'poor-visibility',
    tags: ['weather'],
    title: 'Poor visibility (5 km), Douai from 400 m',
    page: 'world',
    query: { town: 'Douai', alt: 400, pitch: -8, date: '1917-11-05', tod: 'morning', cover: 0.7, base: 1100, vis: 5000, back: 2500 },
  },
  // Places.
  {
    name: 'fields',
    tags: ['places', 'low'],
    title: 'Low over fields, near Doullens at 50 m',
    page: 'world',
    query: { town: 'Doullens', alt: 50, pitch: -6, yaw: 90, date: '1917-06-01', tod: 'midday', cover: 0.3, back: 600 },
  },
  {
    name: 'town',
    tags: ['places', 'low'],
    title: 'A town, Arras from 350 m',
    page: 'world',
    query: { town: 'Arras', alt: 350, pitch: -14, date: '1916-03-01', tod: 'morning', cover: 0.3, back: 1800 },
  },
  {
    name: 'woods',
    tags: ['places', 'low'],
    title: 'Woods beside Vert Galand aerodrome, 60 m',
    page: 'world',
    query: { town: 'Vert Galand', alt: 60, pitch: -6, yaw: 45, date: '1917-06-01', tod: 'morning', cover: 0.3, back: 700 },
  },
  {
    name: 'trenches-300',
    tags: ['places', 'trenches'],
    title: 'Trenches at Ypres from 300 m',
    page: 'world',
    query: { town: 'Passchendaele', alt: 300, pitch: -18, yaw: 60, date: '1917-10-25', tod: 'midday', cover: 0.4, back: 1200 },
  },
  {
    name: 'trenches-1000',
    tags: ['places', 'trenches'],
    title: 'Trenches at Ypres from 1,000 m',
    page: 'world',
    // From above the town, looking east across the salient: the town itself is below the frame.
    query: { town: 'Ypres', alt: 1000, pitch: -18, yaw: 90, date: '1917-09-15', tod: 'afternoon', cover: 0.35, back: 0 },
  },
  {
    name: 'trenches-2500',
    tags: ['places', 'trenches'],
    title: 'The Somme from 2,500 m',
    page: 'world',
    query: { town: 'Albert', alt: 2500, pitch: -25, yaw: 60, date: '1916-09-15', tod: 'afternoon', cover: 0.3, base: 3000, back: 4000 },
  },
  {
    name: 'coast',
    tags: ['places'],
    title: 'The coast at Dunkirk from 500 m',
    page: 'world',
    query: { town: 'St-Pol-sur-Mer (Dunkirk)', alt: 500, pitch: -10, yaw: 290, date: '1917-07-01', tod: 'afternoon', cover: 0.3, back: 0 },
  },
  {
    name: 'above-clouds',
    tags: ['places', 'clouds'],
    title: 'Above the clouds, Cambrai at 3,300 m',
    page: 'world',
    query: { town: 'Cambrai', alt: 3300, pitch: -10, yaw: 250, date: '1917-08-01', tod: 'afternoon', cover: 0.55, base: 1600, back: 0 },
  },
  {
    name: 'in-cloud',
    tags: ['places', 'clouds'],
    title: 'Inside the overcast, Lille at 1,150 m',
    page: 'world',
    query: { town: 'Lille', alt: 1150, pitch: 0, date: '1917-10-10', tod: 'afternoon', cover: 1, base: 900, vis: 12000, back: 3000 },
  },
  // Aircraft, in the seeded fight.
  {
    name: 'cockpit',
    tags: ['aircraft', 'flight'],
    title: 'Cockpit, the seeded fight',
    page: 'flight',
    view: 'viewCockpit',
    subject: { helper: 'enemySubject', arg: 12 },
  },
  {
    name: 'chase',
    tags: ['aircraft', 'flight'],
    title: 'Chase view, the seeded fight',
    page: 'flight',
    view: 'viewChase',
    subject: { helper: 'enemySubject', arg: 12 },
  },
  {
    name: 'aircraft-200',
    tags: ['aircraft', 'flight'],
    title: 'An enemy aircraft at 200 m',
    page: 'flight',
    camera: besideEnemy,
    cameraArg: 200,
    subject: { helper: 'enemySubject', arg: 12 },
  },
  {
    name: 'aircraft-600',
    tags: ['aircraft', 'flight'],
    title: 'An enemy aircraft at 600 m',
    page: 'flight',
    camera: besideEnemy,
    cameraArg: 600,
    subject: { helper: 'enemySubject', arg: 12 },
  },
  {
    name: 'aircraft-3km',
    tags: ['aircraft', 'flight'],
    title: 'An enemy aircraft at 3 km',
    page: 'flight',
    camera: besideEnemy,
    cameraArg: 3000,
    subject: { helper: 'enemySubject', arg: 12 },
  },
  // Effects in the world harness, set off after loading with the clock held.
  {
    name: 'muzzle-tracers',
    tags: ['effects'],
    title: 'Muzzle flash and tracers: two circling aircraft, one smoking, one burning',
    page: 'world',
    query: { town: 'Bapaume', alt: 300, pitch: 0, date: '1917-05-01', tod: 'afternoon', cover: 0.3, back: 2500 },
    act: () => {
      window.__harness.spawnDemo();
      window.__harness.world.effects.muzzleFlash(ahead(60));
    },
    seconds: 1.5,
  },
  {
    name: 'flak',
    tags: ['effects'],
    title: 'Flak, German and British, at 1,500 m',
    page: 'world',
    query: { town: 'Cambrai', alt: 1500, pitch: -16, date: '1917-06-01', tod: 'afternoon', cover: 0.3, back: 2000 },
    act: () => {
      const fx = window.__harness.world.effects;
      const V = window.__harness.camera.position.constructor;
      for (let i = 0; i < 8; i++) fx.flak(ahead(260 + i * 40).add(new V((i - 3.5) * 45, (i % 3) * 25, 0)), i % 2 === 0);
    },
    seconds: 1,
  },
  {
    name: 'explosion',
    tags: ['effects'],
    title: 'Explosions on the ground and in the air',
    page: 'world',
    query: { town: 'Bapaume', alt: 80, pitch: -2, date: '1917-05-01', tod: 'afternoon', cover: 0.3, back: 2500 },
    act: async () => {
      const { terrainHeightAt } = await import('/src/world/terrain.ts');
      const h = window.__harness;
      const p = ahead(350);
      p.y = terrainHeightAt(p.x, p.z) + 0.5;
      h.world.effects.explosion(ahead(300), 3, false);
      h.world.handleEvent({ type: 'ground-destroyed', targetId: 0, killerId: null, position: p });
    },
    seconds: 1.2,
  },
  {
    name: 'bombs',
    tags: ['effects'],
    title: 'A stick of bombs bursting 320 m ahead',
    page: 'world',
    query: { town: 'Bapaume', alt: 120, pitch: -8, date: '1917-05-01', tod: 'afternoon', cover: 0.3, back: 2500 },
    act: () => window.__harness.bombRun(),
    seconds: 8.5,
  },
  {
    name: 'burning-balloon',
    tags: ['effects'],
    title: 'A burning observation balloon',
    page: 'world',
    query: { town: 'Bapaume', alt: 140, pitch: 4, date: '1917-05-01', tod: 'afternoon', cover: 0.3, back: 2500, ds: 0.35 },
    act: () => {
      window.__harness.spawnDemo();
      const q = window.__compareWorld;
      if (!q?.balloons?.length) throw new Error('No balloons to set alight.');
      q.balloons[0].burning = true;
      q.balloons[0].health = 0;
    },
    seconds: 2,
  },
  // Airfield Defense.
  { name: 'defense', tags: ['airfield'], title: 'Airfield Defense, seed 1917, first frame', page: 'defense' },
  // Places added after the first review.
  {
    name: 'dense-wood',
    tags: ['places'],
    title: 'A dense wood from 450 m, where older tree layers drop trees',
    page: 'world',
    query: { x: -11056, z: -29911, alt: 450, pitch: -14, yaw: 0, date: '1917-06-01', tod: 'midday', cover: 0, vis: 40000 },
  },
  {
    name: 'river',
    tags: ['places', 'low'],
    title: 'The Somme near Bray from 100 m',
    page: 'world',
    query: { x: -4978, z: 41144, alt: 100, pitch: -10, yaw: 80, date: '1917-06-01', tod: 'midday', cover: 0.3 },
  },
  {
    name: 'hangar',
    tags: ['aircraft'],
    title: 'A clean Sopwith Camel close up in the hangar, sunlit from above and from below',
    page: 'hangar',
    act: async () => {
      const h = window.__hangar;
      await h.show('sopwith_camel', 'Default', { turntable: false, animationTime: 0, flying: true, damage: 0 });
      h.setCamera([5.5, 4.6, -5.5], [0, 3.5, 0]);
      // The page's own scene where it offers it; an older build's first scene otherwise.
      const scene = h.scene ?? window.__compareScene;
      const sun = scene.children.find((c) => c.isDirectionalLight);
      const below = new sun.constructor(0xfff1dc, 1.6);
      below.position.set(-10, -16, -6);
      scene.add(below);
    },
    subject: [0.2, 0.15, 0.8, 0.85],
  },
  // Films (also usable as pictures by name).
  {
    name: 'film-ground',
    tags: ['films'],
    filmOnly: true,
    title: 'Moving over the ground: Arras at 600 m, 80 m/s',
    page: 'world',
    query: { town: 'Arras', alt: 600, pitch: -16, date: '1917-06-01', tod: 'morning', cover: 0.3, back: 2500 },
    move: (t) => {
      const h = window.__harness;
      window.__compareStart ??= h.camera.position.clone();
      h.camera.position.copy(window.__compareStart);
      h.camera.position.z -= 80 * t;
    },
    filmSeconds: 8,
  },
  {
    name: 'film-cloud-climb',
    tags: ['films'],
    filmOnly: true,
    title: 'Climbing through broken cloud over Amiens, 900 m to 2,300 m',
    page: 'world',
    query: { town: 'Amiens', alt: 900, pitch: 6, yaw: 80, date: '1917-07-01', tod: 'midday', cover: 0.6, base: 1300, back: 2000 },
    move: (t) => {
      const h = window.__harness;
      window.__compareStart ??= h.camera.position.clone();
      h.camera.position.copy(window.__compareStart);
      h.camera.position.y += 175 * t;
      h.camera.position.x += 40 * t;
    },
    filmSeconds: 8,
  },
  {
    name: 'film-woods',
    tags: ['films'],
    filmOnly: true,
    title: 'A low pass beside the woods at Vert Galand, 40 m, 50 m/s',
    page: 'world',
    query: { town: 'Vert Galand', alt: 40, pitch: -4, yaw: 45, date: '1917-06-01', tod: 'morning', cover: 0.3, back: 900 },
    move: (t) => {
      const h = window.__harness;
      window.__compareStart ??= h.camera.position.clone();
      h.camera.position.copy(window.__compareStart);
      h.camera.position.z -= 50 * t;
    },
    filmSeconds: 8,
  },
  {
    name: 'film-fight',
    tags: ['films'],
    filmOnly: true,
    title: 'The seeded fight, chase view',
    page: 'flight',
    view: 'viewChase',
    filmSeconds: 10,
  },
  // The ground of visuals plan step 6: fields, snow, thaw and wet ground (only when asked for: --scenes ground).
  ...[
    [
      'g-summer-60',
      'Summer fields near Doullens from 60 m',
      { town: 'Doullens', alt: 60, pitch: -7, yaw: 90, date: '1917-07-10', tod: 'midday', cover: 0.3, back: 600 },
    ],
    [
      'g-summer-300',
      'Summer fields near Doullens from 300 m',
      { town: 'Doullens', alt: 300, pitch: -18, yaw: 270, date: '1917-07-10', tod: 'midday', cover: 0.3, back: 1500 },
    ],
    [
      'g-summer-1000',
      'Summer fields near Doullens from 1,000 m',
      { town: 'Doullens', alt: 1000, pitch: -25, yaw: 270, date: '1917-07-10', tod: 'midday', cover: 0.3, back: 2500 },
    ],
    [
      'g-autumn-150',
      'Autumn plow near Doullens from 150 m',
      { town: 'Doullens', alt: 150, pitch: -12, yaw: 270, date: '1917-10-25', tod: 'morning', cover: 0.5, back: 1200 },
    ],
    [
      'g-snow-fields',
      'Snow on the fields near Doullens from 300 m, January 1917',
      { town: 'Doullens', alt: 300, pitch: -16, yaw: 270, date: '1917-01-28', tod: 'morning', cover: 0.3, back: 1500 },
    ],
    [
      'g-snow-front',
      'Snow over Arras and the front from 450 m, January 1917',
      { town: 'Arras', alt: 450, pitch: -16, yaw: 90, date: '1917-01-28', tod: 'midday', cover: 0.3, back: 0 },
    ],
    [
      'g-thaw',
      'Thaw near Doullens from 300 m, February 1917',
      { town: 'Doullens', alt: 300, pitch: -16, yaw: 270, date: '1917-02-19', tod: 'midday', cover: 0.7, base: 1200, back: 1500 },
    ],
    [
      'g-rain-front',
      'Rain over the trench belt at Passchendaele, 100 m',
      {
        town: 'Passchendaele',
        alt: 100,
        pitch: -10,
        yaw: 60,
        date: '1917-10-25',
        tod: 'midday',
        cover: 1,
        base: 450,
        vis: 6000,
        back: 800,
      },
    ],
    [
      'g-wet-lowsun',
      'Wet fields west of Poperinghe at low sun, 80 m',
      { x: -3800, z: -61000, alt: 80, pitch: -5, yaw: 220, date: '1917-11-10', tod: 'afternoon', cover: 0.6, base: 900, vis: 14000 },
    ],
    [
      'g-frost',
      'Frost on a clear December morning near Doullens, 200 m',
      { town: 'Doullens', alt: 200, pitch: -14, yaw: 270, date: '1916-12-20', tod: 'morning', cover: 0.1, back: 1500 },
    ],
    [
      'g-craters-40',
      'Shell holes at Passchendaele from 40 m (H-32: crater walls)',
      { town: 'Passchendaele', alt: 40, pitch: -14, yaw: 60, date: '1917-10-25', tod: 'afternoon', cover: 0.3, back: 900 },
    ],
  ].map(([name, title, query]) => ({ name, tags: ['ground'], optIn: true, title, page: 'world', query })),
];

/** Installed in every page as globals, so scene functions can call them by name. */
export const PAGE_HELPERS = { ahead, besideEnemy, enemySubject, firstEnemy, watchCamera };
