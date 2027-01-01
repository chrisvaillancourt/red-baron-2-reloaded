// The page side of damage-demo.mjs: flies a quick dogfight whose enemies hold still where they are
// put, and damages aircraft on request through the game's own combat code and events.
// It reaches into the running session, whose fields are private to TypeScript only.
const query = new URLSearchParams(location.search);
const until = async (get) => {
  for (;;) {
    const v = get();
    if (v) return v;
    await new Promise(requestAnimationFrame);
  }
};

const panel = document.createElement('div');
panel.style.cssText =
  'position:fixed;left:12px;top:26%;z-index:2000;font:13px/1.5 system-ui;color:#f4ead2;background:#14120ed0;border:1px solid #b99a5b;border-radius:6px;padding:8px 10px;user-select:none';
document.body.append(panel);
panel.textContent = 'Loading the staged flight…';

const { services } = await until(() => window.__rb2?.services && window.__rb2);
const settings = structuredClone(services.getSettings());
settings.graphics = query.get('graphics');
settings.showTutorialHints = false;
Object.assign(settings.realism, { invulnerable: false, gunJams: false, limitedFuel: false, midairCollisions: false });
const mission = services.campaign.buildQuickMission(
  {
    playerAircraft: query.get('plane'),
    enemyAircraft: query.get('enemy'),
    enemyCount: 8,
    wingmen: 0,
    enemySkill: 'novice',
    wingmanSkill: 'novice',
    altitudeM: 1800,
    startPosition: 'advantage',
    timeOfDay: 'afternoon',
    cloudCover: 0.2,
    type: 'dogfight',
    date: '1918-03-28',
  },
  1917,
);
const host = document.createElement('div');
host.style.cssText = 'position:fixed;inset:0;z-index:1000';
document.body.append(host);
const over = services.launcher.fly(mission, settings, host);
over.then(
  () => {
    panel.textContent = 'The flight is over. Reload the page to start again.';
  },
  (e) => {
    panel.textContent = `The flight failed: ${e?.message ?? e}`;
  },
);

const session = await until(() => window.__rb2.session);
const flight = (await import('/src/game/activeFlight.ts')).getActiveFlight();
const { bus, core, combat } = flight;
const { world, player } = session;
const V = player.state.position.constructor;
const local = (ac, x, y, z) => new V(x, y, z).applyQuaternion(ac.state.orientation).add(ac.state.position); // right, up, back

// Every enemy is a target towed at a fixed place from the player. The first in line is on stage.
const line = world.aircraft.filter((a) => a.side !== player.side);
let behind = false; // the target weaves behind the player, for his gunner to follow
const target = () => line[0];
const place = (ac) => {
  if (ac !== target()) return [(line.indexOf(ac) - 4) * 300, 0, 6000];
  if (!behind) return [0, 4, -45];
  const a = Math.sin(world.time * 0.7) * 1.1;
  return [Math.sin(a) * 70, 10 + 8 * Math.sin(world.time * 1.1), Math.cos(a) * 70];
};
for (const enemy of line) {
  core.ai.set(enemy.id, {
    entityId: enemy.id,
    debugState: 'target',
    command() {},
    update(self) {
      self.state.position.copy(local(player, ...place(self)));
      self.state.orientation.copy(player.state.orientation);
      self.state.velocity.copy(player.state.velocity);
      self.state.angularVelocity?.copy?.(player.state.angularVelocity);
      self.controls.throttle = player.controls.throttle;
    },
  });
}

/** One round striking `ac` in `zone`, as src/sim/combat/bullets.ts reports it. */
function strike(ac, shooter, zone, amount) {
  const wing = zone === 'leftWing' ? -2.5 : zone === 'rightWing' ? 2.5 : 0;
  const back = { engine: -1.8, tail: 4.5, fuselage: 1.5 }[zone] ?? -0.3;
  bus.emit({ type: 'bullet-hit', targetId: ac.id, shooterId: shooter.id, position: local(ac, wing, 0.3, back), zone });
  combat.damageAircraft(ac, zone, amount, shooter.id, world.time);
}
/** A burst spread over the airframe, a round every 70 ms. */
function burst(ac, shooter, rounds, amount) {
  const zones = ['leftWing', 'rightWing', 'tail', 'fuselage', 'leftWing', 'rightWing'];
  for (let i = 0; i < rounds; i++)
    setTimeout(() => window.__rb2.session === session && strike(ac, shooter, zones[i % zones.length], amount), i * 70);
}

