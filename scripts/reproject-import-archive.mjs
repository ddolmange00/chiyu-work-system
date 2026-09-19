import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const productRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const inheritedEnv = new Set(Object.keys(process.env));
const parseEnvFile = (filename) => {
  if (!existsSync(filename)) return {};
  return Object.fromEntries(String(readFileSync(filename, 'utf8')).split(/\r?\n/).flatMap((line) => {
    const match = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/);
    if (!match) return [];
    const value = match[2].replace(/^(['"])(.*)\1$/, '$2');
    return [[match[1], value]];
  }));
};
const fileEnv = { ...parseEnvFile(path.join(productRoot, '.env.demo')), ...parseEnvFile(path.join(productRoot, '.runtime', 'secrets.env')) };
for (const [key, value] of Object.entries(fileEnv)) if (!inheritedEnv.has(key)) process.env[key] = value;

const { decryptField } = await import('../packages/security/src/index.ts');
const { pool, withContext } = await import('../services/api/src/db.ts');
const { config } = await import('../services/api/src/config.ts');
const { prepareCaseArchiveProjection, projectCaseSubmissionToArchive } = await import('../services/api/src/archiveProjection.ts');
const { writeAudit } = await import('../services/api/src/utils.ts');

const argument = (name) => {
  const index = process.argv.indexOf(name);
  return index >= 0 ? process.argv[index + 1] : undefined;
};

const batchId = argument('--batch-id');
const apply = process.argv.includes('--apply');
if (!batchId) throw new Error('BATCH_ID_REQUIRED: use --batch-id <uuid>');
if (!/^[0-9a-f-]{36}$/i.test(batchId)) throw new Error('BATCH_ID_INVALID');

const decryptJson = (value, aad) => JSON.parse(decryptField(config.aLayerKey, value, aad));

async function ownerIdentity(officeId) {
  const result = await pool.query(`select a.actor_id,d.device_id,a.display_name,d.name,d.network_zone
    from actor a join device d on d.actor_id=a.actor_id and d.office_id=a.office_id
    where a.office_id=$1 and a.role='owner' and a.active=true and d.status='active'
    order by d.last_seen_at desc nulls last limit 1`, [officeId]);
  if (!result.rowCount) throw new Error('ACTIVE_OWNER_DEVICE_NOT_FOUND');
  const row = result.rows[0];
  return { officeId, actorId: row.actor_id, deviceId: row.device_id, role: 'owner', displayName: row.display_name, deviceName: row.name, networkZone: row.network_zone };
}

async function batchInfo() {
  const result = await pool.query(`select batch_id,office_id,filename,status,mapping_profile,total_rows,ready_rows,invalid_rows
    from import_batch where batch_id=$1`, [batchId]);
  if (!result.rowCount) throw new Error('IMPORT_BATCH_NOT_FOUND');
  const batch = result.rows[0];
  if (batch.mapping_profile !== 'chiyu-legacy-7sheet-v1') throw new Error('ONLY_LEGACY_XLSX_BATCH_SUPPORTED');
  return batch;
}

async function loadRows(client) {
  const result = await client.query(`select ir.row_id,ir.office_id,ir.row_number,ir.sheet_name,ir.normalized_payload_enc,ir.created_case_id,ir.archive_projection_status,
      c.case_id,c.disease_id,c.facts,
      s.submission_id,s.schema_id,s.schema_version,s.payload_enc,
      f.definition
    from import_row ir
    join case_record c on c.case_id=ir.created_case_id and c.office_id=ir.office_id
    left join lateral (
      select submission_id,schema_id,schema_version,payload_enc
      from case_form_submission
      where case_id=ir.created_case_id and idempotency_key=('import-form:'||ir.row_id::text)
      order by created_at desc limit 1
    ) s on true
    left join form_schema f on f.office_id=ir.office_id and f.schema_id=s.schema_id and f.version=s.schema_version
    where ir.batch_id=$1 and ir.state='committed'
    order by ir.sheet_name,ir.row_number`, [batchId]);
  return result.rows;
}

function projectionInput(identity, row, legacy, values) {
  return {
    identity,
    caseRow: { case_id: row.case_id, disease_id: row.disease_id, facts: row.facts ?? {} },
    values,
    schemaId: row.schema_id,
    schemaVersion: Number(row.schema_version),
    submissionId: row.submission_id
  };
}

function summarize(statuses) {
  return statuses.reduce((result, status) => ({ ...result, [status]: (result[status] ?? 0) + 1 }), {});
}

const batch = await batchInfo();
const identity = await ownerIdentity(batch.office_id);

if (!apply) {
  const result = await withContext(identity, async (client) => {
    const rows = await loadRows(client);
    const statuses = [];
    for (const row of rows) {
      const legacy = decryptJson(row.normalized_payload_enc, `${identity.officeId}|import_row|normalized|${row.row_id}`);
      if (!row.submission_id || !row.definition) {
        statuses.push('no_form');
        continue;
      }
      const values = decryptJson(row.payload_enc, `${identity.officeId}|case_form_submission|payload|${row.submission_id}`);
      const plan = prepareCaseArchiveProjection(projectionInput(identity, row, legacy, values));
      statuses.push(plan.status === 'ready' ? 'review_pending' : plan.status);
    }
    return { mode: 'dry-run', batchId, filename: batch.filename, status: batch.status, rows: rows.length, statuses: summarize(statuses) };
  });
  console.log(JSON.stringify(result, null, 2));
  await pool.end();
} else {
  const result = await withContext(identity, async (client) => {
    const rows = await loadRows(client);
    const statuses = [];
    for (const row of rows) {
      const legacy = decryptJson(row.normalized_payload_enc, `${identity.officeId}|import_row|normalized|${row.row_id}`);
      const legacyHeaders = Array.isArray(legacy.headers) ? legacy.headers.filter((header) => typeof header === 'string' && header.trim()) : (legacy.columns ?? []).map((column) => column.header).filter(Boolean);
      const storedHeaders = Array.isArray(row.facts?.source_headers) ? row.facts.source_headers.filter((header) => typeof header === 'string' && header.trim()) : [];
      const headers = [...new Set([...storedHeaders, ...legacyHeaders])];
      await client.query(`update case_record set facts=coalesce(facts,'{}'::jsonb)||$1::jsonb where case_id=$2`, [JSON.stringify({ source_sheet: legacy.sheetName, legacy_reference: legacy.caseReference, source_headers: headers }), row.case_id]);
      if (!row.submission_id || !row.definition) {
        statuses.push('no_form');
        await client.query(`update import_row set archive_projection_status='no_form',archive_id=null where row_id=$1`, [row.row_id]);
        continue;
      }
      const values = decryptJson(row.payload_enc, `${identity.officeId}|case_form_submission|payload|${row.submission_id}`);
      const projection = await projectCaseSubmissionToArchive(client, projectionInput(identity, row, legacy, values));
      statuses.push(projection.status);
      const archiveId = projection.status === 'review_pending' ? projection.item.archive_id : null;
      await client.query(`update import_row set archive_projection_status=$1,archive_id=$2 where row_id=$3`, [projection.status, archiveId, row.row_id]);
      if (projection.status === 'review_pending' && row.archive_projection_status !== 'review_pending') await writeAudit(client, identity, `reproject:${batchId}`, 'archive.office.project', 'archive_item', archiveId, `import:${row.row_id}`);
    }
    return { mode: 'apply', batchId, filename: batch.filename, status: batch.status, rows: rows.length, statuses: summarize(statuses) };
  });
  console.log(JSON.stringify(result, null, 2));
  await pool.end();
}
