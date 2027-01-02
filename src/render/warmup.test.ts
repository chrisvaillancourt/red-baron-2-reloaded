// The warm-up on WebGPU, with three's own pipeline code and a device whose pipelines build when the test says
// (testing/warmupRig.ts; docs/world.md, "Warm-up").
import { Color, Vector3 } from 'three';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { drawWarming, pipelinesBuilt } from './pipelineWarmup';
import { warmupRig } from './testing/warmupRig';

beforeEach(() => vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] }));
afterEach(() => {
  vi.clearAllTimers();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

/** A compile that ends when the test says. */
function slowCompile() {
  let finish: (p: object) => void = () => {};
  const promise = new Promise<object>((r) => (finish = r));
  return { compile: () => promise, finish: () => finish({}) };
}

describe('a pipeline that fails to build', () => {
  for (const reason of ['validation', 'internal'] as const) {
    it(`(${reason}) is named in the console and left out, as the blocking call leaves it out`, async () => {
      const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
      const rig = warmupRig((label) =>
        label.includes('bad') ? Promise.reject(Object.assign(new Error(reason), { reason })) : Promise.resolve({}),
      );
      rig.frame.push(rig.mesh('bad'));
      await rig.world.prewarm(rig.camera);
      rig.world.render(rig.camera);
      expect(rig.draws.filter((d) => d === 'bad')).toEqual([]);
      expect(rig.draws.filter((d) => d === 'canvas').length).toBeGreaterThan(0); // the rest of the frame is drawn
      expect(errors.mock.calls.flat().join(' ')).toMatch(/pipeline creation failed \(renderPipeline_bad/);
      // The live game's blocking call: the same pipeline, failing validation, is never drawn either.
      const live = warmupRig();
      live.failScope(reason);
      const bad = live.mesh('bad');
      for (let i = 0; i < 3; i++) {
        live.draw(bad);
        await vi.advanceTimersByTimeAsync(1);
      }
      expect(live.asked).toEqual([expect.stringMatching(/^blocking:renderPipeline_bad/)]);
      expect(live.draws.slice(1)).toEqual([]);
    });
  }
});

describe('prewarm', () => {
  it('waits for a slow compile however long it takes, with one reaction and no timer, then draws with it', async () => {
    const slow = slowCompile();
    const rig = warmupRig(slow.compile);
    let returned = false;
    const load = rig.world.prewarm(rig.camera).then(() => (returned = true));
    await vi.advanceTimersByTimeAsync(60_000);
    expect(returned).toBe(false);
    expect(rig.draws).toEqual([]);
    expect(vi.getTimerCount()).toBe(0);
    expect(rig.reactions()).toBe(1);
    slow.finish();
    await vi.advanceTimersByTimeAsync(1);
    await load;
    expect(rig.draws).toEqual(['canvas', 'canvas']);
  });

  it('ends at once when the world is disposed, and draws nothing after', async () => {
    const slow = slowCompile();
    const rig = warmupRig(slow.compile);
    const output = vi.spyOn(rig.inside.output as { render(): void }, 'render');
    const load = rig.world.prewarm(rig.camera);
    rig.world.dispose();
    const drawn = output.mock.calls.length;
    await vi.advanceTimersByTimeAsync(1);
    await load;
    slow.finish();
    await vi.advanceTimersByTimeAsync(100);
    rig.world.render(rig.camera);
    expect(output.mock.calls.length).toBe(drawn);
  });

  it('ends at once when the device is lost', async () => {
    const slow = slowCompile();
    const rig = warmupRig(slow.compile);
    const load = rig.world.prewarm(rig.camera);
    rig.inside.deviceLost = true;
    (rig.inside.end as () => void)();
    await vi.advanceTimersByTimeAsync(1);
    let returned = false;
    await load.then(() => (returned = true));
    expect(returned).toBe(true);
  });

  it('selects the terrain the camera sees before its first drawing (chunks that came while the tab was hidden)', async () => {
    const rig = warmupRig();
    const order: string[] = [];
    (rig.inside.terrain as { update(): void }).update = () => void order.push('terrain');
    (rig.inside.output as { render(): void }).render = () => void order.push('draw');
    await rig.world.prewarm(rig.camera);
    expect(order[0]).toBe('terrain');
  });

  it('builds the pipelines of terrain that comes while it waits for others', async () => {
    const slow = slowCompile();
    const rig = warmupRig((label) => (label.includes('canvas') ? slow.compile() : Promise.resolve({})));
    const chunk = rig.mesh('terrain');
    let arrived = false;
    // As terrainSystem.ts: a chunk that came is drawn from the next selection on.
    (rig.inside.terrain as { update(): void }).update = () => {
      if (arrived && !rig.frame.includes(chunk)) rig.frame.push(chunk);
    };
    const load = rig.world.prewarm(rig.camera);
    await vi.advanceTimersByTimeAsync(10);
    arrived = true;
    slow.finish();
    await vi.advanceTimersByTimeAsync(1);
    await load;
    const asked = rig.asked.length;
    (rig.inside.terrain as { update(): void }).update();
    rig.world.render(rig.camera); // the flight's first frame
    expect(rig.asked.length).toBe(asked);
    expect(rig.asked.filter((a) => a.startsWith('blocking'))).toEqual([]);
    expect(rig.draws.at(-1)).toBe('terrain');
  });
});

it('prewarm draws the far shadow map whole, though it is drawn only when it is due', async () => {
  const slow = slowCompile();
  const rig = warmupRig(slow.compile);
  const casters = rig.mesh('far casters');
  let due = false;
  rig.inside.sunShadows = { drawFarNow: () => void (due = true) };
  // As three does with `autoUpdate` off: a drawing clears `needsUpdate`, also one that left the casters out.
  const drawing: string[][] = [];
  (rig.inside.output as { render(): void }).render = () => {
    const before = rig.draws.length;
    if (due) rig.draw(casters);
    due = false;
    rig.draw(rig.output);
    drawing.push(rig.draws.slice(before));
  };
  const load = rig.world.prewarm(rig.camera);
  await vi.advanceTimersByTimeAsync(10);
  slow.finish();
  await vi.advanceTimersByTimeAsync(1);
  await load;
  expect(rig.asked.filter((p) => p.startsWith('blocking'))).toEqual([]); // its pipeline is built with the others
  expect(drawing.at(-1)).toEqual(['far casters', 'canvas']); // the frame the flight starts with
});

it('prewarm draws whole what the clouds keep from frame to frame: their shadows on the ground and their history', async () => {
  const slow = slowCompile();
  const rig = warmupRig(slow.compile);
  const shadows = rig.mesh('cloud shadows');
  const march = rig.mesh('march');
  let dirty = true;
  let kept: string[] = []; // what the history holds
  rig.inside.clouds = {
    ready: Promise.resolve(),
    drawAfresh: () => void ((dirty = true), (kept = [])),
    // As VolumetricClouds.render: the shadows only when they are due, the cloud added to what was kept.
    prepare: () => {
      const before = rig.draws.length;
      if (dirty) rig.draw(shadows);
      dirty = false;
      rig.draw(march);
      kept.push(rig.draws.slice(before).join('+') || 'nothing');
    },
  };
  const load = rig.world.prewarm(rig.camera);
  await vi.advanceTimersByTimeAsync(10);
  slow.finish();
  await vi.advanceTimersByTimeAsync(1);
  await load;
  expect(rig.asked.filter((p) => p.startsWith('blocking'))).toEqual([]);
  expect(kept[0]).toBe('cloud shadows+march'); // nothing of a drawing that left something out
  expect(kept).not.toContain('nothing');
});

describe('on a phone', () => {
  // In parallel, the owner's iPhone failed to finish loading twice in five tries, and hardly loaded faster (D-156).
  const phone = (pointer: 'coarse' | 'fine') => {
    vi.stubGlobal('navigator', { maxTouchPoints: 5 });
    vi.stubGlobal('matchMedia', (q: string) => ({ matches: q === `(pointer: ${pointer})` }));
  };
  const load = async (pointer: 'coarse' | 'fine', flipTo?: 'coarse' | 'fine') => {
    phone(pointer);
    const rig = warmupRig();
    let askedBefore = -1;
    const compiled = vi.fn(() => ((askedBefore = rig.draws.length), Promise.resolve()));
    let idle = false;
    const ground = rig.mesh('ground');
    const painted = {
      get idle() {
        return idle;
      },
      update: () => (rig.draw(ground), (idle = true)),
      reset: () => (idle = false),
    };
    rig.inside.terrainMaterial = { painted };
    Object.assign(rig.inside.output as object, { compile: compiled });
    Object.assign(rig.inside, { drawEnvironment: () => rig.draw(rig.mesh('sky')) });
    (rig.inside.renderEnvironment as () => void).call(rig.world);
    const ready = rig.world.whenReady();
    rig.inside.lastCamera = rig.camera;
    rig.world.render(rig.camera); // the loading screen's own frames
    await ready;
    if (flipTo) phone(flipTo);
    const loadingDraws = rig.draws.length;
    await rig.world.prewarm(rig.camera);
    return {
      asked: rig.asked.map((a) => a.replace(/renderPipeline_(\w+?)_.*/, '$1')),
      draws: rig.draws,
      compiled,
      compiledFirst: askedBefore === loadingDraws,
    };
  };
  afterEach(() => vi.unstubAllGlobals());

  it('the loading screen builds its pipelines the blocking way, after compiling the scene pass, and draws whole', async () => {
    const { asked, draws, compiled, compiledFirst } = await load('coarse');
    expect([...asked].sort()).toEqual(['blocking:canvas', 'blocking:ground', 'blocking:sky']);
    expect(compiled).toHaveBeenCalledTimes(1);
    expect(compiledFirst).toBe(true);
    expect(draws).toContain('canvas');
  });

  it('a computer with a touch screen still builds them in parallel', async () => {
    const { asked, compiled } = await load('fine');
    expect([...asked].sort()).toEqual(['async:canvas', 'async:ground', 'async:sky']);
    expect(compiled).not.toHaveBeenCalled();
  });

  it('keeps the way it began when the main pointer changes while loading (a tablet and its trackpad)', async () => {
    expect((await load('coarse', 'fine')).compiled).toHaveBeenCalledTimes(1);
    expect((await load('fine', 'coarse')).compiled).not.toHaveBeenCalled();
  });
});

describe('the environment map', () => {
  function withEnvironment(compile = slowCompile()) {
    const rig = warmupRig(compile.compile);
    const sky = rig.mesh('sky');
    const drawn: Vector3[] = [];
    const inside = rig.inside;
    inside.sky = Object.assign(sky, {
      material: Object.assign(sky.material, {
        uniforms: { hazeColor: { value: new Color() }, sunDisc: { value: 1 } },
      }),
    });
    inside.sun = { color: new Color(), intensity: 1 };
    inside.pmrem = {
      fromScene: () => (rig.draw(sky), drawn.push(sky.position.clone()), { texture: {}, dispose: () => {} }),
      dispose: () => {},
    };
    rig.world.scene.add(sky);
    return { rig, sky, drawn, renderEnvironment: () => (inside.renderEnvironment as () => void).call(rig.world) };
  }

  it('is not drawn again once the world is disposed', async () => {
    const slow = slowCompile();
    const { rig, drawn, renderEnvironment } = withEnvironment(slow);
    renderEnvironment();
    rig.world.dispose();
    slow.finish();
    await vi.advanceTimersByTimeAsync(10);
    expect(drawn.length).toBe(1);
  });

  it('leaves the sky where it stood', async () => {
    const slow = slowCompile();
    const { rig, sky, drawn, renderEnvironment } = withEnvironment(slow);
    renderEnvironment();
    sky.position.set(40_000, 1200, 40_000); // update(): around the camera
    slow.finish();
    await vi.advanceTimersByTimeAsync(10);
    expect(drawn.length).toBe(2);
    expect(sky.position.toArray()).toEqual([40_000, 1200, 40_000]);
    expect(sky.parent).toBe(rig.world.scene);
  });

  it('reports a failed deferred drawing to prewarm once, not as an unhandled rejection', async () => {
    const slow = slowCompile();
    const { rig, renderEnvironment } = withEnvironment(slow);
    renderEnvironment();
    (rig.inside.pmrem as { fromScene(): void }).fromScene = () => {
      throw new Error('PMREM redraw failed');
    };
    slow.finish();
    await vi.advanceTimersByTimeAsync(10);
    await expect(rig.inside.envBuilt).resolves.toBeUndefined();
    await expect(rig.world.prewarm(rig.camera)).rejects.toThrow('PMREM redraw failed');
    await expect(rig.world.prewarm(rig.camera)).resolves.toBeUndefined();
  });
});

describe('the painted ground', () => {
  it('keeps its plan when its first paint found nothing to paint, and paints on', async () => {
    const rig = warmupRig();
    const ground = rig.mesh('paint');
    const strips = [false, false, true, true]; // the first two strips lie beyond the terrain
    let next = 0;
    let resets = 0;
    const painted = {
      get idle() {
        return next >= strips.length;
      },
      update: () => {
        if (strips[next++]) rig.draw(ground);
      },
      reset: () => void (resets++, (next = 0)),
    };
    rig.inside.terrainMaterial = { painted };
    rig.inside.lastCamera = rig.camera;
    await rig.world.whenReady();
    expect(resets).toBe(1); // once, after the paint that asked for the pipeline
    expect(painted.idle).toBe(true);
    expect(rig.draws.filter((d) => d === 'paint').length).toBe(2);
  });
});

it('prewarm paints the ground whole, also when every pipeline was built before it', async () => {
  const rig = warmupRig();
  const ground = rig.mesh('paint');
  rig.draw(rig.output); // the loading frames built both
  rig.draw(ground);
  let due = 5; // strips a frame's budget would take five frames for
  const painted = {
    get idle() {
      return due === 0;
    },
    update: (_r: unknown, _c: unknown, _g: unknown, budget?: number) => {
      rig.draw(ground);
      due = budget === Infinity ? 0 : Math.max(0, due - 1);
    },
    reset: () => {},
  };
  rig.inside.terrainMaterial = { painted };
  rig.inside.paintWarm = true;
  await rig.world.prewarm(rig.camera);
  expect(painted.idle).toBe(true);
});

describe('pipelinesBuilt', () => {
  it('ends the wait for a pipeline released while it compiles, without polling', async () => {
    const slow = slowCompile();
    const rig = warmupRig(slow.compile);
    const box = rig.mesh('box');
    void drawWarming(rig.renderer as never, () => rig.draw(box));
    let done = false;
    void pipelinesBuilt(rig.renderer as never).then(() => (done = true));
    await vi.advanceTimersByTimeAsync(1000);
    expect(done).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
    rig.release(box);
    await vi.advanceTimersByTimeAsync(0);
    expect(done).toBe(true);
    expect(Object.prototype.hasOwnProperty.call(rig.pipelines, '_releasePipeline')).toBe(false); // three's own again
  });
});
