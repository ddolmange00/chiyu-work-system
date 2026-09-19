import type { FastifyRequest } from 'fastify';
import { hashDeviceToken } from '@chiyu/security';
import { pool, type Identity } from './db.js';
import { AppError } from './errors.js';
import { config } from './config.js';
import { classifyNetwork } from './utils.js';

declare module 'fastify' { interface FastifyRequest { identity?: Identity } }

export async function authenticate(request: FastifyRequest): Promise<Identity> {
  const token = request.headers['x-device-token'];
  if (typeof token !== 'string' || token.length < 16) throw new AppError(401, 'AUTH_REQUIRED', '등록 기기 인증이 필요합니다.');
  const result = await pool.query(`select d.device_id,d.office_id,d.name device_name,d.status,d.network_zone,
    a.actor_id,a.display_name,a.role,a.active from device d left join actor a on a.actor_id=d.actor_id where d.token_hash=$1`, [hashDeviceToken(token)]);
  if (!result.rowCount) throw new AppError(401, 'AUTH_REQUIRED', '등록되지 않은 기기입니다.');
  const row = result.rows[0];
  if (row.status === 'pending') throw new AppError(403, 'DEVICE_PENDING', '운영자 승인 대기 중인 기기입니다.');
  if (row.status === 'revoked') throw new AppError(403, 'DEVICE_REVOKED', '폐기된 기기입니다.');
  if (!row.active || !row.actor_id) throw new AppError(403, 'FORBIDDEN', '사용할 수 없는 계정입니다.');
  const networkZone=classifyNetwork(request.ip,config.officeCidrs,config.vpnCidrs);
  await pool.query('update device set last_seen_at=now(),last_ip=$2::inet,network_zone=$3 where device_id=$1', [row.device_id, request.ip,networkZone]);
  return { officeId: row.office_id, actorId: row.actor_id, deviceId: row.device_id, role: row.role, displayName: row.display_name, deviceName: row.device_name, networkZone };
}

export function requireOwner(identity: Identity | undefined): asserts identity is Identity & { role: 'owner' } {
  if (!identity || identity.role !== 'owner') throw new AppError(403, 'FORBIDDEN', '사무소 운영자만 사용할 수 있습니다.');
}
