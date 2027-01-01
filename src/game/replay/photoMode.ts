/**
 * Photo mode, from the pause card in a flight and from the replay: the world stands still, the HUD
 * goes, and a camera of the player's own orbits or flies near one aircraft, with a field of view
 * and a roll. "Save picture" downloads a PNG of the drawn picture alone at the screen's full
 * resolution. Leaving hands control back with nothing in the world changed.
 *
 * It can't help a pilot spot the enemy: from a flight the camera stays within LIVE_REACH_M of
 * his own aircraft and no narrower than LIVE_MIN_FOV (the views he has anyway show as much), no
 * labels are drawn, and no time passes.
 */
import type { Camera } from 'three';
import type { WorldQuery, WorldRenderer } from '../../core/interfaces';
import type { AircraftEntity } from '../../core/types';
import { h } from '../../ui/dom';
import { createNav, type Nav } from '../../ui/nav';
import { noInput, ReplayCameras, type ReplayView } from './replayCameras';
import { ReplayInput } from './replayInput';
import { savePicture } from './savePicture';
import '../../ui/hud/hud.css';

/** From a live flight: how far from his aircraft the camera may go, and the narrowest lens. */
export const LIVE_REACH_M = 80;
export const LIVE_MIN_FOV = 45;

export interface PhotoScene {
  readonly renderer: WorldRenderer;
  readonly world: WorldQuery;
  readonly canvas: HTMLCanvasElement;
  /** The aircraft the camera stays near. */
  readonly focus: AircraftEntity;
  /** Where the picture starts from: the view the player was looking at. */
  readonly from: Camera;
  readonly fov: number;
  readonly near: number;
  readonly far: number;
  /** From a flight (LIVE_REACH_M, LIVE_MIN_FOV) or from the replay. */
  readonly live: boolean;
  /** The controller the menus follow. */
  pad(): Gamepad | null;
  /** Whether the controller counts at all (Options → Controls). */
  gamepadEnabled(): boolean;
  /** Draw the still world once through this camera (what the host draws every frame). */
  draw(camera: Camera): void;
}

export class PhotoMode {
  readonly cameras: ReplayCameras;
  private readonly input: ReplayInput;
  private readonly cameraInput = noInput();
  private readonly panel: HTMLElement;
  private readonly nav: Nav;
  private roll = 0;
  private fov: number;
  private readonly minFov: number;
  private readonly rollInput: HTMLInputElement;
  private readonly fovInput: HTMLInputElement;
  private readonly viewButtons: HTMLButtonElement[] = [];
  private saving = false;

  constructor(
    host: HTMLElement,
    private readonly scene: PhotoScene,
    private readonly onLeave: () => void,
  ) {
    const s = scene;
    this.minFov = s.live ? LIVE_MIN_FOV : 15;
    this.fov = Math.max(this.minFov, s.fov);
    this.cameras = new ReplayCameras(this.fov, s.canvas.clientWidth / Math.max(1, s.canvas.clientHeight), s.near, s.far);
    this.cameras.maxDistance = s.live ? LIVE_REACH_M : 2000;
    this.cameras.confined = true;
    this.cameras.orbitFrom(s.from.position, s.focus);
    this.input = new ReplayInput({
      surface: s.canvas,
      pad: () => (s.gamepadEnabled() ? s.pad() : null),
      onButton: (b) => b === 'y' && this.toggleView(),
    });
    this.input.attach();
    this.fovInput = this.slider('Field of view', this.minFov, 100, this.fov, (v) => (this.fov = v));
    this.rollInput = this.slider('Roll', -45, 45, 0, (v) => (this.roll = v));
    this.panel = this.buildPanel();
    host.append(this.panel);
    this.nav = createNav({
      scope: () => this.panel,
      onBack: () => this.leave(),
      onTab: () => this.toggleView(),
      gamepadEnabled: s.gamepadEnabled,
    });
    this.nav.setActive(true);
    requestAnimationFrame(() => this.nav.focusFirst(this.panel.querySelector<HTMLElement>('[data-photo="save"]')));
  }

