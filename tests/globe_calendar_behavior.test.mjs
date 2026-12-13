import assert from "node:assert/strict";
import test from "node:test";
import { createGlobeClock } from "../js/core/globe/globe_environment.js";
import { createGlobeCamera } from "../js/core/globe/globe_camera.js";
import { createGlobeCinema } from "../js/core/globe/globe_cinema.js";
import { previewDate } from "../js/core/globe/globe_calendar.js";

const now = new Date("2024-06-12T11:20:00Z");
const stamp = settings => previewDate(settings, now).toISOString().slice(0,10);

test("seasons start on the exact scenario date, honour leap years and reset after manual preview", () => {
  for (const [bookmarkDate,iso,days] of [
    ["1936.1.1.12","1936-01-01",366], ["1939.8.14.12","1939-08-14",365],
    ["1919-10-15","1919-10-15",365], ["1962.1.1.12","1962-01-01",365],
    [undefined,"2024-06-12",366], ["1939.2.29","2024-06-12",366],
  ]) {
    const clock = createGlobeClock({ bookmarkDate }, false, now);
    assert.equal(stamp(clock.settings),iso);
    assert.equal(clock.settings.daysInYear,days);
    const [warm] = clock.advance(0,now).season;
    if (iso.endsWith("01-01")) assert.ok(warm < -.8);
    if (iso.endsWith("08-14")) assert.ok(warm > .95);
    if (iso.endsWith("10-15")) assert.ok(warm > 0 && warm < .4);
    clock.update({ yearDay: 60 });
    assert.equal(stamp(clock.settings).slice(5),days === 366 ? "02-29" : "03-01");
    if (clock.settings.bookmark) {
      clock.update({ mode: "scenario" });
      assert.equal(stamp(clock.settings),iso);
    }
  }
});

test("annual playback wraps within the scenario year, pauses while hidden and leaves the daily clock alone", () => {
  const clock = createGlobeClock({ bookmarkDate:"1936.1.1.12" },false,now);
  const { settings } = clock;
  const start = settings.minutes;
  clock.update({ annual:true, secondsPerYear:120 });
  clock.advance(0,now);
  clock.advance(60000,now);
  assert.equal(stamp(settings),"1936-07-02");
  assert.equal(settings.minutes,start);
  clock.suspend();
  clock.advance(960000,now);
  assert.equal(stamp(settings),"1936-07-02");
  clock.advance(1020000,now);
  assert.equal(stamp(settings),"1936-01-01");
  clock.update({ yearDay:100 });
  assert.equal(settings.annual,false);
  clock.update({ mode:"utc" });
  assert.equal(stamp(settings),"2024-06-12");
  assert.ok(clock.advance(1030000,now).season[0] > .5);
});

test("Earth rotates past a stationary sun, including over the antimeridian and while a day cycle is configured", () => {
  const camera = createGlobeCamera([-177,41]);
  const film = createGlobeCinema(camera);
  const clock = createGlobeClock({bookmarkDate:"1939.8.14.12"},false,now);
  clock.update({cinema:true,mode:"cycle",annual:true});
  film.start("rotation",2);
  function frame(time) {
    film.advance(time);
    const { sun } = clock.advance(time,now,film.rotationDelta);
    const axes = camera.writeMatrix(new Float64Array(9));
    return [0,3,6].map(i => axes[i]*sun[0] + axes[i+1]*sun[1] + axes[i+2]*sun[2]);
  }
  const origin = frame(0);
  for (let i = 1; i <= 280; ++i) {
    const shifted = frame(i * 100);
    assert.ok(shifted.every((v,j) => Math.abs(v - origin[j]) < 1e-9));
  }
  assert.equal(stamp(clock.settings),"1939-08-14");
  assert.ok(Math.abs(camera.capturePose().longitude + 177) > 5);
  clock.update({ cinema:false });
  assert.equal(clock.advance(29000,now).turn,0);
});
