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
/**
 * The nearest point to `p` (a world Vector3, changed in place) at its height whose surroundings, `r` metres every way
 * along the ground, are clear of cloud by the AI's density: a film that starts inside a cloud shows only white. The disc is
 * read every 50 m out to `r` in 24 directions (a dome is more than 100 m across), not only at its middle and four edge points.
 */
function clearAirNear(p, r) {
  const clouds = window.__harness.world.clouds;
  const clear = (x, z) => {
    if (clouds.densityAt({ x, y: p.y, z }) !== 0) return false;
    for (let s = 50; s < r + 50; s += 50)
      for (let k = 0; k < 24; k++) {
        const a = (k * Math.PI) / 12;
        const d = Math.min(s, r);
        if (clouds.densityAt({ x: x + d * Math.cos(a), y: p.y, z: z + d * Math.sin(a) }) !== 0) return false;
      }
    return true;
  };
  for (let k = 0; k < 400; k++) {
    const a = k * 2.39996;
    const d = 60 * Math.sqrt(k);
    if (clear(p.x + d * Math.cos(a), p.z + d * Math.sin(a))) return p.set(p.x + d * Math.cos(a), p.y, p.z + d * Math.sin(a));
  }
  return p;
}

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
  // Sky and air (docs/visuals.md step 4).
  {
    name: 'sky-among',
    tags: ['sky', 'clouds'],
    title: 'Among cumulus at 1,900 m, midday',
    page: 'world',
    query: { town: 'Amiens', alt: 1900, pitch: 0, yaw: 80, date: '1917-07-01', tod: 'midday', cover: 0.45, base: 1400, back: 2000 },
  },
  {
    name: 'sky-cumulus-top',
    tags: ['sky', 'clouds'],
    title: 'Sunlit cumulus tops from about 600 m above, midday',
    page: 'world',
    query: { town: 'Amiens', alt: 2800, pitch: -24, yaw: 80, date: '1917-07-01', tod: 'midday', cover: 0.45, base: 1400, back: 2000 },
  },
  {
    name: 'sky-dawn-wall',
    tags: ['sky', 'clouds'],
    title: 'A wall of cumulus at dawn, sun behind, 700 m',
    page: 'world',
    query: { town: 'Amiens', alt: 700, pitch: 5, yaw: 80, date: '1917-07-01', tod: 'dawn', cover: 0.65, base: 1000, back: 0 },
  },
  {
    name: 'sky-evening-shafts',
    tags: ['sky', 'clouds'],
    title: 'Low sun through broken cloud over the ground, 450 m',
    page: 'world',
    query: { town: 'Arras', alt: 450, pitch: -4, yaw: 250, date: '1917-07-01', tod: 'dusk', cover: 0.5, base: 1100, vis: 20000, back: 0 },
  },
  {
    name: 'sky-evening-wide',
    tags: ['sky', 'clouds'],
    title: 'An evening sky of cumulus out to the horizon, toward the low sun, 1,200 m',
    page: 'world',
    query: { town: 'Arras', alt: 1200, pitch: 3, yaw: 250, date: '1917-07-01', tod: 'dusk', cover: 0.45, base: 1400, back: 0 },
  },
  {
    name: 'sky-ground-shadows',
    tags: ['sky', 'clouds'],
    title: 'Cloud shadows on the ground from 2,600 m, afternoon',
    page: 'world',
    query: { town: 'Cambrai', alt: 2600, pitch: -35, yaw: 200, date: '1917-08-01', tod: 'afternoon', cover: 0.45, base: 1500, back: 0 },
  },
  {
    name: 'sky-smoke',
    tags: ['sky', 'clouds', 'effects'],
    title: 'Flak smoke in front of, inside and behind a cumulus',
    page: 'world',
    query: { town: 'Amiens', alt: 1500, pitch: 0, yaw: 80, date: '1917-07-01', tod: 'afternoon', cover: 0.5, base: 1300, back: 2000 },
    act: () => {
      const h = window.__harness;
      const V = h.camera.position.constructor;
      const field = h.world.clouds.field;
      const cam = h.camera.position;
      let best = null;
      let bestD = 1e9;
      for (let i = -3; i <= 3; i++)
        for (let j = -3; j <= 3; j++)
          for (const b of field.bodiesInCell(Math.floor(cam.x / 3000) + i, Math.floor(cam.z / 3000) + j)) {
            const d = Math.hypot(b.cx - cam.x, b.cz - cam.z);
            if (b.top - b.base > 300 && b.rx > 700 && d > 2000 && d < bestD) {
              bestD = d;
              best = b;
            }
          }
      const c = new V(best.cx, (best.base + best.top) / 2, best.cz);
      // From the west, or the first other side whose eye is in clear air (inside another cloud it would see only white).
      const clearAir = (p) => h.world.clouds.densityAt(p) === 0;
      const eye =
        [new V(-2200, 0, 0), new V(0, 0, -2200), new V(2200, 0, 0), new V(0, 0, 2200)].map((o) => c.clone().add(o)).find(clearAir) ??
        c.clone().add(new V(-2200, 0, 0));
      h.camera.position.copy(eye);
      h.camera.lookAt(c);
      const fwd = c.clone().sub(eye).normalize();
      const side = new V(-fwd.z, 0, fwd.x);
      const fx = h.world.effects;
      for (let i = 0; i < 4; i++)
        fx.flak(
          eye
            .clone()
            .addScaledVector(fwd, 500 + i * 90)
            .addScaledVector(side, (i - 1.5) * 70),
          true,
        );
      for (let i = 0; i < 3; i++) fx.flak(c.clone().addScaledVector(side, (i - 1) * 160), false);
      for (let i = 0; i < 4; i++)
        fx.flak(
          c
            .clone()
            .addScaledVector(fwd, best.rx * 0.75 + 500)
            .addScaledVector(side, (i - 1.5) * 250)
            .add(new V(0, 60, 0)),
          true,
        );
    },
    seconds: 1.5,
  },
  {
    name: 'sky-aircraft-cloud',
    tags: ['sky', 'clouds', 'aircraft'],
    // The world harness's demo aircraft are four boxes each (dev/worldHarness.ts): no wires, struts or spotting dot, so these
    // scenes can't show a broken one. A real aircraft and its dot are in the flight scenes (aircraft-200, -600 and -3km).
    title: 'Two circling placeholder aircraft (boxes) against cloud, 1,350 m',
    page: 'world',
    query: { town: 'Bapaume', alt: 1350, pitch: 2, date: '1917-05-01', tod: 'afternoon', cover: 0.6, base: 1400, back: 2500 },
    act: () => window.__harness.spawnDemo(),
    seconds: 1.5,
  },
  {
    name: 'sky-fire-cloud',
    tags: ['sky', 'clouds', 'effects'],
    title: 'A burning placeholder aircraft (boxes), its smoke and tracers against cumulus, from 120 m, 1,350 m',
    page: 'world',
    query: { town: 'Bapaume', alt: 1350, pitch: 2, date: '1917-05-01', tod: 'afternoon', cover: 0.6, base: 1400, back: 2500 },
    act: (a) => {
      window.__harness.spawnDemo();
      window.besideDemo(a);
      window.__harness.world.effects.muzzleFlash(ahead(60));
    },
    actArg: { i: 1, d: 120 },
    seconds: 7,
  },
  {
    name: 'sky-far-dot-cloud',
    tags: ['sky', 'clouds', 'aircraft'],
    title: 'Placeholder aircraft (boxes, no spotting dot) 1.8 km away, among cumulus at 1,350 m, in front of and behind cloud',
    page: 'world',
    query: { town: 'Bapaume', alt: 1350, pitch: 2, date: '1917-05-01', tod: 'afternoon', cover: 0.6, base: 1400, back: 2500 },
    act: (a) => {
      window.__harness.spawnDemo();
      window.besideDemo(a);
    },
    actArg: { i: 1, d: 1800, clear: true },
    seconds: 4,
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
  // Shadows (visuals plan step 5): still scenery near and far, low sun, and the edge between the two maps.
  {
    name: 'shadow-village-60',
    tags: ['shadows'],
    title: 'A village, Cassel from 60 m',
    page: 'world',
    query: { town: 'Cassel', alt: 60, pitch: -8, date: '1917-06-01', tod: 'morning', cover: 0.2, back: 500 },
  },
  {
    name: 'shadow-village-300',
    tags: ['shadows'],
    title: 'A village, Cassel from 300 m',
    page: 'world',
    query: { town: 'Cassel', alt: 300, pitch: -20, date: '1917-06-01', tod: 'morning', cover: 0.2, back: 900 },
  },
  {
    name: 'shadow-dawn-300',
    tags: ['shadows'],
    title: 'Fields and hedges at dawn, near Doullens from 300 m',
    page: 'world',
    query: { town: 'Doullens', alt: 300, pitch: -14, date: '1917-07-01', tod: 'dawn', cover: 0.1, back: 1500 },
  },
  {
    name: 'shadow-dawn-1000',
    tags: ['shadows'],
    title: 'Fields and woods at dawn, near Doullens from 1,000 m',
    page: 'world',
    query: { town: 'Doullens', alt: 1000, pitch: -24, date: '1917-07-01', tod: 'dawn', cover: 0.1, back: 2500 },
  },
  {
    name: 'shadow-aerodrome',
    tags: ['shadows'],
    title: 'Vert Galand aerodrome from 150 m',
    page: 'world',
    query: { town: 'Vert Galand', alt: 150, pitch: -16, date: '1917-06-01', tod: 'afternoon', cover: 0.2, back: 700 },
  },
  {
    name: 'shadow-winter',
    tags: ['shadows'],
    title: 'Winter without snow, Cassel from 150 m',
    page: 'world',
    query: { town: 'Cassel', alt: 150, pitch: -14, date: '1917-01-20', tod: 'midday', cover: 0.2, back: 800 },
  },
  {
    name: 'shadow-winter-woods',
    tags: ['shadows'],
    title: 'Bare woods beside Vert Galand aerodrome in winter, 60 m, midday',
    page: 'world',
    query: { town: 'Vert Galand', alt: 60, pitch: -10, yaw: 45, date: '1917-01-20', tod: 'midday', cover: 0.1, back: 700 },
  },
  {
    name: 'shadow-town-dawn-300',
    tags: ['shadows'],
    title: 'A town at dawn, Cassel from 300 m: houses, gardens and hedges in long shadows',
    page: 'world',
    query: { town: 'Cassel', alt: 300, pitch: -18, date: '1917-07-01', tod: 'dawn', cover: 0.1, back: 900 },
  },
  {
    name: 'shadow-hedges-dawn-60',
    tags: ['shadows'],
    title: 'Hedged fields at dawn, near Doullens from 60 m',
    page: 'world',
    query: { town: 'Doullens', alt: 60, pitch: -9, date: '1917-07-01', tod: 'dawn', cover: 0.1, back: 900 },
  },
  {
    name: 'film-shadow-pass',
    tags: ['films', 'shadows'],
    filmOnly: true,
    title: 'A fast low pass over Cassel at dawn, 80 m, 150 m/s',
    page: 'world',
    query: { town: 'Cassel', alt: 80, pitch: -10, date: '1917-07-01', tod: 'dawn', cover: 0.1, back: 900 },
    move: (t) => {
      const h = window.__harness;
      window.__compareStart ??= h.camera.position.clone();
      h.camera.position.copy(window.__compareStart);
      h.camera.position.z -= 150 * t;
    },
    filmSeconds: 10,
  },
  {
    name: 'film-shadow-turn',
    tags: ['films', 'shadows'],
    filmOnly: true,
    title: 'A turn on the spot over Cassel at dawn, 150 m',
    page: 'world',
    query: { town: 'Cassel', alt: 150, pitch: -14, date: '1917-07-01', tod: 'dawn', cover: 0.1, back: 700 },
    move: (t) => {
      const c = window.__harness.camera;
      c.rotation.order = 'YXZ';
      c.rotation.set(-0.24, -0.45 * t, 0);
    },
    filmSeconds: 8,
  },
  ...fireSmokeScenes(),
  ...ownShadowScenes(),
  ...treeScenes(),
  {
    name: 'film-fast-turn',
    tags: ['films', 'sky'],
    filmOnly: true,
    title: 'A fast level turn in clear air among cumulus at 1,650 m, 120 degrees a second',
    page: 'world',
    query: { town: 'Amiens', alt: 1650, pitch: 2, yaw: 80, date: '1917-07-01', tod: 'midday', cover: 0.55, base: 1400, back: 2000 },
    move: (t) => {
      const h = window.__harness;
      window.__compareStart ??= clearAirNear(h.camera.position.clone(), 350);
      const V = h.camera.position.constructor;
      h.camera.position.copy(window.__compareStart);
      const yaw = (120 * t * Math.PI) / 180;
      h.camera.position.x += 60 * t * Math.sin(yaw);
      h.camera.position.z -= 60 * t * Math.cos(yaw);
      const look = h.camera.position.clone().add(new V(Math.sin(yaw), 0.03, -Math.cos(yaw)));
      h.camera.up.set(Math.sin(yaw) * 0.6, 1, -Math.cos(yaw) * 0.6).normalize();
      h.camera.lookAt(look);
    },
    filmSeconds: 4,
  },
  {
    name: 'film-roll',
    tags: ['films', 'skyfilms'],
    filmOnly: true,
    title: 'A full roll in two seconds among cumulus at 1,650 m, 60 m/s',
    page: 'world',
    query: { town: 'Amiens', alt: 1650, pitch: 2, yaw: 80, date: '1917-07-01', tod: 'midday', cover: 0.55, base: 1400, back: 2000 },
    move: (t) => {
      const h = window.__harness;
      const V = h.camera.position.constructor;
      window.__compareStart ??= clearAirNear(h.camera.position.clone(), 350);
      window.__compareFwd ??= h.camera.getWorldDirection(new V()).setY(0).normalize();
      const f = window.__compareFwd;
      h.camera.position.copy(window.__compareStart).addScaledVector(f, 60 * t);
      const roll = Math.max(0, Math.min(1, (t - 0.5) / 2)) * Math.PI * 2;
      const side = new V(-f.z, 0, f.x);
      h.camera.up.set(0, Math.cos(roll), 0).addScaledVector(side, Math.sin(roll)).normalize();
      h.camera.lookAt(
        h.camera.position
          .clone()
          .add(f)
          .add(new V(0, 0.03, 0)),
      );
    },
    filmSeconds: 3,
  },
  {
    name: 'film-cut',
    tags: ['films', 'skyfilms'],
    filmOnly: true,
    title: 'A camera cut between two views of broken cloud, 1,500 m',
    page: 'world',
    query: { town: 'Amiens', alt: 1500, pitch: 1, yaw: 80, date: '1917-07-01', tod: 'afternoon', cover: 0.55, base: 1300, back: 2000 },
    move: (t) => {
      const h = window.__harness;
      const V = h.camera.position.constructor;
      window.__compareStart ??= clearAirNear(h.camera.position.clone(), 250);
      window.__compareCut ??= clearAirNear(window.__compareStart.clone().add(new V(4000, 300, 2500)), 250);
      const cut = t >= 1.5;
      const p = (cut ? window.__compareCut : window.__compareStart).clone();
      const a = cut ? 2.4 : 0.3;
      p.x += 50 * (t % 1.5) * Math.sin(a);
      p.z -= 50 * (t % 1.5) * Math.cos(a);
      h.camera.position.copy(p);
      h.camera.up.set(0, 1, 0);
      h.camera.lookAt(p.clone().add(new V(Math.sin(a), 0.02, -Math.cos(a))));
    },
    filmSeconds: 3,
  },
  {
    name: 'film-cloud-pass',
    tags: ['films', 'skyfilms'],
    filmOnly: true,
    title: 'Passing a cumulus 100 m from its edge at 70 m/s, midday',
    page: 'world',
    query: { town: 'Amiens', alt: 1500, pitch: 0, yaw: 80, date: '1917-07-01', tod: 'midday', cover: 0.5, base: 1300, back: 2000 },
    move: (t) => {
      const h = window.__harness;
      const V = h.camera.position.constructor;
      if (!window.__compareBody) {
        const field = h.world.clouds.field;
        const cam = h.camera.position;
        let best = null;
        for (let i = -2; i <= 2; i++)
          for (let j = -2; j <= 2; j++)
            for (const b of field.bodiesInCell(Math.floor(cam.x / 3000) + i, Math.floor(cam.z / 3000) + j))
              if (b.top - b.base > 350 && b.rz > 600 && (!best || b.size > best.size)) best = b;
        window.__compareBody = best;
      }
      const b = window.__compareBody;
      const off = h.world.clouds.field.weather.wind;
      const time = h.world.clouds.time ?? 0;
      const x = b.cx + off[0] * time - 1200 + 70 * t;
      const z = b.cz + off[2] * time - b.rz * 0.75 - 100;
      const y = b.base + (b.top - b.base) * 0.45;
      h.camera.position.set(x, y, z);
      h.camera.up.set(0, 1, 0);
      h.camera.lookAt(new V(x + 1, y + 0.02, z + 0.35));
    },
    filmSeconds: 5,
  },
  {
    name: 'film-climb-through',
    tags: ['films', 'skyfilms'],
    filmOnly: true,
    title: 'Climbing through a cumulus and out of its top, 100 m/s, midday',
    page: 'world',
    query: { town: 'Amiens', alt: 1200, pitch: 20, yaw: 80, date: '1917-07-01', tod: 'midday', cover: 0.5, base: 1300, back: 2000 },
    move: (t) => {
      const h = window.__harness;
      const V = h.camera.position.constructor;
      if (!window.__compareBody) {
        const field = h.world.clouds.field;
        const cam = h.camera.position;
        let best = null;
        for (let i = -2; i <= 2; i++)
          for (let j = -2; j <= 2; j++)
            for (const b of field.bodiesInCell(Math.floor(cam.x / 3000) + i, Math.floor(cam.z / 3000) + j))
              if (b.top - b.base > 400 && (!best || b.top - b.base > best.top - best.base)) best = b;
        window.__compareBody = best;
      }
      const b = window.__compareBody;
      const off = h.world.clouds.field.weather.wind;
      const time = h.world.clouds.time ?? 0;
      // Up a 40-degree climb that passes through the body's middle halfway through the film.
      const y = b.base - 250 + ((b.top - b.base + 500) * t) / 6;
      const x = b.cx + off[0] * time + (y - (b.base + b.top) / 2) / Math.tan((40 * Math.PI) / 180);
      h.camera.position.set(x, y, b.cz + off[2] * time);
      h.camera.up.set(0, 1, 0);
      h.camera.lookAt(new V(x + 1, y + 0.84, b.cz + off[2] * time));
    },
    filmSeconds: 6,
  },
];

