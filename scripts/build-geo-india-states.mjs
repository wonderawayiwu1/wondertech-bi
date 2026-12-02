// Builds the "india_states" map pack used by the Map visual from a district-level GeoJSON
// (e.g. https://github.com/udit-001/india-maps-data geojson/india.geojson, property st_nm).
// Districts are grouped into one MultiPolygon per state; coordinates are rounded to keep the file small.
//
// Usage: node scripts/build-geo-india-states.mjs <districts.geojson>
import fs from 'node:fs';
import path from 'node:path';

const src = process.argv[2];
if (!src) throw new Error('Usage: node scripts/build-geo-india-states.mjs <districts.geojson>');
const root = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '..');
const outDir = path.join(root, 'apps', 'web', 'public', 'geo');

const round = (n) => Math.round(n * 1000) / 1000; // ~100 m precision: plenty for a dashboard map
const cleanRing = (ring) => {
  const out = [];
  for (const [x, y] of ring) {
    const p = [round(x), round(y)];
    const last = out[out.length - 1];
    if (!last || last[0] !== p[0] || last[1] !== p[1]) out.push(p);
  }
  return out.length >= 4 ? out : null;
};

const districts = JSON.parse(fs.readFileSync(src, 'utf8'));
const byState = new Map();
for (const f of districts.features) {
  const name = f.properties?.st_nm;
  if (!name || !f.geometry) continue;
  const polys = f.geometry.type === 'Polygon' ? [f.geometry.coordinates] : f.geometry.type === 'MultiPolygon' ? f.geometry.coordinates : [];
  if (!byState.has(name)) byState.set(name, []);
  for (const poly of polys) {
    const rings = poly.map(cleanRing).filter(Boolean);
    if (rings.length) byState.get(name).push(rings);
  }
}

/**
 * Dissolve district polygons into state outlines: an edge shared by two districts appears once in
 * each direction, so dropping every edge whose reverse exists leaves only the state boundary, which
 * is then stitched back into closed rings. Falls back to the raw district polygons if stitching fails.
 */
function dissolve(polys) {
  const key = (p) => `${p[0]},${p[1]}`;
  const edges = new Map(); // "a|b" -> count
  for (const poly of polys) {
    for (const ring of poly) {
      for (let i = 0; i < ring.length - 1; i++) {
        const k = `${key(ring[i])}|${key(ring[i + 1])}`;
        edges.set(k, (edges.get(k) || 0) + 1);
      }
    }
  }
  const outgoing = new Map(); // a -> [b, ...]
  for (const [k] of edges) {
    const [a, b] = k.split('|');
    if (a === b || edges.has(`${b}|${a}`)) continue; // internal (shared) edge
    if (!outgoing.has(a)) outgoing.set(a, []);
    outgoing.get(a).push(b);
  }
  const rings = [];
  let guard = 0;
  for (const start of [...outgoing.keys()]) {
    while ((outgoing.get(start) || []).length) {
      const ring = [start];
      let cur = start;
      do {
        const nexts = outgoing.get(cur);
        if (!nexts || !nexts.length) return null; // open chain: topology not clean
        cur = nexts.pop();
        ring.push(cur);
        if (++guard > 5_000_000) return null;
      } while (cur !== start);
      if (ring.length >= 4) rings.push(ring.map((s) => s.split(',').map(Number)));
    }
  }
  return rings.length ? rings.map((r) => [r]) : null;
}

let dissolved = 0;
const features = [...byState.entries()]
  .sort(([a], [b]) => a.localeCompare(b))
  .map(([name, polys]) => {
    const outline = dissolve(polys);
    if (outline) dissolved++;
    return { type: 'Feature', properties: { name }, geometry: { type: 'MultiPolygon', coordinates: outline || polys } };
  });
console.log(`dissolved ${dissolved}/${features.length} states into outlines`);

fs.mkdirSync(outDir, { recursive: true });
fs.writeFileSync(path.join(outDir, 'india_states.json'), JSON.stringify({ type: 'FeatureCollection', features }));
const manifestPath = path.join(outDir, 'manifest.json');
const manifest = fs.existsSync(manifestPath) ? JSON.parse(fs.readFileSync(manifestPath, 'utf8')) : { maps: [] };
manifest.maps = [
  ...manifest.maps.filter((m) => m.id !== 'india_states'),
  {
    id: 'india_states',
    label: 'India — states & union territories',
    file: 'india_states.json',
    regions: features.map((f) => f.properties.name),
    source: 'Derived from udit-001/india-maps-data (district boundaries grouped by state)'
  }
];
fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2));
const kb = Math.round(fs.statSync(path.join(outDir, 'india_states.json')).size / 1024);
console.log(`india_states: ${features.length} regions, ${kb} KB -> ${outDir}`);
