#!/usr/bin/env python3
"""Build the site's map data from OpenStreetMap (standard library only).

What it does
  1. Finds the study villages (Malia, Lofou, Kividez, Monagri) as OSM place nodes.
  2. Downloads the drivable roads around them (Overpass API) inside a study box.
  3. Builds a road graph and measures, for each village:
       - exits: number of edge-disjoint routes out of the study box (Menger),
       - single points of failure: road segments whose loss cuts the village off,
       - shortest route out of the box, in km.
  4. Writes data/roads.geojson, data/exits.geojson, data/villages.geojson, data/meta.json.

What it does NOT do: capacity, traffic, fire, population. It measures road topology only.

Definitions you should know
  - "Outside" means beyond the study box (villages' bounding box + --buffer-km).
    An exit is a road segment that crosses the box edge, so the numbers depend on that box.
  - Roads are treated as two-way (one-way tags are ignored), so connectivity is optimistic.
  - highway=track is included because mountain tracks are used in practice; it may overstate real exits.

Usage
  python3 tools/build_data.py                 # downloads, caches raw responses in data/raw/
  python3 tools/build_data.py --buffer-km 6   # larger study box
"""
import argparse
import heapq
import json
import math
import sys
import urllib.parse
import urllib.request
from collections import defaultdict, deque
from datetime import datetime, timezone
from pathlib import Path

OVERPASS_URLS = [
    "https://overpass-api.de/api/interpreter",
    "https://overpass.kumi.systems/api/interpreter",
]

# (south, west, north, east): generous search area covering the Limassol-district mountains.
SEARCH_BBOX = (34.6, 32.5, 35.1, 33.3)

# Display name -> regex of OSM names (Latin and Greek spellings).
VILLAGES = {
    "Malia": "Malia|Μαλιά",
    "Lofou": "Lofou|Lophou|Λόφου",
    "Kividez": "Kividhes|Kividez|Kivides|Κυβίδες",
    "Monagri": "Monagri|Monagrouli|Μοναγρί",
}

HIGHWAYS = (
    "motorway|trunk|primary|secondary|tertiary|unclassified|residential|"
    "motorway_link|trunk_link|primary_link|secondary_link|tertiary_link|track"
)

MAX_EXITS = 20
SNAP_WARN_M = 500


# --------------------------------------------------------------------------- geometry
def haversine_m(a, b):
    lat1, lon1 = math.radians(a[0]), math.radians(a[1])
    lat2, lon2 = math.radians(b[0]), math.radians(b[1])
    h = math.sin((lat2 - lat1) / 2) ** 2 + math.cos(lat1) * math.cos(lat2) * math.sin((lon2 - lon1) / 2) ** 2
    return 2 * 6371008.8 * math.asin(math.sqrt(h))


def expand_bbox(points, km):
    lats = [p[0] for p in points]
    lons = [p[1] for p in points]
    mid = (min(lats) + max(lats)) / 2
    dlat = km / 111.0
    dlon = km / (111.0 * math.cos(math.radians(mid)))
    return (min(lats) - dlat, min(lons) - dlon, max(lats) + dlat, max(lons) + dlon)


def inside(p, bbox):
    s, w, n, e = bbox
    return s <= p[0] <= n and w <= p[1] <= e


# --------------------------------------------------------------------------- Overpass
def overpass(query, cache_file=None):
    if cache_file is not None and cache_file.exists():
        print(f"  using cached {cache_file}")
        return json.loads(cache_file.read_text(encoding="utf-8"))
    body = urllib.parse.urlencode({"data": query}).encode()
    errors = []
    for url in OVERPASS_URLS:
        try:
            req = urllib.request.Request(
                url, data=body, headers={"User-Agent": "egress-cy-site/0.1 (open research project)"}
            )
            with urllib.request.urlopen(req, timeout=240) as resp:
                out = json.load(resp)
            if cache_file is not None:
                cache_file.parent.mkdir(parents=True, exist_ok=True)
                cache_file.write_text(json.dumps(out), encoding="utf-8")
            return out
        except Exception as exc:  # network, HTTP or JSON error: try the next server
            errors.append(f"{url}: {exc}")
            print(f"  failed: {url}: {exc}", file=sys.stderr)
    raise SystemExit("Overpass request failed on every server:\n" + "\n".join(errors))


