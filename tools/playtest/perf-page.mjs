// Code that perf-check.mjs runs inside the game's page. Each function is handed to
// page.evaluate, which sends only its source, so none may use anything outside itself.

/** The fixed cameras of perf:counts and perf:layers, in the order they are visited. */
export const VIEWS = ['cockpit', 'chase', 'fight', 'down', 'low', 'woods', 'hedges'];

/**
 * The woods camera, in world coordinates: 60 m up, 700 m south of Vert Galand aerodrome
 * (latLonToWorld(50.13, 2.33)), looking north and 8 degrees down across the field and the woods
 * around it. The heaviest view the 2027-01-01 study found: 8.1 million triangles on High.
 */
export const WOODS = { x: -33413, z: 18904, back: 700, height: 60, pitchDeg: 8 };

/**
 * The hedges camera, placed as the woods one: 60 m up over the hedged fields of Flanders west of
 * Poperinghe, looking north and 8 degrees down, where the hedgerows are thickest.
 */
export const HEDGES = { x: -3800, z: -61000, back: 700, height: 60, pitchDeg: 8 };

/**
 * Point the game's camera at view `name` and wait until the scene stops changing: nothing left
 * to stream in, and the same counts for three frames and a second. The tree layer packs what has
 * arrived only every 300 ms, so three frames alone can count before the last trees are drawn.
 * Keeps the camera in `window.__perfCamera` and returns the draw calls and triangles.
 */
