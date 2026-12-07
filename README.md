# EGRESS-CY: public site

Public website of EGRESS-CY, an open research project on wildfire evacuation of the mountain villages of Cyprus (Troodos). It answers one question: *will people be able to get out in time, and how can we make sure they do?*

This repository holds the site: an interactive map game where you pick a village, place a fire and see whether people can drive out in time (`index.html`), a short About page (`about.html`) and a technical page for people who know graphs (`model.html`). The road data comes from OpenStreetMap (`tools/build_data.py`). The traffic and fire models are deliberately simple; better ones are planned and not built.

**Demo:** see [`happypath.md`](happypath.md) for how to launch the site and the click sequence.

> **Research project, not an official tool.** Nothing here is an evacuation instruction or a live warning. In an emergency call 112 and follow the authorities.

## Structure

| Path | Purpose |
|---|---|
| `index.html` | The game: map, controls and result |
| `about.html` | What it is, how it works, what it leaves out, data and licences |
| `model.html` | The graph, closing times, queues and counting, in technical terms |
| `assets/` | `gamecore.js` (roads, fire, queues; no page code), `game.js` (the game page), `site.js` (header and footer), `style.css`, `fig-graph.svg` and `fig-sweep.svg` (figures drawn from the real data) |
| `data/` | Road data read by the game; format in [`data/README.md`](data/README.md) |
| `tools/` | `build_data.py` (downloads and prepares the data), `make_figures.js` (redraws the two figures on `model.html`), `test_build_data.py` and `test_gamecore.js` (tests) |
| `.github/workflows/pages.yml` | Optional: deploys the site to GitHub Pages when started by hand |

There is no build step: the site is plain HTML, CSS and JavaScript, plus [MapLibre GL JS](https://maplibre.org/) loaded from a CDN and OpenStreetMap raster tiles.

## Villages

The script always looks for four **core villages**: Malia, Lofou, Kividez and Monagri. They set the size of the map. It then adds every other named village or hamlet within 5 km of them that sits on the road network and has a way out (today 22 more, 26 in total). Villages that are not on a road, or have no route out, are left out, and the script says which. Run it on a computer with internet access:

```bash
python3 tools/build_data.py                              # core villages plus nearby ones
python3 tools/build_data.py --more-km 0                  # only the four core villages
python3 tools/build_data.py --more-km 8 --max-extra 40   # look further, allow more villages
```

Things to know:

- **There is no limit of four or eight.** Any number works. With up to 8 villages the game shows one button per village; with more it shows a drop-down list, because buttons would take too much room. On the map, village names appear only for the selected village and when you zoom in, so many markers stay readable.
- **The map grows with the villages**, so the files in `data/` get bigger and every village's route out is measured to the new, farther edge. A village near the edge of the box can look better or worse only because of where the edge is.
- `--max-extra` (default 30) is the most extra villages the script will keep.
- After a rebuild, run `node tools/make_figures.js` to redraw the figures on `model.html`, and the tests below.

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

Open it through a server, not as a `file://` page, because the game fetches files from `data/`.

## Deploy (optional)

The site works locally without this. Publishing gives it a public web address, so only do it if you want that. Every page has a `noindex` tag so search engines skip it; remove the tag from the pages (`grep -l robots *.html`) if you publish and want it found. The deploy workflow runs only when started by hand from the Actions tab.

1. In the repository, go to Settings, then Pages, and set **Source** to **GitHub Actions** (once).
2. Open the Actions tab, choose "Deploy site to GitHub Pages" and click **Run workflow**.
3. The workflow publishes the site; the address is shown in the workflow run.

GitHub Pages on a free account needs a public repository.

## Principles

- **No invented data.** Roads are real OpenStreetMap data; every other number is a listed assumption.
- **Uncertainty is shown.** Assumptions are listed next to the numbers, and results are given for more than one reading of the data where the answer depends on it.
- **Limits are stated** on each page that shows results, and on the About page.

## Licences

Code: MIT (see `LICENSE`). Text and data: CC BY 4.0 (see `LICENSE-CONTENT.md`). Map data: OpenStreetMap contributors (ODbL).
