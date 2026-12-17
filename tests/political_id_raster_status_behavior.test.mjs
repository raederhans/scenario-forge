import assert from "node:assert/strict";
import test from "node:test";
import { POLITICAL_ID_RASTER_STATUS_EVENT, publishPoliticalIdRasterStatus } from "../js/core/renderer/political_id_raster_trial.js";

test("unchanged raster state does not collect tile histories or publish a duplicate event", t => {
  const previous = globalThis.dispatchEvent;
  const events = [];
  globalThis.dispatchEvent = event => events.push(event);
  t.after(() => {
    if (previous) globalThis.dispatchEvent = previous;
    else delete globalThis.dispatchEvent;
  });
  let reads = 0;
  const status = { sceneKey: "map:1", displayState: "active", actualBackend: "raster", selected: true };
  const getDetails = () => ({ ...status, tileRecords: [{ revision: ++reads }] });
  publishPoliticalIdRasterStatus(status, getDetails);
  publishPoliticalIdRasterStatus({ ...status }, getDetails);
  assert.equal(reads, 1);
  assert.equal(events[0].type, POLITICAL_ID_RASTER_STATUS_EVENT);
  assert.deepEqual(events[0].detail.tileRecords, [{ revision: 1 }]);
  status.actualBackend = "vector";
  publishPoliticalIdRasterStatus(status, getDetails);
  assert.equal(events.length, 2);
  assert.equal(events[1].detail.tileRecords[0].revision, 2);
  assert.equal(events[1].detail.actualBackend, "vector");
});
