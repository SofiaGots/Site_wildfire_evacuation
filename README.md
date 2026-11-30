# EGRESS-CY: public site

Public website of EGRESS-CY, an open research project on wildfire evacuation of the mountain villages of Cyprus (Troodos). It answers one question: *will people be able to get out in time, and how can we make sure they do?*

This repository holds only the site. The models (road graph, traffic, fire spread, Monte Carlo) live in the separate research repository and export their results here as files in `data/`.

> **Research project, not an official tool.** Nothing here is an evacuation instruction or a live warning. In an emergency call 112 and follow the authorities.

## Structure

| Path | Purpose |
|---|---|
| `index.html`, `map.html`, `scenarios.html`, `method.html`, `data.html`, `residents.html`, `log.html` | The pages |
| `assets/` | Shared CSS and JS (`site.js` adds the header and footer, `map.js` the map, `scenarios.js` the scenario table) |
| `data/` | Model exports read by the site; format in [`data/README.md`](data/README.md) |
| `.github/workflows/pages.yml` | Deploys the site to GitHub Pages on every push to `main` |

There is no build step: the site is plain HTML, CSS and JavaScript, plus [MapLibre GL JS](https://maplibre.org/) loaded from a CDN and OpenStreetMap raster tiles.

## Build the map data

The map reads real OpenStreetMap data prepared by a script that needs only Python 3 (no packages):

```bash
python3 tools/build_data.py          # downloads roads, analyses exits, writes data/*.geojson and data/meta.json
python3 tools/test_build_data.py     # tests for the analysis
```

Run it on a machine with internet access. It prints what it found (villages, exits, single points of failure) so you can sanity-check it before committing the files. See `data/README.md` for what each number means.

## Run locally

```bash
python3 -m http.server 8000
# open http://localhost:8000
```

Open it through a server, not as a `file://` page, because the map and scenario pages fetch files from `data/`.

## Deploy

1. Push to `main`.
2. In the repository, go to Settings, then Pages, and set **Source** to **GitHub Actions** (once).
3. The workflow publishes the site; the address is shown in the workflow run.

GitHub Pages on a free account needs a public repository.

## Principles

- **No invented data.** Pages show an empty state until a real model export exists.
- **Uncertainty is shown.** Results are medians and percentiles with their assumptions listed.
- **Limits are stated** on the Method page.

## Licences

Code: MIT (see `LICENSE`). Text and data: CC BY 4.0 (see `LICENSE-CONTENT.md`). Map data: OpenStreetMap contributors (ODbL).
