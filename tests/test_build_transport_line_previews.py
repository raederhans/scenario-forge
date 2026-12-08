import json
import tempfile
import unittest
from pathlib import Path

from shapely.geometry import LineString

from tools.build_transport_line_previews import topology_lines, write_preview


class TransportLinePreviewTest(unittest.TestCase):
    def preview(self, arcs, *, refs=None, minimum=0, routes=None):
        geometries = [
            {"type": "LineString", "arcs": indices,
             "properties": {"id": str(i), "class": "motorway", "ref": routes[i] if routes else ""}}
            for i, indices in enumerate(refs or [[j] for j in range(len(arcs))])
        ]
        with tempfile.TemporaryDirectory() as directory:
            full = Path(directory) / "roads.topo.json"
            preview = full.with_name("roads.preview.topo.json")
            full.write_text(json.dumps({"type": "Topology", "arcs": arcs, "objects": {
                "roads": {"type": "GeometryCollection", "geometries": geometries}}}))
            write_preview(full, preview, "roads", {"motorway": minimum})
            result = json.loads(preview.read_bytes())
        sx, sy = result["transform"]["scale"]
        return [(props, [(round(x*sx, 5), round(y*sy, 5)) for x, y in coords])
                for props, coords in topology_lines(result, "roads")]

    def test_reversed_arcs_join_before_applying_chain_length_threshold(self):
        lines = self.preview([[(0, 0), (.1, 0)], [(.2, 0), (.1, 0)], [(.2, 0), (.4, 0)]],
                             refs=[[0], [~1, 2]], minimum=40)
        self.assertEqual(len(lines), 1)
        props, coords = lines[0]
        self.assertEqual(props["id"], "1")
        self.assertEqual(set((coords[0], coords[-1])), {(0, 0), (.4, 0)})

    def test_smallest_turn_at_fork_unless_other_branch_shares_route(self):
        arcs = [[(0, 0), (1, 0)], [(1, 0), (2, .1)], [(1, 0), (2, .6)]]
        for routes, target in [(None, (2, .1)), (["A", "B", "A"], (2, .6))]:
            with self.subTest(routes=routes):
                lines = self.preview(arcs, routes=routes)
                self.assertEqual(len(lines), 2)
                self.assertIn({(0, 0), target}, [{coords[0], coords[-1]} for _, coords in lines])

    def test_short_isolated_chain_dropped(self):
        self.assertEqual(self.preview([[(0, 0), (.01, 0)]], minimum=10), [])

    def test_simplification_keeps_snapped_t_junction_inside_through_route(self):
        lines = self.preview([[(0, 0), (.3, .0001), (1, 0)], [(.5, .00008), (.5, .3)]])
        self.assertEqual(len(lines), 2)
        through = next(coords for _, coords in lines if (0, 0) in coords)
        branch = next(coords for _, coords in lines if (.5, .3) in coords)
        self.assertEqual(set(through) & set(branch), {(.5, .00008)})
        self.assertNotIn((.3, .0001), through)

    def test_simplification_keeps_disjoint_routes_apart(self):
        lines = self.preview([[(0, 0), (.015, .001), (.03, 0)], [(.015, -.1), (.015, .0005)]])
        first, second = (LineString(coords) for _, coords in lines)
        self.assertTrue(first.disjoint(second))
