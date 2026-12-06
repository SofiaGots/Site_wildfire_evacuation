# EGRESS-CY: public site

Public website of EGRESS-CY, an open research project on wildfire evacuation of the mountain villages of Cyprus (Troodos). It answers one question: *will people be able to get out in time, and how can we make sure they do?*

This repository holds the site and what is built so far: the road analysis in `tools/build_data.py` (independent routes out of four villages, from OpenStreetMap) and the Fire game (`game.html`), where you place a fire and see whether people can drive out. The traffic, fire-spread and Monte Carlo models described on the Method page are planned and not built; their results will be added as files in `data/` when they exist.

> **Research project, not an official tool.** Nothing here is an evacuation instruction or a live warning. In an emergency call 112 and follow the authorities.

## Structure

| Path | Purpose |
|---|---|
| `index.html`, `game.html`, `study-area.html`, `map.html`, `scenarios.html`, `method.html`, `data.html`, `residents.html`, `log.html` | The pages |
| `assets/` | Shared CSS and JS (`site.js` adds the header and footer, `map.js` the map, `scenarios.js` the scenario table, `gamecore.js` the routing and fire rules of the game, `game.js` the game page) |
| `data/` | Analysis output read by the site; format in [`data/README.md`](data/README.md) |
| `tools/` | `build_data.py` (road analysis), `test_build_data.py` and `test_gamecore.js` (tests) |
| `.github/workflows/pages.yml` | Deploys the site to GitHub Pages on every push to `main` |

There is no build step: the site is plain HTML, CSS and JavaScript, plus [MapLibre GL JS](https://maplibre.org/) loaded from a CDN and OpenStreetMap raster tiles.

## Build the map data

The map reads real OpenStreetMap data prepared by a script that needs only Python 3 (no packages):

```bash
python3 tools/build_data.py          # downloads roads, analyses exits, writes data/*.geojson and data/meta.json
python3 tools/test_build_data.py     # tests for the analysis
node tools/test_gamecore.js          # tests for the game engine, run on data/
```

Run it on a machine with internet access. It prints what it found (villages, exits, single points of failure) so you can sanity-check it before committing the files. See `data/README.md` for what each number means.

## Run locally

```bash
python3 -m http.server 8000
# open http://localhost:8000
```

Open it through a server, not as a `file://` page, because the map and scenario pages fetch files from `data/`.

## Deploy (optional)

The site works locally without this. Publishing gives it a public web address, so only do it if you want that. Every page has a `noindex` tag so search engines skip it; remove the tag from the pages (`grep -l robots *.html`) if you publish and want it found. The deploy workflow runs only when started by hand from the Actions tab.

1. In the repository, go to Settings, then Pages, and set **Source** to **GitHub Actions** (once).
2. Open the Actions tab, choose "Deploy site to GitHub Pages" and click **Run workflow**.
3. The workflow publishes the site; the address is shown in the workflow run.

GitHub Pages on a free account needs a public repository.

## Principles

- **No invented data.** Pages show an empty state until a real model export exists.
- **Uncertainty is shown.** Assumptions are listed next to the numbers, and results are given for more than one reading of the data where the answer depends on it.
- **Limits are stated** on each page that shows results, and in the Method page.

## Licences

Code: MIT (see `LICENSE`). Text and data: CC BY 4.0 (see `LICENSE-CONTENT.md`). Map data: OpenStreetMap contributors (ODbL).