def villages_query():
    s, w, n, e = SEARCH_BBOX
    parts = []
    for rx in VILLAGES.values():
        parts.append(
            f'node["place"~"^(village|hamlet|town)$"][~"^name(:en)?$"~"^({rx})$"]({s},{w},{n},{e});'
        )
    return "[out:json][timeout:60];(" + "".join(parts) + ");out;"


def roads_query(bbox):
    s, w, n, e = bbox
    return (
        f'[out:json][timeout:180];way["highway"~"^({HIGHWAYS})$"]({s},{w},{n},{e});out geom;'
    )


def pick_villages(raw):
    """Return {display name: (lat, lon, osm name)}; where a name is ambiguous, take the candidate
    closest to the centre of all candidates (the other villages are close by)."""
    import re

    cands = defaultdict(list)
    for el in raw.get("elements", []):
        if el.get("type") != "node":
            continue
        tags = el.get("tags", {})
        names = [tags.get("name", ""), tags.get("name:en", "")]
        for disp, rx in VILLAGES.items():
            if any(re.fullmatch(rx, nm) for nm in names if nm):
                cands[disp].append((el["lat"], el["lon"], tags.get("name:en") or tags.get("name")))
    chosen = {}
    allpts = [(c[0], c[1]) for lst in cands.values() for c in lst]
    if not allpts:
        return chosen
    centre = (sum(p[0] for p in allpts) / len(allpts), sum(p[1] for p in allpts) / len(allpts))
    for _ in range(2):
        for disp, lst in cands.items():
            chosen[disp] = min(lst, key=lambda c: haversine_m((c[0], c[1]), centre))
        pts = [(c[0], c[1]) for c in chosen.values()]
        centre = (sum(p[0] for p in pts) / len(pts), sum(p[1] for p in pts) / len(pts))
    return chosen


# --------------------------------------------------------------------------- graph
class Graph:
    def __init__(self):
        self.pos = {}  # node id -> (lat, lon)
        self.edges = []  # dicts: u, v, way, highway, name, length
        self.adj = defaultdict(list)  # node -> [(neighbour, edge id)]
        self.ways = defaultdict(list)  # way id -> [edge ids in order]


def build_graph(raw):
    g = Graph()
    for el in raw.get("elements", []):
        if el.get("type") != "way":
            continue
        nodes, geom = el.get("nodes"), el.get("geometry")
        if not nodes or not geom or len(nodes) != len(geom):
            continue
        tags = el.get("tags", {})
        for nid, pt in zip(nodes, geom):
            if pt:
                g.pos[nid] = (pt["lat"], pt["lon"])
        for a, b in zip(nodes, nodes[1:]):
            if a == b or a not in g.pos or b not in g.pos:
                continue
            eid = len(g.edges)
            g.edges.append(
                {
                    "u": a,
                    "v": b,
                    "way": el["id"],
                    "highway": tags.get("highway", ""),
                    "name": tags.get("name:en") or tags.get("name") or "",
                    "length": haversine_m(g.pos[a], g.pos[b]),
                }
            )
            g.adj[a].append((b, eid))
            g.adj[b].append((a, eid))
            g.ways[el["id"]].append(eid)
    return g


def largest_component(g):
    seen, best = set(), set()
    for start in g.adj:
        if start in seen:
            continue
        comp, queue = {start}, deque([start])
        while queue:
            x = queue.popleft()
            for y, _ in g.adj[x]:
                if y not in comp:
                    comp.add(y)
                    queue.append(y)
        seen |= comp
        if len(comp) > len(best):
            best = comp
    return best


def reaches_outside(g, start, bbox, banned_edge=None):
    """True if `start` can reach a node outside the box without using `banned_edge`.
    Nodes outside the box are terminal: the search never continues past them."""
    seen, queue = {start}, deque([start])
    while queue:
        x = queue.popleft()
        for y, eid in g.adj[x]:
            if eid == banned_edge or y in seen:
                continue
            if not inside(g.pos[y], bbox):
                return True
            seen.add(y)
            queue.append(y)
    return False


def shortest_route_out(g, start, bbox):
    """Dijkstra by length to the first node outside the box. Returns (metres, [edge ids]) or None."""
    dist = {start: 0.0}
    prev = {}
    heap = [(0.0, start)]
    while heap:
        d, x = heapq.heappop(heap)
        if d > dist.get(x, math.inf):
            continue
        if not inside(g.pos[x], bbox):
            path, cur = [], x
            while cur in prev:
                cur, eid = prev[cur]
                path.append(eid)
            return d, path[::-1]
        for y, eid in g.adj[x]:
            nd = d + g.edges[eid]["length"]
            if nd < dist.get(y, math.inf):
                dist[y] = nd
                prev[y] = (x, eid)
                heapq.heappush(heap, (nd, y))
    return None


