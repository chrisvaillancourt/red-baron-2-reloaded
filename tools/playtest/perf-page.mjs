// Code that perf-check.mjs runs inside the game's page. Each function is handed to
// page.evaluate, which sends only its source, so none may use anything outside itself.

/** The fixed cameras of perf:counts and perf:layers, in the order they are visited. */
export const VIEWS = ['cockpit', 'chase', 'fight', 'down', 'low', 'woods'];

/**
 * The woods camera, in world coordinates: 60 m up, 700 m south of Vert Galand aerodrome
 * (latLonToWorld(50.13, 2.33)), looking north and 8 degrees down across the field and the woods
 * around it. The heaviest view the 2027-01-01 study found: 8.1 million triangles on High.
 */
export const WOODS = { x: -33413, z: 18904, back: 700, height: 60, pitchDeg: 8 };

/**
 * Point the game's camera at view `name` and wait until the scene stops changing: nothing left
 * to stream in, and the same counts for three frames and a second. The tree layer packs what has
 * arrived only every 300 ms, so three frames alone can count before the last trees are drawn.
 * Keeps the camera in `window.__perfCamera` and returns the draw calls and triangles.
 */
export async function settleView({ name, woods, timeoutMs }) {
  const session = window.__rb2.session;
  const world = window.__rb2render;
  const ground = (x, z) => session.world.groundHeightAt(x, z);
  const V = session.player.state.position.constructor;
  const Q = session.player.state.orientation;
  const at = session.player.state.position.clone();
  const from = (x, y, z) => new V(x, y, z).applyQuaternion(Q).add(at);
  const frame = () => new Promise((r) => requestAnimationFrame(() => r()));
  const woodsEye = new V(woods.x, ground(woods.x, woods.z + woods.back) + woods.height, woods.z + woods.back);
  const cameras = {
    cockpit: null,
    chase: [from(0, 6, 28), from(0, 0, -60)],
    fight: [from(60, 40, 160), from(0, 0, -900)],
    down: [from(0, -10, -40), from(0, 0, -700).setY(0)], // clear of the player's own aircraft
    low: [from(0, 0, 0).setY(ground(at.x, at.z) + 60), from(0, 0, -900).setY(ground(at.x, at.z) + 20)],
    woods: [woodsEye, new V(woods.x, woodsEye.y - woods.back * Math.tan((woods.pitchDeg * Math.PI) / 180), woods.z)],
  };
  if (!(name in cameras)) throw new Error(`No view "${name}".`);
  const cam = cameras[name];
  session.command(cam ? 'viewChase' : 'viewCockpit');
  world.debugCameraHook = (c) => {
    window.__perfCamera = c;
    if (!cam) return;
    c.position.copy(cam[0]);
    c.up.set(0, 1, 0);
    c.lookAt(cam[1]);
  };
  let last = '';
  let frames = 0;
  let since = performance.now();
  const t0 = since;
  for (;;) {
    // Trees and towns stream in a few a frame, so this takes minutes at 1 fps.
    if (performance.now() - t0 > timeoutMs) throw new Error(`View "${name}" never settled.`);
    await frame();
    const s = world.stats();
    const now = `${s.drawCalls}/${s.triangles}`;
    const idle = s.terrainPending === 0 && world.trees.pendingCount === 0 && world.towns.pendingCount === 0;
    if (!idle || now !== last) {
      frames = 0;
      since = performance.now();
    } else if (++frames >= 3 && performance.now() - since >= 1000) {
      return { drawCalls: s.drawCalls, triangles: s.triangles };
    }
    last = now;
  }
}

/**
 * With the game's own frames parked, draw the settled view in bursts and time them, alternating
 * "everything" with "everything but one part". Returns, for each variant, ms per drawing in each
 * batch at full size and at `tinyRatio`, main-thread ms of single drawings, and what it drew.
 */
