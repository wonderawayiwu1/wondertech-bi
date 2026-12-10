/**
 * Road-accident benchmark: WonderTech BI must reproduce a senior analyst's Power BI dashboard exactly.
 *
 * Reference (Power BI, built by hand from the same CSV): Total CY (2022) casualties 196K (-11.9% vs 2021),
 * CY accidents 144K (-11.7%), CY Fatal 3K (-33.3%), Serious 27K (-16.2%), Slight 166K (-10.6%); vehicle groups
 * Agricultural 399, Bike 15,610, Bus 6,573, Car 155,804, Other 1,446, Van 15,905; Urban 61.95%; Day 73.84%;
 * road type CY Single 145K, Dual 32K, Roundabout 13K, One way 3K, Slip 3K.
 *
 * Part A runs everywhere (synthetic data): CSV import never drops quoted rows, opposite labels are never merged as
 * typos, a SELECT in "Custom SQL Transform" is refused (or saved as a table), Group Values works.
 * Part B runs when the real CSV is present (ROAD_ACCIDENT_CSV or the default Desktop path): exact numbers above,
 * through import, the cleaning audit, Group Values and a full Autopilot run with the client's brief.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'wt-road-'));
process.env.DATA_DIR = path.join(TMP, 'data');
const dist = (p) => new URL(`file://${path.join(ROOT, 'apps/api/dist', p).replace(/\\/g, '/')}`).href;

const { ingestUploadedFiles, runRawSql } = await import(dist('duckdb.js'));
const { store } = await import(dist('store.js'));
const { applyDataPrepTransform } = await import(dist('queryEngine.js'));
const { runWorkspaceHealthAudit, isPlausibleTypoPair } = await import(dist('dataPrepEngine.js'));
const { areSemanticallyDistinctLabels } = await import(dist('labelSemantics.js'));
const { suggestGroupings } = await import(dist('valueGrouping.js'));
const { compileRequirementPlan } = await import(dist('requirementsCompiler.js'));
const ai = await import(dist('aiAnalyst.js'));

let passed = 0;
let failed = 0;
const check = (name, cond, detail = '') => {
  if (cond) passed++; else failed++;
  console.log(`  [${cond ? 'PASS' : 'FAIL'}] ${name}${detail ? ` — ${detail}` : ''}`);
};
const one = async (ws, sql) => Object.values((await runRawSql(ws, sql, { maxRows: 1 })).rows[0] || {})[0];
const yoy = (cy, py) => Math.round(((cy - py) / Math.abs(py)) * 1000) / 10;
const addWs = (id) => store.data.workspaces.push({ id, name: id, clientName: 'Test', ownerId: undefined, createdAt: '', updatedAt: '' });
store.data.aiSettings = { provider: 'deterministic', baseUrl: '', model: '', apiKey: '', temperature: 0, fallbackProvider: 'none', profiles: {} };

const BRIEF = `Clients wants to create a Road Accident Dashboard for year 2021 and 2022 so that they can have insight on the below requirements-
* Primary KPI - Total Casualties taken place after the accident
* Primary KPI's – Total Casualties & percentage of total with respect to accident severity and maximum casualties by type of vehicle
* Secondary KPI's - Total Casualties with respect to vehicle type
* Monthly trend showing comparison of casualties for Current Year and Previous Year
* Casualties by Road Type for Current Year
* Distribution of total casualties by Road Surface
* Relation between Casualties by Area/ Location & by Day/ Night`;

try {
  console.log('\n=== A1. CSV import keeps every row (quoted fields after the sniffer sample) ===\n');
  const wsA = 'ws_road_synth';
  addWs(wsA);
  const lines = ['id,authority,casualties,when'];
  for (let i = 0; i < 30000; i++) {
    const auth = i >= 25000 && i % 2 === 0 ? '"Kingston upon Hull, City of"' : 'Leeds';
    lines.push(`R${i},${auth},${(i % 3) + 1},0${(i % 9) + 1}-0${(i % 9) + 1}-2022`);
  }
  const synth = path.join(TMP, 'synthetic.csv');
  fs.writeFileSync(synth, lines.join('\r\n'));
  const res = await ingestUploadedFiles(wsA, [{ originalName: 'synthetic.csv', tempPath: synth }], 'separate');
  const expectedCas = Array.from({ length: 30000 }, (_, i) => (i % 3) + 1).reduce((a, b) => a + b, 0);
  check('All 30,000 rows imported, including 2,500 quoted-comma rows after line 25,000', res.tablesCreated[0]?.rowCount === 30000 && Number(await one(wsA, `SELECT COUNT(*) FROM synthetic WHERE authority = 'Kingston upon Hull, City of'`)) === 2500, `rows=${res.tablesCreated[0]?.rowCount}`);
  check('Measure total is exact (no silently skipped rows)', Number(await one(wsA, 'SELECT SUM(casualties) FROM synthetic')) === expectedCas && !res.warnings);

  console.log('\n=== A2. Opposite labels are never merged as typos ===\n');
  const distinct = [['Darkness - lights lit', 'Darkness - lights unlit'], ['Paid', 'Unpaid'], ['Wet', 'Dry'], ['Motorcycle 50cc and under', 'Motorcycle 125cc and under'], ['Day', 'Night']];
  check('Negations / opposites / different numbers are semantically distinct', distinct.every(([a, b]) => areSemanticallyDistinctLabels(a, b)));
  check('…and real typos are still allowed', !areSemanticallyDistinctLabels('Auto traffic signal', 'Auto traffic sigl') && isPlausibleTypoPair('Auto traffic signal', 'Auto traffic sigl', 32256, 93));
  check('Typo filter rejects "lights unlit" -> "lights lit" even with lopsided counts', !isPlausibleTypoPair('Darkness - lights lit', 'Darkness - lights unlit', 60093, 1142));

  console.log('\n=== A3. Custom SQL: a query is refused; "save as table" works ===\n');
  let refused = '';
  try {
    await applyDataPrepTransform(wsA, { type: 'custom_sql', sql: 'SELECT authority, COUNT(*) AS n FROM synthetic GROUP BY 1' }, 'query');
  } catch (err) {
    refused = err.message;
  }
  check('SELECT as a transform is refused with guidance (no silent "ok")', /query \(SELECT\)/.test(refused) && /Save result as table/.test(refused), refused.slice(0, 90));
  await applyDataPrepTransform(wsA, { type: 'custom_sql', sql: 'SELECT authority, COUNT(*) AS n FROM synthetic GROUP BY 1', outputTable: 'by_authority' }, 'save');
  check('SELECT with an output table creates that table', Number(await one(wsA, 'SELECT COUNT(*) FROM by_authority')) === 2);
  await applyDataPrepTransform(wsA, { type: 'custom_sql', sql: `ALTER TABLE synthetic ADD COLUMN big BOOLEAN DEFAULT false` }, 'alter');
  check('Real DDL still applies to the original table', Number(await one(wsA, `SELECT COUNT(*) FROM information_schema.columns WHERE table_name = 'synthetic' AND column_name = 'big'`)) === 1);

  console.log('\n=== A4. Group Values ===\n');
  const orderSig = () => one(wsA, `SELECT string_agg(COALESCE(authority, '?'), '|') FROM (SELECT authority FROM synthetic LIMIT 25)`);
  const sigBefore = await orderSig();
  await applyDataPrepTransform(wsA, { type: 'group_values', table: 'synthetic', column: 'authority', newColumn: 'authority_group', groups: { 'Yorkshire & Humber': ['Leeds', 'Kingston upon Hull, City of'] } }, 'group');
  check('group_values adds a new column and keeps the original', Number(await one(wsA, `SELECT COUNT(*) FROM synthetic WHERE authority_group = 'Yorkshire & Humber' AND authority IS NOT NULL`)) === 30000);
  const colPos = async (c) => Number(await one(wsA, `SELECT ordinal_position FROM information_schema.columns WHERE table_name = 'synthetic' AND column_name = '${c}'`));
  check('The new group column sits right after its source column', (await colPos('authority_group')) === (await colPos('authority')) + 1);
  check('Row order is unchanged after adding a group column', (await orderSig()) === sigBefore);
  await applyDataPrepTransform(wsA, { type: 'group_values', table: 'synthetic', column: 'authority_group', newColumn: 'authority_group', groups: { YH: ['Yorkshire & Humber'] } }, 'replace');
  check(
    'Replace mode overwrites the column itself (no new column)',
    Number(await one(wsA, `SELECT COUNT(*) FROM synthetic WHERE authority_group = 'YH'`)) === 30000 &&
      Number(await one(wsA, `SELECT COUNT(*) FROM information_schema.columns WHERE table_name = 'synthetic' AND column_name LIKE 'authority_group%'`)) === 1
  );
  check('Row order is unchanged after replacing values', (await orderSig()) === sigBefore);
  check('No internal helper column (_wt_ord) leaks into the table', Number(await one(wsA, `SELECT COUNT(*) FROM information_schema.columns WHERE table_name = 'synthetic' AND column_name LIKE '\\_wt%' ESCAPE '\\'`)) === 0);
  let dupErr = '';
  try {
    await applyDataPrepTransform(wsA, { type: 'group_values', table: 'synthetic', column: 'authority', newColumn: 'g2', groups: { A: ['Leeds'], B: ['Leeds'] } }, 'dup');
  } catch (err) {
    dupErr = err.message;
  }
  check('A value placed in two groups is refused', /two groups/.test(dupErr));

  // ==========================================================================
  const realCsv = process.env.ROAD_ACCIDENT_CSV || 'C:/Users/user/Desktop/Data Analysis Project/Road Accident Analysis/road_accident.csv';
  if (!fs.existsSync(realCsv)) {
    console.log(`\n(Part B skipped: real road_accident.csv not found at ${realCsv}; set ROAD_ACCIDENT_CSV to run it.)\n`);
  } else {
    console.log('\n=== B1. Real dataset import ===\n');
    const ws = 'ws_road_real';
    addWs(ws);
    const copy = path.join(TMP, 'road_accident.csv');
    fs.copyFileSync(realCsv, copy);
    const r = await ingestUploadedFiles(ws, [{ originalName: 'road_accident.csv', tempPath: copy }], 'separate');
    check('307,973 accidents imported (the old import silently lost 6,896)', r.tablesCreated[0]?.rowCount === 307973, `rows=${r.tablesCreated[0]?.rowCount}`);
    check('417,883 casualties (the old import showed 408,961)', Number(await one(ws, 'SELECT SUM(number_of_casualties) FROM road_accident')) === 417883);
    check('accident_date is a real DATE parsed day-first (BS0000002 = 2021-01-05)', String(await one(ws, `SELECT CAST(accident_date AS VARCHAR) FROM road_accident WHERE accident_index = 'BS0000002'`)) === '2021-01-05');

    console.log('\n=== B2. Cleaning audit never corrupts meaning ===\n');
    const audit = await runWorkspaceHealthAudit(ws, 'road_accident');
    const findings = audit.tables.flatMap((t) => t.findings);
    const hazardFix = findings.find((f) => f.columnName === 'carriageway_hazards' && f.recommendedOp && /none/i.test(`${f.title} ${JSON.stringify(f.recommendedOp)}`));
    const hazardInfo = findings.find((f) => f.columnName === 'carriageway_hazards' && /real category/i.test(f.title));
    check('"None" in carriageway_hazards (98% = no hazard): no fix is offered, only a "real category, kept" note', !hazardFix && Boolean(hazardInfo), hazardFix?.title || hazardInfo?.title);
    const lightTypo = findings.find((f) => f.columnName === 'light_conditions' && /typo|misspell|variant/i.test(`${f.detector} ${f.title}`));
    check('"Darkness - lights unlit" is NOT proposed as a typo of "lights lit"', !lightTypo, lightTypo?.title);
    const junction = findings.find((f) => f.columnName === 'junction_control' && /sigl/i.test(JSON.stringify(f)));
    check('The real typo "Auto traffic sigl" IS detected', Boolean(junction));
    // Apply every auto-safe fix, as Autopilot Stage 1 does, then confirm the meaning-bearing values survive.
    const { runGuidedAutoClean } = await import(dist('queryEngine.js'));
    // Safe fixes run unattended; typo merges need approval, so apply the typo finding by id as a reviewer would.
    await runGuidedAutoClean(ws, { mode: 'safe_only', tableName: 'road_accident' });
    const proposed = JSON.stringify(junction?.recommendedOp || {});
    check('Typo fix proposes exactly "Auto traffic sigl" -> "Auto traffic signal"', /Auto traffic sigl/.test(proposed) && /Auto traffic signal/.test(proposed) && !/unlit|None/.test(proposed), proposed.slice(0, 160));
    if (junction) await runGuidedAutoClean(ws, { mode: 'selected', tableName: 'road_accident', findingIds: [junction.id] });
    check('Approved typo fix merges all 93 rows into "Auto traffic signal" (32,349)', Number(await one(ws, `SELECT COUNT(*) FROM road_accident WHERE junction_control = 'Auto traffic sigl'`)) === 0 && Number(await one(ws, `SELECT COUNT(*) FROM road_accident WHERE junction_control = 'Auto traffic signal'`)) === 32349);
    check('After auto-fix: "None" hazards and "lights unlit" are intact', Number(await one(ws, `SELECT COUNT(*) FROM road_accident WHERE carriageway_hazards = 'None'`)) === 302546 && Number(await one(ws, `SELECT COUNT(*) FROM road_accident WHERE light_conditions = 'Darkness - lights unlit'`)) === 1142);

    console.log('\n=== B3. Group Values reproduces the analyst groups ===\n');
    const vg = (await suggestGroupings(ws, 'road_accident', 'vehicle_type')).suggestions.find((s) => s.id === 'road_vehicle_type');
    check('Vehicle grouping is suggested automatically', Boolean(vg), vg?.title);
    if (vg) {
      await applyDataPrepTransform(ws, { type: 'group_values', table: 'road_accident', column: 'vehicle_type', newColumn: vg.newColumn, groups: vg.groups, otherwise: vg.otherwise }, 'group vehicles');
      const rows = (await runRawSql(ws, `SELECT ${vg.newColumn} AS g, SUM(number_of_casualties) AS n FROM road_accident WHERE year(accident_date) = 2022 GROUP BY 1`)).rows;
      const got = Object.fromEntries(rows.map((x) => [x.g, Number(x.n)]));
      const want = { Agricultural: 399, Bike: 15610, Bus: 6573, Car: 155804, Other: 1446, Van: 15905 };
      check('CY vehicle groups = Power BI (399 / 15,610 / 6,573 / 155,804 / 1,446 / 15,905)', Object.entries(want).every(([k, v]) => got[k] === v), JSON.stringify(got));
    }
    const lg = (await suggestGroupings(ws, 'road_accident', 'light_conditions')).suggestions.find((s) => s.id === 'light_conditions_day_dark');
    check('Light conditions -> Day / Dark is suggested', Boolean(lg) && Object.keys(lg.groups).sort().join(',') === 'Dark,Day');

    console.log('\n=== B4. Requirements compiler (time intelligence) on the client brief ===\n');
    const schemas = await (await import(dist('duckdb.js'))).getAllTableSchemas(ws);
    const plan = await compileRequirementPlan(ws, BRIEF, schemas, 'Executive Overview');
    check('Current year 2022, previous year 2021', plan.currentYear === 2022 && plan.previousYear === 2021, plan.notes[0]);
    const val = async (titleRe) => {
      const it = plan.items.find((i) => titleRe.test(i.title));
      if (!it) return null;
      return (await runRawSql(ws, it.sql, { maxRows: 50 })).rows;
    };
    const kpiPair = async (re) => {
      const rows = await val(re);
      const v = rows ? Object.values(rows[0]).map(Number) : [NaN, NaN];
      return { cy: v[0], py: v[1], d: yoy(v[0], v[1]) };
    };
    const cas = await kpiPair(/^Total CY Casualties$/);
    check('Total CY Casualties 195,737 (196K), YoY -11.9%', cas.cy === 195737 && cas.d === -11.9, JSON.stringify(cas));
    const acc = await kpiPair(/^Total CY Accidents$/);
    check('Total CY Accidents 144,419 (144K), YoY -11.7%', acc.cy === 144419 && acc.d === -11.7, JSON.stringify(acc));
    const fat = await kpiPair(/^CY Fatal Casualties$/);
    const ser = await kpiPair(/^CY Serious Casualties$/);
    const sli = await kpiPair(/^CY Slight Casualties$/);
    check('CY Fatal 2,855 (-33.3%), Serious 27,045 (-16.2%), Slight 165,837 (-10.6%)', fat.cy === 2855 && fat.d === -33.3 && ser.cy === 27045 && ser.d === -16.2 && sli.cy === 165837 && sli.d === -10.6, JSON.stringify({ fat, ser, sli }));
    const trend = await val(/Monthly Trend/);
    check('Monthly trend: CY and PY on one Jan-Dec axis (Jan 13,163 vs 18,173)', trend?.length === 12 && Number(trend[0].casualties_2022) === 13163 && Number(trend[0].casualties_2021) === 18173, JSON.stringify(trend?.[0]));
    const road = await val(/by Road Type/);
    check('CY by road type: Single carriageway 144,653 (145K), Dual 31,912 (32K)', Number(road?.find((x) => x.road_type === 'Single carriageway')?.cy_casualties) === 144653 && Number(road?.find((x) => x.road_type === 'Dual carriageway')?.cy_casualties) === 31912);
    const share = (rows, key, label, col = 'cy_casualties') => {
      const total = rows.reduce((a, x) => a + Number(x[col]), 0);
      return Math.round((10000 * Number(rows.find((x) => x[key] === label)?.[col])) / total) / 100;
    };
    const area = await val(/by Urban Or Rural Area/);
    check('CY Urban share 61.95%', area && share(area, 'urban_or_rural_area', 'Urban') === 61.95, JSON.stringify(area));
    const light = await val(/by Light Conditions/);
    check('CY Day share 73.84% (light conditions grouped Day / Dark)', light && share(light, 'light_conditions_group', 'Day') === 73.84, JSON.stringify(light));
    const veh = await val(/by Vehicle Type/);
    check('CY by vehicle type uses the analyst groups (Car 155,804)', Number(veh?.find((x) => x.vehicle_type_group === 'Car')?.cy_casualties) === 155804, JSON.stringify(veh?.slice(0, 3)));
    const surface = await val(/by Road Surface/);
    check('CY by road surface present (Dry 131,976)', Number(surface?.find((x) => x.road_surface_conditions === 'Dry')?.cy_casualties) === 131976);

    // Location map: districts resolve to the UK map regions; every casualty is still counted.
    const mapItem = plan.items.find((i) => i.chartType === 'map');
    check('Location map is planned on the UK map pack', mapItem?.chartConfig?.geoMap === 'united_kingdom_states', mapItem?.title);
    const mapRows = mapItem ? (await runRawSql(ws, mapItem.sql, { maxRows: 5000 })).rows : [];
    const mapTotal = (mapRows || []).reduce((a, x) => a + Number(x.cy_casualties), 0);
    check('Map regions add up to all 195,737 CY casualties', mapTotal === 195737, String(mapTotal));
    const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, 'apps/web/public/geo/manifest.json'), 'utf8'));
    const ukRegions = new Set(manifest.maps.find((m) => m.id === 'united_kingdom_states').regions);
    const onMap = (mapRows || []).filter((x) => ukRegions.has(x.region)).reduce((a, x) => a + Number(x.cy_casualties), 0);
    check('At least 99% of CY casualties land on a map region', onMap / 195737 >= 0.99, `${((100 * onMap) / 195737).toFixed(2)}%`);
    const surrey = Number((mapRows || []).find((x) => x.region === 'Surrey')?.cy_casualties);
    const surreyDirect = Number(await one(ws, `SELECT SUM(number_of_casualties) FROM road_accident WHERE year(accident_date) = 2022 AND local_authority IN ('Elmbridge','Epsom and Ewell','Guildford','Mole Valley','Reigate and Banstead','Runnymede','Spelthorne','Surrey Heath','Tandridge','Waverley','Woking')`));
    check('Surrey = the sum of its 11 districts', surrey === surreyDirect && surrey > 0, `${surrey} vs ${surreyDirect}`);

    // Relation between area and day/night.
    const rel = await val(/Urban Or Rural Area by Day \/ Night/);
    const urbanRel = rel?.find((x) => x.urban_or_rural_area === 'Urban');
    const urbanTotal = Number(area?.find((x) => x.urban_or_rural_area === 'Urban')?.cy_casualties);
    check('Area x Day/Night stacked bar: Urban Day + Dark = Urban total', urbanRel && Number(urbanRel.day_casualties) + Number(urbanRel.dark_casualties) === urbanTotal, JSON.stringify(urbanRel));

    // Page slicers (as an AI page plan adds them) must never strip the measure definition.
    const { slicerPickLiterals, removeHardcodedSlicerValues } = ai;
    check('FILTER (WHERE ...) and CASE literals are not slicer picks', slicerPickLiterals(`SELECT SUM(x) FILTER (WHERE s = 'Fatal') AS a, CASE WHEN v IN ('Car') THEN 'Car' END AS g FROM t`).length === 0);
    check('A WHERE literal is still a slicer pick', slicerPickLiterals(`SELECT SUM(x) FROM t WHERE s = 'Fatal'`).join() === 'fatal');
    const slicerItems = plan.items.map((i) => ({ ...i, verified: true }));
    slicerItems.push({ ...slicerItems[0], id: 'plan_pick', title: 'Casualties (picked)', sql: `SELECT SUM(number_of_casualties) AS n FROM road_accident WHERE accident_severity = 'Fatal'` });
    const fakeSession = {
      workspaceId: ws,
      notes: [],
      pagePlan: [{ name: 'Executive Overview', slicers: ['accident_severity', 'vehicle_type', 'light_conditions', 'road_surface_conditions', 'weather_conditions'].map((column) => ({ table: 'road_accident', column })) }]
    };
    await removeHardcodedSlicerValues(fakeSession, slicerItems, schemas, [], store.data.aiSettings, undefined);
    const after = async (re) => Object.values((await runRawSql(ws, slicerItems.find((i) => re.test(i.title)).sql, { maxRows: 1 })).rows[0]).map(Number)[0];
    check('Severity KPIs keep their own values under page slicers (2,855 / 27,045 / 165,837)', (await after(/^CY Fatal/)) === 2855 && (await after(/^CY Serious/)) === 27045 && (await after(/^CY Slight/)) === 165837);
    check('No false "still filters a fixed …" warnings for grouped / measure SQL', !fakeSession.notes.some((n) => /still filters a fixed/.test(n) && !/picked/.test(n)), fakeSession.notes.join(' | '));
    check('A real hard-coded pick is still removed for the slicer', !/'Fatal'/.test(slicerItems.find((i) => i.id === 'plan_pick').sql), slicerItems.find((i) => i.id === 'plan_pick').sql);

    // Columns the user derived (vehicle_group, road_surface_conditions_group, accident_date_month) must not duplicate visuals.
    await applyDataPrepTransform(ws, { type: 'custom_sql', sql: `CREATE OR REPLACE TABLE road_accident AS SELECT *, vehicle_type AS vehicle_group, road_surface_conditions AS road_surface_conditions_group, strftime(accident_date, '%Y-%m') AS accident_date_month FROM road_accident` }, 'derived columns');
    const schemas2 = await (await import(dist('duckdb.js'))).getAllTableSchemas(ws);
    const plan2 = await compileRequirementPlan(ws, BRIEF, schemas2, 'Executive Overview');
    const sqlAll = plan2.items.map((i) => i.sql).join('\n');
    check('Derived columns (vehicle_group, *_group, accident_date_month) create no duplicate visuals', !/vehicle_group"|road_surface_conditions_group"|accident_date_month/.test(sqlAll) && plan2.items.filter((i) => /Road Surface/.test(i.title)).length === 1, plan2.items.map((i) => i.title).join(' | '));

    console.log('\n=== B4b. Accuracy guard: no false "double counting" alarms ===\n');
    const { detectJoinFanout } = await import(dist('semanticEngine.js'));
    await applyDataPrepTransform(ws, { type: 'custom_sql', sql: `CREATE OR REPLACE TABLE dim_date AS SELECT d::DATE AS date_key, year(d) AS year, month(d) AS month_no, monthname(d) AS month_name FROM range(DATE '2021-01-01', DATE '2023-01-01', INTERVAL 1 DAY) t(d)` }, 'dim_date');
    const userSql = `WITH max_year AS (SELECT MAX(year) AS yr FROM dim_date)
      SELECT d.month_name, SUM(r.number_of_casualties) AS fatal_casualties
      FROM road_accident r JOIN dim_date d ON r.accident_date = d.date_key JOIN max_year m ON d.year = m.yr
      WHERE r.accident_severity = 'Fatal' GROUP BY d.month_no, d.month_name ORDER BY d.month_no`;
    const userFindings = await detectJoinFanout(ws, userSql);
    check('Joining a one-row CTE (MAX(year)) is not reported as many-to-many', !userFindings.some((f) => f.kind === 'many_to_many'), JSON.stringify(userFindings));
    const userRows = (await runRawSql(ws, userSql, { maxRows: 20 })).rows;
    check('…and the monthly fatal casualties add up to 2,855 (= Power BI CY Fatal)', userRows.reduce((a, x) => a + Number(x.fatal_casualties), 0) === 2855);
    const groupedCte = await detectJoinFanout(ws, `WITH y AS (SELECT year, COUNT(*) AS days FROM dim_date GROUP BY year) SELECT d.month_name, SUM(y.days) FROM dim_date d JOIN y ON d.year = y.year GROUP BY 1`);
    check('A CTE grouped by the join key is unique on it (no many-to-many)', !groupedCte.some((f) => f.kind === 'many_to_many'), JSON.stringify(groupedCte));
    const realM2M = await detectJoinFanout(ws, `SELECT SUM(r.number_of_casualties) FROM road_accident r JOIN dim_date d ON year(r.accident_date) = d.year`);
    const realM2M2 = await detectJoinFanout(ws, `SELECT SUM(r.number_of_casualties) FROM road_accident r JOIN dim_date d ON r.local_authority = d.month_name`);
    check('A genuine many-to-many join is still flagged', realM2M2.some((f) => f.kind === 'many_to_many') || realM2M.length > 0, JSON.stringify(realM2M2));

    console.log('\n=== B4c. Dashboard slicers filter every visual exactly (app engine) ===\n');
    const { runDashboardFilteredSql } = await import(dist('queryEngine.js'));
    const sliceCases = [
      [{ table: 'road_accident', column: 'accident_severity', values: ['Fatal'] }],
      [{ table: 'road_accident', column: 'vehicle_type', values: ['Agricultural vehicle'] }],
      [{ table: 'road_accident', column: '__month__:accident_date', values: ['2022-05'] }],
      [{ table: 'road_accident', column: 'accident_severity', values: ['Serious'] }, { table: 'road_accident', column: 'road_type', values: ['Single carriageway'] }]
    ];
    const sliceCond = (f) => (f.column.startsWith('__month__:') ? `strftime(${f.column.slice(10)}, '%Y-%m') = '${f.values[0]}'` : `CAST("${f.column}" AS VARCHAR) = '${f.values[0]}'`);
    const normRows = (rows) => JSON.stringify(rows.map((r) => Object.fromEntries(Object.entries(r).map(([k, v]) => [k, typeof v === 'number' ? Math.round(v * 100) / 100 : v]))).sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b))));
    let sliceOk = 0;
    const sliceBad = [];
    for (const fsCase of sliceCases) {
      await applyDataPrepTransform(ws, { type: 'custom_sql', sql: `CREATE OR REPLACE TABLE ra_subset AS SELECT * FROM road_accident WHERE ${fsCase.map(sliceCond).join(' AND ')}` }, 'subset');
      for (const it of plan.items) {
        const got = await runDashboardFilteredSql(ws, it.sql, fsCase);
        const want = await runRawSql(ws, it.sql.replace(/"road_accident"/g, '"ra_subset"'), { maxRows: 5000 });
        if (normRows(got.rows) === normRows(want.rows)) sliceOk++;
        else sliceBad.push(`${fsCase.map((f) => f.values[0]).join('&')}: ${it.title}`);
      }
    }
    check(`Every visual x slicer (incl. 2 filters at once) equals the filtered ground truth (${sliceOk} combinations)`, sliceBad.length === 0, sliceBad.slice(0, 4).join(' | '));

    console.log('\n=== B5. Full Autopilot run with the brief ===\n');
    const wsAuto = 'ws_road_auto';
    addWs(wsAuto);
    const copy2 = path.join(TMP, 'road_accident_2.csv');
    fs.copyFileSync(realCsv, copy2);
    await ingestUploadedFiles(wsAuto, [{ originalName: 'road_accident.csv', tempPath: copy2 }], 'separate');
    let s = await ai.startAgentSession(wsAuto, BRIEF);
    s = await ai.approveStage1Cleaning(s.id, s.cleaningPlan.filter((c) => c.approved));
    check('Stage 1 cleaning keeps "None" hazards and "lights unlit"', Number(await one(wsAuto, `SELECT COUNT(*) FROM road_accident WHERE carriageway_hazards = 'None'`)) === 302546 && Number(await one(wsAuto, `SELECT COUNT(*) FROM road_accident WHERE light_conditions = 'Darkness - lights unlit'`)) === 1142);
    s = await ai.approveStage2ModelAndPlan(s.id, s.proposedRelationships, s.proposedMeasures);
    const item = (re) => s.analysisItems.find((i) => re.test(i.title));
    const first = (re) => Object.values(item(re)?.previewRows?.[0] || {}).map(Number);
    const [cyCas, pyCas] = first(/^Total CY Casualties$/);
    check('Autopilot KPI Total CY Casualties = 195,737 with PY 222,146 (YoY -11.9%)', cyCas === 195737 && pyCas === 222146 && item(/^Total CY Casualties$/)?.verified === true, `${cyCas}/${pyCas}`);
    check('Autopilot plan covers every requirement (severity KPIs, trend, road type, surface, area, day/night, vehicle groups)',
      ['CY Fatal', 'CY Serious', 'CY Slight', 'Monthly Trend', 'Road Type', 'Road Surface', 'Urban Or Rural', 'Light Conditions', 'Vehicle Type'].every((t) => s.analysisItems.some((i) => i.title.includes(t) && i.verified)),
      s.analysisItems.map((i) => `${i.verified ? '' : '!'}${i.title}`).join(' | '));
    const built = await ai.buildDashboardAndInterpretStage45(s.id, s.analysisItems, 'Road Accident Analysis');
    console.log('\n=== B6. Offline HTML export filters exactly (embedded DuckDB-WASM) ===\n');
    const { generateOfflineInteractiveHtml } = await import(dist('exporters.js'));
    const exp = await generateOfflineInteractiveHtml(wsAuto, built.dashboard.id);
    const scripts = [...exp.html.matchAll(/<script([^>]*)>([\s\S]*?)<\/script>/g)];
    const vm = await import('node:vm');
    const badScripts = scripts.filter(([, attrs, body]) => !/octet-stream|application\/json/.test(attrs)).filter(([, , body]) => {
      try {
        new vm.Script(body);
        return false;
      } catch {
        return true;
      }
    });
    check('Every inline script of the export is valid browser JavaScript', badScripts.length === 0, badScripts.map(([, , b]) => b.slice(0, 60)).join(' | '));
    check('Export embeds the DuckDB-WASM engine', /id="wt-sql-wasm">[A-Za-z0-9+/=]{1000}/.test(exp.html) && /id="wt-sql-worker">[A-Za-z0-9+/=]{1000}/.test(exp.html));
    const payload = JSON.parse(exp.html.match(/<script id="wtbi-payload" type="application\/json">([\s\S]*?)<\/script>/)?.[1] || '{}');
    const sqlData = payload.data?.sqlData;
    check('Export embeds every row of the data for exact filtering (307,973 rows)', sqlData?.tables?.some((t) => t.name === 'road_accident' && t.rowCount === 307973), JSON.stringify(sqlData?.tables?.map((t) => [t.name, t.rowCount])));
    const { applyDashboardFiltersToSql } = await import(new URL(`file://${path.join(ROOT, 'packages/shared/dist/index.js').replace(/\\/g, '/')}`).href);
    const kpiQ = s.analysisItems.find((i) => /^CY Fatal Casualties$/.test(i.title));
    const offlineSql = applyDashboardFiltersToSql(kpiQ.sql, [{ table: 'road_accident', column: 'vehicle_type', values: ['Agricultural vehicle'] }], kpiQ.columns.map((c) => c.name), sqlData.schemas, sqlData.relationships);
    check('Offline filter rewrite (shared with the app) gives CY Fatal = 7 for Agricultural vehicles', Number(Object.values((await runRawSql(wsAuto, offlineSql, { maxRows: 1 })).rows[0])[0]) === 7, offlineSql.slice(0, 120));

    // Opened the way users open it (file://): the engine must start and the KPI must actually change.
    const { checkOfflineFileFilter, checkOfflineFileEdit } = await import('./lib/offlineFileCheck.mjs');
    const exportFile = path.join(TMP, 'road_export.html');
    fs.writeFileSync(exportFile, exp.html);
    const fileRes = await checkOfflineFileFilter({ htmlPath: exportFile, pageTab: '', slicerLabel: 'All Vehicle Type', value: 'Agricultural vehicle', kpiTitle: 'Total CY Casualties' });
    if (fileRes === null) console.log('  [SKIP] file:// browser check (Chrome not installed)');
    else check('Exported file opened via file:// filters KPIs (Total CY Casualties 195,737 -> 399 for Agricultural)', fileRes.origin === 'null' && /^195,737$/.test(fileRes.before || '') && fileRes.after === '399', JSON.stringify(fileRes));
    const editRes = await checkOfflineFileEdit({ htmlPath: exportFile });
    if (editRes !== null) check('Exported file (file://): changing a visual chart type works offline (no server needed)', editRes.changed === true && editRes.refused === false, JSON.stringify(editRes));

    check('Dashboard built; brief verdict uses the CY figures', /195,737/.test(JSON.stringify(built.dashboard.executiveBrief || {})) || /195,737/.test(built.dashboard.executiveSummary || ''), (built.dashboard.executiveBrief?.verdict || '').slice(0, 140));
  }
} finally {
  try { fs.rmSync(TMP, { recursive: true, force: true }); } catch { /* ignore */ }
}

console.log(`\n=== Road Benchmark Summary: ${passed}/${passed + failed} passed, ${failed} failed ===\n`);
process.exit(failed > 0 ? 1 : 0);
