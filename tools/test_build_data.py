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


def place(nid, name, lat, lon, kind="village", **tags):
    return {"type": "node", "id": nid, "lat": lat, "lon": lon, "tags": {"place": kind, "name": name, **tags}}


class ExtraVillageTests(unittest.TestCase):
    CORE = {"Malia": (34.8167, 32.7827, "Mallia"), "Lofou": (34.8159, 32.8754, "Lofou")}

    def test_picks_named_places_nearby_and_skips_core_duplicates_and_far_ones(self):
        raw_places = {"elements": [
            place(1, "Mallia", 34.8167, 32.7827),                 # a core village under its OSM name
            place(2, "Pachna", 34.7830, 32.7990),                 # near: kept
            place(3, "Far village", 35.5, 33.5),                  # too far
            place(4, "Malia hamlet", 34.8168, 32.7828),           # within 400 m of a core village: same place
            place(5, "Vouni", 34.7600, 32.8300, **{"name:en": "Vouni (en)"}),  # English name preferred
        ]}
        out = bd.pick_extra_villages(raw_places, self.CORE, km=8)
        self.assertEqual(sorted(out), ["Pachna", "Vouni (en)"])
        self.assertEqual(out["Vouni (en)"][2], "Vouni")  # osm name kept as it is in OSM

    def test_same_name_twice_keeps_the_nearest_and_limit_applies(self):
        raw_places = {"elements": [
            place(1, "Dupe", 34.80, 32.80), place(2, "Dupe", 34.78, 32.84),
            place(3, "A", 34.79, 32.79), place(4, "B", 34.78, 32.83), place(5, "C", 34.77, 32.85),
        ]}
        out = bd.pick_extra_villages(raw_places, self.CORE, km=10)
        self.assertEqual(list(out).count("Dupe"), 1)
        self.assertEqual(len(bd.pick_extra_villages(raw_places, self.CORE, km=10, limit=2)), 2)

    def test_query_asks_for_villages_and_hamlets_with_a_name(self):
        q = bd.extra_places_query(self.CORE, 6)
        self.assertIn("village|hamlet", q)
        self.assertIn('["name"]', q)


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

    def test_village_radius_stops_dead_end_street_counting_as_single_point(self):
        # The village point sits on a short dead-end street S-A (about 220 m); A has two roads out.
        g = bd.build_graph(
            raw(
                way(1, [(1, 0.5, 0.5), (2, 0.5, 0.502)]),
                way(2, [(2, 0.5, 0.502), (3, 0.8, 0.502), (4, 1.2, 0.502)]),
                way(3, [(2, 0.5, 0.502), (5, 0.2, 0.502), (6, -0.2, 0.502)]),
            )
        )
        small, _ = bd.analyse(g, {"V": (0.5, 0.5, "V")}, BOX, radius_m=100)
        self.assertEqual((small["V"]["exits"], small["V"]["single_points"]), (1, 1))
        wide, _ = bd.analyse(g, {"V": (0.5, 0.5, "V")}, BOX, radius_m=300)
        self.assertEqual((wide["V"]["exits"], wide["V"]["single_points"]), (2, 0))
        self.assertEqual(wide["V"]["road_nodes"], 2)

    def test_tracks_only_count_in_the_optimistic_variant(self):
        # One paved road out (north) and one dirt track out (south).
        r = raw(
            way(1, [(1, 0.5, 0.5), (2, 0.8, 0.5), (3, 1.2, 0.5)], highway="secondary"),
            way(2, [(1, 0.5, 0.5), (4, 0.2, 0.5), (5, -0.2, 0.5)], highway="track"),
        )
        v = {"V": (0.5, 0.5, "V")}
        got = bd.analyse_variants(r, v, BOX, 300)
        self.assertEqual(got["paved"][1]["V"]["exits"], 1)
        self.assertEqual(got["main_roads"][1]["V"]["exits"], 1)
        self.assertEqual(got["with_tracks"][1]["V"]["exits"], 2)
        fc = bd.villages_geojson(got["paved"][1], {k: x[1] for k, x in got.items() if k != "paved"})
        props = fc["features"][0]["properties"]
        self.assertEqual((props["exits"], props["exits_with_tracks"], props["exits_main_roads"]), (1, 2, 1))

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


class VillageTests(unittest.TestCase):
    def node(self, lat, lon, **tags):
        return {"type": "node", "id": 1, "lat": lat, "lon": lon, "tags": tags}

    def test_matches_case_insensitive_and_alt_name(self):
        raw_nodes = {
            "elements": [
                self.node(34.8, 32.9, place="village", name="LOFOU"),
                self.node(34.75, 32.85, place="village", name="Κυβίδες", **{"name:en": "Pano Kivides"}),
                self.node(34.81, 32.91, place="hamlet", name="Μοναγρί"),
                self.node(34.82, 32.87, place="village", name="Μαλιά", alt_name="Malia;Maleia"),
            ]
        }
        got = bd.pick_villages(raw_nodes)
        self.assertEqual(set(got), {"Malia", "Lofou", "Kividez", "Monagri"})

    def test_malia_greek_double_lambda(self):
        # OSM Greek spelling of Malia has two lambdas.
        for nm in ("Μαλλιά", "Μαλιά", "Malia", "Mallia"):
            got = bd.pick_villages({"elements": [self.node(34.8164, 32.7828, place="village", name=nm)]})
            self.assertIn("Malia", got, nm)

    def test_ambiguous_name_picks_candidate_near_the_others(self):
        raw_nodes = {
            "elements": [
                self.node(34.80, 32.90, place="village", name="Lofou"),
                self.node(34.81, 32.91, place="village", name="Monagri"),
                self.node(34.82, 32.87, place="village", name="Malia"),
                self.node(35.00, 32.60, place="village", name="Malia"),  # a different Malia, far away
            ]
        }
        got = bd.pick_villages(raw_nodes)
        self.assertAlmostEqual(got["Malia"][0], 34.82)

    def test_manual_override_parsing(self):
        self.assertEqual(bd.parse_overrides(["Malia=34.5,32.5"]), {"Malia": (34.5, 32.5, "manual coordinates")})
        with self.assertRaises(SystemExit):
            bd.parse_overrides(["Malia=oops"])
        with self.assertRaises(SystemExit):
            bd.parse_overrides(["Atlantis=1,2"])


if __name__ == "__main__":
    unittest.main(verbosity=2)
