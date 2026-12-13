import assert from "node:assert/strict";
import test from "node:test";
import { createGlobeCamera, GLOBE_MAX_ZOOM, GLOBE_MIN_ZOOM } from "../js/core/globe/globe_camera.js";
import { createGlobeCinema } from "../js/core/globe/globe_cinema.js";

function harness(center = [0, 20]) {
  const camera = createGlobeCamera(center);
  const cinema = createGlobeCinema(camera);
  let time = 0;
  const frames = (count, inspect = () => {}) => {
    for (let i = 0; i < count; i++) {
      time += 1000 / 60;
      cinema.advance(time);
      inspect(camera.capturePose());
    }
  };
  function wait(milliseconds) { time += milliseconds; }
  return { camera, cinema, frames, wait };
}

function close(actual, expected, tolerance = 1e-8) {
  assert.ok(Math.abs(actual - expected) < tolerance, `${actual} should be within ${tolerance} of ${expected}`);
}

test("spin starts from the current pose, keeps scale and latitude and speeds up without a jump", () => {
  const { camera, cinema, frames } = harness([110, 32]);
  camera.zoomTo(8);
  assert.ok(cinema.start("spin"));
  frames(120);
  const first = camera.capturePose();
  assert.ok(first.longitude > 120);
  assert.equal(first.tilt, 32);
  assert.equal(first.zoom, 8);
  close(camera.writeMatrix(new Float64Array(9))[1], 0);
  assert.ok(cinema.start("spin", 2));
  assert.deepEqual(camera.capturePose(), first);
  frames(6);
  assert.ok(camera.capturePose().longitude - first.longitude > 1.5);
  assert.equal(cinema.speed, 2);
  assert.equal(cinema.playing, true);
  assert.equal(cinema.rotationDelta, 0);
});

test("default globe rotation produces the applied westward turn through longitude wrap", () => {
  const { camera, cinema, frames } = harness([-359, 32]);
  camera.zoomTo(8);
  let previous = camera.capturePose();
  let crossed = false, cumulative = 0;
  assert.equal(cinema.mode, "rotation");
  assert.ok(cinema.start());
  frames(1);
  assert.deepEqual(camera.capturePose(), previous);
  assert.equal(cinema.rotationDelta, 0);
  frames(150, pose => {
    assert.equal(pose.tilt, 32);
    assert.equal(pose.zoom, 8);
    crossed ||= Math.abs(previous.longitude - pose.longitude) > 359;
    close(cinema.rotationDelta, (previous.longitude - pose.longitude + 540) % 360 - 180);
    assert.ok(cinema.rotationDelta > 0 && cinema.rotationDelta <= .15);
    cumulative += cinema.rotationDelta;
    previous = pose;
  });
  assert.ok(crossed);
  assert.ok(cumulative > 14 && cumulative < 17);
});

test("rotation only reports a delta on advancing playback", () => {
  const { camera, cinema, frames, wait } = harness([30, 5]);
  cinema.start();
  frames(30);
  assert.ok(cinema.rotationDelta > 0);
  assert.equal(cinema.advance(NaN), false);
  assert.equal(cinema.rotationDelta, 0);
  frames(1);
  assert.ok(cinema.rotationDelta > 0);
  cinema.suspend();
  assert.equal(cinema.rotationDelta, 0);
  wait(10_000);
  const paused = camera.capturePose();
  frames(1);
  assert.deepEqual(camera.capturePose(), paused);
  assert.equal(cinema.rotationDelta, 0);
  frames(1);
  assert.ok(cinema.rotationDelta > 0);
  cinema.stop();
  assert.equal(cinema.rotationDelta, 0);
  frames(1);
  assert.equal(cinema.rotationDelta, 0);
  cinema.start("spin");
  frames(20);
  assert.equal(cinema.rotationDelta, 0);
});

