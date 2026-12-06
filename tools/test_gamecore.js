// Tests for assets/gamecore.js on the real exported data.   Run: node tools/test_gamecore.js
const fs = require("fs");
const path = require("path");
const assert = require("assert");
const G = require("../assets/gamecore.js");

const dir = path.join(__dirname, "..", "data");
const roads = JSON.parse(fs.readFileSync(path.join(dir, "roads.geojson"), "utf8"));
const villages = JSON.parse(fs.readFileSync(path.join(dir, "villages.geojson"), "utf8"));
const meta = JSON.parse(fs.readFileSync(path.join(dir, "meta.json"), "utf8"));
const g = G.buildGraph(roads, meta.box);
const mask = G.largestComponent(g);

let passed = 0;
function test(name, fn) {
  fn();
  passed++;
  console.log("ok  " + name);
}

const starts = {};
villages.features.forEach((f) => {
  const [lon, lat] = f.geometry.coordinates;
  starts[f.properties.name] = { start: G.nearestNode(g, lon, lat, mask), props: f.properties, lon, lat };
});

test("graph has nodes, edges and exits outside the box", () => {
  assert(g.n > 1000);
  assert(g.eu.length > g.n * 0.9);
  assert(g.outside.some(Boolean));
});

test("every village snaps to a road node close to its point", () => {
  Object.entries(starts).forEach(([name, s]) => {
    assert(s.start.node >= 0, name);
    assert(s.start.distM < 400, name + " snaps " + s.start.distM);
  });
});

test("without fire every village has a way out, near the analysis' shortest exit distance", () => {
  Object.entries(starts).forEach(([name, s]) => {
    const r = G.fastestEscape(g, s.start.node, 0, null);
    assert(r.ok, name + " has no route");
    const km = r.lengthM / 1000, ref = s.props.shortest_exit_km;
    console.log(`      ${name}: ${km.toFixed(2)} km, ${r.minutes.toFixed(1)} min (analysis shortest: ${ref} km)`);
    assert(Math.abs(km - ref) < 0.35 * ref + 0.4, `${name}: ${km} vs ${ref}`);
    assert(r.minutes > 2 && r.minutes < 60);
    assert(g.outside[r.path[r.path.length - 1]]);
    for (let i = 1; i < r.times.length; i++) assert(r.times[i] >= r.times[i - 1]);
  });
});

test("fire shape: calm wind gives a circle, strong wind stretches downwind", () => {
  const c = starts.Malia;
  const calm = G.makeFire(g, { lon: c.lon, lat: c.lat, windFromDeg: 270, windKmh: 0, headKmh: 3 });
  assert(Math.abs(calm.lengthToBreadth - 1) < 1e-9);
  const p = g.proj.fwd(c.lon, c.lat);
  assert(Math.abs(calm.arrival(p.x + 3000, p.y) - 60) < 0.01); // 3 km at 3 km/h = 60 min
  assert(Math.abs(calm.arrival(p.x, p.y - 3000) - 60) < 0.01);
  const windy = G.makeFire(g, { lon: c.lon, lat: c.lat, windFromDeg: 270, windKmh: 30, headKmh: 3 });
  assert(windy.lengthToBreadth > 3);
  const down = windy.arrival(p.x + 3000, p.y); // wind from the west blows toward the east
  const up = windy.arrival(p.x - 3000, p.y);
  const side = windy.arrival(p.x, p.y + 3000);
  assert(Math.abs(down - 60) < 0.01, "head should move at the head speed: " + down);
  assert(up > 3 * down && side > 3 * down, `up ${up} side ${side} down ${down}`);
});

test("fire outline points have arrival time equal to the outline time", () => {
  const c = starts.Lofou;
  const f = G.makeFire(g, { lon: c.lon, lat: c.lat, windFromDeg: 45, windKmh: 25, headKmh: 2 });
  f.outline(40, 24).forEach(([lon, lat]) => {
    const q = g.proj.fwd(lon, lat);
    assert(Math.abs(f.arrival(q.x, q.y) - 40) < 0.05);
  });
});