/**
 * An aircraft's own shadow on the ground, as its pilot would look for it: the camera 14 m sunward of a demo
 * aircraft, 40 m to its side and 8 m above, looking down to where its shadow falls. `alt` is above sea level;
 * the ground near Bapaume is at about 100 m.
 */
function ownShadowScenes() {
  return [300, 600, 1000].map((agl) => ({
    name: `shadow-own-${agl}`,
    tags: ['shadows', 'own-shadow'],
    title: `An aircraft’s own shadow from about ${agl} m above the ground, afternoon`,
    page: 'world',
    query: { town: 'Bapaume', alt: agl + 100, pitch: 0, date: '1917-06-01', tod: 'afternoon', cover: 0.1, back: 2000 },
    act: async () => {
      const { terrainHeightAt } = await import('/src/world/terrain.ts');
      const h = window.__harness;
      h.spawnDemo();
      const w = h.world;
      const update = w.update.bind(w);
      w.update = (dt, camera, query, ...rest) => {
        const ac = query.aircraft[0];
        if (ac) {
          const p = ac.state.position;
          const V = p.constructor;
          const sd = w.sunDirection;
          const g = terrainHeightAt(p.x, p.z);
          const t = (p.y - g) / Math.max(0.1, sd.y);
          const s = new V(p.x - sd.x * t, g, p.z - sd.z * t);
          const hz = new V(sd.x, 0, sd.z).normalize();
          // Beside the sun's ray, or the aircraft would hide its own shadow.
          camera.position
            .copy(p)
            .addScaledVector(hz, 14)
            .addScaledVector(new V(-hz.z, 0, hz.x), 40)
            .add(new V(0, 8, 0));
          camera.up.set(0, 1, 0);
          camera.lookAt(s);
          camera.updateMatrixWorld();
        }
        return update(dt, camera, query, ...rest);
      };
    },
    seconds: 2,
  }));
}

