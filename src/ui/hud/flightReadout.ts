/** Speed, height, revs, load, throttle and fuel: the readout strip, and the round gauges of the outside views. */
import { h, setChildren } from '../dom';
import { altitudeLabel, altitudeValue, headingDegrees, speedLabel, speedValue, type UnitPrefs } from '../format';
import { live, liveBar, liveClass, liveText } from '../live';
import { compass, dial } from './gauges';
import type { Instrument } from './instrument';

/** The round gauges: their dials are painted for one unit system and engine. */
function createGauges(metric: boolean, maxRpm: number) {
  const rpmMax = Math.ceil((maxRpm * 1.2) / 200) * 200;
  const step = rpmMax > 1000 ? 400 : 200;
  const nums: number[] = [];
  for (let v = 0; v <= rpmMax; v += step) nums.push(v);
  return {
    speed: metric
      ? dial({ label: 'Speed', unit: 'km/h', max: 250, numerals: [50, 100, 150, 200, 250], minorStep: 10 })
      : dial({ label: 'Air speed', unit: 'm.p.h.', max: 160, numerals: [40, 80, 120, 160], minorStep: 10 }),
    altitude: metric
      ? dial({
          label: 'Höhe',
          unit: 'km',
          max: 7000,
          numerals: [0, 1000, 2000, 3000, 4000, 5000, 6000, 7000],
          fmt: (v) => String(v / 1000),
          minorStep: 250,
        })
      : dial({
          label: 'Altitude',
          unit: '× 1000 ft',
          max: 20000,
          numerals: [0, 5000, 10000, 15000, 20000],
          fmt: (v) => String(v / 1000),
          minorStep: 1000,
        }),
    rpm: dial({
      label: 'R.P.M.',
      unit: '× 100',
      max: rpmMax,
      numerals: nums,
      fmt: (v) => String(v / 100),
      minorStep: 100,
      redline: maxRpm * 1.05,
    }),
    compass: compass(),
    fuel: dial({
      label: 'Fuel',
      max: 1,
      numerals: [0, 0.5, 1],
      fmt: (v) => (v === 0 ? 'E' : v === 1 ? 'F' : '½'),
      minorStep: 0.125,
      sweep: 180,
      small: true,
    }),
  };
}

export function createFlightReadout(): Instrument {
  const ro_spd = h('span', { class: 'v' });
  const ro_alt = h('span', { class: 'v' });
  const ro_rpm = h('span', { class: 'v' });
  const ro_g = h('span', { class: 'v' });
  const throttleFill = h('div');
  const blipTag = h('span', { class: 'k blip hidden' }, 'BLIP');
  const r = (k: string, v: HTMLElement) => h('div', { class: 'r' }, h('span', { class: 'k' }, k), v);
  const spdKey = h('span', { class: 'k' }, 'SPEED');
  const altKey = h('span', { class: 'k' }, 'ALT');
  const readout = h(
    'div',
    { class: 'hud-readout' },
    h('div', { class: 'r' }, spdKey, ro_spd),
    h('div', { class: 'r' }, altKey, ro_alt),
    h('div', { class: 'r' }, h('span', { class: 'k' }, 'THR'), h('div', { class: 'hud-throttle' }, throttleFill), blipTag),
    r('RPM', ro_rpm),
    r('G', ro_g),
  );
  const setSpeed = liveText(ro_spd);
  const setAltitude = live((height: number) => {
    ro_alt.textContent = height.toLocaleString('en-GB');
  });
  const setRpm = liveText(ro_rpm);
  const setG = liveText(ro_g);
  const setThrottle = liveBar(throttleFill, 'height');
  const hideBlip = liveClass(blipTag, 'hidden');

  const cluster = h('div', { class: 'hud-cluster hidden' });
  const hideCluster = liveClass(cluster, 'hidden');
  let gauges!: ReturnType<typeof createGauges>;
  const setUnits = live((system: UnitPrefs['system'], speed: UnitPrefs['speed'], maxRpm: number) => {
    spdKey.textContent = `SPEED ${speedLabel(speed).toUpperCase()}`;
    altKey.textContent = `ALT ${altitudeLabel(system).toUpperCase()}`;
    gauges = createGauges(system === 'metric', maxRpm);
    setChildren(
      cluster,
      h('div', { class: 'panel' }, gauges.speed.el, gauges.altitude.el, gauges.rpm.el),
      h('div', { class: 'panel' }, gauges.compass.el, gauges.fuel.el),
    );
  });

  return {
    elements: [cluster, readout],
    update(v, { units }) {
      setUnits(units.system, units.speed, v.maxRpm);
      const step = units.system === 'metric' ? 10 : 50;
      setSpeed(Math.round(speedValue(v.airspeed, units.speed)));
      setAltitude(Math.round(altitudeValue(v.altitude, units.system) / step) * step);
      setRpm(Math.round(v.rpm / 10) * 10);
      setG(v.gLoad.toFixed(1));
      setThrottle(Math.round(v.throttle * 100));
      hideBlip(!v.blip);

      hideCluster(!v.showInstruments);
      if (v.showInstruments) {
        gauges.speed.set(speedValue(v.airspeed, units.speed));
        gauges.altitude.set(altitudeValue(v.altitude, units.system));
        gauges.rpm.set(v.rpm);
        gauges.compass.set(headingDegrees(v.heading));
        gauges.fuel.set(v.fuelCapacityL > 0 ? v.fuelL / v.fuelCapacityL : 0);
      }
    },
  };
}