export async function measureLayers({ batches, perBatch, singles, tinyRatio }) {
  const session = window.__rb2.session;
  const world = window.__rb2render;
  const camera = window.__perfCamera;
  const renderer = world.renderer;
  if (!camera) throw new Error('settleView must run first.');

  // The only parts that depend on the renderer: how to wait for the GPU, and where draw calls are counted.
  const pixel = new Uint8Array(4);
  const readPixel = (gl) => gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixel);
  /** Resolves once the GPU has finished everything drawn so far. */
  const waitForGpu = renderer.isWebGPURenderer
    ? () => renderer.backend.device?.queue.onSubmittedWorkDone() ?? readPixel(renderer.backend.gl)
    : () => {
        renderer.setRenderTarget(null); // a float target would refuse this read, and then it waits for nothing
        readPixel(renderer.getContext());
      };
  const counts = () => {
    const r = renderer.info.render;
    return { drawCalls: renderer.isWebGPURenderer ? r.drawCalls : r.calls, triangles: r.triangles };
  };

  const hide = (objects) => () => {
    const shown = objects.filter((o) => o?.visible);
    for (const o of shown) o.visible = false;
    return () => {
      for (const o of shown) o.visible = true;
    };
  };
  const variants = {
    everything: () => () => {},
    ground: hide([world.terrain.group]),
    trees: hide([world.trees.group]),
    hedges: hide([world.hedges?.group]),
    towns: hide([world.towns.group]),
    clouds: hide([world.clouds.group]),
    effects: hide([world.effects.group]),
    aerodromes: hide([world.aerodromes.group]),
    'sea, rivers, roads': hide([world.sea.mesh, world.rivers.group, world.roads.group]),
    sky: hide([world.sky]),
    aircraft: hide([...session.visuals.values()].map((v) => v.object)),
  };
  if (renderer.shadowMap.enabled) {
    // Keep the shadow map already drawn instead of drawing it again.
    variants['shadow map'] = () => {
      const s = renderer.shadowMap;
      const auto = s.autoUpdate;
      s.autoUpdate = false;
      s.needsUpdate = false;
      return () => {
        s.autoUpdate = auto;
      };
    };
  }
  if (world.post) {
    variants['glow and grade'] = () => {
      const on = world.post.enabled;
      world.post.enabled = false;
      return () => {
        world.post.enabled = on;
      };
    };
  }

  // Park the game's frames: whatever asks for the next one waits until the measurement is done.
  const raf = window.requestAnimationFrame;
  const parked = [];
  window.requestAnimationFrame = (callback) => parked.push(callback);
  const task = () => new Promise((r) => setTimeout(r, 0));
  for (let i = 0; !parked.length && i < 500; i++) await new Promise((r) => setTimeout(r, 10));
  if (!parked.length) {
    window.requestAnimationFrame = raf;
    throw new Error('The game never asked for another frame, so its frames could not be parked.');
  }

  const out = Object.fromEntries(Object.keys(variants).map((k) => [k, { full: [], tiny: [], mainMs: [], counts: null }]));
  const bursts = async (key) => {
    // The first round warms up and is left out.
    for (let b = 0; b <= batches; b++) {
      for (const [name, variant] of Object.entries(variants)) {
        const undo = variant();
        try {
          for (let j = 0; j < 4; j++) world.render(camera);
          await waitForGpu();
          const t0 = performance.now();
          for (let j = 0; j < perBatch; j++) world.render(camera);
          await waitForGpu();
          const ms = (performance.now() - t0) / perBatch;
          if (b) out[name][key].push(ms);
          if (key === 'full') out[name].counts = counts();
        } finally {
          undo();
        }
        await task(); // let the browser breathe between batches
      }
    }
  };
  const ratio = renderer.getPixelRatio();
  const drawn = `${renderer.domElement.width}x${renderer.domElement.height}`;
  try {
    await bursts('full');
    // One drawing at a time, waiting for the GPU after each: the main thread's share alone.
    for (let round = 0; round < 3; round++) {
      for (const [name, variant] of Object.entries(variants)) {
        const undo = variant();
        try {
          for (let j = 0; j < 2 + singles; j++) {
            const t0 = performance.now();
            world.render(camera);
            const ms = performance.now() - t0;
            await waitForGpu();
            if (j >= 2) out[name].mainMs.push(ms);
          }
        } finally {
          undo();
        }
        await task();
      }
    }
    renderer.setPixelRatio(tinyRatio);
    await bursts('tiny');
  } finally {
    renderer.setPixelRatio(ratio);
    world.render(camera);
    window.requestAnimationFrame = raf;
    for (const callback of parked.splice(0)) raf(callback);
  }
  return { drawn, isolated: window.crossOriginIsolated, variants: out };
}
