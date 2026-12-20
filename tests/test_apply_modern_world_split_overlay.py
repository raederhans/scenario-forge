import json
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

from tools import apply_modern_world_split_overlay as overlay
from tools import materialize_polar_scenarios as materialize


class ModernWorldOverlayTests(unittest.TestCase):
    def setUp(self):
        runtime = Path(__file__).resolve().parents[1] / ".runtime/tmp"
        runtime.mkdir(parents=True, exist_ok=True)
        temp = TemporaryDirectory(dir=runtime)
        self.addCleanup(temp.cleanup)
        self.directory = Path(temp.name) / "modern_world"
        self.directory.mkdir()
        payloads = {
            "runtime_topology.topo.json": {"objects": {"political": {"geometries": [
                {"properties": {"id": fid, "cntr_code": "AA"}} for fid in ("a", "b")]}}},
            "owners.by_feature.json": {"owners": {"a": "AA", "b": "AA"}, "baseline_hash": "old"},
            "cores.by_feature.json": {"cores": {"a": ["AA"], "b": ["AA"]}, "baseline_hash": "old"},
            "countries.json": {"countries": {"AA": {"tag": "AA", "color_hex": "#123456",
                "source_type": "canonical_baseline", "source": "canonical_baseline",
                "quality": "direct_country_copy", "feature_count": 2}}},
            "manifest.json": {"default_country": "AA", "baseline_hash": "old", "summary": {
                "feature_count": 2, "quality_counts": {"direct_country_copy": 2},
                "source_counts": {"canonical_baseline": 2}}},
        }
        for name, payload in payloads.items():
            (self.directory / name).write_text(json.dumps(payload), encoding="utf-8")
        self.rules = {"version": 1, "entries": [{"id": "new", "scenarios": ["modern_world"],
            "tag": "NEW", "name_en": "New", "name_zh": "新", "parent_owner_tag": "AA",
            "select": {"feature_ids": ["a"]}, "cores": ["AA"]}]}
        self.repairs = self.enterContext(patch.object(materialize, "apply_safe_scenario_contract_repairs",
                                                     return_value=[]))
        self.enterContext(patch.object(materialize, "synchronize_scenario_snapshot"))

    def read(self, name):
        return json.loads((self.directory / name).read_text(encoding="utf-8"))

    def run_overlay(self, rules=None, **kwargs):
        return overlay.run_scenario(self.rules if rules is None else rules, self.directory,
                                    load_plans=lambda _: [], load_hierarchy=lambda _: ({}, {}), **kwargs)

    def test_assignments_counts_summary_and_idempotence(self):
        self.assertEqual(self.run_overlay()["changed_count"], 1)
        self.assertEqual(self.read("owners.by_feature.json")["owners"], {"a": "NEW", "b": "AA"})
        self.assertEqual(self.read("cores.by_feature.json")["cores"]["a"], ["AA"])
        countries = self.read("countries.json")["countries"]
        self.assertEqual(countries["NEW"]["source_type"], "scenario_extension")
        self.assertEqual(countries["NEW"]["feature_count"], 1)
        self.assertEqual(countries["AA"]["feature_count"], 1)
        manifest = self.read("manifest.json")
        self.assertEqual(manifest["summary"]["quality_counts"], {"direct_country_copy": 1, "manual_reviewed": 1})
        self.assertEqual(manifest["summary"]["source_counts"], {"canonical_baseline": 1, "manual_rule": 1})
        self.assertNotEqual(manifest["baseline_hash"], "old")
        self.assertEqual(manifest["baseline_hash"], self.read("cores.by_feature.json")["baseline_hash"])
        before = {p.name: p.read_bytes() for p in self.directory.iterdir()}
        self.assertEqual(self.run_overlay()["changed_count"], 0)
        self.assertEqual(before, {p.name: p.read_bytes() for p in self.directory.iterdir()})
        self.repairs.assert_called_once()


    def test_retired_feature_redirects_and_existing_feature_priority(self):
        manifest = self.read("manifest.json")
        manifest["hierarchy_overrides"] = {
            "feature_redirects": {
                "old_a": "other_a", "other_a": "a",
                "old_b": "b", "b": "a",
            }
        }
        (self.directory / "manifest.json").write_text(json.dumps(manifest), encoding="utf-8")
        entry = self.rules["entries"][0]
        entry["select"] = {"feature_ids": ["old_a", "b"]}
        entry["exclude"] = {"feature_ids": ["old_b"]}
        before = json.dumps(self.rules)
        self.assertEqual(self.run_overlay()["changed_count"], 1)
        self.assertEqual(self.read("owners.by_feature.json")["owners"], {"a": "NEW", "b": "AA"})
        self.assertEqual(json.dumps(self.rules), before)
        self.assertEqual(self.run_overlay()["changed_count"], 0)

    def test_unknown_feature_still_fails(self):
        self.rules["entries"][0]["select"] = {"feature_ids": ["unknown"]}
        with self.assertRaisesRegex(ValueError, "unknown feature unknown"):
            self.run_overlay(dry_run=True)


class ModernBatchTwoIntegrationTests(unittest.TestCase):
    def test_overlay_replay_has_no_assignments(self):
        root = Path(__file__).resolve().parents[1]
        rules = json.loads((root / "data/scenario-rules/modern_world.split_overlay.json").read_text())
        report = overlay.run_scenario(rules,dry_run=True)
        self.assertEqual(report['changed_count'],0)
        self.assertTrue(all(row['changed_count']==0 for row in report['entries']))
        owners = json.loads((root / "data/scenarios/modern_world/owners.by_feature.json").read_bytes())["owners"]
        retained = ("4036", "5921", "5947", "5955", "6160", "6219", "6317", "7413")
        self.assertEqual({owners["RU_ARCTIC_FB_" + suffix] for suffix in retained}, {"RU"})
