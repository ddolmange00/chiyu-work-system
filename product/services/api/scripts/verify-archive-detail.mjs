process.env.APP_ENV = 'demo';

const { readFile } = await import('node:fs/promises');
const { resolve } = await import('node:path');
const XLSX = await import('xlsx');
const { buildApp } = await import('../src/app.ts');
const { pool } = await import('../src/db.ts');
const { parseLegacyWorkbook } = await import('../src/workbook.ts');

const app = buildApp();
const headers = { 'x-device-token': process.env.DEMO_DEVICE_TOKEN ?? 'chiyu-demo-owner-device-2026' };

try {
  const response = await app.inject({ method: 'GET', url: '/v1/archive?dataset=office&sourceType=office_case_record&limit=50', headers });
  if (response.statusCode !== 200) throw new Error(`ARCHIVE_API_FAILED:${response.statusCode}`);
  const archive = response.json();
  const casesResponse = await app.inject({ method: 'GET', url: '/v1/cases', headers });
  if (casesResponse.statusCode !== 200) throw new Error(`CASES_API_FAILED:${casesResponse.statusCode}`);
  const cases = casesResponse.json();
  const input = parseLegacyWorkbook(await readFile(resolve(process.cwd(), '../../../치유 로우데이터.xlsx')));
  const exportResponse = await app.inject({ method: 'GET', url: '/v1/exports?scope=cases&format=xlsx&q=', headers });
  if (exportResponse.statusCode !== 200) throw new Error(`EXPORT_API_FAILED:${exportResponse.statusCode}`);
  const exportPayload = exportResponse.json();
  const exportBook = XLSX.read(Buffer.from(exportPayload.base64, 'base64'), { type: 'buffer', cellDates: true });
  const inputHeaders = new Map();
  for (const row of input.rows) if (!inputHeaders.has(row.sheetName)) inputHeaders.set(row.sheetName, row.headers);
  const exportSheets = exportBook.SheetNames.map((name) => {
    const rows = XLSX.utils.sheet_to_json(exportBook.Sheets[name], { header: 1, defval: '' });
    const headers = (rows[0] ?? []).map((value) => String(value));
    const missingInputHeaders = (inputHeaders.get(name) ?? []).filter((header) => !headers.includes(header));
    return { name, rowCount: Math.max(0, rows.length - 1), headerCount: headers.length, missingInputHeaders };
  });
  const officeCaseItems = archive.items.filter((item) => item.source_type === 'office_case_record');
  const firstLinked = officeCaseItems.find((item) => item.case_id);
  const caseResponse = firstLinked ? await app.inject({ method: 'GET', url: `/v1/cases/${firstLinked.case_id}`, headers }) : null;
  const caseDetail = caseResponse?.statusCode === 200 ? caseResponse.json() : null;
  const sourceHeaderSamples = await pool.query(`select facts->>'source_sheet' sheet,
      jsonb_array_length(coalesce(facts->'source_headers','[]'::jsonb))::int header_count,
      (facts->'source_headers')->>0 first_header
    from case_record
    where facts->>'legacy_reference' is not null and facts->>'legacy_reference' not like '%-TEST-%'
    order by created_at limit 12`);
  const counts = await pool.query(`select
      count(*) filter(where c.closed_at is null and c.facts->>'legacy_reference' not like '%-TEST-%')::int active_source_cases,
      count(*) filter(where c.closed_at is null and c.facts->>'legacy_reference' like '%-TEST-%')::int active_fixture_cases,
      count(*) filter(where c.closed_at is not null and c.facts->>'legacy_reference' like '%-TEST-%')::int retired_fixture_cases,
      count(*) filter(where a.source_type='office_case_record' and c.facts->>'legacy_reference' not like '%-TEST-%')::int linked_source_archives,
      count(*) filter(where a.source_type='office_case_record' and (nullif(a.source_payload->>'why_win','') is not null or nullif(a.source_payload->>'why_lose','') is not null))::int archives_with_factors,
      count(*) filter(where a.source_type='office_case_record' and cardinality(a.legal_citations)>0)::int archives_with_legal
    from case_record c left join archive_item a on a.office_id=c.office_id and a.source_layer='office' and a.source_payload->>'case_id'=c.case_id::text`);
  console.log(JSON.stringify({
    archive: { statusCode: response.statusCode, officeCount: archive.datasets?.office, itemCount: archive.items.length, linkedItems: officeCaseItems.length, linkedItemHasCaseId: officeCaseItems.filter((item) => Boolean(item.case_id)).length, factorItems: officeCaseItems.filter((item) => Boolean(item.why_win || item.why_lose)).length, legalItems: officeCaseItems.filter((item) => item.legal_citations?.length > 0).length, statistics: { favorable: archive.statistics?.favorable, unfavorable: archive.statistics?.unfavorable, withReason: archive.facets?.summary?.with_reason, withLegal: archive.facets?.summary?.with_legal }, sourceItems: officeCaseItems.map((item) => ({ title: item.title, outcome: item.outcome, hasDecisionReason: Boolean(item.decision_reason), hasFavorableFactor: Boolean(item.why_win), hasUnfavorableFactor: Boolean(item.why_lose), legalCitationCount: item.legal_citations?.length ?? 0, hasCaseId: Boolean(item.case_id) })) },
    activeCases: { statusCode: casesResponse.statusCode, count: cases.items.length, fixtureRowsVisible: cases.items.filter((item) => String(item.title).includes('TEST')).length },
    export: { statusCode: exportResponse.statusCode, sheetNames: exportBook.SheetNames, inputHeaderCounts: Object.fromEntries([...inputHeaders.entries()].map(([sheet, headers]) => [sheet, headers.length])), sheets: exportSheets },
    linkedCaseDetail: { statusCode: caseResponse?.statusCode ?? null, customerPresent: Boolean(caseDetail?.display_name || caseDetail?.display_alias), customerIdPresent: Boolean(caseDetail?.customer_id), phonePresent: Boolean(caseDetail?.phone_display) },
    database: { ...counts.rows[0], sourceHeaderSamples: sourceHeaderSamples.rows }
  }, null, 2));
} finally {
  await app.close();
  await pool.end();
}
