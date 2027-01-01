/**
 * Watching a flight again: the tape drives the same world renderer, aircraft visuals, effects and
 * sounds the flight had, through the interfaces they already have, with the replay's cameras, its
 * bar and photo mode. Nothing is simulated again. Resolves when the player leaves.
 */
import type { Camera } from 'three';
import type { AudioEngine, WorldQuery, WorldRenderer } from '../../core/interfaces';
import type { AircraftEntity, GameSettings } from '../../core/types';
import { connectedPad } from '../../ui/gamepad';
import { createNav, type Nav } from '../../ui/nav';
import { getActiveFlight, setActiveFlight } from '../activeFlight';
import { getActiveDefense } from '../activeDefense';
import { FlightAudio } from '../flightAudio';
import type { GameModules } from '../moduleTypes';
import { tapeMarks } from './marks';
import { PhotoMode } from './photoMode';
import { ReplayBar, SPEEDS } from './replayBar';
import { noInput, REPLAY_VIEWS, ReplayCameras, type ReplayView } from './replayCameras';
import { ReplayInput } from './replayInput';
import { ReplayScene } from './replayScene';
import { replayWorld } from './replayWorld';
import type { FlightTape } from './tape';
import { TapePlayer } from './tapePlayer';
import { replayKey } from './replayKeys';
import './replay.css';

const MAX_FRAME_DT = 0.1;

declare global {
  interface Window {
    __rb2Replay?: ReplayDebug;
  }
}

/** Test and QA hooks (window.__rb2.replay). */
export interface ReplayDebug {
  readonly time: number;
  readonly start: number;
  readonly end: number;
  readonly playing: boolean;
  readonly view: ReplayView;
  readonly focusId: number | null;
  readonly photo: boolean;
  readonly frames: number;
  seek(t: number): Promise<void>;
}

export class ReplaySession {
  private readonly player: TapePlayer;
  private readonly world: WorldQuery;
  private readonly audio: FlightAudio;
  private root!: HTMLDivElement;
  private canvas!: HTMLCanvasElement;
  private renderer!: WorldRenderer;
  private scene!: ReplayScene;
  private cameras!: ReplayCameras;
  private input!: ReplayInput;
  private bar!: ReplayBar;
  private nav!: Nav;
  private photo: PhotoMode | null = null;
  private readonly cameraInput = noInput();
  private focusIndex = 0;
  private playing = true;
  private speed = 1;
  private busy = false;
  private frames = 0;
  private raf = 0;
  private lastT = 0;
  private done = false;
  /** The engines are sounding (audio.update ran since the last silence). */
  private sounding = false;
  /** A jump asked for while a jump back was being put right: the last one wins. */
  private pendingSeek: number | null = null;
  private resolve!: () => void;
  private reject!: (e: unknown) => void;

  constructor(
    private readonly modules: GameModules,
    audio: AudioEngine,
    private readonly tape: FlightTape,
    private readonly settings: GameSettings,
    private readonly container: HTMLElement,
  ) {
    this.player = new TapePlayer(tape);
    this.world = replayWorld(this.player);
    this.audio = new FlightAudio(audio);
    const id = tape.cast.playerId;
    this.focusIndex = Math.max(
      0,
      this.player.aircraft.findIndex((a) => a.id === id),
    );
  }

  run(): Promise<void> {
    if (getActiveFlight() || getActiveDefense()) return Promise.reject(new Error('A combat session is active'));
    return new Promise<void>((resolve, reject) => {
      this.resolve = resolve;
      this.reject = reject;
      // Registered as the flight in progress, so error recovery (app.restart) ends it too.
      setActiveFlight(this);
      this.setup().catch((e) => this.fail(e));
    });
  }

  /** Stop the replay with an error (abortActiveFlight): it tears down and run() rejects. */
  abort(e: unknown): void {
    this.fail(e);
  }

  private fail(e: unknown): void {
    if (this.done) return;
    console.error('[replay] failed', e);
    this.teardown();
    this.reject(e);
  }

  /** Whether the controller counts (Options → Controls). */
  private readonly pad = (): Gamepad | null => (this.settings.controls.gamepadEnabled ? connectedPad() : null);
  private readonly gamepadEnabled = (): boolean => this.settings.controls.gamepadEnabled;

