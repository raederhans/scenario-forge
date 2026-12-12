import test from "node:test";
import assert from "node:assert/strict";
import { createBorderCanvasPreparationOwner } from "../js/core/renderer/border_canvas_preparation_owner.js";
import { runCanvasDrawBatches } from "../js/core/renderer/canvas_draw_batch.js";

function harness(onSubmit = () => {}) {
  const submissions = [];
  const strokes = [];
  const context = { reset() {}, stroke(path) { strokes.push(path.id); } };
  const paths = [8192, 8192, 8192, 8192, 50, null, 40_000, 10].map((points, id) => ({ id, points }));
  const owner = createBorderCanvasPreparationOwner({
    readSnapshot: () => ({ key: "camera", layout: { pixelWidth: 64, pixelHeight: 32 } }),
    readCache: () => ({}),
    createCanvas: () => ({ getContext: () => context }),
    getPaintWork: command => command.args[0].points,
    draw(ctx) { for (const path of paths) ctx.stroke(path); },
    runCanvasDrawBatches: options => runCanvasDrawBatches({
      ...options, createBitmap: () => strokes.splice(0),
    }),
    createGpuConsumer: () => ({
      consume(batch) {
        submissions.push(batch);
        onSubmit(owner);
        return {
          workerContextInitMs: 0, workerTextureSetupMs: 0, workerContextCreationCount: 0, workerContextReuseCount: 1,
          workerUploadMs: 0, workerFenceMs: 0, workerFlushMs: 0, workerFenceWaitMs: 0,
          workerErrorCheckMs: 0, workerCleanupMs: 0, workerTotalMs: 0,
        };
      },
    }),
    onError: error => { throw error; },
  });
  return { owner, submissions };
}

test("border replay groups small strokes in order and isolates unknown and oversized paths", async () => {
  const { owner, submissions } = harness();
  await owner.prepare();
  assert.deepEqual(submissions, [[0, 1, 2, 3], [4], [5], [6], [7]]);
  assert.equal(owner.takeReady().stats.paintCount, 8);
  assert.equal(owner.getPendingBytes(), 0);
});

test("cancellation during a GPU submission releases the candidate without publishing partial borders", async () => {
  const { owner, submissions } = harness(current => current.cancelPreparation());
  await owner.prepare();
  assert.deepEqual(submissions, [[0, 1, 2, 3]]);
  assert.equal(owner.takeReady(), null);
  assert.equal(owner.getPendingBytes(), 0);
});