/**
 * Keep the world harness's camera `d` metres beside demo aircraft `i` (0 smoking, 1 burning), a little above,
 * looking at a point behind it so the trail is in the picture. Runs inside the page, every frame. `clear`: moved to the
 * nearest air clear of cloud for 400 m round (clearAirNear), so the camera is never in or against a cloud.
 */
function besideDemo({ i, d, clear = false }) {
  const h = window.__harness;
  const w = h.world;
  const update = w.update.bind(w);
  w.update = (dt, camera, query, ...rest) => {
    const ac = query.aircraft[i];
    if (ac) {
      const p = ac.state.position;
      const V = p.constructor;
      const fwd = ac.state.velocity.clone().setY(0);
      if (fwd.lengthSq() < 1e-6) fwd.set(0, 0, -1);
      fwd.normalize();
      const side = new V(-fwd.z, 0, fwd.x);
      camera.position
        .copy(p)
        .addScaledVector(side, d)
        .addScaledVector(fwd, d * 0.35)
        .add(new V(0, 4 + d * 0.12, 0));
      if (clear) window.clearAirNear(camera.position, 400);
      camera.up.set(0, 1, 0);
      camera.lookAt(p.clone().addScaledVector(fwd, -Math.min(60, d * 0.35)));
      camera.updateMatrixWorld();
    }
    return update(dt, camera, query, ...rest);
  };
}

