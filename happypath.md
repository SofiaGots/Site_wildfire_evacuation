# EGRESS-CY — Happy Path

An interactive map game about wildfire evacuation of the Troodos mountain villages in Cyprus. You place a fire next to a village and the program computes, car by car, whether people can drive out before the fire closes the roads. A research and teaching prototype, not an official tool.

## 1. Access / Launch

- Live URL (no local launch required): https://sofiagots.github.io/Site_wildfire_evacuation/ (needs internet; opens on any device).
- Or Local / LAN Launch (accessible on local network):

  ```bash
  git clone https://github.com/SofiaGots/Site_wildfire_evacuation.git
  cd Site_wildfire_evacuation
  python3 -m http.server 8000 --bind 0.0.0.0
  ```

  - On the host computer open `http://localhost:8000`.
  - From any other device on the same network open `http://<local-ip>:8000`. Find `<local-ip>` on macOS with `ipconfig getifaddr en0` (Wi-Fi), on Windows with `ipconfig` (IPv4 address).
  - Python 3 is the only requirement: there is nothing to install and no build step.
  - Every device needs internet access, because the map code (unpkg.com) and the map pictures (openstreetmap.org) load from the web. The road data itself is in the repository (`data/`).
  - Open the site through the server, not as a `file://` page: the game fetches files from `data/`.

## 2. Working Click Sequence

1. Open the site. The map shows the valley with yellow village dots. The hint at the bottom of the map says "Click anywhere on the map to start a fire".
2. In the card **1 Village** choose **Malia** (or click its yellow dot on the map).
3. In the card **Try an example** click **Leave early**. A fire appears about 3 km up Malia's main road and the animation plays.
   Result: "In this model, all 150 cars get out." The map shows the fire growing, roads inside the red dashed danger zone turning red, and cars (small dots) driving out along a blue line to the edge of the area.
4. Click **Leave late**.
   Result: only part of the cars get out (104 of 150 cars, people start at minute 45). The rest turn red: cut off by the fire.
5. Click **Crowded exit** (500 cars).
   Result: 288 of 500 cars get out. The cars split over two roads and queues build up; the result card names the longest wait.
6. Now make your own scenario: click anywhere on the map to move the fire, change **Wind blows from** and **Wind speed**, and drag **Start leaving** earlier or later.
   Result: the numbers in the **Result** card update about 0.2 seconds after you stop moving a slider: cars out, the latest start that still works, the minute the fire reaches the village, and the longest wait in a queue.
7. Press **Play** under the map, or drag the time slider, to watch the fire grow and the roads close minute by minute.
8. Click **Copy link to this scenario**, open the link in a new tab (or reload with `F5`).
   Result: the same village, fire and settings come back, because the whole scenario is stored in the web address.

## 3. Tech Stack

- **HTML, CSS and JavaScript (no framework, no build step):** the whole site is static files. The page logic is in `assets/game.js`, the layout in `assets/style.css`.
- **`assets/gamecore.js` (the engine):** plain JavaScript, no page code. It builds a graph of about 35,000 nodes and 35,000 edges from the roads, turns the fire into a closing time for every road (a wind-driven ellipse, Anderson 1983), and routes the cars one after another with a time-dependent Dijkstra search. Each road lets only a fixed number of cars in per hour, so queues build and cars switch to other roads.
- **MapLibre GL JS 4.7.1 and OpenStreetMap tiles:** draw the interactive map, the roads, the fire, the danger zone and the moving cars.
- **OpenStreetMap data via the Overpass API:** the source of all roads and villages (26 villages). Nothing is invented; every other number is a listed assumption.
- **Python 3 (standard library only), `tools/build_data.py`:** downloads the roads once, builds the graph, measures routes out of each village, and writes `data/*.geojson` and `data/meta.json`.
- **Node.js, `tools/test_gamecore.js` and `tools/make_figures.js`:** 21 engine tests, and the figures on the Model page are drawn from the real data.
- **Git and GitHub:** version control. A manual GitHub Pages workflow exists in `.github/workflows/`.
- **No backend and no database:** everything is computed in the browser, and the scenario is kept in the URL. This is a frontend-only prototype that demonstrates the core idea.