const size = (ac) => ac.spec.geometry.span;
const cameras = {
  'your cockpit': null,
  'close on the enemy': () => [local(target(), 0.5 * size(target()), 0.3 * size(target()), 0.6 * size(target())), local(target(), 0, 0, 0)],
  'close on you': () => [local(player, -0.5 * size(player), 0.3 * size(player), 0.7 * size(player)), local(player, 0, 0.3, 0)],
};
// The rear gun that swings (the upper one, if there are two), seen from ahead of it and above.
const rearGun = player.spec.guns
  .filter((g) => g.mount === 'flexible' && g.position[2] > 0)
  .sort((a, b) => b.position[1] - a.position[1])[0];
if (rearGun) {
  const [x, y, z] = rearGun.position;
  cameras['your gunner'] = () => [local(player, x - 1.1, y + 1.6, z - 1.7), local(player, x, y + 0.2, z + 0.2)];
}
let view = 'your cockpit';
let falling = null; // the last look at a target that is going down, so the camera watches it fall
function look(name) {
  view = name;
  session.command(cameras[name] ? 'viewChase' : 'viewCockpit');
  window.__rb2render.debugCameraHook =
    cameras[name] &&
    ((camera) => {
      let [from, to] = cameras[name]();
      if (name === 'close on the enemy' && target().damage.structuralFailure) {
        to = target().state.position.clone();
        from = to.clone().add((falling ??= from.sub(to)));
      } else falling = null;
      camera.position.copy(from);
      camera.up.set(0, 1, 0);
      camera.lookAt(to);
    });
  draw();
}

const ACTIONS = {
  1: ['Shoot holes in the enemy', () => burst(target(), player, 12, 0.12)],
  2: [
    'Set the enemy on fire',
    () => {
      const d = target().damage;
      d.onFire = d.smoking = true;
      bus.emit({ type: 'fire-started', aircraftId: target().id });
    },
  ],
  3: [
    "Shoot the enemy's wing off",
    () => {
      for (let i = 0; i < 3; i++) strike(target(), player, 'leftWing', 0.4);
    },
  ],
  4: ['Get hit (red flash, holes)', () => burst(player, target(), 8, 0.1)],
  5: [
    'Lose your own wing',
    () => {
      for (let i = 0; i < 3; i++) strike(player, target(), 'leftWing', 0.4);
    },
  ],
  6: [
    'Enemy ahead / weaving behind',
    () => {
      behind = !behind;
      look(behind && rearGun ? 'your gunner' : 'your cockpit');
    },
  ],
  7: [
    'Next enemy, undamaged',
    () => {
      if (line.length > 1) line.shift();
      falling = null;
      draw();
    },
  ],
  8: [
    'Camera',
    () => {
      const names = Object.keys(cameras);
      look(names[(names.indexOf(view) + 1) % names.length]);
    },
  ],
};
function draw() {
  panel.replaceChildren(
    ...Object.entries(ACTIONS).map(([key, [label, run]]) => {
      const row = document.createElement('div');
      row.style.cursor = 'pointer';
      const extra = key === '7' ? ` (${line.length - 1} left)` : key === '8' ? `: ${view}` : '';
      row.textContent = `${key}  ${label}${extra}`;
      row.onpointerdown = (e) => {
        e.preventDefault();
        run();
      };
      return row;
    }),
    'Reload the page to start again',
  );
}
// Before the game sees them: 1 to 5 are orders to wingmen, and there are none here. 9, 0 and the
// numeric keypad stay with the game (throttle and looking around).
window.addEventListener(
  'keydown',
  (e) => {
    const action = e.code.startsWith('Digit') && ACTIONS[e.code.at(-1)];
    if (!action || e.metaKey || e.ctrlKey || e.altKey) return;
    e.stopImmediatePropagation();
    e.preventDefault();
    if (!e.repeat && window.__rb2.session === session) action[1]();
  },
  true,
);
look('your cockpit');
window.__damageDemo = { ACTIONS, look, target };