def disjoint_routes(g, start, bbox, limit=MAX_EXITS):
    """Maximum number of edge-disjoint routes from `start` to outside the box (Menger / max-flow)."""
    cap = defaultdict(int)
    for e in g.edges:
        cap[(e["u"], e["v"])] += 1
        cap[(e["v"], e["u"])] += 1
    flow = 0
    while flow < limit:
        prev, queue, found = {start: None}, deque([start]), None
        while queue and found is None:
            x = queue.popleft()
            for y, _ in g.adj[x]:
                if y in prev or cap[(x, y)] <= 0:
                    continue
                prev[y] = x
                if not inside(g.pos[y], bbox):
                    found = y
                    break
                queue.append(y)
        if found is None:
            break
        cur = found
        while prev[cur] is not None:
            p = prev[cur]
            cap[(p, cur)] -= 1
            cap[(cur, p)] += 1
            cur = p
        flow += 1
    return flow


def snap(g, point, bbox, component):
    best, best_d = None, math.inf
    for nid in component:
        p = g.pos[nid]
        if not inside(p, bbox):
            continue
        d = haversine_m(point, p)
        if d < best_d:
            best, best_d = nid, d
    return best, best_d


def analyse(g, villages, bbox):
    """villages: {name: (lat, lon, osm_name)}. Returns (village results, critical edges by village)."""
    comp = largest_component(g)
    results, critical = {}, defaultdict(set)
    for name, (lat, lon, osm_name) in villages.items():
        node, snap_m = snap(g, (lat, lon), bbox, comp)
        res = {"name": name, "osm_name": osm_name, "lat": lat, "lon": lon, "snap_m": snap_m}
        if node is None:
            res.update(exits=0, single_points=0, shortest_exit_km=None, route=[], node=None)
            results[name] = res
            continue
        route = shortest_route_out(g, node, bbox)
        crit = set()
        if route:
            for eid in route[1]:
                if not reaches_outside(g, node, bbox, banned_edge=eid):
                    crit.add(eid)
        critical[name] = crit
        res.update(
            exits=disjoint_routes(g, node, bbox),
            single_points=len(crit),
            shortest_exit_km=round(route[0] / 1000, 2) if route else None,
            route=route[1] if route else [],
            node=node,
        )
        results[name] = res
    return results, critical


# --------------------------------------------------------------------------- output
def r5(p):
    return [round(p[1], 5), round(p[0], 5)]  # GeoJSON order: lon, lat


def roads_geojson(g, bbox, critical):
    crit_for = defaultdict(list)
    for vname, eids in critical.items():
        for eid in eids:
            crit_for[eid].append(vname)
    feats = []
    for way_id, eids in g.ways.items():
        run, key = [], None

        def flush():
            if len(run) >= 2:
                e0 = g.edges[run_edges[0]]
                feats.append(
                    {
                        "type": "Feature",
                        "properties": {
                            "name": e0["name"],
                            "highway": e0["highway"],
                            "length_m": round(sum(g.edges[i]["length"] for i in run_edges)),
                            "critical": bool(key),
                            "critical_for": key or "",
                        },
                        "geometry": {"type": "LineString", "coordinates": [r5(g.pos[n]) for n in run]},
                    }
                )

        run_edges = []
        for eid in eids:
            e = g.edges[eid]
            if not (inside(g.pos[e["u"]], bbox) or inside(g.pos[e["v"]], bbox)):
                flush()
                run, run_edges, key = [], [], None
                continue
            k = ", ".join(sorted(crit_for.get(eid, [])))
            if run and (k != key or run[-1] != e["u"]):
                flush()
                run, run_edges = [], []
            if not run:
                run, run_edges, key = [e["u"]], [], k
            run.append(e["v"])
            run_edges.append(eid)
        flush()
    return {"type": "FeatureCollection", "features": feats}


