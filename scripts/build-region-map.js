// Baut public/karte/region.json: Ländergrenzen (Natural Earth, gemeinfrei) + Orte (GeoNames, CC BY 4.0)
// Aufruf (einmalig, Ergebnis liegt im Repo): npm i world-atlas@2 topojson-client@3 all-the-cities@3 && node scripts/build-region-map.js public/karte/region.json
const topo = require('topojson-client');
const world = require('world-atlas/countries-10m.json');
const cities = require('all-the-cities');
const fs = require('fs');
const DE_NAMES = { Munich: 'München', Cologne: 'Köln', Nuremberg: 'Nürnberg', Hanover: 'Hannover', Brunswick: 'Braunschweig',
  Prague: 'Prag', Copenhagen: 'Kopenhagen', Vienna: 'Wien', Warsaw: 'Warschau', Brussels: 'Brüssel', Zurich: 'Zürich',
  'Frankfurt (Oder)': 'Frankfurt (Oder)', Aachen: 'Aachen', Hague: 'Den Haag', 'The Hague': 'Den Haag', Antwerp: 'Antwerpen',
  Luxembourg: 'Luxemburg', Strasbourg: 'Straßburg', Geneva: 'Genf', Basel: 'Basel', Poznan: 'Posen', Wroclaw: 'Breslau',
  Gdansk: 'Danzig', Szczecin: 'Stettin', Milan: 'Mailand', Venice: 'Venedig', Turin: 'Turin', Lyon: 'Lyon', Pilsen: 'Pilsen' };
const BOX = [2.5, 45.3, 20.5, 56.9]; // lon/lat-Rahmen um Deutschland
const fc = topo.feature(world, world.objects.countries);
const round = (v) => Math.round(v * 1000) / 1000;
function dp(pts, eps) {
  if (pts.length < 3) return pts;
  const [a, b] = [pts[0], pts[pts.length - 1]];
  let idx = 0, max = 0;
  for (let i = 1; i < pts.length - 1; i++) {
    const p = pts[i], dx = b[0] - a[0], dy = b[1] - a[1];
    const d = Math.abs(dy * p[0] - dx * p[1] + b[0] * a[1] - b[1] * a[0]) / (Math.hypot(dx, dy) || 1e-9);
    if (d > max) { max = d; idx = i; }
  }
  if (max <= eps) return [a, b];
  return [...dp(pts.slice(0, idx + 1), eps).slice(0, -1), ...dp(pts.slice(idx), eps)];
}
const inBox = (r) => r.some(([x, y]) => x > BOX[0] && x < BOX[2] && y > BOX[1] && y < BOX[3]);
const countries = [];
for (const f of fc.features) {
  const g = f.geometry; if (!g) continue;
  const polys = g.type === 'Polygon' ? [g.coordinates] : g.coordinates;
  const rings = [];
  for (const poly of polys) {
    const outer = poly[0];
    if (!inBox(outer)) continue;
    const eps = f.properties.name === 'Germany' ? 0.012 : 0.03;
    const mid = outer.length >> 1;
    const s = [...dp(outer.slice(0, mid + 1), eps).slice(0, -1), ...dp(outer.slice(mid), eps)].map(([x, y]) => [round(x), round(y)]);
    if (s.length >= 4) rings.push(s);
  }
  if (rings.length) countries.push({ n: f.properties.name, de: f.properties.name === 'Germany' ? 1 : 0, r: rings });
}
const places = cities
  .filter((c) => {
    const [x, y] = c.loc.coordinates;
    if (x < BOX[0] || x > BOX[2] || y < BOX[1] || y > BOX[3]) return false;
    if (c.featureCode === 'PPLX') return false; // Stadtteile
    return c.country === 'DE' ? c.population >= 8000 : c.population >= 150000;
  })
  .sort((a, b) => b.population - a.population)
  .map((c) => [DE_NAMES[c.name] || c.name, round(c.loc.coordinates[1]), round(c.loc.coordinates[0]), c.population]);
fs.writeFileSync(process.argv[2], JSON.stringify({ src: 'Natural Earth (gemeinfrei) · Orte: GeoNames (CC BY 4.0)', countries, places }));
console.log(countries.map((c) => c.n + ':' + c.r.reduce((s, r) => s + r.length, 0)).join(' '), places.length);
