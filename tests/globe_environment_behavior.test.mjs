import assert from "node:assert/strict";
import test from "node:test";
import { createGlobeClock, readGlobeBookmark, sunDirection, waterMotionVisible } from "../js/core/globe/globe_environment.js";
import { stormCells } from "../js/core/globe/globe_circulation.js";
import { auroraInView } from "../js/core/globe/globe_aurora.js";
import { createGlobeCamera } from "../js/core/globe/globe_camera.js";

const winter = new Date("1962-01-01T12:00:00Z");
const summer = new Date("2024-06-21T05:26:00Z");

test("the three storm tracks stay on the globe and restart only while dormant", () => {
  const first = stormCells(0);
  assert.deepEqual(stormCells(0), first);
  const points = new Float32Array(12);
  const relocated = new Set();
  let previous = first;
  for (let sec = 1; sec <= 480; sec++) {
    assert.equal(stormCells(sec, points), points);
    for (const i of [0,4,8]) {
      const [x,y,z,strength] = points.slice(i,i + 4);
      assert.ok(Math.abs(Math.hypot(x,y,z) - 1) < 1e-6);
      assert.ok(strength >= 0 && strength <= 1);
      const distance = Math.hypot(x - previous[i], y - previous[i+1], z - previous[i+2]);
      if (distance > .025) {
        assert.equal(strength + previous[i+3], 0);
        relocated.add(i);
      }
      if (sec === 1) assert.ok(distance > .001 && strength > .65);
    }
    previous = points.slice();
  }
  assert.equal(relocated.size, 3);
});

test("sky speed affects clouds and aurora independently of waves, including after resuming", () => {
  const clock = createGlobeClock({}, false);
  const frame = time => {
    const { seconds, cloudSeconds, auroraSeconds } = clock.advance(time, winter);
    return [seconds,cloudSeconds,auroraSeconds];
  };
  clock.update({ skySpeed: 2 });
  frame(0);
  assert.deepEqual(frame(1000), [1,2,2]);
  clock.update({ clouds: false });
  frame(2000);
  assert.deepEqual(frame(3000), [2,2,4]);
  clock.update({ clouds: true, cloudMotion: false });
  frame(4000);
  assert.deepEqual(frame(5000), [3,2,4]);
  clock.update({ cloudMotion: true, aurora: 0, motion: false, skySpeed: .5 });
  frame(6000);
  clock.suspend();
  frame(100000);
  assert.deepEqual(frame(102000), [3,3,4]);
  assert.equal(createGlobeClock({},true).settings.cloudMotion,false);
});

test("a night oval is visible in both hemispheres, daytime and tropical close-ups can sleep", () => {
  const axes = where => createGlobeCamera(where).writeMatrix(new Float32Array(9));
  assert.equal(auroraInView(axes([-87,57]),-.6,.12,true),true);
  assert.equal(auroraInView(axes([108,-57]),-.6,.12,true),true);
  assert.equal(auroraInView(axes([18,-2]),-.6,.04,true),false);
  assert.equal(auroraInView(axes([-87,57]),.9,.1,false),false);
  assert.equal(auroraInView(axes([0,0]),.12,1.5,false),true);
});

test("waves keep a tilted night coast moving only while a reflection can be seen", () => {
  const { settings } = createGlobeClock({}, false);
  const midnight = (patch, zoom = 42, terrain = true) =>
    waterMotionVisible({ ...settings, ...patch }, -.9, .05, zoom, terrain);
  assert.equal(midnight({ clouds: false }), true);
  for (const patch of [{ ocean: false }, { motion: false }, { lights: false },
    { lightBrightness: 0 }, { coastalReflection: 0 }]) {
    assert.equal(midnight(patch), false);
  }
  assert.equal(midnight({}, 4), false);
  assert.equal(midnight({}, 24, false), false);
  assert.equal(waterMotionVisible({ ...settings, lights: false }, .5, .05, 42, true), true);
  assert.equal(waterMotionVisible(settings, .99, .05, 24, false), true);
  assert.equal(waterMotionVisible(createGlobeClock({}, true).settings, .99, .05, 24, true), false);
});

