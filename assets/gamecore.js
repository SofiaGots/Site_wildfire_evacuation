// Engine of the evacuation game: road graph, time-dependent fastest route, simple fire spread.
// Pure functions, no DOM, so it can be tested in node (tools/test_gamecore.js).
//
// This is a teaching toy, not a prediction. Every number it uses is listed in ASSUMPTIONS below
// and shown to the player on the game page.
(function (root) {
  "use strict";

  var VERSION = 6; // bump when the engine's interface changes; game.js checks it

  var ASSUMPTIONS = {
    // Free-flow driving speed in km/h by OpenStreetMap road class. Rough values for narrow mountain roads.
    speedKmh: {
      motorway: 80, motorway_link: 50, trunk: 60, trunk_link: 45,
      primary: 50, primary_link: 40, secondary: 45, secondary_link: 35,
      tertiary: 40, tertiary_link: 30, unclassified: 30, residential: 20
    },
    defaultSpeedKmh: 25,
    // A road becomes unusable this many minutes before the fire front reaches it (smoke, heat, embers).
    safetyMarginMin: 3,
    // Cars also keep at least this far from the burning area (smoke, radiant heat, embers, a wind shift).
    safetyBufferM: 400,
    // Drivers prefer roads that stay at least this far from the burning area. They take a road closer than this
    // (but not closer than safetyBufferM) only if no other way out is open.
    comfortBufferM: 1500,
    // Fire shape: the standard wind-driven ellipse (Anderson 1983). Wind near the flames is taken as 40 % of the wind speed.
    midflameFactor: 0.4,
    maxLengthToBreadth: 8,
    // Speed of the head of the fire = base speed of the vegetation x (1 + wind speed / this many km/h).
    // A rule of thumb chosen so that stronger wind means a faster and bigger fire; real fire behaviour also depends on fuel and slope.
    windSpeedScaleKmh: 4,
    // Every road stretch lets cars enter one by one at this rate, in each direction. When a road fills up, later cars take another road if that gets them out sooner.
    defaultCapacityPerHour: 800
  };

  // ---------------------------------------------------------------------- projection
  var EARTH = 6371000;
  function makeProjection(lon0, lat0) {
    var kx = (Math.PI / 180) * EARTH * Math.cos((lat0 * Math.PI) / 180);
    var ky = (Math.PI / 180) * EARTH;
    return {
      fwd: function (lon, lat) { return { x: (lon - lon0) * kx, y: (lat - lat0) * ky }; },
      inv: function (x, y) { return [lon0 + x / kx, lat0 + y / ky]; }
    };
  }

  // ---------------------------------------------------------------------- graph
  // roads: GeoJSON FeatureCollection of LineStrings (data/roads.geojson); box: meta.box.
  // Nodes outside the study box are exits: reaching one means "out".
  function buildGraph(roads, box) {
    var proj = makeProjection((box.west + box.east) / 2, (box.south + box.north) / 2);
    var index = new Map();
    var lon = [], lat = [], x = [], y = [], outside = [];
    function node(c) {
      var key = c[0] + "," + c[1];
      var i = index.get(key);
      if (i === undefined) {
        i = lon.length;
        index.set(key, i);
        lon.push(c[0]);
        lat.push(c[1]);
        var p = proj.fwd(c[0], c[1]);
        x.push(p.x);
        y.push(p.y);
        outside.push(!(c[1] >= box.south && c[1] <= box.north && c[0] >= box.west && c[0] <= box.east));
      }
      return i;
    }
    var eu = [], ev = [], elen = [], espeed = [];
    roads.features.forEach(function (f) {
      if (!f.geometry || f.geometry.type !== "LineString") return;
      var hw = f.properties && f.properties.highway;
      var speed = ASSUMPTIONS.speedKmh[hw] || ASSUMPTIONS.defaultSpeedKmh;
      var c = f.geometry.coordinates;
      for (var i = 1; i < c.length; i++) {
        var a = node(c[i - 1]), b = node(c[i]);
        if (a === b) continue;
        eu.push(a);
        ev.push(b);
        elen.push(Math.hypot(x[a] - x[b], y[a] - y[b]));
        espeed.push(speed);
      }
    });
    var n = lon.length;
    var adj = new Array(n);
    for (var k = 0; k < n; k++) adj[k] = [];
    for (var e = 0; e < eu.length; e++) {
      adj[eu[e]].push(e);
      adj[ev[e]].push(e);
    }
    return {
      n: n, lon: lon, lat: lat, x: x, y: y, outside: outside,
      eu: eu, ev: ev, elen: elen, espeed: espeed, adj: adj, proj: proj, box: box
    };
  }

  // Mask of nodes in the largest connected piece of the road network.
  function largestComponent(g) {
    var comp = new Int32Array(g.n).fill(-1);
    var sizes = [];
    for (var s = 0; s < g.n; s++) {
      if (comp[s] !== -1) continue;
      var id = sizes.length, size = 0, stack = [s];
      comp[s] = id;
      while (stack.length) {
        var u = stack.pop();
        size++;
        var list = g.adj[u];
        for (var j = 0; j < list.length; j++) {
          var e = list[j], v = g.eu[e] === u ? g.ev[e] : g.eu[e];
          if (comp[v] === -1) {
            comp[v] = id;
            stack.push(v);
          }
        }
      }
      sizes.push(size);
    }
    var best = 0;
    for (var i = 1; i < sizes.length; i++) if (sizes[i] > sizes[best]) best = i;
    var mask = new Uint8Array(g.n);
    for (var m = 0; m < g.n; m++) mask[m] = comp[m] === best ? 1 : 0;
    return mask;
  }

  function nearestNode(g, lon, lat, mask) {
    var p = g.proj.fwd(lon, lat), best = -1, bd = Infinity;
    for (var i = 0; i < g.n; i++) {
      if (mask && !mask[i]) continue;
      if (g.outside[i]) continue;
      var d = (g.x[i] - p.x) * (g.x[i] - p.x) + (g.y[i] - p.y) * (g.y[i] - p.y);
      if (d < bd) {
        bd = d;
        best = i;
      }
    }
    return { node: best, distM: Math.sqrt(bd) };
  }

  // ---------------------------------------------------------------------- fire
  // p: { lon, lat, windFromDeg (compass degrees the wind blows FROM), windKmh, baseKmh (speed in calm wind) }
  // For tests, headKmh (speed of the head of the fire) may be given instead of baseKmh.
  function makeFire(g, p) {
    var c = g.proj.fwd(p.lon, p.lat);
    var U = p.windKmh * 0.621371 * ASSUMPTIONS.midflameFactor; // mph, as the formula expects
    var LB = 0.936 * Math.exp(0.2566 * U) + 0.461 * Math.exp(-0.1548 * U) - 0.397;
    LB = Math.min(ASSUMPTIONS.maxLengthToBreadth, Math.max(1, LB));
    var ecc = Math.sqrt(1 - 1 / (LB * LB));
    var head = p.headKmh !== undefined ? p.headKmh : p.baseKmh * (1 + p.windKmh / ASSUMPTIONS.windSpeedScaleKmh);
    var R = (head * 1000) / 60; // metres per minute at the head of the fire
    var toward = (((p.windFromDeg + 180) % 360) * Math.PI) / 180;

    // Minutes after ignition until the fire front reaches (x, y), for a fire that started at the ignition point.
    // With bufferM > 0 it gives the minute the fire is within that many metres of the point (the burning area grown outward).
    function arrival(x, y, bufferM) {
      var dx = x - c.x, dy = y - c.y, d = Math.hypot(dx, dy);
      if (bufferM) {
        if (d <= bufferM) return 0;
        dx *= (d - bufferM) / d;
        dy *= (d - bufferM) / d;
        d -= bufferM;
      }
      if (d === 0) return 0;
      var theta = Math.atan2(dx, dy) - toward; // angle from the downwind direction
      return (d * (1 - ecc * Math.cos(theta))) / (R * (1 - ecc));
    }
    // Outline of the burning area t minutes after ignition, as [lon, lat] points.
    // With extraM > 0 the outline is pushed outward by that many metres (the keep-away zone around the fire).
    function outline(t, points, extraM) {
      var out = [], N = points || 72;
      for (var i = 0; i <= N; i++) {
        var th = (2 * Math.PI * i) / N;
        var r = (t * R * (1 - ecc)) / (1 - ecc * Math.cos(th)) + (extraM || 0);
        var bearing = toward + th;
        out.push(g.proj.inv(c.x + r * Math.sin(bearing), c.y + r * Math.cos(bearing)));
      }
      return out;
    }
    return { arrival: arrival, outline: outline, lengthToBreadth: LB, eccentricity: ecc, headKmh: head, headMPerMin: R, params: p };
  }

  // For every node and every edge: the minute from which it is unusable (fire arrival minus the safety margin).
  function closingTimes(g, fire, marginMin, bufferM) {
    var margin = marginMin === undefined ? ASSUMPTIONS.safetyMarginMin : marginMin;
    var buffer = bufferM === undefined ? ASSUMPTIONS.safetyBufferM : bufferM;
    var node = new Float64Array(g.n), mid = new Float64Array(g.eu.length), edge = new Float64Array(g.eu.length);
    for (var i = 0; i < g.n; i++) node[i] = fire.arrival(g.x[i], g.y[i], buffer) - margin;
    for (var e = 0; e < g.eu.length; e++) {
      var a = g.eu[e], b = g.ev[e];
      mid[e] = fire.arrival((g.x[a] + g.x[b]) / 2, (g.y[a] + g.y[b]) / 2, buffer) - margin;
      edge[e] = Math.min(node[a], node[b], mid[e]);
    }
    return { node: node, mid: mid, edge: edge, margin: margin, buffer: buffer };
  }

  // ---------------------------------------------------------------------- routing
  function Heap() {
    this.t = [];
    this.v = [];
  }
  Heap.prototype.push = function (t, v) {
    var T = this.t, V = this.v, i = T.length;
    T.push(t);
    V.push(v);
    while (i > 0) {
      var p = (i - 1) >> 1;
      if (T[p] <= t) break;
      T[i] = T[p];
      V[i] = V[p];
      i = p;
    }
    T[i] = t;
    V[i] = v;
  };
  Heap.prototype.pop = function () {
    var T = this.t, V = this.v, n = T.length;
    if (!n) return null;
    var topT = T[0], topV = V[0], lastT = T.pop(), lastV = V.pop();
    n--;
    if (n > 0) {
      var i = 0;
      for (;;) {
        var l = 2 * i + 1;
        if (l >= n) break;
        var r = l + 1, m = r < n && T[r] < T[l] ? r : l;
        if (T[m] >= lastT) break;
        T[i] = T[m];
        V[i] = V[m];
        i = m;
      }
      T[i] = lastT;
      V[i] = lastV;
    }
    return { t: topT, v: topV };
  };
  Heap.prototype.size = function () { return this.t.length; };

  // Fastest way out for one car that is at node `start` at minute t0. `closing` may be null (no fire).
  // A road stretch can be used only if the car gets through before it closes.
  // `flow` may be null (free roads) or { last: Float64Array, gap } from newFlow(): then every road stretch lets
  // cars enter one at a time, `gap` minutes apart, and the car may have to wait at a junction for its turn.
  // Returns { ok, arrive, minutes, lengthM, path: [node], times: [minute at each node], edges: [edge], entries: [minute the car enters each edge] }.
  function fastestEscape(g, start, t0, closing, flow) {
    var INF = Infinity;
    if (closing && closing.node[start] <= t0) return { ok: false, reason: "start-burning" };
    var dist = new Float64Array(g.n).fill(INF), prev = new Int32Array(g.n).fill(-1), ent = new Float64Array(g.n);
    var heap = new Heap();
    dist[start] = t0;
    heap.push(t0, start);
    while (heap.size()) {
      var top = heap.pop(), u = top.v, t = top.t;
      if (t > dist[u]) continue;
      if (g.outside[u]) {
        var path = [u], times = [t], edges = [], entries = [], cur = u, length = 0;
        while (prev[cur] !== -1) {
          var e = prev[cur], p = g.eu[e] === cur ? g.ev[e] : g.eu[e];
          length += g.elen[e];
          edges.push(e);
          entries.push(ent[cur]);
          path.push(p);
          times.push(dist[p]);
          cur = p;
        }
        path.reverse();
        times.reverse();
        edges.reverse();
        entries.reverse();
        return { ok: true, arrive: t, minutes: t - t0, lengthM: length, path: path, times: times, edges: edges, entries: entries };
      }
      var list = g.adj[u];
      for (var j = 0; j < list.length; j++) {
        var ed = list[j], fwd = g.eu[ed] === u, v = fwd ? g.ev[ed] : g.eu[ed];
        var enter = t;
        if (flow) {
          var free = flow.last[ed * 2 + (fwd ? 0 : 1)] + flow.gap;
          if (free > enter) enter = free;
          if (closing && enter >= closing.node[u]) continue; // the car would be waiting where the fire arrives first
        }
        var tt = enter + g.elen[ed] / ((g.espeed[ed] * 1000) / 60);
        if (tt >= dist[v]) continue;
        if (closing && (tt >= closing.node[v] || (enter + tt) / 2 >= closing.mid[ed])) continue;
        dist[v] = tt;
        prev[v] = ed;
        ent[v] = enter;
        heap.push(tt, v);
      }
    }
    return { ok: false, reason: "blocked" };
  }

  // Bookkeeping for road capacity: when did the last car enter each road stretch (per direction)?
  function newFlow(g, capacityPerHour) {
    var cap = capacityPerHour || ASSUMPTIONS.defaultCapacityPerHour;
    return { last: new Float64Array(g.eu.length * 2).fill(-Infinity), gap: 60 / cap };
  }
  // A car that took route `r` now occupies the road stretches it used (it entered each at r.entries[i]).
  function commitRoute(g, flow, r) {
    for (var i = 0; i < r.edges.length; i++) {
      var e = r.edges[i], k = e * 2 + (g.eu[e] === r.path[i] ? 0 : 1);
      if (r.entries[i] > flow.last[k]) flow.last[k] = r.entries[i];
    }
  }

  // Latest whole minute at which a single car can still leave and get out. null: not even at minute 0.
  // Infinity: the fire never cuts the way out within `limit` minutes.
  function latestDeparture(g, start, closing, limit) {
    var hi = limit || 240;
    if (!fastestEscape(g, start, 0, closing).ok) return null;
    if (fastestEscape(g, start, hi, closing).ok) return Infinity;
    var lo = 0;
    while (hi - lo > 1) {
      var mid = (lo + hi) >> 1;
      if (fastestEscape(g, start, mid, closing).ok) lo = mid;
      else hi = mid;
    }
    return lo;
  }

  // Many cars leave the village one after another. Roads have a capacity, so a queue builds where many cars
  // share a road; each car takes the way out that gets it out soonest given the queues the earlier cars made.
  // o: { startMin, cars, spreadMin (how long people take to set off), capacityPerHour, detail }
  // Returns the counts and times, `byExit` (cars per exit point, most used first) and, with `detail`, one record per car.
  function simulateConvoy(g, start, closing, o) {
    var flow = newFlow(g, o.capacityPerHour), comfort = o.comfort || null;
    var list = o.detail ? [] : null;
    var escaped = 0, risky = 0, firstOut = null, lastOut = null, lastWait = 0, failed = false, firstRoute = null, lastRoute = null;
    var exits = new Map();
    // Does the route enter the comfort zone (closer to the fire than drivers like)?
    function nearFire(r) {
      if (!comfort) return false;
      for (var k = 1; k < r.path.length; k++) if (comfort.node[r.path[k]] <= r.times[k]) return true; // k = 0 is the village itself
      return false;
    }
    for (var i = 0; i < o.cars; i++) {
      var wish = o.startMin + (o.spreadMin * (i + 0.5)) / o.cars;
      var rec = { wish: wish, depart: wish, route: null, risky: false };
      if (list) list.push(rec);
      if (failed) continue; // later cars can only do worse
      var r = comfort ? fastestEscape(g, start, wish, comfort, flow) : null;
      if (!r || !r.ok) r = fastestEscape(g, start, wish, closing, flow); // no road away from the fire: take one closer to it
      if (!r.ok) { failed = true; continue; }
      commitRoute(g, flow, r);
      escaped++;
      rec.depart = r.entries[0];
      rec.route = r;
      rec.risky = nearFire(r);
      if (rec.risky) risky++;
      if (firstRoute === null) firstRoute = r;
      var exit = r.path[r.path.length - 1];
      var ex = exits.get(exit);
      if (!ex) { ex = { node: exit, cars: 0, route: r }; exits.set(exit, ex); }
      ex.cars++;
      if (firstOut === null || r.arrive < firstOut) firstOut = r.arrive;
      if (lastOut === null || r.arrive > lastOut) { lastOut = r.arrive; lastRoute = r; }
      var wait = rec.depart - wish;
      if (wait > lastWait) lastWait = wait;
    }
    var byExit = Array.from(exits.values()).sort(function (a, b) { return b.cars - a.cars; });
    return {
      cars: o.cars, escaped: escaped, risky: risky, firstOut: firstOut, lastOut: lastOut, longestWaitMin: lastWait,
      firstStartMin: o.startMin + (o.spreadMin * 0.5) / o.cars, firstRoute: firstRoute, lastRoute: lastRoute,
      byExit: byExit, list: list
    };
  }

  // Edges that close within `maxMin`, sorted by closing minute, so a time slider can show a prefix.
  function closureOrder(g, closing, maxMin) {
    var ids = [];
    for (var e = 0; e < g.eu.length; e++) if (closing.edge[e] <= maxMin) ids.push(e);
    ids.sort(function (a, b) { return closing.edge[a] - closing.edge[b]; });
    return ids;
  }

  var api = {
    VERSION: VERSION, ASSUMPTIONS: ASSUMPTIONS, makeProjection: makeProjection, buildGraph: buildGraph,
    largestComponent: largestComponent, nearestNode: nearestNode, makeFire: makeFire,
    closingTimes: closingTimes, fastestEscape: fastestEscape, latestDeparture: latestDeparture,
    newFlow: newFlow, commitRoute: commitRoute, simulateConvoy: simulateConvoy, closureOrder: closureOrder
  };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.GameCore = api;
})(typeof self !== "undefined" ? self : this);