/**
 * The camera `d` metres straight behind demo aircraft `i`, along its heading (the harness flies each on a circle, `orbit`,
 * and its velocity is zero in a frame with no time), and `below` metres under it, looking at it: where a pursuer sits.
 */
function behindDemo({ i, d, below }) {
  const w = window.__harness.world;
  const update = w.update.bind(w);
  w.update = (dt, camera, query, ...rest) => {
    const ac = query.aircraft[i];
    const o = ac?.orbit;
    if (ac && o) {
      const p = ac.state.position;
      const s = Math.sign(o.w) * d;
      camera.position.set(p.x + Math.sin(o.a) * s, p.y - below, p.z - Math.cos(o.a) * s);
      camera.up.set(0, 1, 0);
      camera.lookAt(p);
      camera.updateMatrixWorld();
    }
    return update(dt, camera, query, ...rest);
  };
}

/** Effects set off `d` metres ahead of the camera, `spread` apart. */
function effectsAt({ d, kind }) {
  const h = window.__harness;
  const fx = h.world.effects;
  const V = h.camera.position.constructor;
  const right = new V(1, 0, 0).applyQuaternion(h.camera.quaternion);
  const at = (k) => ahead(d).addScaledVector(right, k * d * 0.18);
  if (kind === 'flak') {
    fx.flak(at(-1), true);
    fx.flak(at(1), false);
  } else if (kind === 'explosion') {
    fx.explosion(at(0), 3, false);
  } else if (kind === 'hit') {
    for (let k = 0; k < 3; k++)
      h.world.handleEvent({ type: 'bullet-hit', targetId: 0, shooterId: 0, zone: k ? 'fuselage' : 'engine', position: at(k - 1) });
  }
}

