// Fills the findings sentence and the village table from data/villages.geojson and data/meta.json,
// so no number on the site is typed by hand. All text is set with textContent.
(function () {
  function plural(n, one, many) {
    return n + " " + (n === 1 ? one : many);
  }

  // One sentence that stays true whatever the data says.
  function summarise(props, meta) {
    if (!props.length) return "No villages in the data yet.";
    var min = Math.min.apply(null, props.map(function (p) { return p.exits; }));
    var minMain = Math.min.apply(null, props.map(function (p) { return p.exits_main_roads; }));
    var weak = props
      .filter(function (p) { return p.single_points > 0; })
      .map(function (p) { return p.name; });
    var box = meta && meta.buffer_km ? meta.buffer_km + " km beyond the villages" : "beyond the villages";

    var s = "Up to the edge of the study box (" + box + "), every village has at least " +
      plural(min, "independent route", "independent routes") + " out on paved roads";
    if (minMain >= 1) {
      s += " and at least " + minMain + " on main roads alone";
    } else {
      s += ", but at least one village has no route on main roads alone";
    }
    s += weak.length
      ? ". One road stretch would cut off " + weak.join(", ") + "."
      : ". No single road stretch would cut a village off.";
    return s;
  }

  function cell(tag, text) {
    var el = document.createElement(tag);
    el.textContent = text;
    return el;
  }

  function buildTable(props) {
    var table = document.createElement("table");
    var head = document.createElement("tr");
    [
      "Village",
      "Routes out, paved roads",
      "Main roads only",
      "With dirt tracks",
      "Single points of failure",
      "Shortest route to the box edge"
    ].forEach(function (h) { head.appendChild(cell("th", h)); });
    table.appendChild(head);
    props.forEach(function (p) {
      var tr = document.createElement("tr");
      tr.appendChild(cell("td", p.name));
      tr.appendChild(cell("td", p.exits));
      tr.appendChild(cell("td", p.exits_main_roads));
      tr.appendChild(cell("td", p.exits_with_tracks));
      tr.appendChild(cell("td", p.single_points === 0 ? "none" : p.single_points));
      tr.appendChild(cell("td", p.shortest_exit_km + " km"));
      table.appendChild(tr);
    });
    return table;
  }

  if (typeof module !== "undefined" && module.exports) {
    module.exports = { summarise: summarise };
  }
  if (typeof document === "undefined") return;

  var summaryEl = document.getElementById("findings-summary");
  var tableEl = document.getElementById("village-table");
  var metaEl = document.getElementById("meta-line");
  if (!summaryEl && !tableEl && !metaEl) return;

  function getJson(file) {
    return fetch(file).then(function (r) {
      if (!r.ok) throw new Error(r.status);
      return r.json();
    });
  }

  Promise.all([getJson("data/villages.geojson"), getJson("data/meta.json").catch(function () { return null; })])
    .then(function (res) {
      var props = res[0].features.map(function (f) { return f.properties; });
      var meta = res[1];
      if (summaryEl) summaryEl.textContent = summarise(props, meta);
      if (tableEl) {
        tableEl.textContent = "";
        tableEl.appendChild(buildTable(props));
      }
      if (metaEl && meta) {
        metaEl.textContent =
          "OpenStreetMap data as of " + (meta.osm_data_timestamp || "an unknown date") +
          ". Study box: " + meta.buffer_km + " km around the villages. A village is every road node within " +
          meta.village_radius_m + " m of its OpenStreetMap point.";
      }
    })
    .catch(function () {
      var msg = "The road analysis has not been published yet.";
      if (summaryEl) summaryEl.textContent = msg;
      if (tableEl) tableEl.textContent = msg;
    });
})();
