// Interactive map. Loads optional GeoJSON layers from data/. Nothing is invented:
// if a file is missing, the layer is skipped and the status line says so.
(function () {
  // Rough view over the Troodos / Limassol-district mountains. Not a study-area boundary.
  var CENTER = [32.9, 34.85];
  var ZOOM = 10;

  var statusEl = document.getElementById("layer-status");

  var map = new maplibregl.Map({
    container: "map",
    center: CENTER,
    zoom: ZOOM,
    style: {
      version: 8,
      sources: {
        osm: {
          type: "raster",
          tiles: ["https://tile.openstreetmap.org/{z}/{x}/{y}.png"],
          tileSize: 256,
          maxzoom: 19,
          attribution: "&copy; OpenStreetMap contributors"
        }
      },
      layers: [{ id: "osm", type: "raster", source: "osm" }]
    }
  });
  map.addControl(new maplibregl.NavigationControl({ showCompass: false }), "top-right");

  var layers = [
    { id: "roads", file: "data/roads.geojson", label: "roads" },
    { id: "exits", file: "data/exits.geojson", label: "exits" },
    { id: "villages", file: "data/villages.geojson", label: "villages" }
  ];

  function report(text) {
    var li = document.createElement("li");
    li.textContent = text;
    statusEl.appendChild(li);
  }

  function addLayer(def, data) {
    map.addSource(def.id, { type: "geojson", data: data });
    if (def.id === "roads") {
      map.addLayer({
        id: def.id,
        type: "line",
        source: def.id,
        paint: {
          // Amber = single point of failure for at least one village (or "closed" in a scenario).
          "line-color": [
            "case",
            ["==", ["get", "critical"], true],
            "#e3b341",
            ["==", ["get", "status"], "closed"],
            "#e3b341",
            "#7ee787"
          ],
          "line-width": ["case", ["==", ["get", "critical"], true], 3.5, 2]
        }
      });
    } else if (def.id === "exits") {
      map.addLayer({
        id: def.id,
        type: "circle",
        source: def.id,
        paint: {
          "circle-radius": 7,
          "circle-color": "#0d1117",
          "circle-stroke-color": "#7ee787",
          "circle-stroke-width": 2
        }
      });
    } else {
      map.addLayer({
        id: def.id,
        type: "circle",
        source: def.id,
        paint: {
          "circle-radius": 6,
          "circle-color": "#e3b341",
          "circle-stroke-color": "#0d1117",
          "circle-stroke-width": 1.5
        }
      });
      map.addLayer({
        id: def.id + "-label",
        type: "symbol",
        source: def.id,
        layout: { "text-field": ["get", "name"], "text-offset": [0, 1.2], "text-size": 12 },
        paint: { "text-color": "#0d1117", "text-halo-color": "#ffffff", "text-halo-width": 1.5 }
      });
    }

    map.on("click", def.id, function (e) {
      var f = e.features && e.features[0];
      if (!f) return;
      // Build the popup from DOM nodes, never from HTML strings, so data cannot inject markup.
      var box = document.createElement("div");
      Object.keys(f.properties || {}).forEach(function (k) {
        var row = document.createElement("div");
        var key = document.createElement("strong");
        key.textContent = k + ": ";
        row.appendChild(key);
        row.appendChild(document.createTextNode(String(f.properties[k])));
        box.appendChild(row);
      });
      new maplibregl.Popup().setLngLat(e.lngLat).setDOMContent(box).addTo(map);
    });
    map.on("mouseenter", def.id, function () { map.getCanvas().style.cursor = "pointer"; });
    map.on("mouseleave", def.id, function () { map.getCanvas().style.cursor = ""; });
  }

  map.on("load", function () {
    layers.forEach(function (def) {
      fetch(def.file)
        .then(function (r) {
          if (!r.ok) throw new Error(r.status);
          return r.json();
        })
        .then(function (data) {
          addLayer(def, data);
          report(def.label + ": loaded (" + (data.features ? data.features.length : 0) + " features)");
        })
        .catch(function () {
          report(def.label + ": not published yet (" + def.file + ")");
        });
    });
  });
})();