/** The step 7 scenes: demo aircraft trails and set-off effects at 50, 200 and 800 m, midday and dusk. */
function fireSmokeScenes() {
  const out = [];
  const place = { town: 'Bapaume', alt: 300, pitch: 0, date: '1917-05-01', cover: 0.3, back: 2500 };
  for (const tod of ['midday', 'dusk']) {
    for (const d of [50, 200, 800]) {
      out.push({
        name: `fs-burning-${d}-${tod}`,
        tags: ['fire-smoke', `fs-${tod}`],
        title: `A burning aircraft (and the smoking one behind) from ${d} m, ${tod}`,
        page: 'world',
        query: { ...place, tod },
        act: (a) => {
          window.__harness.spawnDemo();
          window.besideDemo(a);
        },
        actArg: { i: 1, d },
        seconds: 7,
      });
      out.push({
        name: `fs-smoking-${d}-${tod}`,
        tags: ['fire-smoke', `fs-${tod}`],
        title: `A smoking engine from ${d} m, ${tod}`,
        page: 'world',
        query: { ...place, tod },
        act: (a) => {
          window.__harness.spawnDemo();
          window.besideDemo(a);
        },
        actArg: { i: 0, d },
        seconds: 7,
      });
      for (const [kind, seconds] of [
        ['flak', 1.5],
        ['explosion', 1.2],
        ['hit', 0.15],
      ])
        out.push({
          name: `fs-${kind}-${d}-${tod}`,
          tags: ['fire-smoke', `fs-${tod}`],
          title: `${kind === 'flak' ? 'Flak, German left and British right' : kind === 'hit' ? 'Bullet hits' : 'A mid-air explosion'} at ${d} m, ${tod}`,
          page: 'world',
          query: { ...place, tod, alt: 600, pitch: -4 },
          act: (a) => window.effectsAt(a),
          actArg: { d, kind },
          seconds,
        });
    }
    out.push({
      name: `fs-wreck-${tod}`,
      tags: ['fire-smoke', `fs-${tod}`],
      title: `A crashed aircraft burning on the ground, 600 m away, after 12 s, ${tod}`,
      page: 'world',
      query: { ...place, tod, alt: 120, pitch: -3 },
      act: async () => {
        const { terrainHeightAt } = await import('/src/world/terrain.ts');
        const p = window.ahead(600);
        p.y = terrainHeightAt(p.x, p.z) + 0.5;
        window.__harness.world.handleEvent({ type: 'aircraft-destroyed', aircraftId: 0, killerId: null, outcome: 'crashed', position: p });
      },
      seconds: 12,
    });
    out.push({
      name: `fs-wreck-far-${tod}`,
      tags: ['fire-smoke', `fs-${tod}`],
      title: `A wreck burning on the ground 2.5 km away, after 20 s, ${tod}`,
      page: 'world',
      query: { ...place, tod, alt: 400, pitch: -2 },
      act: async () => {
        const { terrainHeightAt } = await import('/src/world/terrain.ts');
        const p = window.ahead(2500);
        p.y = terrainHeightAt(p.x, p.z) + 0.5;
        window.__harness.world.handleEvent({ type: 'ground-destroyed', targetId: 0, killerId: null, position: p });
      },
      seconds: 20,
    });
  }
  for (const tod of ['midday', 'dusk'])
    out.push({
      name: `fs-burning-below-${tod}`,
      tags: ['fire-smoke', 'fs-below'],
      title: `A burning aircraft from a pursuer's place, 150 m behind and 18 m below, ${tod}`,
      page: 'world',
      query: { ...place, tod },
      act: (a) => {
        window.__harness.spawnDemo();
        window.behindDemo(a);
      },
      actArg: { i: 1, d: 150, below: 18 },
      seconds: 7,
    });
  out.push(
    {
      name: 'fs-flames-close',
      tags: ['fire-smoke', 'fs-close'],
      title: 'A burning aircraft’s flames from 15 m, midday',
      page: 'world',
      query: { ...place, tod: 'midday' },
      act: (a) => {
        window.__harness.spawnDemo();
        window.besideDemo(a);
      },
      actArg: { i: 1, d: 15 },
      seconds: 7,
    },
    {
      name: 'fs-flames-close-dusk',
      tags: ['fire-smoke', 'fs-close'],
      title: 'A burning aircraft’s flames from 15 m, dusk',
      page: 'world',
      query: { ...place, tod: 'dusk' },
      act: (a) => {
        window.__harness.spawnDemo();
        window.besideDemo(a);
      },
      actArg: { i: 1, d: 15 },
      seconds: 7,
    },
    {
      name: 'film-fs-burning',
      tags: ['films', 'fire-smoke-film'],
      filmOnly: true,
      title: 'A burning aircraft circling, from 150 m',
      page: 'world',
      query: { ...place, tod: 'afternoon' },
      act: (a) => {
        window.__harness.spawnDemo();
        window.besideDemo(a);
      },
      actArg: { i: 1, d: 150 },
      filmSeconds: 8,
    },
    {
      name: 'film-fs-burning-close',
      tags: ['films', 'fire-smoke-film'],
      filmOnly: true,
      title: 'A burning aircraft’s flame and smoke from 30 m, frame by frame',
      page: 'world',
      query: { ...place, tod: 'midday' },
      act: (a) => {
        window.__harness.spawnDemo();
        window.besideDemo(a);
      },
      actArg: { i: 1, d: 30 },
      filmSeconds: 3,
    },
    {
      name: 'film-fs-explosion',
      tags: ['films', 'fire-smoke-film'],
      filmOnly: true,
      title: 'A mid-air explosion and flak from 250 m',
      page: 'world',
      query: { ...place, tod: 'afternoon', alt: 600, pitch: -4 },
      act: () => {
        window.effectsAt({ d: 250, kind: 'explosion' });
        window.effectsAt({ d: 400, kind: 'flak' });
      },
      filmSeconds: 8,
    },
  );
  return out;
}