test("globe light controls inherit the active map style and remain local across style changes", () => {
  const dayNight = Object.freeze({
    enabled: true, cityLightsStyle: "modern", cityLightsTextureOpacity: .19,
    cityLightsPopulationBoostEnabled: false, cityLightsPopulationBoostStrength: 1.4,
    cityLightsCoreSharpness: .77, cityLightsCorridorStrength: .32,
    historicalCityLightsDensity: 1.7, historicalCityLightsSecondaryRetention: .18,
  });
  const clock = createGlobeClock({ bookmarkDate: "1962.1.1", dayNight }, false);
  for (const [name, value] of Object.entries(dayNight)) assert.equal(clock.settings[name], value);
  clock.update({ cityLightsStyle: "historical_1930s", lightHalo: 0, landBlend: .7 });
  assert.equal(clock.settings.historicalCityLightsDensity, 1.7);
  assert.equal(clock.settings.lightHalo, 0);
  assert.equal(dayNight.cityLightsStyle, "modern");
  const automatic = createGlobeClock({ bookmarkDate: "1962.1.1", dayNight: { ...dayNight, enabled: false } }, false);
  assert.equal(automatic.settings.cityLightsStyle, "historical_1930s");
  assert.equal(automatic.settings.landBlend, 0);
  assert.equal(createGlobeClock({}, false).settings.cityLightsStyle, "modern");
});

test("sun direction uses the globe axes and distinguishes solar noon, seasons and longitude wrap", () => {
  const [x, y, z] = sunDirection(winter, 720);
  assert.ok(Math.abs(x) < 1e-8 && y < -.38 && z > .91);
  assert.ok(Math.abs(Math.hypot(x, y, z) - 1) < 1e-8);
  assert.ok(sunDirection(summer, 360)[0] > .9);
  assert.ok(sunDirection(summer, 1080)[0] < -.9);
  assert.ok(sunDirection(summer, 720)[1] > .39);
  assert.ok(sunDirection(summer, 0)[2] < -.9);
});

test("scenario and live clock use independent seasons without touching the project", () => {
  assert.equal(readGlobeBookmark("1962-02-29"), null);
  assert.equal(readGlobeBookmark("1962.1.1.25"), null);
  assert.equal(readGlobeBookmark("2024-02-29").getUTCHours(), 12);
  const dayNight = Object.freeze({ enabled: true, mode: "manual", manualUtcMinutes: 62 });
  const clock = createGlobeClock({ bookmarkDate: "1962.1.1.12", dayNight }, false, summer);
  assert.equal(clock.settings.minutes, 62);
  clock.update({ mode: "scenario" });
  assert.deepEqual(clock.advance(0, summer).sun, sunDirection(winter, 720));
  clock.update({ mode: "utc" });
  assert.deepEqual(clock.advance(100, summer).sun, sunDirection(summer, 326));
  assert.equal(dayNight.manualUtcMinutes, 62);
});

test("cycling resumes from the slider without hidden time, and stopping waves freezes their phase", () => {
  const clock = createGlobeClock({ center: [-179, 65] }, false, winter);
  assert.ok(clock.settings.minutes >= 0 && clock.settings.minutes < 1440);
  clock.update({ minutes: 1430, mode: "cycle", secondsPerDay: 60 });
  clock.advance(120, winter);
  assert.equal(clock.advance(1120, winter).seconds, 1);
  assert.equal(clock.settings.minutes, 14);
  clock.suspend();
  clock.advance(601120, winter);
  assert.equal(clock.settings.minutes, 14);
  clock.update({ mode: "manual", motion: false });
  clock.advance(602120, winter);
  assert.equal(clock.advance(605120, winter).seconds, 1);
  assert.equal(clock.settings.minutes, 14);
  const reduced = createGlobeClock({ dayNight: { enabled: true, mode: "cycle" } }, true, winter);
  assert.equal(reduced.settings.mode, "manual");
  assert.equal(reduced.settings.motion, false);
  assert.equal(reduced.settings.cloudMotion, false);
});

test("cloud drift is independent of waves and never catches up hidden time", () => {
  const clock = createGlobeClock({}, false, winter);
  const at = ms => clock.advance(ms, winter);
  clock.update({ motion: false });
  at(0);
  assert.equal(at(1000).cloudSeconds, 1);
  assert.equal(at(1000).seconds, 0);
  for (const patch of [{ cloudMotion: false }, { cloudMotion: true, clouds: false }, { clouds: true, cloudDensity: 0 }]) {
    clock.update(patch);
    at(1000);
    assert.equal(at(2000).cloudSeconds, 1);
  }
  clock.update({ cloudDensity: .6 });
  at(2000);
  clock.suspend();
  assert.equal(at(80000).cloudSeconds, 1);
  assert.equal(at(81000).cloudSeconds, 2);
});

test("preview brightness attenuates project lights and can override a dark starting scene", () => {
  const dayNight = Object.freeze({ enabled: true, cityLightsIntensity: 0 });
  const clock = createGlobeClock({ dayNight }, false, winter);
  assert.equal(clock.settings.lightBrightness, 0);
  clock.update({ lightBrightness: 1.25 });
  assert.equal(clock.settings.lightBrightness, 1.25);
  assert.equal(dayNight.cityLightsIntensity, 0);
  const standard = createGlobeClock({}, false, winter);
  assert.ok(standard.settings.lightBrightness > 0 && standard.settings.lightBrightness < 1);
});
