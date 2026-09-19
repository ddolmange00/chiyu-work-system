import { createHash } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import pg from 'pg';

const root = process.env.CHIIYU_RESOURCE_ROOT
  ? path.resolve(process.env.CHIIYU_RESOURCE_ROOT)
  : process.cwd();
const client = new pg.Client({ connectionString: process.env.DATABASE_URL });
await client.connect();
try {
  await client.query(`CREATE TABLE IF NOT EXISTS schema_migration (filename text PRIMARY KEY, sha256 text NOT NULL, applied_at timestamptz NOT NULL DEFAULT now())`);
  for (const group of ['db/migrations', 'db/policies']) {
    const names = (await readdir(path.join(root, group))).filter((name) => name.endsWith('.sql')).sort();
    for (const name of names) {
      const key = `${group}/${name}`;
      const sql = await readFile(path.join(root, key), 'utf8');
      const sha256 = createHash('sha256').update(sql).digest('hex');
      const seen = await client.query('select sha256 from schema_migration where filename=$1', [key]);
      if (seen.rowCount) {
        if (seen.rows[0].sha256 !== sha256) throw new Error(`APPLIED_MIGRATION_CHANGED ${key}`);
        continue;
      }
      await client.query('BEGIN');
      try {
        await client.query(sql);
        await client.query('insert into schema_migration(filename,sha256) values($1,$2)', [key, sha256]);
        await client.query('COMMIT');
        console.log(`applied ${key}`);
      } catch (error) {
        await client.query('ROLLBACK');
        throw error;
      }
    }
  }
} finally {
  await client.end();
}
