// Builds apps/web/public/geo/cities.json from a GeoNames cities dump (cities15000.txt / cities5000.txt /
// cities1000.txt from https://download.geonames.org/export/dump/, CC BY 4.0: credit "GeoNames").
//
//   node scripts/build-city-geo.mjs <path/to/citiesNNNN.txt>
//
// Output: { source, license, cities: [[name, altNames, countryCode, lat, lon, population], ...],
//           packByCountry: { AU: "australia_states", ... } }
// packByCountry links each country to the state/province map pack that contains its cities, so a City
// column can be drawn as bubbles on the right country map (offline, no geocoding service).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const src = process.argv[2];
if (!src) {
  console.error('Usage: node scripts/build-city-geo.mjs <citiesNNNN.txt>');
  process.exit(1);
}
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const GEO = path.join(ROOT, 'apps/web/public/geo');
const norm = (s) => s.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/&/g, ' and ').replace(/[^a-z0-9]+/g, '');

const cities = [];
for (const line of fs.readFileSync(src, 'utf8').split('\n')) {
  const f = line.split('\t');
  if (f.length < 15) continue;
  const name = f[1];
  const seen = new Set([norm(name), norm(f[2])]);
  // A few Latin-script alternate names help matching ("Logan City", "Saint Petersburg"), not every language.
  const alts = [f[2], ...f[3].split(',')]
    .filter((a) => /^[A-Za-z .'\-]{2,32}$/.test(a))
    .filter((a) => {
      const k = norm(a);
      if (!k || seen.has(k)) return false;
      seen.add(k);
      return true;
    })
    .slice(0, 4);
  cities.push([name, alts.join('|'), f[8], Math.round(+f[4] * 1000) / 1000, Math.round(+f[5] * 1000) / 1000, +f[14] || 0]);
}

// Country -> map pack: the state/province pack whose outline box holds the most of that country's cities.
const manifest = JSON.parse(fs.readFileSync(path.join(GEO, 'manifest.json'), 'utf8'));
const boxes = [];
for (const p of manifest.maps || []) {
  if (p.id === 'world_countries') continue;
  try {
    const geo = JSON.parse(fs.readFileSync(path.join(GEO, p.file), 'utf8'));
    let [x0, y0, x1, y1] = [Infinity, Infinity, -Infinity, -Infinity];
    const walk = (c) => {
      if (typeof c[0] === 'number') {
        x0 = Math.min(x0, c[0]); y0 = Math.min(y0, c[1]); x1 = Math.max(x1, c[0]); y1 = Math.max(y1, c[1]);
      } else c.forEach(walk);
    };
    for (const ft of geo.features || []) walk(ft.geometry?.coordinates || []);
    if (Number.isFinite(x0)) boxes.push({ id: p.id, box: [x0, y0, x1, y1], area: (x1 - x0) * (y1 - y0) });
  } catch {
    // skip unreadable pack
  }
}
const byCountry = new Map();
for (const c of cities) (byCountry.get(c[2]) || byCountry.set(c[2], []).get(c[2])).push(c);
const packByCountry = {};
for (const [cc, list] of byCountry) {
  let best = null;
  for (const b of boxes) {
    const inside = list.filter((c) => c[4] >= b.box[0] && c[4] <= b.box[2] && c[3] >= b.box[1] && c[3] <= b.box[3]).length / list.length;
    if (inside < 0.8) continue;
    if (!best || inside > best.inside + 0.05 || (Math.abs(inside - best.inside) <= 0.05 && b.area < best.area)) best = { id: b.id, inside, area: b.area };
  }
  if (best) packByCountry[cc] = best.id;
}

const out = {
  source: `GeoNames ${path.basename(src)} (https://www.geonames.org)`,
  license: 'CC BY 4.0 - city locations by GeoNames',
  cities,
  packByCountry
};
fs.writeFileSync(path.join(GEO, 'cities.json'), JSON.stringify(out));
fs.writeFileSync(
  path.join(GEO, 'CITIES_LICENSE.txt'),
  'cities.json is derived from the GeoNames geographical database (https://www.geonames.org),\nlicensed under Creative Commons Attribution 4.0 (https://creativecommons.org/licenses/by/4.0/).\nCity locations: GeoNames. Regenerate with: node scripts/build-city-geo.mjs <citiesNNNN.txt>\n'
);
console.log(`cities: ${cities.length}, countries linked to a map: ${Object.keys(packByCountry).length}/${byCountry.size}, size: ${Math.round(fs.statSync(path.join(GEO, 'cities.json')).size / 1024)} KB, AU -> ${packByCountry.AU}, US -> ${packByCountry.US}, GB -> ${packByCountry.GB}`);