  private get focus(): AircraftEntity {
    return this.player.aircraft[this.focusIndex];
  }

  private async setup(): Promise<void> {
    this.mount();
    const { modules, settings, tape } = this;
    const mission = tape.cast.mission;
    // A replay left while the renderer starts releases it here: teardown() ran before there was one to release.
    const renderer = await modules.createWorldRenderer(this.canvas, { quality: settings.graphics, date: mission.date });
    if (this.done) {
      renderer.dispose();
      return;
    }
    this.renderer = renderer;
    renderer.onDeviceLost = () => this.fail(new Error('The graphics device was lost.'));
    this.renderer.setEnvironment(mission.date, mission.timeOfDay, mission.weather);
    this.scene = new ReplayScene(modules, this.renderer, this.player, settings.graphics);
    await this.scene.load();
    if (this.done) return;
    this.cameras = new ReplayCameras(settings.fov, 1, this.renderer.near ?? 0.2, this.renderer.far ?? 60000);
    this.input = new ReplayInput({ surface: this.canvas, pad: this.pad, onButton: (b) => this.padButton(b) });
    this.input.attach();
    this.buildBar();
    window.addEventListener('resize', this.onResize);
    window.addEventListener('keydown', this.onKey);
    document.addEventListener('visibilitychange', this.onVisibility);
    this.resize();
    this.player.seek(tape.startTime);
    await this.warmUp();
    if (this.done) return;
    this.root.querySelector('.rb-replay-loading')?.remove();
    window.__rb2Replay = this.debugHandle();
    this.lastT = performance.now();
    this.raf = requestAnimationFrame(this.frame);
  }

  private mount(): void {
    this.root = document.createElement('div');
    this.root.className = 'rb-flight rb-replay-root';
    this.root.dataset.session = 'replay';
    this.root.style.cssText = 'position:absolute;inset:0;overflow:hidden;background:#000';
    this.canvas = document.createElement('canvas');
    this.canvas.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;display:block;outline:none;touch-action:none';
    this.canvas.tabIndex = 0;
    this.canvas.setAttribute('aria-label', 'Replay of the flight');
    const loading = document.createElement('div');
    loading.className = 'rb-replay-loading';
    loading.textContent = 'Winding the film…';
    this.root.append(this.canvas, loading);
    this.container.append(this.root);
  }

  private buildBar(): void {
    this.bar = new ReplayBar(this.tape.startTime, this.tape.endTime, tapeMarks(this.tape), {
      toggle: () => this.toggle(),
      jump: (s) => void this.seek(this.player.time + s),
      speed: (x) => (this.speed = x),
      seek: (t) => void this.seek(t),
      view: (v) => this.cameras.setView(v),
      focus: (d) => this.cycleFocus(d),
      photo: () => this.openPhoto(),
      leave: () => this.leave(),
    });
    this.root.append(this.bar.el);
    this.nav = createNav({
      scope: () => (this.photo ? null : this.bar.el),
      onBack: () => this.leave(),
      onTab: (d) => this.cycleFocus(d),
      gamepadEnabled: this.gamepadEnabled,
    });
    this.nav.setActive(true);
    requestAnimationFrame(() => this.nav.focusFirst(this.bar.el.querySelector<HTMLElement>('[data-replay="play"]')));
  }

  /** Stream the ground around the start behind the loading card, as a flight does (at most 12 s). */
  private async warmUp(): Promise<void> {
    const r = this.renderer;
    const cam = this.cameras.camera;
    this.scene.sync(0, null);
    this.cameras.update(0, this.focus, this.world, this.eye(), this.cameraInput);
    if (!r.whenReady) return;
    let ready = false;
    void r.whenReady().then(() => (ready = true));
    const deadline = performance.now() + 12000;
    while (!ready && !this.done && performance.now() < deadline) {
      r.update(0, cam, this.world, [], []);
      r.render(cam);
      await new Promise((res) => requestAnimationFrame(res));
    }
    if (!this.done) await r.prewarm?.(cam);
  }

