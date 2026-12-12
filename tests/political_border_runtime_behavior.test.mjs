import test from 'node:test';
import assert from 'node:assert/strict';
import topojson from '../vendor/topojson-client.min.js';
import { buildOwnerBorderMesh } from '../js/core/renderer/border_mesh_dynamic_runtime.js';
import { createPoliticalBorderRuntime } from '../js/core/renderer/political_border_runtime.js';

const mesh = {type:'MultiLineString', coordinates:[[[9.5599,47.541],[9.5959,47.4837]]]};
function harness() {
  const state = {activeScenarioId:'tno',mapSemanticMode:'political',
    activeScenarioManifest:{mesh_pack_url:'mesh_pack.json'},
    scenarioBaselineOwnersByFeatureId:Object.freeze({a:'GER',b:'SWI'}),
    styleConfig:{empireBorders:{political:'auto'}},
    runtimePoliticalTopology:{objects:{political:{geometries:[{id:'shell'}]}}}};
  let calls=0;
  const owner=createPoliticalBorderRuntime({state,resolveOwnerCode:e=>e.id,
    buildMesh:()=>{calls++;return mesh;}});
  return {state,owner,calls:()=>calls,pack:{scenario_id:'tno',meshes:{opening_owner_borders:mesh}}};
}

test('switching scenes discards the previous border mesh', () => {
  const h=harness();h.state.activeScenarioMeshPack=h.pack;
  h.owner.getMeshes();h.state.activeScenarioId='other';
  assert.deepEqual(h.owner.getMeshes(),[]);
});

test('an empty complete political mesh is valid and never falls back to reference borders', () => {
  const h=harness();
  h.state.activeScenarioMeshPack={...h.pack,meshes:{opening_owner_borders:{type:'MultiLineString',coordinates:[]}}};
  assert.deepEqual(h.owner.getMeshes(),[]);
  assert.equal(h.owner.diagnostics().status,'ready');
  assert.equal(h.calls(),0);
});

test('shared border arcs reuse entity decisions within a build and reflect later ownership and sea changes', () => {
  const west = { type: 'Polygon', arcs: [[0, 1, 2]], properties: { owner: 'A' } };
  const east = { type: 'Polygon', arcs: [[-2, -1, 3]], properties: { owner: 'B' } };
  const runtimeTopology = {
    type: 'Topology',
    objects: { political: { type: 'GeometryCollection', geometries: [west, east] } },
    arcs: [[[0, 0], [0, 1]], [[0, 1], [0, 2]], [[0, 2], [-1, 1], [0, 0]], [[0, 0], [1, 1], [0, 2]]],
  };
  const decisions = [], lookups = [];
  const build = () => buildOwnerBorderMesh({
    runtimeTopology, globalTopojson: topojson, excludeSea: true,
    shouldExcludeOwnerBorderEntity(entity, { excludeSea }) {
      decisions.push(entity);
      return excludeSea && entity.properties.sea;
    },
    resolveOwnerBorderCode(entity) {
      lookups.push(entity);
      return entity.properties.owner;
    },
  }).coordinates;
  const boundary = [[[0, 0], [0, 1], [0, 2]]];
  assert.deepEqual(build(), boundary);
  assert.deepEqual(decisions, [west, east]);
  assert.deepEqual(lookups, [west, east]);
  east.properties.owner = 'A';
  assert.deepEqual(build(), []);
  east.properties.owner = 'B';
  east.properties.sea = true;
  lookups.length = 0;
  assert.deepEqual(build(), []);
  assert.deepEqual(lookups, []);
  east.properties.sea = false;
  assert.deepEqual(build(), boundary);
});
