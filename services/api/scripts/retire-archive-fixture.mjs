import { pool } from '../src/db.ts';
import { writeAudit } from '../src/utils.ts';

const expectedReferences = new Set(['N-TEST-01', 'N-TEST-02', 'G-TEST-01', 'G-TEST-02', 'K-TEST-01', 'K-TEST-02']);
const requestId = `fixture-retire-${Date.now()}`;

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
    const fixture = await client.query(`select c.case_id,c.customer_id,c.facts->>'legacy_reference' legacy_reference,a.archive_id
      from case_record c
      left join archive_item a on a.office_id=c.office_id and a.source_layer='office' and a.source_type='office_case_record'
        and a.source_payload->>'case_id'=c.case_id::text
      where c.office_id=$1 and c.closed_at is null and c.facts->>'legacy_reference' like '%-TEST-%'
      order by legacy_reference`, [identity.officeId]);
    const references = fixture.rows.map((row) => row.legacy_reference);
    if (fixture.rowCount !== expectedReferences.size || references.some((reference) => !expectedReferences.has(reference)) || expectedReferences.size !== new Set(references).size) {
      throw new Error(`UNEXPECTED_FIXTURE_TARGETS:${JSON.stringify(references)}`);
    }
    const caseIds = fixture.rows.map((row) => row.case_id);
    const archiveIds = fixture.rows.map((row) => row.archive_id).filter(Boolean);
    if (archiveIds.length !== expectedReferences.size) throw new Error(`FIXTURE_ARCHIVE_COUNT_MISMATCH:${archiveIds.length}`);

    await client.query(`update import_row set archive_id=null,archive_projection_status='not_applicable' where office_id=$1 and created_case_id=any($2::uuid[])`, [identity.officeId, caseIds]);
    await client.query('delete from archive_item where office_id=$1 and archive_id=any($2::uuid[])', [identity.officeId, archiveIds]);
    const closed = await client.query(`update case_record set closed_at=coalesce(closed_at,now()) where office_id=$1 and case_id=any($2::uuid[]) returning case_id`, [identity.officeId, caseIds]);

    for (const row of fixture.rows) await writeAudit(client, identity, requestId, 'demo.fixture.retire', 'case_record', row.case_id, `legacy_reference:${row.legacy_reference}`);
    for (const archiveId of archiveIds) await writeAudit(client, identity, requestId, 'demo.fixture.remove', 'archive_item', archiveId, '검증용 자체 아카이브 제거');
    await client.query('COMMIT');
    console.log(JSON.stringify({ retiredCases: closed.rowCount, removedArchiveItems: archiveIds.length, references, immutableHistoryPreserved: true }, null, 2));
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
} finally {
  await pool.end();
}
