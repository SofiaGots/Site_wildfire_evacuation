// Draws the two data figures of the "Model" page from the real road data, with the real engine:
//   assets/fig-graph.svg  the road graph around Malia, coloured by the minute each stretch closes
//   assets/fig-sweep.svg  cars that get out of Malia against the minute people set off
// Usage: node tools/make_figures.js   (reads data/, writes assets/)
"use strict";
const fs = require("fs"), path = require("path");
const G = require("../assets/gamecore.js");
const root = path.join(__dirname, "..");
const roads = JSON.parse(fs.readFileSync(path.join(root, "data/roads.geojson")));
const meta = JSON.parse(fs.readFileSync(path.join(root, "data/meta.json")));
const vill = JSON.parse(fs.readFileSync(path.join(root, "data/villages.geojson")));
const g = G.buildGraph(roads, meta.box), mask = G.largestComponent(g);

const NAME = "Malia";
const vf = vill.features.find(f => f.properties.name === NAME);
const start = G.nearestNode(g, vf.geometry.coordinates[0], vf.geometry.coordinates[1], mask).node;
const base = G.fastestEscape(g, start, 0, null);

// the fire of the game's examples: on the village's main road, 3 km up it, wind pushing it toward the village
let pick = base.path.find(n => !g.outside[n] && Math.hypot(g.x[n] - g.x[start], g.y[n] - g.y[start]) >= 3000);
const bearing = Math.atan2(g.x[start] - g.x[pick], g.y[start] - g.y[pick]) * 180 / Math.PI;
const windFrom = Math.round((((bearing + 180) % 360) + 360) % 360 / 45) * 45 % 360;
const fire = G.makeFire(g, { lon: g.lon[pick], lat: g.lat[pick], windFromDeg: windFrom, windKmh: 15, baseKmh: 0.5 });
const closing = G.closingTimes(g, fire), comfort = G.closingTimes(g, fire, undefined, G.ASSUMPTIONS.comfortBufferM);
const latest = G.latestDeparture(g, start, closing, 180);

function convoy(delay, cars, cap, detail) {
  return G.simulateConvoy(g, start, closing, { startMin: delay, cars, spreadMin: 10, capacityPerHour: cap, detail: !!detail, comfort });
}

// ------------------------------------------------------------------ figure 1: the graph
const W = 1000, pad = 10;
const xs = g.x, ys = g.y;
// window: the village, the fire and the road the cars used, plus a margin
const run = convoy(5, 150, 800, true);
const used = new Set();
run.list.forEach(c => { if (c.route) c.route.edges.forEach(e => used.add(e)); });
let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
const grow = i => { x0 = Math.min(x0, xs[i]); x1 = Math.max(x1, xs[i]); y0 = Math.min(y0, ys[i]); y1 = Math.max(y1, ys[i]); };
grow(start); grow(pick); used.forEach(e => { grow(g.eu[e]); grow(g.ev[e]); });
const M = 2500; x0 -= M; x1 += M; y0 -= M; y1 += M;
const sc = (W - 2 * pad) / (x1 - x0), H = Math.round((y1 - y0) * sc + 2 * pad);
const px = i => Math.round((xs[i] - x0) * sc + pad), py = i => Math.round((y1 - ys[i]) * sc + pad);
const inside = i => xs[i] >= x0 && xs[i] <= x1 && ys[i] >= y0 && ys[i] <= y1;

const buckets = [
  { max: 10, col: "#b42318", w: 1.6, label: "closes within 10 min" },
  { max: 20, col: "#e8590c", w: 1.5, label: "10 to 20 min" },
  { max: 40, col: "#f59f00", w: 1.4, label: "20 to 40 min" },
  { max: 80, col: "#ffd43b", w: 1.3, label: "40 to 80 min" },
  { max: Infinity, col: "#b6bec8", w: 1, label: "later than 80 min or never" }
];
const paths = buckets.map(() => []), seen = new Set();
for (let e = 0; e < g.eu.length; e++) {
  const t = closing.edge[e], a = g.eu[e], b = g.ev[e];
  if (!inside(a) && !inside(b)) continue;
  const ax = px(a), ay = py(a), bx = px(b), by = py(b);
  if (ax === bx && ay === by) continue;
  const key = ax < bx || (ax === bx && ay < by) ? `${ax},${ay},${bx},${by}` : `${bx},${by},${ax},${ay}`;
  if (seen.has(key)) continue; // two stretches that land on the same pixels are drawn once
  seen.add(key);
  let k = buckets.findIndex(B => t < B.max); if (k < 0) k = buckets.length - 1;
  paths[k].push(`M${ax} ${ay}L${bx} ${by}`);
}
const routePath = [...used].map(e => `M${px(g.eu[e])} ${py(g.eu[e])}L${px(g.ev[e])} ${py(g.ev[e])}`).join("");

