import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const cli = "node_modules/@playwright/test/cli.js";

// Titles are only cost hints. Playwright discovery decides what must run.
export function balanceFlows(keys, seconds, count) {
  if (!Number.isInteger(count) || count < 1 || keys.length < count) throw Error("Invalid golden group count");
  if (new Set(keys).size !== keys.length) throw Error("Ambiguous golden test titles");
  const groups = Array.from({ length: count }, () => ({ seconds: 0, keys: [] }));
  const cost = key => Number.isFinite(seconds[key]) && seconds[key] > 0 ? seconds[key] : 60;
  for (const key of [...keys].sort().sort((a, b) => cost(b) - cost(a))) {
    const group = groups.reduce((a, b) => a.seconds <= b.seconds ? a : b);
    group.keys.push(key);
    group.seconds += cost(key);
  }
  return groups;
}

function discover(extra = []) {
  const output = execFileSync(process.execPath, [cli, "test", "tests/e2e/golden",
    "--list", "--reporter=json", ...extra], { cwd: root, encoding: "utf8" });
  const report = JSON.parse(output);
  if (report.errors.length) throw Error(JSON.stringify(report.errors));
  const keys = [];
  function visit(suite, titles) {
    for (const spec of suite.specs) keys.push([spec.file, ...titles, spec.title].join(" › "));
    for (const child of suite.suites || []) visit(child, [...titles, child.title]);
  }
  for (const suite of report.suites) visit(suite, []);
  return keys;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const seconds = JSON.parse(readFileSync(new URL("./golden_durations.json", import.meta.url), "utf8"));
  const groups = balanceFlows(discover(), seconds, 3);
  const index = Number(process.argv[2]) - 1;
  const group = groups[index];
  if (!group) throw Error("Expected group 1, 2 or 3");
  const directory = new URL("../.runtime/tmp/", import.meta.url);
  mkdirSync(directory, { recursive: true });
  const file = fileURLToPath(new URL(`golden-${index + 1}.txt`, directory));
  writeFileSync(file, group.keys.join("\n") + "\n");
  // Detect title escaping, prefix collisions or runner changes before doing real work.
  const actual = discover(["--test-list", file]);
  if (JSON.stringify(actual.sort()) !== JSON.stringify(group.keys.sort())) {
    throw Error("Playwright selected a different set of tests from the planned group");
  }
  console.log(`Golden group ${index + 1}: ${actual.length} tests, estimated ${group.seconds}s`);
}
