import pg from 'pg';
import { afterAll, beforeAll, expect, it } from 'vitest';

const client = new pg.Client({ connectionString: process.env.DATABASE_URL });

beforeAll(async () => client.connect());
afterAll(async () => client.end());

it('stores seeded inquiry identifiers as envelopes instead of plaintext', async () => {
  const result = await client.query(`select display_name_enc, phone_enc, consultation_note_enc, phone_bidx
    from inquiry where inquiry_id='40000000-0000-4000-8000-000000000001'`);
  expect(result.rowCount).toBe(1);
  const raw = JSON.stringify(result.rows[0]);
  expect(raw).not.toContain('이도윤');
  expect(raw).not.toContain('010-2457-7314');
  expect(raw).not.toContain('어깨 통증과 반복작업 상담');
  expect(result.rows[0].display_name_enc).toMatchObject({ v: 1 });
  expect(result.rows[0].display_name_enc.kid).toMatch(/^(demo-a1|pilot-a1-\d{8})$/);
  expect(result.rows[0].phone_enc).toMatchObject({ v: 1 });
  expect(result.rows[0].phone_enc.kid).toMatch(/^(demo-a1|pilot-a1-\d{8})$/);
  expect(result.rows[0].phone_bidx).toMatch(/^[a-f0-9]{64}$/);
});
