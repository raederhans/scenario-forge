const MODES = new Set(["rotation", "spin", "orbit", "tour"]);
const SPEEDS = new Set([.5, 1, 2]);
const MAX_FRAME_SECONDS = .1;
const WAYPOINT_HOLD_SECONDS = .75;
const RADIANS = Math.PI / 180;

function shortestTurn(degrees) {
  return (degrees % 360 + 540) % 360 - 180;
}

function samePose(a, b) {
  return a.longitude === b.longitude && a.tilt === b.tilt && a.zoom === b.zoom
    && a.pitch === b.pitch && a.bearing === b.bearing;
}

function makeTour(origin, waypoints) {
  const legs = [];
  let from = origin, start = 0;
  for (const to of waypoints) {
    const yaw = shortestTurn(to.longitude - from.longitude);
    const tilt = shortestTurn(to.tilt - from.tilt);
    const pitch = (to.pitch ?? 0) - (from.pitch ?? 0);
    const bearing = shortestTurn((to.bearing ?? 0) - (from.bearing ?? 0));
    const zoom = Math.log(to.zoom / from.zoom);
    // Allow time for both the change of direction and the change of scale.
    // Include yaw near the poles, where it mainly changes screen orientation.
    const duration = 1.3 + Math.max(Math.hypot(yaw, tilt) / 30, Math.abs(zoom) / .65,
      Math.hypot(pitch, bearing) / 32);
    const arrival = start + duration;
    legs.push({ from, to, yaw, tilt, pitch, bearing, zoom, start, duration, arrival, end: arrival + WAYPOINT_HOLD_SECONDS });
    from = to;
    start = arrival + WAYPOINT_HOLD_SECONDS;
  }
  return legs;
}

export function createGlobeCinema(camera, defaultMode = camera.terrain ? "orbit" : "rotation") {
  const waypoints = [];
  let mode = defaultMode, speed = 1, playing = false, rotationDelta = 0;
  let plan = null, previousTime = null;

  function suspend() {
    previousTime = null;
    rotationDelta = 0;
  }

  function stop() {
    const wasPlaying = playing;
    playing = false;
    suspend();
    return wasPlaying;
  }

  function start(nextMode = mode, nextSpeed = speed) {
    if (!MODES.has(nextMode) || !SPEEDS.has(nextSpeed) || (nextMode === "tour" && waypoints.length < 2)) return false;
    const pose = camera.capturePose();
    if (!plan || nextMode !== mode || !samePose(pose, plan.lastPose)
      || (nextMode === "tour" && !playing && plan.waypointCount !== waypoints.length)) {
      const radiansToPole = Math.asin(Math.min(1, Math.abs(Math.cos(pose.tilt * RADIANS))));
      plan = {
        origin: pose, lastPose: pose, elapsed: 0, waypointCount: waypoints.length, leg: 0,
        legs: nextMode === "tour" ? makeTour(pose, waypoints) : null,
        // An orbit near a pole tapers the pitch motion to stay on the same side.
        tiltRange: Math.min(9, .8 * radiansToPole / RADIANS),
      };
      suspend();
    }
    mode = nextMode;
    speed = nextSpeed;
    playing = true;
    rotationDelta = 0;
    return true;
  }

  function tourPose() {
    let leg = plan.legs[plan.leg];
    while (plan.leg < plan.legs.length - 1 && plan.elapsed >= leg.end) {
      leg = plan.legs[++plan.leg];
    }
    if (plan.elapsed >= leg.arrival) return leg.to;
    const phase = (plan.elapsed - leg.start) / leg.duration;
    const eased = phase * phase * (3 - 2 * phase);
    return {
      longitude: leg.from.longitude + leg.yaw * eased,
      tilt: leg.from.tilt + leg.tilt * eased,
      pitch: (leg.from.pitch ?? 0) + leg.pitch * eased,
      bearing: (leg.from.bearing ?? 0) + leg.bearing * eased,
      zoom: leg.from.zoom * Math.exp(leg.zoom * eased),
    };
  }

  function orbitPose() {
    const { elapsed, origin, tiltRange } = plan;
    // Ease motion in from rest using a short acceleration curve.
    const t = elapsed + .8 * Math.expm1(-elapsed / .8);
    const magnification = camera.terrain ? Math.max(1, origin.zoom) : 1;
    if (mode === "rotation" || mode === "spin") {
      const direction = mode === "rotation" ? -1 : 1;
      return { ...origin, longitude: origin.longitude + direction * 9 * t / magnification };
    }
    const zoom = origin.zoom * Math.exp((origin.zoom > 1.2 ? -.17 : .17) * (1 - Math.cos(t / 4)) / 2);
    if (camera.terrain) {
      // Orbit around the mountain in the crosshairs instead of sweeping it
      // out of the narrow field of view at high magnifications.
      return { ...origin, bearing: origin.bearing + 9 * t / Math.sqrt(magnification), zoom };
    }
    return {
      longitude: origin.longitude + 7.5 * t,
      tilt: origin.tilt + tiltRange * Math.sin(t / 5),
      zoom,
    };
  }

  function advance(time) {
    rotationDelta = 0;
    if (!playing || !Number.isFinite(time)) return false;
    if (previousTime == null) {
      previousTime = time;
      return false;
    }
    if (time <= previousTime) return false;
    plan.elapsed += speed * Math.min(MAX_FRAME_SECONDS, (time - previousTime) / 1000);
    previousTime = time;
    const before = mode === "rotation" ? camera.capturePose().longitude : 0;
    const changed = camera.setPose(mode === "tour" ? tourPose() : orbitPose());
    plan.lastPose = camera.capturePose();
    // Moving the view west is the inverse transform of Earth's eastward
    // rotation. Report the applied turn across the camera's longitude wrap.
    if (changed && mode === "rotation") rotationDelta = shortestTurn(before - plan.lastPose.longitude);
    if (mode === "tour" && plan.elapsed >= plan.legs.at(-1).arrival) {
      stop();
      plan = null;
    }
    return changed;
  }

  function addWaypoint() {
    waypoints.push(camera.capturePose());
    return waypoints.length;
  }

  function clearWaypoints() {
    waypoints.length = 0;
    if (mode === "tour") {
      stop();
      plan = null;
    }
  }

  return Object.freeze({
    start, stop, advance, suspend, addWaypoint, clearWaypoints,
    get count() { return waypoints.length; },
    get playing() { return playing; },
    get mode() { return mode; },
    get speed() { return speed; },
    get rotationDelta() { return rotationDelta; },
  });
}