  /** One frame: move the camera by the player's input and draw the still world. */
  frame(dt: number): Camera {
    const { scene } = this;
    this.input.read(dt, this.cameraInput);
    if (this.input.roll) this.setRoll(this.roll + this.input.roll);
    this.cameras.update(dt, scene.focus, scene.world, scene.focus.state.position, this.cameraInput);
    const cam = this.cameras.camera;
    cam.rotateZ((-this.roll * Math.PI) / 180);
    if (cam.fov !== this.fov) {
      cam.fov = this.fov;
      cam.updateProjectionMatrix();
    }
    cam.updateMatrixWorld(true);
    return cam;
  }

  setAspect(aspect: number): void {
    this.cameras.setAspect(aspect);
  }

  dispose(): void {
    this.input.detach();
    this.nav.dispose();
    this.panel.remove();
  }

  private leave(): void {
    this.onLeave();
  }

  private toggleView(): void {
    this.setView(this.cameras.view === 'orbit' ? 'free' : 'orbit');
  }

  private setView(view: ReplayView): void {
    this.cameras.setView(view);
    for (const b of this.viewButtons) b.setAttribute('aria-pressed', String(b.dataset.view === view));
  }

  private setRoll(v: number): void {
    this.roll = Math.max(-45, Math.min(45, v));
    this.rollInput.value = String(Math.round(this.roll));
  }

  private async save(button: HTMLButtonElement): Promise<void> {
    if (this.saving) return;
    this.saving = true;
    button.disabled = true;
    try {
      const { renderer, canvas } = this.scene;
      const cam = this.cameras.camera;
      await savePicture(canvas, renderer, (aspect) => {
        cam.aspect = aspect;
        cam.updateProjectionMatrix();
        this.scene.draw(cam);
      });
      this.setAspect(canvas.clientWidth / Math.max(1, canvas.clientHeight));
    } catch (e) {
      console.error('[photo] save failed', e);
    } finally {
      this.saving = false;
      button.disabled = false;
      button.focus();
    }
  }

  private slider(label: string, min: number, max: number, value: number, onChange: (v: number) => void): HTMLInputElement {
    return h('input', {
      type: 'range',
      min: String(min),
      max: String(max),
      step: '1',
      value: String(Math.round(value)),
      'aria-label': label,
      onInput: (e: Event) => onChange(Number((e.target as HTMLInputElement).value)),
    });
  }

  private buildPanel(): HTMLElement {
    const view = (v: ReplayView, label: string) => {
      const b = h(
        'button',
        { type: 'button', dataset: { view: v }, 'aria-pressed': String(v === 'orbit'), onClick: () => this.setView(v) },
        label,
      );
      this.viewButtons.push(b);
      return b;
    };
    const save: HTMLButtonElement = h(
      'button',
      { type: 'button', class: 'primary', dataset: { photo: 'save' }, onClick: () => void this.save(save) },
      'Save picture',
    );
    return h(
      'div',
      { class: 'hud-card rb-photo', role: 'dialog', 'aria-label': 'Photo mode', dataset: { testid: 'photo-mode' } },
      h('h2', null, 'Photo mode'),
      h('div', { class: 'row rb-photo-views', role: 'group', 'aria-label': 'Camera' }, view('orbit', 'Orbit'), view('free', 'Free')),
      h('label', { class: 'rb-photo-field' }, h('span', null, 'Field of view'), this.fovInput),
      h('label', { class: 'rb-photo-field' }, h('span', null, 'Roll'), this.rollInput),
      h('div', { class: 'menu' }, save, h('button', { type: 'button', dataset: { photo: 'back' }, onClick: () => this.leave() }, 'Back')),
      h('p', { class: 'rb-photo-hint' }, 'Drag to turn · wheel to zoom · W A S D, R F to fly · Q E to roll'),
    );
  }
}
