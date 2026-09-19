process.env.APP_ENV = 'demo';

const { readFile } = await import('node:fs/promises');
const { resolve } = await import('node:path');
const XLSX = await import('xlsx');
const { buildApp } = await import('../src/app.ts');
const { pool } = await import('../src/db.ts');

const filename = '치유 로우데이터_판례검증용_50건_20260824.xlsx';
const fixtureReferences = [
  ...Array.from({ length: 10 }, (_, index) => `N-TEST-${String(index + 1).padStart(2, '0')}`),
  ...Array.from({ length: 25 }, (_, index) => `G-TEST-${String(index + 1).padStart(2, '0')}`),
  ...Array.from({ length: 15 }, (_, index) => `K-TEST-${String(index + 1).padStart(2, '0')}`)
];
const workbookPath = resolve(process.cwd(), '../../../치유 로우데이터.xlsx');
const bytes = await readFile(workbookPath);
const app = buildApp();
const headers = {
  'x-device-token': process.env.DEMO_DEVICE_TOKEN ?? 'chiyu-demo-owner-device-2026',
  'content-type': 'application/json'
};

const failIfNot = (response, expected, label) => {
  if (response.statusCode !== expected) throw new Error(`${label}:${response.statusCode}:${response.body.slice(0, 500)}`);
};

try {
  const stageResponse = await app.inject({
    method: 'POST',
    url: '/v1/imports/stage',
    headers,
    payload: { filename, contentBase64: bytes.toString('base64') }
  });
  failIfNot(stageResponse, 201, 'IMPORT_STAGE_FAILED');
  const staged = stageResponse.json();
  const batchId = staged.batch_id ?? staged.batchId;
  if (!batchId) throw new Error('IMPORT_BATCH_ID_MISSING');

  let committed = null;
  if (staged.status !== 'committed') {
    const commitResponse = await app.inject({
      method: 'POST',
      url: `/v1/imports/${batchId}/commit`,
      headers: { ...headers, 'idempotency-key': `archive-fixture-commit-50-20260824-v1` },
      payload: {}
    });
    failIfNot(commitResponse, 200, 'IMPORT_COMMIT_FAILED');
    committed = commitResponse.json();
  }

  const importRows = await pool.query(`
    select b.batch_id,b.status,b.total_rows,b.ready_rows,b.invalid_rows,
      ir.sheet_name,ir.row_number,ir.state,ir.archive_projection_status,
      c.facts->>'legacy_reference' legacy_reference
    from import_batch b
    join import_row ir on ir.batch_id=b.batch_id
    left join case_record c on c.case_id=ir.created_case_id
    where b.batch_id=$1
    order by ir.sheet_name,ir.row_number
  `, [batchId]);

  const archiveRows = await pool.query(`
    select c.facts->>'legacy_reference' legacy_reference,c.facts->>'source_sheet' source_sheet,
      a.archive_id,a.outcome,a.decision_reason,a.legal_citations,
      a.source_payload->>'case_id' case_id,
      a.source_payload->>'why_win' why_win,a.source_payload->>'why_lose' why_lose
    from case_record c
    join archive_item a on a.source_layer='office' and a.source_type='office_case_record'
      and a.source_payload->>'case_id'=c.case_id::text
    where c.facts->>'legacy_reference'=any($1::text[])
    order by c.facts->>'legacy_reference'
  `, [fixtureReferences]);

  const archiveResponse = await app.inject({ method: 'GET', url: '/v1/archive?dataset=office&limit=50', headers });
  failIfNot(archiveResponse, 200, 'ARCHIVE_API_FAILED');
  const archive = archiveResponse.json();

  const caseId = archiveRows.rows[0]?.case_id;
  const caseResponse = caseId ? await app.inject({ method: 'GET', url: `/v1/cases/${caseId}`, headers }) : null;
  if (caseResponse && caseResponse.statusCode !== 200) throw new Error(`CASE_DETAIL_FAILED:${caseResponse.statusCode}`);
  const caseDetail = caseResponse?.json();

  const exportResponse = await app.inject({ method: 'GET', url: '/v1/exports?scope=cases&format=xlsx&q=', headers });
  failIfNot(exportResponse, 200, 'CASE_EXPORT_FAILED');
  const exportPayload = exportResponse.json();
  const exportBook = XLSX.read(Buffer.from(exportPayload.base64, 'base64'), { type: 'buffer', cellDates: true });
  const exportedReferences = exportBook.SheetNames.flatMap((sheetName) => {
    const rows = XLSX.utils.sheet_to_json(exportBook.Sheets[sheetName], { header: 1, defval: '' });
    return rows.flat().map((value) => String(value)).filter((value) => fixtureReferences.includes(value));
  });

  const importSummary = importRows.rows.reduce((summary, row) => {
    const key = `${row.state}:${row.archive_projection_status}`;
    summary[key] = (summary[key] ?? 0) + 1;
    return summary;
  }, {});
  const outcomeSummary = archiveRows.rows.reduce((summary, row) => {
    summary[row.outcome] = (summary[row.outcome] ?? 0) + 1;
    return summary;
  }, {});
  const archiveQuality = {
    fixtureCount: archiveRows.rowCount,
    withDecisionReason: archiveRows.rows.filter((row) => Boolean(row.decision_reason)).length,
    withFavorableFactor: archiveRows.rows.filter((row) => Boolean(row.why_win)).length,
    withUnfavorableFactor: archiveRows.rows.filter((row) => Boolean(row.why_lose)).length,
    withLegalCitation: archiveRows.rows.filter((row) => row.legal_citations?.length > 0).length,
    linkedWithCaseId: archiveRows.rows.filter((row) => Boolean(row.case_id)).length,
    outcomeSummary,
    referenceSample: [archiveRows.rows[0]?.legacy_reference, archiveRows.rows.at(-1)?.legacy_reference]
  };
  console.log(JSON.stringify({
    workbook: { path: workbookPath, bytes: bytes.length },
    stage: { status: staged.status, duplicate: Boolean(staged.duplicate), batchId, totalRows: staged.total_rows, readyRows: staged.ready_rows, invalidRows: staged.invalid_rows },
    commit: committed ? { createdCases: committed.createdCases, createdCustomers: committed.createdCustomers, archiveProjection: committed.archiveProjection } : { reusedCommittedBatch: true },
    importRows: { count: importRows.rowCount, summary: importSummary },
    archive: {
      apiStatus: archiveResponse.statusCode,
      officeDatasetCount: archive.datasets?.office,
      ...archiveQuality
    },
    linkedCaseDetail: {
      status: caseResponse?.statusCode ?? null,
      customerPresent: Boolean(caseDetail?.display_name || caseDetail?.display_alias),
      customerIdPresent: Boolean(caseDetail?.customer_id),
      phonePresent: Boolean(caseDetail?.phone_display)
    },
    export: { status: exportResponse.statusCode, sheets: exportBook.SheetNames, fixtureReferenceCount: new Set(exportedReferences).size }
  }, null, 2));
} finally {
  await app.close();
  await pool.end();
}