  private debugHandle(): ReplayDebug {
    const self = this;
    return {
      get time() {
        return self.player.time;
      },
      start: this.tape.startTime,
      end: this.tape.endTime,
      get playing() {
        return self.playing;
      },
      get view() {
        return self.cameras.view;
      },
      get focusId() {
        return self.focus?.id ?? null;
      },
      get photo() {
        return self.photo !== null;
      },
      get frames() {
        return self.frames;
      },
      seek: (t) => self.seek(t),
    };
  }

  private eye() {
    return this.scene.visuals.get(this.focus.id)?.eyePoint ?? this.focus.state.position.clone().set(0, 1, 0);
  }

  private toggle(): void {
    if (this.player.time >= this.tape.endTime - 1e-3) void this.seek(this.tape.startTime);
    this.playing = !this.playing;
    if (this.playing) this.audio.resume();
    else this.audio.pause();
  }

  /** Jump to `t`. A jump that fails ends the replay with a note, as a failing frame does. */
  private async seek(t: number): Promise<void> {
    try {
      await this.jump(t);
    } catch (e) {
      this.fail(e);
    }
  }

  /** The scene is put right after a jump either way (replayScene.ts `afterJump`): nothing of the time left stays. */
  private async jump(t: number): Promise<void> {
    if (this.busy) {
      this.pendingSeek = t;
      return;
    }
    // A jump to the time shown (L at the end of the film) is none: clearing would take the flames away for nothing.
    if (Math.min(this.tape.endTime, Math.max(this.tape.startTime, t)) === this.player.time) return;
    this.silence(); // or a burst on its way is heard at the new time, even before it happens
    const back = t < this.player.time;
    this.player.seek(t);
    this.busy = true;
    try {
      await this.scene.afterJump(back);
    } finally {
      this.busy = false;
    }
    const next = this.pendingSeek;
    this.pendingSeek = null;
    if (next !== null && !this.done) await this.jump(next);
  }

  private cycleFocus(dir: -1 | 1): void {
    const list = this.player.aircraft;
    for (let k = 1; k <= list.length; k++) {
      const i = (this.focusIndex + dir * k + list.length * k) % list.length;
      if (this.player.present.includes(list[i])) {
        this.focusIndex = i;
        this.cameras.refocus();
        return;
      }
    }
  }

  private setView(v: ReplayView): void {
    this.cameras.setView(v);
  }

  private padButton(b: 'x' | 'y'): void {
    if (this.photo) return;
    if (b === 'x') this.toggle();
    else this.setView(REPLAY_VIEWS[(REPLAY_VIEWS.indexOf(this.cameras.view) + 1) % REPLAY_VIEWS.length]);
  }

  private readonly onKey = (e: KeyboardEvent): void => {
    if (this.photo || e.repeat) return;
    const action = replayKey(e, document.activeElement === this.canvas);
    if (!action) return;
    e.preventDefault();
    if (action === 'toggle') this.toggle();
    else if (action === 'back') void this.seek(this.player.time - 10);
    else if (action === 'forward') void this.seek(this.player.time + 10);
    else if (action === 'slower' || action === 'faster') this.stepSpeed(action === 'faster' ? 1 : -1);
    else if (action === 'next' || action === 'previous') this.cycleFocus(action === 'next' ? 1 : -1);
    else if (action === 'photo') this.openPhoto();
    else this.setView(action);
  };

  private stepSpeed(dir: 1 | -1): void {
    const i = SPEEDS.indexOf(this.speed as (typeof SPEEDS)[number]);
    this.speed = SPEEDS[Math.max(0, Math.min(SPEEDS.length - 1, i + dir))];
  }

  private openPhoto(): void {
    if (this.photo || this.done) return;
    this.scene.sync(0, null);
    this.bar.el.hidden = true;
    this.silence();
    // Photo mode has its own input: the replay's must not gather the same drag meanwhile.
    this.input.detach();
    this.photo = new PhotoMode(
      this.root,
      {
        renderer: this.renderer,
        world: this.world,
        canvas: this.canvas,
        focus: this.focus,
        from: this.cameras.camera,
        fov: this.cameras.camera.fov,
        near: this.cameras.camera.near,
        far: this.cameras.camera.far,
        live: false,
        pad: this.pad,
        gamepadEnabled: this.gamepadEnabled,
        draw: (cam) => this.draw(cam, 0),
      },
      () => this.closePhoto(),
    );
  }