/**
 * Trees as a pilot sees them (visuals plan step 6, D-151): woods near and far at midday, a roadside row of poplars, one
 * oak in a field at midday and at dawn toward and away from the sun, a fruit tree behind a house, a hedge's pollard,
 * autumn and winter, and a low dawn sun behind a wood. Cameras found from the placement code (hedgeCells, treeCells,
 * townTiles), so each looks at a real tree from outside it. The sun stands at bearing -168 at midday and 57 at dawn
 * on 1 July 1917.
 */
function treeScenes() {
  const VG = { town: 'Vert Galand', date: '1917-07-01', tod: 'midday', cover: 0.2 };
  const POLLARD = { x: -32711, z: 16990, yaw: 30 };
  // East of a double row of poplars along a lane north of Vert Galand, 40 to 50 m from the nearest.
  const POPLARS = { x: -32975, z: 18900, yaw: -153 };
  const ORCHARD = { x: -22105, z: -55490, yaw: 0 };
  // An oak alone in a field west of the poplars, nothing else within 60 m, seen from 30 m.
  const OAK = [-34321, 18907];
  const oak = (yaw) => {
    const b = (yaw * Math.PI) / 180;
    return { x: Math.round(OAK[0] - Math.sin(b) * 30), z: Math.round(OAK[1] + Math.cos(b) * 30), yaw, alt: 4, pitch: 7, cover: 0.2 };
  };
  const w = (name, title, query) => ({ name, tags: ['trees'], title, page: 'world', query });
  return [
    w('trees-wood-300', 'Woods beside Vert Galand from 300 m, midday', { ...VG, alt: 300, pitch: -22, yaw: 45, back: 900 }),
    w('trees-wood-60', 'Over the woods beside Vert Galand at 60 m, midday', { ...VG, alt: 60, pitch: -12, yaw: 57, back: 900 }),
    w('trees-wood-25', 'Just over the woods beside Vert Galand, 25 m, midday', { ...VG, alt: 25, pitch: -6, yaw: 150, back: 900 }),
    w('trees-poplars', 'A double row of poplars along a lane, 40 m away, midday', {
      ...POPLARS,
      alt: 8,
      pitch: 4,
      date: '1917-07-01',
      tod: 'midday',
      cover: 0.2,
    }),
    w('trees-oak-noon-toward', 'An oak in a field, 30 m, midday, toward the sun', { ...oak(-168), date: '1917-07-01', tod: 'midday' }),
    w('trees-oak-noon-away', 'An oak in a field, 30 m, midday, the sun behind', { ...oak(12), date: '1917-07-01', tod: 'midday' }),
    w('trees-oak-dawn-toward', 'An oak in a field, 30 m, dawn, toward the sun', { ...oak(57), date: '1917-07-01', tod: 'dawn' }),
    w('trees-oak-dawn-away', 'An oak in a field, 30 m, dawn, the sun behind', { ...oak(-123), date: '1917-07-01', tod: 'dawn' }),
    w('trees-orchard', 'Fruit trees behind the houses of Cassel, 30 m away', {
      ...ORCHARD,
      alt: 5,
      pitch: -3,
      date: '1917-06-01',
      tod: 'midday',
      cover: 0.2,
    }),
    w('trees-pollard-30', 'A pollard in a hedge near Doullens, 30 m away', {
      ...POLLARD,
      alt: 6,
      pitch: -4,
      date: '1917-07-01',
      tod: 'morning',
      cover: 0.2,
    }),
    w('trees-autumn-wood', 'The woods beside Vert Galand in autumn, 60 m', {
      ...VG,
      date: '1917-10-20',
      tod: 'morning',
      alt: 60,
      pitch: -12,
      yaw: 57,
      back: 900,
    }),
    w('trees-hedge-autumn', 'The same hedge in autumn', { ...POLLARD, alt: 6, pitch: -4, date: '1917-10-20', tod: 'morning', cover: 0.2 }),
    w('trees-winter-wood', 'Bare woods beside Vert Galand in winter, 60 m', {
      ...VG,
      date: '1917-01-20',
      tod: 'morning',
      alt: 60,
      pitch: -12,
      yaw: 57,
      back: 900,
    }),
    w('trees-dawn-backlit', 'Woods beside Vert Galand at dawn, looking into the sun', {
      ...VG,
      tod: 'dawn',
      alt: 30,
      pitch: 0,
      yaw: 57,
      back: 900,
    }),
    w('trees-far-switch', 'Woods from 1.3 km, where near trees give way to far ones', {
      ...VG,
      tod: 'morning',
      alt: 120,
      pitch: -5,
      yaw: 45,
      back: 1900,
    }),
  ];
}

/** Installed in every page as globals, so scene functions can call them by name. */
export const PAGE_HELPERS = { ahead, behindDemo, besideDemo, besideEnemy, clearAirNear, effectsAt, enemySubject, firstEnemy, watchCamera };
