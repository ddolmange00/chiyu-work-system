import { pool } from '../src/db.ts';
import { writeAudit } from '../src/utils.ts';

const expectedBatchId = 'b4bed6ad-b305-42d8-9b01-f3aa8e51f9e5';
const expectedRows = 52;
const requestId = `original-import-retire-${Date.now()}`;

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
    const batch = await client.query(`select batch_id,filename,status,total_rows from import_batch where batch_id=$1 for update`, [expectedBatchId]);
    if (!batch.rowCount) throw new Error(`ORIGINAL_IMPORT_BATCH_NOT_FOUND:${expectedBatchId}`);
    if (batch.rows[0].status !== 'committed' || Number(batch.rows[0].total_rows) !== expectedRows) {
      throw new Error(`ORIGINAL_IMPORT_BATCH_GUARD_FAILED:${JSON.stringify(batch.rows[0])}`);
    }
    const targets = await client.query(`
      select c.case_id,c.customer_id,c.facts->>'legacy_reference' legacy_reference,a.archive_id
      from import_row ir
      join case_record c on c.case_id=ir.created_case_id and c.office_id=ir.office_id
      left join archive_item a on a.office_id=c.office_id and a.source_layer='office' and a.source_type='office_case_record'
        and a.source_payload->>'case_id'=c.case_id::text
      where ir.batch_id=$1 and c.closed_at is null
      order by c.facts->>'legacy_reference'
    `, [expectedBatchId]);
    const references = targets.rows.map((row) => row.legacy_reference);
    if (targets.rowCount !== expectedRows || references.some((reference) => !reference || reference.includes('-TEST-')) || new Set(references).size !== expectedRows) {
      throw new Error(`ORIGINAL_IMPORT_TARGET_GUARD_FAILED:${JSON.stringify({ count: targets.rowCount, references: references.slice(0, 8) })}`);
    }
    const caseIds = targets.rows.map((row) => row.case_id);
    const archiveIds = [...new Set(targets.rows.map((row) => row.archive_id).filter(Boolean))];
    const customerIds = [...new Set(targets.rows.map((row) => row.customer_id))];

    await client.query(`update import_row set archive_id=null,archive_projection_status='not_applicable' where batch_id=$1`, [expectedBatchId]);
    if (archiveIds.length) await client.query('delete from archive_item where office_id=$1 and archive_id=any($2::uuid[])', [identity.officeId, archiveIds]);
    const closed = await client.query(`update case_record set closed_at=coalesce(closed_at,now()) where office_id=$1 and case_id=any($2::uuid[]) returning case_id`, [identity.officeId, caseIds]);
    const retainedCustomers = await client.query(`select count(*)::int count from customer where office_id=$1 and customer_id=any($2::uuid[])`, [identity.officeId, customerIds]);

    for (const row of targets.rows) await writeAudit(client, identity, requestId, 'demo.original_import.retire', 'case_record', row.case_id, `batch:${expectedBatchId};legacy_reference:${row.legacy_reference}`);
    for (const archiveId of archiveIds) await writeAudit(client, identity, requestId, 'demo.original_import.remove', 'archive_item', archiveId, '내용 없는 원본 수입 아카이브 정리');
    await client.query('COMMIT');
    console.log(JSON.stringify({ batchId: expectedBatchId, filename: batch.rows[0].filename, retiredCases: closed.rowCount, removedArchiveItems: archiveIds.length, retainedCustomerRows: retainedCustomers.rows[0].count, immutableHistoryPreserved: true }, null, 2));
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
} finally {
  await pool.end();
}
