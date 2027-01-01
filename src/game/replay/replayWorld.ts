/**
 * The world as a replay shows it: the same `WorldQuery` the flight gave the renderer, the audio
 * and the cameras, over the tape player's entities at the time shown. The ground, the front and
 * the flights don't change in flight, so they come from the flight's own world; the clouds move
 * with the replay's clock.
 */
import type { Vector3 } from 'three';
import type { WorldQuery } from '../../core/interfaces';
import type { AircraftEntity, Entity } from '../../core/types';
import { CloudField } from '../../world/clouds';
import type { TapePlayer } from './tapePlayer';

export function replayWorld(player: TapePlayer): WorldQuery {
  const { cast } = player.tape;
  const base = cast.world;
  const byId = new Map<number, Entity>();
  for (const a of player.aircraft) byId.set(a.id, a);
  for (const b of player.balloons) byId.set(b.id, b);
  for (const g of player.groundTargets) byId.set(g.id, g);
  const clouds = new CloudField(cast.mission.weather);
  const world: WorldQuery = {
    get time() {
      return player.time;
    },
    date: base.date,
    get aircraft(): readonly AircraftEntity[] {
      return player.present;
    },
    balloons: player.balloons,
    groundTargets: player.groundTargets,
    env: base.env,
    sunDirection: base.sunDirection,
    weather: base.weather,
    getEntity: (id) => byId.get(id),
    groundHeightAt: (x, z) => base.groundHeightAt(x, z),
    sideOfFrontAt: (x, z) => base.sideOfFrontAt(x, z),
    getFlight: (id) => base.getFlight(id),
    cloudDensityAt: (x, y, z) => clouds.densityAt(x, y, z, player.time),
    cloudTransmittance: (a: Vector3, b: Vector3) => clouds.transmittance(a.x, a.y, a.z, b.x, b.y, b.z, player.time),
    nearestCloud: (p, maxR) => {
      const c = clouds.nearestCloud(p.x, p.y, p.z, player.time, maxR);
      return c ? { position: p.clone().set(c.x, c.y, c.z), radius: c.radius } : null;
    },
  };
  return world;
}
