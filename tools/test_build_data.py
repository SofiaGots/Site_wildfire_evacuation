"""Tests for the graph analysis in build_data.py, on tiny synthetic road networks.

Run:  python3 tools/test_build_data.py
"""
import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import build_data as bd  # noqa: E402

BOX = (0.0, 0.0, 1.0, 1.0)  # S, W, N, E: inside is 0..1 in both axes


def way(wid, pts, highway="tertiary", name=""):
    """pts: list of (node id, lat, lon)."""
    return {
        "type": "way",
        "id": wid,
        "nodes": [p[0] for p in pts],
        "geometry": [{"lat": p[1], "lon": p[2]} for p in pts],
        "tags": {"highway": highway, "name": name},
    }


def raw(*ways):
    return {"elements": list(ways)}


class AnalysisTests(unittest.TestCase):
    def test_single_road_out_is_all_single_points(self):
        # V(1) - 2 - 3 - 4(outside)
        g = bd.build_graph(raw(way(1, [(1, 0.5, 0.5), (2, 0.5, 0.7), (3, 0.5, 0.9), (4, 0.5, 1.2)])))
        res, crit = bd.analyse(g, {"V": (0.5, 0.5, "V")}, BOX)
        self.assertEqual(res["V"]["exits"], 1)
        self.assertEqual(res["V"]["single_points"], 3)
        self.assertEqual(len(crit["V"]), 3)

    def test_two_independent_roads_have_no_single_point(self):
        # North road and south road, both leaving the box.
        g = bd.build_graph(
            raw(
                way(1, [(1, 0.5, 0.5), (2, 0.8, 0.5), (3, 1.2, 0.5)]),
                way(2, [(1, 0.5, 0.5), (4, 0.2, 0.5), (5, -0.2, 0.5)]),
            )
        )
        res, _ = bd.analyse(g, {"V": (0.5, 0.5, "V")}, BOX)
        self.assertEqual(res["V"]["exits"], 2)
        self.assertEqual(res["V"]["single_points"], 0)

    def test_shared_bottleneck_counts_as_one_exit(self):
        # Two branches from V merge at node 3, then one road leaves the box.
        g = bd.build_graph(
            raw(
                way(1, [(1, 0.5, 0.2), (2, 0.7, 0.4), (3, 0.5, 0.6)]),
                way(2, [(1, 0.5, 0.2), (4, 0.3, 0.4), (3, 0.5, 0.6)]),
                way(3, [(3, 0.5, 0.6), (5, 0.5, 0.9), (6, 0.5, 1.3)]),
            )
        )
        res, crit = bd.analyse(g, {"V": (0.5, 0.2, "V")}, BOX)
        self.assertEqual(res["V"]["exits"], 1)
        self.assertEqual(res["V"]["single_points"], 2)  # the two segments after the merge

    def test_village_snaps_to_largest_component(self):
        g = bd.build_graph(
            raw(
                way(1, [(1, 0.5, 0.2), (2, 0.5, 0.3)]),  # isolated stub inside the box
                way(2, [(3, 0.1, 0.1), (4, 0.1, 0.5), (5, 0.1, 1.5)]),  # a longer road that leaves
            )
        )
        # Largest component is road 2; the village snaps to it, so it is reported on that road.
        res, _ = bd.analyse(g, {"V": (0.1, 0.1, "V")}, BOX)
        self.assertEqual(res["V"]["exits"], 1)

    def test_outputs_are_valid_geojson(self):
        g = bd.build_graph(raw(way(1, [(1, 0.5, 0.5), (2, 0.5, 0.7), (3, 0.5, 1.2)], name="Main road")))
        res, crit = bd.analyse(g, {"V": (0.5, 0.5, "V")}, BOX)
        roads = bd.roads_geojson(g, BOX, crit)
        exits = bd.exits_geojson(g, BOX, res)
        vill = bd.villages_geojson(res)
        for fc in (roads, exits, vill):
            self.assertEqual(fc["type"], "FeatureCollection")
        self.assertEqual(len(exits["features"]), 1)
        self.assertEqual(exits["features"][0]["properties"]["shortest_route_for"], "V")
        self.assertTrue(all(f["properties"]["critical"] for f in roads["features"]))
        self.assertEqual(vill["features"][0]["properties"]["exits"], 1)


if __name__ == "__main__":
    unittest.main(verbosity=2)
