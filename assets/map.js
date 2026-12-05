// Interactive map. Loads GeoJSON layers from data/ (written by tools/build_data.py).
// Nothing is invented: if a file is missing, the layer is skipped and the status line says so.
(function () {
  // Rough view over the Limassol-district mountains; replaced by the villages' bounds once loaded.
  var CENTER = [32.85, 34.79];
  var ZOOM = 11;
  var MAIN = [
    "motorway", "trunk", "primary", "secondary", "tertiary",
    "motorway_link", "trunk_link", "primary_link", "secondary_link", "tertiary_link"
  ];

  var statusEl = document.getElementById("layer-status");
  var allExitsBox = document.getElementById("show-all-exits");
  var metaEl = document.getElementById("meta-line");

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
  map.addControl(new maplibregl.ScaleControl({ unit: "metric" }), "bottom-left");

  // ---- helpers -------------------------------------------------------------------------
  function report(text) {
    var li = document.createElement("li");
    li.textContent = text;
    statusEl.appendChild(li);
  }

  var popup = null;
  function showPopup(lngLat, node) {
    if (popup) popup.remove(); // one popup at a time
    popup = new maplibregl.Popup({ maxWidth: "320px" }).setLngLat(lngLat).setDOMContent(node).addTo(map);
  }

  // Popups are built from DOM nodes and textContent, never from HTML strings.
  function box(title) {
    var el = document.createElement("div");
    var h = document.createElement("div");
    h.style.fontWeight = "700";
    h.style.marginBottom = "4px";
    h.textContent = title;
    el.appendChild(h);
    return el;
  }
  function row(parent, label, value) {
    var d = document.createElement("div");
    var k = document.createElement("span");
    k.style.color = "#8b96a5";
    k.textContent = label + ": ";
    d.appendChild(k);
    d.appendChild(document.createTextNode(String(value)));
    parent.appendChild(d);
  }
  function note(parent, text) {
    var d = document.createElement("div");
    d.style.cssText = "color:#8b96a5;margin-top:6px;font-size:12px";
    d.textContent = text;
    parent.appendChild(d);
  }
  function singles(n) { return n === 0 ? "none" : String(n); }

  function villagePopup(p) {
    var el = box(p.name);
    row(el, "Independent routes out (paved roads)", p.exits);
    row(el, "Main roads only", p.exits_main_roads);
    row(el, "Including dirt tracks", p.exits_with_tracks);
    row(el, "Single points of failure", singles(p.single_points));
    row(el, "Shortest route out of the study box", p.shortest_exit_km + " km");
    note(el, "Routes are checked only up to the edge of the study box.");
    if (p.warning) note(el, p.warning);
    return el;
  }
  function exitPopup(p) {
    var el = box("Exit: " + (p.name || p.highway));
    row(el, "Road type", p.highway);
    if (p.shortest_route_for) row(el, "Shortest route out for", p.shortest_route_for);
    note(el, "A road segment that crosses the edge of the study box.");
    return el;
  }
  function roadPopup(p) {
    var el = box(p.name || p.highway);
    row(el, "Road type", p.highway);
    row(el, "Length of this stretch", p.length_m + " m");
    if (p.critical) row(el, "Single point of failure for", p.critical_for);
    return el;
  }

  // ---- layers --------------------------------------------------------------------------
  function addRoads(data) {
    map.addSource("roads", { type: "geojson", data: data });
    map.addLayer({
      id: "roads",
      type: "line",
      source: "roads",
      paint: {
        // Amber = single point of failure for at least one village.
        "line-color": ["case", ["==", ["get", "critical"], true], "#e3b341", "#7ee787"],
        "line-width": [
          "case", ["==", ["get", "critical"], true], 4,
          ["match", ["get", "highway"], MAIN, 3, 1.5]
        ],
        "line-opacity": 0.85
      }
    });
  }

  function addExits(data) {
    map.addSource("exits", { type: "geojson", data: data });
    map.addLayer({
      id: "exits",
      type: "circle",
      source: "exits",
      filter: ["in", ["get", "highway"], ["literal", MAIN]], // main roads only, until the box is ticked
      paint: {
        "circle-radius": 6,
        "circle-color": "#0d1117",
        "circle-stroke-color": "#7ee787",
        "circle-stroke-width": 2
      }
    });
    if (allExitsBox) {
      allExitsBox.addEventListener("change", function () {
        map.setFilter("exits", allExitsBox.checked ? null : ["in", ["get", "highway"], ["literal", MAIN]]);
      });
    }
  }

  function addVillages(data) {
    var bounds = new maplibregl.LngLatBounds();
    data.features.forEach(function (f) {
      var c = f.geometry.coordinates;
      var el = document.createElement("div");
      el.className = "village-marker";
      var dot = document.createElement("span");
      dot.className = "dot";
      var label = document.createElement("span");
      label.className = "label";
      label.textContent = f.properties.name;
      el.appendChild(dot);
      el.appendChild(label);
      el.addEventListener("click", function (ev) {
        ev.stopPropagation();
        showPopup(c, villagePopup(f.properties));
      });
      new maplibregl.Marker({ element: el }).setLngLat(c).addTo(map);
      bounds.extend(c);
    });
    if (data.features.length) map.fitBounds(bounds, { padding: 90, maxZoom: 13, duration: 0 });
  }

  function addBox(meta) {
    var b = meta.box;
    if (!b) return;
    var ring = [[b.west, b.south], [b.east, b.south], [b.east, b.north], [b.west, b.north], [b.west, b.south]];
    map.addSource("study-box", {
      type: "geojson",
      data: { type: "Feature", properties: {}, geometry: { type: "LineString", coordinates: ring } }
    });
    map.addLayer({
      id: "study-box",
      type: "line",
      source: "study-box",
      paint: { "line-color": "#e3b341", "line-width": 2, "line-dasharray": [3, 2] }
    });
  }

  // Click on a road or an exit (villages have their own markers).
  map.on("click", function (e) {
    var r = 5;
    var area = [[e.point.x - r, e.point.y - r], [e.point.x + r, e.point.y + r]];
    var layers = ["exits", "roads"].filter(function (id) { return map.getLayer(id); });
    if (!layers.length) return;
    var f = map.queryRenderedFeatures(area, { layers: layers })[0];
    if (!f) return;
    showPopup(e.lngLat, f.layer.id === "exits" ? exitPopup(f.properties) : roadPopup(f.properties));
  });
  map.on("mousemove", function (e) {
    var layers = ["exits", "roads"].filter(function (id) { return map.getLayer(id); });
    var hit = layers.length && map.queryRenderedFeatures([[e.point.x - 4, e.point.y - 4], [e.point.x + 4, e.point.y + 4]], { layers: layers }).length;
    map.getCanvas().style.cursor = hit ? "pointer" : "";
  });

  function load(file, label, handler, describe) {
    return fetch(file)
      .then(function (r) {
        if (!r.ok) throw new Error(r.status);
        return r.json();
      })
      .then(function (data) {
        handler(data);
        report(label + ": loaded" + (describe ? " (" + describe(data) + ")" : ""));
      })
      .catch(function () {
        report(label + ": not published yet (" + file + ")");
      });
  }
  function count(d) { return (d.features ? d.features.length : 0) + " features"; }

  map.on("load", function () {
    // Order matters: roads first, so exits are drawn above them.
    load("data/roads.geojson", "roads", addRoads, count)
      .then(function () { return load("data/exits.geojson", "exits", addExits, count); })
      .then(function () { return load("data/villages.geojson", "villages", addVillages, count); })
      .then(function () {
        return load("data/meta.json", "study box and sources", function (meta) {
          addBox(meta);
          if (metaEl) {
            metaEl.textContent =
              "OpenStreetMap data as of " + (meta.osm_data_timestamp || "unknown date") +
              "; dashed amber line = study box, " + meta.buffer_km + " km around the villages.";
          }
        });
      });
  });
})();