// danger zone 30 min after ignition (burning area grown by the 400 m keep-away distance)
const ring = t => fire.outline(t, 72, G.ASSUMPTIONS.safetyBufferM).map(([lo, la]) => { const p = g.proj.fwd(lo, la); return `${Math.round((p.x - x0) * sc + pad)},${Math.round((y1 - p.y) * sc + pad)}`; }).join(" ");

const sx = px(start), sy = py(start), fx = Math.round((g.x[pick] - x0) * sc + pad), fy = Math.round((y1 - g.y[pick]) * sc + pad);
const exitsUsed = run.byExit.map(e => `<circle cx="${px(e.node)}" cy="${py(e.node)}" r="6" fill="#1a7f37" stroke="#fff" stroke-width="2"/>`).join("");
let leg = "", ly = 48;
leg += `<rect x="14" y="${ly - 22}" width="318" height="168" rx="8" fill="#fff" fill-opacity=".92" stroke="#d0d7de"/>`;
leg += `<text x="26" y="${ly}" font-size="14" font-weight="700" fill="#1c2630">Road stretch closes at minute</text>`;
buckets.forEach((B, i) => { const yy = ly + 20 + i * 18; leg += `<line x1="26" y1="${yy - 4}" x2="56" y2="${yy - 4}" stroke="${B.col}" stroke-width="4"/><text x="66" y="${yy}" font-size="13" fill="#1c2630">${B.label}</text>`; });
leg += `<line x1="26" y1="${ly + 110}" x2="56" y2="${ly + 110}" stroke="#1f6feb" stroke-width="4"/><text x="66" y="${ly + 114}" font-size="13" fill="#1c2630">roads the 150 cars used</text>`;
leg += `<circle cx="41" cy="${ly + 128}" r="5" fill="#1a7f37"/><text x="66" y="${ly + 132}" font-size="13" fill="#1c2630">where they left the area</text>`;
const svg1 = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" role="img" aria-label="Road graph of the study area coloured by the minute each stretch closes">
<style>text{font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif}</style>
<rect width="${W}" height="${H}" fill="#f6f8fa"/>
${buckets.map((B, i) => `<path d="${paths[i].join("")}" fill="none" stroke="${B.col}" stroke-width="${B.w}" stroke-linecap="round"/>`).reverse().join("\n")}
<path d="${routePath}" fill="none" stroke="#1f6feb" stroke-width="2.6" stroke-linecap="round" opacity=".9"/>
<polygon points="${ring(60)}" fill="none" stroke="#d1242f" stroke-width="1.5" stroke-dasharray="3 5" opacity=".7"/>
<polygon points="${ring(30)}" fill="rgba(209,36,47,.08)" stroke="#d1242f" stroke-width="2" stroke-dasharray="7 5"/>
${exitsUsed}
<circle cx="${fx}" cy="${fy}" r="8" fill="#ff5a1f" stroke="#fff" stroke-width="3"/>
<circle cx="${sx}" cy="${sy}" r="9" fill="#f2b705" stroke="#fff" stroke-width="3"/>
<text x="${sx + 14}" y="${sy + 5}" font-size="16" font-weight="700" fill="#1c2630" stroke="#fff" stroke-width="4" paint-order="stroke">${NAME}</text>
<text x="${fx + 12}" y="${fy - 10}" font-size="14" fill="#9a3412" font-weight="700" stroke="#fff" stroke-width="4" paint-order="stroke">fire starts</text>
<text x="${W - 18}" y="${H - 16}" text-anchor="end" font-size="13" fill="#57606a">Red dashed ovals: danger zone (fire plus 400 m) at minute 30 and minute 60. A node beyond the study box is an exit.</text>
${leg}
</svg>`;
fs.writeFileSync(path.join(root, "assets/fig-graph.svg"), svg1);

// ------------------------------------------------------------------ figure 2: cars out against start time
const caps = [{ c: 400, col: "#d1242f" }, { c: 800, col: "#1f6feb" }, { c: 1500, col: "#1a7f37" }];
const N = 300, delays = []; for (let d = 0; d <= 90; d += 1) delays.push(d);
const series = caps.map(k => delays.map(d => convoy(d, N, k.c).escaped));
const CW = 760, CH = 380, L = 60, R = 20, T = 20, B = 56;
const X = d => L + (d / 90) * (CW - L - R), Y = v => T + (1 - v / N) * (CH - T - B);
let s2 = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${CW} ${CH}" role="img" aria-label="Cars that get out of ${NAME} against the minute people start leaving">
<style>text{font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;fill:#1c2630}</style>
<rect width="${CW}" height="${CH}" fill="#fff"/>`;
for (let v = 0; v <= N; v += 50) s2 += `<line x1="${L}" x2="${CW - R}" y1="${Y(v)}" y2="${Y(v)}" stroke="#e5e9ee"/><text x="${L - 8}" y="${Y(v) + 4}" font-size="12" text-anchor="end">${v}</text>`;
for (let d = 0; d <= 90; d += 10) s2 += `<line x1="${X(d)}" x2="${X(d)}" y1="${T}" y2="${CH - B}" stroke="#f0f3f6"/><text x="${X(d)}" y="${CH - B + 18}" font-size="12" text-anchor="middle">${d}</text>`;
s2 += `<line x1="${L}" x2="${CW - R}" y1="${CH - B}" y2="${CH - B}" stroke="#57606a"/><line x1="${L}" x2="${L}" y1="${T}" y2="${CH - B}" stroke="#57606a"/>`;
s2 += `<text x="${(L + CW - R) / 2}" y="${CH - 14}" font-size="13" text-anchor="middle">minute when the first person sets off (counted from ignition)</text>`;
s2 += `<text transform="translate(16 ${(T + CH - B) / 2}) rotate(-90)" font-size="13" text-anchor="middle">cars out of ${N}</text>`;
caps.forEach((k, i) => { s2 += `<polyline fill="none" stroke="${k.col}" stroke-width="2.5" points="${delays.map((d, j) => `${X(d).toFixed(1)},${Y(series[i][j]).toFixed(1)}`).join(" ")}"/>`; });
if (isFinite(latest) && latest <= 90) s2 += `<line x1="${X(latest)}" x2="${X(latest)}" y1="${T}" y2="${CH - B}" stroke="#57606a" stroke-dasharray="5 4"/><text x="${X(latest) + 6}" y="${T + 14}" font-size="12">latest start for a single car: minute ${latest}</text>`;
caps.forEach((k, i) => { const yy = CH - B - 70 + i * 18; s2 += `<line x1="${L + 14}" x2="${L + 44}" y1="${yy - 4}" y2="${yy - 4}" stroke="${k.col}" stroke-width="3"/><text x="${L + 52}" y="${yy}" font-size="13">road lets ${k.c} cars/hour in</text>`; });
s2 += `</svg>`;
fs.writeFileSync(path.join(root, "assets/fig-sweep.svg"), s2);

// numbers quoted on the page
const out = { village: NAME, graph: { nodes: g.n, edges: g.eu.length, outsideNodes: g.outside.reduce((a, b) => a + (b ? 1 : 0), 0) }, latest, windFrom,
  routeKm: +(base.lengthM / 1000).toFixed(1), routeMin: +base.minutes.toFixed(1), exitsUsed: run.byExit.length, run150: { escaped: run.escaped, risky: run.risky, longestWait: +run.longestWaitMin.toFixed(1) },
  sweep: caps.map((k, i) => ({ cap: k.c, firstDelayWithLoss: delays.find((d, j) => series[i][j] < N), zeroAt: delays.find((d, j) => series[i][j] === 0) })) };
const deg = new Int32Array(g.n); for (let e = 0; e < g.eu.length; e++) { deg[g.eu[e]]++; deg[g.ev[e]]++; }
const hist = {}; deg.forEach(d => { hist[d] = (hist[d] || 0) + 1; }); out.degreeHistogram = hist;
out.bytes = { graph: fs.statSync(path.join(root, "assets/fig-graph.svg")).size, sweep: fs.statSync(path.join(root, "assets/fig-sweep.svg")).size };
console.log(JSON.stringify(out, null, 1));
