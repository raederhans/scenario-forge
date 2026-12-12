const DEGREES = Math.PI / 180;
const POLAR_EASE_COSINE = Math.sin(12 * DEGREES);
export const GLOBE_MIN_ZOOM = 1;
export const GLOBE_MAX_ZOOM = 24;
export const GLOBE_DIAMETER_RATIO = 0.95;

const clamp = (value, min, max) => Math.min(max, Math.max(min, value));

export function createGlobeCamera(center = [0, 20]) {
  const [requestedLon = 0, requestedLat = 20] = center ?? [];
  const initialLongitude = Number.isFinite(requestedLon) ? requestedLon % 360 : 0;
  const initialTilt = Number.isFinite(requestedLat) ? clamp(requestedLat, -90, 90) : 20;
  let longitude = initialLongitude;
  let tilt = initialTilt;
  let zoom = GLOBE_MIN_ZOOM;

  function drag(from, to) {
    // The view supplies points in globe radii, with Y pointing up.
    const longitudeDelta = (from[0] - to[0]) / DEGREES;
    const tiltDelta = (from[1] - to[1]) / DEGREES;
    if (!Number.isFinite(longitudeDelta) || !Number.isFinite(tiltDelta)) return false;
    // After crossing a pole, yaw has the opposite screen direction. Ease
    // through the polar region where yaw mainly spins around the screen center.
    const facing = Math.cos((tilt + tiltDelta / 2) * DEGREES);
    const amount = Math.min(Math.abs(facing) / POLAR_EASE_COSINE, 1);
    const gain = Math.sign(facing) * amount * amount * (3 - 2 * amount);
    // At high zoom a degree of longitude covers progressively less
    // screen space towards a pole. Blend in compensation without spinning
    // through the pole or changing the familiar whole-globe drag.
    const closeUp = clamp((zoom - 1) / 2, 0, 1);
    const correction = 1 + closeUp * (1 / Math.max(.25, Math.abs(facing)) - 1);
    return nudge(longitudeDelta * gain * correction, tiltDelta);
  }

  function nudge(lonDelta, tiltDelta) {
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
    const pitch = Math.atan2(north * (forward - nextForward), north * north + forward * nextForward)
      + Math.atan2(v * z - y * w, v * y + w * z);
    // Near a tangent the exact solution can spin rapidly. Bound angular
    // speed relative to the zoom step, independently of the frame rate.
    const limit = 2.5 * Math.abs(Math.log(ratio));
    nudge(clamp(yaw, -limit, limit) / DEGREES, clamp(pitch, -limit, limit) / DEGREES);
  }

  function zoomTo(value, anchor) {
    if (!Number.isFinite(value) || value <= 0) return false;
    const nextZoom = clamp(value, GLOBE_MIN_ZOOM, GLOBE_MAX_ZOOM);
    if (zoom === nextZoom) return false;
    if (anchor) followAnchor(anchor, zoom / nextZoom);
    zoom = nextZoom;
    return true;
  }

  function zoomBy(factor, anchor) {
    return zoomTo(zoom * factor, anchor);
  }

  function reset() {
    zoom = GLOBE_MIN_ZOOM;
    longitude = initialLongitude;
    tilt = initialTilt;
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
    drag, nudge, zoomBy, zoomTo, reset, writeMatrix,
  });
}
