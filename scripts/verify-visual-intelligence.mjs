/**
 * WonderTech BI — Visual Intelligence, Asset Library, Theme Engine &
 * Unified Offline Export Verification Suite
 */
import fs from 'node:fs';
import path from 'node:path';
import ExcelJS from 'exceljs';
import * as XLSXNamespace from 'xlsx';
const XLSX = XLSXNamespace.default || XLSXNamespace;
import {
  BUILT_IN_THEMES,
  DASHBOARD_TEMPLATES,
  SEMANTIC_ICON_REGISTRY,
  renderInlineIconSvg,
  resolveSemanticIconId
} from '../packages/shared/dist/index.js';
import { executeStatement } from '../apps/api/dist/duckdb.js';
import { getWorkspaceDbPath, store } from '../apps/api/dist/store.js';
import {
  deleteCustomWorkspaceAsset,
  ensureVisualAssetLibrary,
  getAssetDataUri,
  readVisualAssetBuffer,
  searchVisualAssets,
  uploadCustomWorkspaceAsset
} from '../apps/api/dist/visualAssetService.js';
import {
  applyVisualDesignPrompt,
  listThemes,
  recommendVisualDesignForWorkspace,
  saveCustomTheme
} from '../apps/api/dist/visualIntelligenceEngine.js';
import {
  exportOfflineHtmlZipPackage,
  exportThemedOfflineHtml,
  exportVisualStyledExcel
} from '../apps/api/dist/visualExportEngine.js';

let passed = 0;
let failed = 0;
const check = (label, cond, detail = '') => {
  if (cond) {
    console.log(`  [PASS] ${label}${detail ? ` — ${detail}` : ''}`);
    passed++;
  } else {
    console.error(`  [FAIL] ${label}${detail ? ` — ${detail}` : ''}`);
    failed++;
  }
};

const wsId = `ws_test_vis_${Date.now()}`;
const otherWsId = `ws_test_vis_other_${Date.now()}`;
const tempDashId = `dash_vis_${Date.now()}`;
const tempQId = `q_vis_${Date.now()}`;

