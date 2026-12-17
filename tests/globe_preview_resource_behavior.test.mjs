import assert from "node:assert/strict";
import test from "node:test";
import { state } from "../js/core/state.js";
import { startGlobeProgram } from "../js/core/globe/globe_view.js";
import { openGlobePreview } from "../js/ui/globe/globe_preview.js";

function compiler({ success = true } = {}) {
  const program = {}, deleted = [], queries = [];
  let complete = false, lost = false;
  const gl = {
    LINK_STATUS: 1,
    getExtension: name => name === "KHR_parallel_shader_compile" ? { COMPLETION_STATUS_KHR: 2 } : null,
    createProgram: () => program, createShader: () => ({}),
    shaderSource() {}, compileShader() {}, attachShader() {}, linkProgram() {}, flush() {},
    getProgramParameter(handle, key) {
      assert.equal(handle, program);
      queries.push(key);
      if (key === gl.LINK_STATUS) assert.equal(complete, true);
      return key === gl.LINK_STATUS ? success : complete;
    },
    getShaderInfoLog: () => "link error",
    isContextLost: () => lost,
    deleteProgram: handle => deleted.push(handle),
    deleteShader: handle => deleted.push(handle),
  };
  return { gl, program, deleted, queries, complete() { complete = true; }, lose() { lost = true; } };
}

test("the globe waits without a blocking link query and transfers a completed program once", async () => {
  const h = compiler();
  const job = startGlobeProgram(h.gl);
  const pending = job.wait(new AbortController().signal);
  assert.deepEqual(h.queries, [2]);
  h.complete();
  await pending;
  assert.equal(job.finish(), h.program);
  job.dispose();
  assert.deepEqual(h.queries, [2, 2, 1]);
  assert.equal(h.deleted.length, 2);
  assert.ok(!h.deleted.includes(h.program));
  assert.equal(startGlobeProgram({ getExtension: () => null }), null);
});

test("a driver that never reports completion can fall back without reading the blocking link status", async t => {
  let time = 0;
  t.mock.method(performance, "now", () => time);
  const h = compiler();
  const job = startGlobeProgram(h.gl);
  time = 30_001;
  await assert.rejects(job.wait(new AbortController().signal), /did not finish linking/);
  job.dispose();
  assert.deepEqual(h.queries, [2]);
  assert.equal(h.deleted.length, 3);
});

test("cancel, context loss and link failure release the pending program and both shaders", async () => {
  for (const action of ["abort", "loss", "failure"]) {
    const h = compiler({ success: false });
    const job = startGlobeProgram(h.gl);
    const controller = new AbortController();
    if (action === "failure") h.complete();
    const pending = job.wait(controller.signal);
    if (action === "abort") {
      controller.abort();
      job.dispose();
      await assert.rejects(pending, { name: "AbortError" });
    } else if (action === "loss") {
      h.lose();
      await assert.rejects(pending, /context was lost/);
    } else {
      await pending;
      assert.throws(job.finish, /link error/);
    }
    job.dispose();
    assert.equal(h.deleted.length, 3);
    assert.equal(new Set(h.deleted).size, 3);
    assert.ok(h.deleted.includes(h.program));
  }
});

