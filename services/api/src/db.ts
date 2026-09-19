import pg, { type PoolClient } from 'pg';
import { config } from './config.js';

export const pool = new pg.Pool({ connectionString: config.databaseUrl, max: 10, idleTimeoutMillis: 10_000 });

export type Identity = {
  officeId: string; actorId: string; deviceId: string; role: 'owner' | 'staff' | 'reviewer';
  displayName: string; deviceName: string; networkZone: 'office' | 'vpn' | 'external' | 'unknown';
};

export async function withContext<T>(identity: Identity, fn: (client: PoolClient) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query('SET LOCAL ROLE chiyu_app');
    await client.query(`select set_config('app.office_id',$1,true), set_config('app.actor_id',$2,true),
      set_config('app.device_id',$3,true), set_config('app.role',$4,true)`, [identity.officeId, identity.actorId, identity.deviceId, identity.role]);
    const value = await fn(client);
    await client.query('COMMIT');
    return value;
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

