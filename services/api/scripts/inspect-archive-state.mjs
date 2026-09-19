import { readdir, readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';

process.env.APP_ENV = 'test';

const { parseLegacyWorkbook } = await import('../src/workbook.ts');
const { pool } = await import('../src/db.ts');

const workspaceRoot = resolve(process.cwd(), '../../../');
const workbookPath = join(workspaceRoot, '치유 로우데이터.xlsx');
const backupDirectory = join(workspaceRoot, 'product', 'backups');

const summarizeWorkbook = async (filePath) => {
  const parsed = parseLegacyWorkbook(await readFile(filePath));
  return { filePath, rows: parsed.rows.length, sheets: parsed.sheetSummary };
};

try {
  const backups = (await readdir(backupDirectory))
    .filter((name) => /^치유 로우데이터_원본_\d+\.xlsx$/.test(name))
    .sort()
    .reverse();
  const latestBackup = backups[0] ? join(backupDirectory, backups[0]) : null;
  const batches = await pool.query(`
    select batch_id,filename,status,total_rows,ready_rows,invalid_rows,created_at,committed_at
    from import_batch order by created_at desc limit 12
  `);
  const syntheticCases = await pool.query(`
    select c.case_id,c.customer_id,c.title,c.closed_at,c.facts->>'legacy_reference' legacy_reference,
      c.facts->>'source_sheet' source_sheet,a.archive_id,a.outcome,a.decision_reason,a.legal_citations,
      a.source_payload->>'why_win' why_win,a.source_payload->>'why_lose' why_lose
    from case_record c
    left join archive_item a on a.source_type='office_case_record'
      and a.source_payload->>'case_id'=c.case_id::text
    where c.facts->>'legacy_reference' like '%-TEST-%'
    order by legacy_reference
  `);
  const nonLegacyCases = await pool.query(`
    select c.case_id,c.title,c.stage,c.closed_at,c.created_at,c.facts->>'source_sheet' source_sheet,a.archive_id,a.source_type
    from case_record c
    left join archive_item a on a.source_layer='office' and a.source_payload->>'case_id'=c.case_id::text
    where c.facts->>'legacy_reference' is null
    order by c.created_at
  `);
  const importCounts = await pool.query(`
    select b.filename,ir.state,ir.archive_projection_status,count(*)::int count
    from import_batch b join import_row ir on ir.batch_id=b.batch_id
    group by b.filename,ir.state,ir.archive_projection_status
    order by max(b.created_at) desc,b.filename,ir.state
  `);
  console.log(JSON.stringify({
    workbooks: {
      current: await summarizeWorkbook(workbookPath),
      latestBackup: latestBackup ? await summarizeWorkbook(latestBackup) : null
    },
    batches: batches.rows,
    importCounts: importCounts.rows,
    nonLegacyCases: nonLegacyCases.rows,
    syntheticCases: syntheticCases.rows.map((row) => ({
      ...row,
      hasDecisionReason: Boolean(row.decision_reason),
      legalCitationCount: Array.isArray(row.legal_citations) ? row.legal_citations.length : 0,
      hasFavorableFactors: Boolean(row.why_win),
      hasUnfavorableFactors: Boolean(row.why_lose)
    }))
  }, null, 2));
} finally {
  await pool.end();
}
