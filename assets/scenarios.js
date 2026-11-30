// Scenario viewer. Reads precomputed results from data/scenarios/index.json.
// Expected shape is documented in data/README.md.
(function () {
  var out = document.getElementById("scenario-out");

  function cell(tag, text) {
    var el = document.createElement(tag);
    el.textContent = text === undefined || text === null ? "n/a" : String(text);
    return el;
  }

  fetch("data/scenarios/index.json")
    .then(function (r) {
      if (!r.ok) throw new Error(r.status);
      return r.json();
    })
    .then(function (data) {
      var list = data.scenarios || [];
      out.textContent = "";
      if (!list.length) {
        out.textContent = "The file exists but contains no scenarios.";
        return;
      }
      var cols = [
        ["title", "Scenario"],
        ["village", "Village"],
        ["alert_min", "Alert at (min)"],
        ["rset_p50_min", "RSET median (min)"],
        ["rset_p90_min", "RSET P90 (min)"],
        ["aset_min", "ASET (min)"],
        ["p_safe", "P(everyone out)"],
        ["latest_alert_min", "Latest alert (min)"]
      ];
      var table = document.createElement("table");
      var head = document.createElement("tr");
      cols.forEach(function (c) { head.appendChild(cell("th", c[1])); });
      table.appendChild(head);
      list.forEach(function (s) {
        var row = document.createElement("tr");
        cols.forEach(function (c) { row.appendChild(cell("td", s[c[0]])); });
        table.appendChild(row);
      });
      out.appendChild(table);
    })
    .catch(function () {
      out.textContent = "No scenarios published yet. The model has not produced exportable results.";
    });
})();
