// One-off enrichment for the India 2024 General Election workspace.
// Adds a `party_alliance` column (NDA / I.N.D.I.A. / Other) to partywise_results, plus glossary
// terms and seat measures so WonderBot and the Autopilot answer alliance questions correctly.
//
// Usage (API server must be stopped, DuckDB takes a file lock):
//   node scripts/enrich-election-alliances.mjs <workspaceId>
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { DuckDBInstance } from '@duckdb/node-api';

const wsId = process.argv[2];
if (!wsId) throw new Error('Usage: node scripts/enrich-election-alliances.mjs <workspaceId>');

const root = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '..');
const dbPath = path.join(root, 'data', 'workspaces', `${wsId}.duckdb`);
const metaPath = path.join(root, 'data', 'metadata.json');

// 2024 Lok Sabha alliance membership, by the party abbreviation that ends each party name ("... - BJP").
const NDA = ['BJP', 'TDP', 'JD(U)', 'SHS', 'AJSUP', 'RLD', 'AGP', 'HAMS', 'JD(S)', 'JnP', 'LJPRV', 'NCP', 'ADAL', 'UPPL', 'SKM'];
const INDIA = ['INC', 'SP', 'AITC', 'DMK', 'SHSUBT', 'NCPSP', 'RJD', 'CPI(M)', 'JMM', 'IUML', 'AAAP', 'CPI(ML)(L)', 'JKN', 'CPI', 'VCK', 'MDMK', 'KEC', 'RSP', 'BHRTADVSIP', 'RLTP'];
const sqlList = (xs) => xs.map((x) => `'${x.replace(/'/g, "''")}'`).join(', ');
const abbr = `trim(regexp_extract(party, ' - ([^-]+)$', 1))`;

const instance = await DuckDBInstance.create(dbPath);
const conn = await instance.connect();
const cols = (await (await conn.run(`SELECT column_name FROM information_schema.columns WHERE table_name = 'partywise_results'`)).getRows()).map((r) => r[0]);
if (!cols.includes('party_alliance')) await conn.run(`ALTER TABLE partywise_results ADD COLUMN party_alliance VARCHAR`);
await conn.run(`UPDATE partywise_results SET party_alliance = CASE
  WHEN ${abbr} IN (${sqlList(NDA)}) THEN 'NDA'
  WHEN ${abbr} IN (${sqlList(INDIA)}) THEN 'I.N.D.I.A.'
  ELSE 'Other' END`);
const check = await (await conn.run(`SELECT party_alliance, SUM(won)::INTEGER AS seats, COUNT(*)::INTEGER AS parties FROM partywise_results GROUP BY 1 ORDER BY 2 DESC`)).getRows();
console.log('Seats by alliance:', check.map((r) => `${r[0]}=${r[1]} (${r[2]} parties)`).join(', '));
await conn.run('CHECKPOINT');
conn.closeSync?.();
instance.closeSync?.();

// Semantic layer: glossary + measures (drop measures that point at tables no longer in this workspace).
const meta = JSON.parse(fs.readFileSync(metaPath, 'utf8'));
const now = new Date().toISOString();
const id = (p) => `${p}_${crypto.randomBytes(8).toString('hex')}`;
const tables = ['constituencywise_details', 'constituencywise_results', 'partywise_results', 'states', 'statewise_results'];
meta.measures = meta.measures.filter((m) => {
  if (m.workspaceId !== wsId) return true;
  const refs = [...m.expression.matchAll(/"([^"]+)"\s*\./g)].map((x) => x[1]);
  return refs.every((t) => tables.includes(t));
});
const seatJoin = `"constituencywise_results" LEFT JOIN "partywise_results" ON "constituencywise_results"."party_id" = "partywise_results"."party_id"`;
const glossary = [
  {
    term: 'NDA',
    synonyms: ['National Democratic Alliance', 'NDA alliance', 'BJP alliance'],
    definition: `Parties whose partywise_results.party_alliance = 'NDA'. Seats won = number of constituencywise_results rows (one row per seat) whose winning party is in the alliance; equals SUM(partywise_results.won).`,
    formulaHint: `SELECT COUNT(*) FROM ${seatJoin} WHERE "partywise_results"."party_alliance" = 'NDA'`
  },
  {
    term: 'I.N.D.I.A.',
    synonyms: ['INDIA alliance', 'I.N.D.I.A', 'INDIA bloc', 'Indian National Developmental Inclusive Alliance', 'opposition alliance'],
    definition: `Parties whose partywise_results.party_alliance = 'I.N.D.I.A.' (the exact stored value, with dots).`,
    formulaHint: `SELECT COUNT(*) FROM ${seatJoin} WHERE "partywise_results"."party_alliance" = 'I.N.D.I.A.'`
  },
  {
    term: 'Independent & Other Parties',
    synonyms: ['Others', 'Other parties', 'Independents', 'smaller parties', 'non-aligned'],
    definition: `Independent candidates and parties in neither alliance: partywise_results.party_alliance = 'Other'.`,
    formulaHint: `SELECT COUNT(*) FROM ${seatJoin} WHERE "partywise_results"."party_alliance" = 'Other'`
  },
  {
    term: 'Seats Won',
    synonyms: ['seats', 'seats secured', 'constituencies won', 'wins'],
    definition: 'Each row of constituencywise_results is one of the 543 Lok Sabha seats with its winner. Seats won = COUNT(*) of those rows (or SUM(partywise_results.won)). Never sum votes, sn or sno to count seats.',
    formulaHint: 'COUNT(*) over constituencywise_results'
  },
  {
    term: 'Seat Share %',
    synonyms: ['percentage of total seats', 'percentage of seats', 'seat percentage'],
    definition: 'Seats won by a group divided by all 543 seats, times 100.',
    formulaHint: `ROUND(100.0 * COUNT(*) FILTER (WHERE "partywise_results"."party_alliance" = 'NDA') / COUNT(*), 2)`
  }
];
meta.glossary = meta.glossary.filter((g) => !(g.workspaceId === wsId && glossary.some((n) => n.term === g.term)));
for (const g of glossary) meta.glossary.unshift({ id: id('gl'), workspaceId: wsId, createdAt: now, ...g });

const measures = [
  ['Seats Won', 'constituencywise_results', 'COUNT(DISTINCT "constituencywise_results"."constituency_id")', 'Number of Lok Sabha seats won (one row per seat in constituencywise_results).', 'number'],
  ['Total Votes', 'constituencywise_details', 'SUM("constituencywise_details"."total_votes")', 'All votes polled (EVM + postal) across candidates.', 'compact'],
  ['Average Victory Margin', 'constituencywise_results', 'ROUND(AVG("constituencywise_results"."margin"), 0)', 'Average winning margin in votes per seat.', 'number']
];
meta.measures = meta.measures.filter((m) => !(m.workspaceId === wsId && measures.some((n) => n[0] === m.name)));
for (const [name, tableName, expression, description, format] of measures) {
  meta.measures.push({ id: id('m'), workspaceId: wsId, name, tableName, expression, description, format, verified: true, createdAt: now });
}
fs.writeFileSync(metaPath, JSON.stringify(meta, null, 2));
console.log(`Glossary terms: ${glossary.length}, measures now: ${meta.measures.filter((m) => m.workspaceId === wsId).map((m) => m.name).join(', ')}`);
