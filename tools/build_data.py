#!/usr/bin/env python3
"""Build the site's map data from OpenStreetMap (standard library only).

What it does
  1. Finds the four core study villages (Malia, Lofou, Kividez, Monagri) as OSM place nodes, and by default
     also every other named village or hamlet within --more-km (default 5) of them that sits on the road network.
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
  - Dirt tracks (highway=track) are excluded from the headline numbers because they inflate the exit
    count; results with tracks and with main roads only are reported next to it.
  - A village is every road node within --radius-m (default 300 m) of its OSM point, and it is cut off
    only if all of them are.

Usage
  python3 tools/build_data.py                 # downloads, caches raw responses in data/raw/
  python3 tools/build_data.py --buffer-km 6   # larger study box
  python3 tools/build_data.py --more-km 0     # only the four core villages
  python3 tools/build_data.py --more-km 10    # look further for more villages (bigger map, bigger files)
"""
import argparse
import hashlib
import heapq
import json
import math
import sys
import time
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

# OSM tags that may hold a village's name (alt_name can hold several values separated by ";").
NAME_KEYS = ("name", "name:en", "name:el", "alt_name", "old_name", "int_name")

# Display name -> regex of OSM names (Latin and Greek spellings), matched case-insensitively.
VILLAGES = {
    "Malia": "Mall?[ie]a|Mali|Μαλλ?ιά|Μαλλ?ια",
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

# The same road data is analysed three ways, because the answer depends on which roads count.
MAIN_ROADS = {
    "motorway", "trunk", "primary", "secondary", "tertiary",
    "motorway_link", "trunk_link", "primary_link", "secondary_link", "tertiary_link",
}
ROAD_SETS = {
    "paved": lambda h: h != "track",  # headline: all road classes except dirt tracks
    "main_roads": lambda h: h in MAIN_ROADS,  # cautious: only primary/secondary/tertiary and above
    "with_tracks": lambda h: True,  # optimistic: dirt tracks count as exits too
}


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
def overpass(query, cache_dir=None, label="query"):
    """Run an Overpass query. Responses are cached per query text, so changing a query never reuses old data."""
    cache_file = None
    if cache_dir is not None:
        cache_file = cache_dir / f"{label}_{hashlib.sha1(query.encode()).hexdigest()[:8]}.json"
    if cache_file is not None and cache_file.exists():
        print(f"  using cached {cache_file}")
        return json.loads(cache_file.read_text(encoding="utf-8"))
    body = urllib.parse.urlencode({"data": query}).encode()
    errors = []
    rounds = 3
    for attempt in range(rounds):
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
            except Exception as exc:  # busy server (502/504/429), network or JSON error: try the next one
                errors.append(f"{url}: {exc}")
                print(f"  failed: {url}: {exc}", file=sys.stderr)
        if attempt < rounds - 1:
            wait = 10 * (attempt + 1)
            print(f"  servers busy, retrying in {wait} s (attempt {attempt + 2} of {rounds})", file=sys.stderr)
            time.sleep(wait)
    raise SystemExit("Overpass request failed on every server:\n" + "\n".join(errors[-len(OVERPASS_URLS):]))


def villages_query():
    s, w, n, e = SEARCH_BBOX
    parts = []
    for rx in VILLAGES.values():
        parts.append(
            f'node["place"][~"^(name|name:en|name:el|alt_name|old_name|int_name)$"~"^({rx})$",i]({s},{w},{n},{e});'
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
        names = [part.strip() for k in NAME_KEYS for part in tags.get(k, "").split(";") if part.strip()]
        for disp, rx in VILLAGES.items():
            if any(re.fullmatch(rx, nm, re.IGNORECASE) for nm in names):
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


def extra_places_query(core, km):
    s, w, n, e = expand_bbox([(v[0], v[1]) for v in core.values()], km)
    return f'[out:json][timeout:60];node["place"~"^(village|hamlet)$"]["name"]({s},{w},{n},{e});out;'


def pick_extra_villages(raw, core, km, limit=40):
    """Named villages and hamlets within `km` of any core village, other than the core villages themselves.
    Returns {display name: (lat, lon, osm name)}, nearest to the core villages first."""
    core_names = {n.lower() for n in core} | {v[2].lower() for v in core.values() if v[2]}
    found = []
    for el in raw.get("elements", []):
        if el.get("type") != "node":
            continue
        tags = el.get("tags", {})
        name = tags.get("name:en") or tags.get("int_name") or tags.get("name")
        if not name or name.lower() in core_names:
            continue
        pt = (el["lat"], el["lon"])
        dists = [haversine_m(pt, (v[0], v[1])) for v in core.values()]
        if min(dists) < 400 or min(dists) > km * 1000:
            continue  # the same place as a core village, or too far away
        found.append((min(dists), name, pt, tags.get("name") or name))
    found.sort()
    out, seen = {}, set()
    for _, name, pt, osm_name in found:
        if name.lower() in seen:
            continue  # two places with one name nearby: keep the nearest
        seen.add(name.lower())
        out[name] = (pt[0], pt[1], osm_name)
        if len(out) >= limit:
            break
    return out


def parse_overrides(items):
    """--village "Malia=34.8123,32.8765" -> {'Malia': (lat, lon, 'manual coordinates')}"""
    out = {}
    for item in items:
        try:
            name, coords = item.split("=", 1)
            lat, lon = (float(x) for x in coords.split(","))
        except ValueError:
            raise SystemExit(f'Bad --village value {item!r}; use NAME=LAT,LON, e.g. "Malia=34.8123,32.8765"')
        if name not in VILLAGES:
            raise SystemExit(f"Unknown village {name!r}; choose from: {', '.join(VILLAGES)}")
        out[name] = (lat, lon, "manual coordinates")
    return out


def show_nearby_places(found, cache_dir):
    """Print the place names OSM has near the villages already found, to spot a missing village's spelling."""
    if found:
        box = expand_bbox([(v[0], v[1]) for v in found.values()], 8)
    else:
        box = SEARCH_BBOX
    s, w, n, e = box
    q = (
        "[out:json][timeout:60];"
        f'node["place"~"^(village|hamlet|town|suburb|locality)$"]({s},{w},{n},{e});out;'
    )
    try:
        raw = overpass(q, cache_dir, "places")
    except SystemExit as exc:
        print(f"\nCould not list nearby places: {exc}")
        return
    rows = []
    for el in raw.get("elements", []):
        t = el.get("tags", {})
        rows.append((t.get("name:en") or t.get("name") or "?", t.get("name", ""), t.get("place", ""), el["lat"], el["lon"]))
    print(f"\nPlaces in OSM within 8 km of the villages found ({len(rows)}):")
    for en, local, kind, lat, lon in sorted(rows):
        print(f"  {en:<28} {local:<24} {kind:<9} {lat:.4f}, {lon:.4f}")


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


def reaches_outside(g, starts, bbox, banned_edge=None):
    """True if any node in `starts` can reach a node outside the box without using `banned_edge`.
    Nodes outside the box are terminal: the search never continues past them."""
    seen, queue = set(starts), deque(starts)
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


def shortest_route_out(g, starts, bbox):
    """Dijkstra by length from any node in `starts` to the first node outside the box.
    Returns (metres, [edge ids]) or None."""
    dist = {s: 0.0 for s in starts}
    prev = {}
    heap = [(0.0, s) for s in starts]
    heapq.heapify(heap)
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


def disjoint_routes(g, starts, bbox, limit=MAX_EXITS):
    """Maximum number of edge-disjoint routes from the village (all nodes in `starts`) to outside
    the box (Menger / max-flow with the village's nodes joined to one source)."""
    cap = defaultdict(int)
    for e in g.edges:
        cap[(e["u"], e["v"])] += 1
        cap[(e["v"], e["u"])] += 1
    flow = 0
    while flow < limit:
        prev, queue, found = {s: None for s in starts}, deque(starts), None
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


def village_nodes(g, point, bbox, component, radius_m):
    """The village as a set of road nodes: every node of the main road network within `radius_m`
    of the village point. If none is that close, the single nearest node is used.
    Returns (nodes, distance in metres to the nearest node)."""
    near, best, best_d = [], None, math.inf
    for nid in component:
        p = g.pos[nid]
        if not inside(p, bbox):
            continue
        d = haversine_m(point, p)
        if d < best_d:
            best, best_d = nid, d
        if d <= radius_m:
            near.append(nid)
    if not near and best is not None:
        near = [best]
    return near, best_d


def analyse(g, villages, bbox, radius_m=300):
    """villages: {name: (lat, lon, osm_name)}. Returns (village results, critical edges by village).

    A village is cut off only if *all* its road nodes are cut off, so a short street inside the
    village is not a single point of failure while another street leads out."""
    comp = largest_component(g)
    results, critical = {}, defaultdict(set)
    for name, (lat, lon, osm_name) in villages.items():
        nodes, snap_m = village_nodes(g, (lat, lon), bbox, comp, radius_m)
        res = {"name": name, "osm_name": osm_name, "lat": lat, "lon": lon, "snap_m": snap_m}
        if not nodes:
            res.update(exits=0, single_points=0, shortest_exit_km=None, route=[], road_nodes=0)
            results[name] = res
            continue
        route = shortest_route_out(g, nodes, bbox)
        crit = set()
        if route:
            for eid in route[1]:
                if not reaches_outside(g, nodes, bbox, banned_edge=eid):
                    crit.add(eid)
        critical[name] = crit
        res.update(
            exits=disjoint_routes(g, nodes, bbox),
            single_points=len(crit),
            shortest_exit_km=round(route[0] / 1000, 2) if route else None,
            route=route[1] if route else [],
            road_nodes=len(nodes),
        )
        results[name] = res
    return results, critical


# --------------------------------------------------------------------------- output
def analyse_variants(rraw, villages, bbox, radius_m):
    """Run the analysis for each road set. Returns {variant: (graph, results, critical)}."""
    out = {}
    for name, keep in ROAD_SETS.items():
        elements = [e for e in rraw.get("elements", []) if keep(e.get("tags", {}).get("highway", ""))]
        g = build_graph({"elements": elements})
        results, critical = analyse(g, villages, bbox, radius_m)
        out[name] = (g, results, critical)
    return out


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


def villages_geojson(results, others=None):
    """`results` = headline analysis; `others` = {variant name: results} added as sensitivity columns."""
    feats = []
    for res in results.values():
        extra = {}
        for variant, vres in (others or {}).items():
            extra[f"exits_{variant}"] = vres[res["name"]]["exits"]
            extra[f"single_points_{variant}"] = vres[res["name"]]["single_points"]
        props = {
            "name": res["name"],
            "osm_name": res["osm_name"],
            "exits": res["exits"],
            "single_points": res["single_points"],
            **extra,
            "shortest_exit_km": res["shortest_exit_km"],
            "road_nodes": res["road_nodes"],
            "snap_m": round(res["snap_m"]) if res["snap_m"] != math.inf else None,
        }
        if res.get("extra"):
            props["extra"] = True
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
    ap.add_argument(
        "--more-km", type=float, default=5.0,
        help="also add every named village or hamlet within this many km of the four core villages (default 5; 0 = core only)",
    )
    ap.add_argument("--max-extra", type=int, default=30, help="most extra villages to add (default 30)")
    ap.add_argument(
        "--radius-m", type=float, default=300.0, help="a village = road nodes within this distance of its point (default 300)"
    )
    ap.add_argument("--cache", default="data/raw", help="folder for raw Overpass responses")
    ap.add_argument(
        "--village",
        action="append",
        default=[],
        metavar="NAME=LAT,LON",
        help='set a village by hand if OSM cannot find it, e.g. --village "Malia=34.8123,32.8765"',
    )
    args = ap.parse_args()
    out, cache = Path(args.out), Path(args.cache)

    print("1/4 finding villages")
    manual = parse_overrides(args.village)
    vraw = overpass(villages_query(), cache, "villages")
    villages = pick_villages(vraw)
    villages.update(manual)  # coordinates given by hand win over OSM
    missing = [v for v in VILLAGES if v not in villages]
    for name, (lat, lon, osm_name) in villages.items():
        print(f"  {name}: OSM '{osm_name}' at {lat:.4f}, {lon:.4f}")
    if missing:
        print(f"\nNot found in OSM: {', '.join(missing)}")
        show_nearby_places({k: v for k, v in villages.items()}, cache)
        raise SystemExit(
            "\nLook for the missing village in the list above. Then either fix its spelling in VILLAGES "
            'in tools/build_data.py, or pass its coordinates, e.g.:\n  python3 tools/build_data.py --village "Malia=LAT,LON"'
        )

    core = dict(villages)
    extra = {}
    if args.more_km > 0:
        praw = overpass(extra_places_query(core, args.more_km), cache, "places_more")
        extra = pick_extra_villages(praw, core, args.more_km, args.max_extra)
        villages.update(extra)
        print(f"  plus {len(extra)} more villages and hamlets nearby: {', '.join(extra) or 'none'}")

    bbox = expand_bbox([(v[0], v[1]) for v in villages.values()], args.buffer_km)
    print(f"2/4 downloading roads in box S{bbox[0]:.4f} W{bbox[1]:.4f} N{bbox[2]:.4f} E{bbox[3]:.4f}")
    rraw = overpass(roads_query(bbox), cache, "roads")

    print("3/4 building graphs and analysing (three road sets)")
    variants = analyse_variants(rraw, villages, bbox, args.radius_m)
    for vname, (vg, vres, _) in variants.items():
        tag = "  <- headline, shown on the map" if vname == "paved" else ""
        print(f"  [{vname}] {len(vg.edges)} road segments{tag}")
        for r in vres.values():
            print(
                f"    {r['name']:<8} exits={r['exits']}  single points={r['single_points']}  "
                f"shortest route out={r['shortest_exit_km']} km  ({r['road_nodes']} road nodes within "
                f"{args.radius_m:g} m, nearest {r['snap_m']:.0f} m)"
            )
    g, results, critical = variants["paved"]
    # An extra village is kept only if it sits on the road network and has a way out of the box.
    drop = {
        n for n, r in results.items()
        if n in extra and (r["road_nodes"] == 0 or r["snap_m"] > 300 or r["shortest_exit_km"] is None)
    }
    if drop:
        print(f"  left out (not on the road network, or no way out): {', '.join(sorted(drop))}")
    results = {n: dict(r, extra=(n in extra)) for n, r in results.items() if n not in drop}
    others = {k: {n: r for n, r in v[1].items() if n not in drop} for k, v in variants.items() if k != "paved"}

    print("4/4 writing files")
    write_json(out / "roads.geojson", roads_geojson(g, bbox, critical))
    write_json(out / "exits.geojson", exits_geojson(g, bbox, results))
    write_json(out / "villages.geojson", villages_geojson(results, others))
    write_json(
        out / "meta.json",
        {
            "generated_utc": datetime.now(timezone.utc).strftime("%Y-%m-%d %H:%M"),
            "osm_data_timestamp": rraw.get("osm3s", {}).get("timestamp_osm_base", ""),
            "source": "OpenStreetMap contributors via Overpass API (ODbL)",
            "box": {"south": bbox[0], "west": bbox[1], "north": bbox[2], "east": bbox[3]},
            "buffer_km": args.buffer_km,
            "village_radius_m": args.radius_m,
            "more_km": args.more_km,
            "extra_villages": [n for n, r in results.items() if r.get("extra")],
            "road_classes_downloaded": HIGHWAYS.split("|"),
            "road_sets": {
                "paved": "headline: every downloaded class except highway=track",
                "main_roads": "cautious: motorway, trunk, primary, secondary, tertiary (and links)",
                "with_tracks": "optimistic: dirt tracks count as routes too",
            },
            "segments_headline": len(g.edges),
            "assumptions": [
                "Roads are treated as two-way; one-way tags are ignored.",
                "Outside means beyond the study box; exits are segments crossing the box edge.",
                f"A village is all road nodes within {args.radius_m:g} m of its OSM point.",
                "Headline numbers exclude dirt tracks (highway=track); results with tracks and with main roads only are given as sensitivity.",
                "Topology only: no capacity, traffic or fire.",
            ],
        },
    )
    print("done")


if __name__ == "__main__":
    main()
