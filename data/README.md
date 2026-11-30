# data/

Model exports read by the site. A file that is missing is simply skipped, and the page says so. Do not put invented or placeholder geometry here.

All geometry is GeoJSON in **WGS84 lon/lat (EPSG:4326)**. Re-project from the metric CRS used in the model (EPSG:32636) before export.

## `roads.geojson`: LineString features

| Property | Type | Meaning |
|---|---|---|
| `name` | string, optional | Road name |
| `highway` | string | OSM road class |
| `lanes` | number | Lanes used by the model |
| `capacity_vph` | number | Capacity used in the traffic model |
| `status` | string, optional | `"closed"` draws the road in amber (e.g. at a chosen scenario time) |
| `assumed` | boolean | `true` if any attribute was filled from the class table |

## `exits.geojson`: Point features

| Property | Type | Meaning |
|---|---|---|
| `name` | string | Exit name |
| `village` | string | Village it serves |

## `villages.geojson`: Point features

| Property | Type | Meaning |
|---|---|---|
| `name` | string | Village name |
| `population` | number | Allocated population |
| `exits` | number | Independent exits (minimum cut) |
| `vulnerability` | number | Vulnerability index |

## `scenarios/index.json`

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

Times are in minutes from ignition. `p_safe` is a share between 0 and 1. The values above are the schema, not data.
