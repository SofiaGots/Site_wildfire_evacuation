// The fire game: page logic. The maths is in gamecore.js; this file only reads inputs, draws and writes text.
// All text is put into the page with textContent, never as HTML.
(function () {
  "use strict";
  var G = window.GameCore;
  var NEEDS_ENGINE = 6;
  if (!G || G.VERSION !== NEEDS_ENGINE) {
    // The browser has kept an old copy of one of the two script files.
    document.getElementById("result").textContent = "The page is using an old copy of its scripts. Reload it with Cmd+Shift+R (Ctrl+F5 on Windows).";
    return;
  }
  var HORIZON = 180; // minutes on the time slider

  function $(id) { return document.getElementById(id); }
  function fmt(x) { return String(Math.round(x * 10) / 10); }
  function whole(x) { return String(Math.round(x)); }

  var DEFAULTS = { village: null, fire: null, windFrom: 270, windKmh: 15, baseKmh: 0.5, delay: 15, spread: 10, cars: 150, capacity: 800, t: 0 };
  var state = JSON.parse(JSON.stringify(DEFAULTS));
  var graph = null, starts = {}, meta = null, map = null, sim = null;
  var fireMarker = null, markers = {};
  var playing = false, lastFrame = 0;
  var EMPTY = { type: "FeatureCollection", features: [] };

  // ---------------------------------------------------------------- controls
  var CONTROLS = [
    { id: "wind-from", key: "windFrom", out: null },
    { id: "wind-speed", key: "windKmh", out: function (v) { return v + " km/h"; } },
    { id: "fire-speed", key: "baseKmh", out: null },
    { id: "delay", key: "delay", out: function (v) { return v === 0 ? "at once" : "after " + v + " min"; } },
    { id: "spread", key: "spread", out: function (v) { return v === 0 ? "at once" : v + " min"; } },
    { id: "cars", key: "cars", out: function (v) { return String(v); } },
    { id: "capacity", key: "capacity", out: function (v) { return v + " per hour"; } }
  ];
  function showControls() {
    CONTROLS.forEach(function (c) {
      $(c.id).value = String(state[c.key]);
      if (c.out) $(c.id + "-out").textContent = c.out(state[c.key]);
    });
  }
  CONTROLS.forEach(function (c) {
    $(c.id).addEventListener("input", function () {
      state[c.key] = Number($(c.id).value);
      if (c.out) $(c.id + "-out").textContent = c.out(state[c.key]);
      schedule();
    });
  });
  // A recompute can take a second with many cars, so while a slider is moving only the label follows;
  // the result is recomputed 0.2 s after the last move (or as soon as the slider is released).
  var timer = null;
  function schedule() {
    $("result").classList.add("stale");
    clearTimeout(timer);
    timer = setTimeout(flush, 200);
  }
  function flush() {
    clearTimeout(timer);
    timer = null;
    changed();
  }
  CONTROLS.forEach(function (c) {
    $(c.id).addEventListener("change", function () { if (timer !== null) flush(); });
  });

  // ---------------------------------------------------------------- shareable link
  var HASH_KEYS = { v: "village", wf: "windFrom", ws: "windKmh", fs: "baseKmh", d: "delay", sp: "spread", c: "cars", cap: "capacity" };
  function readHash() {
    var h = location.hash.replace(/^#/, "");
    if (!h) return;
    var lat = null, lon = null;
    h.split("&").forEach(function (kv) {
      var i = kv.indexOf("=");
      if (i < 1) return;
      var k = kv.slice(0, i), v;
      try { v = decodeURIComponent(kv.slice(i + 1)); } catch (e) { return; }
      if (k === "lat") lat = Number(v);
      else if (k === "lon") lon = Number(v);
      else if (k === "v") { if (starts[v]) state.village = v; }
      else if (HASH_KEYS[k]) {
        var n = Number(v), input = $(CONTROLS.filter(function (c) { return c.key === HASH_KEYS[k]; })[0].id);
        if (!isFinite(n) || v === "") return;
        if (input.tagName === "SELECT") {
          if (Array.prototype.some.call(input.options, function (o) { return Number(o.value) === n; })) state[HASH_KEYS[k]] = n;
        } else if (n >= Number(input.min) && n <= Number(input.max)) state[HASH_KEYS[k]] = n;
      }
    });
    if (isFinite(lat) && isFinite(lon) && lat !== null && lon !== null && Math.abs(lat) <= 90 && Math.abs(lon) <= 180) state.fire = [lon, lat];
  }
  function writeHash() {
    var parts = ["v=" + encodeURIComponent(state.village)];
    if (state.fire) parts.push("lat=" + state.fire[1].toFixed(5), "lon=" + state.fire[0].toFixed(5));
    Object.keys(HASH_KEYS).forEach(function (k) { if (k !== "v") parts.push(k + "=" + state[HASH_KEYS[k]]); });
    try { history.replaceState(null, "", "#" + parts.join("&")); } catch (e) { /* not important */ }
  }

  // ---------------------------------------------------------------- computation
  function compute() {
    if (!state.fire || !graph) { sim = null; return; }
    var s = starts[state.village];
    var fire = G.makeFire(graph, { lon: state.fire[0], lat: state.fire[1], windFromDeg: state.windFrom, windKmh: state.windKmh, baseKmh: state.baseKmh });
    var closing = G.closingTimes(graph, fire);
    var comfort = G.closingTimes(graph, fire, undefined, G.ASSUMPTIONS.comfortBufferM);
    var convoy = G.simulateConvoy(graph, s.node, closing, { startMin: state.delay, cars: state.cars, spreadMin: state.spread, capacityPerHour: state.capacity, detail: true, comfort: comfort });
    var first = convoy.firstRoute || G.fastestEscape(graph, s.node, convoy.firstStartMin, closing);
    var order = G.closureOrder(graph, closing, HORIZON);
    var approach = Infinity;
    if (first.ok) {
      var ig = graph.proj.fwd(state.fire[0], state.fire[1]);
      first.path.forEach(function (q) { approach = Math.min(approach, Math.hypot(graph.x[q] - ig.x, graph.y[q] - ig.y)); });
    }
    var features = order.map(function (e) {
      var a = graph.eu[e], b = graph.ev[e];
      return { type: "Feature", properties: { t: closing.edge[e] }, geometry: { type: "LineString", coordinates: [[graph.lon[a], graph.lat[a]], [graph.lon[b], graph.lat[b]]] } };
    });
    sim = {
      fire: fire, closing: closing, convoy: convoy, first: first, order: order, features: features,
      latest: G.latestDeparture(graph, s.node, closing, HORIZON),
      approachM: approach,
      cars: convoy.list.map(function (c, i) {
        return { c: c, home: spot(i, s.node, 120), done: c.route ? spot(i, c.route.path[c.route.path.length - 1], 40) : null };
      }),
      villageFire: fire.arrival(graph.x[s.node], graph.y[s.node]),
      base: s.base
    };
  }

  // ---------------------------------------------------------------- text
  function el(tag, text, cls) {
    var e = document.createElement(tag);
    if (text !== undefined) e.textContent = text;
    if (cls) e.className = cls;
    return e;
  }
  function tile(label, value, cls) {
    var d = el("div", undefined, "tile" + (cls ? " " + cls : ""));
    d.appendChild(el("span", value, "tv"));
    d.appendChild(el("span", label, "tl"));
    return d;
  }
  function renderResult() {
    var box = $("result");
    box.textContent = "";
    var s = starts[state.village];
    if (!s) return;
    var base = s.base;
    if (!sim) {
      box.appendChild(el("p", "Click the map to start a fire.", "verdict"));
      if (base && base.ok) box.appendChild(el("p", "With no fire, the fastest way out of " + state.village + " is " + fmt(base.lengthM / 1000) + " km, about " + whole(base.minutes) + " minutes by car."));
      return;
    }
    var c = sim.convoy, v, cls;
    if (!sim.first.ok && sim.first.reason === "start-burning") {
      v = "The fire reaches " + state.village + " before anyone sets off."; cls = "bad";
    } else if (c.escaped === c.cars) {
      v = "In this model, all " + c.cars + " cars get out."; cls = "good";
    } else if (c.escaped > 0) {
      v = "In this model, " + c.escaped + " of " + c.cars + " cars get out and " + (c.cars - c.escaped) + " are cut off."; cls = "mid";
    } else {
      v = "In this model, nobody gets out: the fire cuts " + state.village + " off before the first car is through."; cls = "bad";
    }
    box.appendChild(el("p", v, "verdict " + cls));

    var tiles = el("div", undefined, "tiles");
    tiles.appendChild(tile("cars get out", c.escaped + " of " + c.cars, cls));
    tiles.appendChild(tile("latest start that works", sim.latest === null ? "none" : sim.latest === Infinity ? "any time" : "minute " + sim.latest));
    tiles.appendChild(tile("fire reaches the village", sim.villageFire <= HORIZON ? "minute " + whole(sim.villageFire) : "not within 3 h"));
    tiles.appendChild(tile("longest wait in a queue", c.escaped > 0 && c.longestWaitMin >= 1 ? whole(c.longestWaitMin) + " min" : "none"));
    box.appendChild(tiles);

    var ul = el("ul");
    function line(t) { ul.appendChild(el("li", t)); }
    if (base && base.ok) line("With no fire, the way out is " + fmt(base.lengthM / 1000) + " km, about " + whole(base.minutes) + " minutes.");
    if (sim.first.ok) {
      var extra = base && base.ok ? sim.first.minutes - base.minutes : 0;
      var same = base && base.ok && Math.abs(sim.first.lengthM - base.lengthM) < 1;
      line("The first car sets off at minute " + whole(c.firstStartMin) + " and drives " + fmt(sim.first.lengthM / 1000) + " km in " + whole(sim.first.minutes) + " minutes (" + whole(sim.first.lengthM / 1000 / (sim.first.minutes / 60)) + " km/h on average)" +
        (same ? ", the same road as with no fire." : extra > 0.5 ? ", a detour that costs " + whole(extra) + " extra minutes." : "."));
    } else if (sim.first.reason === "blocked") {
      line("At minute " + whole(c.firstStartMin) + " every road out is already closed.");
    }
    if (c.escaped > 0) {
      line(c.byExit.length > 1
        ? "The cars split over " + c.byExit.length + " roads out (" + c.byExit.map(function (x) { return x.cars; }).join(" and ") + " cars), because each road lets only " + state.capacity + " cars an hour in."
        : "All cars use the same road out, so a queue builds when more than " + state.capacity + " cars an hour want it.");
      line("The last car is out at minute " + whole(c.lastOut) + ".");
    }
    if (c.risky > 0) {
      line(c.risky + (c.risky === 1 ? " car" : " cars") + " had to drive within " + (G.ASSUMPTIONS.comfortBufferM / 1000) + " km of the fire because no other road was open. The game lets them through if they get past in time; in a real fire many people would not dare.");
    } else if (c.escaped > 0) {
      line("Every car stayed at least " + (G.ASSUMPTIONS.comfortBufferM / 1000) + " km from the fire.");
    }
    box.appendChild(ul);
  }

  // ---------------------------------------------------------------- map drawing
  function setSource(id, data) {
    var src = map.getSource(id);
    if (src) src.setData(data);
  }
  function lineFeature(res) {
    if (!res || !res.ok) return EMPTY;
    return { type: "Feature", properties: {}, geometry: { type: "LineString", coordinates: res.path.map(function (n) { return [graph.lon[n], graph.lat[n]]; }) } };
  }
  function drawRoutes() {
    if (!map || !map.getSource("route-base")) return;
    var s = starts[state.village];
    setSource("route-base", sim ? lineFeature(s.base) : EMPTY);
    setSource("route-first", sim ? lineFeature(sim.first) : EMPTY);
    var others = [];
    if (sim) sim.convoy.byExit.forEach(function (x) { if (x.route !== sim.first && x.node !== sim.first.path[sim.first.path.length - 1]) others.push(lineFeature(x.route)); });
    setSource("route-others", { type: "FeatureCollection", features: others });
    setSource("closed", sim ? { type: "FeatureCollection", features: sim.features } : EMPTY);
  }
  function drawTime() {
    $("time-label").textContent = "Minute " + whole(state.t);
    if (!map || !map.getSource("fire")) return;
    if (!sim) {
      setSource("fire", EMPTY);
      setSource("danger", EMPTY);
      setSource("closed", EMPTY);
      setSource("cars", EMPTY);
      updateHint();
      return;
    }
    if (state.t > 0) {
      setSource("fire", { type: "Feature", properties: {}, geometry: { type: "Polygon", coordinates: [sim.fire.outline(state.t)] } });
    } else setSource("fire", EMPTY);
    // The danger zone is where roads are closed: the burning area grown by the keep-away distance and the warning time.
    setSource("danger", { type: "Feature", properties: {}, geometry: { type: "Polygon", coordinates: [sim.fire.outline(state.t + sim.closing.margin, 72, sim.closing.buffer)] } });
    updateHint();
    map.setFilter("closed", ["<=", ["get", "t"], state.t]); // a stretch shows from the minute it closes
    drawCars();
  }
  function updateHint() {
    var h = $("map-hint");
    if (!h) return;
    if (!state.fire) { h.textContent = "Click anywhere on the map to start a fire"; h.style.display = "block"; }
    else if (state.t === 0 && !playing) { h.textContent = "Press Play to watch the fire spread and the cars leave"; h.style.display = "block"; }
    else h.style.display = "none";
  }
  // Every car is one dot: grey = waiting in the village, blue = driving, green = out, red = cut off.
  function spot(i, node, maxM) {
    var ang = i * 2.399963, r = Math.min(maxM, 12 + 7 * Math.sqrt(i));
    return graph.proj.inv(graph.x[node] + r * Math.cos(ang), graph.y[node] + r * Math.sin(ang));
  }
  function drawCars() {
    if (!sim || !sim.cars) { setSource("cars", EMPTY); return; }
    var t = state.t, feats = [];
    sim.cars.forEach(function (car) {
      var c = car.c, r = c.route, status, pos;
      if (!r) { status = t >= c.depart ? "stuck" : "wait"; pos = car.home; }
      else if (t < c.depart) { status = "wait"; pos = car.home; }
      else {
        var times = r.times, entries = r.entries, last = times.length - 1;
        if (t >= times[last]) { status = "out"; pos = car.done; }
        else {
          status = c.risky ? "near" : "drive";
          var lo = 0, hi = last - 1; // the stretch whose entry time is the latest one not after t
          while (hi > lo) {
            var mid = (lo + hi + 1) >> 1;
            if (entries[mid] <= t) lo = mid;
            else hi = mid - 1;
          }
          var a = r.path[lo], b = r.path[lo + 1], f = Math.max(0, Math.min(1, (t - entries[lo]) / (times[lo + 1] - entries[lo])));
          pos = [graph.lon[a] + (graph.lon[b] - graph.lon[a]) * f, graph.lat[a] + (graph.lat[b] - graph.lat[a]) * f];
        }
      }
      feats.push({ type: "Feature", properties: { status: status }, geometry: { type: "Point", coordinates: pos } });
    });
    setSource("cars", { type: "FeatureCollection", features: feats });
  }
  function drawFireMarker() {
    if (!map) return;
    if (!state.fire) { if (fireMarker) { fireMarker.remove(); fireMarker = null; } return; }
    if (!fireMarker) {
      var d = document.createElement("div");
      d.className = "fire-marker";
      fireMarker = new maplibregl.Marker({ element: d });
    }
    fireMarker.setLngLat(state.fire).addTo(map);
  }
  function drawVillageButtons() {
    Array.prototype.forEach.call($("village-buttons").querySelectorAll("button"), function (b) {
      b.setAttribute("aria-pressed", b.getAttribute("data-village") === state.village ? "true" : "false");
    });
    var sel = $("village-select");
    if (sel) sel.value = state.village;
    Object.keys(markers).forEach(function (n) {
      var el = markers[n].getElement();
      el.style.opacity = n === state.village ? "1" : "0.7";
      el.classList.toggle("selected", n === state.village);
    });
  }

  function showFireNote() {
    if (!graph) return;
    var f = G.makeFire(graph, { lon: meta.box.west, lat: meta.box.south, windFromDeg: state.windFrom, windKmh: state.windKmh, baseKmh: state.baseKmh });
    $("fire-speed-note").textContent = "The fire front moves about " + fmt(f.headKmh) + " km/h downwind, and the burning area is about " + fmt(f.lengthToBreadth) + " times longer than wide.";
  }

  function changed() {
    $("result").classList.remove("stale");
    showFireNote();
    compute();
    renderResult();
    drawFireMarker();
    drawRoutes();
    drawTime();
    drawVillageButtons();
    $("time").disabled = !sim;
    $("play").disabled = !sim;
    writeHash();
  }

  // ---------------------------------------------------------------- time slider and play
  $("time").addEventListener("input", function () {
    state.t = Number($("time").value);
    drawTime();
  });
  function frame(now) {
    if (!playing) return;
    var dt = Math.min(0.1, (now - lastFrame) / 1000);
    lastFrame = now;
    state.t = Math.min(HORIZON, state.t + dt * Number($("play-speed").value));
    $("time").value = String(state.t);
    drawTime();
    if (state.t >= HORIZON) stop();
    else requestAnimationFrame(frame);
  }
  function stop() { playing = false; $("play").textContent = "Play"; updateHint(); }
  function startPlay() {
    if (!sim) return;
    if (state.t >= HORIZON) state.t = 0;
    playing = true;
    $("play").textContent = "Pause";
    lastFrame = performance.now();
    updateHint();
    requestAnimationFrame(frame);
  }
  $("play").addEventListener("click", function () {
    if (playing) { stop(); return; }
    startPlay();
  });

  // ---------------------------------------------------------------- examples, reset, share
  // A fire on the village's usual way out, about 3 km from the village, with the wind pushing it toward the village.
  function fireOnMainRoad() {
    var s = starts[state.village], route = s.base && s.base.ok ? s.base.path : [], pick = null;
    for (var i = 0; i < route.length && !pick; i++) {
      var n0 = route[i];
      if (!graph.outside[n0] && Math.hypot(graph.x[n0] - graph.x[s.node], graph.y[n0] - graph.y[s.node]) >= 3000) pick = n0;
    }
    if (pick === null) pick = route[Math.floor(route.length / 2)];
    if (pick === undefined) return false;
    state.fire = [graph.lon[pick], graph.lat[pick]];
    var bearing = (Math.atan2(graph.x[s.node] - graph.x[pick], graph.y[s.node] - graph.y[pick]) * 180) / Math.PI; // fire -> village
    state.windFrom = Math.round((((bearing + 180) % 360) + 360) % 360 / 45) * 45 % 360;
    return true;
  }
  // `search`: look for the first start time at which fewer than 80 % of the cars get out, so the example is a close call in every village.
  var EXAMPLES = {
    early: { delay: 5, spread: 10, cars: 150, windKmh: 15, baseKmh: 0.5, capacity: 800 },
    late: { search: true, spread: 10, cars: 150, windKmh: 20, baseKmh: 0.5, capacity: 800 },
    crowded: { search: true, spread: 10, cars: 500, windKmh: 15, baseKmh: 0.5, capacity: 800 }
  };
  // Starting later never helps, so a bisection over the start times (5 to 90 min, steps of 5) finds the first one that fails.
  // The test uses a smaller group with the same cars-per-hour ratio, to stay quick. If the fire never cuts people off, a stronger fire is tried.
  function searchStart(ex) {
    var s = starts[state.village], k = Math.max(1, Math.round(ex.cars / 100));
    var tries = [{ w: ex.windKmh, b: ex.baseKmh }, { w: 40, b: 0.8 }], last = null;
    for (var t = 0; t < tries.length; t++) {
      var fire = G.makeFire(graph, { lon: state.fire[0], lat: state.fire[1], windFromDeg: state.windFrom, windKmh: tries[t].w, baseKmh: tries[t].b });
      var closing = G.closingTimes(graph, fire), comfort = G.closingTimes(graph, fire, undefined, G.ASSUMPTIONS.comfortBufferM);
      var good = function (d) {
        var r = G.simulateConvoy(graph, s.node, closing, { startMin: d, cars: Math.round(ex.cars / k), spreadMin: ex.spread, capacityPerHour: ex.capacity / k, comfort: comfort });
        return r.escaped > 0.8 * r.cars;
      };
      last = { w: tries[t].w, b: tries[t].b, delay: 90 };
      if (good(90)) continue; // the fire does not cut anyone off, even with a late start
      var lo = 0, hi = 18; // start = 5 x index; index 0 counts as good, 18 (90 min) is known to be bad
      while (hi - lo > 1) {
        var mid = (lo + hi) >> 1;
        if (good(5 * mid)) lo = mid; else hi = mid;
      }
      last.delay = 5 * hi;
      return last;
    }
    return last;
  }
  var reducedMotion = window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  // On a phone the controls are far below the map: bring the map back into view.
  function showMap() {
    if (!window.matchMedia || !window.matchMedia("(max-width: 900px)").matches) return;
    var top = document.querySelector(".game-map").getBoundingClientRect().top;
    if (top < 0 || top > window.innerHeight * 0.4) document.querySelector(".game-map").scrollIntoView({ behavior: reducedMotion ? "auto" : "smooth", block: "start" });
  }
  Array.prototype.forEach.call(document.querySelectorAll("[data-example]"), function (b) {
    b.addEventListener("click", function () {
      if (!graph || !fireOnMainRoad()) return;
      var ex = EXAMPLES[b.getAttribute("data-example")];
      Object.keys(ex).forEach(function (k) { if (k !== "search") state[k] = ex[k]; });
      if (ex.search) {
        var found = searchStart(ex);
        state.windKmh = found.w;
        state.baseKmh = found.b;
        state.delay = found.delay;
      }
      stop();
      state.t = 0;
      $("time").value = "0";
      showControls();
      changed();
      showMap();
      if (!reducedMotion) startPlay(); // with reduced motion the player presses Play
    });
  });
  $("reset").addEventListener("click", function () {
    var v = state.village;
    state = JSON.parse(JSON.stringify(DEFAULTS));
    state.village = v;
    stop();
    $("time").value = "0";
    showControls();
    changed();
  });
  $("copy-link").addEventListener("click", function () {
    var note = $("copy-note");
    function done(ok) {
      note.textContent = ok ? "Link copied." : "Copy the address from the browser's address bar.";
      setTimeout(function () { note.textContent = ""; }, 3000);
    }
    if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(location.href).then(function () { done(true); }, function () { done(false); });
    else done(false);
  });

  // ---------------------------------------------------------------- random fire
  $("random-fire").addEventListener("click", function () {
    // A fire somewhere along the village's usual way out, pushed by a wind that blows roughly toward the village.
    var s = starts[state.village], route = s.base && s.base.ok ? s.base.path : [], cands = [];
    for (var i = 0; i < route.length; i++) {
      var n0 = route[i], d = Math.hypot(graph.x[n0] - graph.x[s.node], graph.y[n0] - graph.y[s.node]);
      if (d > 600 && !graph.outside[n0]) cands.push(n0);
    }
    if (!cands.length) return;
    var n = cands[Math.floor(Math.random() * cands.length)];
    state.fire = [graph.lon[n], graph.lat[n]];
    var bearing = (Math.atan2(graph.x[s.node] - graph.x[n], graph.y[s.node] - graph.y[n]) * 180) / Math.PI; // fire -> village
    var wind = bearing + 180 + (Math.random() - 0.5) * 90; // wind blows FROM the opposite side
    state.windFrom = Math.round((((wind % 360) + 360) % 360) / 45) * 45 % 360;
    state.windKmh = 10 + 5 * Math.floor(Math.random() * 6);
    state.baseKmh = [0.25, 0.5, 0.5, 0.8][Math.floor(Math.random() * 4)];
    state.delay = [10, 20, 30, 45][Math.floor(Math.random() * 4)];
    showControls();
    changed();
    showMap();
  });

  // ---------------------------------------------------------------- start up
  function fail(msg) {
    var box = $("result");
    box.textContent = msg;
  }
  function getJSON(url) {
    return fetch(url).then(function (r) {
      if (!r.ok) throw new Error(url + " (HTTP " + r.status + ")");
      return r.json();
    });
  }

  function listAssumptions() {
    var A = G.ASSUMPTIONS, ul = $("game-assumptions");
    var sp = A.speedKmh;
    [
      "Driving speed by road class, in km/h: residential " + sp.residential + ", unclassified " + sp.unclassified + ", tertiary " + sp.tertiary + ", secondary " + sp.secondary + ", primary " + sp.primary + ". Everyone drives at these speeds; smoke and bends do not slow anyone.",
      "Drivers prefer roads that stay at least " + A.comfortBufferM / 1000 + " km from the burning area. They take a road closer than that, but never closer than " + A.safetyBufferM + " m, only if no other way out is open.",
      "A road counts as closed from " + A.safetyMarginMin + " minutes before the fire front reaches it, and cars keep at least " + A.safetyBufferM + " m away from the burning area.",
      "The fire starts where you click, at minute 0, and spreads as an ellipse stretched downwind. Wind and fire speed are your choices, not forecasts.",
      "The head of the fire moves at the vegetation's calm-wind speed (0.25, 0.5 or 0.8 km/h) times (1 + wind speed / " + A.windSpeedScaleKmh + " km/h). This is a rule of thumb, not a measured law.",
      "Every road lets cars in one by one at the capacity above, in each direction. Each car takes the way out that gets it out soonest, given the queues of the cars before it, so when one road fills up, later cars use another road.",
      "Everyone starts from the road point nearest the village centre. “Out” means reaching the edge of the map area."
    ].forEach(function (t) { ul.appendChild(el("li", t)); });
  }

  var BASEMAPS = [
    {
      tiles: [
        "https://a.basemaps.cartocdn.com/rastertiles/voyager/{z}/{x}/{y}.png",
        "https://b.basemaps.cartocdn.com/rastertiles/voyager/{z}/{x}/{y}.png",
        "https://c.basemaps.cartocdn.com/rastertiles/voyager/{z}/{x}/{y}.png",
        "https://d.basemaps.cartocdn.com/rastertiles/voyager/{z}/{x}/{y}.png"
      ],
      tileSize: 256,
      maxzoom: 19,
      attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors &copy; <a href="https://carto.com/attributions">CARTO</a>'
    },
    {
      tiles: ["https://tile.openstreetmap.org/{z}/{x}/{y}.png"],
      tileSize: 256,
      maxzoom: 19,
      attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors'
    },
    {
      tiles: [
        "https://a.tile.opentopomap.org/{z}/{x}/{y}.png",
        "https://b.tile.opentopomap.org/{z}/{x}/{y}.png",
        "https://c.tile.opentopomap.org/{z}/{x}/{y}.png"
      ],
      tileSize: 256,
      maxzoom: 17,
      attribution: 'Map data: &copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors, SRTM | Map style: &copy; <a href="https://opentopomap.org">OpenTopoMap</a>'
    }
  ];

  function basemapSourceSpec(idx) {
    var b = BASEMAPS[idx];
    return { type: "raster", tiles: b.tiles, tileSize: b.tileSize, maxzoom: b.maxzoom, attribution: b.attribution };
  }

  function setupMap() {
    var b = meta.box;
    var basemapIndex = 0;
    var basemapLoaded = false;
    var basemapErrors = 0;
    var fallbackTimer = null;

    map = new maplibregl.Map({
      container: "map",
      bounds: [[b.west, b.south], [b.east, b.north]],
      fitBoundsOptions: { padding: 20 },
      preserveDrawingBuffer: true,
      fadeDuration: 0,
      style: {
        version: 8,
        sources: { basemap: basemapSourceSpec(0) },
        layers: [
          { id: "bg", type: "background", paint: { "background-color": "#e8ece6" } },
          { id: "basemap", type: "raster", source: "basemap" }
        ]
      }
    });

    function switchBasemap() {
      clearTimeout(fallbackTimer);
      fallbackTimer = null;
      if (basemapLoaded || basemapIndex + 1 >= BASEMAPS.length) return;
      basemapIndex += 1;
      basemapErrors = 0;
      var style = map.getStyle && map.getStyle();
      var layers = (style && style.layers) || [];
      var beforeId;
      for (var i = 0; i < layers.length; i++) {
        if (layers[i].id === "basemap" && i + 1 < layers.length) {
          beforeId = layers[i + 1].id;
          break;
        }
      }
      if (map.getLayer("basemap")) map.removeLayer("basemap");
      if (map.getSource("basemap")) map.removeSource("basemap");
      map.addSource("basemap", basemapSourceSpec(basemapIndex));
      map.addLayer({ id: "basemap", type: "raster", source: "basemap" }, beforeId);
      if (basemapIndex + 1 < BASEMAPS.length) {
        fallbackTimer = setTimeout(switchBasemap, 4000);
      }
    }

    map.on("sourcedata", function (e) {
      if (e && e.sourceId === "basemap" && e.tile && e.tile.state === "loaded") {
        basemapLoaded = true;
        clearTimeout(fallbackTimer);
        fallbackTimer = null;
      }
    });

    map.on("error", function (e) {
      if (!basemapLoaded && e && e.sourceId === "basemap") {
        basemapErrors += 1;
        var st = e.error && e.error.status;
        if (basemapErrors >= 2 || st === 403 || st === 404 || st === 429) {
          switchBasemap();
        }
      }
    });

    fallbackTimer = setTimeout(switchBasemap, 4000);

    map.addControl(new maplibregl.NavigationControl({ showCompass: false }), "top-right");
    map.addControl(new maplibregl.ScaleControl({ unit: "metric" }), "bottom-left");
    function labels() {
      var z = typeof map.getZoom === "function" ? map.getZoom() : 12;
      $("map").classList.toggle("zoomed", z >= 11);
    }
    map.on("zoom", labels);
    map.on("load", labels);
    return new Promise(function (resolve) { map.on("load", resolve); });
  }

  function addLayers(roads) {
    function addLine(id, paint, data) {
      map.addSource(id, { type: "geojson", data: data || EMPTY });
      map.addLayer({ id: id, type: "line", source: id, layout: { "line-join": "round", "line-cap": "round" }, paint: paint });
    }
    map.addSource("fire", { type: "geojson", data: EMPTY });
    map.addLayer({ id: "fire-fill", type: "fill", source: "fire", paint: { "fill-color": "#ff5a1f", "fill-opacity": 0.35 } });
    map.addLayer({ id: "fire-line", type: "line", source: "fire", paint: { "line-color": "#c2410c", "line-width": 2 } });
    addLine("frame", { "line-color": "#57606a", "line-width": 1.5, "line-dasharray": [1, 2] }, {
      type: "Feature", properties: {}, geometry: { type: "LineString", coordinates: [[meta.box.west, meta.box.south], [meta.box.east, meta.box.south], [meta.box.east, meta.box.north], [meta.box.west, meta.box.north], [meta.box.west, meta.box.south]] }
    });
    addLine("roads", { "line-color": "#2da44e", "line-width": ["match", ["get", "highway"], ["primary", "secondary", "tertiary"], 2.2, 1], "line-opacity": 0.8 }, roads);
    map.addSource("danger", { type: "geojson", data: EMPTY });
    map.addLayer({ id: "danger-fill", type: "fill", source: "danger", paint: { "fill-color": "#d1242f", "fill-opacity": 0.07 } });
    map.addLayer({ id: "danger-line", type: "line", source: "danger", paint: { "line-color": "#d1242f", "line-width": 1.5, "line-dasharray": [3, 2] } });
    addLine("closed", { "line-color": "#d1242f", "line-width": 4 });
    addLine("route-base", { "line-color": "#57606a", "line-width": 3, "line-dasharray": [1, 2] });
    addLine("route-others", { "line-color": "#bf8700", "line-width": 4, "line-dasharray": [2, 1.5] });
    addLine("route-first", { "line-color": "#0969da", "line-width": 5 });

    map.addSource("cars", { type: "geojson", data: EMPTY });
    map.addLayer({
      id: "cars", type: "circle", source: "cars",
      paint: {
        "circle-radius": 4.5, "circle-stroke-width": 1, "circle-stroke-color": "#ffffff",
        "circle-color": ["match", ["get", "status"], "wait", "#8b949e", "drive", "#0969da", "near", "#fb8500", "out", "#2da44e", "stuck", "#d1242f", "#8b949e"]
      }
    });
  }

  function addVillages(list) {
    list.forEach(function (name) {
      var s = starts[name];
      var wrap = document.createElement("div");
      wrap.className = "village-marker";
      wrap.title = name + ": click to choose this village";
      var dot = el("span", undefined, "dot"), label = el("span", name, "label");
      wrap.appendChild(dot);
      wrap.appendChild(label);
      wrap.setAttribute("role", "button");
      wrap.setAttribute("tabindex", "0");
      wrap.setAttribute("aria-label", "Choose village " + name);
      wrap.addEventListener("click", function (ev) { ev.stopPropagation(); selectVillage(name); });
      wrap.addEventListener("keydown", function (ev) {
        if (ev.key === "Enter" || ev.key === " ") { ev.preventDefault(); selectVillage(name); }
      });
      markers[name] = new maplibregl.Marker({ element: wrap }).setLngLat([s.lon, s.lat]).addTo(map);
      if (list.length <= 8) {
        var b = el("button", name);
        b.type = "button";
        b.setAttribute("data-village", name);
        b.addEventListener("click", function () { selectVillage(name); });
        $("village-buttons").appendChild(b);
      }
    });
    if (list.length > 8) {
      // Many villages: a drop-down list is easier to use than a wall of buttons.
      var sel = document.createElement("select");
      sel.id = "village-select";
      sel.setAttribute("aria-label", "Village");
      list.slice().sort().forEach(function (name) {
        var o = document.createElement("option");
        o.value = name;
        o.textContent = name;
        sel.appendChild(o);
      });
      sel.addEventListener("change", function () { selectVillage(sel.value); });
      $("village-buttons").appendChild(sel);
      $("village-buttons").insertAdjacentHTML("afterend", '<p class="muted small">Or click a yellow dot on the map. ' + list.length + ' villages.</p>');
    }
  }

  function selectVillage(name) {
    state.village = name;
    var s = starts[name];
    map.easeTo({ center: [s.lon, s.lat], zoom: 12.2 });
    changed();
  }

  Promise.all([getJSON("data/roads.geojson"), getJSON("data/villages.geojson"), getJSON("data/meta.json")])
    .then(function (res) {
      var roads = res[0], villages = res[1];
      meta = res[2];
      if (typeof maplibregl === "undefined") throw new Error("The map library did not load (is the internet connection blocked?)");
      graph = G.buildGraph(roads, meta.box);
      var mask = G.largestComponent(graph), names = [];
      villages.features.forEach(function (f) {
        var p = f.geometry.coordinates, snap = G.nearestNode(graph, p[0], p[1], mask);
        var name = f.properties.name;
        starts[name] = { node: snap.node, lon: p[0], lat: p[1], extra: !!f.properties.extra, base: G.fastestEscape(graph, snap.node, 0, null) };
        names.push(name);
      });
      state.village = names[0];
      listAssumptions();
      return setupMap().then(function () {
        addLayers(roads);
        addVillages(names);
        readHash();
        showControls();
        map.on("click", function (e) {
          var t = e.originalEvent && e.originalEvent.target;
          if (t && t.closest && t.closest(".village-marker")) return; // a click on a village selects it
          state.fire = [e.lngLat.lng, e.lngLat.lat];
          changed();
        });
        $("random-fire").disabled = false;
        changed();
        if (state.fire || location.hash.indexOf("v=") !== -1) {
          var s = starts[state.village];
          map.jumpTo({ center: [s.lon, s.lat], zoom: 12.2 });
        }
        map.once("idle", function () {
          map.triggerRepaint();
          $("map").setAttribute("data-map-ready", "true");
        });
      });
    })
    .catch(function (err) {
      if (/map library/.test(err.message)) fail("The map could not load. It needs a connection to unpkg.com (the map code) and the map tile servers (the map background). Check your connection or any ad blocker, then reload the page.");
      else fail("The game could not start: " + err.message + ". Open the site through a web server and check that the files in data/ exist.");
    });
})();
