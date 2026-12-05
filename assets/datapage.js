// Data page: fills the OpenStreetMap facts and the assumptions list from data/meta.json.
// All text is set with textContent.
(function () {
  if (typeof document === "undefined") return;
  var factsEl = document.getElementById("osm-facts");
  var listEl = document.getElementById("assumptions-list");
  if (!factsEl && !listEl) return;

  function cell(tag, text) {
    var el = document.createElement(tag);
    el.textContent = text;
    return el;
  }

  function factsTable(meta) {
    var b = meta.box || {};
    var sets = meta.road_sets || {};
    var rows = [
      ["OpenStreetMap data as of", meta.osm_data_timestamp || "unknown"],
      ["Analysis run (UTC)", meta.generated_utc || "unknown"],
      ["Source", meta.source || "OpenStreetMap contributors"],
      [
        "Study box",
        "south " + Number(b.south).toFixed(3) + ", west " + Number(b.west).toFixed(3) +
          ", north " + Number(b.north).toFixed(3) + ", east " + Number(b.east).toFixed(3) +
          " (" + meta.buffer_km + " km around the villages)"
      ],
      ["A village is", "every road node within " + meta.village_radius_m + " m of its OpenStreetMap point"],
      ["Road classes downloaded", (meta.road_classes_downloaded || []).join(", ")]
    ];
    Object.keys(sets).forEach(function (k) {
      rows.push(["Road set: " + k, sets[k]]);
    });
    var table = document.createElement("table");
    rows.forEach(function (r) {
      var tr = document.createElement("tr");
      tr.appendChild(cell("th", r[0]));
      tr.appendChild(cell("td", r[1]));
      table.appendChild(tr);
    });
    return table;
  }

  fetch("data/meta.json")
    .then(function (r) {
      if (!r.ok) throw new Error(r.status);
      return r.json();
    })
    .then(function (meta) {
      if (factsEl) {
        factsEl.textContent = "";
        factsEl.appendChild(factsTable(meta));
      }
      if (listEl) {
        listEl.textContent = "";
        (meta.assumptions || []).forEach(function (a) {
          var li = document.createElement("li");
          li.textContent = a;
          listEl.appendChild(li);
        });
      }
    })
    .catch(function () {
      var msg = "The road analysis has not been published yet, so there is nothing to describe.";
      if (factsEl) factsEl.textContent = msg;
      if (listEl) {
        listEl.textContent = "";
        var li = document.createElement("li");
        li.textContent = msg;
        listEl.appendChild(li);
      }
    });
})();