  private closePhoto(): void {
    const photo = this.photo;
    this.photo = null;
    photo?.dispose();
    if (this.done) return;
    this.input.attach();
    this.bar.el.hidden = false;
    if (this.playing) this.audio.resume();
    this.nav.focusFirst(this.bar.el.querySelector<HTMLElement>('[data-replay="photo"]'));
  }

  private readonly frame = (now: number): void => {
    if (this.done) return;
    try {
      this.tick(Math.min(MAX_FRAME_DT, Math.max(0, (now - this.lastT) / 1000)));
    } catch (e) {
      // As a flight does: the replay ends, and the player is back at the screen he came from.
      this.fail(e);
      return;
    }
    this.lastT = now;
    this.raf = requestAnimationFrame(this.frame);
  };

  private tick(dt: number): void {
    this.frames++;
    if (this.photo) {
      this.draw(this.photo.frame(dt), 0);
      return;
    }
    const moving = this.playing && !this.busy;
    const step = moving ? dt * this.speed : 0;
    if (moving) {
      this.player.advance(this.player.time + step, (e) => {
        this.renderer.handleEvent(e);
        this.audio.handleEvent(e, this.cameras.camera.position);
      });
      if (this.player.time >= this.tape.endTime) this.playing = false;
    }
    if (!this.player.present.includes(this.focus)) this.cycleFocus(1);
    this.scene.sync(step, this.cameras.inside(this.focus) ? this.focus.id : null);
    this.input.read(dt, this.cameraInput);
    this.cameras.update(dt, this.focus, this.world, this.eye(), this.cameraInput);
    this.draw(this.cameras.camera, step);
    // Sound only while the film runs: paused, finished or jumping back, it is silent.
    if (step > 0) {
      this.audio.update(this.cameras.camera, this.focus, this.world, step, this.cameras.view === 'cockpit');
      this.audio.updateBullets(this.player.tracers.bullets);
      this.sounding = true;
    } else this.silence();
    this.bar.update({
      time: this.player.time,
      playing: this.playing,
      speed: this.speed,
      view: this.cameras.view,
      focusName: `${this.focus.callsign} · ${this.focus.spec.shortName}`,
    });
  }

  private draw(cam: Camera, dt: number): void {
    // Paused or in photo mode the camera still moves while time stands still.
    this.renderer.update(dt, cam, this.world, this.player.tracers.bullets, this.player.bombTrack.bombs, dt === 0);
    this.renderer.render(cam);
  }

  private silence(): void {
    if (!this.sounding) return;
    this.sounding = false;
    this.audio.pause();
  }

  private readonly onResize = (): void => this.resize();

  private resize(): void {
    const w = this.root.clientWidth || window.innerWidth;
    const hgt = this.root.clientHeight || window.innerHeight;
    this.renderer.resize(w, hgt);
    this.cameras.setAspect(w / Math.max(1, hgt));
    this.photo?.setAspect(w / Math.max(1, hgt));
  }

  private readonly onVisibility = (): void => {
    if (document.hidden && this.playing) this.toggle();
    this.lastT = performance.now();
  };

  private leave(): void {
    if (this.photo) {
      this.closePhoto();
      return;
    }
    if (this.done) return;
    this.teardown();
    this.resolve();
  }

  private teardown(): void {
    this.done = true;
    if (getActiveFlight() === this) setActiveFlight(null);
    cancelAnimationFrame(this.raf);
    window.removeEventListener('resize', this.onResize);
    window.removeEventListener('keydown', this.onKey);
    document.removeEventListener('visibilitychange', this.onVisibility);
    const step = (label: string, fn: () => void) => {
      try {
        fn();
      } catch (e) {
        console.error(`[replay] teardown: ${label} failed`, e);
      }
    };
    step('photo', () => this.photo?.dispose());
    step('input', () => this.input?.detach());
    step('nav', () => this.nav?.dispose());
    step('audio', () => this.audio.stop());
    step('renderer', () => this.renderer?.dispose());
    step('scene', () => this.scene?.dispose());
    step('root', () => this.root?.remove());
    delete window.__rb2Replay;
  }
}