try {
  console.log('\n=== 1. Centralized Asset Library, Manifest & License Verification ===\n');
  const platformAssets = ensureVisualAssetLibrary();
  check('Platform asset library initialized with >= 15 curated local assets', platformAssets.length >= 15, `count=${platformAssets.length}`);
  const allExistOnDisk = platformAssets.every((a) => Boolean(readVisualAssetBuffer(a.id)));
  check('Every registered platform asset physically exists on disk and is readable', allExistOnDisk);
  check('Every platform asset records license and altText metadata', platformAssets.every((a) => Boolean(a.license && a.altText)));
  check('Manifest and LICENSES.md files exist',
    fs.existsSync(path.resolve('apps/api/assets/visual-library/manifest/assets.json')) &&
    fs.existsSync(path.resolve('apps/api/assets/visual-library/manifest/licenses.json')) &&
    fs.existsSync(path.resolve('apps/api/assets/visual-library/LICENSES.md'))
  );
  check('Search by category="transportation" returns road-safety cover',
    searchVisualAssets({ category: 'transportation', role: 'dashboard-cover' }).some((a) => a.id === 'cover-transportation-road-safety')
  );
  check('Missing asset ID returns null safely', getAssetDataUri('nonexistent-asset-999') === null);

  console.log('\n=== 2. Secure Custom Workspace Uploads, SVG Sanitization & Isolation ===\n');
  // A real 1x1 PNG. (Phase 2: uploads now parse the image header for true dimensions and refuse files whose
  // dimensions cannot be read, so the old 12-byte signature-only fake is rightly rejected.)
  const pngBuf = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');
  const uploadedPng = uploadCustomWorkspaceAsset(wsId, { name: 'Org Logo', originalFilename: 'logo.png', buffer: pngBuf });
  check('Valid PNG upload succeeds, records its real 1x1 dimensions and is readable in owner workspace',
    Boolean(readVisualAssetBuffer(uploadedPng.id, wsId)) && uploadedPng.width === 1 && uploadedPng.height === 1, `${uploadedPng.width}x${uploadedPng.height}`);
  check('Other workspace CANNOT read owner workspace custom asset (strict isolation)', readVisualAssetBuffer(uploadedPng.id, otherWsId) === null);

  // Malicious SVG sanitization
  const dirtySvg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"><script>steal()</script><rect width="10" height="10"/></svg>', 'utf-8');
  const uploadedSvg = uploadCustomWorkspaceAsset(wsId, { name: 'Clean SVG', originalFilename: 'bad.svg', buffer: dirtySvg });
  const cleanSvgText = readVisualAssetBuffer(uploadedSvg.id, wsId)?.buffer.toString('utf-8') || '';
  check('Uploaded SVG strips <script> and onload event handlers cleanly',
    !cleanSvgText.includes('<script') && !cleanSvgText.includes('onload=') && cleanSvgText.includes('<rect')
  );

  // Reject spoofed non-image file
  let spoofRejected = false;
  try {
    uploadCustomWorkspaceAsset(wsId, { name: 'Spoof', originalFilename: 'fake.png', buffer: Buffer.from('MZ executable content') });
  } catch {
    spoofRejected = true;
  }
  check('Rejects spoofed file with invalid magic-byte signature', spoofRejected);
  check('Built-in platform asset cannot be deleted by workspace', deleteCustomWorkspaceAsset(wsId, 'cover-finance-banking') === false);
  check('Custom workspace asset deletes cleanly', deleteCustomWorkspaceAsset(wsId, uploadedPng.id) === true && deleteCustomWorkspaceAsset(wsId, uploadedSvg.id) === true);

  console.log('\n=== 3. Semantic Icon Registry & 8-Theme Engine ===\n');
  check('8 built-in enterprise themes & 12 industry templates registered', BUILT_IN_THEMES.length === 8 && DASHBOARD_TEMPLATES.length === 12);
  check('Semantic icon registry maps analytical concepts accurately',
    resolveSemanticIconId('total_revenue') === 'revenue' &&
    resolveSemanticIconId('vehicle_accidents') === 'accidents' &&
    resolveSemanticIconId('patient_admissions') === 'patients' &&
    resolveSemanticIconId('crop_yield') === 'crops' &&
    resolveSemanticIconId('population_census') === 'population' &&
    SEMANTIC_ICON_REGISTRY.length >= 25
  );
  const svgOut = renderInlineIconSvg('vehicles', '#F59E0B', 20);
  check('renderInlineIconSvg produces valid standalone inline SVG', svgOut.startsWith('<svg') && svgOut.includes('#F59E0B') && svgOut.endsWith('</svg>'));

  const customTheme = saveCustomTheme(wsId, { ...BUILT_IN_THEMES[0], name: 'Acme Custom Dark' });
  check('Custom workspace theme persists and is isolated from other workspaces',
    listThemes(wsId).some((t) => t.id === customTheme.id) && !listThemes(otherWsId).some((t) => t.id === customTheme.id)
  );

  console.log('\n=== 4. AI Contextual Visual Intelligence (Schema-Driven, Not Filename-Only) ===\n');
  await executeStatement(
    wsId,
    `CREATE TABLE data_final (accident_id INTEGER, vehicle_type VARCHAR, road_surface VARCHAR, speed_limit INTEGER, fatalities INTEGER);
     INSERT INTO data_final VALUES (1, 'Car', 'Wet', 60, 1), (2, 'Truck', 'Dry', 80, 0), (3, 'Motorcycle', 'Dry', 50, 2);

     CREATE TABLE sheet1 (patient_id INTEGER, diagnosis VARCHAR, ward VARCHAR, icu_days INTEGER);
     INSERT INTO sheet1 VALUES (1, 'Flu', 'General', 0), (2, 'Cardiac', 'ICU', 4);

     CREATE TABLE bank_ledger (loan_id INTEGER, credit_score INTEGER, interest_rate DOUBLE, npl_ratio DOUBLE, deposit DOUBLE);
     INSERT INTO bank_ledger VALUES (1, 740, 5.2, 0.02, 50000);

     CREATE TABLE farm_data (farm_id INTEGER, crop_type VARCHAR, hectares DOUBLE, harvest_yield DOUBLE, irrigation VARCHAR);
     INSERT INTO farm_data VALUES (1, 'Maize', 12.5, 45.0, 'Drip');

     CREATE TABLE gov_stats (census_year INTEGER, constituency VARCHAR, population INTEGER, literacy_rate DOUBLE);
     INSERT INTO gov_stats VALUES (2025, 'Central', 450000, 91.2);

     CREATE TABLE misc_xyz (col_a VARCHAR, col_b INTEGER);
     INSERT INTO misc_xyz VALUES ('x', 1);`
  );

  const recTransport = await recommendVisualDesignForWorkspace(wsId, { tableNames: ['data_final'] });
  check('Recognizes transportation/road-safety from generic filename "data_final"',
    recTransport.domain === 'transportation' &&
    recTransport.recommendedThemeId === 'transportation-intelligence' &&
    recTransport.coverAsset?.id === 'cover-transportation-road-safety'
  );

  const recHealth = await recommendVisualDesignForWorkspace(wsId, { tableNames: ['sheet1'] });
  check('Recognizes healthcare from generic filename "sheet1"',
    recHealth.domain === 'healthcare' && recHealth.recommendedThemeId === 'healthcare-analytics'
  );

  const recFinance = await recommendVisualDesignForWorkspace(wsId, { tableNames: ['bank_ledger'] });
  check('Recognizes finance/banking context', recFinance.domain === 'finance' && recFinance.recommendedThemeId === 'financial-intelligence');

  const recAgri = await recommendVisualDesignForWorkspace(wsId, { tableNames: ['farm_data'] });
  check('Recognizes agriculture context', recAgri.domain === 'agriculture' && recAgri.recommendedThemeId === 'agriculture-earth');

  const recGov = await recommendVisualDesignForWorkspace(wsId, { tableNames: ['gov_stats'] });
  check('Recognizes government/census context', recGov.domain === 'government' && recGov.recommendedThemeId === 'public-sector');

  const recFallback = await recommendVisualDesignForWorkspace(wsId, { tableNames: ['misc_xyz'] });
  check('Falls back cleanly to "general" on unknown schema', recFallback.domain === 'general');

  const styledPrompt = applyVisualDesignPrompt(wsId, recTransport.suggestedDesignConfig, 'Make it suitable for printing and reduce decorative imagery');
  check('Natural-language styling command updates design config safely',
    styledPrompt.config.themeId === 'corporate-light' && styledPrompt.config.showDecorativeImagery === false
  );

  console.log('\n=== 5. Unified Offline Exports (Single-File HTML, ZIP Package, Print/PDF, Excel) ===\n');
  store.data.questions.unshift({
    id: tempQId,
    workspaceId: wsId,
    collectionName: 'Road Safety',
    name: 'Fatalities by Vehicle Type',
    mode: 'sql',
    sql: 'SELECT vehicle_type, SUM(fatalities) AS total_fatalities FROM data_final GROUP BY vehicle_type ORDER BY total_fatalities DESC',
    chartConfig: { chartType: 'bar', xField: 'vehicle_type', yFields: ['total_fatalities'] },
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString()
  });
  store.data.dashboards.unshift({
    id: tempDashId,
    workspaceId: wsId,
    collectionName: 'Road Safety',
    name: 'National Road Safety Command Report',
    palette: 'midnight',
    designConfig: recTransport.suggestedDesignConfig,
    executiveSummary: 'Verified road safety telemetry across 3 vehicle classes.',
    pages: [{ id: 'p1', name: 'Overview', cards: [{ id: 'c1', questionId: tempQId, x: 0, y: 0, w: 6, h: 4 }] }],
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString()
  });

  const htmlExp = await exportThemedOfflineHtml(tempDashId, { printMode: false });
  check('Single-file offline HTML embeds base64 cover image, inline SVG icon, and local ECharts',
    htmlExp.html.includes('data:image/svg+xml;base64,') &&
    htmlExp.html.includes('<svg xmlns="http://www.w3.org/2000/svg"') &&
    htmlExp.html.includes('National Road Safety Command Report') &&
    htmlExp.html.includes('Motorcycle') &&
    htmlExp.sizeBytes > 10000
  );
  check('Single-file offline HTML has ZERO external CDN/remote URL dependencies',
    !/https?:\/\/(cdn|unpkg|jsdelivr|fonts\.googleapis)/i.test(htmlExp.html)
  );

  const pdfHtmlExp = await exportThemedOfflineHtml(tempDashId, { printMode: true, orientation: 'portrait' });
  check('Print/PDF HTML mode includes @page portrait rules and auto-print trigger',
    pdfHtmlExp.html.includes('@page { size: A4 portrait;') && pdfHtmlExp.html.includes('"printMode":true')
  );

  const zipExp = await exportOfflineHtmlZipPackage(tempDashId);
  check('Offline ZIP package has valid PKZIP magic signature and required offline files',
    zipExp.buffer[0] === 0x50 &&
    zipExp.buffer[1] === 0x4b &&
    zipExp.buffer[2] === 0x03 &&
    zipExp.buffer[3] === 0x04 &&
    zipExp.files.includes('wondertech-report/index.html') &&
    zipExp.files.includes('wondertech-report/css/report.css') &&
    zipExp.files.includes('wondertech-report/js/echarts.min.js') &&
    zipExp.files.some((f) => f.startsWith('wondertech-report/assets/images/'))
  );

  const xlsxExp = await exportVisualStyledExcel(tempDashId);
  const parsedWb = XLSX.read(xlsxExp.buffer, { type: 'buffer' });
  const dataSheet = XLSX.utils.sheet_to_json(parsedWb.Sheets[parsedWb.SheetNames[1]]);
  check('Styled Excel workbook opens cleanly with Executive Summary + Data sheets and preserves numeric values',
    parsedWb.SheetNames.includes('Executive Summary') &&
    parsedWb.SheetNames.length >= 2 &&
    typeof dataSheet[0]?.total_fatalities === 'number' &&
    dataSheet[0].total_fatalities === 2
  );

  console.log('\n=== 6. Theme / Design Injection Hardening (Phase 2) ===\n');
  const XSS = '</style><script>alert(1)</script>';
  const rejects = (fn) => { try { fn(); return false; } catch { return true; } };
  check('Custom theme with a CSS/HTML injection color is rejected',
    rejects(() => saveCustomTheme(wsId, { ...BUILT_IN_THEMES[0], name: 'Evil', colors: { ...BUILT_IN_THEMES[0].colors, primary: `red;}${XSS}` } })));
  check('Custom theme with an injection font family is rejected',
    rejects(() => saveCustomTheme(wsId, { ...BUILT_IN_THEMES[0], name: 'Evil', typography: { ...BUILT_IN_THEMES[0].typography, fontFamily: `Inter;}${XSS}` } })));
  check('Custom theme with a remote url() shadow or bad radius is rejected',
    rejects(() => saveCustomTheme(wsId, { ...BUILT_IN_THEMES[0], name: 'Evil', shadow: 'url(https://evil.example/t.png)' })) &&
    rejects(() => saveCustomTheme(wsId, { ...BUILT_IN_THEMES[0], name: 'Evil', radius: { card: '1px;}body{display:none', button: '4px' } })));
  const editedTheme = saveCustomTheme(wsId, { ...customTheme, name: 'Acme Custom Dark v2' });
  check('Editing a custom theme keeps its id and validated values',
    editedTheme.id === customTheme.id && listThemes(wsId).filter((t) => t.id === customTheme.id).length === 1 && editedTheme.name === 'Acme Custom Dark v2');

  // A legacy theme stored before validation existed, plus a malicious design config written straight to the store.
  const legacyThemeId = `theme_legacy_${Date.now()}`;
  store.data.customThemes.unshift({
    ...BUILT_IN_THEMES[0], id: legacyThemeId, name: 'Legacy', isCustom: true, workspaceId: wsId,
    colors: { ...BUILT_IN_THEMES[0].colors, primary: `red;}${XSS}`, background: 'url(https://evil.example/bg)' },
    typography: { ...BUILT_IN_THEMES[0].typography, headingFont: `x;}${XSS}` },
    shadow: `0 0 1px red;}${XSS}`, chartPalette: [`#fff${XSS}`]
  });
  const evilDash = store.data.dashboards.find((d) => d.id === tempDashId);
  const savedDesign = evilDash.designConfig;
  evilDash.designConfig = { ...savedDesign, themeId: legacyThemeId, customColors: { accent: `blue;}${XSS}` }, coverHeightPx: `10;}${XSS}`, coverOpacity: `1;}${XSS}` };
  const evilHtml = (await exportThemedOfflineHtml(tempDashId, { printMode: false })).html;
  check('Export neutralizes legacy malicious themes and design configs (no injected markup, no remote url)',
    !evilHtml.includes('alert(1)') && !evilHtml.includes('evil.example') && evilHtml.includes(BUILT_IN_THEMES[0].colors.primary) && evilHtml.includes('height: 160px'));
  evilDash.designConfig = savedDesign;
  store.data.customThemes = store.data.customThemes.filter((t) => t.id !== legacyThemeId);

  console.log('\n=== 7. Export Fidelity: No Silent Truncation, Real Dates, Empty Results (Phase 2) ===\n');
  await executeStatement(wsId, `CREATE TABLE big_series AS SELECT i AS id, DATE '2024-01-01' + CAST(i AS INTEGER) AS day, TIMESTAMP '2024-01-01 06:30:00' + to_hours(CAST(i AS INTEGER)) AS ts, i * 1.5 AS amount FROM range(0, 1000) t(i)`);
  const extraQs = [
    { id: `${tempQId}_tbl`, name: 'All Rows Table', sql: 'SELECT id, day, ts, amount FROM big_series ORDER BY id', chartConfig: { chartType: 'table' } },
    { id: `${tempQId}_line`, name: 'Daily Amount', sql: 'SELECT day, amount FROM big_series ORDER BY day', chartConfig: { chartType: 'line', xField: 'day', yFields: ['amount'] } },
    { id: `${tempQId}_empty`, name: 'Empty Result', sql: 'SELECT id, day, amount FROM big_series WHERE id < 0', chartConfig: { chartType: 'table' } },
    { id: `${tempQId}_err`, name: 'Broken Query', sql: 'SELECT missing_col FROM big_series', chartConfig: { chartType: 'bar' } },
    { id: `${tempQId}_txt`, name: 'Tricky Values', sql: `SELECT '=HYPERLINK(\"http://evil.example\",\"x\")' AS formula_like, 12345678901234567::BIGINT AS big_id, [1, 2] AS list_val, NULL::VARCHAR AS empty_val`, chartConfig: { chartType: 'table' } }
  ];
  for (const q of extraQs) {
    store.data.questions.unshift({ ...q, workspaceId: wsId, collectionName: 'Fidelity', mode: 'sql', createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() });
  }
  evilDash.pages[0].cards.push(...extraQs.map((q, i) => ({ id: `cx${i}`, questionId: q.id, x: 0, y: 4 + i * 4, w: 6, h: 4 })));

  const fidHtml = (await exportThemedOfflineHtml(tempDashId, { printMode: false })).html;
  check('HTML table that shows 25 rows says "Showing 25 of 1,000 rows"', fidHtml.includes('Showing 25 of 1,000 rows'));
  check('HTML chart that plots 200 rows says "Showing 200 of 1,000 rows"', fidHtml.includes('Showing 200 of 1,000 rows'));
  check('HTML visual whose query fails says so instead of rendering an empty chart', fidHtml.includes('could not be computed at export time'));

  const fidWb = XLSX.read((await exportVisualStyledExcel(tempDashId)).buffer, { type: 'buffer', cellNF: true });
  const summary = XLSX.utils.sheet_to_json(fidWb.Sheets['Executive Summary'], { header: 1 });
  const sumRow = (title) => summary.find((r) => r[0] === title) || [];
  const tblSheet = fidWb.Sheets['All Rows Table'];
  const tblRows = XLSX.utils.sheet_to_json(tblSheet);
  check('Excel data sheet holds every row (1,000), not the first 500', tblRows.length === 1000 && tblRows[999]?.id === 999, `rows=${tblRows.length}`);
  check('Excel summary reports true row count, rows exported and completeness',
    sumRow('All Rows Table')[2] === 1000 && sumRow('All Rows Table')[3] === 1000 && sumRow('All Rows Table')[4] === 'Yes', JSON.stringify(sumRow('All Rows Table')));
  const dayCell = tblSheet.B2;
  const tsCell = tblSheet.C2;
  check('Excel DATE column is a real Excel date (serial 45292 = 2024-01-01, yyyy-mm-dd format)',
    dayCell?.t === 'n' && dayCell.v === 45292 && dayCell.z === 'yyyy-mm-dd', JSON.stringify(dayCell));
  check('Excel TIMESTAMP column keeps the time of day (06:30 = .2708333)',
    tsCell?.t === 'n' && Math.abs(tsCell.v - (45292 + 6.5 / 24)) < 1e-6 && /hh:mm/.test(tsCell.z || ''), JSON.stringify(tsCell));
  check('Excel numeric column stays numeric', typeof tblRows[3]?.amount === 'number' && tblRows[3].amount === 4.5);
  const emptyHeader = XLSX.utils.sheet_to_json(fidWb.Sheets['Empty Result'], { header: 1 })[0] || [];
  check('Excel sheet for an empty result still has its column headers', emptyHeader.join(',') === 'id,day,amount', emptyHeader.join(','));
  check('Excel summary flags the broken visual as an error, not as complete', String(sumRow('Broken Query')[4]).startsWith('ERROR'));

  // Read the same workbook back with exceljs to check real styling (SheetJS CE cannot read styles).
  const logoPng = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');
  const logoAsset = uploadCustomWorkspaceAsset(wsId, { name: 'Excel Logo', originalFilename: 'excel-logo.png', buffer: logoPng });
  const designBefore = evilDash.designConfig;
  evilDash.designConfig = { ...designBefore, organizationBranding: { ...(designBefore.organizationBranding || {}), logoAssetId: logoAsset.id } };
  const styledBuf = (await exportVisualStyledExcel(tempDashId)).buffer;
  evilDash.designConfig = designBefore;
  deleteCustomWorkspaceAsset(wsId, logoAsset.id);
  const xwb = new ExcelJS.Workbook();
  await xwb.xlsx.load(styledBuf);
  const themePrimary = listThemes(wsId).find((t) => t.id === designBefore.themeId).colors.primary.replace('#', '').toUpperCase();
  const xsum = xwb.getWorksheet('Executive Summary');
  const xtbl = xwb.getWorksheet('All Rows Table');
  const hdr = xtbl.getRow(1).getCell(1);
  check('Excel data headers use the dashboard theme color as a solid fill with bold text',
    hdr.fill?.fgColor?.argb?.toUpperCase() === `FF${themePrimary}` && hdr.font?.bold === true, `${hdr.fill?.fgColor?.argb} vs FF${themePrimary}`);
  check('Excel data sheets freeze the header row and have an autofilter over all rows',
    xtbl.views?.[0]?.state === 'frozen' && xtbl.views[0].ySplit === 1 && Boolean(xtbl.autoFilter), JSON.stringify({ v: xtbl.views?.[0], f: xtbl.autoFilter }));
  check('Excel decimal column has a #,##0.00 number format and dates keep yyyy-mm-dd',
    xtbl.getRow(2).getCell(4).numFmt === '#,##0.00' && xtbl.getRow(2).getCell(2).numFmt === 'yyyy-mm-dd');
  check('Excel summary embeds the organization PNG logo as a real image', xsum.getImages().length === 1 && xwb.model.media?.some((m) => m.extension === 'png'), `images=${xsum.getImages().length}`);
  const statusCell = (title) => { let found; xsum.eachRow((row) => { if (row.getCell(1).value === title) found = row.getCell(5); }); return found; };
  check('Excel summary colors completeness: complete = green, error = red',
    statusCell('All Rows Table')?.fill?.fgColor?.argb === 'FFDCFCE7' && statusCell('Broken Query')?.fill?.fgColor?.argb === 'FFFDE2E2');
  let mismatches = 0;
  for (let i = 0; i < 1000; i++) {
    const row = xtbl.getRow(i + 2);
    const day = row.getCell(2).value;
    const expectDay = Date.UTC(2024, 0, 1) + i * 86400000;
    if (row.getCell(1).value !== i || row.getCell(4).value !== i * 1.5 || !(day instanceof Date) || day.getTime() !== expectDay) mismatches++;
  }
  check('Excel table matches the source cell for cell (1,000 rows: id, date, amount)', mismatches === 0, `mismatches=${mismatches}`);
  const xtricky = xwb.getWorksheet('Tricky Values');
  const f = xtricky.getRow(2).getCell(1);
  check('Excel writes formula-looking text as plain text (no formula injection)', f.type === ExcelJS.ValueType.String && !f.formula && String(f.value).startsWith('=HYPERLINK'));
  check('Excel keeps a BIGINT beyond 2^53 exactly (as text) and lists as text, nulls as empty',
    xtricky.getRow(2).getCell(2).value === '12345678901234567' && String(xtricky.getRow(2).getCell(3).value).replace(/\s/g, '') === '[1,2]' && xtricky.getRow(2).getCell(4).value === null,
    JSON.stringify(xtricky.getRow(2).values));

  evilDash.pages[0].cards = evilDash.pages[0].cards.filter((c) => !c.id.startsWith('cx'));
  store.data.questions = store.data.questions.filter((q) => !extraQs.some((x) => x.id === q.id));

  console.log(`\n=== Visual Intelligence Summary: ${passed}/${passed + failed} passed, ${failed} failed ===\n`);
} finally {
  store.data.customThemes = (store.data.customThemes || []).filter((t) => t.workspaceId !== wsId);
  store.data.customVisualAssets = (store.data.customVisualAssets || []).filter((a) => a.workspaceId !== wsId);
  store.data.dashboards = store.data.dashboards.filter((d) => d.id !== tempDashId);
  store.data.questions = store.data.questions.filter((q) => !String(q.id).startsWith(tempQId));
  store.save();
  const dbPath = getWorkspaceDbPath(wsId);
  for (const p of [dbPath, `${dbPath}.wal`]) {
    try { if (fs.existsSync(p)) fs.unlinkSync(p); } catch { /* ignore */ }
  }
}
process.exit(failed > 0 ? 1 : 0);
