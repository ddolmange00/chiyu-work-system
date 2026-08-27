import { resolve } from 'node:path';

process.env.APP_ENV = 'test';

const { readFile } = await import('node:fs/promises');
const XLSX = await import('xlsx');
const { buildApp } = await import('../src/app.ts');
const { parseLegacyWorkbook } = await import('../src/workbook.ts');
const { pool } = await import('../src/db.ts');

const filename = '치유 로우데이터_판례검증용_20260824.xlsx';
const bytes = await readFile(resolve(process.cwd(), '../../../치유 로우데이터.xlsx'));
const parsed = parseLegacyWorkbook(bytes);
const app = buildApp();

try {
  const headers = { 'x-device-token': process.env.DEMO_DEVICE_TOKEN ?? 'chiyu-demo-owner-device-2026' };
  const archiveResponse = await app.inject({
    method: 'GET',
    url: '/v1/archive?dataset=office&sourceType=office_case_record&limit=50',
    headers
  });
  const archive = archiveResponse.json();
  const fixtureArchive = await pool.query(`
    select a.source_id,a.title,a.outcome,a.body_part,a.occupation,a.content_status,a.reviewed,
      c.facts->>'legacy_reference' legacy_reference,c.facts->>'source_sheet' source_sheet
    from archive_item a
    join case_record c on c.case_id=(a.source_payload->>'case_id')::uuid
    where a.source_type='office_case_record'
      and c.facts->>'legacy_reference' like '%-TEST-%'
    order by legacy_reference
  `);
  const importRows = await pool.query(`
    select ir.state,ir.archive_projection_status,count(*)::int count
    from import_row ir
    join import_batch ib on ib.batch_id=ir.batch_id
    where ib.filename=$1
    group by ir.state,ir.archive_projection_status
    order by ir.state
  `, [filename]);
  const exportResponse = await app.inject({ method: 'GET', url: '/v1/exports?scope=cases&format=xlsx&q=', headers });
  const exportPayload = exportResponse.json();
  const exportBook = XLSX.read(Buffer.from(exportPayload.base64, 'base64'), { type: 'buffer', cellDates: true });
  const inputHeaders = new Map();
  for (const row of parsed.rows) if (!inputHeaders.has(row.sheetName)) inputHeaders.set(row.sheetName, row.headers);
  const exportedSheets = exportBook.SheetNames.map((name) => {
    const rows = XLSX.utils.sheet_to_json(exportBook.Sheets[name], { header: 1, defval: '' });
    const headers = (rows[0] ?? []).map((value) => String(value));
    const fixtureRows = rows.slice(1).filter((row) => row.some((value) => String(value).includes('-TEST-')));
    const missingHeaders = (inputHeaders.get(name) ?? []).filter((header) => !headers.includes(header));
    return { name, rowCount: Math.max(0, rows.length - 1), headerCount: headers.length, missingInputHeaders: missingHeaders, fixtureRowCount: fixtureRows.length };
  });

  console.log(JSON.stringify({
    input: { rows: parsed.rows.length, sheets: parsed.sheetSummary },
    archive: { statusCode: archiveResponse.statusCode, officeDatasetCount: archive.datasets?.office, fixtureRows: fixtureArchive.rows },
    importRows: importRows.rows,
    export: { statusCode: exportResponse.statusCode, filename: exportPayload.filename, size: exportPayload.size, sheets: exportedSheets }
  }, null, 2));
} finally {
  await app.close();
  await pool.end();
}
