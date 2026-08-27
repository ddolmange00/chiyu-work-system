import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const productRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const workspaceRoot = path.resolve(productRoot, '..');
const { parseLegacyWorkbook } = await import('../services/api/src/workbook.ts');
const { pool } = await import('../services/api/src/db.ts');
const { writeAudit } = await import('../services/api/src/utils.ts');

const parsed = parseLegacyWorkbook(await readFile(path.join(workspaceRoot, '치유 로우데이터.xlsx')));
const headersBySheet = new Map(parsed.rows.map((row) => [row.sheetName, row.headers]));

try {
  const owner = await pool.query(`select a.actor_id,d.device_id,a.display_name,d.name,d.network_zone,a.office_id
    from actor a join device d on d.actor_id=a.actor_id and d.office_id=a.office_id
    where a.role='owner' and a.active=true and d.status='active'
    order by d.last_seen_at desc nulls last limit 1`);
  if (!owner.rowCount) throw new Error('ACTIVE_OWNER_DEVICE_NOT_FOUND');
  const ownerRow = owner.rows[0];
  const identity = { officeId: ownerRow.office_id, actorId: ownerRow.actor_id, deviceId: ownerRow.device_id, role: 'owner', displayName: ownerRow.display_name, deviceName: ownerRow.name, networkZone: ownerRow.network_zone };
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const targets = await client.query(`select case_id,facts->>'source_sheet' source_sheet,facts->>'legacy_reference' legacy_reference
      from case_record where office_id=$1 and facts->>'legacy_reference' is not null and facts->>'legacy_reference' not like '%-TEST-%'
      order by created_at`, [identity.officeId]);
    if (targets.rowCount !== parsed.rows.length) throw new Error(`SOURCE_CASE_COUNT_MISMATCH:${targets.rowCount}:${parsed.rows.length}`);
    const repairedSheets = new Set();
    for (const row of targets.rows) {
      const headers = headersBySheet.get(row.source_sheet);
      if (!headers?.length) throw new Error(`SOURCE_SHEET_HEADERS_NOT_FOUND:${row.source_sheet}`);
      await client.query(`update case_record set facts=coalesce(facts,'{}'::jsonb)||$1::jsonb where case_id=$2`, [JSON.stringify({ source_headers: headers }), row.case_id]);
      repairedSheets.add(row.source_sheet);
      await writeAudit(client, identity, 'repair-import-source-headers', 'import.headers.repair', 'case_record', row.case_id, `source_sheet:${row.source_sheet}`);
    }
    await client.query('COMMIT');
    console.log(JSON.stringify({ repairedCases: targets.rowCount, repairedSheets: [...repairedSheets].sort(), headerCounts: Object.fromEntries([...headersBySheet.entries()].map(([sheet, headers]) => [sheet, headers.length])) }, null, 2));
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
} finally {
  await pool.end();
}