function previewHarness(t, linking = null) {
  const contexts = [];
  class Element extends EventTarget {
    constructor(tag) {
      super();
      this.tagName = tag.toUpperCase();
      this.dataset = {};
      this.attributes = new Map();
      this.children = [];
      this.width = 300;
      this.height = 150;
    }
    setAttribute(name, value) { this.attributes.set(name, value); }
    hasAttribute(name) { return this.attributes.has(name); }
    removeAttribute(name) { this.attributes.delete(name); }
    getAttribute(name) { return this.attributes.get(name) ?? null; }
    append(...children) { children.forEach(child => this.appendChild(child)); }
    appendChild(child) { this.children.push(child); child.parentElement = this; }
    remove() {
      const parent = this.parentElement;
      if (!parent) return;
      parent.children.splice(parent.children.indexOf(this), 1);
      this.parentElement = null;
    }
    find(predicate) {
      if (predicate(this)) return this;
      for (const child of this.children) {
        const result = child.find(predicate);
        if (result) return result;
      }
      return null;
    }
    querySelector(selector) { return this.find(element => element.className === selector.slice(1)); }
    focus() {}
    showModal() { this.open = true; }
    close() { this.open = false; }
    getContext(type) {
      assert.equal(this.tagName, "CANVAS");
      assert.equal(type, "webgl2");
      const context = { ...linking?.gl, canvas: this, losses: 0, isContextLost: () => context.losses > 0 };
      context.getExtension = name => {
        if (name === "KHR_parallel_shader_compile") return linking?.gl.getExtension(name) || null;
        assert.equal(name, "WEBGL_lose_context");
        return { loseContext: () => context.losses++ };
      };
      contexts.push(context);
      return context;
    }
  }
  const body = new Element("body");
  const document = {
    body, createElement: tag => new Element(tag), createElementNS: (_, tag) => new Element(tag),
    getElementById: id => body.find(element => element.id === id),
  };
  for (const [key, value] of Object.entries({ document, HTMLElement: Element })) {
    const previous = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { value, configurable: true });
    t.after(() => {
      if (previous) Object.defineProperty(globalThis, key, previous);
      else delete globalThis[key];
    });
  }
  const bootBlocking = state.bootBlocking;
  state.bootBlocking = true;
  t.after(() => { state.bootBlocking = bootBlocking; });
  return { document, contexts };
}

test("closing during snapshot capture immediately releases the pending context and opens a fresh one next time", async t => {
  const { document, contexts } = previewHarness(t);
  for (let run = 0; run < 2; run++) {
    openGlobePreview(null);
    const dialog = document.getElementById("globePreview");
    assert.equal(dialog.dataset.stage, "preparing");
    assert.equal(contexts.length, run + 1);
    const context = contexts.at(-1);
    assert.equal(context.losses, 0);
    document.getElementById("globeBackBtn").dispatchEvent(new Event("click"));
    assert.equal(document.getElementById("globePreview"), null);
    assert.equal(context.losses, 1);
    assert.deepEqual([context.canvas.width, context.canvas.height], [1, 1]);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(context.losses, 1);
  }
});

test("closing during a cold link detaches immediately and gates reentry until the pending driver is ready", async t => {
  const linking = compiler();
  const { document, contexts } = previewHarness(t, linking);
  t.mock.timers.enable({ apis: ["setTimeout"] });
  openGlobePreview(null);
  const first = contexts[0];
  document.getElementById("globeBackBtn").dispatchEvent(new Event("click"));
  assert.equal(document.getElementById("globePreview"), null);
  assert.equal(first.losses, 0);
  assert.notEqual(first.canvas.width, 1);
  openGlobePreview(null);
  assert.equal(contexts.length, 1);
  document.getElementById("globeBackBtn").dispatchEvent(new Event("click"));
  linking.complete();
  t.mock.timers.tick(110);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(contexts.length, 1);
  assert.equal(first.losses, 1);
  assert.equal(linking.deleted.length, 3);
  assert.deepEqual([first.canvas.width, first.canvas.height], [1, 1]);
});

test("a failed snapshot releases the WebGL context before the error dialog is dismissed", async t => {
  const { document, contexts } = previewHarness(t);
  const failed = new Promise(resolve => t.mock.method(console, "warn", resolve));
  openGlobePreview(null);
  await failed;
  const dialog = document.getElementById("globePreview");
  assert.equal(dialog.dataset.stage, "error");
  assert.equal(dialog.open, true);
  assert.equal(contexts.length, 1);
  assert.equal(contexts[0].losses, 1);
  document.getElementById("globeBackBtn").dispatchEvent(new Event("click"));
  assert.equal(contexts[0].losses, 1);
});