test("a distant fire changes nothing", () => {
  const s = starts.Malia, r0 = G.fastestEscape(g, s.start.node, 0, null);
  const f = G.makeFire(g, { lon: meta.box.east, lat: meta.box.north, windFromDeg: 90, windKmh: 20, headKmh: 1 });
  const r1 = G.fastestEscape(g, s.start.node, 0, G.closingTimes(g, f));
  assert(r1.ok && Math.abs(r1.arrive - r0.arrive) < 1e-9);
});

test("a fire on the village burns it before anyone leaves", () => {
  const s = starts.Lofou;
  const f = G.makeFire(g, { lon: s.lon, lat: s.lat, windFromDeg: 270, windKmh: 10, headKmh: 3 });
  const r = G.fastestEscape(g, s.start.node, 0, G.closingTimes(g, f));
  assert(!r.ok && r.reason === "start-burning");
});

test("a fire on the best route forces a detour or blocks it, never a faster route", () => {
  Object.entries(starts).forEach(([name, s]) => {
    const base = G.fastestEscape(g, s.start.node, 0, null);
    const mid = base.path[Math.floor(base.path.length / 2)];
    const f = G.makeFire(g, { lon: g.lon[mid], lat: g.lat[mid], windFromDeg: 270, windKmh: 20, headKmh: 3 });
    const cl = G.closingTimes(g, f);
    const r = G.fastestEscape(g, s.start.node, 0, cl);
    console.log(`      ${name}: base ${base.minutes.toFixed(1)} min -> ` + (r.ok ? r.minutes.toFixed(1) + " min detour" : "blocked (" + r.reason + ")"));
    if (r.ok) assert(r.minutes >= base.minutes - 1e-9);
  });
});

test("latest departure is consistent: ok at that minute, failing one minute later", () => {
  Object.entries(starts).forEach(([name, s]) => {
    const base = G.fastestEscape(g, s.start.node, 0, null);
    const mid = base.path[Math.floor(base.path.length * 0.6)];
    const f = G.makeFire(g, { lon: g.lon[mid] + 0.004, lat: g.lat[mid] + 0.002, windFromDeg: 270, windKmh: 20, headKmh: 3 });
    const cl = G.closingTimes(g, f);
    const L = G.latestDeparture(g, s.start.node, cl, 240);
    console.log(`      ${name}: latest departure ${L === null ? "none" : L === Infinity ? "no limit" : L + " min"}`);
    if (L !== null && L !== Infinity) {
      assert(G.fastestEscape(g, s.start.node, L, cl).ok);
      assert(!G.fastestEscape(g, s.start.node, L + 1, cl).ok);
    }
  });
});

test("convoy: one car matches the single-car route; more cars take longer; later start never helps", () => {
  const s = starts.Kividez;
  const one = G.simulateConvoy(g, s.start.node, null, { startMin: 0, cars: 1, spreadMin: 0, capacityPerHour: 800 });
  const single = G.fastestEscape(g, s.start.node, 0, null);
  assert.strictEqual(one.escaped, 1);
  assert(Math.abs(one.lastOut - single.arrive) < 0.6);
  const many = G.simulateConvoy(g, s.start.node, null, { startMin: 0, cars: 200, spreadMin: 10, capacityPerHour: 800 });
  assert.strictEqual(many.escaped, 200);
  assert(many.lastOut > one.lastOut + 10); // 200 cars at 800/h need 15 minutes to get through
  const base = single, mid = base.path[Math.floor(base.path.length / 2)];
  const f = G.makeFire(g, { lon: g.lon[mid], lat: g.lat[mid], windFromDeg: 270, windKmh: 20, headKmh: 4 });
  const cl = G.closingTimes(g, f);
  let prev = Infinity;
  [0, 5, 10, 20, 40].forEach((d) => {
    const r = G.simulateConvoy(g, s.start.node, cl, { startMin: d, cars: 100, spreadMin: 10, capacityPerHour: 800 });
    assert(r.escaped <= prev, "escaped should not grow with delay");
    prev = r.escaped;
  });
});

