# data/

Map data read by the site. A file that is missing is simply skipped, and the page says so.

`roads.geojson`, `exits.geojson`, `villages.geojson` and `meta.json` are written by [`tools/build_data.py`](../tools/build_data.py) from OpenStreetMap. Do not edit them by hand and do not add invented geometry; rerun the script instead. Raw Overpass responses are cached in `data/raw/` (not committed).

All geometry is GeoJSON in WGS84 lon/lat (EPSG:4326).

## What the numbers mean

The analysis measures **road topology only**: no capacity, traffic, fire or population.

- **Study box:** the bounding box of the four villages plus a margin (`--buffer-km`, default 4). "Outside" means beyond this box. Routes are only checked up to the box edge, so a few kilometres from the villages; roads may converge beyond it.
- **Village:** every road node within `--radius-m` (default 300 m) of the village's OSM point. A village is cut off only if all of them are.
- **Exit:** a road segment that crosses the box edge.
- **Exits (per village):** the number of edge-disjoint routes from the village to outside the box (Menger's theorem). 1 means every route shares at least one segment.
- **Single point of failure:** a road segment whose loss cuts the whole village off from outside the box.
- **Three road sets.** The numbers depend strongly on which roads count, so each village has all three:
  - headline (`exits`, `single_points`): every downloaded class except dirt tracks;
  - `_main_roads`: only motorway, trunk, primary, secondary and tertiary roads (cautious);
  - `_with_tracks`: dirt tracks count as well (optimistic; they inflate the count).
- Roads are treated as two-way, so results are optimistic. Capacity, traffic, fire and population are not included.

## `roads.geojson`: LineString features

| Property | Meaning |
| --- | --- |
| `name` | Road name (English if tagged, else local) |
| `highway` | OSM road class |
| `length_m` | Length of this feature in metres |
| `critical` | `true` if this stretch is a single point of failure for at least one village (headline road set; dirt tracks are not drawn) |
| `critical_for` | Village names it is critical for |

## `exits.geojson`: Point features

| Property | Meaning |
| --- | --- |
| `name` | Road name, or its class if unnamed |
| `highway` | OSM road class |
| `shortest_route_for` | Villages whose shortest route out uses this exit |

## `villages.geojson`: Point features

| Property | Meaning |
| --- | --- |
| `name`, `osm_name` | Display name and the OSM name matched |
| `exits` | Edge-disjoint routes out, headline road set (capped at 20) |
| `single_points` | Segments on the shortest route that are single points of failure, headline road set |
| `exits_main_roads`, `single_points_main_roads` | Same, main roads only (cautious) |
| `exits_with_tracks`, `single_points_with_tracks` | Same, with dirt tracks (optimistic) |
| `road_nodes` | Road nodes counted as the village |
| `shortest_exit_km` | Length of the shortest route out of the box |
| `snap_m` | Distance from the village point to the road node used |
| `warning` | Present if `snap_m` is over 500 m |

## `meta.json`

Generation time, the OSM data timestamp, the study box, road classes and the list of assumptions. The Data page quotes it.

## `scenarios/index.json` (later phase)

Reserved for simulation results. It does not exist yet, and the Scenarios page says so.

```json
{
  "scenarios": [
    {
      "id": "string",
      "title": "string",
      "village": "string",
      "alert_min": 0,
      "rset_p50_min": 0,
      "rset_p90_min": 0,
      "aset_min": 0,
      "p_safe": 0.0,
      "latest_alert_min": 0
    }
  ]
}
```

Times are in minutes from ignition. The values above are the schema, not data.