export async function settleView({ name, woods, hedges, timeoutMs }) {
  const session = window.__rb2.session;
  const world = window.__rb2render;
  const ground = (x, z) => session.world.groundHeightAt(x, z);
  const V = session.player.state.position.constructor;
  const Q = session.player.state.orientation;
  const at = session.player.state.position.clone();
  const from = (x, y, z) => new V(x, y, z).applyQuaternion(Q).add(at);
  const frame = () => new Promise((r) => requestAnimationFrame(() => r()));
  const fixed = (p) => {
    const eye = new V(p.x, ground(p.x, p.z + p.back) + p.height, p.z + p.back);
    return [eye, new V(p.x, eye.y - p.back * Math.tan((p.pitchDeg * Math.PI) / 180), p.z)];
  };
  const cameras = {
    cockpit: null,
    chase: [from(0, 6, 28), from(0, 0, -60)],
    fight: [from(60, 40, 160), from(0, 0, -900)],
    down: [from(0, -10, -40), from(0, 0, -700).setY(0)], // clear of the player's own aircraft
    low: [from(0, 0, 0).setY(ground(at.x, at.z) + 60), from(0, 0, -900).setY(ground(at.x, at.z) + 20)],
    woods: fixed(woods),
    hedges: fixed(hedges),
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
    const idle =
      s.terrainPending === 0 && world.trees.pendingCount === 0 && world.towns.pendingCount === 0 && world.hedges.pendingCount === 0;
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
 * With the game's own frames parked, draw the settled view in bursts and time them: "everything",
 * "everything again" (the same, as the noise floor) and "everything but one part", in an order
 * rotated from batch to batch so that no variant always has the same place. Returns, for each
 * variant, ms per drawing in each batch at full size and at `tinyRatio`, main-thread ms of single
 * drawings, and what one drawing in the middle of a burst drew; and that drawing of "everything"
 * as `midBurst`, for the caller to check against a game frame (perf-summary.mjs partialDrawing).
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

  // A hidden object's matrices are still worked out every drawing (three updates the whole scene
  // graph, seen or not), so a part left out also skips that, to leave the main thread's share too.
  const skipMatrices = () => {};
  const hide = (objects) => () => {
    const shown = objects.filter((o) => o?.visible);
    const kept = shown.map((o) => ({ o, update: o.updateMatrixWorld, own: Object.getOwnPropertyDescriptor(o, 'updateMatrixWorld') }));
    for (const o of shown) {
      o.visible = false;
      o.updateMatrixWorld = skipMatrices; // an own property, over the prototype's
    }
    return () => {
      for (const { o, update, own } of kept) {
        if (own) Object.defineProperty(o, 'updateMatrixWorld', own);
        else delete o.updateMatrixWorld;
        o.visible = true;
        if (o.updateMatrixWorld !== update) throw new Error('A part left out did not get its matrix updates back.');
      }
    };
  };
  const whole = () => () => {};
  const variants = {
    everything: whole,
    ground: hide([world.terrain.group]),
    trees: hide([world.trees.group]),
    hedges: hide([world.hedges?.group]),
    towns: hide([world.towns.group]),
    clouds: hide([world.clouds.group]),
    effects: hide([world.effects.group]),
    'everything again': whole, // halfway round the rotation from "everything"
    aerodromes: hide([world.aerodromes.group]),
    'sea, rivers, roads': hide([world.sea.mesh, world.rivers.group, world.roads.group]),
    sky: hide([world.sky]),
    aircraft: hide([...session.visuals.values()].map((v) => v.object)),
  };
  // The sun's own switch, which both renderers read: WebGPURenderer's shadowMap has no autoUpdate.
  const shadow = world.sun.castShadow && renderer.shadowMap.enabled ? world.sun.shadow : null;
  if (shadow) {
    // Keep the shadow map already drawn instead of drawing it again.
    variants['shadow map'] = () => {
      const auto = shadow.autoUpdate;
      shadow.autoUpdate = false;
      shadow.needsUpdate = false;
      return () => {
        shadow.autoUpdate = auto;
      };
    };
  }
  // The far shadow map of still scenery (visuals plan step 5) is kept between drawings: this draws it in every
  // frame instead, so its saving (negative) is what one drawing of it costs.
  const far = world.sunShadows?.farShadow ?? null;
  if (far) {
    variants['far shadow drawn each frame'] = () => {
      far.autoUpdate = true;
      return () => {
        far.autoUpdate = false;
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
  // The painted ground's painting (paintedGround.ts), apart from drawing the ground: what it paints each drawing of a
  // view held still, and what leaving it out saves. A view held still paints nothing, so "ground repainted" marks
  // every level stale before each drawing: each then paints a budget's worth of texels (96 k), nearest and finest
  // first, as a flight paints its new strips. Its saving, negative, is what that painting costs.
  const painted = world.terrainMaterial?.painted;
  const paintedTexels = { count: 0, drawings: 0, repainted: 0, repaintedDrawings: 0 };
  if (painted) {
    variants['ground painting'] = () => {
      const update = painted.update;
      painted.update = () => {};
      return () => {
        painted.update = update;
      };
    };
    variants['ground repainted'] = () => {
      const update = painted.update;
      painted.update = (...args) => {
        painted.invalidateAll();
        update(...args);
        paintedTexels.repainted += painted.stats().texels;
        paintedTexels.repaintedDrawings++;
      };
      return () => {
        painted.update = update;
        // Paint what is left stale at once, or the parts drawn next would pay for it.
        for (let i = 0; i < 50 && !painted.idle; i++) update(renderer, camera, world.terrain.group, Infinity);
      };
    };
  }
  const names = Object.keys(variants);
  /** Batch `b`'s order: the list rotated, spreading the starts evenly over the batches. */
  const order = (b, of) => {
    const k = Math.round((b * names.length) / of) % names.length;
    return [...names.slice(k), ...names.slice(0, k)];
  };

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

  const out = Object.fromEntries(names.map((k) => [k, { full: [], tiny: [], mainMs: [], counts: null }]));
  const mid = perBatch >> 1;
  const bursts = async (key) => {
    // The first round warms up and is left out.
    for (let b = 0; b <= batches; b++) {
      for (const name of order(b, batches + 1)) {
        const undo = variants[name]();
        try {
          for (let j = 0; j < 4; j++) world.render(camera);
          await waitForGpu();
          const t0 = performance.now();
          let drawn = null;
          for (let j = 0; j < perBatch; j++) {
            world.render(camera);
            if (j === mid) drawn = counts(); // one drawing's, read without waiting: each drawing resets them
            if (painted && name === 'everything' && key === 'full') {
              paintedTexels.count += painted.stats().texels;
              paintedTexels.drawings++;
            }
          }
          await waitForGpu();
          const ms = (performance.now() - t0) / perBatch;
          if (b) out[name][key].push(ms);
          if (key === 'full') out[name].counts = drawn;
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
      for (const name of order(round, 3)) {
        const undo = variants[name]();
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
  const texelsPerDrawing = paintedTexels.drawings ? Math.round(paintedTexels.count / paintedTexels.drawings) : null;
  const repaintedPerDrawing = paintedTexels.repaintedDrawings
    ? Math.round(paintedTexels.repainted / paintedTexels.repaintedDrawings)
    : null;
  return {
    drawn,
    isolated: window.crossOriginIsolated,
    midBurst: out.everything.counts,
    variants: out,
    texelsPerDrawing,
    repaintedPerDrawing,
  };
}
