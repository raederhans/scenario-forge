const DEGREES = Math.PI / 180;
const POLAR_EASE_COSINE = Math.sin(12 * DEGREES);
export const GLOBE_MIN_ZOOM = 0.6;
export const GLOBE_MAX_ZOOM = 24;
export const GLOBE_TERRAIN_MAX_ZOOM = 480;
export const GLOBE_MAX_PITCH = 82;
export const GLOBE_DIAMETER_RATIO = 0.95;

const clamp = (value, min, max) => Math.min(max, Math.max(min, value));

export function createGlobeCamera(center = [0, 20]) {
  const [requestedLon = 0, requestedLat = 20] = center ?? [];
  const initialLongitude = Number.isFinite(requestedLon) ? requestedLon % 360 : 0;
  const initialTilt = Number.isFinite(requestedLat) ? clamp(requestedLat, -90, 90) : 20;
  let longitude = initialLongitude;
  let tilt = initialTilt;
  let zoom = 1;
  // The geographic basis stays independent of the local terrain camera.
  // Keep its last angles when switching back to the orthographic globe.
  let terrain = false, pitch = 65, bearing = 0;

  function setTerrain(enabled) {
    if (terrain === Boolean(enabled)) return false;
    terrain = Boolean(enabled);
    if (!terrain) zoom = Math.min(zoom, GLOBE_MAX_ZOOM);
    return true;
  }

  function setAngles(nextPitch, nextBearing) {
    if (!terrain || !Number.isFinite(nextPitch) || !Number.isFinite(nextBearing)) return false;
    nextPitch = clamp(nextPitch, 0, GLOBE_MAX_PITCH);
    nextBearing %= 360;
    if (nextBearing > 180) nextBearing -= 360;
    if (nextBearing < -180) nextBearing += 360;
    if (pitch === nextPitch && bearing === nextBearing) return false;
    pitch = nextPitch;
    bearing = nextBearing;
    return true;
  }

  function drag(from, to) {
    // The view supplies points in globe radii, with Y pointing up.
    const longitudeDelta = (from[0] - to[0]) / DEGREES;
    const tiltDelta = (from[1] - to[1]) / DEGREES;
    if (!Number.isFinite(longitudeDelta) || !Number.isFinite(tiltDelta)) return false;
    if (terrain) {
      // Ground distances appear compressed along the viewing direction.
      // Bound the gain at grazing angles to avoid flying past the target.
      return nudge(longitudeDelta, tiltDelta / Math.max(.4, Math.cos(pitch * DEGREES)));
    }
    return rotate(longitudeDelta * longitudeGain(tiltDelta), tiltDelta);
  }

  function longitudeGain(tiltDelta) {
    // After crossing a pole, yaw has the opposite screen direction. Ease
    // through the polar region where yaw mainly spins around the screen center.
    const facing = Math.cos((tilt + tiltDelta / 2) * DEGREES);
    const amount = Math.min(Math.abs(facing) / POLAR_EASE_COSINE, 1);
    const gain = Math.sign(facing) * amount * amount * (3 - 2 * amount);
    // At high zoom a degree of longitude covers progressively less
    // screen space towards a pole. Blend in compensation without spinning
    // through the pole or changing the familiar whole-globe drag.
    const closeUp = terrain ? 1 : clamp((zoom - 1) / 2, 0, 1);
    const correction = 1 + closeUp * (1 / Math.max(.25, Math.abs(facing)) - 1);
    return gain * correction;
  }

  function nudge(right, forward) {
    if (!terrain) return rotate(right, forward);
    if (!Number.isFinite(right) || !Number.isFinite(forward)) return false;
    const sin = Math.sin(bearing * DEGREES), cos = Math.cos(bearing * DEGREES);
    const east = right * cos + forward * sin;
    const north = forward * cos - right * sin;
    return rotate(east * longitudeGain(north), north);
  }

  function rotate(lonDelta, tiltDelta) {
    if (!Number.isFinite(lonDelta) || !Number.isFinite(tiltDelta)) return false;
    const nextLongitude = (longitude + lonDelta % 360) % 360;
    const nextTilt = (tilt + tiltDelta % 360) % 360;
    if (nextLongitude === longitude && nextTilt === tilt) return false;
    longitude = nextLongitude;
    // Tilt continues through the poles without remapping the longitude or
    // snapping the upright direction. The other side is seen upside down.
    tilt = nextTilt;
    return true;
  }

  // The same world point must project to (u,v) before zoom and (u',v')
  // after it. Solve in the camera meridian, keeping east horizontal. The
  // signed forward component selects the continuous branch across a pole.
  function followAnchor([u, v], ratio) {
    const depth = 1 - u * u - v * v;
    if (!(depth >= 0) || (!u && !v)) return;
    const w = Math.sqrt(depth);
    const angle = tilt * DEGREES;
    const north = Math.cos(angle) * v + Math.sin(angle) * w;
    const forward = Math.cos(angle) * w - Math.sin(angle) * v;
    const horizontal = Math.hypot(u, forward);
    if (horizontal < 1e-9) return;
    // Zooming out can put the target beyond the limb, or farther east/west
    // than its parallel reaches. Stop at the nearest visible position.
    const scale = Math.min(ratio, 1 / Math.hypot(u, v));
    const x = clamp(u * scale, -horizontal, horizontal);
    const y = v * scale;
    const z = Math.sqrt(Math.max(0, 1 - x * x - y * y));
    const nextForward = (forward < 0 ? -1 : 1) * Math.sqrt(Math.max(0, horizontal * horizontal - x * x));
    const yaw = Math.atan2(u * nextForward - x * forward, u * x + forward * nextForward);
    const meridian = Math.atan2(north * (forward - nextForward), north * north + forward * nextForward)
      + Math.atan2(v * z - y * w, v * y + w * z);
    // Near a tangent the exact solution can spin rapidly. Bound angular
    // speed relative to the zoom step, independently of the frame rate.
    const limit = 2.5 * Math.abs(Math.log(ratio));
    rotate(clamp(yaw, -limit, limit) / DEGREES, clamp(meridian, -limit, limit) / DEGREES);
  }

  function zoomTo(value, anchor) {
    if (!Number.isFinite(value) || value <= 0) return false;
    const nextZoom = clamp(value, GLOBE_MIN_ZOOM, terrain ? GLOBE_TERRAIN_MAX_ZOOM : GLOBE_MAX_ZOOM);
    if (zoom === nextZoom) return false;
    if (!terrain && anchor) followAnchor(anchor, zoom / nextZoom);
    zoom = nextZoom;
    return true;
  }

  function zoomBy(factor, anchor) {
    return zoomTo(zoom * factor, anchor);
  }

  function reset() {
    zoom = 1;
    longitude = initialLongitude;
    tilt = initialTilt;
    if (terrain) setAngles(0, 0);
  }

  function capturePose() {
    return terrain ? { longitude, tilt, zoom, pitch, bearing } : { longitude, tilt, zoom };
  }

  function setPose({ longitude: lon, tilt: lat, zoom: scale, pitch: nextPitch = pitch, bearing: nextBearing = bearing }) {
    if (!Number.isFinite(lon) || !Number.isFinite(lat) || !Number.isFinite(scale) || scale <= 0
      || !Number.isFinite(nextPitch) || !Number.isFinite(nextBearing)) return false;
    const nextLongitude = lon % 360;
    const nextTilt = lat % 360;
    const nextZoom = clamp(scale, GLOBE_MIN_ZOOM, terrain ? GLOBE_TERRAIN_MAX_ZOOM : GLOBE_MAX_ZOOM);
    const changed = nextLongitude !== longitude || nextTilt !== tilt || nextZoom !== zoom;
    longitude = nextLongitude;
    tilt = nextTilt;
    zoom = nextZoom;
    return setAngles(nextPitch, nextBearing) || changed;
  }

  // Column-major inverse view rotation, from local right/up/front to the globe.
  function writeMatrix(target) {
    const sinLongitude = Math.sin(longitude * DEGREES);
    const cosLongitude = Math.cos(longitude * DEGREES);
    const sinTilt = Math.sin(tilt * DEGREES);
    const cosTilt = Math.cos(tilt * DEGREES);
    target[0] = cosLongitude;
    target[1] = 0;
    target[2] = -sinLongitude;
    target[3] = -sinLongitude * sinTilt;
    target[4] = cosTilt;
    target[5] = -cosLongitude * sinTilt;
    target[6] = sinLongitude * cosTilt;
    target[7] = sinTilt;
    target[8] = cosLongitude * cosTilt;
    return target;
  }

  return Object.freeze({
    get zoom() { return zoom; },
    get terrain() { return terrain; },
    get pitch() { return terrain ? pitch : 0; },
    get bearing() { return terrain ? bearing : 0; },
    drag, nudge, zoomBy, zoomTo, reset, setTerrain, setAngles, capturePose, setPose, writeMatrix,
  });
}