test("routes keep at least the safety buffer from the fire's start and arrive before the fire does", () => {
  let checked = 0;
  Object.values(starts).forEach((s) => {
    const base = G.fastestEscape(g, s.start.node, 0, null);
    [0.3, 0.5, 0.7].forEach((frac) => {
      const p = base.path[Math.floor(base.path.length * frac)];
      const f = G.makeFire(g, { lon: g.lon[p], lat: g.lat[p], windFromDeg: 270, windKmh: 15, headKmh: 3 });
      const cl = G.closingTimes(g, f);
      assert.strictEqual(cl.buffer, G.ASSUMPTIONS.safetyBufferM);
      const r = G.fastestEscape(g, s.start.node, 20, cl);
      if (!r.ok) return;
      checked++;
      const c = g.proj.fwd(g.lon[p], g.lat[p]);
      r.path.forEach((q, i) => {
        assert(Math.hypot(g.x[q] - c.x, g.y[q] - c.y) >= G.ASSUMPTIONS.safetyBufferM - 1e-6);
        assert(f.arrival(g.x[q], g.y[q]) - r.times[i] >= G.ASSUMPTIONS.safetyMarginMin - 1e-6);
      });
    });
  });
  assert(checked >= 4, "too few routes checked: " + checked);
});

test("stronger wind means a faster and bigger fire, for every vegetation setting", () => {
  const area = (poly) => {
    const pts = poly.map(([lo, la]) => g.proj.fwd(lo, la));
    let a = 0;
    for (let i = 1; i < pts.length; i++) a += pts[i - 1].x * pts[i].y - pts[i].x * pts[i - 1].y;
    return Math.abs(a) / 2;
  };
  [0.25, 0.5, 0.8].forEach((base) => {
    let prevArea = 0, prevHead = 0;
    [0, 10, 20, 30, 40, 60].forEach((w) => {
      const f = G.makeFire(g, { lon: 32.85, lat: 34.79, windFromDeg: 270, windKmh: w, baseKmh: base });
      const a = area(f.outline(30, 360));
      assert(f.headKmh >= prevHead, "head speed must not fall with wind");
      assert(a >= prevArea * 0.98, `area fell with wind: base ${base}, wind ${w}: ${a} < ${prevArea}`);
      prevArea = a;
      prevHead = f.headKmh;
    });
  });
});

test("convoy detail lists every car, with a route exactly for those that get out", () => {
  const s = starts.Malia;
  const r = G.simulateConvoy(g, s.start.node, null, { startMin: 0, cars: 50, spreadMin: 10, capacityPerHour: 800, detail: true });
  assert.strictEqual(r.list.length, 50);
  assert.strictEqual(r.list.filter((c) => c.route && c.route.ok).length, r.escaped);
  r.list.forEach((c) => { assert(c.depart >= c.wish - 1e-9); assert(c.bin >= c.depart - 1e-9); });
});

test("closure order is sorted and covers only edges that close in time", () => {
  const c = starts.Monagri;
  const f = G.makeFire(g, { lon: c.lon, lat: c.lat, windFromDeg: 0, windKmh: 15, headKmh: 2 });
  const cl = G.closingTimes(g, f);
  const ord = G.closureOrder(g, cl, 60);
  assert(ord.length > 0);
  for (let i = 1; i < ord.length; i++) assert(cl.edge[ord[i]] >= cl.edge[ord[i - 1]]);
  assert(cl.edge[ord[ord.length - 1]] <= 60);
});

test("speed: 30 routes with a fire take under 3 seconds", () => {
  const s = starts.Malia, f = G.makeFire(g, { lon: starts.Lofou.lon, lat: starts.Lofou.lat, windFromDeg: 270, windKmh: 20, headKmh: 3 });
  const cl = G.closingTimes(g, f);
  const t = Date.now();
  for (let i = 0; i < 30; i++) G.fastestEscape(g, s.start.node, i, cl);
  const ms = Date.now() - t;
  console.log("      30 routes: " + ms + " ms");
  assert(ms < 3000);
});

console.log(`\n${passed} tests passed (${g.n} nodes, ${g.eu.length} edges)`);