test("terrain playback defaults to orbit and damps the geographic turn of rotation at high zoom", () => {
  const { camera, cinema, frames } = harness([90, 30]);
  const terrainCinema = createGlobeCinema(camera, "orbit");
  assert.equal(terrainCinema.mode, "orbit");
  cinema.start("rotation");
  frames(120);
  const normalDelta = cinema.rotationDelta;
  cinema.stop();
  camera.setTerrain(true);
  camera.zoomTo(20);
  camera.setAngles(68, 49);
  let time = 0;
  assert.ok(terrainCinema.start());
  terrainCinema.advance(time);
  terrainCinema.advance(1000 / 60);
  assert.equal(terrainCinema.rotationDelta, 0);
  terrainCinema.stop();
  const origin = camera.capturePose();
  assert.ok(terrainCinema.start("rotation"));
  for (let i = 0; i < 120; i++) {
    time += 1000 / 60;
    terrainCinema.advance(time);
  }
  const result = camera.capturePose();
  close(terrainCinema.rotationDelta * 20, normalDelta);
  assert.ok(result.longitude < origin.longitude);
  for (const key of ["tilt", "pitch", "bearing", "zoom"]) assert.equal(result[key], origin[key]);
});

test("suspending and pausing preserve elapsed time, and a manual move anchors the next spin", () => {
  const { camera, cinema, frames, wait } = harness();
  cinema.start("spin");
  frames(120);
  const first = camera.capturePose();
  cinema.suspend();
  wait(60_000);
  frames(1);
  assert.deepEqual(camera.capturePose(), first);
  frames(2);
  const second = camera.capturePose();
  assert.ok(second.longitude - first.longitude < .4);
  assert.ok(cinema.stop());
  wait(60_000);
  frames(20);
  assert.deepEqual(camera.capturePose(), second);
  assert.ok(cinema.start());
  frames(1);
  assert.deepEqual(camera.capturePose(), second);
  frames(2);
  assert.ok(camera.capturePose().longitude > second.longitude);
  cinema.stop();
  camera.nudge(18, 27);
  camera.zoomTo(4);
  const edited = camera.capturePose();
  cinema.start();
  frames(5);
  const next = camera.capturePose();
  assert.ok(next.longitude > edited.longitude && next.longitude - edited.longitude < .1);
  assert.equal(next.tilt, edited.tilt);
  assert.equal(next.zoom, edited.zoom);
});

test("orbit changes pitch and scale smoothly at the zoom limits and keeps the same side of a pole", () => {
  for (const tilt of [87, -87, 93, -93]) {
    const { camera, cinema, frames } = harness([16, 0]);
    camera.nudge(0, tilt);
    camera.zoomTo(tilt > 0 ? GLOBE_MAX_ZOOM : GLOBE_MIN_ZOOM);
    let previous = camera.capturePose(), pitchMotion = 0, scaleMotion = 0;
    const initial = previous;
    cinema.start("orbit");
    frames(1800, pose => {
      assert.ok(pose.zoom >= GLOBE_MIN_ZOOM && pose.zoom <= GLOBE_MAX_ZOOM);
      assert.equal(Math.sign(Math.cos(pose.tilt * Math.PI / 180)), Math.sign(Math.cos(tilt * Math.PI / 180)));
      assert.ok(Math.abs(pose.tilt - previous.tilt) < .03);
      assert.ok(Math.abs(Math.log(pose.zoom / previous.zoom)) < .001);
      pitchMotion = Math.max(pitchMotion, Math.abs(pose.tilt - initial.tilt));
      scaleMotion = Math.max(scaleMotion, Math.abs(Math.log(pose.zoom / initial.zoom)));
      previous = pose;
    });
    assert.ok(pitchMotion > 2);
    assert.ok(scaleMotion > .15);
  }
});

test("tour holds each waypoint at its recorded scale and takes the short path across the date line", () => {
  const { camera, cinema, frames } = harness([179, 24]);
  assert.equal(cinema.addWaypoint(), 1);
  assert.equal(cinema.start("tour"), false);
  camera.nudge(4, 8);
  camera.zoomTo(4);
  const waypoint = camera.capturePose();
  assert.equal(cinema.addWaypoint(), 2);
  camera.nudge(5, -10);
  camera.zoomTo(2);
  const destination = camera.capturePose();
  assert.equal(cinema.addWaypoint(), 3);
  camera.reset();
  assert.ok(cinema.start("tour", 2));
  let heldFrames = 0;
  let previousFront;
  frames(580, pose => {
    const front = camera.writeMatrix(new Float64Array(9)).slice(6);
    if (previousFront) assert.ok(front.reduce((dot, value, i) => dot + value * previousFront[i], 0) > .999);
    previousFront = front;
    assert.ok(front[2] < -.82, "camera stays near the date line");
    if (pose.zoom === waypoint.zoom && pose.tilt === waypoint.tilt) heldFrames++;
  });
  assert.ok(heldFrames >= 20);
  assert.deepEqual(camera.capturePose(), destination);
  assert.equal(cinema.playing, false);
  assert.equal(cinema.count, 3);
  assert.ok(cinema.start());
  cinema.clearWaypoints();
  assert.equal(cinema.count, 0);
  assert.equal(cinema.playing, false);
  assert.equal(cinema.start(), false);
});

