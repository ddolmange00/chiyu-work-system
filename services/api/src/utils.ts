import { createHash } from 'node:crypto';
import type { PoolClient } from 'pg';
import type { Identity } from './db.js';

export const canonicalHash = (value: unknown): string => createHash('sha256').update(JSON.stringify(value)).digest('hex');

function ipv4Number(value:string):number|null{
  const clean=value.startsWith('::ffff:')?value.slice(7):value;if(clean==='::1')return 0x7f000001;
  const parts=clean.split('.').map(Number);if(parts.length!==4||parts.some((part)=>!Number.isInteger(part)||part<0||part>255))return null;
  return (((parts[0]!<<24)>>>0)+((parts[1]!<<16)>>>0)+(parts[2]!<<8)+parts[3]!)>>>0;
}

function inCidr(ip:string,cidr:string):boolean{
  const [network,prefixRaw]=cidr.split('/');const prefix=Number(prefixRaw??32);const ipNumber=ipv4Number(ip);const networkNumber=ipv4Number(network??'');
  if(ipNumber===null||networkNumber===null||prefix<0||prefix>32)return false;const mask=prefix===0?0:(0xffffffff<<(32-prefix))>>>0;
  return (ipNumber&mask)===(networkNumber&mask);
}

export function classifyNetwork(ip:string,officeCidrs:string[],vpnCidrs:string[]):'office'|'vpn'|'external'|'unknown'{
  if(ipv4Number(ip)===null)return 'unknown';if(officeCidrs.some((cidr)=>inCidr(ip,cidr)))return 'office';if(vpnCidrs.some((cidr)=>inCidr(ip,cidr)))return 'vpn';return 'external';
}

export async function writeAudit(client: PoolClient, identity: Identity, requestId: string, action: string, objectType: string, objectId: string, reason?: string): Promise<void> {
  const tip = await client.query('select self_hash from audit_log where office_id=$1 order by audit_id desc limit 1', [identity.officeId]);
  const prev = tip.rows[0]?.self_hash ?? '';
  const self = canonicalHash({ prev, officeId: identity.officeId, actorId: identity.actorId, deviceId: identity.deviceId, action, objectType, objectId, reason: reason ?? null });
  await client.query(`insert into audit_log(office_id,actor_id,device_id,action,object_type,object_id,reason,request_id,prev_hash,self_hash)
    values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`, [identity.officeId, identity.actorId, identity.deviceId, action, objectType, objectId, reason ?? null, requestId, prev || null, self]);
}