def exits_geojson(g, bbox, results):
    used = defaultdict(list)
    for name, res in results.items():
        if res["route"]:
            used[res["route"][-1]].append(name)
    feats = []
    for eid, e in enumerate(g.edges):
        a_in, b_in = inside(g.pos[e["u"]], bbox), inside(g.pos[e["v"]], bbox)
        if a_in == b_in:
            continue
        pt = g.pos[e["u"] if a_in else e["v"]]
        feats.append(
            {
                "type": "Feature",
                "properties": {
                    "name": e["name"] or e["highway"],
                    "highway": e["highway"],
                    "shortest_route_for": ", ".join(sorted(used.get(eid, []))),
                },
                "geometry": {"type": "Point", "coordinates": r5(pt)},
            }
        )
    return {"type": "FeatureCollection", "features": feats}


def villages_geojson(results):
    feats = []
    for res in results.values():
        props = {
            "name": res["name"],
            "osm_name": res["osm_name"],
            "exits": res["exits"],
            "single_points": res["single_points"],
            "shortest_exit_km": res["shortest_exit_km"],
            "snap_m": round(res["snap_m"]) if res["snap_m"] != math.inf else None,
        }
        if props["snap_m"] is not None and props["snap_m"] > SNAP_WARN_M:
            props["warning"] = "village point is far from the nearest road; check the result"
        feats.append(
            {
                "type": "Feature",
                "properties": props,
                "geometry": {"type": "Point", "coordinates": r5((res["lat"], res["lon"]))},
            }
        )
    return {"type": "FeatureCollection", "features": feats}


def write_json(path, obj):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(obj, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    print(f"  wrote {path} ({path.stat().st_size // 1024} KB)")


# --------------------------------------------------------------------------- main
def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--buffer-km", type=float, default=4.0, help="margin around the villages' box (default 4)")
    ap.add_argument("--out", default="data", help="output folder (default data)")
    ap.add_argument("--cache", default="data/raw", help="folder for raw Overpass responses")
    args = ap.parse_args()
    out, cache = Path(args.out), Path(args.cache)

    print("1/4 finding villages")
    vraw = overpass(villages_query(), cache / "villages.json")
    villages = pick_villages(vraw)
    missing = [v for v in VILLAGES if v not in villages]
    for name, (lat, lon, osm_name) in villages.items():
        print(f"  {name}: OSM '{osm_name}' at {lat:.4f}, {lon:.4f}")
    if missing:
        raise SystemExit(f"Not found in OSM: {', '.join(missing)}. Check the spellings in VILLAGES.")

    bbox = expand_bbox([(v[0], v[1]) for v in villages.values()], args.buffer_km)
    print(f"2/4 downloading roads in box S{bbox[0]:.4f} W{bbox[1]:.4f} N{bbox[2]:.4f} E{bbox[3]:.4f}")
    rraw = overpass(roads_query(bbox), cache / f"roads_buffer{args.buffer_km:g}km.json")

    print("3/4 building graph and analysing")
    g = build_graph(rraw)
    print(f"  {len(g.pos)} nodes, {len(g.edges)} road segments")
    results, critical = analyse(g, villages, bbox)
    for r in results.values():
        print(
            f"  {r['name']}: exits={r['exits']}, single points={r['single_points']}, "
            f"shortest route out={r['shortest_exit_km']} km, snapped {r['snap_m']:.0f} m"
        )

    print("4/4 writing files")
    write_json(out / "roads.geojson", roads_geojson(g, bbox, critical))
    write_json(out / "exits.geojson", exits_geojson(g, bbox, results))
    write_json(out / "villages.geojson", villages_geojson(results))
    write_json(
        out / "meta.json",
        {
            "generated_utc": datetime.now(timezone.utc).strftime("%Y-%m-%d %H:%M"),
            "osm_data_timestamp": rraw.get("osm3s", {}).get("timestamp_osm_base", ""),
            "source": "OpenStreetMap contributors via Overpass API (ODbL)",
            "box": {"south": bbox[0], "west": bbox[1], "north": bbox[2], "east": bbox[3]},
            "buffer_km": args.buffer_km,
            "road_classes": HIGHWAYS.split("|"),
            "segments": len(g.edges),
            "assumptions": [
                "Roads are treated as two-way; one-way tags are ignored.",
                "Outside means beyond the study box; exits are segments crossing the box edge.",
                "highway=track is included as a possible exit.",
                "Topology only: no capacity, traffic or fire.",
            ],
        },
    )
    print("done")


if __name__ == "__main__":
    main()