test("camera pose snapshots preserve touch rotation over the poles and reject non-finite input", () => {
  const camera = createGlobeCamera([-179, 82]);
  camera.nudge(0, 23);
  camera.zoomTo(5);
  const saved = camera.capturePose();
  const matrix = camera.writeMatrix(new Float64Array(9));
  camera.reset();
  assert.equal(camera.setPose(saved), true);
  assert.deepEqual(camera.writeMatrix(new Float64Array(9)), matrix);
  assert.equal(camera.zoom, 5);
  assert.equal(camera.setPose({ ...saved, tilt: Infinity }), false);
  assert.deepEqual(camera.capturePose(), saved);
});

test("a tour past the pole keeps the camera basis continuous through the turn", () => {
  const { camera, cinema, frames } = harness([175, 80]);
  cinema.addWaypoint();
  camera.nudge(0, 20);
  cinema.addWaypoint();
  camera.reset();
  cinema.start("tour", 2);
  let before = camera.writeMatrix(new Float64Array(9));
  let reachedPole = false;
  frames(200, pose => {
    const after = camera.writeMatrix(new Float64Array(9));
    for (const offset of [0, 3, 6]) {
      const alignment = after[offset] * before[offset]
        + after[offset + 1] * before[offset + 1]
        + after[offset + 2] * before[offset + 2];
      assert.ok(alignment > .9999);
    }
    reachedPole ||= Math.abs(pose.tilt - 90) < .5;
    before = after;
  });
  assert.ok(reachedPole);
  assert.equal(camera.capturePose().tilt, 100);
  assert.equal(cinema.playing, false);
});

test("terrain spin slows at high zoom and an orbit keeps its geographic subject centered", () => {
  const { camera, cinema, frames } = harness([87, 28]);
  camera.setTerrain(true);
  camera.zoomTo(20);
  camera.setAngles(74, 179);
  cinema.start("spin");
  frames(120);
  const spun = camera.capturePose();
  assert.ok(spun.longitude > 87.4 && spun.longitude < 87.9);
  assert.equal(spun.pitch, 74);
  assert.equal(spun.bearing, 179);
  cinema.start("orbit");
  frames(240, pose => {
    assert.equal(pose.longitude, spun.longitude);
    assert.equal(pose.tilt, spun.tilt);
    assert.equal(pose.pitch, spun.pitch);
  });
  assert.ok(camera.bearing < -170 && camera.bearing > -180);
  assert.ok(camera.zoom < 20);
  cinema.stop();
  camera.setAngles(22, 45);
  cinema.start();
  frames(8);
  assert.equal(camera.pitch, 22);
  assert.ok(camera.bearing > 45 && camera.bearing < 45.1);
});

test("a terrain tour takes the short bearing arc and ends at the exact recorded pitch", () => {
  const { camera, cinema, frames } = harness([86, 28]);
  camera.setTerrain(true);
  camera.setAngles(32, 172);
  const start = camera.capturePose();
  cinema.addWaypoint();
  camera.setAngles(82, -175);
  const destination = camera.capturePose();
  cinema.addWaypoint();
  camera.setPose(start);
  assert.ok(cinema.start("tour", 2));
  let pitch = start.pitch, bearing = start.bearing, crossed = false;
  frames(220, pose => {
    const turn = (pose.bearing - bearing + 540) % 360 - 180;
    assert.ok(turn >= -1e-8 && turn < .25);
    assert.ok(pose.pitch >= pitch && pose.pitch - pitch < 1);
    crossed ||= bearing > 0 && pose.bearing < 0;
    pitch = pose.pitch;
    bearing = pose.bearing;
  });
  assert.ok(crossed);
  assert.deepEqual(camera.capturePose(), destination);
  assert.equal(cinema.playing, false);
});
