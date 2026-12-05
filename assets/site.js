// Shared header and footer. All strings here are static, so innerHTML is safe.
(function () {
  var pages = [
    ["index.html", "home", "Home"],
    ["game.html", "game", "Fire game"],
    ["study-area.html", "study-area", "Study area"],
    ["map.html", "map", "Map"],
    ["scenarios.html", "scenarios", "Scenarios"],
    ["method.html", "method", "Method"],
    ["data.html", "data", "Data"],
    ["residents.html", "residents", "Residents"],
    ["log.html", "log", "Log"]
  ];
  var current = document.body.getAttribute("data-page");

  var header = document.getElementById("site-header");
  if (header) {
    var links = pages
      .map(function (p) {
        var cur = p[1] === current ? ' aria-current="page"' : "";
        return '<a href="' + p[0] + '"' + cur + ">" + p[2] + "</a>";
      })
      .join("");
    header.innerHTML =
      '<a class="brand" href="index.html">egress-cy</a><nav aria-label="Main">' + links + "</nav>";
  }

  var footer = document.getElementById("site-footer");
  if (footer) {
    footer.innerHTML =
      "<p><strong>Research project, not an official tool.</strong> Nothing on this site is an evacuation " +
      "instruction or a live warning. In an emergency call 112 and follow the instructions of the " +
      "authorities.</p>" +
      '<p>EGRESS-CY &middot; code MIT, content CC BY 4.0 &middot; map data &copy; ' +
      '<a href="https://www.openstreetmap.org/copyright">OpenStreetMap contributors</a></p>';
  }
})();
